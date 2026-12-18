/**
 * `vkb card packet "<card path>"` — everything an agent needs to write one card, in a single read,
 * because an agent's cost is its turn count times its context. Plain text; nothing in it is a decision.
 */
import { existsSync }                                         from 'fs';
import { readFile }                                           from 'fs/promises';
import { join, relative }                                     from 'path';
import { diffExtraction, type RenumberedAnchor }              from '../../lib/content/extraction/Diff';
import { extractionAbsolutePathFor, fullTextAbsolutePathFor } from '../../lib/content/extraction/ExtractionFiles';
import {
  layoutRiskAnchorsOf,
  readExtractionSidecar,
  type ExtractionLink,
  type ExtractionSidecar,
  type LayoutRiskAnchor,
  type SpreadsheetFill,
  type SpreadsheetRecord,
  type SpreadsheetSheet
} from '../../lib/content/extraction/ExtractionMeta';
import { fullTextOf, joinFullText }                             from '../../lib/content/extraction/FullText';
import { findManifestRecord, loadManifest }                     from '../../lib/corpus/Manifest';
import { loadCard }                                             from '../../lib/knowledge/card/CardIo';
import { CARD_STATUS_VALUES, isStubCard, type CardDocument }    from '../../lib/knowledge/card/CardSchema';
import { loadAcronyms, normalizeAcronymKey, type AcronymEntry } from '../../lib/knowledge/glossary/Acronyms';
import { scanForAcronymCandidates }                             from '../../lib/knowledge/glossary/Glossary';
import { CORPUS_CONFIG, KB, WORK_ROOT }                         from '../../lib/platform/Paths';
import { toPosixPath }                                          from '../../lib/platform/Platform';
import { MANAGED_REGION_END, MANAGED_REGION_START }             from '../../lib/tooling/Update';

/**
 * The most one part may weigh in UTF-8 bytes: Claude Code spills a tool result over 30 KB to a file.
 * The limit is per tool result, so the parts line insists on one tool call per part (never `&&`).
 */
const LARGEST_PART_BYTES = 28_000;

const utf8Bytes = (text: string): number => Buffer.byteLength(text, 'utf8');
const isHighSurrogate = (codeUnit: number): boolean => codeUnit >= 0xd800 && codeUnit <= 0xdbff;

/** Cut `text` into slices of at most `firstBudget` and then `restBudget` bytes, on line boundaries. */
function sliceOnLines(text: string, firstBudget: number, restBudget: number): string[] {
  const slices: string[] = [];
  let remaining = text;
  let budget = firstBudget;
  while (remaining.length) {
    if (utf8Bytes(remaining) <= budget) {
      slices.push(remaining);
      break;
    }
    // Clamp by proportion, back off a code unit at a time, never end on a high surrogate, then back
    // to the last newline — a single line longer than the budget is cut hard.
    let cut = Math.min(remaining.length, budget);
    let bytes = utf8Bytes(remaining.slice(0, cut));
    while (bytes > budget) {
      cut = Math.max(1, Math.min(cut - 1, Math.floor((cut * budget) / bytes)));
      bytes = utf8Bytes(remaining.slice(0, cut));
    }
    if (cut > 1 && isHighSurrogate(remaining.charCodeAt(cut - 1))) cut -= 1;
    const lastNewline = remaining.lastIndexOf('\n', cut - 1);
    if (lastNewline > budget / 4) cut = lastNewline + 1;
    // An empty slice would loop forever.
    if (cut <= 0) cut = isHighSurrogate(remaining.charCodeAt(0)) ? 2 : 1;
    slices.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut);
    budget = restBudget;
  }
  return slices;
}

/** How many `high` anchors get their own line with a page path. */
const HIGH_ANCHORS_LISTED = 25;

/** A book yields hundreds of candidates, and the tail is noise. */
const GLOSSARY_CANDIDATES_SHOWN = 30;

const TABLE_ROWS_SHOWN = 40;

/** Enough of a cell to settle which value sits in which column. */
const TABLE_CELL_CHARACTERS = 120;

/** The fields a reader writes, in print order; everything else is derived. */
const AUTHORED_FIELDS = [
  'title',
  'language',
  'date',
  'status',
  'confidential',
  'purpose',
  'keyPoints',
  'quality',
] as const;

type CardState = 'stub' | 'adopted' | 'stale' | 'current';

interface PacketDocumentFacts {
  relativeDocumentPath: string;
  manifestVersion:      number | null;
  cardState:            CardState;
  /** True for a stale card, and for a stub scaffolded before a re-sync. */
  behindDocument:       boolean;
  extractionPath:       string;
  fullTextPath:         string;
  /** `text.txt` with sidecar text and picture descriptions spliced in; null with no extraction. */
  joinedText:           string | null;
  /** The join without picture descriptions, comments or tracked deletions; null exactly when `joinedText` is. */
  glossaryText:         string | null;
  sidecar:              ExtractionSidecar | null;
}

function renderedPagePathFor(sidecar: ExtractionSidecar | null, anchor: string | null): string | null {
  const render = sidecar?.render;
  if (!render || render.status !== 'rendered' || !render.directory || !anchor) return null;
  // A v10 sidecar's `renderedPage` null means a hidden slide; older sidecars leave the anchor number as a guess.
  const unit = sidecar?.units.find((candidate) => candidate.anchor === anchor);
  if (unit && unit.renderedPage !== undefined) {
    return unit.renderedPage === null ? null : join(KB, ...toPosixPath(render.directory).split('/'), `page-${unit.renderedPage}.png`);
  }
  const numberMatch = anchor.match(/^(?:slide|page)\s+(\d+)$/i);
  if (!numberMatch) return null;
  return join(KB, ...toPosixPath(render.directory).split('/'), `page-${numberMatch[1]}.png`);
}

/** Hidden slides: extracted and citable, but with no page image to check a layout claim on. */
function describeHiddenSlides(sidecar: ExtractionSidecar | null): string[] {
  const hidden = (sidecar?.units ?? []).filter((unit) => unit.hidden).map((unit) => unit.anchor ?? '(unanchored)');
  if (!hidden.length) return [];
  return [
    `HIDDEN slides (${hidden.length}): ${hidden.join(', ')} — extracted and citable, but NO page shows them: a layout-dependent claim about one is`,
    '  unverifiable, never confirmable from the text. The page paths above already skip them; never count PNGs to find a slide.',
  ];
}

function cardStateOf(card: CardDocument, manifestVersion: number | null): CardState {
  if (isStubCard(card)) return 'stub';
  if (card.sourceVersion === 'adopted') return 'adopted';
  if (card.sourceVersion !== null && manifestVersion !== null && card.sourceVersion < manifestVersion) return 'stale';
  return 'current';
}

function authoredFieldsOf(card: CardDocument): Record<string, unknown> {
  const authored: Record<string, unknown> = {};
  for (const field of AUTHORED_FIELDS) {
    if (field === 'confidential') {
      authored[field] = { text: card.confidential.text, value: card.confidential.value };
      continue;
    }
    authored[field] = card[field];
  }
  return authored;
}

