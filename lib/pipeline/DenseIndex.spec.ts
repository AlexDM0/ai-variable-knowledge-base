/**
 * Which text the dense stage pays a model for, counted with a fake embedder over real scratch
 * corpora. Probe processes, because `lib/platform/Paths.ts` resolves the working directory at load.
 */
import { randomUUID }   from 'crypto';
import { join }         from 'path';
import { expect, test } from 'bun:test';

import { cardStating, runScratchCorpusProbe, withScratchCorpus } from '../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }                                     from '../tooling/dev/LibraryModule';

const MODEL_ID = 'qwen3-embedding-0.6b';
const OTHER_MODEL_ID = 'bge-m3';

const DECK_EXTRACTION = [
  '=== Slide 1 ===',
  'Pricing strategy for the regional programme',
  'The programme covers three regions.',
  '',
  '=== Slide 2 ===',
  'Approval of spend above the delegated limit rests with the steering group.',
  '',
].join('\n');

const EDITED_DECK_EXTRACTION = DECK_EXTRACTION.replace(
  'rests with the steering group.',
  'rests with the programme board from January.',
);

const NOTE_EXTRACTION = ['Regional housing note', 'One paragraph about the note.', ''].join('\n');

/** Long enough for a card to cite slide 12: only citations of a unit the document has are stripped. */
const TWELVE_SLIDE_DECK_EXTRACTION = [
  '=== Slide 1 ===',
  'Pricing strategy for the regional programme',
  'The programme covers three regions.',
  ...Array.from({ length: 11 }, (_unusedValue, slideOffset) => `\n=== Slide ${slideOffset + 2} ===\nRegional detail number ${slideOffset + 2}.`),
  '',
].join('\n');

