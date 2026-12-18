import { expect, test }     from 'bun:test';
import { DraftSegmentUtil } from './DraftSegmentUtil';

const headingsOf = (sections: { heading: string | null }[]) => sections.map((section) => section.heading);
const textsOf = (sections: { text: string }[]) => sections.map((section) => section.text);

/** Long enough to stand as a section on its own, so a fixture can say "this one is not merged". */
const longParagraph = (subject: string): string =>
  `${subject} is described here at enough length that the paragraph stands as a section of its own rather than ` +
  'being merged into whatever follows it, which takes rather more than two hundred characters of ordinary prose.';

test('paragraphs are split on blank lines and carry the nearest heading above them', () => {
  const sections = DraftSegmentUtil.segment(
    ['# Governance', '', longParagraph('Mandate'), '', longParagraph('Approval'), '', '## Finance', '', longParagraph('Budget')].join('\n'),
  );
  expect(headingsOf(sections)).toEqual(['Governance', 'Governance', 'Finance']);
  expect(sections.map((section) => section.index)).toEqual([0, 1, 2]);
  expect(textsOf(sections).some((text) => text.includes('# Governance'))).toBe(false);
});

test('a heading ends the paragraph above it even with no blank line between them', () => {
  const sections = DraftSegmentUtil.segment([longParagraph('Mandate'), '## Finance', longParagraph('Budget')].join('\n'));
  expect(headingsOf(sections)).toEqual([null, 'Finance']);
  expect(sections[0]!.text).not.toContain('Budget');
});

test('a draft that opens before its first heading has a section with no heading', () => {
  const sections = DraftSegmentUtil.segment([longParagraph('Introduction'), '', '# Governance', '', longParagraph('Mandate')].join('\n'));
  expect(headingsOf(sections)).toEqual([null, 'Governance']);
});

test('fenced code is dropped, and the fence ends the paragraph above it', () => {
  const sections = DraftSegmentUtil.segment(
    ['# Setup', '', longParagraph('Installation'), '', '```bash', 'vkb sync --dry-run', 'grep -r budget .', '```', '', longParagraph('Verification')].join('\n'),
  );
  expect(sections.length).toBe(2);
  expect(textsOf(sections).join('\n')).not.toContain('vkb sync --dry-run');
  expect(textsOf(sections).join('\n')).not.toContain('grep');
});

test('a paragraph under the minimum is merged into the next one under the same heading', () => {
  const sections = DraftSegmentUtil.segment(['# Governance', '', 'A short lead-in.', '', longParagraph('Mandate')].join('\n'));
  expect(sections.length).toBe(1);
  expect(sections[0]!.text.startsWith('A short lead-in.')).toBe(true);
  expect(sections[0]!.text).toContain('Mandate');
  expect(sections[0]!.characters).toBe(sections[0]!.text.length);
});

test('the merge stops at a heading, so an outline of short bullets is one section per heading', () => {
  const outline = ['# Mandate', '', '- who signs off', '- on what', '', '# Budget', '', '- the 2026 line'].join('\n');
  const sections = DraftSegmentUtil.segment(outline);
  expect(headingsOf(sections)).toEqual(['Mandate', 'Budget']);
  expect(sections[0]!.text).toBe('- who signs off\n- on what');
  expect(sections[1]!.text).toBe('- the 2026 line');
});

test('a short paragraph at the end of the draft is still a section', () => {
  const sections = DraftSegmentUtil.segment([longParagraph('Mandate'), '', 'A closing note.'].join('\n'));
  expect(textsOf(sections).at(-1)).toBe('A closing note.');
});

test('the minimum is the caller\'s to move', () => {
  const draft = ['A short lead-in.', '', 'Another short paragraph.'].join('\n');
  expect(DraftSegmentUtil.segment(draft).length, 'merged at the default of 200').toBe(1);
  expect(DraftSegmentUtil.segment(draft, { minimumSectionCharacters: 1 }).length, 'and separate when nothing is short').toBe(2);
});