function describeCardState(state: CardState, card: CardDocument, manifestVersion: number | null): string {
  switch (state) {
    case 'stub': {
      const scaffoldIsBehind = typeof card.sourceVersion === 'number' && manifestVersion !== null && card.sourceVersion < manifestVersion;
      const behindNote = scaffoldIsBehind ? `, and the scaffold (v${String(card.sourceVersion)}) predates the document (v${String(manifestVersion)}): --restamp on your fill` : '';
      return `stub — purpose and keyPoints are empty; this is a first write${behindNote}`;
    }
    case 'adopted': return 'adopted — the prose describes the document at its previous path and has not been re-read';
    case 'stale':   return `stale — written against v${String(card.sourceVersion)}, the document is at v${String(manifestVersion)}`;
    case 'current': return `current — written against v${String(card.sourceVersion)}`;
  }
}

/**
 * The field contract — a constant a generated batch states once, so nothing per card may be
 * interpolated into it. The keyPoints line asks for search coverage, since a card is a search signal.
 */
const FIELD_CONTRACT = [
  'Field contract (what `vkb card fill` accepts; every field is optional, an omitted one is left as it is):',
  '  The card is a SEARCH SIGNAL: `vkb search` ranks documents by it, and no agent ever reads it as a source.',
  `  Write its prose in the corpus content language (${CORPUS_CONFIG.content_language}).`,
  '  title, purpose, keyPoints: string — keyPoints is Markdown in ONE string, not an array. It names EVERY important topic of the',
  '        document, each with its slide/page anchor, in the words a deliverable would search for; the people and decisions',
  '        that matter go there too.',
  '  language: a language tag — "nl", "en", or any other the document is written in ("de", "en-GB") — or "" (empty = the card',
  '        says nothing; the corpus language applies)',
  '  date: {"text": "<as a reader sees it>"} — or a bare string, "2026-05", stored as {"text": "2026-05"}; nothing parses it,',
  '        so write the date the way the document writes it, at the coarsest precision that is true.',
  '        The date the DOCUMENT gives itself, never the file\'s created/modified metadata; empty when it gives none.',
  '        A bare string the stored date already states changes nothing (the sentence a reader wrote stays), so a date the',
  '        card above already carries need not be re-sent; anything else REPLACES the field, so send it as it should read.',
  '        {"text": …} always replaces — that is how a date the stored sentence already states is narrowed or rewritten.',
  `  status: {"text": "<as a reader sees it>", "value": ${CARD_STATUS_VALUES.map((value) => `"${value}"`).join(' | ')}} — or a bare string, "current";`,
  '        a bare string naming the value the card already holds changes nothing (the stored text stays).',
  '  confidential: {"text": "…", "value": true | false} — the prefill is a guess from the filename; correct it from the content',
  '  quality: {"estimate": <0..1>, "basis": "<why, in one or two sentences>"} | null — YOUR estimate of this DOCUMENT as evidence:'
    + ' ~0.9 final, dated, self-consistent; ~0.5 a working document whose claims it does not support; ~0.2 a draft or a fragment.'
    + '\n        Never the extraction\'s fidelity and never the topic\'s importance. Nothing reads it yet. `null` withdraws one; omitting the field keeps it.',
  '  Derived, ignored if sent: sources, sourceVersion, confidential.markers.',
  '  That is the whole card: there is no field here for entities or relations, and no other field a fill accepts.',
].join('\n');

function describeLayoutRisk(sidecar: ExtractionSidecar | null, layoutRiskAnchors: LayoutRiskAnchor[]): string[] {
  const lines: string[] = [];
  const render = sidecar?.render;
  if (!render || render.status !== 'rendered' || !render.directory) {
    lines.push(
      `Rendered pages: none — ${render?.reason ?? (render ? `render.status is "${render.status}"` : 'no sidecar')}.` +
        (render?.status === 'failed' ? ' `vkb render "<relpath>"` is the fallback here.' : ''),
    );
  } else {
    const renderDirectory = join(KB, ...toPosixPath(render.directory).split('/'));
    lines.push(`Rendered pages: ${render.pageCount} under ${renderDirectory}/page-<N>.png`);
    if (sidecar && sidecar.anchors.unit === 'slide' && sidecar.anchors.count !== render.pageCount && !sidecar.units.some((unit) => unit.renderedPage !== undefined)) {
      lines.push(
        `  ⚠ ${sidecar.anchors.count} ${sidecar.anchors.unit ?? 'unit'}s in the document but ${render.pageCount} pages rendered: hidden slides are not exported,` +
          '\n    so page-N.png is NOT always slide N. Confirm a page is the slide you think it is from its own content before citing it.',
      );
    }
  }
  if (!layoutRiskAnchors.length) {
    lines.push('Layout-risk flags: none. The flags see picture shapes and raster images, so a chart drawn as vector art (a Power BI');
    lines.push('  or Tableau export) carries no flag — open the page for any value↔item pairing you want to write.');
    return lines;
  }
  const flaggedCount = layoutRiskAnchors.length;
  const unflaggedCount = (sidecar?.units.length ?? 0) - flaggedCount;
  lines.push(`Layout-risk flags on ${flaggedCount} anchor(s) — open the \`high\` pages before writing a claim that rests on them:`);
  // Only `high` anchors get their own line (up to a cap); a long report flags most pages `medium`.
  const highAnchors = layoutRiskAnchors.filter((layoutRiskAnchor) => layoutRiskAnchor.priority === 'high');
  for (const layoutRiskAnchor of highAnchors.slice(0, HIGH_ANCHORS_LISTED)) {
    const pagePath = renderedPagePathFor(sidecar, layoutRiskAnchor.anchor);
    const coverage = layoutRiskAnchor.pictureCoverage === null ? '' : `, picture coverage ${Math.round(layoutRiskAnchor.pictureCoverage * 100)}%`;
    const furniture = layoutRiskAnchor.templatePictures ? `, ${layoutRiskAnchor.templatePictures} template picture(s)` : '';
    lines.push(
      `  high    ${(layoutRiskAnchor.anchor ?? '(unanchored)').padEnd(10)}  ${layoutRiskAnchor.flags.join(', ')}${coverage}${furniture}` +
        (pagePath ? `\n          → ${pagePath}` : ''),
    );
  }
  if (highAnchors.length > HIGH_ANCHORS_LISTED) {
    const rest = highAnchors.slice(HIGH_ANCHORS_LISTED).map((layoutRiskAnchor) => layoutRiskAnchor.anchor ?? '(unanchored)').join(', ');
    lines.push(`  high    … ${highAnchors.length - HIGH_ANCHORS_LISTED} more, same page directory: ${rest}`);
  }
  for (const priority of ['medium', 'low'] as const) {
    const anchorsAtPriority = layoutRiskAnchors.filter((layoutRiskAnchor) => layoutRiskAnchor.priority === priority);
    if (!anchorsAtPriority.length) continue;
    const described = anchorsAtPriority.map((layoutRiskAnchor) => `${layoutRiskAnchor.anchor ?? '(unanchored)'} (${layoutRiskAnchor.flags.join('+')})`);
    lines.push(`  ${priority.padEnd(6)}  ${anchorsAtPriority.length} anchor(s): ${described.join(', ')}`);
  }
  if (unflaggedCount > 0) lines.push(`  (${unflaggedCount} anchor(s) carry no flag; \`none\` is not a clearance — see the note on vector charts above)`);
  lines.push(...describeHiddenSlides(sidecar));
  return lines;
}