/** A counting fake whose vectors are one-hot on a hash of the text, and one index-plus-store refresh. */
const PREAMBLE = [
  `import { ensureDenseIndex } from ${JSON.stringify(libraryModulePath('pipeline/DenseIndex.ts'))};`,
  `import { buildIndex } from ${JSON.stringify(libraryModulePath('knowledge/search/Bm25.ts'))};`,
  `import { readDenseIndexIfCurrent } from ${JSON.stringify(libraryModulePath('knowledge/search/DenseIndexFile.ts'))};`,
  `import { DENSE_MANIFEST_FILE, DENSE_SCALES_FILE, DENSE_VECTORS_FILE } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
  'import { rm } from "fs/promises";',
  'const report: Record<string, unknown> = {};',
  'const DIMENSIONS = 1024;',
  'const embeddedTexts: string[] = [];',
  'let embedderCallCount = 0;',
  'const countingEmbedder = async (texts: string[]) => {',
  '  embedderCallCount++;',
  '  embeddedTexts.push(...texts);',
  '  return texts.map((text) => {',
  '    let hash = 0;',
  '    for (const character of text) hash = (hash * 31 + character.codePointAt(0)!) % DIMENSIONS;',
  '    const vector = new Float32Array(DIMENSIONS);',
  '    vector[hash] = 1;',
  '    return vector;',
  '  });',
  '};',
  'const refresh = async (options: { withoutChunks?: boolean } = {}) => {',
  '  let indexedChunks: unknown[] = [];',
  '  const index = await buildIndex({ onChunks: (chunks) => { indexedChunks = chunks; } });',
  '  const before = embeddedTexts.length;',
  '  const result = await ensureDenseIndex(index, options.withoutChunks ? null : (indexedChunks as never), {',
  '    embedder: countingEmbedder, announce: () => {},',
  '  });',
  '  return { ...result, textsThisRun: embeddedTexts.length - before, index };',
  '};',
  'const vectorFileSize = async () => (await Bun.file(DENSE_VECTORS_FILE).exists() ? Bun.file(DENSE_VECTORS_FILE).size : -1);',
].join('\n');

interface ProbeOptions {
  files?:  Record<string, string>;
  cards?:  Parameters<typeof runScratchCorpusProbe>[0]['cards'];
  config?: Record<string, unknown>;
}

/** Only the model-change case needs a second process in the same working directory. */
async function runProbeIn<ProbeResult>(workingDirectory: string, body: string[]): Promise<ProbeResult> {
  const probePath = join(workingDirectory, `dense-index-probe-${randomUUID().slice(0, 8)}.ts`);
  await Bun.write(probePath, [PREAMBLE, ...body, 'console.log(JSON.stringify(report));'].join('\n'));
  const probeProcess = Bun.spawn(['bun', 'run', probePath], {
    env:    { ...process.env, VKB_WORK_ROOT: workingDirectory },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [standardOutput, standardError, exitCode] = await Promise.all([
    new Response(probeProcess.stdout).text(),
    new Response(probeProcess.stderr).text(),
    probeProcess.exited,
  ]);
  if (exitCode !== 0) throw new Error(`the dense-index probe exited with ${exitCode}:\n${standardError}`);
  return JSON.parse(standardOutput.trimEnd().split('\n').at(-1) ?? '') as ProbeResult;
}

async function probe<ProbeResult>(body: string[], options: ProbeOptions = {}): Promise<ProbeResult> {
  return runScratchCorpusProbe<ProbeResult>(
    {
      config: { embedding_model: MODEL_ID, ...options.config },
      files:  { 'kb/_extracted/Alpha/Deck.pptx/text.txt': DECK_EXTRACTION, ...options.files },
      ...(options.cards ? { cards: options.cards } : {}),
    },
    [PREAMBLE, ...body, 'console.log(JSON.stringify(report));'].join('\n'),
  );
}

test('the first build embeds every part once, and the second embeds nothing and contacts no embedder', async () => {
  const report = await probe<{ first: Record<string, unknown>; second: Record<string, unknown>; callsAfterSecond: number }>([
    'const first = await refresh();',
    'report.first = { outcome: first.outcome, embedded: first.embedded, reused: first.reused, dropped: first.dropped, texts: first.textsThisRun };',
    'const callsAfterFirst = embedderCallCount;',
    'const second = await refresh();',
    'report.second = { outcome: second.outcome, embedded: second.embedded, dropped: second.dropped, texts: second.textsThisRun };',
    'report.callsAfterSecond = embedderCallCount - callsAfterFirst;',
  ]);
  expect(report.first).toEqual({
    outcome: 'rebuilt', embedded: 2, reused: 0, dropped: 0, texts: 2,
  });
  expect(report.second).toEqual({
    outcome: 'current', embedded: 0, dropped: 0, texts: 0,
  });
  // No request at all, so a sync that changed nothing never loads a model.
  expect(report.callsAfterSecond).toBe(0);
});

test('the stage names its steps only when it has work, and counts embedded passages up to the total', async () => {
  const report = await probe<{ first: unknown[]; second: unknown[] }>([
    'const progressReports: unknown[] = [];',
    // Reports once per text, so the count has intermediate values.
    'const reportingEmbedder = async (texts: string[], _affixes: unknown, reportProgress?: (embedded: number, total: number) => void) => {',
    '  const vectors = await countingEmbedder(texts);',
    '  texts.forEach((_text, position) => reportProgress?.(position + 1, texts.length));',
    '  return vectors;',
    '};',
    'const refreshReporting = async () => {',
    '  let indexedChunks: unknown[] = [];',
    '  const index = await buildIndex({ onChunks: (chunks) => { indexedChunks = chunks; } });',
    '  const before = progressReports.length;',
    '  await ensureDenseIndex(index, indexedChunks as never, {',
    '    embedder: reportingEmbedder, announce: () => {},',
    '    reportProgress: (stage, completed, total) => { progressReports.push([stage, completed, total]); },',
    '  });',
    '  return progressReports.slice(before);',
    '};',
    'report.first = await refreshReporting();',
    'report.second = await refreshReporting();',
  ]);
  const embeddingStage = 'Embedding 2 new passages for the dense index';
  expect(report.first).toEqual([
    ['Updating the dense index', null, null],
    [embeddingStage, 0, 2],
    [embeddingStage, 1, 2],
    [embeddingStage, 2, 2],
    ['Writing the dense index', null, null],
  ]);
  expect(report.second).toEqual([]);
});

test('a rename embeds nothing, because a rename moves no text and the basename is not embedded', async () => {
  const report = await probe<{ afterRename: Record<string, unknown>; sameSize: boolean }>([
    'await refresh();',
    'const sizeBefore = await vectorFileSize();',
    'const workingDirectory = process.env.VKB_WORK_ROOT!;',
    'const previous = `${workingDirectory}/kb/_extracted/Alpha/Deck.pptx`;',
    'await Bun.write(`${workingDirectory}/kb/_extracted/Alpha/Renamed Deck.pptx/text.txt`, await Bun.file(`${previous}/text.txt`).text());',
    'await rm(previous, { recursive: true });',
    'const renamed = await refresh();',
    'report.afterRename = { outcome: renamed.outcome, embedded: renamed.embedded, reused: renamed.reused, dropped: renamed.dropped };',
    'report.sameSize = (await vectorFileSize()) === sizeBefore;',
  ]);
  expect(report.afterRename).toEqual({
    outcome: 'rebuilt', embedded: 0, reused: 2, dropped: 0,
  });
  expect(report.sameSize).toBe(true);
});

test('editing one slide embeds that slide\'s part alone and keeps every other row', async () => {
  const report = await probe<{ afterEdit: Record<string, unknown>; embeddedTail: string[] }>([
    'await refresh();',
    'const lengthBefore = embeddedTexts.length;',
    `await Bun.write(\`\${process.env.VKB_WORK_ROOT}/kb/_extracted/Alpha/Deck.pptx/text.txt\`, ${JSON.stringify(EDITED_DECK_EXTRACTION)});`,
    'const edited = await refresh();',
    'report.afterEdit = { outcome: edited.outcome, embedded: edited.embedded, reused: edited.reused, dropped: edited.dropped };',
    'report.embeddedTail = embeddedTexts.slice(lengthBefore);',
  ]);
  expect(report.afterEdit).toEqual({
    outcome: 'rebuilt', embedded: 1, reused: 1, dropped: 1,
  });
  expect(report.embeddedTail).toHaveLength(1);
  expect(report.embeddedTail[0]).toBe(
    'Pricing strategy for the regional programme\nApproval of spend above the delegated limit rests with the programme board from January.',
  );
});

