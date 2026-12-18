/**
 * `full.txt`: the mechanical extraction, the sidecar's own text and the picture descriptions read as
 * one document. A pure function of `text.txt`, `meta.json` and `pictures/*.json`, so a reader that
 * finds it absent or stale computes it in memory and writes nothing. Fences are `[[vkb:` … `]]` on a
 * line of their own, and a block's body never sits on a fence line.
 */
import { readdir, unlink } from 'fs/promises';
import { join }            from 'path';

import { writeFileAtomically } from '../../platform/AtomicFile';
import {
  EXTRACTION_SIDECAR_BASENAME,
  EXTRACTION_TEXT_BASENAME,
  FULL_TEXT_BASENAME,
  containedExtractionFolderFor,
  walkExtractionFolders,
}                                 from '../../platform/ExtractionLayout';
import { anchorPositionsOfExtraction } from './Anchors';
import type {
  ExtractionChart,
  ExtractionComment,
  ExtractionLink,
  ExtractionSidecar,
  SpreadsheetChart,
  TrackedRevision,
}                                        from './ExtractionMeta';
import {
  descriptionFileContents,
  descriptionsOf,
  isPictureKey,
  isReadableDescription,
  pictureLabelOf,
  pictureLabelsOf,
  pictureRecordsOf,
  picturesDirectoryOf,
}                                        from './PictureStore';
import type { PictureLabelCollision, PlacedPictureRecord, StoredPictureDescription } from './PictureStore';
import { FenceLineUtil }                                                             from './util/FenceLineUtil';

/** Capped per document, so one link-dense PDF cannot flood the index. */
export const LINK_BLOCK_LIMIT_BYTES = 20_480;

const ANCHORED_TEXT_FENCE_CHARACTERS = 120;

const FENCE_SEPARATOR = ' · ';

const FULL_TEXT_HEADER_KIND = 'full-text';

export interface FullTextJoinOptions {
  /** The measurements-only view: no picture block at all, and no `pictures=` header field. */
  withoutDescriptions?: boolean;
  /** The bytes of `meta.json`, for the `meta=` digest. */
  sidecarBytes?:        string;
}

/**
 * One fenced block. Not indexed: markers, the links-omitted notice, and an `unsound` picture
 * description (spliced so a reader sees it, never ranked on).
 */
export interface FullTextBlock {
  /** `''` for a document with no anchors. */
  anchor:  string;
  /** The body alone, fence lines excluded. */
  text:    string;
  /** The picture's twelve-hex label, on picture blocks only. */
  image?:  string;
  indexed: boolean;
}

/**
 * One unit located in the join. Offsets are into `JoinedFullText.text`, not `text.txt`, since the
 * header and document-level blocks sit above the first unit.
 */
export interface FullTextUnit {
  anchor:       string | null;
  startOffset:  number;
  markerLength: number;
  /** One past the unit's last character, spliced blocks included. */
  endOffset:    number;
}

export interface JoinedFullText {
  text:            string;
  /** `text.txt` unchanged. */
  documentText:    string;
  blocks:          FullTextBlock[];
  units:           FullTextUnit[];
  labelCollisions: readonly PictureLabelCollision[];
}

