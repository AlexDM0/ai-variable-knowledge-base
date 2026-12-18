/**
 * `searchableTextOf` strips resolving anchor citations; `renderCardMarkdown` must keep every one,
 * because `vkb lint` scans that rendering. Every function takes the document's anchor universe.
 */
import { describe, expect, test }                                    from 'bun:test';
import { tokenize }                                                  from '../../content/language/Tokenize';
import { anchorsCitedIn, withoutAnchorCitations }                    from './CardAnchorCitations';
import { anchoredKeyPointsOf, renderCardMarkdown, searchableTextOf } from './CardRender';
import { emptyCardDocument, type CardDocument }                      from './CardSchema';

const A_THIRTY_SLIDE_DECK = { numberedUnit: 'slide' as const, highestNumber: 30 };
const A_TWO_SLIDE_DECK = { numberedUnit: 'slide' as const, highestNumber: 2 };
const A_TEN_PAGE_REPORT = { numberedUnit: 'page' as const, highestNumber: 10 };
const A_DOCUMENT_WITH_NO_UNITS = { numberedUnit: null, highestNumber: 0 };
const NO_DOCUMENT_IN_HAND = null;

function cardWithKeyPoints(keyPoints: string, purpose = 'Why this deck exists.'): CardDocument {
  const card = emptyCardDocument();
  card.title = 'Quarterly deck';
  card.sources = ['Finance/Quarterly deck.pptx'];
  card.sourceVersion = 1;
  card.status = { text: 'current', value: 'current' };
  card.confidential = { text: 'no', value: false, markers: [] };
  card.purpose = purpose;
  card.keyPoints = keyPoints;
  return card;
}

/** The real tokenizer, with no stopwords. */
function tokensOf(text: string): string[] {
  return tokenize(text, new Set());
}

describe('the recogniser', () => {
  test('reads every spelling the card lint reads, and leaves the ones it declines to judge', () => {
    expect(anchorsCitedIn('zie slide 12 en dia 3', A_THIRTY_SLIDE_DECK)).toEqual(['slide 12', 'slide 3']);
    expect(anchorsCitedIn('pagina 4, page 5, blz. 6, pages 7', A_TEN_PAGE_REPORT)).toEqual(['page 4', 'page 5', 'page 6', 'page 7']);
    expect(anchorsCitedIn('dia\' 9', A_THIRTY_SLIDE_DECK)).toEqual([]);
    expect(anchorsCitedIn('tabblad Orders', A_THIRTY_SLIDE_DECK)).toEqual([]);
  });

  test('names every unit of a short range, and only the ends of a long one', () => {
    expect(anchorsCitedIn('slides 3-5', A_THIRTY_SLIDE_DECK)).toEqual(['slide 3', 'slide 4', 'slide 5']);
    expect(anchorsCitedIn('pagina\'s 1-400', { numberedUnit: 'page', highestNumber: 400 }), 'a citation that wide is citing the document')
      .toEqual(['page 1', 'page 400']);
  });

  test('strips the citation and not the line break after it', () => {
    const stripped = withoutAnchorCitations('- De marge staat op slide 12\n- De bezetting staat op slide 13\n', A_THIRTY_SLIDE_DECK);
    expect(stripped.split('\n').filter((line) => line.startsWith('- ')).length, 'still two bullets').toBe(2);
  });

  test('never reads across a line break, on either side of the number', () => {
    expect(anchorsCitedIn('zie slide\n\n12 procent groei', A_THIRTY_SLIDE_DECK), 'two statements, not a citation').toEqual([]);
    expect(withoutAnchorCitations('zie slide\n12 procent groei', A_THIRTY_SLIDE_DECK)).toBe('zie slide\n12 procent groei');
    expect(anchorsCitedIn('slides 3-\n5', A_THIRTY_SLIDE_DECK), 'the range closes on this line or not at all').toEqual(['slide 3']);
  });
});

describe('a citation is judged against the document it is about', () => {
  test('a key point citing a document the card merely names keeps its words and names no anchor', () => {
    const cited = 'De aanbesteding staat in het jaarplan (Beleid/Jaarplan.pptx), slide 30.';
    expect(anchorsCitedIn(cited, A_TWO_SLIDE_DECK), 'not this document\'s slide').toEqual([]);
    expect(withoutAnchorCitations(cited, A_TWO_SLIDE_DECK), 'and nothing is deleted on its account').toBe(cited);
    expect(anchorsCitedIn(cited, { numberedUnit: 'slide', highestNumber: 40 }), 'the deck that does have it').toEqual(['slide 30']);
  });

  test('a unit the document does not have is not a citation of it', () => {
    expect(anchorsCitedIn('zie pagina 4', A_THIRTY_SLIDE_DECK), 'a deck has no pages').toEqual([]);
    expect(withoutAnchorCitations('zie pagina 4', A_THIRTY_SLIDE_DECK)).toBe('zie pagina 4');
    expect(anchorsCitedIn('zie slide 3', A_DOCUMENT_WITH_NO_UNITS)).toEqual([]);
    expect(withoutAnchorCitations('zie slide 3', A_DOCUMENT_WITH_NO_UNITS)).toBe('zie slide 3');
  });

  test('a range is judged on its far end, the way the lint judges it', () => {
    expect(anchorsCitedIn('slides 1-5', A_TWO_SLIDE_DECK), 'the deck stops at 2').toEqual([]);
    expect(withoutAnchorCitations('slides 1-5', A_TWO_SLIDE_DECK)).toBe('slides 1-5');
  });

  test('a four-digit year is never read as a unit number, with no document in hand', () => {
    const written = 'begroting pagina\'s 2024 vastgesteld';
    expect(withoutAnchorCitations(written, NO_DOCUMENT_IN_HAND)).toBe(written);
    expect(anchorsCitedIn(written, NO_DOCUMENT_IN_HAND)).toEqual([]);
    expect(withoutAnchorCitations('zie pagina 4 verder', NO_DOCUMENT_IN_HAND)).toBe('zie  verder');
    expect(withoutAnchorCitations(written, A_TEN_PAGE_REPORT)).toBe(written);
  });
});

