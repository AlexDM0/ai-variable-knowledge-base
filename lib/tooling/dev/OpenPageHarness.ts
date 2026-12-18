/**
 * A fixture `OpenOperations` of static, obviously synthetic data for `vkb open`'s page. Run as a
 * script from inside a working directory, it serves the page through the real server:
 *
 * ```
 * bun run <this checkout>/lib/tooling/dev/OpenPageHarness.ts [port]
 * ```
 *
 * Reads answer after a short delay and operations report stages, so loading and progress states
 * render. Three failures are wired in: an unknown document answers 404, the checkpoint's lint gate
 * holds, and a mirror-only sync fails partway. The Labels tab reads the real working directory.
 */
import { emptyCardDocument, type CardDocument }                                      from '../../knowledge/card/CardSchema';
import { EXTRACTION_SIDECAR_BASENAME, EXTRACTION_TEXT_BASENAME, FULL_TEXT_BASENAME } from '../../platform/ExtractionLayout';
import {
  EMBEDDING_MODEL_NAMES,
  OPEN_TAB_NAMES,
  OperationRefusal,
  type ChangedDocumentRecord,
  type CorpusCatalogEntry,
  type ExtractionFacts,
  type Finding,
  type JsonValue,
  type OpenOperations,
  type OperationCompletion,
  type OperationProgressReporter,
  type OrgchartToolStatus,
  type PictureNeedingWork,
  type SearchHit,
  type WorklistDocument,
} from '../../ui/Contracts';
import { startOpenServer }               from '../../ui/server/OpenServer';
import { EXTRACTION_DIRECTORY_BASENAME } from '../Init';

const FIXTURE_ANSWER_MILLISECONDS = 150;

/** Long enough per stage that a poll every half second sees it move. */
const FIXTURE_STAGE_MILLISECONDS = 700;

const FIXTURE_WORK_ROOT = '/tmp/vwo-example-corpus';
const FIXTURE_DOCUMENTS_DIRECTORY = `${FIXTURE_WORK_ROOT}/01 - Sources`;
const FIXTURE_KNOWLEDGE_BASE_DIRECTORY = `${FIXTURE_WORK_ROOT}/02 - Knowledge base`;

const ANNUAL_PLAN = 'Strategie/VWO Jaarplan 2026.pptx';
const PARTNERSHIP_PROPOSAL = 'Strategie/EXA Samenwerkingsvoorstel.docx';
const BUDGET = 'Financien/VWO Begroting 2026.xlsx';
const ORGANISATION_CHART_IMAGE = 'Organisatie/EXA Organogram.png';
const FIXTURE_DOCUMENTS = [ANNUAL_PLAN, PARTNERSHIP_PROPOSAL, BUDGET, ORGANISATION_CHART_IMAGE];

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

async function answerAfterDelay<Answer>(answer: Answer): Promise<Answer> {
  await pause(FIXTURE_ANSWER_MILLISECONDS);
  return answer;
}

function requireFixtureDocument(documentPath: string): void {
  if (!FIXTURE_DOCUMENTS.includes(documentPath)) throw new OperationRefusal(404, `${documentPath} is not a document of the fixture corpus.`);
}

interface FixtureStage {
  stage: string;
  /** How many items the stage counts through, or null for a stage that cannot count. */
  total: number | null;
}

/** Runs through `stages`, reporting each and printing a line per stage, and answers with `summary`. */
async function runFixtureOperation(stages: readonly FixtureStage[], reportProgress: OperationProgressReporter, summary: string): Promise<OperationCompletion> {
  for (const { stage, total } of stages) {
    console.log(stage);
    if (total === null) {
      reportProgress({ stage, completed: null, total: null });
      await pause(FIXTURE_STAGE_MILLISECONDS);
      continue;
    }
    for (let completed = 0; completed <= total; completed += Math.max(1, Math.round(total / 4))) {
      reportProgress({ stage, completed: Math.min(completed, total), total });
      await pause(FIXTURE_STAGE_MILLISECONDS / 4);
    }
  }
  console.log(summary);
  return { summary };
}

function cardPathFor(documentPath: string): string {
  return `summaries/${documentPath.replace(/\.[^.]+$/, '')}.json`;
}

function fixtureCard(documentPath: string, title: string, purpose: string, keyPoints: string): CardDocument {
  return {
    ...emptyCardDocument(),
    sourceVersion: 2,
    title,
    sources:       [documentPath],
    language:      'nl',
    purpose,
    keyPoints,
  };
}

