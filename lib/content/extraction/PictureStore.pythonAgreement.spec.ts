/**
 * The listing rule exists twice — `describeEligibilityOf` and `py/pictures.py`'s decision table —
 * and a drift sends an agent to a crop that was never cut. So the real script runs over one fixture
 * holding every verdict, and the keys it cropped are compared with the keys this module calls
 * eligible. Skips without the venv.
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

import { PICTURES_PY }                             from '../../platform/ToolRoot';
import { TEST_VENV_PYTHON, pythonVenvIsAvailable } from '../../tooling/dev/TestPythonVenv';
import type { ExtractionSidecar, ExtractionUnit }  from './ExtractionMeta';
import { eligiblePictureKeysOf }                   from './PictureStore';

const venvIsAvailable = pythonVenvIsAvailable('PictureStore.pythonAgreement.spec.ts');

/** 12 192 000 × 6 858 000 EMU is exactly 960 × 540 pt. */
const PAGE_WIDTH_POINTS = 960;
const PAGE_HEIGHT_POINTS = 540;
const EMU_PER_POINT = 12700;

const FLOOR = 0.06;

/** EMU, comma-joined, as a `.pptx` record states a placement. */
function placementCovering(shareOfUnit: number): string {
  const width = Math.round(Math.sqrt(shareOfUnit * PAGE_WIDTH_POINTS * PAGE_HEIGHT_POINTS * (PAGE_WIDTH_POINTS / PAGE_HEIGHT_POINTS)));
  const height = Math.round((shareOfUnit * PAGE_WIDTH_POINTS * PAGE_HEIGHT_POINTS) / width);
  return [100, 100, width, height].map((points) => points * EMU_PER_POINT).join(',');
}

/** Written out rather than generated, so the fixture cannot agree with whatever the rule says. */
const RECORDS = [
  {
    key: '1'.repeat(64), what: 'an ordinary picture, well over the floor', coverage: 0.3, furniture: false, priority: 'medium' 
  },
  {
    key: '2'.repeat(64), what: 'an ornament the per-document rule already caught', coverage: 0.3, furniture: true, priority: 'medium' 
  },
  {
    key: '3'.repeat(64), what: 'a picture under the floor on an ordinary unit', coverage: 0.01, furniture: false, priority: 'medium' 
  },
  {
    key: '4'.repeat(64), what: 'the same, on a unit the layout ranking calls `high`', coverage: 0.01, furniture: false, priority: 'high' 
  },
  {
    key: '5'.repeat(64), what: 'a picture whose coverage nobody could measure', coverage: null, furniture: false, priority: 'medium' 
  },
] as const;

const EXPECTED_ELIGIBLE_KEYS = ['1'.repeat(64), '4'.repeat(64), '5'.repeat(64)];

function sidecarFixture(): ExtractionSidecar {
  const units: ExtractionUnit[] = RECORDS.map((record, index) => ({
    anchor:             `slide ${index + 1}`,
    textCharacters:     40,
    charts:             0,
    pictures:           1,
    diagrams:           0,
    tables:             0,
    flags:              [],
    layoutRiskPriority: record.priority,
    hidden:             false,
    renderedPage:       1,
    pictureRecords:     [{
      sha256:      record.key,
      bytesSha256: null,
      kind:        'raster',
      coverage:    record.coverage,
      placement:   placementCovering(record.coverage ?? 0.3),
      paragraph:   null,
      furniture:   record.furniture,
    }],
  }));
  return {
    schemaVersion: 1, extractorVersion: 13, extension: '.pptx', units
  } as unknown as ExtractionSidecar;
}

const FIXTURE_PDF_SCRIPT = [
  'import pymupdf, sys',
  'document = pymupdf.open()',
  `page = document.new_page(width=${PAGE_WIDTH_POINTS}, height=${PAGE_HEIGHT_POINTS})`,
  'page.draw_rect(pymupdf.Rect(50, 50, 900, 500), color=(0, 0, 1), fill=(0, 0, 1))',
  'document.save(sys.argv[1])',
].join('\n');