test('a section points at the line its first paragraph starts on', () => {
  const sections = DraftSegmentUtil.segment(['# Governance', '', longParagraph('Mandate'), '', longParagraph('Approval')].join('\n'));
  expect(sections.map((section) => section.startLine)).toEqual([3, 5]);
});

test('an empty draft is no sections rather than one empty one', () => {
  expect(DraftSegmentUtil.segment('')).toEqual([]);
  expect(DraftSegmentUtil.segment('# Only a heading\n\n   \n')).toEqual([]);
});

const CORPUS_DOCUMENTS = [
  'Finance/Budget-2026.docx',
  'Finance/Customer-journey.pptx',
  'Operations/KPI.xlsx',
];

test('a document named by its corpus-relative path is cited', () => {
  const cited = DraftSegmentUtil.citedDocuments('As set out in Finance/Budget-2026.docx, the line moved.', CORPUS_DOCUMENTS);
  expect([...cited]).toEqual(['Finance/Budget-2026.docx']);
});

test('a document named by its basename without extension is cited, whatever the case', () => {
  const cited = DraftSegmentUtil.citedDocuments('See BUDGET-2026 and customer-journey for the detail.', CORPUS_DOCUMENTS);
  expect([...cited].sort()).toEqual(['Finance/Budget-2026.docx', 'Finance/Customer-journey.pptx']);
});

test('a basename shorter than the floor is never a citation', () => {
  const cited = DraftSegmentUtil.citedDocuments('The KPI for onboarding is unchanged.', CORPUS_DOCUMENTS);
  expect([...cited]).toEqual([]);
  expect(DraftSegmentUtil.MINIMUM_CITED_BASENAME_CHARACTERS).toBe(6);
});

test('a draft citing a document by its title alone is not recognised, and that asymmetry is chosen', () => {
  const cited = DraftSegmentUtil.citedDocuments('As the 2026 budget memo explains, the line moved.', CORPUS_DOCUMENTS);
  expect([...cited]).toEqual([]);
});

test('a basename that is the start of a longer name is no citation of its own document', () => {
  const documents = ['Folder 0/document-12.pdf', 'Folder 1/document-1.pptx'];
  const cited = DraftSegmentUtil.citedDocuments('As set out in [Folder 0/document-12.pdf], the line moved.', documents);
  expect([...cited]).toEqual(['Folder 0/document-12.pdf']);
});

const BOUNDARY_DOCUMENTS = ['Finance/Budget-2026.docx', 'Operations/KPI.xlsx', 'Evaluaties/Évaluation-été.pdf'];

test('a name with a letter or a digit against either end is inside a longer name, in any script', () => {
  // `KPI` is under the basename floor, so the path drafts are judged on the full path alone.
  const embedded = {
    'a letter before the basename':           'The PreBudget-2026 figures are provisional.',
    'a digit after the basename':             'The annex is Budget-20261, filed separately.',
    'a letter before the path':               'Filed under SubOperations/KPI.xlsx for now.',
    'a digit after the path':                 'The Operations/KPI.xlsx2 export is newer.',
    'an accented letter before the basename': 'La réévaluation-été est prévue pour octobre.',
    // Decomposed: `e` + U+0301 is `é`, a letter.
    'a combining mark after the basename':    'La Évaluation-été́ suit.',
  };
  for (const [description, draft] of Object.entries(embedded)) {
    expect([...DraftSegmentUtil.citedDocuments(draft, BOUNDARY_DOCUMENTS)], description).toEqual([]);
  }
});

