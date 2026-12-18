/**
 * The counts `lib/tooling/dev/LibraryModule.ts` states about itself, measured against the tree and
 * asserted in the same English words the docblock uses.
 */
import { readFileSync }               from 'fs';
import { join, relative }             from 'path';
import { describe, expect, test }     from 'bun:test';
import { LIB_ROOT, TOOL_ROOT }        from '../../platform/ToolRoot';
import { typeScriptSourceFilesUnder } from './TypeScriptSourceFiles';

const LIBRARY_MODULE_FILE = join(LIB_ROOT, 'tooling', 'dev', 'LibraryModule.ts');

/** This suite names the helper to count it, so the grep finds it; excluded like the module's own four. */
const THIS_SUITE = join(LIB_ROOT, 'tooling', 'dev', 'LibraryModule.spec.ts');

const NOT_OUR_SOURCE = new Set(['node_modules', '.git', '.venv', '.claude', 'templates']);

/** The English number words the docblock uses; `numberWord` throws above its ceiling rather than guess. */
const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TENS_WORDS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

const HIGHEST_NUMBER_WORD = 999;

function numberWord(value: number): string {
  if (value > HIGHEST_NUMBER_WORD) {
    throw new Error(`numberWord cannot spell ${value}: extend NUMBER_WORDS and TENS_WORDS past ${HIGHEST_NUMBER_WORD} first.`);
  }
  if (value < 20) return NUMBER_WORDS[value]!;
  if (value >= 100) {
    const hundreds = `${NUMBER_WORDS[Math.floor(value / 100)]!} hundred`;
    const remainder = value % 100;
    return remainder === 0 ? hundreds : `${hundreds} and ${numberWord(remainder)}`;
  }
  const tens = TENS_WORDS[Math.floor(value / 10)]!;
  const units = value % 10;
  return units === 0 ? tens : `${tens}-${NUMBER_WORDS[units]}`;
}

function callSiteCountsByFile(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const absolutePath of typeScriptSourceFilesUnder(TOOL_ROOT, { excludedEntryNames: NOT_OUR_SOURCE })) {
    if (absolutePath === THIS_SUITE) continue;
    const occurrences = readFileSync(absolutePath, 'utf8').split('libraryModulePath(').length - 1;
    if (occurrences > 0) counts.set(relative(TOOL_ROOT, absolutePath), occurrences);
  }
  return counts;
}

describe('LibraryModule.ts states counts a reader can reproduce', () => {
  test('the docblock names the number of call sites and files the tree actually holds', () => {
    const counts = callSiteCountsByFile();
    const ownFile = relative(TOOL_ROOT, LIBRARY_MODULE_FILE);

    // The four the docblock tells the reader to subtract: the declaration, the grep line, two examples.
    expect(counts.get(ownFile), 'LibraryModule.ts should hold exactly the four occurrences its docblock accounts for').toBe(4);

    const callSiteTotal = [...counts].filter(([file]) => file !== ownFile).reduce((sum, [, count]) => sum + count, 0);
    const fileTotal = [...counts.keys()].filter((file) => file !== ownFile).length;

    const docblock = readFileSync(LIBRARY_MODULE_FILE, 'utf8');
    expect(
      docblock,
      `The tree holds ${callSiteTotal} call sites — write "${numberWord(callSiteTotal)}" in the docblock.`,
    ).toContain(`${numberWord(callSiteTotal)} call sites`);
    expect(
      docblock,
      `The tree holds ${callSiteTotal} call sites across ${fileTotal} files — write "${numberWord(callSiteTotal)} of them, across ${numberWord(fileTotal)} files".`,
    ).toContain(`${numberWord(callSiteTotal)} of them, across ${numberWord(fileTotal)} files`);
  });

  test('the five prose mentions it tells the reader to subtract are still five', () => {
    // CLAUDE.md prose mentions, which a grep finds and a call-site count must not.
    const instructionFiles = typeScriptSourceFilesUnder(TOOL_ROOT, { excludedEntryNames: NOT_OUR_SOURCE });
    expect(instructionFiles.every((file) => !file.endsWith('CLAUDE.md'))).toBe(true);

    const proseMentions = ['tooling/CLAUDE.md', 'content/CLAUDE.md', 'knowledge/CLAUDE.md']
      // With the parenthesis, as the docblock's grep has it; the bare name finds three more.
      .map((relativePath) => readFileSync(join(LIB_ROOT, relativePath), 'utf8').split('libraryModulePath(').length - 1)
      .reduce((sum, count) => sum + count, 0);

    expect(proseMentions, 'the docblock tells a reader to subtract five prose mentions').toBe(5);
  });
});
