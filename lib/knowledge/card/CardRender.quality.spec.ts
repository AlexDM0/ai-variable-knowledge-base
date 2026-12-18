/** `quality` renders as a section but must never reach the card's search chunk. */
import { describe, expect, test }               from 'bun:test';
import { testCard }                             from './CardFixtures';
import { renderCardMarkdown, searchableTextOf } from './CardRender';

const BASIS = 'A **draft**: undated, and the totals on slide 3 do not add up.\n\n- No approver is named.';

/** Holds slide 3, so the basis's citation would resolve: the basis is excluded as a field, not by chance. */
const A_TEN_SLIDE_DECK = { numberedUnit: 'slide' as const, highestNumber: 10 };

const CARD_WITH_QUALITY = testCard({ quality: { estimate: 0.2, basis: BASIS } });

describe('renderCardMarkdown with a quality estimate', () => {
  const markdown = renderCardMarkdown(CARD_WITH_QUALITY);

  test('writes the section with the English heading', () => {
    expect(markdown).toContain('## Quality estimate');
  });

  test('never prints the number alone — it says whose estimate it is, on the same line', () => {
    expect(markdown).toContain('- **0.2** — the reader\'s estimate of this document as evidence.');
  });

  test('emits the basis verbatim, paragraph breaks and emphasis intact', () => {
    expect(markdown).toContain(BASIS);
  });

  test('renders it last, after Key points', () => {
    expect(markdown.indexOf('## Key points')).toBeGreaterThan(-1);
    expect(markdown.indexOf('## Quality estimate')).toBeGreaterThan(markdown.indexOf('## Key points'));
  });

  test('an estimate with an empty basis still writes the line, and no blank section under it', () => {
    // Whitespace, not empty: an empty basis is swallowed by trailing-blank-line normalization anyway.
    const bare = renderCardMarkdown(testCard({ quality: { estimate: 1, basis: '   ' } }));
    expect(bare).toEndWith('## Quality estimate\n- **1** — the reader\'s estimate of this document as evidence.\n');
  });

  test('a card with no estimate renders exactly as it did before the field existed', () => {
    expect(renderCardMarkdown(testCard({ quality: null }))).not.toContain('## Quality estimate');
    expect(renderCardMarkdown(testCard({ quality: null }))).toBe(renderCardMarkdown(testCard()));
  });

  test('`includeQuality: false` leaves a card with an estimate byte-identical to one without', () => {
    const omitted = renderCardMarkdown(CARD_WITH_QUALITY, { includeQuality: false });
    expect(omitted).not.toContain('## Quality estimate');
    expect(omitted).toBe(renderCardMarkdown(testCard({ quality: null })));
  });
});

describe('searchableTextOf with a quality estimate', () => {
  test('carries neither the number nor a word of the basis — the field is indexed nowhere', () => {
    const searchable = searchableTextOf(CARD_WITH_QUALITY, A_TEN_SLIDE_DECK);
    expect(searchable).not.toContain('undated');
    expect(searchable).not.toContain('No approver is named');
    expect(searchable).not.toContain('estimate');
  });

  test('a card is byte-identical in the index whether or not somebody estimated it', () => {
    const purpose = 'Reports the quarter.';
    expect(searchableTextOf(testCard({ purpose, quality: { estimate: 0.2, basis: BASIS } }), A_TEN_SLIDE_DECK))
      .toBe(searchableTextOf(testCard({ purpose, quality: null }), A_TEN_SLIDE_DECK));
  });
});