test('a hyphen or an underscore with a letter or a digit beyond it continues the name, and a dot never does', () => {
  const documents = ['Folder 1/document-1.pptx', 'Operations/KPI.xlsx'];
  const continued = {
    'a hyphen after the basename':      'The figures are in document-1-final.pdf now.',
    'an underscore after the basename': 'The figures are in document-1_v2.docx now.',
    'a hyphen before the basename':     'The archive keeps old-document-1 as it was.',
    'an underscore after the path':     'Restored from Operations/KPI.xlsx_backup yesterday.',
    'a hyphen before the path':         'Filed under Sub-Operations/KPI.xlsx for now.',
  };
  const wronglyCited = Object.entries(continued)
    .filter(([, draft]) => DraftSegmentUtil.citedDocuments(draft, documents).size > 0)
    .map(([description]) => description);
  expect(wronglyCited).toEqual([]);

  const stillCited: Record<string, [string, string]> = {
    'a dot and the extension':   ['The figures are in document-1.pptx, slide 3.', 'Folder 1/document-1.pptx'],
    'a dot ending the sentence': ['The figures are in document-1.', 'Folder 1/document-1.pptx'],
    'a spaced dash':             ['The figures are in document-1 - the first deck.', 'Folder 1/document-1.pptx'],
    'a path and a full stop':    ['Restored from Operations/KPI.xlsx.', 'Operations/KPI.xlsx'],
  };
  for (const [description, [draft, expectedDocument]] of Object.entries(stillCited)) {
    expect([...DraftSegmentUtil.citedDocuments(draft, documents)], description).toEqual([expectedDocument]);
  }
});

test('every shape a citation is written in is still a citation, an accented name among them', () => {
  const shapes = {
    'parenthesised':                     'The line moved (Budget-2026, slide 4).',
    'in a footnote':                     'The line moved.[^1]\n\n[^1]: Finance/Budget-2026.docx, slide 4.',
    'inside a Markdown link target':     'The line moved, as [the budget](Finance/Budget-2026.docx#page=3) says.',
    'between emphasis underscores':      'The line moved, as _Budget-2026_ says.',
    'at the very start of the draft':    'Budget-2026 moved the line.',
    'at the very end of the draft':      'The line moved; see Finance/Budget-2026.docx',
    'after an occurrence inside a name': 'PreBudget-2026 was replaced by Budget-2026.',
  };
  for (const [description, draft] of Object.entries(shapes)) {
    expect([...DraftSegmentUtil.citedDocuments(draft, BOUNDARY_DOCUMENTS)], description).toEqual(['Finance/Budget-2026.docx']);
  }
  const accentedShapes = {
    'parenthesised, in capitals':    'Voir le rapport (ÉVALUATION-ÉTÉ, page 3).',
    'inside a Markdown link target': 'Voir [l\'évaluation](Evaluaties/Évaluation-été.pdf).',
    'between emphasis underscores':  'Voir _Évaluation-été_.',
  };
  for (const [description, draft] of Object.entries(accentedShapes)) {
    expect([...DraftSegmentUtil.citedDocuments(draft, BOUNDARY_DOCUMENTS)], description).toEqual(['Evaluaties/Évaluation-été.pdf']);
  }
});

const FINANCE_BUDGET = 'Finance/Budget-2026.docx';
const OPERATIONS_BUDGET = 'Operations/Budget-2026.docx';

const citedIn = (draft: string, documents: readonly string[]): string[] => [...DraftSegmentUtil.citedDocuments(draft, documents)].sort();

test('a basename two documents share cites neither, and each still cites through its own path', () => {
  const documents = [FINANCE_BUDGET, OPERATIONS_BUDGET];
  expect(citedIn('The line moved, see Budget-2026 for the detail.', documents)).toEqual([]);
  expect(citedIn('As Finance/Budget-2026.docx sets out, the line moved.', documents)).toEqual([FINANCE_BUDGET]);
  expect(citedIn('As SubFinance/Budget-2026.docx sets out, the line moved.', documents)).toEqual([]);
});

