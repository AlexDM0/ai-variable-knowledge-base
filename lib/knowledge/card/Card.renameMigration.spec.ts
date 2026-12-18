/**
 * Which card a rename migration may replace, through `vkb card move`: only the renamed document's own
 * unfilled scaffold, wherever it stands. Through the real binary because `lib/platform/Paths.ts`
 * resolves the working directory at module load.
 */
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join }                                  from 'path';
import { expect, test }                          from 'bun:test';

import { runVkb }                         from '../../tooling/dev/CliProcess';
import { cardStating, withScratchCorpus } from '../../tooling/dev/CompileScratchCorpus';
import type { CardDocument }              from './CardSchema';

function unfilledCardFor(documentPath: string): CardDocument {
  const card = cardStating(documentPath);
  card.purpose = '';
  card.keyPoints = '';
  return card;
}

function writtenCardFor(documentPath: string, prose: string): CardDocument {
  const card = cardStating(documentPath);
  card.purpose = prose;
  return card;
}

function activeManifestRecord(documentPath: string) {
  return {
    path: documentPath, sha256: '0'.repeat(64), size: 1, mtime: '2026-09-01T00:00:00.000Z', version: 1,
  };
}

interface CardOnDisk {
  path:    string;
  sources: string[];
  purpose: string;
}

function cardsIn(workingDirectory: string): CardOnDisk[] {
  const summariesRoot = join(workingDirectory, 'kb', 'summaries');
  return (readdirSync(summariesRoot, { recursive: true }) as string[])
    .filter((relativePath) => relativePath.endsWith('.json'))
    .map((relativePath) => {
      const card = JSON.parse(readFileSync(join(summariesRoot, relativePath), 'utf8')) as { sources: string[]; purpose: string };
      return { path: `summaries/${relativePath.split('\\').join('/')}`, sources: card.sources, purpose: card.purpose };
    })
    .sort((left, right) => left.path.localeCompare(right.path));
}

async function moveCard(
  cards: Record<string, CardDocument>,
  activeDocuments: string[],
  oldPath: string,
  newPath: string,
): Promise<CardOnDisk[]> {
  const manifest = { files: Object.fromEntries(activeDocuments.map((documentPath) => [documentPath, activeManifestRecord(documentPath)])) };
  return withScratchCorpus(
    { cards, files: { 'kb/manifest.json': JSON.stringify(manifest) } },
    async (workingDirectory) => {
      const moved = await runVkb(['card', 'move', oldPath, newPath], { workingDirectory });
      expect(moved.exitCode, `${moved.standardOutput}\n${moved.standardError}`).toBe(0);
      expect(existsSync(join(workingDirectory, 'kb', 'summaries'))).toBe(true);
      return cardsIn(workingDirectory);
    },
  );
}

const OLD_REPORT = 'Finance/Drafts/Old report.docx';
const OLD_PROSE = 'The written reading of the old report.';

test('a scaffold for another document standing at the target is a collision, and survives', async () => {
  const otherReport = 'Finance/2024/Report.docx';
  const renamedTo = 'Finance/2025/Report.docx';

  const cards = await moveCard(
    { 'Finance/Report': unfilledCardFor(otherReport), 'Finance/Old report': writtenCardFor(OLD_REPORT, OLD_PROSE) },
    [otherReport, renamedTo],
    OLD_REPORT,
    renamedTo,
  );

  expect(cards.find((card) => card.path === 'summaries/Finance/Report.json')?.sources, 'the other document\'s card is still its own').toEqual([
    otherReport,
  ]);
  expect(cards.find((card) => card.path === 'summaries/Finance/Old report.json')).toMatchObject({ sources: [renamedTo], purpose: OLD_PROSE });
});

test('the renamed document\'s own scaffold at the target is replaced by the card', async () => {
  const renamedTo = 'Finance/2025/Report.docx';

  const cards = await moveCard(
    { 'Finance/Report': unfilledCardFor(renamedTo), 'Finance/Old report': writtenCardFor(OLD_REPORT, OLD_PROSE) },
    [renamedTo],
    OLD_REPORT,
    renamedTo,
  );

  expect(cards).toEqual([{ path: 'summaries/Finance/Report.json', sources: [renamedTo], purpose: OLD_PROSE }]);
});

test('the renamed document\'s own scaffold is replaced where sync wrote it, beside a card already at the target', async () => {
  // The old card already holds the new path's card location, so sync put the scaffold beside it.
  const oldPath = 'Finance/Budget memo.docx';
  const newPath = 'Finance/Archive/Budget memo.docx';

  const cards = await moveCard(
    { 'Finance/Budget memo': writtenCardFor(oldPath, OLD_PROSE), 'Finance/Budget memo (Archive)': unfilledCardFor(newPath) },
    [newPath],
    oldPath,
    newPath,
  );

  expect(cards).toEqual([{ path: 'summaries/Finance/Budget memo.json', sources: [newPath], purpose: OLD_PROSE }]);
});
