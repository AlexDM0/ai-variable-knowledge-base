import { mkdtemp, rm }            from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';
import { writeTestCardSync }      from '../../lib/knowledge/card/CardFixtures';
import type { CardDocument }      from '../../lib/knowledge/card/CardSchema';
import { TOOL_ROOT }              from '../../lib/platform/ToolRoot';
import { helpText }               from '../HelpText';

const KB_DIRECTORY = '02 - Knowledgebase';
// Permitted on its own path and never read: the one state `imagesNeedingARead` reports.
const IMAGE_DOCUMENT_PATH = 'Operations/Org chart.png';

const WORKLIST_TOP_LEVEL_KEYS = [
  'schemaVersion',
  'since',
  'workRoot',
  'documentsDirectory',
  'knowledgeBaseDirectory',
  'extractedDirectory',
  'batchWorkflowScriptPath',
  'changed',
  'documentsNeedingACard',
  'cardsNeedingProse',
  'imagesAwaitingReadDecision',
  'imagesNeedingARead',
  'picturesAwaitingDescription',
  'picturesAwaitingVerification',
  'allDocuments',
  'possibleMoves',
];

interface CommandResult {
  standardOutput: string;
  standardError:  string;
  exitCode:       number;
}

async function runVkb(workingDirectory: string, ...args: string[]): Promise<CommandResult> {
  const started = Bun.spawn(['bun', join(TOOL_ROOT, 'vkb.ts'), ...args], {
    env:    { ...Bun.env, VKB_WORK_ROOT: workingDirectory },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [standardOutput, standardError, exitCode] = await Promise.all([
    new Response(started.stdout).text(),
    new Response(started.stderr).text(),
    started.exited,
  ]);
  return { standardOutput, standardError, exitCode };
}

function writtenCardOverrides(sourcePath: string, sourceVersion: CardDocument['sourceVersion']): Partial<CardDocument> {
  return {
    title:     sourcePath,
    sources:   [sourcePath],
    date:      { text: '2026-01-01' },
    status:    { text: 'current', value: 'current' },
    purpose:   'A written reading of this document.',
    keyPoints: '- The budget line moved to the treasury programme.',
    sourceVersion,
  };
}

/**
 * One document per card state: current, behind, adopted, unfilled scaffold, no card, and deleted with
 * its card still on disk — plus one permitted image nobody has read.
 */
async function createWorklistCorpus(): Promise<string> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-new-json-'));
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name:      'Scratch',
      content_language: 'en',
      docs_dir:         '01 - Sources',
      kb_dir:           KB_DIRECTORY,
      output_dir:       '03 - Output',
      summaries_dir:    'summaries',
      project_id:       'vkb-new-json-test',
    }),
  );
  // Only an exact entry is consent to a read.
  await Bun.write(
    join(workingDirectory, '.vkb', 'labels.json'),
    JSON.stringify({ mode: 'blacklist', labels: { [IMAGE_DOCUMENT_PATH]: 'data' } }),
  );

  const manifestVersions: Record<string, number> = {
    'Finance/Quarterly deck.pptx': 1,
    'Finance/Annual report.pdf':   2,
    'Operations/Budget.xlsx':      1,
    'Operations/Plain notes.docx': 1,
    'Operations/Uncarded.pptx':    1,
  };
  const manifestFiles: Record<string, unknown> = {};
  for (const [documentPath, version] of Object.entries(manifestVersions)) {
    await Bun.write(join(workingDirectory, '01 - Sources', documentPath), 'placeholder\n');
    await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', documentPath, 'text.txt'), '=== Slide 1 ===\nSome extracted text.\n');
    manifestFiles[documentPath] = {
      version, size: 12, mtime: '2026-01-01T00:00:00Z', status: 'active' 
    };
  }
  // No extraction either, so `missingCardReason` has something real to report.
  await rm(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Operations/Uncarded.pptx'), { recursive: true, force: true });
  // An archive identical to the current extraction: a re-save whose bytes moved but whose text did not.
  await Bun.write(
    join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/Annual report.pdf', 'previous.v1.txt'),
    '=== Slide 1 ===\nSome extracted text.\n',
  );
  // Permitted, no sidecar, outside the window and uncarded: only `imagesNeedingARead` mentions it.
  await Bun.write(join(workingDirectory, '01 - Sources', IMAGE_DOCUMENT_PATH), 'not really a png\n');
  manifestFiles[IMAGE_DOCUMENT_PATH] = {
    version: 1, size: 17, mtime: '2026-01-01T00:00:00Z', status: 'active'
  };
  await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/Withdrawn memo.docx', 'text.txt'), '=== Slide 1 ===\nSome extracted text.\n');
  manifestFiles['Finance/Withdrawn memo.docx'] = {
    version:    1,
    size:       12,
    mtime:      '2026-01-01T00:00:00Z',
    status:     'deleted',
    deleted_at: '2026-01-02T00:00:04Z',
  };
  await Bun.write(join(workingDirectory, KB_DIRECTORY, 'manifest.json'), JSON.stringify({ last_sync: '2026-01-01T00:00:00Z', files: manifestFiles }));

  writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'Quarterly deck.json'), writtenCardOverrides('Finance/Quarterly deck.pptx', 1));
  writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'Annual report.json'), writtenCardOverrides('Finance/Annual report.pdf', 1));
  writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Operations', 'Budget.json'), writtenCardOverrides('Operations/Budget.xlsx', 'adopted'));
  writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'Withdrawn memo.json'), writtenCardOverrides('Finance/Withdrawn memo.docx', 1));
  writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Operations', 'Plain notes.json'), {
    title:         'Operations/Plain notes.docx',
    sources:       ['Operations/Plain notes.docx'],
    sourceVersion: 1,
    purpose:       '',
    keyPoints:     '',
  });

  const events = [
    {
      ts: '2026-01-02T00:00:00Z', type: 'new', path: 'Finance/Quarterly deck.pptx', version: 1 
    },
    {
      ts: '2026-01-02T00:00:01Z', type: 'changed', path: 'Finance/Annual report.pdf', version: 2 
    },
    {
      ts: '2026-01-02T00:00:02Z', type: 'new', path: 'Operations/Plain notes.docx', version: 1 
    },
    {
      ts: '2026-01-02T00:00:03Z', type: 'new', path: 'Operations/Uncarded.pptx', version: 1 
    },
    {
      ts: '2026-01-02T00:00:04Z', type: 'deleted', path: 'Finance/Withdrawn memo.docx', version: 1 
    },
  ];
  await Bun.write(join(workingDirectory, KB_DIRECTORY, 'changelog.jsonl'), events.map((event) => JSON.stringify(event)).join('\n') + '\n');
  // Indexed once, as a synced corpus is, so `index/pictures.json` can be read.
  const built = await runVkb(workingDirectory, 'index');
  expect(built.exitCode, built.standardError).toBe(0);
  return workingDirectory;
}

