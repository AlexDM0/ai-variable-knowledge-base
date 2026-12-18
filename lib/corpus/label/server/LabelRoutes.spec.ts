/**
 * Runs the routes in a subprocess (`lib/platform/Paths.ts` resolves the working directory at module
 * load) with hand-built `Request`s. The server's guards are pinned in its own spec, not here.
 */
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile
} from 'fs/promises';
import { tmpdir }          from 'os';
import { join }            from 'path';
import type { Subprocess } from 'bun';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';

import { testCard }                                                from '../../../knowledge/card/CardFixtures';
import { commandModulePath, libraryModulePath }                    from '../../../tooling/dev/LibraryModule';
import { effectiveLabelOf, resolveReliability, type SourceLabels } from '../../SourceLabels';

const CORPUS_NAME = 'Label Test Corpus';
const CARD_JSON = `${JSON.stringify(testCard({ sources: ['Alpha/one.docx'], purpose: 'A card with exactly one source.' }), null, 2)}\n`;

/** Every line the probe means as an answer starts with this; anything else is a stage printing. */
const REPLY_MARKER = 'VKB_LABEL_ROUTES_REPLY ';

/** What the fake gate names as the operation already running, when it is told to refuse. */
const RUNNING_OPERATION_NAME = 'sync';

/**
 * The probe injects a reporting-only `runPipeline` (failure driven by environment variables, as a
 * thrown `Error`) and a fake gate that records every call. One branch imports the real
 * `labelCommitRebuild` from `cli/open/OpenOperations.ts`. It can also run `migrateLabelsForRenames`,
 * which is a sync's whole effect on the labels file.
 */
const PROBE_SOURCE = [
  `import { compareNamesForDisplay, createLabelRoutes } from ${JSON.stringify(libraryModulePath('corpus/label/server/LabelRoutes.ts'))};`,
  `import { migrateLabelsForRenames } from ${JSON.stringify(libraryModulePath('corpus/SourceLabels.ts'))};`,
  `const productionPipelineModulePath = ${JSON.stringify(commandModulePath('open/OpenOperations.ts'))};`,
  `const replyMarker = ${JSON.stringify(REPLY_MARKER)};`,
  `const runningOperationName = ${JSON.stringify(RUNNING_OPERATION_NAME)};`,
  '',
  'const pipelineFailureMessage = process.env["VKB_LABEL_TEST_PIPELINE_FAILURE"] ?? "";',
  'const pipelineStage = process.env["VKB_LABEL_TEST_PIPELINE_STAGE"] ?? "";',
  'const lateReportMilliseconds = Number(process.env["VKB_LABEL_TEST_LATE_REPORT_MS"] ?? "0");',
  'const gateRefuses = process.env["VKB_LABEL_TEST_GATE_REFUSES"] === "1";',
  'const useProductionPipeline = process.env["VKB_LABEL_TEST_PRODUCTION_PIPELINE"] === "1";',
  '',
  'const gateEvents = [];',
  'const commitGate = {',
  '  begin() {',
  '    gateEvents.push({ event: "begin" });',
  '    if (gateRefuses) return { granted: false, runningOperationName };',
  '    return {',
  '      granted: true,',
  '      reportProgress(report) { gateEvents.push({ event: "report", report }); },',
  // Not a gate event: the gate sequences below are asserted exactly.
  '      writeToTerminal(...values) { console.error(...values); },',
  '      finish(outcome) { gateEvents.push({ event: "finish", outcome }); },',
  '    };',
  '  },',
  '};',
  'const runPipeline = useProductionPipeline',
  '  ? (await import(productionPipelineModulePath)).labelCommitRebuild',
  '  : async (reportProgress) => {',
  '    if (pipelineStage) reportProgress({ stage: pipelineStage, completed: 3, total: 7 });',
  // A report made after the commit was answered, which the reporter must drop.
  '    if (lateReportMilliseconds > 0) {',
  '      setTimeout(() => reportProgress({ stage: "A step reported after the commit had answered", completed: null, total: null }), lateReportMilliseconds);',
  '    }',
  '    if (pipelineFailureMessage) throw new Error(pipelineFailureMessage);',
  '  };',
  'const routes = createLabelRoutes({ runPipeline, commitGate });',
  '',
  'const reply = (answer) => process.stdout.write(replyMarker + JSON.stringify(answer) + "\\n");',
  'reply({ ready: true });',
  'for await (const line of console) {',
  '  const call = JSON.parse(line);',
  '  if (call.command === "gateEvents") { reply({ gateEvents }); continue; }',
  '  if (call.command === "sortNamesForDisplay") { reply({ sortedNames: [...call.names].sort(compareNamesForDisplay) }); continue; }',
  '  if (call.command === "migrateLabelsForRenames") {',
  '    reply({ migrations: (await migrateLabelsForRenames(call.renames)).migrations });',
  '    continue;',
  '  }',
  '  const init = call.route === "state"',
  '    ? { method: "GET" }',
  '    : { method: "POST", headers: { "Content-Type": "application/json" }, body: call.rawBody ?? JSON.stringify(call.body) };',
  '  try {',
  '    const response = await routes[call.route](new Request(`http://label-routes.invalid/api/labels/${call.route}`, init));',
  '    reply({',
  '      status:       response.status,',
  '      contentType:  response.headers.get("content-type"),',
  '      cacheControl: response.headers.get("cache-control"),',
  '      bodyText:     await response.text(),',
  '    });',
  '  } catch (error) {',
  // Every handler promises a `Response` and never a throw; this is how a broken promise is seen.
  '    reply({ threw: String(error) });',
  '  }',
  '}',
  '',
].join('\n');

interface ProbeBehaviour {
  pipelineFailureMessage?: string;
  /** A step the stub pipeline reports, counted 3 of 7 — what the ticket is handed on the page's behalf. */
  pipelineStage?:          string;
  /** Milliseconds after its own call at which the stub pipeline reports once more, too late. */
  lateReportMilliseconds?: number;
  /** The gate answers every `begin` with a refusal naming `RUNNING_OPERATION_NAME`. */
  gateRefuses?:            boolean;
  /** Pass `labelCommitRebuild` from `cli/open/OpenOperations.ts`, so a commit runs the real rebuild. */
  useProductionPipeline?:  boolean;
}

interface RunningProbe {
  corpusDirectory: string;
  probeProcess:    Subprocess<'pipe', 'pipe', 'inherit'>;
  /** The next line the probe prints, or null once it has exited. */
  nextLine:        () => Promise<string | null>;
  /** What the probe printed that was not an answer — a stage's output — kept for a failure message. */
  printedLines:    string[];
}

/** One route's answer, as the probe reports it. */
interface RouteAnswer {
  status:       number;
  contentType:  string | null;
  cacheControl: string | null;
  body:         unknown;
}

/** One call the fake gate recorded, in the order it was made. */
type GateEvent =
  | { event: 'begin' }
  | { event: 'report'; report: { stage: string; completed: number | null; total: number | null } }
  | { event: 'finish'; outcome: { ok: true; summary: string } | { ok: false; error: string } };

const temporaryDirectories: string[] = [];
const runningProbes: RunningProbe[] = [];

