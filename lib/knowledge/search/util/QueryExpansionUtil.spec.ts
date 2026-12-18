import { describe, expect, test } from 'bun:test';

import {
  QueryExpansionUtil,
  type ExpansionEntry,
  type ExpansionTable,
  type IsIndexedTerm
} from './QueryExpansionUtil';

function indexHolding(...indexedTerms: string[]): IsIndexedTerm {
  const vocabulary = new Set(indexedTerms);
  return (token: string) => vocabulary.has(token);
}

const INDEX_HOLDING_NOTHING: IsIndexedTerm = () => false;
const INDEX_HOLDING_EVERYTHING: IsIndexedTerm = () => true;

/** Weights are stated per entry, not derived: sharing a weight across tokens is the compiler's job. */
function glossaryTable(entriesByKey: Record<string, { tokens: string[]; label: string; weight?: number }[]>): ExpansionTable {
  const entries: Record<string, ExpansionEntry[]> = {};
  for (const [key, statedEntries] of Object.entries(entriesByKey)) {
    entries[key] = statedEntries.map((statedEntry) => ({
      tokens: statedEntry.tokens,
      weight: statedEntry.weight ?? QueryExpansionUtil.GLOSSARY_WEIGHT,
      reason: 'glossary' as const,
      label:  statedEntry.label,
    }));
  }
  return {
    version: 1, glossarySha256: 'a'.repeat(64), tokenizerSha256: 'b'.repeat(64), entries
  };
}

const weightOf = (expansion: ReturnType<typeof QueryExpansionUtil.expandQueryTokens>, token: string): number | undefined =>
  expansion.tokens.find((queryToken) => queryToken.token === token)?.weight;

describe('the literal a reader typed', () => {
  test('carries LITERAL_WEIGHT and is deduplicated', () => {
    const expansion = QueryExpansionUtil.expandQueryTokens(['klant', 'klant', 'budget'], null, INDEX_HOLDING_EVERYTHING);
    expect(expansion.tokens.map((queryToken) => queryToken.token)).toEqual(['klant', 'budget']);
    expect(expansion.tokens.every((queryToken) => queryToken.weight === QueryExpansionUtil.LITERAL_WEIGHT)).toBe(true);
    expect(expansion.expansions).toEqual([]);
  });

  test('is never demoted by an expansion that names it', () => {
    const table = glossaryTable({ klant: [{ tokens: ['klant', 'afnemer'], label: 'klant / afnemer' }] });
    const expansion = QueryExpansionUtil.expandQueryTokens(['klant'], table, INDEX_HOLDING_EVERYTHING);
    expect(weightOf(expansion, 'klant')).toBe(QueryExpansionUtil.LITERAL_WEIGHT);
    expect(weightOf(expansion, 'afnemer')).toBe(QueryExpansionUtil.GLOSSARY_WEIGHT);
    expect(expansion.expansions.map((queryToken) => queryToken.token), 'only the addition is reported as one').toEqual(['afnemer']);
  });
});