function describeTables(sidecar: ExtractionSidecar | null): string[] {
  if (!sidecar) return [];
  if (sidecar.tables === undefined) {
    // No `tables` key means nothing was examined, which `[]` would contradict.
    return sidecar.extension === '.pdf'
      ? ['Tables: NOT EXAMINED — this PDF carries no readable tag tree, so any table on it exists only in the rendered pages.']
      : [];
  }
  if (!sidecar.tables.length) return [];
  const lines = [
    `Tables with their cells still in a grid (${sidecar.tables.length}) — settle a value↔column or person↔role question here, never from the flat text:`,
  ];
  if (sidecar.extension === '.pdf') {
    lines.push('  (from the PDF\'s own tag tree: a table names no page — cite the document — and a cell may glue words where a line wrapped, so quote');
    lines.push('  from the text and use the cells for the pairing only)');
  }
  if (sidecar.tablesOmitted) lines.push(`  (${sidecar.tablesOmitted} more table(s) omitted by the extractor's cap)`);
  for (const table of sidecar.tables) {
    const truncationNote = table.truncated ? ' (truncated by the extractor)' : '';
    const placement = table.anchor ? ` on ${table.anchor}` : '';
    lines.push(`  — table ${table.index}${placement}: ${table.rowCount}×${table.columnCount}${truncationNote}`);
    for (const row of table.rows.slice(0, TABLE_ROWS_SHOWN)) lines.push(`    | ${row.map((cell) => shortened(cell, TABLE_CELL_CHARACTERS)).join(' | ')} |`);
    if (table.rows.length > TABLE_ROWS_SHOWN) {
      const omittedRows = table.rows.length - TABLE_ROWS_SHOWN;
      lines.push(`    … ${omittedRows} more row(s): the flat text carries them below; the grid form is in the sidecar's tables[${table.index - 1}].rows`);
    }
  }
  return lines;
}

const MARKUP_ITEMS_SHOWN = 40;

/** Per sheet: marked cells listed in full, furniture summarised, rules listed. */
const MARKED_CELLS_SHOWN = 40;
const FURNITURE_FILLS_SHOWN = 6;
const CONDITIONAL_FORMATS_SHOWN = 10;

/** The hex where the workbook stated one, the reference where not. */
function colourOf(fill: SpreadsheetFill): string {
  if (fill.source === 'rgb') return fill.colour ?? 'rgb';
  if (fill.source === 'tinted-rgb') return `${fill.colour} tinted ${fill.tint}`;
  if (fill.source === 'theme') return `theme ${fill.theme}${fill.tint ? ` tinted ${fill.tint}` : ''} (UNRESOLVED — no hex)`;
  if (fill.source === 'indexed') return `indexed ${fill.index} (UNRESOLVED — no hex)`;
  return `${fill.source} (UNRESOLVED — no hex)`;
}

/**
 * A sheet's colour: marked cells, fills read as furniture (summarised, since a status colour across
 * a record lands there), and rules. A workbook is never rendered, so this is colour's only record.
 */
function describeSheetColour(sheet: SpreadsheetSheet, lines: string[]): void {
  const { fills } = sheet;
  if (fills) {
    const marks = fills.cells
      .slice(0, MARKED_CELLS_SHOWN)
      .map((cell) => `${cell.cell}=${colourOf(fills.palette[cell.fill] ?? { source: 'unstated' })}`);
    if (marks.length) {
      const unlisted = fills.cellsOmitted + Math.max(0, fills.cells.length - MARKED_CELLS_SHOWN);
      const more = unlisted ? ` … ${unlisted} more marked cell(s) in the sidecar` : '';
      lines.push(`    colour marks: ${marks.join(', ')}${more}`);
    }
    const furniture = fills.palette.filter((entry) => entry.role !== 'marking');
    if (furniture.length) {
      const described = furniture.slice(0, FURNITURE_FILLS_SHOWN).map((entry) => {
        const rows = entry.rowRanges?.length ? ` on rows ${JSON.stringify(entry.rowRanges)}` : '';
        return `${colourOf(entry)} ×${entry.cells}${rows}`;
      });
      const more = furniture.length > FURNITURE_FILLS_SHOWN ? `, … ${furniture.length - FURNITURE_FILLS_SHOWN} more` : '';
      lines.push(`    read as table furniture (header/banding/white, NOT marks): ${described.join('; ')}${more}`);
    }
    if (fills.unreadable) lines.push(`    ${fills.unreadable} cell style(s) whose fill could NOT be read — the palette is short by an unknown amount`);
  }
  for (const rule of (sheet.conditionalFormats ?? []).slice(0, CONDITIONAL_FORMATS_SHOWN)) {
    const test = [rule.operator, rule.formula, rule.text].filter(Boolean).join(' ');
    const paint = rule.fill ? colourOf(rule.fill) : 'a gradient computed per value';
    lines.push(`    rule on ${rule.range}: ${rule.rule}${test ? ` ${test}` : ''} → ${paint}`);
  }
  const rulesUnlisted = (sheet.conditionalFormatsOmitted ?? 0)
    + Math.max(0, (sheet.conditionalFormats?.length ?? 0) - CONDITIONAL_FORMATS_SHOWN);
  if (rulesUnlisted) lines.push(`    … ${rulesUnlisted} more rule(s) in the sidecar`);
  if (sheet.conditionalFormatsUnreadable) {
    lines.push(`    ${sheet.conditionalFormatsUnreadable} rule(s) paint cells by a definition that could NOT be read`);
  }
}

/**
 * The charts a workbook draws and their ranges, each with its sheet's hidden state on the same line.
 * Ranges only: the values are in the extraction.
 */
function describeWorkbookCharts(spreadsheet: SpreadsheetRecord, lines: string[]): void {
  const charts = spreadsheet.charts ?? [];
  if (!charts.length && !spreadsheet.chartsUnreadable) return;
  const stateOfSheet = new Map(spreadsheet.sheets.map((sheet) => [sheet.name, sheet.state]));
  if (charts.length) {
    lines.push(`  Charts drawn on these sheets (${charts.length}) — the RANGES each plots, never its values (the cells are in the text above);`);
    lines.push('  a chart on a visible sheet may plot a HIDDEN one, and then neither signal means what it does alone:');
    for (const chart of charts.slice(0, MARKUP_ITEMS_SHOWN)) {
      const placement = chart.anchor ?? 'no sheet of its own in the text (a chartsheet holds nothing but the chart)';
      const chartTitle = chart.title ? ` "${shortened(chart.title, 80)}"` : ' (untitled)';
      lines.push(`  — chart ${chart.index} on ${placement}:${chartTitle}`);
      for (const reference of chart.references) {
        const state = reference.sheet === null ? '' : stateOfSheet.get(reference.sheet) ?? 'NOT A SHEET OF THIS WORKBOOK';
        const marked = state && state !== 'visible' ? ` — ${state.toUpperCase()}` : '';
        lines.push(`    ${reference.role ?? 'role unknown'}: ${reference.ref}${marked}`);
      }
      if (chart.truncated) lines.push(`    … ${chart.referenceCount - chart.references.length} more range(s) in the sidecar`);
    }
    if (spreadsheet.chartsOmitted) lines.push(`  … ${spreadsheet.chartsOmitted} more chart(s) in the sidecar`);
  }
  if (spreadsheet.chartsUnreadable) {
    lines.push(`  ${spreadsheet.chartsUnreadable} chart part(s) could NOT be read, so this list is incomplete — a workbook is never rendered, so nothing else records them.`);
  }
}

