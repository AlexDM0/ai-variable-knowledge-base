#!/usr/bin/env python3
"""One picture, one file: what a describer looks at, written into a document's extraction folder.

    python pictures.py <extraction folder> [--source <mirror path>] [--floor 0.06]

Reads the folder's `meta.json` and, for every picture record worth describing, writes
`pictures/<key>.png`. One JSON line per record goes to stdout:

    {"key": "<sha256>", "written": "crop" | "bytes" | null, "reason": "<token>"}

**Every record is an outcome and no record is an abort**: the exit code is 0 whenever the sidecar
could be read, missing libraries included. Only an unreadable `meta.json` exits 1.

The crop is cut from the rendered page (`pages/source.pdf`, or the mirror copy of a `.pdf`), never
from the stored bytes, which are not what the reader saw (crops, overlays, vector content, EMF/WMF).
The bytes are only the fallback.

## The decision table, in the order it is applied

| Condition                                         | written | reason               |
|---------------------------------------------------|---------|----------------------|
| the record states no key                           | null    | `no-key`             |
| `furniture: true`                                  | null    | `furniture`          |
| coverage below the floor, unit not `high` risk     | null    | `below-floor`        |
| a **crop** for this key was already written        | null    | `already-written`    |
| `.xlsx` record (a workbook is never rendered)      | bytes   | `workbook`           |
| PyMuPDF is not installed, so nothing can be cropped| bytes   | `no-pymupdf`         |
| placement resolved and the page rendered           | crop    | `placement-rendered` |
| placement resolved, rendering it produced nothing  | bytes   | `render-failed`      |
| no `pages/source.pdf` and not a `.pdf`             | bytes   | `no-crop-source`     |
| a `.docx` record the matching step could not place | bytes   | `unmatched`          |
| the record states no placement                     | bytes   | `no-placement`       |
| the unit has no rendered page (a hidden slide)     | bytes   | `no-rendered-page`   |

A vector record has no bytes, so its `bytes` rows are null with the same reason. When the fallback
itself fails the reason becomes `no-source`, `no-bytes`, `no-pillow` or `undecodable-bytes`. A
`.pdf` without PyMuPDF is a null `no-pymupdf` row. Only a crop finishes a key and overwrites earlier
bytes; bytes are written at most once per key. A null coverage is never below the floor.

## Where a placement's rectangle comes from

- `.pptx`/`.pptm`: the shape's slide box in EMU, on page `unit.renderedPage`, clipped to the page.
- `.pdf`: `x0,y0,x1,y1` in points, used as written.
- `.docx`/`.docm`: the placement is an `r:embed` with no geometry, so each body drawing's
  `wp:extent` box is matched greedily against the PDF's image placement boxes within
  `PLACED_BOX_TOLERANCE_POINTS` (LibreOffice resamples pixels, so pixel sizes do not match). An
  unmatched record is never assigned by position; it falls back to its bytes. Vector records are
  matched to drawing clusters by order and aspect, which is unmeasured.
- `.xlsx`: `Sheet!Cell` names no rectangle and a workbook is never rendered: bytes, always.
"""
import argparse
import hashlib
import io
import json
import os
import re
import sys
import tempfile
import xml.etree.ElementTree as ElementTree
import zipfile
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
sys.stderr.reconfigure(encoding="utf-8")


# The crop width: enough to make a small chart's axis labels legible, at about one page read's tokens.
PICTURE_CROP_MIN_WIDTH = 1200
# The long edge is capped where the vision API downscales anyway.
PICTURE_CROP_MAX_WIDTH = 1560

POINTS_PER_INCH = 72.0
EMU_PER_POINT = 12700.0

# How close a `.docx` stated box and a PDF placement box must be to match; not load-bearing between
# 0.5 and 2 pt.
PLACED_BOX_TOLERANCE_POINTS = 0.5
# How closely a `.docx` vector drawing and a drawing cluster must agree in aspect. Unmeasured.
VECTOR_ASPECT_TOLERANCE = 0.02

