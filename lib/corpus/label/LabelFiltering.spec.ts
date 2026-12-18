/**
 * These filters are a defensive second line (sync, extract and the label sweep already drop ignored
 * documents), so the fixture leaves extractions and cards on disk for an ignored document with no sync
 * since — the only state in which the filters can be observed. Builds run in a subprocess because
 * `lib/platform/Paths.ts` resolves the working directory at module load.
 */
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir }      from 'os';
import { join }        from 'path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';

import { testCard }          from '../../knowledge/card/CardFixtures';
import type { CardDocument } from '../../knowledge/card/CardSchema';
import { libraryModulePath } from '../../tooling/dev/LibraryModule';

const ALLOWED_DOCUMENT = 'Programme/Example deck.pptx';
const IGNORED_DOCUMENT = 'Personal/Private notes.docx';
const BUNDLED_DOCUMENT = 'Programme/Bundle source.docx';

const ALLOWED_CARD_PATH = 'Programme/Example deck.json';
const IGNORED_CARD_PATH = 'Personal/Private notes.json';
const BUNDLED_CARD_PATH = 'Programme/Bundle.json';

/** A card resting on one or more sources, saying the one thing a test cares about. */
function cardStating(sources: string[], subject: string): CardDocument {
  return testCard({
    sources,
    purpose:   `What the source is for: ${subject}.`,
    keyPoints: `- Something the source says about ${subject}.`,
  });
}

const CARDS: Record<string, CardDocument> = {
  [ALLOWED_CARD_PATH]: cardStating([ALLOWED_DOCUMENT], 'the programme lead named on the deck'),
  [IGNORED_CARD_PATH]: cardStating([IGNORED_DOCUMENT], 'the person named only in the private notes'),
  [BUNDLED_CARD_PATH]: cardStating([BUNDLED_DOCUMENT, IGNORED_DOCUMENT], 'the agency both bundled documents describe'),
};

const EXTRACTIONS: Record<string, string> = {
  [ALLOWED_DOCUMENT]: 'The programme deck explains the delivery approach.\n',
  [IGNORED_DOCUMENT]: 'Private notes nobody outside the folder should ever read.\n',
  [BUNDLED_DOCUMENT]: 'The bundled source document describes the agency.\n',
};

const MANIFEST = {
  last_sync: '2026-01-01T00:00:00Z',
  files:     Object.fromEntries(
    [ALLOWED_DOCUMENT, IGNORED_DOCUMENT, BUNDLED_DOCUMENT].map((documentPath) => [
      documentPath,
      {
        path: documentPath, sha256: '0'.repeat(64), size: 1, mtime: '2026-01-01T00:00:00Z', version: 1
      },
    ]),
  ),
};

/** What one build of the fixture produced, reduced to the facts the filters are supposed to change. */
interface PipelineSnapshot {
  /** Every indexed chunk as `<doc>#<anchor>`, sorted — the whole searchable surface in one list. */
  indexedChunks:                string[];
  /** The corpus collection's document count, which is what BM25 scores every corpus hit against. */
  corpusDocumentCount:          number;
  /** What the index says it was built under, which is how a later run knows whether to trust it. */
  indexSourceLabelsFingerprint: string;
  /** A card chunk is filed under one source, so two cards can share a chunk name; this count catches a drop. */
  indexedCardCount:             number;
  /** `checkScaffoldPreconditions`, reported the way `vkb sync` prints it: the reason, or null. */
  scaffoldRefusalReasons:       Record<string, string | null>;
  /** What a dry `applySourceLabels` would delete; must agree with what the index dropped. */
  sweepWouldRemoveCards:        string[];
  sweepReportsMixedCards:       string[];
}

const temporaryDirectories: string[] = [];
afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

