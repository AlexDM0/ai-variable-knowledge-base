/**
 * What `vkb card fill` writes beyond the patch: the `--restamp` version stamp, the stored language
 * spelling, and no scaffold marker. Needs a manifest, because `--restamp` reads it before anything else.
 */
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir }                from 'os';
import { join }                  from 'path';
import {
  afterEach,
  describe,
  expect,
  test
} from 'bun:test';
import { writeTestCardSync }                                  from '../../lib/knowledge/card/CardFixtures';
import { isStubCard, RETIRED_CARD_FIELDS, type CardDocument } from '../../lib/knowledge/card/CardSchema';
import { runVkb }                                             from '../../lib/tooling/dev/CliProcess';

const KB_DIRECTORY = '02 - Knowledgebase';
const SUMMARIES_DIRECTORY = 'summaries';
const CARD_RELATIVE_PATH = join(SUMMARIES_DIRECTORY, 'Category', 'Document.json');
const DECK = 'Category/Document.pptx';

/** The version the manifest holds for every document here — one ahead of the cards' stamp of 1. */
const CURRENT_VERSION = 2;

/** The line `--restamp` prints when a re-read changed neither prose field. */
const UNCHANGED_RE_READ = 'changed neither purpose nor keyPoints';

const workingDirectories: string[] = [];

afterEach(async () => {
  for (const workingDirectory of workingDirectories.splice(0)) await rm(workingDirectory, { recursive: true, force: true });
});

interface CorpusOptions {
  document?:             string;
  withExtraction?:       boolean;
  /** Further documents the manifest holds at `CURRENT_VERSION`, with no extraction on disk. */
  unextractedDocuments?: string[];
  card?:                 Partial<CardDocument>;
}

async function corpusWithOneCard(options: CorpusOptions = {}): Promise<{ workingDirectory: string; cardPath: string }> {
  const document = options.document ?? DECK;
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-card-fill-'));
  workingDirectories.push(workingDirectory);
  const knowledgeBase = join(workingDirectory, KB_DIRECTORY);
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name: 'Example', content_language: 'en', kb_dir: KB_DIRECTORY, summaries_dir: SUMMARIES_DIRECTORY
    }),
  );
  await Bun.write(
    join(knowledgeBase, 'manifest.json'),
    JSON.stringify({
      last_sync: '2026-01-01T00:00:00Z',
      files:     Object.fromEntries([document, ...(options.unextractedDocuments ?? [])].map((documentPath) => [documentPath, {
        path: documentPath, sha256: 'a'.repeat(64), size: 1, mtime: '2026-01-01T00:00:00Z', version: CURRENT_VERSION, status: 'active'
      }])),
    }),
  );
  if (options.withExtraction) await Bun.write(join(knowledgeBase, '_extracted', document, 'text.txt'), '=== Slide 1 ===\nWhat the document says.\n');
  const cardPath = join(knowledgeBase, CARD_RELATIVE_PATH);
  writeTestCardSync(cardPath, { sources: [document], sourceVersion: 1, ...options.card });
  return { workingDirectory, cardPath };
}

async function storedCard(cardPath: string): Promise<CardDocument> {
  return JSON.parse(await readFile(cardPath, 'utf8')) as CardDocument;
}

async function fill(workingDirectory: string, patch: Record<string, unknown>, extraArguments: string[] = []) {
  return runVkb(['card', 'fill', CARD_RELATIVE_PATH, ...extraArguments], { workingDirectory, stdin: JSON.stringify(patch) });
}

