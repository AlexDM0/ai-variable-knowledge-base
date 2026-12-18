/**
 * `vkb context` — the exhaustive, anchor-citing counterpart to BM25 search: anchors over all three
 * marker vocabularies, and every cap reported when it fires. The JSON shape runs through the real
 * binary because argument parsing and working-directory resolution happen at module scope.
 */
import { mkdtemp, rm }            from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import { TOOL_ROOT }                   from '../../platform/ToolRoot';
import { anchorPositionsOfExtraction } from './Anchors';
import {
  CONTEXT_SEARCH_DEFAULTS,
  compileContextPattern,
  contextHitsInExtraction,
  searchExtractedCorpus,
  type ContextSearchOptions
} from './Context';
import { descriptionFileContents } from './PictureStore';
import type { PictureDescription } from './PictureStore';

const KB_DIRECTORY = '02 - Knowledgebase';

const SLIDE_EXTRACTION =
  '=== Slide 1 ===\nTreasury programme overview and the R&D budget line\n' +
  '=== Slide 2 ===\nGovernance model, nothing else here\n' +
  '=== Slide 12 ===\nThe R&D spend moved to the treasury programme in March.\n';

/** As pdftotext writes it: a form feed after every page, including the last. */
const PAGE_EXTRACTION = 'Page one talks about funding.\fPage two mentions the budget.\fPage three has nothing.\f';

const SHEET_EXTRACTION = '=== Sheet: Orders ===\nR&D allocation 2026\n=== Sheet: Totals ===\nTotal R&D spend\n';

const DESCRIBED_DECK = 'Finance/Described deck.pptx';

const DESCRIBED_DECK_EXTRACTION =
  '=== Slide 1 ===\nTreasury programme overview.\n'
  + '=== Slide 2 ===\nGovernance model for the delivery teams.\n';

const PICTURE_KEY = `${'a'.repeat(63)}1`;
const PICTURE_LABEL = PICTURE_KEY.slice(0, 12);

const PICTURE_DESCRIPTION: PictureDescription = {
  schemaVersion: 1,
  key:           PICTURE_KEY,
  kind:          'chart',
  description:   'Three bars of revenue by region, the middle one shortest.',
  text:          'Revenue North South Total',
  describedFrom: 'crop',
  describedAt:   '2026-09-11T10:00:00.000Z',
  verified:      null,
};

const DESCRIBED_DECK_SIDECAR = {
  schemaVersion:    1,
  extractorVersion: 13,
  extension:        '.pptx',
  anchors:          { unit: 'slide', count: 2, sheetNames: [] },
  comments:         [{
    anchor: 'slide 2', author: 'Alex Example', date: '2026-05-04', text: 'van welke teams?', replies: [],
  }],
  units: [
    {
      anchor: 'slide 1', textCharacters: 28, charts: 0, pictures: 0, diagrams: 0, tables: 0, flags: [], pictureRecords: [],
    },
    {
      anchor:         'slide 2',
      textCharacters: 40,
      charts:         0,
      pictures:       1,
      diagrams:       0,
      tables:         0,
      flags:          [],
      pictureRecords: [{
        sha256: PICTURE_KEY, kind: 'raster', coverage: 0.3, placement: 'a', furniture: false,
      }],
    },
  ],
};

function optionsWith(overrides: Partial<ContextSearchOptions> = {}): ContextSearchOptions {
  return { ...CONTEXT_SEARCH_DEFAULTS, ...overrides };
}

function hitsIn(extractionText: string, pattern: string, overrides: Partial<ContextSearchOptions> = {}) {
  const options = optionsWith(overrides);
  return contextHitsInExtraction('Finance/Example.pptx', extractionText, compileContextPattern(pattern, options.ignoreCase), options);
}

