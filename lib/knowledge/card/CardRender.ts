/**
 * Markdown and searchable text from a card. Headings and labels are always English: they name the
 * card's own (English) fields; `content_language` governs only the prose inside them.
 */
import { writtenCardVocabulary }                                          from '../../content/language/Language';
import { documentTypeOf }                                                 from './Card';
import { anchorsCitedIn, withoutAnchorCitations, type CitedUnitUniverse } from './CardAnchorCitations';
import { isStubCard, withoutImageReferences, type CardDocument }          from './CardSchema';

/** The author's words when there are any, the derived value otherwise. */
function writtenValue(text: string, derived: string): string {
  return text.trim() ? text.trim() : derived;
}

function renderMetadataLine(label: string, value: string): string {
  return `- **${label}:** ${value}`;
}

/** The document kinds the card's paths name, computed rather than stored so a rename cannot leave it wrong. */
export function documentTypesOf(card: CardDocument): string {
  return [...new Set(card.sources.map(documentTypeOf))].join('; ');
}

/** An adopted card renders `adopted`, never the in-memory sentinel `0`. */
function renderSourceVersionStamp(card: CardDocument): string | null {
  if (card.sourceVersion === null) return null;
  return `<!-- vkb:source-version ${card.sourceVersion} -->`;
}

export interface CardRenderOptions {
  /**
   * `vkb lint` turns this off: it scans the rendering for cited anchors, and a basis that mentions
   * a slide is a complaint about the document, not a citation.
   */
  includeQuality?: boolean;
}

/** The estimate is never printed without saying whose it is, followed by its basis verbatim. */
function renderQualitySection(card: CardDocument, heading: string): string[] {
  const { quality } = card;
  if (!quality) return [];
  const written = [`## ${heading}`, `- **${String(quality.estimate)}** — the reader's estimate of this document as evidence.`];
  if (quality.basis.trim()) written.push('', quality.basis);
  written.push('');
  return written;
}

/**
 * Purpose and Key points always get a heading, empty or not, so a scaffold reads as a form with two
 * blanks.
 */