test('a deleted document shrinks the vector file by exactly its rows, with nothing re-embedded', async () => {
  const report = await probe<{
    firstEmbedded: number; sizeBefore: number; sizeAfter: number; afterDeletion: Record<string, unknown>; dimensions: number;
  }>(
    [
      'const first = await refresh();',
      'report.firstEmbedded = first.embedded;',
      'report.sizeBefore = await vectorFileSize();',
      'await rm(`${process.env.VKB_WORK_ROOT}/kb/_extracted/Alpha/Note.docx`, { recursive: true });',
      'const afterDeletion = await refresh();',
      'report.afterDeletion = { outcome: afterDeletion.outcome, embedded: afterDeletion.embedded, reused: afterDeletion.reused, dropped: afterDeletion.dropped };',
      'report.sizeAfter = await vectorFileSize();',
      'report.dimensions = DIMENSIONS;',
    ],
    { files: { 'kb/_extracted/Alpha/Note.docx/text.txt': NOTE_EXTRACTION } },
  );
  expect(report.firstEmbedded, 'two slides plus the note').toBe(3);
  expect(report.afterDeletion).toEqual({
    outcome: 'rebuilt', embedded: 0, reused: 2, dropped: 1,
  });
  expect(report.sizeBefore - report.sizeAfter).toBe(report.dimensions);
});