describe('--restamp and the extraction it claims a re-read of', () => {
  test('refuses a document that has no extraction, and writes nothing', async () => {
    const { workingDirectory, cardPath } = await corpusWithOneCard({ withExtraction: false });
    const before = await readFile(cardPath, 'utf8');
    const { standardError, exitCode } = await fill(workingDirectory, { purpose: 'Re-read against the document as it stands.' }, ['--restamp']);
    expect(exitCode, standardError).toBe(1);
    expect(standardError).toContain('nothing was written');
    expect(standardError).toContain(`no extraction of ${DECK}`);
    expect(await readFile(cardPath, 'utf8')).toBe(before);
  });

  test('stamps the same card once the extraction exists — the control that makes the refusal about the extraction', async () => {
    const { workingDirectory, cardPath } = await corpusWithOneCard({ withExtraction: true });
    const { standardError, exitCode } = await fill(workingDirectory, { purpose: 'Re-read against the document as it stands.' }, ['--restamp']);
    expect(exitCode, standardError).toBe(0);
    expect((await storedCard(cardPath)).sourceVersion).toBe(CURRENT_VERSION);
    expect(standardError).not.toContain(UNCHANGED_RE_READ);
  });

  test('refuses a bundled card whose SECOND source has no extraction, though its first has one (2026-09-15)', async () => {
    // A restamp is a claim about every source, not only the one the card is indexed under.
    const appendix = 'Category/Appendix.pptx';
    const { workingDirectory, cardPath } = await corpusWithOneCard({ withExtraction: true, unextractedDocuments: [appendix], card: { sources: [DECK, appendix] }, });
    const before = await readFile(cardPath, 'utf8');
    const { standardError, exitCode } = await fill(workingDirectory, { purpose: 'Re-read against both documents.' }, ['--restamp']);
    expect(exitCode, standardError).toBe(1);
    expect(standardError).toContain(`no extraction of ${appendix}`);
    expect(standardError).not.toContain(`no extraction of ${DECK}`);
    expect(await readFile(cardPath, 'utf8')).toBe(before);
  });

  test('refuses an image nobody has read, naming the command that writes its reading', async () => {
    // An image's extraction is its authored reading, so a card about one with no reading rests on nothing.
    const { workingDirectory, cardPath } = await corpusWithOneCard({ document: 'Category/Whiteboard.png', withExtraction: false });
    const before = await readFile(cardPath, 'utf8');
    const { standardError, exitCode } = await fill(workingDirectory, { purpose: 'Re-read.' }, ['--restamp']);
    expect(exitCode, standardError).toBe(1);
    expect(standardError).toContain('vkb extract fill');
    expect(await readFile(cardPath, 'utf8')).toBe(before);
  });

  test('stamps a format vkb has no extractor for, which will never have an extraction to re-read', async () => {
    // `vkb card new` sends a reader to the document itself for these, so their restamp is allowed.
    const { workingDirectory, cardPath } = await corpusWithOneCard({ document: 'Category/Notes.txt', withExtraction: false });
    const { standardError, exitCode } = await fill(workingDirectory, { purpose: 'Re-read against the file itself.' }, ['--restamp']);
    expect(exitCode, standardError).toBe(0);
    expect((await storedCard(cardPath)).sourceVersion).toBe(CURRENT_VERSION);
  });

  test('an empty patch still stamps, with one line on stderr saying the re-read changed neither prose field', async () => {
    const { workingDirectory, cardPath } = await corpusWithOneCard({ withExtraction: true });
    const { standardError, exitCode } = await fill(workingDirectory, {}, ['--restamp']);
    expect(exitCode, standardError).toBe(0);
    expect((await storedCard(cardPath)).sourceVersion).toBe(CURRENT_VERSION);
    expect(standardError).toContain(UNCHANGED_RE_READ);
    expect(standardError.split('\n').filter((line) => line.includes(UNCHANGED_RE_READ))).toHaveLength(1);
  });
});

test('an adopted card fills and saves, and stays adopted until something restamps it', async () => {
  // The merged card is validated too, so an adopted card must be `"adopted"` in memory, never `0`.
  const { workingDirectory, cardPath } = await corpusWithOneCard({ withExtraction: true, card: { sourceVersion: 'adopted' } });
  const { standardError, exitCode } = await fill(workingDirectory, { purpose: 'A first correction, before the full re-read.' });
  expect(exitCode, standardError).toBe(0);
  const card = await storedCard(cardPath);
  expect(card.purpose).toBe('A first correction, before the full re-read.');
  expect(card.sourceVersion).toBe('adopted');
});

