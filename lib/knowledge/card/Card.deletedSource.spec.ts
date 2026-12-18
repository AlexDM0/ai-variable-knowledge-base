import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs';
import { tmpdir } from 'os';
import { join }   from 'path';
import {
  afterEach,
  describe,
  expect,
  test
} from 'bun:test';
import { libraryModulePath }                                                             from '../../tooling/dev/LibraryModule';
import { cardsWhoseDocumentsHaveAllLeft, deletedDocumentsNoCardNames, type CardSummary } from './Card';
import { testCard }                                                                      from './CardFixtures';
import { isStubCard, type CardDocument }                                                 from './CardSchema';

function summaryFor(name: string, sources: string[]): CardSummary {
  const document: CardDocument = testCard({ title: name, sources });
  return {
    cardPath:      `summaries/${name}.json`,
    absolutePath:  `/corpus/summaries/${name}.json`,
    title:         name,
    status:        document.status.value,
    purpose:       document.purpose,
    sourceVersion: 1,
    isStub:        isStubCard(document),
    document,
  };
}

const GONE = 'Programma/Withdrawn.docx';
const ALSO_GONE = 'Programma/Also withdrawn.docx';
const LIVE = 'Programma/Interview.docx';
const deleted = new Set([GONE, ALSO_GONE]);

describe('cardsWhoseDocumentsHaveAllLeft', () => {
  test('takes the card whose one document has left the corpus', () => {
    const withdrawn = summaryFor('Withdrawn', [GONE]);
    expect(cardsWhoseDocumentsHaveAllLeft([withdrawn, summaryFor('Interview', [LIVE])], deleted)).toEqual([withdrawn]);
  });

  test('leaves a card whose document is still in the corpus', () => {
    expect(cardsWhoseDocumentsHaveAllLeft([summaryFor('Interview', [LIVE])], deleted)).toEqual([]);
  });

  test('leaves a card with ANY live source, however many of its documents are gone', () => {
    expect(cardsWhoseDocumentsHaveAllLeft([summaryFor('Bundled', [GONE, LIVE])], deleted)).toEqual([]);
  });

  test('takes a card only when every one of its sources is gone', () => {
    const allGone = summaryFor('Both gone', [GONE, ALSO_GONE]);
    expect(cardsWhoseDocumentsHaveAllLeft([allGone], deleted)).toEqual([allGone]);
  });

  test('leaves a card that names no source — nothing connects it to a deletion', () => {
    expect(cardsWhoseDocumentsHaveAllLeft([summaryFor('Orphan', [])], deleted)).toEqual([]);
  });

  test('matches source paths after NFC normalization', () => {
    const decomposed = 'Programma/Vergaderingen/Coördinatie.docx'.normalize('NFD');
    const composed = 'Programma/Vergaderingen/Coördinatie.docx'.normalize('NFC');
    const card = summaryFor('Coordination', [decomposed]);
    expect(cardsWhoseDocumentsHaveAllLeft([card], new Set([composed]))).toEqual([card]);
  });

  test('returns each card once even when collectCards mapped it under several sources', () => {
    const card = summaryFor('Both gone', [GONE, ALSO_GONE]);
    expect(cardsWhoseDocumentsHaveAllLeft([card, card], deleted)).toEqual([card]);
  });
});

describe('deletedDocumentsNoCardNames', () => {
  test('names a deleted document no remaining card names — one never carded, or whose card moved on', () => {
    expect(deletedDocumentsNoCardNames([GONE], [summaryFor('Interview', [LIVE])])).toEqual([GONE]);
  });

  test('leaves a deleted document a remaining card still names', () => {
    expect(deletedDocumentsNoCardNames([GONE], [summaryFor('Bundled', [GONE, LIVE])])).toEqual([]);
  });

  test('matches source paths after NFC normalization, and names each document once', () => {
    const composed = 'Programma/Vergaderingen/Coördinatie.docx'.normalize('NFC');
    const decomposed = composed.normalize('NFD');
    expect(deletedDocumentsNoCardNames([composed], [summaryFor('Coordination', [decomposed])])).toEqual([]);
    expect(deletedDocumentsNoCardNames([GONE, GONE], [])).toEqual([GONE]);
  });
});

