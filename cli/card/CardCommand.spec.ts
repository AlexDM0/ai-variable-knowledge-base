/**
 * `vkb card` dispatch: unknown and withdrawn subcommands, and retired card fields. Inherited
 * `Object.prototype` names are asserted so a lookup table without `Object.hasOwn` fails here.
 */
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir }                from 'os';
import { join }                  from 'path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';
import { writeTestCardSync }                        from '../../lib/knowledge/card/CardFixtures';
import { runVkb }                                   from '../../lib/tooling/dev/CliProcess';
import { CARD_SUBCOMMANDS, CARDS_ARE_NOT_VERIFIED } from './CardCommand';

const KB_DIRECTORY = '02 - Knowledgebase';
const SUMMARIES_DIRECTORY = 'summaries';
const CARD_RELATIVE_PATH = join(SUMMARIES_DIRECTORY, 'Category', 'Document.json');

/** A working directory, a config and one card: `requireConfig()` runs before the dispatch. */
let workingDirectory: string;
const cardAbsolutePath = (): string => join(workingDirectory, KB_DIRECTORY, CARD_RELATIVE_PATH);

const USAGE_FIRST_LINE = 'Usage: vkb card new "<relpath under the working copy>"';

beforeAll(async () => {
  workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-card-dispatch-'));
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name: 'Example', content_language: 'en', kb_dir: KB_DIRECTORY, summaries_dir: SUMMARIES_DIRECTORY
    }),
  );
  writeTestCardSync(cardAbsolutePath(), { purpose: 'A written reading of this document.' });
});

afterAll(async () => {
  await rm(workingDirectory, { recursive: true, force: true });
});

describe('an unknown card subcommand', () => {
  // Inherited but never declared; `constructor` and `toString` are callable.
  const INHERITED_PROPERTY_NAMES = [
    'constructor',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'isPrototypeOf',
    '__proto__',
    'propertyIsEnumerable',
    'toLocaleString',
  ];

  test('gets the whole usage listing on stderr, and exit 1', async () => {
    const { standardOutput, standardError, exitCode } = await runVkb(['card', 'nosuchthing'], { workingDirectory });
    expect(exitCode, standardError).toBe(1);
    expect(standardError).toContain(USAGE_FIRST_LINE);
    expect(standardError).toContain('vkb card fill "<card path>"   (the written fields as JSON on stdin)');
    expect(standardError).toContain('vkb card move "<old relpath>" "<new relpath>"');
    expect(standardError).toContain(
      'vkb card packet "<card path>" (everything needed to write the card, in one read; ' +
        '--part N continues it)',
    );
    expect(standardError).not.toContain('vkb card verify');

    // Both notes begin at the same column, which a longer usage string would break.
    const noteColumns = standardError
      .split('\n')
      .filter((line) => line.includes('vkb card ') && line.includes('('))
      .map((line) => line.indexOf('('));
    expect(noteColumns.length, 'both annotated usage lines should be present').toBe(2);
    expect(new Set(noteColumns).size, `the notes must share a column, got ${noteColumns.join(' and ')}`).toBe(1);
    expect(standardOutput).toBe('');
  });

  test('is refused the same way when it is an inherited property name', async () => {
    for (const name of INHERITED_PROPERTY_NAMES) {
      const result = await runVkb(['card', name], { workingDirectory });
      expect(result.exitCode, `\`vkb card ${name}\` must be refused, not run`).toBe(1);
      expect(result.standardError, `\`vkb card ${name}\` must print the usage`).toContain(USAGE_FIRST_LINE);
      expect(result.standardError, `\`vkb card ${name}\` must not crash`).not.toContain('TypeError');
    }
  });

  test('no inherited property is also a real subcommand, so the cases above test what they claim', () => {
    // Guards the guard: a real subcommand named `toString` would make the loop above fail wrongly.
    expect(CARD_SUBCOMMANDS.filter((name) => INHERITED_PROPERTY_NAMES.includes(name))).toEqual([]);
    expect(CARD_SUBCOMMANDS.length).toBeGreaterThan(0);
  });

  test('with arguments it could not place, names those first', async () => {
    // An unquoted path with a space is reported as such, not as an unknown subcommand.
    const { standardError, exitCode } = await runVkb(['card', 'bogus', 'My', 'Deck.pptx'], { workingDirectory });
    expect(exitCode).toBe(1);
    expect(standardError).toContain('Unexpected extra argument(s): "Deck.pptx"');
    expect(standardError).toContain('An argument containing spaces has to be quoted.');
  });
});