describe('glossary phrases', () => {
  test('are matched in every window of every length, longest first', () => {
    const table = glossaryTable({
      'algemene verordening gegevensbescherming': [{ tokens: ['avg'], label: 'Algemene Verordening Gegevensbescherming' }],
      gegevensbescherming:                        [{ tokens: ['privacy'], label: 'gegevensbescherming' }],
    });
    const expansion = QueryExpansionUtil.expandQueryTokens(['algemene', 'verordening', 'gegevensbescherming'], table, INDEX_HOLDING_EVERYTHING);
    expect(
      expansion.expansions.map((queryToken) => queryToken.token),
      'the three-token window is tried before the one-token window inside it',
    ).toEqual(['avg', 'privacy']);
  });

  test('are scanned up to MAXIMUM_PHRASE_TOKENS and no further', () => {
    const fiveTokenQuery = ['een', 'twee', 'drie', 'vier', 'vijf'];
    const table = glossaryTable({
      'een twee drie vier vijf': [{ tokens: ['tellen'], label: 'the five-token key' }],
      'een twee drie vier':      [{ tokens: ['vieren'], label: 'the four-token key' }],
    });
    const expansion = QueryExpansionUtil.expandQueryTokens(fiveTokenQuery, table, INDEX_HOLDING_EVERYTHING);
    expect(QueryExpansionUtil.MAXIMUM_PHRASE_TOKENS).toBe(4);
    expect(expansion.expansions.map((queryToken) => queryToken.token), 'the longer key is never looked up').toEqual(['vieren']);
  });

  test('record the key they came from, the reason and the cell text', () => {
    const table = glossaryTable({ avg: [{ tokens: ['algemene', 'verordening', 'gegevensbescherming'], label: 'Algemene Verordening Gegevensbescherming' }] });
    const expansion = QueryExpansionUtil.expandQueryTokens(['avg'], table, INDEX_HOLDING_EVERYTHING);
    expect(expansion.expansions).toEqual([
      {
        token: 'algemene', weight: 0.5, expandedFrom: 'avg', reason: 'glossary', label: 'Algemene Verordening Gegevensbescherming'
      },
      {
        token: 'verordening', weight: 0.5, expandedFrom: 'avg', reason: 'glossary', label: 'Algemene Verordening Gegevensbescherming'
      },
      {
        token: 'gegevensbescherming', weight: 0.5, expandedFrom: 'avg', reason: 'glossary', label: 'Algemene Verordening Gegevensbescherming'
      },
    ]);
  });

  test('are scanned over the query as written, never over the deduplicated literals', () => {
    const table = glossaryTable({
      'baten overzicht': [{ tokens: ['batenoverzicht'], label: 'a phrase the query never wrote' }],
      'kosten baten':    [{ tokens: ['kostenbaten'], label: 'a phrase the query did write' }],
    });
    const expansion = QueryExpansionUtil.expandQueryTokens(
      ['kosten', 'baten', 'kosten', 'overzicht'],
      table,
      INDEX_HOLDING_EVERYTHING,
    );
    expect(expansion.expansions.map((queryToken) => queryToken.token), 'only the window that occurs').toEqual(['kostenbaten']);
    expect(expansion.tokens.map((queryToken) => queryToken.token), 'and the scored tokens are still deduplicated')
      .toEqual(['kosten', 'baten', 'overzicht', 'kostenbaten']);
  });

  test('a window may still be longer than the distinct tokens it is made of', () => {
    const table = glossaryTable({ 'kosten baten kosten': [{ tokens: ['heenenweer'], label: 'a three-token key over two words' }] });
    const expansion = QueryExpansionUtil.expandQueryTokens(['kosten', 'baten', 'kosten'], table, INDEX_HOLDING_EVERYTHING);
    expect(expansion.expansions.map((queryToken) => queryToken.token)).toEqual(['heenenweer']);
  });

  test('a token named twice keeps the higher weight, whichever entry named it first', () => {
    const higherLast = glossaryTable({
      alpha: [{ tokens: ['gedeeld'], label: 'the low one', weight: 0.2 }],
      beta:  [{ tokens: ['gedeeld'], label: 'the high one', weight: 0.8 }],
    });
    const higherFirst = glossaryTable({
      alpha: [{ tokens: ['gedeeld'], label: 'the high one', weight: 0.8 }],
      beta:  [{ tokens: ['gedeeld'], label: 'the low one', weight: 0.2 }],
    });
    for (const [description, table] of [['higher named last', higherLast], ['higher named first', higherFirst]] as const) {
      const expansion = QueryExpansionUtil.expandQueryTokens(['alpha', 'beta'], table, INDEX_HOLDING_EVERYTHING);
      expect(expansion.expansions.length, `${description}: one token, once`).toBe(1);
      expect(expansion.expansions[0]?.weight, `${description}: the higher weight stands`).toBe(0.8);
      expect(expansion.expansions[0]?.label).toBe('the high one');
    }
  });
});

describe('suffixStrippedCandidate', () => {
  test('strips the declared suffixes, in the declared order', () => {
    expect(QueryExpansionUtil.STRIPPABLE_SUFFIXES).toEqual(['ing', 'en', 's', 'e']);
    expect(QueryExpansionUtil.suffixStrippedCandidate('meting', indexHolding('met'))).toBe('met');
    expect(QueryExpansionUtil.suffixStrippedCandidate('klanten', indexHolding('klant'))).toBe('klant');
    expect(QueryExpansionUtil.suffixStrippedCandidate('klants', indexHolding('klant'))).toBe('klant');
    expect(QueryExpansionUtil.suffixStrippedCandidate('klante', indexHolding('klant'))).toBe('klant');
  });

  test('refuses a stripped form the index does not hold', () => {
    expect(QueryExpansionUtil.suffixStrippedCandidate('klanten', indexHolding('afnemer'))).toBeNull();
  });

  test('refuses a stripped form shorter than MINIMUM_STRIPPED_CHARS', () => {
    expect(QueryExpansionUtil.MINIMUM_STRIPPED_CHARS).toBe(3);
    expect(QueryExpansionUtil.suffixStrippedCandidate('abs', INDEX_HOLDING_EVERYTHING)).toBeNull();
    expect(QueryExpansionUtil.suffixStrippedCandidate('abcs', INDEX_HOLDING_EVERYTHING), 'three characters is enough').toBe('abc');
  });
});