test('two documents with identical text embed once and get a row each', async () => {
  const report = await probe<{
    embedded: number; rows: number; distinctTexts: number; rowsEqual: boolean;
  }>(
    [
      'const first = await refresh();',
      'report.embedded = first.embedded;',
      'report.distinctTexts = new Set(embeddedTexts).size;',
      'const dense = (await readDenseIndexIfCurrent(first.index))!;',
      'report.rows = dense.chunkRefs.length;',
      'report.rowsEqual = [...dense.rowOfRef(0)].join(",") === [...dense.rowOfRef(1)].join(",");',
    ],
    {
      files: {
        'kb/_extracted/Alpha/Deck.pptx/text.txt':        NOTE_EXTRACTION,
        'kb/_extracted/Beta/Copy of Note.docx/text.txt': NOTE_EXTRACTION,
      },
    },
  );
  expect(report.embedded).toBe(1);
  expect(report.distinctTexts).toBe(1);
  expect(report.rows).toBe(2);
  expect(report.rowsEqual).toBe(true);
});

test('changing the model re-embeds everything and drops every row, with no migration code', async () => {
  // Two processes, because `CORPUS_CONFIG` is resolved at module load.
  const first = { embedded: 0 };
  const second = await withScratchCorpus(
    { config: { embedding_model: MODEL_ID }, files: { 'kb/_extracted/Alpha/Deck.pptx/text.txt': DECK_EXTRACTION } },
    async (workingDirectory) => {
      const built = await runProbeIn<{ result: Record<string, unknown> }>(workingDirectory, [
        'report.result = await refresh();',
      ]);
      first.embedded = built.result['embedded'] as number;
      const configFile = join(workingDirectory, '.vkb', 'config.json');
      const config = JSON.parse(await Bun.file(configFile).text()) as Record<string, unknown>;
      await Bun.write(configFile, JSON.stringify({ ...config, embedding_model: OTHER_MODEL_ID }));
      return runProbeIn<{ result: Record<string, unknown> }>(workingDirectory, ['report.result = await refresh();']);
    },
  );
  expect(first.embedded).toBe(2);
  expect({
    outcome:  second.result['outcome'],
    embedded: second.result['embedded'],
    reused:   second.result['reused'],
    dropped:  second.result['dropped'],
    model:    second.result['model'],
  }).toEqual({
    outcome: 'rebuilt', embedded: 2, reused: 0, dropped: 2, model: OTHER_MODEL_ID,
  });
});

test('ignoring a document by label drops its rows without embedding anything', async () => {
  const report = await probe<{ first: number; afterLabel: Record<string, unknown> }>(
    [
      'const first = await refresh();',
      'report.first = first.embedded;',
      'const labelsFile = `${process.env.VKB_WORK_ROOT}/.vkb/labels.json`;',
      'await Bun.write(labelsFile, JSON.stringify({ mode: "blacklist", labels: { "Alpha/Note.docx": "ignored" } }));',
      'const afterLabel = await refresh();',
      'report.afterLabel = { outcome: afterLabel.outcome, embedded: afterLabel.embedded, reused: afterLabel.reused, dropped: afterLabel.dropped };',
    ],
    { files: { 'kb/_extracted/Alpha/Note.docx/text.txt': NOTE_EXTRACTION } },
  );
  expect(report.first).toBe(3);
  expect(report.afterLabel).toEqual({
    outcome: 'rebuilt', embedded: 0, reused: 2, dropped: 1,
  });
});

test('rating a folder rebuilds the store and embeds nothing at all', async () => {
  const report = await probe<{ first: number; afterRating: Record<string, unknown>; callsAfterRating: number }>([
    'const first = await refresh();',
    'report.first = first.embedded;',
    'const callsAfterFirst = embedderCallCount;',
    'const labelsFile = `${process.env.VKB_WORK_ROOT}/.vkb/labels.json`;',
    'await Bun.write(labelsFile, JSON.stringify({ mode: "blacklist", labels: {}, reliabilityMode: "opt-out", reliability: { Alpha: 0.4 } }));',
    'const afterRating = await refresh();',
    'report.afterRating = { outcome: afterRating.outcome, embedded: afterRating.embedded, reused: afterRating.reused, dropped: afterRating.dropped };',
    'report.callsAfterRating = embedderCallCount - callsAfterFirst;',
  ]);
  expect(report.first, 'two slides, one part each').toBe(2);
  // A rating-only edit moves the fingerprint, so the store is rebuilt, but a rating is no part of a
  // digest and must re-embed nothing.
  expect(report.afterRating).toEqual({
    outcome: 'rebuilt', embedded: 0, reused: 2, dropped: 0,
  });
  expect(report.callsAfterRating).toBe(0);
});

