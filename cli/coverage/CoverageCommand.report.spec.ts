// A probe process, because `lib/platform/Paths.ts` resolves the working directory at module load.
import { expect, test } from 'bun:test';

import { runScratchCorpusProbe } from '../../lib/tooling/dev/CompileScratchCorpus';
import { commandModulePath }     from '../../lib/tooling/dev/LibraryModule';

const DECK_PATH = 'Strategie/VWO Jaarplan 2026.pptx';

const CORPUS_WITHOUT_AN_INDEX = {
  files: {
    [`kb/_extracted/${DECK_PATH}/text.txt`]: '=== Slide 1 ===\nRegional housing programme of the Vereniging Wonen en Omgeving\nThree regions, one steering group.\n',
    'kb/manifest.json':                      JSON.stringify({
      last_sync: '2026-01-01T00:00:00Z',
      files:     {
        [DECK_PATH]: {
          path: DECK_PATH, sha256: 'b'.repeat(64), size: 12, mtime: '2026-01-01T00:00:00Z', version: 1, status: 'active',
        },
      },
    }),
  },
};

const PROBE = [
  `import { coverageReport } from ${JSON.stringify(commandModulePath('coverage/CoverageCommand.ts'))};`,
  'import { existsSync } from "fs";',
  'const indexDirectory = `${process.env.VKB_WORK_ROOT}/kb/index`;',
  'const options = { perSection: null, depth: null, category: null, notNear: false, hybrid: false };',
  'const draft = "# Housing\\n\\nThe regional housing programme and its steering group.";',
  'const report: Record<string, unknown> = {};',
  'try { await coverageReport(draft, options); report.readOnly = "answered"; } catch (error) {',
  '  report.readOnly = { name: (error as Error).name, status: (error as { status?: number }).status ?? null };',
  '}',
  'report.indexAfterReadOnly = existsSync(indexDirectory);',
  'const built = await coverageReport(draft, options, { rebuildStaleIndex: true });',
  'report.builtSectionCount = built.sectionCount;',
  'report.builtCandidateDocuments = built.sections.flatMap((section) => section.candidates.map((candidate) => candidate.doc));',
  'report.indexAfterRebuild = existsSync(indexDirectory);',
  'console.log(JSON.stringify(report));',
].join('\n');

test('a route\'s coverage run writes no index and says which command builds one; the command\'s run builds it', async () => {
  const report = await runScratchCorpusProbe<{
    readOnly:                unknown;
    indexAfterReadOnly:      boolean;
    builtSectionCount:       number;
    builtCandidateDocuments: string[];
    indexAfterRebuild:       boolean;
  }>(CORPUS_WITHOUT_AN_INDEX, PROBE);
  expect(report.readOnly).toEqual({ name: 'OperationRefusal', status: 503 });
  expect(report.indexAfterReadOnly).toBe(false);
  expect(report.builtSectionCount).toBe(1);
  expect(report.builtCandidateDocuments).toContain(DECK_PATH);
  expect(report.indexAfterRebuild).toBe(true);
});
