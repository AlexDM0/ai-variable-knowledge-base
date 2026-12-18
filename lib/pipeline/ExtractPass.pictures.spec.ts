/**
 * `py/pictures.py`'s decision table driven directly over hand-written v13 sidecars, and the wiring
 * in `enrichExtractions`. Both need the venv; neither needs a converter, because the wiring suite
 * places a complete render cache beside the document.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'fs';
import { tmpdir }                 from 'os';
import { dirname, join }          from 'path';
import { describe, expect, test } from 'bun:test';

import { PICTURES_PY }                             from '../platform/ToolRoot';
import { runScratchCorpusProbe }                   from '../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }                       from '../tooling/dev/LibraryModule';
import { TEST_VENV_PYTHON, pythonVenvIsAvailable } from '../tooling/dev/TestPythonVenv';

const venvIsAvailable = pythonVenvIsAvailable('ExtractPass.pictures.spec.ts');

/** A 16:9 slide's page: 12 192 000 × 6 858 000 EMU is exactly 960 × 540 pt. */
const PAGE_WIDTH_POINTS = 960;
const PAGE_HEIGHT_POINTS = 540;
const EMU_PER_POINT = 12700;

/** A picture at 100,200 pt, 300 × 200 pt — 11.57% of the page. */
const PICTURE_PLACEMENT = `${100 * EMU_PER_POINT},${200 * EMU_PER_POINT},${300 * EMU_PER_POINT},${200 * EMU_PER_POINT}`;
const PICTURE_COVERAGE = (300 * 200) / (PAGE_WIDTH_POINTS * PAGE_HEIGHT_POINTS);

const KEY_ONE = 'a'.repeat(64);
const KEY_TWO = 'b'.repeat(64);

/** Written by PyMuPDF, because a hand-written PDF needs a correct cross-reference table. */
const FIXTURE_PDF_SCRIPT = [
  'import pymupdf, sys',
  'document = pymupdf.open()',
  `page = document.new_page(width=${PAGE_WIDTH_POINTS}, height=${PAGE_HEIGHT_POINTS})`,
  'page.draw_rect(pymupdf.Rect(100, 200, 400, 400), color=(0, 0, 1), fill=(0, 0, 1))',
  'page.draw_rect(pymupdf.Rect(500, 50, 700, 150), color=(1, 0, 0), fill=(1, 0, 0))',
  'document.save(sys.argv[1])',
].join('\n');

/** A minimal `.xlsx` with one `xl/media/` entry, and that picture's SHA-256 on stdout. */
const FIXTURE_WORKBOOK_SCRIPT = [
  'import hashlib, io, sys, zipfile',
  'from PIL import Image',
  'buffer = io.BytesIO()',
  'Image.new("RGB", (8, 8), (10, 20, 30)).save(buffer, format="PNG")',
  'with zipfile.ZipFile(sys.argv[1], "w") as package:',
  '    package.writestr("xl/media/image1.png", buffer.getvalue())',
  'print(hashlib.sha256(buffer.getvalue()).hexdigest())',
].join('\n');

function writeFixturePdf(destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  const result = Bun.spawnSync([TEST_VENV_PYTHON, '-c', FIXTURE_PDF_SCRIPT, destination]);
  if (result.exitCode !== 0) throw new Error(`could not build the fixture PDF: ${result.stderr.toString()}`);
}

interface FixtureUnit {
  anchor?:             string | null;
  layoutRiskPriority?: string;
  renderedPage?:       number | null;
  pictureRecords:      Record<string, unknown>[];
}

function pictureRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sha256:      KEY_ONE,
    bytesSha256: null,
    kind:        'raster',
    coverage:    PICTURE_COVERAGE,
    placement:   PICTURE_PLACEMENT,
    paragraph:   null,
    furniture:   false,
    ...overrides,
  };
}

function sidecarWith(units: FixtureUnit[]): string {
  return JSON.stringify({
    schemaVersion:    1,
    extractorVersion: 13,
    units:            units.map((unit) => ({
      anchor:             unit.anchor ?? 'slide 1',
      textCharacters:     40,
      charts:             0,
      pictures:           unit.pictureRecords.length,
      diagrams:           0,
      tables:             0,
      flags:              [],
      layoutRiskPriority: unit.layoutRiskPriority ?? 'medium',
      hidden:             false,
      renderedPage:       unit.renderedPage === undefined ? 1 : unit.renderedPage,
      pictureRecords:     unit.pictureRecords,
    })),
  });
}

