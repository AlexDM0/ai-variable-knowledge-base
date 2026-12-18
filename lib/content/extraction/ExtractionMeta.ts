/**
 * The extraction sidecar `meta.json`: what one document's extraction knows about itself. Python
 * (`py/extract.py`) owns `anchors`, `units` and `tables`; this side owns `language` and `render`.
 * The file is derived and disposable.
 */
import { extname, join, relative } from 'path';

import {
  EXTRACTION_SIDECAR_BASENAME,
  PAGES_DIRECTORY_BASENAME,
  containedExtractionFolderFor,
  extractionFolderFor,
  walkExtractionFolders,
}                                                                  from '../../platform/ExtractionLayout';
import { toPosixPath }                                             from '../../platform/Platform';
import { countSampleWords, scoreLanguagePacks, type LanguageCode } from '../language/Language';

/**
 * Bumped whenever `py/extract.py`'s output changes in a way that makes an older extraction worth
 * redoing. Must equal `EXTRACTOR_VERSION` there (pinned by `ExtractionMeta.spec.ts`). Most bumps are
 * sidecar-only; v11 is the one that moved the emitted text.
 */
export const EXTRACTOR_VERSION = 13;

/**
 * Refuses a sidecar shape a reader does not understand; must equal `SIDECAR_SCHEMA_VERSION` in
 * `py/extract.py`. Not bumped for additive optional fields.
 */
export const SIDECAR_SCHEMA_VERSION = 1;

/** What the text layer of one anchor cannot carry. */
export type LayoutRiskFlag = 'chart' | 'picture' | 'diagram' | 'table' | 'near-empty-text';

/**
 * How much of a reader's attention one unit has earned — an ordering, never a verdict.
 *
 * - `high`   — something here demonstrably carries what the text cannot: a chart or SmartArt, a
 *              picture large enough to be the unit, or a near-empty text layer with its own graphic.
 * - `medium` — flagged, with the evidence pointing neither way.
 * - `low`    — flagged only by furniture. It says the flag is decoration, not that the page is safe.
 * - `none`   — nothing was flagged.
 *
 * Known gap: vector-drawn content still carries no flag at any level of this. `low` and `none` mean
 * "nothing was detected", never "nothing is there".
 */
export type LayoutRiskPriority = 'high' | 'medium' | 'low' | 'none';

export type PictureKind = 'raster' | 'vector';

/**
 * One picture a unit places. `sha256` is the key (what the reader saw, and what a description is
 * filed under); `bytesSha256` is the stored blob (whether two placements are the same picture).
 * Fields added in v13 are optional so v12 sidecars keep loading: read through `readPictureRecord`.
 * A shared key says the picture is the same, never that its meaning is.
 */
export interface PictureRecord {
  /** Lower-case hex; equals `bytesSha256` for a plain raster placement. */
  sha256:       string;
  /** Null where the document stores no blob (vector content, a missing file). */
  bytesSha256?: string | null;
  kind?:        PictureKind;
  /** Share of the unit's area, 0–1; null means unmeasured, never small. */
  coverage:     number | null;
  /**
   * In the format's own position vocabulary: slide EMU box, `r:embed` id, PDF `x0,y0,x1,y1` points,
   * or an anchor cell (`Data!B4`).
   */
  placement:    string | null;
  /** 0-based `w:p` index in body order for a `.docx`; null on every other format. */
  paragraph?:   number | null;
  /** Small and repeated across the document. Unmeasured coverage is never furniture. */
  furniture?:   boolean;
}

export interface ResolvedPictureRecord {
  sha256:      string;
  bytesSha256: string | null;
  kind:        PictureKind;
  coverage:    number | null;
  placement:   string | null;
  paragraph:   number | null;
  furniture:   boolean;
}

/**
 * One picture record read under v13's shape, whatever extractor wrote it. A v12 record was always a
 * raster with its own bytes; `furniture: false` is the safe default (worst case: a logo described).
 */
export function readPictureRecord(record: PictureRecord): ResolvedPictureRecord {
  return {
    sha256:      record.sha256,
    bytesSha256: record.bytesSha256 === undefined ? record.sha256 : record.bytesSha256,
    kind:        record.kind ?? 'raster',
    coverage:    record.coverage,
    placement:   record.placement,
    paragraph:   record.paragraph ?? null,
    furniture:   record.furniture ?? false,
  };
}