/**
 * A Word document's markup, comments, link targets and outline. Comments reach no rendered page, so
 * they are printed in full up to the cap.
 */
function describeWordMarkup(sidecar: ExtractionSidecar, lines: string[]): void {
  const {
    emphasis, comments, links, headings, outline, charts, diagrams, spreadsheet
  } = sidecar;
  if (emphasis && (emphasis.spans.length || emphasis.omitted)) {
    const { summary } = emphasis;
    const colours = Object.entries(summary.colour).map(([colour, count]) => `${colour}×${count}`).join(', ');
    const highlights = Object.entries(summary.highlight).map(([colour, count]) => `${colour}×${count}`).join(', ');
    lines.push(
      'Emphasis (what the document MARKS UP — the mark is usually the meaning: which speaker, which line is Done, which option was dropped): ' +
        `highlight ${highlights || '—'}; colour ${colours || '—'}; underline ${summary.underline}; strikethrough ${summary.strikethrough}`,
    );
    for (const span of emphasis.spans.slice(0, MARKUP_ITEMS_SHOWN)) lines.push(`  ${span.kind}${span.detail ? ` ${span.detail}` : ''}: ${shortened(span.text, 200)}`);
    const unlisted = emphasis.omitted + Math.max(0, emphasis.spans.length - MARKUP_ITEMS_SHOWN);
    if (unlisted) lines.push(`  … ${unlisted} more span(s) in the sidecar`);
    lines.push('  A strikethrough span is text the document no longer asserts — treat it like a deletion, not like content.');
  }
  // The comments and links themselves are in the join (section 6); this says how to read them and
  // what the extractor refused or capped.
  if (comments?.length || sidecar.commentsUnreadable) {
    const unreadable = sidecar.commentsUnreadable
      ? ` — and ${sidecar.commentsUnreadable} comment part(s) could NOT be read, so the document itself is the only record of those`
      : '';
    lines.push(
      `Reviewer comments (${comments?.length ?? 0}) — \`[[vkb:comment …]]\` blocks below; ` +
        'content NO page read can recover; conversation ABOUT the document, never what it asserts: ' +
        `write one as somebody's remark, attributed to author and place${unreadable}`,
    );
    // A capped thread is named here or nowhere.
    for (const comment of comments ?? []) {
      if (!comment.repliesOmitted) continue;
      const quotedPassage = comment.anchoredText ? `"${shortened(comment.anchoredText, 100)}"` : '';
      const place = comment.cell ? `${comment.anchor ?? ''} cell ${comment.cell}`.trim() : comment.anchor ?? quotedPassage;
      const laterReplies = comment.repliesOmitted === 1 ? 'reply' : 'replies';
      lines.push(
        `  ${comment.author || 'unnamed'}'s thread${place ? ` on ${place}` : ''}: ${comment.repliesOmitted} later ${laterReplies} not recorded — ` +
          'the thread does not end where its block does',
      );
    }
    if (sidecar.commentsOmitted) lines.push(`  … ${sidecar.commentsOmitted} more the extractor did not record — the document itself is the only record of those`);
  }
  // A v8/v9 bare-array `links` reaches no join block, so this is the only place those are printed.
  const linksAreALegacyArray = Array.isArray(links);
  const linkTargets = linksAreALegacyArray ? (links as unknown as ExtractionLink[]) : links?.targets ?? [];
  const linksOmitted = linksAreALegacyArray ? 0 : links?.omitted ?? 0;
  if (linkTargets.length && !linksAreALegacyArray) {
    lines.push(
      `Hyperlink targets (${linkTargets.length}) — \`[[vkb:links]]\` blocks below; a bare label like "[1]" cites nothing without its URL, ` +
        'and a url is evidence of a pointer, never of the pointed-at content.',
    );
    if (linksOmitted) lines.push(`  … ${linksOmitted} more the extractor did not record`);
  } else if (linkTargets.length) {
    lines.push(`Hyperlink targets (${linkTargets.length}) — a bare label like "[1]" cites nothing without its URL;`);
    lines.push('  a url is evidence of a pointer, never of the pointed-at content:');
    for (const link of linkTargets.slice(0, MARKUP_ITEMS_SHOWN)) {
      const repeated = link.repeatedOnPages ? ` (named from ${link.repeatedOnPages} pages)` : '';
      lines.push(`  ${link.anchor ? `${link.anchor}: ` : ''}${shortened(link.text, 80)} → ${link.url}${repeated}`);
    }
    const linksUnlisted = Math.max(0, linkTargets.length - MARKUP_ITEMS_SHOWN);
    if (linksUnlisted) lines.push(`  … ${linksUnlisted} more in the sidecar`);
  }
  if (outline?.items.length) {
    lines.push(`Outline (${outline.items.length} bookmarks) — the author's own map of a long document; navigation, not content — use it to pick the pages worth reading:`);
    for (const item of outline.items.slice(0, MARKUP_ITEMS_SHOWN)) lines.push(`  ${'  '.repeat(Math.max(0, item.level))}${item.title}  (page ${item.page})`);
    const outlineUnlisted = outline.omitted + Math.max(0, outline.items.length - MARKUP_ITEMS_SHOWN);
    if (outlineUnlisted) lines.push(`  … ${outlineUnlisted} more in the sidecar`);
  }
  if (charts?.length) {
    lines.push(`Chart values (${charts.length} chart(s)) — the NUMBERS a chart plots, quotable from here; which item a value belongs to is NOT here unless the`);
    lines.push('  chart caches its labels — an empty category list or a null series name means UNKNOWN, and pairing by position is the classic error:');
    for (const chart of charts.slice(0, MARKUP_ITEMS_SHOWN)) {
      const chartTitle = chart.title ? ` "${shortened(chart.title, 80)}"` : '';
      const combination = chart.plots.length > 1 ? ` — COMBINATION of ${chart.plots.length} plots, each with its own categories` : '';
      const placement = chart.anchor ? ` on ${chart.anchor}` : '';
      lines.push(`  — chart ${chart.index}${placement}: ${chart.chartType ?? 'unknown type'}${chartTitle}${combination}${chart.truncated ? ' (truncated)' : ''}`);
      for (const plot of chart.plots) {
        const categories = plot.categories.length ? plot.categories.map((category) => category ?? '?').join(' | ') : 'UNKNOWN (no cached labels)';
        lines.push(`    ${plot.chartType ?? 'plot'} · categories: ${shortened(categories, 200)}`);
        for (const series of plot.series) {
          const values = series.values.map((value) => (value === null ? '∅' : String(value))).join(', ');
          const capped = series.pointCount > series.values.length ? ` (… ${series.pointCount - series.values.length} more points)` : '';
          lines.push(`    series ${series.name ?? 'UNKNOWN'}: ${shortened(values, 200)}${capped}`);
        }
      }
    }
    if (sidecar.chartsOmitted) lines.push(`  … ${sidecar.chartsOmitted} more chart(s) in the sidecar`);
  }
  // SmartArt text is in the extraction; this adds the hierarchy, arrow labels, and unreadable frames
  // (which mean the extraction is short of that slide's words).
  if (diagrams?.length || sidecar.diagramsUnreadable) {
    if (diagrams?.length) {
      lines.push(
        `SmartArt structure (${diagrams.length} diagram(s)) — the node text is already in the extraction above; what is HERE is the ` +
          'hierarchy and the arrow labels, which the flat text loses. The shape (cycle, funnel, matrix, flat process) is NOT here:',
      );
      for (const diagram of diagrams.slice(0, MARKUP_ITEMS_SHOWN)) {
        const placement = diagram.anchor ? ` on ${diagram.anchor}` : '';
        const cut = diagram.truncated ? ' (truncated — more in the part than is listed)' : '';
        lines.push(`  — diagram ${diagram.index}${placement}: ${diagram.nodeCount} node(s), ${diagram.edgeCount} connection(s)${cut}`);
        for (const node of diagram.nodes) {
          // `null` depth: no path stated, so never rendered as a top-level peer.
          const place = node.depth === null ? '(unconnected) ' : '  '.repeat(node.depth);
          lines.push(`    ${place}${shortened(node.text.replace(/\n/g, ' / '), 160)}`);
        }
        for (const edge of diagram.edges) {
          if (!edge.label) continue;
          const parent = edge.from === null ? 'the diagram' : `node ${edge.from}`;
          lines.push(`    arrow ${parent} → node ${edge.to}: ${shortened(edge.label.replace(/\n/g, ' / '), 160)}`);
        }
      }
      const diagramsUnlisted = (sidecar.diagramsOmitted ?? 0) + Math.max(0, diagrams.length - MARKUP_ITEMS_SHOWN);
      if (diagramsUnlisted) lines.push(`  … ${diagramsUnlisted} more diagram(s) in the sidecar`);
    }
    if (sidecar.diagramsUnreadable) {
      lines.push(
        `  ⚠ ${sidecar.diagramsUnreadable} SmartArt graphic(s) could NOT be read, so their words are missing from the extracted text too — ` +
          'the rendered page is the only record of those.',
      );
    }
  }
  if (spreadsheet?.sheets.length) {
    lines.push('Workbook sheets — a spreadsheet is never rendered, so this is the only record of what it HIDES, how its numbers DISPLAY and what it says in COLOUR:');
    for (const sheet of spreadsheet.sheets) {
      const hiddenRows = sheet.hiddenRowCount ? `, ${sheet.hiddenRowCount} hidden row(s) ${JSON.stringify(sheet.hiddenRows ?? [])}` : '';
      const hiddenColumns = sheet.hiddenColumnCount ? `, ${sheet.hiddenColumnCount} hidden column(s) ${JSON.stringify(sheet.hiddenColumns ?? [])}` : '';
      lines.push(`  ${sheet.anchor}: ${sheet.state.toUpperCase()}${hiddenRows}${hiddenColumns}`);
      for (const columnFormat of sheet.columnFormats ?? []) {
        const partial = columnFormat.share < 1 ? ` for ${Math.round(columnFormat.share * 100)}% of its numbers` : '';
        lines.push(`    column ${columnFormat.column} displays as ${columnFormat.kind} (${columnFormat.format})${partial} — the text holds the RAW value`);
      }
      describeSheetColour(sheet, lines);
    }
    lines.push('  A hidden sheet, row or column still reaches the text under the same marker as a live one: never quote a hidden figure as current.');
    lines.push('  Read a percentage column as a per cent (0.0685 is 6.9%) and round a currency column the way its mask does.');
    lines.push('  A marked cell is often EMPTY — its colour is its whole content, and it reaches the text as a blank between two pipes.');
    lines.push('  A rule states which cells WOULD be painted; nothing here evaluated one, so never write that a cell is red because a rule covers it.');
    describeWorkbookCharts(spreadsheet, lines);
  }
  if (headings?.length) {
    lines.push(`Outline (${headings.length} headings) — an unpaginated document's nearest thing to a citable position: "onder het kopje <heading>":`);
    for (const heading of headings.slice(0, MARKUP_ITEMS_SHOWN)) lines.push(`  ${'  '.repeat(Math.max(0, heading.level - 1))}${heading.text}`);
    if (headings.length > MARKUP_ITEMS_SHOWN) lines.push(`  … ${headings.length - MARKUP_ITEMS_SHOWN} more in the sidecar`);
  }
}

