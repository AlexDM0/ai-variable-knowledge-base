/**
 * `vkb batch prepare` through the real binary against a real working directory — a subprocess,
 * because `lib/platform/Paths.ts` freezes the working directory at module load.
 */
import { existsSync, readFileSync } from 'fs';
import { mkdtemp, rm }              from 'fs/promises';
import { tmpdir }                   from 'os';
import { join }                     from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';

import { EXTRACTION_SIDECAR_BASENAME }     from '../../lib/platform/ExtractionLayout';
import { VKB_ENTRY_POINT, runVkb }         from '../../lib/tooling/dev/CliProcess';
import { cardStating, writeScratchCorpus } from '../../lib/tooling/dev/CompileScratchCorpus';
import { CARDS_ARE_NOT_VERIFIED }          from '../card/CardCommand';

const FIRST_DOCUMENT = 'Finance/Report.txt';
const SECOND_DOCUMENT = 'Finance/Memo.txt';

const createdWorkingDirectories: string[] = [];

afterAll(async () => {
  for (const workingDirectory of createdWorkingDirectories) await rm(workingDirectory, { recursive: true, force: true });
});

function manifestStating(documentPaths: readonly string[]): string {
  return JSON.stringify({
    last_sync: '2026-01-01T00:00:00Z',
    files:     Object.fromEntries(
      documentPaths.map((documentPath, index) => [
        documentPath,
        {
          path:    documentPath,
          sha256:  `${index}`.repeat(64).slice(0, 64),
          size:    64,
          mtime:   '2026-01-01T00:00:00Z',
          version: 1,
          status:  'active',
        },
      ]),
    ),
  });
}

/** Two documents with extractions and a card each; `written` picks finished readings or scaffolds. */
async function corpusWithTwoDocuments(written: boolean): Promise<string> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-batch-prepare-'));
  createdWorkingDirectories.push(workingDirectory);
  const cards: Record<string, ReturnType<typeof cardStating>> = {};
  for (const documentPath of [FIRST_DOCUMENT, SECOND_DOCUMENT]) {
    const card = cardStating(documentPath);
    if (!written) {
      card.purpose = '';
      card.keyPoints = '';
      // No date or status text either: a card holding a reader's words is fetched, not embedded.
      card.date = { text: '' };
      card.status = { text: '', value: 'unknown' };
    }
    cards[documentPath.replace(/\.txt$/, '')] = card;
  }
  await writeScratchCorpus(workingDirectory, {
    cards,
    files: {
      'kb/manifest.json':                            manifestStating([FIRST_DOCUMENT, SECOND_DOCUMENT]),
      [`kb/_extracted/${FIRST_DOCUMENT}/text.txt`]:  'The report says the first thing.\n',
      [`kb/_extracted/${SECOND_DOCUMENT}/text.txt`]: 'The memo says the second thing.\n',
    },
  });
  return workingDirectory;
}

interface PreparedBatchJson {
  schemaVersion:  number;
  batchId:        string | null;
  stage:          string;
  batchDirectory: string | null;
  scripts:        { file: string; path: string; documentCount: number; scriptBytes: number; overBudget: boolean }[];
  driver:         { file: string; path: string } | null;
  documents:               {
    relpath:        string;
    cardPath:       string;
    packetBytes:    number | null;
    packetEmbedded: boolean;
    fallbackReason: string | null;
  }[];
  pictures:                {
    key:            string;
    label:          string;
    documentCount:  number;
    folders:        string[];
    cropPath:       string | null;
    script:         string | null;
    packetBytes:    number | null;
    packetEmbedded: boolean;
    fallbackReason: string | null;
  }[];
  oversizedPackets:        { documentPath: string; bytes: number }[];
  scriptsOverBudget:       { file: string; scriptBytes: number }[];
  skipped:                 { documentPath: string; reason: string }[];
  removedBatchDirectories: string[];
  nextSteps:               string[];
}

async function prepare(workingDirectory: string, ...args: string[]): Promise<PreparedBatchJson> {
  const { standardOutput, standardError, exitCode } = await runVkb(['batch', 'prepare', ...args, '--json'], { workingDirectory });
  expect(exitCode, standardError).toBe(0);
  return JSON.parse(standardOutput) as PreparedBatchJson;
}

async function prepareAndReadStandardOutput(workingDirectory: string, ...args: string[]): Promise<string> {
  const { standardOutput, standardError, exitCode } = await runVkb(['batch', 'prepare', ...args], { workingDirectory });
  expect(exitCode, standardError).toBe(0);
  return standardOutput;
}

interface EmbeddedBatchDocumentJson {
  relpath:      string;
  metaPath?:    string;
  packetParts?:                    {
    header:       string;
    documentMap:  string;
    storedImages: string;
    writer:       { cardAsStored: string; glossary: string; diff: string; extraction: string | null };
  };
  cardState?: string;
  changed?:   boolean;
}

function embeddedBatchOf(scriptText: string): { shared: { fieldContract: string; conventions: string | null }; documents: EmbeddedBatchDocumentJson[] } {
  const opening = 'const EMBEDDED_BATCH = ';
  const literal = scriptText
    .slice(scriptText.indexOf(opening) + opening.length, scriptText.indexOf('\n// vkb:batch-header-end\n'))
    .replace(/;$/, '');
  return JSON.parse(literal) as { shared: { fieldContract: string; conventions: string | null }; documents: EmbeddedBatchDocumentJson[] };
}