/** One citable anchor, or the whole document when it has none. */
export interface ExtractionUnit {
  /** Null for a document with no anchors (Word, e-mail). */
  anchor:              string | null;
  /** Speaker notes excluded. */
  textCharacters:      number;
  charts:              number;
  /**
   * Rasters on this unit, and `null` when nobody looked (a failed graphics read). Take the null
   * before comparing, summing or printing.
   */
  pictures:            number | null;
  diagrams:            number;
  tables:              number;
  flags:               LayoutRiskFlag[];
  /**
   * The largest picture's share of the unit's area, 0–1. Absent before extractor v5; `null` means
   * pictures nothing could measure, which is unknown, never small.
   */
  pictureCoverage?:    number | null;
  /** Pictures recurring across the document at ornament size. Absent before extractor v5. */
  templatePictures?:   number;
  /** Absent before extractor v5; `layoutRiskPriorityOf` supplies the older reading. */
  layoutRiskPriority?: LayoutRiskPriority;
  /**
   * Whether a deck marks this slide "do not show". Present only for `.pptx`/`.pptm`; absent means the
   * extractor did not look. A hidden slide stays citable but has no page image.
   */
  hidden?:             boolean;
  /**
   * Which `page-<N>.png` shows this slide, or `null` when hidden. Not the slide number: LibreOffice
   * skips hidden slides, shifting every later page. Never renumber an anchor to match a page. If
   * `render.pageCount` equals `anchors.count` while a unit is hidden, the renderer kept hidden slides
   * and this mapping does not describe those pages.
   */
  renderedPage?:       number | null;
  /**
   * Every picture this unit places. Absent means the extractor did not look; `[]` means it looked and
   * found none. Read entries through `readPictureRecord`.
   */
  pictureRecords?:     PictureRecord[];
}

/**
 * One table, rows and cells preserved; `truncated` beyond the caps in `py/extract.py`. A PDF's tables
 * come from its tag tree: cell text is glued where the page wraps (quote from the `.txt`, use cells
 * for pairing), and a merged cell's covered positions are empty strings.
 */
export interface ExtractionTable {
  /**
   * Null for Word, e-mail and PDF. A PDF's tag tree states no page, and guessing one from the text
   * produced confidently wrong anchors.
   */
  anchor:      string | null;
  /** 1-based, in extraction order. */
  index:       number;
  rowCount:    number;
  columnCount: number;
  truncated:   boolean;
  rows:        string[][];
}

/**
 * This document's own language, unlike the corpus-wide suggestion. `code` is null when the text is
 * too short or uniform to judge.
 */
export interface DetectedLanguage {
  code:        LanguageCode | null;
  /** The winning pack's stopword ratio, or 0. */
  ratio:       number;
  sampleWords: number;
  /** Won by a clear margin. */
  confident:   boolean;
}

export interface RenderRecord {
  status:    'rendered' | 'not-renderable' | 'failed';
  /** Relative to the knowledge-base directory, "/"-separated. */
  directory: string | null;
  pageCount: number;
  /** The sentence a reader needs, never a stack trace. */
  reason?:   string;
}

/** What an authored image reading records about itself; see `ImageReading.ts`. */
export interface AuthoredReading {
  /** `nodes-and-edges` | `chart` | `prose` | `table`. */
  shape:        string;
  /** `full` | `partial` | `none`. */
  legibility:   string;
  method:       string;
  /** The image's hash when read; a different hash makes the reading stale. */
  sourceSha256: string;
  readAt:       string;
  /** Declared in the PNG/JPEG header. */
  pixels:       { width: number; height: number } | null;
}

