/**
 * The join. `joinFullText` and `fullTextOfFolder` resolve no working directory and run in-process;
 * the writer does, so it runs in a spawned probe because `lib/platform/Paths.ts` freezes the working
 * directory at module load. Keep the pure half free of working-directory resolution.
 */
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir }              from 'os';
import { join }                from 'path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';

import { runScratchCorpusProbe }  from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }      from '../../tooling/dev/LibraryModule';
import type { ExtractionSidecar } from './ExtractionMeta';
import {
  FENCE_LINE_PATTERN,
  LINK_BLOCK_LIMIT_BYTES,
  anchorTextOfJoin,
  fullTextOfFolder,
  fullTextRenderCounter,
  joinFullText,
  unitTextOfExtraction,
}                                                from './FullText';
import { descriptionFileContents } from './PictureStore';
import type { PictureDescription } from './PictureStore';

function bodyLinesOf(joinedText: string): string {
  return joinedText.split('\n').filter((line) => !FENCE_LINE_PATTERN.test(line)).join('\n');
}

const CHART_KEY = `${'a'.repeat(63)}1`;
const ORNAMENT_KEY = `${'b'.repeat(63)}2`;
const UNDESCRIBED_KEY = `${'c'.repeat(63)}3`;
const LOGO_KEY = `${'d'.repeat(63)}4`;

const CHART_LABEL = CHART_KEY.slice(0, 12);
const ORNAMENT_LABEL = ORNAMENT_KEY.slice(0, 12);
const UNDESCRIBED_LABEL = UNDESCRIBED_KEY.slice(0, 12);
const LOGO_LABEL = LOGO_KEY.slice(0, 12);

interface FixtureRecord {
  sha256:     string;
  kind?:      'raster' | 'vector';
  coverage:   number | null;
  placement:  string | null;
  paragraph?: number | null;
  furniture?: boolean;
}

function record(key: string, overrides: Partial<FixtureRecord> = {}): FixtureRecord {
  return {
    sha256: key, kind: 'raster', coverage: 0.3, placement: 'a', furniture: false, ...overrides,
  };
}

function description(key: string, overrides: Partial<PictureDescription> = {}): PictureDescription {
  return {
    schemaVersion: 1,
    key,
    kind:          'chart',
    description:   'Three bars of revenue by region, the middle one shortest.',
    text:          'Revenue North South Total',
    describedFrom: 'crop',
    describedAt:   '2026-09-11T10:00:00.000Z',
    verified:      null,
    ...overrides,
  };
}

function deckSidecar(unitRecords: FixtureRecord[][], extra: Partial<ExtractionSidecar> = {}): ExtractionSidecar {
  return {
    schemaVersion:    1,
    extractorVersion: 13,
    extension:        '.pptx',
    anchors:          { unit: 'slide', count: unitRecords.length, sheetNames: [] },
    units:            unitRecords.map((records, slideIndex) => ({
      anchor:         `slide ${slideIndex + 1}`,
      textCharacters: 20,
      charts:         0,
      pictures:       records.length,
      diagrams:       0,
      tables:         0,
      flags:          [],
      pictureRecords: records,
    })),
    ...extra,
  } as ExtractionSidecar;
}

const DECK_TEXT = '=== Slide 1 ===\nRevenue overview.\n=== Slide 2 ===\nNext steps.\n';

const NO_DESCRIPTIONS = new Map<string, PictureDescription>();

describe('the header', () => {
  test('states the three digests, and drops pictures= for the verifier\'s view', () => {
    const descriptions = new Map([[CHART_KEY, description(CHART_KEY)]]);
    const sidecar = deckSidecar([[record(CHART_KEY)], []]);
    const writer = joinFullText(DECK_TEXT, sidecar, descriptions, { sidecarBytes: '{"units":[]}' });
    const verifier = joinFullText(DECK_TEXT, sidecar, descriptions, { sidecarBytes: '{"units":[]}', withoutDescriptions: true });

    const writerHeader = writer.text.split('\n')[0]!;
    expect(writerHeader).toMatch(/^\[\[vkb:full-text text=[0-9a-f]{64} meta=[0-9a-f]{64} pictures=[0-9a-f]{64}\]\]$/);
    expect(verifier.text.split('\n')[0]).toMatch(/^\[\[vkb:full-text text=[0-9a-f]{64} meta=[0-9a-f]{64}\]\]$/);
    expect(verifier.text.split('\n')[0]).toBe(writerHeader.replace(/ pictures=[0-9a-f]{64}/, ''));
  });

  test('a new description moves pictures= and nothing else', () => {
    const sidecar = deckSidecar([[record(CHART_KEY)], []]);
    const before = joinFullText(DECK_TEXT, sidecar, NO_DESCRIPTIONS, { sidecarBytes: '{}' }).text.split('\n')[0]!;
    const after = joinFullText(DECK_TEXT, sidecar, new Map([[CHART_KEY, description(CHART_KEY)]]), { sidecarBytes: '{}' }).text.split('\n')[0]!;
    expect(after).not.toBe(before);
    expect(after.split(' ').slice(0, 3)).toEqual(before.split(' ').slice(0, 3));
  });
});

