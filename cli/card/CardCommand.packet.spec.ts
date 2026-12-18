/**
 * `vkb card packet` — everything a card agent needs in one read — and the two input shapes
 * `vkb card fill` normalises instead of refusing.
 */
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir }                from 'os';
import { join }                  from 'path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';
import { testCard, writeTestCardSync } from '../../lib/knowledge/card/CardFixtures';
import { RETIRED_CARD_FIELDS }         from '../../lib/knowledge/card/CardSchema';
import { runVkb }                      from '../../lib/tooling/dev/CliProcess';

const KB_DIRECTORY = '02 - Knowledgebase';
const SUMMARIES_DIRECTORY = 'summaries';
const DOCUMENT_PATH = 'Finance/Quarterly deck.pptx';
const CARD_RELATIVE_PATH = join(SUMMARIES_DIRECTORY, 'Finance', 'Quarterly deck.json');

let workingDirectory: string;
const knowledgeBase = (): string => join(workingDirectory, KB_DIRECTORY);
const cardAbsolutePath = (): string => join(knowledgeBase(), CARD_RELATIVE_PATH);

const EXTRACTION_TEXT = [
  '=== Slide 1 ===',
  'Quarterly results — TCO down 12% versus Q1.',
  '=== Slide 2 ===',
  'Revenue by segment (see chart). The ARPU figure is on the plot.',
  '',
].join('\n');

beforeAll(async () => {
  workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-card-packet-'));
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name: 'Example', content_language: 'en', kb_dir: KB_DIRECTORY, summaries_dir: SUMMARIES_DIRECTORY, glossary_file: 'glossary.md'
    }),
  );
  writeTestCardSync(cardAbsolutePath(), {
    sources: [DOCUMENT_PATH], title: 'Quarterly deck', purpose: 'Reports the quarter.', keyPoints: '- TCO down 12% (slide 1)'
  });
  await Bun.write(join(knowledgeBase(), '_extracted', DOCUMENT_PATH, 'text.txt'), EXTRACTION_TEXT);
  await Bun.write(
    join(knowledgeBase(), '_extracted', DOCUMENT_PATH, 'meta.json'),
    JSON.stringify({
      schemaVersion:    1,
      extractorVersion: 7,
      extension:        '.pptx',
      anchors:          { unit: 'slide', count: 2, sheetNames: [] },
      units:            [
        {
          anchor: 'slide 1', textCharacters: 40, charts: 0, pictures: 0, diagrams: 0, tables: 0, flags: [], layoutRiskPriority: 'none'
        },
        {
          anchor: 'slide 2', textCharacters: 60, charts: 1, pictures: 0, diagrams: 0, tables: 0, flags: ['chart'], layoutRiskPriority: 'high'
        },
      ],
      tables: [{
        anchor: 'slide 2', index: 1, rowCount: 2, columnCount: 2, truncated: false, rows: [['Segment', 'ARPU'], ['B2C', '31']] 
      }],
      diagrams: [{
        anchor:    'slide 2',
        index:     1,
        nodeCount: 3,
        nodes:     [
          { id: 1, depth: 0, text: 'Intake' },
          { id: 2, depth: 1, text: 'Review' },
          { id: 3, depth: null, text: 'Loose note' },
        ],
        edgeCount: 2,
        edges:     [{ from: null, to: 1, label: null }, { from: 1, to: 2, label: 'after sign-off' }],
        truncated: false,
      }],
      diagramsOmitted:    0,
      diagramsUnreadable: 1,
      language:           {
        code: 'en', ratio: 0.9, sampleWords: 20, confident: true
      },
      render: { status: 'rendered', directory: '_extracted/Finance/Quarterly deck.pptx/pages', pageCount: 2 },
    }),
  );
  await Bun.write(join(knowledgeBase(), 'glossary.md'), '# Glossary\n\n| Term | Meaning | Context |\n|---|---|---|\n| TCO | Total Cost of Ownership | finance decks |\n');
  await Bun.write(
    join(workingDirectory, 'CLAUDE.md'),
    '<!-- vkb:managed:start -->\nGeneric text vkb owns.\n<!-- vkb:managed:end -->\n\n## Local conventions\n\nCite the quarter in every purpose.\n',
  );
});

afterAll(async () => {
  await rm(workingDirectory, { recursive: true, force: true });
});