export interface ExtractionSidecar {
  schemaVersion:    number;
  /** Null for an authored reading, which no extractor produced and none can regenerate. */
  extractorVersion: number | null;
  extension:        string;
  /**
   * `"authored-reading"` only on an extraction somebody wrote rather than vkb measured; it has one
   * writer, so absent means measured. Surfaced wherever the text is served, never merely recorded.
   */
  provenance?:      'authored-reading';
  /** Present exactly when `provenance` is. */
  reading?:         AuthoredReading;
  anchors: {
    unit:       'slide' | 'page' | 'sheet' | null;
    count:      number;
    sheetNames: string[];
  };
  units:           ExtractionUnit[];
  /**
   * Absent means nothing examined the document for tables (only ever a PDF); `[]` means examined and
   * none found.
   */
  tables?:         ExtractionTable[];
  /** Tables the cap refused. An image reading states `tables: []` without this. */
  tablesOmitted?:  number;
  /**
   * Header/footer text (.docx/.docm), which the `.txt` never carries. Absent means the extractor did
   * not look; `[]` means it found none.
   */
  headers?:        string[];
  footers?:        string[];
  /**
   * Word's tracked changes (.docx/.docm). Insertions are in the `.txt` under a `[proposed change — …]`
   * marker; deletions are here only, so text the document no longer asserts is never quoted as if it
   * did.
   */
  trackedChanges?: {
    insertions: TrackedRevision[];
    deletions:  TrackedRevision[];
    /** In first-appearance order. */
    authors:    string[];
  };
  /**
   * Highlight, colour, underline and strikethrough spans (.docx/.docm), which the `.txt` cannot carry.
   * `summary` counts every span; `spans` is capped with `omitted`. Bold and italic are deliberately
   * absent: they fire on every heading.
   */
  emphasis?: {
    spans:   EmphasisSpan[];
    omitted: number;
    summary: {
      /** Word palette name → number of spans. */
      highlight:     Record<string, number>;
      /** Six-digit hex → number of spans; body black and `auto` never appear. */
      colour:        Record<string, number>;
      underline:     number;
      strikethrough: number;
    };
  };
  /**
   * Reviewer comments, reachable nowhere else (not the text, not a rendered page). `anchoredText` is
   * walked from the comment's range, never guessed from position.
   */
  comments?:           ExtractionComment[];
  /** Present exactly when `comments` is. */
  commentsOmitted?:    number;
  /**
   * Comment reads that failed outright. Non-zero says `comments` is short by an unknown amount; a
   * failure is never published as `[]`.
   */
  commentsUnreadable?: number;
  /**
   * Where a PDF points: the hrefs `pdftotext` throws away. An empty `targets` means nothing links from
   * the document's text, not that it points nowhere (a link over a logo has no text). One row per
   * `(page, url)`, keeping the first wording; a target on `TEMPLATE_LINK_REPEATS_ON_PAGES` or more
   * pages is recorded once with `repeatedOnPages`. Resolution against the corpus is not done here.
   */
  links?: {
    targets:            ExtractionLink[];
    /** Targets the per-document cap refused. */
    omitted:            number;
    /**
     * Links back into this document, counted rather than listed: poppler renders them as a fictitious
     * `<basename>.html#12`. Deduplicated on `(page, destination)` like `targets`.
     */
    intraDocumentJumps: number;
    /** Link reads that failed; without it a partial read would look complete under `omitted: 0`. */
    unreadable:         number;
  };
  /** The PDF's bookmarks. Absent means not looked or poppler could not answer. */
  outline?: {
    items:   ExtractionOutlineItem[];
    /**
     * Bookmarks the cap refused plus those whose destination is not a page of this document (which
     * would otherwise become an anchor `vkb lint` rejects).
     */
    omitted: number;
  };
  /** Headings (.docx/.docm), from the built-in style name or `w:outlineLvl`. */
  headings?:           DocumentHeading[];
  /** Present exactly when `headings` is. */
  headingsOmitted?:    number;
  /**
   * The numbers a deck's charts plot, from each chart part's cache. Labels are often not cached; an
   * absent label is recorded as absent and never index-matched onto a value, since that would put an
   * unmeasured pairing into the measurement layer. A chart's anchor still ranks `high`.
   */
  charts?:             ExtractionChart[];
  chartsOmitted?:      number;
  /**
   * SmartArt nodes and edges (.pptx/.pptm), read from `ppt/diagrams/dataN.xml`. Unlike `charts`, node
   * text is also emitted into the `.txt`. A diagram's anchor still ranks `high`: the layout's own
   * meaning is visible only in the rendering.
   */
  diagrams?:           ExtractionDiagram[];
  /** Present exactly when `diagrams` is. */
  diagramsOmitted?:    number;
  /**
   * SmartArt frames that could not be read (a data part with no content point counts here). Non-zero
   * also means the `.txt` is incomplete. `diagrams.length + diagramsOmitted + diagramsUnreadable`
   * equals the sum of `units[].diagrams`.
   */
  diagramsUnreadable?: number;
  /**
   * What a workbook hides and what its numbers mean (`.xlsx`). A workbook is never rendered, so
   * whatever is not here is lost outright.
   */
  spreadsheet?:        SpreadsheetRecord;
  language?:           DetectedLanguage;
  render?:             RenderRecord;
}

export interface SpreadsheetRecord {
  sheets:            SpreadsheetSheet[];
  /** Absent only on older sidecars; distinct from the top-level `charts`. */
  charts?:           SpreadsheetChart[];
  /** Charts the per-workbook cap refused. */
  chartsOmitted?:    number;
  /** Parts that could not be read; non-zero says `charts` is incomplete. */
  chartsUnreadable?: number;
}