const FIXTURE_CARDS: Record<string, CardDocument> = {
  [ANNUAL_PLAN]: fixtureCard(
    ANNUAL_PLAN,
    'VWO Jaarplan 2026',
    'Het jaarplan van de Vereniging Wonen en Omgeving (VWO) voor 2026: doelen, mijlpalen en de samenwerking met Example Agency (EXA).',
    '- Drie programma\'s, elk met een eigenaar; Alex Example trekt het programma Wonen.\n- De samenwerking met EXA start in het tweede kwartaal.',
  ),
  [BUDGET]: fixtureCard(
    BUDGET,
    'VWO Begroting 2026',
    'De begroting die het jaarplan van de VWO financiert, per programma en per kwartaal.',
    '- Het programma Wonen krijgt het grootste deel.\n- Een reserve voor de samenwerking met EXA is apart gezet.',
  ),
};

const FIXTURE_CATALOG: CorpusCatalogEntry[] = [
  {
    title:        'VWO Begroting 2026',
    sources:      [BUDGET],
    category:     'Financien',
    type:         'spreadsheet',
    date:         '2026',
    status:       'current',
    confidential: true,
    purpose:      'De begroting die het jaarplan van de VWO financiert, per programma en per kwartaal.',
    card:         cardPathFor(BUDGET),
    markdown:     '# VWO Begroting 2026\n\nDe begroting die het jaarplan van de VWO financiert, per programma en per kwartaal.\n',
  },
  {
    title:        'EXA Samenwerkingsvoorstel',
    sources:      [PARTNERSHIP_PROPOSAL],
    category:     'Strategie',
    type:         'document',
    date:         '',
    status:       'draft',
    confidential: false,
    purpose:      '',
    card:         cardPathFor(PARTNERSHIP_PROPOSAL),
    markdown:     '# EXA Samenwerkingsvoorstel\n\n_This card is a scaffold nobody has written yet._\n',
  },
  {
    title:        'VWO Jaarplan 2026',
    sources:      [ANNUAL_PLAN],
    category:     'Strategie',
    type:         'presentation',
    date:         '2026',
    status:       'current',
    confidential: false,
    purpose:      'Het jaarplan van de Vereniging Wonen en Omgeving (VWO) voor 2026: doelen, mijlpalen en de samenwerking met Example Agency (EXA).',
    card:         cardPathFor(ANNUAL_PLAN),
    markdown:     '# VWO Jaarplan 2026\n\nHet jaarplan van de Vereniging Wonen en Omgeving (VWO) voor 2026.\n\n## Key points\n\n- Alex Example trekt het programma Wonen.\n',
  },
];

/** Spelled from the layout basenames, never a tree literal, which the extraction-layout guard refuses. */
const FIXTURE_EXTRACTION_DIRECTORY = `${FIXTURE_KNOWLEDGE_BASE_DIRECTORY}/${EXTRACTION_DIRECTORY_BASENAME}`;

function extractionFolderOf(documentPath: string): string {
  return `${EXTRACTION_DIRECTORY_BASENAME}/${documentPath}`;
}

const BUDGET_EXTRACTION: ExtractionFacts = {
  metaPath:          `${extractionFolderOf(BUDGET)}/${EXTRACTION_SIDECAR_BASENAME}`,
  detectedLanguage:  'nl',
  languageConfident: true,
  anchorUnit:        'sheet',
  anchorCount:       2,
  renderStatus:      'not-renderable',
  renderDirectory:   null,
  renderedPageCount: 0,
  layoutRiskAnchors: [{
    anchor: 'sheet Programma\'s', flags: ['chart', 'table'], priority: 'high', pictureCoverage: null, templatePictures: 0, hidden: null, renderedPage: null
  }],
  layoutRiskHighAnchors: 1,
  tableCount:            2,
};

const BUDGET_ROW: ChangedDocumentRecord = {
  documentPath:           BUDGET,
  absolutePath:           `${FIXTURE_DOCUMENTS_DIRECTORY}/${BUDGET}`,
  category:               'Financien',
  eventType:              'changed',
  oldPath:                null,
  version:                2,
  manifestVersion:        2,
  changedInWindow:        true,
  hasExtraction:          true,
  extractionPath:         `${extractionFolderOf(BUDGET)}/${EXTRACTION_TEXT_BASENAME}`,
  extractionAbsolutePath: `${FIXTURE_KNOWLEDGE_BASE_DIRECTORY}/${extractionFolderOf(BUDGET)}/${EXTRACTION_TEXT_BASENAME}`,
  fullTextPath:           `${extractionFolderOf(BUDGET)}/${FULL_TEXT_BASENAME}`,
  cardState:              'stale',
  cardPath:               cardPathFor(BUDGET),
  cardAbsolutePath:       `${FIXTURE_KNOWLEDGE_BASE_DIRECTORY}/${cardPathFor(BUDGET)}`,
  cardSourceVersion:      1,
  missingCardReason:      null,
  diffSummary:            '1 anchor differs (sheet Programma\'s), 1 unchanged',
  imageRead:              null,
  extraction:             BUDGET_EXTRACTION,
};