describe('vkb card packet', () => {
  test('prints, in one read, everything the agent used to fetch one command at a time', async () => {
    const { standardOutput, standardError, exitCode } = await runVkb(['card', 'packet', CARD_RELATIVE_PATH], { workingDirectory });
    expect(exitCode, standardError).toBe(0);

    expect(standardOutput).toContain('"purpose": "Reports the quarter."');
    expect(standardOutput).not.toContain('"sourceVersion"');
    // Iterated from `RETIRED_CARD_FIELDS` rather than hand-listed, so the check cannot go stale.
    for (const retiredField of RETIRED_CARD_FIELDS) {
      expect(standardOutput, `packet echoes ${retiredField}`).not.toContain(`"${retiredField}"`);
    }
    expect(standardOutput).not.toMatch(/changelog/i);

    expect(standardOutput).toContain('high    slide 2     chart');
    expect(standardOutput).toContain(join(knowledgeBase(), '_extracted', 'Finance', 'Quarterly deck.pptx', 'pages', 'page-2.png'));
    expect(standardOutput).toContain('| Segment | ARPU |');
    expect(standardOutput).toContain('Language:    en (detected');

    expect(standardOutput).toContain('TCO = Total Cost of Ownership');
    expect(standardOutput).toContain('ARPU');

    expect(standardOutput).toContain('Cite the quarter in every purpose.');
    expect(standardOutput).not.toContain('Generic text vkb owns.');

    expect(standardOutput).toContain('########## 6. THE EXTRACTION, IN FULL');
    expect(standardOutput).toContain('TCO down 12% versus Q1.');
    expect(standardOutput).toContain('########## END OF EXTRACTION ##########');

    // The packet adds the SmartArt hierarchy and arrow labels; a `null` depth must never print as top-level.
    expect(standardOutput).toContain('SmartArt structure (1 diagram(s))');
    expect(standardOutput).toContain('  — diagram 1 on slide 2: 3 node(s), 2 connection(s)');
    expect(standardOutput).toContain('      Review');
    expect(standardOutput).toContain('(unconnected) Loose note');
    expect(standardOutput).toContain('arrow node 1 → node 2: after sign-off');
    expect(standardOutput).toContain('1 SmartArt graphic(s) could NOT be read');
  });

  test('cuts a long extraction into parts under the tool-result cap, each saying how many there are', async () => {
    const longDocumentPath = 'Finance/Long report.pptx';
    const longCardPath = join(SUMMARIES_DIRECTORY, 'Finance', 'Long report.json');
    writeTestCardSync(join(knowledgeBase(), longCardPath), { sources: [longDocumentPath], title: 'Long report' });
    const longText = Array.from({ length: 1400 }, (_, index) => `=== Slide ${index + 1} ===\nline ${index + 1} ${'x'.repeat(30)}`).join('\n');
    await Bun.write(join(knowledgeBase(), '_extracted', longDocumentPath, 'text.txt'), longText);

    const first = await runVkb(['card', 'packet', longCardPath], { workingDirectory });
    expect(first.exitCode, first.standardError).toBe(0);
    const partsMatch = first.standardOutput.match(/^Parts:\s+(\d+) — continues in/m);
    expect(partsMatch).not.toBeNull();
    const totalParts = Number(partsMatch![1]);
    expect(totalParts).toBeGreaterThanOrEqual(3);
    expect(Buffer.byteLength(first.standardOutput, 'utf8')).toBeLessThan(30_000);
    expect(first.standardOutput).toContain('line 1 ');
    expect(first.standardOutput).toContain(`continues in part 2 of ${totalParts}`);
    // The cap is per tool result, so the parts line must say one call per part (never joined with `&&`).
    expect(first.standardOutput).toContain('each in its OWN tool call');
    expect(first.standardOutput).toContain('never joined onto one command');

    let reassembled = first.standardOutput.slice(first.standardOutput.indexOf('line 1 '));
    for (let part = 2; part <= totalParts; part += 1) {
      const next = await runVkb(['card', 'packet', longCardPath, '--part', String(part)], { workingDirectory });
      expect(next.exitCode, next.standardError).toBe(0);
      expect(Buffer.byteLength(next.standardOutput, 'utf8')).toBeLessThan(30_000);
      expect(next.standardOutput).toContain(`part ${part} of ${totalParts}`);
      reassembled += next.standardOutput;
    }
    for (const lineNumber of [1, 700, 1400]) expect(reassembled.match(new RegExp(`^line ${lineNumber} x`, 'gm'))?.length).toBe(1);
    expect(reassembled).toContain('########## END OF EXTRACTION ##########');
    expect(reassembled).toContain(`END OF PACKET — part ${totalParts} of ${totalParts}`);

    const beyond = await runVkb(['card', 'packet', longCardPath, '--part', String(totalParts + 1)], { workingDirectory });
    expect(beyond.exitCode).toBe(0);
    expect(beyond.standardOutput).toContain(`There is no part ${totalParts + 1}`);
  });

  test('a packet that fits says so in part 1, and part 2 says there is none', async () => {
    const second = await runVkb(['card', 'packet', CARD_RELATIVE_PATH, '--part', '2'], { workingDirectory });
    expect(second.exitCode).toBe(0);
    expect(second.standardOutput).toContain('Parts:       1 — this is the whole packet.');
    expect(second.standardOutput).toContain('There is no part 2');
  });

  test('prints what a Word document carries outside its text: mark-up, comments, links, outline', async () => {
    const wordDocumentPath = 'Notes/Interview.docx';
    const wordCardPath = join(SUMMARIES_DIRECTORY, 'Notes', 'Interview.json');
    writeTestCardSync(join(knowledgeBase(), wordCardPath), { sources: [wordDocumentPath], title: 'Interview' });
    await Bun.write(join(knowledgeBase(), '_extracted', wordDocumentPath, 'text.txt'), 'Vraag: hoe gaat het?\nAntwoord: goed.\nOptie B vervalt.\n');
    await Bun.write(
      join(knowledgeBase(), '_extracted', wordDocumentPath, 'meta.json'),
      JSON.stringify({
        schemaVersion:    1,
        extractorVersion: 9,
        extension:        '.docx',
        anchors:          { unit: null, count: 0, sheetNames: [] },
        units:            [],
        tables:           [],
        emphasis:         {
          spans:   [{ kind: 'colour', detail: 'FF0000', text: 'Vraag: hoe gaat het?' }, { kind: 'strikethrough', detail: '', text: 'Optie B vervalt.' }],
          omitted: 0,
          summary: {
            highlight: {}, colour: { FF0000: 1 }, underline: 0, strikethrough: 1 
          },
        },
        comments: [{
          anchor: null, author: 'Reviewer', date: '2026-08-01', text: 'Klopt dit nog?', anchoredText: 'Antwoord: goed.' 
        }],
        links: {
          targets: [{ anchor: null, text: '[1]', url: 'https://example.test/assessment' }], omitted: 0, intraDocumentJumps: 0, unreadable: 0 
        },
        headings: [{ level: 1, text: 'Gesprek' }, { level: 2, text: 'Opties' }],
        render:   { status: 'rendered', directory: '_extracted/Notes/Interview.docx/pages', pageCount: 1 },
      }),
    );
    const { standardOutput, standardError, exitCode } = await runVkb(['card', 'packet', wordCardPath], { workingDirectory });
    expect(exitCode, standardError).toBe(0);
    expect(standardOutput).toContain('Anchors:     none — an unpaginated document');
    expect(standardOutput).toContain('colour FF0000×1; underline 0; strikethrough 1');
    expect(standardOutput).toContain('strikethrough: Optie B vervalt.');
    // The comment and the link are printed once, in the joined extraction.
    const [documentMap, extractionSection] = standardOutput.split('6. THE EXTRACTION, IN FULL');
    expect(extractionSection).toContain('[[vkb:comment · Reviewer · 2026-08-01 · on "Antwoord: goed."]]\nKlopt dit nog?');
    expect(extractionSection).toContain('[1] → https://example.test/assessment');
    expect(documentMap).not.toContain('Klopt dit nog?');
    expect(documentMap).not.toContain('https://example.test/assessment');
    expect(documentMap).toContain('Reviewer comments (1) — `[[vkb:comment …]]` blocks below');
    expect(documentMap).toContain('conversation ABOUT the document');
    expect(documentMap).toContain('Hyperlink targets (1) — `[[vkb:links]]` blocks below');
    expect(extractionSection!.replace(/\s+/g, ' ')).toContain(
      'a `[[vkb:comment …]]` one is a reviewer\'s remark and a `[[vkb:deleted …]]` one text the document proposes to STOP saying — neither is what it asserts',
    );
    expect(standardOutput).toContain('Outline (2 headings)');
    expect(standardOutput).toContain('    Opties');
    expect(standardOutput).not.toContain('hidden slides are not exported');
  });

  test('prints a workbook\'s charts with the state of the sheet each range lives on', async () => {
    const workbookPath = 'Finance/Risk.xlsx';
    const workbookCardPath = join(SUMMARIES_DIRECTORY, 'Finance', 'Risk.json');
    writeTestCardSync(join(knowledgeBase(), workbookCardPath), { sources: [workbookPath], title: 'Risk' });
    await Bun.write(join(knowledgeBase(), '_extracted', workbookPath, 'text.txt'), '=== Sheet: Heatmap ===\n=== Sheet: Plotdata ===\n1 | 2\n');
    await Bun.write(
      join(knowledgeBase(), '_extracted', workbookPath, 'meta.json'),
      JSON.stringify({
        schemaVersion:    1,
        extractorVersion: 10,
        extension:        '.xlsx',
        anchors:          { unit: 'sheet', count: 2, sheetNames: ['Heatmap', 'Plotdata'] },
        units:            [
          { anchor: 'sheet Heatmap', characters: 0, flags: [] },
          { anchor: 'sheet Plotdata', characters: 4, flags: [] },
        ],
        tables:      [],
        spreadsheet: {
          sheets: [
            {
              anchor: 'sheet Heatmap', name: 'Heatmap', state: 'visible', hiddenRows: [], hiddenRowCount: 0, hiddenColumns: [], hiddenColumnCount: 0, columnFormats: []
            },
            {
              anchor: 'sheet Plotdata', name: 'Plotdata', state: 'hidden', hiddenRows: [], hiddenRowCount: 0, hiddenColumns: [], hiddenColumnCount: 0, columnFormats: []
            },
          ],
          charts: [{
            anchor:         'sheet Heatmap',
            index:          1,
            title:          null,
            referenceCount: 2,
            truncated:      false,
            references:     [
              { ref: 'Plotdata!$I$3:$I$32', sheet: 'Plotdata', role: 'xValues' },
              { ref: '[1]Plan!$A$1', sheet: '[1]Plan', role: 'values' },
            ],
          }],
          chartsOmitted:    0,
          chartsUnreadable: 1,
        },
        render: { status: 'not-renderable', directory: null, pageCount: 0 },
      }),
    );
    const { standardOutput, standardError, exitCode } = await runVkb(['card', 'packet', workbookCardPath], { workingDirectory });
    expect(exitCode, standardError).toBe(0);
    expect(standardOutput).toContain('Charts drawn on these sheets (1)');
    expect(standardOutput).toContain('chart 1 on sheet Heatmap: (untitled)');
    // The range's sheet state on the range's own line, so a chart fed by a hidden sheet shows it.
    expect(standardOutput).toContain('xValues: Plotdata!$I$3:$I$32 — HIDDEN');
    expect(standardOutput).toContain('values: [1]Plan!$A$1 — NOT A SHEET OF THIS WORKBOOK');
    expect(standardOutput).toContain('1 chart part(s) could NOT be read');
  });

  test('says when the extraction is missing rather than printing a packet an agent would write a card from', async () => {
    const orphanCardPath = join(SUMMARIES_DIRECTORY, 'Finance', 'Orphan.json');
    writeTestCardSync(join(knowledgeBase(), orphanCardPath), { sources: ['Finance/Orphan.pptx'] });
    const { standardOutput, exitCode } = await runVkb(['card', 'packet', orphanCardPath], { workingDirectory });
    expect(exitCode).toBe(0);
    expect(standardOutput).toContain('✘ MISSING — write no card');
    expect(standardOutput).not.toContain('THE EXTRACTION, IN FULL');
  });

  test('refuses a path with no card at it, and is listed in the usage', async () => {
    const { standardError, exitCode } = await runVkb(['card', 'packet', 'summaries/nowhere.json'], { workingDirectory });
    expect(exitCode).toBe(1);
    expect(standardError).toContain('No card at');
  });
});