# Fallback only; the real value is `picture_coverage_floor`, passed by lib/pipeline/ExtractPass.ts.
DEFAULT_PICTURE_COVERAGE_FLOOR = 0.06

# Copies of lib/platform/ExtractionLayout.ts's basenames.
EXTRACTION_SIDECAR_BASENAME = "meta.json"
PICTURES_DIRECTORY_BASENAME = "pictures"
PAGES_DIRECTORY_BASENAME = "pages"
CONVERTED_PDF_BASENAME = "source.pdf"

WORD_DRAWING_NAMESPACE = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
DRAWING_NAMESPACE = "http://schemas.openxmlformats.org/drawingml/2006/main"
RELATIONSHIPS_NAMESPACE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE_RELATIONSHIPS_NAMESPACE = "http://schemas.openxmlformats.org/package/2006/relationships"

OFFICE_EXTENSIONS = {".pptx", ".pptm", ".docx", ".docm", ".xlsx"}
WORD_EXTENSIONS = {".docx", ".docm"}
PRESENTATION_EXTENSIONS = {".pptx", ".pptm"}
WORKBOOK_EXTENSIONS = {".xlsx"}

ANCHOR_PAGE_PATTERN = re.compile(r"^\s*page\s+(\d+)\s*$", re.IGNORECASE)


# --- the two optional libraries ---
# Imported lazily, so a venv without them still yields one outcome line per record.


def pymupdf_or_none():
    """The PyMuPDF module, or None when this venv has none. Without it nothing can be cropped."""
    try:
        import pymupdf
    except Exception:  # noqa: BLE001 - a half-installed library is as absent as a missing one
        return None
    return pymupdf


def pillow_image_or_none():
    """Pillow's `Image`, or None. Without it the stored bytes cannot be written as a PNG either."""
    try:
        from PIL import Image
    except Exception:  # noqa: BLE001 - as above
        return None
    return Image


def save_atomically(destination: Path, write_into) -> None:
    """Produce `destination` in one indivisible step: `write_into(temporary)`, then `os.replace`.

    A reader never sees a truncated PNG. The temporary sibling shares the directory (one filesystem) and
    the `.png` suffix (PyMuPDF picks its format from it).
    """
    destination.parent.mkdir(parents=True, exist_ok=True)
    file_descriptor, temporary_name = tempfile.mkstemp(
        dir=str(destination.parent), prefix=f".{destination.stem}.", suffix=".png"
    )
    os.close(file_descriptor)
    temporary_path = Path(temporary_name)
    try:
        write_into(temporary_path)
        os.replace(temporary_path, destination)
    except BaseException:
        temporary_path.unlink(missing_ok=True)
        raise


class RecordOutcome:
    """What happened to one record — the one line this script publishes about it."""

    def __init__(self, key: str, written: str | None, reason: str) -> None:
        self.key = key
        self.written = written
        self.reason = reason

    def as_line(self) -> str:
        return json.dumps({"key": self.key, "written": self.written, "reason": self.reason}, ensure_ascii=False)


def record_key(record: dict) -> str:
    """The KEY the description file is named after. A v12 record states only the one hash."""
    return record.get("sha256") or ""


def record_bytes_hash(record: dict) -> str | None:
    """The stored bytes' hash. A v12 record states none, and its key IS over the stored bytes."""
    if "bytesSha256" in record:
        return record.get("bytesSha256")
    return record.get("sha256")


def record_is_raster(record: dict) -> bool:
    """A v12 record has no picture that is not a raster, so an absent `kind` reads as one."""
    return (record.get("kind") or "raster") != "vector"


def unit_is_high_layout_risk(unit: dict) -> bool:
    return unit.get("layoutRiskPriority") == "high"


def rendered_page_of(unit: dict, extension: str, unit_index: int) -> int | None:
    """Which 1-based page of the rendered PDF shows this unit, or None when nothing does.

    A deck's `renderedPage` (null for a hidden slide LibreOffice skips), never the slide number; a
    PDF's `page N` anchor; otherwise the single page.
    """
    if "renderedPage" in unit:
        rendered_page = unit.get("renderedPage")
        return rendered_page if isinstance(rendered_page, int) and rendered_page >= 1 else None
    if extension == ".pdf":
        anchor_match = ANCHOR_PAGE_PATTERN.match(unit.get("anchor") or "")
        return int(anchor_match.group(1)) if anchor_match else unit_index + 1
    if extension in PRESENTATION_EXTENSIONS:
        return unit_index + 1
    return 1


