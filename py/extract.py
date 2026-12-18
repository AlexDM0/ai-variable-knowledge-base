#!/usr/bin/env python3
"""Text extraction for a vkb knowledge base.

Reads documents from the working copy (--docs-root) and writes, per document, a folder
<kb-root>/_extracted/<relpath>/ holding `text.txt` and the `meta.json` sidecar. Supports: pptx,
pptm, docx, docm, pdf, xlsx, msg. Other types are recorded but not extracted.

Usage (always via the vkb venv):
    python extract.py --docs-root <copy> --kb-root <kb> <relpath> [...]   # specific files
    python extract.py --docs-root <copy> --kb-root <kb> --all            # (re-)extract all
    python extract.py --docs-root <copy> --kb-root <kb> --missing        # only not-yet-extracted
    python extract.py ... --ignored-paths <file>                          # skip labelled documents

--ignored-paths is a UTF-8 file with one corpus-relative POSIX path per line; listed documents are
treated as absent. A file rather than arguments because command-line length is capped.

The scaffolding this tool prepends (slide/sheet markers, email headers) is always English. The
"=== Slide N ===" marker is a parsing contract with the TypeScript chunker and must not change.

The sidecar is derived, never authoritative. Its `language` and `render` fields are written by the
TypeScript side and preserved here on merge.
"""
import argparse
import hashlib
import html
import json
import posixpath
import re
import subprocess
import sys
import unicodedata
import warnings
import xml.etree.ElementTree as ElementTree
import zipfile
from pathlib import Path

# The caller reads this stream as UTF-8 on every platform, and line by line for its progress line.
sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
sys.stderr.reconfigure(encoding="utf-8")

argument_parser = argparse.ArgumentParser(add_help=False)
argument_parser.add_argument("--docs-root", required=True)
argument_parser.add_argument("--kb-root", required=True)
argument_parser.add_argument("--all", action="store_true", dest="all_docs")
argument_parser.add_argument("--missing", action="store_true")
argument_parser.add_argument("--ignored-paths")
# Off by default: `vkb sync` would print it for nearly every document it extracts.
argument_parser.add_argument("--report-changed-text", action="store_true")
argument_parser.add_argument("targets", nargs="*")
arguments = argument_parser.parse_args()

DOCS_ROOT = Path(arguments.docs_root)
KB = Path(arguments.kb_root)
EXTRACTED = KB / "_extracted"

# Kept in step with py/sync.py's SKIP_NAMES and EXCLUDED_NAMES in lib/corpus/Mirror.ts.
SKIP_NAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}
SUPPORTED = {".pptx", ".pptm", ".docx", ".docm", ".pdf", ".xlsx", ".msg"}

# Bumped whenever the output changes enough that an older extraction is worth redoing; `vkb status`
# reports stale extractions. Kept in step with EXTRACTOR_VERSION in
# lib/content/extraction/ExtractionMeta.ts.
EXTRACTOR_VERSION = 13
# Bumped only when the sidecar's shape changes incompatibly; additive fields bump EXTRACTOR_VERSION.
SIDECAR_SCHEMA_VERSION = 1

EXTRACTION_TEXT_BASENAME = "text.txt"
SIDECAR_BASENAME = "meta.json"

# Below this many characters an anchor's text layer carries essentially nothing, whatever the page shows.
NEAR_EMPTY_TEXT_CHARACTERS = 40

# --- ranking a picture: decoration, or the content itself ---
# The `picture` flag is never removed, only ranked. Demotion needs POSITIVE evidence of decoration
# (small AND repeated), never the absence of evidence.

# At or below this share of the unit's area a picture is small enough to be furniture.
DECORATIVE_PICTURE_COVERAGE = 0.06

# How many units of one document a small picture must recur on to read as furniture. A count, not a
# share, because templates are often applied per section.
TEMPLATE_PICTURE_REPEATS_ON_UNITS = 3

# At or above this share of the unit's area a picture IS the unit.
SUBSTANTIAL_PICTURE_COVERAGE = 0.15

# --- identity: what one picture's key is taken over ---
# How much of a picture's area a shape must cover to count as drawn over it: only a floor against
# corner touches; `_shapes_drawn_over` does the real discrimination.
PICTURE_OVERLAY_MIN_AREA_FRACTION = 0.02

# A placement whose aspect deviates from the image's pixel aspect by more than this was clipped or
# stretched, so the placed size joins the key. Not 0, because PDF matrices are rounded floats.
PDF_PLACEMENT_ASPECT_TOLERANCE = 0.02

# Path coordinates are rounded to this before hashing, so a re-saved PDF keeps the same key.
PICTURE_PATH_ROUNDING_POINTS = 0.5

# How far apart two drawn regions may sit and still be one picture, in points: the gap a chart
# leaves between plot, legend and title, without merging a page of table rules into one region.
PDF_DRAWING_MERGE_TOLERANCE_POINTS = 18

# A noise cut, not the describing floor: smaller merged regions are rules, bullets or borders.
PDF_DRAWING_REGION_FLOOR = 0.005

# Shapes whose tops differ by less than this read as one visual row, left to right. A tolerance from
# the row's first shape, not a grid: quantising splits boxes straddling a band boundary.
ROW_BAND_TOLERANCE_EMU = 457200

# A sidecar is read whole by an agent, so every list in it is capped; `truncated` and the `*Omitted`
# counts say what was left out.
MAX_TABLE_ROWS = 200
MAX_TABLE_COLUMNS = 50
MAX_TABLES_PER_DOCUMENT = 100

# A stall guard for every poppler call, not a performance setting. A timed-out extraction fails and
# `--missing` retries it.
PDF_TOOL_TIMEOUT_SECONDS = 30

# The line a hidden slide or sheet carries directly under its anchor marker. Its own line because the
# markers are a parsing contract (`SLIDE_MARKER` is `$`-anchored). It states only what the document
# says; whether a page was rendered is the sidecar's `renderedPage`.
HIDDEN_SLIDE_NOTICE = "[hidden slide — not shown when the deck is presented]"
HIDDEN_SHEET_NOTICE = "[hidden sheet — not shown when the workbook is opened]"
VERY_HIDDEN_SHEET_NOTICE = "[very hidden sheet — reachable only from the VBA editor]"

MAX_EMPHASIS_SPANS = 120
MAX_EMPHASIS_SPAN_CHARACTERS = 300
# What Word writes for text that is simply not coloured; recording it would bury the real colours.
UNMARKED_TEXT_COLOURS = {"auto", "000000"}

# Links are deduplicated before the cap. Every cap is prefixed with its format so two formats' caps
# cannot silently shadow one another.
MAX_DOCX_COMMENTS = 200
MAX_DOCX_COMMENT_CHARACTERS = 1000
MAX_COMMENT_ANCHOR_CHARACTERS = 300
MAX_DOCX_LINKS = 300
MAX_HEADINGS = 200
MAX_CHARTS_PER_DOCUMENT = 100
MAX_CHART_PLOTS = 8
MAX_CHART_SERIES = 24
# One cap for categories and values alike: truncating them differently would misalign the lists.
MAX_CHART_POINTS = 200
MAX_CHART_LABEL_CHARACTERS = 200
# --- spreadsheets: what a workbook hides, and what its numbers mean ---
# A workbook is never rendered, so the sidecar is its only record of hidden sheets, rows and columns
# and of the number formats the `.txt` loses (a percentage arrives as 0.0685…). See `extract_xlsx`.

# Caps the listed hidden runs per sheet; the counts stay exact.
MAX_HIDDEN_RANGES_PER_SHEET = 200

# `hidden="true"` is legal OOXML too.
HIDDEN_ATTRIBUTE_VALUES = {"1", "true"}

# A column's dominant mask is reported only when this share of its cells agree; see
# `_dominant_column_formats`.
LOWEST_DOMINANT_FORMAT_SHARE = 0.6

# Deliberately wider than MAX_TABLE_COLUMNS: the `.txt` carries every column.
MAX_FORMAT_SCAN_COLUMNS = 1024

# --- spreadsheets: the charts a workbook draws, and the ranges behind them ---
# Records the chart's `<c:f>` range references, never its cached values: the cells are already in the
# `.txt`, and a second copy would go stale. `references[].sheet` joins to `spreadsheet.sheets[].name`.
MAX_XLSX_CHARTS = 200
MAX_XLSX_CHART_REFERENCES = 100

# --- spreadsheets: colour used as content ---
# A fill can be a cell's only content. Only an `rgb` fill yields a hex; theme/indexed colours are
# recorded as unresolved rather than computed. Conditional formats are recorded as rules, never
# evaluated. Furniture is excluded; see `_xlsx_fill_role`.

# A fill painting at least this many cells per row, averaged over its rows, is furniture (a band);
# fewer is a mark. Errs towards keeping marks.
XLSX_FILL_BANDING_CELLS_PER_ROW = 3

# White fill marks nothing a reader can see. Alpha has already been dropped.
XLSX_BACKGROUND_FILL_COLOURS = {"FFFFFF"}

MAX_XLSX_FILL_PALETTE = 60
MAX_XLSX_FILL_CELLS = 1000

MAX_XLSX_CONDITIONAL_FORMATS = 100
MAX_XLSX_CONDITIONAL_FORMAT_FORMULA_CHARACTERS = 300
# Deck reviewer comments are capped like `tables`, with a count of what was refused.
MAX_PPTX_COMMENTS = 200
MAX_PPTX_COMMENT_REPLIES = 20
# A comment exists nowhere else in the knowledge base, so it is truncated far later than an emphasis span.
MAX_PPTX_COMMENT_CHARACTERS = 1000
# Workbook cell comments. Replies nest inside their thread and have their own cap, so one runaway
# thread cannot spend the whole budget.
MAX_XLSX_COMMENTS = 200
MAX_XLSX_COMMENT_REPLIES = 20
MAX_XLSX_COMMENT_CHARACTERS = 1000
MAX_PDF_LINKS = 300
# The url is never truncated: a shortened url looks resolvable and is not.
MAX_LINK_TEXT_CHARACTERS = 200
MAX_OUTLINE_ITEMS = 500
MAX_OUTLINE_TITLE_CHARACTERS = 300

# A PDF link target on this many distinct pages is furniture (a header logo), as with
# TEMPLATE_PICTURE_REPEATS_ON_UNITS.
TEMPLATE_LINK_REPEATS_ON_PAGES = 3


def is_skippable(path: Path) -> bool:
    return path.name in SKIP_NAMES or path.name.startswith("~$") or path.name.startswith(".")


def _layout_risk_priority(flags: list[str], charts: int, diagrams: int, tables: int,
                          own_pictures: int, own_coverage: float) -> str:
    """Where one unit belongs in the reading order of a verification pass.

    `own_pictures` counts the pictures this unit does NOT share with the rest of the document, and
    `own_coverage` is the largest of their coverages. Every step down the ladder needs a reason:

    - `high`   — something here carries what the text layer cannot: a chart or SmartArt, a picture
                 large enough to be the unit, or a near-empty text layer with a graphic of its own. A
                 chart stays `high` even with its values in the sidecar: which item each number
                 belongs to is usually only in the rendering.
    - `medium` — flagged, and the evidence points neither way: a small picture of its own, a table,
                 or a near-empty text layer with nothing identifiable on the unit.
    - `low`    — flagged only by furniture: every picture recurs across the document at ornament
                 size, there is no chart, diagram or table, and the text layer is healthy.
    - `none`   — no flags. Says nothing about the unit beyond that nothing was detected.

    A near-empty text layer with no detected graphic is `medium`: the extractor knows nothing about the
    unit, which is not the same as knowing it is decorative. Text density is never a demoter.

    KNOWN GAP, at every level: **vector-drawn content still carries no flag.** A PDF chart drawn as
    paths has a `kind: "vector"` picture record, but `pictures`, `flags` and this ladder count rasters
    only. So `low` and `none` mean "nothing was detected here", never "nothing is here", and no
    consumer may read them as a clearance.
    """
    if not flags:
        return "none"
    if charts or diagrams:
        return "high"
    near_empty_text = "near-empty-text" in flags
    if near_empty_text and (tables or own_pictures):
        return "high"
    if own_pictures and own_coverage >= SUBSTANTIAL_PICTURE_COVERAGE:
        return "high"
    if own_pictures or tables or near_empty_text:
        return "medium"
    return "low"


class Extraction:
    """One document's extraction: the text for `text.txt`, plus what the sidecar records.

    `units` is one entry per citable anchor, in document order; a document with no anchors (Word, an
    e-mail) has a single entry whose `anchor` is null.
    """

    def __init__(self, text: str, anchor_unit: str | None = None, sheet_names: list[str] | None = None):
        self.text = text
        self.anchor_unit = anchor_unit  # "slide" | "page" | "sheet" | None
        self.sheet_names = sheet_names or []
        self.units: list[dict] = []
        self.tables: list[dict] = []
        # Throughout: None means "this extractor does not look" and omits the key from the sidecar, which
        # is different from "looked, found none" (`[]`).
        self.headers: list[str] | None = None
        self.footers: list[str] | None = None
        # Tracked changes: an insertion's text is inline in `self.text`; a deletion appears only here.
        self.tracked_changes: dict | None = None
        self.emphasis: dict | None = None
        # Reviewer comments stay out of the flowing text: they are conversation about the content.
        self.comments: list[dict] | None = None
        # Hyperlink targets, `{targets, omitted, intraDocumentJumps}`, the same shape for `.docx` and `.pdf`.
        self.links: dict | None = None
        self.headings: list[dict] | None = None
        self.comments_omitted = 0
        self.headings_omitted = 0
        self.charts: list[dict] | None = None
        self.charts_omitted = 0
        # A deck's SmartArt nodes and edges. Unlike charts, SmartArt text is also emitted into the text.
        self.diagrams: list[dict] | None = None
        self.diagrams_omitted = 0
        # Diagram frames whose data part could not be read; their words are missing from the text.
        self.diagrams_unreadable = 0
        self.spreadsheet: dict | None = None
        # Comments are kept out of the emitted text, for every format.
        self.comments_unreadable = 0
        self.outline: dict | None = None
        # Tables the per-document cap refused.
        self.tables_omitted = 0
        # False only for an untagged PDF: its tables are drawn lines, so it must not say "looked, found none".
        self.tables_examined = True
        # Per unit, parallel to `units`: `(placement key, coverage)` pairs for `rank_layout_risk`. Not
        # written to the sidecar.
        self.unit_picture_placements: list[list[tuple[str, float | None]]] = []

    def add_unit(
        self,
        anchor: str | None,
        text_characters: int,
        charts: int = 0,
        pictures: int | None = 0,
        tables: int = 0,
        diagrams: int = 0,
        picture_placements: list[tuple[str, float | None]] | None = None,
        picture_records: list[dict] | None = None,
        hidden: bool | None = None,
        rendered_page: int | None = None,
    ) -> None:
        """Record one unit.

        `picture_placements` are `(key, coverage)` pairs, where the key identifies the same picture in the
        same spot across units; a format with no geometry passes none, so nothing is ranked as furniture.
        `pictures` is None when nothing could count them, which is never read as zero.
        `picture_records` and `hidden` follow the "None means this extractor does not look" rule: pass a
        value (even an empty list) and the key lands on the unit; pass nothing and it does not appear.
        `hidden` also adds `renderedPage`.
        """
        flags = []
        if charts:
            flags.append("chart")
        if pictures:
            flags.append("picture")
        if diagrams:
            flags.append("diagram")
        if tables:
            flags.append("table")
        if text_characters < NEAR_EMPTY_TEXT_CHARACTERS:
            flags.append("near-empty-text")
        unit = {
            "anchor": anchor,
            "textCharacters": text_characters,
            "charts": charts,
            "pictures": pictures,
            "diagrams": diagrams,
            "tables": tables,
            "flags": flags,
        }
        if hidden is not None:
            unit["hidden"] = hidden
            unit["renderedPage"] = rendered_page
        if picture_records is not None:
            unit["pictureRecords"] = list(picture_records)
        self.units.append(unit)
        self.unit_picture_placements.append(list(picture_placements or []))

    def rank_layout_risk(self) -> None:
        """Fill in `pictureCoverage`, `templatePictures`, `layoutRiskPriority` and every record's `furniture`.

        Needs the whole document at once; idempotent.
        """
        self._mark_furniture_records()
        units_holding_key: dict[str, int] = {}
        for placements in self.unit_picture_placements:
            for key in {key for key, _ in placements}:
                units_holding_key[key] = units_holding_key.get(key, 0) + 1
        # A document without anchors has one unit, so count recurrences WITHIN it instead. Keyed on
        # `anchor_unit is None`, not on one unit, so a one-slide deck is not demoted by it.
        if self.anchor_unit is None and len(self.unit_picture_placements) == 1:
            for key, _ in self.unit_picture_placements[0]:
                units_holding_key[key] = units_holding_key.get(key, 0) + 1
            for key in list(units_holding_key):
                # Occurrences, not occurrences plus the first loop's count.
                units_holding_key[key] -= 1
        for unit, placements in zip(self.units, self.unit_picture_placements):
            template_pictures = 0
            largest_coverage: float | None = None
            largest_own_coverage = 0.0
            for key, coverage in placements:
                if coverage is not None:
                    largest_coverage = coverage if largest_coverage is None else max(largest_coverage, coverage)
                # An unmeasured picture is never furniture: None is not a small number.
                is_template = (
                    coverage is not None
                    and coverage <= DECORATIVE_PICTURE_COVERAGE
                    and units_holding_key.get(key, 0) >= TEMPLATE_PICTURE_REPEATS_ON_UNITS
                )
                if is_template:
                    template_pictures += 1
                elif coverage is not None:
                    largest_own_coverage = max(largest_own_coverage, coverage)
            # `null`, never 0.0, when nothing here could be measured.
            unit["pictureCoverage"] = None if largest_coverage is None else round(largest_coverage, 4)
            unit["templatePictures"] = template_pictures
            unit["layoutRiskPriority"] = _layout_risk_priority(
                flags=unit["flags"],
                charts=unit["charts"],
                diagrams=unit["diagrams"],
                tables=unit["tables"],
                # No picture count means nothing to subtract furniture from; ranked on what is known.
                own_pictures=0 if unit["pictures"] is None else unit["pictures"] - template_pictures,
                own_coverage=largest_own_coverage,
            )

    def _mark_furniture_records(self) -> None:
        """Write the per-document furniture rule onto every picture record: small AND repeated.

        Counted over the record's key, where `templatePictures` counts over the placement key. An
        unmeasured picture is never furniture.
        """
        units_holding_key: dict[str, int] = {}
        records_per_unit = [unit.get("pictureRecords") or [] for unit in self.units]
        for records in records_per_unit:
            for key in {record["sha256"] for record in records}:
                units_holding_key[key] = units_holding_key.get(key, 0) + 1
        # As in `rank_layout_risk`: without anchors, count recurrences within the one unit.
        if self.anchor_unit is None and len(records_per_unit) == 1:
            units_holding_key = {}
            for record in records_per_unit[0]:
                units_holding_key[record["sha256"]] = units_holding_key.get(record["sha256"], 0) + 1
        for records in records_per_unit:
            for record in records:
                coverage = record.get("coverage")
                record["furniture"] = (
                    coverage is not None
                    and coverage <= DECORATIVE_PICTURE_COVERAGE
                    and units_holding_key.get(record["sha256"], 0) >= TEMPLATE_PICTURE_REPEATS_ON_UNITS
                )

    def add_table(self, anchor: str | None, rows) -> None:
        """Record one table structurally. Rows and columns beyond the caps are dropped, not summarized.

        The caps are applied while iterating `rows`, so a huge sheet is never materialised.
        """
        if len(self.tables) >= MAX_TABLES_PER_DOCUMENT:
            self.tables_omitted += 1
            return
        kept: list[list[str]] = []
        row_count = 0
        column_count = 0
        for row in rows:
            row_count += 1
            column_count = max(column_count, len(row))
            if len(kept) < MAX_TABLE_ROWS:
                kept.append(list(row[:MAX_TABLE_COLUMNS]))
        self.tables.append({
            "anchor": anchor,
            "index": len(self.tables) + 1,
            "rowCount": row_count,
            "columnCount": column_count,
            "truncated": row_count > MAX_TABLE_ROWS or column_count > MAX_TABLE_COLUMNS,
            "rows": kept,
        })

    def add_chart(self, anchor: str | None, chart: dict) -> None:
        """Record one chart, or count it as omitted once the per-document cap is reached."""
        if self.charts is None:
            self.charts = []
        if len(self.charts) >= MAX_CHARTS_PER_DOCUMENT:
            self.charts_omitted += 1
            return
        self.charts.append({"anchor": anchor, "index": len(self.charts) + 1, **chart})

    def add_diagram(self, anchor: str | None, diagram: dict) -> None:
        """Record one SmartArt diagram, or count it as omitted at the per-document cap."""
        if self.diagrams is None:
            self.diagrams = []
        if len(self.diagrams) >= MAX_PPTX_DIAGRAMS_PER_DOCUMENT:
            self.diagrams_omitted += 1
            return
        self.diagrams.append({"anchor": anchor, "index": len(self.diagrams) + 1, **diagram})


# --- PowerPoint ---
# Shapes are emitted in approximate visual order rather than XML order, which is edit history. It
# is only approximate, so pairing claims still need the rendered page.


def _shape_position(shape) -> tuple[int, int]:
    """Where a shape sits, in EMU from the top-left of the slide; the origin when the deck states none.

    python-pptx already inherits positions from the layout and master.
    """
    try:
        return (shape.top or 0, shape.left or 0)
    except Exception:  # noqa: BLE001 - a shape python-pptx cannot measure still has its text read
        return (0, 0)


def _in_reading_order(shapes) -> list:
    """Top to bottom in rows, left to right within a row; XML order breaks every remaining tie."""
    # `xml_index` is unique, so the comparison never reaches the unorderable shape.
    positioned = sorted((_shape_position(shape), xml_index, shape) for xml_index, shape in enumerate(shapes))
    rows: list[tuple[int, list]] = []
    for (top, left), xml_index, shape in positioned:
        if rows and top - rows[-1][0] <= ROW_BAND_TOLERANCE_EMU:
            rows[-1][1].append((left, xml_index, shape))
        else:
            rows.append((top, [(left, xml_index, shape)]))
    ordered = []
    for _, row in rows:
        row.sort(key=lambda entry: (entry[0], entry[1]))
        ordered.extend(shape for _, _, shape in row)
    return ordered


def _is_group(shape) -> bool:
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    try:
        return shape.shape_type == MSO_SHAPE_TYPE.GROUP
    except Exception:  # noqa: BLE001 - python-pptx raises on graphic frames it has no enum for
        return False


def _is_picture(shape) -> bool:
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    try:
        return shape.shape_type in (MSO_SHAPE_TYPE.PICTURE, MSO_SHAPE_TYPE.LINKED_PICTURE)
    except Exception:  # noqa: BLE001
        return False


def _slide_is_hidden(slide) -> bool:
    """Whether the deck marks this slide "do not show" — `<p:sld show="0">` (an xsd:boolean).

    LibreOffice does not export hidden slides, so this decides which rendered page each slide is.
    """
    try:
        return slide._element.get("show") in ("0", "false")
    except Exception:  # noqa: BLE001 - a slide whose attributes cannot be read is not hiding itself
        return False