test('a stale store with no chunks in hand asks for an index rebuild rather than guessing', async () => {
  const report = await probe<{ withoutChunks: string; withChunks: string; embeddedWhileAsking: number }>([
    'const asked = await refresh({ withoutChunks: true });',
    'report.withoutChunks = asked.outcome;',
    'report.embeddedWhileAsking = asked.embedded;',
    'const answered = await refresh();',
    'report.withChunks = answered.outcome;',
  ]);
  expect(report.withoutChunks).toBe('needs-index-rebuild');
  expect(report.embeddedWhileAsking).toBe(0);
  expect(report.withChunks).toBe('rebuilt');
});

test('a truncated vector file reads as absent, and the next refresh re-embeds rather than trusting it', async () => {
  const report = await probe<{ currentBefore: boolean; currentAfterTruncation: boolean; afterTruncation: Record<string, unknown> }>([
    'const first = await refresh();',
    'report.currentBefore = (await readDenseIndexIfCurrent(first.index)) !== null;',
    'const bytes = new Uint8Array(await Bun.file(DENSE_VECTORS_FILE).arrayBuffer());',
    'await Bun.write(DENSE_VECTORS_FILE, bytes.slice(0, bytes.length - DIMENSIONS));',
    'report.currentAfterTruncation = (await readDenseIndexIfCurrent(first.index)) !== null;',
    'const recovered = await refresh();',
    'report.afterTruncation = { outcome: recovered.outcome, embedded: recovered.embedded, reused: recovered.reused };',
  ]);
  expect(report.currentBefore).toBe(true);
  expect(report.currentAfterTruncation).toBe(false);
  // Nothing is reused from a file whose size disagrees with its manifest.
  expect(report.afterTruncation).toEqual({ outcome: 'rebuilt', embedded: 2, reused: 0 });
});

test('a corpus that has not opted in writes nothing and asks nothing', async () => {
  const report = await probe<{ outcome: string; model: string | null; manifestExists: boolean; calls: number }>(
    [
      'const result = await refresh();',
      'report.outcome = result.outcome;',
      'report.model = result.model;',
      'report.manifestExists = await Bun.file(DENSE_MANIFEST_FILE).exists();',
      'report.calls = embedderCallCount;',
    ],
    { config: { embedding_model: 'none' } },
  );
  expect(report).toEqual({
    outcome: 'disabled', model: null, manifestExists: false, calls: 0,
  });
});

test('a card is split per bullet, so its one relevant point is a vector rather than an average of nine', async () => {
  const report = await probe<{ embedded: number; texts: string[]; rows: number }>(
    [
      'const first = await refresh();',
      'report.embedded = first.embedded;',
      'report.texts = embeddedTexts;',
      'const dense = (await readDenseIndexIfCurrent(first.index))!;',
      'report.rows = dense.chunkRefs.filter((reference) => reference.anchor === "card").length;',
    ],
    {
      files: { 'kb/_extracted/Alpha/Deck.pptx/text.txt': NOTE_EXTRACTION },
      cards: { 'Alpha/Deck': cardWithThreeKeyPoints() },
    },
  );
  expect(report.rows).toBeGreaterThan(1);
  expect(report.texts.some((text) => text.endsWith('The steering group approves spend above the limit.'))).toBe(true);
  expect(report.texts.some((text) => text.endsWith('Three regions are in scope.'))).toBe(true);
  expect(report.texts.every((text) => text.startsWith('Regional housing note'))).toBe(true);
});