function describeWordDocumentExtras(sidecar: ExtractionSidecar | null): string[] {
  if (!sidecar) return [];
  const lines: string[] = [];
  // The join prints headers, footers and deletions; this says how to read them.
  if (sidecar.headers?.length || sidecar.footers?.length) {
    lines.push('Headers and footers — once, at the top of the extraction below: outside the body text, and where a confidentiality classification usually lives.');
  }
  const { trackedChanges } = sidecar;
  if (trackedChanges && (trackedChanges.insertions.length || trackedChanges.deletions.length)) {
    lines.push(
      `Tracked changes — this document is a DRAFT UNDER REVISION by ${trackedChanges.authors.join(', ') || 'unnamed authors'}: ` +
        `${trackedChanges.insertions.length} insertion(s), ${trackedChanges.deletions.length} deletion(s). ` +
        'Write a proposal as a proposal ("<author> proposed on <date> that …"), never as something the document asserts.',
    );
    lines.push('  Each deletion is a `[[vkb:deleted …]]` block below, never body text — text the document proposes to STOP saying. Insertions');
    lines.push('  are in the body text under a `[proposed change — <author>, <date>]` marker; that marker is vkb\'s — never quote or cite it.');
  }
  describeWordMarkup(sidecar, lines);
  return lines;
}

const GLOSSARY_ROWS_SHOWN = 40;

/** Enough to reuse the wording. */
const GLOSSARY_MEANING_CHARACTERS = 160;

/**
 * The glossary rows whose term this document uses, matched on their own spellings, case-sensitively
 * as whole tokens; an all-lower-case spelling is a defined word, not an abbreviation, and is skipped.
 */
function glossaryEntriesUsedIn(extractionText: string, entries: AcronymEntry[]): AcronymEntry[] {
  // Single-word spellings via a token set (trailing punctuation stripped); spellings with spaces or
  // punctuation via a whole-word regex.
  const tokens = new Set<string>();
  for (const token of extractionText.match(/[\p{L}\p{N}][\p{L}\p{N}.&/-]*/gu) ?? []) {
    tokens.add(token);
    const stripped = token.replace(/[.&/-]+$/u, '');
    if (stripped) tokens.add(stripped);
    for (const piece of token.split(/[-/]/u)) if (piece) tokens.add(piece.replace(/[.&]+$/u, ''));
  }
  const appearsAsWholeWord = (spelling: string): boolean => {
    if (/^[\p{L}\p{N}]+$/u.test(spelling)) return tokens.has(spelling);
    const escaped = spelling.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(extractionText);
  };
  const seen = new Set<string>();
  const used: AcronymEntry[] = [];
  for (const entry of entries) {
    const spellings = entry.abbreviation.split(/\s+\/\s+/).map((spelling) => spelling.replace(/\(.*?\)/g, '').trim()).filter(Boolean);
    const isUsed = spellings.some((spelling) => spelling !== spelling.toLowerCase() && appearsAsWholeWord(spelling));
    if (!isUsed) continue;
    const key = `${normalizeAcronymKey(entry.abbreviation)}=${entry.meaning}`;
    if (seen.has(key)) continue;
    seen.add(key);
    used.push(entry);
  }
  return used;
}

