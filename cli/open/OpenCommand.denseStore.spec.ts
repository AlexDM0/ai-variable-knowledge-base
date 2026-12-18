/**
 * `vkb open` and `vkb search` must name the same dense-store state. The answers are compared with
 * each other as well as with the fixture's state, so a joint regression still fails. No model loads:
 * `densePortFor` reports an absent or stale store before looking for `llama-server`.
 */
import {
  mkdir,
  mkdtemp,
  rm,
  writeFile
} from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { afterAll, expect, test } from 'bun:test';

import { testCard }                             from '../../lib/knowledge/card/CardFixtures';
import { commandModulePath, libraryModulePath } from '../../lib/tooling/dev/LibraryModule';

const FIXTURE_DOCUMENTS = [
  { path: 'Finance/budget note.docx', extraction: 'The budget for this phase was approved in March by the steering group.' },
  { path: 'Finance/budget memo.docx', extraction: 'A memo about the budget, the steering group and the approval in March.' },
  { path: 'Finance/planning deck.pptx', extraction: '=== Slide 1 ===\nThe planning for the next phase, and the budget behind it.' },
];

/** The stale store is written through the real `writeDenseIndex`, describing a chunk the corpus lacks. */
const PROBE_SOURCE = [
  `import { buildIndex, loadIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
  `import { writeDenseIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/DenseIndexFile.ts'))};`,
  `import { densePortFor, hybridSearch } from ${JSON.stringify(libraryModulePath('knowledge/search/Hybrid.ts'))};`,
  `import { startOpenServer } from ${JSON.stringify(libraryModulePath('ui/server/OpenServer.ts'))};`,
  `import { EMBEDDING_MODELS } from ${JSON.stringify(libraryModulePath('content/Embedding.ts'))};`,
  `import { densePortFactoryForRunningChild, densePortLookupFor, searchHandlerFor } from ${JSON.stringify(commandModulePath('open/OpenCommand.ts'))};`,
  `import { createOpenOperations } from ${JSON.stringify(commandModulePath('open/OpenOperations.ts'))};`,
  '',
  'const model = EMBEDDING_MODELS["bge-m3"];',
  'await buildIndex();',
  'const index = await loadIndex();',
  '',
  'if (process.env["VKB_TEST_STALE_DENSE_STORE"] === "1") {',
  '  await writeDenseIndex({',
  '    model: model.id,',
  '    dims: model.dims,',
  // The index's own fingerprint, so only the chunk set makes the store stale.
  '    sourceLabelsFingerprint: index.sourceLabelsFingerprint,',
  '    chunkRefs: [{',
  '      doc: "Finance/a document this corpus never had.docx",',
  '      anchor: "document",',
  '      ordinal: 0,',
  '      part: 0,',
  '      textSha256: "0".repeat(64),',
  '      digest: "a".repeat(64),',
  '    }],',
  '    vectors: new Int8Array(model.dims),',
  '    scales: Float32Array.from([1]),',
  '  });',
  '}',
  '',
  // Never called — there is no port — but the factory's signature asks for one.
  'const embedderThatIsNeverCalled = async (texts) => texts.map(() => new Float32Array(model.dims));',
  'const runningServer = await startOpenServer({',
  '  operations: createOpenOperations({',
  '    searchHandler: searchHandlerFor(densePortFactoryForRunningChild(model, embedderThatIsNeverCalled), "none"),',
  '    coverageDensePortFor: densePortLookupFor(densePortFactoryForRunningChild(model, embedderThatIsNeverCalled), "none"),',
  '    runningModel: { model, embed: embedderThatIsNeverCalled },',
  '    denseUnavailableReason: null,',
  '  }),',
  '});',
  '',
  'const bootstrapResponse = await fetch(runningServer.bootstrapUrl, { redirect: "manual" });',
  'const sessionCookie = (bootstrapResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";',
  'const pageHeaders = { Cookie: sessionCookie, "Sec-Fetch-Site": "same-origin" };',
  'const servedAnswer = await (await fetch(`${runningServer.origin}/api/search?q=budget`, { headers: pageHeaders })).json();',
  'const servedSession = await (await fetch(`${runningServer.origin}/api/session`, { headers: pageHeaders })).json();',
  '',
  'const { port, fallback } = await densePortFor(index);',
  'const directAnswer = await hybridSearch(index, ["budget"], { hybrid: true, dense: port, fallback });',
  '',
  'runningServer.stop();',
  'await runningServer.stopped;',
  'console.log(JSON.stringify({',
  '  servedFallback: servedAnswer.fallback,',
  '  directFallback: directAnswer.fallback,',
  '  sessionDenseState: servedSession.dense?.state ?? null,',
  '  servedRanking: servedAnswer.ranking,',
  '  servedDocumentCount: servedAnswer.documents.length,',
  '  servedDenseModel: servedAnswer.denseModel,',
  '}));',
  '',
].join('\n');

const temporaryDirectories: string[] = [];

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

interface ProbeAnswer {
  servedFallback:      string;
  directFallback:      string;
  sessionDenseState:   string | null;
  servedRanking:       string;
  servedDocumentCount: number;
  servedDenseModel:    string | null;
}

async function everyAnswerFor(withAStaleStore: boolean): Promise<ProbeAnswer> {
  const corpusDirectory = await mkdtemp(join(tmpdir(), 'vkb-open-dense-store-'));
  const privateHome = await mkdtemp(join(tmpdir(), 'vkb-open-dense-store-home-'));
  temporaryDirectories.push(corpusDirectory, privateHome);
  const knowledgeBaseDirectory = join(corpusDirectory, '02 - Knowledgebase');

  await mkdir(join(corpusDirectory, '.vkb'), { recursive: true });
  await writeFile(
    join(corpusDirectory, '.vkb', 'config.json'),
    JSON.stringify({ corpus_name: 'Dense Store Corpus', content_language: 'en', embedding_model: 'bge-m3' }),
  );
  await mkdir(join(knowledgeBaseDirectory, 'summaries', 'Finance'), { recursive: true });
  await mkdir(join(corpusDirectory, '01 - Sources', 'Finance'), { recursive: true });
  for (const document of FIXTURE_DOCUMENTS) {
    await writeFile(join(corpusDirectory, '01 - Sources', document.path), 'binary-ish placeholder');
    await mkdir(join(knowledgeBaseDirectory, '_extracted', document.path), { recursive: true });
    await writeFile(join(knowledgeBaseDirectory, '_extracted', document.path, 'text.txt'), document.extraction);
    const cardName = `${document.path.split('/').at(-1)!.replace(/\.[^.]+$/, '')}.json`;
    await writeFile(
      join(knowledgeBaseDirectory, 'summaries', 'Finance', cardName),
      `${JSON.stringify(testCard({ sources: [document.path], purpose: `A card about ${document.path}.` }), null, 2)}\n`,
    );
  }

  const probePath = join(corpusDirectory, 'dense-store-probe.ts');
  await writeFile(probePath, PROBE_SOURCE);
  const probeProcess = Bun.spawn(['bun', 'run', probePath], {
    env: {
      ...process.env,
      VKB_WORK_ROOT:              corpusDirectory,
      VKB_HOME:                   privateHome,
      VKB_TEST_STALE_DENSE_STORE: withAStaleStore ? '1' : '0',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [standardOutput, standardError, exitCode] = await Promise.all([
    new Response(probeProcess.stdout).text(),
    new Response(probeProcess.stderr).text(),
    probeProcess.exited,
  ]);
  if (exitCode !== 0) throw new Error(`the dense-store probe exited with ${exitCode}:\n${standardError}`);
  const lastLine = standardOutput.trimEnd().split('\n').at(-1) ?? '';
  try {
    return JSON.parse(lastLine) as ProbeAnswer;
  } catch {
    throw new Error(`the dense-store probe printed no JSON on its last line:\n${standardOutput}\n${standardError}`);
  }
}

test('a corpus that has never built a store is told so by every reader', async () => {
  const answer = await everyAnswerFor(false);
  expect(answer.servedFallback, 'the served answer and the reader\'s answer agree').toBe(answer.directFallback);
  expect(answer.servedFallback).toBe('store-missing');
  expect(answer.sessionDenseState, 'and the page\'s session names the same state').toBe('store-missing');
  expect(answer.servedRanking).toBe('lexical');
  expect(answer.servedDocumentCount).toBeGreaterThan(0);
  expect(answer.servedDenseModel, 'no dense list, so no model produced one').toBeNull();
}, 30_000);

test('a store that is present and behind is `store-stale` over HTTP too, not `store-missing`', async () => {
  const answer = await everyAnswerFor(true);
  expect(answer.servedFallback, 'the served answer and the reader\'s answer agree').toBe(answer.directFallback);
  expect(answer.servedFallback).toBe('store-stale');
  expect(answer.sessionDenseState, 'and the page\'s session names the same state').toBe('store-stale');
  expect(answer.servedRanking).toBe('lexical');
  expect(answer.servedDocumentCount).toBeGreaterThan(0);
}, 30_000);