describe('vkb card packet — the cases the first review found untested', () => {
  test('a stub scaffolded before a re-sync says --restamp, even though there is nothing to diff', async () => {
    const behindDocumentPath = 'Finance/Behind.pptx';
    const behindCardPath = join(SUMMARIES_DIRECTORY, 'Finance', 'Behind.json');
    writeTestCardSync(join(knowledgeBase(), behindCardPath), {
      sources: [behindDocumentPath], title: 'Behind', sourceVersion: 1, purpose: '', keyPoints: ''
    });
    await Bun.write(join(knowledgeBase(), '_extracted', behindDocumentPath, 'text.txt'), '=== Slide 1 ===\nSecond version.\n');
    await Bun.write(
      join(knowledgeBase(), 'manifest.json'),
      JSON.stringify({
        files: {
          [behindDocumentPath]: {
            path: behindDocumentPath, sha256: 'abc', size: 1, mtime: '2026-01-01', version: 2 
          } 
        } 
      }),
    );
    const { standardOutput, standardError, exitCode } = await runVkb(['card', 'packet', behindCardPath], { workingDirectory });
    expect(exitCode, standardError).toBe(0);
    expect(standardOutput).toContain('stub — purpose and keyPoints are empty; this is a first write, and the scaffold (v1) predates the document (v2): --restamp on your fill');
    expect(standardOutput).toContain('4. WHAT CHANGED SINCE THE CARD WAS WRITTEN');
    expect(standardOutput).toContain('put --restamp on your fill');
    expect(standardOutput).not.toMatch(/changelog/i);
  });

  test('an adopted card is told what to revise against the extraction, and no changelog', async () => {
    const adoptedDocumentPath = 'Finance/Moved.pptx';
    const adoptedCardPath = join(SUMMARIES_DIRECTORY, 'Finance', 'Moved.json');
    writeTestCardSync(join(knowledgeBase(), adoptedCardPath), {
      sources: [adoptedDocumentPath], title: 'Moved', sourceVersion: 'adopted', purpose: 'Written for the old path.', keyPoints: '- A point (slide 1)'
    });
    await Bun.write(join(knowledgeBase(), '_extracted', adoptedDocumentPath, 'text.txt'), '=== Slide 1 ===\nThe moved deck.\n');
    const { standardOutput, standardError, exitCode } = await runVkb(['card', 'packet', adoptedCardPath], { workingDirectory });
    expect(exitCode, standardError).toBe(0);
    expect(standardOutput).toContain('revise purpose, keyPoints, date and status to match it; re-check every anchor you cite.');
    expect(standardOutput).toContain('Your fill must carry --restamp.');
    expect(standardOutput).not.toMatch(/changelog/i);
  });

  test('matches a multi-word glossary spelling, a term followed by punctuation, and never a plain lower-case word', async () => {
    const glossaryDocumentPath = 'Finance/Glossary case.pptx';
    const glossaryCardPath = join(SUMMARIES_DIRECTORY, 'Finance', 'Glossary case.json');
    writeTestCardSync(join(knowledgeBase(), glossaryCardPath), { sources: [glossaryDocumentPath], title: 'Glossary case' });
    await Bun.write(join(knowledgeBase(), '_extracted', glossaryDocumentPath, 'text.txt'), 'The Steering Board met. Our ERP-omgeving and the TCO. A customer called.\n');
    await Bun.write(
      join(knowledgeBase(), 'glossary.md'),
      [
        '# Glossary',
        '',
        '| Term | Meaning | Context |',
        '|---|---|---|',
        '| TCO | Total Cost of Ownership | finance |',
        '| Steering Board | The board that steers the programme | governance |',
        '| ERP | Enterprise Resource Planning | systems |',
        '| customer | A person with a contract | domain |',
        '| ARPU | Average revenue per user | finance |',
        '',
      ].join('\n'),
    );
    const { standardOutput, exitCode } = await runVkb(['card', 'packet', glossaryCardPath], { workingDirectory });
    expect(exitCode).toBe(0);
    expect(standardOutput).toContain('Steering Board = The board that steers the programme');
    expect(standardOutput).toContain('ERP = Enterprise Resource Planning');
    expect(standardOutput).toContain('TCO = Total Cost of Ownership');
    expect(standardOutput).not.toContain('customer = A person with a contract');
    expect(standardOutput).not.toContain('ARPU = Average revenue per user');
  });

  test('cuts a single over-long line of non-BMP characters without splitting a character', async () => {
    const emojiDocumentPath = 'Finance/Emoji.pptx';
    const emojiCardPath = join(SUMMARIES_DIRECTORY, 'Finance', 'Emoji.json');
    writeTestCardSync(join(knowledgeBase(), emojiCardPath), { sources: [emojiDocumentPath], title: 'Emoji' });
    const oneLongLine = `START${'😀'.repeat(20_000)}END`;
    await Bun.write(join(knowledgeBase(), '_extracted', emojiDocumentPath, 'text.txt'), oneLongLine);
    const first = await runVkb(['card', 'packet', emojiCardPath], { workingDirectory });
    const totalParts = Number(first.standardOutput.match(/^Parts:\s+(\d+)/m)![1]);
    expect(totalParts).toBeGreaterThan(2);
    let reassembled = first.standardOutput;
    for (let part = 2; part <= totalParts; part += 1) {
      const next = await runVkb(['card', 'packet', emojiCardPath, '--part', String(part)], { workingDirectory });
      expect(Buffer.byteLength(next.standardOutput, 'utf8')).toBeLessThan(30_000);
      expect(next.standardOutput).not.toContain('\uFFFD');
      reassembled += next.standardOutput;
    }
    expect(reassembled).not.toContain('\uFFFD');
    // Counted from the extraction section on: the glossary scan quotes the same line twice.
    const extractionOnward = reassembled.slice(reassembled.indexOf('6. THE EXTRACTION, IN FULL'));
    expect((extractionOnward.match(/😀/g) ?? []).length).toBe(20_000);
    expect(reassembled).toContain('END');
  });

  test('a workbook that says things in colour puts the colour in front of the reader', async () => {
    // A workbook is never rendered, so its heatmap colours reach a reader through this line or not at all.
    const workbookPath = 'Finance/Heatmap.xlsx';
    const workbookCardPath = join(SUMMARIES_DIRECTORY, 'Finance', 'Heatmap.json');
    writeTestCardSync(join(knowledgeBase(), workbookCardPath), { sources: [workbookPath], title: 'Heatmap' });
    await Bun.write(join(knowledgeBase(), '_extracted', workbookPath, 'text.txt'), '=== Sheet: Heatmap ===\n |  |  | Kritiek\n');
    await Bun.write(
      join(knowledgeBase(), '_extracted', workbookPath, 'meta.json'),
      JSON.stringify({
        schemaVersion:    1,
        extractorVersion: 10,
        extension:        '.xlsx',
        anchors:          { unit: 'sheet', count: 1, sheetNames: ['Heatmap'] },
        units:            [{
          anchor: 'sheet Heatmap', textCharacters: 20, charts: 0, pictures: 0, diagrams: 0, tables: 1, flags: [], layoutRiskPriority: 'none'
        }],
        spreadsheet: {
          sheets: [{
            anchor: 'sheet Heatmap',
            name:   'Heatmap',
            state:  'visible',
            fills:  {
              palette: [
                {
                  source: 'rgb', colour: 'D02020', cells: 1, rows: 1, emptyCells: 1, role: 'marking' 
                },
                {
                  source: 'rgb', colour: '1F4E78', cells: 8, rows: 1, emptyCells: 0, role: 'banding', rowRanges: [[1, 1]] 
                },
                {
                  source: 'theme', theme: 7, tint: 0.8, cells: 4, rows: 4, emptyCells: 4, role: 'marking' 
                },
              ],
              paletteOmitted:  0,
              cells:           [{ cell: 'D5', fill: 0 }, { cell: 'E5', fill: 2 }],
              cellsOmitted:    0,
              unresolvedCells: 4,
              unreadable:      0,
            },
            conditionalFormats: [{
              range: 'G5:G34', rule: 'expression', operator: '', formula: '$G5="Kritiek"', text: '', fill: { source: 'rgb', colour: 'D02020' } 
            }],
            conditionalFormatsOmitted:    0,
            conditionalFormatsUnreadable: 1,
          }],
        },
      }),
    );
    const { standardOutput, standardError, exitCode } = await runVkb(['card', 'packet', workbookCardPath], { workingDirectory });
    expect(exitCode, standardError).toBe(0);
    expect(standardOutput).toContain('colour marks: D5=D02020, E5=theme 7 tinted 0.8 (UNRESOLVED — no hex)');
    expect(standardOutput).toContain('read as table furniture (header/banding/white, NOT marks): 1F4E78 ×8 on rows [[1,1]]');
    expect(standardOutput).toContain('rule on G5:G34: expression $G5="Kritiek" → D02020');
    expect(standardOutput).toContain('1 rule(s) paint cells by a definition that could NOT be read');
    expect(standardOutput).toContain('never write that a cell is red because a rule covers it');
  });

  test('refuses a --part that is not a whole number from 1', async () => {
    for (const bad of ['0', 'abc', '-2', '1.5']) {
      const { exitCode, standardError } = await runVkb(['card', 'packet', CARD_RELATIVE_PATH, '--part', bad], { workingDirectory });
      expect(exitCode, `--part ${bad}`).toBe(1);
      expect(standardError).toContain('--part takes a whole number from 1');
    }
  });

  test('states the field contract as the whole card, naming no field the schema does not have', async () => {
    const { standardOutput } = await runVkb(['card', 'packet', CARD_RELATIVE_PATH], { workingDirectory });
    expect(standardOutput).toContain('there is no field here for entities or relations');
    for (const absent of ['"entities"', '"relations"', 'declaredNoEntities', 'entitiesNote', 'relationsNote']) {
      expect(standardOutput, `packet names ${absent}`).not.toContain(absent);
    }
  });

  /*
   * A batch agent never opens the guide, so the `quality` scale and its two exclusions — which no
   * validator can catch — must be in the packet's contract.
   */
  test('states the quality estimate\'s scale, what it is NOT, and that null withdraws one', async () => {
    const { standardOutput } = await runVkb(['card', 'packet', CARD_RELATIVE_PATH], { workingDirectory });
    expect(standardOutput).toContain('quality: {"estimate": <0..1>, "basis":');
    expect(standardOutput).toContain('this DOCUMENT as evidence');
    expect(standardOutput).toContain('Never the extraction\'s fidelity and never the topic\'s importance');
    expect(standardOutput).toContain('`null` withdraws one; omitting the field keeps it');
  });

  test('echoes the stored card\'s quality field, so a re-fill can resend or withdraw it knowingly', async () => {
    const { standardOutput } = await runVkb(['card', 'packet', CARD_RELATIVE_PATH], { workingDirectory });
    expect(standardOutput).toContain('"quality"');
  });

  /*
   * A card is a search signal, so the keyPoints line asks for coverage in a deliverable's vocabulary
   * and says where people and decisions go.
   */
  test('asks keyPoints for every topic in the words a deliverable would search for, in the corpus language', async () => {
    const { standardOutput } = await runVkb(['card', 'packet', CARD_RELATIVE_PATH], { workingDirectory });
    expect(standardOutput).toContain('The card is a SEARCH SIGNAL: `vkb search` ranks documents by it, and no agent ever reads it as a source.');
    expect(standardOutput).toContain('Write its prose in the corpus content language (en).');
    expect(standardOutput).toContain('It names EVERY important topic of the');
    expect(standardOutput).toContain('in the words a deliverable would search for; the people and decisions');
    expect(standardOutput).toContain('that matter go there too.');
    expect(standardOutput.split('quality: {"estimate"').length - 1).toBe(1);
  });
});