/**
 * One reviewer comment from a `.docx`, a deck or a workbook; fields a format cannot fill are absent.
 * `date` is the timestamp the application wrote, unparsed.
 */
export interface ExtractionComment {
  /**
   * Spelled as `units[].anchor` spells it; null for a `.docx`. A workbook's cell goes in `cell` so this
   * stays a citable anchor.
   */
  anchor:          string | null;
  /** The commented shape's id (.pptx). */
  shape?:          number | null;
  /** Empty when the source names nobody. */
  author:          string;
  /** Unparsed; empty when the comment carries none. */
  date:            string;
  text:            string;
  /** The passage the comment is attached to (.docx). */
  anchoredText?:   string;
  /** A1-style (.xlsx). */
  cell?:           string;
  /** (.xlsx) A `legacy` comment has an empty `date` because that format carries no timestamp. */
  source?:         'threaded' | 'legacy';
  /** Every reply, capped ones included. Absent where the format has no threading to walk. */
  replyCount?:     number;
  replies?:        PresentationCommentReply[];
  /** The dropped end is the newest posts, often the thread's resolution. */
  repliesOmitted?: number;
  /** Whether any text or the reply list hit a cap; written by every producer that caps. */
  truncated?:      boolean;
}

export interface PresentationCommentReply {
  author: string;
  date:   string;
  text:   string;
}

/** One link, merged across the runs poppler split it into. */
export interface ExtractionLink {
  /** `page N` (the first page when `repeatedOnPages` is set); null for a format with no pages. */
  anchor:           string | null;
  /** The visible text; the first wording when a page carries the target more than once. */
  text:             string;
  /** Never truncated: a shortened url still looks resolvable. */
  url:              string;
  /** Present only when collapsed as furniture (three pages or more). */
  repeatedOnPages?: number;
}

export interface ExtractionOutlineItem {
  title: string;
  page:  number;
  /** Nesting depth, 0 for a top-level entry. */
  level: number;
}

/** One heading. `level` is 1-based, so `Heading 1` and `outlineLvl 0` are both level 1. */
export interface DocumentHeading {
  level: number;
  text:  string;
}

/**
 * One chart shape, with the numbers it plots. `chartType` is the first plot's type only; on a combo
 * chart check `plots[].chartType`. `truncated` says there is more than is listed.
 */
export interface ExtractionChart {
  /** Null only for a format with no anchors. */
  anchor:    string | null;
  /** 1-based, in extraction order. */
  index:     number;
  /** An `XL_CHART_TYPE` member name, or null when unrecognised. */
  chartType: string | null;
  title:     string | null;
  /** Before the cap. */
  plotCount: number;
  truncated: boolean;
  plots:     ExtractionChartPlot[];
}

/**
 * One plot (a chart group), with its own categories: a combo chart's plots each carry their own.
 * `categories` is index-aligned with each series' `values`, `null` where no label is cached, and `[]`
 * when none is cached at all (unknown, not unlabelled). An XY plot's categories are its shared X
 * values; a multi-level category contributes only its leaf level.
 */
export interface ExtractionChartPlot {
  chartType:     string | null;
  /** Declared (`c:ptCount`), before the cap. */
  categoryCount: number;
  categories:    (string | null)[];
  /** Before the cap. */
  seriesCount:   number;
  series:        ExtractionChartSeries[];
}

export interface ExtractionChartSeries {
  /** Null when the document caches no name. */
  name:       string | null;
  /** Before the cap. */
  pointCount: number;
  /** `null` is a point with no cached number (blank or error), kept so later values do not shift. */
  values:     (number | null)[];
}

/**
 * One chart drawn on a worksheet, and the ranges it plots: references, never values, since the cells
 * are already in the `.txt`. Joining `references[].sheet` to `sheets[].name` shows when a visible
 * chart is built from a hidden sheet. No `chart` flag is set, since a workbook has no page to look
 * at. Both `chart` and `chartEx` parts are read. Known limit: literal series (`c:numLit`) name no
 * range and so appear nowhere.
 */