describe('the text', () => {
  test('every unit is carried exactly as text.txt has it', () => {
    const joined = joinFullText(DECK_TEXT, null, NO_DESCRIPTIONS);
    expect(joined.documentText).toBe(DECK_TEXT);
    expect(joined.text).toBe(`${joined.text.split('\n')[0]}\n${DECK_TEXT}`);
  });

  test('a PDF keeps its form feeds, and a block goes BEFORE the one that closes its page', () => {
    const pdfText = 'Page one text.\fPage two text.\f';
    const sidecar = {
      schemaVersion:    1,
      extractorVersion: 13,
      extension:        '.pdf',
      anchors:          { unit: 'page', count: 2, sheetNames: [] },
      units:            [
        {
          anchor:         'page 1',
          textCharacters: 14,
          charts:         0,
          pictures:       1,
          diagrams:       0,
          tables:         0,
          flags:          [],
          pictureRecords: [record(CHART_KEY)],
        },
        {
          anchor: 'page 2', textCharacters: 14, charts: 0, pictures: 0, diagrams: 0, tables: 0, flags: [], pictureRecords: [],
        },
      ],
    } as unknown as ExtractionSidecar;
    const joined = joinFullText(pdfText, sidecar, new Map([[CHART_KEY, description(CHART_KEY)]]));
    expect(joined.text.split('\f').length).toBe(3);
    const beforeFirstFeed = joined.text.split('\f')[0]!;
    expect(beforeFirstFeed).toContain('Page one text.');
    expect(beforeFirstFeed).toContain(`[[vkb:picture ${CHART_LABEL}`);
    expect(joined.blocks[0]!.anchor).toBe('page 1');
  });

  test('an unpaginated document is one unit and its blocks are anchored on nothing', () => {
    const sidecar = {
      schemaVersion:    1,
      extractorVersion: 13,
      extension:        '.docx',
      anchors:          { unit: null, count: 0, sheetNames: [] },
      units:            [{
        anchor:         null,
        textCharacters: 30,
        charts:         0,
        pictures:       1,
        diagrams:       0,
        tables:         0,
        flags:          [],
        pictureRecords: [record(CHART_KEY, { paragraph: null })],
      }],
    } as unknown as ExtractionSidecar;
    const joined = joinFullText('Alpha line.\nBeta line.\n', sidecar, new Map([[CHART_KEY, description(CHART_KEY)]]));
    expect(joined.blocks.map((block) => block.anchor)).toEqual(['']);
    expect(joined.text).toContain('on this document');
  });
});