describe('vkb batch prepare create', () => {
  test('lists the scripts and the documents, and writes them where it says it did', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);

    const prepared = await prepare(workingDirectory, 'create');

    expect(prepared.stage).toBe('create');
    expect(prepared.batchId).toMatch(/^create-\d{8}-[0-9a-f]{8}$/);
    expect(prepared.documents.map((document) => document.relpath).sort()).toEqual([SECOND_DOCUMENT, FIRST_DOCUMENT].sort());
    expect(prepared.scripts).toHaveLength(1);
    expect(existsSync(prepared.scripts[0]!.path)).toBe(true);
    expect(existsSync(join(prepared.batchDirectory!, 'manifest.json'))).toBe(true);
    expect(prepared.batchDirectory!.includes(join('.vkb', 'batches'))).toBe(true);
  });

  /** The driver is written beside the group scripts and named in the manifest; both must hold. */
  test('writes a driver beside the group scripts and names it in the manifest', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);

    const prepared = await prepare(workingDirectory, 'create', '--group-size', '1');

    expect(prepared.scripts).toHaveLength(2);
    expect(prepared.driver!.file).toBe('create.workflow.js');
    expect(prepared.driver!.path).toBe(join(prepared.batchDirectory!, 'create.workflow.js'));
    expect(existsSync(prepared.driver!.path)).toBe(true);

    const manifest = JSON.parse(readFileSync(join(prepared.batchDirectory!, 'manifest.json'), 'utf8')) as PreparedBatchJson;
    expect(manifest.driver).toEqual(prepared.driver);
    expect(manifest.schemaVersion).toBe(6);
    expect(prepared.schemaVersion).toBe(6);
    expect(Object.keys(manifest)).not.toContain('needsAPerson');

    // Absolute paths, because the runner opens a `scriptPath` without resolving it against anything.
    const driverText = readFileSync(prepared.driver!.path, 'utf8');
    for (const script of prepared.scripts) expect(driverText).toContain(JSON.stringify(script.path));
  });

  test('sends the orchestrator to the driver, keeping the scripts as the way to redo one group', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);
    const prepared = await prepare(workingDirectory, 'create');
    const printed = await prepareAndReadStandardOutput(workingDirectory, 'create');

    expect(prepared.nextSteps[0]).toContain('driver');
    // A written card is a finished one: no second stage.
    expect(prepared.nextSteps).toEqual(['run the generated driver with the Workflow tool', 'vkb lint', 'vkb new --done']);
    expect(printed).toContain(`Workflow({ scriptPath: "${prepared.driver!.path}" })`);
    expect(printed).toContain('Then: vkb lint');
    expect(printed).toContain('Then: vkb new --done');
    // The group scripts stay listed and runnable individually: that is how one group is redone.
    for (const script of prepared.scripts) expect(printed).toContain(script.path);
  });

  test('embeds the parts `vkb card packet` prints, not a paraphrase of them', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);
    const prepared = await prepare(workingDirectory, 'create');
    const scriptText = readFileSync(prepared.scripts[0]!.path, 'utf8');

    // The command's output minus the parts machinery; composition is pinned in `lib/ProcessBatchWorkflow.spec.ts`.
    const printed = await runVkb(['card', 'packet', `summaries/${FIRST_DOCUMENT.replace(/\.txt$/, '')}.json`], { workingDirectory });
    expect(printed.exitCode, printed.standardError).toBe(0);
    const distinctiveLine = 'The report says the first thing.';
    expect(printed.standardOutput).toContain(distinctiveLine);

    const embedded = embeddedBatchOf(scriptText);
    const parts = embedded.documents.find((document) => document.relpath === FIRST_DOCUMENT)!.packetParts!;
    expect(parts.header).toContain('VKB CARD PACKET');
    expect(parts.writer!.cardAsStored).toContain('THE CARD AS STORED');
    expect(parts.writer!.extraction).toContain(distinctiveLine);
    expect(parts.writer!.extraction!.trimEnd().endsWith('END OF EXTRACTION ##########')).toBe(true);
    for (const part of [parts.header, parts.documentMap, parts.writer!.cardAsStored, parts.writer!.glossary]) {
      expect(printed.standardOutput).toContain(part);
    }

    // The corpus-wide half is stated once per script, not per document.
    expect(embedded.documents).toHaveLength(2);
    expect(embedded.shared.fieldContract).toContain('Field contract (what `vkb card fill` accepts');
    expect(printed.standardOutput).toContain(embedded.shared.fieldContract);
    expect(scriptText.split('Field contract (what `vkb card fill` accepts').length - 1).toBe(1);
  });

  /** Without a `metaPath` from `vkb new --json`, the sidecar path is derived as the text file's sibling. */
  test('falls back to the sidecar beside the text, not to the text path with its suffix swapped', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);
    const prepared = await prepare(workingDirectory, 'create');
    const embedded = embeddedBatchOf(readFileSync(prepared.scripts[0]!.path, 'utf8'));

    for (const document of embedded.documents) {
      expect(document.metaPath).toBe(`_extracted/${document.relpath}/${EXTRACTION_SIDECAR_BASENAME}`);
      expect(document.metaPath).not.toContain('text.meta.json');
    }
  });

  test('marks a scaffold whose document has moved on as changed, so its fill carries --restamp', async () => {
    // A stub scaffolded at v1 whose document reached v3 before the checkpoint must still be told to restamp.
    const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-batch-prepare-'));
    createdWorkingDirectories.push(workingDirectory);
    const scaffold = cardStating(FIRST_DOCUMENT);
    scaffold.purpose = '';
    scaffold.keyPoints = '';
    scaffold.sourceVersion = 1;
    await writeScratchCorpus(workingDirectory, {
      cards: { [FIRST_DOCUMENT.replace(/\.txt$/, '')]: scaffold },
      files: {
        'kb/manifest.json': JSON.stringify({
          last_sync: '2026-01-01T00:00:00Z',
          files:     {
            [FIRST_DOCUMENT]: {
              path: FIRST_DOCUMENT, sha256: 'a'.repeat(64), size: 64, mtime: '2026-01-01T00:00:00Z', version: 3, status: 'active'
            },
          },
        }),
        [`kb/_extracted/${FIRST_DOCUMENT}/text.txt`]: 'The report says the first thing.\n',
      },
    });

    const prepared = await prepare(workingDirectory, 'create');
    const scriptText = readFileSync(prepared.scripts[0]!.path, 'utf8');
    const embedded = JSON.parse(
      scriptText.slice(scriptText.indexOf('const EMBEDDED_BATCH = ') + 'const EMBEDDED_BATCH = '.length, scriptText.indexOf('\n// vkb:batch-header-end\n')).replace(/;$/, ''),
    ) as { documents: { relpath: string; cardState: string; changed: boolean }[] };
    const document = embedded.documents.find((entry) => entry.relpath === FIRST_DOCUMENT)!;
    expect(document.cardState).toBe('stub');
    expect(document.changed).toBe(true);
  });

  test('splits at the group size, one script per group', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);
    const prepared = await prepare(workingDirectory, 'create', '--group-size', '1');
    expect(prepared.scripts).toHaveLength(2);
    for (const script of prepared.scripts) expect(script.documentCount).toBe(1);
  });

  test('`--only` narrows the batch, and refuses a path this stage has no work for', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);

    const prepared = await prepare(workingDirectory, 'create', '--only', FIRST_DOCUMENT);
    expect(prepared.documents.map((document) => document.relpath)).toEqual([FIRST_DOCUMENT]);

    const refused = await runVkb(['batch', 'prepare', 'create', '--only', 'Finance/Nothing.txt', '--json'], { workingDirectory });
    expect(refused.exitCode).toBe(1);
    expect(refused.standardError).toContain('no pending work');
  });

  test('leaves an over-large packet to be fetched rather than cutting it, and flags it', async () => {
    // Over the embedding limit: never truncated — the document keeps the fetch prompt and is named.
    const workingDirectory = await corpusWithTwoDocuments(false);
    await Bun.write(join(workingDirectory, 'kb', '_extracted', FIRST_DOCUMENT, 'text.txt'), `${'A long sentence about the report. '.repeat(8_000)}\n`);

    const prepared = await prepare(workingDirectory, 'create');
    const oversized = prepared.documents.find((document) => document.relpath === FIRST_DOCUMENT)!;
    const ordinary = prepared.documents.find((document) => document.relpath === SECOND_DOCUMENT)!;

    expect(oversized.packetEmbedded).toBe(false);
    expect(oversized.packetBytes).toBeGreaterThan(200_000);
    expect(oversized.fallbackReason).toContain('never truncated');
    expect(ordinary.packetEmbedded).toBe(true);
    expect(ordinary.packetBytes).toBeGreaterThan(0);
    expect(prepared.oversizedPackets).toEqual([{ documentPath: FIRST_DOCUMENT, bytes: oversized.packetBytes! }]);

    // Asserted on `packetParts` itself: `packetParts?.writer` would be undefined either way.
    const scriptText = readFileSync(prepared.scripts[0]!.path, 'utf8');
    const embedded = embeddedBatchOf(scriptText);
    expect(embedded.documents.find((document) => document.relpath === FIRST_DOCUMENT)!.packetParts).toBeUndefined();
    expect(embedded.documents.find((document) => document.relpath === SECOND_DOCUMENT)!.packetParts!.writer).toBeDefined();
  });

  test('says so and writes nothing when every card is a finished reading', async () => {
    const workingDirectory = await corpusWithTwoDocuments(true);
    const prepared = await prepare(workingDirectory, 'create');

    expect(prepared.batchId).toBeNull();
    expect(prepared.scripts).toEqual([]);
    // Stated rather than omitted, so `--json` has one shape on both paths.
    expect(prepared.driver).toBeNull();
    expect(prepared.schemaVersion).toBe(6);
    expect(prepared.nextSteps).toEqual(['vkb lint', 'vkb new --done']);
    expect(existsSync(join(workingDirectory, '.vkb', 'batches'))).toBe(false);
  });

  test('with nothing to prepare, still clears every earlier batch of this stage, and says which', async () => {
    // Swept even when nothing needs writing, so no stale runnable driver is left behind.
    const workingDirectory = await corpusWithTwoDocuments(true);
    const batches = join(workingDirectory, '.vkb', 'batches');
    for (const stale of ['create-20260101-aaaaaaaa', 'verify-20260101-cccccccc']) {
      await Bun.write(join(batches, stale, 'create.workflow.js'), '// a driver against a CLI that has moved\n');
    }
    await Bun.write(join(batches, 'notes-from-the-run.md'), 'what happened on the 3rd\n');

    const prepared = await prepare(workingDirectory, 'create');

    expect(prepared.batchId).toBeNull();
    expect(prepared.removedBatchDirectories).toEqual(['create-20260101-aaaaaaaa']);
    expect(existsSync(join(batches, 'create-20260101-aaaaaaaa'))).toBe(false);
    // Another stage's batch is not this one's to remove; stages are prepared in sequence.
    expect(existsSync(join(batches, 'verify-20260101-cccccccc'))).toBe(true);
    expect(existsSync(join(batches, 'notes-from-the-run.md'))).toBe(true);

    await Bun.write(join(batches, 'create-20260102-bbbbbbbb', 'create.workflow.js'), '// another\n');
    const printed = await prepareAndReadStandardOutput(workingDirectory, 'create');
    expect(printed).toContain('Nothing was written');
    expect(printed).toContain('create-20260102-bbbbbbbb');
    expect(printed).toContain('superseded');
  });
});