describe('vkb new --json', () => {
  test('carries every field the human listing states, plus the paths it does not', async () => {
    const workingDirectory = await createWorklistCorpus();
    try {
      const { standardOutput, standardError, exitCode } = await runVkb(workingDirectory, 'new', '--json');
      expect(exitCode).toBe(0);
      expect(standardError).toBe('');
      const worklist = JSON.parse(standardOutput);

      expect(worklist.schemaVersion).toBe(4);
      expect(worklist.since).toBeNull();
      expect(worklist.workRoot).toBe(workingDirectory);
      expect(worklist.documentsDirectory).toBe(join(workingDirectory, '01 - Sources'));
      expect(worklist.extractedDirectory).toBe(join(workingDirectory, KB_DIRECTORY, '_extracted'));

      const changedByPath = new Map<string, Record<string, unknown>>(
        worklist.changed.map((entry: { documentPath: string }) => [entry.documentPath, entry as unknown as Record<string, unknown>]),
      );
      expect([...changedByPath.keys()].sort()).toEqual([
        'Finance/Annual report.pdf',
        'Finance/Quarterly deck.pptx',
        'Finance/Withdrawn memo.docx',
        'Operations/Plain notes.docx',
        'Operations/Uncarded.pptx',
      ]);

      expect(changedByPath.get('Finance/Annual report.pdf')).toEqual({
        documentPath:           'Finance/Annual report.pdf',
        absolutePath:           join(workingDirectory, '01 - Sources', 'Finance/Annual report.pdf'),
        category:               'finance',
        eventType:              'changed',
        oldPath:                null,
        version:                2,
        manifestVersion:        2,
        changedInWindow:        true,
        hasExtraction:          true,
        extractionPath:         '_extracted/Finance/Annual report.pdf/text.txt',
        extractionAbsolutePath: join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/Annual report.pdf', 'text.txt'),
        fullTextPath:           '_extracted/Finance/Annual report.pdf/full.txt',
        cardState:              'stale',
        cardPath:               'summaries/Finance/Annual report.json',
        cardAbsolutePath:       join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'Annual report.json'),
        cardSourceVersion:      1,
        missingCardReason:      null,
        diffSummary:            'extracted text identical to v1 — the change is outside the text layer',
        imageRead:              null,
        extraction:             {
          metaPath:              null,
          detectedLanguage:      null,
          languageConfident:     false,
          anchorUnit:            null,
          anchorCount:           0,
          renderStatus:          'unknown',
          renderDirectory:       null,
          renderedPageCount:     0,
          layoutRiskAnchors:     [],
          layoutRiskHighAnchors: 0,
          tableCount:            0,
        },
      });

      expect(changedByPath.get('Operations/Uncarded.pptx')).toMatchObject({
        category:               'operations',
        cardState:              'none',
        cardPath:               null,
        cardAbsolutePath:       null,
        cardSourceVersion:      null,
        hasExtraction:          false,
        extractionPath:         null,
        extractionAbsolutePath: null,
        fullTextPath:           null,
      });
      expect(changedByPath.get('Operations/Uncarded.pptx')?.['missingCardReason']).toContain('no extraction');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('states its own top-level shape, not only the shape of the rows inside it', async () => {
    // A section dropped from the projection would fail no row assertion, so the top level is pinned by name and order.
    const workingDirectory = await createWorklistCorpus();
    try {
      const { standardOutput } = await runVkb(workingDirectory, 'new', '--json');
      const worklist = JSON.parse(standardOutput);

      expect(Object.keys(worklist)).toEqual(WORKLIST_TOP_LEVEL_KEYS);
      expect(worklist.knowledgeBaseDirectory).toBe(join(workingDirectory, KB_DIRECTORY));
      expect(worklist.possibleMoves).toEqual([]);
      expect(worklist.imagesAwaitingReadDecision).toEqual([]);
      expect(worklist.picturesAwaitingDescription).toEqual([]);
      expect(worklist.picturesAwaitingVerification).toEqual([]);

      // Whole rows, since `toMatchObject` passes over a field that has vanished.
      const adopted = worklist.cardsNeedingProse.find((entry: { documentPath: string }) => entry.documentPath === 'Operations/Budget.xlsx');
      expect(adopted).toEqual({
        documentPath:           'Operations/Budget.xlsx',
        absolutePath:           join(workingDirectory, '01 - Sources', 'Operations/Budget.xlsx'),
        category:               'operations',
        cardState:              'adopted',
        stateDescription:       'card adopted by `vkb card move` — its prose still describes the document it came from',
        cardPath:               'summaries/Operations/Budget.json',
        cardAbsolutePath:       join(workingDirectory, KB_DIRECTORY, 'summaries', 'Operations', 'Budget.json'),
        cardSourceVersion:      0,
        manifestVersion:        1,
        hasExtraction:          true,
        extractionPath:         '_extracted/Operations/Budget.xlsx/text.txt',
        extractionAbsolutePath: join(workingDirectory, KB_DIRECTORY, '_extracted', 'Operations/Budget.xlsx', 'text.txt'),
        fullTextPath:           '_extracted/Operations/Budget.xlsx/full.txt',
      });
      expect(worklist.imagesNeedingARead).toEqual([
        {
          documentPath: IMAGE_DOCUMENT_PATH,
          absolutePath: join(workingDirectory, '01 - Sources', IMAGE_DOCUMENT_PATH),
          category:     'operations',
          readingState: 'none',
        },
      ]);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('`vkb help` sketches every top-level key the document prints, in the same order', () => {
    // A key is found by its own name standing alone, so `changed` is not met inside `changedInWindow`.
    const text = helpText({
      documentsDirectory:            '01 - Sources',
      searchResultLimit:             12,
      contextWindowCharacters:       600,
      contextMaximumHits:            8,
      contextMaximumHitsPerDocument: 3,
    });
    const sketchStart = text.indexOf('{ schemaVersion, since');
    const sketchEnd = text.indexOf('possibleMoves: [');
    expect(sketchStart).toBeGreaterThan(-1);
    expect(sketchEnd).toBeGreaterThan(sketchStart);
    const sketch = text.slice(sketchStart, sketchEnd + 'possibleMoves'.length);
    const positionOf = (key: string): number => sketch.search(new RegExp(`(?<![A-Za-z])${key}(?![A-Za-z])`));
    const positions = WORKLIST_TOP_LEVEL_KEYS.map(positionOf);
    expect(WORKLIST_TOP_LEVEL_KEYS.filter((key) => positionOf(key) === -1), 'keys the sketch never names').toEqual([]);
    expect(positions, 'the sketch names the keys in the order the document prints them').toEqual([...positions].sort((a, b) => a - b));
  });

  test('counts the `high` layout-risk anchors, and only those', async () => {
    const workingDirectory = await createWorklistCorpus();
    try {
      const unitAt = (anchor: string, priority: 'high' | 'medium' | 'low' | 'none') => ({
        anchor,
        textCharacters:     4,
        charts:             1,
        pictures:           1,
        diagrams:           0,
        tables:             0,
        // Every unit carries a flag, including the `none` one: the filter is on the priority, not the flag.
        flags:              ['chart', 'picture'],
        pictureCoverage:    0.4,
        templatePictures:   0,
        layoutRiskPriority: priority,
      });
      await Bun.write(
        join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/Quarterly deck.pptx', 'meta.json'),
        JSON.stringify({
          schemaVersion:    1,
          extractorVersion: 10,
          extension:        '.pptx',
          anchors:          { unit: 'slide', count: 4, sheetNames: [] },
          units:            [
            unitAt('slide 1', 'high'),
            unitAt('slide 2', 'medium'),
            unitAt('slide 3', 'low'),
            unitAt('slide 4', 'high'),
          ],
          tables: [],
        }),
      );

      const { standardOutput } = await runVkb(workingDirectory, 'new', '--json');
      const worklist = JSON.parse(standardOutput);
      const withSidecar = worklist.changed.find((entry: { documentPath: string }) => entry.documentPath === 'Finance/Quarterly deck.pptx');
      expect(withSidecar.extraction.layoutRiskAnchors).toHaveLength(4);
      expect(withSidecar.extraction.layoutRiskHighAnchors).toBe(2);

      const withoutSidecar = worklist.changed.find((entry: { documentPath: string }) => entry.documentPath === 'Finance/Annual report.pdf');
      expect(withoutSidecar.extraction.layoutRiskHighAnchors).toBe(0);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('names the card state in vkb\'s own vocabulary, including the two the table folds together', async () => {
    const workingDirectory = await createWorklistCorpus();
    try {
      const { standardOutput } = await runVkb(workingDirectory, 'new', '--json');
      const worklist = JSON.parse(standardOutput);

      const changedStates = new Map(
        worklist.changed.map((entry: { documentPath: string; cardState: string }) => [entry.documentPath, entry.cardState]),
      );
      expect(changedStates.get('Finance/Quarterly deck.pptx')).toBe('current');
      expect(changedStates.get('Operations/Plain notes.docx')).toBe('stub');

      const proseStates = new Map(
        worklist.cardsNeedingProse.map((entry: { documentPath: string; cardState: string }) => [entry.documentPath, entry.cardState]),
      );
      expect(proseStates.get('Operations/Budget.xlsx')).toBe('adopted');
      expect(proseStates.get('Finance/Annual report.pdf')).toBe('stale');
      expect(proseStates.get('Operations/Plain notes.docx')).toBe('stub');
      expect(proseStates.has('Finance/Quarterly deck.pptx')).toBe(false);

      const adopted = worklist.cardsNeedingProse.find((entry: { documentPath: string }) => entry.documentPath === 'Operations/Budget.xlsx');
      expect(adopted).toMatchObject({
        category:               'operations',
        cardPath:               'summaries/Operations/Budget.json',
        cardAbsolutePath:       join(workingDirectory, KB_DIRECTORY, 'summaries', 'Operations', 'Budget.json'),
        cardSourceVersion:      0,
        manifestVersion:        1,
        hasExtraction:          true,
        extractionPath:         '_extracted/Operations/Budget.xlsx/text.txt',
        extractionAbsolutePath: join(workingDirectory, KB_DIRECTORY, '_extracted', 'Operations/Budget.xlsx', 'text.txt'),
      });
      expect(adopted.stateDescription).toContain('adopted');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a deleted document reports its card honestly instead of claiming there is none', async () => {
    const workingDirectory = await createWorklistCorpus();
    try {
      const { standardOutput } = await runVkb(workingDirectory, 'new', '--json');
      const worklist = JSON.parse(standardOutput);
      const deleted = worklist.changed.find((entry: { documentPath: string }) => entry.documentPath === 'Finance/Withdrawn memo.docx');
      expect(deleted).toMatchObject({
        eventType:         'deleted',
        cardState:         'current',
        cardPath:          'summaries/Finance/Withdrawn memo.json',
        cardAbsolutePath:  join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'Withdrawn memo.json'),
        cardSourceVersion: 1,
        hasExtraction:     false,
        extractionPath:    null,
      });
      for (const entry of worklist.changed) if (entry.cardState === 'none') expect(entry.cardPath).toBeNull();
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--all lists every document in the corpus, in the same row shape', async () => {
    const workingDirectory = await createWorklistCorpus();
    try {
      const { standardOutput, standardError, exitCode } = await runVkb(workingDirectory, 'new', '--json', '--all');
      expect(exitCode).toBe(0);
      expect(standardError).toBe('');
      const worklist = JSON.parse(standardOutput);

      expect(worklist.allDocuments.map((entry: { documentPath: string }) => entry.documentPath)).toEqual([
        'Finance/Annual report.pdf',
        'Finance/Quarterly deck.pptx',
        'Operations/Budget.xlsx',
        IMAGE_DOCUMENT_PATH,
        'Operations/Plain notes.docx',
        'Operations/Uncarded.pptx',
      ]);

      const byPath = new Map<string, Record<string, unknown>>(
        worklist.allDocuments.map((entry: { documentPath: string }) => [entry.documentPath, entry as unknown as Record<string, unknown>]),
      );
      expect(byPath.get('Finance/Quarterly deck.pptx')).toMatchObject({
        cardState:              'current',
        cardPath:               'summaries/Finance/Quarterly deck.json',
        cardAbsolutePath:       join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'Quarterly deck.json'),
        extractionPath:         '_extracted/Finance/Quarterly deck.pptx/text.txt',
        extractionAbsolutePath: join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/Quarterly deck.pptx', 'text.txt'),
      });
      expect(byPath.get('Operations/Budget.xlsx')).toMatchObject({
        eventType: null, changedInWindow: false, version: null, diffSummary: null 
      });
      expect(byPath.get('Finance/Annual report.pdf')).toMatchObject({ eventType: 'changed', changedInWindow: true, version: 2 });
      expect(Object.keys(byPath.get('Operations/Budget.xlsx')!).sort()).toEqual(Object.keys(worklist.changed[0]).sort());

      const withoutFlag = JSON.parse((await runVkb(workingDirectory, 'new', '--json')).standardOutput);
      expect(withoutFlag.allDocuments).toBeNull();
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('an unparseable changelog line is reported once, by --json and by --done alike', async () => {
    const workingDirectory = await createWorklistCorpus();
    try {
      const changelogPath = join(workingDirectory, KB_DIRECTORY, 'changelog.jsonl');
      const existingChangelog = (await Bun.file(changelogPath).exists()) ? await Bun.file(changelogPath).text() : '';
      const separator = existingChangelog && !existingChangelog.endsWith('\n') ? '\n' : '';
      await Bun.write(changelogPath, `${existingChangelog}${separator}{"type": "new", "path": "Finance/Half written by an interrupted sync\n`);
      const warning = 'Skipping unparseable changelog line';

      const listing = await runVkb(workingDirectory, 'new', '--json');
      expect(listing.standardError.split(warning).length - 1, listing.standardError).toBe(1);
      const checkpoint = await runVkb(workingDirectory, 'new', '--done');
      expect(checkpoint.standardError.split(warning).length - 1, checkpoint.standardError).toBe(1);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--all without --json is refused rather than silently printing the window', async () => {
    const workingDirectory = await createWorklistCorpus();
    try {
      const { standardOutput, standardError, exitCode } = await runVkb(workingDirectory, 'new', '--all');
      expect(exitCode).toBe(1);
      expect(standardOutput).toBe('');
      expect(standardError).toContain('Add --json');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('puts nothing but JSON on standard output', async () => {
    const workingDirectory = await createWorklistCorpus();
    try {
      const { standardOutput } = await runVkb(workingDirectory, 'new', '--json');
      expect(standardOutput.startsWith('{')).toBe(true);
      expect(standardOutput.trimEnd().endsWith('}')).toBe(true);
      expect(standardOutput).not.toContain('Since last review');
      expect(standardOutput).not.toContain('Cards needing prose');
      expect(standardOutput).not.toContain('Glossary:');
      expect(() => JSON.parse(standardOutput)).not.toThrow();
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('the human listing is unchanged by the flag existing', async () => {
    const workingDirectory = await createWorklistCorpus();
    try {
      const { standardOutput, exitCode } = await runVkb(workingDirectory, 'new');
      expect(exitCode).toBe(0);
      // The exact shape scrapers matched on: move consumers to --json before changing it.
      expect(standardOutput).toContain('  [CHANGED] Finance/Annual report.pdf (v2)  — extraction ✔, card stale');
      expect(standardOutput).toContain('        card: summaries/Finance/Annual report.json');
      expect(standardOutput).toContain('\nfinance:\n');
      expect(standardOutput).toContain('Cards needing prose (whole corpus, checkpoint ignored) — 3:');
      expect(standardOutput).toContain('  [DELETED] Finance/Withdrawn memo.docx');
      expect(standardOutput).not.toContain('schemaVersion');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--done has no JSON form and says so instead of printing the human confirmation', async () => {
    const workingDirectory = await createWorklistCorpus();
    try {
      const { standardOutput, standardError, exitCode } = await runVkb(workingDirectory, 'new', '--done', '--json');
      expect(exitCode).toBe(1);
      expect(standardOutput).toBe('');
      expect(standardError).toContain('has no JSON form');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});

// The unit of work is a picture key, not a document. The index is built by the real `vkb index`.
describe('vkb new and the picture work', () => {
  const DECK = 'Finance/Deck.pptx';
  const DESCRIBABLE_KEY = 'a'.repeat(64);
  const ORNAMENT_KEY = 'b'.repeat(64);
  const TINY_KEY = 'c'.repeat(64);

  /** A record as extractor v13 writes one, varying only the three fields the listing rule reads. */
  function pictureRecord(key: string, coverage: number | null, furniture: boolean): Record<string, unknown> {
    return {
      sha256: key, bytesSha256: key, kind: 'raster', coverage, placement: '0,0,100,100', paragraph: null, furniture
    };
  }

  /** A corpus of one deck whose sidecar states the three verdicts the listing rule can reach. */
  async function corpusWithPictures(
    descriptions: Record<string, unknown> = {},
    configuration: Record<string, unknown> = {},
  ): Promise<string> {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-new-pictures-'));
    await Bun.write(
      join(workingDirectory, '.vkb', 'config.json'),
      JSON.stringify({
        corpus_name:      'Scratch',
        content_language: 'en',
        docs_dir:         '01 - Sources',
        kb_dir:           KB_DIRECTORY,
        output_dir:       '03 - Output',
        summaries_dir:    'summaries',
        project_id:       'vkb-new-pictures-test',
        ...configuration,
      }),
    );
    await Bun.write(join(workingDirectory, '01 - Sources', DECK), 'placeholder\n');
    await Bun.write(
      join(workingDirectory, KB_DIRECTORY, 'manifest.json'),
      JSON.stringify({
        last_sync: '2026-01-01T00:00:00Z',
        files:     {
          [DECK]: {
            version: 1, size: 12, mtime: '2026-01-01T00:00:00Z', status: 'active'
          },
        },
      }),
    );
    const folder = join(workingDirectory, KB_DIRECTORY, '_extracted', DECK);
    await Bun.write(join(folder, 'text.txt'), '=== Slide 1 ===\nOmzet per kwartaal.\n');
    await Bun.write(
      join(folder, 'meta.json'),
      JSON.stringify({
        schemaVersion:    1,
        extractorVersion: 13,
        extension:        '.pptx',
        anchors:          { unit: 'slide', count: 1, sheetNames: [] },
        units:            [{
          anchor:             'slide 1',
          textCharacters:     40,
          charts:             1,
          pictures:           3,
          diagrams:           0,
          tables:             0,
          flags:              ['chart'],
          layoutRiskPriority: 'medium',
          hidden:             false,
          renderedPage:       1,
          pictureRecords:     [
            pictureRecord(DESCRIBABLE_KEY, 0.31, false),
            pictureRecord(ORNAMENT_KEY, 0.02, true),
            pictureRecord(TINY_KEY, 0.01, false),
          ],
        }],
        tables: [],
      }),
    );
    await Bun.write(join(folder, 'pictures', `${DESCRIBABLE_KEY}.png`), 'not a real png');
    for (const [key, description] of Object.entries(descriptions)) {
      await Bun.write(join(folder, 'pictures', `${key}.json`), `${JSON.stringify(description, null, 1)}\n`);
    }
    writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'Deck.json'), writtenCardOverrides(DECK, 1));

    const built = await runVkb(workingDirectory, 'index');
    expect(built.exitCode, built.standardError).toBe(0);
    return workingDirectory;
  }

  /** A description as `vkb picture fill` stores one: `true` a sound verdict, `'unsound'` a rejected one, `false` none. */
  function storedDescription(key: string, verified: boolean | 'unsound'): Record<string, unknown> {
    return {
      schemaVersion: 1,
      key,
      kind:          'chart',
      description:   'A bar chart of revenue per quarter; Q4 is the highest.',
      text:          'Q1 Q2 Q3 Q4',
      describedFrom: 'crop',
      describedAt:   '2026-09-11T09:00:00.000Z',
      verified:      verified === false
        ? null
        : { sound: verified === true, unresolved: verified === true ? [] : ['Q3 is the highest bar, not Q4'], verifiedAt: '2026-09-11T10:00:00.000Z' },
    };
  }

  /** The real binary with a JSON object on stdin — how a describer's `vkb picture fill` arrives. */
  async function runVkbWithStandardInput(workingDirectory: string, standardInput: unknown, ...args: string[]): Promise<CommandResult> {
    const started = Bun.spawn(['bun', join(TOOL_ROOT, 'vkb.ts'), ...args], {
      env:    { ...Bun.env, VKB_WORK_ROOT: workingDirectory },
      stdin:  new TextEncoder().encode(JSON.stringify(standardInput)),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [standardOutput, standardError, exitCode] = await Promise.all([
      new Response(started.stdout).text(),
      new Response(started.stderr).text(),
      started.exited,
    ]);
    return { standardOutput, standardError, exitCode };
  }

  async function pictureListsOf(workingDirectory: string): Promise<{ describe: string[]; verify: string[] }> {
    const worklist = JSON.parse((await runVkb(workingDirectory, 'new', '--json')).standardOutput) as {
      picturesAwaitingDescription: { key: string }[]; picturesAwaitingVerification: { key: string }[];
    };
    return {
      describe: worklist.picturesAwaitingDescription.map((picture) => picture.key),
      verify:   worklist.picturesAwaitingVerification.map((picture) => picture.key),
    };
  }

  test('lists a key once, with the row a describer is dispatched from', async () => {
    const workingDirectory = await corpusWithPictures();
    try {
      const worklist = JSON.parse((await runVkb(workingDirectory, 'new', '--json')).standardOutput);

      expect(worklist.picturesAwaitingDescription).toEqual([
        {
          key:             DESCRIBABLE_KEY,
          label:           DESCRIBABLE_KEY.slice(0, 12),
          kind:            'raster',
          largestCoverage: 0.31,
          documentCount:   1,
          folders:         [DECK],
          cropPath:        `_extracted/${DECK}/pictures/${DESCRIBABLE_KEY}.png`,
        },
      ]);
      const listedKeys = worklist.picturesAwaitingDescription.map((picture: { key: string }) => picture.key);
      expect(listedKeys).not.toContain(ORNAMENT_KEY);
      expect(listedKeys).not.toContain(TINY_KEY);
      expect(worklist.picturesAwaitingVerification).toEqual([]);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('moves a described key to the checking list, and drops it once a verdict exists', async () => {
    const described = await corpusWithPictures({ [DESCRIBABLE_KEY]: storedDescription(DESCRIBABLE_KEY, false) });
    try {
      const worklist = JSON.parse((await runVkb(described, 'new', '--json')).standardOutput);
      expect(worklist.picturesAwaitingDescription).toEqual([]);
      expect(worklist.picturesAwaitingVerification.map((picture: { key: string }) => picture.key)).toEqual([DESCRIBABLE_KEY]);
    } finally {
      await rm(described, { recursive: true, force: true });
    }

    const checked = await corpusWithPictures({ [DESCRIBABLE_KEY]: storedDescription(DESCRIBABLE_KEY, true) });
    try {
      const worklist = JSON.parse((await runVkb(checked, 'new', '--json')).standardOutput);
      expect(worklist.picturesAwaitingDescription).toEqual([]);
      expect(worklist.picturesAwaitingVerification).toEqual([]);
    } finally {
      await rm(checked, { recursive: true, force: true });
    }
  });

  test('lists a key a checker rejected for describing again, past the floor and the furniture rule', async () => {
    const workingDirectory = await corpusWithPictures({
      [DESCRIBABLE_KEY]: storedDescription(DESCRIBABLE_KEY, true),
      [ORNAMENT_KEY]:    storedDescription(ORNAMENT_KEY, 'unsound'),
      [TINY_KEY]:        storedDescription(TINY_KEY, 'unsound'),
    });
    try {
      const worklist = JSON.parse((await runVkb(workingDirectory, 'new', '--json')).standardOutput);
      expect(worklist.picturesAwaitingDescription.map((picture: { key: string }) => picture.key)).toEqual([ORNAMENT_KEY, TINY_KEY]);
      expect(Object.keys(worklist.picturesAwaitingDescription[0]).sort()).toEqual(
        ['cropPath', 'documentCount', 'folders', 'key', 'kind', 'label', 'largestCoverage'],
      );
      expect(worklist.picturesAwaitingVerification).toEqual([]);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('lists a rejected key the corpus-wide furniture rule catches', async () => {
    const WORDMARK_KEY = 'd'.repeat(64);
    const brandDecks = ['Brand/One.pptx', 'Brand/Two.pptx', 'Brand/Three.pptx'];
    const workingDirectory = await corpusWithPictures();
    try {
      const manifestPath = join(workingDirectory, KB_DIRECTORY, 'manifest.json');
      const manifest = JSON.parse(await Bun.file(manifestPath).text()) as { files: Record<string, unknown> };
      for (const deck of brandDecks) {
        manifest.files[deck] = {
          version: 1, size: 12, mtime: '2026-01-01T00:00:00Z', status: 'active'
        };
        const folder = join(workingDirectory, KB_DIRECTORY, '_extracted', deck);
        await Bun.write(join(folder, 'text.txt'), '=== Slide 1 ===\nHet merk.\n');
        await Bun.write(
          join(folder, 'meta.json'),
          JSON.stringify({
            schemaVersion:    1,
            extractorVersion: 13,
            extension:        '.pptx',
            anchors:          { unit: 'slide', count: 1, sheetNames: [] },
            units:            [{
              anchor:             'slide 1',
              textCharacters:     10,
              charts:             0,
              pictures:           1,
              diagrams:           0,
              tables:             0,
              flags:              [],
              layoutRiskPriority: 'low',
              hidden:             false,
              renderedPage:       1,
              // Small, and not furniture by its own document's rule: only the corpus-wide rule catches it.
              pictureRecords:     [pictureRecord(WORDMARK_KEY, 0.03, false)],
            }],
            tables: [],
          }),
        );
      }
      await Bun.write(manifestPath, JSON.stringify(manifest));
      await Bun.write(
        join(workingDirectory, KB_DIRECTORY, '_extracted', brandDecks[0]!, 'pictures', `${WORDMARK_KEY}.json`),
        `${JSON.stringify(storedDescription(WORDMARK_KEY, 'unsound'), null, 1)}\n`,
      );
      const indexed = await runVkb(workingDirectory, 'index');
      expect(indexed.exitCode, indexed.standardError).toBe(0);

      // The corpus-wide rule has fired, so the listing below is not passing vacuously.
      const pictureIndex = JSON.parse(await Bun.file(join(workingDirectory, KB_DIRECTORY, 'index', 'pictures.json')).text()) as {
        entries: Record<string, Record<string, unknown>>;
      };
      expect(pictureIndex.entries[WORDMARK_KEY]).toMatchObject({ furnitureCorpusWide: true, described: true, unsound: true });
      expect(await pictureListsOf(workingDirectory)).toEqual({ describe: [DESCRIBABLE_KEY, WORDMARK_KEY], verify: [] });
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--done refuses while a checker\'s rejection stands', async () => {
    const workingDirectory = await corpusWithPictures({ [DESCRIBABLE_KEY]: storedDescription(DESCRIBABLE_KEY, 'unsound') });
    try {
      const { standardOutput, standardError, exitCode } = await runVkb(workingDirectory, 'new', '--done');
      expect(exitCode).toBe(1);
      expect(standardOutput).toContain('1 picture(s) awaiting a description — undescribed, or judged unsound');
      expect(standardError).toContain('Checkpoint NOT set');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a re-fill with new words moves a rejected key to the checking list; the same words are refused', async () => {
    const workingDirectory = await corpusWithPictures({ [DESCRIBABLE_KEY]: storedDescription(DESCRIBABLE_KEY, 'unsound') });
    try {
      expect(await pictureListsOf(workingDirectory)).toEqual({ describe: [DESCRIBABLE_KEY], verify: [] });
      const rejected = storedDescription(DESCRIBABLE_KEY, 'unsound');
      const sameWords = {
        kind: rejected['kind'], description: rejected['description'], text: rejected['text'], describedFrom: rejected['describedFrom'],
      };

      const refilledIdentically = await runVkbWithStandardInput(workingDirectory, sameWords, 'picture', 'fill', DESCRIBABLE_KEY);
      expect(refilledIdentically.exitCode, refilledIdentically.standardOutput).toBe(1);
      expect(refilledIdentically.standardError).toContain('These are the words a check judged NOT sound');
      expect((await runVkb(workingDirectory, 'index')).exitCode).toBe(0);
      expect(await pictureListsOf(workingDirectory)).toEqual({ describe: [DESCRIBABLE_KEY], verify: [] });

      const rewritten = await runVkbWithStandardInput(
        workingDirectory,
        { ...sameWords, description: 'A bar chart of revenue per quarter; Q3 is the highest.' },
        'picture', 'fill', DESCRIBABLE_KEY,
      );
      expect(rewritten.exitCode, rewritten.standardError).toBe(0);
      expect(rewritten.standardOutput).toContain('verification was dropped');
      expect((await runVkb(workingDirectory, 'index')).exitCode).toBe(0);
      expect(await pictureListsOf(workingDirectory)).toEqual({ describe: [], verify: [DESCRIBABLE_KEY] });
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('prints both registers in the human listing, with the command that fans each one out', async () => {
    const workingDirectory = await corpusWithPictures();
    try {
      const { standardOutput } = await runVkb(workingDirectory, 'new');
      expect(standardOutput).toContain('Pictures awaiting a description (whole corpus, checkpoint ignored) — 1:');
      expect(standardOutput).toContain(`  ${DESCRIBABLE_KEY.slice(0, 12)}  (raster, 31.0% of its unit at most, in 1 document(s))`);
      expect(standardOutput).toContain('vkb batch prepare describe --json');
      expect(standardOutput).toContain('1 picture(s) still need describing');
      expect(standardOutput).not.toContain('Picture descriptions awaiting a check');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--done refuses over a picture awaiting a description, and over a description nobody checked', async () => {
    const undescribed = await corpusWithPictures();
    try {
      const { standardOutput, standardError, exitCode } = await runVkb(undescribed, 'new', '--done');
      expect(exitCode).toBe(1);
      expect(standardOutput).toContain('1 picture(s) awaiting a description — undescribed, or judged unsound');
      expect(standardError).toContain('Checkpoint NOT set');
    } finally {
      await rm(undescribed, { recursive: true, force: true });
    }

    const unchecked = await corpusWithPictures({ [DESCRIBABLE_KEY]: storedDescription(DESCRIBABLE_KEY, false) });
    try {
      const { standardOutput, exitCode } = await runVkb(unchecked, 'new', '--done');
      expect(exitCode).toBe(1);
      expect(standardOutput).toContain('1 picture description(s) nobody has checked');
      expect((await runVkb(unchecked, 'new', '--done', '--force')).exitCode).toBe(0);
    } finally {
      await rm(unchecked, { recursive: true, force: true });
    }
  });

  test('--done refusal: each heading counts the rows under it, cards and pictures apart', async () => {
    const workingDirectory = await corpusWithPictures();
    try {
      // One card error beside the one undescribed picture.
      writeTestCardSync(join(workingDirectory, KB_DIRECTORY, 'summaries', 'Finance', 'Deck.json'), {
        title: DECK, sources: [DECK], sourceVersion: 1, purpose: '', keyPoints: '',
      });
      const { standardOutput, exitCode } = await runVkb(workingDirectory, 'new', '--done');
      expect(exitCode).toBe(1);

      const headingPatterns = [/^Linted \d+ card\(s\): (\d+) error\(s\)/, /^(\d+) pending document\(s\)/, /^Picture work: (\d+) finding\(s\)\./];
      const groups: { heading: string; stated: number; rows: number }[] = [];
      for (const line of standardOutput.split('\n')) {
        const statedCount = headingPatterns.map((pattern) => pattern.exec(line)?.[1]).find((match) => match !== undefined);
        if (statedCount !== undefined) groups.push({ heading: line, stated: Number(statedCount), rows: 0 });
        else if (line.startsWith('ERROR')) {
          const currentGroup = groups.at(-1);
          expect(currentGroup, `an ERROR row printed before any heading: ${line}`).toBeDefined();
          currentGroup!.rows += 1;
        }
      }
      expect(groups.map((group) => group.heading)).toEqual([
        'Linted 1 card(s): 1 error(s), 0 warning(s).',
        'Picture work: 1 finding(s).',
      ]);
      for (const group of groups) expect(group.rows, group.heading).toBe(group.stated);
      expect(standardOutput).toContain('card-is-stub');
      expect(standardOutput).toContain('1 picture(s) awaiting a description');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('sets the checkpoint once every picture is described and checked', async () => {
    const workingDirectory = await corpusWithPictures({ [DESCRIBABLE_KEY]: storedDescription(DESCRIBABLE_KEY, true) });
    try {
      const { standardOutput, exitCode } = await runVkb(workingDirectory, 'new', '--done');
      expect(exitCode).toBe(0);
      expect(standardOutput).toContain('Checkpoint set');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--done refuses when the picture index cannot be read, and names the command that rebuilds it', async () => {
    const workingDirectory = await corpusWithPictures();
    try {
      // The premise: this corpus has work, and the gate sees it while the index is there.
      expect((await runVkb(workingDirectory, 'new', '--done')).standardOutput).toContain('awaiting a description');
      await rm(join(workingDirectory, KB_DIRECTORY, 'index', 'pictures.json'));

      const refused = await runVkb(workingDirectory, 'new', '--done');
      expect(refused.exitCode).toBe(1);
      expect(refused.standardOutput).toContain('the picture index could not be read');
      expect(refused.standardOutput).toContain('vkb index');
      expect((await runVkb(workingDirectory, 'new')).standardError).toContain('index/pictures.json could not be read');
      expect((await runVkb(workingDirectory, 'new', '--json')).standardError).toContain('index/pictures.json could not be read');
      expect((await runVkb(workingDirectory, 'new', '--done', '--force')).exitCode).toBe(0);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  /** One key: an icon in the first document, half a slide in the second, with the crop cut in the second. */
  async function corpusWithAKeyDescribableInTheSecondDocumentOnly(): Promise<string> {
    const firstDocument = 'Finance/Deck.pptx';
    const secondDocument = 'Strategy/Zeta.pptx';
    const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-new-pictures-shared-'));
    await Bun.write(
      join(workingDirectory, '.vkb', 'config.json'),
      JSON.stringify({
        corpus_name:      'Scratch',
        content_language: 'en',
        docs_dir:         '01 - Sources',
        kb_dir:           KB_DIRECTORY,
        output_dir:       '03 - Output',
        summaries_dir:    'summaries',
        project_id:       'vkb-new-pictures-shared-test',
      }),
    );
    const documentFiles: Record<string, unknown> = {};
    for (const [documentPath, coverage] of [[firstDocument, 0.01], [secondDocument, 0.31]] as const) {
      await Bun.write(join(workingDirectory, '01 - Sources', documentPath), 'placeholder\n');
      documentFiles[documentPath] = {
        version: 1, size: 12, mtime: '2026-01-01T00:00:00Z', status: 'active'
      };
      const folder = join(workingDirectory, KB_DIRECTORY, '_extracted', documentPath);
      await Bun.write(join(folder, 'text.txt'), '=== Slide 1 ===\nOmzet per kwartaal.\n');
      await Bun.write(
        join(folder, 'meta.json'),
        JSON.stringify({
          schemaVersion:    1,
          extractorVersion: 13,
          extension:        '.pptx',
          anchors:          { unit: 'slide', count: 1, sheetNames: [] },
          units:            [{
            anchor:             'slide 1',
            textCharacters:     40,
            charts:             1,
            pictures:           1,
            diagrams:           0,
            tables:             0,
            flags:              [],
            layoutRiskPriority: 'medium',
            hidden:             false,
            renderedPage:       1,
            pictureRecords:     [pictureRecord(DESCRIBABLE_KEY, coverage, false)],
          }],
          tables: [],
        }),
      );
    }
    await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', secondDocument, 'pictures', `${DESCRIBABLE_KEY}.png`), 'not a real png');
    await Bun.write(join(workingDirectory, KB_DIRECTORY, 'manifest.json'), JSON.stringify({ last_sync: '2026-01-01T00:00:00Z', files: documentFiles }));
    const built = await runVkb(workingDirectory, 'index');
    expect(built.exitCode, built.standardError).toBe(0);
    return workingDirectory;
  }

  test('finds the crop in whichever folder holds it, not only the first that places the key', async () => {
    const workingDirectory = await corpusWithAKeyDescribableInTheSecondDocumentOnly();
    try {
      const worklist = JSON.parse((await runVkb(workingDirectory, 'new', '--json')).standardOutput);
      expect(worklist.picturesAwaitingDescription).toHaveLength(1);
      const [picture] = worklist.picturesAwaitingDescription;
      // Sorted, so the crop is in the second of the two folders.
      expect(picture.folders).toEqual(['Finance/Deck.pptx', 'Strategy/Zeta.pptx']);
      expect(picture.cropPath).toBe(`_extracted/Strategy/Zeta.pptx/pictures/${DESCRIBABLE_KEY}.png`);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a floor outside the range falls back to the default, loudly, for every reader of it', async () => {
    const workingDirectory = await corpusWithPictures({}, { picture_coverage_floor: 1.5 });
    try {
      const listed = await runVkb(workingDirectory, 'new', '--json');
      expect(JSON.parse(listed.standardOutput).picturesAwaitingDescription.map((picture: { key: string }) => picture.key)).toEqual([DESCRIBABLE_KEY]);
      expect(listed.standardError).toContain('picture_coverage_floor');
      expect(listed.standardError).toContain('0.06');
      // Under the default floor this key is still not offered: the fallback is the default, not "no floor".
      expect(JSON.parse(listed.standardOutput).picturesAwaitingDescription.map((picture: { key: string }) => picture.key)).not.toContain(TINY_KEY);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});
