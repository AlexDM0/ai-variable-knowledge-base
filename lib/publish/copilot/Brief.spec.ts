// Built from real Office files through py/sync.py and py/extract.py, so the asserted anchor ranges are genuine.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'fs';
import { tmpdir } from 'os';
import { join }   from 'path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';
import { isStubCard, type CardDocument }           from '../../knowledge/card/CardSchema';
import { EXTRACTION_SIDECAR_BASENAME }             from '../../platform/ExtractionLayout';
import { TOOL_ROOT }                               from '../../platform/ToolRoot';
import { pythonVenvIsAvailable, TEST_VENV_PYTHON } from '../../tooling/dev/TestPythonVenv';
import { slugify }                                 from './Brief';
import { slugifyName }                             from './util/SlugUtil';

function editedCard(originalText: string, edit: (card: CardDocument) => void): string {
  const card = JSON.parse(originalText) as CardDocument;
  edit(card);
  return `${JSON.stringify(card, null, 2)}\n`;
}

// Skips without a venv: `.venv/` is git-ignored, so a fresh worktree simply has not been set up.
const PYTHON_IS_AVAILABLE = pythonVenvIsAvailable('publish/copilot/Brief.spec.ts');
const SENTINEL = 'ZZPROSE-SENTINEL';
// Distinct per card field, so each field's absence is asserted on its own.
const SENTINEL_PURPOSE = `${SENTINEL}-PURPOSE`;
const SENTINEL_KEYPOINT = `${SENTINEL}-KEYPOINT`;
const SENTINEL_PEOPLE = `${SENTINEL}-PEOPLE`;
// One token shared with nothing else: a hyphenated sentinel tokenized into a word of the card prose
// and selected the deck through its card chunk, passing for the wrong reason.
const SENTINEL_PICTURE = 'ZQPICTOKEN';
const PICTURE_KEY = `${'a'.repeat(63)}1`;

let workRoot = '';
let vkbHome = '';
let temporaryRoot = '';
let sourceRoot = '';
// Built once in `beforeAll`, so no test depends on another having run first.
const sharedPackOutput = new Map<string, { stdout: string; exitCode: number }>();

// Rendering is skipped: nothing here reads page images, and each render is a headless LibreOffice run.
function runVkb(commandArguments: string[]): { stdout: string; exitCode: number } {
  const result = Bun.spawnSync(['bun', 'run', join(TOOL_ROOT, 'vkb.ts'), ...commandArguments], {
    env: {
      ...process.env, VKB_WORK_ROOT: workRoot, VKB_HOME: vkbHome, VKB_TEST_SKIP_RENDERING: '1'
    },
    cwd: TOOL_ROOT,
  });
  return { stdout: `${result.stdout.toString()}${result.stderr.toString()}`, exitCode: result.exitCode ?? 0 };
}

function packDirectory(name: string): string {
  return join(workRoot, '03 - Output', 'copilot', name);
}

// Recursive, so the copied documents under `Sources/` are swept too.
function allPackBytes(name: string): string {
  const readDirectoryBytes = (directory: string): string =>
    readdirSync(directory, { withFileTypes: true })
      .map((entry) => (entry.isDirectory() ? readDirectoryBytes(join(directory, entry.name)) : readFileSync(join(directory, entry.name), 'utf8')))
      .join('\n');
  return readDirectoryBytes(packDirectory(name));
}

