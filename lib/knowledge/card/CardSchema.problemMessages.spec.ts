/**
 * No problem `validateCardDocument` reports quotes what the card says: the messages reach agents.
 * Each field is first asserted refused at all, so a validator that stopped checking cannot pass by
 * saying nothing.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir }                             from 'os';
import { join }                               from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';

import { testCard }             from './CardFixtures';
import { loadCard }             from './CardIo';
import { validateCardDocument } from './CardSchema';

/** A word no message of the validator's own could contain, so finding it means a value was quoted. */
const AUTHORED_MARKER = 'ZEPPELINHANGARPROSE';

/** A card whose every judged leaf is wrong, each wrong value carrying the marker. */
function cardWithEveryJudgedLeafWrong(): Record<string, unknown> {
  return {
    ...testCard(),
    schemaVersion: `${AUTHORED_MARKER} two`,
    sourceVersion: `${AUTHORED_MARKER} three`,
    title:         [AUTHORED_MARKER],
    sources:       [AUTHORED_MARKER, 7],
    purpose:       { text: AUTHORED_MARKER },
    keyPoints:     [`- ${AUTHORED_MARKER}`],
    language:      `${AUTHORED_MARKER} Dutch`,
    quality:       { estimate: AUTHORED_MARKER, basis: [AUTHORED_MARKER] },
    date:          { text: [AUTHORED_MARKER] },
    status:        { text: [AUTHORED_MARKER], value: AUTHORED_MARKER },
    confidential:  { text: [AUTHORED_MARKER], value: AUTHORED_MARKER, markers: [AUTHORED_MARKER, 7] },
  };
}

const EVERY_JUDGED_LEAF = [
  'schemaVersion',
  'sourceVersion',
  'title',
  'sources',
  'purpose',
  'keyPoints',
  'language',
  'quality.estimate',
  'quality.basis',
  'date.text',
  'status.text',
  'status.value',
  'confidential.text',
  'confidential.value',
  'confidential.markers',
];

/** The object-valued fields given a string instead, which is refused one level up. */
function cardWithEveryObjectFieldAString(): Record<string, unknown> {
  return {
    ...testCard(),
    quality:      AUTHORED_MARKER,
    date:         AUTHORED_MARKER,
    status:       AUTHORED_MARKER,
    confidential: AUTHORED_MARKER,
  };
}

describe('a card problem names the field and what is wrong, and quotes none of the card', () => {
  test('every judged leaf holding a wrong value is refused, and no message carries the value', () => {
    const problems = validateCardDocument(cardWithEveryJudgedLeafWrong());
    const refusedLocations = new Set(problems.map((problem) => problem.location));
    for (const location of EVERY_JUDGED_LEAF) expect(refusedLocations, `${location} is refused at all`).toContain(location);
    for (const problem of problems) expect(problem.message, `the ${problem.location} message`).not.toContain(AUTHORED_MARKER);
  });

  test('an object-valued field holding a string is refused without quoting it', () => {
    const problems = validateCardDocument(cardWithEveryObjectFieldAString());
    expect(problems.map((problem) => problem.location).sort()).toEqual(['confidential', 'date', 'quality', 'status']);
    for (const problem of problems) expect(problem.message, `the ${problem.location} message`).not.toContain(AUTHORED_MARKER);
  });

  test('a language that is not a string at all is refused without quoting it (2026-09-15)', () => {
    // A non-string takes a different branch from the tag check the sweep above drives.
    const problems = validateCardDocument({ ...testCard(), language: [AUTHORED_MARKER] });
    expect(problems.map((problem) => problem.location)).toEqual(['language']);
    for (const problem of problems) expect(problem.message, `the ${problem.location} message`).not.toContain(AUTHORED_MARKER);
  });

  test('a value that is not a card at all is refused without quoting it', () => {
    const problems = validateCardDocument(AUTHORED_MARKER);
    expect(problems).toHaveLength(1);
    expect(problems[0]!.message).not.toContain(AUTHORED_MARKER);
  });

  test('a date written as prose is not judged at all — there is no grammar left to fail', () => {
    expect(validateCardDocument(testCard({ date: { text: `the spring before the merger, ${AUTHORED_MARKER}` } }))).toEqual([]);
  });
});

describe('the error `loadCard` throws, which is the text lint and the worklist print', () => {
  const scratchDirectory = mkdtempSync(join(tmpdir(), 'vkb-card-problem-messages-'));
  afterAll(() => rmSync(scratchDirectory, { recursive: true, force: true }));

  test('names the malformed field by its location and carries none of its words', async () => {
    const cardPath = join(scratchDirectory, 'language-as-a-name.json');
    writeFileSync(cardPath, `${JSON.stringify({ ...testCard(), language: `Nederlands (${AUTHORED_MARKER})` }, null, 2)}\n`);
    let thrownMessage = '';
    try {
      await loadCard(cardPath);
    } catch (error) {
      thrownMessage = (error as Error).message;
    }
    expect(thrownMessage, 'the card is refused').toContain('language');
    expect(thrownMessage).not.toContain(AUTHORED_MARKER);
  });
});