describe('the picture blocks', () => {
  const sidecar = deckSidecar([[record(CHART_KEY), record(UNDESCRIBED_KEY, { kind: 'vector' }), record(ORNAMENT_KEY, { furniture: true })], []]);

  test('a described picture is fenced with its label, kind, place, source and verdict', () => {
    const joined = joinFullText(DECK_TEXT, sidecar, new Map([[CHART_KEY, description(CHART_KEY)]]));
    expect(joined.text).toContain(
      `[[vkb:picture ${CHART_LABEL} · chart · 1 of 3 on this slide · from crop · unverified]]\n`
      + 'Three bars of revenue by region, the middle one shortest.\n'
      + 'Revenue North South Total\n'
      + '[[/vkb:picture]]',
    );
  });

  test('the verdict word is the verification record, and only the fence line moves with it', () => {
    const verdicts = ([null, true, false] as const).map((sound) => {
      const verified = sound === null ? null : { sound, unresolved: [], verifiedAt: '2026-09-11T11:00:00.000Z' };
      return joinFullText(DECK_TEXT, sidecar, new Map([[CHART_KEY, description(CHART_KEY, { verified })]])).text;
    });
    expect(verdicts[0]).toContain('· from crop · unverified]]');
    expect(verdicts[1]).toContain('· from crop · verified]]');
    expect(verdicts[2]).toContain('· from crop · unsound]]');
    expect(verdicts.map(bodyLinesOf)).toEqual([bodyLinesOf(verdicts[0]!), bodyLinesOf(verdicts[0]!), bodyLinesOf(verdicts[0]!)]);
  });

  test('an unsound description is spliced and is not indexed', () => {
    const unsound = description(CHART_KEY, { verified: { sound: false, unresolved: ['the middle bar'], verifiedAt: 'x' } });
    const joined = joinFullText(DECK_TEXT, sidecar, new Map([[CHART_KEY, unsound]]));
    expect(joined.text).toContain('Three bars of revenue by region');
    expect(joined.blocks.some((block) => block.image === CHART_LABEL)).toBe(false);
  });

  test('the three marker forms: furniture, not yet described, and a describer calling it a logo', () => {
    const joined = joinFullText(DECK_TEXT, sidecar, new Map([[LOGO_KEY, description(LOGO_KEY, { kind: 'logo' })]]));
    expect(joined.text).toContain(`[[vkb:picture ${ORNAMENT_LABEL} · recurring ornament, not described]]`);
    expect(joined.text).toContain(`[[vkb:picture ${UNDESCRIBED_LABEL} · vector · 2 of 3 on this slide · not yet described]]`);
    expect(joined.text).not.toContain(LOGO_LABEL);

    const withLogoPlaced = joinFullText(
      DECK_TEXT,
      deckSidecar([[record(LOGO_KEY)], []]),
      new Map([[LOGO_KEY, description(LOGO_KEY, { kind: 'decoration' })]]),
    );
    expect(withLogoPlaced.text).toContain(`[[vkb:picture ${LOGO_LABEL} · recurring ornament, not described]]`);
    expect(withLogoPlaced.blocks).toEqual([]);
  });

  test('only a described, sound picture becomes a chunk, and it carries the label', () => {
    const joined = joinFullText(DECK_TEXT, sidecar, new Map([[CHART_KEY, description(CHART_KEY)]]));
    expect(joined.blocks).toEqual([{
      anchor:  'slide 1',
      text:    'Three bars of revenue by region, the middle one shortest.\nRevenue North South Total',
      image:   CHART_LABEL,
      indexed: true,
    }]);
  });

  test('withoutDescriptions omits every picture block, markers included', () => {
    const joined = joinFullText(DECK_TEXT, sidecar, new Map([[CHART_KEY, description(CHART_KEY)]]), { withoutDescriptions: true });
    expect(joined.text).not.toContain('vkb:picture');
    expect(joined.text).not.toContain('Three bars of revenue');
    expect(joined.blocks).toEqual([]);
  });

  test('a .docx picture is spliced after the paragraph its record names, and appended past the end', () => {
    const text = 'First paragraph.\nSecond paragraph.\nThird paragraph.\n';
    const docxSidecar = {
      schemaVersion:    1,
      extractorVersion: 13,
      extension:        '.docx',
      anchors:          { unit: null, count: 0, sheetNames: [] },
      units:            [{
        anchor:         null,
        textCharacters: 50,
        charts:         0,
        pictures:       2,
        diagrams:       0,
        tables:         0,
        flags:          [],
        pictureRecords: [record(CHART_KEY, { paragraph: 1 }), record(UNDESCRIBED_KEY, { paragraph: 40 })],
      }],
    } as unknown as ExtractionSidecar;
    const joined = joinFullText(text, docxSidecar, new Map([[CHART_KEY, description(CHART_KEY)]]));
    const lines = joined.text.split('\n');
    const chartLine = lines.findIndex((line) => line.startsWith(`[[vkb:picture ${CHART_LABEL}`));
    expect(lines[chartLine - 2]).toBe('Second paragraph.');
    expect(lines.indexOf('Third paragraph.')).toBeGreaterThan(chartLine);
    const undescribedLine = lines.findIndex((line) => line.startsWith(`[[vkb:picture ${UNDESCRIBED_LABEL}`));
    expect(undescribedLine).toBeGreaterThan(lines.indexOf('Third paragraph.'));
  });
});