describe('the anchor a hit is cited by', () => {
  test('a hit on a slide is cited by that slide, not by the one before it', () => {
    const { hits } = hitsIn(SLIDE_EXTRACTION, 'moved to the treasury');
    expect(hits.map((hit) => hit.anchor)).toEqual(['slide 12']);
  });

  test('slide numbers are the ones the markers state, not a running count', () => {
    const { hits } = hitsIn(SLIDE_EXTRACTION, 'R&D');
    expect(hits.map((hit) => hit.anchor)).toEqual(['slide 1', 'slide 12']);
  });

  test('a hit in a PDF is cited by its form-feed page', () => {
    const { hits } = hitsIn(PAGE_EXTRACTION, 'mentions the budget', { windowCharacters: 10 });
    expect(hits.map((hit) => hit.anchor)).toEqual(['page 2']);
  });

  test('the trailing form feed does not open a page', () => {
    // Asserted on positions: the phantom fourth page sits past every character, so no hit reaches it.
    expect(anchorPositionsOfExtraction(PAGE_EXTRACTION).map((position) => position.label)).toEqual(['page 1', 'page 2', 'page 3']);
    const { hits } = hitsIn(PAGE_EXTRACTION, 'has nothing', { windowCharacters: 10 });
    expect(hits.map((hit) => hit.anchor)).toEqual(['page 3']);
  });

  test('a hit on the very first character of a page belongs to that page', () => {
    // A form-feed page starts at its own first character, so a strict `<` would cite the previous page.
    const { hits } = hitsIn(PAGE_EXTRACTION, 'Page two', { windowCharacters: 5 });
    expect(hits.map((hit) => hit.anchor)).toEqual(['page 2']);
  });

  test('a hit in a workbook is cited by its worksheet name', () => {
    const { hits } = hitsIn(SHEET_EXTRACTION, 'R&D', { windowCharacters: 5 });
    expect(hits.map((hit) => hit.anchor)).toEqual(['sheet Orders', 'sheet Totals']);
  });

  test('a document with no markers at all cites no anchor rather than inventing one', () => {
    const { hits } = hitsIn('A plain Word document that mentions R&D once.\n', 'R&D');
    expect(hits.map((hit) => hit.anchor)).toEqual([null]);
  });

  test('text above the first marker belongs to no anchor', () => {
    const { hits } = hitsIn(`A deck title block mentioning R&D\n${SLIDE_EXTRACTION}`, 'title block');
    expect(hits.map((hit) => hit.anchor)).toEqual([null]);
  });

  test('the extractor\'s own marker lines are not searchable text', () => {
    expect(hitsIn(SLIDE_EXTRACTION, 'Slide').hits).toEqual([]);
    expect(hitsIn(SHEET_EXTRACTION, 'Sheet:').hits).toEqual([]);
    const { hits } = hitsIn(SLIDE_EXTRACTION, 'Governance model', { windowCharacters: 40 });
    expect(hits[0]?.snippet).not.toContain('===');
  });
});

describe('the snippet', () => {
  test('is the window around the hit, collapsed to single spaces', () => {
    const { hits } = hitsIn(SLIDE_EXTRACTION, 'R&D spend', { windowCharacters: 20 });
    expect(hits[0]?.snippet).toBe('The R&D spend moved to the treasu');
    expect(hits[0]?.precededByMoreText).toBe(false);
    expect(hits[0]?.followedByMoreText).toBe(true);
  });

  test('is exactly --window characters on each side when no anchor clamps it', () => {
    // Whitespace-free, so a collapse-and-trim cannot hide an off-by-one at either end.
    const { hits } = hitsIn('0123456789ABCDEFGHIJ', 'ABCDE', { windowCharacters: 4 });
    expect(hits[0]?.snippet).toBe('6789ABCDEFGHI');
    expect(hits[0]?.precededByMoreText).toBe(true);
    expect(hits[0]?.followedByMoreText).toBe(true);
  });

  test('stops at the anchor boundary rather than splicing the next slide\'s prose into the quote', () => {
    const { hits } = hitsIn(SLIDE_EXTRACTION, 'Governance model', { windowCharacters: 200 });
    expect(hits[0]?.anchor).toBe('slide 2');
    expect(hits[0]?.snippet).toBe('Governance model, nothing else here');
    expect(hits[0]?.crossesAnchorBoundary).toBe(false);
  });

  test('a match that crosses an anchor boundary is reported, cited by the slide it starts on, and says so', () => {
    // On a PDF the page markers occupy no characters, so a sentence really does run across a break.
    const twoSlides = '=== Slide 1 ===\nthe budget\n=== Slide 2 ===\nline moved\n';
    const { hits } = hitsIn(twoSlides, 'budget[\\s\\S]+line', { windowCharacters: 120 });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ anchor: 'slide 1', snippet: 'the budget', crossesAnchorBoundary: true });
    expect(hits[0]?.matchedText).toBe('budget\n=== Slide 2 ===\nline');
  });

  test('a window boundary inside an astral character never yields half of one', () => {
    // A window ending between a surrogate pair's halves would emit JSON every parser rejects.
    const text = `${'a'.repeat(50)}🚀bbbR&Dccc🌍${'d'.repeat(50)}`;
    const { hits } = hitsIn(text, 'R&D', { windowCharacters: 4 });
    expect(hits[0]?.snippet).toBe('bbbR&Dccc');
    expect(hits[0]?.snippet.isWellFormed()).toBe(true);
    expect(JSON.stringify(hits[0])).not.toMatch(/\\ud[89ab][0-9a-f]{2}/i);
  });

  test('a pattern matching half a surrogate pair reports the whole character', () => {
    // `.` without the `u` flag matches one code unit: half an emoji.
    const { hits } = hitsIn('ab🚀cd', '.', { maximumHitsPerDocument: 20, windowCharacters: 2 });
    for (const hit of hits) expect(hit.matchedText.isWellFormed()).toBe(true);
    expect(hits.map((hit) => hit.matchedText)).toContain('🚀');
  });

  test('says when it is the whole document rather than a window out of it', () => {
    const { hits } = hitsIn('R&D only.', 'R&D');
    expect(hits[0]).toMatchObject({ snippet: 'R&D only.', precededByMoreText: false, followedByMoreText: false });
  });

  test('identical snippets under the same anchor are reported once', () => {
    const { hits } = hitsIn('R&D and R&D again', 'R&D', { windowCharacters: 120 });
    expect(hits).toHaveLength(1);
  });

  test('the same sentence under two anchors stays two citable hits', () => {
    const { hits } = hitsIn('=== Slide 1 ===\nApproved by the board\n=== Slide 2 ===\nApproved by the board\n', 'Approved', { windowCharacters: 8 });
    expect(hits.map((hit) => hit.anchor)).toEqual(['slide 1', 'slide 2']);
  });
});

