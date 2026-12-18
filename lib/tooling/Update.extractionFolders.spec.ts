/**
 * `vkb update` step 10, run in a probe process inside the scratch corpus (its paths bind at import).
 * The corpus carries one of each case the step has a rule for, and each is asserted separately.
 */
import { describe, expect, test } from 'bun:test';

import { runScratchCorpusProbe } from './dev/CompileScratchCorpus';
import { libraryModulePath }     from './dev/LibraryModule';

const manifestRecordFor = (relativeDocumentPath: string) => ({
  path:    relativeDocumentPath,
  sha256:  'a'.repeat(64),
  size:    12,
  mtime:   '2026-09-01T09:00:00',
  version: 3,
});

/** `Alpha/Deck.pptx.txt` is both the deck's legacy extraction and the folder of the text document beside it. */
const MANIFEST = JSON.stringify({
  files: {
    'Alpha/Deck.pptx':     manifestRecordFor('Alpha/Deck.pptx'),
    'Alpha/Deck.pptx.txt': manifestRecordFor('Alpha/Deck.pptx.txt'),
  },
  last_sync: '2026-09-01T09:00:00',
});

const SIDECAR = JSON.stringify(
  {
    schemaVersion:    1,
    extractorVersion: 12,
    extension:        '.pptx',
    anchors:          { unit: 'slide', count: 2, sheetNames: [] },
    units:            [],
    tables:           [],
    tablesOmitted:    0,
    render:           { status: 'rendered', directory: 'kb/_rendered/Alpha/Deck.pptx', pageCount: 2 },
  },
  null,
  1,
);

const LEGACY_CORPUS = {
  'kb/manifest.json': MANIFEST,

  'kb/_extracted/Alpha/Deck.pptx.txt':       '=== Slide 1 ===\nthe current extraction\n',
  'kb/_extracted/Alpha/Deck.pptx.meta.json': SIDECAR,
  'kb/_extracted/Alpha/Deck.pptx.v1.txt':    'the oldest predecessor\n',
  'kb/_extracted/Alpha/Deck.pptx.v2.txt':    'a superseded predecessor\n',
  // Two digits: a newest archive chosen by string order would pick `.v9`.
  'kb/_extracted/Alpha/Deck.pptx.v10.txt':   'the newest predecessor\n',
  'kb/_rendered/Alpha/Deck.pptx/page-1.png': 'PNG-1',
  'kb/_rendered/Alpha/Deck.pptx/page-2.png': 'PNG-2',
  'kb/_rendered/Alpha/Deck.pptx/pages.json': '{"pages":2}',
  'kb/_rendered/Alpha/Deck.pptx/source.pdf': 'PDF',

  'kb/_extracted/Alpha/Deck.pptx.txt.txt': 'the text document\n',

  'kb/_rendered/.libreoffice-profile/user/registrymodifications.xcu': '<profile/>',

  // An extraction no manifest entry maps: must be left untouched.
  'kb/_extracted/Alpha/Whiteboard.png.txt':       'an authored reading of a photograph\n',
  'kb/_extracted/Alpha/Whiteboard.png.meta.json': '{"provenance":"authored-reading","extractorVersion":null}',

  // Finder writes these into any folder a person opens; they are neither orphans nor renderings.
  'kb/_extracted/.DS_Store':       'finder metadata',
  'kb/_extracted/Alpha/.DS_Store': 'finder metadata',
  'kb/_rendered/Alpha/.DS_Store':  'finder metadata',

  '.gitignore': ['.vkb/config.json', 'kb/_extracted/', 'kb/_rendered/', 'kb/index/', ''].join('\n'),
};

interface MigrationReport {
  firstRunApplied:      string[];
  firstRunNotices:      string[];
  secondRunApplied:     string[];
  deckText:             string;
  deckRenderDirectory:  string;
  deckPreviousArchives: string[];
  deckPageNames:        string[];
  collidingText:        string;
  legacyPathsLeft:      string[];
  orphansLeft:          string[];
  renderedTreeLeft:     boolean;
  gitignoreLines:       string[];
}

