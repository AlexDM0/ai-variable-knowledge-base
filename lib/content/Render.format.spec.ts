/**
 * A render of a format no converter takes is refused before anything is written, and before
 * `pdftoppm` is looked for. Through the real binary: `lib/content/Render.ts` resolves the working
 * directory at module load.
 */
import { readdir }      from 'fs/promises';
import { expect, test } from 'bun:test';

import { runVkb }            from '../tooling/dev/CliProcess';
import { withScratchCorpus } from '../tooling/dev/CompileScratchCorpus';

const TEXT_DOCUMENT = 'Notes/Meeting notes 2026.txt';
const SCRATCH_CORPUS = { files: { [`01 - Sources/${TEXT_DOCUMENT}`]: 'Plain meeting notes by Alex Example of Example Agency.' } };

async function entriesUnder(workingDirectory: string): Promise<string[]> {
  return (await readdir(workingDirectory, { recursive: true })).map(String).sort();
}

test('a format nothing converts is refused for the format, and leaves no pages folder behind', async () => {
  await withScratchCorpus(SCRATCH_CORPUS, async (workingDirectory) => {
    const before = await entriesUnder(workingDirectory);
    const result = await runVkb(['render', TEXT_DOCUMENT], { workingDirectory });
    expect(result.exitCode).toBe(1);
    expect(result.standardError).toContain('Cannot render: cannot render a .txt file — supported: .pdf, ');
    const after = await entriesUnder(workingDirectory);
    expect(after.filter((entry) => entry.split('/').at(-1) === 'pages'), 'a refused render created a pages/ folder').toEqual([]);
    expect(after, 'a refused render wrote into the working directory').toEqual(before);
  });
}, 30000);