test('a bullet\'s cited anchor is embedded nowhere, and the bullet it was in still is', async () => {
  // The strip is `searchableTextOf`'s; this asserts the stage embeds the text the index holds.
  const report = await probe<{ texts: string[] }>(
    [
      'await refresh();',
      'report.texts = embeddedTexts;',
    ],
    {
      files: { 'kb/_extracted/Alpha/Deck.pptx/text.txt': TWELVE_SLIDE_DECK_EXTRACTION },
      cards: { 'Alpha/Deck': cardCitingAnchors() },
    },
  );
  const cardParts = report.texts.filter((text) => text.includes('margin') || text.includes('occupancy'));
  expect(cardParts.length, 'both bullets are parts of their own').toBe(2);
  for (const part of cardParts) {
    for (const scaffolding of ['slide', 'dia', '12', '4']) {
      expect(part, `"${scaffolding}" in an embedded part`).not.toContain(scaffolding);
    }
  }
  // A strip that swallowed the bullet would pass the loop above by embedding nothing.
  expect(cardParts.some((part) => part.includes('The margin per region is recorded')), 'what the bullet says').toBe(true);
});

test('a part is the text the index chunk holds, because the citations are stripped once and not here', async () => {
  // `withoutAnchorCitations` is not idempotent, so a second strip would delete a number the chunk holds.
  const report = await probe<{ chunkText: string; texts: string[] }>(
    [
      'let indexedChunks: unknown[] = [];',
      'const index = await buildIndex({ onChunks: (chunks) => { indexedChunks = chunks; } });',
      'await ensureDenseIndex(index, indexedChunks as never, { embedder: countingEmbedder, announce: () => {} });',
      'report.chunkText = (indexedChunks as { anchor: string; text: string }[]).find((chunk) => chunk.anchor === "card")!.text;',
      'report.texts = embeddedTexts;',
    ],
    {
      files: { 'kb/_extracted/Alpha/Deck.pptx/text.txt': TWELVE_SLIDE_DECK_EXTRACTION },
      cards: { 'Alpha/Deck': cardWithAHalfEditedCitation() },
    },
  );
  const cardParts = partsOfTheCard(report.texts);
  expect(cardParts.length, 'the prose and the two bullets').toBe(3);
  for (const part of cardParts) expect(report.chunkText, `"${part}" is a part the chunk does not hold`).toContain(part);
  expect(cardParts.some((part) => part.includes('slide') && part.includes('4 procent')), 'what the second strip deleted').toBe(true);
  expect(report.chunkText, 'the one strip did run').not.toContain('dia 3');
});

test('a wrapped bullet is one part, so no row of the store reads "zie ."', async () => {
  const report = await probe<{ chunkText: string; texts: string[] }>(
    [
      'let indexedChunks: unknown[] = [];',
      'const index = await buildIndex({ onChunks: (chunks) => { indexedChunks = chunks; } });',
      'await ensureDenseIndex(index, indexedChunks as never, { embedder: countingEmbedder, announce: () => {} });',
      'report.chunkText = (indexedChunks as { anchor: string; text: string }[]).find((chunk) => chunk.anchor === "card")!.text;',
      'report.texts = embeddedTexts;',
    ],
    {
      files: { 'kb/_extracted/Alpha/Deck.pptx/text.txt': TWELVE_SLIDE_DECK_EXTRACTION },
      cards: { 'Alpha/Deck': cardWithAWrappedBullet() },
    },
  );
  const cardParts = partsOfTheCard(report.texts);
  // Counting parts that hold "marge" is 1 whether or not the continuation split off, so check the part.
  const marginPart = cardParts.find((part) => part.includes('marge'));
  expect(marginPart, 'the bullet was embedded at all').toBeDefined();
  expect(marginPart, 'the continuation belongs to the bullet it wraps under').toContain('zie');
  expect(cardParts.every((part) => part.replace(/[^\p{L}\p{N}]/gu, '').length > 3), 'no part of punctuation alone').toBe(true);
  const occupancyPart = cardParts.find((part) => part.includes('bezetting'));
  expect(occupancyPart, 'the second bullet was embedded too').toBeDefined();
  expect(occupancyPart, 'the wrap is folded into the bullet').toContain('presentatie');
  for (const scaffolding of ['dia', '11']) {
    expect(occupancyPart, `"${scaffolding}" crossed the wrap and is still a citation`).not.toContain(scaffolding);
  }
  for (const part of cardParts) expect(report.chunkText, `"${part}" is a part the chunk does not hold`).toContain(part);
});

