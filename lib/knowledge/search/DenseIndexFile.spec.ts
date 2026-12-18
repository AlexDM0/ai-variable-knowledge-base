/** Spawned: `lib/platform/Paths.ts` resolves the working directory at module load. */
import { expect, test } from 'bun:test';

import { runScratchCorpusProbe } from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }     from '../../tooling/dev/LibraryModule';

const MODEL_ID = 'qwen3-embedding-0.6b';
const DIMENSIONS = 1024;

/** One-hot rows with scale `1 / 127`, so a row scores exactly 1 or 0 against a one-hot query. */
const PREAMBLE = [
  `import * as DenseIndexFile from ${JSON.stringify(libraryModulePath('knowledge/search/DenseIndexFile.ts'))};`,
  `import { DENSE_MANIFEST_FILE, DENSE_SCALES_FILE, DENSE_VECTORS_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
  `const DIMENSIONS = ${DIMENSIONS};`,
  'const report: Record<string, unknown> = {};',
  'const indexChunks = [',
  '  { doc: "Alpha/Deck.pptx", anchor: "slide 1", ordinal: 0, textSha256: "1".repeat(64) },',
  '  { doc: "Alpha/Deck.pptx", anchor: "card", ordinal: 0, textSha256: "2".repeat(64) },',
  '];',
  'const index = { sourceLabelsFingerprint: "labels-fingerprint-1", chunks: indexChunks } as never;',
  // The slide is split into two parts, so the fixture can show parts collapsing onto their parent.
  'const chunkRefs = [',
  '  { doc: "Alpha/Deck.pptx", anchor: "slide 1", ordinal: 0, part: 0, textSha256: "1".repeat(64), digest: "d0" },',
  '  { doc: "Alpha/Deck.pptx", anchor: "slide 1", ordinal: 0, part: 1, textSha256: "1".repeat(64), digest: "d1" },',
  '  { doc: "Alpha/Deck.pptx", anchor: "card", ordinal: 0, part: 0, textSha256: "2".repeat(64), digest: "d2" },',
  '];',
  'const oneHotRows = (positions: number[]) => {',
  '  const components = new Int8Array(positions.length * DIMENSIONS);',
  '  positions.forEach((position, row) => { components[row * DIMENSIONS + position] = 127; });',
  '  return components;',
  '};',
  'const rows = oneHotRows([0, 1, 2]);',
  'const scales = Float32Array.from([1 / 127, 1 / 127, 1 / 127]);',
  'const plant = async (manifestOverrides: Record<string, unknown> = {}, options: { vectorBytes?: Int8Array } = {}) => {',
  '  const bytes = options.vectorBytes ?? rows;',
  '  await Bun.write(DENSE_VECTORS_FILE, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));',
  '  await Bun.write(DENSE_SCALES_FILE, new Uint8Array(scales.buffer, scales.byteOffset, scales.byteLength));',
  '  await Bun.write(DENSE_MANIFEST_FILE, JSON.stringify({',
  '    formatVersion: 1,',
  '    builtAt: "2026-09-09T00:00:00.000Z",',
  `    model: ${JSON.stringify(MODEL_ID)},`,
  '    dims: DIMENSIONS,',
  '    quantisation: "int8",',
  '    sourceLabelsFingerprint: "labels-fingerprint-1",',
  '    vectorCount: chunkRefs.length,',
  '    digests: chunkRefs.map((reference) => reference.digest),',
  '    chunkRefs,',
  '    ...manifestOverrides,',
  '  }));',
  '};',
  'const oneHotQuery = (position: number) => { const query = new Float32Array(DIMENSIONS); query[position] = 1; return query; };',
].join('\n');

async function probe<ProbeResult>(body: string[], embeddingModel: string = MODEL_ID): Promise<ProbeResult> {
  return runScratchCorpusProbe<ProbeResult>(
    { config: { embedding_model: embeddingModel } },
    [PREAMBLE, ...body, 'console.log(JSON.stringify(report));'].join('\n'),
  );
}

test('a store planted for this index reads back as current, rows addressable by reference', async () => {
  const report = await probe<{ model: string | null; refCount: number; secondRowIsOneHotAtOne: boolean; dims: number }>([
    'await plant();',
    'const dense = await DenseIndexFile.readDenseIndexIfCurrent(index);',
    'report.model = dense?.model ?? null;',
    'report.refCount = dense?.chunkRefs.length ?? -1;',
    'report.dims = dense?.dims ?? -1;',
    'report.secondRowIsOneHotAtOne = dense ? dense.rowOfRef(1)[1] === 127 && dense.rowOfRef(1)[0] === 0 : false;',
  ]);
  expect(report).toEqual({
    model: MODEL_ID, refCount: 3, dims: DIMENSIONS, secondRowIsOneHotAtOne: true,
  });
});

test('a store written by writeDenseIndex reads back through the loader, manifest last', async () => {
  const report = await probe<{ readBack: number; manifestExists: boolean; firstRow: number[] }>([
    'const vectors = oneHotRows([0, 1, 2]);',
    'await DenseIndexFile.writeDenseIndex({',
    `  model: ${JSON.stringify(MODEL_ID)}, dims: DIMENSIONS, sourceLabelsFingerprint: "labels-fingerprint-1", chunkRefs, vectors, scales,`,
    '});',
    'report.manifestExists = await Bun.file(DENSE_MANIFEST_FILE).exists();',
    'const dense = await DenseIndexFile.readDenseIndexIfCurrent(index);',
    'report.readBack = dense?.chunkRefs.length ?? -1;',
    'report.firstRow = dense ? [dense.rowOfRef(0)[0], dense.rowOfRef(0)[1]] : [];',
  ]);
  expect(report.manifestExists).toBe(true);
  expect(report.readBack).toBe(3);
  expect(report.firstRow).toEqual([127, 0]);
});

test('absent, unparseable, wrong-version, wrong-model and wrong-fingerprint stores all read as absent', async () => {
  const report = await probe<Record<string, boolean>>([
    'report.absent = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
    'await plant();',
    'await Bun.write(DENSE_MANIFEST_FILE, "{ not json at all");',
    'report.unparseable = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
    'await plant({ formatVersion: 2 });',
    'report.wrongVersion = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
    'await plant({ model: "bge-m3" });',
    'report.otherModel = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
    'await plant({ dims: 512 });',
    'report.otherDimensions = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
    'await plant({ sourceLabelsFingerprint: "labels-fingerprint-2" });',
    'report.otherFingerprint = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
    'await plant({ quantisation: "float32" });',
    'report.otherQuantisation = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
  ]);
  expect(report).toEqual({
    absent:            true,
    unparseable:       true,
    wrongVersion:      true,
    otherModel:        true,
    otherDimensions:   true,
    otherFingerprint:  true,
    otherQuantisation: true,
  });
});

test('a truncated vector file reads as absent rather than as a shorter store', async () => {
  const report = await probe<{ truncatedVectors: boolean; truncatedScales: boolean; intact: boolean }>([
    'await plant();',
    'report.intact = (await DenseIndexFile.readDenseIndexIfCurrent(index)) !== null;',
    'await plant({}, { vectorBytes: oneHotRows([0, 1]) });',
    'report.truncatedVectors = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
    'await plant();',
    'await Bun.write(DENSE_SCALES_FILE, new Uint8Array(4));',
    'report.truncatedScales = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
  ]);
  expect(report).toEqual({ intact: true, truncatedVectors: true, truncatedScales: true });
});

test('one chunk whose text has moved makes the whole store stale, under an unchanged key', async () => {
  const report = await probe<{ beforeEdit: boolean; afterEdit: boolean; missingChunk: boolean; extraChunk: boolean }>([
    'await plant();',
    'report.beforeEdit = (await DenseIndexFile.readDenseIndexIfCurrent(index)) !== null;',
    'const editedCard = { sourceLabelsFingerprint: "labels-fingerprint-1", chunks: [indexChunks[0], { ...indexChunks[1], textSha256: "9".repeat(64) }] } as never;',
    'report.afterEdit = (await DenseIndexFile.readDenseIndexIfCurrent(editedCard)) === null;',
    'const newChunk = { doc: "Alpha/New.pdf", anchor: "page 1", ordinal: 0, textSha256: "3".repeat(64) };',
    'const extraChunk = { sourceLabelsFingerprint: "labels-fingerprint-1", chunks: [...indexChunks, newChunk] } as never;',
    'report.missingChunk = (await DenseIndexFile.readDenseIndexIfCurrent(extraChunk)) === null;',
    'const fewerChunks = { sourceLabelsFingerprint: "labels-fingerprint-1", chunks: [indexChunks[0]] } as never;',
    'report.extraChunk = (await DenseIndexFile.readDenseIndexIfCurrent(fewerChunks)) === null;',
  ]);
  expect(report).toEqual({
    beforeEdit: true, afterEdit: true, missingChunk: true, extraChunk: true,
  });
});

test('a corpus configured for no model, or for a model vkb does not have, has no store to read', async () => {
  const disabled = await probe<{ current: boolean }>(
    ['await plant();', 'report.current = (await DenseIndexFile.readDenseIndexIfCurrent(index)) !== null;'],
    'none',
  );
  expect(disabled.current, 'a perfectly good store is still not served to a corpus that opted out').toBe(false);
  const unknown = await probe<{ current: boolean }>(
    ['await plant();', 'report.current = (await DenseIndexFile.readDenseIndexIfCurrent(index)) !== null;'],
    'a-model-that-does-not-exist',
  );
  expect(unknown.current).toBe(false);
});

test('a manifest disagreeing with itself about its own rows reads as absent', async () => {
  const report = await probe<Record<string, boolean>>([
    'await plant({ vectorCount: 2 });',
    'report.countDisagrees = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
    'await plant({ digests: ["d0", "dX", "d2"] });',
    'report.digestsDisagreeWithRefs = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
    'await plant({ chunkRefs: [{ doc: "Alpha/Deck.pptx" }] });',
    'report.malformedRefs = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
    'await Bun.write(DENSE_MANIFEST_FILE, JSON.stringify([1, 2, 3]));',
    'report.notAnObjectAtAll = (await DenseIndexFile.readDenseIndexIfCurrent(index)) === null;',
  ]);
  expect(report).toEqual({
    countDisagrees: true, digestsDisagreeWithRefs: true, malformedRefs: true, notAnObjectAtAll: true,
  });
});

test('removal deletes all three files and is silent about a store that was never there', async () => {
  const report = await probe<Record<string, boolean>>([
    'await plant();',
    'await DenseIndexFile.removeDenseIndex();',
    'report.manifestGone = !(await Bun.file(DENSE_MANIFEST_FILE).exists());',
    'report.vectorsGone = !(await Bun.file(DENSE_VECTORS_FILE).exists());',
    'report.scalesGone = !(await Bun.file(DENSE_SCALES_FILE).exists());',
    'report.secondRemovalThrew = await DenseIndexFile.removeDenseIndex().then(() => false, () => true);',
  ]);
  expect(report).toEqual({
    manifestGone: true, vectorsGone: true, scalesGone: true, secondRemovalThrew: false,
  });
});

test('neighbours collapse a parent\'s parts onto one candidate, ranked by the best part', async () => {
  const report = await probe<{ forSecondPart: unknown[]; forCard: unknown[]; depthOne: unknown[] }>([
    'await plant();',
    'const dense = (await DenseIndexFile.readDenseIndexIfCurrent(index))!;',
    // Dimension 1 is the slide's second part.
    'report.forSecondPart = DenseIndexFile.denseNeighbours(dense, oneHotQuery(1), 5);',
    'report.forCard = DenseIndexFile.denseNeighbours(dense, oneHotQuery(2), 5);',
    'report.depthOne = DenseIndexFile.denseNeighbours(dense, oneHotQuery(1), 1);',
  ]);
  expect(report.forSecondPart[0]).toEqual({ doc: 'Alpha/Deck.pptx', anchor: 'slide 1', ordinal: 0 });
  expect(report.forSecondPart, 'two parts of one chunk are one candidate, not two').toHaveLength(2);
  expect(report.forCard[0]).toEqual({ doc: 'Alpha/Deck.pptx', anchor: 'card', ordinal: 0 });
  expect(report.depthOne).toHaveLength(1);
});

test('neighbours honour `keep`, and apply it before the depth cut rather than after it', async () => {
  const report = await probe<{ cardsOnly: unknown[]; nothingKept: unknown[]; keptAtDepthOne: unknown[] }>([
    'await plant();',
    'const dense = (await DenseIndexFile.readDenseIndexIfCurrent(index))!;',
    'report.cardsOnly = DenseIndexFile.denseNeighbours(dense, oneHotQuery(1), 5, (reference) => reference.anchor === "card");',
    'report.nothingKept = DenseIndexFile.denseNeighbours(dense, oneHotQuery(1), 5, () => false);',
    'report.keptAtDepthOne = DenseIndexFile.denseNeighbours(dense, oneHotQuery(1), 1, (reference) => reference.anchor === "card");',
  ]);
  expect(report.cardsOnly).toEqual([{ doc: 'Alpha/Deck.pptx', anchor: 'card', ordinal: 0 }]);
  expect(report.nothingKept).toEqual([]);
  expect(report.keptAtDepthOne).toEqual([{ doc: 'Alpha/Deck.pptx', anchor: 'card', ordinal: 0 }]);
});

test('coverage counts chunks rather than rows, and reports nothing for an absent store', async () => {
  const report = await probe<{ built: unknown; absent: unknown }>([
    'await plant();',
    'const dense = await DenseIndexFile.readDenseIndexIfCurrent(index);',
    'report.built = DenseIndexFile.denseIndexCoverage(dense, index);',
    'report.absent = DenseIndexFile.denseIndexCoverage(null, index);',
  ]);
  expect(report.built).toEqual({ embeddedChunks: 2, totalChunks: 2, model: MODEL_ID });
  expect(report.absent).toEqual({ embeddedChunks: 0, totalChunks: 2, model: null });
});