function shortened(text: string, characters: number): string {
  // By code point: a lone surrogate would print as U+FFFD.
  const codePoints = Array.from(text.replace(/\s+/g, ' ').trim());
  return codePoints.length <= characters ? codePoints.join('') : `${codePoints.slice(0, characters - 1).join('')}…`;
}

function withoutLoneSurrogates(text: string): string {
  return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}

async function describeGlossary(relativeDocumentPath: string, extractionText: string | null): Promise<string[]> {
  const lines: string[] = [];
  if (extractionText === null) return ['(no extraction — nothing to scan)'];
  const entries = await loadAcronyms();
  const used = glossaryEntriesUsedIn(extractionText, entries);
  if (used.length) {
    lines.push(`Already in the glossary and used here (${used.length}) — nothing to add; reuse THIS wording where you explain the term:`);
    for (const entry of used.slice(0, GLOSSARY_ROWS_SHOWN)) lines.push(`  ${entry.abbreviation} = ${shortened(entry.meaning, GLOSSARY_MEANING_CHARACTERS)}`);
    if (used.length > GLOSSARY_ROWS_SHOWN) lines.push(`  … ${used.length - GLOSSARY_ROWS_SHOWN} more — \`vkb acronym\` answers any term the list cut`);
  } else lines.push('Already in the glossary and used here: none.');
  const { candidates } = await scanForAcronymCandidates([relativeDocumentPath], { skipMissing: true }).catch(() => ({ candidates: [] }));
  if (candidates.length) {
    lines.push(`Not in the glossary (${candidates.length}) — decide each from the document\'s own context; record it with`);
    lines.push('  `vkb glossary add "<term>" "<meaning>" --context "<where it is used>"` (add `--uncertain` when the document never spells it out):');
    for (const candidate of candidates.slice(0, GLOSSARY_CANDIDATES_SHOWN)) {
      lines.push(`  ${candidate.term}  (${candidate.occurrences}×)${candidate.meaningHint ? `  spelled out as: ${candidate.meaningHint}` : ''}  — "${candidate.snippet}"`);
    }
    if (candidates.length > GLOSSARY_CANDIDATES_SHOWN) {
      const rest = candidates.slice(GLOSSARY_CANDIDATES_SHOWN).map((candidate) => candidate.term).join(', ');
      lines.push(`  … ${candidates.length - GLOSSARY_CANDIDATES_SHOWN} more, by name only: ${rest}`);
    }
  } else lines.push('Not in the glossary: no candidates in this document.');
  return lines;
}

/** The diff and the renumbering it found; returned because `diffExtraction` re-chunks both extractions. */
async function describeDiff(
  relativeDocumentPath: string,
  cardState: CardState,
  behindDocument: boolean,
  cardSourceVersion: CardDocument['sourceVersion'],
): Promise<{ lines: string[]; renumberedAnchors: RenumberedAnchor[] }> {
  const withNoRenumbering = (lines: string[]) => ({ lines, renumberedAnchors: [] as RenumberedAnchor[] });
  if (cardState === 'current') return withNoRenumbering([]);
  if (cardState === 'stub') {
    // An unfilled scaffold behind the document: nothing to diff, but a fill still needs --restamp.
    return withNoRenumbering(behindDocument
      ? [
        'This card is a stub whose scaffold predates the current document version: write it from the extraction below as a',
        'first reading, and put --restamp on your fill.',
      ]
      : []);
  }
  if (cardState === 'adopted') {
    return withNoRenumbering([
      'This card was ADOPTED by `vkb card move`: there is no archived extraction at this path to diff against.',
      'Re-read the extraction below and revise purpose, keyPoints, date and status to match it; re-check every anchor you cite.',
      'Your fill must carry --restamp.',
    ]);
  }
  const diff = await diffExtraction(relativeDocumentPath).catch(() => null);
  if (!diff) {
    return withNoRenumbering(['This card is stale but no archived extraction exists to diff against — re-read the extraction below in full. Your fill must carry --restamp.']);
  }
  const renumberedNote = diff.renumberedAnchors.length ? `, ${diff.renumberedAnchors.length} renumbered` : '';
  const lines = [
    `v${diff.archivedVersion} → current: ${diff.anchors.length} anchor(s) differ, ` +
      `${diff.unchangedAnchors} unchanged${renumberedNote}.`,
  ];
  // Only one predecessor is archived, so for a card two or more versions back the diff is partial.
  const writtenAgainst = typeof cardSourceVersion === 'number' ? cardSourceVersion : null;
  if (writtenAgainst !== null && writtenAgainst < diff.archivedVersion) {
    lines.push(
      `  ⚠ PARTIAL — the card was written against v${writtenAgainst}, but the only archived extraction is v${diff.archivedVersion}: whatever`,
      `    changed between v${writtenAgainst} and v${diff.archivedVersion} is NOT in this diff. Re-read the WHOLE extraction below and revise purpose,`,
      '    keyPoints, date and status against all of it, not only against what is listed here; re-check every anchor you cite;',
      '    finish with `vkb card fill --restamp`.',
    );
  } else {
    lines.push('  Revise purpose, keyPoints, date and status against what moved; re-check every anchor you cite; finish with `vkb card fill --restamp`.');
  }
  if (diff.textIdentical) {
    lines.push('  The extracted text is IDENTICAL to the archived version: whatever changed is outside the text layer (properties, tracked');
    lines.push('  changes, headers/footers, layout). The card is still stale, correctly — open the rendered pages and the sidecar extras.');
  }
  if (diff.renumberedAnchors.length) {
    const renumberings = diff.renumberedAnchors.map((renumbered) => `${renumbered.previousAnchor} → ${renumbered.anchor}`).join(', ');
    lines.push(`  Renumbered only (re-check every anchor the card cites): ${renumberings}`);
  }
  for (const anchorDiff of diff.anchors) {
    lines.push(`  ${anchorDiff.kind.toUpperCase()} ${anchorDiff.anchor || '(unanchored)'}${anchorDiff.previousAnchor ? ` (was ${anchorDiff.previousAnchor})` : ''}`);
    for (const line of anchorDiff.removedLines) lines.push(`    - ${line}`);
    for (const line of anchorDiff.addedLines) lines.push(`    + ${line}`);
  }
  return { lines, renumberedAnchors: diff.renumberedAnchors };
}

/**
 * The corpus's own conventions: what its CLAUDE.md (or AGENTS.md) says below the region vkb manages,
 * for a runner that injects nothing.
 */
async function corpusConventions(): Promise<{ file: string; text: string } | null> {
  for (const fileName of ['CLAUDE.md', 'AGENTS.md']) {
    const filePath = join(WORK_ROOT, fileName);
    if (!existsSync(filePath)) continue;
    const text = await readFile(filePath, 'utf8');
    const endMarkerIndex = text.indexOf(MANAGED_REGION_END);
    if (endMarkerIndex === -1) {
      // A start marker with no end: say so rather than print all of it, and try the next candidate.
      if (text.includes(MANAGED_REGION_START)) {
        return {
          file: fileName,
          text: `(${fileName} has a vkb:managed start marker but no end marker — vkb cannot tell which part is the corpus's own; read the file yourself if a rule matters.)`,
        };
      }
      return { file: fileName, text: text.trim() };
    }
    const local = text.slice(endMarkerIndex + MANAGED_REGION_END.length).trim();
    if (local) return { file: fileName, text: local };
  }
  return null;
}