export interface SpreadsheetChart {
  /** `sheet <title>`, or null for a chartsheet, which has no citable anchor. */
  anchor:         string | null;
  /** 1-based, in sheet order then drawing order. */
  index:          number;
  /**
   * The chart's own `<c:title>`, never an axis title. Null for a title given as a cell reference,
   * which is in `references` under the role `title`.
   */
  title:          string | null;
  /** Distinct (range, role) pairs before the cap; not a raw `<c:f>` count. */
  referenceCount: number;
  truncated:      boolean;
  references:     SpreadsheetChartReference[];
}

export interface SpreadsheetChartReference {
  /** The `<c:f>` string verbatim. Never truncated: a shortened range still looks resolvable. */
  ref:   string;
  /**
   * The sheet the range names, unquoted, or null for a range local to the chart's sheet. Not
   * guaranteed to be in `sheets` (external workbook, deleted sheet); the failed join is informative.
   */
  sheet: string | null;
  /**
   * What the wrapper holding the range says it is. Null for an unrecognised wrapper, never guessed
   * from position, and for a range the chart reads rather than plots (a custom data label's cell).
   */
  role:  'name' | 'title' | 'categories' | 'values' | 'xValues' | 'yValues' | 'bubbleSizes' | null;
}

/**
 * One SmartArt graphic. Node order is the diagram's own stated order (`@srcOrd`), not the drawing's
 * geometry, which contradicts it on snake and column layouts. `truncated` also covers words on
 * layout points that reached no node. `edgeCount` excludes `presOf`/`presParOf` plumbing, so it is
 * far below a raw `dgm:cxn` count.
 */
export interface ExtractionDiagram {
  /** Null only for a format with no anchors. */
  anchor:    string | null;
  /** 1-based, in extraction order. */
  index:     number;
  /** Before the cap. */
  nodeCount: number;
  nodes:     ExtractionDiagramNode[];
  /** Structural connections, before the cap. */
  edgeCount: number;
  edges:     ExtractionDiagramEdge[];
  truncated: boolean;
}

export interface ExtractionDiagramNode {
  /** 1-based position in the full node list; stable when the cap shortens `nodes`. */
  id:    number;
  /** 0 for a top-level node; null for a node the diagram states no path to, which is not 0. */
  depth: number | null;
  /** Paragraphs joined by newline, truncated at the cap. */
  text:  string;
}

export interface ExtractionDiagramEdge {
  /** Null when the parent is the diagram itself. */
  from:  number | null;
  to:    number;
  /** Words on the connection. Kept out of the emitted text: no rule for placing it there is measured. */
  label: string | null;
}

/**
 * What one column's numbers are displayed as, which the `.txt` cannot carry: a stored `0.0685` may
 * read `7%`. Present only where the column's numbers agree on one mask, never for `General`; dates
 * never appear. An absent column means no mask, text, dates, or disagreeing numbers.
 */
export interface SpreadsheetColumnFormat {
  /** A letter, not an index. */
  column:       string;
  /** Excel's own format code, verbatim. */
  format:       string;
  /** `percentage` scales the stored number by a hundred; the others only mask it. */
  kind:         'percentage' | 'currency' | 'number';
  /** Within the rows the sidecar's table keeps. */
  numericCells: number;
  /** Share carrying `format`, 0–1. Under 1, check a figure in the workbook before applying the mask. */
  share:        number;
}

/**
 * One worksheet: whether it is shown, what it hides and what its numbers mean. A hidden sheet's rows
 * reach the `.txt` under the same marker as a live one, so `state` is the only signal. Ranges are
 * inclusive `[first, last]`; the counts stay exact when a listing is cut. Everything but `state` is
 * absent when the sheet's rows were never streamed: absent is "not looked at", never "nothing hidden".
 */
export interface SpreadsheetSheet {
  /** Joins to the matching `ExtractionUnit`. */
  anchor:                        string;
  name:                          string;
  /** Both hidden states mean "not on screen". */
  state:                         'visible' | 'hidden' | 'veryHidden';
  /** Inclusive, 1-based. These rows are still in the `.txt`, unmarked. */
  hiddenRows?:                   [number, number][];
  hiddenRowCount?:               number;
  /** Runs the listing could not fit; `hiddenRowCount` stays exact. */
  hiddenRowRangesOmitted?:       number;
  /** Inclusive letter ranges, still in the `.txt`. Clamped to the used width. */
  hiddenColumns?:                [string, string][];
  hiddenColumnCount?:            number;
  hiddenColumnRangesOmitted?:    number;
  columnFormats?:                SpreadsheetColumnFormat[];
  /** Absent when rows were never streamed or the scan stopped short of the last row. */
  fills?:                        SpreadsheetFills;
  /** Rules that paint a background, as rules. `[]` means scanned and none; absent means not reached. */
  conditionalFormats?:           SpreadsheetConditionalFormat[];
  conditionalFormatsOmitted?:    number;
  /** Rules naming a missing differential style, plus malformed ones openpyxl silently dropped. */
  conditionalFormatsUnreadable?: number;
}

