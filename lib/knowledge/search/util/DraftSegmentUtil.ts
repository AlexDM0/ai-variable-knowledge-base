/**
 * Turning a draft into queries: sections, the corpus documents it already names, and the words worth
 * searching with. Citation matching errs towards missing a citation, never towards a false `cited`.
 */

/** One section of a draft: the text that becomes one query, and where it came from. */
export interface DraftSection {
  /** 0-based, in document order. */
  index:          number;
  /** The nearest Markdown heading above this text, or null when the draft opened without one. */
  heading:        string | null;
  /** The section's own text, paragraphs joined by a blank line. */
  text:           string;
  characters:     number;
  /** 1-based line number of the section's first line in the draft, so a reader can find it again. */
  startLine:      number;
  /**
   * Which heading this section sits under, 0-based over every heading line (empty ones included), so
   * the same number names the same place in two versions whose skeletons agree; null before the first.
   */
  headingOrdinal: number | null;
  /** That heading's level, 1 to 6, or null before the first heading. */
  headingLevel:   number | null;
}

/** One heading line as the line walk found it. */
interface DraftHeading {
  level: number;
  /** The heading's words, or null for a heading line with none. */
  text:  string | null;
}

/** A draft to be paired with others: its text, and the name a refusal calls it by (`en`, `nl`). */
export interface DraftVersion {
  name: string;
  text: string;
}

/** One version's share of a paired section. */
export interface PairedSectionVersion {
  /** The version's position in the list `pairVersions` was given. */
  versionIndex: number;
  heading:      string | null;
  text:         string;
  characters:   number;
  startLine:    number;
}

/**
 * One section as every version writes it: `section` when each version cut the heading into equally
 * many sections (paired in order), `heading` when they did not and each version's text under it is one.
 */
export interface PairedDraftSection {
  /** 0-based, in document order. */
  index:    number;
  pairing:  'section' | 'heading';
  /** Every version with text here, in the given order; a version with nothing here is absent. */
  versions: PairedSectionVersion[];
}

export type DraftPairing =
  | { outcome: 'paired'; sections: PairedDraftSection[]; sectionCountPerVersion: number[] }
  | { outcome: 'mismatch'; reason: string };

export interface DraftSegmentOptions {
  /** Below this, a paragraph is merged into the next one under the same heading. */
  minimumSectionCharacters?: number;
}

const DEFAULT_MINIMUM_SECTION_CHARACTERS = 200;

/** Shorter basenames (`KPI`, `Plan`) are ordinary words and do not count as a citation on their own. */
const MINIMUM_CITED_BASENAME_CHARACTERS = 6;