test('a language is stored in normalizeLanguageTag\'s spelling, not as sent', async () => {
  const { workingDirectory, cardPath } = await corpusWithOneCard();
  const { standardError, exitCode } = await fill(workingDirectory, { language: '  NL  ' });
  expect(exitCode, standardError).toBe(0);
  expect((await storedCard(cardPath)).language).toBe('nl');
});

/** Whether a card is a scaffold comes from its prose; no fill writes a `scaffold` field back. */
describe('whether a card is still a stub is read off its prose, and stored nowhere', () => {
  const UNFILLED = { purpose: '', keyPoints: '' } as const;

  test('naming purpose as "" leaves an unfilled scaffold, and says so', async () => {
    const { workingDirectory, cardPath } = await corpusWithOneCard({ card: UNFILLED });
    const { standardOutput, exitCode } = await fill(workingDirectory, { purpose: '' });
    expect(exitCode, standardOutput).toBe(0);
    expect(standardOutput).toContain('Still a stub');
    expect(isStubCard(await storedCard(cardPath))).toBe(true);
  });

  test('writing both prose fields clears it', async () => {
    const { workingDirectory, cardPath } = await corpusWithOneCard({ card: UNFILLED });
    const { standardOutput, exitCode } = await fill(workingDirectory, { purpose: 'What this document is for.', keyPoints: '- One point, with its anchor (slide 1).' });
    expect(exitCode, standardOutput).toBe(0);
    expect(standardOutput).not.toContain('Still a stub');
    expect(isStubCard(await storedCard(cardPath))).toBe(false);
  });

  test('filling a card that still carries the marker on disk writes it back nowhere', async () => {
    // Written and read back as bytes, because the fixture and the type can no longer produce the field.
    const { workingDirectory, cardPath } = await corpusWithOneCard({ card: UNFILLED });
    const olderCard = { ...JSON.parse(await readFile(cardPath, 'utf8')) as Record<string, unknown>, scaffold: true };
    await Bun.write(cardPath, `${JSON.stringify(olderCard, null, 2)}\n`);

    const { standardError, exitCode } = await fill(workingDirectory, { status: 'current' });
    expect(exitCode, standardError).toBe(0);
    expect(await readFile(cardPath, 'utf8')).not.toContain('"scaffold"');
  });
});

describe('a card that does not load', () => {
  const MARKER = 'ZQXFILLMARKER';

  for (const [shape, contents] of [
    ['is not JSON', `{ "title": "${MARKER}`],
    ['fails the schema', JSON.stringify({
      schemaVersion: 2, sources: [DECK], sourceVersion: 0, purpose: MARKER 
    })],
  ] as const) {
    test(`is refused in one line, quoting none of it, when it ${shape}`, async () => {
      const { workingDirectory, cardPath } = await corpusWithOneCard({ withExtraction: true });
      await Bun.write(cardPath, contents);
      const { standardError, standardOutput, exitCode } = await fill(workingDirectory, { purpose: 'A reading.' });
      expect(exitCode, standardError).toBe(1);
      expect(standardError).toContain('does not load');
      expect(standardError).toContain('card-unreadable');
      expect(`${standardError}${standardOutput}`).not.toContain(MARKER);
      expect(standardError).not.toMatch(/^\s+at /m);
      expect(await readFile(cardPath, 'utf8')).toBe(contents);
    });
  }
});

/**
 * A bare date string the stored `date.text` already says, on token boundaries, is a re-send and
 * writes nothing, so a reader's reasoning beside a date survives. Known limit: the same date spelled
 * differently still replaces, since nothing parses dates.
 */