function writeFixturePdf(destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  const built = Bun.spawnSync([TEST_VENV_PYTHON, '-c', FIXTURE_PDF_SCRIPT, destination]);
  if (built.exitCode !== 0) throw new Error(`could not build the fixture PDF: ${built.stderr.toString()}`);
}

describe.skipIf(!venvIsAvailable)('the listing rule, in both of its copies', () => {
  test('`py/pictures.py` crops exactly the keys `describeEligibilityOf` calls eligible', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'vkb-picture-eligibility-'));
    try {
      const sidecar = sidecarFixture();
      const folder = join(scratch, 'deck.pptx');
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'meta.json'), JSON.stringify(sidecar));
      writeFixturePdf(join(folder, 'pages', 'source.pdf'));

      const run = Bun.spawnSync([TEST_VENV_PYTHON, PICTURES_PY, folder, '--floor', String(FLOOR)]);
      expect(run.exitCode, run.stderr.toString()).toBe(0);

      let cropped: string[];
      try {
        cropped = readdirSync(join(folder, 'pictures')).filter((entry) => entry.endsWith('.png')).map((entry) => entry.slice(0, -'.png'.length));
      } catch {
        cropped = []; // nothing was written, so the directory was never created
      }

      // Stated first, so a rule that moved on both sides at once still fails.
      expect(cropped.sort()).toEqual([...EXPECTED_ELIGIBLE_KEYS].sort());
      expect([...eligiblePictureKeysOf(sidecar, FLOOR)].sort()).toEqual([...EXPECTED_ELIGIBLE_KEYS].sort());

      const verdicts = new Map(
        run.stdout.toString().split('\n').filter((line) => line.trim())
          .map((line) => JSON.parse(line) as { key: string; written: string | null; reason: string })
          .map((outcome) => [outcome.key, outcome.reason]),
      );
      expect(verdicts.get('2'.repeat(64))).toBe('furniture');
      expect(verdicts.get('3'.repeat(64))).toBe('below-floor');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test('the floor is a setting, and moving it moves both copies the same way', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'vkb-picture-eligibility-floor-'));
    try {
      const sidecar = sidecarFixture();
      const folder = join(scratch, 'deck.pptx');
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'meta.json'), JSON.stringify(sidecar));
      writeFixturePdf(join(folder, 'pages', 'source.pdf'));

      const run = Bun.spawnSync([TEST_VENV_PYTHON, PICTURES_PY, folder, '--floor', '0']);
      expect(run.exitCode, run.stderr.toString()).toBe(0);
      const cropped = readdirSync(join(folder, 'pictures')).filter((entry) => entry.endsWith('.png')).map((entry) => entry.slice(0, -'.png'.length));

      expect(cropped.sort()).toEqual([...eligiblePictureKeysOf(sidecar, 0)].sort());
      expect(cropped).not.toContain('2'.repeat(64));
      expect(cropped).toHaveLength(4);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test('a record sitting exactly ON the floor is described, on both sides of the rule', () => {
    // The comparison is strict (`coverage < floor`); only a record exactly on the floor can tell `<` from `<=`.
    const scratch = mkdtempSync(join(tmpdir(), 'vkb-picture-eligibility-on-floor-'));
    try {
      const sidecar = sidecarFixture();
      const folder = join(scratch, 'deck.pptx');
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'meta.json'), JSON.stringify(sidecar));
      writeFixturePdf(join(folder, 'pages', 'source.pdf'));

      const run = Bun.spawnSync([TEST_VENV_PYTHON, PICTURES_PY, folder, '--floor', '0.3']);
      expect(run.exitCode, run.stderr.toString()).toBe(0);
      const cropped = readdirSync(join(folder, 'pictures')).filter((entry) => entry.endsWith('.png')).map((entry) => entry.slice(0, -'.png'.length));

      expect(cropped.sort()).toEqual([...EXPECTED_ELIGIBLE_KEYS].sort());
      expect([...eligiblePictureKeysOf(sidecar, 0.3)].sort()).toEqual([...EXPECTED_ELIGIBLE_KEYS].sort());
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
