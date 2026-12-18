import { readFileSync, symlinkSync } from 'fs';
import { join }                      from 'path';
import { expect, test }              from 'bun:test';

import { runVkb }                         from '../../tooling/dev/CliProcess';
import { cardStating, withScratchCorpus } from '../../tooling/dev/CompileScratchCorpus';
import type { CardDocument }              from '../card/CardSchema';

interface IndexedChunkFacts {
  doc:           string;
  anchor:        string;
  status?:       string;
  confidential?: true;
}

interface IndexFacts {
  vocabulary: string[];
  chunks:     IndexedChunkFacts[];
}

async function indexOf(layout: Parameters<typeof withScratchCorpus>[0]): Promise<IndexFacts> {
  return withScratchCorpus(layout, async (workingDirectory) => {
    const built = await runVkb(['index'], { workingDirectory });
    expect(built.exitCode, `${built.standardOutput}\n${built.standardError}`).toBe(0);
    const index = JSON.parse(readFileSync(join(workingDirectory, 'kb', 'index', 'bm25.json'), 'utf8')) as {
      documentFrequencies: Record<string, number>;
      chunks:              IndexedChunkFacts[];
    };
    return { vocabulary: Object.keys(index.documentFrequencies), chunks: index.chunks };
  });
}

/** A card the way the scaffold leaves one: every derived field set, and no prose. */
function unfilledCardFor(documentPath: string, title: string): CardDocument {
  const card = cardStating(documentPath);
  card.title = title;
  card.purpose = '';
  card.keyPoints = '';
  return card;
}

function manifestRecord(documentPath: string, status: 'active' | 'deleted') {
  return {
    path:    documentPath,
    sha256:  '0'.repeat(64),
    size:    1,
    mtime:   '2026-09-01T00:00:00.000Z',
    version: 1,
    ...(status === 'deleted' ? { status: 'deleted', deleted_at: '2026-09-02T00:00:00.000Z' } : {}),
  };
}

test('an unfilled card contributes no chunk, and still stamps its document', async () => {
  const scaffolded = 'Finance/Quarterly figures.docx';
  const carded = 'Finance/Annual plan.docx';
  const titleWord = 'zeppelinhangar';
  const unfilled = unfilledCardFor(scaffolded, `The ${titleWord} figures`);
  unfilled.status = { text: 'draft', value: 'draft' };
  unfilled.confidential = { text: 'yes', value: true, markers: [] };

  const index = await indexOf({
    cards: { 'Finance/Quarterly figures': unfilled, 'Finance/Annual plan': cardStating(carded) },
    files: {
      [`kb/_extracted/${scaffolded}/text.txt`]: 'The tables list the regional budget by quarter.',
      [`kb/_extracted/${carded}/text.txt`]:     'The plan sets the targets for the year.',
    },
  });

  expect(index.chunks.filter((chunk) => chunk.doc === scaffolded && chunk.anchor === 'card'), 'no card chunk for the unfilled card').toEqual([]);
  expect(index.vocabulary, 'not a word of its title').not.toContain(titleWord);
  expect(index.chunks.filter((chunk) => chunk.doc === carded && chunk.anchor === 'card')).toHaveLength(1);

  const textChunks = index.chunks.filter((chunk) => chunk.doc === scaffolded);
  expect(textChunks.length, 'the document itself is indexed').toBeGreaterThan(0);
  for (const chunk of textChunks) {
    expect(chunk.status, 'labelled with the status its card states').toBe('draft');
    expect(chunk.confidential, 'and with the confidentiality').toBe(true);
  }
});

test('a document the manifest records as deleted is indexed nowhere, its text and its card alike', async () => {
  const deleted = 'Finance/Withdrawn memo.docx';
  const live = 'Finance/Current memo.docx';
  const deletedTextWord = 'kwartaalbegroting';
  const deletedCardWord = 'luchtschipwerf';
  const bundledCardWord = 'bundelbegroting';

  const cardOfTheDeleted = cardStating(deleted);
  cardOfTheDeleted.purpose = `The memo budgets the ${deletedCardWord}.`;
  // A bundled card with one live source keeps its place, under that source.
  const bundled = cardStating(deleted);
  bundled.sources = [deleted, live];
  bundled.purpose = `Both memos budget the ${bundledCardWord}.`;

  const manifest = { files: { [deleted]: manifestRecord(deleted, 'deleted'), [live]: manifestRecord(live, 'active') } };
  const index = await indexOf({
    cards: { 'Finance/Withdrawn memo': cardOfTheDeleted, 'Finance/Both memos': bundled },
    files: {
      [`kb/_extracted/${deleted}/text.txt`]: `The withdrawn memo sets out the ${deletedTextWord}.`,
      [`kb/_extracted/${live}/text.txt`]:    'The current memo sets out the budget.',
      'kb/manifest.json':                    JSON.stringify(manifest),
    },
  });

  expect(index.chunks.filter((chunk) => chunk.doc === deleted), 'no chunk under the deleted document').toEqual([]);
  expect(index.vocabulary, 'not a word of its text').not.toContain(deletedTextWord);
  expect(index.vocabulary, 'nor of the card resting only on it').not.toContain(deletedCardWord);

  expect(index.chunks.filter((chunk) => chunk.doc === live && chunk.anchor !== 'card').length, 'the live document is indexed').toBeGreaterThan(0);
  expect(index.chunks.filter((chunk) => chunk.doc === live && chunk.anchor === 'card'), 'and the bundled card with it').toHaveLength(1);
  expect(index.vocabulary).toContain(bundledCardWord);
});