/** The joined text of one document, from its three inputs and nothing else. */
export function joinFullText(
  text: string,
  sidecar: ExtractionSidecar | null,
  descriptions: ReadonlyMap<string, StoredPictureDescription>,
  options: FullTextJoinOptions = {},
): JoinedFullText {
  const withoutDescriptions = options.withoutDescriptions === true;
  const { preamble, units } = unitsOf(text);
  const records = pictureRecordsOf(sidecar);
  const { collisions } = pictureLabelsOf(sidecar);

  const documentLevelBlocks = [...outlineBlocksOf(sidecar), ...headerAndFooterBlocksOf(sidecar)];
  const perUnitBlocks = new Map<number, RenderedBlock[]>();
  const addToUnit = (unitIndex: number, block: RenderedBlock): void => {
    const existing = perUnitBlocks.get(unitIndex) ?? [];
    existing.push(block);
    perUnitBlocks.set(unitIndex, existing);
  };

  const unitIndexOfAnchor = (anchor: string | null): number => {
    // A sidecar anchor uses the units' vocabulary (`null` included). One naming no unit falls to the
    // first rather than being lost.
    const found = units.findIndex((unit) => unit.anchor === anchor);
    return found === -1 ? 0 : found;
  };

  for (const comment of sidecar?.comments ?? []) addToUnit(unitIndexOfAnchor(comment.anchor), commentBlock(comment));
  const charts = sidecar?.charts ?? [];
  for (const chart of charts) addToUnit(unitIndexOfAnchor(chart.anchor), chartBlock(chart, charts.length));
  for (const chart of sidecar?.spreadsheet?.charts ?? []) addToUnit(unitIndexOfAnchor(chart.anchor), spreadsheetChartBlock(chart));
  // A tracked deletion carries no location; a Word extraction is one unit.
  for (const deletion of sidecar?.trackedChanges?.deletions ?? []) addToUnit(0, deletionBlock(deletion));
  for (const { unitIndex, block } of linkBlocksOf(sidecar, unitIndexOfAnchor)) addToUnit(unitIndex, block);

  if (!withoutDescriptions) {
    for (const { unitIndex, block } of pictureBlocksOf(records, units, descriptions)) addToUnit(unitIndex, block);
  }

  const renderedUnits = units.map((unit, unitIndex) => renderUnit(unit, perUnitBlocks.get(unitIndex) ?? []));
  const renderedTop = documentLevelBlocks.map((block) => block.rendered).join('\n\n');
  const header = headerLineFor(text, descriptions, options);
  const topSection = renderedTop ? `${renderedTop}\n\n` : '';

  // Measured while assembling, so no second pass has to find the markers again.
  let unitOffset = header.length + 1 + topSection.length + preamble.length;
  const placedUnits: FullTextUnit[] = units.map((unit, unitIndex) => {
    const startOffset = unitOffset;
    unitOffset += renderedUnits[unitIndex]!.length;
    return {
      anchor: unit.anchor, startOffset, markerLength: unit.markerLength, endOffset: unitOffset,
    };
  });

  // Document-level blocks are cited under the first unit's anchor so a hit can be opened.
  const topAnchor = units[0]?.anchor ?? '';
  const blocks: FullTextBlock[] = [
    ...documentLevelBlocks.map((block) => ({ ...block, anchor: topAnchor })),
    ...units.flatMap((unit, unitIndex) => (perUnitBlocks.get(unitIndex) ?? []).map((block) => ({ ...block, anchor: unit.anchor ?? '' }))),
  ]
    .filter((block) => block.indexed)
    .map(({ anchor, body: blockBody, image }) => ({
      anchor,
      text:    blockBody,
      ...(image === undefined ? {} : { image }),
      indexed: true,
    }));

  return {
    text:            `${header}\n${topSection}${preamble}${renderedUnits.join('')}`,
    documentText:    text,
    blocks,
    units:           placedUnits,
    labelCollisions: collisions,
  };
}

/**
 * One anchor's text out of a join, marker line skipped. Document-level blocks are in no unit's slice.
 * Null for an anchor the document does not have.
 */
export function anchorTextOfJoin(joined: JoinedFullText, requestedAnchor: string): { anchor: string; text: string } | null {
  const wanted = requestedAnchor.trim().toLowerCase();
  for (const unit of joined.units) {
    if (unit.anchor === null || unit.anchor.toLowerCase() !== wanted) continue;
    return { anchor: unit.anchor, text: joined.text.slice(unit.startOffset + unit.markerLength, unit.endOffset).trim() };
  }
  return null;
}

/**
 * Line 1: the digests of the inputs, so a current join can be told from a stale one. `pictures=` is
 * left out of the measurements-only view.
 */
function headerLineFor(
  text: string,
  descriptions: ReadonlyMap<string, StoredPictureDescription>,
  options: FullTextJoinOptions,
): string {
  const fields = [`text=${sha256Of(text)}`, `meta=${sha256Of(options.sidecarBytes ?? '')}`];
  if (options.withoutDescriptions !== true) fields.push(`pictures=${descriptionsDigestOf(descriptions)}`);
  return `[[vkb:${FULL_TEXT_HEADER_KIND} ${fields.join(' ')}]]`;
}

function sha256Of(text: string): string {
  return new Bun.CryptoHasher('sha256').update(text).digest('hex');
}