/** `vkb batch prepare verify` meets the card-verification refusal and a failing exit, not a batch. */
describe('vkb batch prepare verify', () => {
  test('is refused with the sentence saying cards are not verified, and writes nothing', async () => {
    // A non-empty sentence, or every `toContain` below would pass on any stderr.
    expect(CARDS_ARE_NOT_VERIFIED).toContain('Cards are not verified');
    const workingDirectory = await corpusWithTwoDocuments(true);

    for (const extraArguments of [[], ['--json']]) {
      const refused = await runVkb(['batch', 'prepare', 'verify', ...extraArguments], { workingDirectory });
      expect(refused.exitCode).toBe(1);
      expect(refused.standardError).toContain(CARDS_ARE_NOT_VERIFIED);
      expect(refused.standardError).not.toContain('Unknown stage');
      expect(refused.standardOutput).toBe('');
    }
    expect(existsSync(join(workingDirectory, '.vkb', 'batches'))).toBe(false);
  });

  test('any other word is an unknown stage, and the refusal names the three stages there are', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);
    const refused = await runVkb(['batch', 'prepare', 'check'], { workingDirectory });

    expect(refused.exitCode).toBe(1);
    expect(refused.standardError).toContain('Unknown stage: check');
    expect(refused.standardError).toContain('`create`');
    expect(refused.standardError).toContain('`describe`');
    expect(refused.standardError).toContain('`verify-pictures`');
    expect(refused.standardError).not.toContain('`verify`');
  });
});

