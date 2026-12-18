/**
 * How a card cites a numbered anchor ("slide 12", "dia 12", "pagina's 3-5"): one pattern shared by
 * the lint, the index strip and the hit's anchors, so they recognise the same characters. The lint
 * reads every match; the strip and the hit read only citations that resolve in the document's own
 * anchor universe. Imports nothing, so every reader can reach it. Sheet citations are the lint's
 * alone: recognising one needs the workbook open.
 */

/** Whitespace between a citation's words, never a line break: a unit word and a number on two lines are two statements. */
const HORIZONTAL_GAP = '[^\\S\\r\\n]*';

/**
 * `p.` is deliberately absent: it also introduces wiki page ids. A source string rather than a
 * shared `/g` regex, which would carry `lastIndex` between callers.
 */
const NUMBERED_CITATION_SOURCE =
  `\\b(slides?|dia'?s?|pagina'?s?|pages?|blz\\.?)${HORIZONTAL_GAP}~?${HORIZONTAL_GAP}(\\d+)${HORIZONTAL_GAP}(?:[-–—]${HORIZONTAL_GAP}(\\d+))?`;

/** A pattern match whose word is not in this table is not a citation; no reader guesses a unit. */
const UNIT_OF_CITATION_WORD: Record<string, 'slide' | 'page'> = {
  slide:       'slide',
  slides:      'slide',
  dia:         'slide',
  dias:        'slide',
  'dia\'s':    'slide',
  page:        'page',
  pages:       'page',
  pagina:      'page',
  paginas:     'page',
  'pagina\'s': 'page',
  blz:         'page',
  'blz.':      'page',
};

/** A wider range is named by its two ends, so "pagina's 1-400" never puts 400 anchors on one chunk. */
const MOST_UNITS_NAMED_BY_ONE_RANGE = 20;

/** One numbered anchor citation, as the card wrote it. */
export interface NumberedAnchorCitation {
  /** Where the citation begins in the text it was read out of. */
  startOffset:   number;
  /**
   * The citation as written, trailing whitespace given back: the greedy trailing gap must never
   * hand a stripper a character of what follows.
   */
  citedText:     string;
  /** The anchor vocabulary's unit for the word the card used. */
  unit:          'slide' | 'page';
  /** The number the citation opens with. */
  firstNumber:   number;
  /** The number a range closes with; null when the citation names a single unit. */
  lastNumber:    number | null;
  /** The highest number this citation names — what a range is judged on. */
  highestNumber: number;
}

/** Every numbered citation in the prose, in written order; a match with an unknown unit word is left out. */
export function numberedAnchorCitationsIn(text: string): NumberedAnchorCitation[] {
  const citations: NumberedAnchorCitation[] = [];
  for (const match of text.matchAll(new RegExp(NUMBERED_CITATION_SOURCE, 'gi'))) {
    const unit = UNIT_OF_CITATION_WORD[match[1]!.toLowerCase()];
    if (!unit) continue;
    const firstNumber = Number(match[2]);
    const lastNumber = match[3] === undefined ? null : Number(match[3]);
    citations.push({
      startOffset:   match.index,
      citedText:     match[0]!.trimEnd(),
      unit,
      firstNumber,
      lastNumber,
      highestNumber: Math.max(firstNumber, lastNumber ?? 0),
    });
  }
  return citations;
}

/** The part of `AnchorUniverse` a citation is judged against, declared structurally so this module imports nothing. */
export interface CitedUnitUniverse {
  numberedUnit:  'slide' | 'page' | null;
  highestNumber: number;
}

/**
 * The bound applied when the caller has no document in hand (`null`): a four-digit number is a year
 * far more often than a page. No production caller passes `null`.
 */
const MOST_UNITS_A_DOCUMENT_IS_ASSUMED_TO_HAVE = 999;

/**
 * The one predicate behind both the strip and the naming, so a stripped citation is exactly one
 * whose anchors reach a hit. A range is judged on its far end.
 */
function citationNamesAPlaceIn(citation: NumberedAnchorCitation, documentUnits: CitedUnitUniverse | null): boolean {
  // `\d+` matches a zero, and `slide 0` is no document's unit.
  if (citation.firstNumber < 1) return false;
  if (documentUnits === null) return citation.highestNumber <= MOST_UNITS_A_DOCUMENT_IS_ASSUMED_TO_HAVE;
  if (documentUnits.numberedUnit !== citation.unit) return false;
  return citation.highestNumber <= documentUnits.highestNumber;
}

/** Citations naming a place in the document; the rest stay in the prose and remain lint findings. */
export function resolvedAnchorCitationsIn(text: string, documentUnits: CitedUnitUniverse | null): NumberedAnchorCitation[] {
  return numberedAnchorCitationsIn(text).filter((citation) => citationNamesAPlaceIn(citation, documentUnits));
}

/**
 * The prose with resolving citations removed and every other character left in place, for the
 * index only. Not idempotent — stripping "dia 3" from "slide dia 3 4" leaves the new citation
 * "slide  4" — so it must run exactly once, in `searchableTextOf`.
 */
export function withoutAnchorCitations(text: string, documentUnits: CitedUnitUniverse | null): string {
  const citations = resolvedAnchorCitationsIn(text, documentUnits);
  if (citations.length === 0) return text;
  let stripped = '';
  let copiedUpTo = 0;
  for (const citation of citations) {
    stripped += text.slice(copiedUpTo, citation.startOffset);
    copiedUpTo = citation.startOffset + citation.citedText.length;
  }
  return stripped + text.slice(copiedUpTo);
}

/**
 * The anchors the prose cites, in written order without repeats: names of the document's own units,
 * never card prose, so they may travel to a search hit.
 */
export function anchorsCitedIn(text: string, documentUnits: CitedUnitUniverse | null): string[] {
  const anchors: string[] = [];
  for (const citation of resolvedAnchorCitationsIn(text, documentUnits)) {
    const { unit, firstNumber, lastNumber } = citation;
    const namedNumbers =
      lastNumber === null || lastNumber <= firstNumber
        ? [firstNumber]
        : lastNumber - firstNumber + 1 > MOST_UNITS_NAMED_BY_ONE_RANGE
          ? [firstNumber, lastNumber]
          : Array.from({ length: lastNumber - firstNumber + 1 }, (_unusedValue, offset) => firstNumber + offset);
    for (const number of namedNumbers) {
      const anchor = `${unit} ${number}`;
      if (!anchors.includes(anchor)) anchors.push(anchor);
    }
  }
  return anchors;
}