/**
 * One digest over the descriptions, hashed through `descriptionFileContents` so it follows what they
 * say. A newer-schema file contributes only its version, since the join renders only a marker for it.
 */
function descriptionsDigestOf(descriptions: ReadonlyMap<string, StoredPictureDescription>): string {
  const hasher = new Bun.CryptoHasher('sha256');
  for (const key of [...descriptions.keys()].sort()) {
    const stored = descriptions.get(key)!;
    // Escapes, never a literal NUL byte (grep treats such a file as binary).
    hasher.update(`\0${key}\0`);
    hasher.update(isReadableDescription(stored) ? descriptionFileContents(stored) : `${NEWER_SCHEMA_MARKER} ${stored.schemaVersion}\n`);
  }
  return hasher.digest('hex');
}

interface DocumentUnit {
  anchor:       string | null;
  /** Minus the form feed that closes a PDF page. */
  body:         string;
  trailer:      string;
  markerLength: number;
}

/**
 * One extraction cut into its units so that preamble + every body + trailer reproduces the input.
 * The form feed is split off so a block appended to a page does not land on the next one.
 */
function unitsOf(text: string): { preamble: string; units: DocumentUnit[] } {
  const positions = anchorPositionsOfExtraction(text);
  if (positions.length === 0) {
    return {
      preamble: '',
      units:    [{
        anchor: null, body: text, trailer: '', markerLength: 0,
      }],
    };
  }
  const preamble = text.slice(0, positions[0]!.startOffset);
  const units = positions.map((position, positionIndex) => {
    const span = text.slice(position.startOffset, positions[positionIndex + 1]?.startOffset ?? text.length);
    const trailer = span.endsWith('\f') ? '\f' : '';
    return {
      anchor: position.label, body: trailer ? span.slice(0, -1) : span, trailer, markerLength: position.markerLength,
    };
  });
  return { preamble, units };
}

/** One unit's own text: marker line skipped, the page's form feed off. Null for an unknown anchor. */
export function unitTextOfExtraction(text: string, anchor: string | null): string | null {
  const { units } = unitsOf(text);
  const unit = units.find((candidate) => candidate.anchor === anchor);
  return unit === undefined ? null : unit.body.slice(unit.markerLength);
}

interface RenderedBlock {
  /** Filled in by the caller; a document-level block states `''`. */
  anchor:          string;
  /** Fence lines included. */
  rendered:        string;
  /** `''` for a self-closing marker. */
  body:            string;
  image?:          string;
  indexed:         boolean;
  /** Insert after this line of the unit rather than at its end (a `.docx` picture in a paragraph). */
  afterParagraph?: number;
}

/**
 * One unit's text with its blocks placed. The paragraph correspondence is approximate: `paragraph`
 * counts `w:p` elements while the extraction drops empty paragraphs and flattens tables, so a block
 * may land a line or two off. An out-of-range paragraph appends at the end.
 */
function renderUnit(unit: DocumentUnit, blocks: readonly RenderedBlock[]): string {
  if (blocks.length === 0) return unit.body + unit.trailer;
  const placed = blocks.filter((block) => block.afterParagraph !== undefined);
  const appended = blocks.filter((block) => block.afterParagraph === undefined);
  let { body } = unit;
  if (placed.length) {
    const lines = body.split('\n');
    const insertionsPerLine = new Map<number, string[]>();
    const stillAppended: string[] = [];
    for (const block of placed) {
      const lineIndex = block.afterParagraph!;
      if (lineIndex < 0 || lineIndex >= lines.length) {
        stillAppended.push(block.rendered);
        continue;
      }
      const existing = insertionsPerLine.get(lineIndex) ?? [];
      existing.push(block.rendered);
      insertionsPerLine.set(lineIndex, existing);
    }
    body = lines
      .map((line, lineIndex) => {
        const insertions = insertionsPerLine.get(lineIndex);
        return insertions ? `${line}\n\n${insertions.join('\n\n')}\n` : line;
      })
      .join('\n');
    for (const rendered of stillAppended) appended.push({
      anchor: '', rendered, body: '', indexed: false 
    });
  }
  if (appended.length === 0) return body + unit.trailer;
  const separator = body.endsWith('\n') ? '\n' : '\n\n';
  return `${body}${separator}${appended.map((block) => block.rendered).join('\n\n')}\n${unit.trailer}`;
}

