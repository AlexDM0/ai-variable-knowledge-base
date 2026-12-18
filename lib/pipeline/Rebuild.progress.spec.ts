// The dense corpus's one document extracts to no text, so the dense stage runs with no model involved.
import { expect, test } from 'bun:test';

import { runScratchCorpusProbe } from '../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }     from '../tooling/dev/LibraryModule';

const DOCUMENT_PATH = 'Alpha/Deck.pptx';

function corpusLayoutWith(config: Record<string, unknown>, extractedText = '\n') {
  return {
    config,
    files: {
      'kb/_extracted/Alpha/Deck.pptx/text.txt': extractedText,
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
    },
  };
}

const REBUILD_IMPORT_LINE = `import { rebuildDerivedArtifacts } from ${JSON.stringify(libraryModulePath('pipeline/Rebuild.ts'))};`;

const PROBE_BODY = [
  REBUILD_IMPORT_LINE,
  'const stages: unknown[] = [];',
  'await rebuildDerivedArtifacts({ reportProgress: (progress) => { stages.push([progress.stage, progress.completed, progress.total]); } });',
  'console.log(JSON.stringify({ stages }));',
].join('\n');

test('a corpus opted into dense retrieval is shown every step, in the order the rebuild takes them', async () => {
  const report = await runScratchCorpusProbe<{ stages: unknown[] }>(corpusLayoutWith({ embedding_model: 'qwen3-embedding-0.6b' }), PROBE_BODY);
  expect(report.stages).toEqual([
    ['Rebuilding the joined texts', null, null],
    ['Rebuilding the search index', null, null],
    ['Updating the dense index', null, null],
    ['Writing the dense index', null, null],
    ['Writing INDEX.md', null, null],
  ]);
});

test('a reporter that throws is ignored, and the rebuild still reaches INDEX.md and the dense store', async () => {
  const report = await runScratchCorpusProbe<{ denseOutcome: string; documentCount: number }>(
    corpusLayoutWith({ embedding_model: 'qwen3-embedding-0.6b' }),
    [
      `import { rebuildDerivedArtifacts } from ${JSON.stringify(libraryModulePath('pipeline/Rebuild.ts'))};`,
      // No try/catch: an escaping throw fails the probe.
      'const rebuild = await rebuildDerivedArtifacts({ reportProgress: () => { throw new Error("a broken display"); } });',
      'console.log(JSON.stringify({ denseOutcome: rebuild.denseIndex.outcome, documentCount: rebuild.knowledgeBaseIndex.documentCount }));',
    ].join('\n'),
  );
  expect(report.denseOutcome).toBe('rebuilt');
  expect(report.documentCount).toBe(1);
});

test('the embedder handed to the rebuild is the one the dense stage embeds with', async () => {
  const report = await runScratchCorpusProbe<{ denseOutcome: string; textsEmbeddedByTheFake: number }>(
    corpusLayoutWith({ embedding_model: 'qwen3-embedding-0.6b' }, '=== Slide 1 ===\nRegional housing plan\nThe plan covers three regions.\n'),
    [
      REBUILD_IMPORT_LINE,
      'let textsEmbeddedByTheFake = 0;',
      'const countingEmbedder = async (texts: string[]) => {',
      '  textsEmbeddedByTheFake += texts.length;',
      '  return texts.map(() => { const vector = new Float32Array(1024); vector[0] = 1; return vector; });',
      '};',
      'const rebuild = await rebuildDerivedArtifacts({ embedder: countingEmbedder });',
      'console.log(JSON.stringify({ denseOutcome: rebuild.denseIndex.outcome, textsEmbeddedByTheFake }));',
    ].join('\n'),
  );
  expect(report.denseOutcome).toBe('rebuilt');
  expect(report.textsEmbeddedByTheFake).toBeGreaterThan(0);
});

test('a corpus that has not opted in is never shown a dense step', async () => {
  const report = await runScratchCorpusProbe<{ stages: unknown[] }>(corpusLayoutWith({}), PROBE_BODY);
  expect(report.stages).toEqual([
    ['Rebuilding the joined texts', null, null],
    ['Rebuilding the search index', null, null],
    ['Writing INDEX.md', null, null],
  ]);
});
