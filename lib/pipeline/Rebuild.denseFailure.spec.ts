/**
 * A dense stage that fails must not stop the rebuild before `INDEX.md`. The failure is induced
 * through the write path so it happens inside the stage on every machine, with or without a model.
 */
import { expect, test } from 'bun:test';

import { runScratchCorpusProbe } from '../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }     from '../tooling/dev/LibraryModule';

const MODEL_ID = 'qwen3-embedding-0.6b';
const DOCUMENT_PATH = 'Alpha/Deck.pptx';

/** One document whose extraction holds no text, so the dense stage reaches its write with no model. */
const CORPUS_LAYOUT = {
  config: { embedding_model: MODEL_ID },
  files:  {
    'kb/_extracted/Alpha/Deck.pptx/text.txt': '\n',
    'kb/manifest.json':                       JSON.stringify({
      last_sync: '2026-01-01T00:00:00Z',
      files:     {
        [DOCUMENT_PATH]: {
          path:    DOCUMENT_PATH,
          sha256:  'a'.repeat(64),
          size:    12,
          mtime:   '2026-01-01T00:00:00Z',
          version: 1,
          status:  'active',
        },
      },
    }),
    // A rename over a directory is refused by every filesystem, as a full disk would refuse it.
    'kb/index/dense.vec/occupied-by-a-directory': 'so the store cannot be written',
  },
};

test('a dense stage that cannot write its store does not stop INDEX.md from being rebuilt', async () => {
  const report = await runScratchCorpusProbe<{
    denseOutcome:      string;
    denseReason:       string | null;
    denseIndexLine:    string | null;
    knowledgeBaseText: string;
    documentCount:     number;
  }>(
    CORPUS_LAYOUT,
    [
      `import { rebuildDerivedArtifacts } from ${JSON.stringify(libraryModulePath('pipeline/Rebuild.ts'))};`,
      `import { KB_INDEX_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
      'const report: Record<string, unknown> = {};',
      // No try/catch: if the stage threw, the probe would exit non-zero.
      'const rebuild = await rebuildDerivedArtifacts();',
      'report.denseOutcome = rebuild.denseIndex.outcome;',
      'report.denseReason = rebuild.denseIndex.reason;',
      'report.denseIndexLine = rebuild.denseIndexLine;',
      'report.knowledgeBaseText = await Bun.file(KB_INDEX_FILE).text();',
      'report.documentCount = rebuild.knowledgeBaseIndex.documentCount;',
      'console.log(JSON.stringify(report));',
    ].join('\n'),
  );
  expect(report.denseOutcome).toBe('failed');
  expect(report.denseReason).not.toBeNull();
  expect(report.denseIndexLine).toContain('Dense index NOT rebuilt: ');
  expect(report.denseIndexLine).toContain('run `vkb index` to retry');
  expect(report.documentCount).toBe(1);
  expect(report.knowledgeBaseText).toContain(DOCUMENT_PATH);
});