def _is_diagram(shape) -> bool:
    """SmartArt: a graphic frame whose `a:graphicData/@uri` names the diagram namespace.

    Read off the XML because `shape_type` raises for these frames in some python-pptx versions, and
    not by searching the XML for "/diagram", which matches a shape's name.
    """
    try:
        if not shape._element.tag.endswith("}graphicFrame"):
            return False
        graphic_data = shape._element.find(f".//{_tag(DRAWING_NAMESPACE, 'graphicData')}")
        return graphic_data is not None and graphic_data.get("uri") == PPTX_DIAGRAM_NAMESPACE
    except Exception:  # noqa: BLE001
        return False


# Identity mapping from a shape tree's coordinate space to the slide's; groups compose onto it.
SLIDE_COORDINATE_SPACE = (0.0, 0.0, 1.0, 1.0)


def _group_child_coordinate_space(group_shape, parent_space: tuple | None) -> tuple | None:
    """Compose `parent_space` with this group's child→parent mapping, or None if it cannot be read.

    A child point q maps to `off + (q - chOff) * (ext / chExt)` in the parent. Rotation and flips are
    ignored: they change neither area nor `off`/`ext`. None for no transform or an empty child window.
    """
    if parent_space is None:
        return None
    parent_offset_x, parent_offset_y, parent_scale_x, parent_scale_y = parent_space
    try:
        # Read CT_GroupShape.xfrm, never `.chOff`/`.chExt`: those are get-or-add accessors that would write
        # into the document being read.
        transform = group_shape._element.xfrm
        if transform is None:
            return None
        own_offset, own_extent = transform.off, transform.ext
        child_offset, child_extent = transform.chOff, transform.chExt
        if own_offset is None or own_extent is None or child_offset is None or child_extent is None:
            return None
        # Required attributes raise when absent, so they are read inside the guard.
        child_width, child_height = child_extent.cx, child_extent.cy
        if not child_width or not child_height:
            return None
        scale_x = parent_scale_x * own_extent.cx / child_width
        scale_y = parent_scale_y * own_extent.cy / child_height
        return (
            parent_offset_x + parent_scale_x * own_offset.x - scale_x * child_offset.x,
            parent_offset_y + parent_scale_y * own_offset.y - scale_y * child_offset.y,
            scale_x,
            scale_y,
        )
    except Exception:  # noqa: BLE001 - a group python-pptx cannot read states no placement
        return None


def _picture_record(key_sha256: str,
                    bytes_sha256: str | None,
                    kind: str,
                    placement: str | None,
                    coverage: float | None,
                    paragraph: int | None = None) -> dict:
    """One picture's sidecar record: its identity, where it sits, and how big it is.

    `sha256` is the key (what the reader saw; what a description is named by) and `bytesSha256` the
    stored bytes (null for vector content and linked pictures). `coverage` and `placement` are null when
    unmeasured, never "small". `paragraph` is set for `.docx` only; `furniture` is decided by
    `rank_layout_risk`.
    """
    return {
        "sha256":      key_sha256,
        "bytesSha256": bytes_sha256,
        "kind":        kind,
        "coverage":    None if coverage is None else round(coverage, 4),
        "placement":   placement,
        "paragraph":   paragraph,
        "furniture":   False,
    }


def _sha256_of_picture_blob(blob) -> str | None:
    """SHA-256 of a picture's stored bytes, or None when there are none to hash."""
    if not blob:
        return None
    return hashlib.sha256(blob).hexdigest()


def _sha256_of_parts(*parts: str) -> str:
    """SHA-256 over several strings, NUL-separated so two of them cannot trade characters."""
    return hashlib.sha256("\0".join(parts).encode("utf-8")).hexdigest()


def _normalised_element_xml(element) -> str:
    """A shape's XML in a form two copies of the same shape agree on, without touching the document.

    Whitespace is collapsed; `id`, `name`, `r:id`, `r:embed`, `r:link` and every `a:off` are dropped, so
    the key is package- and position-independent; attributes are sorted. Built as a fresh string rather
    than an edited copy because python-pptx accessors are get-or-add, and so it does not depend on which
    parser (lxml or xml.etree) produced the element.
    """
    dropped_attributes = {
        "id",
        "name",
        _tag(RELATIONSHIPS_NAMESPACE, "id"),
        _tag(RELATIONSHIPS_NAMESPACE, "embed"),
        _tag(RELATIONSHIPS_NAMESPACE, "link"),
    }
    offset_tag = _tag(DRAWING_NAMESPACE, "off")
    pieces: list[str] = []

    def collapse(text: str) -> str:
        return " ".join(text.split())

    def walk(node) -> None:
        tag = node.tag
        if not isinstance(tag, str):
            return
        if tag == offset_tag:
            return
        pieces.append("<" + tag)
        for name, value in sorted(node.attrib.items()):
            if name in dropped_attributes:
                continue
            pieces.append(f' {name}="{collapse(value)}"')
        pieces.append(">")
        if node.text:
            pieces.append(collapse(node.text))
        for child in node:
            walk(child)
        pieces.append("</" + tag + ">")
        if node.tail:
            pieces.append(collapse(node.tail))

    walk(element)
    return "".join(pieces)


def _source_rectangle_signature(picture_element) -> str:
    """The crop on one picture shape, as the four `a:srcRect` edges, or `""` for no crop.

    Office crops by storing the untouched original beside this instruction. No `a:srcRect` and one with
    all edges absent are both uncropped.
    """
    if picture_element is None:
        return ""
    source_rectangle = next(iter(picture_element.iter(_tag(DRAWING_NAMESPACE, "srcRect"))), None)
    if source_rectangle is None:
        return ""
    edges = [source_rectangle.get(edge) or "0" for edge in ("l", "t", "r", "b")]
    return "" if all(edge == "0" for edge in edges) else ",".join(edges)


def _overlapping_area_fraction(picture_box: tuple, other_box: tuple) -> float:
    """How much of `picture_box` the other box covers, as a share of the picture's own area.

    Both are `(left, top, width, height)`; touching edges are no overlap.
    """
    picture_left, picture_top, picture_width, picture_height = picture_box
    other_left, other_top, other_width, other_height = other_box
    overlap_width = min(picture_left + picture_width, other_left + other_width) - max(picture_left, other_left)
    overlap_height = min(picture_top + picture_height, other_top + other_height) - max(picture_top, other_top)
    if overlap_width <= 0 or overlap_height <= 0:
        return 0.0
    picture_area = picture_width * picture_height
    if picture_area <= 0:
        return 0.0
    return overlap_width * overlap_height / picture_area


def _shapes_drawn_over(picture_box: tuple | None, picture_drawing_order: tuple,
                       candidates: list[dict]) -> list[dict]:
    """Which of the unit's other shapes actually change what this picture's placement shows.

    Three tests: drawn after the picture (`candidate["order"]`), draws visible content, and covers at
    least PICTURE_OVERLAY_MIN_AREA_FRACTION of the picture. A picture with no box has nothing over it.
    """
    if picture_box is None:
        return []
    drawn_over = []
    for candidate in candidates:
        if candidate["order"] <= picture_drawing_order:
            continue
        if not candidate["visible"]:
            continue
        if _overlapping_area_fraction(picture_box, candidate["box"]) < PICTURE_OVERLAY_MIN_AREA_FRACTION:
            continue
        drawn_over.append(candidate)
    return drawn_over


def _picture_identity_key(bytes_sha256: str | None,
                          own_xml: str,
                          crop_signature: str,
                          overlaying_xml: list[str]) -> str:
    """The key for one placement of a picture.

    Bytes alone for a plain placement, so one description is shared by a logo on thirty slides; bytes
    plus the crop and the shapes drawn over it when either exists; the normalised shape XML when there
    are no bytes.
    """
    if bytes_sha256 is None:
        return _sha256_of_parts(own_xml, crop_signature, *overlaying_xml)
    if not crop_signature and not overlaying_xml:
        return bytes_sha256
    return _sha256_of_parts(bytes_sha256, crop_signature, *overlaying_xml)


def _shape_slide_box(shape, coordinate_space: tuple | None) -> tuple[int, int, int, int] | None:
    """One shape's `(left, top, width, height)` in slide EMU, or None when it cannot be placed."""
    if coordinate_space is None:
        return None
    try:
        left, top = shape.left, shape.top
        width, height = shape.width, shape.height
    except Exception:  # noqa: BLE001 - a shape python-pptx cannot measure is simply not placed
        return None
    if left is None or top is None or not width or not height:
        return None
    offset_x, offset_y, scale_x, scale_y = coordinate_space
    slide_width, slide_height = round(scale_x * width), round(scale_y * height)
    if not slide_width or not slide_height:
        return None
    return (round(offset_x + scale_x * left), round(offset_y + scale_y * top), slide_width, slide_height)


def _shape_drawing_order(element) -> tuple[int, ...]:
    """Where one shape sits in its slide's drawing order: the path of child indices down to it.

    Later in the XML is drawn on top. A path so a grouped shape sorts where its group is; read off the
    tree because `_collect_pptx_shapes` walks in reading order, not drawing order.
    """
    path: list[int] = []
    node = element
    parent = node.getparent()
    while parent is not None:
        path.append(parent.index(node))
        node, parent = parent, parent.getparent()
    path.reverse()
    return tuple(path)


def _shape_draws_visible_content(element) -> bool:
    """Whether this shape puts anything on the slide at all: text, a fill, a line, or a picture.

    An explicit `a:noFill` in the shape's own `a:spPr` beats its `p:style` reference; style index 0 is
    the theme's "nothing". An `a:ln` without a fill inherits a colour, so it counts.
    """
    if _local_name_of(element) in ("pic", "graphicFrame"):
        return True
    text_tag = _tag(DRAWING_NAMESPACE, "t")
    if any((text_node.text or "").strip() for text_node in element.iter(text_tag)):
        return True
    fill_tags = {_tag(DRAWING_NAMESPACE, name)
                 for name in ("solidFill", "gradFill", "blipFill", "pattFill", "grpFill")}
    no_fill_tag = _tag(DRAWING_NAMESPACE, "noFill")
    line_tag = _tag(DRAWING_NAMESPACE, "ln")
    # `spPr` and `style` are matched on local name: the prefix differs per host format (`p:`, `pic:`,
    # `xdr:`) while their content is DrawingML.
    properties = next((node for node in element.iter() if _local_name_of(node) == "spPr"), None)
    own_fill = own_line = None
    if properties is not None:
        for child in properties:
            if child.tag in fill_tags:
                own_fill = True
            elif child.tag == no_fill_tag and own_fill is None:
                own_fill = False
            elif child.tag == line_tag:
                own_line = not any(grandchild.tag == no_fill_tag for grandchild in child)
    if own_fill or own_line:
        return True
    if own_fill is not None and own_line is not None:
        return False
    style = next((node for node in element.iter() if _local_name_of(node) == "style"), None)
    if style is None:
        return False
    for reference_name, stated in (("fillRef", own_fill), ("lnRef", own_line)):
        if stated is not None:
            continue
        reference = next(iter(style.iter(_tag(DRAWING_NAMESPACE, reference_name))), None)
        if reference is not None and (reference.get("idx") or "0") != "0":
            return True
    return False


def _picture_placement(shape, slide_area: int, coordinate_space: tuple | None) -> tuple[str, float] | None:
    """Where one picture sits on the slide, as a `(key, coverage)` pair — or None when unmeasurable.

    `coordinate_space` maps the shape's own space to the slide's (see
    `_group_child_coordinate_space`). The key is the exact slide box: it only ever demotes, so a
    near miss must cost a page read rather than a missed claim.
    """
    if slide_area <= 0:
        return None
    box = _shape_slide_box(shape, coordinate_space)
    if box is None:
        return None
    slide_left, slide_top, slide_width, slide_height = box
    key = f"{slide_left},{slide_top},{slide_width},{slide_height}"
    return key, min(slide_width * slide_height / slide_area, 1.0)


# --- reading a chart's numbers ---
# A chart part caches the values it draws (`c:numCache`, `c:strCache`). A label that is not cached
# is recorded as absent and never inferred. Caches are read per point off the XML rather than through
# `Series.values` / `Plot.categories`, which lose a whole series to one `#N/A` or fabricate "None".


def _chart_label(text) -> str | None:
    """One cached label — a chart title, a series name, a category — or None when there is none."""
    if text is None:
        return None
    label = str(text).strip()
    if not label:
        return None
    if len(label) > MAX_CHART_LABEL_CHARACTERS:
        return label[:MAX_CHART_LABEL_CHARACTERS].rstrip() + "…"
    return label


def _cached_cells(holder) -> tuple[int, list[str | None]]:
    """One cache (`c:cat`, `c:val`, `c:xVal`, `c:yVal`) as `(declared point count, cell texts)`.

    Dense over `c:ptCount`, placed by each point's `idx`, with None for a blank. Multi-level categories
    contribute their leaf level only.
    """
    if holder is None:
        return 0, []
    levels = holder.xpath(".//c:lvl")
    points = levels[0].xpath("./c:pt") if levels else holder.xpath(".//c:pt")
    cells: dict[int, str | None] = {}
    for point in points:
        try:
            index = int(point.get("idx"))
        except (TypeError, ValueError):  # a `c:pt` with no usable index cannot be placed at all
            continue
        value = point.xpath("./c:v")
        cells[index] = value[0].text if value else None
    declared = holder.xpath(".//c:ptCount/@val")
    count = max([int(declared[0]) if declared else 0] + [index + 1 for index in cells])
    return count, [cells.get(index) for index in range(count)]


def _cached_number(text) -> float | None:
    """One cached cell as the number the plot draws for it, or None when it draws a gap."""
    try:
        return float(text)
    except (TypeError, ValueError):
        return None


def _plot_series_elements(xChart) -> list:
    """A plot's `c:ser` elements in the order they are drawn (`c:order`), document order to break ties."""
    def order_of(series_element) -> int:
        declared = series_element.xpath("./c:order/@val")
        return int(declared[0]) if declared else 0

    return sorted(xChart.xpath("./c:ser"), key=order_of)


def _first_cache(series_elements: list, tag: str):
    """The first series' `<tag>` cache, skipping series that carry none."""
    for series_element in series_elements:
        holder = series_element.xpath("./%s" % tag)
        if holder:
            return holder[0]
    return None


def _plot_point_labels(series_elements: list) -> tuple[int, list[str | None]]:
    """The plot's per-point labels: its `c:cat` categories, or a scatter's shared `c:xVal`.

    When series disagree on X values the count is stated and the list left empty.
    """
    categories = _first_cache(series_elements, "c:cat")
    if categories is not None:
        return _cached_cells(categories)
    caches = [_cached_cells(series_element.xpath("./c:xVal")[0])
              for series_element in series_elements if series_element.xpath("./c:xVal")]
    if not caches:
        return 0, []
    if all(cache == caches[0] for cache in caches):
        return caches[0]
    return caches[0][0], []


def _chart_plot_record(plot) -> dict:
    """One plot — a *chart group* in the MS API — as `{chartType, categories, series}` plus counts.

    Plots stay separate because each has its own categories. Counts are the document's own, before any
    cap. Series are read off the XML because `Plot.series` cannot build every plot class.
    """
    try:
        # Asked of the plot: `Chart.chart_type` reports the first plot's type for every plot of a combo.
        from pptx.chart.plot import PlotTypeInspector

        chart_type = PlotTypeInspector.chart_type(plot).name
    except Exception:  # noqa: BLE001 - python-pptx raises for a plot type it has no XL member for
        chart_type = None
    series_elements = _plot_series_elements(plot._element)
    category_count, category_cells = _plot_point_labels(series_elements)
    series_records = []
    for series_element in series_elements[:MAX_CHART_SERIES]:
        values_cache = series_element.xpath("./c:val") or series_element.xpath("./c:yVal")
        point_count, value_cells = _cached_cells(values_cache[0] if values_cache else None)
        name = series_element.xpath("./c:tx//c:pt/c:v/text()")
        series_records.append({
            "name":       _chart_label(name[0] if name else None),
            "pointCount": point_count,
            # Kept as null rather than dropped, so later values keep their index.
            "values":     [_cached_number(cell) for cell in value_cells][:MAX_CHART_POINTS],
        })
    return {
        "chartType":     chart_type,
        "categoryCount": category_count,
        "categories":    [_chart_label(cell) for cell in category_cells][:MAX_CHART_POINTS],
        "seriesCount":   len(series_elements),
        "series":        series_records,
    }


def _chart_record(chart) -> dict:
    """One chart shape's numbers, as the sidecar records them.

    Top-level `chartType` is the first plot's; `plots[].chartType` is per plot. `chart_title` adds a
    `c:title` when absent, so it is read only behind `has_title`.
    """
    try:
        title = _chart_label(chart.chart_title.text_frame.text) if chart.has_title else None
    except Exception:  # noqa: BLE001 - a title whose text frame cannot be read states no title
        title = None
    try:
        chart_type = chart.chart_type.name
    except Exception:  # noqa: BLE001 - raised for a plot type python-pptx has no XL member for
        chart_type = None
    # Indexed rather than iterated: building an unsupported plot raises, which would abandon later plots.
    try:
        plot_count = len(chart.plots)
    except Exception:  # noqa: BLE001 - a plot area python-pptx cannot read states no plots
        plot_count = 0
    plot_records = []
    for plot_index in range(min(plot_count, MAX_CHART_PLOTS)):
        try:
            plot_records.append(_chart_plot_record(chart.plots[plot_index]))
        except Exception:  # noqa: BLE001 - an unsupported plot type is skipped, never guessed at
            continue
    truncated = (
        plot_count > len(plot_records)
        or any(record["seriesCount"] > len(record["series"])
               or record["categoryCount"] > len(record["categories"])
               or any(series["pointCount"] > len(series["values"]) for series in record["series"])
               for record in plot_records)
    )
    return {
        "chartType": chart_type,
        "title":     title,
        "plotCount": plot_count,
        "truncated": truncated,
        "plots":     plot_records,
    }


def _unreadable_chart_record() -> dict:
    """A chart shape whose part could not be opened, stated rather than dropped so `charts` matches the count."""
    return {"chartType": None, "title": None, "plotCount": 0, "truncated": True, "plots": []}


def _group_holds_a_graphic(shape) -> bool:
    """Whether a `p:grpSp` contains a picture, a chart or a SmartArt anywhere inside it.

    Only a group of purely drawn shapes is keyed as vector content; otherwise its graphic has its own record.
    """
    try:
        for child in shape.shapes:
            if _is_group(child):
                if _group_holds_a_graphic(child):
                    return True
            elif _is_picture(child) or _is_diagram(child) or child.has_chart:
                return True
    except Exception:  # noqa: BLE001 - a group python-pptx cannot walk states nothing about itself
        return True
    return False


def _office_vector_record(shape, keyed_element, slide_area: int,
                          coordinate_space: tuple | None) -> dict:
    """One piece of Office vector content, keyed on the normalised XML that decides what it draws.

    Never keyed on a rendering, which would change with every LibreOffice upgrade.
    """
    placement = _picture_placement(shape, slide_area, coordinate_space)
    return _picture_record(
        key_sha256=_sha256_of_parts(_normalised_element_xml(keyed_element)),
        bytes_sha256=None,
        kind="vector",
        placement=None if placement is None else placement[0],
        coverage=None if placement is None else placement[1],
    )


class PptxUnitPictures:
    """What one slide's walk collects about its pictures, and the records it resolves afterwards.

    `placements` are the pictures placed in slide space (for `rank_layout_risk`); `entries` every
    record in reading order, keyed only once the whole slide is walked; `overlay_candidates` every leaf
    shape, with what `_shapes_drawn_over` asks of it.
    """

    def __init__(self, slide_area: int):
        self.slide_area = slide_area
        self.placements: list[tuple[str, float | None]] = []
        self.entries: list[tuple[str, object]] = []
        self.overlay_candidates: list[dict] = []

    def add_record(self, record: dict) -> None:
        self.entries.append(("record", record))

    def add_pending_picture(self, pending: dict) -> None:
        self.entries.append(("picture", pending))

    def resolved_records(self) -> list[dict]:
        """Every record this unit publishes, the pictures keyed against what is drawn over them."""
        records: list[dict] = []
        for kind, payload in self.entries:
            if kind == "record":
                records.append(payload)
                continue
            pending = payload
            overlaying = [
                _normalised_element_xml(candidate["element"])
                for candidate in _shapes_drawn_over(pending["box"], pending["order"],
                                                    [candidate for candidate in self.overlay_candidates
                                                     if candidate["element"] is not pending["element"]])
            ]
            records.append(_picture_record(
                key_sha256=_picture_identity_key(pending["bytesSha256"],
                                                 pending["ownXml"],
                                                 pending["cropSignature"],
                                                 overlaying),
                bytes_sha256=pending["bytesSha256"],
                kind="raster",
                placement=pending["placement"],
                coverage=pending["coverage"],
            ))
        return records


def _collect_pptx_shapes(shapes, extraction: Extraction, anchor: str | None, counters: dict,
                         unit_pictures: PptxUnitPictures,
                         coordinate_space: tuple | None = SLIDE_COORDINATE_SPACE) -> list[str]:
    """One slide's (or one group's) text parts in reading order, counting what the text cannot carry."""
    slide_area = unit_pictures.slide_area
    parts: list[str] = []
    for shape in _in_reading_order(shapes):
        if _is_group(shape):
            # A group's children state boxes in the group's own space, so descending composes that space.
            if not _group_holds_a_graphic(shape):
                # Drawn shapes only: keyed on their normalised XML, and deliberately still no flag.
                unit_pictures.add_record(
                    _office_vector_record(shape, shape._element, slide_area, coordinate_space))
            parts.extend(_collect_pptx_shapes(shape.shapes, extraction, anchor, counters,
                                              unit_pictures,
                                              _group_child_coordinate_space(shape, coordinate_space)))
            continue
        box = _shape_slide_box(shape, coordinate_space)
        if box is not None:
            unit_pictures.overlay_candidates.append({
                "element": shape._element,
                "box":     box,
                "order":   _shape_drawing_order(shape._element),
                "visible": _shape_draws_visible_content(shape._element),
            })
        if shape.has_chart:
            counters["charts"] += 1
            try:
                record = _chart_record(shape.chart)
            except Exception:  # noqa: BLE001 - a chart part that cannot be opened says so instead
                record = _unreadable_chart_record()
            extraction.add_chart(anchor, record)
            # Keyed on the chart part's `c:chartSpace`, never on a rendering.
            try:
                chart_space = shape.chart._chartSpace
            except Exception:  # noqa: BLE001 - a chart part that cannot be opened has no identity
                chart_space = None
            if chart_space is not None:
                unit_pictures.add_record(
                    _office_vector_record(shape, chart_space, slide_area, coordinate_space))
        elif _is_picture(shape):
            counters["pictures"] += 1
            # A grouped picture is measured in slide space; an unreadable group transform contributes nothing.
            placement = _picture_placement(shape, slide_area, coordinate_space)
            if placement is not None:
                unit_pictures.placements.append(placement)
            # The stored bytes, not a re-encoding. A linked picture has none and raises here.
            try:
                content_sha256 = _sha256_of_picture_blob(shape.image.blob)
            except Exception:  # noqa: BLE001 - a picture the deck only points at stores no bytes
                content_sha256 = None
            unit_pictures.add_pending_picture({
                "element":       shape._element,
                "box":           box,
                "order":         _shape_drawing_order(shape._element),
                "bytesSha256":   content_sha256,
                "ownXml":        _normalised_element_xml(shape._element),
                "cropSignature": _source_rectangle_signature(shape._element),
                "placement":     None if placement is None else placement[0],
                "coverage":      None if placement is None else placement[1],
            })
        elif _is_diagram(shape):
            counters["diagrams"] += 1
            # SmartArt has no text frame: its node texts are read from the data part and emitted at the frame's
            # place in reading order.
            try:
                record, node_texts = _pptx_diagram_record(shape)
            except Exception:  # noqa: BLE001 - a diagram that cannot be read is COUNTED, never emptied
                # An unreadable diagram gets no record and no text: an empty one would claim it holds no words.
                extraction.diagrams_unreadable += 1
            else:
                # The text is emitted even when the record is capped: caps bound the sidecar, never the `.txt`.
                extraction.add_diagram(anchor, record)
                parts.extend(node_texts)
                # The data part is opened again rather than threaded through the record's return shape.
                try:
                    data_root = _pptx_diagram_data_root(shape)
                except Exception:  # noqa: BLE001 - counted as unreadable already, one line up
                    data_root = None
                if data_root is not None:
                    unit_pictures.add_record(
                        _office_vector_record(shape, data_root, slide_area, coordinate_space))
        if shape.has_text_frame:
            shape_text = shape.text_frame.text.strip()
            if shape_text:
                parts.append(shape_text)
        if shape.has_table:
            counters["tables"] += 1
            rows = [[cell.text.strip() for cell in row.cells] for row in shape.table.rows]
            extraction.add_table(anchor, rows)
            for cells in rows:
                if any(cells):
                    parts.append(" | ".join(cells))
    return parts


