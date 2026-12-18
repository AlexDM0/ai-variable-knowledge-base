/**
 * The extraction sidecar, from both ends: `py/extract.py` writes the structural half and
 * `lib/content/extraction/ExtractionMeta.ts` owns the rest, and nothing compiles the two together.
 * So the extractor version and folder basenames (separate literals in both languages), the anchor
 * universe (the sidecar must never claim an anchor `Anchors.ts` denies) and deck reading order are
 * pinned here. Python-dependent blocks skip without a venv.
 */
import { createHash }             from 'crypto';
import { readFileSync }           from 'fs';
import { mkdtemp, rm }            from 'fs/promises';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import {
  changedTextPathsInOutput,
  extractedPathsInOutput,
  extractionOutputForDisplay,
  readExtractionOutputReportingProgress,
  type ExtractionProgress,
} from '../../pipeline/ExtractPass';
import {
  EXTRACTION_SIDECAR_BASENAME,
  EXTRACTION_TEXT_BASENAME,
  PREVIOUS_EXTRACTION_PATTERN,
  previousExtractionBasenameFor,
} from '../../platform/ExtractionLayout';
import { findExecutable }                                         from '../../platform/Platform';
import { TOOL_ROOT }                                              from '../../platform/ToolRoot';
import { commandModulePath, libraryModulePath }                   from '../../tooling/dev/LibraryModule';
import { pythonVenvIsAvailable, TEST_VENV_PYTHON as VENV_PYTHON } from '../../tooling/dev/TestPythonVenv';
import { anchorUniverseOfExtraction }                             from './Anchors';
import {
  EXTRACTOR_VERSION,
  SIDECAR_SCHEMA_VERSION,
  detectLanguageOfExtraction,
  extractionCoverageGaps,
  layoutRiskAnchorsOf,
  readPictureRecord,
  type ExtractionSidecar,
  type PictureRecord,
} from './ExtractionMeta';

const EXTRACT_SCRIPT = join(TOOL_ROOT, 'py', 'extract.py');
const SYNC_SCRIPT    = join(TOOL_ROOT, 'py', 'sync.py');

// Basenames from `lib/platform/ExtractionLayout.ts`, so the Python copies are held against the tool's own.
const textPathIn    = (extractionFolder: string) => join(extractionFolder, EXTRACTION_TEXT_BASENAME);
const sidecarPathIn = (extractionFolder: string) => join(extractionFolder, EXTRACTION_SIDECAR_BASENAME);

const PYTHON_IS_AVAILABLE = pythonVenvIsAvailable('ExtractionMeta.spec.ts', 'skipped the Python half');
const PDFINFO_IS_AVAILABLE = findExecutable('pdfinfo', []) !== null;
if (PYTHON_IS_AVAILABLE && !PDFINFO_IS_AVAILABLE) {
  console.warn('[ExtractionMeta.spec.ts] skipped the tagged-PDF tables: pdfinfo not found — install poppler to run them.');
}

describe('what the two Python scripts spell and TypeScript spells again', () => {
  const extractSource = readFileSync(EXTRACT_SCRIPT, 'utf8');

  test('py/extract.py and lib/content/extraction/ExtractionMeta.ts agree on it', () => {
    const declared = extractSource.match(/^EXTRACTOR_VERSION = (\d+)$/m)?.[1];
    expect(declared, 'py/extract.py must declare EXTRACTOR_VERSION as a bare integer literal').toBeDefined();
    expect(
      Number(declared),
      'EXTRACTOR_VERSION drifted. `vkb status` compares the TypeScript constant against what each sidecar records, ' +
        'so a stale copy makes a corpus report every extraction as current while they predate the machinery.',
    ).toBe(EXTRACTOR_VERSION);
  });

  test('py/extract.py and lib/content/extraction/ExtractionMeta.ts agree on the sidecar schema version', () => {
    const declared = extractSource.match(/^SIDECAR_SCHEMA_VERSION = (\d+)$/m)?.[1];
    expect(declared, 'py/extract.py must declare SIDECAR_SCHEMA_VERSION as a bare integer literal').toBeDefined();
    expect(
      Number(declared),
      'SIDECAR_SCHEMA_VERSION drifted. `vkb extract fill` (lib/content/extraction/ImageReading.ts) writes sidecars too, ' +
        'so a stale copy has the two writers stamp one shape with two schema versions.',
    ).toBe(SIDECAR_SCHEMA_VERSION);
  });

  test('both Python scripts spell the extraction folder\'s basenames the way the layout module does', () => {
    // Neither script can import `lib/platform/ExtractionLayout.ts`; a drift makes every extraction unfindable.
    for (const [script, source] of [
      [EXTRACT_SCRIPT, extractSource],
      [SYNC_SCRIPT,    readFileSync(SYNC_SCRIPT, 'utf8')],
    ] as const) {
      expect(source, script).toContain(`EXTRACTION_TEXT_BASENAME = "${EXTRACTION_TEXT_BASENAME}"`);
      expect(source, script).toContain(`SIDECAR_BASENAME = "${EXTRACTION_SIDECAR_BASENAME}"`);
    }
  });

  test('py/sync.py names the archived predecessor the way lib/content/extraction/Diff.ts looks for it', () => {
    // Only TypeScript reads this name back, so a drift makes `vkb diff` find no predecessor, silently.
    const syncSource = readFileSync(SYNC_SCRIPT, 'utf8');
    const declaredPrefix = syncSource.match(/^PREVIOUS_EXTRACTION_PREFIX = "([^"]*)"$/m)?.[1];
    const declaredSuffix = syncSource.match(/^PREVIOUS_EXTRACTION_SUFFIX = "([^"]*)"$/m)?.[1];
    expect(declaredPrefix, 'py/sync.py must declare PREVIOUS_EXTRACTION_PREFIX as a bare string literal').toBeDefined();
    expect(declaredSuffix, 'py/sync.py must declare PREVIOUS_EXTRACTION_SUFFIX as a bare string literal').toBeDefined();
    expect(`${declaredPrefix}7${declaredSuffix}`).toBe(previousExtractionBasenameFor(7));
    expect(previousExtractionBasenameFor(7)).toMatch(PREVIOUS_EXTRACTION_PATTERN);
  });
});

describe('detectLanguageOfExtraction', () => {
  const dutchProse =
    'De stuurgroep heeft besloten dat de migratie in drie fasen wordt uitgevoerd, en dat het budget voor de eerste ' +
    'fase blijft staan op het bedrag dat in maart is goedgekeurd. In dit stuk staat wat er tot nu toe is gedaan, wat ' +
    'er nog open staat en waarover de groep in de volgende vergadering een besluit moet nemen. Het is geschreven ' +
    'voor lezers die het werk niet van dichtbij hebben gevolgd, dus elk hoofdstuk begint met een korte samenvatting ' +
    'van de stand van zaken voordat de cijfers aan bod komen. ';
  const englishProse =
    'The steering group has agreed that the migration will be carried out in three phases, and that the budget for ' +
    'the first phase is held at the level which was approved in March. The report below sets out what has been done ' +
    'so far, what is still open, and what the group is being asked to decide at the next meeting. It is written for ' +
    'readers who have not followed the work in detail, so each section starts with a short summary of the position ' +
    'before it goes into the numbers behind it. ';

  test('names the language of a document that has enough prose to judge', () => {
    expect(detectLanguageOfExtraction(dutchProse.repeat(2)).code).toBe('nl');
    expect(detectLanguageOfExtraction(englishProse.repeat(2)).code).toBe('en');
    expect(detectLanguageOfExtraction(dutchProse.repeat(2)).confident).toBe(true);
  });

  test('says nothing about a document too short to judge, rather than guessing', () => {
    // A prefilled card language for a title slide would be the tool inventing a fact.
    const detected = detectLanguageOfExtraction('=== Slide 1 ===\nBudget\n');
    expect(detected.code).toBeNull();
    expect(detected.confident).toBe(false);
    expect(detected.sampleWords).toBeGreaterThan(0);
  });

  test('says nothing about text with no stopwords at all', () => {
    expect(detectLanguageOfExtraction('SKU-1041 SKU-1042 SKU-1043 '.repeat(60)).code).toBeNull();
  });
});

describe('extractionCoverageGaps', () => {
  test('groups the documents nobody extracts by extension, with a reason each', () => {
    const gaps = extractionCoverageGaps([
      'Finance/Legacy memo.doc',
      'Finance/Deck.pptx',
      'Ops/Old plan.doc',
      'Ops/Notes.txt',
      'Ops/Logo.png',
      'Ops/Macro deck.pptm',
    ]);
    expect(gaps.map((gap) => gap.extension)).toEqual(['.doc', '.txt']);
    expect(gaps[0]?.documentPaths).toEqual(['Finance/Legacy memo.doc', 'Ops/Old plan.doc']);
    expect(gaps[0]?.reason).toContain('.docx');
    expect(gaps.some((gap) => gap.extension === '.png' || gap.extension === '.pptm')).toBe(false);
  });

  test('reports nothing for a corpus every one of whose formats is handled', () => {
    expect(extractionCoverageGaps(['A/Deck.pptx', 'B/Report.pdf', 'C/Book.xlsx', 'D/Mail.msg'])).toEqual([]);
  });
});

describe('layoutRiskAnchorsOf', () => {
  test('keeps only the anchors that hold something the text layer cannot carry', () => {
    const sidecar = {
      schemaVersion:    1,
      extractorVersion: EXTRACTOR_VERSION,
      extension:        '.pptx',
      anchors:          { unit: 'slide' as const, count: 2, sheetNames: [] },
      units:            [
        {
          anchor:             'slide 1',
          textCharacters:     400,
          charts:             0,
          pictures:           0,
          diagrams:           0,
          tables:             0,
          flags:              [],
          pictureCoverage:    0,
          templatePictures:   0,
          layoutRiskPriority: 'none' as const,
        },
        {
          anchor:             'slide 2',
          textCharacters:     4,
          charts:             1,
          pictures:           0,
          diagrams:           0,
          tables:             0,
          flags:              ['chart' as const, 'near-empty-text' as const],
          pictureCoverage:    0,
          templatePictures:   0,
          layoutRiskPriority: 'high' as const,
        },
      ],
      tables: [],
    } satisfies ExtractionSidecar;
    expect(layoutRiskAnchorsOf(sidecar)).toEqual([
      {
        anchor:           'slide 2',
        flags:            ['chart', 'near-empty-text'],
        priority:         'high',
        pictureCoverage:  0,
        templatePictures: 0,
        hidden:           null,
        renderedPage:     null,
      },
    ]);
  });

  test('answers nothing for a document with no sidecar, rather than throwing', () => {
    expect(layoutRiskAnchorsOf(null)).toEqual([]);
  });

  test('orders the anchors by priority, keeping document order inside each', () => {
    const unit = (anchor: string, priority: 'high' | 'medium' | 'low') => ({
      anchor,
      textCharacters:     400,
      charts:             0,
      pictures:           1,
      diagrams:           0,
      tables:             0,
      flags:              ['picture' as const],
      pictureCoverage:    0.01,
      templatePictures:   priority === 'low' ? 1 : 0,
      layoutRiskPriority: priority,
    });
    const sidecar = {
      schemaVersion:    1,
      extractorVersion: EXTRACTOR_VERSION,
      extension:        '.pdf',
      anchors:          { unit: 'page' as const, count: 5, sheetNames: [] },
      units:            [unit('page 1', 'low'), unit('page 2', 'medium'), unit('page 3', 'low'), unit('page 4', 'high'), unit('page 5', 'medium')],
      tables:           [],
    } satisfies ExtractionSidecar;
    expect(layoutRiskAnchorsOf(sidecar).map((entry) => entry.anchor)).toEqual(['page 4', 'page 2', 'page 5', 'page 1', 'page 3']);
  });

  test('reads every flagged anchor of a pre-v5 sidecar as high, which is what it was written under', () => {
    const sidecar = {
      schemaVersion:    1,
      extractorVersion: 4,
      extension:        '.pdf',
      anchors:          { unit: 'page' as const, count: 1, sheetNames: [] },
      // An older extractor never collected these; inventing a rank from what it did record would demote a page on no evidence.
      units:            [{
        anchor: 'page 1', textCharacters: 4000, charts: 0, pictures: 9, diagrams: 0, tables: 0, flags: ['picture' as const] 
      }],
      tables: [],
    } satisfies ExtractionSidecar;
    expect(layoutRiskAnchorsOf(sidecar)).toEqual([
      {
        anchor:           'page 1',
        flags:            ['picture'],
        priority:         'high',
        pictureCoverage:  0,
        templatePictures: 0,
        hidden:           null,
        renderedPage:     null,
      },
    ]);
  });

  test('a deck carries the page to open, and a hidden slide carries the fact that there is none', () => {
    // Slide 2 is hidden, so slide 3 is page 2; the mapping must survive flattening into the queue.
    const unit = (anchor: string, hidden: boolean, renderedPage: number | null) => ({
      anchor,
      textCharacters:     400,
      charts:             1,
      pictures:           0,
      diagrams:           0,
      tables:             0,
      flags:              ['chart' as const],
      pictureCoverage:    0,
      templatePictures:   0,
      layoutRiskPriority: 'high' as const,
      hidden,
      renderedPage,
    });
    const sidecar = {
      schemaVersion:    1,
      extractorVersion: EXTRACTOR_VERSION,
      extension:        '.pptx',
      anchors:          { unit: 'slide' as const, count: 3, sheetNames: [] },
      units:            [unit('slide 1', false, 1), unit('slide 2', true, null), unit('slide 3', false, 2)],
      tables:           [],
    } satisfies ExtractionSidecar;
    expect(layoutRiskAnchorsOf(sidecar).map((entry) => [entry.anchor, entry.hidden, entry.renderedPage])).toEqual([
      ['slide 1', false, 1],
      ['slide 2', true, null],
      ['slide 3', false, 2],
    ]);
  });
});

describe('extractedPathsInOutput', () => {
  test('reads back exactly the documents py/extract.py reported as extracted', () => {
    const output = ['  [ok] Finance/Deck.pptx', '! [error] Finance/Broken.pdf — RuntimeError: pdftotext', '- [unsupported] A/b.png', ''].join('\n');
    expect(extractedPathsInOutput(output)).toEqual(['Finance/Deck.pptx']);
  });

  test('keeps a path with spaces and brackets whole', () => {
    expect(extractedPathsInOutput('  [ok] Migration/Vendor review [conf].pptx')).toEqual(['Migration/Vendor review [conf].pptx']);
  });

  test('reads Windows line endings', () => {
    // A Windows run emits `\r\n`.
    expect(extractedPathsInOutput('  [ok] Finance/Deck.pptx\r\n  [ok] Ops/Notes.docx\r\n')).toEqual(['Finance/Deck.pptx', 'Ops/Notes.docx']);
  });

  test('does not trim a file name that legitimately ends in a space', () => {
    // POSIX allows a trailing space; trimming it names no document.
    expect(extractedPathsInOutput('  [ok] Finance/Trailing space .pptx')).toEqual(['Finance/Trailing space .pptx']);
  });
});

describe('changedTextPathsInOutput', () => {
  const REPORT = [
    '  [ok] Finance/Deck.pptx',
    '  [ok] Ops/Revised.docx',
    '',
    'Done: {\'ok\': 2}',
    '',
    'Text changed: 1',
    '  [text-changed] Ops/Revised.docx',
    '',
  ].join('\n');

  test('reads the documents whose emitted text actually differed', () => {
    expect(changedTextPathsInOutput(REPORT)).toEqual(['Ops/Revised.docx']);
  });

  test('the two reports do not read each other', () => {
    // A separate block: the `[ok]` pattern takes the rest of its line, untrimmed, as the path.
    expect(extractedPathsInOutput(REPORT)).toEqual(['Finance/Deck.pptx', 'Ops/Revised.docx']);
    expect(changedTextPathsInOutput('  [ok] Ops/Revised.docx')).toEqual([]);
  });

  test('reads Windows line endings and keeps an awkward path whole', () => {
    expect(changedTextPathsInOutput('  [text-changed] Migration/Vendor review [conf].docx\r\n')).toEqual([
      'Migration/Vendor review [conf].docx',
    ]);
  });

  test('a run that changed nothing reports nothing', () => {
    expect(changedTextPathsInOutput(['  [ok] Finance/Deck.pptx', '', 'Done: {\'ok\': 1}', ''].join('\n'))).toEqual([]);
  });
});

describe('readExtractionOutputReportingProgress', () => {
  function streamOf(parts: readonly string[]): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(encoder.encode(part));
        controller.close();
      },
    });
  }

  const RUN = [
    '[extracting] 3\n',
    '  [ok] Finance/Deck.pptx\n',
    '! [error] Finance/Broken.pdf — RuntimeError: pdftotext\n',
    '- [unsupported] A/b.png — no extractor\n',
    '\nDone: {\'ok\': 1, \'error\': 1, \'unsupported\': 1}\n',
  ];

  test('hands back the script output verbatim, so every existing reader sees what it always saw', async () => {
    const output = await readExtractionOutputReportingProgress(streamOf(RUN));
    expect(output).toBe(RUN.join(''));
    expect(extractedPathsInOutput(output)).toEqual(['Finance/Deck.pptx']);
  });

  test('reports every finished document, whatever its status, against the count the script stated', async () => {
    // Failures count too, or the progress line stalls on a corpus with failures.
    const progress: ExtractionProgress[] = [];
    await readExtractionOutputReportingProgress(streamOf(RUN), (event) => progress.push(event));
    expect(progress).toEqual([
      {
        status: 'ok', documentDescription: 'Finance/Deck.pptx', completed: 1, total: 3
      },
      {
        status: 'error', documentDescription: 'Finance/Broken.pdf — RuntimeError: pdftotext', completed: 2, total: 3
      },
      {
        status: 'unsupported', documentDescription: 'A/b.png — no extractor', completed: 3, total: 3
      },
    ]);
  });

  test('reports a document the moment its line arrives, not when the process ends', async () => {
    const encoder = new TextEncoder();
    const seenBeforeTheRunEnded: number[] = [];
    let releaseTheRest!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseTheRest = resolve;
    });
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode('[extracting] 2\n  [ok] First.pptx\n'));
        await held;
        controller.enqueue(encoder.encode('  [ok] Second.pptx\n'));
        controller.close();
      },
    });
    const reading = readExtractionOutputReportingProgress(stream, (event) => {
      seenBeforeTheRunEnded.push(event.completed);
      if (event.completed === 1) releaseTheRest();
    });
    await reading;
    expect(seenBeforeTheRunEnded).toEqual([1, 2]);
  });

  test('a document whose name is split across two chunks is reported once, and whole', async () => {
    const encoder = new TextEncoder();
    // Cutting inside the three-byte em dash: a decoder without `{ stream: true }` would emit U+FFFD.
    const line = '  [ok] Beleid/Sessie \u2014 deel 1.docx\n';
    const lineBytes = encoder.encode(line);
    const splitInsideTheEmDash = line.indexOf('\u2014') + 1;
    const progress: ExtractionProgress[] = [];
    const output = await readExtractionOutputReportingProgress(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(lineBytes.slice(0, splitInsideTheEmDash));
          controller.enqueue(lineBytes.slice(splitInsideTheEmDash));
          controller.close();
        },
      }),
      (event) => progress.push(event),
    );
    expect(progress.map((event) => event.documentDescription)).toEqual(['Beleid/Sessie \u2014 deel 1.docx']);
    expect(output).toBe(line);
  });

  test('an unterminated last line still reports its document, and the total stays null until stated', async () => {
    const progress: ExtractionProgress[] = [];
    await readExtractionOutputReportingProgress(streamOf(['  [ok] Only.pptx']), (event) => progress.push(event));
    expect(progress).toEqual([{
      status: 'ok', documentDescription: 'Only.pptx', completed: 1, total: null
    }]);
  });

  test('reads Windows line endings, and keeps the carriage return out of the reported name', async () => {
    const progress: ExtractionProgress[] = [];
    const output = await readExtractionOutputReportingProgress(
      streamOf(['[extracting] 1\r\n  [ok] Finance/Deck.pptx\r\n']),
      (event) => progress.push(event),
    );
    expect(progress).toEqual([{
      status: 'ok', documentDescription: 'Finance/Deck.pptx', completed: 1, total: 1
    }]);
    expect(output).toBe('[extracting] 1\r\n  [ok] Finance/Deck.pptx\r\n');
  });

  test('does not trim a file name that legitimately begins or ends with a space', async () => {
    const progress: ExtractionProgress[] = [];
    await readExtractionOutputReportingProgress(streamOf(['  [ok] Finance/Trailing space .pptx\n']), (event) => progress.push(event));
    expect(progress[0]!.documentDescription).toBe('Finance/Trailing space .pptx');
  });
});

describe('extractionOutputForDisplay', () => {
  test('drops the machine count line and nothing else', () => {
    const output = ['[extracting] 2', '  [ok] Finance/Deck.pptx', '  [ok] Ops/Notes.docx', '', 'Done: {\'ok\': 2}', ''].join('\n');
    expect(extractionOutputForDisplay(output)).toBe(
      ['  [ok] Finance/Deck.pptx', '  [ok] Ops/Notes.docx', '', 'Done: {\'ok\': 2}', ''].join('\n'),
    );
  });

  test('drops it with Windows line endings too', () => {
    expect(extractionOutputForDisplay('[extracting] 1\r\n  [ok] Finance/Deck.pptx\r\n')).toBe('  [ok] Finance/Deck.pptx\r\n');
  });

  test('leaves a document whose name merely looks like the count line alone', () => {
    const output = '  [ok] Reports/[extracting] 12.pptx';
    expect(extractionOutputForDisplay(output)).toBe(output);
  });
});

describe('the two halves of a streamed progress report', () => {
  // Both are silent when lost: without line buffering the output arrives all at exit, and without the count line progress has no denominator.
  test('py/extract.py line-buffers its stdout, so a caller can read it while the run is going', () => {
    expect(readFileSync(EXTRACT_SCRIPT, 'utf8')).toContain('sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)');
  });

  test('py/extract.py states its own count before the first document, and only it can', () => {
    // The script resolves its own target list, so a caller counting the manifest would count a different set.
    expect(readFileSync(EXTRACT_SCRIPT, 'utf8')).toContain('print(f"[extracting] {len(targets)}")');
  });

  test('neither command echoes that count line back to a person', () => {
    for (const command of ['document/DocumentCommand.ts', 'sync/SyncCommand.ts']) {
      expect(readFileSync(commandModulePath(command), 'utf8'), command).toContain('extractionOutputForDisplay');
    }
  });

  test('neither command reads the stream in one buffered gulp any more', () => {
    // Resolves only at process exit, withholding every line.
    for (const command of ['document/DocumentCommand.ts', 'sync/SyncCommand.ts']) {
      const source = readFileSync(commandModulePath(command), 'utf8');
      expect(source, command).toContain('readExtractionOutputReportingProgress(extractProcess.stdout');
      expect(source, command).not.toContain('new Response(extractProcess.stdout).text()');
    }
  });
});

describe('who asks py/extract.py for the changed-text report', () => {
  // `vkb extract` moves no version and stales no card, so it is the run whose effect nothing else records.
  test('`vkb extract` asks for it and `vkb sync` does not', () => {
    expect(readFileSync(commandModulePath('document/DocumentCommand.ts'), 'utf8')).toContain('--report-changed-text');
    expect(readFileSync(commandModulePath('sync/SyncCommand.ts'), 'utf8')).not.toContain('--report-changed-text');
  });

  test('the script defaults to silence, so a caller that does not ask cannot be given it', () => {
    const extractSource = readFileSync(EXTRACT_SCRIPT, 'utf8');
    expect(extractSource).toContain('argument_parser.add_argument("--report-changed-text", action="store_true")');
    expect(extractSource).toContain('if documents_whose_text_changed and arguments.report_changed_text:');
  });
});

// The Python half: what extract.py actually writes for a real deck.

/**
 * Trailing blank pages are the point: an extractor stripping every trailing form feed would lose
 * them while `Anchors.ts`, which strips exactly one, still resolves "page 3".
 */