beforeAll(() => {
  if (!PYTHON_IS_AVAILABLE) return;
  temporaryRoot = mkdtempSync(join(tmpdir(), 'vkb-copilot-test-'));
  workRoot = join(temporaryRoot, 'work');
  vkbHome = join(temporaryRoot, 'home');
  sourceRoot = join(temporaryRoot, 'source');
  mkdirSync(join(sourceRoot, 'Migration'), { recursive: true });
  mkdirSync(join(workRoot, '.vkb', 'templates'), { recursive: true });

  const built = Bun.spawnSync([TEST_VENV_PYTHON, join(TOOL_ROOT, 'py', 'make_test_fixture.py'), sourceRoot]);
  if ((built.exitCode ?? 1) !== 0) throw new Error(`fixture generation failed: ${built.stderr.toString()}`);

  writeFileSync(
    join(workRoot, '.vkb', 'config.json'),
    JSON.stringify({ corpus_name: 'Boundary test corpus', content_language: 'en', confidential_markers: ['conf'] }, null, 2),
  );
  for (const templateName of readdirSync(join(TOOL_ROOT, 'templates'))) {
    writeFileSync(join(workRoot, '.vkb', 'templates', templateName), readFileSync(join(TOOL_ROOT, 'templates', templateName)));
  }

  runVkb(['config', 'set-source', sourceRoot]);
  const synced = runVkb(['sync']);
  if (synced.exitCode !== 0) throw new Error(`sync failed: ${synced.stdout}`);

  // One term the deck's own text uses and one only the card prose below uses.
  writeFileSync(
    join(workRoot, '02 - Knowledgebase', 'glossary.md'),
    ['| Abbreviation | Meaning | Context |', '| --- | --- | --- |', '| EUR | Euro | currency |', '| ZQX | Card-only term | planted by the tests |', ''].join('\n'),
  );

  const cardFile = join(workRoot, '02 - Knowledgebase', 'summaries', 'Migration', 'Deck.json');
  const card = JSON.parse(readFileSync(cardFile, 'utf8')) as CardDocument;
  card.purpose = `Purpose text. ${SENTINEL_PURPOSE}`;
  card.keyPoints = `- A key point. ${SENTINEL_KEYPOINT}\n- People. ${SENTINEL_PEOPLE} The ZQX board approved it.`;
  card.status = { text: 'current', value: 'current' };

  // Guards against a vacuous boundary test: the sentinels are really planted, and the card is not a stub.
  for (const planted of [SENTINEL_PURPOSE, SENTINEL_KEYPOINT, SENTINEL_PEOPLE, 'ZQX']) {
    if (!JSON.stringify(card).includes(planted)) throw new Error(`card fixture did not plant "${planted}"`);
  }
  if (isStubCard(card)) throw new Error('card fixture still reads as a stub — a stub has no prose to withhold, so the boundary assertions would pass vacuously');
  writeFileSync(cardFile, `${JSON.stringify(card, null, 2)}\n`);

  // Planted as `vkb picture fill` would leave it; the deck's text never carries the sentence.
  const deckFolder = join(workRoot, '02 - Knowledgebase', '_extracted', 'Migration', 'Deck.pptx');
  const deckSidecar = JSON.parse(readFileSync(join(deckFolder, EXTRACTION_SIDECAR_BASENAME), 'utf8')) as {
    units: { pictureRecords?: unknown[] }[];
  };
  deckSidecar.units[0]!.pictureRecords = [{
    sha256: PICTURE_KEY, bytesSha256: PICTURE_KEY, kind: 'raster', coverage: 0.4, placement: 'planted', furniture: false,
  }];
  writeFileSync(join(deckFolder, EXTRACTION_SIDECAR_BASENAME), JSON.stringify(deckSidecar));
  mkdirSync(join(deckFolder, 'pictures'), { recursive: true });
  writeFileSync(join(deckFolder, 'pictures', `${PICTURE_KEY}.json`), JSON.stringify({
    schemaVersion: 1,
    key:           PICTURE_KEY,
    kind:          'chart',
    description:   `A bar chart nobody transcribed. ${SENTINEL_PICTURE}`,
    text:          SENTINEL_PICTURE,
    describedFrom: 'crop',
    describedAt:   '2026-09-11T10:00:00.000Z',
    verified:      null,
  }, null, 1));
  const reindexed = runVkb(['index']);
  if (reindexed.exitCode !== 0) throw new Error(`index failed: ${reindexed.stdout}`);

  for (const [name, commandArguments] of [
    ['boundary', ['copilot', 'brief', 'Boundary check', '--category', 'Migration', '--name', 'boundary']],
    ['anchors', ['copilot', 'brief', 'Anchors', '--category', 'Migration', '--name', 'anchors']],
    ['split', ['copilot', 'brief', 'Split', '--category', 'Migration', '--per-prompt', '1', '--name', 'split']],
  ] as [string, string[]][]) {
    const result = runVkb(commandArguments);
    if (result.exitCode !== 0) throw new Error(`fixture pack "${name}" failed: ${result.stdout}`);
    sharedPackOutput.set(name, result);
  }
  // Expected to fail: the sentinel is only in a picture description, so nothing is selected.
  sharedPackOutput.set('picture', runVkb(['copilot', 'brief', 'Picture check', '--search', SENTINEL_PICTURE, '--name', 'picture']));
  // A generous budget: this hook syncs a real corpus and is slow under parallel suite load.
}, 300000);

afterAll(() => {
  if (temporaryRoot) rmSync(temporaryRoot, { recursive: true, force: true });
});

