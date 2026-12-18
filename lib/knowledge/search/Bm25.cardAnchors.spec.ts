import { expect, test } from 'bun:test';

import { cardStating, runScratchCorpusProbe } from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }                  from '../../tooling/dev/LibraryModule';

const DECK = 'Finance/Quarterly deck.pptx';
/** A second deck, two slides long, whose card cites a document it merely names. */
const NOTE = 'Beleid/Notitie.pptx';

/**
 * Each point carries a word unique in the corpus, so attribution is tested per point. Cited numbers
 * have two digits because a one-digit number is never a token (`MINIMUM_TOKEN_CHARS` is 2).
 */
const KEY_POINTS = [
  '- De marge per regio staat op slide 12.',
  '- De bezetting van de stuurgroep staat op dia 30.',
  '- De aanbesteding is nergens vastgelegd.',
].join('\n');

/** Cites another document's slide 40, which this two-slide note does not have. */
const NOTE_KEY_POINTS = '- Het huurcontract staat in het jaarplan (Beleid/Jaarplan.pptx), slide 40.';

/**
 * Shares no word with either card's key points. The deck has thirty slides because a citation is
 * only stripped when the document holds the cited unit.
 */
const EXTRACTIONS = {
  [`kb/_extracted/${DECK}/text.txt`]: [
    '=== Slide 1 ===',
    'Huisvesting en onderhoud.',
    '',
    '=== Slide 2 ===',
    'Onderhoud in maart.',
    ...Array.from({ length: 28 }, (_unusedValue, slideOffset) => `\n=== Slide ${slideOffset + 3} ===\nBijlage nummer ${slideOffset + 3}.`),
    '',
  ].join('\n'),
  [`kb/_extracted/${NOTE}/text.txt`]: '=== Slide 1 ===\nVerhuur en beheer.\n\n=== Slide 2 ===\nBeheer in april.\n',
};

function corpus() {
  const card = cardStating(DECK);
  card.title = 'Quarterly deck';
  card.purpose = 'Een lezing van dit deck.';
  card.keyPoints = KEY_POINTS;
  const noteCard = cardStating(NOTE);
  noteCard.title = 'Notitie';
  noteCard.purpose = 'Een lezing van deze notitie.';
  noteCard.keyPoints = NOTE_KEY_POINTS;
  return {
    cards:  { 'Finance - Quarterly deck': card, 'Beleid - Notitie': noteCard },
    files:  EXTRACTIONS,
    config: { content_language: 'nl' },
  };
}

/** One card chunk as the index states it, plus the hits five queries produce against the two cards. */
interface CardChunkProbe {
  cardTokens:        string[];
  cardSnippet:       string;
  anchoredKeyPoints: { anchors: string[]; tokens: string[] }[];
  /** Every key of one `anchoredKeyPoints` entry, so a field carrying prose is caught by name. */
  keyPointKeys:      string[];
  anchorsFor:        { marge: string[]; bezetting: string[]; both: string[]; aanbesteding: string[]; huurcontract: string[] };
  extractionHit:     { anchor: string; matchedKeyPointAnchors: string[] } | null;
  /** The card of the note, whose one key point cites a slide only the deck it names has. */
  noteCard:          { tokens: string[]; hasAnchoredKeyPoints: boolean };
  /** `loadIndex` over the same file with its `formatVersion` set back to 22. */
  loadedAsV22:       'an index' | 'absent';
}

