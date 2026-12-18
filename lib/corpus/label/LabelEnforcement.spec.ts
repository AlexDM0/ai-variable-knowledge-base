import { mkdtemp, rm } from 'fs/promises';
import { tmpdir }      from 'os';
import { join }        from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';

import { testCard }                     from '../../knowledge/card/CardFixtures';
import { libraryModulePath }            from '../../tooling/dev/LibraryModule';
import type { LabelEnforcementSummary } from './LabelEnforcement';

const temporaryDirectories: string[] = [];

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

async function createTemporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

/**
 * Runs in a subprocess (paths resolve at module load): a dry run, the real run it predicts, and a
 * second real run that must find nothing left to do.
 */
describe('applySourceLabels over a temporary working directory', () => {
  interface ProbeResult {
    dryRunSummary:                             LabelEnforcementSummary;
    filesAfterDryRun:                          string[];
    firstRunSummary:                           LabelEnforcementSummary;
    filesAfterFirstRun:                        string[];
    secondRunSummary:                          LabelEnforcementSummary;
    /** Directories, so the pruning tests assert about pruning rather than about deleted files. */
    directoriesAfterFirstRun:                  string[];
    /** A sweep under the permissive default, which must remove nothing and prune nothing. */
    neutralRunSummary:                         LabelEnforcementSummary;
    directoriesBeforeNeutralRun:               string[];
    directoriesAfterNeutralRun:                string[];
    /** The shared rule, asked directly about the scaffolded stub — see the test that reads it. */
    scaffoldedStubRestsOnlyOnIgnoredDocuments: boolean;
  }

  const IGNORED_CARD = 'summaries/Private/secret.docx.json';
  const BUNDLED_CARD = 'summaries/Public/bundle.json';
  const ALLOWED_CARD = 'summaries/Public/report.docx.json';
  /** Not hand-written: `scaffoldCard` writes this one from the card schema defaults inside the probe. */
  const SCAFFOLDED_STUB_DOCUMENT = 'Private/scaffolded.docx';
  const SCAFFOLDED_STUB_CARD = 'summaries/Private/scaffolded.json';

  let probeResult: ProbeResult;

  async function runEnforcementProbe(): Promise<ProbeResult> {
    const workingDirectory = await createTemporaryDirectory('vkb-labels-apply-');
    await Bun.write(
      join(workingDirectory, '.vkb', 'config.json'),
      JSON.stringify({ content_language: 'en', kb_dir: 'kb', docs_dir: 'docs' }),
    );

    // `Private/Sub/old.docx` is alone in its folder, so whether `_extracted/Private/Sub` survives says
    // whether pruning happened; `Private` keeps a same-prefix neighbour.
    for (const relativeDocumentPath of ['Private/secret.docx', 'Private/Sub/old.docx', SCAFFOLDED_STUB_DOCUMENT, 'Public/report.docx', 'Public/deck.pptx']) {
      await Bun.write(join(workingDirectory, 'docs', ...relativeDocumentPath.split('/')), 'document content');
    }
    for (const [cardPath, sources] of [
      [IGNORED_CARD, ['Private/secret.docx']],
      [BUNDLED_CARD, ['Private/secret.docx', 'Public/report.docx']],
      [ALLOWED_CARD, ['Public/report.docx']],
      // `sources` cannot be empty, so a blank entry stands in for "names no document".
      ['summaries/Public/orphan.json', ['']],
    ] as const) {
      await Bun.write(join(workingDirectory, 'kb', ...cardPath.split('/')), `${JSON.stringify(testCard({ sources: [...sources] }), null, 2)}\n`);
    }
    // `Private/secret.docx.notes.txt` is a folder whose name merely starts the same way.
    for (const extractionFilePath of [
      'Private/secret.docx/text.txt',
      'Private/secret.docx/meta.json',
      'Private/secret.docx/previous.v2.txt',
      'Private/secret.docx/pages/page-1.png',
      'Private/secret.docx/pages/page-2.png',
      'Private/secret.docx/pages/source.pdf',
      'Private/secret.docx/pages/pages.json',
      'Private/secret.docx.notes.txt/text.txt',
      'Private/Sub/old.docx/text.txt',
      'Public/report.docx/text.txt',
      'Public/report.docx/meta.json',
      'Public/report.docx/pages/page-1.png',
      'Public/report.docx/pages/pages.json',
    ]) {
      await Bun.write(join(workingDirectory, 'kb', '_extracted', ...extractionFilePath.split('/')), 'derived bytes');
    }

    const probePath = join(workingDirectory, 'enforcement-probe.ts');
    await Bun.write(
      probePath,
      [
        'import { readdir } from "fs/promises";',
        'import { join, relative } from "path";',
        `import { applySourceLabels } from ${JSON.stringify(libraryModulePath('corpus/label/LabelEnforcement.ts'))};`,
        `import { scaffoldCard } from ${JSON.stringify(libraryModulePath('knowledge/card/Card.ts'))};`,
        `import { cardRestsOnlyOnIgnoredDocuments } from ${JSON.stringify(libraryModulePath('corpus/label/LabelEnforcement.ts'))};`,
        `import { loadCard } from ${JSON.stringify(libraryModulePath('knowledge/card/CardIo.ts'))};`,
        `const knowledgeBaseRoot = ${JSON.stringify(join(workingDirectory, 'kb'))};`,
        'const sourceLabels = { mode: "blacklist", labels: { Private: "ignored" } };',
        // Scaffolded by the real scaffolder, before the labels, since a stub for an ignored document
        // can only predate its label.
        `const scaffolded = await scaffoldCard(${JSON.stringify(SCAFFOLDED_STUB_DOCUMENT)}, { fileDate: "2013-12-23", sourceVersion: 1 });`,
        'const scaffoldedStubRestsOnlyOnIgnoredDocuments = cardRestsOnlyOnIgnoredDocuments(await loadCard(scaffolded.cardPath), sourceLabels);',
        'async function knowledgeBaseFiles(directory) {',
        '  const found = [];',
        '  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {',
        '    if (entry.isFile()) found.push(relative(knowledgeBaseRoot, join(entry.parentPath, entry.name)).split("\\\\").join("/"));',
        '  }',
        '  return found.sort();',
        '}',
        'async function knowledgeBaseDirectories(directory) {',
        '  const found = [];',
        '  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {',
        '    if (entry.isDirectory()) found.push(relative(knowledgeBaseRoot, join(entry.parentPath, entry.name)).split("\\\\").join("/"));',
        '  }',
        '  return found.sort();',
        '}',
        // An empty directory nobody labelled: pruning must not reach it.
        'const { mkdir } = await import("fs/promises");',
        'await mkdir(join(knowledgeBaseRoot, "summaries", "Planned Section"), { recursive: true });',
        'await mkdir(join(knowledgeBaseRoot, "_extracted", "Planned Extractions"), { recursive: true });',
        'const dryRunSummary = await applySourceLabels(sourceLabels, { dryRun: true });',
        'const filesAfterDryRun = await knowledgeBaseFiles(knowledgeBaseRoot);',
        'const firstRunSummary = await applySourceLabels(sourceLabels);',
        'const filesAfterFirstRun = await knowledgeBaseFiles(knowledgeBaseRoot);',
        'const directoriesAfterFirstRun = await knowledgeBaseDirectories(knowledgeBaseRoot);',
        'const secondRunSummary = await applySourceLabels(sourceLabels);',
        'const directoriesBeforeNeutralRun = await knowledgeBaseDirectories(knowledgeBaseRoot);',
        'const neutralRunSummary = await applySourceLabels({ mode: "blacklist", labels: {} });',
        'const directoriesAfterNeutralRun = await knowledgeBaseDirectories(knowledgeBaseRoot);',
        'console.log(JSON.stringify({ dryRunSummary, filesAfterDryRun, firstRunSummary, filesAfterFirstRun, secondRunSummary,',
        '  scaffoldedStubRestsOnlyOnIgnoredDocuments, directoriesAfterFirstRun, neutralRunSummary, directoriesBeforeNeutralRun,',
        '  directoriesAfterNeutralRun }));',
      ].join('\n'),
    );

    const probeProcess = Bun.spawn(['bun', 'run', probePath], { env: { ...process.env, VKB_WORK_ROOT: workingDirectory }, stdout: 'pipe', stderr: 'pipe' });
    const [standardOutput, standardError, exitCode] = await Promise.all([
      new Response(probeProcess.stdout).text(),
      new Response(probeProcess.stderr).text(),
      probeProcess.exited,
    ]);
    if (exitCode !== 0) throw new Error(`the enforcement probe exited with ${exitCode}:\n${standardError}`);
    return JSON.parse(standardOutput.trimEnd().split('\n').at(-1) ?? '') as ProbeResult;
  }

  test('the probe runs', async () => {
    probeResult = await runEnforcementProbe();
    expect(probeResult.firstRunSummary).toBeDefined();
  });

  test('a card whose every source is ignored is deleted', () => {
    expect(probeResult.firstRunSummary.removedCards).toContain(IGNORED_CARD);
    expect(probeResult.filesAfterFirstRun).not.toContain(IGNORED_CARD);
  });

  /** A tool-scaffolded stub's template metadata must not read as a source that keeps the card. */
  test('a pristine scaffolded stub for an ignored document is still deleted, template metadata and all', () => {
    expect(probeResult.firstRunSummary.removedCards).toContain(SCAFFOLDED_STUB_CARD);
    expect(probeResult.filesAfterFirstRun).not.toContain(SCAFFOLDED_STUB_CARD);
    expect(probeResult.firstRunSummary.mixedCards.map((mixedCard) => mixedCard.card)).not.toContain(SCAFFOLDED_STUB_CARD);
    expect(probeResult.scaffoldedStubRestsOnlyOnIgnoredDocuments).toBe(true);
  });

  test('a card mixing ignored and allowed sources is reported and left on disk', () => {
    expect(probeResult.firstRunSummary.mixedCards).toContainEqual({
      card:           BUNDLED_CARD,
      ignoredSources: ['Private/secret.docx'],
      allowedSources: ['Public/report.docx'],
    });
    expect(probeResult.filesAfterFirstRun).toContain(BUNDLED_CARD);
  });

  test('cards about allowed documents, and cards naming no document, are untouched', () => {
    expect(probeResult.filesAfterFirstRun).toContain(ALLOWED_CARD);
    expect(probeResult.filesAfterFirstRun).toContain('summaries/Public/orphan.json');
    expect(probeResult.firstRunSummary.mixedCards.map((mixedCard) => mixedCard.card)).not.toContain('summaries/Public/orphan.json');
  });

  test('the ignored document\'s whole extraction folder is deleted, and an allowed document\'s is not', () => {
    expect(probeResult.firstRunSummary.removedExtractions).toEqual(['Private/Sub/old.docx', 'Private/secret.docx']);
    expect(probeResult.filesAfterFirstRun).toContain('_extracted/Public/report.docx/text.txt');
    expect(probeResult.filesAfterFirstRun).toContain('_extracted/Public/report.docx/meta.json');
  });

  test('nothing of an ignored document survives the sweep', () => {
    expect(probeResult.filesAfterFirstRun.filter((path) => path.includes('Private/secret.docx'))).toEqual([
      '_extracted/Private/secret.docx.notes.txt/text.txt',
    ]);
  });

  test('a folder whose name merely starts the same way keeps its place', () => {
    expect(probeResult.firstRunSummary.removedExtractions).not.toContain('Private/secret.docx.notes.txt');
    expect(probeResult.filesAfterFirstRun).toContain('_extracted/Private/secret.docx.notes.txt/text.txt');
  });

  test('the rendering of an ignored document is removed whole, and an allowed document\'s is untouched', () => {
    expect(probeResult.firstRunSummary.removedRenderings).toEqual(['Private/secret.docx']);
    expect(probeResult.filesAfterFirstRun.some((path) => path.startsWith('_extracted/Private/secret.docx/'))).toBe(false);
    expect(probeResult.filesAfterFirstRun).toContain('_extracted/Public/report.docx/pages/page-1.png');
    expect(probeResult.filesAfterFirstRun).toContain('_extracted/Public/report.docx/pages/pages.json');
  });

  test('the extraction directory the sweep emptied is pruned, and one it did not empty is left alone', () => {
    expect(probeResult.directoriesAfterFirstRun).not.toContain('_extracted/Private/Sub');
    expect(probeResult.directoriesAfterFirstRun).toContain('_extracted/Private');
    expect(probeResult.directoriesAfterFirstRun).toContain('_extracted/Planned Extractions');
    expect(probeResult.directoriesAfterNeutralRun).toContain('_extracted/Planned Extractions');
  });

  test('a document that was never rendered contributes nothing, and a second run finds no rendering left', () => {
    expect(probeResult.firstRunSummary.removedRenderings).not.toContain('Private/scaffolded.docx');
    expect(probeResult.secondRunSummary.removedRenderings).toEqual([]);
    expect(probeResult.neutralRunSummary.removedRenderings).toEqual([]);
  });

  test('the dry run predicts the rendering removal without performing it', () => {
    expect(probeResult.dryRunSummary.removedRenderings).toEqual(['Private/secret.docx']);
    expect(probeResult.filesAfterDryRun).toContain('_extracted/Private/secret.docx/pages/page-1.png');
    expect(probeResult.filesAfterDryRun).toContain('_extracted/Private/secret.docx/pages/source.pdf');
  });

  test('directories the sweep emptied are cleaned up, and the roots themselves survive', () => {
    expect(probeResult.filesAfterFirstRun.some((path) => path.startsWith('summaries/Private/'))).toBe(false);
    expect(probeResult.filesAfterFirstRun.some((path) => path.startsWith('summaries/'))).toBe(true);
    expect(probeResult.filesAfterFirstRun.some((path) => path.startsWith('_extracted/'))).toBe(true);
    // Asserted over directories: the lines above would still pass with pruning removed.
    expect(probeResult.directoriesAfterFirstRun).not.toContain('summaries/Private');
  });

  /** Pruning may only clear what the sweep itself emptied; it runs on every sync, labels or not. */
  test('an empty directory the sweep did not empty is left alone', () => {
    expect(probeResult.directoriesAfterFirstRun).toContain('summaries/Planned Section');
    expect(probeResult.directoriesAfterNeutralRun).toContain('summaries/Planned Section');
  });

  test('a corpus whose labels ignore nothing has no directory removed at all', () => {
    expect(probeResult.neutralRunSummary.removedCards).toEqual([]);
    expect(probeResult.neutralRunSummary.removedExtractions).toEqual([]);
    expect(probeResult.directoriesAfterNeutralRun).toEqual(probeResult.directoriesBeforeNeutralRun);
  });

  test('the counts cover the documents on disk, not the manifest', () => {
    expect(probeResult.firstRunSummary.ignoredCount).toBe(3);
    expect(probeResult.firstRunSummary.allowedCount).toBe(2);
  });

  test('a dry run predicts the real run exactly and writes nothing', () => {
    // Field for field: the UI's preview must show exactly what the sweep does.
    expect(probeResult.dryRunSummary).toEqual(probeResult.firstRunSummary);
    expect(probeResult.filesAfterDryRun).toContain(IGNORED_CARD);
    expect(probeResult.filesAfterDryRun).toContain('_extracted/Private/secret.docx/text.txt');
    expect(probeResult.filesAfterDryRun).toContain('_extracted/Private/secret.docx/previous.v2.txt');
  });

  test('a second run finds nothing left to remove', () => {
    expect(probeResult.secondRunSummary.removedCards).toEqual([]);
    expect(probeResult.secondRunSummary.removedExtractions).toEqual([]);
    expect(probeResult.secondRunSummary.mixedCards.map((entry) => entry.card)).toEqual([BUNDLED_CARD]);
  });
});