describe('vkb card fill normalises the two shapes agents send as strings', () => {
  test('a bare status naming the value the card already holds leaves the reader-facing text alone', async () => {
    const richCardPath = join(SUMMARIES_DIRECTORY, 'Finance', 'Rich.json');
    writeTestCardSync(join(knowledgeBase(), richCardPath), {
      sources:   ['Finance/Rich.pptx'],
      title:     'Rich',
      purpose:   'p',
      keyPoints: 'k',
      date:      { text: '25 juni 2026 — de eerste dia noemt de datum' },
      status:    { text: 'actueel', value: 'current' },
    });
    const { exitCode, standardError } = await runVkb(['card', 'fill', richCardPath], { workingDirectory, stdin: JSON.stringify({ status: 'current' }) });
    expect(exitCode, standardError).toBe(0);
    const card = JSON.parse(await readFile(join(knowledgeBase(), richCardPath), 'utf8')) as { date: { text: string }; status: { text: string } };
    expect(card.status.text, 'the status text a reader wrote survives a bare string naming its own value').toBe('actueel');
    expect(card.date.text).toBe('25 juni 2026 — de eerste dia noemt de datum');
  });

  test('a bare date string becomes the object shape, and a date written as prose is accepted as written', async () => {
    const accepted = await runVkb(['card', 'fill', CARD_RELATIVE_PATH], { workingDirectory, stdin: JSON.stringify({ date: '2026-05', status: 'draft' }) });
    expect(accepted.exitCode, accepted.standardError).toBe(0);
    expect(accepted.standardOutput).toContain('Sent as a bare string: date stored in the schema\'s object shape, status stored in the schema\'s object shape.');
    const card = JSON.parse(await readFile(cardAbsolutePath(), 'utf8')) as { date: unknown; status: unknown };
    expect(card.date).toEqual({ text: '2026-05' });
    expect(card.status).toEqual({ text: 'draft', value: 'draft' });

    const written = await runVkb(['card', 'fill', CARD_RELATIVE_PATH], { workingDirectory, stdin: JSON.stringify({ date: 'May 2026' }) });
    expect(written.exitCode, written.standardError).toBe(0);
    expect((JSON.parse(await readFile(cardAbsolutePath(), 'utf8')) as { date: unknown }).date).toEqual({ text: 'May 2026' });
  });

  test('an empty date string means the document gives no date', async () => {
    const { exitCode, standardError } = await runVkb(['card', 'fill', CARD_RELATIVE_PATH], { workingDirectory, stdin: JSON.stringify({ date: '' }) });
    expect(exitCode, standardError).toBe(0);
    const card = JSON.parse(await readFile(cardAbsolutePath(), 'utf8')) as { date: unknown };
    expect(card.date).toEqual({ text: '' });
  });
});

