import { expect, test }        from 'bun:test';
import { RETIRED_CARD_FIELDS } from '../lib/knowledge/card/CardSchema';
import { helpText }            from './HelpText';

const HELP_TEXT = helpText({
  documentsDirectory:            '01 - Sources',
  searchResultLimit:             12,
  contextWindowCharacters:       600,
  contextMaximumHits:            8,
  contextMaximumHitsPerDocument: 3,
});

/** The `card new` entry alone, since `type` and `date` are ordinary words elsewhere in the help. */
function cardNewEntry(): string {
  const start = HELP_TEXT.indexOf('  card new ');
  expect(start, '`vkb help` documents `card new`').toBeGreaterThan(-1);
  const rest = HELP_TEXT.slice(start + 1);
  const end = rest.search(/\n {2}\S/);
  return rest.slice(0, end === -1 ? undefined : end);
}

test('the `card new` entry names no field a card has stopped holding', () => {
  const entry = cardNewEntry();
  for (const retiredField of RETIRED_CARD_FIELDS) {
    expect(entry, `\`card new\` offers to prefill ${retiredField}, which a card no longer has`).not.toContain(retiredField);
  }
});

test('the `card new` entry names what the scaffold prefills, and promises no date', () => {
  const entry = cardNewEntry();
  expect(entry).toContain('source path');
  expect(entry).toContain('title from the filename stem');
  expect(entry).toContain('language');
  expect(entry).toContain('confidentiality marker');
  expect(entry, '`card new` prefills no date').not.toContain('date');
});
