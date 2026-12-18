import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import {
  cardStating,
  runScratchCorpusProbe,
  withScratchCorpus,
  writeScratchCorpus
} from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath } from '../../tooling/dev/LibraryModule';

const TWO_CARDS = {
  'A/One': cardStating('A/Deck.pptx'),
  'B/Two': cardStating('B/Deck.docx'),
};

interface StalenessReport {
  freshBuild:              boolean;
  afterEditingACard:       boolean;
  afterRebuildingTheIndex: boolean;
  afterDeletingACard:      boolean;
  loadedWithoutAReadStamp: boolean;
}

async function measureStaleness(): Promise<StalenessReport> {
  return runScratchCorpusProbe<StalenessReport>(
    { cards: TWO_CARDS },
    [
      `import { buildIndex, loadIndex, searchIndexIsStale } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
      `import { BM25_FILE, SUMMARIES } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
      'import { rm } from "fs/promises";',
      'import { join } from "path";',
      'const report: Record<string, unknown> = {};',
      'const cardPath = join(SUMMARIES, "A", "One.json");',
      'const editTheCard = async (marker: string) => {',
      '  const card = JSON.parse(await Bun.file(cardPath).text());',
      '  card.purpose += " " + marker;',
      '  await Bun.write(cardPath, JSON.stringify(card, null, 2) + "\\n");',
      '};',
      // A build and an edit in the same millisecond read as stale by design, so let that millisecond pass.
      'const settle = () => Bun.sleep(20);',

      'let index = await buildIndex();',
      'await settle();',
      'report.freshBuild = await searchIndexIsStale(index);',

      'await editTheCard("rewritten after the index was built");',
      'report.afterEditingACard = await searchIndexIsStale(index);',

      'await settle();',
      'index = await buildIndex();',
      'await settle();',
      'report.afterRebuildingTheIndex = await searchIndexIsStale(index);',

      // A deleted card is noticed only through the directory's bumped mtime.
      'await rm(join(SUMMARIES, "B", "Two.json"));',
      'report.afterDeletingACard = await searchIndexIsStale(index);',

      'const onDisk = JSON.parse(await Bun.file(BM25_FILE).text());',
      'delete onDisk.readPhaseStartedAtMs;',
      'await Bun.write(BM25_FILE, JSON.stringify(onDisk));',
      'report.loadedWithoutAReadStamp = (await loadIndex()) !== null;',

      'console.log(JSON.stringify(report));',
    ].join('\n'),
  );
}

describe('searchIndexIsStale', () => {
  test('fires on card edits and deletions, and settles after a rebuild', async () => {
    const report = await measureStaleness();
    expect(report.freshBuild).toBe(false);
    expect(report.afterEditingACard).toBe(true);
    expect(report.afterRebuildingTheIndex).toBe(false);
    expect(report.afterDeletingACard).toBe(true);
    expect(report.loadedWithoutAReadStamp).toBe(false);
  }, 30000);
});

interface EqualMtimeReport {
  cardMtimeMatchedTheIndexExactly: boolean;
  editedInTheIndexsOwnMillisecond: boolean;
  editedOneMillisecondEarlier:     boolean;
}

/**
 * A card whose mtime is exactly the index's read stamp, with one millisecond earlier as the control. Every
 * directory is pushed back first, or its own mtime would answer before the card is consulted.
 */
async function measureTheEqualMtimeBoundary(): Promise<EqualMtimeReport> {
  return runScratchCorpusProbe<EqualMtimeReport>(
    { cards: TWO_CARDS },
    [
      `import { buildIndex, searchIndexIsStale } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
      `import { SUMMARIES } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
      'import { stat, utimes } from "fs/promises";',
      'import { join } from "path";',
      'const report: Record<string, unknown> = {};',

      'const index = await buildIndex();',
      'const indexReadStampMs = index.readPhaseStartedAtMs;',
      'const wellBeforeTheBuild = new Date(indexReadStampMs - 5000);',
      'for (const directoryOrCard of [SUMMARIES, join(SUMMARIES, "A"), join(SUMMARIES, "B"), join(SUMMARIES, "B", "Two.json")]) {',
      '  await utimes(directoryOrCard, wellBeforeTheBuild, wellBeforeTheBuild);',
      '}',

      'const cardPath = join(SUMMARIES, "A", "One.json");',
      'await utimes(cardPath, new Date(indexReadStampMs), new Date(indexReadStampMs));',
      'report.cardMtimeMatchedTheIndexExactly = (await stat(cardPath)).mtimeMs === indexReadStampMs;',
      'report.editedInTheIndexsOwnMillisecond = await searchIndexIsStale(index);',

      'await utimes(cardPath, new Date(indexReadStampMs - 1), new Date(indexReadStampMs - 1));',
      'report.editedOneMillisecondEarlier = await searchIndexIsStale(index);',

      'console.log(JSON.stringify(report));',
    ].join('\n'),
  );
}