test('an unfilled card is embedded nowhere: the index hands the store no chunk for it', async () => {
  const report = await probe<{ outcome: string; cardRows: number; texts: string[] }>(
    [
      'const first = await refresh();',
      'report.outcome = first.outcome;',
      'report.texts = embeddedTexts;',
      'const dense = (await readDenseIndexIfCurrent(first.index))!;',
      'report.cardRows = dense.chunkRefs.filter((reference) => reference.anchor === "card").length;',
    ],
    {
      files: { 'kb/_extracted/Alpha/Deck.pptx/text.txt': NOTE_EXTRACTION },
      cards: { 'Alpha/Deck': unfilledCard() },
    },
  );
  expect(report.outcome).toBe('rebuilt');
  expect(report.cardRows, 'no row for the card').toBe(0);
  expect(report.texts.some((text) => text.includes(UNFILLED_CARD_TITLE_WORD)), 'and not a word of its title embedded').toBe(false);
  expect(report.texts.length).toBeGreaterThan(0);
});

test('an embedder that dies mid-batch is an outcome, and the store it did not finish is left as it was', async () => {
  const report = await probe<{
    announced:            string[];
    failed:               Record<string, unknown>;
    manifestUnchanged:    boolean;
    vectorBytesUnchanged: boolean;
    recovered:            Record<string, unknown>;
  }>([
    'const first = await refresh();',
    'if (first.outcome !== "rebuilt") throw new Error(`the first build answered ${first.outcome}`);',
    'const manifestBefore = await Bun.file(DENSE_MANIFEST_FILE).text();',
    'const vectorBytesBefore = await vectorFileSize();',
    `await Bun.write(\`\${process.env.VKB_WORK_ROOT}/kb/_extracted/Alpha/Deck.pptx/text.txt\`, ${JSON.stringify(EDITED_DECK_EXTRACTION)});`,
    'let indexedChunks: unknown[] = [];',
    'const index = await buildIndex({ onChunks: (chunks) => { indexedChunks = chunks; } });',
    'const announced: string[] = [];',
    'const embedderThatDies = async (texts: string[]): Promise<never> => {',
    '  throw new Error(`the embedding server exited after 0 of ${texts.length} texts.`);',
    '};',
    'const failed = await ensureDenseIndex(index, indexedChunks as never, {',
    '  embedder: embedderThatDies, announce: (line) => announced.push(line),',
    '});',
    'report.failed = { outcome: failed.outcome, embedded: failed.embedded, reused: failed.reused, reason: failed.reason, model: failed.model };',
    'report.announced = announced;',
    'report.manifestUnchanged = (await Bun.file(DENSE_MANIFEST_FILE).text()) === manifestBefore;',
    'report.vectorBytesUnchanged = (await vectorFileSize()) === vectorBytesBefore;',
    // The retry must find the previous store whole.
    'const recovered = await refresh();',
    'report.recovered = { outcome: recovered.outcome, embedded: recovered.embedded, reused: recovered.reused };',
  ]);
  // The probe reaching its last line is what proves nothing was thrown.
  expect(report.failed).toEqual({
    outcome:  'failed',
    embedded: 0,
    reused:   0,
    reason:   'the embedding server exited after 0 of 1 texts.',
    model:    MODEL_ID,
  });
  expect(report.announced).toEqual([
    'Dense index NOT rebuilt: the embedding server exited after 0 of 1 texts. — the search index is unaffected; run `vkb index` to retry',
  ]);
  expect(report.manifestUnchanged).toBe(true);
  expect(report.vectorBytesUnchanged).toBe(true);
  expect(report.recovered).toEqual({ outcome: 'rebuilt', embedded: 1, reused: 1 });
});