/** `[[vkb:<kind> <headword> · <part> · <part>]]`; a block with nothing to head has no headword. */
function fenceLine(kind: string, headword: string, parts: readonly string[]): string {
  const named = headword ? `${kind} ${headword}` : kind;
  return `[[vkb:${[named, ...parts.filter((part) => part.length > 0)].join(FENCE_SEPARATOR)}]]`;
}

function fencedBlock(kind: string, headword: string, fenceParts: readonly string[], bodyLines: readonly string[]): RenderedBlock {
  const body = bodyLines.filter((line) => line.length > 0).join('\n');
  return {
    anchor:   '',
    rendered: `${fenceLine(kind, headword, fenceParts)}\n${body}\n[[/vkb:${kind}]]`,
    body,
    indexed:  body.length > 0,
  };
}

/** A marker that carries no body and is therefore never a chunk. */
function markerBlock(kind: string, headword: string, fenceParts: readonly string[]): RenderedBlock {
  return {
    anchor: '', rendered: fenceLine(kind, headword, fenceParts), body: '', indexed: false,
  };
}

function commentBlock(comment: ExtractionComment): RenderedBlock {
  const anchoredText = (comment.anchoredText ?? '').replace(/\s+/g, ' ').trim();
  const quoted = anchoredText.length > ANCHORED_TEXT_FENCE_CHARACTERS
    ? `${anchoredText.slice(0, ANCHORED_TEXT_FENCE_CHARACTERS).trimEnd()}…`
    : anchoredText;
  return fencedBlock('comment', '', [
    comment.author,
    comment.date,
    comment.cell ? `cell ${comment.cell}` : '',
    quoted ? `on "${quoted}"` : '',
  ], [
    comment.text,
    // Replies are indented, not fenced again, so a thread stays one chunk.
    ...(comment.replies ?? []).map((reply) => `  ${[reply.author, reply.date].filter(Boolean).join(FENCE_SEPARATOR)}: ${reply.text}`),
  ]);
}

/**
 * A deck's chart: categories, then one line per series. No fixed English word goes on a body line,
 * since body lines are indexed; labels go on the fence.
 */
function chartBlock(chart: ExtractionChart, chartCount: number): RenderedBlock {
  const bodyLines: string[] = [];
  let statesCategories = false;
  for (const plot of chart.plots) {
    const categories = plot.categories.map((category) => category ?? '').join(' | ');
    if (categories.trim()) {
      bodyLines.push(categories);
      statesCategories = true;
    }
    for (const series of plot.series) {
      const values = series.values.map((value) => (value === null ? '' : String(value))).join(' | ');
      bodyLines.push(series.name ? `${series.name}: ${values}` : values);
    }
  }
  return fencedBlock('chart', `${chart.index} of ${chartCount}`, [
    chart.chartType ?? '',
    chart.title ? `"${chart.title}"` : '',
    // The only way to tell a row of category names from a row of numbers.
    statesCategories ? 'categories first' : '',
  ], bodyLines);
}

function spreadsheetChartBlock(chart: SpreadsheetChart): RenderedBlock {
  return fencedBlock('chart', `${chart.index}`, [
    chart.title ? `"${chart.title}"` : '',
  ], chart.references.map((reference) => {
    const sheet = reference.sheet ? ` (${reference.sheet})` : '';
    return reference.role ? `${reference.role}: ${reference.ref}${sheet}` : `${reference.ref}${sheet}`;
  }));
}

function deletionBlock(deletion: TrackedRevision): RenderedBlock {
  return fencedBlock('deleted', '', [deletion.author, deletion.date], [deletion.text]);
}

