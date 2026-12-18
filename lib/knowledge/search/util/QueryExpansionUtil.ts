/**
 * Which extra tokens a query may carry, and at what weight, so an exact match always outranks what
 * vkb added: glossary spellings, then (only for a literal with no indexed document) a suffix-stripped
 * form or, failing that, a compound split into two indexed halves.
 */

/** Why a token is in the expanded query when the reader did not type it. */
export type ExpansionReason = 'glossary' | 'suffix' | 'compound';

/** One glossary-derived expansion: the tokens to add and where they came from. */
export interface ExpansionEntry {
  /** Index-tokenized form of the other spelling, e.g. `['algemene', 'verordening', 'gegevensbescherming']`. */
  tokens: string[];
  /** The weight of each of `tokens`: `GLOSSARY_WEIGHT` shared across them. */
  weight: number;
  reason: 'glossary';
  /** The glossary cell the tokens came from, verbatim, for the `expanded:` line a reader sees. */
  label:  string;
}

/** The compiled glossary, keyed on `expansionKeyOf(tokens)` of the spelling a query might contain. */
export interface ExpansionTable {
  version:         1;
  /** SHA-256 hex of the glossary file's bytes; the empty string when the corpus has no glossary. */
  glossarySha256:  string;
  /** SHA-256 hex of the index's stopword list, so a re-tokenized index invalidates the keys. */
  tokenizerSha256: string;
  entries:         Record<string, ExpansionEntry[]>;
}

/** One term of the query as BM25 will score it: the literal at 1.0, anything added at less. */
export interface WeightedQueryToken {
  token:         string;
  weight:        number;
  /** Absent on a literal. On an expansion: the query spelling it was derived from (a key or a token). */
  expandedFrom?: string;
  reason?:       ExpansionReason;
  /** Glossary only: the cell text, for display. */
  label?:        string;
}

/** The expanded query, plus the additions on their own so a caller can print what it did. */
export interface QueryExpansion {
  /** Every token BM25 scores — literals first, then additions — each token once, highest weight wins. */
  tokens:     WeightedQueryToken[];
  /** The non-literal subset of `tokens`, in the order they were added. Empty means "nothing added". */
  expansions: WeightedQueryToken[];
}

/** Whether any document in the index contains this token. */
export type IsIndexedTerm = (token: string) => boolean;