# --- reviewer comments on a deck ---
# python-pptx models no comment parts, and no converter renders them, so they are read here from both
# the modern (`modernComment_*.xml`, `p188`, threaded, authors in `authors.xml`) and the legacy
# (`commentN.xml`, authors in `commentAuthors.xml`, anchored only by the owning slide's relationship)
# shapes. An unread legacy part would look like a deck nobody commented on. Comments never reach the
# emitted text: they are conversation about the content, not something the deck asserts.
PRESENTATION_NAMESPACE = "http://schemas.openxmlformats.org/presentationml/2006/main"
DRAWING_NAMESPACE = "http://schemas.openxmlformats.org/drawingml/2006/main"
# Microsoft extension namespaces: `p188` holds the modern comment, `pc`/`ac` its slide and shape anchors.
MODERN_COMMENT_NAMESPACE = "http://schemas.microsoft.com/office/powerpoint/2018/8/main"
SLIDE_MARKER_NAMESPACE = "http://schemas.microsoft.com/office/powerpoint/2013/main/command"
SHAPE_MARKER_NAMESPACE = "http://schemas.microsoft.com/office/drawing/2013/main/command"
COMMENT_PART_PREFIX = "/ppt/comments/"
MODERN_AUTHORS_PARTNAME = "/ppt/authors.xml"
LEGACY_AUTHORS_PARTNAME = "/ppt/commentAuthors.xml"


def _tag(namespace: str, local_name: str) -> str:
    """`(ns, "cm")` → the Clark-notation tag lxml compares against."""
    return f"{{{namespace}}}{local_name}"


def _local_name_of(node) -> str:
    """One element's name without its namespace, and `""` for a comment or a processing instruction.

    Only for `spPr` and `style`, which a shape spells in its host format's own vocabulary.
    """
    tag = node.tag
    if not isinstance(tag, str):
        return ""
    return tag.rsplit("}", 1)[-1]


def _comment_text(body_element) -> str:
    """The words of one comment body, paragraphs kept apart — `""` when there is nothing to read."""
    if body_element is None:
        return ""
    if body_element.tag == _tag(PRESENTATION_NAMESPACE, "text"):
        return (body_element.text or "").strip()
    paragraphs = []
    for paragraph in body_element.iter(_tag(DRAWING_NAMESPACE, "p")):
        pieces = []
        for node in paragraph.iter():
            if node.tag == _tag(DRAWING_NAMESPACE, "t"):
                pieces.append(node.text or "")
            elif node.tag == _tag(DRAWING_NAMESPACE, "br"):
                pieces.append("\n")
        line = "".join(pieces).strip()
        if line:
            paragraphs.append(line)
    return "\n".join(paragraphs)


def _capped_comment_text(text: str) -> tuple[str, bool]:
    """One comment's text within the per-comment cap, and whether the cap bit."""
    if len(text) <= MAX_PPTX_COMMENT_CHARACTERS:
        return text, False
    return text[:MAX_PPTX_COMMENT_CHARACTERS].rstrip() + "…", True


def _comment_author_names(package, etree) -> dict:
    """`author id → display name`, from whichever author part the deck carries.

    Modern ids are GUIDs and legacy ids small integers, so the two cannot collide. Falls back to the
    initials, then to `""`, never to an invented name.
    """
    names: dict[str, str] = {}
    for part in package.iter_parts():
        partname = str(part.partname)
        if partname == MODERN_AUTHORS_PARTNAME:
            author_tag = _tag(MODERN_COMMENT_NAMESPACE, "author")
        elif partname == LEGACY_AUTHORS_PARTNAME:
            author_tag = _tag(PRESENTATION_NAMESPACE, "cmAuthor")
        else:
            continue
        # Not guarded: an unparseable author part must withhold the field, not attribute everything to `""`.
        root = etree.fromstring(part.blob)
        for author in root.iter(author_tag):
            identifier = author.get("id")
            if identifier is None:
                continue
            names[identifier] = (author.get("name") or author.get("initials") or "").strip()
    return names


def _modern_comment_anchors(comment_element) -> tuple[str | None, int | None]:
    """`(slide id, shape id)` a modern comment states, either of them None when it states none.

    Markers are found by tag whichever list holds them. `p188:replyLst` and `p188:txBody` are skipped
    so a reply never contributes its parent's anchor.
    """
    slide_identifier: str | None = None
    shape_identifier: int | None = None
    for child in comment_element:
        if child.tag in (_tag(MODERN_COMMENT_NAMESPACE, "replyLst"),
                         _tag(MODERN_COMMENT_NAMESPACE, "txBody")):
            continue
        if slide_identifier is None:
            slide_marker = child.find(f".//{_tag(SLIDE_MARKER_NAMESPACE, 'sldMk')}")
            if slide_marker is not None:
                slide_identifier = slide_marker.get("sldId")
        if shape_identifier is None:
            shape_marker = child.find(f".//{_tag(SHAPE_MARKER_NAMESPACE, 'spMk')}")
            if shape_marker is not None:
                try:
                    shape_identifier = int(shape_marker.get("id") or "")
                except ValueError:
                    shape_identifier = None
    return slide_identifier, shape_identifier


def _read_modern_comments(root, author_names: dict, slide_number_by_id: dict,
                          owning_slide_number: int | None) -> list[tuple[int | None, dict]]:
    """One `p188:cmLst` part as `(slide number, comment)` pairs, replies attached to their parent."""
    comment_tag = _tag(MODERN_COMMENT_NAMESPACE, "cm")
    reply_tag = _tag(MODERN_COMMENT_NAMESPACE, "reply")
    body_tag = _tag(MODERN_COMMENT_NAMESPACE, "txBody")
    reply_list_tag = _tag(MODERN_COMMENT_NAMESPACE, "replyLst")
    collected: list[tuple[int | None, dict]] = []
    for comment_element in root.findall(comment_tag):
        slide_identifier, shape_identifier = _modern_comment_anchors(comment_element)
        # The comment's own `sldId` first, the owning slide's relationship as the fallback.
        slide_number = slide_number_by_id.get(slide_identifier) if slide_identifier else None
        if slide_number is None:
            slide_number = owning_slide_number
        # `find`, not `iter`: a reply has its own `txBody`.
        text, truncated = _capped_comment_text(_comment_text(comment_element.find(body_tag)))
        replies: list[dict] = []
        reply_count = 0
        replies_omitted = 0
        reply_list = comment_element.find(reply_list_tag)
        if reply_list is not None:
            for reply_element in reply_list.findall(reply_tag):
                reply_count += 1
                if len(replies) >= MAX_PPTX_COMMENT_REPLIES:
                    replies_omitted += 1
                    truncated = True
                    continue
                reply_text, reply_truncated = _capped_comment_text(
                    _comment_text(reply_element.find(body_tag)))
                truncated = truncated or reply_truncated
                replies.append({
                    "author": author_names.get(reply_element.get("authorId") or "", ""),
                    "date":   reply_element.get("created") or "",
                    "text":   reply_text,
                })
        collected.append((slide_number, {
            "anchor":     f"slide {slide_number}" if slide_number else None,
            "shape":      shape_identifier,
            "author":     author_names.get(comment_element.get("authorId") or "", ""),
            "date":       comment_element.get("created") or "",
            "text":       text,
            "replyCount": reply_count,
            "replies":    replies,
            "repliesOmitted": replies_omitted,
            "truncated":  truncated,
        }))
    return collected


def _read_legacy_comments(root, author_names: dict,
                          owning_slide_number: int | None) -> list[tuple[int | None, dict]]:
    """One `p:cmLst` part as `(slide number, comment)` pairs.

    The legacy shape has no slide id, no threading and no shape anchor (`x`/`y` are a pin position), so
    the slide comes from the caller and `replies`/`shape` are empty.
    """
    collected: list[tuple[int | None, dict]] = []
    for comment_element in root.findall(_tag(PRESENTATION_NAMESPACE, "cm")):
        text, truncated = _capped_comment_text(
            _comment_text(comment_element.find(_tag(PRESENTATION_NAMESPACE, "text"))))
        collected.append((owning_slide_number, {
            "anchor":     f"slide {owning_slide_number}" if owning_slide_number else None,
            "shape":      None,
            "author":     author_names.get(comment_element.get("authorId") or "", ""),
            "date":       comment_element.get("dt") or "",
            "text":       text,
            "replyCount": 0,
            "replies":    [],
            "repliesOmitted": 0,
            "truncated":  truncated,
        }))
    return collected


def _pptx_comments(presentation) -> tuple[list[dict], int]:
    """A deck's reviewer comments as `(comments, omitted)` — `([], 0)` for a deck with none.

    Slides' relationships give the legacy shape its slide; `iter_parts()` reaches a part no slide
    relates to. Ordered by slide, then timestamp, so the cap is deterministic.
    """
    from lxml import etree

    package = presentation.part.package
    author_names = _comment_author_names(package, etree)
    slide_number_by_id: dict[str, int] = {}
    slide_number_by_comment_partname: dict[str, int] = {}
    for slide_number, slide in enumerate(presentation.slides, 1):
        slide_number_by_id[str(slide.slide_id)] = slide_number
        for relationship in slide.part.rels.values():
            if relationship.is_external:
                continue
            partname = str(relationship.target_partname)
            if partname.startswith(COMMENT_PART_PREFIX):
                slide_number_by_comment_partname[partname] = slide_number

    collected: list[tuple[int | None, dict]] = []
    for part in package.iter_parts():
        partname = str(part.partname)
        if not partname.startswith(COMMENT_PART_PREFIX):
            continue
        # Unreadable or unknown parts propagate, so `extract_pptx` leaves the field absent instead of writing
        # a false `[]`.
        root = etree.fromstring(part.blob)
        owning_slide_number = slide_number_by_comment_partname.get(partname)
        if root.tag == _tag(MODERN_COMMENT_NAMESPACE, "cmLst"):
            collected.extend(_read_modern_comments(root, author_names, slide_number_by_id,
                                                   owning_slide_number))
        elif root.tag == _tag(PRESENTATION_NAMESPACE, "cmLst"):
            collected.extend(_read_legacy_comments(root, author_names, owning_slide_number))
        else:
            raise ValueError(f"unrecognised comment part root <{root.tag}> in {partname}")

    # A comment on no resolvable slide sorts last, so it does not spend the cap.
    collected.sort(key=lambda pair: (pair[0] is None, pair[0] or 0, pair[1]["date"], pair[1]["text"]))
    comments = [comment for _, comment in collected[:MAX_PPTX_COMMENTS]]
    return comments, max(0, len(collected) - MAX_PPTX_COMMENTS)


# --- reading a SmartArt diagram ---
# A SmartArt frame has no text frame; its words are in the data part named by `dgm:relIds/@r:dm`:
# `dgm:pt` points (text in `dgm:t`, role in `@type`) and `dgm:cxn` connections (`@srcId` → `@destId`,
# sibling position in `@srcOrd`). Content points are `node` (the default) and `asst`; `doc`, `pres`
# (layout copies of a node's text) and the transitions are not.
PPTX_DIAGRAM_NAMESPACE = "http://schemas.openxmlformats.org/drawingml/2006/diagram"
PPTX_DIAGRAM_CONTENT_POINT_TYPES = ("node", "asst")
PPTX_DIAGRAM_DEFAULT_CONNECTION_TYPE = "parOf"

MAX_PPTX_DIAGRAMS_PER_DOCUMENT = 100
MAX_PPTX_DIAGRAM_NODES = 300
MAX_PPTX_DIAGRAM_EDGES = 600
# Node text is capped in the sidecar only; the `.txt` carries it whole.
MAX_PPTX_DIAGRAM_NODE_CHARACTERS = 1000


def _pptx_diagram_point_text(point_element) -> str:
    """One `dgm:pt`'s own words: its non-empty DrawingML paragraphs, joined by newline."""
    body = point_element.find(_tag(PPTX_DIAGRAM_NAMESPACE, "t"))
    if body is None:
        return ""
    paragraphs = []
    for paragraph in body.findall(_tag(DRAWING_NAMESPACE, "p")):
        # Every `a:t`, including field text, as python-pptx's `_Paragraph.text` reads.
        paragraphs.append("".join(run.text or "" for run in paragraph.iter(_tag(DRAWING_NAMESPACE, "t"))))
    return "\n".join(paragraph for paragraph in paragraphs if paragraph.strip()).strip()


def _pptx_diagram_connection_labels(connection_element, text_of_point: dict) -> str | None:
    """The words written ON one connection — the arrow label — or None when it carries none.

    Recorded in the sidecar only: no rule for placing an arrow label in flowing text is evidenced.
    """
    labels = [
        text_of_point.get(connection_element.get(attribute) or "", "")
        for attribute in ("parTransId", "sibTransId")
    ]
    written = [label for label in labels if label.strip()]
    return "\n".join(written) if written else None


def _pptx_diagram_ordered_nodes(children_of_point: dict, root_point_ids: set,
                                content_point_ids: set) -> list[tuple[str, int | None]]:
    """Every content point as `(modelId, depth)`, in the order the diagram itself states.

    Depth-first from the root, each level in `@srcOrd` order. Deliberately not ordered by the drawing's
    geometry, which contradicts the stated order on snake layouts and label/description columns.
    Unreachable points are appended with depth None. Iterative, so a malformed part fails as an
    unreadable diagram rather than a RecursionError.
    """
    def children_pushed_in_diagram_order(parent: str | None, depth: int) -> list[tuple[str, int]]:
        """This point's children as stack entries, reversed, sorted by `@srcOrd` then XML position."""
        return [(child, depth) for _, _, child in reversed(sorted(children_of_point.get(parent, [])))]

    ordered: list[tuple[str, int | None]] = []
    visited: set = set()
    # Pre-order: append when POPPED, never when pushed, or sibling order reverses. `visited` guards cycles.
    stack: list[tuple[str, int]] = children_pushed_in_diagram_order(None, 0)
    while stack:
        point_id, depth = stack.pop()
        if point_id in visited:
            continue
        visited.add(point_id)
        ordered.append((point_id, depth))
        stack.extend(children_pushed_in_diagram_order(point_id, depth + 1))
    for point_id in sorted(content_point_ids - visited - root_point_ids,
                           key=lambda identifier: identifier):
        ordered.append((point_id, None))
    return ordered


def _pptx_diagram_data_root(shape):
    """The parsed `dgm:dataModel` behind one SmartArt frame. **Raises** when there is not one."""
    from lxml import etree

    relationship_ids = shape._element.find(f".//{_tag(PPTX_DIAGRAM_NAMESPACE, 'relIds')}")
    if relationship_ids is None:
        raise ValueError("a SmartArt frame stating no <dgm:relIds>")
    data_relationship_id = relationship_ids.get(_tag(RELATIONSHIPS_NAMESPACE, "dm"))
    if not data_relationship_id:
        raise ValueError("a SmartArt frame naming no diagram data part")
    return etree.fromstring(shape.part.related_part(data_relationship_id).blob)


def _pptx_diagram_record(shape) -> tuple[dict, list[str]]:
    """One SmartArt frame as `(sidecar record, the text of its nodes in order)`.

    **Raises** on anything it cannot read, including a part with no content point, rather than return
    an empty record that would claim "no text". Node ordinals are 1-based positions in the full list,
    so they stay stable under the cap.
    """
    root = _pptx_diagram_data_root(shape)

    kind_of_point: dict[str, str] = {}
    text_of_point: dict[str, str] = {}
    xml_position_of_point: dict[str, int] = {}
    for xml_position, point in enumerate(root.iter(_tag(PPTX_DIAGRAM_NAMESPACE, "pt"))):
        model_id = point.get("modelId")
        if model_id is None:
            continue
        # An absent `@type` is `node`, the schema default.
        kind_of_point[model_id] = point.get("type") or "node"
        text_of_point[model_id] = _pptx_diagram_point_text(point)
        xml_position_of_point[model_id] = xml_position
    content_point_ids = {model_id for model_id, kind in kind_of_point.items()
                         if kind in PPTX_DIAGRAM_CONTENT_POINT_TYPES}
    root_point_ids = {model_id for model_id, kind in kind_of_point.items() if kind == "doc"}

    children_of_point: dict[str | None, list] = {}
    # Kept apart from the tree walk, so a duplicate or cycle costs an edge, never a node.
    stated_connections: list[tuple[str, str | None, str | None]] = []
    labelled_transition_ids: set = set()
    for connection in root.iter(_tag(PPTX_DIAGRAM_NAMESPACE, "cxn")):
        # `presOf`/`presParOf` are layout plumbing, not connections the diagram states.
        if (connection.get("type") or PPTX_DIAGRAM_DEFAULT_CONNECTION_TYPE) != PPTX_DIAGRAM_DEFAULT_CONNECTION_TYPE:
            continue
        destination = connection.get("destId")
        if destination not in content_point_ids:
            continue
        source = connection.get("srcId")
        # A non-content parent is the root; None means "a child of the diagram itself".
        parent = source if source in content_point_ids else None
        try:
            sibling_order = int(connection.get("srcOrd") or 0)
        except ValueError:
            sibling_order = 0
        children_of_point.setdefault(parent, []).append(
            (sibling_order, xml_position_of_point.get(destination, 0), destination))
        stated_connections.append((destination, parent,
                                   _pptx_diagram_connection_labels(connection, text_of_point)))
        labelled_transition_ids.update(
            connection.get(attribute) for attribute in ("parTransId", "sibTransId"))

    ordered = _pptx_diagram_ordered_nodes(children_of_point, root_point_ids, content_point_ids)
    if not ordered:
        # A part with no content point is a failure to read (PowerPoint writes points even for an untouched
        # SmartArt), so it is counted as unreadable rather than recorded as empty.
        raise ValueError("a diagram data part stating no content points")
    ordinal_of_point = {model_id: index for index, (model_id, _) in enumerate(ordered, 1)}
    nodes = []
    for model_id, depth in ordered[:MAX_PPTX_DIAGRAM_NODES]:
        text = text_of_point.get(model_id, "")
        if len(text) > MAX_PPTX_DIAGRAM_NODE_CHARACTERS:
            text = text[:MAX_PPTX_DIAGRAM_NODE_CHARACTERS].rstrip() + "…"
        nodes.append({"id": ordinal_of_point[model_id], "depth": depth, "text": text})
    # Subscripted, never `.get`: a missing ordinal is a defect and must be counted as unreadable, not
    # published as `from: null`.
    edges = [
        {"from": None if parent is None else ordinal_of_point[parent],
         "to":   ordinal_of_point[destination],
         "label": label}
        for destination, parent, label in sorted(
            stated_connections, key=lambda stated: ordinal_of_point[stated[0]])
    ]
    # Layout and transition points carrying words no content point holds make the record `truncated`.
    recorded_texts = {text_of_point[model_id] for model_id, _ in ordered}
    layout_text_left_out = any(
        text.strip() and text not in recorded_texts
        for model_id, text in text_of_point.items()
        if model_id not in content_point_ids and model_id not in labelled_transition_ids
    )
    record = {
        "nodeCount": len(ordered),
        "nodes":     nodes,
        "edgeCount": len(edges),
        "edges":     edges[:MAX_PPTX_DIAGRAM_EDGES],
        "truncated": (len(ordered) > len(nodes) or len(edges) > MAX_PPTX_DIAGRAM_EDGES
                      or layout_text_left_out),
    }
    return record, [text_of_point[model_id] for model_id, _ in ordered if text_of_point[model_id]]


def extract_pptx(path: Path) -> Extraction:
    from pptx import Presentation

    presentation = Presentation(str(path))
    extraction = Extraction("", anchor_unit="slide")
    # Set here so a deck without charts says `[]` ("looked, none") rather than omitting the field.
    extraction.charts = []
    extraction.diagrams = []
    slide_area = (presentation.slide_width or 0) * (presentation.slide_height or 0)
    slide_texts = []
    # The page number a converter emits for the next shown slide; LibreOffice skips hidden slides.
    rendered_pages_so_far = 0
    for slide_number, slide in enumerate(presentation.slides, 1):
        anchor = f"slide {slide_number}"
        hidden = _slide_is_hidden(slide)
        if not hidden:
            rendered_pages_so_far += 1
        counters = {"charts": 0, "pictures": 0, "diagrams": 0, "tables": 0}
        unit_pictures = PptxUnitPictures(slide_area)
        body_parts = _collect_pptx_shapes(slide.shapes, extraction, anchor, counters, unit_pictures)
        placements = unit_pictures.placements
        picture_records = unit_pictures.resolved_records()
        notes = ""
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
            notes = slide.notes_slide.notes_text_frame.text.strip()
        # Speaker notes are excluded from the near-empty count. A hidden slide is extracted like any other and
        # gets `renderedPage` None.
        extraction.add_unit(anchor, sum(len(part) for part in body_parts), **counters,
                            picture_placements=placements,
                            picture_records=picture_records,
                            hidden=hidden,
                            rendered_page=None if hidden else rendered_pages_so_far)
        # The hidden notice goes in the text too, where a reader quoting the slide will see it.
        parts = [f"=== Slide {slide_number} ==="]
        if hidden:
            parts.append(HIDDEN_SLIDE_NOTICE)
        parts.extend(body_parts)
        if notes:
            parts.append(f"[Notes] {notes}")
        slide_texts.append("\n".join(parts))
    extraction.text = "\n\n".join(slide_texts)
    # Warn on stderr: the diagram's words are missing from the `.txt` too.
    if extraction.diagrams_unreadable:
        print(f"Warning: {path.name} carries {extraction.diagrams_unreadable} SmartArt graphic(s) whose "
              "diagram data could not be read — their nodes are counted in `diagramsUnreadable` "
              "rather than reported as empty, and their words are not in the extracted text.",
              file=sys.stderr)
    # `[]` whether or not the deck holds any; written after `extraction.text` is final, never into it.
    try:
        extraction.comments, extraction.comments_omitted = _pptx_comments(presentation)
    except Exception as error:  # noqa: BLE001 - a deck whose comment parts cannot be read still extracts
        # Left None so the field is absent, never `[]`: a failed read is not a read that found nothing. This
        # is the only handler on the path, and it warns on stderr.
        print(f"Warning: {path.name} carries comment parts that could not be read "
              f"({type(error).__name__}: {error}) — its `comments` field is withheld rather than "
              "reported as empty.", file=sys.stderr)
        extraction.comments, extraction.comments_omitted = None, 0
    return extraction