/**
 * What the packet says about the card's document. The writer reads the join (`fullTextOf`), so
 * picture descriptions are included; it writes nothing. Null exactly when there is no `text.txt`.
 */
async function documentFactsFor(card: CardDocument): Promise<PacketDocumentFacts> {
  const relativeDocumentPath = (card.sources[0] ?? '').normalize('NFC');
  const record = relativeDocumentPath ? findManifestRecord(await loadManifest(), relativeDocumentPath) : undefined;
  const manifestVersion = record ? record.version : null;
  const extractionPath = extractionAbsolutePathFor(relativeDocumentPath);
  const joinedText = relativeDocumentPath ? await fullTextOf(relativeDocumentPath) : null;
  const sidecar = relativeDocumentPath ? await readExtractionSidecar(relativeDocumentPath) : null;
  const behindDocument = typeof card.sourceVersion === 'number' && manifestVersion !== null && card.sourceVersion < manifestVersion;
  // `text.txt` exists whenever the join does; a failed read means it just left, so nothing is scanned.
  const documentText = joinedText === null ? null : await readFile(extractionPath, 'utf8').catch(() => null);
  return {
    relativeDocumentPath,
    manifestVersion,
    cardState:    cardStateOf(card, manifestVersion),
    behindDocument,
    extractionPath,
    fullTextPath: fullTextAbsolutePathFor(relativeDocumentPath),
    joinedText,
    glossaryText: documentText === null ? null : glossaryScanTextOf(documentText, sidecar),
    sidecar,
  };
}

/**
 * The document's own words for the glossary match: the join without picture descriptions, reviewer
 * comments or tracked deletions, built through `joinFullText` so the fence grammar has one reader.
 */
function glossaryScanTextOf(documentText: string, sidecar: ExtractionSidecar | null): string {
  const withoutRemarksOrDeletions: ExtractionSidecar | null = sidecar === null
    ? null
    : {
      ...sidecar,
      comments: [],
      ...(sidecar.trackedChanges ? { trackedChanges: { ...sidecar.trackedChanges, deletions: [] } } : {}),
    };
  return joinFullText(documentText, withoutRemarksOrDeletions, new Map(), { withoutDescriptions: true }).text;
}

/**
 * How to read the `[[vkb:` lines; short, since a batch carries it once per document. A picture block
 * is another agent's reading, not the document's words.
 */
const JOINED_TEXT_NOTE =
  'Every `[[vkb:…]]` line is vkb\'s, never the document\'s. A `[[vkb:picture …]]` block is ANOTHER AGENT\'s reading of a picture\n' +
  '(its verdict on the fence): cite the anchor it sits under, never quote it as the document\'s own words, and check on the page\n' +
  'any value↔item claim that rests on it. The other blocks are the sidecar\'s own text; a `[[vkb:comment …]]` one is a reviewer\'s\n' +
  'remark and a `[[vkb:deleted …]]` one text the document proposes to STOP saying — neither is what it asserts.';

function section(title: string): string {
  return `\n########## ${title} ##########`;
}

/** The headings `composeCardPacket` places between parts, so no part owns a number. */
const SECTION_HEADINGS = {
  cardAsStored:    section('1. THE CARD AS STORED — the shape to send back to `vkb card fill`'),
  documentMap:     section('2. DOCUMENT MAP (from the sidecar)'),
  glossary:        section('3. GLOSSARY'),
  whatChanged:     section('4. WHAT CHANGED SINCE THE CARD WAS WRITTEN'),
  endOfExtraction: section('END OF EXTRACTION'),
  endOfPacket:     section('END OF PACKET'),
} as const;

export interface CardPacketWriterParts {
  cardAsStored: string;
  glossary:     string;
  diff:         string;
  /** Null with no extraction — the `✘ MISSING` packet. */
  extraction:   string | null;
}

/**
 * One card's packet: the per-document text, as opposed to `CardPacketShared`, which a batch script
 * embeds once. Every field is stripped of lone surrogates.
 */
export interface CardPacketParts {
  header:      string;
  /** The map lines, with no heading: the heading carries the number. */
  documentMap: string;
  writer:      CardPacketWriterParts;
}

export interface CardPacketShared {
  fieldContract: string;
  conventions:   string | null;
}

/** The corpus-wide half of every packet, built by one producer for `printCardPacket` and `vkb batch prepare`. */
export async function buildCardPacketShared(): Promise<CardPacketShared> {
  const conventions = await corpusConventions();
  return {
    fieldContract: FIELD_CONTRACT,
    conventions:   conventions === null
      ? null
      : withoutLoneSurrogates(`${section(`5. THIS CORPUS'S OWN CONVENTIONS (${conventions.file}, the part below vkb's managed region)`)}\n${conventions.text}`),
  };
}

/**
 * Whether the stored card holds anything a reader wrote. Such a card's packet is never embedded in a
 * batch script — scripts are readable by every agent and no deny rule covers them — so its writer
 * fetches it at run time. Known limit: the prefilled `title`, `language` and `confidential.text` are
 * not asked about, so a changed title alone slips through.
 */
export function cardHoldsAuthoredProse(card: CardDocument): boolean {
  return Boolean(
    card.purpose.trim() || card.keyPoints.trim() || card.date.text.trim() || card.status.text.trim() || card.quality !== null,
  );
}