/**
 * One fill, described as far as the file describes it. Only `rgb` is a hex the workbook stated;
 * every other `source` is a filled cell whose colour could not be resolved, which differs from an
 * unfilled cell. `colour` is six upper-case hex digits, alpha dropped.
 */
export interface SpreadsheetFill {
  source:   'rgb' | 'tinted-rgb' | 'theme' | 'indexed' | 'auto' | 'unstated' | 'gradient';
  /** `rgb` and `tinted-rgb` only; on `tinted-rgb` it is the base, not what is shown. */
  colour?:  string;
  /** Never resolved to a colour anywhere in vkb. */
  theme?:   number;
  /** −1…1, on `theme` and `tinted-rgb`. */
  tint?:    number;
  index?:   number;
  /** Present only when not `solid`. */
  pattern?: string;
}

export interface SpreadsheetPaletteEntry extends SpreadsheetFill {
  cells:             number;
  /** `cells / rows` decides `role`. */
  rows:              number;
  /** Cells whose only content is this colour; in the `.txt` they are empty columns. */
  emptyCells:        number;
  /**
   * `marking` singles cells out (listed in `SpreadsheetFills.cells`); `banding` is a run across a
   * table, decided on `cells / rows`; `background` is white.
   */
  role:              'marking' | 'banding' | 'background';
  /** Row runs, for `banding` and `background` only, within the same window as the cell map. */
  rowRanges?:        [number, number][];
  /** Runs the listing could not fit; `rows` stays exact. */
  rowRangesOmitted?: number;
}

/**
 * Colour used as content: often a cell's only content, in a format that is never rendered. Absent
 * when the rows were not streamed.
 */
export interface SpreadsheetFills {
  /** Most-used first, furniture included. */
  palette:         SpreadsheetPaletteEntry[];
  /** Their cells count into `cellsOmitted`. */
  paletteOmitted:  number;
  /** `marking` cells in sheet order, within the rows `tables[].rows` keeps. `fill` indexes `palette`. */
  cells:           { cell: string; fill: number }[];
  /** Marked cells the caps refused. */
  cellsOmitted:    number;
  /** Filled cells whose colour is not resolved; see `SpreadsheetFill.source`. */
  unresolvedCells: number;
  /** Cell styles whose fill would not resolve, once per style; non-zero means the palette is short. */
  unreadable:      number;
}

/**
 * One conditional-formatting rule that paints a background: a rule, never an evaluation, since a
 * computed claim does not belong in the measurement layer. `colorScale` and `dataBar` carry a null
 * `fill`. A `dxf` with no `patternType` is read from `bgColor`, as Excel writes its built-ins.
 */
export interface SpreadsheetConditionalFormat {
  /** The `sqref`, verbatim. */
  range:    string;
  rule:     string;
  /** Empty for `expression`, whose test is its formula. */
  operator: string;
  /** `; `-joined, truncated past the cap. */
  formula:  string;
  text:     string;
  fill:     SpreadsheetFill | null;
}

/**
 * One marked span, merged across Word's runs. `detail` is the highlight name or hex colour, empty
 * for underline and strikethrough.
 */
export interface EmphasisSpan {
  kind:   'highlight' | 'colour' | 'underline' | 'strikethrough';
  detail: string;
  text:   string;
}

export interface TrackedRevision {
  text:   string;
  /** Empty when there is no `w:author`. */
  author: string;
  /** Unparsed; empty when there is no `w:date`. */
  date:   string;
}

/** Null when the path would leave the extraction tree (the path may be user-typed). */
export function sidecarPathFor(relativeDocumentPath: string): string | null {
  const folder = containedExtractionFolderFor(relativeDocumentPath);
  return folder === null ? null : join(folder, EXTRACTION_SIDECAR_BASENAME);
}

/** Null when there is no sidecar; callers fall back to the extraction, never treat it as failure. */
export async function readExtractionSidecar(relativeDocumentPath: string): Promise<ExtractionSidecar | null> {
  const sidecarPath = sidecarPathFor(relativeDocumentPath);
  if (sidecarPath === null) return null;
  try {
    const sidecar = (await Bun.file(sidecarPath).json()) as ExtractionSidecar;
    // A file with no `units` array is not a sidecar, whatever it says about itself.
    if (!sidecar || !Array.isArray(sidecar.units)) return null;
    return sidecar;
  } catch {
    return null;
  }
}