/** The document's links, capped across the whole document; the notice states how many were left out. */
function linkBlocksOf(
  sidecar: ExtractionSidecar | null,
  unitIndexOfAnchor: (anchor: string | null) => number,
): { unitIndex: number; block: RenderedBlock }[] {
  const targets = sidecar?.links?.targets ?? [];
  if (targets.length === 0) return [];
  const linesPerUnit = new Map<number, string[]>();
  let spentBytes = 0;
  let omittedCount = 0;
  let noticeUnitIndex: number | null = null;
  let firstUnitWithALink: number | null = null;
  for (const target of targets) {
    const unitIndex = unitIndexOfAnchor(target.anchor);
    if (firstUnitWithALink === null) firstUnitWithALink = unitIndex;
    const line = linkLineOf(target);
    // The newline counts toward the cap.
    const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
    if (spentBytes + lineBytes > LINK_BLOCK_LIMIT_BYTES) {
      omittedCount++;
      continue;
    }
    spentBytes += lineBytes;
    const lines = linesPerUnit.get(unitIndex) ?? [];
    lines.push(line);
    linesPerUnit.set(unitIndex, lines);
    noticeUnitIndex = unitIndex;
  }
  const blocks = [...linesPerUnit.entries()].map(([unitIndex, lines]) => ({ unitIndex, block: fencedBlock('links', '', [], lines) }));
  if (omittedCount) {
    blocks.push({
      unitIndex: noticeUnitIndex ?? firstUnitWithALink ?? 0,
      block:     markerBlock('links', '', [`${omittedCount} omitted`]),
    });
  }
  return blocks;
}

/** The words clicked on, then the URL; a link without text is the URL alone. */
function linkLineOf(target: ExtractionLink): string {
  const repeated = target.repeatedOnPages ? ` (on ${target.repeatedOnPages} pages)` : '';
  return `${target.text ? `${target.text} → ` : ''}${target.url}${repeated}`;
}

/** The PDF's bookmarks, indented by level, each ending in its page number. */
function outlineBlocksOf(sidecar: ExtractionSidecar | null): RenderedBlock[] {
  const items = sidecar?.outline?.items ?? [];
  if (items.length === 0) return [];
  const omitted = sidecar?.outline?.omitted ?? 0;
  return [fencedBlock('outline', '', omitted ? [`${omitted} omitted`] : [], items.map(
    (item) => `${'  '.repeat(Math.max(0, item.level))}${item.title} — ${item.page}`,
  ))];
}

/** A Word document's headers and footers, deduplicated, at the top: Word states them per section. */
function headerAndFooterBlocksOf(sidecar: ExtractionSidecar | null): RenderedBlock[] {
  const blocks: RenderedBlock[] = [];
  for (const [kind, lines] of [['header', sidecar?.headers ?? []], ['footer', sidecar?.footers ?? []]] as const) {
    const unique = [...new Set(lines.map((line) => line.trim()).filter(Boolean))];
    if (unique.length) blocks.push(fencedBlock(kind, '', [], unique));
  }
  return blocks;
}

function pictureBlocksOf(
  records: readonly PlacedPictureRecord[],
  units: readonly DocumentUnit[],
  descriptions: ReadonlyMap<string, StoredPictureDescription>,
): { unitIndex: number; block: RenderedBlock }[] {
  const unitIndexOf = (anchor: string | null): number => {
    const found = units.findIndex((unit) => unit.anchor === anchor);
    return found === -1 ? 0 : found;
  };
  const recordsPerUnit = new Map<number, PlacedPictureRecord[]>();
  for (const record of records) {
    const unitIndex = unitIndexOf(record.anchor);
    const existing = recordsPerUnit.get(unitIndex) ?? [];
    existing.push(record);
    recordsPerUnit.set(unitIndex, existing);
  }

  const placed: { unitIndex: number; block: RenderedBlock }[] = [];
  for (const [unitIndex, unitRecords] of recordsPerUnit) {
    const unitWord = unitWordOf(units[unitIndex]?.anchor ?? null);
    unitRecords.forEach((record, positionOnUnit) => {
      const block = pictureBlock(record, descriptions.get(record.key) ?? null, positionOnUnit + 1, unitRecords.length, unitWord);
      placed.push({ unitIndex, block: record.paragraph === null ? block : { ...block, afterParagraph: record.paragraph } });
    });
  }
  return placed;
}

function unitWordOf(anchor: string | null): string {
  if (!anchor) return 'document';
  return anchor.split(' ')[0] || 'document';
}

/** A describer calling the picture furniture overrules the rules. */
const ORNAMENT_DESCRIPTION_KINDS = new Set(['logo', 'decoration']);

const ORNAMENT_MARKER = 'recurring ornament, not described';

