/**
 * Each stage that rewrites a derived artifact may only be called by the three stages already
 * rewriting the corpus; a reader calling one would move a file under someone who asked a question.
 * Known limit: a caller is found by text scan for `name(`, so prose must name a stage without `(`.
 */
import { readFileSync }           from 'fs';
import { relative }               from 'path';
import { describe, expect, test } from 'bun:test';

import { TOOL_ROOT }                  from '../platform/ToolRoot';
import { typeScriptSourceFilesUnder } from '../tooling/dev/TypeScriptSourceFiles';

/** Every non-spec TypeScript file, repo-rooted; a spec driving a stage is not a caller. */
function productionSourceFiles(): { path: string; text: string }[] {
  return ['lib', 'cli']
    .flatMap((directory) => typeScriptSourceFilesUnder(`${TOOL_ROOT}/${directory}`))
    .filter((filePath) => !filePath.endsWith('.spec.ts') && !filePath.endsWith('.spec.tsx'))
    .map((filePath) => ({ path: relative(TOOL_ROOT, filePath).split('\\').join('/'), text: readFileSync(filePath, 'utf8') }));
}

function callersOf(stage: string, definedIn: string): string[] {
  return productionSourceFiles()
    .filter((file) => file.path !== definedIn)
    .filter((file) => file.text.includes(`${stage}(`))
    .map((file) => file.path)
    .sort();
}

const THE_THREE_CALLERS = [
  'cli/sync/SyncCommand.ts',
  'lib/pipeline/Rebuild.ts',
  'lib/tooling/Update.ts',
];

describe('the stages that rewrite a derived artifact', () => {
  test('the scan finds the tool before anything is concluded from what it did not find', () => {
    const files = productionSourceFiles();
    // A walk that stopped resolving would pass every assertion below by finding no caller.
    expect(files.length).toBeGreaterThan(100);
    expect(files.map((file) => file.path)).toContain('lib/pipeline/Rebuild.ts');
  });

  test('ensureExpansionTable has exactly the three callers, and no reader among them', () => {
    expect(callersOf('ensureExpansionTable', 'lib/pipeline/ExpansionTable.ts')).toEqual(THE_THREE_CALLERS);
  });

  test('ensureDenseIndex has exactly the same three', () => {
    expect(callersOf('ensureDenseIndex', 'lib/pipeline/DenseIndex.ts')).toEqual(THE_THREE_CALLERS);
  });

  test('ensurePictureIndex has exactly the same three', () => {
    expect(callersOf('ensurePictureIndex', 'lib/pipeline/PictureIndex.ts')).toEqual(THE_THREE_CALLERS);
  });

  test('writeFullTextForEveryDocument has exactly the same three', () => {
    expect(callersOf('writeFullTextForEveryDocument', 'lib/content/extraction/FullText.ts')).toEqual(THE_THREE_CALLERS);
  });

  test('writeFullText is reached through that sweep and from nowhere else', () => {
    expect(callersOf('writeFullText', 'lib/content/extraction/FullText.ts')).toEqual([]);
  });
});