/**
 * Merge the TypeScript-owned fields into an existing sidecar. A missing or unreadable one is
 * skipped, never replaced by a sidecar holding only these fields.
 */
export async function updateExtractionSidecar(
  relativeDocumentPath: string,
  fields: { language?: DetectedLanguage; render?: RenderRecord },
): Promise<boolean> {
  const sidecarPath = sidecarPathFor(relativeDocumentPath);
  if (sidecarPath === null) return false;
  const existing = await readExtractionSidecar(relativeDocumentPath);
  if (!existing) return false;
  const merged: ExtractionSidecar = { ...existing, ...fields };
  await Bun.write(sidecarPath, JSON.stringify(merged, null, 1));
  return true;
}

// --- per-document language detection ----------------------------------------------------------

const LANGUAGE_SAMPLE_CHARACTERS = 200_000;
/** Far below the corpus-wide threshold: a document may honestly be one slide long. */
const SMALLEST_JUDGEABLE_DOCUMENT_WORDS = 80;
const LOWEST_CONVINCING_RATIO = 0.08;
const CONFIDENT_MARGIN = 1.5;

/** Pure: the caller supplies the text. */
export function detectLanguageOfExtraction(extractionText: string): DetectedLanguage {
  const sample = extractionText.slice(0, LANGUAGE_SAMPLE_CHARACTERS);
  const sampleWords = countSampleWords(sample);
  const undetermined: DetectedLanguage = {
    code: null, ratio: 0, sampleWords, confident: false 
  };
  if (sampleWords < SMALLEST_JUDGEABLE_DOCUMENT_WORDS) return undetermined;
  const scores = scoreLanguagePacks(sample);
  const best = scores[0];
  if (!best || best.stopwordRatio < LOWEST_CONVINCING_RATIO) return undetermined;
  const runnerUp = scores[1];
  const beatsTheRunnerUp = !runnerUp || best.stopwordRatio >= runnerUp.stopwordRatio * CONFIDENT_MARGIN;
  return {
    code:      best.code,
    ratio:     best.stopwordRatio,
    sampleWords,
    // Never confident when the text was cut: the rest of the document may be in another language.
    confident: beatsTheRunnerUp && extractionText.length <= LANGUAGE_SAMPLE_CHARACTERS,
  };
}

// --- reading the sidecar ----------------------------------------------------------------------

/** One unit's priority. A pre-v5 sidecar records none; every flagged anchor then reads `high`. */
export function layoutRiskPriorityOf(unit: ExtractionUnit): LayoutRiskPriority {
  if (unit.layoutRiskPriority) return unit.layoutRiskPriority;
  return unit.flags.length > 0 ? 'high' : 'none';
}

const LAYOUT_RISK_PRIORITY_ORDER: Record<LayoutRiskPriority, number> = {
  high: 0, medium: 1, low: 2, none: 3 
};

export interface LayoutRiskAnchor {
  anchor:           string | null;
  flags:            LayoutRiskFlag[];
  priority:         LayoutRiskPriority;
  /** `null` means pictures nothing could measure, which is not 0. */
  pictureCoverage:  number | null;
  templatePictures: number;
  /** Null for a unit that states none. */
  hidden:           boolean | null;
  /**
   * The `page-<N>.png` to open, or `null`: with `hidden: true` the slide has no page image, with
   * `hidden: null` the anchor number is the page number. Only flagged anchors are listed; the full
   * mapping is in the sidecar's `units[]`.
   */
  renderedPage:     number | null;
}

/** Flagged anchors, highest priority first and in document order within a priority: a work queue. */
export function layoutRiskAnchorsOf(sidecar: ExtractionSidecar | null): LayoutRiskAnchor[] {
  if (!sidecar) return [];
  return sidecar.units
    .filter((unit) => unit.flags.length > 0)
    .map((unit) => ({
      anchor:           unit.anchor,
      flags:            unit.flags,
      priority:         layoutRiskPriorityOf(unit),
      // `undefined` (pre-v5) reads as 0; `null` (unmeasured) must survive as null.
      pictureCoverage:  unit.pictureCoverage === undefined ? 0 : unit.pictureCoverage,
      templatePictures: unit.templatePictures ?? 0,
      // Travel together: `renderedPage: null` alone cannot say hidden from not looked.
      hidden:           unit.hidden ?? null,
      renderedPage:     unit.hidden === undefined ? null : unit.renderedPage ?? null,
    }))
    .sort((left, right) => LAYOUT_RISK_PRIORITY_ORDER[left.priority] - LAYOUT_RISK_PRIORITY_ORDER[right.priority]);
}