/** Earlier batch directories hold scripts built from a superseded corpus, so preparing sweeps them. */
describe('preparing a batch clears the older batches', () => {
  test('removes every other batch of this stage it could have written, and says which', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);
    const batches = join(workingDirectory, '.vkb', 'batches');

    for (const stale of ['create-20260101-aaaaaaaa', 'create-20260102-bbbbbbbb', 'verify-20260101-cccccccc']) {
      await Bun.write(join(batches, stale, 'create-1.workflow.js'), '// a script against a corpus that has moved on\n');
    }
    await Bun.write(join(batches, 'notes-from-the-run.md'), 'what happened on the 3rd\n');
    await Bun.write(join(batches, 'my own copy', 'edited.workflow.js'), '// hand-edited\n');

    const prepared = await prepare(workingDirectory, 'create');

    expect(prepared.removedBatchDirectories).toEqual(['create-20260101-aaaaaaaa', 'create-20260102-bbbbbbbb']);
    expect(existsSync(join(batches, 'create-20260101-aaaaaaaa'))).toBe(false);
    expect(existsSync(join(batches, 'create-20260102-bbbbbbbb'))).toBe(false);
    // Another stage's batch stays: stages are prepared in sequence.
    expect(existsSync(join(batches, 'verify-20260101-cccccccc'))).toBe(true);
    expect(existsSync(join(batches, 'notes-from-the-run.md'))).toBe(true);
    expect(existsSync(join(batches, 'my own copy', 'edited.workflow.js'))).toBe(true);
    expect(existsSync(prepared.scripts[0]!.path)).toBe(true);
  });

  test('names the removed directories on stdout too', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);
    await Bun.write(join(workingDirectory, '.vkb', 'batches', 'create-20260101-aaaaaaaa', 'create-1.workflow.js'), '// stale\n');

    const printed = await prepareAndReadStandardOutput(workingDirectory, 'create');
    expect(printed).toContain('create-20260101-aaaaaaaa');
    expect(printed).toContain('superseded');
  });

  test('re-preparing the same batch overwrites it in place, keeping the content-addressed id', async () => {
    // The id hashes the inputs, so identical inputs overwrite the same directory rather than merge.
    const workingDirectory = await corpusWithTwoDocuments(false);
    const first = await prepare(workingDirectory, 'create');
    const stray = join(first.batchDirectory!, 'create-9.workflow.js');
    await Bun.write(stray, '// left by an earlier, wider split\n');

    const second = await prepare(workingDirectory, 'create');

    expect(second.batchId).toBe(first.batchId);
    expect(second.batchDirectory).toBe(first.batchDirectory);
    expect(second.removedBatchDirectories).toEqual([]);
    expect(existsSync(stray)).toBe(false);
    expect(existsSync(second.scripts[0]!.path)).toBe(true);
    // The driver is a `*.workflow.js` this run wrote, so its own sweep must keep it.
    expect(existsSync(second.driver!.path)).toBe(true);
  });
});

describe('--group-size', () => {
  test('closes a group at exactly the size given, and refuses a size that is not one', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);

    expect((await prepare(workingDirectory, 'create', '--group-size', '2')).scripts).toHaveLength(1);
    expect((await prepare(workingDirectory, 'create', '--group-size', '1')).scripts).toHaveLength(2);
    expect((await prepare(workingDirectory, 'create')).scripts).toHaveLength(1);

    for (const refused of ['0', '-1', '1.5', 'twenty']) {
      const result = await runVkb(['batch', 'prepare', 'create', '--group-size', refused, '--json'], { workingDirectory });
      expect(result.exitCode, `--group-size ${refused} was accepted`).toBe(1);
      expect(result.standardError).toContain('--group-size');
    }
  });

  test('is part of the batch id, so two splits of one corpus are two batches', async () => {
    // The Workflow tool journals per script, so a resume against a different split would misreplay.
    const workingDirectory = await corpusWithTwoDocuments(false);
    const wide = await prepare(workingDirectory, 'create', '--group-size', '2');
    const narrow = await prepare(workingDirectory, 'create', '--group-size', '1');
    expect(narrow.batchId).not.toBe(wide.batchId);
  });
});

