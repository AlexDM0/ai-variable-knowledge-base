/**
 * `buildCorpusPayload` against a scratch corpus, in a probe process because `lib/platform/Paths.ts`
 * fixes the working directory at module load. Answers are compared with what the fixture states.
 */
import { describe, expect, test } from 'bun:test';

import { documentTypesOf }                    from '../knowledge/card/CardRender';
import { cardStating, runScratchCorpusProbe } from '../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }                  from '../tooling/dev/LibraryModule';
import type { CorpusResponse }                from './Contracts';

const ANNUAL_PLAN = 'Strategie/VWO Jaarplan 2026.pptx';
const PARTNERSHIP_PROPOSAL = 'Strategie/EXA Samenwerkingsvoorstel.docx';
const BUDGET = 'Financien/VWO Begroting 2026.xlsx';
const IGNORED_MINUTES = 'Archief/VWO Notulen 2025.docx';
// Outside the ignored folder, since the changelog is filtered by the labels too.
const DELETED_DOCUMENT = 'Financien/VWO Begroting 2025.xlsx';

const REVIEW_CHECKPOINT = '2026-09-01T00:00:00.000Z';

function manifestRecord(documentPath: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    path: documentPath, sha256: '0'.repeat(64), size: 3, mtime: '2026-01-01T00:00:00Z', version: 1, ...extra
  };
}

function scratchLayout(labelsFile: Record<string, unknown>) {
  return {
    config: { corpus_name: 'Payload Test Corpus' },
    cards:  {
      'Strategie/VWO Jaarplan 2026':         { ...cardStating(ANNUAL_PLAN), title: 'VWO Jaarplan 2026' },
      'Strategie/EXA Samenwerkingsvoorstel': { ...cardStating(PARTNERSHIP_PROPOSAL), title: 'EXA Samenwerkingsvoorstel' },
      'Financien/VWO Begroting 2026':        { ...cardStating(BUDGET), title: 'VWO Begroting 2026' },
      'Archief/VWO Notulen 2025':            { ...cardStating(IGNORED_MINUTES), title: 'VWO Notulen 2025' },
    },
    files: {
      '.vkb/labels.json': JSON.stringify(labelsFile),
      'kb/manifest.json': JSON.stringify({
        last_sync: '2026-09-10T08:30:00.000Z',
        files:     {
          [ANNUAL_PLAN]:          manifestRecord(ANNUAL_PLAN),
          [PARTNERSHIP_PROPOSAL]: manifestRecord(PARTNERSHIP_PROPOSAL),
          [BUDGET]:               manifestRecord(BUDGET, { version: 2 }),
          [IGNORED_MINUTES]:      manifestRecord(IGNORED_MINUTES),
          [DELETED_DOCUMENT]:     manifestRecord(DELETED_DOCUMENT, { status: 'deleted', deleted_at: '2026-09-10T08:30:00.000Z' }),
        },
      }),
      'kb/review.json':     JSON.stringify({ lastReviewed: REVIEW_CHECKPOINT }),
      'kb/changelog.jsonl': [
        {
          ts: '2026-08-20T10:00:00.000Z', type: 'new', path: PARTNERSHIP_PROPOSAL, version: 1 
        },
        {
          ts: '2026-09-10T08:30:00.000Z', type: 'new', path: ANNUAL_PLAN, version: 1 
        },
        {
          ts: '2026-09-10T08:30:01.000Z', type: 'changed', path: BUDGET, version: 2 
        },
        { ts: '2026-09-10T08:30:02.000Z', type: 'deleted', path: DELETED_DOCUMENT },
      ].map((event) => JSON.stringify(event)).join('\n') + '\n',
      [`kb/_extracted/${ANNUAL_PLAN}/text.txt`]:          '=== Slide 1 ===\nHet jaarplan van de VWO.',
      [`kb/_extracted/${PARTNERSHIP_PROPOSAL}/text.txt`]: 'Het voorstel van Example Agency.',
    },
  };
}

const PROBE_SOURCE = [
  'import { readdir, stat } from "fs/promises";',
  'import { join } from "path";',
  `import { buildCorpusPayload } from ${JSON.stringify(libraryModulePath('ui/CorpusPayload.ts'))};`,
  '',
  'const workRoot = process.env["VKB_WORK_ROOT"];',
  'async function snapshotDirectory(directory, relativeDirectory = "") {',
  '  const snapshot = {};',
  '  for (const entry of await readdir(join(directory, relativeDirectory), { withFileTypes: true })) {',
  '    const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;',
  '    if (entry.isDirectory()) Object.assign(snapshot, await snapshotDirectory(directory, relativePath));',
  '    else if (entry.isFile()) {',
  '      const entryStat = await stat(join(directory, relativePath));',
  '      snapshot[relativePath] = `${entryStat.size}@${entryStat.mtimeMs}`;',
  '    }',
  '  }',
  '  return snapshot;',
  '}',
  '',
  'const beforeBuilding = await snapshotDirectory(workRoot);',
  'const payload = await buildCorpusPayload();',
  'const wroteNothing = JSON.stringify(beforeBuilding) === JSON.stringify(await snapshotDirectory(workRoot));',
  '',
  'console.log(JSON.stringify({ payload, wroteNothing }));',
  '',
].join('\n');