describe('the sidecar blocks', () => {
  test('a comment carries its author, date, anchored passage and replies', () => {
    const sidecar = deckSidecar([[], []], {
      comments: [{
        anchor:       'slide 2',
        author:       'Alex Example',
        date:         '2026-05-04T09:00:00Z',
        text:         'van welke teams?',
        anchoredText: 'the three delivery teams',
        replies:      [{ author: 'Example Agency', date: '2026-05-05', text: 'Platform, Data and Web.' }],
      }],
    } as Partial<ExtractionSidecar>);
    const joined = joinFullText(DECK_TEXT, sidecar, NO_DESCRIPTIONS);
    expect(joined.text).toContain(
      '[[vkb:comment · Alex Example · 2026-05-04T09:00:00Z · on "the three delivery teams"]]\n'
      + 'van welke teams?\n'
      + '  Example Agency · 2026-05-05: Platform, Data and Web.\n'
      + '[[/vkb:comment]]',
    );
    expect(joined.blocks[0]).toEqual({
      anchor:  'slide 2',
      text:    'van welke teams?\n  Example Agency · 2026-05-05: Platform, Data and Web.',
      indexed: true,
    });
  });

  test('a deck chart is its plotted numbers, categories first', () => {
    const sidecar = deckSidecar([[], []], {
      charts: [{
        anchor:    'slide 1',
        index:     1,
        chartType: 'COLUMN_STACKED',
        title:     'Revenue by region',
        plotCount: 1,
        truncated: false,
        plots:     [{
          chartType:     'COLUMN_STACKED',
          categoryCount: 3,
          categories:    ['North', 'South', null],
          seriesCount:   1,
          series:        [{ name: '2026', pointCount: 3, values: [10, null, 30] }],
        }],
      }],
    } as Partial<ExtractionSidecar>);
    const joined = joinFullText(DECK_TEXT, sidecar, NO_DESCRIPTIONS);
    // Categories go on the fence, never the body: the body is the block's BM25 chunk.
    expect(joined.text).toContain(
      '[[vkb:chart 1 of 1 · COLUMN_STACKED · "Revenue by region" · categories first]]\n'
      + 'North | South | \n'
      + '2026: 10 |  | 30\n'
      + '[[/vkb:chart]]',
    );
  });

  test('a series nobody named is its values alone, not the word "series"', () => {
    const sidecar = deckSidecar([[], []], {
      charts: [{
        anchor:    'slide 1',
        index:     1,
        chartType: 'PIE',
        title:     null,
        plotCount: 1,
        truncated: false,
        plots:     [{
          chartType: 'PIE', categoryCount: 0, categories: [], seriesCount: 1, series: [{ name: null, pointCount: 2, values: [10, 30] }],
        }],
      }],
    } as unknown as Partial<ExtractionSidecar>);
    const joined = joinFullText(DECK_TEXT, sidecar, NO_DESCRIPTIONS);
    expect(joined.text).toContain('[[vkb:chart 1 of 1 · PIE]]\n10 | 30\n[[/vkb:chart]]');
    expect(joined.text).not.toContain('categories');
    expect(joined.blocks[0]!.text).toBe('10 | 30');
  });

  test('a workbook chart is its referenced ranges and their roles', () => {
    const sidecar = deckSidecar([[], []], {
      spreadsheet: {
        charts: [{
          anchor:         'slide 1',
          index:          1,
          title:          'Risk heatmap',
          referenceCount: 1,
          truncated:      false,
          references:     [{ ref: 'Plotdata!$I$3:$I$32', sheet: 'Plotdata', role: 'values' }],
        }],
      },
    } as unknown as Partial<ExtractionSidecar>);
    const joined = joinFullText(DECK_TEXT, sidecar, NO_DESCRIPTIONS);
    expect(joined.text).toContain('[[vkb:chart 1 · "Risk heatmap"]]\nvalues: Plotdata!$I$3:$I$32 (Plotdata)\n[[/vkb:chart]]');
  });

  test('a reference with no role is the range alone, not "unknown role"', () => {
    const sidecar = deckSidecar([[], []], {
      spreadsheet: {
        charts: [{
          anchor:         'slide 1',
          index:          1,
          title:          null,
          referenceCount: 1,
          truncated:      false,
          references:     [{ ref: 'Plotdata!$A$1:$A$9', sheet: null, role: null }],
        }],
      },
    } as unknown as Partial<ExtractionSidecar>);
    const joined = joinFullText(DECK_TEXT, sidecar, NO_DESCRIPTIONS);
    expect(joined.text).toContain('[[vkb:chart 1]]\nPlotdata!$A$1:$A$9\n[[/vkb:chart]]');
    expect(joined.blocks[0]!.text).not.toContain('role');
  });

  test('a tracked deletion is the one place the removed words exist, and it goes in the first unit', () => {
    const deletion = { text: 'the old wording', author: 'Alex Example', date: '2026-05-04' };
    const sidecar = deckSidecar([[], []], { trackedChanges: { insertions: [], deletions: [deletion], authors: [deletion.author] }, } as Partial<ExtractionSidecar>);
    const joined = joinFullText(DECK_TEXT, sidecar, NO_DESCRIPTIONS);
    expect(joined.text).toContain('[[vkb:deleted · Alex Example · 2026-05-04]]\nthe old wording\n[[/vkb:deleted]]');
    expect(joined.blocks[0]!.anchor).toBe('slide 1');
  });

  test('the outline and the headers and footers are written once, at the top', () => {
    const sidecar = deckSidecar([[], []], {
      outline: { items: [{ title: 'Introduction', page: 1, level: 0 }, { title: 'Scope', page: 3, level: 1 }], omitted: 0 },
      headers: ['Example Agency', 'Example Agency'],
      footers: ['Confidential'],
    } as Partial<ExtractionSidecar>);
    const joined = joinFullText(DECK_TEXT, sidecar, NO_DESCRIPTIONS);
    const lines = joined.text.split('\n');
    expect(lines[1]).toBe('[[vkb:outline]]');
    expect(lines[2]).toBe('Introduction — 1');
    expect(lines[3]).toBe('  Scope — 3');
    expect(joined.text).toContain('[[vkb:header]]\nExample Agency\n[[/vkb:header]]');
    expect(joined.text).toContain('[[vkb:footer]]\nConfidential\n[[/vkb:footer]]');
    expect(lines.indexOf('=== Slide 1 ===')).toBeGreaterThan(lines.indexOf('[[/vkb:footer]]'));
    // Under the first unit's anchor: a chunk with no anchor is a hit nobody can open.
    expect(joined.blocks.map((block) => block.anchor)).toEqual(['slide 1', 'slide 1', 'slide 1']);
  });

  test('links are capped per document and the rest become one notice', () => {
    const longTargets = Array.from({ length: 400 }, (_entry, targetIndex) => ({
      anchor: 'slide 1',
      text:   `Link number ${targetIndex} with a reasonably long anchor text on it`,
      url:    `https://example.invalid/a-fairly-long-path/number-${targetIndex}`,
    }));
    const sidecar = deckSidecar([[], []], {
      links: {
        targets: longTargets, omitted: 0, intraDocumentJumps: 0, unreadable: 0 
      } 
    } as Partial<ExtractionSidecar>);
    const joined = joinFullText(DECK_TEXT, sidecar, NO_DESCRIPTIONS);
    const linkBlock = joined.text.slice(joined.text.indexOf('[[vkb:links]]'), joined.text.indexOf('[[/vkb:links]]'));
    expect(Buffer.byteLength(linkBlock, 'utf8')).toBeLessThanOrEqual(LINK_BLOCK_LIMIT_BYTES + 64);
    expect(joined.text).toMatch(/\[\[vkb:links · \d+ omitted\]\]/);
    expect(joined.blocks.filter((block) => block.text.includes('example.invalid')).length).toBe(1);
  });

  test('a link with no anchor text is its URL alone, not "(no text)"', () => {
    const sidecar = deckSidecar([[], []], {
      links: {
        targets:            [{ anchor: 'slide 1', text: '', url: 'https://example.invalid/beleid' }],
        omitted:            0,
        intraDocumentJumps: 0,
        unreadable:         0,
      },
    } as unknown as Partial<ExtractionSidecar>);
    const joined = joinFullText(DECK_TEXT, sidecar, NO_DESCRIPTIONS);
    expect(joined.text).toContain('[[vkb:links]]\nhttps://example.invalid/beleid\n[[/vkb:links]]');
    expect(joined.blocks[0]!.text).not.toContain('no text');
  });
});

