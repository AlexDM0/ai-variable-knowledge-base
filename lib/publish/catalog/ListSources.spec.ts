/**
 * The export boundary, swept over every byte the two exporting commands write: each card field
 * carries its own sentinel so a failure names the field, and each sweep is paired with proof the card
 * was actually read. Driven through the real CLI because `Paths.ts` resolves the working directory at load.
 */
import { readFileSync, readdirSync } from 'fs';
import { join }                      from 'path';
import { describe, expect, test }    from 'bun:test';

import { type CardDocument }                   from '../../knowledge/card/CardSchema';
import { TOOL_ROOT }                           from '../../platform/ToolRoot';
import { cardStating, withScratchCorpus }      from '../../tooling/dev/CompileScratchCorpus';
import type { CatalogDocument, SourceCatalog } from './ListSources';

const DOCUMENT_WITH_A_FILLED_CARD = 'Finance/Quarterly review.pptx';
const DOCUMENT_WITH_AN_ARCHIVED_CARD = 'Finance/Old plan.docx';

const SENTINEL_BY_CARD_FIELD = {
  title:     'ZZCARD-SENTINEL-TITLE',
  purpose:   'ZZCARD-SENTINEL-PURPOSE',
  keyPoints: 'ZZCARD-SENTINEL-KEYPOINT',
} as const;

const REMOVED_FLAG_REFUSAL = '--include-prose was removed: card prose is never exported';

const TERM_IN_THE_TEXT = 'ZQTXT';
const TERM_ONLY_IN_A_DESCRIPTION = 'ZQPIC';
const PICTURE_KEY = `${'a'.repeat(63)}1`;

function cardCarryingSentinels(sourceDocument: string): CardDocument {
  const card = cardStating(sourceDocument);
  card.title = `A title ${SENTINEL_BY_CARD_FIELD.title}`;
  card.purpose = `Purpose text. ${SENTINEL_BY_CARD_FIELD.purpose}`;
  card.keyPoints = `- A key point about the revenue chart. ${SENTINEL_BY_CARD_FIELD.keyPoints}`;
  return card;
}

function corpusWhoseCardsCarrySentinels(): { cards: Record<string, CardDocument>; files: Record<string, string> } {
  const filledCard = cardCarryingSentinels(DOCUMENT_WITH_A_FILLED_CARD);
  // Carries the sentinels too, proving its status crosses without anything else.
  const archivedCard = cardCarryingSentinels(DOCUMENT_WITH_AN_ARCHIVED_CARD);
  archivedCard.status = { text: 'archived', value: 'archived' };

  const manifestFiles: Record<string, unknown> = {};
  for (const documentPath of [DOCUMENT_WITH_A_FILLED_CARD, DOCUMENT_WITH_AN_ARCHIVED_CARD]) {
    manifestFiles[documentPath] = {
      path:    documentPath,
      sha256:  'f'.repeat(64),
      size:    1024,
      mtime:   '2024-03-01T00:00:00Z',
      version: 1,
    };
  }

  return {
    cards: {
      'Finance/Quarterly review': filledCard,
      'Finance/Old plan':         archivedCard,
    },
    files: {
      'kb/manifest.json': `${JSON.stringify({ files: manifestFiles }, null, 2)}\n`,
      // One term the deck's text writes, one only a picture description writes.
      'kb/glossary.md':   [
        '| Abbreviation | Meaning | Context |',
        '| --- | --- | --- |',
        `| ${TERM_IN_THE_TEXT} | A term the deck itself writes | planted by the tests |`,
        `| ${TERM_ONLY_IN_A_DESCRIPTION} | A term only a describer wrote | planted by the tests |`,
        '',
      ].join('\n'),
      [`kb/_extracted/${DOCUMENT_WITH_A_FILLED_CARD}/text.txt`]:  `=== Slide 1 ===\nThe deck writes ${TERM_IN_THE_TEXT} and nothing else.\n`,
      [`kb/_extracted/${DOCUMENT_WITH_A_FILLED_CARD}/meta.json`]: JSON.stringify({
        schemaVersion:    1,
        extractorVersion: 13,
        extension:        '.pptx',
        anchors:          { unit: 'slide', count: 1, sheetNames: [] },
        units:            [{
          anchor:         'slide 1',
          textCharacters: 40,
          charts:         0,
          pictures:       1,
          diagrams:       0,
          tables:         0,
          flags:          [],
          pictureRecords: [{
            sha256: PICTURE_KEY, bytesSha256: PICTURE_KEY, kind: 'raster', coverage: 0.4, placement: 'planted', furniture: false,
          }],
        }],
      }),
      [`kb/_extracted/${DOCUMENT_WITH_A_FILLED_CARD}/pictures/${PICTURE_KEY}.json`]: JSON.stringify({
        schemaVersion: 1,
        key:           PICTURE_KEY,
        kind:          'chart',
        description:   `A chart somebody read, mentioning ${TERM_ONLY_IN_A_DESCRIPTION}.`,
        text:          TERM_ONLY_IN_A_DESCRIPTION,
        describedFrom: 'crop',
        describedAt:   '2026-09-11T10:00:00.000Z',
        verified:      null,
      }, null, 1),
    },
  };
}