interface ScriptRun {
  exitCode: number;
  lines:    { key: string; written: string | null; reason: string }[];
  files:    string[];
}

function buildFolder(scratch: string, units: FixtureUnit[], extension = '.pptx'): string {
  const folder = join(scratch, `deck${extension}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'meta.json'), sidecarWith(units));
  return folder;
}

function runInFolder(folder: string, floor = 0.06): ScriptRun {
  const result = Bun.spawnSync([TEST_VENV_PYTHON, PICTURES_PY, folder, '--floor', String(floor)]);
  const lines = result.stdout
    .toString()
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as ScriptRun['lines'][number]);
  let files: string[];
  try {
    files = readdirSync(join(folder, 'pictures')).sort();
  } catch {
    files = []; // nothing was written, so the directory was never created
  }
  return { exitCode: result.exitCode ?? -1, lines, files };
}

describe.skipIf(!venvIsAvailable)('py/pictures.py — which records get a file, and from what', () => {
  function run(units: FixtureUnit[], options: { floor?: number; withPage?: boolean } = {}): ScriptRun {
    const scratch = mkdtempSync(join(tmpdir(), 'vkb-pictures-spec-'));
    try {
      const folder = buildFolder(scratch, units);
      if (options.withPage !== false) writeFixturePdf(join(folder, 'pages', 'source.pdf'));
      return runInFolder(folder, options.floor);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  test('a placed picture above the floor is cropped out of its rendered page', () => {
    const outcome = run([{ pictureRecords: [pictureRecord()] }]);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.lines).toEqual([{ key: KEY_ONE, written: 'crop', reason: 'placement-rendered' }]);
    expect(outcome.files).toEqual([`${KEY_ONE}.png`]);
  });

  test('furniture is not cropped, whatever its coverage', () => {
    const outcome = run([{ pictureRecords: [pictureRecord({ furniture: true })] }]);
    expect(outcome.lines).toEqual([{ key: KEY_ONE, written: null, reason: 'furniture' }]);
    expect(outcome.files).toEqual([]);
  });

  test('coverage below the floor is not cropped', () => {
    const outcome = run([{ pictureRecords: [pictureRecord({ coverage: 0.01 })] }]);
    expect(outcome.lines).toEqual([{ key: KEY_ONE, written: null, reason: 'below-floor' }]);
    expect(outcome.files).toEqual([]);
  });

  test('a `high` layout-risk unit is exempt from the floor', () => {
    const outcome = run([{ layoutRiskPriority: 'high', pictureRecords: [pictureRecord({ coverage: 0.01 })] }]);
    expect(outcome.lines).toEqual([{ key: KEY_ONE, written: 'crop', reason: 'placement-rendered' }]);
    expect(outcome.files).toEqual([`${KEY_ONE}.png`]);
  });

  test('a null coverage is unmeasured rather than small, so it is cropped', () => {
    const outcome = run([{ pictureRecords: [pictureRecord({ coverage: null })] }]);
    expect(outcome.lines).toEqual([{ key: KEY_ONE, written: 'crop', reason: 'placement-rendered' }]);
  });

  test('a key placed twice is written once, at its first placement', () => {
    const outcome = run([
      { anchor: 'slide 1', renderedPage: 1, pictureRecords: [pictureRecord()] },
      { anchor: 'slide 2', renderedPage: 1, pictureRecords: [pictureRecord()] },
    ]);
    expect(outcome.lines).toEqual([
      { key: KEY_ONE, written: 'crop', reason: 'placement-rendered' },
      { key: KEY_ONE, written: null, reason: 'already-written' },
    ]);
    expect(outcome.files).toEqual([`${KEY_ONE}.png`]);
  });

  test('a hidden slide has no page to crop from, and with no source there is nothing to fall back to', () => {
    const outcome = run([{ renderedPage: null, pictureRecords: [pictureRecord()] }]);
    expect(outcome.lines).toEqual([{ key: KEY_ONE, written: null, reason: 'no-source' }]);
    expect(outcome.files).toEqual([]);
  });

  test('a vector record with no placement gets no file at all — there are no bytes to write', () => {
    const outcome = run([{ pictureRecords: [pictureRecord({ sha256: KEY_TWO, kind: 'vector', placement: null })] }]);
    expect(outcome.lines).toEqual([{ key: KEY_TWO, written: null, reason: 'no-placement' }]);
    expect(outcome.files).toEqual([]);
  });

  test('with no converted page the record falls back rather than failing the run', () => {
    const outcome = run([{ pictureRecords: [pictureRecord()] }], { withPage: false });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.lines).toEqual([{ key: KEY_ONE, written: null, reason: 'no-source' }]);
  });

  test('the crop is rendered to the stated width rather than to the page\'s resolution', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'vkb-pictures-spec-'));
    try {
      const folder = buildFolder(scratch, [{ pictureRecords: [pictureRecord()] }]);
      writeFixturePdf(join(folder, 'pages', 'source.pdf'));
      runInFolder(folder);
      const sizeProbe = Bun.spawnSync([
        TEST_VENV_PYTHON,
        '-c',
        'import sys\nfrom PIL import Image\nprint(Image.open(sys.argv[1]).size)',
        join(folder, 'pictures', `${KEY_ONE}.png`),
      ]);
      // 1 200 px across a 300 pt picture, within the rounding a whole-number DPI leaves.
      const [width, height] = sizeProbe.stdout.toString().trim().replace(/[()]/g, '').split(',').map(Number);
      expect(width).toBeGreaterThanOrEqual(1190);
      expect(width).toBeLessThanOrEqual(1210);
      expect(height).toBeGreaterThan(width! / 2);
      expect(height).toBeLessThan(width!);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

/** A `.pdf` is the passthrough case, so the crop source is the mirror copy and `--source` matters. */
describe.skipIf(!venvIsAvailable)('enrichExtractions runs the crop step whatever the render did', () => {
  const documentPath = 'report.pdf';

  /**
   * The environment switch is set inside the probe's own process so it cannot leak into other probes;
   * it is the suite's "do none of this", while the option is a person asking for no pages.
   */
  const probeSourceWith = (skipRendering: boolean, optionSkipRendering = false): string => `
    import { mkdirSync, readdirSync, writeFileSync } from 'fs';
    import { join } from 'path';

    ${skipRendering ? 'process.env.VKB_TEST_SKIP_RENDERING = \'1\';' : ''}
    const workingDirectory = process.env.VKB_WORK_ROOT;
    const documentsDirectory = join(workingDirectory, 'docs');
    const extractionFolder = join(workingDirectory, 'kb', '_extracted', ${JSON.stringify(documentPath)});
    mkdirSync(documentsDirectory, { recursive: true });
    mkdirSync(join(extractionFolder, 'pages'), { recursive: true });

    const documentFile = join(documentsDirectory, ${JSON.stringify(documentPath)});
    Bun.spawnSync([${JSON.stringify(TEST_VENV_PYTHON)}, '-c', ${JSON.stringify(FIXTURE_PDF_SCRIPT)}, documentFile]);

    // A complete render cache: same bytes, same DPI, every page present. \`renderDocument\` answers
    // from it before it looks for a converter, which is what keeps this test off the machine's tools.
    const hasher = new Bun.CryptoHasher('sha256');
    hasher.update(await Bun.file(documentFile).arrayBuffer());
    writeFileSync(join(extractionFolder, 'pages', 'pages.json'), JSON.stringify({ expectedPageCount: 1, sourceSha256: hasher.digest('hex'), dpi: 150 }));
    writeFileSync(join(extractionFolder, 'pages', 'page-1.png'), 'not a real page image, and nothing in this test reads one');
    writeFileSync(join(extractionFolder, 'text.txt'), '=== Page 1 ===\\nSomething extracted.\\n');
    writeFileSync(join(extractionFolder, 'meta.json'), ${JSON.stringify(
      sidecarWith([{ anchor: 'page 1', pictureRecords: [pictureRecord({ placement: '100,200,400,400' })] }]),
    )});

    const { enrichExtractions } = await import(${JSON.stringify(libraryModulePath('pipeline/ExtractPass.ts'))});
    const summary = await enrichExtractions([${JSON.stringify(documentPath)}], ${optionSkipRendering ? '{ skipRendering: true }' : '{}'});
    let pictureFiles = [];
    try {
      pictureFiles = readdirSync(join(extractionFolder, 'pictures')).sort();
    } catch {
      pictureFiles = [];
    }
    console.log(JSON.stringify({
      renderStatus:        summary.outcomes[0]?.render?.status ?? null,
      pictureFilesWritten: summary.pictureFilesWritten,
      failedPictureCrops:  summary.failedPictureCrops,
      pictureFiles,
    }));
  `;

  const layout = { config: { docs_dir: 'docs', kb_dir: 'kb' } };

  interface ProbeResult {
    renderStatus:        string | null;
    pictureFilesWritten: number;
    failedPictureCrops:  { documentPath: string; reason: string }[];
    pictureFiles:        string[];
  }

  test('a rendered document has its pictures cut out of the page', async () => {
    const outcome = await runScratchCorpusProbe<ProbeResult>(layout, probeSourceWith(false));
    expect(outcome.renderStatus).toBe('rendered');
    expect(outcome.failedPictureCrops).toEqual([]);
    expect(outcome.pictureFilesWritten).toBe(1);
    expect(outcome.pictureFiles).toEqual([`${KEY_ONE}.png`]);
  });

  /** The render record stays untouched, as `--no-render` promises. */
  test('--no-render leaves the pages alone and still writes the pictures', async () => {
    const outcome = await runScratchCorpusProbe<ProbeResult>(layout, probeSourceWith(false, true));
    expect(outcome.renderStatus).toBeNull();
    expect(outcome.failedPictureCrops).toEqual([]);
    expect(outcome.pictureFilesWritten).toBe(1);
    expect(outcome.pictureFiles).toEqual([`${KEY_ONE}.png`]);
  });

  test('VKB_TEST_SKIP_RENDERING skips the crops with the render, and writes nothing at all', async () => {
    const outcome = await runScratchCorpusProbe<ProbeResult>(layout, probeSourceWith(true));
    expect(outcome.renderStatus).toBeNull();
    expect(outcome.pictureFilesWritten).toBe(0);
    expect(outcome.failedPictureCrops).toEqual([]);
    expect(outcome.pictureFiles).toEqual([]);
  });

  /** A workbook is never rendered, so `not-renderable` and a written file are both correct at once. */
  test('a workbook is never rendered and still has its picture bytes written', async () => {
    // Only the fixture build knows the picture's hash, so the probe substitutes it.
    const STORED_PICTURE_PLACEHOLDER = 'the stored picture, whose hash the fixture build prints';
    const workbookSidecar = sidecarWith([{
      anchor:         'sheet Blad1',
      renderedPage:   null,
      pictureRecords: [pictureRecord({
        bytesSha256: STORED_PICTURE_PLACEHOLDER,
        placement:   'Blad1!B2',
        coverage:    null,
      })],
    }]);
    const workbookProbeSource = `
      import { mkdirSync, readdirSync, writeFileSync } from 'fs';
      import { join } from 'path';

      const workingDirectory = process.env.VKB_WORK_ROOT;
      const documentsDirectory = join(workingDirectory, 'docs');
      const extractionFolder = join(workingDirectory, 'kb', '_extracted', 'book.xlsx');
      mkdirSync(documentsDirectory, { recursive: true });
      mkdirSync(extractionFolder, { recursive: true });

      // The workbook, and the sha256 of the picture inside it, built by the one tool this suite
      // already depends on. Bun writes no zip archives, and a hand-written one would be a second
      // fixture format to get right.
      const workbookBuild = Bun.spawnSync([${JSON.stringify(TEST_VENV_PYTHON)}, '-c', ${JSON.stringify(FIXTURE_WORKBOOK_SCRIPT)}, join(documentsDirectory, 'book.xlsx')]);
      if (workbookBuild.exitCode !== 0) throw new Error('could not build the fixture workbook: ' + workbookBuild.stderr.toString());
      const storedPictureSha256 = workbookBuild.stdout.toString().trim();

      writeFileSync(join(extractionFolder, 'text.txt'), '=== Sheet: Blad1 ===\\nSomething extracted.\\n');
      writeFileSync(join(extractionFolder, 'meta.json'), ${JSON.stringify(workbookSidecar)}.replace(${JSON.stringify(STORED_PICTURE_PLACEHOLDER)}, storedPictureSha256));

      const { enrichExtractions } = await import(${JSON.stringify(libraryModulePath('pipeline/ExtractPass.ts'))});
      const summary = await enrichExtractions(['book.xlsx']);
      let pictureFiles = [];
      try {
        pictureFiles = readdirSync(join(extractionFolder, 'pictures')).sort();
      } catch {
        pictureFiles = [];
      }
      console.log(JSON.stringify({
        renderStatus:        summary.outcomes[0]?.render?.status ?? null,
        pictureFilesWritten: summary.pictureFilesWritten,
        failedPictureCrops:  summary.failedPictureCrops,
        pictureFiles,
      }));
    `;
    const outcome = await runScratchCorpusProbe<ProbeResult>(layout, workbookProbeSource);
    expect(outcome.renderStatus).toBe('not-renderable');
    expect(outcome.failedPictureCrops).toEqual([]);
    expect(outcome.pictureFilesWritten).toBe(1);
    expect(outcome.pictureFiles).toEqual([`${KEY_ONE}.png`]);
  });
});