/** Must match `EXTRACTORS` in `py/extract.py`. */
export const EXTRACTABLE_EXTENSIONS = new Set(['.pptx', '.pptm', '.docx', '.docm', '.pdf', '.xlsx', '.msg']);

/**
 * Text formats no extractor claims, with what a reader can do about each; reported by `vkb sync` and
 * `vkb lint` so a skipped document is never silent. Image formats are not listed.
 */
export const UNHANDLED_TEXT_EXTENSIONS: Record<string, string> = {
  '.ppt':  'legacy PowerPoint — save it as .pptx, or exclude it on the Labels tab of `vkb open`',
  '.doc':  'legacy Word — save it as .docx, or exclude it on the Labels tab of `vkb open`',
  '.xls':  'legacy Excel — save it as .xlsx, or exclude it on the Labels tab of `vkb open`',
  '.xlsm': 'macro-enabled Excel — no extractor claims it yet; save it as .xlsx to index it',
  '.csv':  'no extractor claims plain tabular text yet',
  '.txt':  'no extractor claims plain text yet',
  '.md':   'no extractor claims Markdown yet',
  '.rtf':  'no extractor claims RTF yet',
  '.eml':  'only .msg has an e-mail extractor; export it as .msg to index it',
  '.odt':  'OpenDocument text — save it as .docx to index it',
  '.odp':  'OpenDocument presentation — save it as .pptx to index it',
  '.ods':  'OpenDocument spreadsheet — save it as .xlsx to index it',
  '.htm':  'no extractor claims HTML yet',
  '.html': 'no extractor claims HTML yet',
};

export interface ExtractionCoverageGap {
  extension:     string;
  reason:        string;
  documentPaths: string[];
}

/** Documents whose format holds text nobody extracts, by extension. Reported, never acted on. */
export function extractionCoverageGaps(activeDocumentPaths: readonly string[]): ExtractionCoverageGap[] {
  const documentsByExtension = new Map<string, string[]>();
  for (const documentPath of activeDocumentPaths) {
    const extension = extname(documentPath).toLowerCase();
    if (!(extension in UNHANDLED_TEXT_EXTENSIONS)) continue;
    const documents = documentsByExtension.get(extension);
    if (documents) documents.push(documentPath);
    else documentsByExtension.set(extension, [documentPath]);
  }
  return [...documentsByExtension.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([extension, documentPaths]) => ({
      extension,
      reason:        UNHANDLED_TEXT_EXTENSIONS[extension]!,
      documentPaths: documentPaths.sort(),
    }));
}

export interface ExtractorVersionSurvey {
  current:          number;
  /** An older sidecar, or none at all. */
  outdated:         number;
  /** Counted apart: `vkb extract --all` cannot touch a reading. */
  authoredReadings: number;
}

/** How many active documents' extractions the current extractor produced, walking the tree on disk. */
export async function surveyExtractorVersions(activeDocumentPaths: readonly string[]): Promise<ExtractorVersionSurvey> {
  const survey: ExtractorVersionSurvey = { current: 0, outdated: 0, authoredReadings: 0 };
  // Only active documents: `vkb extract --all` cannot clear a deleted document's extraction.
  const activeDocuments = new Set(activeDocumentPaths.map((documentPath) => documentPath.normalize('NFC')));
  for (const { relativeDocumentPath } of walkExtractionFolders()) {
    if (!activeDocuments.has(relativeDocumentPath.normalize('NFC'))) continue;
    const sidecar = await readExtractionSidecar(relativeDocumentPath);
    if (sidecar?.provenance === 'authored-reading') survey.authoredReadings++;
    else if (sidecar && typeof sidecar.extractorVersion === 'number' && sidecar.extractorVersion >= EXTRACTOR_VERSION) survey.current++;
    else survey.outdated++;
  }
  return survey;
}

/** `_extracted/<relpath>/pages`, relative to the knowledge base and "/"-separated. */
export function renderDirectoryRelativeToKnowledgeBase(relativeDocumentPath: string, knowledgeBaseDirectory: string): string {
  return toPosixPath(relative(knowledgeBaseDirectory, join(extractionFolderFor(relativeDocumentPath), PAGES_DIRECTORY_BASENAME)));
}