/** One picture awaiting description (placed in two decks: one row) and one awaiting verification. */
const FIXTURE_PICTURE_AWAITING_DESCRIPTION: PictureNeedingWork = {
  key:             'c'.repeat(64),
  label:           'c'.repeat(12),
  kind:            'raster',
  largestCoverage: 0.42,
  documentCount:   2,
  folders:         [ANNUAL_PLAN, PARTNERSHIP_PROPOSAL],
  cropPath:        `${extractionFolderOf(ANNUAL_PLAN)}/pictures/${'c'.repeat(12)}.png`,
};

const FIXTURE_PICTURE_AWAITING_VERIFICATION: PictureNeedingWork = {
  key:             'd'.repeat(64),
  label:           'd'.repeat(12),
  kind:            'vector',
  largestCoverage: 0.18,
  documentCount:   1,
  folders:         [ANNUAL_PLAN],
  cropPath:        null,
};

const FIXTURE_WORKLIST: WorklistDocument = {
  schemaVersion:           4,
  since:                   '2026-09-01T09:00:00.000Z',
  workRoot:                FIXTURE_WORK_ROOT,
  documentsDirectory:      FIXTURE_DOCUMENTS_DIRECTORY,
  knowledgeBaseDirectory:  FIXTURE_KNOWLEDGE_BASE_DIRECTORY,
  extractedDirectory:      FIXTURE_EXTRACTION_DIRECTORY,
  batchWorkflowScriptPath: `${FIXTURE_WORK_ROOT}/.vkb/process-batch.workflow.js`,
  changed:                 [BUDGET_ROW],
  documentsNeedingACard:   [],
  cardsNeedingProse:       [{
    documentPath:           PARTNERSHIP_PROPOSAL,
    absolutePath:           `${FIXTURE_DOCUMENTS_DIRECTORY}/${PARTNERSHIP_PROPOSAL}`,
    category:               'Strategie',
    cardState:              'stub',
    stateDescription:       'card stub — the scaffolded card\'s prose was never written',
    cardPath:               cardPathFor(PARTNERSHIP_PROPOSAL),
    cardAbsolutePath:       `${FIXTURE_KNOWLEDGE_BASE_DIRECTORY}/${cardPathFor(PARTNERSHIP_PROPOSAL)}`,
    cardSourceVersion:      1,
    manifestVersion:        1,
    hasExtraction:          true,
    extractionPath:         `${extractionFolderOf(PARTNERSHIP_PROPOSAL)}/${EXTRACTION_TEXT_BASENAME}`,
    extractionAbsolutePath: `${FIXTURE_KNOWLEDGE_BASE_DIRECTORY}/${extractionFolderOf(PARTNERSHIP_PROPOSAL)}/${EXTRACTION_TEXT_BASENAME}`,
    fullTextPath:           `${extractionFolderOf(PARTNERSHIP_PROPOSAL)}/${FULL_TEXT_BASENAME}`,
  }],
  imagesAwaitingReadDecision: [{
    documentPath:     ORGANISATION_CHART_IMAGE,
    absolutePath:     `${FIXTURE_DOCUMENTS_DIRECTORY}/${ORGANISATION_CHART_IMAGE}`,
    category:         'Organisatie',
    labelRoute:       'inherited',
    labelVia:         'Organisatie',
    labelDescription: 'data, inherited from "Organisatie"',
  }],
  imagesNeedingARead:           [],
  picturesAwaitingDescription:  [FIXTURE_PICTURE_AWAITING_DESCRIPTION],
  picturesAwaitingVerification: [FIXTURE_PICTURE_AWAITING_VERIFICATION],
  allDocuments:                 null,
  possibleMoves:                [],
};

const FIXTURE_LINT_FINDINGS: Finding[] = [
  {
    subject: 'Strategie/EXA Samenwerkingsvoorstel.json', severity: 'error', rule: 'card-is-stub', message: 'This card is a scaffold nobody has written yet.'
  },
  {
    subject: 'Financien/VWO Begroting 2026.json', severity: 'warning', rule: 'card-stale', message: 'Written against v1; the document is at v2.'
  },
];