describe('one anchor\'s slice of the join', () => {
  const sidecar = deckSidecar([[], [record(CHART_KEY)]], {
    comments: [{
      anchor: 'slide 2', author: 'Alex Example', date: '2026-05-04', text: 'van welke teams?', replies: [],
    }],
    headers: ['Example Agency'],
    footers: ['Confidential'],
  } as Partial<ExtractionSidecar>);
  const descriptions = new Map([[CHART_KEY, description(CHART_KEY)]]);

  test('the units tile the joined text, each starting at its own marker line', () => {
    const joined = joinFullText(DECK_TEXT, sidecar, descriptions);
    expect(joined.units.map((unit) => unit.anchor)).toEqual(['slide 1', 'slide 2']);
    expect(joined.units.map((unit) => joined.text.slice(unit.startOffset, unit.endOffset)).join('')).toBe(
      joined.text.slice(joined.units[0]!.startOffset),
    );
    expect(joined.text.slice(joined.units[1]!.startOffset, joined.units[1]!.startOffset + joined.units[1]!.markerLength)).toBe('=== Slide 2 ===');
  });

  test('a slice is the unit\'s text and the blocks spliced under it, and never the header line', () => {
    const slice = anchorTextOfJoin(joinFullText(DECK_TEXT, sidecar, descriptions), 'slide 2');
    expect(slice?.anchor).toBe('slide 2');
    expect(slice?.text).toContain('Next steps.');
    expect(slice?.text).toContain('[[vkb:comment · Alex Example · 2026-05-04]]\nvan welke teams?\n[[/vkb:comment]]');
    expect(slice?.text).toContain(`[[vkb:picture ${CHART_LABEL} · chart · 1 of 1 on this slide · from crop · unverified]]`);
    expect(slice?.text).toContain('Three bars of revenue by region, the middle one shortest.');
    expect(slice?.text).not.toContain('Revenue overview.');
    expect(slice?.text).not.toContain('[[vkb:full-text');
    expect(slice?.text).not.toContain('Example Agency');
    expect(slice?.text).not.toContain('Confidential');
  });

  test('the verifier\'s view keeps the comment and drops the picture', () => {
    const slice = anchorTextOfJoin(joinFullText(DECK_TEXT, sidecar, descriptions, { withoutDescriptions: true }), 'slide 2');
    expect(slice?.text).toContain('Next steps.');
    expect(slice?.text).toContain('van welke teams?');
    expect(slice?.text).not.toContain('vkb:picture');
    expect(slice?.text).not.toContain('Three bars of revenue');
  });

  test('a document with no blocks slices exactly what text.txt has under the anchor', () => {
    const joined = joinFullText(DECK_TEXT, null, NO_DESCRIPTIONS);
    expect(anchorTextOfJoin(joined, 'slide 1')?.text).toBe('Revenue overview.');
    expect(anchorTextOfJoin(joined, 'slide 2')?.text).toBe('Next steps.');
  });

  test('a PDF page is sliced without the form feed that closes it', () => {
    const joined = joinFullText('Page one text.\fPage two text.\f', null, NO_DESCRIPTIONS);
    expect(anchorTextOfJoin(joined, 'page 1')?.text).toBe('Page one text.');
    expect(anchorTextOfJoin(joined, 'page 2')?.text).toBe('Page two text.');
  });

  test('the anchor is matched case-insensitively and reported in its canonical spelling', () => {
    expect(anchorTextOfJoin(joinFullText(DECK_TEXT, null, NO_DESCRIPTIONS), '  SLIDE 1 ')?.anchor).toBe('slide 1');
  });

  test('an anchor the document does not have has no slice, the unpaginated document included', () => {
    const deck = joinFullText(DECK_TEXT, null, NO_DESCRIPTIONS);
    expect(anchorTextOfJoin(deck, 'slide 9')).toBeNull();
    expect(anchorTextOfJoin(deck, 'page 1')).toBeNull();
    const unpaginated = joinFullText('Alpha line.\nBeta line.\n', null, NO_DESCRIPTIONS);
    expect(unpaginated.units.map((unit) => unit.anchor)).toEqual([null]);
    expect(anchorTextOfJoin(unpaginated, 'page 1')).toBeNull();
  });
});