def placement_numbers(placement: str | None, count: int) -> tuple[float, ...] | None:
    if not placement:
        return None
    parts = placement.split(",")
    if len(parts) != count:
        return None
    try:
        return tuple(float(part) for part in parts)
    except ValueError:
        return None


def rectangle_for(record: dict, extension: str) -> tuple[float, float, float, float] | None:
    """The record's placement as a rectangle in PDF points, for the formats that state one."""
    numbers = placement_numbers(record.get("placement"), 4)
    if numbers is None:
        return None
    if extension in PRESENTATION_EXTENSIONS:
        left, top, width, height = (number / EMU_PER_POINT for number in numbers)
        if width <= 0 or height <= 0:
            return None
        return (left, top, left + width, top + height)
    if extension == ".pdf":
        left, top, right, bottom = numbers
        return (left, top, right, bottom) if right > left and bottom > top else None
    return None


class StoredPictures:
    """sha256 → the picture bytes as the source document stores them, read lazily and only if needed."""

    def __init__(self, source_path: Path | None) -> None:
        self._source_path = source_path
        self._blobs: dict[str, bytes] | None = None

    def get(self, digest: str | None) -> bytes | None:
        if not digest:
            return None
        if self._blobs is None:
            self._blobs = self._read()
        return self._blobs.get(digest)

    def _read(self) -> dict[str, bytes]:
        if self._source_path is None or not self._source_path.exists():
            return {}
        extension = self._source_path.suffix.lower()
        if extension == ".pdf":
            return _stored_pdf_streams(self._source_path)
        if extension not in OFFICE_EXTENSIONS:
            return {}
        blobs: dict[str, bytes] = {}
        try:
            with zipfile.ZipFile(self._source_path) as package:
                for name in package.namelist():
                    if "/media/" not in name:
                        continue
                    try:
                        blob = package.read(name)
                    except Exception:  # noqa: BLE001 - one unreadable entry must not lose the others
                        continue
                    if blob:
                        blobs[hashlib.sha256(blob).hexdigest()] = blob
        except Exception:  # noqa: BLE001 - a package that will not open simply offers no fallback
            return {}
        return blobs


def _stored_pdf_streams(source_path: Path) -> dict[str, bytes]:
    """sha256 → the image stream **as stored**.

    `xref_stream_raw`, never `extract_image`, which re-encodes.
    """
    pymupdf = pymupdf_or_none()
    if pymupdf is None:
        return {}

    blobs: dict[str, bytes] = {}
    try:
        with pymupdf.open(source_path) as document:
            for xref in range(1, document.xref_length()):
                try:
                    if document.xref_get_key(xref, "Subtype")[1] != "/Image":
                        continue
                    blob = document.xref_stream_raw(xref)
                except Exception:  # noqa: BLE001 - an object that will not read offers no fallback
                    continue
                if blob:
                    blobs[hashlib.sha256(blob).hexdigest()] = blob
    except Exception:  # noqa: BLE001 - a PDF that will not open simply offers no fallback
        return {}
    return blobs


class WordDrawing:
    """One body drawing of a Word document: its stated box, and the bytes it points at if any."""

    def __init__(self, bytes_sha256: str | None, width: float | None, height: float | None) -> None:
        self.bytes_sha256 = bytes_sha256
        self.width = width
        self.height = height

    @property
    def is_raster(self) -> bool:
        return self.bytes_sha256 is not None

    @property
    def aspect(self) -> float | None:
        if not self.width or not self.height:
            return None
        return self.width / self.height