test('a basename written straight after a path separator cites only through the full path', () => {
  const annualPlan = '2024/Jaarplan.docx';
  expect(citedIn('Zie 2025/Jaarplan.docx voor het vervolg.', [annualPlan]), 'another year\'s folder').toEqual([]);
  expect(citedIn('Zie 2025\\Jaarplan.docx voor het vervolg.', [annualPlan]), 'a Windows separator').toEqual([]);
  expect(citedIn('As SubFinance/Budget-2026.docx sets out, the line moved.', [FINANCE_BUDGET]), 'a longer folder name').toEqual([]);
  expect(citedIn('Zie het Jaarplan voor het vervolg.', [annualPlan])).toEqual([annualPlan]);
  expect(citedIn('Zie 2024/Jaarplan.docx voor het vervolg.', [annualPlan])).toEqual([annualPlan]);
});

test('a path pasted from Windows cites through the path, backslashes and all', () => {
  const documents = [FINANCE_BUDGET, OPERATIONS_BUDGET];
  expect(citedIn('As Finance\\Budget-2026.docx sets out, the line moved.', documents)).toEqual([FINANCE_BUDGET]);
});

test('a basename with no letter in it never cites on its own', () => {
  const documents = ['Misc/202601.pdf', 'Misc/2026-01.xlsx'];
  expect(citedIn('The 202601 figures and the 2026-01 close are both final.', documents)).toEqual([]);
  expect(citedIn('See Misc/202601.pdf.', documents)).toEqual(['Misc/202601.pdf']);
});

test('a name inside another document\'s longer name is that document\'s, not its own', () => {
  const archivedBudget = 'Archive/Finance/Budget-2026.docx';
  const finalBudget = 'Finance/Budget-2026 final.docx';
  const documents = [FINANCE_BUDGET, archivedBudget, finalBudget];
  expect(citedIn('Restored from Archive/Finance/Budget-2026.docx last week.', documents), 'a longer path').toEqual([archivedBudget]);
  expect(citedIn('The Budget-2026 final version replaces it.', documents), 'a longer basename').toEqual([finalBudget]);
  const versions = ['Folder 1/document-1.pptx', 'Folder 1/document-1.v2.pptx'];
  expect(citedIn('The figures are in document-1.v2 now.', versions)).toEqual(['Folder 1/document-1.v2.pptx']);
});

test('percent-escapes are decoded, so a SharePoint link target cites through its path', () => {
  const documents = [FINANCE_BUDGET, OPERATIONS_BUDGET];
  const link = 'See [the budget](https://example.sharepoint.com/_layouts/15/Doc.aspx?id=%2Fsites%2FFinance%2FBudget-2026.docx).';
  expect(citedIn(link, documents)).toEqual([FINANCE_BUDGET]);
  expect(citedIn('Open Finance/Budget%202026%20final.docx.', ['Finance/Budget 2026 final.docx']), 'an escaped space').toEqual(['Finance/Budget 2026 final.docx']);
  expect(citedIn('Voir Evaluaties/%C3%89valuation-%C3%A9t%C3%A9.pdf.', BOUNDARY_DOCUMENTS)).toEqual(['Evaluaties/Évaluation-été.pdf']);
});

test('a malformed percent-escape is left as written, and never costs the rest of the draft', () => {
  // `%E0%A4` is truncated UTF-8, which throws when a whole draft is decoded at once.
  const draft = 'Up 100%, see %ZZ and %E0%A4 — and Finance%2FBudget-2026.docx.';
  expect(citedIn(draft, [FINANCE_BUDGET, OPERATIONS_BUDGET])).toEqual([FINANCE_BUDGET]);
});

test('a decomposed draft and a decomposed path each name the composed other', () => {
  const composedDocument = 'Evaluaties/Évaluation-été.pdf';
  const decomposedDraft = 'Voir le rapport (Évaluation-été, page 3).';
  expect(citedIn(decomposedDraft, [composedDocument]), 'a decomposed draft').toEqual([composedDocument]);
  const decomposedDocument = 'Evaluaties/Évaluation-été.pdf';
  expect(citedIn('Voir Evaluaties/Évaluation-été.pdf.', [decomposedDocument]), 'a decomposed path').toEqual([decomposedDocument]);
});