export const QueryExpansionUtil = {
  /** What the reader typed. Nothing added may reach this. */
  LITERAL_WEIGHT:              1,
  /**
   * The weight of a whole glossary expansion, shared across its tokens, so a multi-token meaning
   * cannot outrank an otherwise identical exact match.
   */
  GLOSSARY_WEIGHT:             0.5,
  /** A guess about an unmatched token — inflection stripped or compound split. */
  FALLBACK_WEIGHT:             0.35,
  /** Longest glossary phrase the query is scanned for, in tokens. */
  MAXIMUM_PHRASE_TOKENS:       4,
  /** Tried in this order; the first suffix that leaves an indexed term wins. Longest first. */
  STRIPPABLE_SUFFIXES:         ['ing', 'en', 's', 'e'] as readonly string[],
  /** A stripped form shorter than this is not retried (`es` → `e` is noise, not a stem). */
  MINIMUM_STRIPPED_CHARS:      3,
  /** Each half of a compound split must be at least this long. */
  MINIMUM_COMPOUND_PART_CHARS: 4,

  /** The table key for a tokenized spelling: the tokens, space-joined. */
  expansionKeyOf(tokens: readonly string[]): string {
    return tokens.join(' ');
  },

  /**
   * The unmatched token with one inflectional suffix removed, when that leaves an indexed term of
   * at least `MINIMUM_STRIPPED_CHARS`; otherwise null. Suffixes are tried in `STRIPPABLE_SUFFIXES`
   * order and the first acceptance wins.
   */
  suffixStrippedCandidate(token: string, isIndexedTerm: IsIndexedTerm): string | null {
    for (const suffix of QueryExpansionUtil.STRIPPABLE_SUFFIXES) {
      if (!token.endsWith(suffix)) continue;
      const stripped = token.slice(0, token.length - suffix.length);
      if (stripped.length < QueryExpansionUtil.MINIMUM_STRIPPED_CHARS) continue;
      if (isIndexedTerm(stripped)) return stripped;
    }
    return null;
  },

  /**
   * The unmatched token split into two indexed halves of at least `MINIMUM_COMPOUND_PART_CHARS`
   * each, or null. The split nearest the middle wins; at equal distance the longer left half does.
   */
  compoundSplitCandidate(token: string, isIndexedTerm: IsIndexedTerm): [string, string] | null {
    const minimum = QueryExpansionUtil.MINIMUM_COMPOUND_PART_CHARS;
    let best: [string, string] | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let splitAt = minimum; splitAt <= token.length - minimum; splitAt++) {
      const left = token.slice(0, splitAt);
      const right = token.slice(splitAt);
      if (!isIndexedTerm(left) || !isIndexedTerm(right)) continue;
      const distance = Math.abs(splitAt * 2 - token.length);
      if (distance < bestDistance || (distance === bestDistance && best !== null && left.length > best[0].length)) {
        best = [left, right];
        bestDistance = distance;
      }
    }
    return best;
  },

  /**
   * Literals at `LITERAL_WEIGHT`; glossary phrases matched longest first; then, for each unindexed
   * literal, a suffix strip or else a compound split at `FALLBACK_WEIGHT`. A literal is never demoted
   * and a repeated addition keeps its highest weight.
   *
   * Phrase windows slide over the query as written, not the deduplicated literals: deduplication
   * would put words side by side that the reader never wrote together.
   */
  expandQueryTokens(
    queryTokens: readonly string[],
    table: ExpansionTable | null,
    isIndexedTerm: IsIndexedTerm,
    fallbacksEnabled = true,
  ): QueryExpansion {
    const literals = [...new Set(queryTokens)];
    const literalSet = new Set(literals);
    const additions = new Map<string, WeightedQueryToken>();
    const add = (candidate: WeightedQueryToken) => {
      if (literalSet.has(candidate.token)) return;
      const existing = additions.get(candidate.token);
      if (existing && existing.weight >= candidate.weight) return;
      additions.set(candidate.token, candidate);
    };

    if (table) {
      const longest = Math.min(QueryExpansionUtil.MAXIMUM_PHRASE_TOKENS, queryTokens.length);
      for (let length = longest; length >= 1; length--) {
        for (let start = 0; start + length <= queryTokens.length; start++) {
          const key = QueryExpansionUtil.expansionKeyOf(queryTokens.slice(start, start + length));
          const entries = table.entries[key];
          if (!entries) continue;
          for (const entry of entries) {
            for (const token of entry.tokens) {
              add({
                token, weight: entry.weight, expandedFrom: key, reason: entry.reason, label: entry.label
              });
            }
          }
        }
      }
    }

    for (const literal of fallbacksEnabled ? literals : []) {
      if (isIndexedTerm(literal)) continue;
      const stripped = QueryExpansionUtil.suffixStrippedCandidate(literal, isIndexedTerm);
      if (stripped !== null) {
        add({
          token: stripped, weight: QueryExpansionUtil.FALLBACK_WEIGHT, expandedFrom: literal, reason: 'suffix'
        });
        continue;
      }
      const halves = QueryExpansionUtil.compoundSplitCandidate(literal, isIndexedTerm);
      if (halves === null) continue;
      for (const half of halves) {
        add({
          token: half, weight: QueryExpansionUtil.FALLBACK_WEIGHT, expandedFrom: literal, reason: 'compound'
        });
      }
    }

    const expansions = [...additions.values()];
    return {
      tokens: [...literals.map((token) => ({ token, weight: QueryExpansionUtil.LITERAL_WEIGHT })), ...expansions],
      expansions,
    };
  },
};
