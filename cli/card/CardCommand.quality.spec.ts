import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs';
import { tmpdir } from 'os';
import { join }   from 'path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';
import { writeTestCardSync } from '../../lib/knowledge/card/CardFixtures';
import type { CardDocument } from '../../lib/knowledge/card/CardSchema';
import { VKB_ENTRY_POINT }   from '../../lib/tooling/dev/CliProcess';

const KB_DIRECTORY = '02 - Knowledgebase';
const SUMMARIES_DIRECTORY = 'summaries';
const DOCUMENT_PATH = 'Finance/Quarterly deck.pptx';
const CARD_RELATIVE_PATH = join(SUMMARIES_DIRECTORY, 'Finance', 'Quarterly deck.json');

let corpusRoot = '';

const cardAbsolutePath = (): string => join(corpusRoot, KB_DIRECTORY, CARD_RELATIVE_PATH);
const cardOnDisk = (): CardDocument => JSON.parse(readFileSync(cardAbsolutePath(), 'utf8')) as CardDocument;

function fill(patch: unknown): { output: string; exitCode: number } {
  const started = Bun.spawnSync(['bun', VKB_ENTRY_POINT, 'card', 'fill', CARD_RELATIVE_PATH], {
    env:   { PATH: process.env['PATH'] ?? '', VKB_WORK_ROOT: corpusRoot },
    stdin: new TextEncoder().encode(JSON.stringify(patch)),
  });
  return { output: `${started.stdout.toString()}${started.stderr.toString()}`, exitCode: started.exitCode ?? 1 };
}

function writeCard(overrides: Partial<CardDocument> = {}): void {
  writeTestCardSync(cardAbsolutePath(), {
    title:         DOCUMENT_PATH,
    sources:       [DOCUMENT_PATH],
    sourceVersion: 1,
    purpose:       'A written reading of this quarterly deck.',
    keyPoints:     '- Revenue is reported for two regions.',
    ...overrides,
  });
}

beforeAll(() => {
  corpusRoot = mkdtempSync(join(tmpdir(), 'vkb-card-quality-'));
  mkdirSync(join(corpusRoot, '.vkb'), { recursive: true });
  writeFileSync(
    join(corpusRoot, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name: 'Example', content_language: 'en', kb_dir: KB_DIRECTORY, summaries_dir: SUMMARIES_DIRECTORY
    }),
  );
});

afterAll(() => {
  if (corpusRoot) rmSync(corpusRoot, { recursive: true, force: true });
});

describe('vkb card fill — the quality estimate', () => {
  test('accepts an estimate and stores it whole', () => {
    writeCard();
    const basis = 'Signed and dated; the figures in the text match the table on slide 4.\n\n- No open review comments.';
    const { output, exitCode } = fill({ quality: { estimate: 0.9, basis } });
    expect(exitCode, output).toBe(0);
    expect(cardOnDisk().quality).toEqual({ estimate: 0.9, basis });
  });

  test('stores the basis losslessly — paragraph breaks and emphasis survive the round trip', () => {
    writeCard();
    const basis = '**A draft.**\n\n- Undated.\n  - And the totals on slide 3 do not add up.';
    fill({ quality: { estimate: 0.2, basis } });
    expect(cardOnDisk().quality?.basis).toBe(basis);
  });

  test('null withdraws an estimate somebody made', () => {
    writeCard({ quality: { estimate: 0.4, basis: 'A working document.' } });
    const { output, exitCode } = fill({ quality: null });
    expect(exitCode, output).toBe(0);
    expect(cardOnDisk().quality).toBeNull();
  });

  test('omitting the field leaves a stored estimate alone — the other answer from null', () => {
    writeCard({ quality: { estimate: 0.4, basis: 'A working document.' } });
    fill({ purpose: 'A corrected reading of this quarterly deck.' });
    expect(cardOnDisk().quality).toEqual({ estimate: 0.4, basis: 'A working document.' });
  });

  test('refuses an estimate outside 0..1 with the field path, and writes nothing', () => {
    writeCard({ quality: { estimate: 0.4, basis: 'A working document.' } });
    const { output, exitCode } = fill({ quality: { estimate: 8, basis: 'Eight out of ten.' } });
    expect(exitCode).toBe(1);
    expect(output).toContain('quality.estimate');
    expect(cardOnDisk().quality).toEqual({ estimate: 0.4, basis: 'A working document.' });
  });
});

describe('the quality estimate touches nothing but itself', () => {
  /** The card as stored, with the one field a quality fill is allowed to change blanked out. */
  const storedCardApartFromQuality = (): string => JSON.stringify({ ...cardOnDisk(), quality: null });

  test('writing, revising and withdrawing one leaves every other stored byte as it was', () => {
    writeCard();
    const before = storedCardApartFromQuality();
    for (const quality of [
      { estimate: 0.9, basis: 'Signed and dated.' },
      { estimate: 0.5, basis: 'On a second look, nothing in it supports the headline figure.' },
      null,
    ]) {
      const { output, exitCode } = fill({ quality });
      expect(exitCode, output).toBe(0);
      expect(cardOnDisk().quality).toEqual(quality);
      expect(storedCardApartFromQuality()).toBe(before);
    }
  });
});
