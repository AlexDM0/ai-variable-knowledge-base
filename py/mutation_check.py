"""Prove a test file can actually fail — break one guarantee at a time and see what dies.

Snapshots the source files under test, applies one literal edit at a time to a fresh copy of the
snapshot, runs a bun test target, records which tests failed, and always restores the file. A
developer tool, not a test: it edits the working tree and takes minutes.

    python py/mutation_check.py --mutations my-mutations.json
    python py/mutation_check.py --mutations my-mutations.json --only M4
    python py/mutation_check.py --example                       # print a starter mutations file

A mutations file is a JSON list. Each entry names itself, names a file **relative to the repository
root**, and states either one `find`/`replace` pair or a list of `edits`:

    [
      {
        "name": "M1 sync: --ignored-paths argument ignored entirely",
        "file": "py/sync.py",
        "find": "    if arguments.ignored_paths is None:\\n        return set()",
        "replace": "    if True:\\n        return set()"
      },
      {
        "name": "M8 sync: CR no longer stripped from an ignore file written on Windows",
        "file": "py/sync.py",
        "edits": [["read_text(encoding=\\"utf-8\\")", "open(encoding=\\"utf-8\\", newline=\\"\\").read()"],
                  ["file_contents.splitlines()", "file_contents.split(\\"\\\\n\\")"]]
      }
    ]

A surviving mutation may mean the guarantee is held twice: use a compound `edits` entry to remove
every copy. `--cross-check` lists tests no mutation killed. `PATCH DID NOT APPLY` is reported as a
status, never counted as a kill.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPOSITORY_ROOT = Path(__file__).resolve().parent.parent

# Bun prints `(fail) <name> [12.34ms]` and no `(pass)` lines, hence the JUnit reporter for the cross-check.
FAILING_TEST_PATTERN = re.compile(r"^\(fail\)\s+(.*?)(?:\s+\[[\d.]+m?s\])?$", re.MULTILINE)
JUNIT_TEST_NAME_PATTERN = re.compile(r'<testcase[^>]*\bname="([^"]*)"')

EXAMPLE_MUTATIONS = [
    {
        "name": "M1 sync: the --ignored-paths argument is ignored entirely",
        "file": "py/sync.py",
        "find": "    if arguments.ignored_paths is None:\n        return set()",
        "replace": "    if True:\n        return set()",
    },
    {
        "name": "M2 sync: manifest records for ignored paths are no longer dropped",
        "file": "py/sync.py",
        "find": "    for relative_path in dropped_record_paths:\n        del records[relative_path]",
        "replace": "    for relative_path in dropped_record_paths:\n        pass",
    },
    {
        "name": "M3 extract: a failed extraction no longer exits non-zero",
        "file": "py/extract.py",
        "find": '    if counts.get("error"):\n        raise SystemExit(1)',
        "replace": "    if False:\n        raise SystemExit(1)",
    },
    {
        # Removes the staging step of a rename's folder move, so a case-only rename or a swap deletes the source.
        "name": "M4 sync: a renamed folder is no longer staged before the destination is removed",
        "file": "py/sync.py",
        "find": "    shutil.move(str(source_folder), str(staging_folder))\n    return staging_folder",
        "replace": "    return source_folder",
    },
]


def load_mutations(mutations_file: Path) -> list[dict]:
    mutations = json.loads(mutations_file.read_text(encoding="utf-8"))
    if not isinstance(mutations, list):
        raise SystemExit(f"{mutations_file} must hold a JSON list of mutations.")
    for mutation in mutations:
        if "name" not in mutation or "file" not in mutation:
            raise SystemExit(f"every mutation needs a `name` and a `file`; got {mutation!r}")
        if "edits" not in mutation and ("find" not in mutation or "replace" not in mutation):
            raise SystemExit(f"mutation {mutation['name']!r} needs either `edits` or both `find` and `replace`")
    return mutations


def edits_of(mutation: dict) -> list[tuple[str, str]]:
    if "edits" in mutation:
        return [(find, replace) for find, replace in mutation["edits"]]
    return [(mutation["find"], mutation["replace"])]


def write_file_atomically(target_file: Path, text: str) -> None:
    """Replace `target_file`'s contents in one indivisible step.

    The target is a source file with the developer's uncommitted work, so a truncated write that no
    `finally` can repair must be impossible: write a sibling temporary file (same filesystem), then
    `os.replace` it.
    """
    write_bytes_atomically(target_file, text.encode("utf-8"))


def write_bytes_atomically(target_file: Path, contents: bytes) -> None:
    """The byte-exact half of `write_file_atomically`, used unchanged by the snapshot restore."""
    temporary_file_descriptor, temporary_path_name = tempfile.mkstemp(
        dir=str(target_file.parent), prefix=f".{target_file.name}.", suffix=".mutation-check-tmp"
    )
    temporary_path = Path(temporary_path_name)
    try:
        with os.fdopen(temporary_file_descriptor, "wb") as temporary_stream:
            temporary_stream.write(contents)
            temporary_stream.flush()
            # fsync first, or the rename can reach the disk before the bytes do.
            os.fsync(temporary_stream.fileno())
        shutil.copymode(target_file, temporary_path)
        os.replace(temporary_path, target_file)
    except BaseException:
        temporary_path.unlink(missing_ok=True)
        raise


def restore_file_atomically(snapshot_path: Path, target_file: Path) -> None:
    """Put the pristine snapshot back byte-for-byte, so CRLF endings survive."""
    write_bytes_atomically(target_file, snapshot_path.read_bytes())


def run_test_target(test_target: str) -> tuple[int, list[str]]:
    """Run the bun test target and return its exit code plus the names of the tests that failed."""
    completed = subprocess.run(
        ["bun", "test", test_target],
        cwd=str(REPOSITORY_ROOT),
        capture_output=True,
        text=True,
    )
    output = completed.stdout + completed.stderr
    return completed.returncode, [match.strip() for match in FAILING_TEST_PATTERN.findall(output)]


def enumerate_test_names(test_target: str) -> list[str]:
    """Every test name in the target, via the JUnit reporter — bun prints no `(pass)` lines."""
    with tempfile.TemporaryDirectory() as temporary_directory:
        report_path = Path(temporary_directory) / "report.xml"
        subprocess.run(
            ["bun", "test", test_target, "--reporter=junit", f"--reporter-outfile={report_path}"],
            cwd=str(REPOSITORY_ROOT),
            capture_output=True,
            text=True,
        )
        if not report_path.exists():
            return []
        return JUNIT_TEST_NAME_PATTERN.findall(report_path.read_text(encoding="utf-8"))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--mutations", type=Path, help="JSON file holding the mutation list")
    parser.add_argument("--test", default="lib/corpus/SyncPython.spec.ts", help="bun test target to run for each mutation")
    parser.add_argument("--only", default="", help="run only mutations whose name contains this substring")
    parser.add_argument("--results", type=Path, help="where to write the JSON results (default: alongside the mutations file)")
    parser.add_argument("--cross-check", action="store_true", help="also report tests that no mutation ever killed")
    parser.add_argument("--example", action="store_true", help="print a starter mutations file and exit")
    arguments = parser.parse_args()

    if arguments.example:
        print(json.dumps(EXAMPLE_MUTATIONS, indent=2))
        return
    if arguments.mutations is None:
        parser.error("--mutations is required (start from `python py/mutation_check.py --example`)")

    mutations = load_mutations(arguments.mutations)
    selected = [mutation for mutation in mutations if not arguments.only or arguments.only in mutation["name"]]
    if not selected:
        raise SystemExit(f"no mutation name contains {arguments.only!r}")

    mutated_file_paths = sorted({REPOSITORY_ROOT / mutation["file"] for mutation in selected})
    for path in mutated_file_paths:
        if not path.exists():
            raise SystemExit(f"no such file to mutate: {path}")

    results: list[dict] = []
    with tempfile.TemporaryDirectory() as snapshot_directory:
        # A snapshot, not `git stash`/`git checkout`: the files often carry uncommitted work.
        snapshots = {path: Path(snapshot_directory) / path.name for path in mutated_file_paths}
        for path, snapshot_path in snapshots.items():
            shutil.copy2(path, snapshot_path)

        try:
            for mutation in selected:
                target_file = REPOSITORY_ROOT / mutation["file"]
                # Always from the pristine text, so mutations stay independent.
                pristine_text = snapshots[target_file].read_text(encoding="utf-8")
                mutation_edits = edits_of(mutation)
                if any(find not in pristine_text for find, _ in mutation_edits):
                    results.append({"mutation": mutation["name"], "status": "PATCH DID NOT APPLY", "killed_by": []})
                    print(f"{'PATCH DID NOT APPLY':>19}  {mutation['name']}", flush=True)
                    continue

                mutated_text = pristine_text
                for find, replace in mutation_edits:
                    mutated_text = mutated_text.replace(find, replace, 1)
                write_file_atomically(target_file, mutated_text)
                try:
                    _, failing_test_names = run_test_target(arguments.test)
                finally:
                    restore_file_atomically(snapshots[target_file], target_file)

                results.append({
                    "mutation": mutation["name"],
                    "status": "killed" if failing_test_names else "SURVIVED",
                    "killed_by": failing_test_names,
                })
                print(f"{results[-1]['status']:>19}  {mutation['name']}  ({len(failing_test_names)} test(s))", flush=True)
        finally:
            # Unconditional, so an interrupted run never leaves a mutated file behind.
            for path, snapshot_path in snapshots.items():
                restore_file_atomically(snapshot_path, path)

    results_path = arguments.results or arguments.mutations.with_name(arguments.mutations.stem + "-results.json")
    results_path.write_text(json.dumps(results, indent=2), encoding="utf-8")

    survivors = [result for result in results if result["status"] != "killed"]
    print(f"\n{len(results) - len(survivors)}/{len(results)} mutations killed  →  {results_path}")
    for survivor in survivors:
        print(f"  !! {survivor['status']}: {survivor['mutation']}")

    if arguments.cross_check:
        # Tests no mutation reached, which the kill rate cannot reveal.
        killed_test_names = {name for result in results for name in result["killed_by"]}
        never_killed = [name for name in enumerate_test_names(arguments.test) if name not in killed_test_names]
        print(f"\n{len(never_killed)} test(s) no mutation ever killed:")
        for name in never_killed:
            print(f"  ?  {name}")

    sys.exit(1 if survivors else 0)


if __name__ == "__main__":
    main()
