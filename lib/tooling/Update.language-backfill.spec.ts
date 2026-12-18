/**
 * `vkb update` step 5b: only a single-source card with no `language` and a confident sidecar gets
 * one prefilled. Runs in a probe process (the paths bind at import).
 */
import { describe, expect, test } from 'bun:test';

import { cardStating, runScratchCorpusProbe } from './dev/CompileScratchCorpus';
import { libraryModulePath }                  from './dev/LibraryModule';

const FOUR_CARDS = {
  // Backfilled: single source, no language, confident sidecar.
  'A/Backfill':        cardStating('A/Notulen.docx'),
  // Left alone: already answered, including the deliberate empty string.
  'A/AlreadyAnswered': cardStating('A/Deck.pptx'),
  // Left alone: no sidecar.
  'B/NoSidecar':       cardStating('B/Memo.docx'),
  // Left alone: detection not confident.
  'B/Unconfident':     cardStating('B/Cijfers.xlsx'),
};

interface BackfillReport {
  firstRunCount:           number;
  backfilledLanguage:      string;
  alreadyAnsweredLanguage: string;
  noSidecarLanguage:       string;
  unconfidentLanguage:     string;
  secondRunCount:          number;
}

async function measureBackfill(): Promise<BackfillReport> {
  return runScratchCorpusProbe<BackfillReport>(
    { cards: FOUR_CARDS },
    [
      `import { backfillCardLanguagesFromSidecars } from ${JSON.stringify(libraryModulePath('tooling/Update.ts'))};`,
      `import { EXTRACTED, SUMMARIES } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
      'import { join } from "path";',
      'const sidecarOf = (language) => JSON.stringify({ schemaVersion: 1, extractorVersion: 4, extension: ".docx",',
      '  anchors: { unit: null, count: 0, sheetNames: [] }, units: [], tables: [], tablesOmitted: 0, language });',
      'await Bun.write(join(EXTRACTED, "A", "Notulen.docx", "meta.json"), sidecarOf({ code: "nl", ratio: 0.3, sampleWords: 200, confident: true }));',
      'await Bun.write(join(EXTRACTED, "B", "Cijfers.xlsx", "meta.json"), sidecarOf({ code: "en", ratio: 0.05, sampleWords: 12, confident: false }));',
      'const answeredPath = join(SUMMARIES, "A", "AlreadyAnswered.json");',
      'const answered = JSON.parse(await Bun.file(answeredPath).text());',
      'answered.language = "en";',
      'await Bun.write(answeredPath, JSON.stringify(answered, null, 2) + "\\n");',

      'const report = {};',
      'report.firstRunCount = await backfillCardLanguagesFromSidecars();',
      'const languageOf = async (name) => JSON.parse(await Bun.file(join(SUMMARIES, name)).text()).language ?? "";',
      'report.backfilledLanguage = await languageOf("A/Backfill.json");',
      'report.alreadyAnsweredLanguage = await languageOf("A/AlreadyAnswered.json");',
      'report.noSidecarLanguage = await languageOf("B/NoSidecar.json");',
      'report.unconfidentLanguage = await languageOf("B/Unconfident.json");',
      'report.secondRunCount = await backfillCardLanguagesFromSidecars();',
      'console.log(JSON.stringify(report));',
    ].join('\n'),
  );
}

describe('backfillCardLanguagesFromSidecars', () => {
  test('fills only silent single-source cards with a confident detection, once', async () => {
    const report = await measureBackfill();
    expect(report.firstRunCount).toBe(1);
    expect(report.backfilledLanguage).toBe('nl');
    expect(report.alreadyAnsweredLanguage).toBe('en');
    expect(report.noSidecarLanguage).toBe('');
    expect(report.unconfidentLanguage).toBe('');
    expect(report.secondRunCount).toBe(0);
  }, 30000);
});