def word_body_drawings(source_path: Path | None) -> list[WordDrawing]:
    """Every body drawing's stated box, in document order; headers and footers are excluded."""
    if source_path is None or not source_path.exists():
        return []
    try:
        with zipfile.ZipFile(source_path) as package:
            body = ElementTree.fromstring(package.read("word/document.xml"))
            blobs = _word_blobs_by_relationship(package)
    except Exception:  # noqa: BLE001 - a package that will not open places nothing
        return []

    drawings: list[WordDrawing] = []
    extent_tag = f"{{{WORD_DRAWING_NAMESPACE}}}extent"
    blip_tag = f"{{{DRAWING_NAMESPACE}}}blip"
    embed_attribute = f"{{{RELATIONSHIPS_NAMESPACE}}}embed"
    wrapper_tags = {f"{{{WORD_DRAWING_NAMESPACE}}}inline", f"{{{WORD_DRAWING_NAMESPACE}}}anchor"}
    for element in body.iter():
        if element.tag not in wrapper_tags:
            continue
        blip = next(iter(element.iter(blip_tag)), None)
        blob = blobs.get(blip.get(embed_attribute) or "") if blip is not None else None
        width = height = None
        extent = element.find(extent_tag)
        if extent is not None:
            try:
                width = int(extent.get("cx") or 0) / EMU_PER_POINT
                height = int(extent.get("cy") or 0) / EMU_PER_POINT
            except ValueError:
                width = height = None
        drawings.append(WordDrawing(hashlib.sha256(blob).hexdigest() if blob else None, width or None, height or None))
    return drawings


def _word_blobs_by_relationship(package: zipfile.ZipFile) -> dict[str, bytes]:
    """Relationship id → the bytes of the part it names, for the body's own relationships."""
    try:
        relationships = ElementTree.fromstring(package.read("word/_rels/document.xml.rels"))
    except Exception:  # noqa: BLE001 - no relationships is the same as no resolvable picture
        return {}
    entries = set(package.namelist())
    blobs: dict[str, bytes] = {}
    for relationship in relationships.iter(f"{{{PACKAGE_RELATIONSHIPS_NAMESPACE}}}Relationship"):
        identifier, target = relationship.get("Id"), relationship.get("Target")
        if not identifier or not target:
            continue
        if target.startswith(("http:", "https:", "file:")):
            continue  # a linked picture: the document names a file it does not contain
        candidate = target.lstrip("/") if target.startswith("/") else os.path.normpath(os.path.join("word", target)).replace(os.sep, "/")
        if candidate not in entries:
            continue
        try:
            blobs[identifier] = package.read(candidate)
        except Exception:  # noqa: BLE001 - an unreadable part resolves to no bytes
            continue
    return blobs


def pdf_image_placements(document) -> list[dict]:
    """Every image placement in the PDF, in page order: `{page, rectangle}`."""
    placements: list[dict] = []
    try:
        for page_number, page in enumerate(document, start=1):
            for info in page.get_image_info():
                box = info.get("bbox")
                if box:
                    placements.append({"page": page_number, "rectangle": tuple(box)})
    except Exception:  # noqa: BLE001 - a PDF that will not walk places nothing; every record falls back
        return placements
    return placements


def pdf_drawing_clusters(document) -> list[dict]:
    """Every drawing cluster in the PDF, in page order: `{page, rectangle}`."""
    clusters: list[dict] = []
    try:
        for page_number, page in enumerate(document, start=1):
            # `.x0`/`.y1` are PyMuPDF's attribute names.
            for rectangle in page.cluster_drawings():
                clusters.append({"page": page_number,
                                 "rectangle": (rectangle.x0, rectangle.y0, rectangle.x1, rectangle.y1)})
    except Exception:  # noqa: BLE001 - as above
        return clusters
    return clusters


def _box_of(placement: dict) -> tuple[float, float]:
    left, top, right, bottom = placement["rectangle"]
    return abs(right - left), abs(bottom - top)