describe('vkb card packet — the cases the second review found (2026-09-15)', () => {
  /**
   * The writer reads the join, so picture descriptions are in front of it. `fullTextOf` computes the
   * join in memory, so the packet writes no `full.txt`.
   */
  test('prints the joined text, with a stored picture description in place, and writes no full.txt', async () => {
    const pictureDocumentPath = 'Finance/Pictured deck.pptx';
    const pictureCardPath = join(SUMMARIES_DIRECTORY, 'Finance', 'Pictured deck.json');
    const pictureKey = `${'b'.repeat(63)}2`;
    const descriptionOnlyPhrase = 'omzet van Example Agency per kwartaal';
    const extractionFolder = join(knowledgeBase(), '_extracted', pictureDocumentPath);
    writeTestCardSync(join(knowledgeBase(), pictureCardPath), { sources: [pictureDocumentPath], title: 'Pictured deck' });
    await Bun.write(join(extractionFolder, 'text.txt'), '=== Slide 1 ===\nThe programme outline.\n\n=== Slide 2 ===\n');
    await Bun.write(join(extractionFolder, 'meta.json'), JSON.stringify({
      schemaVersion:    1,
      extractorVersion: 13,
      extension:        '.pptx',
      anchors:          { unit: 'slide', count: 2, sheetNames: [] },
      units:            [
        {
          anchor: 'slide 1', textCharacters: 22, charts: 0, pictures: 0, diagrams: 0, tables: 0, flags: [], pictureRecords: [],
        },
        {
          anchor:         'slide 2',
          textCharacters: 0,
          charts:         0,
          pictures:       1,
          diagrams:       0,
          tables:         0,
          flags:          ['picture'],
          pictureRecords: [{
            sha256: pictureKey, bytesSha256: pictureKey, kind: 'raster', coverage: 0.5, placement: 'a', furniture: false,
          }],
        },
      ],
    }));
    await Bun.write(join(extractionFolder, 'pictures', `${pictureKey}.json`), JSON.stringify({
      schemaVersion: 1,
      key:           pictureKey,
      kind:          'chart',
      description:   `Een staafdiagram van de ${descriptionOnlyPhrase}.`,
      text:          'Q1 41 Q2 22',
      describedFrom: 'crop',
      describedAt:   '2026-09-11T10:00:00.000Z',
      verified:      null,
    }));

    const { standardOutput, standardError, exitCode } = await runVkb(['card', 'packet', pictureCardPath], { workingDirectory });
    expect(exitCode, standardError).toBe(0);
    const extractionSection = standardOutput.slice(standardOutput.indexOf('6. THE EXTRACTION, IN FULL'));
    expect(extractionSection).toContain(descriptionOnlyPhrase);
    expect(extractionSection).toContain(`[[vkb:picture ${pictureKey.slice(0, 12)}`);
    expect(extractionSection).toContain('The programme outline.');
    expect(standardOutput).toContain('joined with the sidecar\'s own text and every stored picture description');
    expect(extractionSection).toContain('A `[[vkb:picture …]]` block is ANOTHER AGENT\'s reading of a picture');
    expect(await Bun.file(join(extractionFolder, 'full.txt')).exists()).toBe(false);
  });
});