describe('a re-sent bare date and the prose it would replace', () => {
  /** A reader's date: the value first, then the reason it is the document's own date. */
  const READERS_DATE = '2026-06-25 — de eerste dia noemt de datum';

  test('writes nothing when the stored text already says the date that was sent', async () => {
    const { workingDirectory, cardPath } = await corpusWithOneCard({ card: { date: { text: READERS_DATE } } });
    const { standardOutput, exitCode } = await fill(workingDirectory, { date: '2026-06-25' });
    expect(exitCode, standardOutput).toBe(0);
    expect((await storedCard(cardPath)).date.text, 'the sentence a reader wrote survives a re-sent bare date').toBe(READERS_DATE);
    expect(standardOutput).toContain('date left as it stood');
  });

  test('writes nothing when the bare string repeats the stored text exactly', async () => {
    const { workingDirectory, cardPath } = await corpusWithOneCard({ card: { date: { text: '2026-05' } } });
    const { standardOutput, exitCode } = await fill(workingDirectory, { date: '  2026-05  ' });
    expect(exitCode, standardOutput).toBe(0);
    expect((await storedCard(cardPath)).date.text).toBe('2026-05');
  });

  test('an empty string still clears a prose date, because a reader saying the document gives none has no other way to', async () => {
    // `''` is a substring of everything, so it is exempt: withdrawing a date must stay possible.
    const { workingDirectory, cardPath } = await corpusWithOneCard({ card: { date: { text: READERS_DATE } } });
    const { standardOutput, exitCode } = await fill(workingDirectory, { date: '' });
    expect(exitCode, standardOutput).toBe(0);
    expect((await storedCard(cardPath)).date).toEqual({ text: '' });
  });

  test('replaces a stored text that does not say it, because that is a reader correcting the date', async () => {
    const { workingDirectory, cardPath } = await corpusWithOneCard({ card: { date: { text: READERS_DATE } } });
    const { standardOutput, exitCode } = await fill(workingDirectory, { date: '2026-07 (herziene planning, slide 2)' });
    expect(exitCode, standardOutput).toBe(0);
    expect((await storedCard(cardPath)).date).toEqual({ text: '2026-07 (herziene planning, slide 2)' });
    expect(standardOutput).toContain('date stored in the schema\'s object shape');
  });

  test('a coarser date the stored text really does state is a re-send, and the reader\'s richer text wins', async () => {
    // A coarser date the text states is treated as a re-send; the object form is how to coarsen.
    const stored = '2026-06-25 (property date, disputed by the title slide)';
    const { workingDirectory, cardPath } = await corpusWithOneCard({ card: { date: { text: stored } } });
    const { standardOutput, exitCode } = await fill(workingDirectory, { date: '2026-06' });
    expect(exitCode, standardOutput).toBe(0);
    expect((await storedCard(cardPath)).date.text, 'the richer text a reader wrote').toBe(stored);
    expect(standardOutput).toContain('date left as it stood');
  });

  test('a date the stored text only LOOKS to contain is written, because the match is on token boundaries', async () => {
    // Token boundaries, so `"2026-1"` is not "already said" by `"2026-11"`.
    const { workingDirectory, cardPath } = await corpusWithOneCard({ card: { date: { text: '2026-11' } } });
    const { standardOutput, exitCode } = await fill(workingDirectory, { date: '2026-1' });
    expect(exitCode, standardOutput).toBe(0);
    expect((await storedCard(cardPath)).date).toEqual({ text: '2026-1' });
    expect(standardOutput).toContain('date stored in the schema\'s object shape');
  });

  test('the object form replaces whatever is stored, which is how a date is narrowed', async () => {
    // An object is never compared against the stored text, so it can write what that text states.
    const stored = '2026-06-25 (property date, disputed by the title slide)';
    const { workingDirectory, cardPath } = await corpusWithOneCard({ card: { date: { text: stored } } });
    const { standardOutput, exitCode } = await fill(workingDirectory, { date: { text: '2026-06' } });
    expect(exitCode, standardOutput).toBe(0);
    expect((await storedCard(cardPath)).date).toEqual({ text: '2026-06' });
    expect(standardOutput, 'nothing was normalised, so nothing is reported as normalised').not.toContain('Sent as a bare string');
  });

  test('the line that reports a no-op names the object form, because nothing else on it can replace the date', async () => {
    const { workingDirectory } = await corpusWithOneCard({ card: { date: { text: READERS_DATE } } });
    const { standardOutput, exitCode } = await fill(workingDirectory, { date: '2026-06-25' });
    expect(exitCode, standardOutput).toBe(0);
    expect(standardOutput).toContain('date left as it stood — the card already says it; send {"text": …} to replace');
  });

  test('the stated limit: a date the stored text spells another way replaces it, because nothing parses a date', async () => {
    // The stated limit: recognising another spelling would need a date parser.
    const { workingDirectory, cardPath } = await corpusWithOneCard({ card: { date: { text: '25 juni 2026 — de eerste dia noemt de datum' } } });
    const { exitCode, standardOutput } = await fill(workingDirectory, { date: '2026-06-25' });
    expect(exitCode, standardOutput).toBe(0);
    expect((await storedCard(cardPath)).date).toEqual({ text: '2026-06-25' });
  });

  test('says per field what became of it, because one parenthetical cannot be true of both', async () => {
    const { workingDirectory } = await corpusWithOneCard({ card: { date: { text: READERS_DATE }, status: { text: 'actueel', value: 'current' } } });
    const { standardOutput, exitCode } = await fill(workingDirectory, { date: '2026-06-25', status: 'archived' });
    expect(exitCode, standardOutput).toBe(0);
    expect(standardOutput).toContain(
      'Sent as a bare string: date left as it stood — the card already says it; send {"text": …} to replace, '
        + 'status stored in the schema\'s object shape.',
    );
  });
});