// `render` absent is the assertion: a machine without a converter records `failed`, which would pass anyway.
describe.skipIf(!PYTHON_IS_AVAILABLE)('the fixture corpus is synced without rendering', () => {
  test('no document\'s sidecar carries a render record', () => {
    const extracted = join(workRoot, '02 - Knowledgebase', '_extracted');
    const sidecarPaths: string[] = [];
    const collect = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) collect(join(directory, entry.name));
        else if (entry.name === EXTRACTION_SIDECAR_BASENAME) sidecarPaths.push(join(directory, entry.name));
      }
    };
    collect(extracted);

    expect(sidecarPaths.length).toBeGreaterThan(0);
    for (const sidecarPath of sidecarPaths) {
      const sidecar = JSON.parse(readFileSync(sidecarPath, 'utf8')) as { render?: unknown };
      expect(sidecar.render, `${sidecarPath} was rendered — VKB_TEST_SKIP_RENDERING no longer reaches \`vkb sync\``).toBeUndefined();
    }
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('vkb copilot brief', () => {
  test('writes no card prose into the pack', () => {
    const result = sharedPackOutput.get('boundary')!;
    expect(allPackBytes('boundary')).not.toContain(SENTINEL);
    expect(result.stdout).not.toContain(SENTINEL);
    expect(result.stdout).toContain('Deterministic facts only — card content never leaves the working directory.');
  });

  // The assertion is the selection: a pack writes no snippet, so a byte sweep holds with or without the rule.
  test('a picture description can never select a document for a pack', () => {
    // Control: the query reaches the deck, and only through description chunks.
    const found = JSON.parse(runVkb(['search', SENTINEL_PICTURE, '--json']).stdout) as {
      documents: { doc: string; image?: string; snippet: string }[];
    };
    expect(found.documents.length, `\`vkb search ${SENTINEL_PICTURE}\` found nothing — the exclusion below proves nothing`).toBeGreaterThan(0);
    for (const hit of found.documents) {
      expect(hit.image, `\`${SENTINEL_PICTURE}\` is indexed outside a description chunk (${hit.doc}) — the refusal below would hold without the rule`).toBeDefined();
      expect(hit.doc).toBe('Migration/Deck.pptx');
      expect(hit.snippet).toContain(SENTINEL_PICTURE);
    }

    const attempted = sharedPackOutput.get('picture')!;
    expect(attempted.exitCode, `the brief selected a document through a picture description:\n${attempted.stdout}`).not.toBe(0);
    expect(attempted.stdout).toContain('No documents selected');
    expect(existsSync(packDirectory('picture'))).toBe(false);
    expect(allPackBytes('boundary')).not.toContain(SENTINEL_PICTURE);
  });

  test('states each document\'s real anchor range', () => {
    const documents = readFileSync(join(packDirectory('anchors'), '01 - Documents.md'), 'utf8');
    expect(documents).toContain('5 slides — cite "slide N" with N between 1 and 5');
  });

  test('states the deck\'s real length, not just the slides that produced text', () => {
    // The last 2 of Chart deck.pptx's 4 slides carry no text; the range must still be 4.
    const generated = runVkb(['copilot', 'brief', 'Ceiling', '--docs', 'Migration/Chart deck.pptx', '--name', 'ceiling']);
    expect(generated.exitCode).toBe(0);
    expect(readFileSync(join(packDirectory('ceiling'), '01 - Documents.md'), 'utf8')).toContain('4 slides — cite "slide N" with N between 1 and 4');
  });

  test('flags a confidentially marked document', () => {
    const documents = readFileSync(join(packDirectory('anchors'), '01 - Documents.md'), 'utf8');
    expect(documents).toContain('**Confidential** (filename marker: conf)');
  });

  test('batches within --per-prompt and adds a consolidation prompt', () => {
    const fileNames = readdirSync(packDirectory('split'));
    expect(fileNames).toContain('02 - Prompt 1 of 3.md');
    expect(fileNames).toContain('03 - Prompt 2 of 3.md');
    expect(fileNames).toContain('04 - Prompt 3 of 3.md');
    expect(fileNames.some((fileName) => fileName.includes('Consolidation prompt'))).toBe(true);
  });

  test('omits the consolidation prompt when one prompt covers everything', () => {
    const fileNames = readdirSync(packDirectory('anchors'));
    expect(fileNames).toContain('02 - Prompt.md');
    expect(fileNames.some((fileName) => fileName.includes('Consolidation'))).toBe(false);
  });

  test('every prompt is self-contained: rules and task inlined', () => {
    const prompt = readFileSync(join(packDirectory('split'), '02 - Prompt 1 of 3.md'), 'utf8');
    expect(prompt).toContain('## Working rules');
    expect(prompt).toContain('Split');
    expect(prompt).toMatch(/### 1\. Migration\/.+\.pptx/);
    expect(prompt).toContain('Citing:');
  });

  test('records the manifest version of every document it covers', () => {
    const packRecord = JSON.parse(readFileSync(join(packDirectory('anchors'), 'pack.json'), 'utf8')) as {
      documents: { path: string; version: number }[];
    };
    expect(packRecord.documents.length).toBeGreaterThan(0);
    for (const document of packRecord.documents) expect(document.version).toBeGreaterThanOrEqual(1);
  });

  test('carries a copy of every document it covers, numbered as the prompts number them', () => {
    const sourceFileNames = readdirSync(join(packDirectory('anchors'), 'Sources')).filter((fileName) => fileName !== '.gitignore');
    expect(sourceFileNames.sort()).toEqual(['01 - Chart deck.pptx', '02 - Deck.pptx', '03 - Vendor review [conf].pptx']);
    // Byte-identical, or the citation to the version pack.json pins would look checkable when it is not.
    const copied = readFileSync(join(packDirectory('anchors'), 'Sources', '02 - Deck.pptx'));
    expect(copied.equals(readFileSync(join(workRoot, '01 - Sources', 'Migration', 'Deck.pptx')))).toBe(true);
  });

  test('names each document\'s copy in the prompt that covers it', () => {
    const prompt = readFileSync(join(packDirectory('anchors'), '02 - Prompt.md'), 'utf8');
    expect(prompt).toContain('- Attach: `Sources/02 - Deck.pptx`');
  });

  test('keeps the copies out of git, the way the working copy is kept out', () => {
    expect(readFileSync(join(packDirectory('anchors'), 'Sources', '.gitignore'), 'utf8')).toContain('*\n!.gitignore');
  });

  test('--no-sources leaves the documents out entirely', () => {
    const generated = runVkb(['copilot', 'brief', 'No sources', '--category', 'Migration', '--no-sources', '--name', 'no-sources']);
    expect(generated.exitCode).toBe(0);
    expect(existsSync(join(packDirectory('no-sources'), 'Sources'))).toBe(false);
    expect(readFileSync(join(packDirectory('no-sources'), '02 - Prompt.md'), 'utf8')).not.toContain('- Attach:');
    const packRecord = JSON.parse(readFileSync(join(packDirectory('no-sources'), 'pack.json'), 'utf8')) as { sourceFilesIncluded: boolean };
    expect(packRecord.sourceFilesIncluded).toBe(false);
  });

  test('records which copy each document is', () => {
    const packRecord = JSON.parse(readFileSync(join(packDirectory('anchors'), 'pack.json'), 'utf8')) as {
      sourceFilesIncluded: boolean;
      documents:           { path: string; packFile: string | null }[];
    };
    expect(packRecord.sourceFilesIncluded).toBe(true);
    for (const document of packRecord.documents) expect(document.packFile).toMatch(/^Sources\/\d\d - /);
  });

  test('never overwrites an existing pack', () => {
    runVkb(['copilot', 'brief', 'Twice', '--category', 'Migration', '--name', 'twice']);
    runVkb(['copilot', 'brief', 'Twice', '--category', 'Migration', '--name', 'twice']);
    expect(readdirSync(join(workRoot, '03 - Output', 'copilot'))).toContain('twice (2)');
  });

  test('does not tag a document with a glossary term that occurs only in its card', () => {
    // ZQX occurs only in the card's prose; tagging the document with it would export the card's reading.
    const generated = runVkb(['copilot', 'brief', 'Glossary tags', '--category', 'Migration', '--name', 'glossarytags']);
    expect(generated.exitCode).toBe(0);
    const pack = allPackBytes('glossarytags').toLowerCase();
    expect(pack).toContain('migration/deck.pptx');
    expect(pack).not.toContain('zqx');

    // Control: a term the document's own text carries is still tagged.
    const control = runVkb(['copilot', 'brief', 'Budget tag', '--docs', 'Finance/Budget note.docx', '--name', 'budgettag']);
    expect(control.exitCode).toBe(0);
    expect(allPackBytes('budgettag')).toContain('eur');
  });

  test('never writes the private source path into a pack', () => {
    // A pack must not carry the private source path.
    expect(allPackBytes('boundary')).not.toContain(sourceRoot);
  });

  test('refuses when nothing selects a document', () => {
    const result = runVkb(['copilot', 'brief', 'Nothing']);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('No documents selected');
  });

  // A pack builder only reads. The index is restored by hand, not by `vkb index`, so no processing
  // command runs inside the assertion.
  test('refuses a --search when no index exists instead of building one', () => {
    const indexFile = join(workRoot, '02 - Knowledgebase', 'index', 'bm25.json');
    const savedIndex = readFileSync(indexFile);
    rmSync(indexFile);
    try {
      const result = runVkb(['copilot', 'brief', 'No index', '--search', 'migration', '--name', 'noindex']);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toContain('No search index');
      expect(result.stdout).toContain('vkb index');
      expect(existsSync(indexFile)).toBe(false);
    } finally {
      writeFileSync(indexFile, savedIndex);
    }
  });

  test('reports a --docs path the manifest does not have', () => {
    const result = runVkb(['copilot', 'brief', 'Missing', '--docs', 'Migration/Deck.pptx;Nope/Absent.pptx', '--name', 'missing']);
    expect(result.stdout).toContain('Not in the manifest');
    expect(result.stdout).toContain('Nope/Absent.pptx');
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('vkb copilot map', () => {
  test('writes no card prose and names every document', () => {
    const result = runVkb(['copilot', 'map']);
    expect(result.exitCode).toBe(0);
    const map = readFileSync(join(workRoot, '03 - Output', 'copilot', 'Corpus map.md'), 'utf8');
    expect(map).not.toContain(SENTINEL);
    expect(map).toContain('Migration/Deck.pptx');
    expect(map).toContain('5 slides');
    expect(readFileSync(join(workRoot, '03 - Output', 'copilot', 'sources.json'), 'utf8')).not.toContain(SENTINEL);
  });

  test('refuses an unknown category instead of writing an empty map over a good one', () => {
    const result = runVkb(['copilot', 'map', '--category', 'Nonexistent']);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('No documents in category');
    expect(readFileSync(join(workRoot, '03 - Output', 'copilot', 'Corpus map.md'), 'utf8')).toContain('Migration/Deck.pptx');
  });

  test('a category-scoped map does not claim its folder tree is complete', () => {
    const result = runVkb(['copilot', 'map', '--category', 'Migration']);
    expect(result.exitCode).toBe(0);
    const map = readFileSync(join(workRoot, '03 - Output', 'copilot', 'Corpus map.md'), 'utf8');
    expect(map).not.toContain('folder tree here is complete');
    expect(map).toContain('covers only the');
    expect(map).not.toContain('Finance/Budget note.docx');
    const catalog = JSON.parse(readFileSync(join(workRoot, '03 - Output', 'copilot', 'sources.json'), 'utf8')) as {
      documentCount: number;
      description:   string;
      categories:    string[];
      documents:     { path: string }[];
    };
    expect(catalog.documents.every((document) => !document.path.startsWith('Finance/'))).toBe(true);
    expect(catalog.categories).toEqual(['Migration']);
    expect(catalog.description).not.toContain('every document');
    expect(catalog.description).toContain('NOT the whole corpus');
    expect(map).not.toContain(sourceRoot);
    expect(JSON.stringify(catalog)).not.toContain(sourceRoot);
    runVkb(['copilot', 'map']);
  });
});

// Lint shares the anchor range with the packs, and this is the only fixture with an image-only slide.
describe.skipIf(!PYTHON_IS_AVAILABLE)('vkb lint anchor range', () => {
  test('does not report a card citing a slide that carries only a chart', () => {
    const cardFile = join(workRoot, '02 - Knowledgebase', 'summaries', 'Migration', 'Chart deck.json');
    const original = readFileSync(cardFile, 'utf8');
    // Slide 4 of Chart deck.pptx has no text but exists, so citing it is not invented.
    const rewritten = editedCard(original, (card) => (card.purpose = 'The closing chart is on slide 4.'));
    expect(rewritten).not.toBe(original);
    writeFileSync(cardFile, rewritten);
    try {
      const result = runVkb(['lint', '--json']);
      const findings = JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))) as {
        findings: { subject: string; rule: string; message: string }[];
      };
      const anchorFindings = findings.findings.filter((finding) => finding.subject.includes('Chart deck') && finding.rule.startsWith('anchor-'));
      expect(anchorFindings).toEqual([]);
    } finally {
      writeFileSync(cardFile, original);
    }
  });

  test('does not let a long PDF vouch for a slide number', () => {
    // "slide 9" is within the PDF's 12 pages but beyond the deck's 5 slides: the ceiling is per unit.
    const cardFile = join(workRoot, '02 - Knowledgebase', 'summaries', 'Migration', 'Deck.json');
    const original = readFileSync(cardFile, 'utf8');
    const bundled = editedCard(original, (card) => {
      card.sources = ['Migration/Deck.pptx', 'Finance/Report.pdf'];
      card.purpose = `${card.purpose}\n\nA claim attributed to slide 9.`;
    });
    expect(bundled).toContain('Finance/Report.pdf');
    expect(bundled).toContain('slide 9');
    writeFileSync(cardFile, bundled);
    try {
      const result = runVkb(['lint', '--json']);
      const parsed = JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))) as { findings: { subject: string; rule: string }[] };
      expect(parsed.findings.some((finding) => finding.subject.includes('Deck.json') && finding.rule === 'anchor-out-of-range')).toBe(true);
    } finally {
      writeFileSync(cardFile, original);
    }
  });

  test('still reports a slide beyond the document\'s real length', () => {
    const cardFile = join(workRoot, '02 - Knowledgebase', 'summaries', 'Migration', 'Chart deck.json');
    const original = readFileSync(cardFile, 'utf8');
    const card = JSON.parse(original) as CardDocument;
    card.purpose = 'A claim attributed to slide 99.';
    const rewritten = `${JSON.stringify(card, null, 2)}\n`;
    expect(rewritten).not.toBe(original);
    writeFileSync(cardFile, rewritten);
    try {
      const result = runVkb(['lint', '--json']);
      const findings = JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))) as {
        findings: { subject: string; rule: string }[];
      };
      expect(findings.findings.some((finding) => finding.subject.includes('Chart deck') && finding.rule === 'anchor-out-of-range')).toBe(true);
    } finally {
      writeFileSync(cardFile, original);
    }
  });
});