describe('removeExtractionArtifactsOf', () => {
  const temporaryRoots: string[] = [];

  afterEach(() => {
    while (temporaryRoots.length) rmSync(temporaryRoots.pop()!, { recursive: true, force: true });
  });

  function corpusWithArtifactsOf(
    documentDirectory: string,
    documentName: string,
  ): { corpusRoot: string; extractedParent: string; extractionFolder: string } {
    const corpusRoot = mkdtempSync(join(tmpdir(), 'vkb-deleted-artifacts-'));
    temporaryRoots.push(corpusRoot);
    mkdirSync(join(corpusRoot, '.vkb'), { recursive: true });
    writeFileSync(
      join(corpusRoot, '.vkb', 'config.json'),
      JSON.stringify({
        corpus_name: 'Gone', content_language: 'en', kb_dir: '02 - Knowledgebase', summaries_dir: 'summaries'
      }),
    );
    const extractedParent = join(corpusRoot, '02 - Knowledgebase', '_extracted', documentDirectory);
    mkdirSync(extractedParent, { recursive: true });
    return { corpusRoot, extractedParent, extractionFolder: join(extractedParent, documentName) };
  }

  // A subprocess: `lib/platform/Paths.ts` resolves the working directory at first import.
  function removeArtifactsIn(corpusRoot: string, relativeDocumentPath: string): string[] {
    const cardModule = JSON.stringify(libraryModulePath('knowledge/card/Card.ts'));
    const started = Bun.spawnSync(
      [
        'bun',
        '-e',
        `const { removeExtractionArtifactsOf } = await import(${cardModule});` +
          ` console.log(JSON.stringify(await removeExtractionArtifactsOf(${JSON.stringify(relativeDocumentPath)})));`,
      ],
      { env: { PATH: process.env['PATH'] ?? '', VKB_WORK_ROOT: corpusRoot } },
    );
    const output = `${started.stdout.toString()}${started.stderr.toString()}`;
    expect(started.exitCode, output).toBe(0);
    return JSON.parse(started.stdout.toString().trim()) as string[];
  }

  test('removes the whole extraction folder — text, sidecar, archive and rendered pages alike', () => {
    const { corpusRoot, extractedParent, extractionFolder } = corpusWithArtifactsOf('Programma', 'Gone.docx');
    mkdirSync(join(extractionFolder, 'pages'), { recursive: true });
    for (const name of ['text.txt', 'meta.json', 'previous.v2.txt']) writeFileSync(join(extractionFolder, name), 'x');
    writeFileSync(join(extractionFolder, 'pages', 'page-1.png'), 'x');
    // Neighbours whose names merely start the same way must survive.
    mkdirSync(join(extractedParent, 'Gone.docx.notes.txt'), { recursive: true });
    writeFileSync(join(extractedParent, 'Gone.docx.notes.txt', 'text.txt'), 'keep me');
    mkdirSync(join(extractedParent, 'Gone but different.docx'), { recursive: true });
    writeFileSync(join(extractedParent, 'Gone but different.docx', 'text.txt'), 'keep me');

    const removed = removeArtifactsIn(corpusRoot, 'Programma/Gone.docx');

    expect(removed).toEqual(['Programma/Gone.docx']);
    expect(existsSync(extractionFolder)).toBe(false);
    expect(existsSync(join(extractedParent, 'Gone.docx.notes.txt', 'text.txt'))).toBe(true);
    expect(existsSync(join(extractedParent, 'Gone but different.docx', 'text.txt'))).toBe(true);
  });

  test('refuses to follow a symlink standing where the extraction folder should be', () => {
    const { corpusRoot, extractionFolder } = corpusWithArtifactsOf('Programma', 'Gone.docx');
    const somebodyElsesTree = join(corpusRoot, 'not-ours');
    mkdirSync(somebodyElsesTree, { recursive: true });
    writeFileSync(join(somebodyElsesTree, 'irreplaceable.txt'), 'keep me');
    symlinkSync(somebodyElsesTree, extractionFolder, 'dir');

    const removed = removeArtifactsIn(corpusRoot, 'Programma/Gone.docx');

    expect(removed).toEqual([]);
    expect(existsSync(join(somebodyElsesTree, 'irreplaceable.txt'))).toBe(true);
  });

  test('refuses a document path that would resolve outside the derived directories', () => {
    const { corpusRoot } = corpusWithArtifactsOf('Programma', 'Gone.docx');
    const outside = join(corpusRoot, 'outside');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'keep.txt'), 'keep me');

    expect(removeArtifactsIn(corpusRoot, '../../outside')).toEqual([]);
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
  });

  test('answers with an empty list for a document that was never extracted or rendered', () => {
    const { corpusRoot } = corpusWithArtifactsOf('Programma', 'Gone.docx');
    expect(removeArtifactsIn(corpusRoot, 'Programma/Never touched.docx')).toEqual([]);
  });
});
