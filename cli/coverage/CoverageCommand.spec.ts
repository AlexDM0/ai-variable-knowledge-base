import { expect, test }                   from 'bun:test';
import { runVkb }                         from '../../lib/tooling/dev/CliProcess';
import { cardStating, withScratchCorpus } from '../../lib/tooling/dev/CompileScratchCorpus';

const BUDGET = 'Finance/Budget-2026.docx';
const JOURNEY = 'Finance/Customer-journey.pptx';
const DRAFT_PATH = '03 - Output/draft.md';

const BUDGET_EXTRACTION =
  'The 2026 budget line for the treasury programme was approved by the steering group in March, and the ' +
  'mandate for that approval sits with the finance director rather than with the programme board.';

const JOURNEY_EXTRACTION =
  'The touchpoints a client passes through when applying for a permit are mapped end to end, and the map ' +
  'shows where handovers stall between the intake team and the assessors who decide.';

// The second section is written in the words of a document it never cites: that is the UNCITED row under test.
const DRAFT = [
  '# Approval and mandate',
  '',
  'The 2026 budget line and the mandate for that approval are set out in Budget-2026, which records that ' +
    'the steering group approved the treasury programme in March and left the decision with the finance director.',
  '',
  '# Handovers',
  '',
  'The touchpoints a client passes through when applying for a permit are described below, together with ' +
    'the places where handovers stall between the intake team and the assessors who decide on the application.',
].join('\n');

const SCRATCH_CORPUS = {
  cards: { 'Finance - Budget': cardStating(BUDGET), 'Finance - Journey': cardStating(JOURNEY) },
  files: {
    [`kb/_extracted/${BUDGET}/text.txt`]:  BUDGET_EXTRACTION,
    [`kb/_extracted/${JOURNEY}/text.txt`]: JOURNEY_EXTRACTION,
    [DRAFT_PATH]:                          DRAFT,
  },
};

interface CoverageCandidateJson {
  doc:              string;
  anchor:           string;
  ordinal:          number;
  category:         string;
  snippet:          string;
  status:           string | null;
  confidential:     boolean;
  reliability:      number;
  cited:            boolean;
  rank:             number;
  matchedRankers:   string[];
  matchedLanguages: string[];
}

interface CoverageSectionJson {
  index:      number;
  heading:    string | null;
  excerpt:    string;
  characters: number;
  candidates: CoverageCandidateJson[];
  pairing:    string;
  versions:   { language: string | null; heading: string | null; excerpt: string; characters: number; startLine: number }[];
}

interface CoverageJson {
  schemaVersion:     number;
  file:              string;
  ranking:           string;
  fallback:          string;
  sectionCount:      number;
  citedDocuments:    string[];
  documentsInScope:  number;
  sections:          CoverageSectionJson[];
  documentsNotNear?: string[];
  versions:          { language: string | null; file: string; sectionCount: number }[];
}

test('a draft is read section by section, and a document it never names is reported UNCITED', async () => {
  await withScratchCorpus(SCRATCH_CORPUS, async (workingDirectory) => {
    const result = await runVkb(['coverage', DRAFT_PATH], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);

    const rows = result.standardOutput.split('\n').filter((line) => /^\s+(cited|UNCITED)\s/.test(line));
    expect(rows.some((row) => row.includes('cited') && !row.includes('UNCITED') && row.includes(BUDGET))).toBe(true);
    expect(rows.some((row) => row.includes('UNCITED') && row.includes(JOURNEY))).toBe(true);
    expect(result.standardOutput).toContain('Approval and mandate');
    expect(result.standardOutput).toContain('Handovers');
    expect(result.standardOutput).toContain('these are candidates, not findings');
  });
});

