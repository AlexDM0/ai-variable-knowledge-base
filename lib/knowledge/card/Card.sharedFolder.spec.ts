/**
 * A symlink stands in for a filesystem that folds case or Unicode composition: a second name for one
 * directory on every filesystem. In a probe process because `lib/platform/Paths.ts` resolves at module load.
 */
import { expect, test } from 'bun:test';

import { runScratchCorpusProbe } from '../../tooling/dev/CompileScratchCorpus';
import { libraryModulePath }     from '../../tooling/dev/LibraryModule';

test('two names for one folder are matched, and neither a name for a folder of its own nor one with none', async () => {
  const outcome = await runScratchCorpusProbe<{ shared: [string, string][]; ownSpelling: [string, string][] }>(
    {
      files: {
        'kb/_extracted/Finance/Budget memo.docx/text.txt': 'The memo sets out the budget.',
        'kb/_extracted/Finance/Other memo.docx/text.txt':  'Another memo altogether.',
      },
    },
    [
      'import { symlinkSync } from "fs";',
      'import { join } from "path";',
      `import { documentsSharingAnExtractionFolderWith } from ${JSON.stringify(libraryModulePath('knowledge/card/Card.ts'))};`,
      `import { EXTRACTION_ROOT } from ${JSON.stringify(libraryModulePath('platform/ExtractionLayout.ts'))};`,
      'symlinkSync(join(EXTRACTION_ROOT, "Finance", "Budget memo.docx"), join(EXTRACTION_ROOT, "Finance", "Revised memo.docx"));',
      'const shared = documentsSharingAnExtractionFolderWith(',
      '  ["Finance/Budget memo.docx", "Finance/Other memo.docx", "Finance/Never extracted.docx"],',
      '  ["Finance/Revised memo.docx", "Finance/Unrelated.docx"],',
      ');',
      'const ownSpelling = documentsSharingAnExtractionFolderWith(["Finance/Other memo.docx"], ["Finance/Other memo.docx"]);',
      'console.log(JSON.stringify({ shared: [...shared], ownSpelling: [...ownSpelling] }));',
    ].join('\n'),
  );
  expect(outcome.shared).toEqual([['Finance/Budget memo.docx', 'Finance/Revised memo.docx']]);
  expect(outcome.ownSpelling).toEqual([]);
});