/** ATX headings only — `# …` through `###### …`, up to three spaces of indent, as Markdown has it. */
const ATX_HEADING_PATTERN = /^ {0,3}(#{1,6})\s+(.*)$/;
/** An opening or closing code fence, ``` or ~~~, up to three spaces of indent. */
const CODE_FENCE_PATTERN = /^ {0,3}(?:```|~~~)/;

/** One paragraph as the line walk found it, before short ones are merged into their neighbours. */
interface DraftParagraph {
  heading:        string | null;
  headingOrdinal: number | null;
  headingLevel:   number | null;
  text:           string;
  startLine:      number;
}

/**
 * The draft's paragraphs, each with the heading in force above it, plus every heading line. A heading
 * ends the paragraph above it even without a blank line, and is never a paragraph itself.
 */
function paragraphsOf(text: string): { paragraphs: DraftParagraph[]; headings: DraftHeading[] } {
  const paragraphs: DraftParagraph[] = [];
  const headings: DraftHeading[] = [];
  const lines = text.split(/\r?\n/);
  let currentHeading: string | null = null;
  let pendingLines: string[] = [];
  let pendingStartLine = 1;
  let insideCodeFence = false;

  const flush = (): void => {
    const paragraphText = pendingLines.join('\n').trim();
    pendingLines = [];
    if (!paragraphText) return;
    const headingInForce = headings.at(-1);
    paragraphs.push({
      heading:        currentHeading,
      headingOrdinal: headingInForce ? headings.length - 1 : null,
      headingLevel:   headingInForce?.level ?? null,
      text:           paragraphText,
      startLine:      pendingStartLine,
    });
  };

  lines.forEach((line, position) => {
    const lineNumber = position + 1;
    if (CODE_FENCE_PATTERN.test(line)) {
      // Code is dropped rather than searched: it retrieves documents that share its punctuation.
      flush();
      insideCodeFence = !insideCodeFence;
      return;
    }
    if (insideCodeFence) return;
    const heading = ATX_HEADING_PATTERN.exec(line);
    if (heading) {
      flush();
      // Trailing hashes are Markdown's optional closing form, not part of the heading's words.
      currentHeading = (heading[2] ?? '').replace(/\s*#*\s*$/, '').trim() || null;
      headings.push({ level: (heading[1] ?? '#').length, text: currentHeading });
      return;
    }
    if (!line.trim()) {
      flush();
      return;
    }
    if (!pendingLines.length) pendingStartLine = lineNumber;
    pendingLines.push(line);
  });
  flush();
  return { paragraphs, headings };
}

/**
 * Blank-line paragraphs with fenced code dropped; a paragraph under `minimumSectionCharacters` merges
 * forward into the next one (a lead-in belongs with what it introduces), but never across a heading
 * line — compared by ordinal, since two sibling headings may share their words.
 */
function segment(text: string, options: DraftSegmentOptions = {}): DraftSection[] {
  const minimumSectionCharacters = options.minimumSectionCharacters ?? DEFAULT_MINIMUM_SECTION_CHARACTERS;
  const { paragraphs } = paragraphsOf(text);
  const sections: DraftSection[] = [];
  let pending: DraftParagraph[] = [];
  paragraphs.forEach((paragraph, position) => {
    pending.push(paragraph);
    const combinedText = pending.map((pendingParagraph) => pendingParagraph.text).join('\n\n');
    const nextParagraph = paragraphs[position + 1];
    const nextIsUnderTheSameHeading = nextParagraph !== undefined && nextParagraph.headingOrdinal === paragraph.headingOrdinal;
    if (combinedText.length < minimumSectionCharacters && nextIsUnderTheSameHeading) return;
    sections.push({
      index:          sections.length,
      heading:        pending[0]!.heading,
      text:           combinedText,
      characters:     combinedText.length,
      startLine:      pending[0]!.startLine,
      headingOrdinal: pending[0]!.headingOrdinal,
      headingLevel:   pending[0]!.headingLevel,
    });
    pending = [];
  });
  return sections;
}

/** A heading as the Markdown it was written as, so a reader can search their draft for it. */
function headingAsWritten(heading: DraftHeading): string {
  return `${'#'.repeat(heading.level)} ${heading.text ?? ''}`.trimEnd();
}

/** Why two versions' skeletons disagree, naming the first place they do, or null when they agree. */
function skeletonMismatchBetween(
  first: { name: string; headings: DraftHeading[]; hasPreamble: boolean },
  second: { name: string; headings: DraftHeading[]; hasPreamble: boolean },
): string | null {
  if (first.hasPreamble !== second.hasPreamble) {
    const [withPreamble, withoutPreamble] = first.hasPreamble ? [first, second] : [second, first];
    return `${withPreamble.name} has text before its first heading and ${withoutPreamble.name} does not`;
  }
  const headingCount = Math.max(first.headings.length, second.headings.length);
  for (let position = 0; position < headingCount; position++) {
    const firstHeading = first.headings[position];
    const secondHeading = second.headings[position];
    if (firstHeading && secondHeading && firstHeading.level === secondHeading.level) continue;
    const levelsOf = (headings: DraftHeading[]): string => (headings.length ? ` (levels ${headings.map((heading) => heading.level).join(' ')})` : '');
    const describe = (name: string, heading: DraftHeading | undefined): string =>
      heading ? `${name} "${headingAsWritten(heading)}" (level ${heading.level})` : `${name} has no heading ${position + 1}`;
    return (
      `${first.name} has ${first.headings.length} heading(s)${levelsOf(first.headings)}, ` +
      `${second.name} has ${second.headings.length}${levelsOf(second.headings)}; ` +
      `they first differ at heading ${position + 1} — ${describe(first.name, firstHeading)}, ${describe(second.name, secondHeading)}`
    );
  }
  return null;
}

/**
 * Versions of one draft (e.g. two languages) cut into sections and paired. The versions must share a
 * skeleton — heading count, levels and preamble; heading text is never compared, since translations
 * differ in it — or the result is a mismatch naming the first difference. Within a heading, sections
 * pair by position only when every version has the same count; otherwise the whole heading pairs.
 */
function pairVersions(versions: readonly DraftVersion[], options: DraftSegmentOptions = {}): DraftPairing {
  const readings = versions.map((version) => {
    const sections = segment(version.text, options);
    return {
      name:        version.name,
      sections,
      headings:    paragraphsOf(version.text).headings,
      hasPreamble: sections.some((section) => section.headingOrdinal === null),
    };
  });
  const [firstReading, ...otherReadings] = readings;
  if (!firstReading) return { outcome: 'paired', sections: [], sectionCountPerVersion: [] };
  for (const otherReading of otherReadings) {
    const reason = skeletonMismatchBetween(firstReading, otherReading);
    if (reason !== null) return { outcome: 'mismatch', reason };
  }

  // The skeletons agree, so heading ordinal N names the same place in every version.
  const blockKeys: (number | null)[] = [null, ...firstReading.headings.map((_unusedHeading, ordinal) => ordinal)];
  const sectionsPerBlockPerVersion = readings.map((reading) => {
    const sectionsPerBlock = new Map<number | null, DraftSection[]>();
    for (const section of reading.sections) {
      const block = sectionsPerBlock.get(section.headingOrdinal) ?? [];
      block.push(section);
      sectionsPerBlock.set(section.headingOrdinal, block);
    }
    return sectionsPerBlock;
  });

  const paired: PairedDraftSection[] = [];
  for (const blockKey of blockKeys) {
    const present = sectionsPerBlockPerVersion
      .map((sectionsPerBlock, versionIndex) => ({ versionIndex, sections: sectionsPerBlock.get(blockKey) ?? [] }))
      .filter((versionBlock) => versionBlock.sections.length > 0);
    if (!present.length) continue;
    const sectionCounts = new Set(present.map((versionBlock) => versionBlock.sections.length));
    if (sectionCounts.size === 1) {
      const sectionCount = present[0]!.sections.length;
      for (let position = 0; position < sectionCount; position++) {
        paired.push({
          index:    paired.length,
          pairing:  'section',
          versions: present.map(({ versionIndex, sections }) => {
            const section = sections[position]!;
            return {
              versionIndex, heading: section.heading, text: section.text, characters: section.characters, startLine: section.startLine
            };
          }),
        });
      }
      continue;
    }
    paired.push({
      index:    paired.length,
      pairing:  'heading',
      versions: present.map(({ versionIndex, sections }) => {
        const joinedText = sections.map((section) => section.text).join('\n\n');
        return {
          versionIndex, heading: sections[0]!.heading, text: joinedText, characters: joinedText.length, startLine: sections[0]!.startLine
        };
      }),
    });
  }
  return { outcome: 'paired', sections: paired, sectionCountPerVersion: readings.map((reading) => reading.sections.length) };
}

/** The last path segment with its extension taken off; `''` for a path that is all separators. */
function basenameWithoutExtension(documentPath: string): string {
  const lastSegment = documentPath.split(/[/\\]/).at(-1) ?? '';
  const extensionAt = lastSegment.lastIndexOf('.');
  return extensionAt > 0 ? lastSegment.slice(0, extensionAt) : lastSegment;
}

/** A letter, digit or combining mark (which belongs to the letter before it): a name goes on through it. */
const NAME_CONTINUATION_PATTERN = /^[\p{L}\p{M}\p{N}]$/u;

/** The whole character that ends just before `position`, a surrogate pair included; `''` at the start. */
function characterBefore(text: string, position: number): string {
  return Array.from(text.slice(Math.max(0, position - 2), position)).at(-1) ?? '';
}

/** The whole character that starts at `position`, a surrogate pair included; `''` at the end. */
function characterAt(text: string, position: number): string {
  const codePoint = text.codePointAt(position);
  return codePoint === undefined ? '' : String.fromCodePoint(codePoint);
}

/** A filename joiner: the name goes on through it only when a letter or digit stands beyond it. */
const NAME_JOINER_PATTERN = /^[-_]$/;

/** True when the name ending at `position` goes on: a letter or a digit next, or a joiner and then one. */
function nameGoesOnAfter(text: string, position: number): boolean {
  const next = characterAt(text, position);
  if (NAME_CONTINUATION_PATTERN.test(next)) return true;
  return NAME_JOINER_PATTERN.test(next) && NAME_CONTINUATION_PATTERN.test(characterAt(text, position + next.length));
}

/** The same rule looking backwards from `position`: `old-document-1` is a longer name too. */
function nameGoesOnBefore(text: string, position: number): boolean {
  const previous = characterBefore(text, position);
  if (NAME_CONTINUATION_PATTERN.test(previous)) return true;
  return NAME_JOINER_PATTERN.test(previous) && NAME_CONTINUATION_PATTERN.test(characterBefore(text, position - previous.length));
}

/** Start offsets of every occurrence of `name` with nothing name-like against either end. */
function wholeNameStartsOf(haystack: string, name: string): number[] {
  const starts: number[] = [];
  if (!name) return starts;
  for (let position = haystack.indexOf(name); position !== -1; position = haystack.indexOf(name, position + 1)) {
    if (!nameGoesOnBefore(haystack, position) && !nameGoesOnAfter(haystack, position + name.length)) starts.push(position);
  }
  return starts;
}

/** Decoded as a run so multi-byte UTF-8 escapes decode together. */
const PERCENT_ESCAPE_RUN_PATTERN = /(?:%[0-9A-Fa-f]{2})+/g;
/** The escape of one ASCII character: the part of a run that is not UTF-8 as a whole still safe to decode. */
const ASCII_PERCENT_ESCAPE_PATTERN = /%([0-7][0-9A-Fa-f])/g;

/**
 * Percent-escapes decoded, so an escaped link target spells its path. A run that is not valid UTF-8
 * decodes only its ASCII escapes; decoding must never throw on prose like `100%`.
 */
function withPercentEscapesDecoded(text: string): string {
  return text.replace(PERCENT_ESCAPE_RUN_PATTERN, (escapeRun) => {
    try {
      return decodeURIComponent(escapeRun);
    } catch {
      return escapeRun.replace(ASCII_PERCENT_ESCAPE_PATTERN, (_escape, hexadecimal: string) => String.fromCharCode(Number.parseInt(hexadecimal, 16)));
    }
  });
}

/** Lower-cased and NFC-composed, so a decomposed `E` + U+0301 matches `É`. */
function comparableName(text: string): string {
  return text.toLowerCase().normalize('NFC');
}

/** A letter in any script: a basename with none in it is a number or a date, and prose writes those. */
const LETTER_PATTERN = /\p{L}/u;

interface NameOccurrence {
  documentPath: string;
  start:        number;
  end:          number;
  cites:        boolean;
}

/**
 * Occurrences no other document's occurrence covers. A longer surrounding name is the one the writer
 * wrote, and two documents with an equal name cover each other, so a shared basename cites neither.
 */
function occurrencesNoOtherDocumentCovers(occurrences: readonly NameOccurrence[]): NameOccurrence[] {
  const byStart = [...occurrences].sort((left, right) => left.start - right.start || right.end - left.end);
  const longestName = byStart.reduce((longest, occurrence) => Math.max(longest, occurrence.end - occurrence.start), 0);
  const covers = (other: NameOccurrence, occurrence: NameOccurrence): boolean =>
    other.documentPath !== occurrence.documentPath && other.start <= occurrence.start && other.end >= occurrence.end;
  return byStart.filter((occurrence, position) => {
    for (let earlier = position - 1; earlier >= 0 && byStart[earlier]!.start >= occurrence.end - longestName; earlier--) {
      if (covers(byStart[earlier]!, occurrence)) return false;
    }
    for (let later = position + 1; later < byStart.length && byStart[later]!.start === occurrence.start; later++) {
      if (covers(byStart[later]!, occurrence)) return false;
    }
    return true;
  });
}

/**
 * Which of `documentPaths` the draft names, case-insensitively, by path or by a basename that is long
 * enough, contains a letter, is not preceded by a path separator and belongs to one document alone.
 * A match must not have the name going on past either end (`\b` is ASCII-only, so it is checked by
 * hand). Known false `cited`: a basename that is also a word the draft uses.
 */
function citedDocuments(text: string, documentPaths: readonly string[]): Set<string> {
  const haystack = comparableName(withPercentEscapesDecoded(text).replaceAll('\\', '/'));
  const occurrences: NameOccurrence[] = [];
  for (const documentPath of documentPaths) {
    const path = comparableName(documentPath);
    for (const start of wholeNameStartsOf(haystack, path)) occurrences.push({
      documentPath, start, end: start + path.length, cites: true 
    });
    const basename = comparableName(basenameWithoutExtension(documentPath));
    if (basename.length < MINIMUM_CITED_BASENAME_CHARACTERS) continue;
    // Collected even when it may not cite: it can still cover another document's shorter name.
    const basenameMayCite = LETTER_PATTERN.test(basename);
    for (const start of wholeNameStartsOf(haystack, basename)) {
      occurrences.push({
        documentPath, start, end: start + basename.length, cites: basenameMayCite && characterBefore(haystack, start) !== '/' 
      });
    }
  }
  const cited = new Set<string>();
  for (const occurrence of occurrencesNoOtherDocumentCovers(occurrences)) if (occurrence.cites) cited.add(occurrence.documentPath);
  return cited;
}

/**
 * The section's tokens by tf × idf, at most `limit`; a token the corpus never wrote is dropped since
 * it cannot retrieve anything. Ties break on the token for a deterministic query.
 */
function topTermsByTfIdf(
  tokens: readonly string[],
  documentFrequencies: Readonly<Record<string, number>>,
  documentCount: number,
  limit = 15,
): string[] {
  const termFrequencies = new Map<string, number>();
  for (const token of tokens) termFrequencies.set(token, (termFrequencies.get(token) ?? 0) + 1);
  const scored: { token: string; score: number }[] = [];
  for (const [token, termFrequency] of termFrequencies) {
    const documentFrequency = documentFrequencies[token] ?? 0;
    if (documentFrequency <= 0) continue;
    // Term selection, deliberately not BM25; `1 +` keeps a term in every document above zero.
    const inverseDocumentFrequency = Math.log(1 + Math.max(documentCount, 1) / documentFrequency);
    scored.push({ token, score: termFrequency * inverseDocumentFrequency });
  }
  scored.sort((left, right) => right.score - left.score || (left.token < right.token ? -1 : left.token > right.token ? 1 : 0));
  return scored.slice(0, Math.max(0, limit)).map((entry) => entry.token);
}

export const DraftSegmentUtil = {
  segment,
  pairVersions,
  citedDocuments,
  topTermsByTfIdf,
  DEFAULT_MINIMUM_SECTION_CHARACTERS,
  MINIMUM_CITED_BASENAME_CHARACTERS,
};