/** A two-slide deck whose second slide places one described picture; returns the card path and document folder. */
async function writeDeckWithOneDescribedPicture(
  documentName: string,
  description: string,
  sidecarExtras: Record<string, unknown> = {},
  slideOneText = 'The programme outline.',
): Promise<{ cardPath: string; extractionFolder: string; pictureLabel: string }> {
  const documentPath = `Finance/${documentName}.pptx`;
  const cardPath = join(SUMMARIES_DIRECTORY, 'Finance', `${documentName}.json`);
  const pictureKey = `${'c'.repeat(63)}3`;
  const extractionFolder = join(knowledgeBase(), '_extracted', documentPath);
  writeTestCardSync(join(knowledgeBase(), cardPath), { sources: [documentPath], title: documentName });
  await Bun.write(join(extractionFolder, 'text.txt'), `=== Slide 1 ===\n${slideOneText}\n\n=== Slide 2 ===\n`);
  await Bun.write(join(extractionFolder, 'meta.json'), JSON.stringify({
    schemaVersion:    1,
    extractorVersion: 13,
    extension:        '.pptx',
    anchors:          { unit: 'slide', count: 2, sheetNames: [] },
    units:            [
      {
        anchor: 'slide 1', textCharacters: 22, charts: 0, pictures: 0, diagrams: 0, tables: 0, flags: [], pictureRecords: [],
      },
      {
        anchor:         'slide 2',
        textCharacters: 0,
        charts:         0,
        pictures:       1,
        diagrams:       0,
        tables:         0,
        flags:          ['picture'],
        pictureRecords: [{
          sha256: pictureKey, bytesSha256: pictureKey, kind: 'raster', coverage: 0.5, placement: 'a', furniture: false,
        }],
      },
    ],
    ...sidecarExtras,
  }));
  await Bun.write(join(extractionFolder, 'pictures', `${pictureKey}.json`), JSON.stringify({
    schemaVersion: 1,
    key:           pictureKey,
    kind:          'chart',
    description,
    text:          '',
    describedFrom: 'crop',
    describedAt:   '2026-09-11T10:00:00.000Z',
    verified:      null,
  }));
  return { cardPath, extractionFolder, pictureLabel: pictureKey.slice(0, 12) };
}