const PROBE = [
  `import { buildIndex, loadIndex, search } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
  `import { BM25_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
  'const index = await buildIndex();',
  'const cardChunkOf = (documentPath) => index.chunks.find((chunk) => chunk.anchor === "card" && chunk.doc === documentPath);',
  `const cardChunk = cardChunkOf(${JSON.stringify(DECK)});`,
  `const noteCardChunk = cardChunkOf(${JSON.stringify(NOTE)});`,
  'const anchorsOf = (query) => {',
  '  const hit = search(index, query, { top: 10 }).documents.find((candidate) => candidate.anchor === "card");',
  '  return hit ? hit.matchedKeyPointAnchors : null;',
  '};',
  'const extractionHit = search(index, "onderhoud", { top: 10 }).documents.find((hit) => hit.anchor !== "card") ?? null;',
  'const written = JSON.parse(await Bun.file(BM25_FILE).text());',
  'await Bun.write(BM25_FILE, JSON.stringify({ ...written, formatVersion: 22 }));',
  'const reloaded = await loadIndex();',
  'console.log(JSON.stringify({',
  '  cardTokens: Object.keys(cardChunk.termFrequencies).sort(),',
  '  cardSnippet: cardChunk.snippet,',
  '  anchoredKeyPoints: cardChunk.anchoredKeyPoints ?? [],',
  '  keyPointKeys: Object.keys((cardChunk.anchoredKeyPoints ?? [{}])[0]).sort(),',
  '  anchorsFor: {',
  '    marge: anchorsOf("marge"), bezetting: anchorsOf("bezetting"),',
  '    both: anchorsOf("marge bezetting"), aanbesteding: anchorsOf("aanbesteding"),',
  '    huurcontract: anchorsOf("huurcontract"),',
  '  },',
  '  extractionHit: extractionHit && { anchor: extractionHit.anchor, matchedKeyPointAnchors: extractionHit.matchedKeyPointAnchors },',
  '  noteCard: {',
  '    tokens: Object.keys(noteCardChunk.termFrequencies).sort(),',
  '    hasAnchoredKeyPoints: noteCardChunk.anchoredKeyPoints !== undefined,',
  '  },',
  '  loadedAsV22: reloaded ? "an index" : "absent",',
  '}));',
].join('\n');

let probed: CardChunkProbe | null = null;

async function probe(): Promise<CardChunkProbe> {
  probed ??= await runScratchCorpusProbe<CardChunkProbe>(corpus(), PROBE);
  return probed;
}

test('a cited anchor is not in the card chunk\'s vocabulary, and what the card says still is', async () => {
  const { cardTokens, cardSnippet } = await probe();
  for (const scaffolding of ['slide', 'dia', 'pagina', '12', '30']) {
    expect(cardTokens, `"${scaffolding}" is scaffolding at weight 2.5`).not.toContain(scaffolding);
  }
  // A strip that deleted the whole bullet would also pass the loop above.
  for (const content of ['marge', 'regio', 'bezetting', 'stuurgroep', 'aanbesteding']) expect(cardTokens).toContain(content);
  expect(cardSnippet).not.toContain('slide 12');
});

test('the chunk carries the key points\' anchors and tokens, and not one word of their prose', async () => {
  const { anchoredKeyPoints, keyPointKeys } = await probe();
  expect(anchoredKeyPoints.map((keyPoint) => keyPoint.anchors), 'in the order the card cites them').toEqual([
    ['slide 12'], ['slide 30'],
  ]);
  // By key: an added `text` or `prose` field would put card prose in `bm25.json`.
  expect(keyPointKeys, 'anchors and tokens, and nothing else').toEqual(['anchors', 'tokens']);
  expect(anchoredKeyPoints[0]!.tokens).toContain('marge');
  expect(anchoredKeyPoints[0]!.tokens.every((token) => /^[a-z0-9]+$/.test(token))).toBe(true);
  expect(anchoredKeyPoints.some((keyPoint) => keyPoint.tokens.includes('aanbesteding')), 'a point citing nothing is left out').toBe(false);
});

test('a card hit names the anchors of the key points the query matched, and no others', async () => {
  const { anchorsFor } = await probe();
  expect(anchorsFor.marge, 'the point the word is in').toEqual(['slide 12']);
  expect(anchorsFor.bezetting, 'and not the one before it').toEqual(['slide 30']);
  expect(anchorsFor.both, 'both points, in the order the card cites them').toEqual(['slide 12', 'slide 30']);
  expect(anchorsFor.aanbesteding).toEqual([]);
});

test('a key point citing a document the card only names puts nothing on this document\'s hit', async () => {
  const { anchorsFor, noteCard } = await probe();
  expect(anchorsFor.huurcontract, 'the hit of the note names nowhere').toEqual([]);
  expect(noteCard.hasAnchoredKeyPoints, 'and the chunk carries no list at all').toBe(false);
  // A citation this document cannot support is the reader's own sentence, so nothing is stripped.
  for (const kept of ['slide', '40', 'jaarplan', 'huurcontract']) {
    expect(noteCard.tokens, `"${kept}" was written by a reader and is not this document's scaffolding`).toContain(kept);
  }
});

test('an ordinary hit carries the field, empty', async () => {
  const { extractionHit } = await probe();
  expect(extractionHit, 'the extraction was found').not.toBeNull();
  expect(extractionHit!.anchor).not.toBe('card');
  expect(extractionHit!.matchedKeyPointAnchors).toEqual([]);
});

test('a card whose source is spelled in another case still resolves against its document', async () => {
  // The card's source differs from the extraction path only in case, and cites `Slide 12` capitalised.
  const document = 'Finance/Presentatie Deck.pptx';
  const card = cardStating('finance/presentatie deck.pptx');
  card.title = 'Een tweede lezing';
  card.purpose = 'Een lezing van dit deck.';
  card.keyPoints = '- De marge per regio staat op Slide 12.';
  const probed = await runScratchCorpusProbe<{ tokens: string[]; anchors: string[][] }>(
    {
      cards: { 'Finance - Presentatie Deck': card },
      files: {
        [`kb/_extracted/${document}/text.txt`]: [
          '=== Slide 1 ===',
          'Huisvesting en onderhoud.',
          ...Array.from({ length: 29 }, (_unusedValue, slideOffset) => `\n=== Slide ${slideOffset + 2} ===\nBijlage nummer ${slideOffset + 2}.`),
          '',
        ].join('\n'),
      },
      config: { content_language: 'nl' },
    },
    [
      `import { buildIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
      'const index = await buildIndex();',
      'const cardChunk = index.chunks.find((chunk) => chunk.anchor === "card");',
      'console.log(JSON.stringify({',
      '  tokens: Object.keys(cardChunk.termFrequencies).sort(),',
      '  anchors: (cardChunk.anchoredKeyPoints ?? []).map((keyPoint) => keyPoint.anchors),',
      '}));',
    ].join('\n'),
  );
  expect(probed.anchors, 'the anchor is named in the extraction\'s own spelling').toEqual([['slide 12']]);
  for (const scaffolding of ['slide', '12']) {
    expect(probed.tokens, `"${scaffolding}" is scaffolding once the document resolves`).not.toContain(scaffolding);
  }
  expect(probed.tokens, 'and what the card says about the document stays').toContain('marge');
});

test('an index calling itself v22 is rebuilt rather than answered out of', async () => {
  const { loadedAsV22 } = await probe();
  // The strip moves no file's mtime, so the format number is the only thing that can order the rebuild.
  expect(loadedAsV22).toBe('absent');
});