describe('the join with its fence lines stripped', () => {
  test('a fence line changes nothing and a description changes everything', () => {
    const sidecar = deckSidecar([[record(CHART_KEY)], []]);
    const unverified = joinFullText(DECK_TEXT, sidecar, new Map([[CHART_KEY, description(CHART_KEY)]])).text;
    const verified = joinFullText(DECK_TEXT, sidecar, new Map([[CHART_KEY, description(CHART_KEY, { verified: { sound: true, unresolved: [], verifiedAt: 'x' }, })]])).text;
    const furnitureFlipped = joinFullText(DECK_TEXT, deckSidecar([[record(CHART_KEY, { furniture: true })], []]), new Map([[CHART_KEY, description(CHART_KEY)]])).text;
    const rewritten = joinFullText(DECK_TEXT, sidecar, new Map([[CHART_KEY, description(CHART_KEY, { description: 'Four bars, not three.' })]])).text;

    expect(bodyLinesOf(verified)).toBe(bodyLinesOf(unverified));
    expect(bodyLinesOf(furnitureFlipped)).toBe(bodyLinesOf(unverified));
    expect(bodyLinesOf(rewritten)).not.toBe(bodyLinesOf(unverified));
    // The fences were really there — a strip that removed nothing would pass every comparison above.
    expect(unverified).toContain('[[vkb:picture');
    expect(bodyLinesOf(unverified)).not.toContain('[[vkb:');
  });
});