function fixtureHits(query: string): SearchHit[] {
  return [
    {
      doc:                    ANNUAL_PLAN,
      anchor:                 'slide 4',
      ordinal:                0,
      category:               'strategie',
      language:               'nl',
      snippet:                'De Vereniging Wonen en Omgeving (VWO) start in het tweede kwartaal een samenwerking met Example Agency (EXA).',
      status:                 'current',
      confidential:           false,
      reliability:            0.9,
      rank:                   1,
      matchedQueries:         [query],
      matchedRankers:         ['bm25', 'dense'],
      matchedLanguages:       [],
      matchedKeyPointAnchors: [],
    },
    {
      // Matched on the summary card: the snippet is empty and the card is a draft.
      doc:                    PARTNERSHIP_PROPOSAL,
      anchor:                 'card',
      ordinal:                0,
      category:               'strategie',
      language:               'nl',
      snippet:                '',
      status:                 'draft',
      confidential:           false,
      reliability:            0.6,
      rank:                   2,
      matchedQueries:         [query],
      matchedRankers:         ['bm25'],
      matchedLanguages:       [],
      matchedKeyPointAnchors: ['slide 7', 'slide 12'],
    },
    {
      doc:                    PARTNERSHIP_PROPOSAL,
      anchor:                 '',
      ordinal:                0,
      category:               'strategie',
      language:               'nl',
      snippet:                'Example Agency stelt voor het programma Wonen samen met Alex Example in te richten.',
      status:                 'draft',
      confidential:           false,
      reliability:            0.6,
      rank:                   3,
      matchedQueries:         [query],
      matchedRankers:         ['dense'],
      matchedLanguages:       [],
      matchedKeyPointAnchors: [],
    },
    {
      doc:                    BUDGET,
      anchor:                 'sheet Programma\'s',
      ordinal:                0,
      category:               'financien',
      language:               'nl',
      snippet:                'Programma Wonen | Q1 | Q2 | Q3 | Q4 — reserve samenwerking EXA',
      status:                 'current',
      confidential:           true,
      reliability:            1,
      rank:                   4,
      matchedQueries:         [query],
      matchedRankers:         ['bm25'],
      matchedLanguages:       [],
      matchedKeyPointAnchors: [],
    },
  ];
}

const FIXTURE_ORGCHART_TOOL: OrgchartToolStatus = { state: 'available', version: null, reason: null };

const FIXTURE_ORGCHART_CONTENT_HASH = 'a1b2c3d4e5f6'.padEnd(64, '0');

/**
 * Three people in the org tool's documented shape: every key present, `null` where the dataset has
 * nothing, no `contact`. Each exercises something on the Sources tab's card the others do not.
 */
const FIXTURE_PEOPLE: JsonValue[] = [
  {
    id:       'EXA-0001',
    name:     'Alex Example',
    position: 'Programmamanager Wonen',
    jobTitle: null,
    unit:     {
      code:           'EXA-WON-PRG',
      name:           'Programma\'s',
      ancestry:       [{ code: 'EXA', name: 'Example Agency' }, { code: 'EXA-WON', name: 'Wonen' }],
      level:          2,
      headcount:      9,
      headcountBelow: 9,
      isSynthesized:  false,
    },
    company:       'Example Agency',
    location:      { office: null, city: 'Voorbeeldstad', country: 'Nederland' },
    isExternal:    false,
    manager:       { id: 'EXA-0003', name: 'Sam Example' },
    directReports: 3,
    peopleBelow:   11,
    teams:         [
      {
        id: 'team:woningbouw', name: 'Woningbouw', role: 'Product Owner', roleKind: 'productOwner' 
      },
      {
        id: 'team:vwo-overleg', name: 'VWO-overleg', role: null, roleKind: 'member' 
      },
    ],
    matchedOn: 'name',
  },
  {
    id:       'EXA-0117',
    name:     'Alexandra Example',
    position: 'Beleidsadviseur',
    jobTitle: 'Senior beleidsadviseur Wonen',
    unit:     {
      code:           'EXA-WON-07',
      name:           null,
      ancestry:       [{ code: 'EXA', name: 'Example Agency' }, { code: 'EXA-WON', name: 'Wonen' }],
      level:          2,
      headcount:      4,
      headcountBelow: 4,
      isSynthesized:  false,
    },
    company:       'VWO',
    location:      { office: null, city: null, country: null },
    isExternal:    true,
    manager:       { id: 'EXA-0001', name: 'Alex Example' },
    directReports: 0,
    peopleBelow:   0,
    teams:         [],
    matchedOn:     'name',
  },
  {
    id:       'EXA-0003',
    name:     'Sam Example',
    position: 'Directeur',
    jobTitle: 'Directeur',
    unit:     {
      code: 'EXA', name: 'Example Agency', ancestry: [], level: 0, headcount: 6, headcountBelow: 48, isSynthesized: false,
    },
    company:       'Example Agency',
    location:      { office: 'Verdieping 2', city: 'Voorbeeldstad', country: 'Nederland' },
    isExternal:    false,
    manager:       null,
    directReports: 6,
    peopleBelow:   48,
    teams:         [{
      id: 'team:directie', name: 'Directie', role: 'Voorzitter', roleKind: 'lead' 
    }],
    matchedOn: 'email',
  },
];