/** Build the fixture corpus with `labelsFile` in place (or none at all) and report what came out. */
async function buildFixturePipeline(labelsFile: unknown | null, extraCards: Record<string, CardDocument> = {}): Promise<PipelineSnapshot> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-label-filter-test-'));
  temporaryDirectories.push(workingDirectory);

  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({ content_language: 'en', kb_dir: 'kb' }),
  );
  if (labelsFile !== null) await Bun.write(join(workingDirectory, '.vkb', 'labels.json'), JSON.stringify(labelsFile));
  await Bun.write(join(workingDirectory, 'kb', 'manifest.json'), JSON.stringify(MANIFEST));
  for (const [relativePath, card] of Object.entries({ ...CARDS, ...extraCards })) {
    await Bun.write(join(workingDirectory, 'kb', 'summaries', relativePath), `${JSON.stringify(card, null, 2)}\n`);
  }
  for (const [documentPath, extraction] of Object.entries(EXTRACTIONS)) {
    await Bun.write(join(workingDirectory, '01 - Sources', documentPath), 'binary-ish placeholder');
    await Bun.write(join(workingDirectory, 'kb', '_extracted', documentPath, 'text.txt'), extraction);
  }

  const probePath = join(workingDirectory, 'pipeline-probe.ts');
  await Bun.write(
    probePath,
    [
      `import { buildIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
      `import { scaffoldCards } from ${JSON.stringify(libraryModulePath('knowledge/card/Card.ts'))};`,
      `import { applySourceLabels } from ${JSON.stringify(libraryModulePath('corpus/label/LabelEnforcement.ts'))};`,
      `import { loadSourceLabels } from ${JSON.stringify(libraryModulePath('corpus/SourceLabels.ts'))};`,
      'const index = await buildIndex();',
      `const outcomes = await scaffoldCards(${JSON.stringify([ALLOWED_DOCUMENT, IGNORED_DOCUMENT])});`,
      // Dry run: a real sweep would tear down the corpus the snapshot describes.
      'const sweep = await applySourceLabels(await loadSourceLabels(), { dryRun: true });',
      'console.log(JSON.stringify({',
      '  indexedChunks: index.chunks.map((chunk) => chunk.doc + "#" + chunk.anchor).sort(),',
      '  corpusDocumentCount: index.documentCount,',
      '  indexSourceLabelsFingerprint: index.sourceLabelsFingerprint,',
      '  indexedCardCount: index.chunks.filter((chunk) => chunk.anchor === "card").length,',
      '  scaffoldRefusalReasons: Object.fromEntries(outcomes.map((outcome) => [outcome.documentPath, outcome.skippedBecause])),',
      '  sweepWouldRemoveCards: sweep.removedCards,',
      '  sweepReportsMixedCards: sweep.mixedCards.map((mixedCard) => mixedCard.card),',
      '}));',
    ].join('\n'),
  );

  const probeProcess = Bun.spawn(['bun', 'run', probePath], { env: { ...process.env, VKB_WORK_ROOT: workingDirectory }, stdout: 'pipe', stderr: 'pipe' });
  const [standardOutput, standardError, exitCode] = await Promise.all([
    new Response(probeProcess.stdout).text(),
    new Response(probeProcess.stderr).text(),
    probeProcess.exited,
  ]);
  if (exitCode !== 0) throw new Error(`the pipeline probe exited with ${exitCode}:\n${standardError}`);
  return JSON.parse(standardOutput.trimEnd().split('\n').at(-1) ?? '') as PipelineSnapshot;
}

/** Ignoring the whole `Personal` folder, which is how a user labels in practice. */
const PERSONAL_FOLDER_IGNORED = { mode: 'blacklist', labels: { Personal: 'ignored' } };

describe('a corpus whose labels ignore one folder', () => {
  let snapshot: PipelineSnapshot;
  beforeAll(async () => {
    snapshot = await buildFixturePipeline(PERSONAL_FOLDER_IGNORED);
  });

  test('the ignored document\'s extraction is not in the search index', () => {
    expect(snapshot.indexedChunks.filter((chunk) => chunk.startsWith(IGNORED_DOCUMENT))).toEqual([]);
    expect(snapshot.indexedChunks).toContain(`${ALLOWED_DOCUMENT}#`);
    expect(snapshot.indexedChunks).toContain(`${BUNDLED_DOCUMENT}#`);
  });

  test('a card resting only on the ignored document does not reach the index', () => {
    expect(snapshot.indexedChunks).not.toContain(`${IGNORED_DOCUMENT}#card`);
    expect(snapshot.indexedCardCount).toBe(2);
  });

  test('a bundled card mixing an ignored and an allowed source is kept whole', () => {
    expect(snapshot.indexedChunks).toContain(`${BUNDLED_DOCUMENT}#card`);
  });

  test('sync never scaffolds a card for an ignored document, and still scaffolds for an allowed one', () => {
    expect(snapshot.scaffoldRefusalReasons[IGNORED_DOCUMENT]).toContain('labeled `ignored`');
    expect(snapshot.scaffoldRefusalReasons[ALLOWED_DOCUMENT]).not.toContain('ignored');
  });

  test('the enforcement sweep deletes exactly the cards the pipeline filtered out', () => {
    expect(snapshot.sweepWouldRemoveCards).toEqual([`summaries/${IGNORED_CARD_PATH}`]);
    expect(snapshot.sweepReportsMixedCards).toEqual([`summaries/${BUNDLED_CARD_PATH}`]);
  });
});

/** The bundled card naming its ignored document first, so the chunk's `doc` cannot come from source order. */
describe('a bundled card that names its ignored document first', () => {
  const IGNORED_FIRST_BUNDLE_CARD_PATH = 'Programme/Ignored first bundle.json';
  let snapshot: PipelineSnapshot;
  beforeAll(async () => {
    const reorderedBundle = cardStating([IGNORED_DOCUMENT, ALLOWED_DOCUMENT], 'the agency the reordered bundle describes');
    snapshot = await buildFixturePipeline(PERSONAL_FOLDER_IGNORED, { [IGNORED_FIRST_BUNDLE_CARD_PATH]: reorderedBundle });
  });

  test('is filed under its allowed source, not under the one named first', () => {
    expect(snapshot.indexedChunks).toContain(`${ALLOWED_DOCUMENT}#card`);
    expect(snapshot.indexedChunks.filter((chunk) => chunk.startsWith(IGNORED_DOCUMENT))).toEqual([]);
  });

  test('is still kept whole — the ordering fix must not turn into a deletion', () => {
    expect(snapshot.sweepWouldRemoveCards).not.toContain(`summaries/${IGNORED_FIRST_BUNDLE_CARD_PATH}`);
    expect(snapshot.indexedCardCount).toBe(3);
  });
});

describe('a corpus with no labels file', () => {
  test('indexes exactly what a permissive labels file does, and holds every document', async () => {
    const [withoutLabelsFile, withPermissiveLabelsFile] = await Promise.all([
      buildFixturePipeline(null),
      buildFixturePipeline({ mode: 'blacklist', labels: {} }),
    ]);

    expect(withoutLabelsFile).toEqual(withPermissiveLabelsFile);

    for (const documentPath of [ALLOWED_DOCUMENT, IGNORED_DOCUMENT, BUNDLED_DOCUMENT]) {
      expect(withoutLabelsFile.indexedChunks).toContain(`${documentPath}#`);
    }
    expect(withoutLabelsFile.indexedChunks).toContain(`${IGNORED_DOCUMENT}#card`);
    expect(withoutLabelsFile.indexedCardCount).toBe(3);
    expect(withoutLabelsFile.scaffoldRefusalReasons[IGNORED_DOCUMENT]).not.toContain('labeled `ignored`');
  });
});