interface CommandRun {
  exitCode:         number;
  standardOutput:   string;
  standardError:    string;
  workingDirectory: string;
}

function runVkbIn(workingDirectory: string, commandArguments: string[]): CommandRun {
  const run = Bun.spawnSync(['bun', 'run', `${TOOL_ROOT}/vkb.ts`, ...commandArguments], {
    env: { ...process.env, VKB_WORK_ROOT: workingDirectory },
    cwd: TOOL_ROOT,
  });
  return {
    exitCode:       run.exitCode ?? 1,
    standardOutput: run.stdout.toString(),
    standardError:  run.stderr.toString(),
    workingDirectory,
  };
}

function jsonResultOf<Result>(run: CommandRun): Result {
  expect(run.exitCode, `the command failed:\n${run.standardOutput}${run.standardError}`).toBe(0);
  return JSON.parse(run.standardOutput.slice(run.standardOutput.indexOf('{'))) as Result;
}

function allBytesUnder(directory: string): string {
  return readdirSync(directory, { withFileTypes: true })
    .map((entry) => (entry.isDirectory() ? allBytesUnder(join(directory, entry.name)) : readFileSync(join(directory, entry.name), 'utf8')))
    .join('\n');
}

/** Guards against a vacuous sweep: the cards on disk really carry every sentinel. */
function expectCardsOnDiskCarryEverySentinel(workingDirectory: string): void {
  const cardText = readFileSync(join(workingDirectory, 'kb', 'summaries', 'Finance', 'Quarterly review.json'), 'utf8');
  for (const sentinel of Object.values(SENTINEL_BY_CARD_FIELD)) expect(cardText).toContain(sentinel);
}

function expectNoSentinelIn(writtenBytes: string, whatWasWritten: string): void {
  for (const [cardField, sentinel] of Object.entries(SENTINEL_BY_CARD_FIELD)) {
    expect(writtenBytes.includes(sentinel), `the card's ${cardField} reached ${whatWasWritten}`).toBe(false);
  }
}

describe('no card prose crosses the export boundary', () => {
  test('vkb copilot map writes no word of a card, into the Markdown map or the catalog beside it', async () => {
    await withScratchCorpus(corpusWhoseCardsCarrySentinels(), async (workingDirectory) => {
      expectCardsOnDiskCarryEverySentinel(workingDirectory);
      const { mapFile, catalogFile } = jsonResultOf<{ mapFile: string; catalogFile: string }>(runVkbIn(workingDirectory, ['copilot', 'map', '--json']));

      const catalog = JSON.parse(readFileSync(catalogFile, 'utf8')) as SourceCatalog;
      const entry = catalog.documents.find((document) => document.path === DOCUMENT_WITH_A_FILLED_CARD);
      // The card's state crossed, so it was read and the sweeps below are not vacuous.
      expect(entry?.summaryState).toBe('written');

      expectNoSentinelIn(readFileSync(catalogFile, 'utf8'), 'sources.json');
      expectNoSentinelIn(readFileSync(mapFile, 'utf8'), 'the corpus map');
      expect(entry?.title, 'the title is the filename stem, never the card\'s').toBe('Quarterly review');
    });
  });

  test('vkb copilot brief writes no word of a card into any file of the pack', async () => {
    await withScratchCorpus(corpusWhoseCardsCarrySentinels(), async (workingDirectory) => {
      expectCardsOnDiskCarryEverySentinel(workingDirectory);
      const run = runVkbIn(workingDirectory, [
        'copilot', 'brief', 'Boundary check', '--docs', `${DOCUMENT_WITH_A_FILLED_CARD};${DOCUMENT_WITH_AN_ARCHIVED_CARD}`, '--json',
      ]);
      const { packDirectory, selectedDocuments } = jsonResultOf<{ packDirectory: string; selectedDocuments: string[] }>(run);
      expect(selectedDocuments).toEqual([DOCUMENT_WITH_A_FILLED_CARD, DOCUMENT_WITH_AN_ARCHIVED_CARD]);

      const packBytes = allBytesUnder(packDirectory);
      expect(packBytes).toMatch(/- Tags: .*\barchived\b/);
      expectNoSentinelIn(packBytes, 'the prompt pack');
      expectNoSentinelIn(run.standardOutput, 'the command\'s own output');
    });
  });
});