describe('vkb card, dispatched', () => {
  test('with no subcommand at all, prints the same listing', async () => {
    const { standardError, exitCode } = await runVkb(['card'], { workingDirectory });
    expect(exitCode).toBe(1);
    expect(standardError).toContain(USAGE_FIRST_LINE);
  });

  test('`card new` with no document prints the listing rather than scaffolding', async () => {
    const { standardError, exitCode } = await runVkb(['card', 'new'], { workingDirectory });
    expect(exitCode).toBe(1);
    expect(standardError).toContain(USAGE_FIRST_LINE);
  });

  test('`card move` with one path asks for both, not for the subcommand listing', async () => {
    const { standardError, exitCode } = await runVkb(['card', 'move', 'Category/Old.pptx'], { workingDirectory });
    expect(exitCode).toBe(1);
    expect(standardError).toContain('Usage: vkb card move "<old relpath>" "<new relpath>"');
    expect(standardError).not.toContain(USAGE_FIRST_LINE);
  });
});

describe('vkb card verify, withdrawn', () => {
  test('exits 1 with the one sentence, and never with the listing', async () => {
    const before = await readFile(cardAbsolutePath(), 'utf8');
    const { standardOutput, standardError, exitCode } = await runVkb(['card', 'verify', CARD_RELATIVE_PATH], {
      workingDirectory,
      stdin: JSON.stringify({ sound: true, unresolved: [] }),
    });
    expect(exitCode).toBe(1);
    expect(standardError).toContain('Cards are not verified: a card is a search signal');
    expect(standardError.trim()).toBe(CARDS_ARE_NOT_VERIFIED);
    expect(standardOutput).toBe('');
    expect(await readFile(cardAbsolutePath(), 'utf8')).toBe(before);
  });

  test('is not a subcommand the table offers', () => {
    expect(CARD_SUBCOMMANDS as readonly string[]).not.toContain('verify');
  });
});

describe('vkb card fill, on the guards that run before the manifest', () => {
  test('writes none of the retired fields, and says where the people and decisions belong', async () => {
    const { standardOutput, exitCode } = await runVkb(['card', 'fill', CARD_RELATIVE_PATH], {
      workingDirectory,
      stdin: JSON.stringify({
        purpose:   'A corrected reading of this document.',
        people:    'Alex Example, programme lead',
        decisions: 'Example Agency is retained.',
        changelog: ['**v2** — corrected the date.'],
      }),
    });
    expect(exitCode, standardOutput).toBe(0);
    expect(standardOutput).toContain('Ignored (no longer part of a card, which is a search signal that nothing verifies): people, decisions, changelog');
    expect(standardOutput).toContain('belong in keyPoints');
    const card = JSON.parse(await readFile(cardAbsolutePath(), 'utf8')) as Record<string, unknown>;
    expect(card['purpose']).toBe('A corrected reading of this document.');
    expect(JSON.stringify(card)).not.toContain('Alex Example');
    expect(JSON.stringify(card)).not.toContain('corrected the date');
  });

  test('--restamp refuses a card whose source no document in the manifest answers to', async () => {
    // With no manifest every source is unresolved, and a stamp would certify a reading of nothing.
    const before = await readFile(cardAbsolutePath(), 'utf8');
    const { standardError, exitCode } = await runVkb(['card', 'fill', CARD_RELATIVE_PATH, '--restamp'], {
      workingDirectory,
      stdin: JSON.stringify({ purpose: 'Re-read against the document as it stands.' }),
    });
    expect(exitCode).toBe(1);
    expect(standardError).toContain('this card cannot be stamped current — nothing was written');
    expect(standardError).toContain('not an active document in the manifest: Category/Document.pptx');
    expect(await readFile(cardAbsolutePath(), 'utf8')).toBe(before);
  });
});