afterAll(async () => {
  for (const probe of runningProbes) probe.probeProcess.kill();
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

/** Exactly what the fixture's `.vkb/labels.json` holds, for the "untouched" assertions. */
const FIXTURE_LABELS: Record<string, 'data' | 'ignored'> = {
  Beta:                     'ignored',
  'Images/unread-map.png':  'data',
  'Images/read-chart.png':  'data',
  'Images/stale-photo.jpg': 'data',
};

/**
 * One of each reliability route: `Alpha` rated, `Alpha/two.docx` inheriting, `Alpha/one.docx`
 * overriding, `root.docx` unrated. `Beta/three.docx` is rated 0 and ignored, the two awkward cases.
 */
const FIXTURE_RELIABILITY: Record<string, number> = {
  Alpha:             0.4,
  'Alpha/one.docx':  1,
  'Beta/three.docx': 0,
};

/** The whole labels file the fixture starts from — all four keys — as a refused request must leave it. */
const FIXTURE_LABELS_FILE: SourceLabels = {
  mode: 'blacklist', labels: FIXTURE_LABELS, reliabilityMode: 'opt-out', reliability: FIXTURE_RELIABILITY
};

/** A staged payload with both axes present, which is what the preview and the commit require. */
interface StagedStatePayload {
  mode:            string;
  labels:          Record<string, string>;
  reliabilityMode: string;
  reliability:     Record<string, number>;
}

/** One staged state with the four required keys, anything unspecified at the untouched default. */
function stagedState(partialState: Partial<StagedStatePayload>): StagedStatePayload {
  return {
    mode: 'blacklist', labels: {}, reliabilityMode: 'opt-out', reliability: {}, ...partialState
  };
}

/**
 * A scratch corpus holding one of everything the tree walk has to decide about: a labeled folder, an
 * inheriting document inside it, a document with a card and a document without one, a file in the
 * corpus root, and the four kinds of entry py/sync.py refuses to see.
 */
async function createTemporaryCorpus(): Promise<string> {
  const corpusDirectory = await mkdtemp(join(tmpdir(), 'vkb-label-routes-'));
  temporaryDirectories.push(corpusDirectory);
  const sourcesDirectory = join(corpusDirectory, '01 - Sources');
  const knowledgeBaseDirectory = join(corpusDirectory, '02 - Knowledgebase');

  await mkdir(join(corpusDirectory, '.vkb'), { recursive: true });
  await writeFile(join(corpusDirectory, '.vkb', 'config.json'), JSON.stringify({ corpus_name: CORPUS_NAME, content_language: 'en' }));
  // All four keys, so the file is byte-comparable with one a commit leaves behind.
  await writeFile(join(corpusDirectory, '.vkb', 'labels.json'), JSON.stringify(FIXTURE_LABELS_FILE, null, 2));

  for (const directoryName of ['Alpha', 'Beta', '.hidden']) await mkdir(join(sourcesDirectory, directoryName), { recursive: true });
  await writeFile(join(sourcesDirectory, 'Alpha', 'one.docx'), 'one');
  await writeFile(join(sourcesDirectory, 'Alpha', 'two.docx'), 'two');
  await writeFile(join(sourcesDirectory, 'Beta', 'three.docx'), 'three');
  await writeFile(join(sourcesDirectory, 'root.docx'), 'root');
  // None of these may reach the tree: a dotfile, a lock file, `.DS_Store`, and a file in a hidden directory.
  await writeFile(join(sourcesDirectory, '.DS_Store'), '');
  await writeFile(join(sourcesDirectory, '~$lock.docx'), '');
  await writeFile(join(sourcesDirectory, '.notes.docx'), '');
  await writeFile(join(sourcesDirectory, '.hidden', 'secret.docx'), 'secret');

  await mkdir(join(knowledgeBaseDirectory, 'summaries', 'Alpha'), { recursive: true });
  await mkdir(join(knowledgeBaseDirectory, '_extracted', 'Alpha', 'one.docx'), { recursive: true });
  await writeFile(join(knowledgeBaseDirectory, 'summaries', 'Alpha', 'one.json'), CARD_JSON);
  await writeFile(join(knowledgeBaseDirectory, '_extracted', 'Alpha', 'one.docx', 'text.txt'), 'extracted text of one');
  const manifestRecords: Record<string, unknown> = {};
  for (const documentPath of ['Alpha/one.docx', 'Alpha/two.docx', 'Beta/three.docx', 'root.docx']) {
    manifestRecords[documentPath] = {
      path: documentPath, sha256: '0'.repeat(64), size: 3, mtime: '2026-01-01T00:00:00Z', version: 1
    };
  }
  await writeFile(join(knowledgeBaseDirectory, 'manifest.json'), JSON.stringify({ files: manifestRecords, last_sync: '2026-01-01T00:00:00Z' }));

  await addImagesTo(sourcesDirectory, knowledgeBaseDirectory);
  return corpusDirectory;
}

/**
 * One image per reading state. Not in the manifest, which proves the tree is walked from the filesystem.
 */
async function addImagesTo(sourcesDirectory: string, knowledgeBaseDirectory: string): Promise<void> {
  await mkdir(join(sourcesDirectory, 'Images'), { recursive: true });
  await mkdir(join(knowledgeBaseDirectory, '_extracted', 'Images', 'read-chart.png'), { recursive: true });
  await mkdir(join(knowledgeBaseDirectory, '_extracted', 'Images', 'stale-photo.jpg'), { recursive: true });

  const imageBodies: Record<string, string> = {
    'Images/undecided-diagram.png': 'undecided diagram bytes',
    'Images/unread-map.png':        'unread map bytes',
    'Images/read-chart.png':        'read chart bytes',
    'Images/stale-photo.jpg':       'stale photo bytes',
    'Beta/ignored-shot.png':        'ignored shot bytes',
  };
  for (const [relativePath, body] of Object.entries(imageBodies)) await writeFile(join(sourcesDirectory, relativePath), body);

  const readingSidecarFor = (sourceSha256: string) => ({
    schemaVersion:    1,
    extractorVersion: null,
    extension:        '.png',
    provenance:       'authored-reading',
    units:            [{
      anchor: null, textCharacters: 0, charts: 0, pictures: 1, diagrams: 0, tables: 0, flags: []
    }],
    reading: {
      shape: 'chart', legibility: 'full', method: 'read by an agent', sourceSha256, readAt: '2026-01-01T00:00:00Z', pixels: null
    },
  });

  // Hashed from the bytes just written, so the fixture cannot drift from itself.
  const readChartHasher = new Bun.CryptoHasher('sha256');
  readChartHasher.update(imageBodies['Images/read-chart.png']!);
  await writeFile(
    join(knowledgeBaseDirectory, '_extracted', 'Images', 'read-chart.png', 'meta.json'),
    JSON.stringify(readingSidecarFor(readChartHasher.digest('hex'))),
  );
  // And one written against bytes that are not there any more.
  await writeFile(
    join(knowledgeBaseDirectory, '_extracted', 'Images', 'stale-photo.jpg', 'meta.json'),
    JSON.stringify(readingSidecarFor('f'.repeat(64))),
  );
}

/** A reader of one stream, line by line, that keeps whatever arrived past the line it returned. */
function lineReaderOf(stream: ReadableStream<Uint8Array>): () => Promise<string | null> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  return async () => {
    for (;;) {
      const newlineIndex = buffered.indexOf('\n');
      if (newlineIndex >= 0) {
        const line = buffered.slice(0, newlineIndex);
        buffered = buffered.slice(newlineIndex + 1);
        return line;
      }
      const { value, done } = await reader.read();
      if (done) return null;
      buffered += decoder.decode(value, { stream: true });
    }
  };
}

/** The probe's next answer, skipping — and keeping — anything a stage printed on the way. */
async function nextReply(probe: RunningProbe): Promise<Record<string, unknown>> {
  for (;;) {
    const line = await probe.nextLine();
    if (line === null) throw new Error(`The label routes probe exited before answering. It printed: ${probe.printedLines.join('\n')}`);
    if (line.startsWith(REPLY_MARKER)) return JSON.parse(line.slice(REPLY_MARKER.length)) as Record<string, unknown>;
    probe.printedLines.push(line);
  }
}

function sendToProbe(probe: RunningProbe, call: Record<string, unknown>): void {
  probe.probeProcess.stdin.write(`${JSON.stringify(call)}\n`);
  void probe.probeProcess.stdin.flush();
}

async function startProbe(behaviour: ProbeBehaviour = {}): Promise<RunningProbe> {
  const corpusDirectory = await createTemporaryCorpus();
  const probePath = join(corpusDirectory, 'label-routes-probe.ts');
  await writeFile(probePath, PROBE_SOURCE);
  const probeProcess = Bun.spawn(['bun', 'run', probePath], {
    env: {
      ...process.env,
      VKB_WORK_ROOT:                      corpusDirectory,
      VKB_LABEL_TEST_PIPELINE_FAILURE:    behaviour.pipelineFailureMessage ?? '',
      VKB_LABEL_TEST_PIPELINE_STAGE:      behaviour.pipelineStage ?? '',
      VKB_LABEL_TEST_LATE_REPORT_MS:      String(behaviour.lateReportMilliseconds ?? 0),
      VKB_LABEL_TEST_GATE_REFUSES:        behaviour.gateRefuses ? '1' : '',
      VKB_LABEL_TEST_PRODUCTION_PIPELINE: behaviour.useProductionPipeline ? '1' : '',
    },
    stdin:  'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  }) as Subprocess<'pipe', 'pipe', 'inherit'>;

  const probe: RunningProbe = {
    corpusDirectory, probeProcess, nextLine: lineReaderOf(probeProcess.stdout), printedLines: []
  };
  runningProbes.push(probe);
  expect(await nextReply(probe)).toEqual({ ready: true });
  return probe;
}

/**
 * Call one route the way the unified server would after its guards had passed: a `GET` for the
 * state, a `POST` with a JSON body for the other two. `rawBody` sends bytes that are not JSON at all.
 */
async function callRoute(
  probe: RunningProbe,
  route: 'state' | 'preview' | 'commit',
  requestBody?: unknown,
  options: { rawBody?: string } = {},
): Promise<RouteAnswer> {
  sendToProbe(probe, { route, body: requestBody, ...(options.rawBody === undefined ? {} : { rawBody: options.rawBody }) });
  const reply = await nextReply(probe);
  expect(reply['threw']).toBeUndefined();
  return {
    status:       reply['status'] as number,
    contentType:  reply['contentType'] as string | null,
    cacheControl: reply['cacheControl'] as string | null,
    body:         JSON.parse(reply['bodyText'] as string) as unknown,
  };
}

/** Every call the fake gate has recorded since the probe started, in order. */
async function gateEventsOf(probe: RunningProbe): Promise<GateEvent[]> {
  sendToProbe(probe, { command: 'gateEvents' });
  return (await nextReply(probe))['gateEvents'] as GateEvent[];
}

/** The labels version the state route answers with now — what a tab holds once it has read the labels. */
async function currentLabelsVersionOf(probe: RunningProbe): Promise<string> {
  return (await stateOf(probe)).labelsVersion;
}

/** Preview and return the minted fingerprint, against the given labels version or the one on disk now. */
async function previewFingerprintFor(probe: RunningProbe, previewedState: StagedStatePayload, labelsVersion?: string): Promise<string> {
  const answer = await callRoute(probe, 'preview', { ...previewedState, labelsVersion: labelsVersion ?? await currentLabelsVersionOf(probe) });
  if (answer.status !== 200) throw new Error(`Previewing ${JSON.stringify(previewedState)} answered ${answer.status}.`);
  return (answer.body as { stateFingerprint: string }).stateFingerprint;
}

/** Commit a staged state the way the page does: read the labels version, preview against it, then quote that preview. */
async function commitAfterPreviewing(probe: RunningProbe, committedState: StagedStatePayload): Promise<RouteAnswer> {
  const labelsVersion = await currentLabelsVersionOf(probe);
  return callRoute(probe, 'commit', { ...committedState, labelsVersion, previewFingerprint: await previewFingerprintFor(probe, committedState, labelsVersion) });
}

/** `names` sorted by the comparator the tree walk uses, in the order given — which a walk cannot choose. */
async function sortedForDisplayIn(probe: RunningProbe, names: string[]): Promise<string[]> {
  sendToProbe(probe, { command: 'sortNamesForDisplay', names });
  return (await nextReply(probe))['sortedNames'] as string[];
}

/** What a sync does to the labels file when it follows renames — see the probe's docblock. */
async function migrateLabelsForRenamesIn(probe: RunningProbe, renames: { oldPath: string; newPath: string }[]): Promise<Record<string, unknown>[]> {
  sendToProbe(probe, { command: 'migrateLabelsForRenames', renames });
  return (await nextReply(probe))['migrations'] as Record<string, unknown>[];
}

async function labelsFileOf(probe: RunningProbe): Promise<SourceLabels> {
  return (await Bun.file(join(probe.corpusDirectory, '.vkb', 'labels.json')).json()) as SourceLabels;
}

function cardPathOf(probe: RunningProbe): string {
  return join(probe.corpusDirectory, '02 - Knowledgebase', 'summaries', 'Alpha', 'one.json');
}

/** Every file under `directory`, as "relative path → size + mtime", for before/after comparison. */
async function snapshotDirectory(directory: string, relativeDirectory = ''): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {};
  let entries;
  try {
    entries = await readdir(join(directory, relativeDirectory), { withFileTypes: true });
  } catch {
    return snapshot;
  }
  for (const entry of entries) {
    const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(snapshot, await snapshotDirectory(directory, relativePath));
    else if (entry.isFile()) {
      const entryStat = await stat(join(directory, relativePath));
      snapshot[relativePath] = `${entryStat.size}@${entryStat.mtimeMs}`;
    }
  }
  return snapshot;
}

interface LabelTreeNodeShape {
  name:                     string;
  relativePath:             string;
  isDirectory:              boolean;
  children:                 LabelTreeNodeShape[];
  explicitLabel:            string | null;
  effectiveLabel:           'data' | 'ignored';
  inheritedFrom:            string | null;
  inManifest:               boolean;
  hasCard:                  boolean;
  isImage:                  boolean;
  readingState:             'none' | 'current' | 'stale' | null;
  explicitReliability:      number | null;
  effectiveReliability:     number;
  reliabilityInheritedFrom: string | null;
}

/** The state route's body, as much of it as the tests read. */
interface LabelStateShape {
  mode:            string;
  labels:          Record<string, 'data' | 'ignored'>;
  reliabilityMode: string;
  reliability:     Record<string, number>;
  labelsVersion:   string;
  tree:            LabelTreeNodeShape[];
  corpusName:      string;
}

interface LabelEnforcementSummaryShape {
  removedCards:       string[];
  removedExtractions: string[];
  mixedCards:         { card: string; ignoredSources: string[]; allowedSources: string[] }[];
  ignoredCount:       number;
  allowedCount:       number;
}

async function stateOf(probe: RunningProbe): Promise<LabelStateShape> {
  const answer = await callRoute(probe, 'state');
  expect(answer.status).toBe(200);
  return answer.body as LabelStateShape;
}

/** The state as a `SourceLabels`, so a tree field can be compared with the resolver the pipeline uses. */
function sourceLabelsOf(state: LabelStateShape): SourceLabels {
  return {
    mode: state.mode, labels: state.labels, reliabilityMode: state.reliabilityMode, reliability: state.reliability
  } as SourceLabels;
}

function flattenTreeNodes(nodes: LabelTreeNodeShape[]): LabelTreeNodeShape[] {
  return nodes.flatMap((node) => [node, ...flattenTreeNodes(node.children)]);
}

describe('the label routes', () => {
  let probe: RunningProbe;
  beforeAll(async () => {
    probe = await startProbe();
  });

  test('the state walks the filesystem, skipping exactly what sync.py skips', async () => {
    const state = await stateOf(probe);
    expect(state.corpusName).toBe(CORPUS_NAME);
    expect(state.mode).toBe('blacklist');
    // Directories first, then files, each group in order.
    expect(state.tree.map((node) => node.name)).toEqual(['Alpha', 'Beta', 'Images', 'root.docx']);

    const everyPath = flattenTreeNodes(state.tree).map((node) => node.relativePath);
    for (const skippedPath of ['.DS_Store', '~$lock.docx', '.notes.docx', '.hidden', '.hidden/secret.docx']) {
      expect(everyPath).not.toContain(skippedPath);
    }
    expect(everyPath).toContain('Beta/three.docx');
  });

  /**
   * Numbers as numbers and capitals and accents by collation. `document-024` and `document-24` tie
   * under the numeric collation, so the comparator is also asked about the tie directly. Known limit:
   * Bun defaults to `en-US` regardless of locale variables, so the named locale cannot be seen to matter.
   */
  test('the tree is ordered for a person: numbers as numbers, capitals and accents by collation, ties by code point', async () => {
    const orderProbe = await startProbe();
    const numberedDirectory = join(orderProbe.corpusDirectory, '01 - Sources', 'Numbered');
    await mkdir(numberedDirectory);
    for (const fileName of ['document-120.docx', 'document-24.docx', 'zebra.docx', 'document-3.docx', 'Document-5.docx', 'document-024.docx', 'éclair.docx']) {
      await writeFile(join(numberedDirectory, fileName), fileName);
    }
    const numberedFolder = (await stateOf(orderProbe)).tree.find((node) => node.name === 'Numbered');
    expect(numberedFolder?.children.map((node) => node.name)).toEqual([
      'document-3.docx', 'Document-5.docx', 'document-024.docx', 'document-24.docx', 'document-120.docx', 'éclair.docx', 'zebra.docx',
    ]);
    for (const inputOrder of [['document-24.docx', 'document-024.docx'], ['document-024.docx', 'document-24.docx']]) {
      expect(await sortedForDisplayIn(orderProbe, inputOrder)).toEqual(['document-024.docx', 'document-24.docx']);
    }
  });

  test('every answer, a refusal included, is JSON that no cache keeps', async () => {
    const answered = await callRoute(probe, 'state');
    const refused = await callRoute(probe, 'commit', { mode: 'allowlist' });
    expect(refused.status).toBe(400);
    for (const answer of [answered, refused]) {
      expect(answer.contentType).toContain('application/json');
      expect(answer.cacheControl).toBe('no-store');
    }
  });

  test('the state annotates inheritance, manifest membership and cards', async () => {
    const state = await stateOf(probe);
    const nodesByPath = new Map(flattenTreeNodes(state.tree).map((node) => [node.relativePath, node]));

    const betaFolder = nodesByPath.get('Beta')!;
    expect(betaFolder.explicitLabel).toBe('ignored');
    expect(betaFolder.effectiveLabel).toBe('ignored');
    expect(betaFolder.inheritedFrom).toBeNull();

    // The cascade: the folder's label decides the file, and the file says which ancestor decided it.
    const inheritingDocument = nodesByPath.get('Beta/three.docx')!;
    expect(inheritingDocument.explicitLabel).toBeNull();
    expect(inheritingDocument.effectiveLabel).toBe('ignored');
    expect(inheritingDocument.inheritedFrom).toBe('Beta');

    // The mode default is reported as an inheritance from nothing, not from the corpus root.
    const rootDocument = nodesByPath.get('root.docx')!;
    expect(rootDocument.effectiveLabel).toBe('data');
    expect(rootDocument.inheritedFrom).toBeNull();

    expect(nodesByPath.get('Alpha/one.docx')!.inManifest).toBe(true);
    expect(nodesByPath.get('Alpha/one.docx')!.hasCard).toBe(true);
    expect(nodesByPath.get('Alpha/two.docx')!.hasCard).toBe(false);
  });

  /** `isImage` and `readingState` tell the page which images still wait on a person's exact `data` label. */
  test('the state marks images and reports whether their reading still matches the file', async () => {
    const state = await stateOf(probe);
    const nodesByPath = new Map(flattenTreeNodes(state.tree).map((node) => [node.relativePath, node]));

    expect(nodesByPath.get('Images/undecided-diagram.png')!.isImage).toBe(true);
    expect(nodesByPath.get('Images/stale-photo.jpg')!.isImage).toBe(true);
    expect(nodesByPath.get('Alpha/one.docx')!.isImage).toBe(false);
    expect(nodesByPath.get('Images')!.isImage).toBe(false);
    expect(nodesByPath.get('Alpha/one.docx')!.readingState).toBeNull();

    // Allowed by the blacklist default with no entry of its own, so nothing may read it.
    const undecidedImage = nodesByPath.get('Images/undecided-diagram.png')!;
    expect(undecidedImage.effectiveLabel).toBe('data');
    expect(undecidedImage.explicitLabel).toBeNull();
    expect(undecidedImage.readingState).toBe('none');

    // Decided, and then the three ways a decided image can stand.
    expect(nodesByPath.get('Images/unread-map.png')!.explicitLabel).toBe('data');
    expect(nodesByPath.get('Images/unread-map.png')!.readingState).toBe('none');
    expect(nodesByPath.get('Images/read-chart.png')!.readingState).toBe('current');
    expect(nodesByPath.get('Images/stale-photo.jpg')!.readingState).toBe('stale');

    expect(nodesByPath.get('Beta/ignored-shot.png')!.effectiveLabel).toBe('ignored');
    expect(nodesByPath.get('Beta/ignored-shot.png')!.isImage).toBe(true);
  });

  /** The walk's top-down resolution must agree with `effectiveLabelOf` for every document. */
  test('the tree\'s effective labels agree with lib/corpus/SourceLabels.ts', async () => {
    const state = await stateOf(probe);
    const sourceLabels = sourceLabelsOf(state);
    for (const node of flattenTreeNodes(state.tree)) {
      expect([node.relativePath, node.effectiveLabel]).toEqual([node.relativePath, effectiveLabelOf(sourceLabels, node.relativePath)]);
    }
  });

  /** The same agreement for ratings, `viaPath` included, for every node. */
  test('the tree\'s ratings and their routes agree with resolveReliability', async () => {
    const state = await stateOf(probe);
    expect(state.reliabilityMode).toBe('opt-out');
    expect(state.reliability).toEqual(FIXTURE_RELIABILITY);
    const sourceLabels = sourceLabelsOf(state);
    for (const node of flattenTreeNodes(state.tree)) {
      const resolved = resolveReliability(sourceLabels, node.relativePath);
      expect([node.relativePath, node.effectiveReliability, node.reliabilityInheritedFrom]).toEqual([
        node.relativePath,
        resolved.reliability,
        resolved.viaPath,
      ]);
      expect([node.relativePath, node.explicitReliability]).toEqual([
        node.relativePath,
        resolved.route === 'exact' ? resolved.reliability : null,
      ]);
    }
  });

  /**
   * The three routes named on their nodes. `Beta/three.docx` is rated 0 (a truthiness test would drop
   * it) and ignored, and its rating is still reported.
   */
  test('the state reports each rating\'s route, with 0 kept and an ignored document still rated', async () => {
    const state = await stateOf(probe);
    const nodesByPath = new Map(flattenTreeNodes(state.tree).map((node) => [node.relativePath, node]));

    // Exact, on a folder and on a document inside it that overrides the folder.
    expect(nodesByPath.get('Alpha')!.explicitReliability).toBe(0.4);
    expect(nodesByPath.get('Alpha')!.effectiveReliability).toBe(0.4);
    expect(nodesByPath.get('Alpha')!.reliabilityInheritedFrom).toBeNull();
    expect(nodesByPath.get('Alpha/one.docx')!.explicitReliability).toBe(1);
    expect(nodesByPath.get('Alpha/one.docx')!.reliabilityInheritedFrom).toBeNull();

    // Inherited: the folder decides, and the document says which folder.
    expect(nodesByPath.get('Alpha/two.docx')!.explicitReliability).toBeNull();
    expect(nodesByPath.get('Alpha/two.docx')!.effectiveReliability).toBe(0.4);
    expect(nodesByPath.get('Alpha/two.docx')!.reliabilityInheritedFrom).toBe('Alpha');

    // The mode default, 1 under opt-out, reported as inherited from nothing.
    expect(nodesByPath.get('root.docx')!.explicitReliability).toBeNull();
    expect(nodesByPath.get('root.docx')!.effectiveReliability).toBe(1);
    expect(nodesByPath.get('root.docx')!.reliabilityInheritedFrom).toBeNull();

    const ignoredButRated = nodesByPath.get('Beta/three.docx')!;
    expect(ignoredButRated.effectiveLabel).toBe('ignored');
    expect(ignoredButRated.explicitReliability).toBe(0);
    expect(ignoredButRated.effectiveReliability).toBe(0);
    expect(ignoredButRated.reliabilityInheritedFrom).toBeNull();
  });

  test('the preview reports the damage and writes nothing at all', async () => {
    const knowledgeBaseDirectory = join(probe.corpusDirectory, '02 - Knowledgebase');
    const beforeSnapshot = await snapshotDirectory(knowledgeBaseDirectory);
    const labelsBefore = await Bun.file(join(probe.corpusDirectory, '.vkb', 'labels.json')).text();

    const labelsVersion = await currentLabelsVersionOf(probe);
    const answer = await callRoute(probe, 'preview', { ...stagedState({ labels: { Alpha: 'ignored' } }), labelsVersion });
    expect(answer.status).toBe(200);
    const preview = answer.body as {
      removedCards:           string[];
      removedExtractions:     string[];
      restoredDocuments:      string[];
      ignoredCount:           number;
      allowedCount:           number;
      previewedState:         SourceLabels;
      previewedLabelsVersion: string;
      stateFingerprint:       string;
    };
    expect(preview.previewedLabelsVersion).toBe(labelsVersion);
    // The page decides freshness from this echo, not from which request was in flight.
    expect(preview.previewedState).toEqual({
      mode: 'blacklist', labels: { Alpha: 'ignored' }, reliabilityMode: 'opt-out', reliability: {}
    });
    expect(preview.stateFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(preview.removedCards).toContain('summaries/Alpha/one.json');
    expect(preview.removedExtractions).toContain('Alpha/one.docx');
    // Beta is ignored on disk but allowed by this staged state, so committing would re-import it.
    expect(preview.restoredDocuments).toContain('Beta/three.docx');
    // The sweep walks the filesystem, so pictures sync has never seen still count.
    expect(preview.ignoredCount).toBe(2);
    expect(preview.allowedCount).toBe(7);

    expect(await snapshotDirectory(knowledgeBaseDirectory)).toEqual(beforeSnapshot);
    expect(await Bun.file(join(probe.corpusDirectory, '.vkb', 'labels.json')).text()).toBe(labelsBefore);
  });

  /** Two staged states must differ by reply alone; two spellings of one state must not. */
  test('the preview identifies the state each answer is about', async () => {
    const labelsVersion = await currentLabelsVersionOf(probe);
    const firstState = { ...stagedState({ labels: { Alpha: 'ignored' } }), labelsVersion };
    const secondState = { ...stagedState({ labels: { Beta: 'ignored', 'Alpha/two.docx': 'ignored' } }), labelsVersion };

    const firstPreview = (await callRoute(probe, 'preview', firstState)).body as { previewedState: SourceLabels; stateFingerprint: string };
    const secondPreview = (await callRoute(probe, 'preview', secondState)).body as { previewedState: SourceLabels; stateFingerprint: string };
    expect(firstPreview.previewedState).not.toEqual(secondPreview.previewedState);
    expect(firstPreview.stateFingerprint).not.toBe(secondPreview.stateFingerprint);

    // Same decision, different key order and a mode restated: one state, therefore one fingerprint.
    const reorderedPreview = (await callRoute(probe, 'preview', { ...stagedState({ labels: { 'Alpha/two.docx': 'ignored', Beta: 'ignored' } }), labelsVersion }))
      .body as { stateFingerprint: string };
    expect(reorderedPreview.stateFingerprint).toBe(secondPreview.stateFingerprint);
  });

  /** Refused before the gate is asked: an unpreviewed commit must not hold the corpus-wide slot. */
  test('the commit refuses to act on a state no preview reported on, without asking the gate', async () => {
    const destructiveState = stagedState({ labels: { Alpha: 'ignored' } });
    const gateEventsBefore = await gateEventsOf(probe);

    const labelsVersion = await currentLabelsVersionOf(probe);

    const withoutFingerprint = await callRoute(probe, 'commit', { ...destructiveState, labelsVersion });
    expect(withoutFingerprint.status).toBe(428);

    const withNonsenseFingerprint = await callRoute(probe, 'commit', { ...destructiveState, labelsVersion, previewFingerprint: '0'.repeat(64) });
    expect(withNonsenseFingerprint.status).toBe(412);
    // The other 412 — a foreign preview, answered by previewing again — and not the labels having moved.
    expect(withNonsenseFingerprint.body).not.toHaveProperty('labelsChangedOnDisk');

    const fingerprintOfAnotherState = await previewFingerprintFor(probe, stagedState({ labels: { Beta: 'ignored' } }), labelsVersion);
    const withForeignFingerprint = await callRoute(probe, 'commit', { ...destructiveState, labelsVersion, previewFingerprint: fingerprintOfAnotherState });
    expect(withForeignFingerprint.status).toBe(412);
    expect((withForeignFingerprint.body as { error: string }).error).toContain('nothing was changed');

    expect(await Bun.file(cardPathOf(probe)).exists()).toBe(true);
    expect((await labelsFileOf(probe)).labels).toEqual(FIXTURE_LABELS);
    expect(await gateEventsOf(probe)).toEqual(gateEventsBefore);
  });

  /**
   * Every rejection on both axes; notably a missing reliability half and a rating sent as the string `"0.5"`.
   */
  test('the commit refuses a payload it does not fully understand', async () => {
    const gateEventsBefore = await gateEventsOf(probe);
    const rejectedPayloads: [string, unknown][] = [
      ['an unknown mode', { ...stagedState({}), mode: 'allowlist' }],
      ['a missing mode', { labels: {}, reliabilityMode: 'opt-out', reliability: {} }],
      ['a labels value that is not an object', { ...stagedState({}), labels: ['Alpha'] }],
      ['a label outside the enum', stagedState({ labels: { Alpha: 'maybe' } })],
      ['a traversing key', stagedState({ labels: { '../../etc': 'ignored' } })],
      ['a traversing key with backslashes', stagedState({ labels: { 'Alpha\\..\\..\\etc': 'ignored' } })],
      ['an absolute key', stagedState({ labels: { '/etc/passwd': 'ignored' } })],
      ['a Windows drive key', stagedState({ labels: { 'C:\\Users': 'ignored' } })],
      ['an empty key', stagedState({ labels: { '  ': 'ignored' } })],
      ['a missing reliability mode', { mode: 'blacklist', labels: {}, reliability: {} }],
      ['an unknown reliability mode', { ...stagedState({}), reliabilityMode: 'opt-maybe' }],
      ['a missing reliability map', { mode: 'blacklist', labels: {}, reliabilityMode: 'opt-out' }],
      ['a reliability value that is not an object', { ...stagedState({}), reliability: [0.5] }],
      ['a rating above one', stagedState({ reliability: { Alpha: 1.5 } })],
      ['a rating below zero', stagedState({ reliability: { Alpha: -0.5 } })],
      ['a rating that is not finite', { ...stagedState({}), reliability: { Alpha: null } }],
      ['a rating written as a string', { ...stagedState({}), reliability: { Alpha: '0.5' } }],
      ['a traversing rating key', stagedState({ reliability: { '../../etc': 1 } })],
      ['an empty rating key', stagedState({ reliability: { '  ': 1 } })],
    ];
    for (const [description, payload] of rejectedPayloads) {
      const answer = await callRoute(probe, 'commit', payload);
      expect([description, answer.status]).toEqual([description, 400]);
      expect(typeof (answer.body as { error?: unknown }).error).toBe('string');
    }
    // A refused commit leaves the labels file exactly as it was — all four keys of it.
    expect(await labelsFileOf(probe)).toEqual(FIXTURE_LABELS_FILE);
    expect(await gateEventsOf(probe)).toEqual(gateEventsBefore);
  });

  test('a body that is not JSON is a 400 saying so, for the preview and the commit alike', async () => {
    for (const route of ['preview', 'commit'] as const) {
      const answer = await callRoute(probe, route, undefined, { rawBody: 'mode=whitelist' });
      expect([route, answer.status]).toEqual([route, 400]);
      const { error } = answer.body as { error: string };
      expect(error).toContain('not valid JSON');
      expect(error).not.toContain('at ');
    }
  });

  /** Identical labels, different ratings: the fingerprint must cover the ratings, since both maps are saved. */
  test('the commit refuses a rating change that was never previewed', async () => {
    const previewedRatings = stagedState({ labels: { ...FIXTURE_LABELS }, reliability: { root: 0.5 } });
    const committedRatings = stagedState({ labels: { ...FIXTURE_LABELS }, reliability: { root: 0.9 } });

    const labelsVersion = await currentLabelsVersionOf(probe);
    const staleFingerprint = await previewFingerprintFor(probe, previewedRatings, labelsVersion);
    const refused = await callRoute(probe, 'commit', { ...committedRatings, labelsVersion, previewFingerprint: staleFingerprint });
    expect(refused.status).toBe(412);

    expect(await previewFingerprintFor(probe, committedRatings)).not.toBe(staleFingerprint);

    expect((await labelsFileOf(probe)).reliability).toEqual(FIXTURE_RELIABILITY);
  });
});

describe('the label routes\' commit', () => {
  /** The injected pipeline does nothing, so a removed card proves the route enforced the labels itself. */
  test('actually deletes what it reports, with a pipeline that does nothing', async () => {
    const probe = await startProbe();
    const extractionPath = join(probe.corpusDirectory, '02 - Knowledgebase', '_extracted', 'Alpha', 'one.docx', 'text.txt');
    expect(await Bun.file(cardPathOf(probe)).exists()).toBe(true);

    const answer = await commitAfterPreviewing(probe, stagedState({ labels: { Alpha: 'ignored' } }));
    expect(answer.status).toBe(200);
    const body = answer.body as { summary: LabelEnforcementSummaryShape; restoredDocuments: string[]; pipelineError: string | null };
    expect(body.pipelineError).toBeNull();
    expect(body.summary.removedCards).toContain('summaries/Alpha/one.json');
    expect(body.summary.removedExtractions).toContain('Alpha/one.docx');
    // Dropping `Beta: ignored` restores documents only the next `vkb sync` brings back.
    expect(body.restoredDocuments).toContain('Beta/three.docx');

    expect(await Bun.file(cardPathOf(probe)).exists()).toBe(false);
    expect(await Bun.file(extractionPath).exists()).toBe(false);
    expect((await labelsFileOf(probe)).labels['Alpha']).toBe('ignored');
  });

  /**
   * A rating is saved, deletes nothing, and still triggers the pipeline. The mode flips to `opt-in` in
   * the same commit, so a writer dropping the mode would be caught.
   */
  test('saves both halves of the file, deletes nothing over a rating, and still rebuilds', async () => {
    const probe = await startProbe();
    const extractionPath = join(probe.corpusDirectory, '02 - Knowledgebase', '_extracted', 'Alpha', 'one.docx', 'text.txt');
    const ratings = { ...FIXTURE_RELIABILITY, 'root.docx': 0.7, Images: 0 };

    const answer = await commitAfterPreviewing(probe, stagedState({ labels: { ...FIXTURE_LABELS }, reliabilityMode: 'opt-in', reliability: ratings }));
    expect(answer.status).toBe(200);
    const body = answer.body as { summary: LabelEnforcementSummaryShape; pipelineRan: boolean; pipelineError: string | null };
    expect(body.pipelineError).toBeNull();
    expect(body.pipelineRan).toBe(true);
    expect(body.summary.removedCards).toEqual([]);
    expect(body.summary.removedExtractions).toEqual([]);

    expect(await Bun.file(cardPathOf(probe)).exists()).toBe(true);
    expect(await Bun.file(extractionPath).exists()).toBe(true);
    expect(await labelsFileOf(probe)).toEqual({
      mode: 'blacklist', labels: FIXTURE_LABELS, reliabilityMode: 'opt-in', reliability: ratings
    });

    const state = await stateOf(probe);
    expect(state.reliabilityMode).toBe('opt-in');
    expect(state.reliability).toEqual(ratings);
    const nodesByPath = new Map(flattenTreeNodes(state.tree).map((node) => [node.relativePath, node]));
    expect(nodesByPath.get('root.docx')!.effectiveReliability).toBe(0.7);
    // Rated 0 as a folder; the opt-in default is also 0, so the route is what shows the difference.
    expect(nodesByPath.get('Images/unread-map.png')!.effectiveReliability).toBe(0);
    expect(nodesByPath.get('Images/unread-map.png')!.reliabilityInheritedFrom).toBe('Images');
  });

  /** The only test running the production `labelCommitRebuild`; the others inject a stub. */
  test('the production pipeline runs the real rebuild: index and INDEX.md exist, no dashboard appears', async () => {
    const probe = await startProbe({ useProductionPipeline: true });
    const knowledgeBaseDirectory = join(probe.corpusDirectory, '02 - Knowledgebase');

    const answer = await commitAfterPreviewing(probe, stagedState({ labels: { ...FIXTURE_LABELS, Alpha: 'ignored' }, reliability: FIXTURE_RELIABILITY }));
    expect(answer.status).toBe(200);
    const body = answer.body as { pipelineRan: boolean; pipelineError: string | null };
    expect(body.pipelineError).toBeNull();
    expect(body.pipelineRan).toBe(true);

    expect(await Bun.file(join(knowledgeBaseDirectory, 'index', 'bm25.json')).exists()).toBe(true);
    expect(await Bun.file(join(knowledgeBaseDirectory, 'INDEX.md')).exists()).toBe(true);
    // The dashboard is regenerated only when one was generated before; this corpus never asked.
    expect(await Bun.file(join(probe.corpusDirectory, 'dashboard.html')).exists()).toBe(false);
  });

  /**
   * A rejecting pipeline is survivable: the request is answered, the labels stay saved, the process
   * lives, and the answer never quotes the exception, which names paths.
   */
  test('survives a pipeline that rejects, reporting it without quoting the exception', async () => {
    const rawFailureMessage = 'ENOENT: no such file or directory, scandir \'/Users/someone/Corpora/Client/01 - Sources\'';
    const probe = await startProbe({ pipelineFailureMessage: rawFailureMessage });

    const answer = await commitAfterPreviewing(probe, stagedState({ labels: { Alpha: 'ignored' } }));
    expect(answer.status).toBe(200);
    const body = answer.body as { pipelineRan: boolean; pipelineError: string | null; summary: LabelEnforcementSummaryShape };
    expect(body.pipelineRan).toBe(false);
    expect(body.pipelineError).not.toContain(rawFailureMessage);
    expect(body.pipelineError).not.toContain('/Users/someone');
    expect(body.pipelineError).toContain('saved');
    expect(body.pipelineError).toContain('vkb open');
    expect(body.summary.removedCards).toContain('summaries/Alpha/one.json');
    expect((await labelsFileOf(probe)).labels['Alpha']).toBe('ignored');

    const finishes = (await gateEventsOf(probe)).filter((gateEvent) => gateEvent.event === 'finish');
    expect(finishes).toEqual([{ event: 'finish', outcome: { ok: false, error: body.pipelineError! } }]);

    // Liveness from `exitCode`: `killed` stays false for a process that crashed on its own.
    expect(probe.probeProcess.exitCode).toBeNull();
    expect((await callRoute(probe, 'state')).status).toBe(200);
    const secondCommit = await commitAfterPreviewing(probe, stagedState({ labels: { Alpha: 'ignored', Beta: 'ignored' } }));
    expect(secondCommit.status).toBe(200);
  });
});

describe('the label routes\' commit gate', () => {
  /** A legitimate commit refused by the gate alone, naming the running operation. */
  test('a commit the gate refuses is a 409 naming the running operation, and changes nothing', async () => {
    const probe = await startProbe({ gateRefuses: true });
    const answer = await commitAfterPreviewing(probe, stagedState({ mode: 'whitelist' }));
    expect(answer.status).toBe(409);
    expect((answer.body as { error: string }).error).toContain(RUNNING_OPERATION_NAME);

    expect(await Bun.file(cardPathOf(probe)).exists()).toBe(true);
    expect(await labelsFileOf(probe)).toEqual(FIXTURE_LABELS_FILE);
    expect(await gateEventsOf(probe)).toEqual([{ event: 'begin' }]);
  });

  /** Each step goes to the ticket, then exactly one `finish`; a late pipeline report is dropped. */
  test('reports each step to the ticket in order, finishes once, and drops a report that comes too late', async () => {
    const reportedStage = 'Embedding 7 new passages for the dense index';
    const probe = await startProbe({ pipelineStage: reportedStage, lateReportMilliseconds: 50 });

    const answer = await commitAfterPreviewing(probe, stagedState({ labels: { Alpha: 'ignored' } }));
    expect(answer.status).toBe(200);
    await Bun.sleep(250);

    const gateEvents = await gateEventsOf(probe);
    expect(gateEvents.slice(0, 4)).toEqual([
      { event: 'begin' },
      { event: 'report', report: { stage: 'Saving the labels', completed: null, total: null } },
      { event: 'report', report: { stage: 'Removing the cards and extractions the labels withdrew', completed: null, total: null } },
      { event: 'report', report: { stage: reportedStage, completed: 3, total: 7 } },
    ]);
    expect(gateEvents).toHaveLength(5);
    const finish = gateEvents[4] as Extract<GateEvent, { event: 'finish' }>;
    expect(finish.event).toBe('finish');
    expect(finish.outcome.ok).toBe(true);
    expect((finish.outcome as { summary: string }).summary).toContain('removed 1 card');
  });

  /**
   * `finish` on the two non-answer paths: a 503 refusal after the grant (documents folder gone), and a
   * throw (a directory where `saveSourceLabels` writes its temp file) answered as a 500 sentence.
   */
  test('finishes a granted commit on every path out of it, a refusal and an unforeseen throw included', async () => {
    const unreadableFolderProbe = await startProbe();
    const unreadableFolderState = { ...stagedState({ labels: { Alpha: 'ignored' } }), labelsVersion: await currentLabelsVersionOf(unreadableFolderProbe) };
    const unreadableFolderFingerprint = await previewFingerprintFor(unreadableFolderProbe, unreadableFolderState, unreadableFolderState.labelsVersion);
    await rm(join(unreadableFolderProbe.corpusDirectory, '01 - Sources'), { recursive: true, force: true });
    const refused = await callRoute(unreadableFolderProbe, 'commit', { ...unreadableFolderState, previewFingerprint: unreadableFolderFingerprint });
    expect(refused.status).toBe(503);
    const refusalMessage = (refused.body as { error: string }).error;
    expect(await gateEventsOf(unreadableFolderProbe)).toEqual([
      { event: 'begin' },
      { event: 'finish', outcome: { ok: false, error: refusalMessage } },
    ]);
    expect(await Bun.file(cardPathOf(unreadableFolderProbe)).exists()).toBe(true);
    expect(await labelsFileOf(unreadableFolderProbe)).toEqual(FIXTURE_LABELS_FILE);

    const failingSaveProbe = await startProbe();
    const failingSaveState = { ...stagedState({ labels: { Alpha: 'ignored' } }), labelsVersion: await currentLabelsVersionOf(failingSaveProbe) };
    const failingSaveFingerprint = await previewFingerprintFor(failingSaveProbe, failingSaveState, failingSaveState.labelsVersion);
    await mkdir(join(failingSaveProbe.corpusDirectory, '.vkb', `.labels.json.${failingSaveProbe.probeProcess.pid}.tmp`));
    const failed = await callRoute(failingSaveProbe, 'commit', { ...failingSaveState, previewFingerprint: failingSaveFingerprint });
    expect(failed.status).toBe(500);
    const failureMessage = (failed.body as { error: string }).error;
    expect(failureMessage).toContain('vkb open');
    expect(failureMessage).not.toContain(failingSaveProbe.corpusDirectory);
    const failingSaveEvents = await gateEventsOf(failingSaveProbe);
    expect(failingSaveEvents.at(-1)).toEqual({ event: 'finish', outcome: { ok: false, error: failureMessage } });
    expect(failingSaveEvents.filter((gateEvent) => gateEvent.event === 'finish')).toHaveLength(1);
    expect(await Bun.file(cardPathOf(failingSaveProbe)).exists()).toBe(true);
    expect(await labelsFileOf(failingSaveProbe)).toEqual(FIXTURE_LABELS_FILE);
  });
});

/** The labels version, which stops one tab's commit silently undoing another's or a sync's rename migration. */
describe('the labels version', () => {
  /**
   * Digests what the reader makes of the file: reformatting does not move it, and a file written into
   * the absence of one does.
   */
  test('the state names the version it read, by what the file says rather than how it is laid out, and a missing file is a version too', async () => {
    const probe = await startProbe();
    const labelsFilePath = join(probe.corpusDirectory, '.vkb', 'labels.json');
    const firstVersion = await currentLabelsVersionOf(probe);
    expect(firstVersion).toMatch(/^[0-9a-f]{64}$/);
    expect(await currentLabelsVersionOf(probe)).toBe(firstVersion);

    await writeFile(labelsFilePath, JSON.stringify({
      reliability:     FIXTURE_RELIABILITY,
      reliabilityMode: 'opt-out',
      labels:          Object.fromEntries(Object.entries(FIXTURE_LABELS).reverse()),
      mode:            'blacklist',
    }));
    expect(await currentLabelsVersionOf(probe)).toBe(firstVersion);

    await rm(labelsFilePath);
    const absentFileVersion = await currentLabelsVersionOf(probe);
    expect(absentFileVersion).toMatch(/^[0-9a-f]{64}$/);
    expect(absentFileVersion).not.toBe(firstVersion);

    const stagedAgainstAbsence = stagedState({ labels: { 'root.docx': 'ignored' } });
    const fingerprint = await previewFingerprintFor(probe, stagedAgainstAbsence, absentFileVersion);
    const writtenMeanwhile = { mode: 'whitelist', labels: { Alpha: 'data' } };
    await writeFile(labelsFilePath, JSON.stringify(writtenMeanwhile));
    const refused = await callRoute(probe, 'commit', { ...stagedAgainstAbsence, labelsVersion: absentFileVersion, previewFingerprint: fingerprint });
    expect(refused.status).toBe(412);
    expect(refused.body).toMatchObject({ labelsChangedOnDisk: true });
    expect(await labelsFileOf(probe)).toEqual(writtenMeanwhile as unknown as SourceLabels);
  });

  /** Required, and refused before the gate is asked. */
  test('a preview or a commit that names no labels version is a 428, and the gate is never asked', async () => {
    const probe = await startProbe();
    const destructiveState = stagedState({ labels: { ...FIXTURE_LABELS, Alpha: 'ignored' }, reliability: FIXTURE_RELIABILITY });
    expect((await callRoute(probe, 'preview', destructiveState)).status).toBe(428);
    const fingerprint = await previewFingerprintFor(probe, destructiveState);
    const commit = await callRoute(probe, 'commit', { ...destructiveState, previewFingerprint: fingerprint });
    expect(commit.status).toBe(428);
    expect((commit.body as { error: string }).error).toContain('labels version');
    expect(await gateEventsOf(probe)).toEqual([]);
    expect(await Bun.file(cardPathOf(probe)).exists()).toBe(true);
    expect(await labelsFileOf(probe)).toEqual(FIXTURE_LABELS_FILE);
  });

  /**
   * Tab B ignores `Alpha`; tab A, which read the labels earlier, then commits. Refused inside the gate,
   * so no grant-time race; after re-reading, both tabs' labels stand.
   */
  test('a commit staged against labels another tab has since committed over is refused inside the gate, and both tabs\' labels end up on disk', async () => {
    const probe = await startProbe();
    const versionBothTabsRead = await currentLabelsVersionOf(probe);
    const tabAState = stagedState({ labels: { ...FIXTURE_LABELS, 'root.docx': 'ignored' }, reliability: FIXTURE_RELIABILITY });
    const tabAFingerprint = await previewFingerprintFor(probe, tabAState, versionBothTabsRead);

    const tabBState = stagedState({ labels: { ...FIXTURE_LABELS, Alpha: 'ignored' }, reliability: FIXTURE_RELIABILITY });
    const tabBFingerprint = await previewFingerprintFor(probe, tabBState, versionBothTabsRead);
    const tabBCommit = await callRoute(probe, 'commit', { ...tabBState, labelsVersion: versionBothTabsRead, previewFingerprint: tabBFingerprint });
    expect(tabBCommit.status).toBe(200);
    expect(await Bun.file(cardPathOf(probe)).exists()).toBe(false);
    // The answer names the file as it now reads, so the tab is not refused over its own save.
    const afterTabB = await stateOf(probe);
    expect((tabBCommit.body as { labelsVersion: string }).labelsVersion).toBe(afterTabB.labelsVersion);
    expect((tabBCommit.body as { savedState: SourceLabels }).savedState).toEqual(await labelsFileOf(probe));
    expect(afterTabB.labelsVersion).not.toBe(versionBothTabsRead);
    const gateEventsBefore = await gateEventsOf(probe);

    const tabACommit = await callRoute(probe, 'commit', { ...tabAState, labelsVersion: versionBothTabsRead, previewFingerprint: tabAFingerprint });
    expect(tabACommit.status).toBe(412);
    expect(tabACommit.body).toMatchObject({ labelsChangedOnDisk: true });
    expect((await labelsFileOf(probe)).labels).toEqual({ ...FIXTURE_LABELS, Alpha: 'ignored' });
    expect((await gateEventsOf(probe)).slice(gateEventsBefore.length)).toEqual([
      { event: 'begin' },
      { event: 'finish', outcome: { ok: false, error: (tabACommit.body as { error: string }).error } },
    ]);
    const tabAPreview = await callRoute(probe, 'preview', { ...tabAState, labelsVersion: versionBothTabsRead });
    expect(tabAPreview.status).toBe(412);
    expect(tabAPreview.body).toMatchObject({ labelsChangedOnDisk: true });

    const rebasedTabAState = stagedState({ labels: { ...afterTabB.labels, 'root.docx': 'ignored' }, reliability: afterTabB.reliability });
    const rebasedPreview = await callRoute(probe, 'preview', { ...rebasedTabAState, labelsVersion: afterTabB.labelsVersion });
    expect(rebasedPreview.status).toBe(200);
    expect((rebasedPreview.body as { restoredDocuments: string[] }).restoredDocuments).not.toContain('Alpha/one.docx');
    const { stateFingerprint: rebasedFingerprint } = rebasedPreview.body as { stateFingerprint: string };
    const rebasedCommit = await callRoute(probe, 'commit', { ...rebasedTabAState, labelsVersion: afterTabB.labelsVersion, previewFingerprint: rebasedFingerprint });
    expect(rebasedCommit.status).toBe(200);
    expect((await labelsFileOf(probe)).labels).toEqual({ ...FIXTURE_LABELS, Alpha: 'ignored', 'root.docx': 'ignored' });
  });

  /** A sync's rename migration saving between a tab's read and its commit. */
  test('a label a sync moved between the tab\'s read and its commit is not written back to the old path', async () => {
    const probe = await startProbe();
    const versionTheTabRead = await currentLabelsVersionOf(probe);
    const stagedByTheTab = stagedState({ labels: { ...FIXTURE_LABELS, 'root.docx': 'ignored' }, reliability: FIXTURE_RELIABILITY });
    const fingerprint = await previewFingerprintFor(probe, stagedByTheTab, versionTheTabRead);

    const migrations = await migrateLabelsForRenamesIn(probe, [{ oldPath: 'Images/unread-map.png', newPath: 'Images/renamed-map.png' }]);
    expect(migrations).toContainEqual(expect.objectContaining({ record: 'label', oldPath: 'Images/unread-map.png', newPath: 'Images/renamed-map.png' }));
    const labelsAfterSync = await labelsFileOf(probe);
    expect(labelsAfterSync.labels['Images/renamed-map.png']).toBe('data');
    expect(Object.keys(labelsAfterSync.labels)).not.toContain('Images/unread-map.png');

    const commit = await callRoute(probe, 'commit', { ...stagedByTheTab, labelsVersion: versionTheTabRead, previewFingerprint: fingerprint });
    expect(commit.status).toBe(412);
    expect(commit.body).toMatchObject({ labelsChangedOnDisk: true });
    expect(await labelsFileOf(probe)).toEqual(labelsAfterSync);
  });

  /** A preview measured against one labels version cannot be quoted for a commit claiming another: the fingerprint's 412. */
  test('a preview measured against one labels version cannot be quoted for a commit claiming another', async () => {
    const probe = await startProbe();
    const labelsVersion = await currentLabelsVersionOf(probe);
    const state = stagedState({ labels: { ...FIXTURE_LABELS, 'root.docx': 'ignored' }, reliability: FIXTURE_RELIABILITY });
    const fingerprint = await previewFingerprintFor(probe, state, labelsVersion);

    const refused = await callRoute(probe, 'commit', { ...state, labelsVersion: 'f'.repeat(64), previewFingerprint: fingerprint });
    expect(refused.status).toBe(412);
    expect(refused.body).not.toHaveProperty('labelsChangedOnDisk');
    expect(await gateEventsOf(probe)).toEqual([]);
    expect(await labelsFileOf(probe)).toEqual(FIXTURE_LABELS_FILE);
  });

  /** The version must move with each of the four fields; each file differs from the fixture in one. */
  test('the version moves with each of the four fields the file states, the ratings and both modes included', async () => {
    const probe = await startProbe();
    const labelsFilePath = join(probe.corpusDirectory, '.vkb', 'labels.json');
    const fixtureVersion = await currentLabelsVersionOf(probe);
    const filesWithOneFieldChanged: Record<keyof SourceLabels, SourceLabels> = {
      mode:            { ...FIXTURE_LABELS_FILE, mode: 'whitelist' },
      labels:          { ...FIXTURE_LABELS_FILE, labels: { ...FIXTURE_LABELS, 'root.docx': 'ignored' } },
      reliabilityMode: { ...FIXTURE_LABELS_FILE, reliabilityMode: 'opt-in' },
      reliability:     { ...FIXTURE_LABELS_FILE, reliability: { ...FIXTURE_RELIABILITY, 'root.docx': 0.3 } },
    };
    const versionByChangedField = new Map<string, string>();
    for (const [changedField, labelsFile] of Object.entries(filesWithOneFieldChanged)) {
      await writeFile(labelsFilePath, JSON.stringify(labelsFile, null, 2));
      versionByChangedField.set(changedField, await currentLabelsVersionOf(probe));
    }
    expect([...versionByChangedField].filter(([, version]) => version === fixtureVersion).map(([changedField]) => changedField)).toEqual([]);
    expect(new Set(versionByChangedField.values()).size).toBe(4);
  });

  /** The commit answers with the file read back, since the writer canonicalises a key like `Alpha/`. */
  test('the commit answers the file as written and that file\'s version, not the state it was sent', async () => {
    const probe = await startProbe();
    const sentState = stagedState({ labels: { ...FIXTURE_LABELS, 'Alpha/': 'ignored' }, reliability: FIXTURE_RELIABILITY });
    const answer = await commitAfterPreviewing(probe, sentState);
    expect(answer.status).toBe(200);
    const { savedState, labelsVersion } = answer.body as { savedState: SourceLabels; labelsVersion: string };
    expect(Object.keys(savedState.labels)).toContain('Alpha');
    expect(Object.keys(savedState.labels)).not.toContain('Alpha/');
    expect(savedState).toEqual(await labelsFileOf(probe));
    expect(labelsVersion).toBe(await currentLabelsVersionOf(probe));
  });
});