/** A folder made from a decomposed path is spelled decomposed on disk, while the manifest composes. */
test('a deleted document is left out whichever composition its folder is spelled in, and a live one sharing its name is not', async () => {
  const deleted = 'Finance/Café memo.docx'.normalize('NFC');
  const live = 'Finance/Crème plan.docx'.normalize('NFC');
  const deletedTextWord = 'kwartaalbegroting';
  const liveTextWord = 'herzieningsronde';

  const manifest = {
    files: {
      [deleted]:               manifestRecord(deleted, 'deleted'),
      [live.normalize('NFD')]: manifestRecord(live.normalize('NFD'), 'deleted'),
      [live]:                  manifestRecord(live, 'active'),
    },
  };
  const index = await indexOf({
    files: {
      [`kb/_extracted/${deleted.normalize('NFD')}/text.txt`]: `The withdrawn memo sets out the ${deletedTextWord}.`,
      [`kb/_extracted/${live}/text.txt`]:                     `The plan, revised in the ${liveTextWord}.`,
      'kb/manifest.json':                                     JSON.stringify(manifest),
    },
  });

  expect(index.vocabulary, 'not a word of the deleted document, its folder spelled decomposed').not.toContain(deletedTextWord);
  expect(index.vocabulary, 'while the live document of a name a deleted record also has is indexed').toContain(liveTextWord);
  expect(index.chunks.filter((chunk) => chunk.doc === live).length).toBeGreaterThan(0);
});

/**
 * A case-folding rename leaves the folder under the deleted spelling holding the live text. The second
 * name is a symlink, which the walk does not descend, so the walk reports the deleted spelling alone.
 */
test('a folder whose on-disk name is a deleted record\'s is indexed under the live document that opens it', async () => {
  const deleted = 'Finance/Budget memo.docx';
  const live = 'Finance/Revised memo.docx';
  const liveTextWord = 'herzieningsronde';
  const heldCardWord = 'luchtschipwerf';

  const heldCard = cardStating(deleted);
  heldCard.purpose = `The memo budgets the ${heldCardWord}.`;
  const manifest = { files: { [deleted]: manifestRecord(deleted, 'deleted'), [live]: manifestRecord(live, 'active') } };
  const index = await withScratchCorpus(
    {
      cards: { 'Finance/Budget memo': heldCard },
      files: {
        [`kb/_extracted/${deleted}/text.txt`]: `The revised memo, written in the ${liveTextWord}.`,
        'kb/manifest.json':                    JSON.stringify(manifest),
      },
    },
    async (workingDirectory) => {
      const extractedRoot = join(workingDirectory, 'kb', '_extracted');
      symlinkSync(join(extractedRoot, deleted), join(extractedRoot, live));
      const built = await runVkb(['index'], { workingDirectory });
      expect(built.exitCode, `${built.standardOutput}\n${built.standardError}`).toBe(0);
      return JSON.parse(readFileSync(join(workingDirectory, 'kb', 'index', 'bm25.json'), 'utf8')) as {
        documentFrequencies: Record<string, number>;
        chunks:              IndexedChunkFacts[];
      };
    },
  );
  const vocabulary = Object.keys(index.documentFrequencies);

  expect(vocabulary, 'the live text is indexed').toContain(liveTextWord);
  expect(index.chunks.filter((chunk) => chunk.doc === live).length, 'under the live document').toBeGreaterThan(0);
  expect(index.chunks.filter((chunk) => chunk.doc === deleted), 'and nothing under the deleted one').toEqual([]);
  expect(vocabulary, 'the held card stays out').not.toContain(heldCardWord);
});