/** The two picture stages, selecting keys through the real index built by `vkb index`. */
describe('the picture stages', () => {
  const DECK = 'Finance/Deck.pptx';
  const DESCRIBABLE_KEY = 'a'.repeat(64);
  const ORNAMENT_KEY = 'b'.repeat(64);

  /** A v13 sidecar: one picture well over the floor, one the per-document rule already called furniture. */
  const SIDECAR = JSON.stringify({
    schemaVersion:    1,
    extractorVersion: 13,
    extension:        '.pptx',
    anchors:          { unit: 'slide', count: 1, sheetNames: [] },
    units:            [{
      anchor:             'slide 1',
      textCharacters:     40,
      charts:             1,
      pictures:           2,
      diagrams:           0,
      tables:             0,
      flags:              ['chart'],
      layoutRiskPriority: 'medium',
      hidden:             false,
      renderedPage:       1,
      pictureRecords:     [
        {
          sha256: DESCRIBABLE_KEY, bytesSha256: DESCRIBABLE_KEY, kind: 'raster', coverage: 0.31, placement: '0,0,100,100', paragraph: null, furniture: false
        },
        {
          sha256: ORNAMENT_KEY, bytesSha256: ORNAMENT_KEY, kind: 'raster', coverage: 0.02, placement: '0,0,10,10', paragraph: null, furniture: true
        },
      ],
    }],
    tables: [],
  });

  function storedDescription(key: string, verified: boolean): string {
    return `${JSON.stringify({
      schemaVersion: 1,
      key,
      kind:          'chart',
      description:   'Staafdiagram van de omzet per kwartaal; Q4 is het hoogst.',
      text:          'Q1 Q2 Q3 Q4',
      describedFrom: 'crop',
      describedAt:   '2026-09-11T09:00:00.000Z',
      verified:      verified ? { sound: true, unresolved: [], verifiedAt: '2026-09-11T10:00:00.000Z' } : null,
    }, null, 1)}\n`;
  }

  const SLIDE_TEXT = 'Omzet per kwartaal.';

  async function corpusWithPictures(descriptions: Record<string, string> = {}, slideText: string = SLIDE_TEXT): Promise<string> {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-batch-pictures-'));
    createdWorkingDirectories.push(workingDirectory);
    const card = cardStating(DECK);
    await writeScratchCorpus(workingDirectory, {
      cards: { 'Finance/Deck': card },
      files: {
        'kb/manifest.json':                                        manifestStating([DECK]),
        [`kb/_extracted/${DECK}/text.txt`]:                        `=== Slide 1 ===\n${slideText}\n`,
        [`kb/_extracted/${DECK}/meta.json`]:                       SIDECAR,
        [`kb/_extracted/${DECK}/pictures/${DESCRIBABLE_KEY}.png`]: 'not a real png, and nothing in this test opens one',
        ...Object.fromEntries(
          Object.entries(descriptions).map(([key, contents]) => [`kb/_extracted/${DECK}/pictures/${key}.json`, contents]),
        ),
      },
    });
    const built = await runVkb(['index'], { workingDirectory });
    expect(built.exitCode, built.standardError).toBe(0);
    return workingDirectory;
  }

  test('`describe` takes the keys nobody has described, and never the furniture', async () => {
    const workingDirectory = await corpusWithPictures();
    const prepared = await prepare(workingDirectory, 'describe');

    expect(prepared.stage).toBe('describe');
    expect(prepared.batchId).toMatch(/^describe-\d{8}-[0-9a-f]{8}$/);
    expect(prepared.pictures.map((picture) => picture.key)).toEqual([DESCRIBABLE_KEY]);
    expect(prepared.documents).toEqual([]);
    expect(prepared.pictures[0]!.label).toBe(DESCRIBABLE_KEY.slice(0, 12));
    expect(prepared.pictures[0]!.folders).toEqual([DECK]);
    expect(prepared.pictures[0]!.cropPath).toBe(join(workingDirectory, 'kb', '_extracted', DECK, 'pictures', `${DESCRIBABLE_KEY}.png`));
    expect(prepared.driver!.file).toBe('describe.workflow.js');
    expect(existsSync(prepared.driver!.path)).toBe(true);
    // `vkb picture fill` leaves the index alone, and the stages select on its `described` flag.
    expect(prepared.nextSteps).toEqual([
      'run the generated driver with the Workflow tool',
      'vkb index',
      'vkb batch prepare verify-pictures --json',
    ]);
  });

  test('embeds the text `vkb picture packet` prints, not a paraphrase of it', async () => {
    const workingDirectory = await corpusWithPictures();
    const prepared = await prepare(workingDirectory, 'describe');

    const printed = await runVkb(['picture', 'packet', DESCRIBABLE_KEY], { workingDirectory });
    expect(printed.exitCode, printed.standardError).toBe(0);

    const scriptText = readFileSync(prepared.scripts[0]!.path, 'utf8');
    const embedded = JSON.parse(
      scriptText.slice(scriptText.indexOf('const EMBEDDED_BATCH = ') + 'const EMBEDDED_BATCH = '.length, scriptText.indexOf('\n// vkb:batch-header-end\n')).replace(/;$/, ''),
    ) as { pictures: { key: string; packet?: string }[] };

    expect(embedded.pictures).toHaveLength(1);
    expect(embedded.pictures[0]!.packet).toBe(printed.standardOutput.trimEnd());
    expect(embedded.pictures[0]!.packet).toContain('Describe the PICTURE, never its role in the document');
  });

  /** A rejected description is describe work again, and the embedded packet carries the rejection. */
  test('`describe` takes a key a checker rejected, and embeds the packet that says why', async () => {
    const rejected = {
      ...(JSON.parse(storedDescription(DESCRIBABLE_KEY, false)) as Record<string, unknown>),
      verified: { sound: false, unresolved: ['Q3 is de hoogste staaf, niet Q4'], verifiedAt: '2026-09-11T10:00:00.000Z' },
    };
    const workingDirectory = await corpusWithPictures({ [DESCRIBABLE_KEY]: `${JSON.stringify(rejected, null, 1)}\n` });
    const prepared = await prepare(workingDirectory, 'describe');
    expect(prepared.pictures.map((picture) => picture.key)).toEqual([DESCRIBABLE_KEY]);

    const printed = await runVkb(['picture', 'packet', DESCRIBABLE_KEY], { workingDirectory });
    const scriptText = readFileSync(prepared.scripts[0]!.path, 'utf8');
    const embedded = JSON.parse(
      scriptText.slice(scriptText.indexOf('const EMBEDDED_BATCH = ') + 'const EMBEDDED_BATCH = '.length, scriptText.indexOf('\n// vkb:batch-header-end\n')).replace(/;$/, ''),
    ) as { pictures: { key: string; packet?: string }[] };
    expect(embedded.pictures[0]!.packet).toBe(printed.standardOutput.trimEnd());
    expect(embedded.pictures[0]!.packet).toContain('REJECTED');
    expect(embedded.pictures[0]!.packet).toContain('    - Q3 is de hoogste staaf, niet Q4');

    const verifyStage = await prepare(workingDirectory, 'verify-pictures');
    expect(verifyStage.batchId).toBeNull();
  });

  test('`verify-pictures` takes the described keys no verdict covers, with the description under test', async () => {
    const workingDirectory = await corpusWithPictures({ [DESCRIBABLE_KEY]: storedDescription(DESCRIBABLE_KEY, false) });

    const describeStage = await prepare(workingDirectory, 'describe');
    expect(describeStage.batchId).toBeNull();
    expect(describeStage.pictures).toEqual([]);

    const prepared = await prepare(workingDirectory, 'verify-pictures');
    expect(prepared.pictures.map((picture) => picture.key)).toEqual([DESCRIBABLE_KEY]);
    expect(prepared.driver!.file).toBe('verify-pictures.workflow.js');
    expect(prepared.nextSteps).toContain('vkb batch prepare create --json');

    const scriptText = readFileSync(prepared.scripts[0]!.path, 'utf8');
    const embedded = JSON.parse(
      scriptText.slice(scriptText.indexOf('const EMBEDDED_BATCH = ') + 'const EMBEDDED_BATCH = '.length, scriptText.indexOf('\n// vkb:batch-header-end\n')).replace(/;$/, ''),
    ) as { pictures: { key: string; description?: { description: string }; packet?: string }[] };
    expect(embedded.pictures[0]!.description!.description).toContain('Staafdiagram');
  });

  /**
   * The checking stage embeds no packet: its prompt is the crop and the description, so placement
   * text would only count against `GENERATED_SCRIPT_BYTE_BUDGET`.
   */
  test('`verify-pictures` embeds no packet, so the slide\'s length cannot close its groups', async () => {
    const description = storedDescription(DESCRIBABLE_KEY, false);
    const longSlide = `${SLIDE_TEXT} `.repeat(7_500);
    const shortTextCorpus = await corpusWithPictures({ [DESCRIBABLE_KEY]: description });
    const longTextCorpus = await corpusWithPictures({ [DESCRIBABLE_KEY]: description }, longSlide);

    const overShortText = await prepare(shortTextCorpus, 'verify-pictures');
    const overLongText = await prepare(longTextCorpus, 'verify-pictures');

    // The corpora differ only in text this stage does not carry, and their paths are the same length.
    expect(overLongText.scripts[0]!.scriptBytes).toBe(overShortText.scripts[0]!.scriptBytes);
    expect(readFileSync(overLongText.scripts[0]!.path, 'utf8')).not.toContain(`${SLIDE_TEXT} ${SLIDE_TEXT}`);

    const row = overLongText.pictures[0]!;
    expect(row.packetEmbedded).toBe(false);
    expect(row.packetBytes).toBeNull();
    expect(row.fallbackReason).toBeNull();
    expect(overLongText.oversizedPackets).toEqual([]);

    // The describe stage still carries that text, so the lines above are about this stage.
    const describing = await prepare(await corpusWithPictures({}, longSlide), 'describe');
    expect(describing.pictures[0]!.packetBytes).toBeGreaterThan(100_000);
    expect(readFileSync(describing.scripts[0]!.path, 'utf8')).toContain(`${SLIDE_TEXT} ${SLIDE_TEXT}`);
  });

  /**
   * One read of `index/pictures.json` per batch, never one per key. Counted by a preload in the
   * command's own process, since the working directory is frozen at module load.
   */
  describe('the picture index is read for the batch, not for the key', () => {
    /** A deck placing `keyCount` describable pictures, indexed by the real `vkb index`. */
    async function corpusPlacing(keyCount: number): Promise<{ workingDirectory: string; keys: string[] }> {
      const keys = [...Array(keyCount).keys()].map((index) => `${index + 1}`.repeat(64));
      const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-batch-pictures-'));
      createdWorkingDirectories.push(workingDirectory);
      const card = cardStating(DECK);
      await writeScratchCorpus(workingDirectory, {
        cards: { 'Finance/Deck': card },
        files: {
          'kb/manifest.json':                  manifestStating([DECK]),
          [`kb/_extracted/${DECK}/text.txt`]:  `=== Slide 1 ===\n${SLIDE_TEXT}\n`,
          [`kb/_extracted/${DECK}/meta.json`]: JSON.stringify({
            schemaVersion:    1,
            extractorVersion: 13,
            extension:        '.pptx',
            anchors:          { unit: 'slide', count: 1, sheetNames: [] },
            units:            [{
              anchor:             'slide 1',
              textCharacters:     40,
              charts:             1,
              pictures:           keys.length,
              diagrams:           0,
              tables:             0,
              flags:              ['chart'],
              layoutRiskPriority: 'medium',
              hidden:             false,
              renderedPage:       1,
              pictureRecords:     keys.map((key) => ({
                sha256: key, bytesSha256: key, kind: 'raster', coverage: 0.31, placement: '0,0,100,100', paragraph: null, furniture: false
              })),
            }],
            tables: [],
          }),
        },
      });
      const built = await runVkb(['index'], { workingDirectory });
      expect(built.exitCode, built.standardError).toBe(0);
      return { workingDirectory, keys };
    }

    async function readsWhilePreparing(keyCount: number): Promise<{ pictureIndexReads: number; preparedKeys: number }> {
      const { workingDirectory, keys } = await corpusPlacing(keyCount);
      const counterPath = join(workingDirectory, 'count-picture-index-reads.ts');
      await Bun.write(counterPath, [
        '// Wraps `Bun.file` before vkb loads, counts the opens of the picture index, and prints the',
        '// tally on stderr at exit — stdout belongs to the command\'s own `--json`.',
        'const openFile = Bun.file;',
        'let pictureIndexReads = 0;',
        '(Bun as unknown as { file: unknown }).file = (...callArguments: Parameters<typeof openFile>) => {',
        '  const [path] = callArguments;',
        '  if (typeof path === \'string\' && path.endsWith(\'/index/pictures.json\')) pictureIndexReads += 1;',
        '  return openFile(...callArguments);',
        '};',
        'process.on(\'exit\', () => process.stderr.write(`PICTURE_INDEX_READS=${pictureIndexReads}\\n`));',
        '',
      ].join('\n'));

      const counted = Bun.spawn(
        ['bun', '--preload', counterPath, VKB_ENTRY_POINT, 'batch', 'prepare', 'describe', '--json'],
        { env: { ...Bun.env, VKB_WORK_ROOT: workingDirectory }, stdout: 'pipe', stderr: 'pipe' },
      );
      const [standardOutput, standardError, exitCode] = await Promise.all([
        new Response(counted.stdout).text(),
        new Response(counted.stderr).text(),
        counted.exited,
      ]);
      expect(exitCode, standardError).toBe(0);
      const tally = /PICTURE_INDEX_READS=(\d+)/.exec(standardError);
      expect(tally, `the counter printed nothing: ${standardError}`).not.toBeNull();
      const prepared = JSON.parse(standardOutput) as PreparedBatchJson;
      expect(prepared.pictures.map((picture) => picture.key).sort()).toEqual([...keys].sort());
      return { pictureIndexReads: Number(tally![1]), preparedKeys: prepared.pictures.length };
    }

    test('opens it the same number of times for one key and for five', async () => {
      const overOneKey = await readsWhilePreparing(1);
      const overFiveKeys = await readsWhilePreparing(5);

      expect(overOneKey.preparedKeys).toBe(1);
      expect(overFiveKeys.preparedKeys).toBe(5);
      // Twice: once for the worklist, once for the packets; a fifth key adds no read.
      expect(overFiveKeys.pictureIndexReads).toBe(overOneKey.pictureIndexReads);
      expect(overFiveKeys.pictureIndexReads).toBe(2);
    });
  });

  test('a description that carries a verdict is neither stage\'s work', async () => {
    const workingDirectory = await corpusWithPictures({ [DESCRIBABLE_KEY]: storedDescription(DESCRIBABLE_KEY, true) });
    for (const stage of ['describe', 'verify-pictures']) {
      const prepared = await prepare(workingDirectory, stage);
      expect(prepared.batchId, `${stage} prepared work for a checked description`).toBeNull();
      expect(prepared.pictures).toEqual([]);
    }
  });

  test('tells a person what it wrote and which one file to run', async () => {
    // The human report is a separate code path no `--json` run reaches.
    const workingDirectory = await corpusWithPictures();
    const prepared = await prepare(workingDirectory, 'describe');
    const printed = await prepareAndReadStandardOutput(workingDirectory, 'describe');

    expect(printed).toContain('1 picture(s) in 1 script(s), 1 with the packet already in the agent\'s prompt.');
    expect(printed).toContain(`Workflow({ scriptPath: "${prepared.driver!.path}" })`);
    expect(printed).toContain('Then: vkb index');
    expect(printed).toContain('Then: vkb batch prepare verify-pictures --json');
  });

  test('counts what a checking batch carries in its own words, never as packets it is missing', async () => {
    // The stage carries a description, not a packet, and says so.
    const workingDirectory = await corpusWithPictures({ [DESCRIBABLE_KEY]: storedDescription(DESCRIBABLE_KEY, false) });
    const printed = await prepareAndReadStandardOutput(workingDirectory, 'verify-pictures');

    expect(printed).toContain('1 picture(s) in 1 script(s), each with its stored description already in the agent\'s prompt.');
    expect(printed).not.toContain('0 with the packet');
    expect(printed).toContain('Then: vkb batch prepare create --json');
    expect(printed).toContain('If any verdict comes back unsound, the driver\'s summary sends you back through `vkb batch prepare describe --json` instead.');
  });

  test('says so and writes nothing when a corpus has no picture index at all', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);
    const prepared = await prepare(workingDirectory, 'describe');
    expect(prepared.batchId).toBeNull();
    expect(prepared.pictures).toEqual([]);
    expect(prepared.driver).toBeNull();
    expect(existsSync(join(workingDirectory, '.vkb', 'batches'))).toBe(false);
  });

  test('`--group-size` closes a picture group at exactly the size given', async () => {
    const workingDirectory = await corpusWithPictures();
    const prepared = await prepare(workingDirectory, 'describe', '--group-size', '1');
    expect(prepared.scripts).toHaveLength(1);
    expect(prepared.scripts[0]!.documentCount).toBe(1);
  });

  test('`--only` narrows by key, and refuses one this stage has no work for', async () => {
    const workingDirectory = await corpusWithPictures();

    const prepared = await prepare(workingDirectory, 'describe', '--only', DESCRIBABLE_KEY);
    expect(prepared.pictures.map((picture) => picture.key)).toEqual([DESCRIBABLE_KEY]);

    const refused = await runVkb(['batch', 'prepare', 'describe', '--only', ORNAMENT_KEY, '--json'], { workingDirectory });
    expect(refused.exitCode).toBe(1);
    expect(refused.standardError).toContain('no pending work');
  });

  /** A rejected key is refused by `verify-pictures` as `describe` work, not as a typo or finished work. */
  test('`--only` on `verify-pictures` names a key a check rejected as the describe stage\'s, by key and by label', async () => {
    const rejected = {
      ...(JSON.parse(storedDescription(DESCRIBABLE_KEY, false)) as Record<string, unknown>),
      verified: { sound: false, unresolved: ['Q3 is de hoogste staaf, niet Q4'], verifiedAt: '2026-09-11T10:00:00.000Z' },
    };
    const workingDirectory = await corpusWithPictures({ [DESCRIBABLE_KEY]: `${JSON.stringify(rejected, null, 1)}\n` });

    for (const written of [DESCRIBABLE_KEY, DESCRIBABLE_KEY.slice(0, 12)]) {
      const refused = await runVkb(['batch', 'prepare', 'verify-pictures', '--only', written, '--json'], { workingDirectory });
      expect(refused.exitCode).toBe(1);
      expect(refused.standardError).toContain(`--only names 1 picture(s) a check already judged NOT sound: ${written}.`);
      expect(refused.standardError).toContain('vkb batch prepare describe');
      expect(refused.standardError).not.toContain('typo');
    }
    const prepared = await prepare(workingDirectory, 'describe', '--only', DESCRIBABLE_KEY);
    expect(prepared.pictures.map((picture) => picture.key)).toEqual([DESCRIBABLE_KEY]);
  });
});

