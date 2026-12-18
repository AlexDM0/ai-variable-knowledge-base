/** `vkb card fill` and `confidential`: `text` and `value` are a reader's judgment, `markers` stays derived. */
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
import { TOOL_ROOT }         from '../../platform/ToolRoot';
import { writeTestCardSync } from './CardFixtures';
import type { CardDocument } from './CardSchema';

const KB_DIRECTORY = '02 - Knowledgebase';
const SUMMARIES_DIRECTORY = 'summaries';
const CARD_RELATIVE_PATH = join(SUMMARIES_DIRECTORY, 'Programma', 'Overzicht.json');

let corpusRoot = '';
const cardAbsolutePath = () => join(corpusRoot, KB_DIRECTORY, CARD_RELATIVE_PATH);
const cardOnDisk = (): CardDocument => JSON.parse(readFileSync(cardAbsolutePath(), 'utf8')) as CardDocument;

function runFill(patch: unknown): { output: string; exitCode: number } {
  const started = Bun.spawnSync(['bun', join(TOOL_ROOT, 'vkb.ts'), 'card', 'fill', CARD_RELATIVE_PATH], {
    env:   { PATH: process.env['PATH'] ?? '', VKB_WORK_ROOT: corpusRoot },
    stdin: new TextEncoder().encode(JSON.stringify(patch)),
  });
  return { output: `${started.stdout.toString()}${started.stderr.toString()}`, exitCode: started.exitCode ?? 1 };
}

beforeAll(() => {
  corpusRoot = mkdtempSync(join(tmpdir(), 'vkb-fill-confidential-'));
  mkdirSync(join(corpusRoot, '.vkb'), { recursive: true });
  writeFileSync(
    join(corpusRoot, '.vkb', 'config.json'),
    JSON.stringify(
      {
        corpus_name: 'Fill', content_language: 'nl', kb_dir: KB_DIRECTORY, summaries_dir: SUMMARIES_DIRECTORY 
      },
      null,
      2,
    ),
  );
  writeTestCardSync(cardAbsolutePath(), { confidential: { text: 'nee — prefill van de bestandsnaam', value: false, markers: ['conf'] }, });
});

afterAll(() => {
  if (corpusRoot) rmSync(corpusRoot, { recursive: true, force: true });
});

describe('vkb card fill and the confidential field', () => {
  test('text and value are written; markers survive a patch that names only those two', () => {
    const { output, exitCode } = runFill({ confidential: { text: 'ja — elke pagina draagt de voettekst "Classification: Internal Use"', value: true }, });
    expect(exitCode, output).toBe(0);
    const card = cardOnDisk();
    expect(card.confidential.text).toContain('Internal Use');
    expect(card.confidential.value).toBe(true);
    expect(card.confidential.markers).toEqual(['conf']);
  });

  test('markers sent in the patch are reported as ignored and left as derived', () => {
    const { output, exitCode } = runFill({ confidential: { text: 'bijgesteld', markers: ['totally-new-marker'] } });
    expect(exitCode, output).toBe(0);
    expect(output).toContain('confidential.markers');
    const card = cardOnDisk();
    expect(card.confidential.markers).toEqual(['conf']);
    expect(card.confidential.text).toBe('bijgesteld');
    expect(card.confidential.value).toBe(true);
  });

  test('a non-object confidential is refused before anything is written', () => {
    const before = readFileSync(cardAbsolutePath(), 'utf8');
    const { output, exitCode } = runFill({ confidential: 'ja' });
    expect(exitCode).not.toBe(0);
    expect(output).toContain('confidential');
    expect(readFileSync(cardAbsolutePath(), 'utf8')).toBe(before);
  });

  test('a kb-dir-prefixed path gets pointed at the path that exists', () => {
    const started = Bun.spawnSync(
      ['bun', join(TOOL_ROOT, 'vkb.ts'), 'card', 'fill', join(KB_DIRECTORY, CARD_RELATIVE_PATH)],
      { env: { PATH: process.env['PATH'] ?? '', VKB_WORK_ROOT: corpusRoot }, stdin: new TextEncoder().encode('{}') },
    );
    const output = `${started.stdout.toString()}${started.stderr.toString()}`;
    expect(started.exitCode).not.toBe(0);
    expect(output).toContain('relative to the knowledge base');
    expect(output).toContain(`did you mean "${CARD_RELATIVE_PATH.replaceAll('\\', '/')}"`);
  });

  test('a text of the wrong type is refused by validation, with the field path', () => {
    const before = readFileSync(cardAbsolutePath(), 'utf8');
    const { output, exitCode } = runFill({ confidential: { text: 42 } });
    expect(exitCode).not.toBe(0);
    expect(output).toContain('confidential.text');
    expect(readFileSync(cardAbsolutePath(), 'utf8')).toBe(before);
  });
});