const DOCUMENT_FREQUENCIES = {
  budget:  40,
  mandate: 2,
  slide:   80,
  klant:   6,
};

test('a rare term outranks a frequent one, and only what the corpus has written is selected', () => {
  const tokens = ['budget', 'budget', 'budget', 'slide', 'mandate', 'wobbleflange', 'wobbleflange', 'wobbleflange', 'wobbleflange'];
  const terms = DraftSegmentUtil.topTermsByTfIdf(tokens, DOCUMENT_FREQUENCIES, 100, 15);
  expect(terms).not.toContain('wobbleflange');
  expect(terms).toEqual(['mandate', 'budget', 'slide']);
});

test('the limit is a limit, and ties break on the token so one paragraph asks one question', () => {
  const frequencies = { alpha: 5, bravo: 5, charlie: 5 };
  const terms = DraftSegmentUtil.topTermsByTfIdf(['charlie', 'bravo', 'alpha'], frequencies, 50, 2);
  expect(terms).toEqual(['alpha', 'bravo']);
});

test('a paragraph of the corpus\'s most common words still produces a query', () => {
  const terms = DraftSegmentUtil.topTermsByTfIdf(['slide', 'budget'], { slide: 100, budget: 100 }, 100, 15);
  expect(terms.sort()).toEqual(['budget', 'slide']);
});

test('a section knows which heading it sits under, by position and level', () => {
  const sections = DraftSegmentUtil.segment([longParagraph('Preamble'), '', '# Governance', '', '## Mandate', '', longParagraph('Mandate')].join('\n'));
  expect(sections.map((section) => [section.headingOrdinal, section.headingLevel])).toEqual([[null, null], [1, 2]]);
});

test('the merge stops at a heading even when the next heading says the same thing', () => {
  const sections = DraftSegmentUtil.segment(['# Risks', '', 'Short one.', '', '# Risks', '', 'Short two.'].join('\n'));
  expect(textsOf(sections)).toEqual(['Short one.', 'Short two.']);
});

// Every heading below is a translation, so no heading's text equals its counterpart.
const versionsOf = (englishLines: string[], dutchLines: string[]) => [
  { name: 'en', text: englishLines.join('\n') },
  { name: 'nl', text: dutchLines.join('\n') },
];

function pairedSectionsOf(pairing: ReturnType<typeof DraftSegmentUtil.pairVersions>) {
  if (pairing.outcome !== 'paired') throw new Error(`expected a pairing, got: ${pairing.reason}`);
  return pairing.sections;
}

function mismatchReasonOf(pairing: ReturnType<typeof DraftSegmentUtil.pairVersions>): string {
  if (pairing.outcome !== 'mismatch') throw new Error(`expected a refusal, got ${pairing.sections.length} paired section(s)`);
  return pairing.reason;
}

test('versions with the same skeleton pair section by section, whatever their headings say', () => {
  const pairing = DraftSegmentUtil.pairVersions(versionsOf(
    ['# Governance', '', longParagraph('Mandate'), '', '## Risks', '', longParagraph('Exposure')],
    ['# Bestuur', '', longParagraph('Mandaat'), '', '## Risico\'s', '', longParagraph('Blootstelling')],
  ));
  const sections = pairedSectionsOf(pairing);
  expect(sections.map((section) => section.pairing)).toEqual(['section', 'section']);
  expect(sections.map((section) => section.versions.map((sectionVersion) => sectionVersion.heading)))
    .toEqual([['Governance', 'Bestuur'], ['Risks', 'Risico\'s']]);
  expect(sections[1]!.versions.map((sectionVersion) => sectionVersion.versionIndex)).toEqual([0, 1]);
  expect(pairing.outcome === 'paired' && pairing.sectionCountPerVersion).toEqual([2, 2]);
});

