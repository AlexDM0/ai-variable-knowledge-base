/**
 * `vkb update` step 5 must return rather than throw: it rebuilds the index first, so after a throw a
 * re-run would skip it and never reach the later migrations. The dense failure is induced through the
 * write path (a directory where `index/dense.vec` goes), in a probe process since the paths bind at import.
 */
import { expect, test } from 'bun:test';

import { runScratchCorpusProbe } from './dev/CompileScratchCorpus';
import { libraryModulePath }     from './dev/LibraryModule';

const MODEL_ID = 'qwen3-embedding-0.6b';

const LATER_MIGRATION_MARKER = 'a later migration ran';

test('a dense store that cannot be written is reported in the summary and stops no later migration', async () => {
  const report = await runScratchCorpusProbe<{ applied: string[] }>(
    {
      config: { embedding_model: MODEL_ID },
      files:  {
        'kb/index/bm25.json':                         JSON.stringify({ formatVersion: 1 }),
        // Nothing to embed, so the stage reaches its write, which a directory in the way then refuses.
        'kb/_extracted/Alpha/Deck.pptx/text.txt':     '\n',
        'kb/index/dense.vec/occupied-by-a-directory': 'so the store cannot be written',
      },
    },
    [
      `import { rebuildStaleFormatSearchIndex } from ${JSON.stringify(libraryModulePath('tooling/Update.ts'))};`,
      'const report: Record<string, unknown> = {};',
      'const applied: string[] = [];',
      // No try/catch: a throw would exit the probe non-zero.
      'await rebuildStaleFormatSearchIndex(applied);',
      // Stands in for step 5b onwards: proves control returned.
      `applied.push(${JSON.stringify(LATER_MIGRATION_MARKER)});`,
      'report.applied = applied;',
      'console.log(JSON.stringify(report));',
    ].join('\n'),
  );
  expect(report.applied[0]).toBe('search index rebuilt (stale format): 0 chunks');
  // The failure is in `applied`, the list a person reads, with the command that retries it.
  const denseLines = report.applied.filter((line) => line.startsWith('Dense index NOT rebuilt: '));
  expect(denseLines).toHaveLength(1);
  expect(denseLines[0]).toContain('run `vkb index` to retry');
  expect(report.applied.at(-1)).toBe(LATER_MIGRATION_MARKER);
});