describe('compoundSplitCandidate', () => {
  test('splits into two indexed halves', () => {
    expect(QueryExpansionUtil.compoundSplitCandidate('kostenoverzicht', indexHolding('kosten', 'overzicht'))).toEqual(['kosten', 'overzicht']);
  });

  test('refuses a half the index does not hold', () => {
    expect(QueryExpansionUtil.compoundSplitCandidate('kostenoverzicht', indexHolding('kosten'))).toBeNull();
    expect(QueryExpansionUtil.compoundSplitCandidate('kostenoverzicht', indexHolding('overzicht'))).toBeNull();
  });

  test('refuses a half shorter than MINIMUM_COMPOUND_PART_CHARS', () => {
    expect(QueryExpansionUtil.MINIMUM_COMPOUND_PART_CHARS).toBe(4);
    expect(QueryExpansionUtil.compoundSplitCandidate('abcdefg', indexHolding('abc', 'defg'))).toBeNull();
  });

  test('takes the split nearest the middle when several qualify', () => {
    const thirteenCharacters = 'aaaabbbbccccc';
    const vocabulary = indexHolding('aaaa', 'bbbbccccc', 'aaaabbbb', 'ccccc');
    // 4/9 sits five characters off the middle, 8/5 sits three off.
    expect(QueryExpansionUtil.compoundSplitCandidate(thirteenCharacters, vocabulary)).toEqual(['aaaabbbb', 'ccccc']);
  });

  test('breaks a tie in favour of the longer left half', () => {
    const twelveCharacters = 'aaaabbbbcccc';
    const vocabulary = indexHolding('aaaa', 'bbbbcccc', 'aaaabbbb', 'cccc');
    expect(QueryExpansionUtil.compoundSplitCandidate(twelveCharacters, vocabulary)).toEqual(['aaaabbbb', 'cccc']);
  });
});

describe('the fallbacks inside expandQueryTokens', () => {
  test('fire on nothing the index already matches', () => {
    const expansion = QueryExpansionUtil.expandQueryTokens(['klanten'], null, indexHolding('klanten', 'klant'));
    expect(expansion.expansions).toEqual([]);
  });

  test('report the suffix stripping they did', () => {
    const expansion = QueryExpansionUtil.expandQueryTokens(['klanten'], null, indexHolding('klant'));
    expect(expansion.expansions).toEqual([{
      token: 'klant', weight: QueryExpansionUtil.FALLBACK_WEIGHT, expandedFrom: 'klanten', reason: 'suffix'
    }]);
    expect(expansion.tokens.map((queryToken) => queryToken.token), 'literals first, then the addition').toEqual(['klanten', 'klant']);
  });

  test('report the compound split they did', () => {
    const expansion = QueryExpansionUtil.expandQueryTokens(['kostenoverzicht'], null, indexHolding('kosten', 'overzicht'));
    expect(expansion.expansions).toEqual([
      {
        token: 'kosten', weight: QueryExpansionUtil.FALLBACK_WEIGHT, expandedFrom: 'kostenoverzicht', reason: 'compound'
      },
      {
        token: 'overzicht', weight: QueryExpansionUtil.FALLBACK_WEIGHT, expandedFrom: 'kostenoverzicht', reason: 'compound'
      },
    ]);
  });

  test('try a compound split only when no suffix was accepted', () => {
    // The suffix strip already explains the token, so the (also valid) split is never tried.
    const vocabulary = indexHolding('kostenoverzicht', 'kosten', 'overzicht');
    const expansion = QueryExpansionUtil.expandQueryTokens(['kostenoverzichten'], null, vocabulary);
    expect(expansion.expansions.map((queryToken) => queryToken.token)).toEqual(['kostenoverzicht']);
    expect(expansion.expansions[0]?.reason).toBe('suffix');
  });

  test('run even when there is no table at all', () => {
    const expansion = QueryExpansionUtil.expandQueryTokens(['klanten'], null, indexHolding('klant'));
    expect(expansion.expansions.length).toBe(1);
  });

  test('add nothing when the index holds neither a stem nor a split', () => {
    const expansion = QueryExpansionUtil.expandQueryTokens(['klanten', 'kostenoverzicht'], null, INDEX_HOLDING_NOTHING);
    expect(expansion.expansions).toEqual([]);
    expect(expansion.tokens.map((queryToken) => queryToken.token)).toEqual(['klanten', 'kostenoverzicht']);
  });

  test('do not run at all when the caller switches them off, while the table still does', () => {
    const table = glossaryTable({ klanten: [{ tokens: ['afnemer'], label: 'klanten / afnemer' }] });
    const vocabulary = indexHolding('klant', 'afnemer');
    const withFallbacks = QueryExpansionUtil.expandQueryTokens(['klanten'], table, vocabulary, true);
    expect(withFallbacks.expansions.map((queryToken) => queryToken.reason)).toEqual(['glossary', 'suffix']);

    const withoutFallbacks = QueryExpansionUtil.expandQueryTokens(['klanten'], table, vocabulary, false);
    expect(withoutFallbacks.expansions.map((queryToken) => queryToken.token), 'the glossary spelling stands').toEqual(['afnemer']);
    expect(withoutFallbacks.tokens.map((queryToken) => queryToken.token), 'and the literal is untouched').toEqual(['klanten', 'afnemer']);

    expect(QueryExpansionUtil.expandQueryTokens(['klanten'], null, vocabulary).expansions.map((queryToken) => queryToken.token)).toEqual(['klant']);
  });
});

describe('expansionKeyOf', () => {
  test('is the tokens, space-joined', () => {
    expect(QueryExpansionUtil.expansionKeyOf(['algemene', 'verordening', 'gegevensbescherming'])).toBe('algemene verordening gegevensbescherming');
    expect(QueryExpansionUtil.expansionKeyOf(['avg'])).toBe('avg');
    expect(QueryExpansionUtil.expansionKeyOf([])).toBe('');
  });
});
