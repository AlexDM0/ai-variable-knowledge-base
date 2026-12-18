/**
 * Retired fields must not be read by either function: an object cast from raw JSON can still hold
 * them, so the fixture carries all seven.
 */
import { describe, expect, test }               from 'bun:test';
import { testCard }                             from './CardFixtures';
import { renderCardMarkdown, searchableTextOf } from './CardRender';
import type { CardDocument }                    from './CardSchema';

/** Holds slide 2, so the expected string shows the image strip ran before the anchor strip. */
const A_TWO_SLIDE_DECK = { numberedUnit: 'slide' as const, highestNumber: 2 };

/** One marker per retired field, so a failure names the field that came back. */
const RETIRED_FIELD_TEXT = {
  people:        'RETIREDPEOPLETEXT',
  decisions:     'RETIREDDECISIONSTEXT',
  changelog:     'RETIREDCHANGELOGTEXT',
  preamble:      'RETIREDPREAMBLETEXT',
  extraSections: 'RETIREDEXTRASECTIONTEXT',
  trailer:       'RETIREDTRAILERTEXT',
};

/** Every section a card can render, so the fixed order has something to be wrong about. */
const CLEAN_CARD = testCard({
  purpose:   'Reports the quarter.',
  // A legacy image citation, which must still be stripped.
  keyPoints: '- Revenue rose [image: slide-2-chart].',
  quality:   { estimate: 0.6, basis: 'Signed and dated.' },
});

/** Built as a plain record and cast: the retired fields are no longer on `CardDocument`. */
function cardCarryingRetiredFields(): CardDocument {
  const legacy: Record<string, unknown> = {
    ...CLEAN_CARD,
    people:        `${RETIRED_FIELD_TEXT.people} chairs the board.`,
    decisions:     `${RETIRED_FIELD_TEXT.decisions} was approved.`,
    changelog:     [`**v1 → v2:** ${RETIRED_FIELD_TEXT.changelog}.`],
    preamble:      `\n${RETIRED_FIELD_TEXT.preamble}`,
    extraSections: [{ heading: 'Notes', body: RETIRED_FIELD_TEXT.extraSections }],
    // Reversed, so a renderer still consulting it would visibly follow it.
    sectionOrder:  ['quality', 'images', 'Notes', 'changelog', 'decisions', 'people', 'keyPoints', 'purpose'],
    trailer:       RETIRED_FIELD_TEXT.trailer,
  };
  return legacy as unknown as CardDocument;
}

describe('the source-version stamp', () => {
  test('an adopted card says adopted, as its file does — never the in-memory 0', () => {
    const rendered = renderCardMarkdown(testCard({ sourceVersion: 'adopted' }));
    expect(rendered).toContain('<!-- vkb:source-version adopted -->');
    expect(rendered).not.toContain('source-version 0');
  });

  test('a stamped card states its manifest version, and an unstamped one no stamp at all', () => {
    expect(renderCardMarkdown(testCard({ sourceVersion: 3 }))).toContain('<!-- vkb:source-version 3 -->');
    expect(renderCardMarkdown(testCard({ sourceVersion: null }))).not.toContain('vkb:source-version');
  });
});

describe('renderCardMarkdown on a card still carrying the retired fields', () => {
  const markdown = renderCardMarkdown(cardCarryingRetiredFields());

  test('prints none of them', () => {
    for (const [field, marker] of Object.entries(RETIRED_FIELD_TEXT)) expect(markdown, field).not.toContain(marker);
    for (const heading of ['## People', '## Decisions', '## Changelog', '## Notes']) expect(markdown, heading).not.toContain(heading);
  });

  test('renders byte-identical to the same card without them', () => {
    expect(markdown).toBe(renderCardMarkdown(CLEAN_CARD));
  });

  test('writes title, metadata, Purpose, Key points, Quality estimate — in that order, whatever `sectionOrder` says', () => {
    const positions = ['# Test card', '- **Source:**', '## Purpose', '## Key points', '## Quality estimate'].map((marker) => markdown.indexOf(marker));
    expect(positions.every((position) => position > -1)).toBe(true);
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
  });
});

describe('searchableTextOf on a card still carrying the retired fields', () => {
  test('contains none of their text', () => {
    const searchable = searchableTextOf(cardCarryingRetiredFields(), A_TWO_SLIDE_DECK);
    for (const [field, marker] of Object.entries(RETIRED_FIELD_TEXT)) expect(searchable, field).not.toContain(marker);
  });

  test('is exactly the title, the purpose and the key points, citations stripped', () => {
    // Blank-line separated: `lib/pipeline/DenseIndex.ts` re-splits this into the same prose units.
    expect(searchableTextOf(cardCarryingRetiredFields(), A_TWO_SLIDE_DECK)).toBe('Test card\n\nReports the quarter.\n\n- Revenue rose .');
  });
});