describe('vkb card packet — the cases the leak and guard review found (2026-09-15)', () => {
  /** A `full.txt` behind its folder is never printed: the packet goes through `fullTextOf`. */
  test('computes the join rather than printing a full.txt that is behind its folder', async () => {
    const freshPhrase = 'omzet van Example Agency per maand';
    const stalePhrase = 'a join written before the picture was described';
    const { cardPath, extractionFolder } = await writeDeckWithOneDescribedPicture('Restaled deck', `Een lijndiagram van de ${freshPhrase}.`);
    await Bun.write(
      join(extractionFolder, 'full.txt'),
      `[[vkb:full-text text=${'0'.repeat(64)} meta=${'0'.repeat(64)} pictures=${'0'.repeat(64)}]]\n=== Slide 1 ===\n${stalePhrase}\n`,
    );
    const { standardOutput, standardError, exitCode } = await runVkb(['card', 'packet', cardPath], { workingDirectory });
    expect(exitCode, standardError).toBe(0);
    const extractionSection = standardOutput.slice(standardOutput.indexOf('6. THE EXTRACTION, IN FULL'));
    expect(extractionSection).toContain(freshPhrase);
    expect(standardOutput).not.toContain(stalePhrase);
  });

  /**
   * "Used here" glossary rows come from the document's own text, never from a picture description, a
   * comment or a tracked deletion. The extraction section is the control: all three terms are in it.
   */
  test('lists the glossary rows the document uses, never one matched only in a description, a comment or a deletion', async () => {
    const { cardPath } = await writeDeckWithOneDescribedPicture('Glossary scope deck', 'A chart the PICTURETERM axis labels.', {
      headers:  ['HEADERTERM Internal'],
      comments: [{
        anchor: 'slide 1', author: 'Alex Example', date: '2026-09-01', text: 'Is the COMMENTTERM figure right?' 
      }],
      trackedChanges: { insertions: [], deletions: [{ text: 'The DELETEDTERM line.', author: 'Alex Example', date: '2026-09-01' }], authors: ['Alex Example'] },
    }, 'The BODYTERM figure.');
    const terms = ['BODYTERM', 'HEADERTERM', 'COMMENTTERM', 'DELETEDTERM', 'PICTURETERM'];
    await Bun.write(
      join(knowledgeBase(), 'glossary.md'),
      ['# Glossary', '', '| Term | Meaning | Context |', '|---|---|---|', ...terms.map((term) => `| ${term} | The meaning of ${term.toLowerCase()} | fixture |`), ''].join('\n'),
    );
    const { standardOutput, standardError, exitCode } = await runVkb(['card', 'packet', cardPath], { workingDirectory });
    expect(exitCode, standardError).toBe(0);
    const glossarySection = standardOutput.slice(standardOutput.indexOf('3. GLOSSARY'), standardOutput.indexOf('6. THE EXTRACTION, IN FULL'));
    const extractionSection = standardOutput.slice(standardOutput.indexOf('6. THE EXTRACTION, IN FULL'));
    for (const term of ['COMMENTTERM', 'DELETEDTERM', 'PICTURETERM']) expect(extractionSection, `${term} reached the join`).toContain(term);
    expect(glossarySection).toContain('BODYTERM = The meaning of bodyterm');
    expect(glossarySection).toContain('HEADERTERM = The meaning of headerterm');
    for (const term of ['COMMENTTERM', 'DELETEDTERM', 'PICTURETERM']) expect(glossarySection, term).not.toContain(`${term} = `);
    const beforeTheExtraction = standardOutput.slice(0, standardOutput.indexOf('6. THE EXTRACTION, IN FULL'));
    expect(beforeTheExtraction).toContain('Each deletion is a `[[vkb:deleted …]]` block below, never body text — text the document proposes to STOP saying');
    expect(beforeTheExtraction).not.toContain('The DELETEDTERM line.');
    expect(extractionSection).toContain('[[vkb:deleted · Alex Example · 2026-09-01]]\nThe DELETEDTERM line.');
  });

  /** A card `loadCard` refuses gets one line and exit 1, and the line quotes none of the card's prose. */
  test('a card that does not load gets the card-unreadable line, no stack trace and none of the card', async () => {
    const marker = 'ZEPPELINHANGARPROSE';
    const notJsonCardPath = join(SUMMARIES_DIRECTORY, 'Finance', 'Not json.json');
    const offSchemaCardPath = join(SUMMARIES_DIRECTORY, 'Finance', 'Off schema.json');
    await Bun.write(join(knowledgeBase(), notJsonCardPath), `{"title": "Not json", "purpose": "${marker} left unterminated`);
    await Bun.write(join(knowledgeBase(), offSchemaCardPath), JSON.stringify({ ...testCard({ sources: ['Finance/Off schema.pptx'] }), sourceVersion: `${marker} three` }));
    for (const cardPath of [notJsonCardPath, offSchemaCardPath]) {
      const { standardOutput, standardError, exitCode } = await runVkb(['card', 'packet', cardPath], { workingDirectory });
      expect(exitCode, cardPath).toBe(1);
      expect(standardError, cardPath).toContain('does not load');
      expect(standardError, cardPath).toContain('`card-unreadable`');
      expect(standardError, cardPath).not.toContain('CardIo');
      expect(`${standardOutput}${standardError}`, cardPath).not.toContain(marker);
    }
  });

  /**
   * A document keeps one archived predecessor, so a card two versions behind gets a PARTIAL diff. The
   * card written against that predecessor is the control, whose diff is not marked partial.
   */
  test('says a stale card\'s diff is PARTIAL when the card predates the archived extraction, and only then', async () => {
    const writeRevisedDocument = async (documentPath: string, cardName: string, cardSourceVersion: number): Promise<string> => {
      const cardPath = join(SUMMARIES_DIRECTORY, 'Finance', `${cardName}.json`);
      writeTestCardSync(join(knowledgeBase(), cardPath), {
        sources: [documentPath], title: cardName, sourceVersion: cardSourceVersion, purpose: 'An earlier reading.', keyPoints: '- A point (slide 1)',
      });
      await Bun.write(join(knowledgeBase(), '_extracted', documentPath, 'text.txt'), '=== Slide 1 ===\nThird version.\n');
      await Bun.write(join(knowledgeBase(), '_extracted', documentPath, 'previous.v2.txt'), '=== Slide 1 ===\nSecond version.\n');
      return cardPath;
    };
    const twiceBehindPath = 'Finance/Twice behind.pptx';
    const onceBehindPath = 'Finance/Once behind.pptx';
    const twiceBehindCard = await writeRevisedDocument(twiceBehindPath, 'Twice behind', 1);
    const onceBehindCard = await writeRevisedDocument(onceBehindPath, 'Once behind', 2);
    const manifestRecord = (documentPath: string) => ({
      path: documentPath, sha256: 'abc', size: 1, mtime: '2026-01-01', version: 3,
    });
    await Bun.write(
      join(knowledgeBase(), 'manifest.json'),
      JSON.stringify({ files: { [twiceBehindPath]: manifestRecord(twiceBehindPath), [onceBehindPath]: manifestRecord(onceBehindPath) } }),
    );

    const twiceBehind = await runVkb(['card', 'packet', twiceBehindCard], { workingDirectory });
    expect(twiceBehind.exitCode, twiceBehind.standardError).toBe(0);
    const twiceBehindText = twiceBehind.standardOutput.replace(/\s+/g, ' ');
    expect(twiceBehindText).toContain('v2 → current:');
    expect(twiceBehindText).toContain('⚠ PARTIAL — the card was written against v1, but the only archived extraction is v2');
    expect(twiceBehindText).toContain('whatever changed between v1 and v2 is NOT in this diff. Re-read the WHOLE extraction below');
    expect(twiceBehindText).not.toContain('Revise purpose, keyPoints, date and status against what moved');

    const onceBehind = await runVkb(['card', 'packet', onceBehindCard], { workingDirectory });
    expect(onceBehind.exitCode, onceBehind.standardError).toBe(0);
    expect(onceBehind.standardOutput).toContain('v2 → current:');
    expect(onceBehind.standardOutput).toContain('Revise purpose, keyPoints, date and status against what moved');
    expect(onceBehind.standardOutput).not.toContain('PARTIAL');
  });

  /** The contract accepts any language tag, as the schema does. */
  test('states that `language` takes any language tag, as the schema does', async () => {
    const { standardOutput } = await runVkb(['card', 'packet', CARD_RELATIVE_PATH], { workingDirectory });
    expect(standardOutput).toContain('language: a language tag — "nl", "en", or any other the document is written in ("de", "en-GB")');
    expect(standardOutput).not.toContain('language: "nl" | "en" | ""');
  });
});