/** One card's per-document packet parts, and `cardHoldsAuthoredProse` from the card already loaded. */
export async function assembleCardPacketParts(
  absoluteCardPath: string,
): Promise<{ parts: CardPacketParts; cardPath: string; cardHoldsAuthoredProse: boolean }> {
  let card: CardDocument;
  try {
    card = await loadCard(absoluteCardPath);
  } catch (error) {
    throw new UnreadableCardError(absoluteCardPath, error);
  }
  const cardPath = toPosixPath(relative(KB, absoluteCardPath));
  const facts = await documentFactsFor(card);
  const { sidecar } = facts;
  const layoutRiskAnchors = layoutRiskAnchorsOf(sidecar);

  const headerLines: string[] = [];
  headerLines.push('VKB CARD PACKET — everything needed to write this card. Nothing here needs a second command.');
  headerLines.push(`Card:        ${cardPath}   (${describeCardState(facts.cardState, card, facts.manifestVersion)})`);
  headerLines.push(`Document:    ${facts.relativeDocumentPath || '(the card names no source document)'}${facts.manifestVersion !== null ? `   (v${facts.manifestVersion})` : ''}`);
  if (card.sources.length > 1) headerLines.push(`             bundled card — also covers: ${card.sources.slice(1).join(' · ')}`);
  if (sidecar) {
    const sheetNames = sidecar.anchors.unit === 'sheet' && sidecar.anchors.sheetNames.length ? ` (${sidecar.anchors.sheetNames.join(', ')})` : '';
    headerLines.push(
      sidecar.anchors.unit
        ? `Anchors:     ${sidecar.anchors.count} ${sidecar.anchors.unit}s${sheetNames} — the only legal citations for this document`
        : 'Anchors:     none — an unpaginated document; a citation names the document itself, never a page number',
    );
    if (sidecar.language) {
      const confidence = sidecar.language.confident ? '' : ', NOT confident';
      headerLines.push(`Language:    ${sidecar.language.code ?? '(undetermined)'} (detected${confidence}; the card says "${card.language}")`);
    }
  } else headerLines.push('Sidecar:     none — extracted before the sidecar existed; work from the text and say so in unverifiableClaims');
  const extractionNote = facts.joinedText === null
    ? '   ✘ MISSING — write no card; return cardWritten=false with the reason'
    : '\n             joined with the sidecar\'s own text and every stored picture description, as `full.txt` holds it ' +
      `(${facts.joinedText.length.toLocaleString('en')} characters)\n` +
      '             — in full at the end of this packet, continued in further parts when it is long';
  headerLines.push(`Extraction:  ${facts.extractionPath}${extractionNote}`);

  const documentMapLines = [
    ...describeLayoutRisk(sidecar, layoutRiskAnchors),
    ...describeTables(sidecar),
    ...describeWordDocumentExtras(sidecar),
  ];
  // The document's own words (`glossaryScanTextOf`): a match only inside a description, comment or
  // deletion is not a term the document uses, but a chart axis or footer is.
  const glossaryLines = await describeGlossary(facts.relativeDocumentPath, facts.glossaryText);
  const { lines: diffLines } = await describeDiff(facts.relativeDocumentPath, facts.cardState, facts.behindDocument, card.sourceVersion);

  return {
    cardPath,
    cardHoldsAuthoredProse: cardHoldsAuthoredProse(card),
    parts:                  {
      header:      withoutLoneSurrogates(headerLines.join('\n')),
      documentMap: withoutLoneSurrogates(documentMapLines.join('\n')),
      writer:      {
        cardAsStored: withoutLoneSurrogates(`${SECTION_HEADINGS.cardAsStored}\n${JSON.stringify(authoredFieldsOf(card), null, 1)}`),
        glossary:     withoutLoneSurrogates(glossaryLines.length ? `${SECTION_HEADINGS.glossary}\n${glossaryLines.join('\n')}` : SECTION_HEADINGS.glossary),
        diff:         withoutLoneSurrogates(diffLines.join('\n')),
        extraction:   facts.joinedText === null
          ? null
          : withoutLoneSurrogates(
            `${section(`6. THE EXTRACTION, IN FULL — the joined text (${facts.fullTextPath})`)}\n${JOINED_TEXT_NOTE}\n\n` +
              `${facts.joinedText}\n${SECTION_HEADINGS.endOfExtraction}`,
          ),
      },
    },
  };
}

/**
 * The one rule for putting a packet's parts back together. Mirrored token for token by `composePacket`
 * in `skill/process-batch.workflow.js` (a Workflow script imports nothing), and held to it by
 * `lib/ProcessBatchWorkflow.spec.ts`. Empty strings and nulls are dropped before the join.
 */
export function composeCardPacket(
  parts: CardPacketParts,
  shared: CardPacketShared,
  options: { includeExtraction: boolean; includeEndOfPacket: boolean },
): string {
  const endOfPacket = options.includeEndOfPacket ? SECTION_HEADINGS.endOfPacket : '';
  const { writer } = parts;
  const whatChanged = writer.diff ? [SECTION_HEADINGS.whatChanged, writer.diff].join('\n') : '';
  return [
    parts.header,
    writer.cardAsStored,
    shared.fieldContract,
    SECTION_HEADINGS.documentMap + (parts.documentMap ? `\n${parts.documentMap}` : ''),
    writer.glossary,
    whatChanged,
    shared.conventions,
    options.includeExtraction ? writer.extraction : '',
    endOfPacket,
  ].filter((piece) => typeof piece === 'string' && piece !== '').join('\n');
}

/** A card `loadCard` refused; its message quotes none of the card. */
export class UnreadableCardError extends Error {
  readonly absoluteCardPath: string;

  constructor(absoluteCardPath: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : `${absoluteCardPath} does not load as a card`);
    this.name = 'UnreadableCardError';
    this.absoluteCardPath = absoluteCardPath;
  }
}

export async function printCardPacket(absoluteCardPath: string, requestedPart = 1): Promise<void> {
  let assembled: Awaited<ReturnType<typeof assembleCardPacketParts>>;
  try {
    assembled = await assembleCardPacketParts(absoluteCardPath);
  } catch (error) {
    if (!(error instanceof UnreadableCardError)) throw error;
    // The line `vkb lint` would give, and nothing of the card — never a stack trace.
    console.error(
      `The card at ${toPosixPath(relative(KB, absoluteCardPath))} does not load, so there is no packet to print — ` +
        '`vkb lint` reports it as `card-unreadable` and names what it refuses. Repair that file; never write a second card beside it.',
    );
    process.exit(1);
  }
  const { parts, cardPath } = assembled;
  const shared = await buildCardPacketShared();
  // Without the extraction and the closing marker: `printInParts` appends both.
  const fixedText = composeCardPacket(parts, shared, { includeExtraction: false, includeEndOfPacket: false });
  printInParts(fixedText, parts.writer.extraction ?? '', cardPath, requestedPart, '');
}

/**
 * The whole packet as one string, uncut: a prompt has no tool-result ceiling, so there is no `Parts:`
 * line. `END OF PACKET` stays, as the sign the packet is complete.
 */
export async function buildCardPacket(absoluteCardPath: string): Promise<string> {
  const { parts } = await assembleCardPacketParts(absoluteCardPath);
  return composeCardPacket(parts, await buildCardPacketShared(), { includeExtraction: true, includeEndOfPacket: true });
}

/**
 * The whole stream cut into parts under the tool-result cap on line boundaries (fixed sections can
 * exceed it alone). Every part states the part count on its first line.
 */
function printInParts(
  fixedText: string,
  // Section 6 as `assembleCardPacketParts` built it, so print and `composeCardPacket` cannot differ.
  extractionSection: string,
  cardPath: string,
  requestedPart: number,
  continuationFlags: string,
): void {
  const stream = extractionSection ? `${fixedText}\n${extractionSection}` : fixedText;
  const wrapperAllowance = 700;
  const slices = sliceOnLines(stream, LARGEST_PART_BYTES - wrapperAllowance, LARGEST_PART_BYTES - wrapperAllowance);
  const totalParts = Math.max(1, slices.length);
  const partLine = totalParts === 1
    ? 'Parts:       1 — this is the whole packet.'
    : `Parts:       ${totalParts} — continues in \`vkb card packet "${cardPath}"${continuationFlags} --part 2\`` +
      `${totalParts > 2 ? ` … \`--part ${totalParts}\`` : ''}; fetch the remaining parts in ONE message but each in its OWN tool call — ` +
      'never joined onto one command with `&&` or `;`: each part alone fits a tool result, two in one command do not.';

  if (requestedPart > totalParts) {
    console.log(`${partLine}\nThere is no part ${requestedPart}: this packet has ${totalParts} part(s).`);
    return;
  }
  const slice = slices[requestedPart - 1] ?? '';
  const opening = requestedPart === 1 ? '' : `${section(`PACKET CONTINUED — part ${requestedPart} of ${totalParts}`)}\n`;
  const closing = requestedPart === totalParts
    ? section(`END OF PACKET — part ${requestedPart} of ${totalParts}`)
    : section(`continues in part ${requestedPart + 1} of ${totalParts}`);
  console.log(`${partLine}\n${opening}${slice}\n${closing}`);
}