describe('matching', () => {
  test('is case-sensitive by default and case-insensitive with the flag', () => {
    const lowerCaseText = 'the r&d line and the R&D line';
    expect(hitsIn(lowerCaseText, 'R&D', { windowCharacters: 4 }).hits).toHaveLength(1);
    expect(hitsIn(lowerCaseText, 'R&D', { windowCharacters: 4, ignoreCase: true }).hits).toHaveLength(2);
  });

  test('a regex with no match yields no hits rather than an error', () => {
    expect(hitsIn(SLIDE_EXTRACTION, 'governance of the moon').hits).toEqual([]);
  });

  test('a pattern that can match the empty string still terminates', () => {
    // A global regex matching the empty string never advances lastIndex on its own.
    const { hits } = hitsIn('abc', 'x*', { maximumHitsPerDocument: 2 });
    expect(hits.length).toBeLessThanOrEqual(2);
  });

  test('an unusable expression is rejected by the compiler, not silently unmatched', () => {
    expect(() => compileContextPattern('R&D(', false)).toThrow();
  });
});

describe('the caps', () => {
  test('--per-file stops one document from filling the result, and says that it did', () => {
    const slideNumbers = [1, 2, 3, 4, 5, 6, 7, 8];
    const repeated = slideNumbers.map((slideNumber) => `=== Slide ${slideNumber} ===\nR&D on this slide\n`).join('');
    const capped = hitsIn(repeated, 'R&D', { maximumHitsPerDocument: 3, windowCharacters: 10 });
    expect(capped.hits).toHaveLength(3);
    expect(capped.cappedByPerDocumentLimit).toBe(true);

    const uncapped = hitsIn(repeated, 'R&D', { maximumHitsPerDocument: 50, windowCharacters: 10 });
    expect(uncapped.hits).toHaveLength(8);
    expect(uncapped.cappedByPerDocumentLimit).toBe(false);
  });

  test('hitCount is a floor: an anchor whose window collapses to whitespace is dropped, flags clear', () => {
    const withAnEmptySlide = '=== Slide 1 ===\nalpha\n=== Slide 2 ===\n \n=== Slide 3 ===\nbeta\n';
    const swept = hitsIn(withAnEmptySlide, '\\s', { maximumHitsPerDocument: 50, windowCharacters: 1 });
    expect(swept.hits.map((hit) => hit.anchor), 'slide 2 matched and was dropped').not.toContain('slide 2');
    expect(swept.cappedByPerDocumentLimit, 'and no cap says so').toBe(false);
  });

  test('a document whose repeats collapse into one snippet is not reported as capped', () => {
    const repeatedOnOneSlide = '=== Slide 1 ===\nR&D R&D R&D R&D\n';
    const capped = hitsIn(repeatedOnOneSlide, 'R&D', { maximumHitsPerDocument: 1, windowCharacters: 120 });
    expect(capped.hits).toHaveLength(1);
    expect(capped.cappedByPerDocumentLimit).toBe(false);

    const raised = hitsIn(repeatedOnOneSlide, 'R&D', { maximumHitsPerDocument: 5, windowCharacters: 120 });
    expect(raised.hits).toHaveLength(1);
  });

  test('--max-hits stops the whole sweep, and says that it did', async () => {
    const extractedRoot = await mkdtemp(join(tmpdir(), 'vkb-context-corpus-'));
    try {
      for (const documentName of ['Finance/a.pptx', 'Finance/b.pptx', 'Operations/c.pptx']) {
        await Bun.write(join(extractedRoot, documentName, 'text.txt'), '=== Slide 1 ===\nR&D here\n=== Slide 2 ===\nR&D there\n');
      }
      const options = optionsWith({ maximumHits: 3, windowCharacters: 10 });
      const capped = await searchExtractedCorpus(extractedRoot, compileContextPattern('R&D', false), options);
      expect(capped.hits).toHaveLength(3);
      expect(capped.stoppedAtMaximumHits).toBe(true);

      const whole = await searchExtractedCorpus(extractedRoot, compileContextPattern('R&D', false), optionsWith({ windowCharacters: 10 }));
      expect(whole.hits).toHaveLength(6);
      expect(whole.stoppedAtMaximumHits).toBe(false);
      expect(whole.documentsWithHits).toBe(3);
      expect(whole.extractionsScanned).toBe(3);
      expect(whole.hits.map((hit) => hit.documentPath)).toContain('Finance/a.pptx');
      expect(whole.hits.map((hit) => hit.category)).toContain('operations');
    } finally {
      await rm(extractedRoot, { recursive: true, force: true });
    }
  });

  test('a sweep that fills --max-hits with the last hit in the corpus is not called truncated', async () => {
    const extractedRoot = await mkdtemp(join(tmpdir(), 'vkb-context-exhaustive-'));
    try {
      await Bun.write(join(extractedRoot, 'Finance/a.pptx', 'text.txt'), '=== Slide 1 ===\nR&D here\n');
      await Bun.write(join(extractedRoot, 'Finance/b.pptx', 'text.txt'), '=== Slide 1 ===\nR&D there\n');
      await Bun.write(join(extractedRoot, 'Operations/c.pptx', 'text.txt'), '=== Slide 1 ===\nNothing of interest\n');
      const exhaustive = await searchExtractedCorpus(extractedRoot, compileContextPattern('R&D', false), optionsWith({ maximumHits: 2, windowCharacters: 10 }));
      expect(exhaustive.hits).toHaveLength(2);
      expect(exhaustive.stoppedAtMaximumHits).toBe(false);
      expect(exhaustive.extractionsScanned).toBe(3);
      expect(exhaustive.documentsWithHits).toBe(2);

      const truncated = await searchExtractedCorpus(extractedRoot, compileContextPattern('R&D', false), optionsWith({ maximumHits: 1, windowCharacters: 10 }));
      expect(truncated.hits).toHaveLength(1);
      expect(truncated.stoppedAtMaximumHits).toBe(true);
    } finally {
      await rm(extractedRoot, { recursive: true, force: true });
    }
  });

  test('a corpus with no extraction directory is empty rather than an exception', async () => {
    const result = await searchExtractedCorpus(join(tmpdir(), 'vkb-context-does-not-exist'), compileContextPattern('R&D', false), optionsWith());
    expect(result).toMatchObject({ hits: [], extractionsScanned: 0, documentsWithHits: 0 });
  });
});

