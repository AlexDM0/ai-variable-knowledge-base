/**
 * The glossary compiled into query expansions. A stage rather than part of `buildIndex` because the
 * glossary changes without any document changing; it is refreshed against its own fingerprints.
 */
import type { AcronymEntry }                   from '../knowledge/glossary/Acronyms';
import type { Bm25Index }                      from '../knowledge/search/Bm25';
import type { ExpansionFingerprints }          from '../knowledge/search/ExpansionTableFile';
import { QueryExpansionUtil }                  from '../knowledge/search/util/QueryExpansionUtil';
import type { ExpansionEntry, ExpansionTable } from '../knowledge/search/util/QueryExpansionUtil';

/**
 * The raw spellings a glossary's first cell offers, parenthesised notes dropped, plus the whole cell
 * (a separator can occur inside one term, like `I/O`). Deliberately not lower-cased: the tokenizer
 * decides stopwords case-sensitively so that `IT` or `AS` survive as terms.
 */
function rawAbbreviationFormsOf(abbreviationCell: string): string[] {
  const withoutNotes = (form: string) => form.replace(/\(.*?\)/g, ' ').trim();
  const forms = abbreviationCell
    .split(/[/,]/)
    .map(withoutNotes)
    .filter((form) => form.length > 0);
  const wholeCell = withoutNotes(abbreviationCell);
  if (wholeCell.length > 0 && !forms.includes(wholeCell)) forms.push(wholeCell);
  return forms;
}

/** One side of a row: the text a reader might type, and the tokens the index would give it. */
interface ExpansionSide {
  label:  string;
  tokens: string[];
}

/**
 * A cell's distinct index tokens in written order, parenthesised note dropped. Duplicates would
 * dilute the weight, which is divided by the token count.
 */
function tokensOfCell(cell: string, tokenizeForIndex: (text: string) => string[]): string[] {
  return [...new Set(tokenizeForIndex(cell.replace(/\(.*?\)/g, ' ')))];
}

/**
 * `tokenizeForIndex` must be `queryTokensFor` bound to the index the table is read beside; keys under
 * any other tokenizer never match a query. Skipped: a side with no tokens, a row whose sides tokenize
 * identically, and a key longer than `MAXIMUM_PHRASE_TOKENS`. Rows sharing a key all stand.
 */
export function buildExpansionTable(
  entries: AcronymEntry[],
  tokenizeForIndex: (text: string) => string[],
  fingerprints: ExpansionFingerprints,
): ExpansionTable {
  const entriesByKey = new Map<string, ExpansionEntry[]>();
  const seenPerKey = new Map<string, Set<string>>();

  const record = (from: ExpansionSide, to: ExpansionSide) => {
    const key = QueryExpansionUtil.expansionKeyOf(from.tokens);
    if (from.tokens.length > QueryExpansionUtil.MAXIMUM_PHRASE_TOKENS) return;
    // JSON rather than a joined string, because any separator character may occur in a label.
    const identity = JSON.stringify([to.label, to.tokens]);
    const seen = seenPerKey.get(key) ?? new Set<string>();
    if (seen.has(identity)) return;
    seen.add(identity);
    seenPerKey.set(key, seen);
    const forThisKey = entriesByKey.get(key) ?? [];
    forThisKey.push({
      tokens: to.tokens,
      // The glossary weight is for the whole expansion, so a multi-token meaning cannot outscore the literal.
      weight: QueryExpansionUtil.GLOSSARY_WEIGHT / to.tokens.length,
      reason: 'glossary',
      label:  to.label,
    });
    entriesByKey.set(key, forThisKey);
  };

  for (const entry of entries) {
    const meaning: ExpansionSide = { label: entry.meaning.trim(), tokens: tokensOfCell(entry.meaning, tokenizeForIndex) };
    if (meaning.tokens.length === 0) continue;
    const meaningKey = QueryExpansionUtil.expansionKeyOf(meaning.tokens);
    const abbreviationLabel = entry.abbreviation.trim();
    for (const rawForm of rawAbbreviationFormsOf(entry.abbreviation)) {
      const abbreviation: ExpansionSide = { label: abbreviationLabel, tokens: tokensOfCell(rawForm, tokenizeForIndex) };
      if (abbreviation.tokens.length === 0) continue;
      if (QueryExpansionUtil.expansionKeyOf(abbreviation.tokens) === meaningKey) continue;
      record(abbreviation, meaning);
      record(meaning, abbreviation);
    }
  }

  const sortedEntries: Record<string, ExpansionEntry[]> = {};
  for (const key of [...entriesByKey.keys()].sort()) sortedEntries[key] = entriesByKey.get(key)!;
  return {
    version:         1,
    glossarySha256:  fingerprints.glossarySha256,
    tokenizerSha256: fingerprints.tokenizerSha256,
    entries:         sortedEntries,
  };
}

/**
 * A corpus with no glossary gets `null` and has any stored table deleted, or a removed glossary would
 * go on expanding queries. Prints only when it rebuilt.
 */
export async function ensureExpansionTable(index: Bm25Index): Promise<ExpansionTable | null> {
  const {
    expansionFingerprintsFor, readExpansionTableIfCurrent, removeExpansionTable, writeExpansionTable,
  } = await import('../knowledge/search/ExpansionTableFile');
  const fingerprints = await expansionFingerprintsFor(index);
  if (fingerprints.glossarySha256 === '') {
    await removeExpansionTable();
    return null;
  }
  const storedTable = await readExpansionTableIfCurrent(index);
  if (storedTable) return storedTable;

  const { loadAcronyms } = await import('../knowledge/glossary/Acronyms');
  const { queryTokensFor } = await import('../knowledge/search/Bm25');
  const table = buildExpansionTable(await loadAcronyms(), (text) => queryTokensFor(index, text), fingerprints);
  await writeExpansionTable(table);
  console.log(`Glossary expansions rebuilt: ${Object.keys(table.entries).length} entries.`);
  return table;
}