# --- reading a Word paragraph ---
# python-docx's `paragraph.text` reads direct `w:r`/`w:hyperlink` children only and never
# `w:delText`, so runs nested in `w:ins`/`w:del` are lost. Paragraphs are walked instead.
WORDPROCESSING_NAMESPACE = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
# `document.inline_shapes` covers `wp:inline` only; floating pictures sit in `wp:anchor`.
WORD_DRAWING_NAMESPACE = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
RELATIONSHIPS_NAMESPACE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
WORD_PICTURE_NAMESPACE = "http://schemas.openxmlformats.org/drawingml/2006/picture"


def _word_tag(local_name: str) -> str:
    """`ins` → the Clark-notation tag lxml compares against.

    Built from the literal namespace so this module imports without python-docx.
    """
    return f"{{{WORDPROCESSING_NAMESPACE}}}{local_name}"


def _run_text(run_element) -> str:
    """The text of one `w:r`, `w:delText` included — which is exactly what `CT_R.text` leaves out."""
    pieces = []
    for child in run_element:
        tag = child.tag
        if tag in (_word_tag("t"), _word_tag("delText")):
            pieces.append(child.text or "")
        elif tag in (_word_tag("tab"), _word_tag("ptab")):
            pieces.append("\t")
        elif tag in (_word_tag("br"), _word_tag("cr")):
            pieces.append("\n")
        elif tag == _word_tag("noBreakHyphen"):
            pieces.append("-")
    return "".join(pieces)


def _run_emphasis_marks(run_element) -> list[tuple[str, str]]:
    """The marks one `w:r` carries, as `(kind, detail)` pairs — `[]` for an unmarked run.

    Highlight, non-body colour, underline and strikethrough; bold and italic are deliberately not
    read. `w:u w:val="none"` and `w:strike w:val="0"` are marks switched off.
    """
    properties = run_element.find(_word_tag("rPr"))
    if properties is None:
        return []
    marks: list[tuple[str, str]] = []
    highlight = properties.find(_word_tag("highlight"))
    if highlight is not None:
        value = (highlight.get(_word_tag("val")) or "").strip().lower()
        if value and value != "none":
            marks.append(("highlight", value))
    colour = properties.find(_word_tag("color"))
    if colour is not None:
        value = (colour.get(_word_tag("val")) or "").strip().lower()
        if value and value not in UNMARKED_TEXT_COLOURS:
            marks.append(("colour", value))
    for tag, kind in ((_word_tag("u"), "underline"), (_word_tag("strike"), "strikethrough"),
                      (_word_tag("dstrike"), "strikethrough")):
        element = properties.find(tag)
        if element is None:
            continue
        value = (element.get(_word_tag("val")) or "").strip().lower()
        # An `on` toggle with no `w:val` is on; `none`/`0`/`false` are the ways Word writes it off.
        if value in ("none", "0", "false"):
            continue
        if not any(existing_kind == kind for existing_kind, _ in marks):
            marks.append((kind, ""))
    return marks


def _paragraph_emphasis(paragraph_element) -> list[dict]:
    """One paragraph's marked runs, merged into spans: `[{"kind", "detail", "text"}]`.

    Walked separately from `_walk_runs` so deleted text cannot leak out through a second door:
    `w:del` subtrees are skipped (deletions live in `trackedChanges.deletions`). Consecutive runs
    sharing a mark merge, since Word splits sentences into many runs.
    """
    spans: list[dict] = []

    def walk(element, inside_hyperlink: bool = False) -> None:
        for child in element:
            tag = child.tag
            if tag == _word_tag("del"):
                continue
            if tag == _word_tag("r"):
                text = _run_text(child)
                if not text.strip():
                    # Whitespace joins EVERY open span (a run can carry two marks) and never opens one.
                    if text:
                        for span in spans:
                            if span["open"]:
                                span["text"] += text
                    continue
                marks = _run_emphasis_marks(child)
                if inside_hyperlink:
                    # Blue underlined text inside `w:hyperlink` is link styling, not an authored mark; a highlight or
                    # strikethrough on a link still counts.
                    marks = [(kind, detail) for kind, detail in marks
                             if kind in ("highlight", "strikethrough")]
                for span in spans:
                    span["open"] = False
                for kind, detail in marks:
                    for span in reversed(spans):
                        if span["kind"] == kind and span["detail"] == detail and span["mergeable"]:
                            span["text"] += text
                            span["open"] = True
                            break
                    else:
                        spans.append({"kind": kind, "detail": detail, "text": text,
                                      "open": True, "mergeable": True})
                # An unmarked run ends every open span.
                for span in spans:
                    if not span["open"]:
                        span["mergeable"] = False
            elif tag == _word_tag("hyperlink"):
                walk(child, inside_hyperlink=True)
            elif tag in (_word_tag("ins"), _word_tag("smartTag")):
                walk(child, inside_hyperlink)

    walk(paragraph_element)
    return [{"kind": span["kind"], "detail": span["detail"], "text": span["text"].strip()}
            for span in spans if span["text"].strip()]


def _heading_outline(document) -> tuple[list[dict], int]:
    """The document's headings, in order, as `[{"level", "text"}]`.

    From the built-in style name (English whatever the locale) or `w:outlineLvl` (0-based), whichever
    fires first.
    """
    from docx.text.paragraph import Paragraph

    headings: list[dict] = []
    omitted = 0
    # Every body `w:p`, not `document.paragraphs`, which misses table cells. Floating text boxes stay
    # out of scope.
    for paragraph_element in document.element.body.iter(_word_tag("p")):
        paragraph = Paragraph(paragraph_element, document)
        text = paragraph.text.strip()
        if not text:
            continue
        level = None
        try:
            style_name = (paragraph.style.name or "") if paragraph.style is not None else ""
        except Exception:  # noqa: BLE001 - a paragraph whose style was deleted from styles.xml
            style_name = ""
        match = re.match(r"^Heading (\d+)$", style_name)
        if match:
            level = int(match.group(1))
        elif style_name in ("Title", "Subtitle"):
            level = 1 if style_name == "Title" else 2
        else:
            properties = paragraph_element.find(_word_tag("pPr"))
            if properties is not None:
                outline = properties.find(_word_tag("outlineLvl"))
                if outline is not None:
                    value = outline.get(_word_tag("val"))
                    if value is not None and value.isdigit() and int(value) < 9:
                        level = int(value) + 1
        if level is not None:
            if len(headings) < MAX_HEADINGS:
                headings.append({"level": level, "text": text})
            else:
                omitted += 1
    return headings, omitted


def _docx_pictures(body_element, page_area: int,
                   document_part=None) -> tuple[list[tuple[str, float | None]], list[dict]]:
    """Every picture the body places: `(key, coverage)` pairs, and the sidecar records beside them.

    One walk in document order over `wp:inline` and `wp:anchor` (which `inline_shapes` misses), with a
    paragraph counter giving each record its `paragraph`. The placement key is the `r:embed`, so a
    repeated picture is recognisably one picture. A drawing with no `a:blip` is not a picture. Without
    `document_part` no bytes can be resolved and no records are returned. Overlap is asked only of
    floating drawings; an inline drawing cannot be covered.
    """
    extent_tag = f"{{{WORD_DRAWING_NAMESPACE}}}extent"
    embed_attribute = f"{{{RELATIONSHIPS_NAMESPACE}}}embed"
    blip_tag = f"{{{DRAWING_NAMESPACE}}}blip"
    paragraph_tag = _word_tag("p")
    inline_tag = f"{{{WORD_DRAWING_NAMESPACE}}}inline"
    anchor_tag = f"{{{WORD_DRAWING_NAMESPACE}}}anchor"

    placements: list[tuple[str, float | None]] = []
    drawings: list[dict] = []
    paragraph_index = -1
    index = 0
    for element in body_element.iter():
        if element.tag == paragraph_tag:
            paragraph_index += 1
            continue
        if element.tag not in (inline_tag, anchor_tag):
            continue
        index += 1
        blip = next(iter(element.iter(blip_tag)), None)
        if blip is None:
            continue
        wrapper_name = "anchor" if element.tag == anchor_tag else "inline"
        # Positional key only when the picture states no relationship; such a picture is never furniture.
        relationship_id = blip.get(embed_attribute)
        key = relationship_id or f"{wrapper_name} {index}"
        width = height = 0
        extent = element.find(extent_tag)
        if extent is not None:
            try:
                width, height = int(extent.get("cx") or 0), int(extent.get("cy") or 0)
            except ValueError:
                width = height = 0
        coverage: float | None = None
        if width and height and page_area > 0:
            coverage = min(width * height / page_area, 1.0)
        placements.append((key, coverage))
        # Bytes are reachable only through the part owning the relationship; without one, key on the XML.
        content_sha256 = None
        if document_part is not None and relationship_id:
            try:
                content_sha256 = _sha256_of_picture_blob(document_part.related_parts[relationship_id].blob)
            except Exception:  # noqa: BLE001 - a part the document does not resolve stores no bytes
                content_sha256 = None
        picture_element = next(iter(element.iter(f"{{{WORD_PICTURE_NAMESPACE}}}pic")), element)
        drawings.append({
            "element":       element,
            "box":           _word_floating_box(element, width, height) if wrapper_name == "anchor" else None,
            "order":         _word_drawing_stacking_order(element, index),
            # A drawing here always draws something: the `a:blip` is what let it through.
            "visible":       True,
            "bytesSha256":   content_sha256,
            "ownXml":        _normalised_element_xml(picture_element),
            "cropSignature": _source_rectangle_signature(picture_element),
            "placement":     key,
            "coverage":      coverage,
            "paragraph":     None if paragraph_index < 0 else paragraph_index,
        })

    picture_records = []
    for drawing in drawings:
        overlaying = [
            other["ownXml"] for other in _shapes_drawn_over(
                drawing["box"], drawing["order"],
                [other for other in drawings if other is not drawing and other["box"] is not None])
        ]
        picture_records.append(_picture_record(
            key_sha256=_picture_identity_key(drawing["bytesSha256"], drawing["ownXml"],
                                             drawing["cropSignature"], overlaying),
            bytes_sha256=drawing["bytesSha256"],
            kind="raster",
            placement=drawing["placement"],
            coverage=drawing["coverage"],
            paragraph=drawing["paragraph"],
        ))
    return placements, picture_records


# Frames fixed on the page. `paragraph`/`line`/`column`/`character` offsets are relative to text
# around the drawing and cannot be compared.
WORD_PAGE_FIXED_POSITION_FRAMES = {"page", "margin", "topMargin", "bottomMargin",
                                   "leftMargin", "rightMargin", "insideMargin", "outsideMargin"}


def _word_floating_box(anchor_element, width: int, height: int) -> tuple[int, int, int, int] | None:
    """A floating drawing's `(left, top, width, height)` in EMU, or None when none can be compared.

    Only a `wp:posOffset` measured against a page-fixed frame (`WORD_PAGE_FIXED_POSITION_FRAMES`) on both
    axes qualifies. A missing box costs a composite key; an invented one would split a description
    across keys. Known limit: the `relativeFrom` check has no test, because python-docx cannot write
    anchored drawings.
    """
    if not width or not height:
        return None
    offsets = []
    for axis in ("positionH", "positionV"):
        position = anchor_element.find(f"{{{WORD_DRAWING_NAMESPACE}}}{axis}")
        if position is None or position.get("relativeFrom") not in WORD_PAGE_FIXED_POSITION_FRAMES:
            return None
        offset = position.find(f"{{{WORD_DRAWING_NAMESPACE}}}posOffset")
        if offset is None or offset.text is None:
            return None
        try:
            offsets.append(int(offset.text.strip()))
        except ValueError:
            return None
    return (offsets[0], offsets[1], width, height)


def _word_drawing_stacking_order(drawing_element, document_order: int) -> tuple[int, int, int]:
    """Where one Word drawing sits in the body's stacking order, as a tuple that sorts bottom-up.

    `behindDoc`, then `wp:anchor/@relativeHeight`, then document order. An inline drawing gets the
    in-front rank and no height; it has no box, so it is never compared.
    """
    if drawing_element.tag != f"{{{WORD_DRAWING_NAMESPACE}}}anchor":
        return (1, 0, document_order)
    behind_document = (drawing_element.get("behindDoc") or "0") in ("1", "true")
    try:
        relative_height = int(drawing_element.get("relativeHeight") or "0")
    except ValueError:
        relative_height = 0
    return (0 if behind_document else 1, relative_height, document_order)


def _comment_anchor_texts(body_element) -> dict[str, str]:
    """The words each comment is attached to, keyed by the `w:id` on its range.

    Walked over the XML tree, so merged cells cannot double-count. Ranges may overlap and nest.
    """
    open_ids: set[str] = set()
    collected: dict[str, list[str]] = {}
    for element in body_element.iter():
        tag = element.tag
        if tag == _word_tag("commentRangeStart"):
            comment_id = element.get(_word_tag("id"))
            if comment_id is not None:
                open_ids.add(comment_id)
                collected.setdefault(comment_id, [])
        elif tag == _word_tag("commentRangeEnd"):
            open_ids.discard(element.get(_word_tag("id")))
        elif tag == _word_tag("p"):
            # A range that never closes is bounded at its paragraph instead of swallowing the rest of the document.
            open_ids.clear()
        elif tag == _word_tag("r") and open_ids:
            text = _run_text(element)
            if text:
                for comment_id in open_ids:
                    collected[comment_id].append(text)
    anchors: dict[str, str] = {}
    for comment_id, pieces in collected.items():
        text = "".join(pieces).strip()
        if len(text) > MAX_COMMENT_ANCHOR_CHARACTERS:
            text = text[:MAX_COMMENT_ANCHOR_CHARACTERS].rstrip() + "…"
        anchors[comment_id] = text
    return anchors


def _revision_attribution(revision_element) -> dict:
    """Who proposed this and when, as Word records it on a `w:ins`/`w:del`."""
    return {
        "author": revision_element.get(_word_tag("author")) or "",
        "date":   revision_element.get(_word_tag("date")) or "",
    }


def _walk_runs(element, inside_deletion: bool, insertions: list[dict], deletions: list[dict]) -> str:
    """Text under one element, recursing through the wrappers `CT_P.text` cannot see.

    Insertions are returned inline and deletions are not: the document no longer asserts deleted words,
    so they are recorded in the sidecar only. `w:drawing` is not descended into.
    """
    pieces = []
    for child in element:
        tag = child.tag
        if tag == _word_tag("r"):
            pieces.append(_run_text(child))
        elif tag == _word_tag("hyperlink"):
            pieces.append(_walk_runs(child, inside_deletion, insertions, deletions))
        elif tag == _word_tag("ins"):
            inserted = _walk_runs(child, inside_deletion, insertions, deletions)
            # An insertion inside a deletion was withdrawn; the `w:del` records it whole.
            if inserted.strip() and not inside_deletion:
                insertions.append({"text": inserted, **_revision_attribution(child)})
            pieces.append(inserted)
        elif tag == _word_tag("del"):
            deleted = _walk_runs(child, True, insertions, deletions)
            if deleted.strip():
                deletions.append({"text": deleted, **_revision_attribution(child)})
    return "".join(pieces)


def _tracked_change_marker(revisions: list[dict]) -> str:
    """The one marker a paragraph carrying tracked changes leads with, or "" for a clean paragraph.

    English scaffolding, one per paragraph: `lib/content/extraction/Context.ts` masks only line-level
    markers, so per-run wrappers would leak into snippets and tokens.
    """
    if not revisions:
        return ""
    authors: list[str] = []
    for revision in revisions:
        if revision["author"] and revision["author"] not in authors:
            authors.append(revision["author"])
    # Date only, to keep the flowing text short.
    dates = sorted({revision["date"][:10] for revision in revisions if revision["date"]})
    who = ", ".join(authors) if authors else "unnamed author"
    when = f", {dates[-1]}" if dates else ""
    return f"[proposed change — {who}{when}] "


def _paragraph_content(paragraph_element) -> tuple[str, str, list[dict], list[dict]]:
    """One paragraph as `(marker, text, insertions, deletions)`.

    The marker is apart so it does not count toward the near-empty-text measure.
    """
    insertions: list[dict] = []
    deletions: list[dict] = []
    text = _walk_runs(paragraph_element, False, insertions, deletions)
    return _tracked_change_marker(insertions + deletions), text, insertions, deletions


def extract_docx(path: Path) -> Extraction:
    """Word paragraphs and tables as flowing text — deliberately with no page markers.

    A .docx stores no page boundaries (Word paginates at layout time), so a Word extraction offers no
    anchors and the sidecar has one unit whose anchor is null.
    """
    import docx

    document = docx.Document(str(path))
    extraction = Extraction("")
    output_lines = []
    # Counted apart from the emitted text, which also carries `=== Table N ===` markers.
    document_characters = 0
    all_insertions: list[dict] = []
    all_deletions: list[dict] = []
    # `row.cells` repeats a merged cell and linked sections share a footer part, so revisions are
    # deduplicated by element (lxml hashes by identity; `id()` can be reused).
    revised_elements_already_counted: set = set()
    # Emphasis is deduplicated the same way.
    emphasised_elements_already_counted: set = set()
    emphasis_spans: list[dict] = []
    emphasis_summary: dict = {"highlight": {}, "colour": {}, "underline": 0, "strikethrough": 0}

    def collect_emphasis(paragraph_element) -> None:
        """Record this paragraph's marked spans, at most once however often it is handed over."""
        if paragraph_element in emphasised_elements_already_counted:
            return
        emphasised_elements_already_counted.add(paragraph_element)
        for span in _paragraph_emphasis(paragraph_element):
            kind, detail = span["kind"], span["detail"]
            # The summary counts every span, including those the cap refuses.
            if kind in ("highlight", "colour"):
                emphasis_summary[kind][detail] = emphasis_summary[kind].get(detail, 0) + 1
            else:
                emphasis_summary[kind] += 1
            text = span["text"]
            if len(text) > MAX_EMPHASIS_SPAN_CHARACTERS:
                text = text[:MAX_EMPHASIS_SPAN_CHARACTERS].rstrip() + "…"
            emphasis_spans.append({"kind": kind, "detail": detail, "text": text})

    def read_paragraph(paragraph_element, collect_marks: bool = True) -> tuple[str, str]:
        """One paragraph as `(marker, text)`, its revisions recorded at most once on the way past.

        `collect_marks=False` for header and footer parts: template furniture, not signal.
        """
        if collect_marks:
            collect_emphasis(paragraph_element)
        marker, text, insertions, deletions = _paragraph_content(paragraph_element)
        if (insertions or deletions) and paragraph_element not in revised_elements_already_counted:
            revised_elements_already_counted.add(paragraph_element)
            all_insertions.extend(insertions)
            all_deletions.extend(deletions)
        return marker, text

    def paragraph_line(paragraph_element) -> str | None:
        """The line one body paragraph contributes, or None when it has no text left to emit."""
        nonlocal document_characters
        marker, text = read_paragraph(paragraph_element)
        if not text.strip():
            # A fully deleted paragraph emits nothing; its deletion is in the sidecar.
            return None
        document_characters += len(text)
        return marker + text

    for paragraph in document.paragraphs:
        line = paragraph_line(paragraph._p)
        if line is not None:
            output_lines.append(line)
    for table_number, table in enumerate(document.tables, 1):
        output_lines.append(f"=== Table {table_number} ===")
        rows = []
        for row in table.rows:
            cells = []
            for cell in row.cells:
                # Joined with a newline, as `_Cell.text` does: a multi-paragraph cell must not be flattened.
                cell_pieces = []
                for cell_paragraph in cell.paragraphs:
                    marker, text = read_paragraph(cell_paragraph._p)
                    # An empty or fully deleted paragraph contributes an empty line.
                    cell_pieces.append(marker + text if text.strip() else "")
                    document_characters += len(text.strip())
                cells.append("\n".join(cell_pieces).strip())
            rows.append(cells)
        extraction.add_table(None, rows)
        for cells in rows:
            if any(cells):
                output_lines.append(" | ".join(cells))
    extraction.text = "\n".join(output_lines)
    # Headers and footers stay out of the flowing text (no page to anchor them to) and go to the sidecar.
    # Every `w:p` in the part, because their text often sits in a floating text box that
    # `part.paragraphs` misses; `_walk_runs` skips `w:drawing`, so nothing is counted twice.
    header_texts: list[str] = []
    footer_texts: list[str] = []
    for section in document.sections:
        for part, bucket in (
            (getattr(section, "header", None), header_texts),
            (getattr(section, "first_page_header", None), header_texts),
            (getattr(section, "even_page_header", None), header_texts),
            (getattr(section, "footer", None), footer_texts),
            (getattr(section, "first_page_footer", None), footer_texts),
            (getattr(section, "even_page_footer", None), footer_texts),
        ):
            if part is None:
                continue
            try:
                for part_paragraph_element in part._element.iter(_word_tag("p")):
                    marker, part_text = read_paragraph(part_paragraph_element, collect_marks=False)
                    part_text = (marker + part_text).strip()
                    # A linked section repeats its predecessor's part.
                    if part_text and part_text not in bucket:
                        bucket.append(part_text)
            except Exception:  # noqa: BLE001 - a malformed part must not fail the whole extraction
                continue
    extraction.headers = header_texts
    extraction.footers = footer_texts
    # Written even when empty: `[]` says "this document proposes no changes".
    revision_authors: list[str] = []
    for revision in all_insertions + all_deletions:
        if revision["author"] and revision["author"] not in revision_authors:
            revision_authors.append(revision["author"])
    extraction.tracked_changes = {
        "insertions": all_insertions,
        "deletions":  all_deletions,
        "authors":    revision_authors,
    }
    # Written even when empty, as `[]` ("looked, found none").
    comment_anchors = _comment_anchor_texts(document.element.body)
    comments: list[dict] = []
    comments_omitted = 0
    comments_unreadable = 0
    # None when this python-docx predates `Document.comments` (1.2.0): "did not look", never `[]`.
    comments_readable = hasattr(document, "comments")
    try:
        for comment in (document.comments if comments_readable else ()):
            text = (comment.text or "").strip()
            if not text:
                continue
            truncated = len(text) > MAX_DOCX_COMMENT_CHARACTERS
            if truncated:
                text = text[:MAX_DOCX_COMMENT_CHARACTERS].rstrip() + "…"
            timestamp = comment.timestamp
            if len(comments) >= MAX_DOCX_COMMENTS:
                comments_omitted += 1
                continue
            comments.append({
                # Null: a Word document has no anchors; `anchoredText` carries the position.
                "anchor": None,
                "author": comment.author or "",
                # The full timestamp as written, unparsed, as every format's comments carry it.
                "date":   timestamp.isoformat() if timestamp is not None else "",
                "text":   text,
                # Empty when the comment has a reference but no range; never guessed from position.
                "anchoredText": comment_anchors.get(str(comment.comment_id), ""),
                # No replies: Word threads them in `commentsExtended`, which is not read, so the keys are absent.
                "truncated": truncated,
            })
    except Exception:  # noqa: BLE001 - a malformed comments part must not fail the whole extraction
        # Keep what was collected, but count the failure in `commentsUnreadable` so the list does not look complete.
        comments_unreadable += 1
    extraction.comments = comments if comments_readable else None
    extraction.comments_omitted = comments_omitted
    extraction.comments_unreadable = comments_unreadable

    # Deduplicated on (text, address) before the cap.
    link_targets: list[dict] = []
    links_omitted = 0
    intra_document_jumps = 0
    seen_links: set[tuple[str, str]] = set()
    relationships = document.part.rels
    hyperlink_id_attribute = f"{{{RELATIONSHIPS_NAMESPACE}}}id"
    try:
        # Walked over the body XML: `document.paragraphs` misses hyperlinks in table cells.
        for hyperlink in document.element.body.iter(_word_tag("hyperlink")):
            relationship_id = hyperlink.get(hyperlink_id_attribute)
            if not relationship_id or relationship_id not in relationships:
                # A link with no relationship jumps to a bookmark in this document; it is counted, not recorded.
                intra_document_jumps += 1
                continue
            address = (relationships[relationship_id].target_ref or "").strip()
            if not address:
                intra_document_jumps += 1
                continue
            text = "".join(
                _run_text(run) for run in hyperlink.iter(_word_tag("r"))
            ).strip()
            key = (text, address)
            if key in seen_links:
                continue
            seen_links.add(key)
            if len(link_targets) >= MAX_DOCX_LINKS:
                links_omitted += 1
                continue
            # `anchor: None` rather than an absent key: a Word document has no pages.
            link_targets.append({"anchor": None, "text": text, "url": address})
        links_unreadable = 0
    except Exception:  # noqa: BLE001 - a malformed relationship must not fail the whole extraction
        # Keep what was collected, and count the failure rather than claim `omitted: 0`.
        links_unreadable = 1
    extraction.links = {
        "targets":            link_targets,
        "omitted":            links_omitted,
        "intraDocumentJumps": intra_document_jumps,
        "unreadable":         links_unreadable,
    }

    # Written even when nothing is marked.
    extraction.emphasis = {
        "spans":   emphasis_spans[:MAX_EMPHASIS_SPANS],
        "omitted": max(0, len(emphasis_spans) - MAX_EMPHASIS_SPANS),
        "summary": emphasis_summary,
    }
    # Coverage against one page, the only unit a Word document has; with one unit nothing can be furniture.
    page_area = 0
    try:
        first_section = document.sections[0]
        page_area = (first_section.page_width or 0) * (first_section.page_height or 0)
    except Exception:  # noqa: BLE001 - a document with no section states no page size
        page_area = 0
    try:
        placements, picture_records = _docx_pictures(document.element.body, page_area, document.part)
    except Exception:  # noqa: BLE001 - a malformed drawing must not fail the whole extraction
        placements, picture_records = [], []
    picture_count = len(placements)
    extraction.headings, extraction.headings_omitted = _heading_outline(document)
    extraction.add_unit(
        None,
        document_characters,
        pictures=picture_count,
        tables=len(document.tables),
        picture_placements=placements,
        picture_records=picture_records,
    )
    return extraction