/**
 * Nine retired fields held prose and are told where it belongs now; `type` and `scaffold` never did,
 * and are told where their answer comes from instead.
 */
describe('the reason a retired field is ignored matches the field', () => {
  const PROSE_MOVED_LINE = 'The people and decisions that matter belong in keyPoints';

  test('sends the prose of a retired section to keyPoints', async () => {
    const { workingDirectory } = await corpusWithOneCard();
    const { standardOutput, exitCode } = await fill(workingDirectory, { people: 'Alex Example (Example Agency)', decisions: 'Decided on slide 4.' });
    expect(exitCode, standardOutput).toBe(0);
    expect(standardOutput).toContain('no longer part of a card');
    expect(standardOutput).toContain(PROSE_MOVED_LINE);
  });

  test('says where the kind of document and the scaffold marker went, and not that they belong in keyPoints', async () => {
    const { workingDirectory } = await corpusWithOneCard();
    const { standardOutput, exitCode } = await fill(workingDirectory, { type: 'presentation (pptx)', scaffold: false });
    expect(exitCode, standardOutput).toBe(0);
    expect(standardOutput).toContain('type — the kind of document is worked out from the path');
    expect(standardOutput).toContain('scaffold — whether a card is still an unfilled scaffold is read off its prose');
    expect(standardOutput, 'neither field ever held the prose that sentence is about').not.toContain(PROSE_MOVED_LINE);
  });

  test('classifies every retired field, so none is reported as derived from the manifest', async () => {
    // One list split in two, so a field retired later cannot fall between them.
    const { workingDirectory } = await corpusWithOneCard();
    const patch = Object.fromEntries(RETIRED_CARD_FIELDS.map((field) => [field, 'whatever an older prompt sends']));
    const { standardOutput, exitCode } = await fill(workingDirectory, patch);
    expect(exitCode, standardOutput).toBe(0);
    const derivedLine = standardOutput.split('\n').find((line) => line.includes('derived from the manifest')) ?? '';
    for (const field of RETIRED_CARD_FIELDS) {
      expect(derivedLine, `${field} is reported as derived from the manifest`).not.toContain(field);
      expect(standardOutput, `${field} is not reported at all`).toContain(field);
    }
  });
});