/**
 * Matches the card must survive without stating anything false: `matchedOn` values named after
 * inherited object properties, and `manager` values that must leave the manager off the card.
 */
const UNUSUAL_PERSON_FACTS = {
  position: 'Adviseur', jobTitle: null, directReports: 0, peopleBelow: 0, teams: [], isExternal: false,
};
const FIXTURE_UNUSUAL_PEOPLE: JsonValue[] = [
  {
    ...UNUSUAL_PERSON_FACTS, id: 'EXA-0201', name: 'Robin Example', matchedOn: '__proto__'
  },
  {
    ...UNUSUAL_PERSON_FACTS, id: 'EXA-0202', name: 'Kim Example', manager: 'Sam Example', matchedOn: 'constructor'
  },
  {
    ...UNUSUAL_PERSON_FACTS, id: 'EXA-0203', name: 'Jo Example', manager: {}, matchedOn: 'toString'
  },
];

/**
 * The org tool's answer to `person <query>`. "nobody" matches no one, "missing" is the tool's exit-4
 * answer, "unusual" answers the unusual people, and "future" uses an unknown `schemaVersion` (with a
 * `contact` key the generic view must not draw).
 */
function fixturePersonAnswer(query: string): JsonValue {
  const spokenQuery = query.trim().toLowerCase();
  if (spokenQuery === 'missing') {
    return { error: { code: 'NOT_FOUND', message: `No person in exa-organogram.json matches "${query}".`, candidates: [] } };
  }
  const dataset = {
    file: 'exa-organogram.json', contentHash: FIXTURE_ORGCHART_CONTENT_HASH, personCount: 120, edgeCount: 119 
  };
  const question = { name: 'person', args: { query, limit: 10, contact: false } };
  if (spokenQuery === 'future') {
    return {
      schemaVersion: 2,
      dataset,
      question,
      result:        {
        query,
        people: [{
          id:          'EXA-0001',
          displayName: 'Alex Example',
          unitPath:    'Example Agency / Wonen',
          contact:     { email: 'alex.example@example.org', phone: null },
        }],
      },
    };
  }
  if (spokenQuery === 'unusual') {
    return {
      schemaVersion: 1, dataset, question, result: { query, totalMatchCount: FIXTURE_UNUSUAL_PEOPLE.length, matches: FIXTURE_UNUSUAL_PEOPLE },
    };
  }
  const matches = spokenQuery === 'nobody' ? [] : FIXTURE_PEOPLE;
  // Two more than the page holds, so the card list says so.
  const totalMatchCount = matches.length ? matches.length + 2 : 0;
  return {
    schemaVersion: 1, dataset, question, result: { query, totalMatchCount, matches } 
  };
}