# --- what a PDF page draws: its raster streams and its own path drawings ---
# Read through PyMuPDF (poppler stays for text and the tag tree): `xref_stream_raw` gives the stream
# as stored, where `pdfimages` re-encodes; `get_image_rects` gives every placement's rectangle; and
# `get_drawings` + `cluster_drawings` give vector content an identity. The ranking is unchanged.


def _pdf_rounded_points(value: float) -> str:
    """One coordinate, rounded to `PICTURE_PATH_ROUNDING_POINTS`, with `-0.0` spelled as `0.0`."""
    rounded = round(value / PICTURE_PATH_ROUNDING_POINTS) * PICTURE_PATH_ROUNDING_POINTS
    return f"{rounded + 0.0:.1f}"


def _pdf_drawing_item_numbers(item) -> tuple[list[tuple[float, float]], list[float]]:
    """One path item unpacked as `(the points it places, the plain numbers beside them)`.

    Only points are translated to the region origin; a rectangle's orientation integer is not. An
    unknown item shape contributes its scalars rather than nothing, so it cannot hash as empty.
    """
    points: list[tuple[float, float]] = []
    scalars: list[float] = []
    for value in item[1:]:
        if hasattr(value, "x") and hasattr(value, "y"):  # a Point
            points.append((float(value.x), float(value.y)))
        elif hasattr(value, "x0") and hasattr(value, "y1"):  # a Rect
            points.extend([(float(value.x0), float(value.y0)), (float(value.x1), float(value.y1))])
        elif hasattr(value, "ul"):  # a Quad: four corner points
            points.extend((float(corner.x), float(corner.y))
                          for corner in (value.ul, value.ur, value.lr, value.ll))
        elif isinstance(value, (int, float)):
            scalars.append(float(value))
    return points, scalars


def _pdf_drawing_region_key(drawings: list, origin_x: float, origin_y: float) -> str:
    """The identity of one merged region of drawn paths: its commands, translated and rounded.

    Translated to the region's origin so the same chart elsewhere hashes alike; colours and stroke
    widths are kept, since a recoloured plot is a different picture.
    """
    pieces: list[str] = []
    for drawing in drawings:
        pieces.append("|".join([
            str(drawing.get("type") or ""),
            _pdf_colour_signature(drawing.get("color")),
            _pdf_colour_signature(drawing.get("fill")),
            "" if drawing.get("width") is None else _pdf_rounded_points(float(drawing["width"])),
            "1" if drawing.get("closePath") else "0",
        ]))
        for item in drawing.get("items") or []:
            points, scalars = _pdf_drawing_item_numbers(item)
            pieces.append(str(item[0]) + ":" + ",".join(
                [f"{_pdf_rounded_points(x - origin_x)} {_pdf_rounded_points(y - origin_y)}"
                 for x, y in points]
                + [f"{scalar:.3f}" for scalar in scalars]))
    return _sha256_of_parts(*pieces)


def _pdf_colour_signature(colour) -> str:
    """One stroke or fill colour as text rounded to three places, or `""` where the path states none."""
    if colour is None:
        return ""
    try:
        return ",".join(f"{float(component):.3f}" for component in colour)
    except TypeError:
        return f"{float(colour):.3f}"


def _pdf_raster_graphics(document, page, page_area: float,
                         stream_digests: dict[int, str | None]) -> tuple[list, list]:
    """One page's raster placements: the `(key, coverage)` pairs and the sidecar records.

    Transparency masks (`smask` targets and `/ImageMask` stencils) and images placed nowhere are
    excluded. `stream_digests` is a per-document memo keyed on xref, so a logo on every page is hashed once.
    """
    images = page.get_images(full=True)
    soft_mask_xrefs = {image[1] for image in images if len(image) > 1 and image[1]}
    placements: list[tuple[str, float | None]] = []
    records: list[dict] = []
    for image in images:
        xref, pixel_width, pixel_height = image[0], image[2], image[3]
        if xref in soft_mask_xrefs:
            continue
        try:
            if document.xref_get_key(xref, "ImageMask")[1] == "true":
                continue
        except Exception:  # noqa: BLE001 - an xref whose keys cannot be read is treated as an image
            pass
        if xref not in stream_digests:
            try:
                stream = document.xref_stream_raw(xref)
            except Exception:  # noqa: BLE001 - a stream that cannot be read has no identity
                stream = None
            # None is cached too.
            stream_digests[xref] = _sha256_of_picture_blob(stream)
        bytes_sha256 = stream_digests[xref]
        try:
            rectangles = page.get_image_rects(xref, transform=True)
        except Exception:  # noqa: BLE001 - an image the page cannot place is not on it
            rectangles = []
        for entry in rectangles:
            rectangle = entry[0] if isinstance(entry, tuple) else entry
            if rectangle.width <= 0 or rectangle.height <= 0:
                continue
            coverage = None if page_area <= 0 else min(abs(rectangle.get_area()) / page_area, 1.0)
            # The key is the stream, plus the placed size when the aspect deviates beyond
            # `PDF_PLACEMENT_ASPECT_TOLERANCE`.
            key = bytes_sha256
            if bytes_sha256 is None:
                # Nothing identifies this placement, and its position would be an unstable identity, so it is left out.
                continue
            if pixel_width and pixel_height:
                placed_aspect = rectangle.width / rectangle.height
                pixel_aspect = pixel_width / pixel_height
                if abs(placed_aspect / pixel_aspect - 1.0) > PDF_PLACEMENT_ASPECT_TOLERANCE:
                    key = _sha256_of_parts(bytes_sha256,
                                           str(round(rectangle.width)),
                                           str(round(rectangle.height)))
            placements.append((f"object {xref}", coverage))
            records.append(_picture_record(
                key_sha256=key,
                bytes_sha256=bytes_sha256,
                kind="raster",
                placement=_pdf_placement_key(rectangle),
                coverage=coverage,
            ))
    inline_placements, inline_records = _pdf_inline_raster_graphics(page, page_area)
    return placements + inline_placements, records + inline_records


def _pdf_inline_raster_graphics(page, page_area: float) -> tuple[list, list]:
    """The page's **inline** images — `BI … ID … EI` in the content stream — as placements and records.

    They have no xref, so `get_images` misses them; `get_image_info(xrefs=True)` reports them with
    `xref: 0`. With no stream to hash, the key is a size signature, `sha256("inline" ‖ "<W>x<H>")`, and
    `bytesSha256` is null: equal-sized inline ornaments share a key, which beats denying a picture.
    """
    placements: list[tuple[str, float | None]] = []
    records: list[dict] = []
    try:
        entries = page.get_image_info(xrefs=True)
    except Exception:  # noqa: BLE001 - a page whose image info will not read states no inline image
        return placements, records
    for entry in entries:
        # `xref` 0 is inline; anything else was already recorded from `get_images`.
        if entry.get("xref"):
            continue
        box = entry.get("bbox")
        if not box or len(box) != 4:
            continue
        left, top, right, bottom = (float(coordinate) for coordinate in box)
        if right <= left or bottom <= top:
            continue
        coverage = None if page_area <= 0 else min(((right - left) * (bottom - top)) / page_area, 1.0)
        size_signature = f"{int(entry.get('width') or 0)}x{int(entry.get('height') or 0)}"
        placements.append((f"size {size_signature}", coverage))
        records.append(_picture_record(
            key_sha256=_sha256_of_parts("inline", size_signature),
            bytes_sha256=None,
            kind="raster",
            placement=_pdf_box_placement_key(left, top, right, bottom),
            coverage=coverage,
        ))
    return placements, records


def _pdf_placement_key(rectangle) -> str:
    """A PyMuPDF rectangle on the page as `x0,y0,x1,y1` in points, rounded so two reads agree."""
    return _pdf_box_placement_key(rectangle.x0, rectangle.y0, rectangle.x1, rectangle.y1)


def _pdf_box_placement_key(left: float, top: float, right: float, bottom: float) -> str:
    """The same spelling, for a box stated as four plain numbers rather than as a `Rect`."""
    return ",".join(_pdf_rounded_points(coordinate) for coordinate in (left, top, right, bottom))


def _pdf_vector_graphics(page, page_area: float) -> list[dict]:
    """One page's drawn content, merged into regions and keyed on the paths each region holds.

    Two steps, and the order is the measurement rather than a preference. `cluster_drawings` merges
    neighbouring paths at `PDF_DRAWING_MERGE_TOLERANCE_POINTS`, which is gate 1's number and is
    documented where the constant is; then `PDF_DRAWING_REGION_FLOOR` drops what is left over as a
    rule, a bullet or a page border. Merging first is what the sweep decided: at PyMuPDF's own
    tolerance the page this exists for splits into twenty tiles none of which clears 8% of the page,
    so a floor applied to raw clusters keeps one tile of a chart and calls it the picture.

    A page whose only content is text produces nothing here, which is the common case: 91 of the
    reference corpus's 2 276 pages draw no path at all and a further 586 draw nothing that survives
    the merge and the floor.
    """
    try:
        drawings = page.get_drawings()
    except Exception:  # noqa: BLE001 - a page whose content stream will not parse draws nothing
        return []
    if not drawings or page_area <= 0:
        return []
    try:
        regions = page.cluster_drawings(drawings=drawings,
                                        x_tolerance=PDF_DRAWING_MERGE_TOLERANCE_POINTS,
                                        y_tolerance=PDF_DRAWING_MERGE_TOLERANCE_POINTS)
    except Exception:  # noqa: BLE001 - a clustering that fails leaves the page's drawings unkeyed
        return []
    records = []
    for region in regions:
        coverage = abs(region.get_area()) / page_area
        if coverage < PDF_DRAWING_REGION_FLOOR:
            continue
        members = [drawing for drawing in drawings
                   if drawing.get("rect") is not None and region.contains(drawing["rect"])]
        if not members:
            continue
        records.append(_picture_record(
            key_sha256=_pdf_drawing_region_key(members, region.x0, region.y0),
            bytes_sha256=None,
            kind="vector",
            placement=_pdf_placement_key(region),
            coverage=min(coverage, 1.0),
        ))
    return records


# Printed once per run: the venv's libraries are a fact about the machine.
_PYMUPDF_ABSENCE_REPORTED = False


def _require_pymupdf():
    """The PyMuPDF module, or an error that fails this document's extraction.

    PyMuPDF is part of the venv `setup.sh` installs. A missing one must fail the extraction (which
    `--missing` retries) rather than write a sidecar denying every picture and stamped as current.
    """
    global _PYMUPDF_ABSENCE_REPORTED
    try:
        import pymupdf
    except Exception as error:  # noqa: BLE001 - a half-installed library fails as an absent one
        if not _PYMUPDF_ABSENCE_REPORTED:
            _PYMUPDF_ABSENCE_REPORTED = True
            print("Error: PyMuPDF could not be imported, and extractor v13 needs it to read what a "
                  "PDF's pages draw. Run setup.sh to install the extraction libraries into the vkb "
                  "venv. No PDF is extracted until it is there, so none is left carrying a sidecar "
                  "that denies pictures nobody looked for.", file=sys.stderr)
        raise RuntimeError(f"PyMuPDF is not available ({type(error).__name__}) — run setup.sh") from error
    return pymupdf


def _pdf_graphics_per_page(path: Path) -> dict | None:
    """Every page's graphics, or **None** when the file itself would not open.

    Three distinct statements: None (the file could not be opened), an entry whose `records` and
    `rasters` are None (that page's read failed), and `records == []` (examined, draws nothing).
    """
    pymupdf = _require_pymupdf()
    try:
        document = pymupdf.open(str(path))
    except Exception:  # noqa: BLE001 - an encrypted or corrupt file says nothing about its pictures
        return None
    # One memo for the whole document; see `_pdf_raster_graphics`.
    stream_digests: dict[int, str | None] = {}
    per_page: dict[int, dict] = {}
    try:
        for page_number, page in enumerate(document, 1):
            try:
                # Per page, because an appendix fold-out can state a different MediaBox.
                page_area = abs(page.rect.get_area())
                placements, raster_records = _pdf_raster_graphics(document, page, page_area, stream_digests)
                per_page[page_number] = {
                    "placements": placements,
                    "records":    raster_records + _pdf_vector_graphics(page, page_area),
                    "rasters":    len(placements),
                }
            except Exception:  # noqa: BLE001 - one unreadable page must not cost the others theirs
                per_page[page_number] = {"placements": [], "records": None, "rasters": None}
    finally:
        document.close()
    return per_page


# --- A tagged PDF's structure tree ---
# `pdfinfo -struct-text` prints the tagged tree with the text each `Table`/`TR`/`TH`/`TD` owns: the
# only place a PDF states which value belongs to which label. Attributes (`/RowSpan 1`) are
# recognised by their leading `/`, not by indentation; quoted text and `["..."]` alt text may wrap
# lines; stderr noise for non-standard tags is discarded. The tree carries no page numbers, so a PDF
# table's anchor is null: guessing a page from the text proved confidently wrong.

_STRUCT_OBJECT_REFERENCE = re.compile(r"^Object \d+ \d+$")


def _struct_tree_logical_lines(output: str):
    """The tree's lines, with a string or an alt text broken across lines put back together.

    An alt text closes at `"]` anywhere after its `["` (poppler prints `:` after it), not at the end of
    the line. An unclosed string runs to the end of the file rather than being dropped, so the caller's
    Table count notices the mis-parse.
    """
    pending: str | None = None
    closer = '"'
    for raw_line in output.splitlines():
        if pending is not None:
            pending += "\n" + raw_line
            if raw_line.rstrip().endswith(closer):
                yield pending
                pending = None
            continue
        stripped = raw_line.strip()
        if stripped.startswith('"') and not (len(stripped) >= 2 and stripped.endswith('"')):
            pending, closer = raw_line, '"'
            continue
        alt_text_start = stripped.find('["')
        if alt_text_start >= 0 and '"]' not in stripped[alt_text_start + 2:]:
            pending, closer = raw_line, '"]'
            continue
        yield raw_line
    if pending is not None:
        yield pending


def _parse_struct_tree(output: str) -> dict:
    """The printed tree as nested dicts: `{tag, inline, attributes, children}`.

    `children` holds `("text", str)` and `("node", dict)` pairs in document order. A synthetic root
    holds the top-level elements, since the real root tag varies by producer.
    """
    root: dict = {"tag": "", "inline": False, "block": False, "attributes": {}, "children": []}
    stack: list[tuple[int, dict]] = [(-2, root)]
    for line in _struct_tree_logical_lines(output):
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("/"):
            fields = stripped.split()
            if len(fields) >= 2:
                stack[-1][1]["attributes"][fields[0][1:]] = fields[1]
            continue
        indent = len(line) - len(line.lstrip(" "))
        while len(stack) > 1 and stack[-1][0] >= indent:
            stack.pop()
        parent = stack[-1][1]
        if stripped.startswith('"'):
            parent["children"].append(("text", stripped[1:-1] if stripped.endswith('"') else stripped[1:]))
            continue
        if _STRUCT_OBJECT_REFERENCE.match(stripped):
            continue
        node = {
            "tag": stripped.split(" ", 1)[0].rstrip(":"),
            "inline": "(inline)" in stripped,
            # `(block)` and `(inline)` are both recorded; `NonStruct` carries neither.
            "block": "(block)" in stripped,
            "attributes": {},
            "children": [],
        }
        parent["children"].append(("node", node))
        stack.append((indent, node))
    return root


def _struct_cell_text(cell: dict) -> str:
    """One cell's text, with the line breaks the document marks and no others.

    A string reached through an `(inline)` element continues its line, as does the next one; a seam
    with a space on either side is a run boundary, not a break; a `(block)` element starts and ends a
    line and outranks the space rule. A break inside one string is dropped by poppler and not guessed
    at, so quote from the `.txt` and use these cells for pairing values with labels. Nested tables get
    their own entry.
    """
    lines: list[str] = []
    previous_was_inline = False
    line_is_open = False

    def walk(node: dict, inside_inline: bool) -> None:
        nonlocal previous_was_inline, line_is_open
        for kind, value in node["children"]:
            if kind == "text":
                if not value.strip():
                    continue
                continues_line = line_is_open and bool(lines) and (
                    inside_inline or previous_was_inline
                    or lines[-1][-1:].isspace() or value[:1].isspace()
                )
                if continues_line:
                    lines[-1] += value
                else:
                    lines.append(value)
                previous_was_inline = inside_inline
                line_is_open = True
                continue
            if value["tag"] == "Table":
                continue
            if value["block"]:
                line_is_open = False
            walk(value, inside_inline or value["inline"])
            if value["block"]:
                line_is_open = False

    walk(cell, False)
    return "\n".join(line.strip() for line in lines).strip()


def _struct_table_grid(table: dict) -> list[list[str]]:
    """One `Table` element as a grid of cell strings, column *n* meaning the same thing in every row.

    `RowSpan`/`ColSpan` place each cell at the column it occupies and leave the covered positions empty.
    Rows are not padded. Spans are clamped to the `add_table` caps so a broken producer cannot exhaust
    memory.
    """
    rows: list[dict] = []

    def collect_rows(node: dict) -> None:
        for kind, value in node["children"]:
            if kind != "node":
                continue
            if value["tag"] == "Table":  # a nested table's rows are its own
                continue
            if value["tag"] == "TR":
                rows.append(value)
                continue
            collect_rows(value)  # THead / TBody / TFoot and any grouping element between

    collect_rows(table)
    grid: list[list[str]] = []
    # Column index -> how many further rows a cell above still covers it for.
    covered_by_rows_above: dict[int, int] = {}
    for row in rows:
        line: list[str] = []

        def take_covered_columns() -> None:
            while covered_by_rows_above.get(len(line), 0) > 0:
                covered_by_rows_above[len(line)] -= 1
                line.append("")

        for kind, value in row["children"]:
            if kind != "node" or value["tag"] not in ("TD", "TH"):
                continue
            take_covered_columns()
            try:
                row_span = min(max(1, int(value["attributes"].get("RowSpan", "1"))), MAX_TABLE_ROWS)
                column_span = min(max(1, int(value["attributes"].get("ColSpan", "1"))), MAX_TABLE_COLUMNS)
            except ValueError:  # an attribute poppler printed in a shape we do not model
                row_span = column_span = 1
            text = _struct_cell_text(value)
            for offset in range(column_span):
                if row_span > 1:
                    covered_by_rows_above[len(line)] = row_span - 1
                line.append(text if offset == 0 else "")
        take_covered_columns()
        grid.append(line)
    return grid


_STRUCT_TABLE_ELEMENT = re.compile(r"(?m)^\s*Table\b")


def _pdf_struct_tree(path: Path, with_text: bool) -> str | None:
    """One `pdfinfo` structure run, or None when nothing could be read.

    `-struct` (tags only) is cheap; `-struct-text` can be very slow, so it is run only when the tags
    declare a table. A non-zero exit, empty output or a timeout all mean nothing looked.
    """
    try:
        result = subprocess.run(
            ["pdfinfo", "-struct-text" if with_text else "-struct", str(path)],
            capture_output=True, text=True, encoding="utf-8", timeout=PDF_TOOL_TIMEOUT_SECONDS,
        )
    except Exception:  # noqa: BLE001 - a poppler without -struct must not fail the extraction
        return None
    if result.returncode != 0 or not result.stdout.strip():
        return None
    return result.stdout