describe.skipIf(!PYTHON_IS_AVAILABLE)('option parsing', () => {
  test('refuses an option whose value is missing rather than silently ignoring it', () => {
    const result = runVkb(['copilot', 'brief', 'Valueless', '--category', 'Migration', '--search', '--json']);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('--search needs a value');
  });

  test('refuses a non-numeric --top', () => {
    const result = runVkb(['copilot', 'brief', 'Bad top', '--search', 'budget', '--top', '1O', '--name', 'badtop']);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('--top takes a whole number');
  });
});

// Ungated on purpose: none of this needs the Python venv.
describe('slugify', () => {
  test('a plain task becomes a readable folder name', () => {
    expect(slugify('Migration readiness review')).toBe('migration-readiness-review');
  });

  test('punctuation collapses and the edges are trimmed', () => {
    expect(slugify('  --Example workshop, 2024!--  ')).toBe('example-workshop-2024');
  });

  test('accented Latin folds to ASCII, exactly as it always did', () => {
    expect(slugify('Alex Exámple')).toBe('alex-example');
  });

  test('Cyrillic survives instead of collapsing to the fallback', () => {
    expect(slugify('Ирина Петрова')).toBe('ирина-петрова');
  });

  test('CJK survives instead of collapsing to the fallback', () => {
    expect(slugify('北京大学 2024')).toBe('北京大学-2024');
  });

  test('letters with no decomposition survive', () => {
    expect(slugify('Ærø Ø')).toBe('ærø-ø');
    expect(slugify('Ł Kowalski')).toBe('ł-kowalski');
  });

  test('two different non-Latin tasks no longer produce the same folder name', () => {
    expect(slugify('Ирина Петрова')).not.toBe(slugify('北京大学'));
  });

  // The fallback stays in `slugify`: a slug may be '' and a directory name may not.
  test('a name with no letters or digits falls back rather than being empty', () => {
    expect(slugifyName('!!!')).toBe('');
    expect(slugify('!!!')).toBe('synthesis');
    expect(slugify('')).toBe('synthesis');
  });

  test('it is the shared implementation wherever that yields anything', () => {
    for (const name of ['Migration readiness', 'Alex Exámple', 'Ирина Петрова', '北京大学 2024', 'Ærø Ø', 'a'.repeat(80)]) {
      expect(slugify(name), name).toBe(slugifyName(name));
    }
  });

  test('the 60-character cap is kept and never leaves a trailing hyphen', () => {
    const slug = slugify(`${'word '.repeat(30)}tail`);
    expect(slug.length).toBeLessThanOrEqual(60);
    expect(slug.endsWith('-')).toBe(false);
  });
});