describe('the scope', () => {
  /** `Finance/Plans` and `Finance/Plans archive` share a prefix, which a `startsWith` scope would merge. */
  async function createScopedCorpus(): Promise<string> {
    const extractedRoot = await mkdtemp(join(tmpdir(), 'vkb-context-scope-'));
    for (const documentName of [
      'Finance/Plans/deck.pptx',
      'Finance/Plans/memo.docx',
      'Finance/Plans archive/old deck.pptx',
      'Operations/handbook.pptx',
    ]) {
      await Bun.write(join(extractedRoot, documentName, 'text.txt'), '=== Slide 1 ===\nR&D here\n');
    }
    return extractedRoot;
  }

  test('a path scope sweeps one document, and counts only what it swept', async () => {
    const extractedRoot = await createScopedCorpus();
    try {
      const scoped = await searchExtractedCorpus(
        extractedRoot,
        compileContextPattern('R&D', false),
        optionsWith({ documentPathPrefix: 'Finance/Plans/deck.pptx', windowCharacters: 10 }),
      );
      expect(scoped.hits.map((hit) => hit.documentPath)).toEqual(['Finance/Plans/deck.pptx']);
      expect(scoped.documentsInScope).toBe(1);
      expect(scoped.extractionsScanned).toBe(1);
    } finally {
      await rm(extractedRoot, { recursive: true, force: true });
    }
  });

  test('a folder scope stops at a path segment, so a same-prefix sibling stays out', async () => {
    const extractedRoot = await createScopedCorpus();
    try {
      const scoped = await searchExtractedCorpus(
        extractedRoot,
        compileContextPattern('R&D', false),
        optionsWith({ documentPathPrefix: 'Finance/Plans', windowCharacters: 10 }),
      );
      expect(scoped.hits.map((hit) => hit.documentPath).sort()).toEqual(['Finance/Plans/deck.pptx', 'Finance/Plans/memo.docx']);
      expect(scoped.documentsInScope).toBe(2);
      const withTrailingSlash = await searchExtractedCorpus(
        extractedRoot,
        compileContextPattern('R&D', false),
        optionsWith({ documentPathPrefix: 'Finance/Plans/', windowCharacters: 10 }),
      );
      expect(withTrailingSlash.documentsInScope).toBe(2);
    } finally {
      await rm(extractedRoot, { recursive: true, force: true });
    }
  });

  test('a category scope narrows to one top-level folder, case-insensitively as search spells it', async () => {
    const extractedRoot = await createScopedCorpus();
    try {
      for (const spelling of ['operations', 'Operations']) {
        const scoped = await searchExtractedCorpus(
          extractedRoot,
          compileContextPattern('R&D', false),
          optionsWith({ category: spelling, windowCharacters: 10 }),
        );
        expect(scoped.hits.map((hit) => hit.documentPath)).toEqual(['Operations/handbook.pptx']);
        expect(scoped.documentsInScope).toBe(1);
      }
    } finally {
      await rm(extractedRoot, { recursive: true, force: true });
    }
  });

  test('an excluded document is left out of the sweep and out of its counts', async () => {
    const extractedRoot = await createScopedCorpus();
    try {
      const swept = await searchExtractedCorpus(
        extractedRoot,
        compileContextPattern('R&D', false),
        optionsWith({ excludedDocumentPaths: new Set(['Finance/Plans/memo.docx']), windowCharacters: 10 }),
      );
      expect(swept.hits.map((hit) => hit.documentPath).sort()).toEqual([
        'Finance/Plans archive/old deck.pptx',
        'Finance/Plans/deck.pptx',
        'Operations/handbook.pptx',
      ]);
      expect(swept.documentsInScope).toBe(3);
    } finally {
      await rm(extractedRoot, { recursive: true, force: true });
    }
  });

  test('the archived predecessor is no scope\'s document, and cannot be named as one', async () => {
    const extractedRoot = await mkdtemp(join(tmpdir(), 'vkb-context-archives-'));
    try {
      await Bun.write(join(extractedRoot, 'Finance/deck.pptx', 'text.txt'), '=== Slide 1 ===\nR&D here now\n');
      await Bun.write(join(extractedRoot, 'Finance/deck.pptx', 'previous.v2.txt'), '=== Slide 1 ===\nR&D as it was\n');

      const sweep = (documentPathPrefix?: string) =>
        searchExtractedCorpus(
          extractedRoot,
          compileContextPattern('R&D', false),
          optionsWith({ windowCharacters: 10, ...(documentPathPrefix === undefined ? {} : { documentPathPrefix }) }),
        );

      const corpusWide = await sweep();
      expect(corpusWide.hits.map((hit) => hit.documentPath)).toEqual(['Finance/deck.pptx']);
      expect(corpusWide.hits[0]?.snippet, 'the hit is the current text, not the predecessor').toContain('here now');
      expect(corpusWide.documentsInScope, 'the archive is not a document').toBe(1);

      const folderScoped = await sweep('Finance');
      expect(folderScoped.documentsInScope).toBe(1);

      const archiveScoped = await sweep('Finance/deck.pptx/previous.v2');
      expect(archiveScoped.hits).toEqual([]);
      expect(archiveScoped.documentsInScope).toBe(0);

      const documentScoped = await sweep('Finance/deck.pptx');
      expect(documentScoped.hits.map((hit) => hit.documentPath)).toEqual(['Finance/deck.pptx']);
      expect(documentScoped.hits[0]?.snippet).toContain('here now');
    } finally {
      await rm(extractedRoot, { recursive: true, force: true });
    }
  });

  test('the scope size survives a --max-hits truncation, so it is not a second name for extractionsScanned', async () => {
    const extractedRoot = await createScopedCorpus();
    try {
      const truncated = await searchExtractedCorpus(
        extractedRoot,
        compileContextPattern('R&D', false),
        optionsWith({ documentPathPrefix: 'Finance', maximumHits: 1, windowCharacters: 10 }),
      );
      expect(truncated.stoppedAtMaximumHits).toBe(true);
      // Two: the sweep reads one document past the last it could emit from before the ceiling fires.
      expect(truncated.extractionsScanned, 'the sweep stopped part-way').toBe(2);
      expect(truncated.documentsInScope, 'the scope is still three documents wide').toBe(3);
    } finally {
      await rm(extractedRoot, { recursive: true, force: true });
    }
  });

  test('a scope matching nothing is reported as an empty scope, not as an empty result', async () => {
    const extractedRoot = await createScopedCorpus();
    try {
      const scoped = await searchExtractedCorpus(
        extractedRoot,
        compileContextPattern('R&D', false),
        optionsWith({ documentPathPrefix: 'Finance/Plans/deck.ppt', windowCharacters: 10 }),
      );
      expect(scoped.hits).toEqual([]);
      expect(scoped.documentsInScope).toBe(0);
    } finally {
      await rm(extractedRoot, { recursive: true, force: true });
    }
  });
});