export function renderCardMarkdown(card: CardDocument, options: CardRenderOptions = {}): string {
  const includeQuality = options.includeQuality ?? true;
  const vocabulary = writtenCardVocabulary();
  const lines: string[] = [];

  const stamp = renderSourceVersionStamp(card);
  if (stamp) lines.push(stamp);
  if (isStubCard(card)) lines.push('<!-- vkb:scaffold -->');

  lines.push(`# ${card.title}`, '');
  lines.push(renderMetadataLine(vocabulary.source, card.sources.join('; ')));
  lines.push(renderMetadataLine(vocabulary.type, documentTypesOf(card)));
  // A card silent on its language defers to the corpus setting; an empty line would read as a gap to fill.
  if (card.language.trim()) lines.push(renderMetadataLine(vocabulary.language, card.language.trim()));
  // Omitted when the document gives no date: an empty `Date:` line reads as a question, not a fact.
  const writtenDate = card.date.text.trim();
  if (writtenDate) lines.push(renderMetadataLine(vocabulary.date, writtenDate));
  lines.push(renderMetadataLine(vocabulary.status, writtenValue(card.status.text, card.status.value)));
  lines.push(renderMetadataLine(vocabulary.confidential, writtenValue(card.confidential.text, card.confidential.value ? 'yes' : 'no')));
  lines.push('');

  lines.push(`## ${vocabulary.purpose}`, card.purpose, '');
  lines.push(`## ${vocabulary.keyPoints}`, card.keyPoints, '');
  if (includeQuality) lines.push(...renderQualitySection(card, vocabulary.quality));

  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

/**
 * Title, purpose and key points, one folded prose unit per line and units separated by a blank line,
 * so `proseUnitsOf` of the result round-trips (`lib/pipeline/DenseIndex.ts` re-splits it). The field
 * order decides snippet offsets.
 *
 * Legacy image citations are stripped before anchor citations — `[image: page12-map]` would
 * otherwise be cut in half as "page 12". Only citations resolving in `documentUnits` are stripped,
 * and this is the only place that strips: `withoutAnchorCitations` is not idempotent. `quality` is
 * deliberately never indexed.
 */
export function searchableTextOf(card: CardDocument, documentUnits: CitedUnitUniverse | null): string {
  return [card.title, card.purpose, card.keyPoints]
    .flatMap((field) => proseUnitsOf(field))
    .map((unit) => indexableUnitOf(unit, documentUnits))
    .filter((unit) => unit.length > 0)
    .join('\n\n');
}

/**
 * One folded unit as an index sees it. Shared by `searchableTextOf` and `anchoredKeyPointsOf` so a
 * key point's tokens are exactly its chunk's tokens.
 */
function indexableUnitOf(unit: string, documentUnits: CitedUnitUniverse | null): string {
  return withoutAnchorCitations(withoutImageReferences(unit), documentUnits).trim();
}

/** A key point's anchors: names of the document's units, never card prose, so a search hit may carry them. */
export interface AnchoredKeyPoint {
  anchors:        string[];
  /** The key point with its citations stripped — exactly the characters `searchableTextOf` contributed. */
  searchableText: string;
}

/**
 * The key points citing at least one anchor that resolves in `documentUnits`, in written order.
 * Read from `keyPoints` rather than the chunk text, which has the citations stripped.
 */
export function anchoredKeyPointsOf(card: CardDocument, documentUnits: CitedUnitUniverse | null): AnchoredKeyPoint[] {
  const anchored: AnchoredKeyPoint[] = [];
  for (const keyPoint of proseUnitsOf(card.keyPoints)) {
    // Before stripping: the anchors are exactly what the strip removes.
    const anchors = anchorsCitedIn(withoutImageReferences(keyPoint), documentUnits);
    if (anchors.length === 0) continue;
    const searchableText = indexableUnitOf(keyPoint, documentUnits);
    if (!searchableText) continue;
    anchored.push({ anchors, searchableText });
  }
  return anchored;
}

/**
 * The prose split into units — a `- `/`* `/`1.` bullet with its continuation lines, or a run of
 * unbulleted lines — each folded onto one line, so a citation split by a wrap is seen by every view
 * alike. Known limit: a unit word ending a line and an unrelated number opening the next read as one
 * citation. Idempotent: `proseUnitsOf(proseUnitsOf(x).join('\n\n'))` equals `proseUnitsOf(x)`.
 */
export function proseUnitsOf(prose: string): string[] {
  const units: string[] = [];
  let currentUnitLines: string[] = [];
  const finishCurrentUnit = () => {
    // Joined with a space so the unit holds no line break for the citation pattern to stop at.
    const foldedUnit = currentUnitLines.map((line) => line.trim()).filter((line) => line.length > 0).join(' ');
    currentUnitLines = [];
    if (foldedUnit) units.push(foldedUnit);
  };
  for (const line of prose.split('\n')) {
    if (BULLET_LINE.test(line)) finishCurrentUnit();
    else if (!line.trim()) { finishCurrentUnit(); continue; }
    currentUnitLines.push(line);
  }
  finishCurrentUnit();
  return units;
}

/**
 * `- `, `* `, or an ordered `1.` / `1)`. Two digits at most, so a continuation line opening
 * "2024. Daarna…" stays a sentence. No `g` flag, so the shared instances are safe.
 */
const BULLET_MARKER_SOURCE = '^[^\\S\\r\\n]*(?:[-*]|\\d{1,2}[.)])[^\\S\\r\\n]+';
const BULLET_LINE = new RegExp(`${BULLET_MARKER_SOURCE}\\S`);
const BULLET_MARKER = new RegExp(BULLET_MARKER_SOURCE);

/** The unit with its bullet marker removed; null when the unit is not a bullet. */
export function bulletTextOf(unit: string): string | null {
  if (!BULLET_LINE.test(unit)) return null;
  return unit.replace(BULLET_MARKER, '').trim();
}