describe('searchableTextOf', () => {
  test('hands the tokenizer no unit word and no cited number', () => {
    const card = cardWithKeyPoints('- De marge per regio staat op slide 12.\n- De bezetting staat op dia 3 en pagina 7.');
    const tokens = tokensOf(searchableTextOf(card, A_THIRTY_SLIDE_DECK));
    for (const scaffolding of ['slide', 'dia', '12', '3']) {
      expect(tokens, `"${scaffolding}" is scaffolding, not something the document says`).not.toContain(scaffolding);
    }
    expect(tokens, 'a page citation on a deck is the lint\'s to report, not this function\'s to delete').toContain('pagina');
    for (const content of ['marge', 'regio', 'bezetting']) expect(tokens).toContain(content);
  });

  test('strips a legacy image citation before the anchors, so neither cuts the other in half', () => {
    // The anchor pattern reads `page12` as "page 12", so anchors first would leave `-map ]` behind.
    const card = cardWithKeyPoints('- De kaart [image: page12-map] hoort bij pagina 4.');
    const tokens = tokensOf(searchableTextOf(card, A_TEN_PAGE_REPORT));
    for (const leftover of ['image', 'page12', 'map', 'page', '12', 'pagina', '4']) expect(tokens).not.toContain(leftover);
    expect(tokens).toContain('kaart');
  });

  test('leaves the rendered card alone — a person reads it, and `vkb lint` scans it', () => {
    const card = cardWithKeyPoints('- De marge staat op slide 12.');
    expect(renderCardMarkdown(card)).toContain('slide 12');
  });
});

describe('anchoredKeyPointsOf', () => {
  test('splits on the bullets, keeps a wrapped one whole, and leaves out a point citing nothing', () => {
    const card = cardWithKeyPoints(
      [
        '- De marge per regio staat op slide 12.',
        '- De bezetting is besproken maar nergens vastgelegd.',
        '- Het besluit over de begroting staat op dia 3,',
        '  toegelicht door de stuurgroep.',
      ].join('\n'),
    );
    const anchored = anchoredKeyPointsOf(card, A_THIRTY_SLIDE_DECK);
    expect(anchored.map((keyPoint) => keyPoint.anchors)).toEqual([['slide 12'], ['slide 3']]);
    expect(anchored[1]!.searchableText).toContain('stuurgroep');
    expect(anchored[1]!.searchableText).not.toContain('dia');
  });

  test('reads the card, never the searchable text it is stored beside', () => {
    const card = cardWithKeyPoints('- Alles staat op slide 9.');
    expect(searchableTextOf(card, A_THIRTY_SLIDE_DECK)).not.toContain('slide');
    expect(anchoredKeyPointsOf(card, A_THIRTY_SLIDE_DECK)).toEqual([{ anchors: ['slide 9'], searchableText: '- Alles staat op .' }]);
  });

  test('the tokens of a key point are tokens of its chunk, across a blank line too', () => {
    const card = cardWithKeyPoints('- punt een, zie slide\n\n12 procent groei op dia 4.');
    const chunkTokens = tokensOf(searchableTextOf(card, A_THIRTY_SLIDE_DECK));
    for (const keyPoint of anchoredKeyPointsOf(card, A_THIRTY_SLIDE_DECK)) {
      for (const token of tokensOf(keyPoint.searchableText)) {
        expect(chunkTokens, `"${token}" is a key point's token and must be its chunk's`).toContain(token);
      }
    }
    expect(chunkTokens, 'the number that opens the second statement is not a cited unit').toContain('12');
  });

  test('a citation split across a wrap is one citation, and it is stripped in all three views', () => {
    const card = cardWithKeyPoints('- De marge per regio is gestegen, zie op pagina\n  4 van het rapport.');
    const chunkTokens = tokensOf(searchableTextOf(card, A_TEN_PAGE_REPORT));
    for (const scaffolding of ['pagina', '4']) {
      expect(chunkTokens, `"${scaffolding}" crossed the wrap and is still a citation`).not.toContain(scaffolding);
    }
    for (const content of ['marge', 'regio', 'rapport']) expect(chunkTokens).toContain(content);
    const anchored = anchoredKeyPointsOf(card, A_TEN_PAGE_REPORT);
    expect(anchored.map((keyPoint) => keyPoint.anchors), 'one key point, naming the page it cites').toEqual([['page 4']]);
    expect(tokensOf(anchored[0]!.searchableText), 'and its own tokens are its chunk\'s').not.toContain('pagina');
    expect(renderCardMarkdown(card)).toContain('op pagina\n  4 van het rapport.');
  });

  test('a numbered list is as many key points as it has items', () => {
    const card = cardWithKeyPoints('1. De marge staat op pagina 2.\n2) De bezetting staat op pagina 7.');
    expect(anchoredKeyPointsOf(card, A_TEN_PAGE_REPORT).map((keyPoint) => keyPoint.anchors)).toEqual([['page 2'], ['page 7']]);
    const yearCard = cardWithKeyPoints('- Het besluit viel op pagina 3, vastgesteld in\n  2024. Daarna volgde de uitvoering.');
    expect(anchoredKeyPointsOf(yearCard, A_TEN_PAGE_REPORT).length, 'one wrapped bullet, not two items').toBe(1);
  });
});