/** A newer vkb's description: marked as described, but never quoted, since it was not validated. */
const NEWER_SCHEMA_MARKER = 'described by a newer vkb, schema version';

function pictureBlock(
  record: PlacedPictureRecord,
  description: StoredPictureDescription | null,
  positionOnUnit: number,
  recordsOnUnit: number,
  unitWord: string,
): RenderedBlock {
  const label = pictureLabelOf(record.key);
  if (description !== null && !isReadableDescription(description)) {
    return markerBlock('picture', label, [`${NEWER_SCHEMA_MARKER} ${description.schemaVersion}`]);
  }
  // A described key is spliced wherever it appears; the ornament marker is for undescribed furniture.
  if (description === null) {
    if (record.furniture) return markerBlock('picture', label, [ORNAMENT_MARKER]);
    return markerBlock('picture', label, [record.kind, `${positionOnUnit} of ${recordsOnUnit} on this ${unitWord}`, 'not yet described']);
  }
  if (ORNAMENT_DESCRIPTION_KINDS.has(description.kind)) return markerBlock('picture', label, [ORNAMENT_MARKER]);
  const verdict = description.verified === null ? 'unverified' : description.verified.sound ? 'verified' : 'unsound';
  const block = fencedBlock('picture', label, [
    description.kind,
    `${positionOnUnit} of ${recordsOnUnit} on this ${unitWord}`,
    `from ${description.describedFrom}`,
    verdict,
  ], [description.description, description.text]);
  return {
    ...block,
    image:   label,
    // Spliced so a reader sees what was rejected, never indexed.
    indexed: block.indexed && verdict !== 'unsound',
  };
}

/**
 * The stored file when its header matches the folder's current digests, else the join computed in
 * memory. Writes nothing. Null when the folder holds no `text.txt`.
 */
export async function fullTextOf(relativeDocumentPath: string, options: FullTextJoinOptions = {}): Promise<string | null> {
  const folder = containedExtractionFolderFor(relativeDocumentPath);
  if (folder === null) return null;
  return fullTextOfFolder(folder, options);
}

/** The same, against a folder the caller already holds. */
export async function fullTextOfFolder(extractionFolder: string, options: FullTextJoinOptions = {}): Promise<string | null> {
  const inputs = await readJoinInputs(extractionFolder, options);
  if (inputs === null) return null;
  if (options.withoutDescriptions === true) return renderJoin(inputs).text;

  // Compare the header before rendering: the stored file wins when current, so a citation quotes
  // the bytes an agent was handed.
  const stored = await Bun.file(join(extractionFolder, FULL_TEXT_BASENAME)).text().catch(() => null);
  if (stored !== null && firstLineOf(stored) === headerLineFor(inputs.text, inputs.descriptions, inputs.options)) return stored;
  return renderJoin(inputs).text;
}

/** Exported for `FullText.spec.ts` only: proves a current stored join is not re-rendered. */
export const fullTextRenderCounter = { renders: 0 };

/**
 * The join as a structure, always computed and never parsed back from disk: the file holds only the
 * writer's view and no unit offsets.
 */
export async function fullTextStructureOf(relativeDocumentPath: string, options: FullTextJoinOptions = {}): Promise<JoinedFullText | null> {
  const folder = containedExtractionFolderFor(relativeDocumentPath);
  if (folder === null) return null;
  return joinFolder(folder, options);
}

function firstLineOf(text: string): string {
  const lineEnd = text.indexOf('\n');
  return lineEnd === -1 ? text : text.slice(0, lineEnd);
}

interface JoinInputs {
  text:         string;
  sidecar:      ExtractionSidecar | null;
  descriptions: ReadonlyMap<string, StoredPictureDescription>;
  /** With `sidecarBytes` filled in. */
  options:      FullTextJoinOptions;
}

async function readJoinInputs(extractionFolder: string, options: FullTextJoinOptions): Promise<JoinInputs | null> {
  const text = await Bun.file(join(extractionFolder, EXTRACTION_TEXT_BASENAME)).text().catch(() => null);
  if (text === null) return null;
  const sidecarBytes = (await Bun.file(join(extractionFolder, EXTRACTION_SIDECAR_BASENAME)).text().catch(() => null)) ?? '';
  const sidecar = parseSidecar(sidecarBytes);
  const descriptions = options.withoutDescriptions === true
    ? new Map<string, StoredPictureDescription>()
    : await descriptionsOf(sidecar, extractionFolder);
  return {
    text, sidecar, descriptions, options: { ...options, sidecarBytes },
  };
}