interface ProbeResult {
  payload:      CorpusResponse;
  wroteNothing: boolean;
}

describe('the corpus payload', () => {
  let result: ProbeResult;
  test('is built from a scratch corpus whose labels ignore one folder', async () => {
    result = await runScratchCorpusProbe<ProbeResult>(
      scratchLayout({
        mode: 'blacklist', labels: { Archief: 'ignored' }, reliabilityMode: 'opt-out', reliability: {}
      }),
      PROBE_SOURCE,
    );
  }, 60_000);

  test('carries every key of the contract, the two the generated page used to omit included', () => {
    expect(Object.keys(result.payload)).toEqual([
      'lastSync',
      'sinceReview',
      'activeDocuments',
      'documentsIgnoredByLabels',
      'reliabilityInUse',
      'pending',
      'categories',
      'catalog',
    ]);
    expect(result.payload.lastSync).toBe('2026-09-10T08:30:00.000Z');
    expect(result.payload.sinceReview).toBe(REVIEW_CHECKPOINT);
    expect(result.payload.reliabilityInUse).toBe(false);
  });

  test('counts the active documents the labels allow, and says how many they ignore', () => {
    // Four active, one of them ignored; the deleted one is in neither count.
    expect(result.payload.activeDocuments).toBe(3);
    expect(result.payload.documentsIgnoredByLabels).toBe(1);
  });

  test('leaves the card of an ignored document out of the catalog and out of every count built from it', () => {
    expect(result.payload.catalog.map((entry) => [entry.category, entry.title, entry.card])).toEqual([
      ['Financien', 'VWO Begroting 2026', 'summaries/Financien/VWO Begroting 2026.json'],
      ['Strategie', 'EXA Samenwerkingsvoorstel', 'summaries/Strategie/EXA Samenwerkingsvoorstel.json'],
      ['Strategie', 'VWO Jaarplan 2026', 'summaries/Strategie/VWO Jaarplan 2026.json'],
    ]);
    expect(JSON.stringify(result.payload)).not.toContain('VWO Notulen 2025');
    expect(result.payload.categories).toEqual([{ category: 'Strategie', documentCount: 2 }, { category: 'Financien', documentCount: 1 }]);
    const annualPlan = result.payload.catalog.find((entry) => entry.title === 'VWO Jaarplan 2026')!;
    expect(annualPlan.sources).toEqual([ANNUAL_PLAN]);
    expect(annualPlan.markdown).toContain('VWO Jaarplan 2026');
  });

  test('lists what changed since the checkpoint, and whether each has an extraction and a card', () => {
    expect(result.payload.pending.map((change) => [change.type, change.path, change.extraction, change.card])).toEqual([
      ['new', ANNUAL_PLAN, true, true],
      ['changed', BUDGET, false, true],
      ['deleted', DELETED_DOCUMENT, null, null],
    ]);
  });

  test('writes nothing', () => {
    expect(result.wroteNothing).toBe(true);
  });
});

describe('the corpus payload on a corpus that rates and ignores nothing', () => {
  test('still carries both keys, as a count of 0 and as true', async () => {
    const result = await runScratchCorpusProbe<ProbeResult>(
      scratchLayout({
        mode: 'blacklist', labels: {}, reliabilityMode: 'opt-out', reliability: { Strategie: 0.6 }
      }),
      PROBE_SOURCE,
    );
    expect(result.payload.documentsIgnoredByLabels).toBe(0);
    expect(result.payload.activeDocuments).toBe(4);
    expect(result.payload.reliabilityInUse).toBe(true);
    expect(result.payload.catalog.map((entry) => entry.title)).toContain('VWO Notulen 2025');
  }, 60_000);
});

/** The row's `type` must be what `lib/knowledge/card/CardRender.ts` computes, over a card naming two kinds. */
describe('a card that names documents of two kinds', () => {
  const DECK = 'Strategie/VWO Jaarplan 2026.pptx';
  const WORKBOOK = 'Financien/VWO Begroting 2026.xlsx';

  test('says both kinds, and says exactly what the card renderer says', async () => {
    const bundledCard = { ...cardStating(DECK), title: 'Jaarplan met begroting', sources: [DECK, WORKBOOK] };
    const result = await runScratchCorpusProbe<ProbeResult>(
      {
        config: { corpus_name: 'Bundled Card Corpus' },
        cards:  { 'Strategie/Jaarplan met begroting': bundledCard },
        files:  {
          'kb/manifest.json': JSON.stringify({
            last_sync: '2026-09-10T08:30:00.000Z',
            files:     { [DECK]: manifestRecord(DECK), [WORKBOOK]: manifestRecord(WORKBOOK) },
          }),
        },
      },
      PROBE_SOURCE,
    );
    const [entry] = result.payload.catalog;
    expect(entry!.type).toBe(documentTypesOf(bundledCard));
    // Spelled out too: the line above would hold if both were empty, and the page's badge splits this exact string.
    expect(entry!.type).toBe('presentation (pptx); spreadsheet (xlsx)');
  }, 60_000);
});
