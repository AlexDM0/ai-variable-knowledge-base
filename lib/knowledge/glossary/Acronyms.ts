import { resolveLanguagePack }          from '../../content/language/Language';
import { CORPUS_CONFIG, GLOSSARY_FILE } from '../../platform/Paths';

export interface AcronymEntry {
  abbreviation: string; // the raw first cell, e.g. "API / api"
  variants:     string[]; // normalized match keys
  meaning:      string;
  context:      string;
  section:      string;
}

/** Lowercased, dots removed, whitespace collapsed: `B.V.` must match `BV`. Both sides of every comparison go through this. */
export function normalizeAcronymKey(term: string): string {
  return term.replace(/\./g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Keys a first cell like `"ABC / ABC(→XYZ)"` answers to. Never word-split a part: a multi-word cell
 * is one key, or `"Total Cost of Ownership"` would claim `cost` and `of` as its own.
 */
function variantsOf(cell: string): string[] {
  const keys = cell
    .split('/')
    .map((part) => normalizeAcronymKey(part.replace(/\(.*?\)/g, ' ')))
    .filter((part) => part.length >= 2);
  // The whole cell too, for a slash that sits inside one term.
  const wholeCell = normalizeAcronymKey(cell);
  if (wholeCell.length >= 2 && !keys.includes(wholeCell)) keys.push(wholeCell);
  return keys;
}

/** Separate from `loadAcronyms` so a writer parses the exact bytes it read under its lock. */
export function parseAcronymEntries(markdown: string, contentLanguage: string | undefined): AcronymEntry[] {
  const glossaryHeaderLabels = resolveLanguagePack(contentLanguage).glossaryHeader;
  const isHeaderLabel = (cell: string) => glossaryHeaderLabels.some((label) => new RegExp(`^${label}$`, 'i').test(cell.trim()));
  const entries: AcronymEntry[] = [];
  let section = '';
  // A `##` inside a code fence is example text, not a section.
  let insideCodeFence = false;
  for (const rawLine of markdown.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (/^\s*(```|~~~)/.test(line)) {
      insideCodeFence = !insideCodeFence;
      continue;
    }
    if (insideCodeFence) continue;
    const headingMatch = line.match(/^##\s+(.+)/);
    if (headingMatch) {
      section = headingMatch[1]!.trim();
      continue;
    }
    const rowMatch = line.match(/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|?\s*$/);
    if (!rowMatch) continue;
    const [, abbreviation = '', meaning = '', context = ''] = rowMatch;
    if (/^:?-+:?$/.test(abbreviation.replace(/\s/g, '')) || isHeaderLabel(abbreviation)) continue; // header/separator rows (incl. :--- alignment)
    entries.push({
      abbreviation,
      variants: variantsOf(abbreviation),
      meaning:  meaning.replace(/\*\*/g, ''),
      context:  context.replace(/\*\*/g, ''),
      section,
    });
  }
  return entries;
}

/** Reads `GLOSSARY_FILE`, the same path the expansion table hashes; never spell the path a second way. */
export async function loadAcronyms(): Promise<AcronymEntry[]> {
  if (!GLOSSARY_FILE) return [];
  const glossaryFile = Bun.file(GLOSSARY_FILE);
  if (!(await glossaryFile.exists())) return [];
  return parseAcronymEntries(await glossaryFile.text(), CORPUS_CONFIG.content_language);
}

export function lookupAcronym(entries: AcronymEntry[], query: string): { exact: AcronymEntry[]; near: AcronymEntry[] } {
  const normalizedQuery = normalizeAcronymKey(query);
  const exact = entries.filter((entry) => entry.variants.includes(normalizedQuery));
  const near = exact.length
    ? []
    : entries.filter((entry) => entry.variants.some((variant) => variant.startsWith(normalizedQuery) || normalizedQuery.startsWith(variant))).slice(0, 5);
  return { exact, near };
}