def _pdf_struct_tables(path: Path) -> list[list[list[str]]] | None:
    """Every table the document's own tagging declares, or None when nothing could read it.

    None, not `[]`, for an untagged PDF. The tag-only pass also checks the text pass: parsing fewer
    tables than it counted yields None. Every failure is guarded so losing tables never costs the text.
    """
    tags = _pdf_struct_tree(path, with_text=False)
    if tags is None:
        return None
    declared_tables = len(_STRUCT_TABLE_ELEMENT.findall(tags))
    if declared_tables == 0:
        return []
    output = _pdf_struct_tree(path, with_text=True)
    if output is None:
        return None
    tables: list[list[list[str]]] = []
    try:
        root = _parse_struct_tree(output)

        def walk(node: dict) -> None:
            for kind, value in node["children"]:
                if kind != "node":
                    continue
                if value["tag"] == "Table":
                    tables.append(_struct_table_grid(value))
                walk(value)  # descend regardless, so a table inside a cell is found too

        walk(root)
    except Exception:  # noqa: BLE001 - a tree we cannot parse is one nothing read, never one with no tables
        return None
    return tables if len(tables) >= declared_tables else None
# --- what a PDF points at, and how it says it is organised ---
# `pdftotext` drops every link's href; `pdftohtml -xml` returns the annotations and the bookmark
# outline in one pass.

# `<a href="…">…</a>`, where the inner XML may carry `<b>`/`<i>` markup poppler adds.
_PDF_XML_ANCHOR = re.compile(r'<a href="([^"]*)"[^>]*>(.*?)</a>', re.S)
_PDF_XML_PAGE_OPEN = re.compile(r'<page number="(\d+)"')
# Outline depth is stated by `<outline>` elements between items, so it is tracked while scanning.
# Item attributes are captured whole: an unresolved bookmark is a bare `<item>` with no page.
_PDF_XML_OUTLINE_TOKEN = re.compile(r"<outline>|</outline>|<item([^>]*)>(.*?)</item>", re.S)
_PDF_XML_ITEM_PAGE = re.compile(r'\bpage="(\d+)"')
_XML_TAG = re.compile(r"<[^>]*>")
_WHITESPACE_RUN = re.compile(r"\s+")


def _pdf_link_text(inner_xml: str) -> str:
    """One link's visible text: markup removed, entities resolved, whitespace normalised."""
    return _WHITESPACE_RUN.sub(" ", html.unescape(_XML_TAG.sub("", inner_xml))).strip()


def _merged_link_text(run_parts: list[tuple[str, bool]]) -> str:
    """One link's visible text, reassembled from the text boxes poppler split it into.

    Each text box is a line; a space is put back only where the characters would otherwise touch
    (`ERP` + `AB-C` must not become `ERPAB-C`).
    """
    merged = ""
    for inner_xml, starts_new_text_box in run_parts:
        piece = _WHITESPACE_RUN.sub(" ", html.unescape(_XML_TAG.sub("", inner_xml)))
        if starts_new_text_box and merged and piece and merged[-1].isalnum() and piece[0].isalnum():
            merged += " "
        merged += piece
    return merged.strip()