async function migrateScratchCorpus(): Promise<MigrationReport> {
  return runScratchCorpusProbe<MigrationReport>(
    { files: LEGACY_CORPUS },
    [
      `import { migrateExtractionsIntoPerDocumentFolders } from ${JSON.stringify(libraryModulePath('tooling/Update.ts'))};`,
      `import { EXTRACTED, KB, WORK_ROOT } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
      'import { existsSync, readdirSync, readFileSync } from "fs";',
      'import { join } from "path";',

      'const report = {};',
      'report.firstRunApplied = [];',
      'report.firstRunNotices = [];',
      'await migrateExtractionsIntoPerDocumentFolders(report.firstRunApplied, report.firstRunNotices);',
      // The second run is the idempotence claim, and it runs against the corpus the first one left.
      'report.secondRunApplied = [];',
      'await migrateExtractionsIntoPerDocumentFolders(report.secondRunApplied, []);',

      'const deckFolder = join(EXTRACTED, "Alpha", "Deck.pptx");',
      'report.deckText = readFileSync(join(deckFolder, "text.txt"), "utf8");',
      'report.deckRenderDirectory = JSON.parse(readFileSync(join(deckFolder, "meta.json"), "utf8")).render.directory;',
      'report.deckPreviousArchives = readdirSync(deckFolder).filter((name) => name.startsWith("previous."));',
      'report.deckPageNames = existsSync(join(deckFolder, "pages")) ? readdirSync(join(deckFolder, "pages")).sort() : [];',
      'report.collidingText = readFileSync(join(EXTRACTED, "Alpha", "Deck.pptx.txt", "text.txt"), "utf8");',

      'const legacyNames = ["Deck.pptx.txt", "Deck.pptx.meta.json", "Deck.pptx.v1.txt", "Deck.pptx.v2.txt", "Deck.pptx.v10.txt"];',
      'report.legacyPathsLeft = legacyNames.filter((name) => existsSync(join(EXTRACTED, "Alpha", name)) && !existsSync(join(EXTRACTED, "Alpha", name, "text.txt")));',
      'report.orphansLeft = ["Whiteboard.png.txt", "Whiteboard.png.meta.json"].filter((name) => existsSync(join(EXTRACTED, "Alpha", name)));',
      'report.renderedTreeLeft = existsSync(join(KB, "_rendered"));',
      'report.gitignoreLines = readFileSync(join(WORK_ROOT, ".gitignore"), "utf8").split("\\n");',
      'console.log(JSON.stringify(report));',
    ].join('\n'),
  );
}

describe('migrateExtractionsIntoPerDocumentFolders', () => {
  test('moves every derived file of a document into its own folder, once', async () => {
    const report = await migrateScratchCorpus();

    expect(report.deckText).toBe('=== Slide 1 ===\nthe current extraction\n');
    expect(report.deckRenderDirectory).toBe('_extracted/Alpha/Deck.pptx/pages');
    expect(report.deckPreviousArchives).toEqual(['previous.v10.txt']);
    expect(report.deckPageNames).toEqual(['page-1.png', 'page-2.png', 'pages.json', 'source.pdf']);
    expect(report.legacyPathsLeft).toEqual([]);

    expect(report.collidingText).toBe('the text document\n');

    expect(report.orphansLeft).toEqual(['Whiteboard.png.txt', 'Whiteboard.png.meta.json']);
    expect(report.firstRunNotices.join('\n')).toContain('Alpha/Whiteboard.png.txt');
    expect(report.firstRunNotices.join('\n')).toContain('belong to no document in the manifest');
    expect(report.firstRunNotices.join('\n')).toContain('2 file(s)');
    expect(report.firstRunNotices.join('\n')).not.toContain('.DS_Store');

    expect(report.renderedTreeLeft).toBe(false);
    expect(report.gitignoreLines).not.toContain('kb/_rendered/');
    expect(report.gitignoreLines).toContain('kb/_extracted/');

    const firstRunSummary = report.firstRunApplied.join('\n');
    expect(firstRunSummary).toContain('2 document(s) moved into one folder each');
    expect(firstRunSummary).toContain('2 superseded archived extraction(s) dropped');

    expect(report.secondRunApplied).toEqual([]);
  }, 30000);
});