function renderJoin(inputs: JoinInputs): JoinedFullText {
  fullTextRenderCounter.renders++;
  return joinFullText(inputs.text, inputs.sidecar, inputs.descriptions, inputs.options);
}

async function joinFolder(extractionFolder: string, options: FullTextJoinOptions): Promise<JoinedFullText | null> {
  const inputs = await readJoinInputs(extractionFolder, options);
  return inputs === null ? null : renderJoin(inputs);
}

/** `readExtractionSidecar`'s rule, restated because that function reads the process-wide path. */
function parseSidecar(sidecarBytes: string): ExtractionSidecar | null {
  if (!sidecarBytes) return null;
  try {
    const parsed = JSON.parse(sidecarBytes) as ExtractionSidecar;
    return parsed && Array.isArray(parsed.units) ? parsed : null;
  } catch {
    return null;
  }
}

export interface FullTextWriteResult {
  documentPath:    string;
  /** False when the file on disk already said exactly this. */
  written:         boolean;
  /** Absolute paths deleted from `pictures/`. */
  pruned:          string[];
  labelCollisions: readonly PictureLabelCollision[];
}

/**
 * Write one document's join and prune `pictures/` of keys the sidecar no longer names. Only commands
 * already rewriting the corpus call this (pinned in `lib/pipeline/StageCallers.spec.ts`).
 */
export async function writeFullText(relativeDocumentPath: string): Promise<FullTextWriteResult | null> {
  const folder = containedExtractionFolderFor(relativeDocumentPath);
  if (folder === null) return null;
  const joined = await joinFolder(folder, {});
  if (joined === null) return null;

  const target = join(folder, FULL_TEXT_BASENAME);
  const stored = await Bun.file(target).text().catch(() => null);
  const written = stored !== joined.text;
  if (written) await writeFileAtomically(target, joined.text);

  return {
    documentPath:    relativeDocumentPath,
    written,
    pruned:          await prunePicturesNotNamedBySidecar(folder),
    labelCollisions: joined.labelCollisions,
  };
}

/**
 * Every `<key>.json` and `<key>.png` whose key the sidecar no longer states. An omitted
 * `pictureRecords` array means unknown, never none: pruning then would delete every description,
 * which nothing can undo. So the prune runs only where some unit states the array.
 */
async function prunePicturesNotNamedBySidecar(extractionFolder: string): Promise<string[]> {
  const sidecarBytes = (await Bun.file(join(extractionFolder, EXTRACTION_SIDECAR_BASENAME)).text().catch(() => null)) ?? '';
  const sidecar = parseSidecar(sidecarBytes);
  if (sidecar === null) return [];
  if (!sidecar.units.some((unit) => Array.isArray(unit.pictureRecords))) return [];
  const keysStated = new Set(pictureRecordsOf(sidecar).map((record) => record.key));
  const picturesDirectory = picturesDirectoryOf(extractionFolder);
  let entries: string[];
  try {
    entries = await readdir(picturesDirectory);
  } catch {
    return [];
  }
  const pruned: string[] = [];
  for (const entry of entries.sort()) {
    const key = entry.replace(/\.(json|png)$/, '');
    if (key === entry || !isPictureKey(key) || keysStated.has(key)) continue;
    const path = join(picturesDirectory, entry);
    try {
      await unlink(path);
      pruned.push(path);
    } catch {
      // Already removed by somebody else.
    }
  }
  return pruned;
}

export async function writeFullTextForEveryDocument(): Promise<FullTextWriteResult[]> {
  const results: FullTextWriteResult[] = [];
  for (const { relativeDocumentPath } of walkExtractionFolders()) {
    const result = await writeFullText(relativeDocumentPath);
    if (result) results.push(result);
  }
  return results;
}

/** A binding, not a definition: the pattern lives in `FenceLineUtil` to avoid an import cycle. */
export const FENCE_LINE_PATTERN = FenceLineUtil.LINE_PATTERN;