function threePageMostlyBlankPdf(): string {
  const pageObjectIds = [4, 6, 8];
  const parts = ['%PDF-1.4\n'];
  const addObject = (id: number, body: string) => parts.push(`${id} 0 obj\n${body}\nendobj\n`);
  addObject(1, '<< /Type /Catalog /Pages 2 0 R >>');
  addObject(2, `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count 3 >>`);
  addObject(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (const [index, pageObjectId] of pageObjectIds.entries()) {
    const stream = index === 0 ? 'BT /F1 24 Tf 72 700 Td (The opening page of the report) Tj ET' : '';
    addObject(pageObjectId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageObjectId + 1} 0 R >>`);
    addObject(pageObjectId + 1, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  parts.push('trailer\n<< /Size 10 /Root 1 0 R >>\n%%EOF\n');
  return parts.join('');
}

/** Shapes added bottom-up, so XML order and reading order disagree. */
const FIXTURE_SCRIPT = `
import sys
from pathlib import Path
from pptx import Presentation
from pptx.util import Inches

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
presentation = Presentation()
blank = presentation.slide_layouts[6]

slide = presentation.slides.add_slide(blank)
for text, top, left in (("BOTTOM LEFT", 5, 1), ("TOP RIGHT", 1, 5), ("TOP LEFT", 1, 1)):
    box = slide.shapes.add_textbox(Inches(left), Inches(top), Inches(3), Inches(1))
    box.text_frame.text = text

# One visual row, three boxes, tops a ten-thousandth of an inch apart and straddling the 457200 EMU
# line. A grid-quantised sort splits them across two bands and reads the leftmost box last.
band_slide = presentation.slides.add_slide(blank)
for text, top, left in (("COLUMN A", 457100, 914400), ("COLUMN B", 457200, 1828800), ("COLUMN C", 457150, 2743200)):
    box = band_slide.shapes.add_textbox(left, top, Inches(1), Inches(1))
    box.text_frame.text = text

table_slide = presentation.slides.add_slide(blank)
table = table_slide.shapes.add_table(2, 2, Inches(1), Inches(1), Inches(6), Inches(2)).table
for row, values in enumerate((("Name", "Role"), ("Alex Example", "Chair"))):
    for column, value in enumerate(values):
        table.cell(row, column).text = value

presentation.slides.add_slide(blank)
presentation.save(sys.argv[1])
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py writes a sidecar beside the extraction', () => {
  const buildCorpus = async (): Promise<{ root: string; sidecar: ExtractionSidecar; extraction: string }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-'));
    const documentPath = join(root, 'docs', 'Migration', 'Ordering.pptx');
    await Bun.write(join(root, 'fixture.py'), FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture deck failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Migration/Ordering.pptx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const extractionFolder = join(root, 'kb', '_extracted', 'Migration', 'Ordering.pptx');
    return {
      root,
      sidecar:    JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar,
      extraction: readFileSync(textPathIn(extractionFolder), 'utf8'),
    };
  };

  test('emits a deck\'s shapes in reading order rather than XML order', async () => {
    const { root, extraction } = await buildCorpus();
    try {
      const slideOne = extraction.split('=== Slide 2 ===')[0]!;
      expect(slideOne.indexOf('TOP LEFT')).toBeLessThan(slideOne.indexOf('TOP RIGHT'));
      expect(slideOne.indexOf('TOP RIGHT')).toBeLessThan(slideOne.indexOf('BOTTOM LEFT'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('reads one visual row left to right even when its tops straddle a band boundary', async () => {
    const { root, extraction } = await buildCorpus();
    try {
      // The row's tops differ by a ten-thousandth of an inch across a band line: quantising by band would transpose it.
      const slideTwo = extraction.split('=== Slide 2 ===')[1]!.split('=== Slide 3 ===')[0]!;
      expect(slideTwo.indexOf('COLUMN A')).toBeLessThan(slideTwo.indexOf('COLUMN B'));
      expect(slideTwo.indexOf('COLUMN B')).toBeLessThan(slideTwo.indexOf('COLUMN C'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a PDF\'s blank trailing pages are anchors, and the sidecar counts them as anchors.ts does', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-pdf-'));
    try {
      await Bun.write(join(root, 'docs', 'Reports', 'Blank tail.pdf'), threePageMostlyBlankPdf());
      const extracted = Bun.spawnSync(
        [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Reports/Blank tail.pdf'],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
      const extractionFolder = join(root, 'kb', '_extracted', 'Reports', 'Blank tail.pdf');
      const sidecar = JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar;
      const extraction = readFileSync(textPathIn(extractionFolder), 'utf8');

      expect(sidecar.anchors.count).toBe(anchorUniverseOfExtraction(extraction).highestNumber);
      expect(sidecar.anchors.count).toBe(3);
      const flagsByAnchor = new Map(sidecar.units.map((unit) => [unit.anchor, unit.flags]));
      expect(flagsByAnchor.get('page 2')).toContain('near-empty-text');
      expect(flagsByAnchor.get('page 3')).toContain('near-empty-text');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a worksheet is not flagged as a layout risk — a spreadsheet is never rendered', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-xlsx-'));
    try {
      await Bun.write(
        join(root, 'build.py'),
        [
          'import sys',
          'from pathlib import Path',
          'from openpyxl import Workbook',
          'Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)',
          'workbook = Workbook()',
          'sheet = workbook.active',
          'sheet.title = \'Orders\'',
          'sheet.append([\'Name\', \'Role\'])',
          'sheet.append([\'Alex Example\', \'Chair\'])',
          'workbook.save(sys.argv[1])',
        ].join('\n'),
      );
      const built = Bun.spawnSync([VENV_PYTHON, join(root, 'build.py'), join(root, 'docs', 'Book.xlsx')], { stdout: 'pipe', stderr: 'pipe' });
      if (built.exitCode !== 0) throw new Error(`fixture workbook failed: ${built.stderr.toString()}`);
      const extracted = Bun.spawnSync([VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Book.xlsx'], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
      const sidecar = JSON.parse(readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', 'Book.xlsx')), 'utf8')) as ExtractionSidecar;
      // Kept structurally, but not flagged `table`: a spreadsheet is never rendered.
      expect(sidecar.tables?.[0]?.rows).toEqual([
        ['Name', 'Role'],
        ['Alex Example', 'Chair'],
      ]);
      expect(sidecar.units[0]?.flags).not.toContain('table');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('describes the same anchor universe lib/content/extraction/Anchors.ts reads out of the text', async () => {
    const { root, sidecar, extraction } = await buildCorpus();
    try {
      const universe = anchorUniverseOfExtraction(extraction);
      expect(sidecar.anchors.unit).toBe('slide');
      expect(sidecar.anchors.count).toBe(universe.highestNumber);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('flags the anchors a claim cannot be verified from, and only those', async () => {
    const { root, sidecar } = await buildCorpus();
    try {
      const flagsByAnchor = new Map(sidecar.units.map((unit) => [unit.anchor, unit.flags]));
      expect(flagsByAnchor.get('slide 3')).toContain('table');
      expect(flagsByAnchor.get('slide 4')).toContain('near-empty-text');
      expect(flagsByAnchor.get('slide 4')).not.toContain('table');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('keeps a table\'s rows and cells, not only the pipe-joined line the .txt carries', async () => {
    const { root, sidecar } = await buildCorpus();
    try {
      expect(sidecar.tables).toHaveLength(1);
      const table = sidecar.tables![0]!;
      expect(table.anchor).toBe('slide 3');
      expect(table.rowCount).toBe(2);
      expect(table.columnCount).toBe(2);
      expect(table.truncated).toBe(false);
      expect(table.rows).toEqual([
        ['Name', 'Role'],
        ['Alex Example', 'Chair'],
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('carries no headers/footers keys — absent must stay distinguishable from looked-and-found-none', async () => {
    // Deck footers live in slide masters, which this extractor does not walk, so `[]` would deny unread footers.
    const { root, sidecar } = await buildCorpus();
    try {
      expect(sidecar).not.toHaveProperty('headers');
      expect(sidecar).not.toHaveProperty('footers');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a deck that plots nothing says so, rather than staying silent about charts', async () => {
    // `[]` means "looked, found none"; absent means "does not look", as a .docx sidecar says.
    const { root, sidecar } = await buildCorpus();
    try {
      expect(sidecar.charts).toEqual([]);
      expect(sidecar.chartsOmitted).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('records the extractor version, so a corpus can tell what produced its extractions', async () => {
    const { root, sidecar } = await buildCorpus();
    try {
      expect(sidecar.extractorVersion).toBe(EXTRACTOR_VERSION);
      // No path and no timestamp: a rename moves the sidecar.
      expect(sidecar).not.toHaveProperty('document');
      expect(sidecar).not.toHaveProperty('extractedAt');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// Headers and footers: outside the body, inside the sidecar (extractor v4).

/** Classification only in the footer. */
const DOCX_WITH_FOOTER_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
from docx import Document

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
document = Document()
document.add_paragraph("The body discusses the migration and names no classification at all.")
section = document.sections[0]
section.header.paragraphs[0].text = "Example Newsletter"
section.footer.paragraphs[0].text = "Classification: Internal Use"
document.save(sys.argv[1])
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py records .docx headers and footers in the sidecar', () => {
  const buildDocxCorpus = async (): Promise<{ root: string; sidecar: ExtractionSidecar; extraction: string }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-docx-'));
    const documentPath = join(root, 'docs', 'Ops', 'Memo.docx');
    await Bun.write(join(root, 'fixture.py'), DOCX_WITH_FOOTER_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/Memo.docx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const extractionFolder = join(root, 'kb', '_extracted', 'Ops', 'Memo.docx');
    return {
      root,
      sidecar:    JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar,
      extraction: readFileSync(textPathIn(extractionFolder), 'utf8'),
    };
  };

  test('the footer\'s classification reaches the sidecar and stays out of the body text', async () => {
    const { root, sidecar, extraction } = await buildDocxCorpus();
    try {
      expect(sidecar.footers).toEqual(['Classification: Internal Use']);
      expect(sidecar.headers).toEqual(['Example Newsletter']);
      // Not in the flowing text: a .docx footer has no anchor to live at.
      expect(extraction).not.toContain('Confidentiality');
      expect(extraction).toContain('names no classification');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

});

// Comments, links, headings and floating pictures: what a .docx keeps outside its text (v9).

/**
 * Each of the four plus the negatives. The same image is anchored three times: repeated ornament
 * inside a one-unit document must come back as furniture.
 */
const DOCX_WITH_OUTSIDE_TEXT_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
import docx
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import parse_xml
from docx.shared import Inches

W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
document = docx.Document()

document.add_paragraph("Scope", style="Heading 1")
document.add_paragraph("Bevindingen", style="Heading 2")

# A commented sentence. python-docx 1.2 can author both the comment and its range.
commented = document.add_paragraph("Hoeveel budget gaat buiten het jaarplan om?")
document.add_comment(
    runs=commented.runs,
    text="van welke teams? dit verschilt per team.",
    author="Example Alex",
    initials="AE",
)

# A hyperlink whose anchor text is a bare citation label: the referent is only in the href.
# Placed in a TABLE CELL, which is where most of this corpus's links live and where
# \`document.paragraphs\` could not see them — 706 lost across 16 documents before it was fixed.
table = document.add_table(rows=1, cols=1)
cell_paragraph = table.rows[0].cells[0].paragraphs[0]
relationship_id = document.part.relate_to(
    "https://example.invalid/assessment", RT.HYPERLINK, is_external=True)
cell_paragraph._p.append(parse_xml(
    f'<w:hyperlink {W} {R} r:id="{relationship_id}">'
    f'<w:r><w:t>[1, conclusies assessment]</w:t></w:r></w:hyperlink>'))

# A jump to a bookmark in this same document: counted, never a row that points nowhere.
linked = document.add_paragraph()
linked._p.append(parse_xml(
    f'<w:hyperlink {W} w:anchor="intern"><w:r><w:t>zie hoofdstuk 2</w:t></w:r></w:hyperlink>'))

# A picture placed three times — the avatar case. Written inline; the extractor counts wp:anchor
# separately, so the fixture asserts the inline path keeps working too.
image = Path(sys.argv[2])
for _ in range(3):
    document.add_picture(str(image), width=Inches(0.2))

document.save(sys.argv[1])
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py records what a .docx keeps outside its text', () => {
  const buildOutsideTextCorpus = async (): Promise<{ root: string; sidecar: ExtractionSidecar; extraction: string }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-outside-'));
    const documentPath = join(root, 'docs', 'Ops', 'Reviewed.docx');
    const imagePath = join(root, 'dot.png');
    await Bun.write(imagePath, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ));
    await Bun.write(join(root, 'fixture.py'), DOCX_WITH_OUTSIDE_TEXT_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath, imagePath], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/Reviewed.docx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const extractionFolder = join(root, 'kb', '_extracted', 'Ops', 'Reviewed.docx');
    return {
      root,
      sidecar:    JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar,
      extraction: readFileSync(textPathIn(extractionFolder), 'utf8'),
    };
  };

  test('a comment arrives with the passage it is attached to, and stays out of the text', async () => {
    const { root, sidecar, extraction } = await buildOutsideTextCorpus();
    try {
      expect(sidecar.comments).toHaveLength(1);
      const [comment] = sidecar.comments ?? [];
      expect(comment?.author).toBe('Example Alex');
      expect(comment?.text).toContain('van welke teams');
      expect(comment?.anchoredText).toBe('Hoeveel budget gaat buiten het jaarplan om?');
      expect(comment?.date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
      // A comment is conversation about the content, not something the document asserts.
      expect(extraction).not.toContain('van welke teams');
      expect(extraction).toContain('Hoeveel budget gaat buiten het jaarplan om?');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('headings are recorded, and an internal-only link is not a link', async () => {
    const { root, sidecar } = await buildOutsideTextCorpus();
    try {
      expect(sidecar.headings).toEqual([
        { level: 1, text: 'Scope' },
        { level: 2, text: 'Bevindingen' },
      ]);
      expect(sidecar.headingsOmitted).toBe(0);
      // In a table cell: `document.paragraphs` lists only the body's direct children.
      expect(sidecar.links?.targets).toEqual([
        { anchor: null, text: '[1, conclusies assessment]', url: 'https://example.invalid/assessment' },
      ]);
      // A bookmark jump names nothing this sidecar can record, so it is only counted.
      expect(sidecar.links?.intraDocumentJumps).toBe(1);
      expect(sidecar.links?.omitted).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a ONE-SLIDE deck is untouched by the one-unit furniture rule', async () => {
    // The one-unit furniture rule is guarded on `anchor_unit is None`, not on "only one unit": a
    // single-slide deck has anchors, and must not be demoted by it.
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-oneslide-'));
    try {
      const script = [
        'import sys',
        'from pathlib import Path',
        'from pptx import Presentation',
        'from pptx.util import Emu',
        'Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)',
        'presentation = Presentation()',
        'slide = presentation.slides.add_slide(presentation.slide_layouts[6])',
        'for offset in range(3):',
        '    slide.shapes.add_picture(sys.argv[2], Emu(offset * 100000), Emu(0),'
          + ' Emu(60000), Emu(60000))',
        'presentation.save(sys.argv[1])',
      ].join('\n');
      const imagePath = join(root, 'dot.png');
      await Bun.write(imagePath, Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      ));
      await Bun.write(join(root, 'deck.py'), script);
      const deckPath = join(root, 'docs', 'Ops', 'One.pptx');
      const built = Bun.spawnSync([VENV_PYTHON, join(root, 'deck.py'), deckPath, imagePath], { stdout: 'pipe', stderr: 'pipe' });
      if (built.exitCode !== 0) throw new Error(`fixture deck failed: ${built.stderr.toString()}`);
      const extracted = Bun.spawnSync(
        [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/One.pptx'],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
      const sidecar = JSON.parse(
        readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', 'Ops', 'One.pptx')), 'utf8'),
      ) as ExtractionSidecar;
      const [unit] = sidecar.units;
      expect(unit?.pictures).toBe(3);
      expect(unit?.templatePictures).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a picture repeated inside the one unit is furniture, not three findings', async () => {
    const { root, sidecar } = await buildOutsideTextCorpus();
    try {
      const [unit] = sidecar.units;
      expect(unit?.pictures).toBe(3);
      // A Word document has one unit, so "recurs across units" never fires; every picture here is furniture.
      expect(unit?.templatePictures).toBe(3);
      // `medium` comes from the table, not the pictures.
      expect(unit?.tables).toBe(1);
      expect(unit?.layoutRiskPriority).toBe('medium');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

});

// Emphasis: the marks a .docx carries that its text layer structurally cannot (extractor v8).

/**
 * Each of the four marks, plus what must not become one: explicit black (an editor's default), the
 * footer's template grey, and a run under `w:del`, which the document proposes to stop saying.
 */
const DOCX_WITH_EMPHASIS_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
import docx
from docx.enum.text import WD_COLOR_INDEX
from docx.oxml import parse_xml
from docx.shared import RGBColor

W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
document = docx.Document()

highlighted = document.add_paragraph()
highlighted.add_run("Rapportage template definitief maken").font.highlight_color = WD_COLOR_INDEX.YELLOW

speaker = document.add_paragraph()
speaker.add_run("Alex: ").font.color.rgb = RGBColor(0xBE, 0x5B, 0x17)
# Split mid-sentence exactly as Word splits a run at a proofing boundary: one span, not two.
speaker.add_run("wij zien dit ").font.color.rgb = RGBColor(0xBE, 0x5B, 0x17)
speaker.add_run("anders").font.color.rgb = RGBColor(0xBE, 0x5B, 0x17)
speaker.add_run(" — aldus de notulist.")

marked = document.add_paragraph()
marked.add_run("Stelling 3").underline = True
marked.add_run(" / ")
dropped = marked.add_run("optie B vervalt")
dropped.font.strike = True

# Explicit black: an editor spelling out the body colour, never a signal.
plain = document.add_paragraph()
plain.add_run("Gewone tekst zonder betekenisdragende kleur.").font.color.rgb = RGBColor(0x00, 0x00, 0x00)

# A deleted run that is also coloured: the colour must not carry it into the emphasis field.
struck = document.add_paragraph()
struck._p.append(parse_xml(
    f'<w:del {W} w:id="301" w:author="Example Reviewer" w:date="2026-09-08T10:00:00Z">'
    f'<w:r><w:rPr><w:color w:val="FF0000"/></w:rPr>'
    f'<w:delText xml:space="preserve">ingetrokken voorstel</w:delText></w:r></w:del>'))

# A hyperlink: blue and underlined is what a link LOOKS like, not an authored mark. Written as
# raw XML because python-docx cannot author one.
linked = document.add_paragraph()
linked._p.append(parse_xml(
    f'<w:hyperlink {W} w:anchor="bron"><w:r><w:rPr><w:color w:val="1F4E79"/><w:u w:val="single"/>'
    f'</w:rPr><w:t xml:space="preserve">[1, EXA 2024 review, slide 5]</w:t></w:r></w:hyperlink>'))

# Template furniture: a typical template footer, printed in grey on every page.
footer_run = document.sections[0].footer.paragraphs[0].add_run("Classification: Internal Use")
footer_run.font.color.rgb = RGBColor(0x73, 0x73, 0x73)

document.save(sys.argv[1])
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py says in the text when content is hidden', () => {
  test('a hidden slide carries its notice without disturbing the anchor marker', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-hidden-notice-'));
    try {
      const script = [
        'import sys',
        'from pathlib import Path',
        'from pptx import Presentation',
        'Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)',
        'presentation = Presentation()',
        'for index in range(3):',
        '    slide = presentation.slides.add_slide(presentation.slide_layouts[5])',
        '    slide.shapes.title.text = f"Onderwerp {index + 1}"',
        '# hidden is an attribute on the SLIDE part\'s own <p:sld>, not on the presentation\'s <p:sldId>',
        'presentation.slides[1]._element.set("show", "0")',
        'presentation.save(sys.argv[1])',
      ].join('\n');
      await Bun.write(join(root, 'deck.py'), script);
      const deckPath = join(root, 'docs', 'Ops', 'Deck.pptx');
      const built = Bun.spawnSync([VENV_PYTHON, join(root, 'deck.py'), deckPath], { stdout: 'pipe', stderr: 'pipe' });
      if (built.exitCode !== 0) throw new Error(`fixture deck failed: ${built.stderr.toString()}`);
      const extracted = Bun.spawnSync(
        [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/Deck.pptx'],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
      const extractionFolder = join(root, 'kb', '_extracted', 'Ops', 'Deck.pptx');
      const text = readFileSync(textPathIn(extractionFolder), 'utf8');
      const sidecar = JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar;

      // On its own line under an untouched marker: `SLIDE_MARKER` is `$`-anchored, so a suffixed marker would stop being citable.
      expect(text).toContain('=== Slide 2 ===\n[hidden slide');
      expect(text).not.toContain('=== Slide 2 (hidden)');
      expect(text).toContain('Onderwerp 2');
      expect(sidecar.anchors.count).toBe(3);
      expect(anchorUniverseOfExtraction(text).highestNumber).toBe(3);
      expect(sidecar.units[1]?.hidden).toBe(true);
      expect(sidecar.units[1]?.renderedPage).toBeNull();
      expect(sidecar.units[1]?.textCharacters).toBe(sidecar.units[0]?.textCharacters);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

});

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py records what a .docx marks up', () => {
  const buildEmphasisCorpus = async (): Promise<{ root: string; sidecar: ExtractionSidecar; extraction: string }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-emphasis-'));
    const documentPath = join(root, 'docs', 'Ops', 'Marked.docx');
    await Bun.write(join(root, 'fixture.py'), DOCX_WITH_EMPHASIS_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/Marked.docx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const extractionFolder = join(root, 'kb', '_extracted', 'Ops', 'Marked.docx');
    return {
      root,
      sidecar:    JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar,
      extraction: readFileSync(textPathIn(extractionFolder), 'utf8'),
    };
  };

  test('each of the four marks reaches the sidecar with the words it marks', async () => {
    const { root, sidecar } = await buildEmphasisCorpus();
    try {
      const spans = sidecar.emphasis?.spans ?? [];
      expect(spans).toContainEqual({ kind: 'highlight', detail: 'yellow', text: 'Rapportage template definitief maken' });
      expect(spans).toContainEqual({ kind: 'underline', detail: '', text: 'Stelling 3' });
      expect(spans).toContainEqual({ kind: 'strikethrough', detail: '', text: 'optie B vervalt' });
      // Runs Word splits at proofing boundaries come back as the one sentence a person coloured.
      expect(spans).toContainEqual({ kind: 'colour', detail: 'be5b17', text: 'Alex: wij zien dit anders' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('body black, footer furniture, link styling and deleted words are not marks', async () => {
    const { root, sidecar } = await buildEmphasisCorpus();
    try {
      const colours = sidecar.emphasis?.summary.colour ?? {};
      expect(colours['000000']).toBeUndefined();
      expect(colours['737373']).toBeUndefined();
      expect(colours['be5b17']).toBe(1);
      // Hyperlink styling is furniture: it would spend the span cap on citation markers.
      expect(colours['1f4e79']).toBeUndefined();
      expect(sidecar.emphasis?.summary.underline).toBe(1);
      // Deleted words are in `trackedChanges.deletions`, once.
      const spanText = (sidecar.emphasis?.spans ?? []).map((span) => span.text).join(' ');
      expect(spanText).not.toContain('[1, EXA 2024 review, slide 5]');
      expect(spanText).not.toContain('ingetrokken voorstel');
      expect(sidecar.trackedChanges?.deletions.map((deletion) => deletion.text)).toEqual(['ingetrokken voorstel']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the marks change nothing about the emitted text', async () => {
    const { root, sidecar, extraction } = await buildEmphasisCorpus();
    try {
      // Marks live in the sidecar so the text is unchanged: wrappers would reach every token and snippet.
      expect(extraction).toContain('Rapportage template definitief maken');
      expect(extraction).not.toContain('==');
      expect(extraction).not.toContain('highlight');
      expect(extraction).not.toContain('~~');
      // Present-but-empty means "looked, marks nothing"; absent means the extractor does not look.
      expect(sidecar.emphasis).toBeDefined();
      expect(sidecar.emphasis?.omitted).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a .docx carries no charts key — absent must stay distinguishable from plots-nothing', async () => {
    // The Word extractor does not look at charts, so `charts: []` would deny something nobody read.
    const { root, sidecar } = await buildEmphasisCorpus();
    try {
      expect(sidecar).not.toHaveProperty('charts');
      expect(sidecar).not.toHaveProperty('chartsOmitted');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

});

// A chart's values: what a rendered page could only give back when the plot printed them.

/**
 * Slide 1 caches its labels; slide 2 has `c:tx` and `c:cat` stripped, as when labels live in an
 * embedded workbook; slide 3 is a combination chart whose line plot has its own `c:cat`; slide 4
 * overruns the per-series cap. The `c:lineChart` is hand-written: python-pptx cannot add a second plot.
 */
const PPTX_WITH_CHARTS_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
from pptx import Presentation
from pptx.chart.data import CategoryChartData, XyChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.oxml.ns import qn
from pptx.oxml import parse_xml
from pptx.util import Inches

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
presentation = Presentation()
blank = presentation.slide_layouts[6]

def add_chart(chart_type, categories, series, title=None):
    slide = presentation.slides.add_slide(blank)
    chart_data = CategoryChartData()
    chart_data.categories = categories
    for name, values in series:
        chart_data.add_series(name, values)
    chart = slide.shapes.add_chart(chart_type, Inches(1), Inches(1), Inches(8), Inches(5), chart_data).chart
    if title is not None:
        chart.has_title = True
        chart.chart_title.text_frame.text = title
    return chart

# 1. Everything cached: a title, category labels and a named series.
add_chart(XL_CHART_TYPE.PIE,
          ['Groep A', 'Groep B', 'Groep C'],
          [('Aantal', (60000, 50000, 20000))],
          '% Deelnemers per groep')

# 2. Values only — the corpus's ordinary case, made by removing the caches PowerPoint would not
#    have written in the first place when the labels live in the embedded workbook.
stripped = add_chart(XL_CHART_TYPE.COLUMN_STACKED, ['x', 'y'], [('Omzet', (1200000.0, 1100000.0))])
series_element = stripped._chartSpace.xpath('.//c:ser')[0]
for tag in ('c:tx', 'c:cat'):
    for element in series_element.findall(qn(tag)):
        series_element.remove(element)

# 3. A combination chart: a column plot with a line plot over it, each with its OWN categories.
combo = add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, ['2024', '2025'], [('Volume', (10, 20))])
combo._chartSpace.xpath('.//c:plotArea')[0].append(parse_xml(
    '<c:lineChart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">'
    '<c:grouping val="standard"/><c:ser><c:idx val="1"/><c:order val="1"/>'
    '<c:tx><c:strRef><c:f>Blad1!$C$1</c:f><c:strCache><c:ptCount val="1"/>'
    '<c:pt idx="0"><c:v>Marge %</c:v></c:pt></c:strCache></c:strRef></c:tx>'
    '<c:cat><c:strRef><c:f>Blad1!$A$2:$A$3</c:f><c:strCache><c:ptCount val="2"/>'
    '<c:pt idx="0"><c:v>2024</c:v></c:pt><c:pt idx="1"><c:v>2025</c:v></c:pt>'
    '</c:strCache></c:strRef></c:cat>'
    '<c:val><c:numRef><c:f>Blad1!$C$2:$C$3</c:f><c:numCache><c:ptCount val="2"/>'
    '<c:pt idx="0"><c:v>4.5</c:v></c:pt><c:pt idx="1"><c:v>6.25</c:v></c:pt>'
    '</c:numCache></c:numRef></c:val></c:ser></c:lineChart>'))

# 4. Longer than the per-series cap, so the sidecar has to say what it is not showing.
add_chart(XL_CHART_TYPE.LINE, [str(index) for index in range(250)],
          [('Reeks', tuple(float(index) for index in range(250)))])

# 5. A cache that is not clean: one value is the Excel error a broken formula leaves behind, and one
#    category cell is empty. Both are cells a chart draws nothing for, and both are things python-pptx
#    refuses to hand over point by point — \`Series.values\` maps the whole series through \`float()\`,
#    and \`Category\` renders an empty cell as the string "None".
damaged = add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, ['Jan', 'Feb', 'Mrt'],
                    [('Verbruik', (11.0, 22.0, 33.0)), ('Norm', (1.0, 2.0, 3.0))])
damaged_series = damaged._chartSpace.xpath('.//c:ser')[0]
damaged_series.xpath('./c:val//c:pt')[1].xpath('./c:v')[0].text = '#N/A'
damaged_series.xpath('./c:cat//c:pt')[2].xpath('./c:v')[0].text = None

# 6. A scatter plot, whose points are labelled by their X value rather than by a \`c:cat\` — 4 of the
#    reference corpus's 90 charts, and the corpus's own hold the years 2015…2025.
scatter_data = XyChartData()
for name, points in (('Klanten', ((2015, 200), (2016, 300))), ('Nieuw', ((2015, 100), (2016, 150)))):
    scatter_series = scatter_data.add_series(name)
    for x_value, y_value in points:
        scatter_series.add_data_point(x_value, y_value)
presentation.slides.add_slide(blank).shapes.add_chart(
    XL_CHART_TYPE.XY_SCATTER_LINES, Inches(1), Inches(1), Inches(8), Inches(5), scatter_data)

presentation.save(sys.argv[1])
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py records the numbers a deck\'s charts plot', () => {
  const buildChartCorpus = async (): Promise<{ root: string; sidecar: ExtractionSidecar; extraction: string }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-charts-'));
    const documentPath = join(root, 'docs', 'Analysis', 'Plotted.pptx');
    await Bun.write(join(root, 'fixture.py'), PPTX_WITH_CHARTS_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture deck failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Analysis/Plotted.pptx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const extractionFolder = join(root, 'kb', '_extracted', 'Analysis', 'Plotted.pptx');
    return {
      root,
      sidecar:    JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar,
      extraction: readFileSync(textPathIn(extractionFolder), 'utf8'),
    };
  };

  test('a fully cached chart reaches the sidecar with its title, categories, series name and values', async () => {
    const { root, sidecar } = await buildChartCorpus();
    try {
      const chart = (sidecar.charts ?? []).find((entry) => entry.anchor === 'slide 1');
      expect(chart?.chartType).toBe('PIE');
      expect(chart?.title).toBe('% Deelnemers per groep');
      expect(chart?.truncated).toBe(false);
      expect(chart?.plots).toEqual([{
        chartType:     'PIE',
        categoryCount: 3,
        categories:    ['Groep A', 'Groep B', 'Groep C'],
        seriesCount:   1,
        series:        [{ name: 'Aantal', pointCount: 3, values: [60000, 50000, 20000] }],
      }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a chart that caches no labels states the values and invents nothing to pair them with', async () => {
    const { root, sidecar } = await buildChartCorpus();
    try {
      // Values without labels: the sidecar must not invent a label (a value↔item claim) or number the series.
      const chart = (sidecar.charts ?? []).find((entry) => entry.anchor === 'slide 2');
      expect(chart?.plots[0]?.series).toEqual([
        { name: null, pointCount: 2, values: [1200000.0, 1100000.0] },
      ]);
      expect(chart?.plots[0]?.categories).toEqual([]);
      expect(chart?.plots[0]?.categoryCount).toBe(0);
      expect(JSON.stringify(chart)).not.toContain('Series');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a combination chart keeps its plots apart, each with its own type and categories', async () => {
    const { root, sidecar } = await buildChartCorpus();
    try {
      const chart = (sidecar.charts ?? []).find((entry) => entry.anchor === 'slide 3');
      expect(chart?.plotCount).toBe(2);
      // `LINE_MARKERS` because the hand-written series states no `c:marker`.
      expect(chart?.plots.map((plot) => plot.chartType)).toEqual(['COLUMN_CLUSTERED', 'LINE_MARKERS']);
      // python-pptx's `chart_type` reports the first plot's type; the per-plot field is the one to check.
      expect(chart?.chartType).toBe('COLUMN_CLUSTERED');
      expect(chart?.plots[1]?.series).toEqual([{ name: 'Marge %', pointCount: 2, values: [4.5, 6.25] }]);
      // One flattened `categories` list would offer the line's labels as the column's.
      expect(chart?.plots[0]?.categories).toEqual(['2024', '2025']);
      expect(chart?.plots[1]?.categories).toEqual(['2024', '2025']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a series longer than the cap keeps its head and says how long it really is', async () => {
    const { root, sidecar } = await buildChartCorpus();
    try {
      const chart = (sidecar.charts ?? []).find((entry) => entry.anchor === 'slide 4');
      const series = chart?.plots[0]?.series[0];
      expect(series?.pointCount).toBe(250);
      expect(series?.values).toHaveLength(200);
      expect(series?.values[0]).toBe(0);
      expect(chart?.truncated).toBe(true);
      // Categories are capped at the same length, or the two lists stop lining up.
      expect(chart?.plots[0]?.categoryCount).toBe(250);
      expect(chart?.plots[0]?.categories).toHaveLength(200);
      expect(sidecar.chartsOmitted).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('one unreadable cell costs its own point and never the series around it', async () => {
    const { root, sidecar } = await buildChartCorpus();
    try {
      const chart = (sidecar.charts ?? []).find((entry) => entry.anchor === 'slide 5');
      // `#N/A` is a null point beside two stated ones; `Series.values` would raise and record none.
      expect(chart?.plots[0]?.series[0]).toEqual({ name: 'Verbruik', pointCount: 3, values: [11.0, null, 33.0] });
      expect(chart?.plots[0]?.series[1]?.values).toEqual([1.0, 2.0, 3.0]);
      // An empty category cell is `null`, never the string "None".
      expect(chart?.plots[0]?.categories).toEqual(['Jan', 'Feb', null]);
      expect(chart?.plots[0]?.categoryCount).toBe(3);
      expect(JSON.stringify(chart)).not.toContain('"None"');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a scatter plot states the X values its points are labelled by', async () => {
    const { root, sidecar } = await buildChartCorpus();
    try {
      // An XY plot has no `c:cat`: the item a Y value belongs to is its X value, so `categories: []` would be false.
      const chart = (sidecar.charts ?? []).find((entry) => entry.anchor === 'slide 6');
      expect(chart?.plots[0]?.categories).toEqual(['2015', '2016']);
      expect(chart?.plots[0]?.categoryCount).toBe(2);
      expect(chart?.plots[0]?.series).toEqual([
        { name: 'Klanten', pointCount: 2, values: [200, 300] },
        { name: 'Nieuw',   pointCount: 2, values: [100, 150] },
      ]);
      expect(chart?.truncated).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the values change nothing about the emitted text', async () => {
    const { root, sidecar, extraction } = await buildChartCorpus();
    try {
      // The index and dense store are built from this text, so plotted values must not leak into it.
      expect(extraction).not.toContain('1200000');
      expect(extraction).not.toContain('60000');
      expect(extraction).not.toContain('% Deelnemers per groep');
      // Still flagged and ranked high: pairing, colours and scale exist only on the page.
      const unit = sidecar.units.find((entry) => entry.anchor === 'slide 1');
      expect(unit?.charts).toBe(1);
      expect(unit?.flags).toContain('chart');
      expect(unit?.layoutRiskPriority).toBe('high');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// A tagged PDF's tables: what `pdftotext -layout` structurally cannot say.

/**
 * A two-page PDF with a table its tag tree declares on page 2, in four variants: `tagged`,
 * `untagged`, `no-table` and `figure-alt`. Hand-written bytes: nothing in the venv can author a
 * tagged PDF. One header cell spans two columns and one body cell two rows; the value cell is split
 * into four marked-content pieces, one inside a `Link`; `figure-alt` makes poppler print
 * `Figure ["  "]:`, which a naive alt-text reader would let swallow the rest of the tree.
 */
const TAGGED_PDF_WITH_TABLE_FIXTURE_SCRIPT = `
"""Build a two-page PDF whose tables live in its tag tree, in four variants."""
import sys
from pathlib import Path

variant = sys.argv[2] if len(sys.argv) > 2 else "tagged"
tagged = variant != "untagged"
with_table = variant != "no-table"
with_alt_texted_figure = variant == "figure-alt"

PAGE_ONE = [(72, 720, "Introduction to the framework document")]
# (mcid, x, y, text) on page two. MCID order is the order poppler walks the page.
PAGE_TWO = [
    (0, 72, 720, "Principle"),
    (1, 200, 720, "Structure of the framework"),
    (2, 72, 690, "Statement"),
    (3, 200, 690, "The framework spans "),
    (4, 320, 690, "three levels"),
    (5, 390, 690, " of detail."),
    (6, 450, 690, "- Small journeys"),
    (7, 200, 660, "Rationale is documented separately."),
]

def stream(items, marked):
    parts = ["BT /F1 11 Tf"]
    for item in items:
        if marked:
            mcid, x, y, text = item
            parts.append(f"1 0 0 1 {x} {y} Tm")
            parts.append(f"/P <</MCID {mcid}>> BDC ({text}) Tj EMC")
        else:
            x, y, text = item[-3:]
            parts.append(f"1 0 0 1 {x} {y} Tm")
            parts.append(f"({text}) Tj")
    parts.append("ET")
    return "\\n".join(parts).encode("latin-1")

page_one_stream = stream([(0, *PAGE_ONE[0])], tagged)
page_two_stream = stream(PAGE_TWO if with_table else [(0, 72, 720, "No table on this page either")], tagged)

def struct(body):
    return b"<< /Type /StructElem " + body + b" >>"

objects: dict[int, bytes] = {}
objects[2] = b"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>"
page_extra_one = b" /StructParents 0" if tagged else b""
page_extra_two = b" /StructParents 1" if tagged else b""
objects[3] = (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >>"
              b" /Contents 5 0 R" + page_extra_one + b" >>")
objects[4] = (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >>"
              b" /Contents 6 0 R" + page_extra_two + b" >>")
objects[5] = b"<< /Length " + str(len(page_one_stream)).encode() + b" >>\\nstream\\n" + page_one_stream + b"\\nendstream"
objects[6] = b"<< /Length " + str(len(page_two_stream)).encode() + b" >>\\nstream\\n" + page_two_stream + b"\\nendstream"
objects[7] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"

if tagged:
    objects[1] = (b"<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 8 0 R"
                  b" /MarkInfo << /Marked true >> /Lang (en-GB) >>")
    objects[8] = b"<< /Type /StructTreeRoot /K [9 0 R] /ParentTree 30 0 R /ParentTreeNextKey 2 >>"
    objects[10] = struct(b"/S /P /P 9 0 R /K [<< /Type /MCR /Pg 3 0 R /MCID 0 >>]")
    if with_table:
        # A \`Figure\` with an /Alt and a /BBox prints as \`Figure ["  "]:\` — alt text, then the
        # element's own colon. Poppler puts nothing after the \`"]\`, which is exactly why testing
        # the END of the line for it read this as an alt text still waiting to close.
        document_children = b"10 0 R 22 0 R 11 0 R" if with_alt_texted_figure else b"10 0 R 11 0 R"
        objects[9] = b"<< /Type /StructElem /S /Document /P 8 0 R /K [" + document_children + b"] >>"
        objects[22] = struct(b"/S /Figure /P 9 0 R /Alt (\\\\000)"
                             b" /A << /O /Layout /BBox [0 0 10 10] >> /K []")
        objects[11] = struct(b"/S /Table /P 9 0 R /K [12 0 R 15 0 R 20 0 R]")
        objects[12] = struct(b"/S /TR /P 11 0 R /K [13 0 R 14 0 R]")
        objects[13] = struct(b"/S /TH /P 12 0 R /A << /O /Table /Scope /Column >> /ID (col1)"
                             b" /K [<< /Type /MCR /Pg 4 0 R /MCID 0 >>]")
        objects[14] = struct(b"/S /TH /P 12 0 R /A << /O /Table /Scope /Column /ColSpan 2 >> /ID (col2)"
                             b" /K [<< /Type /MCR /Pg 4 0 R /MCID 1 >>]")
        objects[15] = struct(b"/S /TR /P 11 0 R /K [16 0 R 17 0 R]")
        objects[16] = struct(b"/S /TD /P 15 0 R /A << /O /Table /RowSpan 2 >>"
                             b" /K [<< /Type /MCR /Pg 4 0 R /MCID 2 >>]")
        objects[17] = struct(b"/S /TD /P 15 0 R /A << /O /Table >> /K ["
                             b"<< /Type /MCR /Pg 4 0 R /MCID 3 >> 18 0 R"
                             b" << /Type /MCR /Pg 4 0 R /MCID 5 >> << /Type /MCR /Pg 4 0 R /MCID 6 >>]")
        objects[18] = struct(b"/S /Link /P 17 0 R /K [<< /Type /MCR /Pg 4 0 R /MCID 4 >>]")
        objects[20] = struct(b"/S /TR /P 11 0 R /K [21 0 R]")
        objects[21] = struct(b"/S /TD /P 20 0 R /A << /O /Table >> /K [<< /Type /MCR /Pg 4 0 R /MCID 7 >>]")
        page_two_parents = b"13 0 R 14 0 R 16 0 R 17 0 R 18 0 R 17 0 R 17 0 R 21 0 R"
    else:
        objects[9] = b"<< /Type /StructElem /S /Document /P 8 0 R /K [10 0 R 11 0 R] >>"
        objects[11] = struct(b"/S /P /P 9 0 R /K [<< /Type /MCR /Pg 4 0 R /MCID 0 >>]")
        page_two_parents = b"11 0 R"
    objects[30] = b"<< /Nums [0 [10 0 R] 1 [" + page_two_parents + b"]] >>"
else:
    objects[1] = b"<< /Type /Catalog /Pages 2 0 R >>"

out = bytearray(b"%PDF-1.7\\n%\\xe2\\xe3\\xcf\\xd3\\n")
offsets = {}
for number in sorted(objects):
    offsets[number] = len(out)
    out += f"{number} 0 obj\\n".encode() + objects[number] + b"\\nendobj\\n"
xref_offset = len(out)
highest = max(objects) + 1
out += f"xref\\n0 {highest}\\n".encode() + b"0000000000 65535 f \\n"
for number in range(1, highest):
    out += (f"{offsets[number]:010d} 00000 n \\n".encode() if number in offsets else b"0000000000 65535 f \\n")
out += f"trailer\\n<< /Size {highest} /Root 1 0 R >>\\nstartxref\\n{xref_offset}\\n%%EOF\\n".encode()
Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
Path(sys.argv[1]).write_bytes(bytes(out))
`;

describe.skipIf(!PYTHON_IS_AVAILABLE || !PDFINFO_IS_AVAILABLE)('py/extract.py records the tables a PDF tags', () => {
  interface TaggedPdfCorpus {
    root:       string;
    tagged:     ExtractionSidecar;
    untagged:   ExtractionSidecar;
    noTable:    ExtractionSidecar;
    figureAlt:  ExtractionSidecar;
    extraction: string;
  }

  const buildTaggedPdfCorpus = async (): Promise<TaggedPdfCorpus> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-pdf-tables-'));
    await Bun.write(join(root, 'fixture.py'), TAGGED_PDF_WITH_TABLE_FIXTURE_SCRIPT);
    const variants: [string, string][] = [
      ['Tagged', 'tagged'],
      ['Untagged', 'untagged'],
      ['NoTable', 'no-table'],
      ['FigureAlt', 'figure-alt'],
    ];
    for (const [name, variant] of variants) {
      const built = Bun.spawnSync(
        [VENV_PYTHON, join(root, 'fixture.py'), join(root, 'docs', `${name}.pdf`), variant],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
    }
    const extracted = Bun.spawnSync(
      [
        VENV_PYTHON,
        EXTRACT_SCRIPT,
        '--docs-root',
        join(root, 'docs'),
        '--kb-root',
        join(root, 'kb'),
        'Tagged.pdf',
        'Untagged.pdf',
        'NoTable.pdf',
        'FigureAlt.pdf',
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const sidecarOf = (name: string): ExtractionSidecar => JSON.parse(
      readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', `${name}.pdf`)), 'utf8'),
    ) as ExtractionSidecar;
    return {
      root,
      tagged:     sidecarOf('Tagged'),
      untagged:   sidecarOf('Untagged'),
      noTable:    sidecarOf('NoTable'),
      figureAlt:  sidecarOf('FigureAlt'),
      extraction: readFileSync(textPathIn(join(root, 'kb', '_extracted', 'Tagged.pdf')), 'utf8'),
    };
  };

  test('the grid comes back with every value under the header it belongs to', async () => {
    const { root, tagged } = await buildTaggedPdfCorpus();
    try {
      const [table] = tagged.tables ?? [];
      // Column 1 means the same thing in every row, which `-layout` cannot guarantee.
      expect(table?.rows).toEqual([
        ['Principle', 'Structure of the framework', ''],
        ['Statement', 'The framework spans three levels of detail.\n- Small journeys'],
        ['', 'Rationale is documented separately.'],
      ]);
      expect(table?.columnCount).toBe(3);
      expect(table?.rowCount).toBe(3);
      expect(tagged.tablesOmitted).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the table states no page, because the tag tree names none', async () => {
    const { root, tagged } = await buildTaggedPdfCorpus();
    try {
      // No page on the table: the tag tree is document-wide, and a guessed page passes `vkb lint` while wrong.
      expect(tagged.units.map((unit) => unit.anchor)).toEqual(['page 1', 'page 2']);
      expect(tagged.tables?.[0]?.anchor).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('an alt-texted figure before the table does not swallow the tree', async () => {
    const { root, figureAlt } = await buildTaggedPdfCorpus();
    try {
      // `Figure ["  "]:` closes its alt text mid-line; testing the line's end for `"]` swallows the tree.
      expect(figureAlt.tables?.length).toBe(1);
      expect(figureAlt.tables?.[0]?.rows).toEqual([
        ['Principle', 'Structure of the framework', ''],
        ['Statement', 'The framework spans three levels of detail.\n- Small journeys'],
        ['', 'Rationale is documented separately.'],
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('an untagged PDF does not deny having tables, and a tagged one without them does', async () => {
    const { root, untagged, noTable } = await buildTaggedPdfCorpus();
    try {
      // Absent, not `[]`: nothing in an untagged file says what is a table.
      expect(untagged.tables).toBeUndefined();
      expect(untagged.tablesOmitted).toBeUndefined();
      expect(noTable.tables).toEqual([]);
      expect(noTable.tablesOmitted).toBe(0);
      expect(untagged.units.length).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the tables change nothing about the emitted text', async () => {
    const { root, extraction } = await buildTaggedPdfCorpus();
    try {
      // The text, form feeds included, is unchanged: the index and dense store are keyed on it.
      expect(extraction).toBe(
        'Introduction to the framework document\n\f'
        + 'Principle   Structure of the framework\n'
        + '\n'
        + 'Statement   The framework spans     three levels   of detail.   - Small journeys\n'
        + '\n'
        + '            Rationale is documented separately.\n\f',
      );
      expect(extraction).not.toContain('|');
      expect(extraction).not.toContain('=== Table');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

});


// Links and outline: the reference half of a PDF, which the text layer deletes (see `links`).

/**
 * Raw PDF bytes, built with stdlib Python: no PDF-authoring library is installed. The shapes:
 * - a bare `#1` whose meaning is only in the href;
 * - one link poppler splits into two `<a>` runs at a text-box boundary;
 * - a logo repeated on every page, which must come back as one row;
 * - an intra-document jump, which poppler renders as `Linked.html#3`, a filename in no PDF;
 * - a `mailto:`, a schemeless href that is a real target;
 * - a nested outline.
 */
const PDF_WITH_LINKS_FIXTURE_SCRIPT = `
import sys
from pathlib import Path

WORK_ITEM = "https://tracker.example.org/exampleorg/0a1b2c3d/_workitems/edit/1"
PRACTICES = "https://www.example.org/guides/example-practices"

def text_object(x, y, body):
    return f"BT /F1 12 Tf {x} {y} Td ({body}) Tj ET\\n"

def rect(x, y, width):
    return f"[{x - 2} {y - 4} {x + width} {y + 12}]"

def uri_annotation(x, y, width, url):
    return (f"<< /Type /Annot /Subtype /Link /Rect {rect(x, y, width)} /Border [0 0 0] "
            f"/A << /S /URI /URI ({url}) >> >>")

def jump_annotation(x, y, width, page_object):
    return (f"<< /Type /Annot /Subtype /Link /Rect {rect(x, y, width)} /Border [0 0 0] "
            f"/Dest [{page_object} 0 R /XYZ 0 792 0] >>")

def build(pages, extra_objects, catalog_extra=""):
    """pages: list of (content string, [annotation strings]). Object 1 catalog, 2 pages, 3.. pages."""
    objects = {}
    page_object_numbers = [3 + index for index in range(len(pages))]
    font_object = 3 + len(pages)
    objects[1] = f"<< /Type /Catalog /Pages 2 0 R{catalog_extra} >>"
    kids = " ".join(f"{number} 0 R" for number in page_object_numbers)
    objects[2] = f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>"
    next_free = font_object + 1
    for offset, (content, annotations) in enumerate(pages):
        number = page_object_numbers[offset]
        content_object = next_free
        next_free += 1
        objects[content_object] = f"<< /Length {len(content)} >>\\nstream\\n{content}endstream"
        annotation_entries = ""
        if annotations:
            refs = []
            for annotation in annotations:
                objects[next_free] = annotation
                refs.append(f"{next_free} 0 R")
                next_free += 1
            annotation_entries = f" /Annots [{' '.join(refs)}]"
        objects[number] = (f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
                           f"/Resources << /Font << /F1 {font_object} 0 R >> >> "
                           f"/Contents {content_object} 0 R{annotation_entries} >>")
    objects[font_object] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    objects.update(extra_objects)
    out = bytearray(b"%PDF-1.4\\n")
    offsets = {}
    for number in sorted(objects):
        offsets[number] = len(out)
        out += f"{number} 0 obj\\n{objects[number]}\\nendobj\\n".encode("latin-1")
    start = len(out)
    highest = max(objects)
    out += f"xref\\n0 {highest + 1}\\n0000000000 65535 f \\n".encode("latin-1")
    for number in range(1, highest + 1):
        out += (f"{offsets[number]:010d} 00000 n \\n" if number in offsets
                else b"0000000000 65535 f \\n".decode("latin-1")).encode("latin-1")
    out += f"trailer\\n<< /Size {highest + 1} /Root 1 0 R >>\\nstartxref\\n{start}\\n%%EOF\\n".encode("latin-1")
    return bytes(out)

linked = Path(sys.argv[1])
plain = Path(sys.argv[2])
edge = Path(sys.argv[3])
linked.parent.mkdir(parents=True, exist_ok=True)

# Page 1: the wiki bare-#1 reference, and one sentence link poppler will split across two text runs.
page_one = (text_object(72, 700, "See work item #1 for the framework decision.")
            + text_object(72, 660, "This aligns with industry ")
            + text_object(230, 660, "best practices")
            + text_object(72, 620, "Logo"))
page_one_annotations = [
    uri_annotation(160, 700, 16, WORK_ITEM),
    uri_annotation(72, 660, 150, PRACTICES),
    uri_annotation(230, 660, 80, PRACTICES),
    uri_annotation(72, 620, 30, "http://logo.example/"),
]
# Page 2: a contents entry jumping to page 3, an e-mail address, and the logo again.
page_two = (text_object(72, 700, "Contents entry to the deep dive")
            + text_object(72, 660, "Ask alex.example@example.org about it.")
            + text_object(72, 620, "Logo"))
page_two_annotations = [
    jump_annotation(72, 700, 200, 5),
    uri_annotation(72, 660, 200, "mailto:alex.example@example.org"),
    uri_annotation(72, 620, 30, "http://logo.example/"),
]
page_three = text_object(72, 700, "Deep dive on the taxonomy.") + text_object(72, 620, "Logo")
page_three_annotations = [
    uri_annotation(72, 700, 170, "https://www.example.org/only-here"),
    uri_annotation(72, 620, 30, "http://logo.example/"),
]

outline_first, outline_last = 30, 33
outline_objects = {
    29: f"<< /Type /Outlines /First {outline_first} 0 R /Last {outline_last} 0 R /Count 4 >>",
    30: "<< /Title (Part One) /Parent 29 0 R /Next 33 0 R /First 31 0 R /Last 32 0 R /Count 2 "
        "/Dest [3 0 R /XYZ 0 792 0] >>",
    31: "<< /Title (Slide 1: Opening) /Parent 30 0 R /Next 32 0 R /Dest [3 0 R /XYZ 0 792 0] >>",
    32: "<< /Title (Slide 2) /Parent 30 0 R /Prev 31 0 R /Dest [4 0 R /XYZ 0 792 0] >>",
    33: "<< /Title (Part Two) /Parent 29 0 R /Prev 30 0 R /Dest [5 0 R /XYZ 0 792 0] >>",
}
linked.write_bytes(build(
    [(page_one, page_one_annotations), (page_two, page_two_annotations), (page_three, page_three_annotations)],
    outline_objects, catalog_extra=" /Outlines 29 0 R"))

# A PDF that links to nothing and states no outline: the "looked, found none" half.
plain.write_bytes(build([(text_object(72, 700, "A page that points nowhere at all."), [])], {}))

# The three things a converter's output can quietly turn into a false statement.
# - One link over two LINES, whose halves would otherwise glue into a token the document lacks.
#   "ERP" over "AB-C (NL)" is the shape seen in practice, and "ERPAB-C (NL)" is an application name
#   nobody has; a card writer reads names out of this field.
# - A relative link to a real sibling FILE, which is not the "own stem .html# page" name poppler
#   invents for a contents entry and must not be swept up with it.
# - A bookmark whose destination poppler cannot resolve. It comes back with no page at all, and
#   an outline that drops it while still reporting nothing omitted is a short list nobody was told
#   about.
edge_page = (text_object(72, 700, "ERP")
             + text_object(72, 680, "AB-C (NL)")
             + text_object(72, 640, "See the sibling chapter."))
edge_annotations = [
    uri_annotation(72, 700, 30, "https://eam.example/object/0f0e0d0c"),
    uri_annotation(72, 680, 70, "https://eam.example/object/0f0e0d0c"),
    uri_annotation(72, 640, 150, "Chapter3.html#5"),
]
edge_outline = {
    29: "<< /Type /Outlines /First 30 0 R /Last 31 0 R /Count 2 >>",
    30: "<< /Title (Placed) /Parent 29 0 R /Next 31 0 R /Dest [3 0 R /XYZ 0 792 0] >>",
    31: "<< /Title (Nowhere) /Parent 29 0 R /Prev 30 0 R /Dest [99 0 R /XYZ 0 792 0] >>",
}
edge.write_bytes(build([(edge_page, edge_annotations)], edge_outline, catalog_extra=" /Outlines 29 0 R"))
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py records what a PDF points at', () => {
  const buildLinkedPdfCorpus = async (): Promise<{
    root: string; linked: ExtractionSidecar; plain: ExtractionSidecar; edge: ExtractionSidecar; extraction: string;
  }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-pdf-links-'));
    await Bun.write(join(root, 'fixture.py'), PDF_WITH_LINKS_FIXTURE_SCRIPT);
    const built = Bun.spawnSync(
      [VENV_PYTHON,
        join(root, 'fixture.py'),
        join(root, 'docs', 'Linked.pdf'),
        join(root, 'docs', 'Plain.pdf'),
        join(root, 'docs', 'Edge.pdf')],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON,
        EXTRACT_SCRIPT,
        '--docs-root',
        join(root, 'docs'),
        '--kb-root',
        join(root, 'kb'),
        'Linked.pdf',
        'Plain.pdf',
        'Edge.pdf'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const extractedRoot = join(root, 'kb', '_extracted');
    return {
      root,
      linked:     JSON.parse(readFileSync(sidecarPathIn(join(extractedRoot, 'Linked.pdf')), 'utf8')) as ExtractionSidecar,
      plain:      JSON.parse(readFileSync(sidecarPathIn(join(extractedRoot, 'Plain.pdf')), 'utf8')) as ExtractionSidecar,
      edge:       JSON.parse(readFileSync(sidecarPathIn(join(extractedRoot, 'Edge.pdf')), 'utf8')) as ExtractionSidecar,
      extraction: readFileSync(textPathIn(join(extractedRoot, 'Linked.pdf')), 'utf8'),
    };
  };

  test('a target reaches the sidecar with the page it is on and the words that carry it', async () => {
    const { root, linked, extraction } = await buildLinkedPdfCorpus();
    try {
      const targets = linked.links?.targets ?? [];
      expect(extraction).toContain('#1');
      expect(targets).toContainEqual({
        anchor: 'page 1',
        text:   'See work item #1 for the framework decision.',
        url:    'https://tracker.example.org/exampleorg/0a1b2c3d/_workitems/edit/1',
      });
      expect(targets).toContainEqual({
        anchor: 'page 1',
        text:   'This aligns with industry best practices',
        url:    'https://www.example.org/guides/example-practices',
      });
      expect(targets.map((target) => target.url)).toContain('mailto:alex.example@example.org');
      expect(linked.links?.omitted).toBe(0);
      expect(linked.outline?.omitted).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('furniture is one link repeated, and an intra-document jump is not a link at all', async () => {
    const { root, linked } = await buildLinkedPdfCorpus();
    try {
      const targets = linked.links?.targets ?? [];
      // One row, anchored at the first page, saying how far it recurs.
      expect(targets.filter((target) => target.url === 'http://logo.example/')).toEqual([
        {
          anchor: 'page 1', text: 'Logo', url: 'http://logo.example/', repeatedOnPages: 3,
        },
      ]);
      const onlyHere = targets.find((target) => target.url === 'https://www.example.org/only-here');
      expect(onlyHere).toEqual({
        anchor: 'page 3',
        text:   'Deep dive on the taxonomy.',
        url:    'https://www.example.org/only-here',
      });
      // Counted, not recorded: the filename was invented by the converter.
      expect(linked.links?.intraDocumentJumps).toBe(1);
      const urls = targets.map((target) => target.url).join(' ');
      expect(urls).not.toContain('.html#');
      expect(urls).not.toContain('Linked');
      expect(targets).toHaveLength(5);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the outline keeps the nesting that tells a section from a slide', async () => {
    const { root, linked } = await buildLinkedPdfCorpus();
    try {
      expect(linked.outline?.items).toEqual([
        { title: 'Part One',         page: 1, level: 0 },
        { title: 'Slide 1: Opening', page: 1, level: 1 },
        { title: 'Slide 2',          page: 2, level: 1 },
        { title: 'Part Two',         page: 3, level: 0 },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('none of it changes the emitted text', async () => {
    const { root, extraction } = await buildLinkedPdfCorpus();
    try {
      // A sidecar field, not a text marker: urls in the text would enter the index and re-embed every linked PDF.
      expect(extraction).toContain('See work item #1 for the framework decision.');
      expect(extraction).not.toContain('https://');
      expect(extraction).not.toContain('http://');
      expect(extraction).not.toContain('tracker.example.org');
      expect(extraction).not.toContain('Part One');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a PDF that points nowhere says so', async () => {
    const { root, plain } = await buildLinkedPdfCorpus();
    try {
      expect(plain.links).toEqual({
        targets: [], omitted: 0, intraDocumentJumps: 0, unreadable: 0 
      });
      expect(plain.outline).toEqual({ items: [], omitted: 0 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a link split across two lines keeps the words apart', async () => {
    const { root, edge } = await buildLinkedPdfCorpus();
    try {
      // A text box is a line, so the break between two `<a>` runs is whitespace the XML does not carry.
      expect(edge.links?.targets).toContainEqual({
        anchor: 'page 1',
        text:   'ERP AB-C (NL)',
        url:    'https://eam.example/object/0f0e0d0c',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a relative link to a real file is a target, not a converter\'s contents entry', async () => {
    const { root, edge } = await buildLinkedPdfCorpus();
    try {
      // Only `<own stem>.html#<page>` is poppler's invention; any other schemeless href is the author's.
      expect(edge.links?.targets.map((target) => target.url)).toContain('Chapter3.html#5');
      expect(edge.links?.intraDocumentJumps).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a bookmark poppler cannot place is counted, never quietly dropped', async () => {
    const { root, edge } = await buildLinkedPdfCorpus();
    try {
      // A bookmark with no page is omitted and counted, never silently dropped.
      expect(edge.outline?.items).toEqual([{ title: 'Placed', page: 1, level: 0 }]);
      expect(edge.outline?.omitted).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a format whose extractor does not look states nothing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-pdf-links-docx-'));
    try {
      await Bun.write(join(root, 'fixture.py'), DOCX_WITH_FOOTER_FIXTURE_SCRIPT);
      const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), join(root, 'docs', 'Memo.docx')],
        { stdout: 'pipe', stderr: 'pipe' });
      if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
      const extracted = Bun.spawnSync(
        [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Memo.docx'],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
      const sidecar = JSON.parse(
        readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', 'Memo.docx')), 'utf8')) as ExtractionSidecar;
      // `links` is present and empty ("looked, found none"); `outline` is absent: the .docx extractor examines none.
      expect(sidecar.links).toEqual({
        targets: [], omitted: 0, intraDocumentJumps: 0, unreadable: 0 
      });
      expect(sidecar).not.toHaveProperty('outline');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// Tracked changes and header/footer text boxes: what `paragraph.text` could not reach (extractor v7).

/**
 * `CT_P.text` reads only direct `w:r | w:hyperlink` children, missing runs inside `w:ins`/`w:del`,
 * and `part.paragraphs` misses a header or footer's floating text boxes. Hand-written XML:
 * python-docx can author neither.
 */
const DOCX_WITH_TRACKED_CHANGES_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
import docx
from docx.oxml import parse_xml

W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
WP = ('xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
      'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"')

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
document = docx.Document()
document.add_paragraph("A clean paragraph nobody has revised.")

# An insertion: content the document is proposing, invisible until the walker.
revised = document.add_paragraph()
revised._p.append(parse_xml(f'<w:r {W}><w:t xml:space="preserve">The plan keeps </w:t></w:r>'))
revised._p.append(parse_xml(
    f'<w:ins {W} w:id="101" w:author="Alex Example" w:date="2026-08-28T12:59:00Z">'
    f'<w:r><w:t xml:space="preserve">planning and budgeting</w:t></w:r></w:ins>'))
revised._p.append(parse_xml(f'<w:r {W}><w:t xml:space="preserve"> in scope.</w:t></w:r>'))

# A deletion: words in w:delText that the document is proposing to stop saying.
struck = document.add_paragraph()
struck._p.append(parse_xml(f'<w:r {W}><w:t xml:space="preserve">Delivery stays </w:t></w:r>'))
struck._p.append(parse_xml(
    f'<w:del {W} w:id="102" w:author="Example Reviewer" w:date="2026-08-28T13:32:00Z">'
    f'<w:r><w:delText xml:space="preserve">quarterly and unfunded</w:delText></w:r></w:del>'))
struck._p.append(parse_xml(f'<w:r {W}><w:t xml:space="preserve">under review.</w:t></w:r>'))

# The footer's classification, inside a floating text box rather than in a plain paragraph.
footer_paragraph = document.sections[0].footer.paragraphs[0]
footer_paragraph._p.append(parse_xml(
    f'<w:r {WP}><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" '
    f'relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">'
    f'<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH>'
    f'<wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>'
    f'<wp:extent cx="1000000" cy="200000"/><wp:effectExtent l="0" t="0" r="0" b="0"/>'
    f'<wp:wrapNone/><wp:docPr id="9" name="TextBox 9"/><a:graphic><a:graphicData '
    f'uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/>'
    f'<wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="200000"/></a:xfrm>'
    f'<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr><wps:txbx><w:txbxContent>'
    f'<w:p><w:r><w:t>Classification: Internal Use</w:t></w:r></w:p>'
    f'</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'))

document.save(sys.argv[1])
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py reads what a Word paragraph actually holds', () => {
  const buildRevisedDocxCorpus = async (): Promise<{ root: string; sidecar: ExtractionSidecar; extraction: string }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-tracked-'));
    const documentPath = join(root, 'docs', 'Ops', 'Revised.docx');
    await Bun.write(join(root, 'fixture.py'), DOCX_WITH_TRACKED_CHANGES_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/Revised.docx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const extractionFolder = join(root, 'kb', '_extracted', 'Ops', 'Revised.docx');
    return {
      root,
      sidecar:    JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar,
      extraction: readFileSync(textPathIn(extractionFolder), 'utf8'),
    };
  };

  test('an insertion is in the flowing text, attributed, and a deletion is not', async () => {
    const { root, sidecar, extraction } = await buildRevisedDocxCorpus();
    try {
      expect(extraction).toContain('planning and budgeting');
      // Marked, so nobody reads a proposal as something the document asserts.
      expect(extraction).toContain('[proposed change — Alex Example, 2026-08-28]');
      // The document proposes to stop saying this, so the words must not be quotable from the text.
      expect(extraction).not.toContain('quarterly and unfunded');
      expect(sidecar.trackedChanges?.deletions).toEqual([
        { text: 'quarterly and unfunded', author: 'Example Reviewer', date: '2026-08-28T13:32:00Z' },
      ]);
      expect(sidecar.trackedChanges?.insertions).toEqual([
        { text: 'planning and budgeting', author: 'Alex Example', date: '2026-08-28T12:59:00Z' },
      ]);
      expect(sidecar.trackedChanges?.authors).toEqual(['Alex Example', 'Example Reviewer']);
      expect(extraction).toContain('Delivery stays under review.');
      expect(extraction.split('\n')[0]).toBe('A clean paragraph nobody has revised.');
      // One marker per revised paragraph, not per run.
      expect(extraction.match(/\[proposed change — /g)).toHaveLength(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the marker is scaffolding, so it is not counted as the document having text', async () => {
    const { root, sidecar, extraction } = await buildRevisedDocxCorpus();
    try {
      // Markers and joining newlines are excluded from the character count, as `=== Table N ===` is,
      // so revising a near-empty form does not drop it out of `near-empty-text`.
      const documentCharacters = extraction.replace(/\[proposed change — [^\]]+\] /g, '').split('\n').join('').length;
      expect(extraction.length).toBeGreaterThan(documentCharacters);
      expect(sidecar.units[0]!.textCharacters).toBe(documentCharacters);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a footer whose text sits in a text box is reported, not denied', async () => {
    const { root, sidecar, extraction } = await buildRevisedDocxCorpus();
    try {
      expect(sidecar.footers).toEqual(['Classification: Internal Use']);
      // Still outside the flowing text: a .docx footer has no anchor.
      expect(extraction).not.toContain('Confidentiality');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

/**
 * `row.cells` repeats a merged cell for every column it spans, and a linked section's footer is its
 * predecessor's part. The text is unaffected, but a revision counted per hand-out would multiply.
 */
const DOCX_WITH_REPEATED_PARAGRAPHS_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
import docx
from docx.enum.section import WD_SECTION
from docx.oxml import parse_xml

W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
INSERTION = (f'<w:ins {W} w:id="{{}}" w:author="Alex Example" w:date="2026-08-28T10:00:00Z">'
             f'<w:r><w:t xml:space="preserve">{{}}</w:t></w:r></w:ins>')

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
document = docx.Document()
document.add_paragraph("Body.")

# One insertion inside a cell merged across two grid columns.
table = document.add_table(rows=1, cols=3)
merged = table.cell(0, 0).merge(table.cell(0, 1))
merged.paragraphs[0]._p.append(parse_xml(INSERTION.format(201, "merged cell insertion")))
table.cell(0, 2).text = "plain"

# One insertion in a footer, then two further sections that inherit that same footer part.
document.sections[0].footer.paragraphs[0]._p.append(parse_xml(INSERTION.format(202, "footer insertion")))
document.add_section(WD_SECTION.NEW_PAGE)
document.add_section(WD_SECTION.NEW_PAGE)
document.save(sys.argv[1])
`;

/** The paragraph breaks inside a cell are the author's: walking paragraphs must not reformat them. */
const DOCX_WITH_MULTI_PARAGRAPH_CELL_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
import docx

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
document = docx.Document()
document.add_paragraph("Body.")
table = document.add_table(rows=1, cols=2)
answer = table.cell(0, 0)
answer.text = "First point the interviewee made."
answer.add_paragraph("Second point, a separate thought entirely.")
table.cell(0, 1).text = "Systems"
document.save(sys.argv[1])
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('a table cell keeps the paragraph breaks its author wrote', () => {
  test('two paragraphs in one cell stay two lines, not one run-on line', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-cell-'));
    try {
      const documentPath = join(root, 'docs', 'Ops', 'Interview.docx');
      await Bun.write(join(root, 'fixture.py'), DOCX_WITH_MULTI_PARAGRAPH_CELL_FIXTURE_SCRIPT);
      const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
      if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
      const extracted = Bun.spawnSync(
        [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/Interview.docx'],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
      const extraction = readFileSync(textPathIn(join(root, 'kb', '_extracted', 'Ops', 'Interview.docx')), 'utf8');

      expect(extraction).toContain('First point the interviewee made.\nSecond point, a separate thought entirely.');
      expect(extraction).not.toContain('First point the interviewee made. Second point');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('a revision is recorded once however often its paragraph is handed out', () => {
  test('a merged cell and three linked sections contribute one insertion each', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-repeated-'));
    try {
      const documentPath = join(root, 'docs', 'Ops', 'Repeated.docx');
      await Bun.write(join(root, 'fixture.py'), DOCX_WITH_REPEATED_PARAGRAPHS_FIXTURE_SCRIPT);
      const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
      if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
      const extracted = Bun.spawnSync(
        [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/Repeated.docx'],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
      const extractionFolder = join(root, 'kb', '_extracted', 'Ops', 'Repeated.docx');
      const sidecar = JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar;
      const extraction = readFileSync(textPathIn(extractionFolder), 'utf8');

      expect(sidecar.trackedChanges?.insertions.map((insertion) => insertion.text)).toEqual([
        'merged cell insertion',
        'footer insertion',
      ]);
      expect(sidecar.footers).toEqual(['[proposed change — Alex Example, 2026-08-28] footer insertion']);
      // The emitted text still repeats a merged cell once per spanned column; only the revision count is deduplicated.
      expect(extraction.match(/merged cell insertion/g)).toHaveLength(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// Ranking the picture flag: decoration or content (extractor v5).

/** One wordmark placed identically on every slide, plus one screenshot-sized picture on the last slide only. */
const TEMPLATE_LOGO_FIXTURE_SCRIPT = `
import base64, sys
from pathlib import Path
from pptx import Presentation
from pptx.util import Inches

ONE_PIXEL_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
)
destination = Path(sys.argv[1])
destination.parent.mkdir(parents=True, exist_ok=True)
image_path = destination.parent / "mark.png"
image_path.write_bytes(ONE_PIXEL_PNG)

presentation = Presentation()
blank = presentation.slide_layouts[6]
for slide_number in range(1, 5):
    slide = presentation.slides.add_slide(blank)
    textbox = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(8), Inches(2))
    textbox.text_frame.text = "Paragraph %d of a healthy text layer, long enough to be nobody's near-empty page." % slide_number
    # The wordmark: identical box on every slide, a fraction of a percent of the area.
    slide.shapes.add_picture(str(image_path), Inches(0.3), Inches(7.0), Inches(0.5), Inches(0.2))
    if slide_number == 4:
        # And on the last slide only, the thing the text layer is not carrying.
        slide.shapes.add_picture(str(image_path), Inches(0.5), Inches(1.5), Inches(9.0), Inches(5.0))
presentation.save(str(destination))
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py ranks the picture flag rather than suppressing it', () => {
  const buildDeckWithTemplateLogo = async (): Promise<{ root: string; sidecar: ExtractionSidecar }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-rank-'));
    const documentPath = join(root, 'docs', 'Decks', 'Branded.pptx');
    await Bun.write(join(root, 'fixture.py'), TEMPLATE_LOGO_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture deck failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Decks/Branded.pptx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    return {
      root,
      sidecar: JSON.parse(readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', 'Decks', 'Branded.pptx')), 'utf8')) as ExtractionSidecar,
    };
  };

  test('keeps `picture` on every slide that holds one, ranking and never removing', async () => {
    const { root, sidecar } = await buildDeckWithTemplateLogo();
    try {
      // `flags` is unchanged, so a reader that only knows flags reads this sidecar as before.
      for (const unit of sidecar.units) expect(unit.flags).toContain('picture');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('demotes the slides whose only picture is the wordmark, and keeps the one that is not', async () => {
    const { root, sidecar } = await buildDeckWithTemplateLogo();
    try {
      expect(sidecar.units.map((unit) => unit.layoutRiskPriority)).toEqual(['low', 'low', 'low', 'high']);
      expect(sidecar.units.map((unit) => unit.templatePictures)).toEqual([1, 1, 1, 1]);
      expect(sidecar.units[3]?.pictures).toBe(2);
      expect(sidecar.units[3]?.pictureCoverage).toBeGreaterThan(0.4);
      expect(sidecar.units[0]?.pictureCoverage).toBeLessThan(0.01);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('ranks the slides into a queue a reader can work top-down', async () => {
    const { root, sidecar } = await buildDeckWithTemplateLogo();
    try {
      expect(layoutRiskAnchorsOf(sidecar).map((entry) => [entry.anchor, entry.priority])).toEqual([
        ['slide 4', 'high'],
        ['slide 1', 'low'],
        ['slide 2', 'low'],
        ['slide 3', 'low'],
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('an unmeasured picture is not furniture', () => {
  // Unmeasurable coverage must not arrive as 0.0 and be classified furniture: demotion rests on positive evidence.
  test.skipIf(!PYTHON_IS_AVAILABLE)('coverage None never demotes, and still reports as null', () => {
    const probe = `
import importlib.util, json, sys
sys.argv = ["extract.py", "--docs-root", "/tmp", "--kb-root", "/tmp"]
spec = importlib.util.spec_from_file_location("extract", ${JSON.stringify(EXTRACT_SCRIPT)})
extract = importlib.util.module_from_spec(spec)
try:
    spec.loader.exec_module(extract)
except SystemExit:
    pass

def rank(placements_per_unit):
    extraction = extract.Extraction("", anchor_unit="page")
    for page_number, placements in enumerate(placements_per_unit, 1):
        extraction.add_unit(f"page {page_number}", 500, pictures=len(placements), picture_placements=placements)
    extraction.rank_layout_risk()
    return [
        [unit["layoutRiskPriority"], unit["pictureCoverage"], unit["templatePictures"]]
        for unit in extraction.units
    ]

print(json.dumps({
    "unmeasured": rank([[("object 5", None)]] * 4),
    "measuredLarge": rank([[("object 5", 0.85)]] * 4),
    "measuredOrnament": rank([[("object 9", 0.004)]] * 4),
}))
`;
    const run = Bun.spawnSync([VENV_PYTHON, '-c', probe], { stdout: 'pipe', stderr: 'pipe' });
    expect(run.stderr.toString(), 'the probe must run cleanly').toBe('');
    const ranked = JSON.parse(run.stdout.toString());

    // Reported as null, so it cannot be mistaken for a picture covering none of its page.
    for (const [priority, coverage, templatePictures] of ranked.unmeasured) {
      expect(priority, 'an unmeasurable picture must not be demoted to furniture').toBe('medium');
      expect(coverage, 'unknown coverage is null, not 0').toBeNull();
      expect(templatePictures).toBe(0);
    }
    for (const [priority] of ranked.measuredLarge) expect(priority).toBe('high');
    for (const [priority, , templatePictures] of ranked.measuredOrnament) {
      expect(priority, 'a measured, small, recurring picture is still furniture').toBe('low');
      expect(templatePictures).toBe(1);
    }
  });
});

describe('layoutRiskAnchorsOf keeps unknown coverage distinguishable', () => {
  test('null survives the projection; a pre-v5 absence still reads as 0', () => {
    const sidecar = {
      schemaVersion:    1,
      extractorVersion: 5,
      extension:        '.pdf',
      anchors:          { unit: 'page', count: 2 },
      units:            [
        {
          anchor:             'page 1',
          textCharacters:     500,
          charts:             0,
          pictures:           1,
          diagrams:           0,
          tables:             0,
          flags:              ['picture' as const],
          pictureCoverage:    null,
          templatePictures:   0,
          layoutRiskPriority: 'medium' as const,
        },
        {
          anchor:             'page 2',
          textCharacters:     500,
          charts:             0,
          pictures:           1,
          diagrams:           0,
          tables:             0,
          flags:              ['picture' as const],
          templatePictures:   0,
          layoutRiskPriority: 'medium' as const,
        },
      ],
      tables: [],
    };
    const [unmeasured, preV5] = layoutRiskAnchorsOf(sidecar as never);
    expect(unmeasured?.pictureCoverage, 'v5 null must not collapse to 0').toBeNull();
    expect(preV5?.pictureCoverage, 'a pre-v5 absence keeps reading as 0').toBe(0);
  });
});

// Grouped pptx pictures resolve into slide coordinates (extractor v6).

/**
 * Every slide's wordmark is grouped with its strapline, and the last slide adds a figure grouped
 * with its caption, the group resized so the picture's child-space box is a fraction of what shows.
 */
const GROUPED_PICTURE_FIXTURE_SCRIPT = `
import base64, sys
from pathlib import Path
from pptx import Presentation
from pptx.util import Inches

ONE_PIXEL_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
)
destination = Path(sys.argv[1])
destination.parent.mkdir(parents=True, exist_ok=True)
image_path = destination.parent / "mark.png"
image_path.write_bytes(ONE_PIXEL_PNG)

presentation = Presentation()  # 10 x 7.5 inches = 75 square inches per slide
blank = presentation.slide_layouts[6]
for slide_number in range(1, 5):
    slide = presentation.slides.add_slide(blank)
    body = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(8), Inches(2))
    body.text_frame.text = "Paragraph %d of a healthy text layer, long enough to be nobody's near-empty page." % slide_number
    # The wordmark, grouped with its strapline and stamped in the same place on every slide.
    wordmark = slide.shapes.add_picture(str(image_path), Inches(0.3), Inches(7.0), Inches(0.5), Inches(0.2))
    strapline = slide.shapes.add_textbox(Inches(0.9), Inches(7.0), Inches(2.0), Inches(0.2))
    strapline.text_frame.text = "Example Agency"
    slide.shapes.add_group_shape([wordmark, strapline])
    if slide_number == 4:
        # And on the last slide only: the figure the text layer is not carrying, grouped with its
        # caption and then scaled up, which is how PowerPoint records a group a reader dragged
        # larger — the group's own extent grows while its child window (chExt) stays put.
        figure = slide.shapes.add_picture(str(image_path), Inches(1.0), Inches(1.0), Inches(3.0), Inches(1.2))
        caption = slide.shapes.add_textbox(Inches(1.0), Inches(2.4), Inches(3.0), Inches(0.4))
        caption.text_frame.text = "Figure 1"
        group = slide.shapes.add_group_shape([figure, caption])
        group.width = group.width * 2
        group.height = group.height * 2
presentation.save(str(destination))
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('a grouped pptx picture is measured where the reader sees it', () => {
  const buildDeckWithGroupedPictures = async (): Promise<{ root: string; sidecar: ExtractionSidecar }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-group-'));
    const documentPath = join(root, 'docs', 'Decks', 'Grouped.pptx');
    await Bun.write(join(root, 'fixture.py'), GROUPED_PICTURE_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture deck failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Decks/Grouped.pptx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    return {
      root,
      sidecar: JSON.parse(readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', 'Decks', 'Grouped.pptx')), 'utf8')) as ExtractionSidecar,
    };
  };

  test('a grouped figure reaches `high`, and a grouped wordmark is still furniture', async () => {
    const { root, sidecar } = await buildDeckWithGroupedPictures();
    try {
      expect(sidecar.units.map((unit) => unit.layoutRiskPriority)).toEqual(['low', 'low', 'low', 'high']);
      expect(sidecar.units.map((unit) => unit.templatePictures)).toEqual([1, 1, 1, 1]);
      expect(sidecar.units[3]?.pictures).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the group\'s scale is composed, not ignored: 3.0 x 1.2 in a doubled group covers 19%', async () => {
    const { root, sidecar } = await buildDeckWithGroupedPictures();
    try {
      // 3.0 x 1.2 in, group scaled 2x: 6.0 x 2.4 of a 10 x 7.5 slide = 19.2%. Reading the child box as a
      // slide box gives 4.8%, below SUBSTANTIAL_PICTURE_COVERAGE.
      expect(sidecar.units[3]?.pictureCoverage).toBeCloseTo(0.192, 3);
      expect(sidecar.units[0]?.pictureCoverage).toBeCloseTo(0.0013, 4);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('reading a deck never writes into it: the group\'s transform is read, not get-or-added', async () => {
    const { root } = await buildDeckWithGroupedPictures();
    try {
      const documentPath = join(root, 'docs', 'Decks', 'Grouped.pptx');
      const before = Bun.hash(await Bun.file(documentPath).arrayBuffer()).toString();
      const extracted = Bun.spawnSync(
        [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Decks/Grouped.pptx'],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      expect(extracted.exitCode).toBe(0);
      const after = Bun.hash(await Bun.file(documentPath).arrayBuffer()).toString();
      // `CT_GroupShape.chOff` / `.chExt` are get-or-add accessors that would write into the document.
      expect(after, 'extraction must not modify the document it reads').toBe(before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});


// Cell comments: the only thing a workbook says that nothing else can ever recover (extractor v9).

/**
 * Written by hand with `zipfile`: openpyxl in read-only mode binds neither comment form to cells.
 * Three traps, each from a real corpus:
 * - `sheet2.xml` is the first sheet: part names are not positional, only the `r:id` is.
 * - The threaded comment is mirrored as a legacy one (`tc=` + boilerplate); reporting both doubles it.
 * - One `tc=` comment names a thread the package lacks, so the drop is keyed on the id, not the prefix.
 */
const XLSX_WITH_COMMENTS_FIXTURE_SCRIPT = `
import sys, zipfile
from pathlib import Path

CONTENT_TYPES = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>"""

ROOT_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"""

WORKBOOK = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Portfolio Q4" sheetId="7" r:id="rIdB"/><sheet name="Oude notities" sheetId="2" r:id="rIdA"/></sheets>
</workbook>"""

WORKBOOK_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdA" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rIdB" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>"""

def sheet(cell, text):
    return """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="%s"/><sheetData>
<row r="%s"><c r="%s" t="inlineStr"><is><t>%s</t></is></c></row></sheetData></worksheet>""" % (cell, cell[1:], cell, text)

SHEET_RELS_LEGACY_ONLY = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/>
</Relationships>"""

SHEET_RELS_THREADED = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments2.xml"/>
<Relationship Id="rId3" Type="http://schemas.microsoft.com/office/2017/10/relationships/threadedComment" Target="../threadedComments/threadedComment1.xml"/>
</Relationships>"""

PERSONS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">
<person displayName="Example Alex (EXA-FIN)" id="{P1}" userId="aexample@example.test" providerId="AD"/>
<person displayName="Example Sam (EXA-OPS)" id="{P2}" userId="sexample@example.test" providerId="AD"/>
</personList>"""

THREADED = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">
<threadedComment ref="AV9" dT="2024-09-23T12:15:26.43" personId="{P1}"
 id="{T1}" done="1"><text>Capaciteit knelt, indien project Noord hogere prio heeft.</text></threadedComment>
<threadedComment ref="AV9" dT="2024-09-24T08:01:00.00" personId="{P2}" id="{T2}" parentId="{T1}"><text>Done</text></threadedComment>
</ThreadedComments>"""

BOILERPLATE = ("[Threaded comment]\\n\\nYour version of Excel allows you to read this threaded comment; however, any "
               "edits to it will get removed if the file is opened in a newer version of Excel. Learn more: "
               "https://go.microsoft.com/fwlink/?linkid=870924\\n\\nComment:\\n    ")

MIRROR = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<authors><author>tc={T1}</author><author>tc={ORPHAN}</author></authors>
<commentList>
<comment ref="AV9" authorId="0" shapeId="0"><text><t>%sCapaciteit knelt, indien project Noord hogere prio heeft.
Reply:
    Done</t></text></comment>
<comment ref="B4" authorId="1" shapeId="0"><text><t>%sDeze draad ontbreekt in het pakket.</t></text></comment>
</commentList></comments>""" % (BOILERPLATE, BOILERPLATE)

LEGACY = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<authors><author>Example Robin (EXA-HR)</author></authors>
<commentList><comment ref="F3" authorId="0" shapeId="0"><text>
<r><rPr><b/></rPr><t xml:space="preserve">Example Robin (EXA-HR):
</t></r><r><t xml:space="preserve">Vooral relevant voor grote programma's.</t></r></text></comment></commentList></comments>"""

def build(target, with_comments):
    target.parent.mkdir(parents=True, exist_ok=True)
    parts = {
        "[Content_Types].xml": CONTENT_TYPES,
        "_rels/.rels": ROOT_RELS,
        "xl/workbook.xml": WORKBOOK,
        "xl/_rels/workbook.xml.rels": WORKBOOK_RELS,
        "xl/worksheets/sheet1.xml": sheet("F3", "Notitieblad"),
        "xl/worksheets/sheet2.xml": sheet("A1", "Portfolio"),
    }
    if with_comments:
        parts.update({
            "xl/worksheets/_rels/sheet1.xml.rels": SHEET_RELS_LEGACY_ONLY,
            "xl/worksheets/_rels/sheet2.xml.rels": SHEET_RELS_THREADED,
            "xl/persons/person.xml": PERSONS,
            "xl/threadedComments/threadedComment1.xml": THREADED,
            "xl/comments1.xml": LEGACY,
            "xl/comments2.xml": MIRROR,
            "xl/drawings/vmlDrawing1.vml": "<xml></xml>",
        })
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, body in parts.items():
            archive.writestr(name, body)

build(Path(sys.argv[1]), True)
build(Path(sys.argv[2]), False)

# --- A workbook in which things go wrong, and have to say so -------------------------------------
# A spreadsheet is never rendered, so an empty "comments" is the only thing a reader will ever get.
# That makes "the part is corrupt" and "there are no comments" the same sidecar unless the failure
# is counted, which is what "commentsUnreadable" is for; and it makes a capped thread that stops
# mid-conversation indistinguishable from one that ended, which is what "repliesOmitted" is for.
REPLY_TEMPLATE = '<threadedComment ref="A1" dT="2025-01-%02dT00:00:00" personId="{P1}" id="{R%d}" parentId="{TC}"><text>reactie %d</text></threadedComment>'
CAPPED_REPLIES = "".join(REPLY_TEMPLATE % (index + 2, index, index) for index in range(25))
CAPPED_THREAD = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">
<threadedComment ref="A1" dT="2025-01-01T00:00:00" personId="{P1}" id="{TC}"><text>Waar eindigt deze draad?</text></threadedComment>
%s</ThreadedComments>""" % CAPPED_REPLIES

ORPHANED_BY_CORRUPTION = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<authors><author>tc={LOST}</author></authors>
<commentList><comment ref="C7" authorId="0" shapeId="0"><text><t>Alleen de spiegel is er nog.</t></text></comment>
</commentList></comments>"""

BROKEN_WORKBOOK = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Draad" sheetId="1" r:id="rId1"/><sheet name="Kapotte draad" sheetId="2" r:id="rId2"/><sheet name="Kapotte notities" sheetId="3" r:id="rId3"/></sheets>
</workbook>"""

def relationships(entries):
    body = "".join('<Relationship Id="%s" Type="%s" Target="%s"/>' % entry for entry in entries)
    return '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + body + "</Relationships>"

WORKSHEET_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"
COMMENTS_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments"
THREADED_TYPE = "http://schemas.microsoft.com/office/2017/10/relationships/threadedComment"

def build_broken(target):
    target.parent.mkdir(parents=True, exist_ok=True)
    parts = {
        "[Content_Types].xml": CONTENT_TYPES,
        "_rels/.rels": ROOT_RELS,
        "xl/workbook.xml": BROKEN_WORKBOOK,
        "xl/_rels/workbook.xml.rels": relationships([
            ("rId1", WORKSHEET_TYPE, "worksheets/sheet1.xml"),
            ("rId2", WORKSHEET_TYPE, "worksheets/sheet2.xml"),
            ("rId3", WORKSHEET_TYPE, "worksheets/sheet3.xml")]),
        "xl/worksheets/sheet1.xml": sheet("A1", "Draad"),
        "xl/worksheets/sheet2.xml": sheet("C7", "Kapot"),
        "xl/worksheets/sheet3.xml": sheet("B2", "Ook kapot"),
        "xl/worksheets/_rels/sheet1.xml.rels": relationships([("rId1", THREADED_TYPE, "../threadedComments/threadedComment1.xml")]),
        "xl/worksheets/_rels/sheet2.xml.rels": relationships([
            ("rId1", THREADED_TYPE, "../threadedComments/threadedComment2.xml"),
            ("rId2", COMMENTS_TYPE, "../comments2.xml")]),
        "xl/worksheets/_rels/sheet3.xml.rels": relationships([("rId1", COMMENTS_TYPE, "../comments3.xml")]),
        "xl/persons/person.xml": PERSONS,
        "xl/threadedComments/threadedComment1.xml": CAPPED_THREAD,
        "xl/threadedComments/threadedComment2.xml": "not xml at all",
        "xl/comments2.xml": ORPHANED_BY_CORRUPTION,
        "xl/comments3.xml": "<comments><unclosed>",
    }
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, body in parts.items():
            archive.writestr(name, body)

build_broken(Path(sys.argv[3]))

# --- A package that does not put its workbook where Excel does ------------------------------------
# OPC says the workbook part is whatever the root relationships call the officeDocument, and openpyxl
# reads such a package happily. Guessing "xl/workbook.xml" instead would report every one of them as
# carrying no comments at all — the false empty this whole field exists to avoid.
ELSEWHERE_CONTENT_TYPES = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/spreadsheet/book.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/spreadsheet/sheets/blad.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>"""

def build_elsewhere(target):
    target.parent.mkdir(parents=True, exist_ok=True)
    parts = {
        "[Content_Types].xml": ELSEWHERE_CONTENT_TYPES,
        "_rels/.rels": ROOT_RELS.replace("xl/workbook.xml", "spreadsheet/book.xml"),
        "spreadsheet/book.xml": """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Elders" sheetId="1" r:id="rId1"/></sheets></workbook>""",
        "spreadsheet/_rels/book.xml.rels": relationships([("rId1", WORKSHEET_TYPE, "sheets/blad.xml")]),
        "spreadsheet/sheets/blad.xml": sheet("F3", "Elders"),
        "spreadsheet/sheets/_rels/blad.xml.rels": relationships([("rId1", COMMENTS_TYPE, "../notities.xml")]),
        "spreadsheet/notities.xml": LEGACY,
    }
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, body in parts.items():
            archive.writestr(name, body)

build_elsewhere(Path(sys.argv[4]))
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py records the comments hung on a workbook\'s cells', () => {
  const buildWorkbookCorpus = async (): Promise<{
    root:       string;
    sidecar:    ExtractionSidecar;
    plain:      ExtractionSidecar;
    broken:     ExtractionSidecar;
    elsewhere:  ExtractionSidecar;
    extraction: string;
  }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-xlsx-comments-'));
    await Bun.write(join(root, 'fixture.py'), XLSX_WITH_COMMENTS_FIXTURE_SCRIPT);
    const workbookNames = ['Notes.xlsx', 'Plain.xlsx', 'Broken.xlsx', 'Elsewhere.xlsx'];
    const built = Bun.spawnSync(
      [VENV_PYTHON, join(root, 'fixture.py'), ...workbookNames.map((name) => join(root, 'docs', 'Ops', name))],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (built.exitCode !== 0) throw new Error(`fixture workbook failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON,
        EXTRACT_SCRIPT,
        '--docs-root',
        join(root, 'docs'),
        '--kb-root',
        join(root, 'kb'),
        ...workbookNames.map((name) => `Ops/${name}`)],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const sidecarOf = (name: string): ExtractionSidecar =>
      JSON.parse(readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', 'Ops', name)), 'utf8')) as ExtractionSidecar;
    return {
      root,
      sidecar:    sidecarOf('Notes.xlsx'),
      plain:      sidecarOf('Plain.xlsx'),
      broken:     sidecarOf('Broken.xlsx'),
      elsewhere:  sidecarOf('Elsewhere.xlsx'),
      extraction: readFileSync(textPathIn(join(root, 'kb', '_extracted', 'Ops', 'Notes.xlsx')), 'utf8'),
    };
  };

  test('a thread reaches the sidecar with its author, its date, its cell and its replies', async () => {
    const { root, sidecar } = await buildWorkbookCorpus();
    try {
      const thread = (sidecar.comments ?? []).find((comment) => comment.cell === 'AV9' && comment.source === 'threaded');
      expect(thread).toBeDefined();
      // Only `xl/persons/person.xml` turns the comment's author GUID into a name.
      expect(thread?.author).toBe('Example Alex (EXA-FIN)');
      expect(thread?.date).toBe('2024-09-23T12:15:26.43');
      expect(thread?.text).toBe('Capaciteit knelt, indien project Noord hogere prio heeft.');
      expect(thread?.replies).toEqual([
        { author: 'Example Sam (EXA-OPS)', date: '2024-09-24T08:01:00.00', text: 'Done' },
      ]);
      // Anchored as `units[].anchor` spells a worksheet, following the `r:id` rather than the part name.
      expect(thread?.anchor).toBe('sheet Portfolio Q4');
      const legacy = (sidecar.comments ?? []).find((comment) => comment.cell === 'F3');
      expect(legacy?.anchor).toBe('sheet Oude notities');
      expect(legacy?.source).toBe('legacy');
      expect(legacy?.author).toBe('Example Robin (EXA-HR)');
      // A legacy comment carries no timestamp in the format at all.
      expect(legacy?.date).toBe('');
      expect(legacy?.replies).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the legacy mirror of a threaded comment is not a second comment', async () => {
    const { root, sidecar } = await buildWorkbookCorpus();
    try {
      const comments = sidecar.comments ?? [];
      expect(comments.filter((comment) => comment.cell === 'AV9')).toHaveLength(1);
      expect(comments.some((comment) => comment.author.startsWith('tc={T1}'))).toBe(false);
      expect(comments.find((comment) => comment.cell === 'AV9')?.text).not.toContain('[Threaded comment]');
      const orphan = comments.find((comment) => comment.cell === 'B4');
      expect(orphan?.text).toContain('Deze draad ontbreekt in het pakket.');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the comments change nothing about the emitted text, and silence is never the answer', async () => {
    const {
      root, sidecar, plain, extraction 
    } = await buildWorkbookCorpus();
    try {
      // Comments must not reach the `.txt`, where they would read as the sheet's own assertions.
      expect(extraction).toContain('Portfolio');
      expect(extraction).not.toContain('Capaciteit knelt');
      expect(extraction).not.toContain('Vooral relevant voor grote');
      expect(extraction).not.toContain('[Threaded comment]');
      expect(plain.comments).toEqual([]);
      expect(plain.commentsOmitted).toBe(0);
      expect(plain.commentsUnreadable).toBe(0);
      expect(sidecar.commentsOmitted).toBe(0);
      expect(sidecar.commentsUnreadable).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a thread cut off by the reply cap says how much of it is missing', async () => {
    const { root, broken } = await buildWorkbookCorpus();
    try {
      const thread = (broken.comments ?? []).find((comment) => comment.cell === 'A1');
      // Excel appends, so what a capped thread loses is its latest posts — often the resolution.
      expect(thread?.replies).toHaveLength(20);
      expect(thread?.repliesOmitted).toBe(5);
      expect(thread?.replies?.at(-1)?.text).toBe('reactie 19');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a comment part that cannot be read is counted, never spelled as "no comments"', async () => {
    const { root, broken } = await buildWorkbookCorpus();
    try {
      // Without this count a corrupt package and a workbook with no notes are the same sidecar.
      expect(broken.commentsUnreadable).toBe(2);
      // A part that failed produced no ids, so the mirror of its lost thread is kept.
      expect((broken.comments ?? []).find((comment) => comment.cell === 'C7')?.text)
        .toContain('Alleen de spiegel is er nog.');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the workbook part is found through the package relationships, not guessed at xl/workbook.xml', async () => {
    const { root, elsewhere } = await buildWorkbookCorpus();
    try {
      // OPC names the workbook part in the root relationships; guessing the conventional path would miss it.
      expect(elsewhere.commentsUnreadable).toBe(0);
      expect((elsewhere.comments ?? []).map((comment) => comment.anchor)).toEqual(['sheet Elders']);
      expect((elsewhere.comments ?? [])[0]?.author).toBe('Example Robin (EXA-HR)');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

});

// Hidden slides: the one thing that makes `page-N.png` a different slide than `slide N`.

/**
 * Five slides, two hidden or none. python-pptx cannot hide a slide, so the attribute is set by hand:
 * `show="0"` as PowerPoint writes it, `show="false"` as the schema permits.
 */
const DECK_WITH_HIDDEN_SLIDES_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
from pptx import Presentation
from pptx.util import Inches

hide_two = sys.argv[2] == "hide"
Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
presentation = Presentation()
blank = presentation.slide_layouts[6]
for slide_number in range(1, 6):
    slide = presentation.slides.add_slide(blank)
    box = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(8), Inches(2))
    box.text_frame.text = "Body of slide %d, long enough not to read as a near-empty page." % slide_number
    if hide_two and slide_number == 2:
        slide._element.set("show", "0")
    if hide_two and slide_number == 4:
        slide._element.set("show", "false")
presentation.save(sys.argv[1])
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py records which slides a deck hides', () => {
  const buildDeck = async (hiding: 'hide' | 'show'): Promise<{ root: string; sidecar: ExtractionSidecar; extraction: string }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-hidden-'));
    const documentPath = join(root, 'docs', 'Decks', 'Half shown.pptx');
    await Bun.write(join(root, 'fixture.py'), DECK_WITH_HIDDEN_SLIDES_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath, hiding], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture deck failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Decks/Half shown.pptx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const extractionFolder = join(root, 'kb', '_extracted', 'Decks', 'Half shown.pptx');
    return {
      root,
      sidecar:    JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar,
      extraction: readFileSync(textPathIn(extractionFolder), 'utf8'),
    };
  };

  test('every slide gets the page a converter will really emit for it, and a hidden one gets none', async () => {
    const { root, sidecar } = await buildDeck('hide');
    try {
      // Slides 3 and 5 render as pages 2 and 3.
      expect(sidecar.units.map((unit) => [unit.anchor, unit.hidden, unit.renderedPage])).toEqual([
        ['slide 1', false, 1],
        ['slide 2', true,  null],
        ['slide 3', false, 2],
        ['slide 4', true,  null],
        ['slide 5', false, 3],
      ]);
      expect(sidecar.anchors.count).toBe(5);
      expect(sidecar.units.filter((unit) => unit.hidden === false)).toHaveLength(3);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a hidden slide is still extracted, still an anchor, and says so in the text', async () => {
    const { root, sidecar, extraction } = await buildDeck('hide');
    try {
      // The notice in the flowing text is deliberate: a card author works from the `.txt`. The cost is
      // English scaffolding words entering the BM25 index once per hidden slide.
      expect(extraction).toContain('=== Slide 2 ===');
      expect(extraction).toContain('Body of slide 2');
      expect(extraction).toContain('Body of slide 4');
      // `SLIDE_MARKER` is `$`-anchored: a notice inside the marker would drop the slide from the anchor universe.
      expect(extraction).not.toContain('=== Slide 2 (hidden)');
      expect(extraction).not.toContain('show=');
      expect(extraction).toContain('=== Slide 2 ===\n[hidden slide');
      expect(extraction.match(/^\[hidden slide/gm) ?? []).toHaveLength(2);
      expect(sidecar.anchors.count).toBe(anchorUniverseOfExtraction(extraction).highestNumber);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a deck that hides nothing says so, and gets the identity mapping', async () => {
    // `hidden: false` everywhere is "looked, found none" — different from the absent key below.
    const { root, sidecar } = await buildDeck('show');
    try {
      expect(sidecar.units.map((unit) => unit.hidden)).toEqual([false, false, false, false, false]);
      expect(sidecar.units.map((unit) => unit.renderedPage)).toEqual([1, 2, 3, 4, 5]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a PDF carries neither key, because a page is a page and this extractor does not look', async () => {
    // Absent rather than defaulted: only a deck's own file states that part of it is not shown.
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-hidden-pdf-'));
    try {
      await Bun.write(join(root, 'docs', 'Reports', 'Blank tail.pdf'), threePageMostlyBlankPdf());
      const extracted = Bun.spawnSync(
        [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Reports/Blank tail.pdf'],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
      const sidecar = JSON.parse(
        readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', 'Reports', 'Blank tail.pdf')), 'utf8'),
      ) as ExtractionSidecar;
      for (const unit of sidecar.units) {
        expect(unit).not.toHaveProperty('hidden');
        expect(unit).not.toHaveProperty('renderedPage');
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// The high/medium/low semantics are prose in three places and nothing compiles them together.

describe('every place that defines the layout-risk semantics states the same two carve-outs', () => {
  // `_layout_risk_priority`'s docstring, the `LayoutRiskPriority` doc and the Cards prompt each define
  // the priorities; this checks that the two claims a consumer acts on are present in all three, not
  // that the prose is right. Each source is flattened first: comment markers and wrapping split phrases.
  const flatten = (source: string) => source.replace(/^[ \t]*[*#]+[ \t]?/gm, ' ').replace(/\s+/g, ' ');
  // Sliced rather than searched file-wide: `py/extract.py` mentions vector art elsewhere.
  const pythonSource = readFileSync(EXTRACT_SCRIPT, 'utf8');
  const typescriptSource = readFileSync(libraryModulePath('content/extraction/ExtractionMeta.ts'), 'utf8');
  const workflowSource = readFileSync(join(TOOL_ROOT, 'skill', 'process-batch.workflow.js'), 'utf8');
  const rankingDocstringStart = pythonSource.indexOf('def _layout_risk_priority');
  const priorityTypeStart = typescriptSource.indexOf('How much of a reader\'s attention one unit has earned');
  // A prompt is its template literal plus its turn plan in `buildCardTurnPlan`, which are not adjacent;
  // both are sliced, so a carve-out elsewhere in the file cannot satisfy the pin.
  const cardsPromptStart = workflowSource.indexOf('Write the summary card for ONE document.');
  const cardTurnPlanStart = workflowSource.indexOf('function buildCardTurnPlan(');
  // Ends at the next top-level declaration or its docblock.
  const endOfDeclarationHolding = (position: number): number => {
    const nextDeclarations = ['\nfunction ', '\nconst ', '\n/**', '\nlog(']
      .map((marker) => workflowSource.indexOf(marker, position + 1))
      .filter((index) => index > -1);
    return nextDeclarations.length ? Math.min(...nextDeclarations) : workflowSource.length;
  };

  test('all three blocks are still findable where this pin looks for them', () => {
    for (const [what, position] of [
      ['`_layout_risk_priority` in py/extract.py', rankingDocstringStart],
      ['the `LayoutRiskPriority` doc in lib/content/extraction/ExtractionMeta.ts', priorityTypeStart],
      ['the Cards prompt in process-batch.workflow.js', cardsPromptStart],
      ['`buildCardTurnPlan` in process-batch.workflow.js', cardTurnPlanStart],
    ] as const) {
      expect(position, `${what} moved — this pin is now checking nothing`).toBeGreaterThan(-1);
    }
  });

  const sources: Record<string, string> = {
    'py/extract.py (_layout_risk_priority)': flatten(
      pythonSource.slice(rankingDocstringStart, pythonSource.indexOf('\nclass ', rankingDocstringStart)),
    ),
    'lib/content/extraction/ExtractionMeta.ts (LayoutRiskPriority)': flatten(
      typescriptSource.slice(priorityTypeStart, typescriptSource.indexOf('export type LayoutRiskPriority', priorityTypeStart)),
    ),
    'skill/process-batch.workflow.js (Cards prompt)': flatten(
      `${workflowSource.slice(cardTurnPlanStart, endOfDeclarationHolding(cardTurnPlanStart))}\n`
        + workflowSource.slice(cardsPromptStart, endOfDeclarationHolding(cardsPromptStart)),
    ),
  };

  /**
   * The carve-out as a phrase, because "vector" alone appears in every block anyway. `[^.]` keeps the
   * match inside one sentence, so an explanation next to the statement cannot stand in for it.
   */
  const CARVE_OUT_PHRASE = /(vector-drawn content|drawn as vector art)[^.]{0,60}carries (no flag|none)/i;

  for (const [name, source] of Object.entries(sources)) {
    test(`${name} says a low-ranked unit is not a cleared page`, () => {
      expect(
        /\blow\b/i.test(source) && /(the page is safe|a clearance)/i.test(source),
        'a consumer that reads `low` as \'this page is fine\' skips the page. Every definition must deny it.',
      ).toBe(true);
    });

    test(`${name} states that vector-drawn content carries no flag at all`, () => {
      expect(
        CARVE_OUT_PHRASE.test(source),
        'the measured gap: a chart drawn as vector art is invisible to every flag, so `low` and `none` ' +
          'mean \'nothing was detected\', not \'nothing is there\'. A definition that omits it over-promises.',
      ).toBe(true);
    });
  }
});

// Spreadsheets: what a workbook hides, and what its numbers mean.

/**
 * Each thing the `.txt` cannot say about a workbook — which is never rendered, so this extraction is
 * its only record — plus the negatives: `General` is no mask, a date column is already converted, a
 * column whose masks disagree has none, and a missing row or cell must still pad like openpyxl.
 */
const XLSX_WITH_HIDDEN_AND_FORMATS_FIXTURE_SCRIPT = `
import sys
from datetime import date
from pathlib import Path
import openpyxl

EURO = '_ "€"\\\\ * #,##0_ ;_ "€"\\\\ * \\\\-#,##0_ ;_ "€"\\\\ * "-"??_ ;_ @_ '

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
workbook = openpyxl.Workbook()
plan = workbook.active
plan.title = "Plan"

plan["A1"], plan["B1"], plan["C1"] = "Team", "Budget", "Aandeel"
plan["D1"], plan["E1"], plan["F1"] = "Startdatum", "Notitie", "Gemengd"

for row_index, (team, budget, share, start, note) in enumerate([
    ("Noord", 187500.66666666666, 0.0685, date(2026, 1, 5), "live"),
    ("Oost", 98000.5, 0.12, date(2026, 2, 9), "live"),
], start=2):
    plan.cell(row=row_index, column=1, value=team)
    plan.cell(row=row_index, column=2, value=budget).number_format = EURO
    plan.cell(row=row_index, column=3, value=share).number_format = "0%"
    plan.cell(row=row_index, column=4, value=start).number_format = "dd-mm-yyyy"
    plan.cell(row=row_index, column=5, value=note)

# Rows 4-6 are last year's plan, hidden rather than deleted. Row 7 does not exist at all and row 8
# skips column B, so the padding of a sparse sheet is exercised by the emitted text.
for row_index, (team, budget, share) in enumerate([
    ("Oud plan A", 10000.0, 0.5), ("Oud plan B", 20000.0, 0.25), ("Oud plan C", 30000.0, 0.25),
], start=4):
    plan.cell(row=row_index, column=1, value=team)
    plan.cell(row=row_index, column=2, value=budget).number_format = EURO
    plan.cell(row=row_index, column=3, value=share).number_format = "0%"
    plan.row_dimensions[row_index].hidden = True
plan.row_dimensions[9].hidden = True
plan.cell(row=8, column=1, value="Na de gaten")
plan.cell(row=8, column=3, value=0.4).number_format = "0%"
plan.cell(row=9, column=1, value="Ook verborgen")

# A column whose numbers disagree: three per-cent cells and three unformatted ones.
for row_index in range(2, 5):
    plan.cell(row=row_index, column=6, value=0.1 * row_index).number_format = "0%"
for row_index in range(5, 8):
    plan.cell(row=row_index, column=6, value=float(row_index))

# E and F, the last two columns that hold anything. A hidden column is concealment only while
# there is something behind it; one hidden past the used range is Excel tidying away empty space.
plan.column_dimensions["E"].hidden = True
plan.column_dimensions["F"].hidden = True

old = workbook.create_sheet("Oud")
old["A1"] = "Dit blad is verborgen"
old.sheet_state = "hidden"

internal = workbook.create_sheet("Intern")
internal["A1"] = "Zeer verborgen"
internal.sheet_state = "veryHidden"

workbook.save(sys.argv[1])
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py records what a workbook hides and how it shows its numbers', () => {
  const buildWorkbookCorpus = async (): Promise<{ root: string; sidecar: ExtractionSidecar; extraction: string }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-xlsx-'));
    const documentPath = join(root, 'docs', 'Ops', 'Workbook.xlsx');
    await Bun.write(join(root, 'fixture.py'), XLSX_WITH_HIDDEN_AND_FORMATS_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/Workbook.xlsx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const extractionFolder = join(root, 'kb', '_extracted', 'Ops', 'Workbook.xlsx');
    return {
      root,
      sidecar:    JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar,
      extraction: readFileSync(textPathIn(extractionFolder), 'utf8'),
    };
  };

  const sheetNamed = (sidecar: ExtractionSidecar, name: string) =>
    (sidecar.spreadsheet?.sheets ?? []).find((sheet) => sheet.name === name);

  test('a sheet that is not on screen says so, and the marker above its rows still does not', async () => {
    const { root, sidecar, extraction } = await buildWorkbookCorpus();
    try {
      expect(sheetNamed(sidecar, 'Plan')?.state).toBe('visible');
      expect(sheetNamed(sidecar, 'Oud')?.state).toBe('hidden');
      expect(sheetNamed(sidecar, 'Intern')?.state).toBe('veryHidden');
      // The marker is a parsing contract with `Anchors.ts` and cannot carry the hidden state.
      expect(extraction).toContain('=== Sheet: Oud ===');
      expect(extraction).not.toContain('hidden)');
      // A worksheet's anchor is never null, so a null here would mean the lists drifted apart.
      expect((sidecar.spreadsheet?.sheets ?? []).map((sheet) => sheet.anchor))
        .toEqual(sidecar.units.map((unit) => unit.anchor as string));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('hidden rows and columns are named as ranges, and their rows still read as live ones', async () => {
    const { root, sidecar, extraction } = await buildWorkbookCorpus();
    try {
      const plan = sheetNamed(sidecar, 'Plan');
      expect(plan?.hiddenRows).toEqual([[4, 6], [9, 9]]);
      expect(plan?.hiddenRowCount).toBe(4);
      expect(plan?.hiddenRowRangesOmitted).toBe(0);
      expect(plan?.hiddenColumns).toEqual([['E', 'F']]);
      expect(plan?.hiddenColumnCount).toBe(2);
      expect(extraction).toContain('Oud plan A | 10000 | 0.5');
      expect(sheetNamed(sidecar, 'Oud')?.hiddenRows).toEqual([]);
      expect(sheetNamed(sidecar, 'Oud')?.hiddenRowCount).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a column of money and a column of per-cents carry their mask; the raw number stays in the text', async () => {
    const { root, sidecar, extraction } = await buildWorkbookCorpus();
    try {
      const formats = sheetNamed(sidecar, 'Plan')?.columnFormats ?? [];
      const euro = formats.find((format) => format.column === 'B');
      expect(euro?.kind).toBe('currency');
      expect(euro?.format).toContain('#,##0');
      expect(euro?.share).toBe(1);
      // Excel stores 0.0685 and shows 7%.
      expect(formats.find((format) => format.column === 'C')).toMatchObject({ kind: 'percentage', format: '0%' });
      expect(extraction).toContain('187500.6666666667');
      expect(extraction).toContain('| 0.0685 |');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('General, dates, text and a column that disagrees with itself claim no mask', async () => {
    const { root, sidecar, extraction } = await buildWorkbookCorpus();
    try {
      const columns = (sheetNamed(sidecar, 'Plan')?.columnFormats ?? []).map((format) => format.column);
      expect(columns).not.toContain('A');
      expect(columns).not.toContain('E');
      // Dates are resolved before the text is written, so warning about them would be noise.
      expect(columns).not.toContain('D');
      expect(extraction).toContain('2026-01-05 00:00:00');
      // Mixed per-cent and unformatted cells: naming the plurality would describe cells that do not carry it.
      expect(columns).not.toContain('F');
      expect((sheetNamed(sidecar, 'Plan')?.columnFormats ?? []).map((format) => format.format))
        .not.toContain('General');
      expect(columns).toEqual(['B', 'C']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the text changes only by the hidden notices, including where the sheet is sparse', async () => {
    const { root, extraction } = await buildWorkbookCorpus();
    try {
      // The search index and dense store are keyed on this text, so the padding of the private
      // streaming parser is pinned: row 7 is in no XML and row 8 has no B cell. Hidden sheets carry a
      // notice line; the marker lines are untouched (`SHEET_MARKER`'s capture is greedy).
      expect(extraction.split('\n')).toEqual([
        '=== Sheet: Plan ===',
        'Team | Budget | Aandeel | Startdatum | Notitie | Gemengd',
        'Noord | 187500.6666666667 | 0.0685 | 2026-01-05 00:00:00 | live | 0.2',
        'Oost | 98000.5 | 0.12 | 2026-02-09 00:00:00 | live | 0.3',
        'Oud plan A | 10000 | 0.5 |  |  | 0.4',
        'Oud plan B | 20000 | 0.25 |  |  | 5',
        'Oud plan C | 30000 | 0.25 |  |  | 6',
        ' |  |  |  |  | 7',
        'Na de gaten |  | 0.4',
        'Ook verborgen',
        '=== Sheet: Oud ===',
        '[hidden sheet — not shown when the workbook is opened]',
        'Dit blad is verborgen',
        '=== Sheet: Intern ===',
        '[very hidden sheet — reachable only from the VBA editor]',
        'Zeer verborgen',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

/**
 * Shaped like a real workbook rather than a fixture:
 * - banded rows alternate style ids with one mask, so masks are counted per cell, not per style;
 * - the sheet starts at B2, and `min_col`/`min_row` are hard-wired to 1 as openpyxl 3.1.5's
 *   `iter_rows()` resolves them — defaulting from the dimension would shift every value left;
 * - `<col min="7" max="16384" hidden="1"/>` hides empty space, not columns anybody took away.
 */
const XLSX_REAL_WORLD_SHAPES_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
import openpyxl
from openpyxl.styles import Border, Side

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
workbook = openpyxl.Workbook()
sheet = workbook.active
sheet.title = "Banden"

# Nothing in column A and nothing in row 1: the sheet's dimension starts at B2.
sheet["B2"], sheet["C2"], sheet["D2"] = "Team", "Budget", "Aandeel"
for row_index, (team, budget, share) in enumerate([
    ("Noord", 1000.0, 0.1), ("Oost", 2000.0, 0.2),
    ("Zuid", 3000.0, 0.3), ("West", 4000.0, 0.4),
], start=3):
    sheet.cell(row=row_index, column=2, value=team)
    budget_cell = sheet.cell(row=row_index, column=3, value=budget)
    budget_cell.number_format = '"€"#,##0'
    share_cell = sheet.cell(row=row_index, column=4, value=share)
    share_cell.number_format = "0%"
    # Banding: every other row carries a border, which is a second style id over one mask.
    if row_index % 2 == 1:
        budget_cell.border = share_cell.border = Border(left=Side(style="thin"))

# Hidden, and past the last column that holds anything.
sheet.column_dimensions["G"].hidden = True
sheet.column_dimensions["H"].hidden = True
workbook.save(sys.argv[1])
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py reads a workbook shaped like a real one', () => {
  const buildWorkbookCorpus = async (): Promise<{ root: string; sidecar: ExtractionSidecar; extraction: string }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-xlsx-shapes-'));
    const documentPath = join(root, 'docs', 'Ops', 'Banden.xlsx');
    await Bun.write(join(root, 'fixture.py'), XLSX_REAL_WORLD_SHAPES_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/Banden.xlsx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const extractionFolder = join(root, 'kb', '_extracted', 'Ops', 'Banden.xlsx');
    return {
      root,
      sidecar:    JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar,
      extraction: readFileSync(textPathIn(extractionFolder), 'utf8'),
    };
  };

  test('a banded column carries the mask its cells agree on, not the one its styles do', async () => {
    const { root, sidecar } = await buildWorkbookCorpus();
    try {
      const formats = sidecar.spreadsheet?.sheets?.[0]?.columnFormats ?? [];
      // Two style ids down each column, one mask.
      expect(formats).toEqual([
        {
          column:       'C',
          format:       '"€"#,##0',
          kind:         'currency',
          numericCells: 4,
          share:        1,
        },
        {
          column:       'D',
          format:       '0%',
          kind:         'percentage',
          numericCells: 4,
          share:        1,
        },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a sheet whose used range starts at B2 still lands every value in its own column', async () => {
    const { root, extraction } = await buildWorkbookCorpus();
    try {
      // Guards the restated `_cells_by_row`: each line keeps its leading empty column.
      expect(extraction.split('\n')).toEqual([
        '=== Sheet: Banden ===',
        ' | Team | Budget | Aandeel',
        ' | Noord | 1000 | 0.1',
        ' | Oost | 2000 | 0.2',
        ' | Zuid | 3000 | 0.3',
        ' | West | 4000 | 0.4',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('columns hidden past the last one that holds anything are not counted as concealment', async () => {
    const { root, sidecar } = await buildWorkbookCorpus();
    try {
      // Hidden and empty columns are Excel tidying the space to the right, not hidden content.
      expect(sidecar.spreadsheet?.sheets?.[0]?.hiddenColumns).toEqual([]);
      expect(sidecar.spreadsheet?.sheets?.[0]?.hiddenColumnCount).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});


/**
 * Both PowerPoint comment shapes injected into the saved package (python-pptx models neither), plus
 * an uncommented deck and a Word file. Slide 2: two modern comments, one anchored to a text run in
 * shape 7 with a reply, one to the whole slide. Slide 3: the legacy shape, pinned by this test only.
 */
const DECK_WITH_COMMENTS_FIXTURE_SCRIPT = `
import shutil
import sys
import zipfile
from pathlib import Path

import docx
from pptx import Presentation
from pptx.util import Inches

docs_root = Path(sys.argv[1])
(docs_root / "Decks").mkdir(parents=True, exist_ok=True)
(docs_root / "Ops").mkdir(parents=True, exist_ok=True)

def build_deck(destination):
    presentation = Presentation()
    for title in ("Ambitie", "Capabilities", "Planning"):
        slide = presentation.slides.add_slide(presentation.slide_layouts[6])
        box = slide.shapes.add_textbox(Inches(1.0), Inches(1.0), Inches(6.0), Inches(1.0))
        box.text_frame.text = title
    presentation.save(str(destination))

# A deck nobody commented on, saved and left exactly as PowerPoint would write it.
build_deck(docs_root / "Decks" / "Quiet.pptx")
# A Word document: a format whose extractor does not look for comments at all.
plain = docx.Document()
plain.add_paragraph("De planning staat vast.")
plain.save(str(docs_root / "Ops" / "Plain.docx"))

reviewed = docs_root / "Decks" / "Reviewed.pptx"
build_deck(reviewed)
slide_ids = [slide.slide_id for slide in Presentation(str(reviewed)).slides]

P188 = "http://schemas.microsoft.com/office/powerpoint/2018/8/main"
PC = "http://schemas.microsoft.com/office/powerpoint/2013/main/command"
AC = "http://schemas.microsoft.com/office/drawing/2013/main/command"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
P = "http://schemas.openxmlformats.org/presentationml/2006/main"
AUTHOR_ONE = "{11111111-1111-1111-1111-111111111111}"
AUTHOR_TWO = "{22222222-2222-2222-2222-222222222222}"

def body(lines):
    paragraphs = "".join(f'<a:p><a:r><a:rPr lang="nl-NL"/><a:t>{line}</a:t></a:r></a:p>' for line in lines)
    return f'<p188:txBody xmlns:a="{A}"><a:bodyPr/><a:lstStyle/>{paragraphs}</p188:txBody>'

authors = (
    f'<p188:authorLst xmlns:p188="{P188}">'
    f'<p188:author id="{AUTHOR_ONE}" name="Example Kim (EXA-CF)" initials="KE"/>'
    f'<p188:author id="{AUTHOR_TWO}" name="Example Noor (EXA-AA)" initials="NE"/>'
    f'</p188:authorLst>')
modern = (
    f'<p188:cmLst xmlns:p188="{P188}" xmlns:a="{A}">'
    f'<p188:cm id="{{AAAA0001-0000-0000-0000-000000000001}}" authorId="{AUTHOR_ONE}"'
    f' created="2026-07-08T13:22:16.799">'
    f'<ac:txMkLst xmlns:ac="{AC}"><pc:docMk xmlns:pc="{PC}"/>'
    f'<pc:sldMk xmlns:pc="{PC}" cId="0" sldId="{slide_ids[1]}"/>'
    f'<ac:spMk id="7" creationId="{{00000000-0000-0000-0000-000000000000}}"/></ac:txMkLst>'
    f'<p188:pos x="3607594" y="288322"/>'
    f'<p188:replyLst><p188:reply id="{{BBBB0001-0000-0000-0000-000000000001}}"'
    f' authorId="{AUTHOR_TWO}" created="2026-07-08T13:45:12.434">'
    f'{body(["Eens, mits we de planning meenemen."])}</p188:reply></p188:replyLst>'
    f'{body(["Hier mis ik de onderbouwing.", "Graag kosten naast baten."])}</p188:cm>'
    f'<p188:cm id="{{AAAA0002-0000-0000-0000-000000000002}}" authorId="{AUTHOR_TWO}"'
    f' created="2026-07-08T15:12:13.635">'
    f'<pc:sldMkLst xmlns:pc="{PC}"><pc:docMk/><pc:sldMk cId="0" sldId="{slide_ids[1]}"/></pc:sldMkLst>'
    f'{body(["And automation."])}</p188:cm></p188:cmLst>')
legacy_authors = (
    f'<p:cmAuthorLst xmlns:p="{P}">'
    f'<p:cmAuthor id="0" name="Example Sam (EXA-PM)" initials="SE" lastIdx="1" clrIdx="0"/>'
    f'</p:cmAuthorLst>')
legacy = (
    f'<p:cmLst xmlns:p="{P}"><p:cm authorId="0" dt="2016-03-04T09:12:00" idx="1">'
    f'<p:pos x="1600" y="800"/><p:text>De planning klopt niet met Q3.</p:text>'
    f'</p:cm></p:cmLst>')

MS = "http://schemas.microsoft.com/office/2018/10/relationships"
OPENXML = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
staged = reviewed.with_suffix(".staged.pptx")
shutil.move(str(reviewed), str(staged))
with zipfile.ZipFile(staged) as original, zipfile.ZipFile(reviewed, "w", zipfile.ZIP_DEFLATED) as rebuilt:
    REWRITTEN = ("[Content_Types].xml", "ppt/_rels/presentation.xml.rels",
                 "ppt/slides/_rels/slide2.xml.rels", "ppt/slides/_rels/slide3.xml.rels")
    for item in original.infolist():
        data = original.read(item.filename)
        # Only those four parts are text: the package also carries a JPEG thumbnail, and decoding
        # every entry in order to rewrite four of them fails on it.
        if item.filename not in REWRITTEN:
            rebuilt.writestr(item, data)
            continue
        data = data.decode()
        if item.filename == "[Content_Types].xml":
            data = data.replace("</Types>",
                '<Override PartName="/ppt/authors.xml" ContentType="application/vnd.ms-powerpoint.authors+xml"/>'
                '<Override PartName="/ppt/comments/modernComment_2.xml" ContentType="application/vnd.ms-powerpoint.comments+xml"/>'
                '<Override PartName="/ppt/commentAuthors.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml"/>'
                '<Override PartName="/ppt/comments/comment3.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.comments+xml"/>'
                "</Types>")
        elif item.filename == "ppt/_rels/presentation.xml.rels":
            data = data.replace("</Relationships>",
                f'<Relationship Id="rIdAuthors" Type="{MS}/authors" Target="authors.xml"/>'
                f'<Relationship Id="rIdLegacyAuthors" Type="{OPENXML}/commentAuthors" Target="commentAuthors.xml"/>'
                "</Relationships>")
        elif item.filename == "ppt/slides/_rels/slide2.xml.rels":
            data = data.replace("</Relationships>",
                f'<Relationship Id="rIdComments" Type="{MS}/comments" Target="../comments/modernComment_2.xml"/>'
                "</Relationships>")
        elif item.filename == "ppt/slides/_rels/slide3.xml.rels":
            # The legacy shape states no slide of its own. This relationship is the ONLY thing that
            # says the comment belongs to slide 3.
            data = data.replace("</Relationships>",
                f'<Relationship Id="rIdComments" Type="{OPENXML}/comments" Target="../comments/comment3.xml"/>'
                "</Relationships>")
        rebuilt.writestr(item, data)
    rebuilt.writestr("ppt/authors.xml", authors)
    rebuilt.writestr("ppt/comments/modernComment_2.xml", modern)
    rebuilt.writestr("ppt/commentAuthors.xml", legacy_authors)
    rebuilt.writestr("ppt/comments/comment3.xml", legacy)
staged.unlink()
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py records the comments a deck was reviewed with', () => {
  const buildCommentedCorpus = async (): Promise<{
    root: string; reviewed: ExtractionSidecar; quiet: ExtractionSidecar; word: ExtractionSidecar; extraction: string;
  }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-comments-'));
    await Bun.write(join(root, 'fixture.py'), DECK_WITH_COMMENTS_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), join(root, 'docs')], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture deck failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON,
        EXTRACT_SCRIPT,
        '--docs-root',
        join(root, 'docs'),
        '--kb-root',
        join(root, 'kb'),
        'Decks/Reviewed.pptx',
        'Decks/Quiet.pptx',
        'Ops/Plain.docx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const sidecarAt = (...parts: string[]) =>
      JSON.parse(readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', ...parts)), 'utf8')) as ExtractionSidecar;
    return {
      root,
      reviewed:   sidecarAt('Decks', 'Reviewed.pptx'),
      quiet:      sidecarAt('Decks', 'Quiet.pptx'),
      word:       sidecarAt('Ops', 'Plain.docx'),
      extraction: readFileSync(textPathIn(join(root, 'kb', '_extracted', 'Decks', 'Reviewed.pptx')), 'utf8'),
    };
  };

  test('a modern comment reaches the sidecar with its slide, its author, its date and its thread', async () => {
    const { root, reviewed } = await buildCommentedCorpus();
    try {
      const [first] = reviewed.comments ?? [];
      // Resolved through `pc:sldMk/@sldId`, not the part's filename number.
      expect(first?.anchor).toBe('slide 2');
      expect(first?.shape).toBe(7);
      expect(first?.author).toBe('Example Kim (EXA-CF)');
      expect(first?.date).toBe('2026-07-08T13:22:16.799');
      expect(first?.text).toBe('Hier mis ik de onderbouwing.\nGraag kosten naast baten.');
      expect(first?.replies).toEqual([
        { author: 'Example Noor (EXA-AA)', date: '2026-07-08T13:45:12.434', text: 'Eens, mits we de planning meenemen.' },
      ]);
      expect(first?.replyCount).toBe(1);
      expect(first?.truncated).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the legacy shape is read too, and its slide comes from the relationship that owns it', async () => {
    const { root, reviewed } = await buildCommentedCorpus();
    try {
      // An unread legacy part would look like a deck nobody commented on.
      const legacy = (reviewed.comments ?? []).find((comment) => comment.author === 'Example Sam (EXA-PM)');
      expect(legacy?.anchor).toBe('slide 3');
      expect(legacy?.text).toBe('De planning klopt niet met Q3.');
      expect(legacy?.date).toBe('2016-03-04T09:12:00');
      // `p:pos` is a pin's position, not a shape, and the legacy shape has no threading.
      expect(legacy?.shape).toBeNull();
      expect(legacy?.replies).toEqual([]);
      expect(legacy?.replyCount).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a reply\'s words are never served as the comment\'s own', async () => {
    const { root, reviewed } = await buildCommentedCorpus();
    try {
      // A reply's `p188:txBody` shares its parent's name, so a descending walker would swap their texts.
      const texts = (reviewed.comments ?? []).map((comment) => comment.text);
      expect(texts).not.toContain('Eens, mits we de planning meenemen.');
      expect(texts).toContain('And automation.');
      const slideLevel = (reviewed.comments ?? []).find((comment) => comment.text === 'And automation.');
      expect(slideLevel?.shape).toBeNull();
      expect(slideLevel?.anchor).toBe('slide 2');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('none of the conversation reaches the emitted text', async () => {
    const { root, extraction } = await buildCommentedCorpus();
    try {
      // Comments stay out of the text, where a reviewer's doubt would read as the deck's own claim.
      expect(extraction).toContain('Capabilities');
      expect(extraction).not.toContain('onderbouwing');
      expect(extraction).not.toContain('And automation');
      expect(extraction).not.toContain('Q3');
      expect(extraction).not.toContain('Example Kim');
      expect(extraction).not.toContain('comment');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('an uncommented deck and an uncommented .docx both say `[]`', async () => {
    const {
      root, reviewed, quiet, word 
    } = await buildCommentedCorpus();
    try {
      expect(quiet.comments).toEqual([]);
      expect(quiet.commentsOmitted).toBe(0);
      expect(word.comments).toEqual([]);
      expect(word.commentsOmitted).toBe(0);
      expect(word.trackedChanges).toBeDefined();
      expect(reviewed.comments).toHaveLength(3);
      expect(reviewed.commentsOmitted).toBe(0);
      expect(reviewed.comments?.map((comment) => comment.anchor)).toEqual(['slide 2', 'slide 2', 'slide 3']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
/**
 * Charts on a visible sheet plotting a hidden one: a bar chart drawing from the hidden `Plotdata`,
 * and an untitled bubble chart from a sheet whose name carries an apostrophe. openpyxl writes the
 * chart namespace as the default namespace, where Excel prefixes it; tags are compared in Clark
 * notation, so both parse.
 */
const XLSX_WITH_CHARTS_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
import openpyxl
from openpyxl.chart import BarChart, BubbleChart, Reference, Series

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
workbook = openpyxl.Workbook()

overzicht = workbook.active
overzicht.title = "Overzicht"
overzicht["A1"] = "De grafiek hieronder tekent uit Plotdata"

plotdata = workbook.create_sheet("Plotdata")
plotdata["B1"], plotdata["C1"] = "Budget", "Risico"
for row_index, (team, budget, risk) in enumerate(
        [("Noord", 10, 1), ("Oost", 20, 2), ("Zuid", 30, 3)], start=2):
    plotdata.cell(row=row_index, column=1, value=team)
    plotdata.cell(row=row_index, column=2, value=budget)
    plotdata.cell(row=row_index, column=3, value=risk)
plotdata.sheet_state = "hidden"

bar = BarChart()
bar.title = "Budget per team"
bar.add_data(Reference(plotdata, min_col=2, min_row=1, max_row=4), titles_from_data=True)
bar.set_categories(Reference(plotdata, min_col=1, min_row=2, max_row=4))
overzicht.add_chart(bar, "E2")

# A sheet name carrying an apostrophe, which Excel quotes and doubles: 'Q1 ''26 cijfers'!$A$1:$A$3.
kwartaal = workbook.create_sheet("Q1 '26 cijfers")
for row_index, value in enumerate([1.0, 2.0, 3.0], start=1):
    kwartaal.cell(row=row_index, column=1, value=value)
    kwartaal.cell(row=row_index, column=2, value=value * 2)
    kwartaal.cell(row=row_index, column=3, value=value * 3)
# No title on this one: an untitled chart states null rather than borrowing an axis title.
bubble = BubbleChart()
bubble.series.append(Series(
    Reference(kwartaal, min_col=2, min_row=1, max_row=3),
    xvalues=Reference(kwartaal, min_col=1, min_row=1, max_row=3),
    zvalues=Reference(kwartaal, min_col=3, min_row=1, max_row=3)))
overzicht.add_chart(bubble, "E20")

leeg = workbook.create_sheet("Leeg")
leeg["A1"] = "Geen grafiek hier"
workbook.save(sys.argv[1])
`;

const XLSX_WITHOUT_CHARTS_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
import openpyxl

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
workbook = openpyxl.Workbook()
sheet = workbook.active
sheet.title = "Plan"
sheet["A1"], sheet["B1"] = "Team", "Budget"
sheet["A2"], sheet["B2"] = "Noord", 100
workbook.save(sys.argv[1])
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py records the ranges a workbook\'s charts plot', () => {
  const buildWorkbookCorpus = async (): Promise<{
    root: string; charted: ExtractionSidecar; plain: ExtractionSidecar; extraction: string;
  }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-xlsx-charts-'));
    await Bun.write(join(root, 'charted.py'), XLSX_WITH_CHARTS_FIXTURE_SCRIPT);
    await Bun.write(join(root, 'plain.py'), XLSX_WITHOUT_CHARTS_FIXTURE_SCRIPT);
    for (const [script, name] of [['charted.py', 'Grafieken.xlsx'], ['plain.py', 'Kaal.xlsx']] as const) {
      const built = Bun.spawnSync([VENV_PYTHON, join(root, script), join(root, 'docs', 'Ops', name)],
        { stdout: 'pipe', stderr: 'pipe' });
      if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
    }
    const extracted = Bun.spawnSync(
      [VENV_PYTHON,
        EXTRACT_SCRIPT,
        '--docs-root',
        join(root, 'docs'),
        '--kb-root',
        join(root, 'kb'),
        'Ops/Grafieken.xlsx',
        'Ops/Kaal.xlsx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const sidecarOf = (name: string) =>
      JSON.parse(readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', 'Ops', name)), 'utf8')) as ExtractionSidecar;
    return {
      root,
      charted:    sidecarOf('Grafieken.xlsx'),
      plain:      sidecarOf('Kaal.xlsx'),
      extraction: readFileSync(textPathIn(join(root, 'kb', '_extracted', 'Ops', 'Grafieken.xlsx')), 'utf8'),
    };
  };

  test('a chart states the sheet it sits on, its title, and the ranges it draws from', async () => {
    const { root, charted } = await buildWorkbookCorpus();
    try {
      const charts = charted.spreadsheet?.charts ?? [];
      expect(charts).toHaveLength(2);
      expect(charts.map((chart) => chart.anchor)).toEqual(['sheet Overzicht', 'sheet Overzicht']);
      // Every anchor a chart claims must exist, as `vkb lint` requires of citations.
      const anchors = new Set(charted.units.map((unit) => unit.anchor));
      for (const chart of charts) expect(anchors.has(chart.anchor)).toBe(true);
      expect(charts[0]!.title).toBe('Budget per team');
      expect(charts[0]!.references.map((reference) => [reference.role, reference.ref])).toEqual([
        ['name',       '\'Plotdata\'!B1'],
        ['categories', '\'Plotdata\'!$A$2:$A$4'],
        ['values',     '\'Plotdata\'!$B$2:$B$4'],
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the ranges join to a sheet the same sidecar reports as hidden', async () => {
    const { root, charted, extraction } = await buildWorkbookCorpus();
    try {
      // Without the references, the hidden-sheet signal would tell a reader to discount exactly the chart's data.
      const stateOf = (name: string | null) =>
        charted.spreadsheet?.sheets.find((sheet) => sheet.name === name)?.state;
      expect(stateOf('Plotdata')).toBe('hidden');
      for (const reference of charted.spreadsheet!.charts![0]!.references) {
        expect(reference.sheet).toBe('Plotdata');
        expect(stateOf(reference.sheet)).toBe('hidden');
      }
      expect(extraction).toContain('=== Sheet: Plotdata ===');
      expect(extraction).toContain('Noord | 10 | 1');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a quoted sheet name is unquoted for the join and left verbatim in the range', async () => {
    const { root, charted } = await buildWorkbookCorpus();
    try {
      const bubble = charted.spreadsheet!.charts![1]!;
      // An axis title is a `c:title` too and must not be borrowed.
      expect(bubble.title).toBeNull();
      expect(bubble.references.map((reference) => [reference.role, reference.ref])).toEqual([
        ['xValues',     '\'Q1 \'\'26 cijfers\'!$A$1:$A$3'],
        ['yValues',     '\'Q1 \'\'26 cijfers\'!$B$1:$B$3'],
        ['bubbleSizes', '\'Q1 \'\'26 cijfers\'!$C$1:$C$3'],
      ]);
      // A doubled apostrophe is one literal apostrophe; the unquoted name joins to `sheets[].name`.
      for (const reference of bubble.references) expect(reference.sheet).toBe('Q1 \'26 cijfers');
      expect(charted.spreadsheet?.sheets.map((sheet) => sheet.name)).toContain('Q1 \'26 cijfers');
      expect(new Set(bubble.references.map((reference) => reference.role)).size).toBe(3);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a workbook that draws nothing says so, and never that nothing looked', async () => {
    const { root, plain, charted } = await buildWorkbookCorpus();
    try {
      expect(plain.spreadsheet?.charts).toEqual([]);
      expect(plain.spreadsheet?.chartsOmitted).toBe(0);
      // A workbook is never rendered, so without this counter a corrupt chart part and no chart would read the same.
      expect(plain.spreadsheet?.chartsUnreadable).toBe(0);
      expect(charted.spreadsheet?.chartsUnreadable).toBe(0);
      expect(charted.spreadsheet?.chartsOmitted).toBe(0);
      expect(plain.spreadsheet?.sheets.map((sheet) => sheet.name)).toEqual(['Plan']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('no unit is flagged `chart`, and no priority is raised by one', async () => {
    const { root, charted } = await buildWorkbookCorpus();
    try {
      // Not flagged `chart`: the flag sends a reader to a rendered page, and a spreadsheet has none.
      const overzicht = charted.units.find((unit) => unit.anchor === 'sheet Overzicht');
      expect(overzicht?.charts).toBe(0);
      expect(overzicht?.flags).not.toContain('chart');
      expect(overzicht?.layoutRiskPriority).toBe('none');
      for (const unit of charted.units) expect(unit.flags).not.toContain('chart');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('none of it changes the emitted text', async () => {
    const { root, extraction } = await buildWorkbookCorpus();
    try {
      // Nothing a chart states may reach the text. The `[hidden sheet — …]` line is the hidden-state
      // notice every hidden sheet carries, not a chart leak.
      expect(extraction.split('\n')).toEqual([
        '=== Sheet: Overzicht ===',
        'De grafiek hieronder tekent uit Plotdata',
        '=== Sheet: Plotdata ===',
        '[hidden sheet — not shown when the workbook is opened]',
        ' | Budget | Risico',
        'Noord | 10 | 1',
        'Oost | 20 | 2',
        'Zuid | 30 | 3',
        '=== Sheet: Q1 \'26 cijfers ===',
        '1 | 2 | 3',
        '2 | 4 | 6',
        '3 | 6 | 9',
        '=== Sheet: Leeg ===',
        'Geen grafiek hier',
      ]);
      expect(extraction).not.toContain('Budget per team');
      expect(extraction).not.toContain('$A$2:$A$4');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

/**
 * Two chart parts openpyxl cannot produce: `chartEx1.xml`, the Excel 2016 waterfall/treemap/etc.
 * shape reached through a `chartEx` relationship, and `chart3.xml`, whose root is no chartSpace.
 * Each would otherwise drop out of `charts` while every counter said the list was complete.
 */
const XLSX_MODERN_AND_BROKEN_CHART_FIXTURE_SCRIPT = `
import sys, zipfile
from pathlib import Path
import openpyxl
from openpyxl.chart import BarChart, Reference

target = Path(sys.argv[1])
target.parent.mkdir(parents=True, exist_ok=True)
plain = target.with_suffix(".plain.xlsx")

workbook = openpyxl.Workbook()
overzicht = workbook.active
overzicht.title = "Overzicht"
overzicht["A1"] = "Twee grafieken die geen c-chart zijn"
plotdata = workbook.create_sheet("Plotdata")
plotdata["B1"] = "Budget"
for row_index, (team, budget) in enumerate([("Noord", 10), ("Oost", 20)], start=2):
    plotdata.cell(row=row_index, column=1, value=team)
    plotdata.cell(row=row_index, column=2, value=budget)
plotdata.sheet_state = "hidden"
bar = BarChart()
bar.title = "Budget per team"
bar.add_data(Reference(plotdata, min_col=2, min_row=1, max_row=3), titles_from_data=True)
overzicht.add_chart(bar, "E2")
workbook.save(str(plain))

CHART_EX = b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + b"""
<cx:chartSpace xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex"
               xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
 <cx:chartData><cx:data id="0">
  <cx:strDim type="cat"><cx:f>Plotdata!$A$2:$A$3</cx:f></cx:strDim>
  <cx:numDim type="val"><cx:f>Plotdata!$B$2:$B$3</cx:f></cx:numDim>
 </cx:data></cx:chartData>
 <cx:chart>
  <cx:title><cx:tx><cx:rich><a:p><a:r><a:t>Waterval budget</a:t></a:r></a:p></cx:rich></cx:tx></cx:title>
  <cx:plotArea><cx:plotAreaRegion><cx:series layoutId="waterfall">
   <cx:tx><cx:txData><cx:f>Plotdata!$B$1</cx:f><cx:v>Budget</cx:v></cx:txData></cx:tx>
   <cx:dataLabels><cx:dataLabel idx="0"><cx:tx><cx:txData><cx:f>Plotdata!$Z$9</cx:f></cx:txData></cx:tx></cx:dataLabel></cx:dataLabels>
  </cx:series></cx:plotAreaRegion></cx:plotArea>
 </cx:chart>
</cx:chartSpace>"""
NOT_A_CHART = b'<?xml version="1.0"?><html><body><p>geen grafiek</p></body></html>'
EXTRA_RELATIONSHIPS = (
    b'<Relationship Id="rIdX" Type="http://schemas.microsoft.com/office/2014/relationships/chartEx"'
    b' Target="../charts/chartEx1.xml"/>'
    b'<Relationship Id="rIdY" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart"'
    b' Target="../charts/chart3.xml"/></Relationships>')

source = zipfile.ZipFile(str(plain))
written = zipfile.ZipFile(str(target), "w", zipfile.ZIP_DEFLATED)
for item in source.infolist():
    payload = source.read(item.filename)
    if item.filename == "xl/drawings/_rels/drawing1.xml.rels":
        payload = payload.replace(b"</Relationships>", EXTRA_RELATIONSHIPS)
    written.writestr(item, payload)
written.writestr("xl/charts/chartEx1.xml", CHART_EX)
written.writestr("xl/charts/chart3.xml", NOT_A_CHART)
written.close()
plain.unlink()
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py reads both chart vocabularies, and counts the parts it cannot read', () => {
  const buildWorkbook = async (): Promise<{ root: string; sidecar: ExtractionSidecar }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-xlsx-chartex-'));
    await Bun.write(join(root, 'modern.py'), XLSX_MODERN_AND_BROKEN_CHART_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'modern.py'), join(root, 'docs', 'Ops', 'Modern.xlsx')],
      { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/Modern.xlsx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    return {
      root,
      sidecar: JSON.parse(readFileSync(
        sidecarPathIn(join(root, 'kb', '_extracted', 'Ops', 'Modern.xlsx')), 'utf8')) as ExtractionSidecar,
    };
  };

  test('an Excel 2016 chart is a chart, with its ranges under the same role names', async () => {
    const { root, sidecar } = await buildWorkbook();
    try {
      const charts = sidecar.spreadsheet?.charts ?? [];
      expect(charts.map((chart) => chart.title)).toEqual(['Budget per team', 'Waterval budget']);
      expect(charts[1]!.anchor).toBe('sheet Overzicht');
      // The role is on an attribute here, stated under the roles a 2006 chart uses, so rows join regardless of vocabulary.
      expect(charts[1]!.references.map((reference) => [reference.role, reference.ref])).toEqual([
        ['categories', 'Plotdata!$A$2:$A$3'],
        ['values',     'Plotdata!$B$2:$B$3'],
        ['name',       'Plotdata!$B$1'],
        // A custom data label's cell sits under the same `tx` that names a series, but is read, not plotted.
        [null,         'Plotdata!$Z$9'],
      ]);
      expect(JSON.stringify(charts[1])).not.toContain('Budget"');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a part that is no chart is counted, never recorded as a chart that plots nothing', async () => {
    const { root, sidecar } = await buildWorkbook();
    try {
      // `{ title: null, references: [] }` would claim "names no cells", so a part not understood is counted instead.
      expect(sidecar.spreadsheet?.chartsUnreadable).toBe(1);
      expect(sidecar.spreadsheet?.chartsOmitted).toBe(0);
      expect((sidecar.spreadsheet?.charts ?? []).some((chart) => !chart.references.length)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});


/**
 * SmartArt injected into the saved package (python-pptx models none of it), plus a deck with none
 * and a Word file. Slide 1's `dgm:pt` list is scrambled so XML order cannot pass for stated order; it
 * holds a two-level hierarchy, an orphan node, a labelled `sibTrans`, a `pres` point duplicating
 * `Fase 1`'s words and a `presOf`/`presParOf` pair, and a drawing part whose geometry contradicts the
 * stated order. Slide 2's part is malformed, slide 3's states no content point, and slide 4 has a
 * `pres` point with words no node carries.
 */
const DECK_WITH_SMARTART_FIXTURE_SCRIPT = `
import shutil
import sys
import zipfile
from pathlib import Path

import docx
from pptx import Presentation
from pptx.util import Inches

docs_root = Path(sys.argv[1])
(docs_root / "Decks").mkdir(parents=True, exist_ok=True)
(docs_root / "Ops").mkdir(parents=True, exist_ok=True)

def build_deck(destination, titles):
    presentation = Presentation()
    for title in titles:
        slide = presentation.slides.add_slide(presentation.slide_layouts[6])
        box = slide.shapes.add_textbox(Inches(1.0), Inches(4.0), Inches(6.0), Inches(1.0))
        box.text_frame.text = title
    presentation.save(str(destination))

# A deck drawing no SmartArt at all, saved exactly as PowerPoint would write it — and carrying one
# shape deliberately NAMED as though it did. Shape names are typed by people in the selection pane,
# so this is a table called "proces/diagram v2" and nothing more.
quiet = Presentation()
for quiet_title in ("Ambitie", "Planning"):
    quiet_slide = quiet.slides.add_slide(quiet.slide_layouts[6])
    quiet_box = quiet_slide.shapes.add_textbox(Inches(1.0), Inches(4.0), Inches(6.0), Inches(1.0))
    quiet_box.text_frame.text = quiet_title
misleading = quiet.slides[0].shapes.add_table(2, 2, Inches(1.0), Inches(1.0), Inches(4.0), Inches(2.0))
misleading.name = "proces/diagram v2"
misleading.table.cell(0, 0).text = "Mijlpaal"
quiet.save(str(docs_root / "Decks" / "Quiet.pptx"))
# A Word document: a format whose extractor never looks for a diagram.
plain = docx.Document()
plain.add_paragraph("De planning staat vast.")
plain.save(str(docs_root / "Ops" / "Plain.docx"))

drawn = docs_root / "Decks" / "Drawn.pptx"
build_deck(drawn, ("Procesplaat", "Onleesbaar", "Leeg model", "Presentatielaag"))

DGM = "http://schemas.openxmlformats.org/drawingml/2006/diagram"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
DSP = "http://schemas.microsoft.com/office/drawing/2008/diagram"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

def point(model_id, kind, paragraphs):
    type_attribute = "" if kind is None else f' type="{kind}"'
    body = "".join(f'<a:p><a:r><a:rPr lang="nl-NL"/><a:t>{line}</a:t></a:r></a:p>' for line in paragraphs)
    text = f'<dgm:t><a:bodyPr/><a:lstStyle/>{body}</dgm:t>' if paragraphs else '<dgm:t><a:bodyPr/><a:lstStyle/><a:p/></dgm:t>'
    return f'<dgm:pt modelId="{model_id}"{type_attribute}>{text}</dgm:pt>'

# XML order is deliberately scrambled: Fase 3 first, a child before its parent, the root in the
# middle. Nothing may be read off it.
POINTS = "".join([
    point("{N3}", None, ["Fase 3"]),
    point("{N1B}", None, ["Deelstap 1b"]),
    point("{D0}", "doc", []),
    point("{N2}", None, ["Fase 2", "", "met een lege alinea ertussen"]),
    point("{NX}", None, ["Losse notitie"]),
    point("{N1}", None, ["Fase 1"]),
    point("{N1A}", None, ["Deelstap 1a"]),
    point("{S1}", "sibTrans", ["na goedkeuring"]),
    point("{PRES1}", "pres", ["Fase 1"]),
])
CONNECTIONS = "".join([
    '<dgm:cxn modelId="{C3}" srcId="{D0}" destId="{N3}" srcOrd="2" destOrd="0"/>',
    '<dgm:cxn modelId="{C1B}" srcId="{N1}" destId="{N1B}" srcOrd="1" destOrd="0"/>',
    '<dgm:cxn modelId="{C2}" srcId="{D0}" destId="{N2}" srcOrd="1" destOrd="0"/>',
    '<dgm:cxn modelId="{C1}" srcId="{D0}" destId="{N1}" srcOrd="0" destOrd="0" sibTransId="{S1}"/>',
    '<dgm:cxn modelId="{C1A}" srcId="{N1}" destId="{N1A}" srcOrd="0" destOrd="0"/>',
    '<dgm:cxn modelId="{CP}" type="presOf" srcId="{N1}" destId="{PRES1}" srcOrd="0" destOrd="0"/>',
    '<dgm:cxn modelId="{CPP}" type="presParOf" srcId="{PRES1}" destId="{PRES1}" srcOrd="0" destOrd="0"/>',
])
DATA = (f'<dgm:dataModel xmlns:dgm="{DGM}" xmlns:a="{A}">'
        f'<dgm:ptLst>{POINTS}</dgm:ptLst><dgm:cxnLst>{CONNECTIONS}</dgm:cxnLst>'
        f'<dgm:bg/><dgm:whole/><dgm:extLst><a:ext uri="{{9E8B0BF9}}">'
        f'<dsp:dataModelExt xmlns:dsp="{DSP}" relId="rIdDrawing1" minVer="{DGM}"/>'
        f'</a:ext></dgm:extLst></dgm:dataModel>')

def drawing_shape(model_id, x, y):
    return (f'<dsp:sp modelId="{model_id}"><dsp:spPr><a:xfrm xmlns:a="{A}">'
            f'<a:off x="{x}" y="{y}"/><a:ext cx="100000" cy="100000"/></a:xfrm></dsp:spPr>'
            f'<dsp:txBody><a:bodyPr xmlns:a="{A}"/></dsp:txBody></dsp:sp>')

# Geometry that CONTRADICTS the stated order: the presentation shape for Fase 1 is placed last, and
# two of the nodes are not placed at all. Nothing here may reach the record.
DRAWING = (f'<dsp:drawing xmlns:dsp="{DSP}" xmlns:a="{A}"><dsp:spTree>'
           + drawing_shape("{PRES1}", 9000000, 9000000)
           + '</dsp:spTree></dsp:drawing>')

BROKEN = '<dgm:dataModel xmlns:dgm="' + DGM + '"><dgm:ptLst><dgm:pt modelId="{Z}"</dgm:ptLst>'

# Slide 3's part is WELL-FORMED and states not one content point — the shape a part reached through
# the wrong relationship takes, or a producer whose data model this reader does not understand.
# PowerPoint writes content points for an untouched SmartArt too, so "no content points" is never
# "a diagram holding no words".
EMPTY_MODEL = ('<dgm:dataModel xmlns:dgm="' + DGM + f'" xmlns:a="{A}"><dgm:ptLst>'
               + point("{E0}", "doc", [])
               + point("{EP}", "pres", ["Alleen op de presentatielaag"])
               + '</dgm:ptLst><dgm:cxnLst/></dgm:dataModel>')

# Slide 4 carries one real node AND a presentation point holding words no node holds. Excluding the
# layout points is right — one normally holds a COPY, and collecting it would double every word — but
# nothing in the format forbids this, and a record that stayed untruncated would deny it.
LAYOUT_ONLY_TEXT = ('<dgm:dataModel xmlns:dgm="' + DGM + f'" xmlns:a="{A}"><dgm:ptLst>'
                    + point("{L0}", "doc", [])
                    + point("{LN}", None, ["Echte knoop"])
                    + point("{LP}", "pres", ["Woorden die nergens anders staan"])
                    + '</dgm:ptLst><dgm:cxnLst>'
                    + '<dgm:cxn modelId="{LC}" srcId="{L0}" destId="{LN}" srcOrd="0" destOrd="0"/>'
                    + '</dgm:cxnLst></dgm:dataModel>')

def graphic_frame(shape_id, name, data_relationship_id, top):
    return (f'<p:graphicFrame><p:nvGraphicFramePr>'
            f'<p:cNvPr id="{shape_id}" name="{name}"/><p:cNvGraphicFramePr/><p:nvPr/>'
            f'</p:nvGraphicFramePr>'
            f'<p:xfrm><a:off x="500000" y="{top}"/><a:ext cx="8000000" cy="2000000"/></p:xfrm>'
            f'<a:graphic><a:graphicData uri="{DGM}">'
            f'<dgm:relIds xmlns:dgm="{DGM}" xmlns:r="{R}" r:dm="{data_relationship_id}"'
            f' r:lo="rIdLayout" r:qs="rIdStyle" r:cs="rIdColors"/>'
            f'</a:graphicData></a:graphic></p:graphicFrame>')

DIAGRAM_DATA_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml"
staged = drawn.with_suffix(".staged.pptx")
shutil.move(str(drawn), str(staged))
with zipfile.ZipFile(staged) as original, zipfile.ZipFile(drawn, "w", zipfile.ZIP_DEFLATED) as rebuilt:
    REWRITTEN = ("[Content_Types].xml",
                 "ppt/slides/slide1.xml", "ppt/slides/slide2.xml",
                 "ppt/slides/slide3.xml", "ppt/slides/slide4.xml",
                 "ppt/slides/_rels/slide1.xml.rels", "ppt/slides/_rels/slide2.xml.rels",
                 "ppt/slides/_rels/slide3.xml.rels", "ppt/slides/_rels/slide4.xml.rels")
    for item in original.infolist():
        data = original.read(item.filename)
        if item.filename not in REWRITTEN:
            rebuilt.writestr(item, data)
            continue
        data = data.decode()
        if item.filename == "[Content_Types].xml":
            data = data.replace("</Types>",
                f'<Override PartName="/ppt/diagrams/data1.xml" ContentType="{DIAGRAM_DATA_CONTENT_TYPE}"/>'
                f'<Override PartName="/ppt/diagrams/data2.xml" ContentType="{DIAGRAM_DATA_CONTENT_TYPE}"/>'
                f'<Override PartName="/ppt/diagrams/data3.xml" ContentType="{DIAGRAM_DATA_CONTENT_TYPE}"/>'
                f'<Override PartName="/ppt/diagrams/data4.xml" ContentType="{DIAGRAM_DATA_CONTENT_TYPE}"/>'
                f'<Override PartName="/ppt/diagrams/drawing1.xml" ContentType="{DIAGRAM_DATA_CONTENT_TYPE}"/>'
                "</Types>")
        elif item.filename == "ppt/slides/slide1.xml":
            # Placed ABOVE the text box the deck was built with (y=500000 against 4 inches), so the
            # nodes must land before "Procesplaat" in the emitted text.
            data = data.replace("</p:spTree>", graphic_frame(9, "Diagram 8", "rIdData1", 500000) + "</p:spTree>")
        elif item.filename == "ppt/slides/slide2.xml":
            data = data.replace("</p:spTree>", graphic_frame(9, "Diagram 9", "rIdData2", 500000) + "</p:spTree>")
        elif item.filename == "ppt/slides/slide3.xml":
            data = data.replace("</p:spTree>", graphic_frame(9, "Diagram 10", "rIdData3", 500000) + "</p:spTree>")
        elif item.filename == "ppt/slides/slide4.xml":
            data = data.replace("</p:spTree>", graphic_frame(9, "Diagram 11", "rIdData4", 500000) + "</p:spTree>")
        elif item.filename == "ppt/slides/_rels/slide1.xml.rels":
            data = data.replace("</Relationships>",
                f'<Relationship Id="rIdData1" Type="{R}/diagramData" Target="../diagrams/data1.xml"/>'
                f'<Relationship Id="rIdDrawing1" Type="http://schemas.microsoft.com/office/2007/relationships/diagramDrawing" Target="../diagrams/drawing1.xml"/>'
                "</Relationships>")
        elif item.filename == "ppt/slides/_rels/slide2.xml.rels":
            data = data.replace("</Relationships>",
                f'<Relationship Id="rIdData2" Type="{R}/diagramData" Target="../diagrams/data2.xml"/>'
                "</Relationships>")
        elif item.filename == "ppt/slides/_rels/slide3.xml.rels":
            data = data.replace("</Relationships>",
                f'<Relationship Id="rIdData3" Type="{R}/diagramData" Target="../diagrams/data3.xml"/>'
                "</Relationships>")
        elif item.filename == "ppt/slides/_rels/slide4.xml.rels":
            data = data.replace("</Relationships>",
                f'<Relationship Id="rIdData4" Type="{R}/diagramData" Target="../diagrams/data4.xml"/>'
                "</Relationships>")
        rebuilt.writestr(item, data)
    rebuilt.writestr("ppt/diagrams/data1.xml", DATA)
    rebuilt.writestr("ppt/diagrams/drawing1.xml", DRAWING)
    rebuilt.writestr("ppt/diagrams/data2.xml", BROKEN)
    rebuilt.writestr("ppt/diagrams/data3.xml", EMPTY_MODEL)
    rebuilt.writestr("ppt/diagrams/data4.xml", LAYOUT_ONLY_TEXT)
staged.unlink()
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py reads the text and structure inside a deck\'s SmartArt', () => {
  const buildDiagramCorpus = async (): Promise<{
    root:       string;
    sidecar:    ExtractionSidecar;
    extraction: string;
    quiet:      ExtractionSidecar;
    word:       ExtractionSidecar;
    stderr:     string;
  }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-diagrams-'));
    await Bun.write(join(root, 'fixture.py'), DECK_WITH_SMARTART_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), join(root, 'docs')], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture deck failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON,
        EXTRACT_SCRIPT,
        '--docs-root',
        join(root, 'docs'),
        '--kb-root',
        join(root, 'kb'),
        'Decks/Drawn.pptx',
        'Decks/Quiet.pptx',
        'Ops/Plain.docx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const extractedRoot = join(root, 'kb', '_extracted');
    const read = (relativePath: string) =>
      JSON.parse(readFileSync(sidecarPathIn(join(extractedRoot, relativePath)), 'utf8')) as ExtractionSidecar;
    return {
      root,
      sidecar:    read(join('Decks', 'Drawn.pptx')),
      quiet:      read(join('Decks', 'Quiet.pptx')),
      word:       read(join('Ops', 'Plain.docx')),
      extraction: readFileSync(textPathIn(join(extractedRoot, 'Decks', 'Drawn.pptx')), 'utf8'),
      stderr:     extracted.stderr.toString(),
    };
  };

  test('the nodes come out in the order the diagram states, not the order its XML lists them', async () => {
    const { root, sidecar } = await buildDiagramCorpus();
    try {
      const diagram = (sidecar.diagrams ?? []).find((entry) => entry.anchor === 'slide 1');
      expect(diagram?.nodeCount).toBe(6);
      expect(diagram?.truncated).toBe(false);
      // `@srcOrd`'s order, not the scrambled XML order.
      expect(diagram?.nodes).toEqual([
        { id: 1, depth: 0,    text: 'Fase 1' },
        { id: 2, depth: 1,    text: 'Deelstap 1a' },
        { id: 3, depth: 1,    text: 'Deelstap 1b' },
        // The empty middle paragraph is layout padding.
        { id: 4, depth: 0,    text: 'Fase 2\nmet een lege alinea ertussen' },
        { id: 5, depth: 0,    text: 'Fase 3' },
        // `null`, never 0: the diagram states no path to this node, which is not "top level".
        { id: 6, depth: null, text: 'Losse notitie' },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the drawing part\'s geometry is not consulted, and could not have produced this order', async () => {
    const { root, sidecar } = await buildDiagramCorpus();
    try {
      // The drawing places only Fase 1, at the bottom right: sorting by geometry would put it last.
      expect((sidecar.diagrams ?? [])[0]?.nodes[0]?.text).toBe('Fase 1');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the edges are the diagram\'s structure, and the layout plumbing is not an edge', async () => {
    const { root, sidecar } = await buildDiagramCorpus();
    try {
      const diagram = (sidecar.diagrams ?? [])[0];
      // Seven `dgm:cxn`, five of them structure: `presOf`/`presParOf` connect nothing the diagram says.
      expect(diagram?.edgeCount).toBe(5);
      expect(diagram?.edges).toEqual([
        // `from: null` is the diagram itself — a top-level node — not an unknown parent.
        { from: null, to: 1, label: 'na goedkeuring' },
        { from: 1,    to: 2, label: null },
        { from: 1,    to: 3, label: null },
        { from: null, to: 4, label: null },
        { from: null, to: 5, label: null },
      ]);
      expect(diagram?.edges.some((edge) => edge.to === 6)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the node text reaches the emitted extraction, once, at the frame\'s place on the slide', async () => {
    const { root, extraction } = await buildDiagramCorpus();
    try {
      expect(extraction).toContain('Deelstap 1a');
      // The frame is above the text box, so a diagram appended at the slide's end would be in the wrong place.
      expect(extraction.indexOf('Fase 1')).toBeLessThan(extraction.indexOf('Procesplaat'));
      // The `pres` point duplicates Fase 1's words; collecting every `a:t` would double every node.
      expect(extraction.split('Fase 1')).toHaveLength(2);
      // Arrow labels stay in the sidecar: there is no evidence for where they belong in prose.
      expect(extraction).not.toContain('na goedkeuring');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a diagram whose data part cannot be read is counted, never reported as empty', async () => {
    const {
      root, sidecar, extraction, stderr 
    } = await buildDiagramCorpus();
    try {
      // `nodes: []` would claim "looked, this SmartArt holds no words".
      expect(sidecar.diagramsUnreadable).toBe(2);
      expect((sidecar.diagrams ?? []).map((entry) => entry.anchor)).toEqual(['slide 1', 'slide 4']);
      expect(sidecar.diagramsOmitted).toBe(0);
      const framesOnSlides = sidecar.units.reduce((total, unit) => total + unit.diagrams, 0);
      expect((sidecar.diagrams ?? []).length + (sidecar.diagramsOmitted ?? 0) + (sidecar.diagramsUnreadable ?? 0))
        .toBe(framesOnSlides);
      // The only signal that the emitted text is short of that slide's words.
      expect(stderr).toContain('could not be read');
      expect(extraction).toContain('=== Slide 2 ===');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a data part that parses but states no content point is a failed read, not an empty diagram', async () => {
    const { root, sidecar, extraction } = await buildDiagramCorpus();
    try {
      // A part with only `doc` and `pres` points is one this reader does not understand, never a SmartArt with no words.
      expect((sidecar.diagrams ?? []).some((entry) => entry.anchor === 'slide 3')).toBe(false);
      expect((sidecar.diagrams ?? []).some((entry) => entry.nodeCount === 0)).toBe(false);
      expect(extraction).not.toContain('Alleen op de presentatielaag');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('words that live only on a layout point are left out, and the record says so', async () => {
    const { root, sidecar, extraction } = await buildDiagramCorpus();
    try {
      // Words only on a `pres` point: `truncated: true`, since a one-node record would otherwise deny anything was left out.
      const diagram = (sidecar.diagrams ?? []).find((entry) => entry.anchor === 'slide 4');
      expect(diagram?.nodeCount).toBe(1);
      expect(diagram?.nodes[0]?.text).toBe('Echte knoop');
      expect(diagram?.truncated).toBe(true);
      expect(extraction).toContain('Echte knoop');
      expect(extraction).not.toContain('Woorden die nergens anders staan');
      expect((sidecar.diagrams ?? []).find((entry) => entry.anchor === 'slide 1')?.truncated).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a deck drawing none says so; a format that does not look says nothing', async () => {
    const { root, quiet, word } = await buildDiagramCorpus();
    try {
      // Assigned before the first slide, so "looked, draws no SmartArt" is sayable.
      expect(quiet.diagrams).toEqual([]);
      expect(quiet.diagramsOmitted).toBe(0);
      expect(quiet.diagramsUnreadable).toBe(0);
      // A table named "proces/diagram v2" must not be classified as a SmartArt by its serialized name.
      expect(quiet.units[0]?.diagrams).toBe(0);
      expect(quiet.units[0]?.flags).not.toContain('diagram');
      // The .docx extractor never looks, so it must not answer at all.
      expect('diagrams' in word).toBe(false);
      expect('diagramsUnreadable' in word).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a slide whose SmartArt is now readable still ranks high, and an unreadable one all the more', async () => {
    const { root, sidecar } = await buildDiagramCorpus();
    try {
      // Unchanged ranking: the record carries words and hierarchy, but only the rendering shows layout, colour and icons.
      const readable = sidecar.units.find((unit) => unit.anchor === 'slide 1');
      expect(readable?.flags).toContain('diagram');
      expect(readable?.layoutRiskPriority).toBe('high');
      expect(sidecar.units.find((unit) => unit.anchor === 'slide 2')?.layoutRiskPriority).toBe('high');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

/**
 * A workbook that says things with colour — a heatmap of empty cells keyed by an empty legend —
 * beside the furniture the classification must not report as marks: a header row and banded table,
 * white painted over a block, a theme colour (never resolved to a hex), and a conditional format,
 * whose fill belongs to a rule and not a cell.
 */
const XLSX_WITH_FILL_COLOUR_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
import openpyxl
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Font, PatternFill

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
workbook = openpyxl.Workbook()

# --- the sheet that says everything in colour ---------------------------------------------------
heatmap = workbook.active
heatmap.title = "Heatmap"
heatmap["B2"] = "bel-kleur = teamgrootte"
# The grid: nine EMPTY cells whose only content is their fill. Two per row at most, so no row of it
# is a run.
for (reference, colour) in [
    ("D5", "FFF0A040"), ("E5", "FFD02020"),
    ("D6", "FF20A060"), ("E6", "FFF0A040"),
    ("D7", "FF20A060"), ("E7", "FF20A060"),
]:
    heatmap[reference].fill = PatternFill("solid", fgColor=colour)
# The legend, which is what makes the grid legible: an empty swatch beside the word it means.
for (swatch, label, colour) in [
    ("H15", "Kritiek", "FFD02020"),
    ("H16", "Minder kritiek", "FFF0A040"),
    ("H17", "Niet kritiek", "FF20A060"),
]:
    heatmap[swatch].fill = PatternFill("solid", fgColor=colour)
    heatmap["I" + swatch[1:]] = label

# --- the sheet that is mostly furniture ---------------------------------------------------------
plan = workbook.create_sheet("Plan")
headings = ["Team", "Fase", "Budget", "Status", "Notitie"]
for column, heading in enumerate(headings, start=1):
    cell = plan.cell(row=1, column=column, value=heading)
    cell.fill = PatternFill("solid", fgColor="FF1F4E78")
    cell.font = Font(color="FFFFFFFF")
for row_index, (team, phase, budget, status) in enumerate([
    ("Noord", "Bouw", 1000, "Kritiek"),
    ("Oost", "Ontwerp", 2000, "Niet kritiek"),
    ("Zuid", "Bouw", 3000, "Kritiek"),
    ("West", "Test", 4000, "Minder kritiek"),
], start=2):
    plan.cell(row=row_index, column=1, value=team)
    plan.cell(row=row_index, column=2, value=phase)
    plan.cell(row=row_index, column=3, value=budget)
    plan.cell(row=row_index, column=4, value=status)
    # Banding: every other row shaded across the whole table.
    if row_index % 2 == 0:
        for column in range(1, 6):
            plan.cell(row=row_index, column=column).fill = PatternFill("solid", fgColor="FFF2F2F2")
# One marked cell per row in one column — a status column, the archetype this must keep.
plan["E3"].fill = PatternFill("solid", fgColor="FFFFC000")
plan["E5"].fill = PatternFill("solid", fgColor="FFFFC000")
# White over a block, which is Excel killing gridlines and not a mark.
for row_index in range(7, 12):
    for column in range(1, 6):
        plan.cell(row=row_index, column=column).fill = PatternFill("solid", fgColor="FFFFFFFF")
# A theme colour, which nothing may resolve to a hex.
plan["A13"] = "Thema"
plan["A13"].fill = PatternFill("solid", start_color=openpyxl.styles.colors.Color(theme=7, tint=0.8))
# And a rule, whose fill belongs to no cell until somebody evaluates it — which nothing here does.
plan.conditional_formatting.add(
    "D2:D5",
    FormulaRule(formula=['$D2="Kritiek"'], fill=PatternFill("solid", fgColor="FFD02020")),
)

workbook.save(sys.argv[1])
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py records the colour a workbook says things with', () => {
  const buildWorkbookCorpus = async (): Promise<{ root: string; sidecar: ExtractionSidecar; extraction: string }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-xlsx-fills-'));
    const documentPath = join(root, 'docs', 'Ops', 'Kleur.xlsx');
    await Bun.write(join(root, 'fixture.py'), XLSX_WITH_FILL_COLOUR_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/Kleur.xlsx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const extractionFolder = join(root, 'kb', '_extracted', 'Ops', 'Kleur.xlsx');
    return {
      root,
      sidecar:    JSON.parse(readFileSync(sidecarPathIn(extractionFolder), 'utf8')) as ExtractionSidecar,
      extraction: readFileSync(textPathIn(extractionFolder), 'utf8'),
    };
  };

  const sheetNamed = (sidecar: ExtractionSidecar, name: string) =>
    (sidecar.spreadsheet?.sheets ?? []).find((sheet) => sheet.name === name);

  test('a grid drawn entirely in colour comes back, cell by cell, out of a text layer that has none of it', async () => {
    const { root, sidecar, extraction } = await buildWorkbookCorpus();
    try {
      const fills = sheetNamed(sidecar, 'Heatmap')?.fills;
      // The sheet's whole finding reaches the `.txt` as blanks.
      expect(extraction).toContain('bel-kleur = teamgrootte');
      expect(extraction).not.toContain('F0A040');
      const colourOf = (reference: string) => {
        const entry = (fills?.cells ?? []).find((cell) => cell.cell === reference);
        return entry === undefined ? null : (fills?.palette[entry.fill]?.colour ?? null);
      };
      expect(colourOf('D5')).toBe('F0A040');
      expect(colourOf('E5')).toBe('D02020');
      expect(colourOf('D6')).toBe('20A060');
      expect(colourOf('E7')).toBe('20A060');
      expect(colourOf('H15')).toBe('D02020');
      expect(colourOf('H17')).toBe('20A060');
      expect(extraction).toContain('Kritiek');
      expect((fills?.cells ?? []).map((cell) => cell.cell))
        .toEqual(['D5', 'E5', 'D6', 'E6', 'D7', 'E7', 'H15', 'H16', 'H17']);
      expect((fills?.palette ?? []).every((entry) => entry.emptyCells === entry.cells)).toBe(true);
      expect((fills?.palette ?? []).map((entry) => entry.role)).toEqual(['marking', 'marking', 'marking']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a header row, a banded table and a block of white are furniture and are not marks', async () => {
    const { root, sidecar } = await buildWorkbookCorpus();
    try {
      const fills = sheetNamed(sidecar, 'Plan')?.fills;
      const entryFor = (colour: string) => (fills?.palette ?? []).find((entry) => entry.colour === colour);
      expect(entryFor('1F4E78')?.role).toBe('banding');
      expect(entryFor('F2F2F2')?.role).toBe('banding');
      expect(entryFor('FFFFFF')?.role).toBe('background');
      // One cell per row is a mark, whatever the sheet's width.
      expect(entryFor('FFC000')?.role).toBe('marking');
      // An unresolved theme fill still marks its cell; dropping it would claim nothing is marked.
      expect((fills?.cells ?? []).map((cell) => cell.cell)).toEqual(['E3', 'E5', 'A13']);
      // The palette is not filtered, so a reader can see what a verdict rests on.
      expect(entryFor('FFFFFF')?.cells).toBe(25);
      expect(entryFor('1F4E78')?.cells).toBe(5);
      expect(entryFor('1F4E78')?.rows).toBe(1);
      // `background` needs a resolved hex; geometry alone can still say `banding`.
      expect((fills?.palette ?? []).every((entry) => entry.role !== 'background' || entry.source === 'rgb')).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a theme colour is recorded as a filled cell nobody could resolve, never as a guessed hex', async () => {
    const { root, sidecar } = await buildWorkbookCorpus();
    try {
      const fills = sheetNamed(sidecar, 'Plan')?.fills;
      const themed = (fills?.palette ?? []).find((entry) => entry.source === 'theme');
      expect(themed).toBeDefined();
      expect(themed?.theme).toBe(7);
      expect(themed?.tint).toBeCloseTo(0.8, 3);
      // Resolving a theme colour needs HLS tint arithmetic openpyxl lacks, so a hex here would be invented.
      expect(themed?.colour).toBeUndefined();
      // Still counted: "a colour I could not resolve" is not "not filled".
      expect(themed?.cells).toBe(1);
      expect(fills?.unresolvedCells).toBe(1);
      expect(fills?.unresolvedCells).toBeLessThan(fills?.palette.reduce((total, entry) => total + entry.cells, 0) ?? 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a conditional format is a rule about cells and is never turned into a colour on one', async () => {
    const { root, sidecar } = await buildWorkbookCorpus();
    try {
      const plan = sheetNamed(sidecar, 'Plan');
      expect(plan?.conditionalFormats).toHaveLength(1);
      const [rule] = plan?.conditionalFormats ?? [];
      expect(rule?.range).toBe('D2:D5');
      expect(rule?.rule).toBe('expression');
      expect(rule?.formula).toBe('$D2="Kritiek"');
      expect(rule?.fill).toEqual({ source: 'rgb', colour: 'D02020' });
      expect(plan?.conditionalFormatsUnreadable).toBe(0);
      // The rule would paint D2 and D4 red, and nothing here may say so: that would be computing a claim.
      const painted = (plan?.fills?.cells ?? []).map((cell) => cell.cell);
      expect(painted).not.toContain('D2');
      expect(painted).not.toContain('D4');
      expect((plan?.fills?.palette ?? []).some((entry) => entry.colour === 'D02020')).toBe(false);
      expect(sheetNamed(sidecar, 'Heatmap')?.conditionalFormats).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('every count says what it did not see, and none of it changes the emitted text', async () => {
    const { root, sidecar, extraction } = await buildWorkbookCorpus();
    try {
      for (const sheet of sidecar.spreadsheet?.sheets ?? []) {
        // Present: `[]` and `0` are findings. A sheet past the table cap gets an absent block.
        expect(sheet.fills).toBeDefined();
        expect(sheet.fills?.cellsOmitted).toBe(0);
        expect(sheet.fills?.paletteOmitted).toBe(0);
        expect(sheet.fills?.unreadable).toBe(0);
        expect(sheet.conditionalFormatsOmitted).toBe(0);
        expect(sheet.conditionalFormatsUnreadable).toBe(0);
      }
      // A marker or colour leaking into this text would move the text of every workbook.
      expect(extraction.split('\n')).toEqual([
        '=== Sheet: Heatmap ===',
        ' | bel-kleur = teamgrootte',
        ' |  |  |  |  |  |  |  | Kritiek',
        ' |  |  |  |  |  |  |  | Minder kritiek',
        ' |  |  |  |  |  |  |  | Niet kritiek',
        '=== Sheet: Plan ===',
        'Team | Fase | Budget | Status | Notitie',
        'Noord | Bouw | 1000 | Kritiek',
        'Oost | Ontwerp | 2000 | Niet kritiek',
        'Zuid | Bouw | 3000 | Kritiek',
        'West | Test | 4000 | Minder kritiek',
        'Thema',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

/**
 * Three ways the field could claim "looked, found none" without having reached the evidence:
 * - Excel's own highlight `<dxf>` has no `patternType` and its colour in `bgColor`.
 * - openpyxl's `parse_formatting` drops a rule on a `TypeError`, leaving only a warning.
 * - Rows past the declared `<dimension>`: the scan stops there, missing later `conditionalFormatting`.
 */
const XLSX_QUIET_FAILURES_FIXTURE_SCRIPT = `
import re, sys, zipfile
from pathlib import Path
import openpyxl
from openpyxl.formatting.rule import CellIsRule
from openpyxl.styles import PatternFill

Path(sys.argv[1]).parent.mkdir(parents=True, exist_ok=True)
workbook = openpyxl.Workbook()

# --- the rule spelled the way Excel spells it, beside a whole row painted as a status ------------
excel = workbook.active
excel.title = "ZoalsExcel"
for row_index, (naam, fase, eigenaar, aantal) in enumerate([
    ("Noord", "Bouw", "Ada", 12), ("Oost", "Ontwerp", "Bram", 3),
    ("Zuid", "Bouw", "Cato", 40), ("West", "Test", "Daan", 7),
], start=1):
    excel.cell(row=row_index, column=1, value=naam)
    excel.cell(row=row_index, column=2, value=fase)
    excel.cell(row=row_index, column=3, value=eigenaar)
    excel.cell(row=row_index, column=4, value=aantal)
# "Light Red Fill with Dark Red Text": no patternType, colour in bgColor.
excel.conditional_formatting.add(
    "D1:D4", CellIsRule(operator="greaterThan", formula=["9"], fill=PatternFill(bgColor="FFC7CE")))
# A flagged record: the status colour on every cell of one row, which is what a person actually does
# in Excel and what the furniture rule reads as a band.
for column in range(1, 5):
    excel.cell(row=3, column=column).fill = PatternFill("solid", fgColor="FFD02020")

# --- a sheet whose declared dimension stops short of its own rows -------------------------------
short = workbook.create_sheet("KorteDimensie")
for row_index in range(1, 21):
    short.cell(row=row_index, column=1, value="rij " + str(row_index))
short["C15"].fill = PatternFill("solid", fgColor="FF20A060")
short.conditional_formatting.add(
    "A1:A20", CellIsRule(operator="equal", formula=['"rij 3"'], fill=PatternFill(bgColor="FFC7CE")))

workbook.save(sys.argv[1] + ".tmp")

source = zipfile.ZipFile(sys.argv[1] + ".tmp")
target = zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED)
for item in source.infolist():
    data = source.read(item.filename)
    if item.filename == "xl/worksheets/sheet1.xml":
        # Two rules openpyxl cannot build: a dxfId that is not a number at all.
        malformed = ('<conditionalFormatting sqref="D1:D4"><cfRule type="cellIs" dxfId="zz"'
                     ' priority="1" operator="equal"><formula>1</formula></cfRule>'
                     '</conditionalFormatting>')
        data = data.decode().replace("<conditionalFormatting", malformed * 2 + "<conditionalFormatting", 1).encode()
    if item.filename == "xl/worksheets/sheet2.xml":
        data = re.sub(r'<dimension ref="[^"]*"/>', '<dimension ref="A1:C5"/>', data.decode()).encode()
    target.writestr(item, data)
target.close()
source.close()
Path(sys.argv[1] + ".tmp").unlink()
`;

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py never spells a failure to look as a finding', () => {
  const buildQuietCorpus = async (): Promise<{ root: string; sidecar: ExtractionSidecar }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-xlsx-quiet-'));
    const documentPath = join(root, 'docs', 'Ops', 'Stil.xlsx');
    await Bun.write(join(root, 'fixture.py'), XLSX_QUIET_FAILURES_FIXTURE_SCRIPT);
    const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentPath], { stdout: 'pipe', stderr: 'pipe' });
    if (built.exitCode !== 0) throw new Error(`fixture document failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', join(root, 'docs'), '--kb-root', join(root, 'kb'), 'Ops/Stil.xlsx'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const sidecarPath = sidecarPathIn(join(root, 'kb', '_extracted', 'Ops', 'Stil.xlsx'));
    return { root, sidecar: JSON.parse(readFileSync(sidecarPath, 'utf8')) as ExtractionSidecar };
  };

  const sheetNamed = (sidecar: ExtractionSidecar, name: string) =>
    (sidecar.spreadsheet?.sheets ?? []).find((sheet) => sheet.name === name);

  test('a rule spelled the way Excel spells its own highlights is recorded, not read as painting nothing', async () => {
    const { root, sidecar } = await buildQuietCorpus();
    try {
      const rules = sheetNamed(sidecar, 'ZoalsExcel')?.conditionalFormats ?? [];
      const highlight = rules.find((rule) => rule.range === 'D1:D4');
      expect(highlight?.fill).toEqual({ source: 'rgb', colour: 'FFC7CE' });
      expect(highlight?.operator).toBe('greaterThan');
      // Still unevaluated: nothing says D3 is red.
      expect((sheetNamed(sidecar, 'ZoalsExcel')?.fills?.cells ?? []).map((cell) => cell.cell)).not.toContain('D3');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('rules openpyxl discards before the extractor sees them are counted, not lost in silence', async () => {
    const { root, sidecar } = await buildQuietCorpus();
    try {
      // The warning is the only trace; two dropped rules must not read as a clean sheet.
      expect(sheetNamed(sidecar, 'ZoalsExcel')?.conditionalFormatsUnreadable).toBe(2);
      expect(sheetNamed(sidecar, 'KorteDimensie')?.conditionalFormatsUnreadable).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a status colour on a whole record is furniture by the rule and its rows survive anyway', async () => {
    const { root, sidecar } = await buildQuietCorpus();
    try {
      const fills = sheetNamed(sidecar, 'ZoalsExcel')?.fills;
      const flagged = (fills?.palette ?? []).find((entry) => entry.colour === 'D02020');
      // Four cells on one row is a band by the rule; the cells must still be listed, since nothing renders a workbook.
      expect(flagged?.role).toBe('banding');
      expect(flagged?.rowRanges).toEqual([[3, 3]]);
      expect(flagged?.cells).toBe(4);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a sheet read only as far as its declared dimension publishes neither block', async () => {
    const { root, sidecar } = await buildQuietCorpus();
    try {
      const short = sheetNamed(sidecar, 'KorteDimensie');
      // The scan stopped at row 5, so `[]` would describe a sheet mostly unread; absent means "not looked at".
      expect(short?.fills).toBeUndefined();
      expect(short?.conditionalFormats).toBeUndefined();
      expect(short?.state).toBe('visible');
      expect(sheetNamed(sidecar, 'ZoalsExcel')?.fills?.cellsOmitted).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
// Picture identity: `pictureRecords` (extractor v12, extended by v13).

/**
 * Two distinct images over four units: a wordmark on every slide and a screenshot on slide 3, so the
 * wordmark's hashes must agree with each other and disagree with the screenshot. The Word document
 * places the same two; the workbook is the negative.
 */
const PICTURE_IDENTITY_FIXTURE_SCRIPT = `
import sys
from pathlib import Path
import docx
from docx.shared import Inches as DocxInches
from openpyxl import Workbook
from pptx import Presentation
from pptx.util import Inches

documents_root = Path(sys.argv[1])
wordmark_path, screenshot_path = Path(sys.argv[2]), Path(sys.argv[3])
(documents_root / "Decks").mkdir(parents=True, exist_ok=True)

presentation = Presentation()
blank = presentation.slide_layouts[6]
for slide_number in range(1, 5):
    slide = presentation.slides.add_slide(blank)
    textbox = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(8), Inches(2))
    textbox.text_frame.text = "Paragraph %d of a healthy text layer, long enough to be nobody's near-empty page." % slide_number
    if slide_number < 4:
        # The wordmark: the same bytes in the same box on every slide it is stamped on.
        slide.shapes.add_picture(str(wordmark_path), Inches(0.3), Inches(7.0), Inches(0.5), Inches(0.2))
    if slide_number == 3:
        # And the thing the text layer is not carrying.
        slide.shapes.add_picture(str(screenshot_path), Inches(0.5), Inches(1.5), Inches(9.0), Inches(5.0))
presentation.save(str(documents_root / "Decks" / "Branded.pptx"))

document = docx.Document()
document.add_paragraph("A Word document whose pictures the flowing text says nothing at all about.")
for _ in range(3):
    document.add_picture(str(wordmark_path), width=DocxInches(0.2))
document.add_picture(str(screenshot_path), width=DocxInches(4.0))
document.save(str(documents_root / "Reviewed.docx"))

workbook = Workbook()
sheet = workbook.active
sheet.title = "Data"
sheet["A1"], sheet["B1"] = "Term", "Meaning"
sheet["A2"], sheet["B2"] = "VWO", "Vereniging Wonen en Omgeving"
workbook.save(str(documents_root / "Book.xlsx"))
`;

const WORDMARK_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SCREENSHOT_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const sha256OfBase64 = (base64Content: string): string =>
  createHash('sha256').update(Buffer.from(base64Content, 'base64')).digest('hex');

describe.skipIf(!PYTHON_IS_AVAILABLE)('py/extract.py identifies each picture by its stored bytes', () => {
  const WORDMARK_SHA256 = sha256OfBase64(WORDMARK_PNG_BASE64);
  const SCREENSHOT_SHA256 = sha256OfBase64(SCREENSHOT_PNG_BASE64);

  const buildPictureCorpus = async (): Promise<{
    root:     string;
    deck:     ExtractionSidecar;
    word:     ExtractionSidecar;
    workbook: ExtractionSidecar;
  }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-pictures-'));
    const documentsRoot = join(root, 'docs');
    const wordmarkPath = join(root, 'wordmark.png');
    const screenshotPath = join(root, 'screenshot.png');
    await Bun.write(wordmarkPath, Buffer.from(WORDMARK_PNG_BASE64, 'base64'));
    await Bun.write(screenshotPath, Buffer.from(SCREENSHOT_PNG_BASE64, 'base64'));
    await Bun.write(join(root, 'fixture.py'), PICTURE_IDENTITY_FIXTURE_SCRIPT);
    const built = Bun.spawnSync(
      [VENV_PYTHON, join(root, 'fixture.py'), documentsRoot, wordmarkPath, screenshotPath],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (built.exitCode !== 0) throw new Error(`fixture corpus failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', documentsRoot, '--kb-root', join(root, 'kb'), '--all'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const sidecarOf = (relativePath: string): ExtractionSidecar =>
      JSON.parse(readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', relativePath)), 'utf8')) as ExtractionSidecar;
    return {
      root,
      deck:     sidecarOf(join('Decks', 'Branded.pptx')),
      word:     sidecarOf('Reviewed.docx'),
      workbook: sidecarOf('Book.xlsx'),
    };
  };

  test('a deck records the hash of the picture blob the file itself stores', async () => {
    const { root, deck } = await buildPictureCorpus();
    try {
      expect(deck.extractorVersion).toBe(EXTRACTOR_VERSION);
      // Hashed over the bytes as stored, so the value is knowable from outside the extractor.
      // `bytesSha256`, not `sha256`: slide 3's screenshot is cropped and drawn over, so its key is not its bytes.
      const bytesOn = (index: number) =>
        deck.units[index]?.pictureRecords?.map((record) => readPictureRecord(record).bytesSha256);
      expect(bytesOn(0)).toEqual([WORDMARK_SHA256]);
      expect(bytesOn(1)).toEqual([WORDMARK_SHA256]);
      expect(new Set(bytesOn(2))).toEqual(new Set([WORDMARK_SHA256, SCREENSHOT_SHA256]));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the same picture on three slides is one hash, and a second picture is a second', async () => {
    const { root, deck } = await buildPictureCorpus();
    try {
      // Two images placed four times come back as exactly two byte hashes.
      const records = deck.units.flatMap((unit) => unit.pictureRecords ?? []).map(readPictureRecord);
      expect(records.filter((record) => record.kind === 'raster')).toHaveLength(4);
      expect(new Set(records.map((record) => record.bytesSha256)).size).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('carries the placement and the coverage beside the hash, so a reader knows which picture it is', async () => {
    const { root, deck } = await buildPictureCorpus();
    try {
      const wordmarkRecords = deck.units
        .slice(0, 3)
        .map((unit) => unit.pictureRecords?.find((record) => record.sha256 === WORDMARK_SHA256));
      // Identical bytes in an identical box: how `rank_layout_risk` recognises furniture.
      expect(new Set(wordmarkRecords.map((record) => record?.placement)).size).toBe(1);
      expect(wordmarkRecords[0]?.placement).toMatch(/^\d+,\d+,\d+,\d+$/);
      for (const record of wordmarkRecords) expect(record?.coverage).toBeLessThan(0.01);
      const screenshotRecord = deck.units[2]?.pictureRecords
        ?.find((record) => readPictureRecord(record).bytesSha256 === SCREENSHOT_SHA256);
      expect(screenshotRecord?.coverage).toBeGreaterThan(0.4);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a Word document states its records on its one unit, keyed by the relationship the drawing names', async () => {
    const { root, word } = await buildPictureCorpus();
    try {
      // The same values the deck reports: identity belongs to the bytes, not the format.
      expect(word.units).toHaveLength(1);
      expect(word.units[0]?.anchor).toBeNull();
      const records = word.units[0]?.pictureRecords ?? [];
      expect(records.map((record) => record.sha256)).toEqual([
        WORDMARK_SHA256, WORDMARK_SHA256, WORDMARK_SHA256, SCREENSHOT_SHA256,
      ]);
      for (const record of records) expect(record.placement).toMatch(/^rId\d+$/);
      expect(new Set(records.slice(0, 3).map((record) => record.placement)).size).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a unit that places no picture says `[]`, on every format that can be examined', async () => {
    const { root, deck, workbook } = await buildPictureCorpus();
    try {
      // `[]` means examined and empty, absent means nobody looked. A workbook's sheets are examined through the package.
      expect(deck.units[3]?.pictureRecords).toEqual([]);
      for (const unit of workbook.units) expect(unit.pictureRecords).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('extracting the same documents twice yields byte-identical records', async () => {
    // A hash varying between runs would report every picture as replaced; compared as JSON text, so key order or rounding fails too.
    const first = await buildPictureCorpus();
    const second = await buildPictureCorpus();
    try {
      for (const documentName of ['deck', 'word'] as const) {
        expect(JSON.stringify(second[documentName].units.map((unit) => unit.pictureRecords)), documentName)
          .toBe(JSON.stringify(first[documentName].units.map((unit) => unit.pictureRecords)));
      }
    } finally {
      await rm(first.root, { recursive: true, force: true });
      await rm(second.root, { recursive: true, force: true });
    }
  });

  test('re-extracting reports no changed text, so the bump moves nothing keyed on the text', async () => {
    // A re-extraction over the first pass's `.txt` files must have nothing to report under `[text-changed]`.
    const { root } = await buildPictureCorpus();
    try {
      const reExtracted = Bun.spawnSync(
        [VENV_PYTHON,
          EXTRACT_SCRIPT,
          '--docs-root',
          join(root, 'docs'),
          '--kb-root',
          join(root, 'kb'),
          '--all',
          '--report-changed-text'],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      expect(reExtracted.exitCode).toBe(0);
      expect(changedTextPathsInOutput(reExtracted.stdout.toString())).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('a sidecar written before extractor v12 still reads', () => {
  test('the field is optional, so a v10 sidecar loads with it simply absent', () => {
    // Type-checks because `pictureRecords` is optional: a corpus that upgrades without re-extracting keeps its sidecars.
    const sidecar: ExtractionSidecar = {
      schemaVersion:    1,
      extractorVersion: 10,
      extension:        '.pptx',
      anchors:          { unit: 'slide', count: 1, sheetNames: [] },
      units:            [{
        anchor:             'slide 1',
        textCharacters:     900,
        charts:             0,
        pictures:           1,
        diagrams:           0,
        tables:             0,
        flags:              ['picture'],
        pictureCoverage:    0.42,
        templatePictures:   0,
        layoutRiskPriority: 'high',
      }],
      tables: [],
    };
    expect(sidecar.units[0]?.pictureRecords).toBeUndefined();
    expect(layoutRiskAnchorsOf(sidecar).map((entry) => [entry.anchor, entry.priority])).toEqual([['slide 1', 'high']]);
  });
});

// Extractor v13: every picture a reader sees has a key, and the text does not move.

/**
 * One document per format v13 touches. Deck: a wordmark on three slides (key = bytes), a chart
 * (vector, keyed on its part), a cropped screenshot with an arrow over it (key ≠ bytes), and drawn
 * rectangles with no picture. Word: the same two images, with a table between them that
 * `document.paragraphs` does not reach. PDF: a page of table rules with a raster, and a page of
 * drawn bars. Workbook: one picture at a named cell, and a sheet with none.
 */
const V13_PICTURE_FIXTURE_SCRIPT = `
import sys
from pathlib import Path

import docx
import pymupdf
from docx.shared import Inches as DocxInches
from openpyxl import Workbook
from openpyxl.drawing.image import Image as WorkbookImage
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.enum.shapes import MSO_SHAPE
from pptx.util import Inches

documents_root = Path(sys.argv[1])
wordmark_path, screenshot_path = Path(sys.argv[2]), Path(sys.argv[3])
(documents_root / "Decks").mkdir(parents=True, exist_ok=True)
(documents_root / "Reports").mkdir(parents=True, exist_ok=True)

presentation = Presentation()
blank = presentation.slide_layouts[6]
for slide_number in range(1, 5):
    slide = presentation.slides.add_slide(blank)
    textbox = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(8), Inches(2))
    textbox.text_frame.text = "Paragraph %d of a healthy text layer, long enough to be nobody's near-empty page." % slide_number
    if slide_number < 4:
        slide.shapes.add_picture(str(wordmark_path), Inches(0.3), Inches(7.0), Inches(0.5), Inches(0.2))
    if slide_number == 2:
        chart_data = CategoryChartData()
        chart_data.categories = ["Phase 1", "Phase 2"]
        chart_data.add_series("Budget", (1.2, 0.8))
        slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(1), Inches(3.5),
                               Inches(6), Inches(3), chart_data)
    if slide_number == 3:
        picture = slide.shapes.add_picture(str(screenshot_path), Inches(0.5), Inches(1.5),
                                           Inches(9.0), Inches(5.0))
        picture.crop_left = 0.125
        # An arrow drawn over the picture: the same bytes, a different thing on the page. Drawn
        # after it and over 6.7% of it, which is what \`_shapes_drawn_over\` asks — an arrow this
        # test once made a fifth of that size covered 1.1% and stopped counting when the overlay
        # rule was narrowed, leaving the crop alone holding up the assertion below.
        overlay = slide.shapes.add_shape(MSO_SHAPE.RIGHT_ARROW, Inches(2.0), Inches(2.5),
                                         Inches(2.0), Inches(1.5))
        overlay.text_frame.text = ""
    if slide_number == 4:
        group_shapes = [
            slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(1.0), Inches(4.0),
                                   Inches(1.0), Inches(0.6)),
            slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(2.5), Inches(4.0),
                                   Inches(1.0), Inches(0.6)),
        ]
        for drawn in group_shapes:
            drawn.text_frame.text = ""
        slide.shapes.add_group_shape(group_shapes)
presentation.save(str(documents_root / "Decks" / "Branded.pptx"))

document = docx.Document()
document.add_paragraph("A Word document whose pictures the flowing text says nothing at all about.")
for _ in range(3):
    document.add_picture(str(wordmark_path), width=DocxInches(0.2))
document.add_paragraph("A closing paragraph, so the pictures are not the last thing in the body.")
table = document.add_table(rows=1, cols=2)
table.rows[0].cells[0].text = "Term"
table.rows[0].cells[1].text = "Meaning"
document.add_picture(str(screenshot_path), width=DocxInches(4.0))
document.save(str(documents_root / "Reviewed.docx"))

pdf = pymupdf.open()
first_page = pdf.new_page(width=595, height=842)
first_page.insert_text((72, 96), "A page of flowing text with the rules of a table drawn under it.")
for row in range(6):
    first_page.draw_line(pymupdf.Point(72, 140 + row * 18), pymupdf.Point(520, 140 + row * 18))
first_page.insert_image(pymupdf.Rect(72, 280, 220, 380), filename=str(screenshot_path))
second_page = pdf.new_page(width=595, height=842)
second_page.insert_text((72, 96), "A chart drawn as paths.")
for bar in range(4):
    second_page.draw_rect(pymupdf.Rect(90 + bar * 40, 300 - bar * 30, 120 + bar * 40, 320),
                          color=(0, 0, 0), fill=(0.2, 0.4, 0.8))
third_page = pdf.new_page(width=595, height=842)
third_page.insert_text((72, 96), "The same chart, drawn lower down and further right.")
for bar in range(4):
    third_page.draw_rect(pymupdf.Rect(210 + bar * 40, 260 - bar * 30, 240 + bar * 40, 280),
                         color=(0, 0, 0), fill=(0.2, 0.4, 0.8))
pdf.save(str(documents_root / "Reports" / "Drawn.pdf"))
pdf.close()

workbook = Workbook()
sheet = workbook.active
sheet.title = "Data"
sheet["A1"], sheet["B1"] = "Term", "Meaning"
sheet["A2"], sheet["B2"] = "VWO", "Vereniging Wonen en Omgeving"
sheet.add_image(WorkbookImage(str(wordmark_path)), "B4")
workbook.create_sheet("Empty")
workbook.save(str(documents_root / "Book.xlsx"))
`;

/**
 * `text.txt` digests as extractor v12 produced them, frozen: the check that v13 is sidecar-only.
 * Re-take only by running the committed v12 `py/extract.py` over these fixtures, never from the current run.
 */
const V13_FROZEN_V12_TEXT_DIGESTS: Record<string, string> = {
  'Book.xlsx':          '71772c612b1c14a0b63225aa153a357900676b9cd40dae6c020212dc00d13367',
  'Decks/Branded.pptx': 'ec41676d29508b2ec3f75ed939b62e544efaa24b17ad454f4d38f9f4f2685ec7',
  'Reports/Drawn.pdf':  '9463b0bb75e15d38a0f634fc90c5e8526575c561ba671c15b9da17e6bac7bfd5',
  'Reviewed.docx':      '3ff05a82087e50b6e44c99a22b779e68c015c12a71e27d6acea93e998f1f2dc3',
};

describe.skipIf(!PYTHON_IS_AVAILABLE)('extractor v13 gives every picture a reader sees a key', () => {
  const WORDMARK_SHA256 = sha256OfBase64(WORDMARK_PNG_BASE64);
  const SCREENSHOT_SHA256 = sha256OfBase64(SCREENSHOT_PNG_BASE64);

  const buildV13Corpus = async (): Promise<{
    root:     string;
    deck:     ExtractionSidecar;
    word:     ExtractionSidecar;
    pdf:      ExtractionSidecar;
    workbook: ExtractionSidecar;
  }> => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-v13-'));
    const documentsRoot = join(root, 'docs');
    const wordmarkPath = join(root, 'wordmark.png');
    const screenshotPath = join(root, 'screenshot.png');
    await Bun.write(wordmarkPath, Buffer.from(WORDMARK_PNG_BASE64, 'base64'));
    await Bun.write(screenshotPath, Buffer.from(SCREENSHOT_PNG_BASE64, 'base64'));
    await Bun.write(join(root, 'fixture.py'), V13_PICTURE_FIXTURE_SCRIPT);
    const built = Bun.spawnSync(
      [VENV_PYTHON, join(root, 'fixture.py'), documentsRoot, wordmarkPath, screenshotPath],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (built.exitCode !== 0) throw new Error(`fixture corpus failed: ${built.stderr.toString()}`);
    const extracted = Bun.spawnSync(
      [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', documentsRoot, '--kb-root', join(root, 'kb'), '--all'],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
    const sidecarOf = (relativePath: string): ExtractionSidecar =>
      JSON.parse(readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', relativePath)), 'utf8')) as ExtractionSidecar;
    return {
      root,
      deck:     sidecarOf(join('Decks', 'Branded.pptx')),
      word:     sidecarOf('Reviewed.docx'),
      pdf:      sidecarOf(join('Reports', 'Drawn.pdf')),
      workbook: sidecarOf('Book.xlsx'),
    };
  };

  const recordsOf = (sidecar: ExtractionSidecar) =>
    sidecar.units.flatMap((unit) => (unit.pictureRecords ?? []).map(readPictureRecord));

  test('the text of every fixture is byte-for-byte what v12 emitted', async () => {
    const { root } = await buildV13Corpus();
    try {
      const emitted: Record<string, string> = {};
      for (const documentPath of Object.keys(V13_FROZEN_V12_TEXT_DIGESTS)) {
        const textPath = join(root, 'kb', '_extracted', documentPath, 'text.txt');
        emitted[documentPath] = createHash('sha256').update(readFileSync(textPath)).digest('hex');
      }
      // One object, so a failure names every document whose text moved.
      expect(emitted).toEqual(V13_FROZEN_V12_TEXT_DIGESTS);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a plain raster placement still keys on its bytes, exactly as v12 did', async () => {
    const { root, deck, word } = await buildV13Corpus();
    try {
      // An uncropped picture with nothing over it keys on its bytes: one key, one crop, one description.
      const wordmarkKeys = [...recordsOf(deck), ...recordsOf(word)]
        .filter((record) => record.bytesSha256 === WORDMARK_SHA256)
        .map((record) => record.sha256);
      expect(wordmarkKeys).toHaveLength(6);
      expect(new Set(wordmarkKeys)).toEqual(new Set([WORDMARK_SHA256]));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a cropped and overlaid placement keys away from its bytes, and says which bytes they are', async () => {
    const { root, deck, word } = await buildV13Corpus();
    try {
      // Same bytes, cropped and drawn over on the slide, untouched in Word: the keys must differ.
      const slideRecord = recordsOf(deck).find((record) => record.bytesSha256 === SCREENSHOT_SHA256);
      const wordRecord = recordsOf(word).find((record) => record.bytesSha256 === SCREENSHOT_SHA256);
      expect(slideRecord?.sha256).not.toBe(SCREENSHOT_SHA256);
      expect(wordRecord?.sha256).toBe(SCREENSHOT_SHA256);
      expect(slideRecord?.sha256).not.toBe(wordRecord?.sha256);
      expect(slideRecord?.bytesSha256).toBe(wordRecord?.bytesSha256);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  /**
   * One picture, four slides, one shape each: the three tests `_shapes_drawn_over` applies, each
   * slide to itself so three placements provably key on the bytes alone.
   */
  const OVERLAY_RULE_FIXTURE_SCRIPT = `
import sys
from pathlib import Path

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE
from pptx.util import Inches

documents_root, screenshot_path = Path(sys.argv[1]), Path(sys.argv[2])
documents_root.mkdir(parents=True, exist_ok=True)
presentation = Presentation()
blank = presentation.slide_layouts[6]


def place_picture(slide):
    return slide.shapes.add_picture(str(screenshot_path), Inches(0.5), Inches(1.5),
                                    Inches(9.0), Inches(5.0))


def place_banner(slide):
    banner = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(1.0), Inches(2.0),
                                    Inches(4.0), Inches(2.0))
    banner.text_frame.text = "A banner of words, across a third of the picture"
    return banner


# 1 — the banner is drawn BEFORE the picture, so the picture covers it and nothing covers the
# picture. 2 — the same banner, drawn after it.
place_banner(presentation.slides.add_slide(blank))
place_picture(presentation.slides[0])
place_picture(presentation.slides.add_slide(blank))
place_banner(presentation.slides[1])

# 3 — drawn after the picture and over a third of it, with no text, no fill and no line: a shape
# that puts nothing on the page.
slide = presentation.slides.add_slide(blank)
place_picture(slide)
blank_shape = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(1.0), Inches(2.0),
                                     Inches(4.0), Inches(2.0))
blank_shape.text_frame.text = ""
blank_shape.fill.background()
blank_shape.line.fill.background()

# 4 — drawn after the picture, visible, and clipping one corner of it: 0.36 of 45 square inches,
# which is 0.8% and under the minimum.
slide = presentation.slides.add_slide(blank)
place_picture(slide)
corner = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(0.5), Inches(1.5),
                                Inches(0.6), Inches(0.6))
corner.text_frame.text = ""

presentation.save(str(documents_root / "Overlays.pptx"))
`;

  test('only a shape drawn after the picture, that draws something, over enough of it, is an overlay', async () => {
    const root = await mkdtemp(join(tmpdir(), 'vkb-sidecar-overlay-'));
    try {
      const documentsRoot = join(root, 'docs');
      const screenshotPath = join(root, 'screenshot.png');
      await Bun.write(screenshotPath, Buffer.from(SCREENSHOT_PNG_BASE64, 'base64'));
      await Bun.write(join(root, 'fixture.py'), OVERLAY_RULE_FIXTURE_SCRIPT);
      const built = Bun.spawnSync([VENV_PYTHON, join(root, 'fixture.py'), documentsRoot, screenshotPath],
        { stdout: 'pipe', stderr: 'pipe' });
      if (built.exitCode !== 0) throw new Error(`fixture corpus failed: ${built.stderr.toString()}`);
      const extracted = Bun.spawnSync(
        [VENV_PYTHON, EXTRACT_SCRIPT, '--docs-root', documentsRoot, '--kb-root', join(root, 'kb'), '--all'],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      if (extracted.exitCode !== 0) throw new Error(`extraction failed: ${extracted.stderr.toString()}`);
      const deck = JSON.parse(
        readFileSync(sidecarPathIn(join(root, 'kb', '_extracted', 'Overlays.pptx')), 'utf8'),
      ) as ExtractionSidecar;
      const keyOnSlide = (slideNumber: number) =>
        (deck.units[slideNumber - 1]?.pictureRecords ?? []).map((record) => readPictureRecord(record).sha256);
      expect(keyOnSlide(1)).toEqual([SCREENSHOT_SHA256]);
      expect(keyOnSlide(3)).toEqual([SCREENSHOT_SHA256]);
      expect(keyOnSlide(4)).toEqual([SCREENSHOT_SHA256]);
      expect(keyOnSlide(2)).toHaveLength(1);
      expect(keyOnSlide(2)[0]).not.toBe(SCREENSHOT_SHA256);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('Office vector content is recorded with no bytes at all', async () => {
    const { root, deck } = await buildV13Corpus();
    try {
      // Vector content carries a key and no bytes; `kind` stops a consumer deduplicating two charts on a shared null.
      const vector = recordsOf(deck).filter((record) => record.kind === 'vector');
      expect(vector).toHaveLength(2);
      for (const record of vector) {
        expect(record.bytesSha256).toBeNull();
        expect(record.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(record.placement).toMatch(/^\d+,\d+,\d+,\d+$/);
      }
      expect(new Set(vector.map((record) => record.sha256)).size).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a Word record states the paragraph its drawing sits in, in document order', async () => {
    const { root, word } = await buildV13Corpus();
    try {
      // Paragraph indices non-decreasing, the screenshot after the table `document.paragraphs` misses.
      const records = recordsOf(word);
      const paragraphs = records.map((record) => record.paragraph);
      expect(paragraphs.every((paragraph) => typeof paragraph === 'number')).toBe(true);
      expect([...paragraphs].sort((first, second) => (first as number) - (second as number))).toEqual(paragraphs);
      expect(records[3]?.bytesSha256).toBe(SCREENSHOT_SHA256);
      expect(records[3]?.paragraph).toBeGreaterThan(records[2]?.paragraph as number);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a PDF records its rasters from the stream the file stores, and its drawings as regions', async () => {
    const { root, pdf } = await buildV13Corpus();
    try {
      // From PyMuPDF's `xref_stream_raw`, so keyed over bytes the file holds; drawn regions merge into one each.
      const records = recordsOf(pdf);
      const rasters = records.filter((record) => record.kind === 'raster');
      const vector = records.filter((record) => record.kind === 'vector');
      expect(rasters).toHaveLength(1);
      expect(rasters[0]?.bytesSha256).toMatch(/^[0-9a-f]{64}$/);
      // Squeezed past `PDF_PLACEMENT_ASPECT_TOLERANCE`, so the key describes the stream at that size.
      expect(rasters[0]?.sha256).not.toBe(rasters[0]?.bytesSha256);
      expect(vector).toHaveLength(3);
      for (const record of vector) expect(record.placement).toMatch(/^[\d.]+,[\d.]+,[\d.]+,[\d.]+$/);
      // No `picture` flag for drawn content: it has an identity, but nothing tells a reader to look (the known vector gap).
      expect(pdf.units[1]?.pictures).toBe(0);
      expect(pdf.units[1]?.flags).not.toContain('picture');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the same drawing at another place on another page is one key', async () => {
    const { root, pdf } = await buildV13Corpus();
    try {
      // Pages 2 and 3 draw the same bars at different offsets: a region is translated to its own origin
      // before hashing. Each path item is `('re', Rect, orientation)`; translating flattened numbers corrupts the orientation.
      const [second, third] = pdf.units.slice(1).map((unit) =>
        (unit.pictureRecords ?? []).map(readPictureRecord).filter((record) => record.kind === 'vector'));
      expect(second?.[0]?.sha256).toBe(third?.[0]?.sha256);
      expect(second?.[0]?.placement).not.toBe(third?.[0]?.placement);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a workbook records the picture on its sheet, at the cell it is anchored to', async () => {
    const { root, workbook } = await buildV13Corpus();
    try {
      // Placement is the anchor cell; coverage is null, not zero, since a sheet has no area.
      const records = recordsOf(workbook);
      expect(records).toHaveLength(1);
      expect(records[0]?.bytesSha256).toBe(WORDMARK_SHA256);
      expect(records[0]?.placement).toBe('Data!B4');
      expect(records[0]?.coverage).toBeNull();
      expect(records[0]?.furniture).toBe(false);
      // A workbook is never rendered, so no flag points at a page.
      expect(workbook.units[0]?.flags).not.toContain('picture');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('the furniture verdict is written per record and agrees with templatePictures', async () => {
    const { root, deck } = await buildV13Corpus();
    try {
      // The unit count and the per-record verdict use different keys and must agree.
      for (const unit of deck.units) {
        const furniture = (unit.pictureRecords ?? []).map(readPictureRecord)
          .filter((record) => record.furniture);
        expect(furniture.length, unit.anchor ?? '').toBe(unit.templatePictures ?? 0);
        for (const record of furniture) expect(record.bytesSha256).toBe(WORDMARK_SHA256);
      }
      const screenshot = recordsOf(deck).find((record) => record.bytesSha256 === SCREENSHOT_SHA256);
      expect(screenshot?.furniture).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('extracting the same corpus twice yields byte-identical records on every format', async () => {
    // Determinism across all four formats; a PDF drawing region's key is built from floats.
    const first = await buildV13Corpus();
    const second = await buildV13Corpus();
    try {
      for (const documentName of ['deck', 'word', 'pdf', 'workbook'] as const) {
        expect(JSON.stringify(second[documentName].units.map((unit) => unit.pictureRecords)), documentName)
          .toBe(JSON.stringify(first[documentName].units.map((unit) => unit.pictureRecords)));
      }
    } finally {
      await rm(first.root, { recursive: true, force: true });
      await rm(second.root, { recursive: true, force: true });
    }
  });
});

describe('a v12 picture record reads under v13\'s shape', () => {
  test('the three fields v13 added resolve to what a v12 record meant', () => {
    // A v12 record states none of v13's fields; they must be optional so old sidecars still read.
    const v12Record: PictureRecord = {
      sha256:    'a'.repeat(64),
      coverage:  0.42,
      placement: '274320,6400800,457200,182880',
    };
    expect(readPictureRecord(v12Record)).toEqual({
      sha256:      'a'.repeat(64),
      bytesSha256: 'a'.repeat(64),
      kind:        'raster',
      coverage:    0.42,
      placement:   '274320,6400800,457200,182880',
      paragraph:   null,
      furniture:   false,
    });
  });

  test('a v13 record keeps every value it states, including a null bytes hash', () => {
    // `undefined` means v12, `null` means no bytes: `bytesSha256 ?? sha256` would merge two charts.
    const v13Record: PictureRecord = {
      sha256:      'b'.repeat(64),
      bytesSha256: null,
      kind:        'vector',
      coverage:    null,
      placement:   '72.0,140.0,520.0,230.0',
      paragraph:   null,
      furniture:   false,
    };
    expect(readPictureRecord(v13Record).bytesSha256).toBeNull();
    expect(readPictureRecord(v13Record).kind).toBe('vector');
    expect(readPictureRecord({ ...v13Record, furniture: true }).furniture).toBe(true);
    expect(readPictureRecord({ ...v13Record, paragraph: 7 }).paragraph).toBe(7);
  });
});
