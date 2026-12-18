#!/usr/bin/env python3
"""Reconcile the working copy (--docs-root) against the manifest in --kb-root.

Scans the working copy, compares against manifest.json and classifies:
  NEW      path unknown, hash unknown
  CHANGED  path known, content (hash) changed → version +1, old extraction
           kept as previous.v<old>.txt, new extraction to be made
  RENAMED  hash known under a different (disappeared) path → paths updated,
           extraction folder moved along, no re-summarization needed
  DELETED  path gone and hash not found anywhere → marked in manifest

Identity is the SHA-256 and nothing else; every file is hashed on every run. The mtime is recorded
for display but decides nothing: a size+mtime shortcut would miss a replacement that preserved both.

Usage (always via the vkb venv):
    python sync.py --docs-root <copy> --kb-root <kb>            # scan + update manifest
    python sync.py --docs-root <copy> --kb-root <kb> --dry-run  # report only
    python sync.py --docs-root <copy> --kb-root <kb> --json     # machine-readable (for vkb)
    python sync.py ... --ignored-paths <file>                   # suppress labelled documents

--ignored-paths is a UTF-8 file with one corpus-relative POSIX path per line. Listed documents are
treated as absent and their manifest records dropped silently. A file rather than arguments because
command-line length is capped.
"""
import argparse
import hashlib
import json
import os
import shutil
import sys
import unicodedata
from datetime import date, datetime
from pathlib import Path

# The caller reads this stream as UTF-8 on every platform.
sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")

argument_parser = argparse.ArgumentParser(add_help=False)
argument_parser.add_argument("--docs-root", required=True)
argument_parser.add_argument("--kb-root", required=True)
argument_parser.add_argument("--dry-run", action="store_true")
argument_parser.add_argument("--json", action="store_true")
argument_parser.add_argument("--ignored-paths")
# Mount prefixes whose source could not be mirrored this run. Their documents keep their manifest
# records untouched: this run cannot say whether they still exist.
argument_parser.add_argument("--skip-prefix", action="append", default=[], dest="skip_prefixes")
# `vkb sync --accept-deletions`: lets the guard below record a source that really was emptied.
argument_parser.add_argument("--accept-deletions", action="store_true")
arguments, _ = argument_parser.parse_known_args()

DOCS_ROOT = Path(arguments.docs_root)
KB = Path(arguments.kb_root)
EXTRACTED = KB / "_extracted"
MANIFEST = KB / "manifest.json"

# Mirrors EXCLUDED_NAMES in lib/corpus/Mirror.ts: the mirror never deletes these, so they must never
# be indexed either.
SKIP_NAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}
SKIP_PREFIXES = tuple(arguments.skip_prefixes)


def is_skippable(path: Path) -> bool:
    return path.name in SKIP_NAMES or path.name.startswith("~$") or path.name.startswith(".")


def is_under_skipped_source(relative_path: str) -> bool:
    """Is this document below a mount whose source could not be reached this run?"""
    return bool(SKIP_PREFIXES) and relative_path.startswith(SKIP_PREFIXES)


def sha256(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(1 << 20), b""):
            hasher.update(block)
    return hasher.hexdigest()


# One folder per document under `_extracted/`, named with its relative path including the extension.
# The basenames are a contract with lib/platform/ExtractionLayout.ts and py/extract.py, pinned by
# lib/content/extraction/ExtractionMeta.spec.ts.
EXTRACTION_TEXT_BASENAME = "text.txt"
SIDECAR_BASENAME = "meta.json"
# The one archived predecessor, named with its manifest version: after a failed extraction it is not
# necessarily `version - 1`.
PREVIOUS_EXTRACTION_PREFIX = "previous.v"
PREVIOUS_EXTRACTION_SUFFIX = ".txt"


def extraction_folder(relative_path: str) -> Path:
    return EXTRACTED / Path(relative_path)


def extracted_path(relative_path: str) -> Path:
    return extraction_folder(relative_path) / EXTRACTION_TEXT_BASENAME


def sidecar_path(relative_path: str) -> Path:
    return extraction_folder(relative_path) / SIDECAR_BASENAME


def previous_extraction(relative_path: str) -> Path | None:
    """The one archived predecessor in a document's folder, or None (read in sorted order)."""
    folder = extraction_folder(relative_path)
    if not folder.is_dir():
        return None
    for candidate in sorted(folder.iterdir()):
        if not candidate.is_file():
            continue
        name = candidate.name
        if name.startswith(PREVIOUS_EXTRACTION_PREFIX) and name.endswith(PREVIOUS_EXTRACTION_SUFFIX):
            version = name[len(PREVIOUS_EXTRACTION_PREFIX):-len(PREVIOUS_EXTRACTION_SUFFIX)]
            if version.isdigit():
                return candidate
    return None


