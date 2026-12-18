/** Reports abbreviation candidates the glossary lacks; it never writes the glossary — the meaning is a reader's call. */
import { join }                                            from 'path';
import { extractionAbsolutePathFor }                       from '../../content/extraction/ExtractionFiles';
import { resolveLanguagePack }                             from '../../content/language/Language';
import { isDocumentAllowed, loadSourceLabels }             from '../../corpus/SourceLabels';
import { EXTRACTION_TEXT_BASENAME, walkExtractionFolders } from '../../platform/ExtractionLayout';
import { CORPUS_CONFIG }                                   from '../../platform/Paths';
import { toPosixPath }                                     from '../../platform/Platform';
import { loadAcronyms, normalizeAcronymKey }               from './Acronyms';

const ACRONYM_TOKEN = /\b[A-Z][A-Z0-9&/.]{1,5}\b/g;
/** "ABC (Advanced Basic Computing)" */
const DEFINITION_AFTER = /\b([A-Z][A-Z0-9&/.]{1,5})\s*\(([A-Za-z][^)]{3,79})\)/g;
/** "Advanced Basic Computing (ABC)" */
const DEFINITION_BEFORE = /((?:[\w'’-]+[ -]){1,6})\(([A-Z][A-Z0-9&/.]{1,5})\)/g;

const ROMAN_NUMERAL = /^[IVXLCDM]+$/;
const COMMON_ALL_CAPS = new Set(['OK', 'NB', 'FAQ', 'TODO', 'FYI', 'ASAP', 'AKA', 'ETC', 'VS', 'PS', 'URL', 'PDF', 'HTML', 'EN', 'NL', 'III']);

export class MissingExtractionError extends Error {}

export interface AcronymCandidate {
  term:        string;
  occurrences: number;
  documents:   string[];
  snippet:     string; // one short line of context around the first occurrence
  meaningHint: string | null; // spelled-out form found by a definition pattern — a hint, not a meaning
}

function isPlausibleAcronym(term: string): boolean {
  if (term.length < 2 || term.length > 6) return false;
  if (!/[A-Z]/.test(term)) return false;
  if (ROMAN_NUMERAL.test(term)) return false;
  return !COMMON_ALL_CAPS.has(term);
}

const SHOUTING_DOCUMENT_UPPER_CASE_SHARE = 0.6;
const SMALLEST_MEASURABLE_LETTER_COUNT = 40;

function isPredominantlyUpperCase(text: string): boolean {
  const letters = text.replace(/[^A-Za-z]/g, '');
  if (letters.length < SMALLEST_MEASURABLE_LETTER_COUNT) return false;
  return letters.replace(/[^A-Z]/g, '').length / letters.length > SHOUTING_DOCUMENT_UPPER_CASE_SHARE;
}

/** A heading in caps makes every word look like an acronym. */
function isShoutingLine(line: string): boolean {
  const letters = line.replace(/[^A-Za-z]/g, '');
  if (letters.length < 8 || line.trim().split(/\s+/).length < 3) return false;
  return letters.replace(/[^A-Z]/g, '').length / letters.length > 0.8;
}

const LONGEST_SKIPPED_WORDS = 3;

/** A lowercase little word an abbreviation may leave out ("of", "en", "voor"). */
function isSkippableWord(word: string): boolean {
  const letters = word.replace(/[^\p{L}]/gu, '');
  return letters.length > 0 && letters.length <= 4 && letters[0]! === letters[0]!.toLowerCase();
}

/** The guard against reporting bracketed prose as a definition: every letter must be a word's initial, in order. */
function initialsSpellOut(phrase: string, term: string): boolean {
  const letters = term.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (letters.length < 2) return false;
  const words = phrase
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[\s/-]+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
  if (!words.length) return false;
  const initialOf = (word: string) => (word.match(/[\p{L}\p{N}]/u)?.[0] ?? '').toUpperCase();

  // Not greedy: in "Total Cost of Ownership" the "of" would consume the O that "Ownership" needs.
  const attempted = new Set<string>();
  const matchesFrom = (wordIndex: number, letterIndex: number, skippedWords: number): boolean => {
    if (wordIndex === words.length) return letterIndex === letters.length;
    const stateKey = `${wordIndex}:${letterIndex}:${skippedWords}`;
    if (attempted.has(stateKey)) return false;
    attempted.add(stateKey);
    const word = words[wordIndex]!;
    if (letterIndex < letters.length && initialOf(word) === letters[letterIndex] && matchesFrom(wordIndex + 1, letterIndex + 1, skippedWords)) return true;
    // The last word must be a matched one, never a skipped "of".
    if (wordIndex === words.length - 1) return false;
    return skippedWords < LONGEST_SKIPPED_WORDS && isSkippableWord(word) && matchesFrom(wordIndex + 1, letterIndex, skippedWords + 1);
  };
  return matchesFrom(0, 0, 0);
}

function spelledOutBefore(precedingWords: string, term: string): string | null {
  const letters = term.replace(/[^A-Za-z0-9]/g, '');
  const words = precedingWords.trim().split(/\s+/).filter(Boolean);
  if (letters.length < 2) return null;
  for (let windowSize = letters.length; windowSize <= Math.min(words.length, letters.length + LONGEST_SKIPPED_WORDS); windowSize++) {
    const candidate = words.slice(words.length - windowSize);
    if (initialsSpellOut(candidate.join(' '), term)) return candidate.join(' ');
  }
  return null;
}

interface CandidateAccumulator {
  occurrences: number;
  documents:   Set<string>;
  snippet:     string;
  meaningHint: string | null;
}

/** `skipMissing` is for batch callers; a caller naming one document wants `MissingExtractionError` instead. */
export async function scanForAcronymCandidates(
  relativeDocumentPaths?: string[],
  options: { skipMissing?: boolean } = {},
): Promise<{ candidates: AcronymCandidate[]; documentsScanned: number }> {
  const knownVariants = new Set((await loadAcronyms()).flatMap((entry) => entry.variants));
  const shoutedStopwords = new Set(resolveLanguagePack(CORPUS_CONFIG.content_language).stopwords.map((stopword) => stopword.toUpperCase()));
  const isInGlossary = (term: string) => knownVariants.has(normalizeAcronymKey(term));

  const extractions: { extractionFile: string; documentPath: string }[] = [];
  if (relativeDocumentPaths) {
    for (const relativeDocumentPath of relativeDocumentPaths) {
      const extractionFile = extractionAbsolutePathFor(relativeDocumentPath);
      if (await Bun.file(extractionFile).exists()) extractions.push({ extractionFile, documentPath: toPosixPath(relativeDocumentPath) });
      else if (!options.skipMissing)
        throw new MissingExtractionError(
          `no extraction for ${toPosixPath(relativeDocumentPath)} — nothing to scan.\n` +
            '  Either the document has not been synced yet, or its extraction failed (see the output of `vkb sync`).\n' +
            '  The cause must be fixed before this document can be processed; the next `vkb sync` retries it.',
        );
    }
  } else {
    for (const { folder, relativeDocumentPath } of walkExtractionFolders()) {
      extractions.push({ extractionFile: join(folder, EXTRACTION_TEXT_BASENAME), documentPath: relativeDocumentPath });
    }
  }

  const accumulatorByTerm = new Map<string, CandidateAccumulator>();
  const record = (term: string, documentPath: string, line: string, meaningHint: string | null) => {
    let accumulator = accumulatorByTerm.get(term);
    if (!accumulator) {
      accumulator = {
        occurrences: 0, documents: new Set(), snippet: Array.from(line.trim().replace(/\s+/g, ' ')).slice(0, 180).join(''), meaningHint: null 
      };
      accumulatorByTerm.set(term, accumulator);
    }
    accumulator.occurrences++;
    accumulator.documents.add(documentPath);
    if (meaningHint && !accumulator.meaningHint) {
      accumulator.meaningHint = meaningHint;
      accumulator.snippet = Array.from(line.trim().replace(/\s+/g, ' ')).slice(0, 180).join('');
    }
  };

  // An ignored document's extraction can outlive a labels edit until the next sync; its terms must
  // never reach the glossary.
  const sourceLabels = await loadSourceLabels();

  for (const { extractionFile, documentPath } of extractions.sort((first, second) => (first.documentPath < second.documentPath ? -1 : 1))) {
    if (!isDocumentAllowed(sourceLabels, documentPath)) continue;
    // A folder can hold a sidecar and no text.
    const text = await Bun.file(extractionFile).text().catch(() => '');
    // An uppercase stopword is dropped only if this document also writes it in lower case: `IT`,
    // `OM` and `PER` are real abbreviations too.
    const termsAlsoWrittenInLowerCase = new Set<string>();
    for (const word of text.match(/\b[A-Za-z][A-Za-z0-9&/.]{1,5}\b/g) ?? []) {
      if (word !== word.toUpperCase()) termsAlsoWrittenInLowerCase.add(word.toUpperCase());
    }
    // In an all-caps document that test says nothing, so every stopword is dropped (a known loss of OM/IT there).
    const documentShoutsThroughout = isPredominantlyUpperCase(text);
    const isKnown = (term: string) =>
      isInGlossary(term) || (shoutedStopwords.has(term) && (documentShoutsThroughout || termsAlsoWrittenInLowerCase.has(term)));

    for (const line of text.split('\n')) {
      if (!line.trim() || isShoutingLine(line)) continue;
      const meaningHintByTerm = new Map<string, string>();
      for (const match of line.matchAll(DEFINITION_AFTER)) {
        const term = match[1]!.replace(/\.+$/, '');
        const spelledOut = match[2]!.trim();
        if (spelledOut.split(/\s+/).length >= 2 && initialsSpellOut(spelledOut, term)) meaningHintByTerm.set(term, spelledOut);
      }
      for (const match of line.matchAll(DEFINITION_BEFORE)) {
        const term = match[2]!.replace(/\.+$/, '');
        const spelledOut = spelledOutBefore(match[1]!, term);
        if (spelledOut) meaningHintByTerm.set(term, spelledOut);
      }
      for (const match of line.matchAll(ACRONYM_TOKEN)) {
        const term = match[0]!.replace(/\.+$/, '');
        if (!isPlausibleAcronym(term) || isKnown(term)) continue;
        record(term, documentPath, line, meaningHintByTerm.get(term) ?? null);
      }
    }
  }

  const candidates = [...accumulatorByTerm.entries()]
    .map(([term, accumulator]) => ({
      term,
      occurrences: accumulator.occurrences,
      documents:   [...accumulator.documents].sort(),
      snippet:     accumulator.snippet,
      meaningHint: accumulator.meaningHint,
    }))
    .sort((left, right) => right.occurrences - left.occurrences || left.term.localeCompare(right.term));
  return { candidates, documentsScanned: extractions.length };
}