def match_by_placed_box(drawings: list[WordDrawing], placements: list[dict]) -> dict[int, dict]:
    """Drawing index → the image placement it is, greedy in document order over page order.

    A drawing that matches nothing stays unmatched: a crop of the wrong picture is worse than bytes.
    """
    assigned: dict[int, dict] = {}
    consumed: set[int] = set()
    for index, drawing in enumerate(drawings):
        if drawing.width is None or drawing.height is None:
            continue
        for position, placement in enumerate(placements):
            if position in consumed:
                continue
            placed_width, placed_height = _box_of(placement)
            if abs(placed_width - drawing.width) <= PLACED_BOX_TOLERANCE_POINTS and abs(placed_height - drawing.height) <= PLACED_BOX_TOLERANCE_POINTS:
                consumed.add(position)
                assigned[index] = placement
                break
    return assigned


def match_by_order_and_aspect(drawings: list[WordDrawing], clusters: list[dict]) -> dict[int, dict]:
    """Drawing index → a drawing cluster, taken in order and accepted when the aspect agrees. Unmeasured."""
    assigned: dict[int, dict] = {}
    consumed: set[int] = set()
    for index, drawing in enumerate(drawings):
        aspect = drawing.aspect
        if aspect is None:
            continue
        for position, cluster in enumerate(clusters):
            if position in consumed:
                continue
            cluster_width, cluster_height = _box_of(cluster)
            if not cluster_width or not cluster_height:
                continue
            if abs(cluster_width / cluster_height - aspect) / aspect <= VECTOR_ASPECT_TOLERANCE:
                consumed.add(position)
                assigned[index] = cluster
                break
    return assigned


def crop_scale_for(width_points: float, height_points: float) -> float:
    """Pixels per point: enough for `PICTURE_CROP_MIN_WIDTH`, never past the long-edge cap."""
    return min(PICTURE_CROP_MIN_WIDTH / width_points, PICTURE_CROP_MAX_WIDTH / max(width_points, height_points))


def write_crop(document, page_number: int, rectangle: tuple, destination: Path) -> bool:
    """Render one rectangle of one page into `destination`. False when nothing could be rendered."""
    pymupdf = pymupdf_or_none()
    if pymupdf is None:
        return False
    try:
        if page_number < 1 or page_number > document.page_count:
            return False
        page = document[page_number - 1]
        clip = pymupdf.Rect(*rectangle) & page.rect
        if clip.is_empty or clip.width <= 0 or clip.height <= 0:
            return False
        pixmap = page.get_pixmap(clip=clip, dpi=round(crop_scale_for(clip.width, clip.height) * POINTS_PER_INCH))
        if not pixmap.width or not pixmap.height:
            return False
        save_atomically(destination, lambda temporary_path: pixmap.save(temporary_path))
    except Exception:  # noqa: BLE001 - a page that will not render is this record's reason, not a stop
        return False
    return True


def write_bytes_as_png(blob: bytes, destination: Path) -> bool:
    """Decode the stored bytes and write them as PNG. False for a format Pillow cannot open."""
    image_module = pillow_image_or_none()
    if image_module is None:
        return False
    try:
        with image_module.open(io.BytesIO(blob)) as image:
            # Keep transparency where the picture has it; add no channel it never had.
            converted = image.convert("RGBA" if image.mode in ("RGBA", "LA", "PA") else "RGB")
            save_atomically(destination, lambda temporary_path: converted.save(temporary_path, format="PNG"))
    except Exception:  # noqa: BLE001 - EMF/WMF and every other undecodable format land here
        return False
    return True


def document_extension(extraction_folder: Path, source_path: Path | None) -> str:
    """The document's own extension, which the extraction folder's name carries by design."""
    return (extraction_folder.suffix or (source_path.suffix if source_path else "")).lower()


def crop_source_for(extraction_folder: Path, extension: str, source_path: Path | None) -> Path | None:
    """The PDF a crop is rendered from, or None when this document has none."""
    if extension == ".pdf":
        return source_path if source_path is not None and source_path.exists() else None
    converted = extraction_folder / PAGES_DIRECTORY_BASENAME / CONVERTED_PDF_BASENAME
    return converted if converted.exists() else None