describe('what a card still contributes is facts about itself', () => {
  test('the card\'s status arrives as a tag and as a field', async () => {
    await withScratchCorpus(corpusWhoseCardsCarrySentinels(), async (workingDirectory) => {
      const { catalogFile } = jsonResultOf<{ catalogFile: string }>(runVkbIn(workingDirectory, ['copilot', 'map', '--json']));
      const catalog = JSON.parse(readFileSync(catalogFile, 'utf8')) as SourceCatalog;
      const entryFor = (documentPath: string): CatalogDocument => {
        const entry = catalog.documents.find((document) => document.path === documentPath);
        expect(entry, `${documentPath} should be in the catalog`).toBeDefined();
        return entry!;
      };

      expect(entryFor(DOCUMENT_WITH_AN_ARCHIVED_CARD).tags).toContain('archived');
      expect(entryFor(DOCUMENT_WITH_AN_ARCHIVED_CARD).status).toBe('archived');
      expect(entryFor(DOCUMENT_WITH_A_FILLED_CARD).tags).toContain('current');
      expect(entryFor(DOCUMENT_WITH_A_FILLED_CARD).tags).not.toContain('archived');
    });
  });

  test('a catalog entry holds exactly the deterministic facts, and the catalog no prose switch', async () => {
    // No format-version field, so the published shape is pinned by exact keys.
    await withScratchCorpus(corpusWhoseCardsCarrySentinels(), async (workingDirectory) => {
      const { catalogFile } = jsonResultOf<{ catalogFile: string }>(runVkbIn(workingDirectory, ['copilot', 'map', '--json']));
      const catalog = JSON.parse(readFileSync(catalogFile, 'utf8')) as SourceCatalog;

      expect(Object.keys(catalog).sort()).toEqual(
        ['categories', 'contentLanguage', 'corpus', 'description', 'documentCount', 'documents', 'generatedAt', 'usage'],
      );
      for (const entry of catalog.documents) {
        expect(Object.keys(entry).sort(), entry.path).toEqual([
          'category',
          'confidential',
          'documentType',
          'fileName',
          'folder',
          'modified',
          'path',
          'sizeBytes',
          'status',
          'summaryState',
          'tags',
          'title',
          'version',
        ]);
      }
    });
  });
});

describe('the catalog reads the mechanical extraction and never the join', () => {
  test('a glossary term written only in a picture description is not a tag and is in no byte written', async () => {
    await withScratchCorpus(corpusWhoseCardsCarrySentinels(), async (workingDirectory) => {
      const { mapFile, catalogFile } = jsonResultOf<{ mapFile: string; catalogFile: string }>(runVkbIn(workingDirectory, ['copilot', 'map', '--json']));
      const catalog = JSON.parse(readFileSync(catalogFile, 'utf8')) as SourceCatalog;
      const entry = catalog.documents.find((document) => document.path === DOCUMENT_WITH_A_FILLED_CARD);
      expect(entry, 'the deck should be in the catalog').toBeDefined();

      // Control: a term in `text.txt` is a tag, so the catalog really reads the extraction.
      expect(entry!.tags.some((tag) => tag.toUpperCase() === TERM_IN_THE_TEXT)).toBe(true);
      expect(entry!.tags.some((tag) => tag.toUpperCase() === TERM_ONLY_IN_A_DESCRIPTION)).toBe(false);
      expect(readFileSync(catalogFile, 'utf8')).not.toContain(TERM_ONLY_IN_A_DESCRIPTION);
      expect(readFileSync(mapFile, 'utf8')).not.toContain(TERM_ONLY_IN_A_DESCRIPTION);
    });
  });
});

describe('--include-prose is refused, not ignored', () => {
  for (const commandArguments of [['copilot', 'map', '--include-prose'], ['copilot', 'brief', 'Prose', '--docs', DOCUMENT_WITH_A_FILLED_CARD, '--include-prose']]) {
    test(`vkb ${commandArguments.slice(0, 2).join(' ')} exits 1 and writes nothing`, async () => {
      await withScratchCorpus(corpusWhoseCardsCarrySentinels(), async (workingDirectory) => {
        const run = runVkbIn(workingDirectory, commandArguments);
        expect(run.exitCode).toBe(1);
        expect(run.standardError).toContain(REMOVED_FLAG_REFUSAL);
        // The output directory does not exist in a scratch corpus until a command creates it.
        expect(readdirSync(workingDirectory)).not.toContain('03 - Output');
      });
    });
  }
});