/** Every method answers from the constants above; none reads a file. */
export const OPEN_PAGE_FIXTURE_OPERATIONS: OpenOperations = {
  session: () => answerAfterDelay({
    corpusName:      'VWO Example Corpus',
    contentLanguage: 'nl',
    dense:           { state: 'ready' as const, model: 'qwen3-embedding-0.6b' as const, reason: null },
    tools:           {
      soffice: true, pdftoppm: true, llamaServer: true, orgTool: 'available' as const
    },
    tabs: [...OPEN_TAB_NAMES],
  }),

  corpusPayload: () => answerAfterDelay({
    lastSync:                 '2026-09-10T08:30:00.000Z',
    sinceReview:              '2026-09-01T09:00:00.000Z',
    activeDocuments:          FIXTURE_DOCUMENTS.length,
    documentsIgnoredByLabels: 0,
    reliabilityInUse:         true,
    pending:                  [
      {
        ts: '2026-09-10T08:30:00.000Z', type: 'changed' as const, path: BUDGET, version: 2, extraction: true, card: true
      },
      {
        ts: '2026-09-10T08:30:00.000Z', type: 'new' as const, path: ORGANISATION_CHART_IMAGE, version: 1, extraction: false, card: false
      },
    ],
    categories: [{ category: 'Strategie', documentCount: 2 }, { category: 'Financien', documentCount: 1 }],
    catalog:    FIXTURE_CATALOG,
  }),

  search: (request) => {
    const hits = fixtureHits(request.query)
      .filter((hit) => request.category === null || hit.category === request.category.toLowerCase())
      .slice(0, request.top ?? undefined);
    return answerAfterDelay({
      query:              request.query,
      queries:            [request.query, ...request.also],
      documents:          hits,
      documentMatchCount: hits.length,
      expansionsPerQuery: {
        [request.query]: [{
          token: 'vereniging', weight: 0.5, expandedFrom: 'vwo', reason: 'glossary' as const, label: 'Vereniging Wonen en Omgeving'
        }],
      },
      ranking:                'hybrid' as const,
      fallback:               'none' as const,
      denseModel:             'qwen3-embedding-0.6b' as const,
      denseOnlyDocumentCount: hits.filter((hit) => !hit.matchedRankers.includes('bm25')).length,
      // The served search asks in no language, so every phrasing's list is empty.
      languagesPerQuery:      Object.fromEntries([request.query, ...request.also].map((askedQuery) => [askedQuery, []])),
    });
  },

  documentFacts: (documentPath) => {
    requireFixtureDocument(documentPath);
    const card = FIXTURE_CARDS[documentPath];
    return answerAfterDelay({
      schemaVersion: 2 as const,
      documentPath,
      manifest:      {
        path: documentPath, sha256: 'a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f809', size: 482_113, mtime: '2026-09-09T14:12:00.000Z', version: 2
      },
      history: [
        {
          ts: '2026-08-20T10:00:00.000Z', type: 'new' as const, path: documentPath, version: 1 
        },
        {
          ts: '2026-09-10T08:30:00.000Z', type: 'changed' as const, path: documentPath, version: 2 
        },
      ],
      imageRead: documentPath === ORGANISATION_CHART_IMAGE
        ? {
          labelRoute:       'inherited' as const,
          labelVia:         'Organisatie',
          labelDescription: 'data, inherited from "Organisatie"',
          readPermitted:    false,
          readingState:     'none' as const,
          shape:            null,
          legibility:       null,
        }
        : null,
      reliability: { reliability: 0.9, route: 'inherited' as const, viaPath: 'Strategie' },
      card:        card
        ? { path: cardPathFor(documentPath), absolutePath: `${FIXTURE_KNOWLEDGE_BASE_DIRECTORY}/${cardPathFor(documentPath)}`, staleAgainstVersion: null }
        : null,
    });
  },

  openDocument: (documentPath) => {
    requireFixtureDocument(documentPath);
    return answerAfterDelay({ opened: documentPath });
  },

  worklistDocument: () => answerAfterDelay(FIXTURE_WORKLIST),

  checkpointWorklist: () => answerAfterDelay({
    checkpointSet:                false as const,
    cardCount:                    3,
    lintErrors:                   FIXTURE_LINT_FINDINGS.filter((finding) => finding.severity === 'error'),
    unprocessedDocuments:         [{ documentPath: ORGANISATION_CHART_IMAGE, reason: 'no card — awaiting a read decision' }],
    pictureIndexReadable:         true,
    picturesAwaitingDescription:  [FIXTURE_PICTURE_AWAITING_DESCRIPTION],
    picturesAwaitingVerification: [FIXTURE_PICTURE_AWAITING_VERIFICATION],
  }),

  lintReport: (subfolder) => answerAfterDelay({
    cardCount:              subfolder === null ? 3 : 1,
    findings:               FIXTURE_LINT_FINDINGS,
    extractionCoverageGaps: subfolder === null
      ? [{ extension: '.odt', reason: 'OpenDocument text — save it as .docx to index it', documentPaths: ['Archief/VWO Notulen 2025.odt'] }]
      : null,
    exitCode: 1 as const,
  }),

  statusFacts: () => answerAfterDelay({
    figures: {
      corpusName:         'VWO Example Corpus',
      contentLanguage:    'nl',
      sourceMounts:       { folder: ['Strategie', 'Financien'], orgchart: ['organogram'] },
      documents:          { active: FIXTURE_DOCUMENTS.length, total: FIXTURE_DOCUMENTS.length + 1 },
      sourceLabels:       { mode: 'blacklist' as const, ignoredOnDisk: 1 },
      reliability:        { mode: 'opt-out' as const, rated: 2, unrated: 2 },
      lastSync:           '2026-09-10T08:30:00.000Z',
      searchIndex:        { chunkCount: 41, builtAt: '2026-09-10T08:31:12.000Z' },
      changelog:          { total: 9, sinceReview: 2 },
      reviewCheckpoint:   '2026-09-01T09:00:00.000Z',
      cards:              { count: 3, brokenAnchors: 0 },
      cardsAwaitingProse: { withoutCard: 1, stubs: 1, stale: 1 },
    },
    notices: {
      languageSuggestion: null,
      extractionGaps:     [{ extension: '.odt', reason: 'OpenDocument text — save it as .docx to index it', documentPaths: ['Archief/VWO Notulen 2025.odt'] }],
      imageReadings:      {
        awaitingDecision: [ORGANISATION_CHART_IMAGE], awaitingRead: [], stale: [], read: 0
      },
      outdatedExtractions: null,
      denseIndex:          {
        state: 'built' as const, model: 'qwen3-embedding-0.6b' as const, embeddedChunks: 41, totalChunks: 41
      },
    },
    orgcharts: [{
      mount:           'organogram',
      snapshotVersion: 2,
      hashPrefix:      'a1b2c3d4e5f6',
      tool:            FIXTURE_ORGCHART_TOOL,
      queryCommand:    'teams-org query person "<query>" --folder "<kb>/orgcharts/organogram" --file exa-organogram.json --json',
    }],
  }),

  coverageReport: (text, options) => {
    const excerpt = text.replace(/\s+/g, ' ').trim().slice(0, 160);
    const heading = /^#+\s*(.+)$/m.exec(text)?.[1] ?? null;
    return answerAfterDelay({
      schemaVersion:    1 as const,
      ranking:          options.hybrid ? 'hybrid' as const : 'lexical' as const,
      fallback:         'none' as const,
      sectionCount:     1,
      citedDocuments:   text.includes('Jaarplan') ? [ANNUAL_PLAN] : [],
      documentsInScope: FIXTURE_DOCUMENTS.length,
      sections:         [{
        index:      0,
        heading,
        excerpt,
        characters: text.length,
        candidates: fixtureHits('coverage').map((hit) => ({
          doc:              hit.doc,
          anchor:           hit.anchor,
          ordinal:          hit.ordinal,
          category:         hit.category,
          snippet:          hit.snippet,
          status:           hit.status,
          confidential:     hit.confidential,
          reliability:      hit.reliability,
          cited:            hit.doc === ANNUAL_PLAN && text.includes('Jaarplan'),
          rank:             hit.rank,
          matchedRankers:   hit.matchedRankers,
          matchedLanguages: hit.matchedLanguages,
        })),
        pairing:  'section' as const,
        versions: [{
          language: null, heading, excerpt, characters: text.length, startLine: 1
        }],
      }],
      versions: [{ language: null, sectionCount: 1 }],
      ...(options.notNear ? { documentsNotNear: [BUDGET] } : {}),
    });
  },

  glossaryEntries: () => answerAfterDelay({
    entries: [
      {
        abbreviation: 'EXA',
        meaning:      'Example Agency',
        context:      'De partner in het samenwerkingsvoorstel.',
        section:      'Organisaties',
        uncertain:    false,
        disputed:     false,
      },
      {
        abbreviation: 'VWO',
        meaning:      'Vereniging Wonen en Omgeving',
        context:      'De vereniging achter het jaarplan.',
        section:      'Organisaties',
        uncertain:    false,
        disputed:     true,
      },
      {
        abbreviation: 'VWO',
        meaning:      'Voorbeeld Werkgroep Onderzoek',
        context:      'Eén keer genoemd in de notulen.',
        section:      'Conflicten',
        uncertain:    false,
        disputed:     true,
      },
      {
        abbreviation: 'PW',
        meaning:      'Programma Wonen (nog te bevestigen)',
        context:      'Begroting, tabblad Programma\'s.',
        section:      'Nog te verifiëren',
        uncertain:    true,
        disputed:     false,
      },
    ],
    sectionOrder: ['Organisaties', 'Conflicten', 'Nog te verifiëren'],
  }),

  runLabelPipeline: async (reportProgress) => {
    await runFixtureOperation(
      [{ stage: 'Rebuilding the search index', total: null }, { stage: 'Embedding new chunks', total: 12 }, { stage: 'Writing INDEX.md', total: null }],
      reportProgress,
      'Label commit rebuilt the derived artifacts.',
    );
  },

  sourceList: () => answerAfterDelay({
    sources: [
      { mount: 'Strategie', kind: 'folder' as const, reachable: true },
      { mount: 'Financien', kind: 'folder' as const, reachable: false },
      { mount: 'organogram', kind: 'orgchart' as const, reachable: true },
    ],
  }),

  addSource: (request) => {
    const mount = request.mount ?? 'nieuwe-map';
    return answerAfterDelay({
      mount,
      notes: [`Source added at mount "${mount}/" (path stored outside this working directory).`, 'Run a sync to mirror it into the working copy.'],
    });
  },

  removeSource: (mount, purge) => answerAfterDelay({
    mount,
    notes: [
      `Source at "${mount}" removed from the configuration.`,
      purge ? 'Its copy was deleted too; the next sync will mark those documents DELETED.' : 'Its copy and its manifest entries were left untouched.',
    ],
  }),

  describeOrgcharts: () => answerAfterDelay({ tool: FIXTURE_ORGCHART_TOOL, orgcharts: [{ mount: 'organogram', snapshotVersion: 2, hashPrefix: 'a1b2c3d4e5f6' }] }),

  lookupPerson: (_mount, query) => answerAfterDelay(fixturePersonAnswer(query)),

  configView: () => answerAfterDelay({
    keys: [
      { key: 'corpus_name', value: 'VWO Example Corpus', constraint: 'Any text.' },
      { key: 'content_language', value: 'nl', constraint: 'A language vkb has a pack for: en or nl.' },
      { key: 'docs_dir', value: '01 - Sources', constraint: 'A path inside the working directory: relative, no "..".' },
      { key: 'embedding_model', value: 'qwen3-embedding-0.6b', constraint: `none, or one of ${EMBEDDING_MODEL_NAMES.join(', ')}.` },
      { key: 'confidential_markers', value: ['vertrouwelijk', 'intern'], constraint: 'A comma-separated list.' },
      { key: 'render_dpi', value: 150, constraint: 'A whole number.' },
    ],
  }),

  setConfigKey: (key, value) => answerAfterDelay({ key, value, restartRequired: true }),

  embedStatus: () => answerAfterDelay({
    toolFound:       true,
    toolInstallHint: 'brew install llama.cpp',
    configuredModel: 'qwen3-embedding-0.6b',
    models:          [
      {
        id:             'qwen3-embedding-0.6b' as const,
        configured:     true,
        installedBytes: 639_000_000,
        fileName:       'Qwen3-Embedding-0.6B-Q8_0.gguf',
        license:        'Apache-2.0',
        downloadable:   true,
        serverNote:     null,
      },
      {
        id:             'multilingual-e5-large-instruct' as const,
        configured:     false,
        installedBytes: null,
        fileName:       'multilingual-e5-large-instruct-q8_0.gguf',
        license:        'MIT',
        downloadable:   true,
        serverNote:     null,
      },
      {
        id:             'bge-m3' as const,
        configured:     false,
        installedBytes: null,
        fileName:       'bge-m3-q8_0.gguf',
        license:        'MIT',
        downloadable:   false,
        serverNote:     null,
      },
    ],
  }),

  installModel: (model, reportProgress) => runFixtureOperation(
    [{ stage: `Downloading ${model ?? 'qwen3-embedding-0.6b'}`, total: 20 }, { stage: 'Verifying the SHA-256', total: null }],
    reportProgress,
    `Installed ${model ?? 'qwen3-embedding-0.6b'}, sha256 verified.`,
  ),

  // A mirror-only sync is the fixture's failed sync: it copies partway and stops.
  runSync: async (request, reportProgress) => {
    if (request.mode === 'mirror-only') {
      await runFixtureOperation([{ stage: 'Mirroring the sources', total: 4 }], reportProgress, 'Mirrored 4 files, then the source stopped answering.');
      throw new OperationRefusal(503, 'The mirror stopped partway: the fixture\'s source stopped answering. (The harness fails every mirror-only sync on purpose.)');
    }
    return runFixtureOperation(
      [
        { stage: 'Mirroring the sources', total: 4 },
        { stage: 'Classifying changes', total: null },
        { stage: 'Extracting', total: 2 },
        { stage: 'Rebuilding the search index', total: null },
      ],
      reportProgress,
      request.mode === 'dry-run' ? 'Dry run: 1 changed, 1 new, nothing written.' : 'Sync finished: 1 changed, 1 new.',
    );
  },

  rebuildDerivedArtifacts: (reportProgress) => runFixtureOperation(
    [{ stage: 'Rebuilding the search index', total: null }, { stage: 'Embedding new chunks', total: 12 }, { stage: 'Writing INDEX.md', total: null }],
    reportProgress,
    'Search index rebuilt: 41 chunks.',
  ),

  extractAll: (reportProgress) => runFixtureOperation(
    [{ stage: 'Re-extracting', total: FIXTURE_DOCUMENTS.length }, { stage: 'Analysing and rendering', total: FIXTURE_DOCUMENTS.length }],
    reportProgress,
    `Re-extracted ${FIXTURE_DOCUMENTS.length} documents.`,
  ),

  renderDocument: (documentPath, reportProgress) => {
    requireFixtureDocument(documentPath);
    return runFixtureOperation([{ stage: `Rendering ${documentPath}`, total: 6 }], reportProgress, `Rendered 6 pages of ${documentPath}.`);
  },
};

if (import.meta.main) {
  const pinnedPort = process.argv[2];
  if (pinnedPort !== undefined && !/^\d+$/.test(pinnedPort)) throw new Error(`The port has to be a number; got "${pinnedPort}".`);
  const runningServer = await startOpenServer({ operations: OPEN_PAGE_FIXTURE_OPERATIONS, port: Number(pinnedPort ?? 0) });
  console.log(`vkb open harness, serving the fixture operations: ${runningServer.bootstrapUrl}`);
  await runningServer.stopped;
}
