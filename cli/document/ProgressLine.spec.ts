import {
  afterEach,
  describe,
  expect,
  test
} from 'bun:test';

import { clearProgressLine, writeProgressLine } from './ProgressLine';

// The suite runs with standard error redirected, so the terminal is stubbed here.
describe('ProgressLine', () => {
  const realIsTerminal = process.stderr.isTTY;
  const realWrite = process.stderr.write.bind(process.stderr);
  let written: string[] = [];

  function pretendStandardErrorIs(terminal: boolean): void {
    written = [];
    Object.defineProperty(process.stderr, 'isTTY', { value: terminal, configurable: true, writable: true });
    process.stderr.write = ((chunk: string) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
  }

  afterEach(() => {
    process.stderr.write = realWrite;
    Object.defineProperty(process.stderr, 'isTTY', { value: realIsTerminal, configurable: true, writable: true });
  });

  test('writes nothing at all when standard error is not a terminal', () => {
    pretendStandardErrorIs(false);
    writeProgressLine(3, 574, 'Beleid/Verslag.docx');
    clearProgressLine();
    expect(written).toEqual([]);
  });

  test('rewrites one line, counter first, when a person is watching', () => {
    pretendStandardErrorIs(true);
    writeProgressLine(3, 574, 'Beleid/Verslag.docx');
    expect(written).toHaveLength(1);
    expect(written[0]).toStartWith('\r  [3/574] Beleid/Verslag.docx');
    expect(written[0]).toBe(`\r  [3/574] ${'Beleid/Verslag.docx'.padEnd(60)}`);
  });

  test('shows a bare count until the script has stated its total', () => {
    pretendStandardErrorIs(true);
    writeProgressLine(7, null, 'Ops/Notes.docx');
    expect(written[0]).toStartWith('\r  [7] Ops/Notes.docx');
  });

  test('shows the tail of a long path, which is the half that identifies it', () => {
    pretendStandardErrorIs(true);
    const longPath = `Beleid/${'Diep genest programma/'.repeat(6)}Verslag.docx`;
    writeProgressLine(1, 2, longPath);
    expect(written[0]).toBe(`\r  [1/2] ${longPath.slice(-60)}`);
    expect(written[0]).toEndWith('Verslag.docx');
  });

  test('the clear covers the whole line, counter included, and returns the cursor', () => {
    pretendStandardErrorIs(true);
    writeProgressLine(574, 574, 'Beleid/Verslag.docx');
    const widest = written[0]!.length - 1;
    clearProgressLine();
    expect(written[1]).toBe(`\r${' '.repeat(76)}\r`);
    expect(written[1]!.length - 2).toBeGreaterThanOrEqual(widest);
  });
});