def archive_extraction(relative_path: str, old_version: int) -> None:
    """Put this document's current extraction aside as `previous.v<N>.txt` for `vkb diff` to reach.

    One predecessor, never a series: an existing one is replaced. The sidecar is deleted rather than
    archived, so its absence says "not extracted yet" until extract.py writes a fresh one.
    """
    old_extraction = extracted_path(relative_path)
    if old_extraction.exists():
        already_archived = previous_extraction(relative_path)
        if already_archived is not None:
            already_archived.unlink()
        old_extraction.rename(
            extraction_folder(relative_path)
            / f"{PREVIOUS_EXTRACTION_PREFIX}{old_version}{PREVIOUS_EXTRACTION_SUFFIX}"
        )
    sidecar_path(relative_path).unlink(missing_ok=True)


# Suffix of a renamed document's folder while it is parked beside its old name; the pid keeps two
# concurrent syncs apart.
STAGED_MOVE_SUFFIX = f".vkb-moving-{os.getpid()}"


def stage_extraction_folder(old_relative_path: str) -> Path | None:
    """Take a renamed document's folder out of every other name's way, and answer where it went.

    The first half of a two-step move. Deleting the destination first would destroy the source in a
    case-only (or NFC/NFD) rename on a case-insensitive volume, and in a swap of two names. A taken
    staging name is stepped past, never emptied.
    """
    source_folder = extraction_folder(old_relative_path)
    if not source_folder.is_dir():
        return None
    staging_folder = source_folder.parent / (source_folder.name + STAGED_MOVE_SUFFIX)
    attempt = 0
    while staging_folder.exists():
        attempt += 1
        staging_folder = source_folder.parent / f"{source_folder.name}{STAGED_MOVE_SUFFIX}.{attempt}"
    shutil.move(str(source_folder), str(staging_folder))
    return staging_folder


def commit_staged_extraction(staging_folder: Path | None, new_relative_path: str) -> list[str]:
    """Put a staged folder down under the document's new name, and say what arrived with it.

    A folder already at the destination is replaced, never merged: `shutil.move` onto an existing
    directory would nest the source inside it. Returns a description per moved file.
    """
    if staging_folder is None:
        return []
    destination_folder = extraction_folder(new_relative_path)
    if destination_folder.is_dir():
        shutil.rmtree(destination_folder)
    destination_folder.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(staging_folder), str(destination_folder))
    return sorted(
        moved_file.relative_to(EXTRACTED).as_posix()
        for moved_file in destination_folder.rglob("*")
        if moved_file.is_file()
    )


def load_manifest() -> dict:
    if MANIFEST.exists():
        return json.loads(MANIFEST.read_text(encoding="utf-8"))
    return {"files": {}}


def normalized_for_comparison(relative_path: str) -> str:
    """Path identity for comparing against the ignore list only: macOS hands out NFD names while the
    label file is NFC. The manifest keeps the spelling the disk gave it.
    """
    return unicodedata.normalize("NFC", relative_path)


def load_ignored_relative_paths() -> set[str]:
    """Read the resolved ignore list (one POSIX path per line). A missing or unreadable file only warns."""
    if arguments.ignored_paths is None:
        return set()
    ignore_list_file = Path(arguments.ignored_paths)
    try:
        file_contents = ignore_list_file.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as error:
        print(
            f"Warning: could not read --ignored-paths file {ignore_list_file} ({error}) — "
            "continuing as if no document were ignored.",
            file=sys.stderr,
        )
        return set()
    # Used verbatim apart from the line ending: a filename may begin or end with a space.
    return {
        normalized_for_comparison(line)
        for line in file_contents.splitlines()
        if line.strip()
    }


def scan_disk(ignored_relative_paths: set[str]) -> tuple[dict[str, Path], int]:
    """The working copy with ignored documents withheld, and how many files the scan found before the
    filter, so an empty mirror can be told apart from a fully ignored corpus.
    """
    # Keys are "/"-separated on every platform: the document identity shared across vkb.
    disk_files: dict[str, Path] = {}
    files_found_before_ignoring = 0
    for path in sorted(DOCS_ROOT.rglob("*")):
        # Symlinks are excluded: following them would read outside the working copy.
        if not path.is_file() or path.is_symlink() or is_skippable(path):
            continue
        relative = path.relative_to(DOCS_ROOT)
        # also skip anything inside hidden directories (e.g. .claude/ from session tooling)
        if any(part.startswith(".") for part in relative.parts[:-1]):
            continue
        files_found_before_ignoring += 1
        relative_path = relative.as_posix()
        if normalized_for_comparison(relative_path) in ignored_relative_paths:
            continue
        disk_files[relative_path] = path
    return disk_files, files_found_before_ignoring