describe('the CLI', () => {
  async function createExtractionOnlyCorpus(): Promise<string> {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-context-cli-'));
    await Bun.write(
      join(workingDirectory, '.vkb', 'config.json'),
      JSON.stringify({
        corpus_name: 'Scratch', content_language: 'en', docs_dir: '01 - Sources', kb_dir: KB_DIRECTORY, project_id: 'vkb-context-test' 
      }),
    );
    await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/Quarterly deck.pptx', 'text.txt'), SLIDE_EXTRACTION);
    await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Operations/Budget.xlsx', 'text.txt'), SHEET_EXTRACTION);
    return workingDirectory;
  }

  async function runVkb(workingDirectory: string, ...args: string[]) {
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

  test('--json puts one JSON document on stdout and nothing else', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const { standardOutput, exitCode } = await runVkb(workingDirectory, 'context', 'R&D', '--json', '--window', '10');
      expect(exitCode).toBe(0);
      const result = JSON.parse(standardOutput);
      expect(result).toMatchObject({
        schemaVersion:            1,
        pattern:                  'R&D',
        ignoreCase:               false,
        window:                   10,
        maxHits:                  CONTEXT_SEARCH_DEFAULTS.maximumHits,
        perFile:                  CONTEXT_SEARCH_DEFAULTS.maximumHitsPerDocument,
        hitCount:                 4,
        extractionsScanned:       2,
        documentsWithHits:        2,
        stoppedAtMaxHits:         false,
        documentsCappedByPerFile: [],
      });
      expect(result.hits.map((hit: { anchor: string | null }) => hit.anchor)).toEqual(['slide 1', 'slide 12', 'sheet Orders', 'sheet Totals']);
      for (const hit of result.hits) {
        expect(Object.keys(hit).sort()).toEqual(
          [
            'anchor',
            'category',
            'crossesAnchorBoundary',
            'documentPath',
            'followedByMoreText',
            'matchedText',
            'precededByMoreText',
            'snippet',
          ].sort(),
        );
      }
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--json survives an emoji astride the window boundary', async () => {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-context-astral-'));
    try {
      await Bun.write(
        join(workingDirectory, '.vkb', 'config.json'),
        JSON.stringify({
          corpus_name: 'Scratch', content_language: 'en', docs_dir: '01 - Sources', kb_dir: KB_DIRECTORY, project_id: 'vkb-context-test' 
        }),
      );
      await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', 'Finance/Emoji deck.pptx', 'text.txt'), '=== Slide 1 ===\nThe 🚀R&D🌍 line\n');
      const { standardOutput, exitCode } = await runVkb(workingDirectory, 'context', 'R&D', '--json', '--window', '1');
      expect(exitCode).toBe(0);
      expect(standardOutput).not.toMatch(/\\ud[89ab][0-9a-f]{2}/i);
      const result = JSON.parse(standardOutput);
      expect(result.hitCount).toBe(1);
      for (const hit of result.hits) {
        expect(hit.snippet.isWellFormed()).toBe(true);
        expect(hit.matchedText.isWellFormed()).toBe(true);
      }
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('the human listing cites the anchor rather than a line number', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const { standardOutput, exitCode } = await runVkb(workingDirectory, 'context', 'spend moved', '--window', '10');
      expect(exitCode).toBe(0);
      expect(standardOutput).toContain('■ Finance/Quarterly deck.pptx, slide 12  [finance]');
      expect(standardOutput).toContain('1 hit(s) in 1 document(s), 2 scanned.');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('-i is read as the case-insensitivity flag, not as part of the pattern', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const { standardOutput } = await runVkb(workingDirectory, 'context', 'r&d', '-i', '--json');
      const result = JSON.parse(standardOutput);
      expect(result.pattern).toBe('r&d');
      expect(result.ignoreCase).toBe(true);
      expect(result.hitCount).toBeGreaterThan(0);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a pattern with no matches exits 0 and points at `vkb search`', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const { standardOutput, exitCode } = await runVkb(workingDirectory, 'context', 'governance of the moon');
      expect(exitCode).toBe(0);
      expect(standardOutput).toContain('No occurrences of /governance of the moon/ in 2 extracted text(s).');
      expect(standardOutput).toContain('vkb search');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('an unusable regex and a non-numeric cap both stop with a message', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const badPattern = await runVkb(workingDirectory, 'context', 'R&D(');
      expect(badPattern.exitCode).toBe(1);
      expect(badPattern.standardError).toContain('Not a usable regular expression');
      expect(badPattern.standardOutput).toBe('');

      const badWindow = await runVkb(workingDirectory, 'context', 'R&D', '--window', 'abc');
      expect(badWindow.exitCode).toBe(1);
      expect(badWindow.standardError).toContain('--window needs a whole number');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--path scopes the sweep and says so in the counts, in both output forms', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const asJson = await runVkb(workingDirectory, 'context', 'R&D', '--path', 'Finance/Quarterly deck.pptx', '--json', '--window', '10');
      expect(asJson.exitCode).toBe(0);
      const result = JSON.parse(asJson.standardOutput);
      expect(result).toMatchObject({
        scopePath: 'Finance/Quarterly deck.pptx', scopeCategory: null, documentsInScope: 1, extractionsScanned: 1 
      });
      expect(result.hits.every((hit: { documentPath: string }) => hit.documentPath === 'Finance/Quarterly deck.pptx')).toBe(true);

      const human = await runVkb(workingDirectory, 'context', 'R&D', '--path', 'Finance/Quarterly deck.pptx', '--window', '10');
      expect(human.exitCode).toBe(0);
      expect(human.standardOutput).toContain('1 scanned under Finance/Quarterly deck.pptx.');

      const unscoped = JSON.parse((await runVkb(workingDirectory, 'context', 'R&D', '--json', '--window', '10')).standardOutput);
      expect(unscoped).toMatchObject({
        scopePath: null, scopeCategory: null, documentsInScope: 2, extractionsScanned: 2 
      });
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('the reported scope is the corpus\'s spelling, not the caller\'s', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const asJson = JSON.parse(
        (await runVkb(workingDirectory, 'context', 'R&D', '--path', 'finance/QUARTERLY deck.pptx', '--json', '--window', '10')).standardOutput,
      );
      expect(asJson.scopePath, 'what was typed is echoed back unchanged').toBe('finance/QUARTERLY deck.pptx');
      expect(asJson.resolvedScopePath, 'and the corpus\'s own spelling sits beside it').toBe('Finance/Quarterly deck.pptx');
      expect(asJson.hits.every((hit: { documentPath: string }) => hit.documentPath === asJson.resolvedScopePath)).toBe(true);

      const human = await runVkb(workingDirectory, 'context', 'R&D', '--path', 'finance/QUARTERLY deck.pptx', '--window', '10');
      expect(human.standardOutput).toContain('1 scanned under Finance/Quarterly deck.pptx.');

      const folderScoped = JSON.parse((await runVkb(workingDirectory, 'context', 'R&D', '--path', 'finance', '--json', '--window', '10')).standardOutput);
      expect(folderScoped.resolvedScopePath).toBe('Finance');

      const unscoped = JSON.parse((await runVkb(workingDirectory, 'context', 'R&D', '--json', '--window', '10')).standardOutput);
      expect(unscoped.resolvedScopePath).toBeNull();
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--category scopes the sweep the way `search --category` does', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const result = JSON.parse((await runVkb(workingDirectory, 'context', 'R&D', '--category', 'operations', '--json', '--window', '10')).standardOutput);
      expect(result).toMatchObject({ scopeCategory: 'operations', documentsInScope: 1 });
      expect(result.hits.every((hit: { category: string }) => hit.category === 'operations')).toBe(true);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a scope matching no document exits non-zero rather than reporting no occurrences', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const mistypedPath = await runVkb(workingDirectory, 'context', 'R&D', '--path', 'Finance/Quarterly deck.ppt');
      expect(mistypedPath.exitCode).toBe(1);
      expect(mistypedPath.standardError).toContain('No document matches');
      expect(mistypedPath.standardOutput).not.toContain('No occurrences');

      const mistypedCategory = await runVkb(workingDirectory, 'context', 'R&D', '--category', 'finanace', '--json');
      expect(mistypedCategory.exitCode).toBe(1);
      expect(mistypedCategory.standardOutput).toBe('');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('an unscoped sweep of an empty extraction tree still answers, in both output forms', async () => {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-context-empty-'));
    try {
      await Bun.write(
        join(workingDirectory, '.vkb', 'config.json'),
        JSON.stringify({
          corpus_name: 'Scratch', content_language: 'en', docs_dir: '01 - Sources', kb_dir: KB_DIRECTORY, project_id: 'vkb-context-test' 
        }),
      );
      await Bun.write(join(workingDirectory, KB_DIRECTORY, '_extracted', '.keep'), '');

      const human = await runVkb(workingDirectory, 'context', 'R&D');
      expect(human.exitCode).toBe(0);
      expect(human.standardOutput).toContain('No occurrences of /R&D/ in 0 extracted text(s).');
      expect(human.standardError).not.toContain('No document matches');

      const asJson = await runVkb(workingDirectory, 'context', 'R&D', '--json');
      expect(asJson.exitCode).toBe(0);
      expect(JSON.parse(asJson.standardOutput)).toMatchObject({ hitCount: 0, documentsInScope: 0, scopePath: null });
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--path folds case the way --category always has', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const lowercased = JSON.parse(
        (await runVkb(workingDirectory, 'context', 'R&D', '--path', 'finance/quarterly deck.pptx', '--json', '--window', '10')).standardOutput,
      );
      expect(lowercased.documentsInScope).toBe(1);
      expect(lowercased.hits.every((hit: { documentPath: string }) => hit.documentPath === 'Finance/Quarterly deck.pptx')).toBe(true);

      const uppercasedCategory = JSON.parse(
        (await runVkb(workingDirectory, 'context', 'R&D', '--category', 'OPERATIONS', '--json', '--window', '10')).standardOutput,
      );
      expect(uppercasedCategory.documentsInScope).toBe(1);
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  /** Written through `descriptionFileContents` so the fixture is what the store would have written. */
  async function createDescribedDeckCorpus(): Promise<string> {
    const workingDirectory = await createExtractionOnlyCorpus();
    const extractionFolder = join(workingDirectory, KB_DIRECTORY, '_extracted', DESCRIBED_DECK);
    await Bun.write(join(extractionFolder, 'text.txt'), DESCRIBED_DECK_EXTRACTION);
    await Bun.write(join(extractionFolder, 'meta.json'), JSON.stringify(DESCRIBED_DECK_SIDECAR));
    await Bun.write(join(extractionFolder, 'pictures', `${PICTURE_KEY}.json`), descriptionFileContents(PICTURE_DESCRIPTION));
    return workingDirectory;
  }

  test('--anchor slices the JOIN: the slide\'s text with the blocks spliced under it', async () => {
    const workingDirectory = await createDescribedDeckCorpus();
    try {
      const { standardOutput, exitCode } = await runVkb(workingDirectory, 'context', '--anchor', 'slide 2', DESCRIBED_DECK);
      expect(exitCode).toBe(0);
      expect(standardOutput).toContain('Governance model for the delivery teams.');
      expect(standardOutput).toContain('[[vkb:comment · Alex Example · 2026-05-04]]\nvan welke teams?\n[[/vkb:comment]]');
      expect(standardOutput).toContain(`[[vkb:picture ${PICTURE_LABEL} · chart · 1 of 1 on this slide · from crop · unverified]]`);
      expect(standardOutput).toContain('Three bars of revenue by region, the middle one shortest.');
      expect(standardOutput).not.toContain('[[vkb:full-text');
      expect(standardOutput).not.toContain('Treasury programme overview');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('--extracted-only --anchor is the verifier\'s slice: the comment stays, the description goes', async () => {
    const workingDirectory = await createDescribedDeckCorpus();
    try {
      const { standardOutput, exitCode } = await runVkb(workingDirectory, 'context', '--anchor', 'slide 2', DESCRIBED_DECK, '--extracted-only', '--json');
      expect(exitCode).toBe(0);
      const result = JSON.parse(standardOutput);
      expect(result).toMatchObject({
        schemaVersion: 1, documentPath: DESCRIBED_DECK, anchor: 'slide 2', found: true,
      });
      expect(result.text).toContain('van welke teams?');
      expect(result.text).not.toContain('vkb:picture');
      expect(result.text).not.toContain('Three bars of revenue');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a document with nothing to splice prints exactly what it printed before the join existed', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const { standardOutput, exitCode } = await runVkb(workingDirectory, 'context', '--anchor', 'slide 12', 'Finance/Quarterly deck.pptx');
      expect(exitCode).toBe(0);
      expect(standardOutput).toBe(
        '■ Finance/Quarterly deck.pptx, slide 12  [finance]\nThe R&D spend moved to the treasury programme in March.\n',
      );
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('an anchor the document does not have names the ones it does', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const { standardError, exitCode } = await runVkb(workingDirectory, 'context', '--anchor', 'slide 9', 'Finance/Quarterly deck.pptx');
      expect(exitCode).toBe(1);
      expect(standardError).toContain('has no anchor "slide 9"');
      expect(standardError).toContain('slide 1, slide 2, slide 12');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a scope option alongside --anchor is refused rather than ignored', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const result = await runVkb(workingDirectory, 'context', '--anchor', 'slide 12', 'Finance/Quarterly deck.pptx', '--path', 'Operations');
      expect(result.exitCode).toBe(1);
      expect(result.standardError).toContain('--anchor already names one document');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });

  test('a --path reaching outside the working copy is refused', async () => {
    const workingDirectory = await createExtractionOnlyCorpus();
    try {
      const result = await runVkb(workingDirectory, 'context', 'R&D', '--path', '../../etc');
      expect(result.exitCode).toBe(1);
      expect(result.standardError).toContain('Not a path inside the working copy');
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  });
});