test('no file under the output directory is ever a candidate — the draft is a query, not a source', async () => {
  await withScratchCorpus(SCRATCH_CORPUS, async (workingDirectory) => {
    const result = await runVkb(['coverage', DRAFT_PATH, '--json'], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    const report = JSON.parse(result.standardOutput) as CoverageJson;
    const candidateDocuments = report.sections.flatMap((section) => section.candidates.map((candidate) => candidate.doc));
    expect(candidateDocuments.length, 'the fixture is only interesting while something was found').toBeGreaterThan(0);
    // Asserted on the candidates, not the whole output, which legitimately names the file it read.
    for (const documentPath of candidateDocuments) {
      expect(documentPath.startsWith('03 - Output'), `${documentPath} came from the output folder`).toBe(false);
      expect(documentPath).not.toContain('draft.md');
    }
    expect(report.citedDocuments).toEqual([BUDGET]);
  });
});

test('--json is the published shape: the same keys, in the same order, every run', async () => {
  await withScratchCorpus(SCRATCH_CORPUS, async (workingDirectory) => {
    const result = await runVkb(['coverage', DRAFT_PATH, '--json'], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    const report = JSON.parse(result.standardOutput) as CoverageJson;
    expect(Object.keys(report)).toEqual([
      'schemaVersion', 'file', 'ranking', 'fallback', 'sectionCount', 'citedDocuments', 'documentsInScope', 'sections', 'versions',
    ]);
    expect(report.schemaVersion).toBe(1);
    expect(report.file).toBe(DRAFT_PATH);
    expect(report.ranking).toBe('lexical');
    expect(report.fallback).toBe('disabled');
    expect(report.sectionCount).toBe(report.sections.length);
    expect(Object.keys(report.sections[0]!)).toEqual(['index', 'heading', 'excerpt', 'characters', 'candidates', 'pairing', 'versions']);
    expect(Object.keys(report.sections[0]!.versions[0]!)).toEqual(['language', 'heading', 'excerpt', 'characters', 'startLine']);
    expect(Object.keys(report.sections[0]!.candidates[0]!)).toEqual([
      'doc',
      'anchor',
      'ordinal',
      'category',
      'snippet',
      'status',
      'confidential',
      'reliability',
      'cited',
      'rank',
      'matchedRankers',
      'matchedLanguages',
    ]);
    expect(Object.hasOwn(report, 'documentsNotNear')).toBe(false);
    expect(report.versions).toEqual([{ language: null, file: DRAFT_PATH, sectionCount: 2 }]);
  });
});

// Captured from the binary at 2d04c2e, before versions existed; a single draft must still print it byte for byte.
const OUTPUT_AT_HEAD = [
  'coverage of 03 - Output/draft.md — 2 section(s) against 2 document(s) in scope',
  'cited in this draft: Finance/Budget-2026.docx',
  '',
  '§1  Approval and mandate  [210 chars]',
  '  The 2026 budget line and the mandate for that approval are set out in Budget-2026, which records that the steering group approved the treasury programme in Marc…',
  '  cited    #1  Finance/Budget-2026.docx  [finance]',
  `    ${BUDGET_EXTRACTION}`,
  '  UNCITED  #3  Finance/Customer-journey.pptx (matched on its summary)  [finance]',
  '',
  '§2  Handovers  [207 chars]',
  '  The touchpoints a client passes through when applying for a permit are described below, together with the places where handovers stall between the intake team a…',
  '  UNCITED  #1  Finance/Customer-journey.pptx  [finance]',
  `    ${JOURNEY_EXTRACTION}`,
  '',
  'these are candidates, not findings — a reader decides whether an uncited passage belongs',
  '',
].join('\n');

const SCOPED_OUTPUT_AT_HEAD = [
  'coverage of 03 - Output/draft.md — 2 section(s) against 2 document(s) in scope',
  'cited in this draft: Finance/Budget-2026.docx',
  '',
  '§1  Approval and mandate  [210 chars]',
  '  The 2026 budget line and the mandate for that approval are set out in Budget-2026, which records that the steering group approved the treasury programme in Marc…',
  '  cited    #1  Finance/Budget-2026.docx  [finance]',
  `    ${BUDGET_EXTRACTION}`,
  '',
  '§2  Handovers  [207 chars]',
  '  The touchpoints a client passes through when applying for a permit are described below, together with the places where handovers stall between the intake team a…',
  '  UNCITED  #1  Finance/Customer-journey.pptx  [finance]',
  `    ${JOURNEY_EXTRACTION}`,
  '',
  'not near — 0 in-scope document(s) no section came near:',
  '',
  'these are candidates, not findings — a reader decides whether an uncited passage belongs',
  '',
].join('\n');

test('one version prints byte for byte what a single draft printed before versions existed', async () => {
  await withScratchCorpus(SCRATCH_CORPUS, async (workingDirectory) => {
    const plain = await runVkb(['coverage', DRAFT_PATH], { workingDirectory });
    expect(plain.exitCode, plain.standardError).toBe(0);
    expect(plain.standardOutput).toBe(OUTPUT_AT_HEAD);
    const scoped = await runVkb(['coverage', DRAFT_PATH, '--not-near', '--category', 'Finance', '--per-section', '1'], { workingDirectory });
    expect(scoped.exitCode, scoped.standardError).toBe(0);
    expect(scoped.standardOutput).toBe(SCOPED_OUTPUT_AT_HEAD);
  });
});

const DUTCH_DRAFT_PATH = '03 - Output/draft.nl.md';
const DUTCH_DRAFT = [
  '# Goedkeuring en mandaat',
  '',
  'De begrotingsregel voor 2026 en het mandaat voor die goedkeuring staan in Budget-2026.',
  '',
  '# Overdrachten',
  '',
  'De overdrachten tussen het intaketeam en de beoordelaars staan beschreven in Customer-journey.',
].join('\n');

const BILINGUAL_CORPUS = { ...SCRATCH_CORPUS, files: { ...SCRATCH_CORPUS.files, [DUTCH_DRAFT_PATH]: DUTCH_DRAFT } };

test('two versions are read as one draft, and each is named in the report', async () => {
  await withScratchCorpus(BILINGUAL_CORPUS, async (workingDirectory) => {
    const machine = await runVkb(['coverage', '--en', DRAFT_PATH, '--nl', DUTCH_DRAFT_PATH, '--json'], { workingDirectory });
    expect(machine.exitCode, machine.standardError).toBe(0);
    const report = JSON.parse(machine.standardOutput) as CoverageJson;
    expect(report.file, '`file` is the first version\'s').toBe(DRAFT_PATH);
    expect(report.versions).toEqual([
      { language: 'en', file: DRAFT_PATH, sectionCount: 2 },
      { language: 'nl', file: DUTCH_DRAFT_PATH, sectionCount: 2 },
    ]);
    expect(report.citedDocuments).toEqual([BUDGET, JOURNEY]);

    const human = await runVkb(['coverage', '--en', DRAFT_PATH, '--nl', DUTCH_DRAFT_PATH], { workingDirectory });
    expect(human.exitCode, human.standardError).toBe(0);
    expect(human.standardOutput).toContain(`coverage of ${DRAFT_PATH} [en] + ${DUTCH_DRAFT_PATH} [nl]`);
    expect(human.standardOutput).toContain('§1  [en] Approval and mandate');
    expect(human.standardOutput).toContain('[nl] Goedkeuring en mandaat');
    expect(human.standardOutput).toMatch(/^ {4}languages: /m);
  });
});

test('a language flag given twice is refused rather than one of the two read', async () => {
  await withScratchCorpus(BILINGUAL_CORPUS, async (workingDirectory) => {
    const refused = await runVkb(['coverage', '--nl', DUTCH_DRAFT_PATH, '--nl', DRAFT_PATH], { workingDirectory });
    expect(refused.exitCode).toBe(1);
    expect(refused.standardError).toContain('--nl was given 2 times');
    expect(refused.standardOutput).not.toContain('these are candidates');
  });
});

test('two versions that are one file are refused, however the path is spelled', async () => {
  await withScratchCorpus(BILINGUAL_CORPUS, async (workingDirectory) => {
    const refused = await runVkb(['coverage', DRAFT_PATH, '--nl', `./${DRAFT_PATH}`], { workingDirectory });
    expect(refused.exitCode).toBe(1);
    expect(refused.standardError).toContain('are the same file');
    expect(refused.standardOutput).not.toContain('these are candidates');
  });
});

test('versions whose headings do not line up are refused with the first difference', async () => {
  const corpus = { ...SCRATCH_CORPUS, files: { ...SCRATCH_CORPUS.files, [DUTCH_DRAFT_PATH]: '# Goedkeuring en mandaat\n\nDe begroting.\n\n## Overdrachten\n\nDe overdrachten.' } };
  await withScratchCorpus(corpus, async (workingDirectory) => {
    const refused = await runVkb(['coverage', '--en', DRAFT_PATH, '--nl', DUTCH_DRAFT_PATH], { workingDirectory });
    expect(refused.exitCode).toBe(1);
    expect(refused.standardError).toContain('they first differ at heading 2 — en "# Handovers" (level 1), nl "## Overdrachten" (level 2)');
  });
});

test('--not-near needs --category, and says so instead of naming most of the corpus', async () => {
  await withScratchCorpus(SCRATCH_CORPUS, async (workingDirectory) => {
    const refused = await runVkb(['coverage', DRAFT_PATH, '--not-near'], { workingDirectory });
    expect(refused.exitCode).toBe(1);
    expect(refused.standardError).toContain('--not-near needs --category');
    expect(refused.standardOutput).not.toContain('these are candidates');

    const scoped = await runVkb(['coverage', DRAFT_PATH, '--not-near', '--category', 'Finance', '--json'], { workingDirectory });
    expect(scoped.exitCode, scoped.standardError).toBe(0);
    const report = JSON.parse(scoped.standardOutput) as CoverageJson;
    expect(Object.hasOwn(report, 'documentsNotNear'), 'and under a category the field is there').toBe(true);
    expect(report.documentsInScope).toBe(2);
    expect(report.documentsNotNear).toEqual([]);
  });
});

test('a candidate found through its card quotes none of the card, and states the card\'s status', async () => {
  // Shares no word with the draft except through its card, so the best chunk is the card chunk; `zebra` is card-only.
  const escalation = 'Finance/Escalation.docx';
  const card = cardStating(escalation);
  card.keyPoints = '- The stewardship council ratified the escalation ladder for permit disputes at the quarterly zebra review.';
  card.status = { text: 'archived', value: 'archived' };
  card.confidential = { text: 'yes', value: true, markers: [] };
  const corpus = {
    cards: { 'Finance - Escalation': card },
    files: {
      [`kb/_extracted/${escalation}/text.txt`]: 'The intake team hands every file over to the assessors on Mondays.',
      '03 - Output/escalation.md':              '# Escalation\n\nThe stewardship council ratified the escalation ladder for permit disputes, as this section records.',
    },
  };
  await withScratchCorpus(corpus, async (workingDirectory) => {
    const human = await runVkb(['coverage', '03 - Output/escalation.md'], { workingDirectory });
    expect(human.exitCode, human.standardError).toBe(0);
    expect(human.standardOutput, 'the row names the document and how it was found').toContain(`${escalation} (matched on its summary)  [archived]  confidential`);
    expect(human.standardOutput, 'no card prose').not.toContain('zebra');
    expect(human.standardOutput, 'not the card\'s purpose either').not.toContain('Something about');

    const machine = await runVkb(['coverage', '03 - Output/escalation.md', '--json'], { workingDirectory });
    expect(machine.exitCode, machine.standardError).toBe(0);
    expect(machine.standardOutput, 'nor in --json').not.toContain('zebra');
    const report = JSON.parse(machine.standardOutput) as CoverageJson;
    const candidate = report.sections[0]!.candidates.find((row) => row.doc === escalation);
    expect(candidate?.anchor, 'the section reached the document through its card').toBe('card');
    expect(candidate?.snippet).toBe('');
    expect(candidate?.status).toBe('archived');
    expect(candidate?.confidential).toBe(true);
  });
});

test('a file that is not there is a refusal naming the path, not a crash', async () => {
  await withScratchCorpus(SCRATCH_CORPUS, async (workingDirectory) => {
    const result = await runVkb(['coverage', '03 - Output/absent.md'], { workingDirectory });
    expect(result.exitCode).toBe(1);
    expect(result.standardError).toContain('03 - Output/absent.md');
  });
});

test('--lexical leaves the model out: the ranking is lexical with no fallback to report, and --hybrid beside it is refused', async () => {
  await withScratchCorpus(SCRATCH_CORPUS, async (workingDirectory) => {
    const result = await runVkb(['coverage', DRAFT_PATH, '--lexical', '--json'], { workingDirectory });
    expect(result.exitCode, result.standardError).toBe(0);
    const report = JSON.parse(result.standardOutput) as CoverageJson;
    expect(report.ranking).toBe('lexical');
    expect(report.fallback).toBe('none');
    const byDefault = JSON.parse((await runVkb(['coverage', DRAFT_PATH, '--json'], { workingDirectory })).standardOutput) as CoverageJson;
    expect(report.sections).toEqual(byDefault.sections);

    const refused = await runVkb(['coverage', DRAFT_PATH, '--lexical', '--hybrid', '--json'], { workingDirectory });
    expect(refused.exitCode).toBe(1);
    expect(refused.standardOutput).toBe('');
    expect(refused.standardError).toContain('--lexical');
    expect(refused.standardError).toContain('--hybrid');
  });
});