def main() -> None:
    dry_run = arguments.dry_run
    as_json = arguments.json
    manifest = load_manifest()
    records = manifest["files"]
    if not DOCS_ROOT.is_dir():
        raise SystemExit(f"Working copy does not exist: {DOCS_ROOT} — run a full `vkb sync` (without --no-copy) first.")
    ignored_relative_paths = load_ignored_relative_paths()
    disk_files, files_found_before_ignoring = scan_disk(ignored_relative_paths)

    # An ignored document's record is deleted outright, not marked deleted, before classification, so it
    # emits no event and cannot take part in a rename. Its extraction folder is left for the TypeScript
    # sweep (lib/corpus/label/LabelEnforcement.ts), as is a deleted record's (lib/knowledge/card/Card.ts).
    dropped_record_paths = [
        relative_path
        for relative_path in records
        if normalized_for_comparison(relative_path) in ignored_relative_paths
    ]
    for relative_path in dropped_record_paths:
        del records[relative_path]

    # Documents under an unreachable source keep their records as they are and are withheld from
    # classification, so nothing marks them changed or deleted.
    skipped = [
        relative_path for relative_path, record in records.items()
        if record.get("status") != "deleted" and is_under_skipped_source(relative_path)
    ]
    disk_files = {
        relative_path: path for relative_path, path in disk_files.items()
        if not is_under_skipped_source(relative_path)
    }

    active_record_count = sum(
        1 for relative_path, record in records.items()
        if record.get("status") != "deleted" and not is_under_skipped_source(relative_path)
    )
    # The guard tests the raw scan, not `disk_files`, so a fully ignored corpus does not trip it.
    if not files_found_before_ignoring and active_record_count and not arguments.accept_deletions:
        raise SystemExit(
            f"Working copy {DOCS_ROOT} contains no files, but the manifest lists "
            f"{active_record_count} active document(s) — refusing to mark everything deleted. "
            "Re-mirror the sources with a full `vkb sync` (without --no-copy) first, or, if they "
            "really are empty now, run `vkb sync --accept-deletions` to record the deletions."
        )
    today = date.today().isoformat()

    new, changed, renamed, deleted, unchanged = [], [], [], [], []
    # Per renamed document: the extraction files that followed it, keyed by the new path.
    moved_extractions: dict[str, list[str]] = {}
    # Per renamed document: where its folder is parked until the whole classification has run, since a
    # destination may still be another rename's source.
    staged_extraction_folders: dict[str, Path | None] = {}

    # 1. Check existing records against disk
    missing_paths = []
    for relative_path, record in records.items():
        if record.get("status") == "deleted" or is_under_skipped_source(relative_path):
            continue
        disk_path = disk_files.get(relative_path)
        if disk_path is None:
            missing_paths.append(relative_path)
            continue
        file_stat = disk_path.stat()
        mtime = datetime.fromtimestamp(file_stat.st_mtime).isoformat(timespec="seconds")
        digest = sha256(disk_path)
        # Same bytes: not a change. The new mtime and size are recorded for display only.
        if digest == record["sha256"]:
            record["mtime"] = mtime
            record["size"] = file_stat.st_size
            unchanged.append(relative_path)
            continue
        old_version = record["version"]
        if not dry_run:
            archive_extraction(relative_path, old_version)
        record.update(sha256=digest, size=file_stat.st_size, mtime=mtime, version=old_version + 1)
        record.setdefault("history", []).append(
            {"version": old_version + 1, "sha256": digest, "seen": today, "summarized": False}
        )
        changed.append(relative_path)

    # 2. New paths: renamed (hash matching exactly ONE disappeared path) or truly new.
    # With duplicate content the rename attribution would be a guess — treat those as new.
    missing_paths_by_hash: dict[str, list[str]] = {}
    for missing_relative_path in missing_paths:
        missing_paths_by_hash.setdefault(records[missing_relative_path]["sha256"], []).append(missing_relative_path)
    for relative_path, disk_path in disk_files.items():
        if relative_path in records and records[relative_path].get("status") != "deleted":
            continue
        file_stat = disk_path.stat()
        digest = sha256(disk_path)
        rename_candidates = missing_paths_by_hash.get(digest, [])
        if len(rename_candidates) == 1:
            old_relative_path = rename_candidates[0]
            record = records.pop(old_relative_path)
            record["path"] = relative_path
            record["mtime"] = datetime.fromtimestamp(file_stat.st_mtime).isoformat(timespec="seconds")
            records[relative_path] = record
            if not dry_run:
                staged_extraction_folders[relative_path] = stage_extraction_folder(old_relative_path)
            missing_paths.remove(old_relative_path)
            missing_paths_by_hash.pop(digest)
            renamed.append((old_relative_path, relative_path))
            continue
        mtime = datetime.fromtimestamp(file_stat.st_mtime).isoformat(timespec="seconds")
        deleted_record = records.get(relative_path)
        if deleted_record is not None and deleted_record.get("status") == "deleted":
            # A file reappeared at a path a deleted record holds: resurrect the record, so its history and
            # version carry on and an old card cannot certify the new content.
            old_version = deleted_record["version"]
            deleted_record.pop("status", None)
            deleted_record.pop("deleted_at", None)
            deleted_record["path"] = relative_path
            deleted_record["mtime"] = mtime
            if digest == deleted_record["sha256"]:
                # The same bytes came back: restored, not replaced, so nothing is invalidated.
                deleted_record["size"] = file_stat.st_size
                new.append(relative_path)
                continue
            # Different content at a reused path is an ordinary change.
            if not dry_run:
                archive_extraction(relative_path, old_version)
            deleted_record.update(sha256=digest, size=file_stat.st_size, version=old_version + 1)
            deleted_record.setdefault("history", []).append(
                {"version": old_version + 1, "sha256": digest, "seen": today, "summarized": False}
            )
            changed.append(relative_path)
            continue
        records[relative_path] = {
            "path": relative_path,
            "sha256": digest,
            "size": file_stat.st_size,
            "mtime": mtime,
            "version": 1,
            "history": [
                {"version": 1, "sha256": digest, "seen": today, "summarized": False}
            ],
        }
        new.append(relative_path)

    # 2b. Every rename's folder is staged by now, so destinations may be replaced.
    for new_relative_path, staging_folder in staged_extraction_folders.items():
        moved_extractions[new_relative_path] = commit_staged_extraction(staging_folder, new_relative_path)

    # 3. Whatever is left in missing_paths is truly deleted
    for relative_path in missing_paths:
        records[relative_path]["status"] = "deleted"
        records[relative_path]["deleted_at"] = today
        deleted.append(relative_path)

    # Documents actually withheld; the ignore list may name paths the corpus no longer holds.
    suppressed_disk_file_count = files_found_before_ignoring - len(disk_files)

    if as_json:
        events = (
            [{"type": "new", "path": relative_path, "version": records[relative_path]["version"]} for relative_path in new]
            + [{"type": "changed", "path": relative_path, "version": records[relative_path]["version"]} for relative_path in changed]
            + [
                {
                    "type": "renamed",
                    "old_path": old_relative_path,
                    "path": new_relative_path,
                    "moved_extractions": moved_extractions.get(new_relative_path, []),
                }
                for old_relative_path, new_relative_path in renamed
            ]
            + [{"type": "deleted", "path": relative_path} for relative_path in deleted]
        )
        # "ignored" reports counts only, never paths, and contributes no events. Existing keys are parsed by
        # the TypeScript side.
        print(json.dumps({
            "unchanged": len(unchanged),
            "skipped": len(skipped),
            "events": events,
            "dry_run": dry_run,
            "ignored": {"count": suppressed_disk_file_count, "dropped": len(dropped_record_paths)},
        }, ensure_ascii=False))
    else:
        print(f"Unchanged: {len(unchanged)}")
        if skipped:
            print(f"Skipped (source not reached this run): {len(skipped)}")
        if ignored_relative_paths:
            print(
                f"Ignored by labels: {suppressed_disk_file_count} "
                f"({len(dropped_record_paths)} manifest record(s) dropped)"
            )
        for label, items in [("NEW", new), ("CHANGED", changed), ("DELETED", deleted)]:
            print(f"{label}: {len(items)}")
            for relative_path in items:
                print(f"  - {relative_path}")
        print(f"RENAMED: {len(renamed)}")
        for old_relative_path, new_relative_path in renamed:
            print(f"  - {old_relative_path} → {new_relative_path}")

    if dry_run:
        if not as_json:
            print("\n(dry-run: manifest not updated)")
        return

    # With the local UTC offset, so it compares correctly against the index's UTC stamp.
    manifest["last_sync"] = datetime.now().astimezone().isoformat(timespec="seconds")
    # Created here in case kb_dir was renamed or never scaffolded.
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    if not as_json:
        print(f"\nManifest updated: {MANIFEST}")
        if new or changed:
            print("Action needed: extraction + summary for NEW/CHANGED "
                  "(run py/extract.py <path> ... with the vkb venv's python, and update the cards).")


if __name__ == "__main__":
    main()