interface MarkerProbeReport {
  loaded:                 boolean;
  stale:                  boolean | null;
  minutesAreConfidential: boolean | null;
}

const MARKER_PROBE = (buildFirst: boolean): string => [
  `import { buildIndex, loadIndex, searchIndexIsStale } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
  `const index = ${buildFirst ? 'await buildIndex()' : 'await loadIndex()'};`,
  'console.log(JSON.stringify({',
  '  loaded: index !== null,',
  '  stale: index ? await searchIndexIsStale(index) : null,',
  '  minutesAreConfidential: index ? index.chunks.some((chunk) => chunk.doc.startsWith("Finance/Minutes") && chunk.confidential === true) : null,',
  '}));',
].join('\n');

/** The configured markers are read at module load, so a changed setting is only seen by the next process. */
async function probeIn<ProbeResult>(workingDirectory: string, probeSource: string): Promise<ProbeResult> {
  const probePath = join(workingDirectory, 'marker-probe.ts');
  await Bun.write(probePath, probeSource);
  const probeProcess = Bun.spawn(['bun', 'run', probePath], { env: { ...process.env, VKB_WORK_ROOT: workingDirectory }, stdout: 'pipe', stderr: 'pipe' });
  const [standardOutput, standardError, exitCode] = await Promise.all([
    new Response(probeProcess.stdout).text(),
    new Response(probeProcess.stderr).text(),
    probeProcess.exited,
  ]);
  if (exitCode !== 0) throw new Error(`the marker probe exited with ${exitCode}:\n${standardError}`);
  return JSON.parse(standardOutput.trimEnd().split('\n').at(-1) ?? '') as ProbeResult;
}

describe('a changed confidential_markers setting', () => {
  test('makes the index stale, because an uncarded document\'s stamp was read off the old markers', async () => {
    // No cards, so the markers are the only thing that moves between the probes.
    const minutes = { 'kb/_extracted/Finance/Minutes [conf].docx/text.txt': 'Minutes of the budget meeting.' };
    await withScratchCorpus({ files: minutes, config: { confidential_markers: ['conf'] } }, async (workingDirectory) => {
      const built = await probeIn<MarkerProbeReport>(workingDirectory, MARKER_PROBE(true));
      expect(built.minutesAreConfidential, 'the fixture: the marker stamps the minutes').toBe(true);
      expect(built.stale, 'and a fresh build under unchanged markers is current').toBe(false);

      await writeScratchCorpus(workingDirectory, { config: { confidential_markers: ['vertrouwelijk'] } });
      const afterTheMarkersChanged = await probeIn<MarkerProbeReport>(workingDirectory, MARKER_PROBE(false));
      expect(afterTheMarkersChanged.loaded).toBe(true);
      expect(afterTheMarkersChanged.minutesAreConfidential, 'the stamp on disk still says confidential').toBe(true);
      expect(afterTheMarkersChanged.stale, 'so the index built under the old markers is stale').toBe(true);

      await writeScratchCorpus(workingDirectory, { config: { confidential_markers: ['conf'] } });
      expect((await probeIn<MarkerProbeReport>(workingDirectory, MARKER_PROBE(false))).stale).toBe(false);

      const indexPath = join(workingDirectory, 'kb', 'index', 'bm25.json');
      const onDisk = JSON.parse(await Bun.file(indexPath).text()) as Record<string, unknown>;
      delete onDisk['confidentialMarkersFingerprint'];
      await Bun.write(indexPath, JSON.stringify(onDisk));
      expect((await probeIn<MarkerProbeReport>(workingDirectory, MARKER_PROBE(false))).loaded, 'an index without it reads as absent').toBe(false);
    });
  }, 30000);
});

describe('the mtime comparison is inclusive', () => {
  test('a card touched in the index\'s own millisecond is newer than the index, not equal to it', async () => {
    // The stamp is when the build started reading, so a card with an equal mtime may be missing from the
    // index; on a coarse-mtime filesystem that is the ordinary case, and the cost is one redundant rebuild.
    const report = await measureTheEqualMtimeBoundary();
    expect(report.cardMtimeMatchedTheIndexExactly, 'the filesystem kept the exact millisecond, so this case really is the boundary').toBe(true);
    expect(report.editedInTheIndexsOwnMillisecond, 'an equal mtime reads as stale').toBe(true);
    expect(report.editedOneMillisecondEarlier, 'while a card genuinely older than the build does not').toBe(false);
  }, 30000);
});
