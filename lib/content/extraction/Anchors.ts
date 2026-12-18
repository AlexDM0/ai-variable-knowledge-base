/**
 * Which anchors a document has. Read from the extraction's markers rather than from the chunks,
 * because a text-less slide or scanned page has no chunk yet is still a citable place.
 */
import { extractionAbsolutePathFor } from './ExtractionFiles';

/** Every anchor a card can cite. "part N" is absent: it is a chunking fallback, not a location. */
export interface AnchorUniverse {
  numberedUnit:  'slide' | 'page' | null;
  highestNumber: number;
  sheetNames:    string[];
}

const SLIDE_MARKER = /^=== Slide (\d+) ===$/gm;
const SHEET_MARKER = /^=== Sheet: (.+) ===$/gm;

/** Precedence (slides, sheets, form-feed pages) must match `chunkExtraction`'s. */
export function anchorUniverseOfExtraction(text: string): AnchorUniverse {
  const universe: AnchorUniverse = { numberedUnit: null, highestNumber: 0, sheetNames: [] };

  const slideNumbers = [...text.matchAll(SLIDE_MARKER)].map((match) => Number(match[1]));
  if (slideNumbers.length > 0) {
    universe.numberedUnit = 'slide';
    universe.highestNumber = Math.max(...slideNumbers);
    return universe;
  }

  const sheetNames = [...text.matchAll(SHEET_MARKER)].map((match) => (match[1] ?? '').trim());
  if (sheetNames.length > 0) {
    universe.sheetNames = [...new Set(sheetNames)];
    return universe;
  }

  if (text.includes('\f')) {
    // pdftotext ends every page with a form feed; drop only the trailing one so empty interior pages keep their number.
    const pages = text.replace(/\f[ \t\r\n]*$/, '').split('\f');
    universe.numberedUnit = 'page';
    universe.highestNumber = pages.length;
    return universe;
  }

  return universe;
}

/** Where one citable anchor begins in an extraction, and how many characters its marker line takes. */
export interface AnchorPosition {
  startOffset:  number;
  /** Characters the marker line occupies; zero for a form-feed page, which has no marker to hide. */
  markerLength: number;
  /** "slide 12", "page 4", "sheet Orders". */
  label:        string;
}

/** Every citable anchor in reading order; same precedence as `anchorUniverseOfExtraction`. */
export function anchorPositionsOfExtraction(text: string): AnchorPosition[] {
  const slidePositions = [...text.matchAll(SLIDE_MARKER)].map((match) => ({
    startOffset:  match.index ?? 0,
    markerLength: match[0].length,
    label:        `slide ${Number(match[1])}`,
  }));
  if (slidePositions.length > 0) return slidePositions;

  const sheetPositions = [...text.matchAll(SHEET_MARKER)].map((match) => ({
    startOffset:  match.index ?? 0,
    markerLength: match[0].length,
    label:        `sheet ${(match[1] ?? '').trim()}`,
  }));
  if (sheetPositions.length > 0) return sheetPositions;

  if (text.includes('\f')) {
    // Same trailing-feed correction as the universe.
    const withoutTrailingFeed = text.replace(/\f[ \t\r\n]*$/, '');
    const positions: AnchorPosition[] = [{ startOffset: 0, markerLength: 0, label: 'page 1' }];
    for (let feedIndex = withoutTrailingFeed.indexOf('\f'); feedIndex !== -1; feedIndex = withoutTrailingFeed.indexOf('\f', feedIndex + 1)) {
      positions.push({ startOffset: feedIndex + 1, markerLength: 0, label: `page ${positions.length + 1}` });
    }
    return positions;
  }

  return [];
}

export async function anchorUniverseOf(relativeDocumentPath: string): Promise<AnchorUniverse | null> {
  const extractionFile = Bun.file(extractionAbsolutePathFor(relativeDocumentPath));
  if (!(await extractionFile.exists())) return null;
  return anchorUniverseOfExtraction(await extractionFile.text());
}

/**
 * The lookup key for a universe: lower case, since a card may spell a path in different casing from
 * the filesystem. The lint and the index must share this rule.
 */
export function anchorUniverseKeyOf(relativeDocumentPath: string): string {
  return relativeDocumentPath.toLowerCase();
}

/** Reads each extraction once per run; caches the pending promise so concurrent lookups share it. */
export function createAnchorUniverseCache(): (relativeDocumentPath: string) => Promise<AnchorUniverse | null> {
  const universeByDocumentKey = new Map<string, Promise<AnchorUniverse | null>>();
  return (relativeDocumentPath: string) => {
    const documentKey = anchorUniverseKeyOf(relativeDocumentPath);
    let pendingUniverse = universeByDocumentKey.get(documentKey);
    if (!pendingUniverse) {
      pendingUniverse = anchorUniverseOf(relativeDocumentPath);
      universeByDocumentKey.set(documentKey, pendingUniverse);
    }
    return pendingUniverse;
  };
}

/** Does the text right after "sheet"/"tabblad" name one of the document's worksheets? */
export function namesAKnownSheet(citedName: string, sheetNames: string[]): boolean {
  const normalized = sheetNames.map((name) => name.toLowerCase());
  // "Orders!A1": the part before the "!" is the sheet.
  const withoutCellReference = citedName.split('!')[0] ?? '';
  const words = withoutCellReference.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;

  // Names may contain spaces, so try growing prefixes; "Sheet1" arrives as "1". Names are tried
  // before the ordinal reading so a sheet called "2024" resolves as itself.
  for (let wordCount = 1; wordCount <= Math.min(5, words.length); wordCount++) {
    const candidate = words.slice(0, wordCount).join(' ').replace(/^[^\w]+|[^\w&/-]+$/g, '').toLowerCase();
    if (normalized.includes(candidate) || normalized.includes(`sheet${candidate}`)) return true;
  }

  // Otherwise a bare number is an ordinal ("tabblad 2" = the second worksheet).
  const ordinal = Number(words[0]);
  if (/^\d+$/.test(words[0]!) && ordinal >= 1) return ordinal <= sheetNames.length;
  return false;
}