describe('reading a folder', () => {
  let folder = '';

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'vkb-full-text-'));
    await Bun.write(join(folder, 'text.txt'), DECK_TEXT);
    await Bun.write(join(folder, 'meta.json'), JSON.stringify(deckSidecar([[record(CHART_KEY)], []])));
    await Bun.write(join(folder, 'pictures', `${CHART_KEY}.json`), descriptionFileContents(description(CHART_KEY)));
  });

  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  test('a folder with no text.txt has no join at all', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'vkb-full-text-empty-'));
    try {
      expect(await fullTextOfFolder(empty)).toBeNull();
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test('the stored file is returned when its header matches, and ignored when it does not', async () => {
    const computed = (await fullTextOfFolder(folder))!;
    expect(computed).toContain(`[[vkb:picture ${CHART_LABEL}`);

    const storedMarker = `${computed.split('\n')[0]}\nSTORED COPY`;
    await Bun.write(join(folder, 'full.txt'), storedMarker);
    expect(await fullTextOfFolder(folder)).toBe(storedMarker);

    await Bun.write(join(folder, 'full.txt'), '[[vkb:full-text text=0 meta=0 pictures=0]]\nSTALE COPY');
    expect(await fullTextOfFolder(folder)).toBe(computed);
    expect(await Bun.file(join(folder, 'full.txt')).text()).toContain('STALE COPY');
  });

  test('the verifier\'s view is never read off disk, so a fresh description cannot stale it', async () => {
    const verifier = (await fullTextOfFolder(folder, { withoutDescriptions: true }))!;
    expect(verifier).not.toContain('vkb:picture');
    expect(verifier).toContain('=== Slide 1 ===');
    await Bun.write(join(folder, 'pictures', `${UNDESCRIBED_KEY}.json`), descriptionFileContents(description(UNDESCRIBED_KEY)));
    expect(await fullTextOfFolder(folder, { withoutDescriptions: true })).toBe(verifier);
  });

  test('a current stored file is answered without rendering the join at all', async () => {
    // Only the render counter can show that a settled folder is not re-rendered.
    const computed = (await fullTextOfFolder(folder))!;
    await Bun.write(join(folder, 'full.txt'), computed);

    const before = fullTextRenderCounter.renders;
    expect(await fullTextOfFolder(folder)).toBe(computed);
    expect(fullTextRenderCounter.renders, 'a current join is read, never rendered').toBe(before);

    await Bun.write(join(folder, 'full.txt'), '[[vkb:full-text text=0 meta=0 pictures=0]]\nSTALE COPY');
    expect(await fullTextOfFolder(folder)).toBe(computed);
    expect(fullTextRenderCounter.renders).toBe(before + 1);
  });

  test('a description a newer vkb wrote is a marker of its own, not "not yet described"', async () => {
    const newerFolder = mkdtempSync(join(tmpdir(), 'vkb-full-text-newer-'));
    try {
      await Bun.write(join(newerFolder, 'text.txt'), DECK_TEXT);
      await Bun.write(join(newerFolder, 'meta.json'), JSON.stringify(deckSidecar([[record(CHART_KEY)], []])));
      await Bun.write(
        join(newerFolder, 'pictures', `${CHART_KEY}.json`),
        `${JSON.stringify({ ...description(CHART_KEY), schemaVersion: 99 }, null, 1)}\n`,
      );
      const joined = (await fullTextOfFolder(newerFolder))!;
      expect(joined).toContain(`[[vkb:picture ${CHART_LABEL} · described by a newer vkb, schema version 99]]`);
      expect(joined).not.toContain('not yet described');
      expect(joined).not.toContain('Three bars of revenue');
    } finally {
      rmSync(newerFolder, { recursive: true, force: true });
    }
  });
});

describe('unitTextOfExtraction', () => {
  const PDF_TEXT = 'Cover page.\fThe second page.\fThe third page.';

  test('a PDF page is its own text, with the form feed that closes it left off', () => {
    expect(unitTextOfExtraction(PDF_TEXT, 'page 2')).toBe('The second page.');
    expect(unitTextOfExtraction(PDF_TEXT, 'page 2')).not.toContain('\f');
    expect(unitTextOfExtraction(PDF_TEXT, 'page 3')).toBe('The third page.');
  });

  test('a slide is its text without the marker line, and an anchor the document lacks is null', () => {
    expect(unitTextOfExtraction(DECK_TEXT, 'slide 1')).toBe('\nRevenue overview.\n');
    expect(unitTextOfExtraction(DECK_TEXT, 'slide 9')).toBeNull();
    expect(unitTextOfExtraction(DECK_TEXT, null)).toBeNull();
  });
});

// The writer resolves a working directory, so it runs in a spawned probe.

const DOCUMENT = 'Finance/Quarterly.pptx';

const WRITER_CORPUS = {
  [`kb/_extracted/${DOCUMENT}/text.txt`]:  DECK_TEXT,
  [`kb/_extracted/${DOCUMENT}/meta.json`]: JSON.stringify(deckSidecar([[{
    sha256: CHART_KEY, kind: 'raster', coverage: 0.3, placement: 'a', furniture: false,
  }], []])),
  [`kb/_extracted/${DOCUMENT}/pictures/${CHART_KEY}.json`]:    descriptionFileContents(description(CHART_KEY)),
  // A key the sidecar no longer states: what the prune is for.
  [`kb/_extracted/${DOCUMENT}/pictures/${ORNAMENT_KEY}.json`]: descriptionFileContents(description(ORNAMENT_KEY)),
  [`kb/_extracted/${DOCUMENT}/pictures/${ORNAMENT_KEY}.png`]:  'not really a png',
};

interface WriterReport {
  firstWrite:            { written: boolean; pruned: string[] };
  secondWrite:           { written: boolean; pruned: string[] };
  storedHoldsTheChart:   boolean;
  survivingPictureFiles: string[];
  sweepCount:            number;
}