def word_assignment_for(
    placed_records: list[tuple[dict, dict, int]],
    source_path: Path | None,
    crop_document,
) -> dict[int, dict]:
    """Record index → the PDF placement it is, for a Word document.

    Aligned on the stored-bytes hash rather than the index, since a drawing may have no record; vector
    records have no hash and are walked in their own order.
    """
    drawings = word_body_drawings(source_path)
    if not drawings or crop_document is None:
        return {}

    raster_assignment = match_by_placed_box(drawings, pdf_image_placements(crop_document))
    vector_drawings = [(index, drawing) for index, drawing in enumerate(drawings) if not drawing.is_raster]
    vector_assignment: dict[int, dict] = {}
    if vector_drawings:
        by_position = match_by_order_and_aspect([drawing for _, drawing in vector_drawings], pdf_drawing_clusters(crop_document))
        vector_assignment = {vector_drawings[position][0]: cluster for position, cluster in by_position.items()}

    assignment: dict[int, dict] = {}
    next_raster, next_vector = 0, 0
    for record_index, (record, _, _) in enumerate(placed_records):
        if record_is_raster(record):
            wanted = record_bytes_hash(record)
            for candidate in range(next_raster, len(drawings)):
                if drawings[candidate].bytes_sha256 == wanted:
                    next_raster = candidate + 1
                    if candidate in raster_assignment:
                        assignment[record_index] = raster_assignment[candidate]
                    break
        elif next_vector < len(vector_drawings):
            drawing_index = vector_drawings[next_vector][0]
            next_vector += 1
            if drawing_index in vector_assignment:
                assignment[record_index] = vector_assignment[drawing_index]
    return assignment


def write_one_record(
    *,
    record: dict,
    unit: dict,
    unit_index: int,
    record_index: int,
    extension: str,
    crop_document,
    crop_unavailable_reason: str | None,
    word_assignment: dict[int, dict],
    stored: StoredPictures,
    has_source: bool,
    bytes_already_written: bool,
    destination: Path,
    key: str,
) -> RecordOutcome:
    """One eligible record: the crop where there is one, the bytes where the table says so."""
    is_raster = record_is_raster(record)

    def fall_back(reason: str) -> RecordOutcome:
        if not is_raster:
            return RecordOutcome(key, None, reason)
        if bytes_already_written:
            # Another placement already wrote the bytes; this one is still tried in case it can be cropped.
            return RecordOutcome(key, None, "already-written")
        if not has_source:
            return RecordOutcome(key, None, "no-source")
        blob = stored.get(record_bytes_hash(record))
        if not blob:
            # A PDF's pictures are reachable only through PyMuPDF, so the reason stays `no-pymupdf`.
            return RecordOutcome(key, None, "no-bytes" if crop_unavailable_reason != "no-pymupdf" else "no-pymupdf")
        if not write_bytes_as_png(blob, destination):
            return RecordOutcome(key, None, "undecodable-bytes" if pillow_image_or_none() is not None else "no-pillow")
        return RecordOutcome(key, "bytes", reason)

    if extension in WORKBOOK_EXTENSIONS:
        return fall_back("workbook")
    if crop_unavailable_reason is not None:
        return fall_back(crop_unavailable_reason)

    if extension in WORD_EXTENSIONS:
        placement = word_assignment.get(record_index)
        if placement is None:
            return fall_back("unmatched")
        if write_crop(crop_document, placement["page"], placement["rectangle"], destination):
            return RecordOutcome(key, "crop", "placement-rendered")
        return fall_back("render-failed")

    rectangle = rectangle_for(record, extension)
    if rectangle is None:
        return fall_back("no-placement")
    page_number = rendered_page_of(unit, extension, unit_index)
    if page_number is None:
        return fall_back("no-rendered-page")
    if write_crop(crop_document, page_number, rectangle, destination):
        return RecordOutcome(key, "crop", "placement-rendered")
    return fall_back("render-failed")