def _pdf_links_and_outline(path: Path) -> tuple[dict | None, dict | None]:
    """A PDF's external link targets and its bookmark outline, via poppler's `pdftohtml -xml`.

    `(None, None)` when poppler could not answer. An empty `targets` means "no link over this document's
    text": an annotation over a picture has no `<a>`.

    Consecutive runs of one href are one link, and one row is kept per `(page, url)` with its first
    wording. A target on three or more pages is furniture, recorded once with `repeatedOnPages`. Jumps
    to `<own stem>.html#N` are the converter's intra-document navigation: counted in
    `intraDocumentJumps`, never recorded.
    """
    try:
        # `errors="replace"`: one broken glyph must not cost every link.
        result = subprocess.run(
            ["pdftohtml", "-xml", "-i", "-stdout", str(path)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=PDF_TOOL_TIMEOUT_SECONDS,
        )
    except Exception:  # noqa: BLE001 - an old poppler without pdftohtml must not fail the extraction
        return None, None
    if result.returncode != 0:
        return None, None
    document_xml = result.stdout

    # Deduplicated on `(page, destination)` like the targets, so the two counts compare.
    intra_document_jumps: set[tuple[int, str]] = set()
    merged_links: list[tuple[int, str, str]] = []
    # The converter's own navigation href, matched against this document's stem only.
    own_html_export = f"{path.stem}.html#"
    page_sections = _PDF_XML_PAGE_OPEN.split(document_xml)
    for section_index in range(1, len(page_sections), 2):
        page_number = int(page_sections[section_index])
        page_xml = page_sections[section_index + 1]
        # An empty url closes the open group; the trailing one flushes the last group.
        runs: list[tuple[str, str, bool]] = []
        previous_anchor_end = 0
        for anchor in _PDF_XML_ANCHOR.finditer(page_xml):
            url = html.unescape(anchor.group(1))
            # A text box is a line, so `_merged_link_text` has a line break to restore here.
            crossed_a_text_box = "</text>" in page_xml[previous_anchor_end:anchor.start()]
            previous_anchor_end = anchor.end()
            if (
                "://" not in url
                and url.startswith(own_html_export)
                and url[len(own_html_export):].isdigit()
            ):
                intra_document_jumps.add((page_number, url))
                runs.append(("", "", False))
                continue
            runs.append((url, anchor.group(2), crossed_a_text_box))
        runs.append(("", "", False))
        open_url = ""
        open_parts: list[tuple[str, bool]] = []
        for url, inner_xml, crossed_a_text_box in runs:
            if url != open_url:
                if open_url:
                    merged_links.append((page_number, open_url, _merged_link_text(open_parts)))
                open_url, open_parts = url, []
            open_parts.append((inner_xml, crossed_a_text_box))

    # Insertion order is reading order; every step below preserves it.
    first_row_per_page_and_url: dict[tuple[int, str], dict] = {}
    for page_number, url, text in merged_links:
        if len(text) > MAX_LINK_TEXT_CHARACTERS:
            text = text[:MAX_LINK_TEXT_CHARACTERS].rstrip() + "…"
        first_row_per_page_and_url.setdefault(
            (page_number, url), {"anchor": f"page {page_number}", "text": text, "url": url})
    pages_holding_url: dict[str, int] = {}
    for _, url in first_row_per_page_and_url:
        pages_holding_url[url] = pages_holding_url.get(url, 0) + 1
    targets: list[dict] = []
    repeated_urls_already_recorded: set[str] = set()
    for (_, url), row in first_row_per_page_and_url.items():
        page_count = pages_holding_url[url]
        if page_count >= TEMPLATE_LINK_REPEATS_ON_PAGES:
            if url in repeated_urls_already_recorded:
                continue
            repeated_urls_already_recorded.add(url)
            # Present only on a row the furniture rule collapsed.
            row = {**row, "repeatedOnPages": page_count}
        targets.append(row)
    links = {
        "targets": targets[:MAX_PDF_LINKS],
        "omitted": max(0, len(targets) - MAX_PDF_LINKS),
        "intraDocumentJumps": len(intra_document_jumps),
        # Always zero here: a poppler failure raises rather than returning a partial list.
        "unreadable":         0,
    }

    # The outline follows the last page, so the pages are split off first.
    outline_xml = document_xml.rsplit("</page>", 1)[-1]
    # A bookmark with no page, or one past the last page, is refused and counted.
    last_page_number = int(page_sections[-2]) if len(page_sections) > 1 else 0
    items: list[dict] = []
    unplaced_items = 0
    depth = 0
    for token in _PDF_XML_OUTLINE_TOKEN.finditer(outline_xml):
        if token.group(0) == "<outline>":
            depth += 1
        elif token.group(0) == "</outline>":
            depth -= 1
        else:
            page_attribute = _PDF_XML_ITEM_PAGE.search(token.group(1))
            page_number = int(page_attribute.group(1)) if page_attribute else 0
            if not 1 <= page_number <= last_page_number:
                unplaced_items += 1
                continue
            title = _pdf_link_text(token.group(2))
            if len(title) > MAX_OUTLINE_TITLE_CHARACTERS:
                title = title[:MAX_OUTLINE_TITLE_CHARACTERS].rstrip() + "…"
            # `level` distinguishes a table of contents from a flat list.
            items.append({"title": title, "page": page_number, "level": max(0, depth - 1)})
    outline = {
        "items": items[:MAX_OUTLINE_ITEMS],
        "omitted": max(0, len(items) - MAX_OUTLINE_ITEMS) + unplaced_items,
    }
    return links, outline


def extract_pdf(path: Path) -> Extraction:
    # pdftotext emits UTF-8; decode explicitly so a non-UTF-8 locale can't corrupt the text.
    result = subprocess.run(
        ["pdftotext", "-layout", "-enc", "UTF-8", str(path), "-"],
        capture_output=True, text=True, encoding="utf-8", timeout=PDF_TOOL_TIMEOUT_SECONDS,
    )
    if result.returncode != 0:
        raise RuntimeError(f"pdftotext: {result.stderr.strip()[:200]}")
    extraction = Extraction(result.stdout, anchor_unit="page")
    # Both stay None when poppler could not answer.
    extraction.links, extraction.outline = _pdf_links_and_outline(path)
    graphics_per_page = _pdf_graphics_per_page(path)
    # Matches `lib/content/extraction/Anchors.ts`: pdftotext ends every page with a form feed, so only
    # ONE trailing feed is an artefact. Stripping them all loses blank trailing pages.
    page_texts = re.sub(r"\f[ \t\r\n]*$", "", result.stdout).split("\f") if "\f" in result.stdout else ([result.stdout] if result.stdout else [])
    for page_number, page_text in enumerate(page_texts, 1):
        # None means nobody looked (whole file or one page), never 0 or `[]`. `pictures` counts rasters only.
        page_graphics = None if graphics_per_page is None else graphics_per_page.get(page_number)
        extraction.add_unit(
            f"page {page_number}", len(page_text.strip()),
            pictures=None if page_graphics is None else page_graphics["rasters"],
            picture_placements=None if page_graphics is None else page_graphics["placements"],
            picture_records=None if page_graphics is None else page_graphics["records"])
    structural_tables = _pdf_struct_tables(path)
    # An untagged PDF omits the key rather than denying tables.
    extraction.tables_examined = structural_tables is not None
    for rows in structural_tables or []:
        # No anchor: the tag tree names no page.
        extraction.add_table(None, rows)
    # No `tables=` on the units, so no ranking moves: the grid is in the sidecar.
    return extraction


def _compress_indexes_to_ranges(indexes: list[int]) -> tuple[list[list[int]], int]:
    """Consecutive integers → `[[first, last], …]`, capped. Returns the ranges and how many runs it dropped."""
    runs: list[list[int]] = []
    for index in indexes:
        if runs and index == runs[-1][1] + 1:
            runs[-1][1] = index
        else:
            runs.append([index, index])
    return runs[:MAX_HIDDEN_RANGES_PER_SHEET], max(0, len(runs) - MAX_HIDDEN_RANGES_PER_SHEET)


def _number_format_kind(format_code: str) -> str:
    """What a display mask makes of the raw number underneath it: the part a reader must not guess.

    `percentage` is decided after removing quoted literals and escapes, since only a bare `%` scales the
    value. `currency` is decided on the raw code, since a quoted symbol still prints; `[$-413]` without
    a symbol is only a locale hint.
    """
    scaling = re.sub(r"\\.", "", re.sub(r'"[^"]*"', "", format_code))
    if "%" in scaling:
        return "percentage"
    if re.search(r"[€$£¥₹]|\[\$[^\-\]]", format_code):
        return "currency"
    return "number"


def _sheet_rows_with_structure(worksheet, workbook, structure: dict, parser_warnings: list[str] | None = None):
    """Yield one sheet's rows exactly as `iter_rows(values_only=True)` would, recording its structure.

    **Drives openpyxl's private streaming parser (pinned to 3.1.5)**: this restates
    `ReadOnlyWorksheet._cells_by_row` with the `WorkSheetParser` kept, because `row_dimensions` and
    `column_dimensions` — the only record of hidden rows and columns — are otherwise discarded. The
    guard is `ExtractionMeta.spec.ts`, which pins the emitted text.

    `structure` is a side channel because a generator abandoned by `add_table` never returns.
    `parser_warnings` collects the warnings openpyxl emits when it drops a malformed
    `<conditionalFormatting>`; see `_xlsx_rules_openpyxl_discarded`.
    """
    from openpyxl.styles.numbers import BUILTIN_FORMATS, BUILTIN_FORMATS_MAX_SIZE
    from openpyxl.utils import get_column_letter
    from openpyxl.worksheet._reader import WorkSheetParser

    maximum_column = worksheet.max_column
    maximum_row = worksheet.max_row
    # `_cells_by_row`'s own filler, so a row the XML omits does not shift the rows after it.
    filler_row = (None,) * maximum_column if maximum_column is not None else []

    hidden_row_indexes: list[int] = []
    style_counts_per_column: dict[int, dict[int, int]] = {}
    # --- the fill scan's working state, bounded by the workbook's style table ---
    # `fill_index_of_style` memoises style id → painting fill index (or None); `fill_statistics` is keyed
    # by fill index. No `ReadOnlyCell` is allocated.
    fill_index_of_style: dict[int, int | None] = {}
    fill_descriptors: dict[int, dict] = {}
    fill_statistics: dict[int, dict] = {}
    fills_unreadable = 0
    rows_truncated = False
    counter = 1
    row_index = 1
    with worksheet._get_source() as source:
        parser = WorkSheetParser(
            source,
            worksheet._shared_strings,
            data_only=workbook.data_only,
            epoch=workbook.epoch,
            date_formats=workbook._date_formats,
            timedelta_formats=workbook._timedelta_formats,
        )
        for row_index, cells in parser.parse():
            if maximum_row is not None and row_index > maximum_row:
                # Rows past the declared `<dimension>`: the scan stops, so `fills` and `conditionalFormats` (which
                # follow `sheetData`) are withheld rather than published as "none".
                rows_truncated = True
                break
            # Popped, so the parser's per-row dict does not grow with the sheet.
            attributes = parser.row_dimensions.pop(str(row_index), None)
            if attributes is not None and str(attributes.get("hidden", "")).lower() in HIDDEN_ATTRIBUTE_VALUES:
                hidden_row_indexes.append(row_index)
            # Masks are counted over MAX_TABLE_ROWS × MAX_FORMAT_SCAN_COLUMNS; row k is spreadsheet row k.
            if row_index <= MAX_TABLE_ROWS:
                for cell in cells:
                    # Numbers only; dates are already typed `d` by the parser.
                    if cell["data_type"] != "n" or cell["value"] is None or isinstance(cell["value"], bool):
                        continue
                    if not 1 <= cell["column"] <= MAX_FORMAT_SCAN_COLUMNS:
                        continue
                    counts = style_counts_per_column.setdefault(cell["column"], {})
                    style_id = cell["style_id"]
                    counts[style_id] = counts.get(style_id, 0) + 1
            # The fill scan runs over every row: whether a fill bands a table depends on the whole sheet. Only
            # the output is bounded.
            for cell in cells:
                # Every cell, style 0 included: a workbook's first `<xf>` may carry a fill.
                try:
                    fill_index = fill_index_of_style[cell["style_id"]]
                except KeyError:
                    fill_index = _xlsx_fill_index_of_style(workbook, cell["style_id"], fill_descriptors)
                    if fill_index is _XLSX_FILL_UNREADABLE:
                        # Counted once per style id, not per cell.
                        fills_unreadable += 1
                        fill_index = None
                    fill_index_of_style[cell["style_id"]] = fill_index
                if fill_index is None:
                    continue
                statistics = fill_statistics.get(fill_index)
                if statistics is None:
                    statistics = fill_statistics[fill_index] = {
                        "descriptor": fill_descriptors[fill_index],
                        "cells": 0, "rows": 0, "emptyCells": 0, "lastRow": 0,
                        "candidates": [], "candidatesOmitted": 0,
                    }
                statistics["cells"] += 1
                if statistics["lastRow"] != row_index:
                    statistics["lastRow"] = row_index
                    statistics["rows"] += 1
                if cell["value"] is None:
                    statistics["emptyCells"] += 1
                # Capped per fill, because a fill's role is only known after the last row.
                if row_index <= MAX_TABLE_ROWS and 1 <= cell["column"] <= MAX_FORMAT_SCAN_COLUMNS:
                    if len(statistics["candidates"]) < MAX_XLSX_FILL_CELLS:
                        statistics["candidates"].append((row_index, cell["column"]))
                    else:
                        statistics["candidatesOmitted"] += 1
            for _ in range(counter, row_index):
                counter += 1
                yield filler_row
            if counter <= row_index:
                counter += 1
                yield _row_values(cells, maximum_column)

        hidden_column_indexes: list[int] = []
        for attributes in parser.column_dimensions.values():
            if str(attributes.get("hidden", "")).lower() not in HIDDEN_ATTRIBUTE_VALUES:
                continue
            # openpyxl keys a `<col>` span by its first column; `min`/`max` are the range.
            try:
                first, last = int(attributes["min"]), int(attributes["max"])
            except (KeyError, ValueError):
                continue
            # Clamped to the sheet's width: Excel hides "everything to the right" with max="16384".
            if maximum_column is not None:
                last = min(last, maximum_column)
            hidden_column_indexes.extend(range(first, last + 1))

        hidden_row_ranges, hidden_rows_omitted = _compress_indexes_to_ranges(hidden_row_indexes)
        hidden_column_ranges, hidden_columns_omitted = _compress_indexes_to_ranges(sorted(set(hidden_column_indexes)))
        structure["hiddenRows"] = hidden_row_ranges
        structure["hiddenRowCount"] = len(hidden_row_indexes)
        structure["hiddenRowRangesOmitted"] = hidden_rows_omitted
        structure["hiddenColumns"] = [
            [get_column_letter(first), get_column_letter(last)] for first, last in hidden_column_ranges
        ]
        structure["hiddenColumnCount"] = len(set(hidden_column_indexes))
        structure["hiddenColumnRangesOmitted"] = hidden_columns_omitted
        structure["columnFormats"] = _dominant_column_formats(
            workbook, style_counts_per_column, BUILTIN_FORMATS, BUILTIN_FORMATS_MAX_SIZE, get_column_letter,
        )
        if not rows_truncated:
            structure["fills"] = _xlsx_fills_block(fill_statistics, fills_unreadable, get_column_letter)
            # Only after `parse()` is exhausted: `conditionalFormatting` follows `sheetData`.
            conditional_formats, conditional_omitted, conditional_unreadable = _xlsx_conditional_formats(
                parser.formatting, workbook, _xlsx_rules_openpyxl_discarded(parser_warnings))
            structure["conditionalFormats"] = conditional_formats
            structure["conditionalFormatsOmitted"] = conditional_omitted
            structure["conditionalFormatsUnreadable"] = conditional_unreadable

    if maximum_row is not None and maximum_row < row_index:
        for _ in range(counter, maximum_row + 1):
            yield filler_row


def _row_values(cells: list[dict], maximum_column: int | None) -> tuple:
    """`ReadOnlyWorksheet._get_row(row, min_col=1, max_col=maximum_column, values_only=True)`, verbatim.

    Restated so no `ReadOnlyCell` is built per cell.
    """
    if not cells and not maximum_column:
        return ()
    maximum_column = maximum_column or cells[-1]["column"]
    values: list = [None] * maximum_column
    for cell in cells:
        column = cell["column"]
        if 1 <= column <= maximum_column:
            values[column - 1] = cell["value"]
    return tuple(values)


def _dominant_column_formats(
    workbook, style_counts_per_column: dict[int, dict[int, int]],
    builtin_formats: dict, builtin_formats_max_size: int, get_column_letter,
) -> list[dict]:
    """One display mask per column, where the column's numbers agree on one.

    Agreement is measured on the resolved mask, never the style id: banding and borders split a column
    across styles that share one mask. Unresolvable styles count toward the total but back no mask.
    """
    def resolved_format_code(style_id: int) -> str | None:
        try:
            number_format_id = workbook._cell_styles[style_id].numFmtId
            if number_format_id < builtin_formats_max_size:
                return builtin_formats.get(number_format_id, "General")
            return workbook._number_formats[number_format_id - builtin_formats_max_size]
        except (AttributeError, IndexError, KeyError):
            return None

    formats = []
    for column, style_counts in sorted(style_counts_per_column.items()):
        total = sum(style_counts.values())
        format_counts: dict[str, int] = {}
        for style_id, count in style_counts.items():
            format_code = resolved_format_code(style_id)
            # `General` backs no mask but still counts toward `total`.
            if not format_code or format_code == "General":
                continue
            format_counts[format_code] = format_counts.get(format_code, 0) + count
        if not format_counts:
            continue
        # Sorted first, so a tie is broken on the mask's own text rather than on dict order.
        format_code, hits = max(sorted(format_counts.items()), key=lambda pair: pair[1])
        if hits / total < LOWEST_DOMINANT_FORMAT_SHARE:
            continue
        formats.append({
            "column":       get_column_letter(column),
            "format":       format_code,
            "kind":         _number_format_kind(format_code),
            "numericCells": total,
            "share":        round(hits / total, 3),
        })
    return formats


def _xlsx_colour_statement(colour) -> dict | None:
    """One `Color` as far as the file states it, or None when the element states nothing at all.

    Only an `rgb` attribute yields a hex; everything else is recorded as the reference it is.
    """
    from openpyxl.styles.colors import Color

    if colour is None or colour == Color():
        return None
    if colour.type == "theme":
        return {"source": "theme", "theme": colour.theme, "tint": round(colour.tint, 4)}
    if colour.type == "indexed":
        return {"source": "indexed", "index": colour.indexed}
    if colour.type == "auto":
        return {"source": "auto"}
    if colour.type != "rgb" or not isinstance(colour.rgb, str):
        # A colour type newer than openpyxl 3.1.5: recorded as unresolved.
        return {"source": "unstated"}
    hexadecimal = colour.rgb.upper()[-6:]
    if colour.tint:
        return {"source": "tinted-rgb", "colour": hexadecimal, "tint": round(colour.tint, 4)}
    return {"source": "rgb", "colour": hexadecimal}


def _xlsx_fill_descriptor(fill, differential: bool = False) -> dict | None:
    """One workbook fill as a colour statement, or None when it paints nothing.

    A hex comes out only where the file put one in (`patternFill/fgColor/@rgb`, alpha dropped, six
    upper-case digits). Otherwise the reference is recorded unresolved: `theme`/`tint`, `indexed`,
    `auto`, `unstated` (an absent `fgColor`, which openpyxl reports as black), `tinted-rgb` and
    `gradient`.

    `differential` reads `bgColor` instead: a conditional format's `<dxf>` typically states no
    `patternType` and puts its colour there, and would otherwise read as painting nothing.
    """
    from openpyxl.styles.fills import PatternFill

    if fill is None:
        return None
    if not isinstance(fill, PatternFill):
        # A GradientFill paints, but states stops rather than one colour.
        return {"source": "gradient"}
    if fill.patternType in (None, "none"):
        if not differential:
            return None
        # No pattern, so `bgColor` is the whole fill; neither colour stated means no background change.
        background = _xlsx_colour_statement(fill.bgColor)
        return None if background is None else background
    descriptor: dict = {}
    if fill.patternType != "solid":
        # `gray125` is a pattern, not a colour wash.
        descriptor["pattern"] = fill.patternType
    colour = _xlsx_colour_statement(fill.fgColor)
    if colour is None:
        return {**descriptor, "source": "unstated"}
    return {**descriptor, **colour}


# Returned for a style whose fill could not be reached. Distinct from None (paints nothing) and from
# every integer, so a failure to read is never published as a finding.
_XLSX_FILL_UNREADABLE = object()


def _xlsx_fill_index_of_style(workbook, style_id: int, fill_descriptors: dict[int, dict]):
    """The index of the fill a cell style paints with, `None` when it paints nothing, or the sentinel.

    Resolved off the `style_id` through the workbook's style table; memoised by the caller.
    `fill_descriptors` is a side-channel cache of descriptor per painting fill index.
    """
    try:
        fill_index = workbook._cell_styles[style_id].fillId
        fill = workbook._fills[fill_index]
    except (AttributeError, IndexError, KeyError, TypeError):
        return _XLSX_FILL_UNREADABLE
    if fill_index in fill_descriptors:
        return fill_index
    descriptor = _xlsx_fill_descriptor(fill)
    if descriptor is None:
        return None
    fill_descriptors[fill_index] = descriptor
    return fill_index


def _xlsx_fill_role(descriptor: dict, cells: int, rows: int) -> str:
    """Whether one fill marks cells out, bands a table, or paints the sheet's own ground.

    - `background` — white (decided on a resolved hex only; a theme colour is never `background`).
    - `banding` — averages `XLSX_FILL_BANDING_CELLS_PER_ROW` cells or more on the rows it touches.
    - `marking` — everything else, which is what the cell map lists.

    Demotion needs positive evidence. A three-cell-wide status block reads as a band; the palette keeps
    its counts and rows so the classification can be checked.
    """
    if descriptor["source"] == "rgb" and descriptor.get("colour") in XLSX_BACKGROUND_FILL_COLOURS:
        return "background"
    if rows and cells / rows >= XLSX_FILL_BANDING_CELLS_PER_ROW:
        return "banding"
    return "marking"


def _xlsx_fills_block(
    fill_statistics: dict[int, dict], unreadable: int, get_column_letter,
) -> dict:
    """The `fills` block for one sheet: the palette, the marked cells, and what was refused.

    The palette is ordered by cell count, so the cap drops the rarest fills, along with their cells. A
    non-`marking` entry carries `rowRanges`, so a status colour misread as banding is still located.
    """
    entries = sorted(fill_statistics.items(), key=lambda pair: (-pair[1]["cells"], pair[0]))
    palette: list[dict] = []
    marked_positions: list[tuple[int, int, int]] = []
    cells_omitted = 0
    unresolved_cells = 0
    # Every fill is classified, including those past the cap, so `cellsOmitted` counts only marks.
    for position, (_, statistics) in enumerate(entries):
        role = _xlsx_fill_role(statistics["descriptor"], statistics["cells"], statistics["rows"])
        if statistics["descriptor"]["source"] != "rgb":
            unresolved_cells += statistics["cells"]
        if position >= MAX_XLSX_FILL_PALETTE:
            if role == "marking":
                cells_omitted += len(statistics["candidates"]) + statistics["candidatesOmitted"]
            continue
        palette_index = len(palette)
        entry = {
            **statistics["descriptor"],
            "cells":      statistics["cells"],
            "rows":       statistics["rows"],
            # Cells whose only content is this fill.
            "emptyCells": statistics["emptyCells"],
            "role":       role,
        }
        palette.append(entry)
        if role != "marking":
            # Within the candidate window only, so `rows` can exceed what the ranges span.
            row_ranges, row_ranges_omitted = _compress_indexes_to_ranges(
                sorted({row for row, _ in statistics["candidates"]}))
            if row_ranges:
                entry["rowRanges"] = row_ranges
            if row_ranges_omitted:
                entry["rowRangesOmitted"] = row_ranges_omitted
            continue
        for row, column in statistics["candidates"]:
            marked_positions.append((row, column, palette_index))
        cells_omitted += statistics["candidatesOmitted"]
    # Back into sheet order: row, then column.
    marked_positions.sort()
    # Capped once more over the whole sheet, after the sort.
    cells_omitted += max(0, len(marked_positions) - MAX_XLSX_FILL_CELLS)
    marked_cells = [{"cell": f"{get_column_letter(column)}{row}", "fill": palette_index}
                    for row, column, palette_index in marked_positions[:MAX_XLSX_FILL_CELLS]]
    return {
        "palette":         palette,
        "paletteOmitted":  max(0, len(entries) - MAX_XLSX_FILL_PALETTE),
        "cells":           marked_cells,
        "cellsOmitted":    cells_omitted,
        # Cells whose colour is an unresolved reference, over every fill; zero means counted and none found.
        "unresolvedCells": unresolved_cells,
        # Styles whose fill would not resolve; non-zero means the palette is short by an unknown amount.
        "unreadable":      unreadable,
    }


# The fixed part of the warning openpyxl 3.1.5 emits before discarding a conditional-formatting rule.
# Matched on text because `UserWarning` covers unrelated things too.
_OPENPYXL_DISCARDED_RULE_WARNING = "conditional formatting rule"


def _xlsx_rules_openpyxl_discarded(parser_warnings: list[str] | None) -> int:
    """How many conditional-formatting rules openpyxl threw away before this extractor saw them."""
    if not parser_warnings:
        return 0
    return sum(1 for message in parser_warnings if _OPENPYXL_DISCARDED_RULE_WARNING in message)


def _xlsx_conditional_formats(formatting, workbook, discarded: int = 0) -> tuple[list[dict], int, int]:
    """Every conditional-formatting rule that paints a cell background, **as a rule**.

    `(rules, omitted, unreadable)`. Recorded, never evaluated: deciding which cells a rule paints would
    be computing a claim. `colorScale` and `dataBar` get a null `fill`. A rule naming a missing `dxf`,
    and `discarded` (rules openpyxl dropped with a warning), count into `unreadable`.
    """
    rules: list[dict] = []
    omitted = 0
    unreadable = discarded
    for conditional_format in formatting:
        for rule in conditional_format.rules:
            fill_descriptor: dict | None = None
            if rule.dxfId is not None:
                try:
                    differential_style = workbook._differential_styles.styles[rule.dxfId]
                except (AttributeError, IndexError, KeyError, TypeError):
                    unreadable += 1
                    continue
                # `differential=True`: see `_xlsx_fill_descriptor`.
                fill_descriptor = _xlsx_fill_descriptor(getattr(differential_style, "fill", None), differential=True)
                if fill_descriptor is None:
                    # A font colour, a border, a number format: real formatting, no cell background.
                    continue
            elif rule.type not in ("colorScale", "dataBar"):
                continue
            if len(rules) >= MAX_XLSX_CONDITIONAL_FORMATS:
                omitted += 1
                continue
            formula = "; ".join(str(one) for one in (rule.formula or []))
            if len(formula) > MAX_XLSX_CONDITIONAL_FORMAT_FORMULA_CHARACTERS:
                formula = formula[:MAX_XLSX_CONDITIONAL_FORMAT_FORMULA_CHARACTERS].rstrip() + "…"
            rules.append({
                "range":    str(conditional_format.sqref),
                "rule":     rule.type,
                # The comparison Excel applies (`greaterThan`, `equal`); empty for an `expression` rule.
                "operator": rule.operator or "",
                "formula":  formula,
                "text":     rule.text or "",
                "fill":     fill_descriptor,
            })
    return rules, omitted, unreadable
# --- Excel cell comments ---
# openpyxl 3.1.5 cannot reach either comment form here: threaded comments are unimplemented, and
# legacy comments are skipped in read-only mode (which this extractor needs for streaming). So the
# parts are read straight from the package through `workbook._archive` — private API, with a fallback
# to opening the file — and every failure is counted in `commentsUnreadable`, never reported as `[]`.

THREADED_COMMENTS_NAMESPACE = "{http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments}"
SPREADSHEET_NAMESPACE = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
PACKAGE_RELATIONSHIPS_NAMESPACE = "{http://schemas.openxmlformats.org/package/2006/relationships}"
OFFICE_DOCUMENT_RELATIONSHIPS_NAMESPACE = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"

# Relationship types are matched on their last path segment, which survives a namespace-version bump.
THREADED_COMMENTS_RELATIONSHIP = "threadedComment"
LEGACY_COMMENTS_RELATIONSHIP = "comments"
# A worksheet's `drawing` declares its charts. Two chart relationship types exist: `chart` and the
# Excel 2016 `chartEx` (waterfall, treemap, ...), which must both be followed.
XLSX_DRAWING_RELATIONSHIP = "drawing"
XLSX_CHART_RELATIONSHIPS = ("chart", "chartEx")

# DrawingML's chart vocabulary; title runs are in `DRAWING_NAMESPACE`. chartEx is a separate namespace.
XLSX_CHART_NAMESPACE = "{http://schemas.openxmlformats.org/drawingml/2006/chart}"
XLSX_CHART_EX_NAMESPACE = "{http://schemas.microsoft.com/office/drawing/2014/chartex}"
XLSX_CHART_TEXT_RUN_TAG = _tag(DRAWING_NAMESPACE, "t")

# A chart part with any other root is counted as unreadable, not recorded as an empty chart.
XLSX_CHART_ROOT_TAGS = (
    XLSX_CHART_NAMESPACE + "chartSpace",
    XLSX_CHART_EX_NAMESPACE + "chartSpace",
)

# What the element holding a `<c:f>` says that range is. An unknown wrapper leaves the role `null`.
XLSX_CHART_REFERENCE_ROLES = {
    XLSX_CHART_NAMESPACE + "tx":         "name",
    XLSX_CHART_NAMESPACE + "cat":        "categories",
    XLSX_CHART_NAMESPACE + "val":        "values",
    XLSX_CHART_NAMESPACE + "xVal":       "xValues",
    XLSX_CHART_NAMESPACE + "yVal":       "yValues",
    XLSX_CHART_NAMESPACE + "bubbleSize": "bubbleSizes",
    # chartEx data ranges carry their role in an attribute; see `XLSX_CHART_EX_DIMENSION_ROLES`.
    XLSX_CHART_EX_NAMESPACE + "tx":      "name",
}

# A chartEx range's role from its `<cx:strDim>`/`<cx:numDim>` `type`, mapped to the 2006 role names.
XLSX_CHART_EX_DIMENSION_ROLES = {
    "cat":  "categories",
    "val":  "values",
    "x":    "xValues",
    "y":    "yValues",
    "size": "bubbleSizes",
}

# Ranges the chart reads but does not plot (a custom data label's cell) must not inherit the wrapper's
# role; they get `null`.
XLSX_CHART_ROLELESS_SUBTREE_TAGS = (
    XLSX_CHART_NAMESPACE + "dLbls",
    XLSX_CHART_EX_NAMESPACE + "dataLabels",
)


def _package_part_relative_to(part_name: str, target: str) -> str:
    """Resolve a relationship `Target` against the part that declares it, as OPC defines it."""
    if target.startswith("/"):
        return target.lstrip("/")
    return posixpath.normpath(posixpath.join(posixpath.dirname(part_name), target))


def _relationships_of_part(archive, part_name: str) -> list[tuple[str, str]]:
    """`(type, resolved target part)` for one part's `_rels`, or nothing when it declares none.

    An absent `_rels` means no relationships; an unreadable one raises so the caller counts it.
    """
    rels_name = posixpath.join(posixpath.dirname(part_name), "_rels", posixpath.basename(part_name) + ".rels")
    try:
        rels_xml = archive.read(rels_name)
    except KeyError:
        return []
    rels_root = ElementTree.fromstring(rels_xml)
    relationships = []
    for relationship in rels_root.iter(PACKAGE_RELATIONSHIPS_NAMESPACE + "Relationship"):
        relationship_type = (relationship.get("Type") or "").rsplit("/", 1)[-1]
        target = relationship.get("Target") or ""
        if target:
            relationships.append((relationship_type, _package_part_relative_to(part_name, target)))
    return relationships


OFFICE_DOCUMENT_RELATIONSHIP = "officeDocument"
# The package root, whose `_rels` is `_rels/.rels`.
PACKAGE_ROOT_PART = ""
# Fallback only, for a package whose root `_rels` names no `officeDocument`.
CONVENTIONAL_WORKBOOK_PART = "xl/workbook.xml"


def _workbook_part_name(archive) -> str:
    """The workbook part, found the way OPC says to find it: the root `_rels`' `officeDocument`."""
    for relationship_type, target in _relationships_of_part(archive, PACKAGE_ROOT_PART):
        if relationship_type == OFFICE_DOCUMENT_RELATIONSHIP:
            return target
    return CONVENTIONAL_WORKBOOK_PART


def _worksheet_parts_in_workbook_order(archive) -> list[tuple[str, str]]:
    """`(sheet title, worksheet part name)` in the order the workbook declares its sheets.

    Part names are not positional, so each `<sheet>`'s `r:id` is followed. Raises rather than returning
    `[]` when the workbook cannot be read.
    """
    # Read directly: `_relationships_of_part` drops the ids this needs.
    workbook_part = _workbook_part_name(archive)
    targets_by_relationship_id: dict[str, str] = {}
    workbook_root = ElementTree.fromstring(archive.read(workbook_part))
    rels_name = posixpath.join(
        posixpath.dirname(workbook_part), "_rels", posixpath.basename(workbook_part) + ".rels")
    rels_root = ElementTree.fromstring(archive.read(rels_name))
    for relationship in rels_root.iter(PACKAGE_RELATIONSHIPS_NAMESPACE + "Relationship"):
        targets_by_relationship_id[relationship.get("Id")] = _package_part_relative_to(
            workbook_part, relationship.get("Target") or "")
    sheets = []
    for sheet in workbook_root.iter(SPREADSHEET_NAMESPACE + "sheet"):
        relationship_id = sheet.get(OFFICE_DOCUMENT_RELATIONSHIPS_NAMESPACE + "id")
        target = targets_by_relationship_id.get(relationship_id)
        if sheet.get("name") and target:
            sheets.append((sheet.get("name"), target))
    return sheets


def _person_display_names(archive) -> dict[str, str]:
    """`personId` → display name, from `xl/persons/person*.xml`."""
    display_names: dict[str, str] = {}
    for part_name in archive.namelist():
        if not (part_name.startswith("xl/persons/") and part_name.endswith(".xml")):
            continue
        try:
            person_list = ElementTree.fromstring(archive.read(part_name))
        except Exception:  # noqa: BLE001 - an unreadable persons part costs names, not comments
            continue
        for person in person_list.iter(THREADED_COMMENTS_NAMESPACE + "person"):
            if person.get("id"):
                display_names[person.get("id")] = (person.get("displayName") or "").strip()
    return display_names


def _capped_cell_comment_text(text: str) -> tuple[str, bool]:
    """One cell comment's text within the per-comment cap, and whether the cap bit."""
    collapsed = (text or "").strip()
    if len(collapsed) <= MAX_XLSX_COMMENT_CHARACTERS:
        return collapsed, False
    return collapsed[:MAX_XLSX_COMMENT_CHARACTERS].rstrip() + "…", True


def _threaded_comments_of_part(archive, part_name: str, sheet_title: str,
                               display_names: dict[str, str]) -> tuple[list[dict], set[str]]:
    """One `threadedComments` part as records, plus every comment id it holds.

    Replies (with `parentId`) fold into their root in document order. Raises when the part cannot be read.
    """
    threaded_root = ElementTree.fromstring(archive.read(part_name))
    records: list[dict] = []
    record_by_id: dict[str, dict] = {}
    comment_ids: set[str] = set()
    for threaded_comment in threaded_root.iter(THREADED_COMMENTS_NAMESPACE + "threadedComment"):
        comment_identifier = threaded_comment.get("id") or ""
        comment_ids.add(comment_identifier)
        text_element = threaded_comment.find(THREADED_COMMENTS_NAMESPACE + "text")
        entry_text, entry_truncated = _capped_cell_comment_text(
            text_element.text if text_element is not None else "")
        entry = {
            "author": display_names.get(threaded_comment.get("personId") or "", ""),
            "date":   (threaded_comment.get("dT") or "").strip(),
            "text":   entry_text,
        }
        parent_identifier = threaded_comment.get("parentId")
        parent_record = record_by_id.get(parent_identifier) if parent_identifier else None
        if parent_record is not None:
            parent_record["replyCount"] += 1
            parent_record["truncated"] = parent_record["truncated"] or entry_truncated
            # Past the cap the reply is dropped and counted: Excel appends, so the lost posts are the latest.
            if len(parent_record["replies"]) < MAX_XLSX_COMMENT_REPLIES:
                parent_record["replies"].append(entry)
            else:
                parent_record["repliesOmitted"] += 1
                parent_record["truncated"] = True
            continue
        # A reply whose parent is absent is kept as a comment of its own.
        record = {
            # The sheet spelled as the unit anchors spell it.
            "anchor": f"sheet {sheet_title}",
            "cell":           threaded_comment.get("ref") or "",
            "date":           entry["date"],
            "source":         "threaded",
            "author":         entry["author"],
            "text":           entry["text"],
            # The same fields a deck's comments carry; `replyCount` includes refused replies.
            "replyCount":     0,
            "replies":        [],
            "repliesOmitted": 0,
            "truncated":      entry_truncated,
        }
        records.append(record)
        if comment_identifier:
            record_by_id[comment_identifier] = record
    return records, comment_ids


def _legacy_comments_of_part(archive, part_name: str, sheet_title: str,
                             threaded_comment_ids: set[str]) -> list[dict]:
    """One `comments*.xml` part as records, minus the ones that mirror a threaded comment.

    Excel writes a legacy copy of each threaded comment with author `tc=<id>` and boilerplate text. A
    legacy comment is dropped only when that id came from a threaded part actually read, so when the
    threaded part is unreadable the mirror survives. Raises when the part cannot be read.
    """
    comments_root = ElementTree.fromstring(archive.read(part_name))
    authors = [(author.text or "").strip() for author in comments_root.iter(SPREADSHEET_NAMESPACE + "author")]
    records = []
    for comment in comments_root.iter(SPREADSHEET_NAMESPACE + "comment"):
        try:
            author = authors[int(comment.get("authorId") or 0)]
        except (ValueError, IndexError):
            author = ""
        if author.startswith("tc=") and author[3:] in threaded_comment_ids:
            continue
        # Every `t` run, joined as written; the leading "Author:\n" is left in place.
        text, text_truncated = _capped_cell_comment_text(
            "".join(run.text or "" for run in comment.iter(SPREADSHEET_NAMESPACE + "t")))
        records.append({
            "anchor": f"sheet {sheet_title}",
            "cell":           comment.get("ref") or "",
            # The legacy format carries no timestamp; `source` distinguishes it.
            "date":           "",
            "source":         "legacy",
            "author":         author,
            "text":           text,
            # The legacy format has no threading.
            "replyCount":     0,
            "replies":        [],
            "repliesOmitted": 0,
            "truncated":      text_truncated,
        })
    return records


def _comments_of_workbook(workbook, path: Path) -> tuple[list[dict], int, int]:
    """Every cell comment in one workbook, in sheet order; how many the cap refused; how many parts
    could not be read.

    `([], 0, 0)` for a workbook that carries none. Each failure is caught where it is small and counted,
    so a corrupt part is never reported as "no comments".
    """
    archive = getattr(workbook, "_archive", None)
    own_archive = None
    if archive is None:
        # openpyxl renamed or dropped the handle: open the package again.
        try:
            own_archive = zipfile.ZipFile(str(path))
        except Exception:  # noqa: BLE001 - a package that will not open at all is one unreadable whole
            return [], 0, 1
        archive = own_archive
    records: list[dict] = []
    omitted = 0
    unreadable = 0
    try:
        display_names = _person_display_names(archive)
        try:
            worksheet_parts = _worksheet_parts_in_workbook_order(archive)
        except Exception:  # noqa: BLE001 - no map means no sheet was reached, not that none has comments
            worksheet_parts = []
            unreadable += 1
        for sheet_title, worksheet_part in worksheet_parts:
            sheet_records: list[dict] = []
            threaded_comment_ids: set[str] = set()
            try:
                relationships = _relationships_of_part(archive, worksheet_part)
            except Exception:  # noqa: BLE001 - an unreadable `_rels` hides this sheet's comment parts
                unreadable += 1
                continue
            threaded_parts = [target for relationship_type, target in relationships
                              if relationship_type == THREADED_COMMENTS_RELATIONSHIP]
            legacy_parts = [target for relationship_type, target in relationships
                            if relationship_type == LEGACY_COMMENTS_RELATIONSHIP]
            for threaded_part in threaded_parts:
                try:
                    part_records, part_ids = _threaded_comments_of_part(
                        archive, threaded_part, sheet_title, display_names)
                except Exception:  # noqa: BLE001
                    unreadable += 1
                    continue
                sheet_records.extend(part_records)
                threaded_comment_ids |= part_ids
            for legacy_part in legacy_parts:
                # After the threaded parts, so a failed threaded part's mirrors are kept.
                try:
                    sheet_records.extend(_legacy_comments_of_part(
                        archive, legacy_part, sheet_title, threaded_comment_ids))
                except Exception:  # noqa: BLE001
                    unreadable += 1
                    continue
            for record in sheet_records:
                if len(records) < MAX_XLSX_COMMENTS:
                    records.append(record)
                else:
                    omitted += 1
    except Exception:  # noqa: BLE001 - a malformed package keeps what was read, and says it did not finish
        unreadable += 1
    finally:
        if own_archive is not None:
            own_archive.close()
    return records, omitted, unreadable


def _xlsx_chart_reference_sheet_name(reference: str) -> str | None:
    """The sheet a `<c:f>` range names, or None when it names none.

    Honours quoting (`'Q1 ''26'!$A$1`). A multi-area reference names its first area's sheet. The sheet
    is not checked for existence: external and dangling references are legitimate.
    """
    text = reference.strip()
    if text.startswith("("):  # a multi-area reference opens with a bracket; its first area follows
        text = text[1:]
    inside_quotes = False
    index = 0
    while index < len(text):
        character = text[index]
        if character == "'":
            # A doubled apostrophe is a literal apostrophe inside a quoted name.
            if inside_quotes and text[index + 1:index + 2] == "'":
                index += 2
                continue
            inside_quotes = not inside_quotes
        elif character == "!" and not inside_quotes:
            name = text[:index].strip()
            if len(name) >= 2 and name.startswith("'") and name.endswith("'"):
                name = name[1:-1].replace("''", "'")
            return name or None
        index += 1
    return None


def _xlsx_chart_references(chart_root) -> list[dict]:
    """Every worksheet range one chart part states, in document order, with the role its wrapper gives it.

    Repeats of one `(ref, role)` collapse. A range is never truncated. `c:extLst` is skipped whole,
    since `c15:filteredSeries` holds series the chart does not plot. Both chart vocabularies share this
    walk; chartEx states the role as an attribute.
    """
    references: list[dict] = []
    already_stated: set[tuple[str, str | None]] = set()

    def walk(element, role: str | None, inside_title: bool, roleless: bool) -> None:
        tag = element.tag
        if tag in (XLSX_CHART_NAMESPACE + "extLst", XLSX_CHART_EX_NAMESPACE + "extLst"):
            return
        if tag in (XLSX_CHART_NAMESPACE + "title", XLSX_CHART_EX_NAMESPACE + "title"):
            inside_title = True
        if tag in XLSX_CHART_ROLELESS_SUBTREE_TAGS:
            # Ranges below here are read, not plotted: see `XLSX_CHART_ROLELESS_SUBTREE_TAGS`.
            role, roleless = None, True
        elif roleless:
            pass
        elif tag in XLSX_CHART_REFERENCE_ROLES:
            # `c:tx` under a `<c:title>` is a title cell, not a series name.
            role = "title" if inside_title and tag.endswith("}tx") \
                else XLSX_CHART_REFERENCE_ROLES[tag]
        elif tag in (XLSX_CHART_EX_NAMESPACE + "strDim", XLSX_CHART_EX_NAMESPACE + "numDim"):
            role = XLSX_CHART_EX_DIMENSION_ROLES.get(element.get("type") or "")
        if tag in (XLSX_CHART_NAMESPACE + "f", XLSX_CHART_EX_NAMESPACE + "f"):
            reference = (element.text or "").strip()
            if reference and (reference, role) not in already_stated:
                already_stated.add((reference, role))
                references.append({
                    "ref":   reference,
                    "sheet": _xlsx_chart_reference_sheet_name(reference),
                    "role":  role,
                })
        for child in element:
            walk(child, role, inside_title, roleless)

    walk(chart_root, None, False, False)
    return references


def _xlsx_chart_title(chart_root) -> str | None:
    """The chart's own title, or None when it states none.

    Only the `<c:title>` directly under `<c:chart>`: axis titles are `<c:title>` too. A title given as
    a cell reference is in `references` with role `title`; a chartEx cached `<cx:v>` is not copied.
    """
    for namespace in (XLSX_CHART_NAMESPACE, XLSX_CHART_EX_NAMESPACE):
        for chart_element in chart_root.iter(namespace + "chart"):
            for child in chart_element:
                if child.tag != namespace + "title":
                    continue
                return _chart_label("".join(
                    run.text or "" for run in child.iter(XLSX_CHART_TEXT_RUN_TAG)))
    return None


def _xlsx_charts_of_workbook(workbook, path: Path,
                             extracted_sheet_titles: set[str]) -> tuple[list[dict], int, int]:
    """Every chart in one workbook, in sheet order; how many the cap refused; how many parts failed.

    `([], 0, 0)` for a workbook that draws none; each failure is caught small and counted. Follows OPC
    hops (workbook → sheet → `drawing` → `chart`/`chartEx`), never part numbers, and checks each chart
    part's root. Uses openpyxl's private `wb._archive`, falling back to reopening the package;
    `find_images` is useless in read-only mode. A chart on a chartsheet (not in
    `extracted_sheet_titles`) gets `anchor: null`.
    """
    archive = getattr(workbook, "_archive", None)
    own_archive = None
    if archive is None:
        try:
            own_archive = zipfile.ZipFile(str(path))
        except Exception:  # noqa: BLE001 - a package that will not open at all is one unreadable whole
            return [], 0, 1
        archive = own_archive
    records: list[dict] = []
    omitted = 0
    unreadable = 0
    # A chart part reachable from two sheets is recorded once, against the first.
    parts_already_recorded: set[str] = set()
    try:
        try:
            worksheet_parts = _worksheet_parts_in_workbook_order(archive)
        except Exception:  # noqa: BLE001 - no map means no sheet was reached, not that none has charts
            worksheet_parts = []
            unreadable += 1
        for sheet_title, worksheet_part in worksheet_parts:
            try:
                sheet_relationships = _relationships_of_part(archive, worksheet_part)
            except Exception:  # noqa: BLE001 - an unreadable `_rels` hides this sheet's drawings
                unreadable += 1
                continue
            for relationship_type, drawing_part in sheet_relationships:
                if relationship_type != XLSX_DRAWING_RELATIONSHIP:
                    continue
                try:
                    drawing_relationships = _relationships_of_part(archive, drawing_part)
                except Exception:  # noqa: BLE001 - an unreadable drawing hides the charts on it
                    unreadable += 1
                    continue
                for drawing_relationship_type, chart_part in drawing_relationships:
                    if drawing_relationship_type not in XLSX_CHART_RELATIONSHIPS:
                        continue
                    if chart_part in parts_already_recorded:
                        continue
                    parts_already_recorded.add(chart_part)
                    if len(records) >= MAX_XLSX_CHARTS:
                        omitted += 1
                        continue
                    # One `try` per chart, so a hostile or broken part costs only that chart.
                    try:
                        chart_root = ElementTree.fromstring(archive.read(chart_part))
                        # Checked first: a non-chartSpace root is unreadable, not an empty chart.
                        if chart_root.tag not in XLSX_CHART_ROOT_TAGS:
                            raise ValueError(f"not a chart part: {chart_root.tag}")
                        title = _xlsx_chart_title(chart_root)
                        references = _xlsx_chart_references(chart_root)
                    except Exception:  # noqa: BLE001 - a chart part nothing here can read states nothing
                        unreadable += 1
                        continue
                    records.append({
                        "anchor":         f"sheet {sheet_title}"
                                          if sheet_title in extracted_sheet_titles else None,
                        "index":          len(records) + 1,
                        "title":          title,
                        # The deduplicated count before the cap, beside the listed `references`.
                        "referenceCount": len(references),
                        "truncated":      len(references) > MAX_XLSX_CHART_REFERENCES,
                        "references":     references[:MAX_XLSX_CHART_REFERENCES],
                    })
    except Exception:  # noqa: BLE001 - a malformed package keeps what was read, and says it did not finish
        unreadable += 1
    finally:
        if own_archive is not None:
            own_archive.close()
    return records, omitted, unreadable


# --- the pictures a workbook places ---
# Read from the package, because read-only openpyxl (needed for memory) loads no drawings.
SPREADSHEET_DRAWING_NAMESPACE = "{http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing}"
DRAWING_RELATIONSHIP = "drawing"
IMAGE_RELATIONSHIP = "image"


def _relationship_targets_by_id(archive, part_name: str) -> dict[str, str]:
    """`Id` → resolved target part for one part's `_rels`; a blip names its relationship by id."""
    rels_name = posixpath.join(posixpath.dirname(part_name), "_rels",
                               posixpath.basename(part_name) + ".rels")
    try:
        rels_root = ElementTree.fromstring(archive.read(rels_name))
    except KeyError:
        return {}
    targets: dict[str, str] = {}
    for relationship in rels_root.iter(PACKAGE_RELATIONSHIPS_NAMESPACE + "Relationship"):
        identifier, target = relationship.get("Id"), relationship.get("Target") or ""
        if identifier and target:
            targets[identifier] = _package_part_relative_to(part_name, target)
    return targets


def _spreadsheet_column_letters(column_index: int) -> str:
    """0 → `A`, 25 → `Z`, 26 → `AA`."""
    letters = ""
    column_index += 1
    while column_index > 0:
        column_index, remainder = divmod(column_index - 1, 26)
        letters = chr(ord("A") + remainder) + letters
    return letters


def _xlsx_picture_records(path: Path) -> dict[str, list[dict]] | None:
    """Every sheet's pictures, keyed by sheet title — or None when the package could not be read.

    `placement` is the anchor cell (`Data!B4`). `coverage` is null, never zero: a sheet has no area, and
    zero would read as furniture.
    """
    try:
        archive = zipfile.ZipFile(path)
    except Exception:  # noqa: BLE001 - a workbook openpyxl opened may still refuse a second reader
        return None
    records_by_sheet: dict[str, list[dict]] = {}
    try:
        try:
            sheets = _worksheet_parts_in_workbook_order(archive)
        except Exception:  # noqa: BLE001 - a package that names no sheets says nothing about pictures
            return None
        for sheet_title, sheet_part in sheets:
            records_by_sheet[sheet_title] = []
            try:
                drawing_parts = [target for relationship_type, target
                                 in _relationships_of_part(archive, sheet_part)
                                 if relationship_type == DRAWING_RELATIONSHIP]
            except Exception:  # noqa: BLE001 - an unreadable `_rels` leaves this sheet unexamined
                continue
            for drawing_part in drawing_parts:
                try:
                    drawing_root = ElementTree.fromstring(archive.read(drawing_part))
                except Exception:  # noqa: BLE001 - a drawing part that will not parse places nothing
                    continue
                targets = _relationship_targets_by_id(archive, drawing_part)
                records_by_sheet[sheet_title].extend(
                    _xlsx_drawing_picture_records(archive, drawing_root, targets, sheet_title))
    finally:
        archive.close()
    return records_by_sheet


def _xlsx_drawing_picture_records(archive, drawing_root, targets: dict[str, str],
                                  sheet_title: str) -> list[dict]:
    """One `xl/drawings/drawing*.xml`'s pictures, in the order the part states them.

    Every `xdr:pic` under an anchor, including grouped ones; an `xdr:absoluteAnchor` gets a null placement.
    """
    embed_attribute = OFFICE_DOCUMENT_RELATIONSHIPS_NAMESPACE + "embed"
    blip_tag = f"{{{DRAWING_NAMESPACE}}}blip"
    records = []
    for anchor in drawing_root:
        placement = None
        from_cell = anchor.find(SPREADSHEET_DRAWING_NAMESPACE + "from")
        if from_cell is not None:
            column = from_cell.find(SPREADSHEET_DRAWING_NAMESPACE + "col")
            row = from_cell.find(SPREADSHEET_DRAWING_NAMESPACE + "row")
            try:
                placement = (f"{sheet_title}!"
                             f"{_spreadsheet_column_letters(int(column.text))}{int(row.text) + 1}")
            except (AttributeError, TypeError, ValueError):
                placement = None
        for picture in anchor.iter(SPREADSHEET_DRAWING_NAMESPACE + "pic"):
            blip = next(iter(picture.iter(blip_tag)), None)
            bytes_sha256 = None
            relationship_id = None if blip is None else blip.get(embed_attribute)
            if relationship_id and relationship_id in targets:
                try:
                    bytes_sha256 = _sha256_of_picture_blob(archive.read(targets[relationship_id]))
                except Exception:  # noqa: BLE001 - a media part the package does not hold
                    bytes_sha256 = None
            own_xml = _normalised_element_xml(picture)
            records.append(_picture_record(
                key_sha256=_picture_identity_key(bytes_sha256, own_xml,
                                                 _source_rectangle_signature(picture), []),
                bytes_sha256=bytes_sha256,
                kind="raster",
                placement=placement,
                coverage=None,
            ))
    return records


def extract_xlsx(path: Path) -> Extraction:
    import openpyxl

    workbook = openpyxl.load_workbook(str(path), read_only=True, data_only=True)
    extraction = Extraction("", anchor_unit="sheet")
    # Read once per workbook, since it reopens the package.
    picture_records_by_sheet = _xlsx_picture_records(path)
    output_lines = []
    sheets: list[dict] = []
    for worksheet in workbook.worksheets:
        anchor = f"sheet {worksheet.title}"
        extraction.sheet_names.append(worksheet.title)
        output_lines.append(f"=== Sheet: {worksheet.title} ===")
        # The marker stays exactly `=== Sheet: <title> ===` (a parsing contract), so the hidden notice goes on
        # its own line beneath it, where a reader of the `.txt` will see it.
        sheet_state = getattr(worksheet, "sheet_state", "visible")
        if sheet_state == "hidden":
            output_lines.append(HIDDEN_SHEET_NOTICE)
        elif sheet_state == "veryHidden":
            output_lines.append(VERY_HIDDEN_SHEET_NOTICE)
        sheet_characters = 0
        structure: dict = {}
        # Warnings raised while parsing this sheet: the only trace of a discarded conditional-formatting rule.
        parser_warnings: list[str] = []

        # Streamed as a generator so `add_table`'s cap applies without materialising the sheet.
        def rows_of_this_sheet(worksheet=worksheet, structure=structure, parser_warnings=parser_warnings):
            nonlocal sheet_characters
            for row in _sheet_rows_with_structure(worksheet, workbook, structure, parser_warnings):
                cells = ["" if cell is None else str(cell).strip() for cell in row]
                if any(cells):
                    line = " | ".join(cells).rstrip(" |")
                    output_lines.append(line)
                    sheet_characters += len(line)
                yield cells

        # No `record=True`, so warnings are still shown; `simplefilter("always")` keeps the count exact.
        with warnings.catch_warnings():
            warnings.simplefilter("always")
            shown_by_python = warnings.showwarning

            def showwarning(message, category, filename, lineno, file=None, line=None):
                parser_warnings.append(str(message))
                shown_by_python(message, category, filename, lineno, file, line)

            warnings.showwarning = showwarning
            extraction.add_table(anchor, rows_of_this_sheet())
        # No `tables=`, `charts=` or `pictures=` flags: they send a reader to a rendered page, and a workbook
        # never has one. The sidecar carries the grid, chart references and picture records instead.
        extraction.add_unit(
            anchor, sheet_characters,
            picture_records=None if picture_records_by_sheet is None
            else picture_records_by_sheet.get(worksheet.title, []))
        sheets.append({
            "anchor": anchor,
            "name":   worksheet.title,
            # `visible` | `hidden` | `veryHidden`, from the workbook part even in read-only mode.
            "state":  worksheet.sheet_state,
            **structure,
        })
    # Before `close()`, which closes the archive this reads. Always set, so `[]` means "looked, none".
    extraction.comments, extraction.comments_omitted, extraction.comments_unreadable = (
        _comments_of_workbook(workbook, path))
    # Also before `close()` and always set. Kept in `spreadsheet` rather than top-level `charts`, which
    # holds a deck's cached values: a workbook's charts are recorded as references to cells.
    charts, charts_omitted, charts_unreadable = _xlsx_charts_of_workbook(
        workbook, path, set(extraction.sheet_names))
    workbook.close()
    extraction.spreadsheet = {
        "sheets":           sheets,
        "charts":           charts,
        "chartsOmitted":    charts_omitted,
        "chartsUnreadable": charts_unreadable,
    }
    extraction.text = "\n".join(output_lines)
    return extraction


def extract_msg(path: Path) -> Extraction:
    import extract_msg

    message = extract_msg.Message(str(path))
    output_lines = [
        f"From: {message.sender or '?'}",
        f"To: {message.to or '?'}",
        f"Date: {message.date or '?'}",
        f"Subject: {message.subject or '?'}",
    ]
    attachments = [attachment.longFilename or attachment.shortFilename or "?" for attachment in message.attachments]
    if attachments:
        output_lines.append(f"Attachments: {', '.join(attachments)}")
    output_lines.append("")
    output_lines.append(message.body or "(no text body)")
    message.close()
    extraction = Extraction("\n".join(output_lines))
    extraction.add_unit(None, len(extraction.text))
    return extraction


# .pptm and .docm are the macro-enabled spellings of the same packages.
EXTRACTORS = {
    ".pptx": extract_pptx,
    ".pptm": extract_pptx,
    ".docx": extract_docx,
    ".docm": extract_docx,
    ".pdf": extract_pdf,
    ".xlsx": extract_xlsx,
    ".msg": extract_msg,
}


def extraction_folder(relative_path: str) -> Path:
    return EXTRACTED / Path(relative_path)


def extracted_path(relative_path: str) -> Path:
    return extraction_folder(relative_path) / EXTRACTION_TEXT_BASENAME


def sidecar_path(relative_path: str) -> Path:
    return extraction_folder(relative_path) / SIDECAR_BASENAME


def write_sidecar(relative_path: str, extraction: Extraction) -> None:
    """Write `meta.json`, preserving the `language` and `render` fields the TypeScript side owns."""
    # The one place every unit passes, so no format can forget to rank its pictures.
    extraction.rank_layout_risk()
    destination = sidecar_path(relative_path)
    carried_over = {}
    try:
        previous = json.loads(destination.read_text(encoding="utf-8"))
        carried_over = {key: previous[key] for key in ("language", "render") if key in previous}
    except Exception:  # noqa: BLE001 - no sidecar yet, or an unreadable one being replaced
        pass
    # No document path and no timestamp: a rename moves the folder, and nothing may compare a clock.
    sidecar = {
        "schemaVersion": SIDECAR_SCHEMA_VERSION,
        "extractorVersion": EXTRACTOR_VERSION,
        "extension": Path(relative_path).suffix.lower(),
        "anchors": {
            "unit": extraction.anchor_unit,
            # Counted from the units, so the sidecar cannot claim anchors the text lacks.
            "count": sum(1 for unit in extraction.units if unit["anchor"]),
            "sheetNames": extraction.sheet_names,
        },
        "units": extraction.units,
        # Present means examined (`[]` is a finding); only an untagged PDF omits it.
        **({"tables": extraction.tables, "tablesOmitted": extraction.tables_omitted}
           if extraction.tables_examined else {}),
        **carried_over,
    }
    # Present only when the extractor examined them.
    if extraction.headers is not None:
        sidecar["headers"] = extraction.headers
    if extraction.footers is not None:
        sidecar["footers"] = extraction.footers
    if extraction.tracked_changes is not None:
        sidecar["trackedChanges"] = extraction.tracked_changes
    if extraction.emphasis is not None:
        sidecar["emphasis"] = extraction.emphasis
    # The counts ride with the list, so a format that does not look states no zeros.
    if extraction.comments is not None:
        sidecar["comments"] = extraction.comments
        sidecar["commentsOmitted"] = extraction.comments_omitted
        sidecar["commentsUnreadable"] = extraction.comments_unreadable
    if extraction.links is not None:
        sidecar["links"] = extraction.links
    if extraction.headings is not None:
        sidecar["headings"] = extraction.headings
        sidecar["headingsOmitted"] = extraction.headings_omitted
    if extraction.charts is not None:
        sidecar["charts"] = extraction.charts
        sidecar["chartsOmitted"] = extraction.charts_omitted
    # `len(diagrams) + diagramsOmitted + diagramsUnreadable == sum(units[].diagrams)`.
    if extraction.diagrams is not None:
        sidecar["diagrams"] = extraction.diagrams
        sidecar["diagramsOmitted"] = extraction.diagrams_omitted
        sidecar["diagramsUnreadable"] = extraction.diagrams_unreadable
    if extraction.spreadsheet is not None:
        sidecar["spreadsheet"] = extraction.spreadsheet
    if extraction.outline is not None:
        sidecar["outline"] = extraction.outline
    destination.write_text(json.dumps(sidecar, ensure_ascii=False, indent=1), encoding="utf-8")


def extract_one(relative_path: str) -> tuple[str, str, bool]:
    """Extract one file; returns (status, detail, text_changed).

    `text_changed` compares against the text already on disk; False for a first extraction.
    """
    source = DOCS_ROOT / relative_path
    extension = source.suffix.lower()
    if extension not in EXTRACTORS:
        return "unsupported", extension, False
    destination = extracted_path(relative_path)
    try:
        extraction = EXTRACTORS[extension](source)
    except Exception as error:  # noqa: BLE001 - one broken file must not stop the batch
        # The sidecar is left alone: nothing was written, so it still describes the `.txt` on disk.
        return "error", f"{type(error).__name__}: {error}", False
    # An unreadable existing file counts as changed.
    try:
        text_changed = destination.read_text(encoding="utf-8") != extraction.text
    except FileNotFoundError:
        text_changed = False
    except Exception:  # noqa: BLE001
        text_changed = True
    # Created only now, so a failed extraction leaves no empty folder.
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(extraction.text, encoding="utf-8")
    try:
        write_sidecar(relative_path, extraction)
    except Exception as error:  # noqa: BLE001
        # The sidecar is an accelerator; losing it is reported, never fatal.
        return "ok", f"{len(extraction.text)} chars (sidecar failed: {type(error).__name__})", text_changed
    return "ok", f"{len(extraction.text)} chars", text_changed


def normalized_for_comparison(relative_path: str) -> str:
    """Path identity for comparing against the ignore list only: macOS hands out NFD names while the
    label file is NFC.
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


def all_docs(ignored_relative_paths: set[str]) -> tuple[list[str], int]:
    """The working copy with ignored documents withheld, and how many were withheld."""
    relative_paths = []
    suppressed_disk_file_count = 0
    for path in sorted(DOCS_ROOT.rglob("*")):
        # Symlinks are excluded: following them would read outside the working copy.
        if path.is_file() and not path.is_symlink() and not is_skippable(path):
            # "/"-separated on every platform: the document identity shared across vkb.
            relative_path = path.relative_to(DOCS_ROOT).as_posix()
            if normalized_for_comparison(relative_path) in ignored_relative_paths:
                suppressed_disk_file_count += 1
                continue
            relative_paths.append(relative_path)
    return relative_paths, suppressed_disk_file_count


def main() -> None:
    ignored_relative_paths = load_ignored_relative_paths()
    suppressed_disk_file_count = 0
    if arguments.all_docs or arguments.missing:
        targets, suppressed_disk_file_count = all_docs(ignored_relative_paths)
        if arguments.missing:
            targets = [
                relative_path for relative_path in targets
                if Path(relative_path).suffix.lower() in SUPPORTED
                and not extracted_path(relative_path).exists()
            ]
    else:
        targets = arguments.targets
        if not targets:
            print(__doc__)
            raise SystemExit(1)
        # An explicitly named ignored target is extracted anyway, with a note that the next sync removes it.
        for relative_path in targets:
            if normalized_for_comparison(relative_path) in ignored_relative_paths:
                print(
                    f"Note: {relative_path} is currently labelled ignored — extracting it because "
                    "it was named explicitly, but the next `vkb sync` will remove the extraction again."
                )

    # Only the bulk modes can count what was withheld; printed before the early return.
    if (arguments.all_docs or arguments.missing) and ignored_relative_paths:
        print(f"Ignored by labels: {suppressed_disk_file_count} (not extracted)")

    if not targets:
        return

    # The run's size, for the caller's progress line; the caller drops this line before echoing.
    print(f"[extracting] {len(targets)}")

    counts: dict[str, int] = {}
    documents_whose_text_changed: list[str] = []
    for relative_path in targets:
        status, detail, text_changed = extract_one(relative_path)
        counts[status] = counts.get(status, 0) + 1
        if text_changed:
            documents_whose_text_changed.append(relative_path)
        marker = {"ok": " ", "error": "!", "unsupported": "-"}[status]
        print(f"{marker} [{status}] {relative_path}" + (f" — {detail}" if status != "ok" else ""))
    print(f"\nDone: {counts}")
    # Its own block, never a suffix on `[ok]`: `lib/pipeline/ExtractPass.ts` reads the rest of that
    # line, untrimmed, as the path.
    if documents_whose_text_changed and arguments.report_changed_text:
        print(f"\nText changed: {len(documents_whose_text_changed)}")
        for relative_path in documents_whose_text_changed:
            print(f"  [text-changed] {relative_path}")
    # Non-zero exit tells the caller some documents failed; --missing retries them next run.
    if counts.get("error"):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
