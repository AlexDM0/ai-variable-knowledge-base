/**
 * `vkb update` step 8's card half, which destroys authored work: a card stating none of the graph
 * fields must not be rewritten at all (byte for byte), a card stating them keeps every other field,
 * and a second run is a no-op. Runs in a probe process (the summaries path binds at import).
 */
import { describe, expect, test } from 'bun:test';

import { cardStating, runScratchCorpusProbe } from './dev/CompileScratchCorpus';
import { libraryModulePath }                  from './dev/LibraryModule';

const TWO_CARDS = {
  'A/Carrier': cardStating('A/Deck.pptx'),
  // States none of them: must come back unchanged, to the byte.
  'A/Clean':   cardStating('A/Memo.docx'),
};

interface StripReport {
  firstRunCount:      number;
  secondRunCount:     number;
  retiredFieldsLeft:  string[];
  carrierPurpose:     string;
  carrierTitle:       string;
  cleanCardUnchanged: boolean;
}

async function measureStrip(): Promise<StripReport> {
  return runScratchCorpusProbe<StripReport>(
    { cards: TWO_CARDS },
    [
      `import { stripGraphFieldsFromCards } from ${JSON.stringify(libraryModulePath('tooling/Update.ts'))};`,
      `import { SUMMARIES } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
      'import { join } from "path";',

      'const carrierPath = join(SUMMARIES, "A", "Carrier.json");',
      'const cleanPath = join(SUMMARIES, "A", "Clean.json");',

      'const carrier = JSON.parse(await Bun.file(carrierPath).text());',
      'carrier.purpose = "A purpose no migration may touch.";',
      'carrier.entities = [{ key: "person/alex-example", type: "person", name: "Alex Example", description: "chairs the board" }];',
      'carrier.declaredNoEntities = false;',
      'carrier.entitiesNote = "listed on slide 3";',
      'carrier.entitiesNotePosition = "below";',
      'carrier.relations = [{ from: "Alex Example", type: "works_for", to: "Example Agency" }];',
      'carrier.relationsTableWritten = true;',
      'carrier.relationsNote = "stated in the appendix";',
      'await Bun.write(carrierPath, JSON.stringify(carrier, null, 2) + "\\n");',

      'const cleanBefore = await Bun.file(cleanPath).text();',

      'const report = {};',
      'report.firstRunCount = await stripGraphFieldsFromCards();',
      'report.secondRunCount = await stripGraphFieldsFromCards();',

      'const stripped = JSON.parse(await Bun.file(carrierPath).text());',
      'const retired = ["entities", "declaredNoEntities", "entitiesNote", "entitiesNotePosition",',
      '                 "relations", "relationsTableWritten", "relationsNote"];',
      'report.retiredFieldsLeft = retired.filter((field) => field in stripped);',
      'report.carrierPurpose = stripped.purpose;',
      'report.carrierTitle = stripped.title;',
      'report.cleanCardUnchanged = (await Bun.file(cleanPath).text()) === cleanBefore;',
      'console.log(JSON.stringify(report));',
    ].join('\n'),
  );
}

describe('vkb update step 8 strips the graph fields off a card', () => {
  test('removes all seven and leaves everything else alone', async () => {
    const report = await measureStrip();

    expect(report.firstRunCount).toBe(1);
    expect(report.retiredFieldsLeft).toEqual([]);

    expect(report.carrierPurpose).toBe('A purpose no migration may touch.');
    expect(report.carrierTitle).toBeTruthy();

    expect(report.cleanCardUnchanged).toBe(true);

    expect(report.secondRunCount).toBe(0);
  }, 60000);
});