def run(extraction_folder: Path, source_path: Path | None, floor: float) -> list[RecordOutcome]:
    with open(extraction_folder / EXTRACTION_SIDECAR_BASENAME, encoding="utf-8") as handle:
        sidecar = json.load(handle)
    extension = document_extension(extraction_folder, source_path)
    pictures_directory = extraction_folder / PICTURES_DIRECTORY_BASENAME
    crop_source = crop_source_for(extraction_folder, extension, source_path)

    placed_records: list[tuple[dict, dict, int]] = []
    for unit_index, unit in enumerate(sidecar.get("units") or []):
        for record in unit.get("pictureRecords") or []:
            placed_records.append((record, unit, unit_index))
    if not placed_records:
        return []

    pymupdf = pymupdf_or_none()

    crop_document = None
    try:
        if pymupdf is not None and crop_source is not None:
            try:
                crop_document = pymupdf.open(crop_source)
            except Exception:  # noqa: BLE001 - a PDF that will not open leaves every record its fallback
                crop_document = None
        # Why no crop is possible from here, or None: the document (no crop source) or the machine (no PyMuPDF).
        crop_unavailable_reason = None
        if pymupdf is None:
            crop_unavailable_reason = "no-pymupdf"
        elif crop_document is None:
            crop_unavailable_reason = "no-crop-source"
        word_assignment = word_assignment_for(placed_records, source_path, crop_document) if extension in WORD_EXTENSIONS else {}
        stored = StoredPictures(source_path)

        outcomes: list[RecordOutcome] = []
        # A crop finishes a key; bytes only stop themselves being written twice.
        keys_written_as_crop: set[str] = set()
        keys_written_as_bytes: set[str] = set()
        for record_index, (record, unit, unit_index) in enumerate(placed_records):
            key = record_key(record)
            if not key:
                outcomes.append(RecordOutcome("", None, "no-key"))
                continue
            if record.get("furniture"):
                outcomes.append(RecordOutcome(key, None, "furniture"))
                continue
            coverage = record.get("coverage")
            if isinstance(coverage, (int, float)) and coverage < floor and not unit_is_high_layout_risk(unit):
                outcomes.append(RecordOutcome(key, None, "below-floor"))
                continue
            if key in keys_written_as_crop:
                outcomes.append(RecordOutcome(key, None, "already-written"))
                continue
            outcome = write_one_record(
                record=record,
                unit=unit,
                unit_index=unit_index,
                record_index=record_index,
                extension=extension,
                crop_document=crop_document,
                crop_unavailable_reason=crop_unavailable_reason,
                word_assignment=word_assignment,
                stored=stored,
                has_source=source_path is not None and source_path.exists(),
                bytes_already_written=key in keys_written_as_bytes,
                destination=pictures_directory / f"{key}.png",
                key=key,
            )
            # A crop overwrites bytes an earlier placement left at the same destination.
            if outcome.written == "crop":
                keys_written_as_crop.add(key)
            elif outcome.written == "bytes":
                keys_written_as_bytes.add(key)
            outcomes.append(outcome)
        return outcomes
    finally:
        if crop_document is not None:
            crop_document.close()


def main() -> None:
    argument_parser = argparse.ArgumentParser(add_help=False)
    argument_parser.add_argument("folder")
    argument_parser.add_argument("--source")
    argument_parser.add_argument("--floor", type=float, default=DEFAULT_PICTURE_COVERAGE_FLOOR)
    arguments = argument_parser.parse_args()

    extraction_folder = Path(arguments.folder)
    source_path = Path(arguments.source) if arguments.source else None
    try:
        outcomes = run(extraction_folder, source_path, arguments.floor)
    except OSError as error:
        # Any unreadable sidecar is the caller's failure, the only non-zero exit.
        print(f"[error] cannot read {EXTRACTION_SIDECAR_BASENAME} in {extraction_folder}: "
              f"{type(error).__name__}: {error}", file=sys.stderr)
        sys.exit(1)
    except json.JSONDecodeError as error:
        print(f"[error] {EXTRACTION_SIDECAR_BASENAME} in {extraction_folder} is not readable JSON: {error}", file=sys.stderr)
        sys.exit(1)
    for outcome in outcomes:
        print(outcome.as_line())


if __name__ == "__main__":
    main()