test('a first build that fails leaves no store at all, rather than one nothing can read', async () => {
  const report = await probe<{ outcome: string; reason: string | null; manifestExists: boolean; vectorsExist: boolean }>([
    'let indexedChunks: unknown[] = [];',
    'const index = await buildIndex({ onChunks: (chunks) => { indexedChunks = chunks; } });',
    'const failed = await ensureDenseIndex(index, indexedChunks as never, {',
    '  embedder: async () => { throw new Error("the model could not be loaded."); }, announce: () => {},',
    '});',
    'report.outcome = failed.outcome;',
    'report.reason = failed.reason;',
    'report.manifestExists = await Bun.file(DENSE_MANIFEST_FILE).exists();',
    'report.vectorsExist = await Bun.file(DENSE_VECTORS_FILE).exists();',
  ]);
  // Absent, not empty: a manifest promising unembedded rows would read as "stale" rather than missing.
  expect(report).toEqual({
    outcome: 'failed', reason: 'the model could not be loaded.', manifestExists: false, vectorsExist: false,
  });
});

const UNFILLED_CARD_TITLE_WORD = 'Zeppelinhangar';

function unfilledCard() {
  const card = cardStating('Alpha/Deck.pptx');
  card.title = `${UNFILLED_CARD_TITLE_WORD} survey`;
  card.purpose = '';
  card.keyPoints = '';
  return card;
}

/** Both citations name a slide this deck really has, or they would never be stripped. */
function cardCitingAnchors() {
  const card = cardStating('Alpha/Deck.pptx');
  card.title = 'The regional programme';
  card.purpose = 'Records what the programme decided.';
  card.keyPoints = [
    '- The margin per region is recorded on slide 12.',
    '- The occupancy figures are on dia 4.',
  ].join('\n');
  return card;
}

/** "dia 3" replaced "slide" but left it standing, so stripping twice deletes "slide  4" too. */
function cardWithAHalfEditedCitation() {
  const card = cardStating('Alpha/Deck.pptx');
  card.title = 'Het regioprogramma';
  card.purpose = 'Legt vast wat het programma besloot.';
  card.keyPoints = [
    '- Zie slide dia 3 4 procent groei in de marge.',
    '- De bezetting is elders toegelicht.',
  ].join('\n');
  return card;
}

/**
 * One bullet has its whole citation on the continuation line; the other wraps inside its citation,
 * so a fold after the strip would re-form "dia 11" in the embedded text.
 */
function cardWithAWrappedBullet() {
  const card = cardStating('Alpha/Deck.pptx');
  card.title = 'Het regioprogramma';
  card.purpose = 'Legt vast wat het programma besloot.';
  card.keyPoints = [
    '- De marge per regio is gestegen,',
    '  zie dia 12.',
    '- De bezetting is toegelicht op dia',
    '  11 van de presentatie.',
  ].join('\n');
  return card;
}

/** The Dutch card's parts, selected by language so a missing part shortens the list. */
function partsOfTheCard(embeddedTexts: string[]): string[] {
  return embeddedTexts
    .map((embedded) => embedded.split('\n').slice(1).join('\n'))
    .filter((part) => /regioprogramma|procent|bezetting|marge/.test(part));
}

function cardWithThreeKeyPoints() {
  const card = cardStating('Alpha/Deck.pptx');
  card.title = 'The regional programme';
  card.purpose = 'Records what the programme decided.';
  card.keyPoints = [
    '- Three regions are in scope.',
    '- The steering group approves spend above the limit.',
    '- Delivery starts in January.',
  ].join('\n');
  return card;
}