const WRITER_PROBE = [
  'import { readdir } from \'fs/promises\';',
  'import { join } from \'path\';',
  `import { writeFullText, writeFullTextForEveryDocument } from ${JSON.stringify(libraryModulePath('content/extraction/FullText.ts'))};`,
  `import { extractionFolderFor } from ${JSON.stringify(libraryModulePath('platform/ExtractionLayout.ts'))};`,
  `const documentPath = ${JSON.stringify(DOCUMENT)};`,
  'const folder = extractionFolderFor(documentPath);',
  'const firstWrite = await writeFullText(documentPath);',
  'const stored = await Bun.file(join(folder, "full.txt")).text();',
  'const secondWrite = await writeFullText(documentPath);',
  'const survivingPictureFiles = (await readdir(join(folder, "pictures"))).sort();',
  'const sweep = await writeFullTextForEveryDocument();',
  'console.log(JSON.stringify({',
  '  firstWrite: { written: firstWrite.written, pruned: firstWrite.pruned.map((path) => path.split("/").at(-1)) },',
  '  secondWrite: { written: secondWrite.written, pruned: secondWrite.pruned },',
  '  storedHoldsTheChart: stored.includes("[[vkb:picture "),',
  '  survivingPictureFiles,',
  '  sweepCount: sweep.length,',
  '}));',
].join('\n');

describe('writeFullText', () => {
  let report: WriterReport;

  test('writes the join once and prunes what the sidecar no longer names', async () => {
    report = await runScratchCorpusProbe<WriterReport>({ files: WRITER_CORPUS }, WRITER_PROBE);
    expect(report.firstWrite.written).toBe(true);
    expect(report.storedHoldsTheChart).toBe(true);
    expect(report.firstWrite.pruned).toEqual([`${ORNAMENT_KEY}.json`, `${ORNAMENT_KEY}.png`]);
    expect(report.survivingPictureFiles).toEqual([`${CHART_KEY}.json`]);
  });

  test('a second write over an unchanged folder writes nothing', () => {
    expect(report.secondWrite).toEqual({ written: false, pruned: [] });
  });

  test('the sweep covers every extraction folder', () => {
    expect(report.sweepCount).toBe(1);
  });
});

/**
 * A sidecar stating no `pictureRecords` at all (pre-v13, or a PDF extracted without PyMuPDF): an
 * omitted key is unknown, so the prune must delete nothing — a description cannot be regenerated.
 */
const SILENT_SIDECAR_DOCUMENT = 'Finance/Legacy.pdf';

const SILENT_SIDECAR_CORPUS = {
  [`kb/_extracted/${SILENT_SIDECAR_DOCUMENT}/text.txt`]:  DECK_TEXT,
  [`kb/_extracted/${SILENT_SIDECAR_DOCUMENT}/meta.json`]: JSON.stringify({
    schemaVersion:    1,
    extractorVersion: 12,
    extension:        '.pdf',
    anchors:          { unit: 'slide', count: 2, sheetNames: [] },
    units:            [
      {
        anchor: 'slide 1', textCharacters: 20, charts: 0, pictures: 2, diagrams: 0, tables: 0, flags: [],
      },
      {
        anchor: 'slide 2', textCharacters: 20, charts: 0, pictures: 0, diagrams: 0, tables: 0, flags: [],
      },
    ],
  }),
  [`kb/_extracted/${SILENT_SIDECAR_DOCUMENT}/pictures/${CHART_KEY}.json`]: descriptionFileContents(description(CHART_KEY)),
  [`kb/_extracted/${SILENT_SIDECAR_DOCUMENT}/pictures/${CHART_KEY}.png`]:  'not really a png',
};

const SILENT_SIDECAR_PROBE = [
  'import { readdir } from \'fs/promises\';',
  'import { join } from \'path\';',
  `import { writeFullText } from ${JSON.stringify(libraryModulePath('content/extraction/FullText.ts'))};`,
  `import { extractionFolderFor } from ${JSON.stringify(libraryModulePath('platform/ExtractionLayout.ts'))};`,
  `const documentPath = ${JSON.stringify(SILENT_SIDECAR_DOCUMENT)};`,
  'const written = await writeFullText(documentPath);',
  'const survivingPictureFiles = (await readdir(join(extractionFolderFor(documentPath), "pictures"))).sort();',
  'console.log(JSON.stringify({ pruned: written.pruned, survivingPictureFiles }));',
].join('\n');

describe('the prune, on a sidecar that states no picture records at all', () => {
  test('deletes nothing: an omitted pictureRecords array is unknown, never none', async () => {
    const report = await runScratchCorpusProbe<{ pruned: string[]; survivingPictureFiles: string[] }>(
      { files: SILENT_SIDECAR_CORPUS },
      SILENT_SIDECAR_PROBE,
    );
    expect(report.pruned).toEqual([]);
    expect(report.survivingPictureFiles).toEqual([`${CHART_KEY}.json`, `${CHART_KEY}.png`]);
  });
});