test('a heading the versions cut into different numbers of sections is searched whole', () => {
  const sections = pairedSectionsOf(DraftSegmentUtil.pairVersions(versionsOf(
    ['# Governance', '', longParagraph('Mandate'), '', longParagraph('Approval'), '', '# Budget', '', longParagraph('Line')],
    ['# Bestuur', '', longParagraph('Mandaat en goedkeuring'), '', '# Begroting', '', longParagraph('Regel')],
  )));
  expect(sections.map((section) => section.pairing)).toEqual(['heading', 'section']);
  const [englishGovernance, dutchGovernance] = sections[0]!.versions;
  expect(englishGovernance!.text).toContain('Mandate is described');
  expect(englishGovernance!.text).toContain('Approval is described');
  expect(englishGovernance!.characters).toBe(englishGovernance!.text.length);
  expect(dutchGovernance!.text).toContain('Mandaat en goedkeuring');
  expect(sections[1]!.versions.map((sectionVersion) => sectionVersion.heading)).toEqual(['Budget', 'Begroting']);
});

test('a version with nothing under a heading is absent from that section, not present and empty', () => {
  const sections = pairedSectionsOf(DraftSegmentUtil.pairVersions(versionsOf(
    ['# Governance', '', longParagraph('Mandate'), '', '# Budget', '', longParagraph('Line')],
    ['# Bestuur', '', longParagraph('Mandaat'), '', '# Begroting'],
  )));
  expect(sections.map((section) => section.versions.map((sectionVersion) => sectionVersion.versionIndex))).toEqual([[0, 1], [0]]);
});

test('a heading at another level is refused, naming the first heading where the versions differ', () => {
  const reason = mismatchReasonOf(DraftSegmentUtil.pairVersions(versionsOf(
    ['# Plan', '', 'Text.', '', '## Scope', '', 'Text.', '', '## Risks', '', 'Text.'],
    ['# Plan', '', 'Tekst.', '', '# Planning', '', 'Tekst.'],
  )));
  expect(reason).toBe('en has 3 heading(s) (levels 1 2 2), nl has 2 (levels 1 1); they first differ at heading 2 — en "## Scope" (level 2), nl "# Planning" (level 1)');
});

test('a version that runs out of headings first is refused at the first heading it lacks', () => {
  const reason = mismatchReasonOf(DraftSegmentUtil.pairVersions(versionsOf(
    ['# Plan', '', 'Text.', '', '## Scope', '', 'Text.'],
    ['# Plan', '', 'Tekst.'],
  )));
  expect(reason).toBe('en has 2 heading(s) (levels 1 2), nl has 1 (levels 1); they first differ at heading 2 — en "## Scope" (level 2), nl has no heading 2');
});

test('text before the first heading in one version only is refused', () => {
  const reason = mismatchReasonOf(DraftSegmentUtil.pairVersions(versionsOf(
    ['An introduction.', '', '# Plan', '', 'Text.'],
    ['# Plan', '', 'Tekst.'],
  )));
  expect(reason).toBe('en has text before its first heading and nl does not');
});

test('one version is `segment`, section for section', () => {
  const draft = ['An introduction.', '', '# Plan', '', longParagraph('Scope'), '', longParagraph('Risks'), '', '## Budget', '', '- a bullet'].join('\n');
  const sections = pairedSectionsOf(DraftSegmentUtil.pairVersions([{ name: 'en', text: draft }]));
  const segmented = DraftSegmentUtil.segment(draft);
  expect(sections.map((section) => section.pairing)).toEqual(segmented.map(() => 'section'));
  expect(sections.map((section) => section.versions.map((sectionVersion) => [sectionVersion.heading, sectionVersion.text, sectionVersion.startLine])))
    .toEqual(segmented.map((section) => [[section.heading, section.text, section.startLine]]));
});