/**
 * A card needing prose whose document has no extraction is left out of `create` with the reason,
 * and `vkb new` keeps listing it. The document beside it is the control.
 */
describe('a card whose document has no extraction', () => {
  test('is not dispatched by `create`, and `vkb new` still lists it with the reason', async () => {
    const workingDirectory = await corpusWithTwoDocuments(false);
    await rm(join(workingDirectory, 'kb', '_extracted', FIRST_DOCUMENT), { recursive: true, force: true });

    const prepared = await prepare(workingDirectory, 'create');
    expect(prepared.documents.map((document) => document.relpath)).toEqual([SECOND_DOCUMENT]);
    const skippedEntry = prepared.skipped.find((entry) => entry.documentPath === FIRST_DOCUMENT);
    // A `.txt` has no extractor, so the remedy is reading the document, not a sync.
    expect(skippedEntry?.reason).toContain('extraction ✘ — no extractor for this file type, so no batch agent is given it');
    expect(skippedEntry?.reason).toContain('the orchestrator reads the document itself');
    expect(prepared.skipped.some((entry) => entry.documentPath === SECOND_DOCUMENT)).toBe(false);
    expect(prepared.nextSteps.some((step) => step.startsWith('fill the card of every document skipped for having no extractor yourself'))).toBe(true);
    expect(prepared.nextSteps.join('\n')).not.toContain('scaffolds its card');

    const worklist = await runVkb(['new', '--json'], { workingDirectory });
    expect(worklist.exitCode, worklist.standardError).toBe(0);
    const { cardsNeedingProse } = JSON.parse(worklist.standardOutput) as { cardsNeedingProse: { documentPath: string; stateDescription: string; hasExtraction: boolean }[] };
    const unextracted = cardsNeedingProse.find((row) => row.documentPath === FIRST_DOCUMENT);
    expect(unextracted?.hasExtraction).toBe(false);
    expect(unextracted?.stateDescription).toContain('card stub');
    expect(unextracted?.stateDescription).toContain('extraction ✘');
    const extracted = cardsNeedingProse.find((row) => row.documentPath === SECOND_DOCUMENT);
    expect(extracted?.stateDescription).toContain('card stub');
    expect(extracted?.stateDescription).not.toContain('extraction ✘');
  });

  /** Each skip cause has its own next step, and each case asserts the absence of the others. */
  async function corpusOf(documents: readonly { path: string; card: boolean; extraction: boolean }[]): Promise<string> {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-batch-prepare-skips-'));
    createdWorkingDirectories.push(workingDirectory);
    const cards: Record<string, ReturnType<typeof cardStating>> = {};
    const files: Record<string, string> = { 'kb/manifest.json': manifestStating(documents.map((document) => document.path)) };
    for (const document of documents) {
      if (document.card) {
        const card = cardStating(document.path);
        card.purpose = '';
        card.keyPoints = '';
        card.date = { text: '' };
        card.status = { text: '', value: 'unknown' };
        cards[document.path.replace(/\.[^.]+$/, '')] = card;
      }
      if (document.extraction) files[`kb/_extracted/${document.path}/text.txt`] = `The text of ${document.path}.\n`;
    }
    await writeScratchCorpus(workingDirectory, { cards, files });
    return workingDirectory;
  }

  test('a format vkb extracts, whose extraction is missing, is reported and never sent to wait for a scaffold', async () => {
    const unextracted = 'Finance/Report.docx';
    const workingDirectory = await corpusOf([
      { path: unextracted, card: true, extraction: false },
      { path: 'Finance/Memo.docx', card: true, extraction: true },
    ]);
    const prepared = await prepare(workingDirectory, 'create');
    expect(prepared.documents.map((document) => document.relpath)).toEqual(['Finance/Memo.docx']);
    const skippedEntry = prepared.skipped.find((entry) => entry.documentPath === unextracted);
    expect(skippedEntry?.reason).toContain('its extraction is missing or failed: report it to the user and write no card');
    expect(skippedEntry?.reason).toContain('the next `vkb sync` retries the extraction');
    expect(prepared.nextSteps.some((step) => step.startsWith('report every document skipped for a missing or failed extraction'))).toBe(true);
    expect(prepared.nextSteps.join('\n')).not.toContain('scaffolds its card');
    expect(prepared.nextSteps.join('\n')).not.toContain('no extractor');
  });

  test('a document with no card is the one skip sent to the sync that scaffolds it', async () => {
    const uncarded = 'Finance/Report.txt';
    const workingDirectory = await corpusOf([
      { path: uncarded, card: false, extraction: true },
      { path: 'Finance/Memo.txt', card: true, extraction: true },
    ]);
    const prepared = await prepare(workingDirectory, 'create');
    expect(prepared.skipped.find((entry) => entry.documentPath === uncarded)?.reason).toContain('card ✘');
    expect(prepared.nextSteps.some((step) => step.startsWith('settle every skipped document with no card') && step.includes('scaffolds its card'))).toBe(true);
    expect(prepared.nextSteps.join('\n')).not.toContain('missing or failed extraction');
    expect(prepared.nextSteps.join('\n')).not.toContain('no extractor');
  });
});
