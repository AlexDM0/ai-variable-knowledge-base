/**
 * `vkb open`'s server over real HTTP, against a fake `OpenOperations` and a real corpus. Each server
 * runs in a subprocess because `lib/platform/Paths.ts` resolves the working directory at module load.
 */
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile
} from 'fs/promises';
import { networkInterfaces, tmpdir } from 'os';
import { join }                      from 'path';
import type { Subprocess }           from 'bun';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';

import { testCard }                                                   from '../../knowledge/card/CardFixtures';
import { TOOL_ROOT }                                                  from '../../platform/ToolRoot';
import { libraryModulePath }                                          from '../../tooling/dev/LibraryModule';
import { OPEN_TAB_NAMES, type ApiErrorResponse, type OperationState } from '../Contracts';
import { OPEN_API_ROUTES, pageBuildFailureMessage }                   from './OpenServer';

/** The fake holds this lookup open until its signal aborts. */
const HELD_LOOKUP_QUERY = 'Alex Example, held until the client goes';
const LOOKUP_OUTCOME_QUERY = 'how the held lookup ended';

/**
 * The real server over a fake `OpenOperations`: reads echo their arguments; operations print a line,
 * report stage 1 of 2 and wait, unless `VKB_OPEN_TEST_REFUSE_STATUS` makes them refuse.
 */
const PROBE_SOURCE = [
  `import { startOpenServer } from ${JSON.stringify(libraryModulePath('ui/server/OpenServer.ts'))};`,
  `import { OperationRefusal } from ${JSON.stringify(libraryModulePath('ui/Contracts.ts'))};`,
  '',
  'const refusalStatus = Number(process.env["VKB_OPEN_TEST_REFUSE_STATUS"] || "0");',
  'const refusalMessage = process.env["VKB_OPEN_TEST_REFUSAL_MESSAGE"] || null;',
  'const redactSubstring = process.env["VKB_OPEN_TEST_REDACT_SUBSTRING"] || null;',
  'const operationDelayMilliseconds = Number(process.env["VKB_OPEN_TEST_OPERATION_DELAY_MS"] || "0");',
  'const actionDelayMilliseconds = Number(process.env["VKB_OPEN_TEST_ACTION_DELAY_MS"] || "0");',
  'const labelPipelineDelayMilliseconds = Number(process.env["VKB_OPEN_TEST_LABEL_PIPELINE_DELAY_MS"] || "0");',
  'const labelPipelineFailure = process.env["VKB_OPEN_TEST_LABEL_PIPELINE_FAILURE"] || "";',
  'let heldLookupOutcome = null;',
  '',
  'const messageFor = (methodName) => refusalMessage || `The fake refused ${methodName}.`;',
  'const answering = (methodName, answer) => async (...parameters) => {',
  '  if (refusalStatus) throw new OperationRefusal(refusalStatus, messageFor(methodName));',
  '  return answer(...parameters);',
  '};',
  // Slowed down on request so a test can start something while one runs.
  'const acting = (methodName, answer) => async (...parameters) => {',
  '  if (refusalStatus) throw new OperationRefusal(refusalStatus, messageFor(methodName));',
  '  await Bun.sleep(actionDelayMilliseconds);',
  '  return answer(...parameters);',
  '};',
  'const running = (methodName) => async (...parameters) => {',
  '  if (refusalStatus) throw new OperationRefusal(refusalStatus, messageFor(methodName));',
  '  const reportProgress = parameters.at(-1);',
  '  console.log(`${methodName} started`);',
  '  reportProgress({ stage: `${methodName} stage`, completed: 1, total: 2 });',
  '  await Bun.sleep(operationDelayMilliseconds);',
  '  console.log(`${methodName} finished`);',
  '  return { summary: `${methodName} ${JSON.stringify(parameters.slice(0, -1))}` };',
  '};',
  '',
  'const operations = {',
  '  session: answering("session", () => ({ corpusName: "Open Server Test Corpus" })),',
  '  corpusPayload: answering("corpusPayload", () => ({ catalog: [] })),',
  '  search: answering("search", (request) => ({ query: request.query, parsedRequest: request })),',
  '  documentFacts: answering("documentFacts", (path) => ({ documentPath: path })),',
  '  openDocument: answering("openDocument", (path) => ({ opened: path })),',
  '  worklistDocument: answering("worklistDocument", () => ({ schemaVersion: 3 })),',
  '  checkpointWorklist: acting("checkpointWorklist", () => ({ checkpointSet: true })),',
  '  lintReport: answering("lintReport", (subfolder) => ({ subfolder })),',
  '  statusFacts: answering("statusFacts", () => ({ orgcharts: [] })),',
  '  coverageReport: answering("coverageReport", (text, options) => ({ text, options })),',
  '  glossaryEntries: answering("glossaryEntries", () => ({ entries: [] })),',
  '  runLabelPipeline: async (reportProgress) => {',
  '    reportProgress({ stage: "Rebuilding the search index", completed: 3, total: 7 });',
  '    await Bun.sleep(labelPipelineDelayMilliseconds);',
  '    if (labelPipelineFailure) throw new Error(labelPipelineFailure);',
  '  },',
  '  sourceList: answering("sourceList", () => ({ sources: [] })),',
  '  addSource: acting("addSource", (request) => ({ mount: request.mount, notes: [request.kind] })),',
  '  removeSource: acting("removeSource", (mount, purge) => ({ mount, notes: [`purge ${purge}`] })),',
  '  describeOrgcharts: answering("describeOrgcharts", () => ({ tool: { state: "absent", version: null, reason: "Example: the org tool is absent." }, orgcharts: [] })),',
  // Waits for its signal to abort (three seconds at most) and reports which it saw to `LOOKUP_OUTCOME_QUERY`.
  '  lookupPerson: answering("lookupPerson", async (mount, query, signal) => {',
  `    if (query === ${JSON.stringify(LOOKUP_OUTCOME_QUERY)}) return { heldLookupOutcome };`,
  `    if (query !== ${JSON.stringify(HELD_LOOKUP_QUERY)}) return { mount, query };`,
  '    heldLookupOutcome = "waiting";',
  '    await new Promise((resolve) => { signal?.addEventListener("abort", resolve); setTimeout(resolve, 3000); });',
  '    heldLookupOutcome = signal?.aborted ? "aborted" : "never aborted";',
  '    return { mount, query };',
  '  }),',
  '  configView: answering("configView", () => ({ keys: [{ key: "corpus_name", value: "x", constraint: "Any text." }] })),',
  '  setConfigKey: acting("setConfigKey", (key, value) => ({ key, value })),',
  '  embedStatus: answering("embedStatus", () => ({ toolFound: false, models: [] })),',
  '  installModel: running("installModel"),',
  '  runSync: running("runSync"),',
  '  rebuildDerivedArtifacts: running("rebuildDerivedArtifacts"),',
  '  extractAll: running("extractAll"),',
  '  renderDocument: running("renderDocument"),',
  '};',
  '',
  'const redactText = redactSubstring ? (text) => text.split(redactSubstring).join(\'<source "mount">\') : undefined;',
  'const runningServer = await startOpenServer({ operations, ...(redactText ? { redactText } : {}) });',
  'console.log(JSON.stringify({',
  '  bootstrapUrl: runningServer.bootstrapUrl, origin: runningServer.origin, port: runningServer.port, hostname: runningServer.hostname,',
  '}));',
  'await runningServer.stopped;',
  '',
].join('\n');

interface ProbeBehaviour {
  refusalStatus?:                  number;
  refusalMessage?:                 string;
  /** Replaces this exact substring, standing in for `createSourcePathRedactor()`. */
  redactSubstring?:                string;
  operationDelayMilliseconds?:     number;
  actionDelayMilliseconds?:        number;
  labelPipelineDelayMilliseconds?: number;
  labelPipelineFailure?:           string;
  /** Start the probe in the corpus, as `vkb open` is; otherwise in this test's directory. */
  startedInCorpusDirectory?:       boolean;
}

interface RunningProbe {
  corpusDirectory: string;
  baseUrl:         string;
  port:            number;
  /** The interface the server reports having bound, not the one its printed address claims. */
  hostname:        string;
  bootstrapUrl:    string;
  bootstrapToken:  string;
  /** `name=value`. */
  sessionCookie:   string;
  sessionToken:    string;
  probeProcess:    Subprocess<'ignore', 'pipe', 'inherit'>;
}

const temporaryDirectories: string[] = [];
const runningProbes: RunningProbe[] = [];

afterAll(async () => {
  for (const probe of runningProbes) probe.probeProcess.kill();
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

const FIXTURE_LABELS_FILE = {
  mode: 'blacklist', labels: { Beta: 'ignored' }, reliabilityMode: 'opt-out', reliability: {}
};

const UNCHANGED_STAGED_STATE = { ...FIXTURE_LABELS_FILE };

async function createTemporaryCorpus(): Promise<string> {
  const corpusDirectory = await mkdtemp(join(tmpdir(), 'vkb-open-server-'));
  temporaryDirectories.push(corpusDirectory);
  const sourcesDirectory = join(corpusDirectory, '01 - Sources');
  const knowledgeBaseDirectory = join(corpusDirectory, '02 - Knowledgebase');

  await mkdir(join(corpusDirectory, '.vkb'), { recursive: true });
  await writeFile(join(corpusDirectory, '.vkb', 'config.json'), JSON.stringify({ corpus_name: 'Open Server Test Corpus', content_language: 'en' }));
  await writeFile(join(corpusDirectory, '.vkb', 'labels.json'), JSON.stringify(FIXTURE_LABELS_FILE, null, 2));

  for (const directoryName of ['Alpha', 'Beta']) await mkdir(join(sourcesDirectory, directoryName), { recursive: true });
  await writeFile(join(sourcesDirectory, 'Alpha', 'one.docx'), 'one');
  await writeFile(join(sourcesDirectory, 'Beta', 'three.docx'), 'three');
  await writeFile(join(sourcesDirectory, 'root.docx'), 'root');

  await mkdir(join(knowledgeBaseDirectory, 'summaries', 'Alpha'), { recursive: true });
  await writeFile(
    join(knowledgeBaseDirectory, 'summaries', 'Alpha', 'one.json'),
    `${JSON.stringify(testCard({ sources: ['Alpha/one.docx'], purpose: 'A card about the one document.' }), null, 2)}\n`,
  );
  const manifestRecords: Record<string, unknown> = {};
  for (const documentPath of ['Alpha/one.docx', 'root.docx']) {
    manifestRecords[documentPath] = {
      path: documentPath, sha256: '0'.repeat(64), size: 3, mtime: '2026-01-01T00:00:00Z', version: 1
    };
  }
  await writeFile(join(knowledgeBaseDirectory, 'manifest.json'), JSON.stringify({ files: manifestRecords, last_sync: '2026-01-01T00:00:00Z' }));
  return corpusDirectory;
}

/** The probe's first line is its announcement; anything after it is diagnostics. */
async function readFirstLine(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`The open-server probe exited before announcing itself. Output so far: ${buffered}`);
    buffered += decoder.decode(value, { stream: true });
    const newlineIndex = buffered.indexOf('\n');
    if (newlineIndex >= 0) {
      reader.releaseLock();
      return buffered.slice(0, newlineIndex);
    }
  }
}

async function startProbe(behaviour: ProbeBehaviour = {}): Promise<RunningProbe> {
  const corpusDirectory = await createTemporaryCorpus();
  const probePath = join(corpusDirectory, 'open-server-probe.ts');
  await writeFile(probePath, PROBE_SOURCE);
  const probeProcess = Bun.spawn(['bun', 'run', probePath], {
    ...(behaviour.startedInCorpusDirectory ? { cwd: corpusDirectory } : {}),
    env: {
      ...process.env,
      VKB_WORK_ROOT:                         corpusDirectory,
      VKB_OPEN_TEST_REFUSE_STATUS:           String(behaviour.refusalStatus ?? ''),
      VKB_OPEN_TEST_REFUSAL_MESSAGE:         behaviour.refusalMessage ?? '',
      VKB_OPEN_TEST_REDACT_SUBSTRING:        behaviour.redactSubstring ?? '',
      VKB_OPEN_TEST_OPERATION_DELAY_MS:      String(behaviour.operationDelayMilliseconds ?? ''),
      VKB_OPEN_TEST_ACTION_DELAY_MS:         String(behaviour.actionDelayMilliseconds ?? ''),
      VKB_OPEN_TEST_LABEL_PIPELINE_DELAY_MS: String(behaviour.labelPipelineDelayMilliseconds ?? ''),
      VKB_OPEN_TEST_LABEL_PIPELINE_FAILURE:  behaviour.labelPipelineFailure ?? '',
    },
    stdout: 'pipe',
    stderr: 'inherit',
  }) as Subprocess<'ignore', 'pipe', 'inherit'>;

  const announcement = JSON.parse(await readFirstLine(probeProcess.stdout)) as { bootstrapUrl: string; origin: string; port: number; hostname: string };
  const bootstrapUrl = new URL(announcement.bootstrapUrl);
  const bootstrapToken = bootstrapUrl.searchParams.get('token') ?? '';

  // `redirect: "manual"` to see the 303 and its `Set-Cookie`.
  const exchangeResponse = await fetch(announcement.bootstrapUrl, { redirect: 'manual' });
  const sessionCookie = (exchangeResponse.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

  const probe: RunningProbe = {
    corpusDirectory,
    baseUrl:      announcement.origin,
    port:         announcement.port,
    hostname:     announcement.hostname,
    bootstrapUrl: announcement.bootstrapUrl,
    bootstrapToken,
    sessionCookie,
    sessionToken: sessionCookie.slice(sessionCookie.indexOf('=') + 1),
    probeProcess,
  };
  runningProbes.push(probe);
  return probe;
}

function cookieNameOf(probe: RunningProbe): string {
  return probe.sessionCookie.slice(0, probe.sessionCookie.indexOf('='));
}

/** One browser jar for 127.0.0.1: one value per name, the last write winning, whatever the port. */
function cookieJarAfter(...issuedCookies: string[]): string {
  const jar = new Map<string, string>();
  for (const issuedCookie of issuedCookies) jar.set(issuedCookie.slice(0, issuedCookie.indexOf('=')), issuedCookie);
  return [...jar.values()].join('; ');
}

/** Shaped like the page's own `fetch`; tests about a guard build their own request instead. */
function callApi(probe: RunningProbe, method: string, routePath: string, requestBody?: unknown): Promise<Response> {
  const headers: Record<string, string> = { Cookie: probe.sessionCookie, Origin: probe.baseUrl, 'Sec-Fetch-Site': 'same-origin' };
  if (method !== 'GET') headers['Content-Type'] = 'application/json';
  return fetch(probe.baseUrl + routePath, {
    method,
    headers,
    ...(requestBody === undefined ? {} : { body: JSON.stringify(requestBody) }),
  });
}

async function operationState(probe: RunningProbe): Promise<OperationState> {
  return (await (await callApi(probe, 'GET', '/api/operation')).json()) as OperationState;
}

async function waitUntilIdle(probe: RunningProbe): Promise<OperationState> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const state = await operationState(probe);
    if (!state.running) return state;
    await Bun.sleep(25);
  }
  throw new Error('An operation was still running after five seconds.');
}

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

async function labelsOnDisk(probe: RunningProbe): Promise<unknown> {
  return Bun.file(join(probe.corpusDirectory, '.vkb', 'labels.json')).json();
}

async function currentLabelsVersionOf(probe: RunningProbe): Promise<string> {
  const response = await callApi(probe, 'GET', '/api/labels/state');
  if (response.status !== 200) throw new Error(`The label state answered ${response.status}: ${await response.text()}`);
  return ((await response.json()) as { labelsVersion: string }).labelsVersion;
}

interface PreviewedCommitFields {
  labelsVersion:      string;
  previewFingerprint: string;
}

async function previewFingerprintFor(probe: RunningProbe, stagedState: object): Promise<PreviewedCommitFields> {
  const labelsVersion = await currentLabelsVersionOf(probe);
  const response = await callApi(probe, 'POST', '/api/labels/preview', { ...stagedState, labelsVersion });
  if (response.status !== 200) throw new Error(`The preview answered ${response.status}: ${await response.text()}`);
  return { labelsVersion, previewFingerprint: ((await response.json()) as { stateFingerprint: string }).stateFingerprint };
}

const routeKeyOf = (route: { method: string; path: string }): string => `${route.method} ${route.path}`;

/** Asserted below to cover exactly `OPEN_API_ROUTES`, so a new route cannot go unexercised. */
interface RouteCase {
  /** Query string included, a `:name` segment filled in. */
  requestPath:     string;
  body?:           (probe: RunningProbe) => Promise<unknown>;
  expectedStatus:  number;
  expectedAnswer?: unknown;
}

const FAKE_ABSENT_ORGCHART_TOOL = { state: 'absent', version: null, reason: 'Example: the org tool is absent.' };

const ROUTE_CASES: Record<string, RouteCase> = {
  'GET /api/session': { requestPath: '/api/session', expectedStatus: 200, expectedAnswer: { corpusName: 'Open Server Test Corpus' } },
  'GET /api/corpus':  { requestPath: '/api/corpus', expectedStatus: 200, expectedAnswer: { catalog: [] } },
  'GET /api/search':  {
    requestPath:    '/api/search?q=%20budget%20&also=plan&also=approval&top=3&category=Strategie',
    expectedStatus: 200,
    expectedAnswer: {
      query:         'budget',
      parsedRequest: {
        query: 'budget', also: ['plan', 'approval'], top: 3, category: 'Strategie'
      }
    },
  },
  // A decomposed "é" in the query, composed by the parser.
  'GET /api/documents': {
    requestPath:    `/api/documents?path=${encodeURIComponent('Strategie/Cafe\u0301 VWO.pptx')}`,
    expectedStatus: 200,
    expectedAnswer: { documentPath: 'Strategie/Caf\u00e9 VWO.pptx' },
  },
  'POST /api/documents/open': {
    requestPath: '/api/documents/open', body: async () => ({ path: 'Alpha/one.docx' }), expectedStatus: 202, expectedAnswer: { opened: 'Alpha/one.docx' } 
  },
  'GET /api/worklist':             { requestPath: '/api/worklist', expectedStatus: 200, expectedAnswer: { schemaVersion: 3 } },
  'POST /api/worklist/checkpoint': {
    requestPath: '/api/worklist/checkpoint', body: async () => ({}), expectedStatus: 200, expectedAnswer: { checkpointSet: true } 
  },
  'GET /api/lint':      { requestPath: '/api/lint?subfolder=Alpha', expectedStatus: 200, expectedAnswer: { subfolder: 'Alpha' } },
  'GET /api/status':    { requestPath: '/api/status', expectedStatus: 200, expectedAnswer: { orgcharts: [] } },
  'POST /api/coverage': {
    requestPath:    '/api/coverage',
    body:           async () => ({ text: '# Budget\nThe budget for the plan.', perSection: 3 }),
    expectedStatus: 200,
    expectedAnswer: {
      text:    '# Budget\nThe budget for the plan.',
      options: {
        perSection: 3, depth: null, category: null, notNear: false, hybrid: false
      }
    },
  },
  'GET /api/glossary':        { requestPath: '/api/glossary', expectedStatus: 200, expectedAnswer: { entries: [] } },
  'GET /api/labels/state':    { requestPath: '/api/labels/state', expectedStatus: 200 },
  'POST /api/labels/preview': {
    requestPath:    '/api/labels/preview',
    body:           async (probe) => ({ ...UNCHANGED_STAGED_STATE, labelsVersion: await currentLabelsVersionOf(probe) }),
    expectedStatus: 200,
  },
  'POST /api/labels/commit': {
    requestPath:    '/api/labels/commit',
    body:           async (probe) => ({ ...UNCHANGED_STAGED_STATE, ...(await previewFingerprintFor(probe, UNCHANGED_STAGED_STATE)) }),
    expectedStatus: 200,
  },
  'GET /api/sources':  { requestPath: '/api/sources', expectedStatus: 200, expectedAnswer: { sources: [] } },
  'POST /api/sources': {
    requestPath:    '/api/sources',
    body:           async () => ({ kind: 'folder', path: '/tmp/example-source', mount: 'Strategie' }),
    expectedStatus: 200,
    expectedAnswer: { mount: 'Strategie', notes: ['folder'] },
  },
  'DELETE /api/sources':              { requestPath: '/api/sources?mount=&purge=true', expectedStatus: 200, expectedAnswer: { mount: '', notes: ['purge true'] } },
  'GET /api/orgcharts':               { requestPath: '/api/orgcharts', expectedStatus: 200, expectedAnswer: { tool: FAKE_ABSENT_ORGCHART_TOOL, orgcharts: [] } },
  'GET /api/orgcharts/:mount/lookup': {
    requestPath:    '/api/orgcharts/EXA%20organogram/lookup?q=Alex%20Example',
    expectedStatus: 200,
    expectedAnswer: { mount: 'EXA organogram', query: 'Alex Example' },
  },
  'GET /api/config': {
    requestPath:    '/api/config',
    expectedStatus: 200,
    expectedAnswer: { keys: [{ key: 'corpus_name', value: 'x', constraint: 'Any text.' }], embedding: { toolFound: false, models: [] } },
  },
  'POST /api/config': {
    requestPath: '/api/config', body: async () => ({ key: 'corpus_name', value: 'VWO' }), expectedStatus: 200, expectedAnswer: { key: 'corpus_name', value: 'VWO' } 
  },
  'POST /api/operations/sync':          { requestPath: '/api/operations/sync', body: async () => ({ mode: 'dry-run', acceptDeletions: false }), expectedStatus: 202 },
  'POST /api/operations/index':         { requestPath: '/api/operations/index', body: async () => ({}), expectedStatus: 202 },
  'POST /api/operations/extract-all':   { requestPath: '/api/operations/extract-all', body: async () => ({}), expectedStatus: 202 },
  'POST /api/operations/render':        { requestPath: '/api/operations/render', body: async () => ({ path: 'Alpha/one.docx' }), expectedStatus: 202 },
  'POST /api/operations/embed-install': { requestPath: '/api/operations/embed-install', body: async () => ({ model: 'bge-m3' }), expectedStatus: 202 },
  'GET /api/operation':                 { requestPath: '/api/operation', expectedStatus: 200 },
  'POST /api/shutdown':                 {
    requestPath: '/api/shutdown', body: async () => ({}), expectedStatus: 200, expectedAnswer: { stopping: true } 
  },
};

function routeCaseFor(route: { method: string; path: string }): RouteCase {
  const routeCase = ROUTE_CASES[routeKeyOf(route)];
  if (!routeCase) throw new Error(`No case for ${routeKeyOf(route)} — add one to ROUTE_CASES.`);
  return routeCase;
}

describe('the route table', () => {
  test('the cases name every route the server has, and nothing else', () => {
    expect(Object.keys(ROUTE_CASES).sort()).toEqual(OPEN_API_ROUTES.map(routeKeyOf).sort());
    // A floor, so an empty table cannot pass by being compared with an empty table.
    expect(OPEN_API_ROUTES.length).toBeGreaterThanOrEqual(28);
  });

  test('every route answers what its operation answered, with its request parsed', async () => {
    const probe = await startProbe();
    // The table ends with shutdown, so every other route is asked while the server is up.
    for (const route of OPEN_API_ROUTES) {
      const routeCase = routeCaseFor(route);
      const body = routeCase.body ? await routeCase.body(probe) : undefined;
      const response = await callApi(probe, route.method, routeCase.requestPath, body);
      const answer = (await response.json()) as Record<string, unknown>;
      expect([routeKeyOf(route), response.status]).toEqual([routeKeyOf(route), routeCase.expectedStatus]);
      if (routeCase.expectedAnswer !== undefined) expect<unknown[]>([routeKeyOf(route), answer]).toEqual([routeKeyOf(route), routeCase.expectedAnswer]);
      if (route.kind === 'operation') {
        expect(answer['sequence']).toBeGreaterThan(0);
        await waitUntilIdle(probe);
      }
    }
    expect(await probe.probeProcess.exited).toBe(0);
  });
});

describe('the session', () => {
  let probe: RunningProbe;
  beforeAll(async () => {
    probe = await startProbe();
  });

  /** Reads the bound hostname rather than the printed address, and tries a real connection on the network address. */
  test('binds loopback only, and is not reachable on this machine\'s network address', async () => {
    expect(probe.hostname).toBe('127.0.0.1');
    expect(probe.port).toBeGreaterThan(0);
    const nonLoopbackAddresses = Object.values(networkInterfaces())
      .flatMap((interfaceAddresses) => interfaceAddresses ?? [])
      .filter((interfaceAddress) => interfaceAddress.family === 'IPv4' && !interfaceAddress.internal)
      .map((interfaceAddress) => interfaceAddress.address);
    for (const networkAddress of nonLoopbackAddresses) {
      const connectionOutcome = await Bun.connect({ hostname: networkAddress, port: probe.port, socket: { data() {} } }).then(
        (openSocket) => {
          openSocket.end();
          return 'connected';
        },
        () => 'refused',
      );
      expect([networkAddress, connectionOutcome]).toEqual([networkAddress, 'refused']);
    }
  });

  test('the address to open names the exchange\'s own pathname', () => {
    const bootstrapUrl = new URL(probe.bootstrapUrl);
    expect(bootstrapUrl.origin).toBe(probe.baseUrl);
    expect(bootstrapUrl.pathname).toBe('/auth');
  });

  test('/auth trades the bootstrap token for an HttpOnly session cookie and redirects the token away', async () => {
    const freshProbe = await startProbe();
    const exchangeResponse = await fetch(freshProbe.bootstrapUrl, { redirect: 'manual' });
    expect(exchangeResponse.status).toBe(303);
    // The redirect strips the credential from the address bar and history.
    expect(exchangeResponse.headers.get('location')).toBe('/');
    expect(exchangeResponse.headers.get('referrer-policy')).toBe('no-referrer');
    const setCookieHeader = exchangeResponse.headers.get('set-cookie') ?? '';
    expect(setCookieHeader.startsWith(`vkb_open_session_${freshProbe.port}=`)).toBe(true);
    expect(setCookieHeader).toContain('HttpOnly');
    expect(setCookieHeader).toContain('SameSite=Strict');
    expect(setCookieHeader.toLowerCase()).not.toContain('domain=');

    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    expect(freshProbe.sessionToken).toMatch(uuidPattern);
    expect(freshProbe.bootstrapToken).toMatch(uuidPattern);
    expect(freshProbe.sessionToken).not.toBe(freshProbe.bootstrapToken);
    const withBootstrapTokenAsHeader = await fetch(`${freshProbe.baseUrl}/api/session`, { headers: { 'X-Vkb-Open-Token': freshProbe.bootstrapToken } });
    expect(withBootstrapTokenAsHeader.status).toBe(401);
  });

  test('a token this server did not mint, or none, is redirected away and buys nothing', async () => {
    for (const exchangePath of [`/auth?token=${crypto.randomUUID()}`, '/auth', '/auth?token=']) {
      const response = await fetch(probe.baseUrl + exchangePath, { redirect: 'manual' });
      expect([exchangePath, response.status, response.headers.get('location')]).toEqual([exchangePath, 303, '/']);
      expect(response.headers.get('set-cookie')).toBeNull();
    }
  });

  test('the bootstrap is retired once the session cookie has been seen working', async () => {
    const freshProbe = await startProbe();
    // Still unspent: no API call has carried the cookie yet.
    const beforeAnyApiCall = await fetch(freshProbe.bootstrapUrl, { redirect: 'manual' });
    expect(beforeAnyApiCall.headers.get('set-cookie')).toContain(freshProbe.sessionToken);

    expect((await callApi(freshProbe, 'GET', '/api/session')).status).toBe(200);

    const afterTheCookieWorked = await fetch(freshProbe.bootstrapUrl, { redirect: 'manual' });
    expect(afterTheCookieWorked.status).toBe(303);
    expect(afterTheCookieWorked.headers.get('set-cookie')).toBeNull();
  });

  test('the bootstrap token on / buys nothing: the page is not the exchange', async () => {
    const freshProbe = await startProbe();
    const response = await fetch(`${freshProbe.baseUrl}/?token=${freshProbe.bootstrapToken}`, { redirect: 'manual' });
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  test('an /api/ call without the session credential is refused, a mutating one included', async () => {
    expect((await fetch(`${probe.baseUrl}/api/session`)).status).toBe(401);
    expect((await fetch(`${probe.baseUrl}/api/session`, { headers: { Cookie: `${cookieNameOf(probe)}=${crypto.randomUUID()}` } })).status).toBe(401);
    expect((await fetch(`${probe.baseUrl}/api/session`, { headers: { 'X-Vkb-Open-Token': crypto.randomUUID() } })).status).toBe(401);
    expect((await fetch(`${probe.baseUrl}/api/session`, { headers: { Cookie: `vkb_label_session=${probe.sessionToken}` } })).status).toBe(401);
    expect((await fetch(`${probe.baseUrl}/api/session`, { headers: { Cookie: `vkb_open_session=${probe.sessionToken}` } })).status).toBe(401);

    const unauthenticatedSync = await fetch(`${probe.baseUrl}/api/operations/sync`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', Origin: probe.baseUrl, 'Sec-Fetch-Site': 'same-origin' },
      body:    JSON.stringify({ mode: 'full', acceptDeletions: true }),
    });
    expect(unauthenticatedSync.status).toBe(401);
    const refusal = (await unauthenticatedSync.json()) as ApiErrorResponse;
    expect(refusal.error).toContain('vkb open');
    expect((await operationState(probe)).sequence, 'nothing was started').toBe(0);
  });

  test('the session credential also works as a header, for a client with no cookie jar', async () => {
    const response = await fetch(`${probe.baseUrl}/api/session`, { headers: { 'X-Vkb-Open-Token': probe.sessionToken } });
    expect(response.status).toBe(200);
  });

  /** Fails the moment the two cookie names coincide, since `cookieJarAfter` keys on the name alone. */
  test('two servers started together issue different cookie names, and each accepts only its own', async () => {
    const [firstProbe, secondProbe] = await Promise.all([startProbe(), startProbe()]);
    expect(cookieNameOf(firstProbe)).not.toBe(cookieNameOf(secondProbe));
    for (const [server, otherServer] of [[firstProbe, secondProbe], [secondProbe, firstProbe]] as const) {
      const response = await fetch(`${server.baseUrl}/api/session`, { headers: { Cookie: otherServer.sessionCookie } });
      expect([server.port, response.status]).toEqual([server.port, 401]);
    }
    const sharedJar = cookieJarAfter(firstProbe.sessionCookie, secondProbe.sessionCookie);
    for (const server of [firstProbe, secondProbe]) {
      const response = await fetch(`${server.baseUrl}/api/session`, { headers: { Cookie: sharedJar } });
      expect([server.port, response.status]).toEqual([server.port, 200]);
    }
  });
});

describe('what a label commit writes to the terminal stays out of the page\'s log', () => {
  /** A granted commit runs under the console patch; its path-quoting failures must bypass it. */
  test('a failed rebuild and an unreadable documents folder are told to the terminal, never to the operation log', async () => {
    const probe = await startProbe({ labelPipelineFailure: 'Example: the rebuild failed reading /Users/example/private/Example Agency Corpus' });
    const firstState = { ...UNCHANGED_STAGED_STATE, reliability: { Alpha: 0.5 } };
    const failedRebuild = await callApi(probe, 'POST', '/api/labels/commit', { ...firstState, ...(await previewFingerprintFor(probe, firstState)) });
    expect(failedRebuild.status).toBe(200);
    expect(((await failedRebuild.json()) as { pipelineRan: boolean }).pipelineRan).toBe(false);
    const afterRebuild = await operationState(probe);
    expect(afterRebuild).toMatchObject({ running: false, name: 'label-commit', outcome: { ok: false } });
    expect(afterRebuild.log.join('\n')).not.toContain('The rebuild after a label commit failed');
    expect(afterRebuild.log.join('\n')).not.toContain('/Users/example/private');

    // The documents folder gone between the preview and the commit.
    const secondState = { ...UNCHANGED_STAGED_STATE, reliability: { Alpha: 0.4 } };
    const secondPreview = await previewFingerprintFor(probe, secondState);
    await rm(join(probe.corpusDirectory, '01 - Sources'), { recursive: true, force: true });
    const refusedCommit = await callApi(probe, 'POST', '/api/labels/commit', { ...secondState, ...secondPreview });
    expect(refusedCommit.status).toBe(503);
    const afterRefusal = await operationState(probe);
    expect(afterRefusal).toMatchObject({ running: false, name: 'label-commit', outcome: { ok: false } });
    expect(afterRefusal.log.join('\n')).not.toContain('could not be read');
    expect(afterRefusal.log.join('\n')).not.toContain(probe.corpusDirectory);
  });
});

describe('a page that does not build', () => {
  test('missing page dependencies are named with the checkout to install them in; anything else is quoted', () => {
    // The bundler's own words when the page's imports are unresolvable.
    const unresolvedDependencies = [
      'ResolveMessage: Could not resolve: "react-dom/client". Maybe you need to "bun install"?',
      'ResolveMessage: Could not resolve: "react". Maybe you need to "bun install"?',
    ];
    expect(pageBuildFailureMessage(unresolvedDependencies))
      .toBe(`the page's dependencies are not installed — run \`bun install\` in the vkb checkout (${TOOL_ROOT}), then start \`vkb open\` again`);
    expect(pageBuildFailureMessage(['error: Unexpected token in lib/ui/web/App.tsx'])).toBe('the page did not build:\nerror: Unexpected token in lib/ui/web/App.tsx');
    expect(pageBuildFailureMessage(['ResolveMessage: Could not resolve: "react-example-widget"'])).toStartWith('the page did not build:');
  });
});

describe('a session cookie planted by another loopback program', () => {
  test('a cookie under this server\'s name sent before the real one does not lock the person out', async () => {
    const probe = await startProbe();
    // A planted cookie with a longer `Path` is sent first.
    const plantedFirst = `${cookieNameOf(probe)}=planted-by-another-program; ${probe.sessionCookie}`;
    const withBoth = await fetch(`${probe.baseUrl}/api/session`, { headers: { Cookie: plantedFirst, 'Sec-Fetch-Site': 'same-origin' } });
    expect(withBoth.status).toBe(200);
    const plantedOnly = await fetch(`${probe.baseUrl}/api/session`, { headers: { Cookie: `${cookieNameOf(probe)}=planted-by-another-program`, 'Sec-Fetch-Site': 'same-origin' }, });
    expect(plantedOnly.status).toBe(401);
  });
});

describe('the same-origin guards', () => {
  let probe: RunningProbe;
  beforeAll(async () => {
    probe = await startProbe();
  });

  test('a mutating request that does not prove it came from this page is refused, and starts nothing', async () => {
    const syncBody = JSON.stringify({ mode: 'full', acceptDeletions: true });
    const refusedRequests: [string, number, Record<string, string>][] = [
      ['a foreign origin', 403, { Cookie: probe.sessionCookie, 'Content-Type': 'application/json', Origin: 'https://example.invalid' }],
      [
        'a cross-site fetch metadata header',
        403,
        {
          Cookie: probe.sessionCookie, 'Content-Type': 'application/json', Origin: probe.baseUrl, 'Sec-Fetch-Site': 'cross-site'
        },
      ],
      [
        'a text/plain body, the shape a cross-site form can send',
        415,
        { Cookie: probe.sessionCookie, 'Content-Type': 'text/plain;charset=UTF-8', 'Sec-Fetch-Site': 'same-origin' },
      ],
      ['no content type at all', 415, { Cookie: probe.sessionCookie, Origin: probe.baseUrl }],
      ['no origin and no fetch metadata', 403, { Cookie: probe.sessionCookie, 'Content-Type': 'application/json' }],
    ];
    for (const [description, expectedStatus, headers] of refusedRequests) {
      const response = await fetch(`${probe.baseUrl}/api/operations/sync`, { method: 'POST', headers, body: syncBody });
      expect([description, response.status]).toEqual([description, expectedStatus]);
    }
    expect((await operationState(probe)).sequence, 'nothing was started').toBe(0);
  });

  test('a DELETE declares a JSON body like every other request that changes something', async () => {
    const response = await fetch(`${probe.baseUrl}/api/sources?mount=Strategie`, { method: 'DELETE', headers: { Cookie: probe.sessionCookie, Origin: probe.baseUrl } });
    expect(response.status).toBe(415);
  });

  test('a mutating request proving same-origin through fetch metadata alone is accepted', async () => {
    const response = await fetch(`${probe.baseUrl}/api/coverage`, {
      method:  'POST',
      headers: { Cookie: probe.sessionCookie, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
      body:    JSON.stringify({ text: 'A draft.' }),
    });
    expect(response.status).toBe(200);
  });

  test('a read with no origin is allowed; one from a foreign origin, or cross-site, is not', async () => {
    expect((await fetch(`${probe.baseUrl}/api/session`, { headers: { Cookie: probe.sessionCookie } })).status).toBe(200);
    expect((await fetch(`${probe.baseUrl}/api/session`, { headers: { Cookie: probe.sessionCookie, Origin: 'https://example.invalid' } })).status).toBe(403);
    expect((await fetch(`${probe.baseUrl}/api/session`, { headers: { Cookie: probe.sessionCookie, 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
    expect((await fetch(`${probe.baseUrl}/api/session`, { headers: { Cookie: probe.sessionCookie, Origin: probe.baseUrl } })).status).toBe(200);
  });

  test('an unknown API route answers with JSON naming it, not with a stack trace', async () => {
    for (const [method, routePath] of [['GET', '/api/nonsense'], ['POST', '/api/session'], ['GET', '/api/operations/sync'], ['GET', '/api/orgcharts//lookup']] as const) {
      const response = await callApi(probe, method, routePath, method === 'POST' ? {} : undefined);
      expect([method, routePath, response.status]).toEqual([method, routePath, 404]);
      const refusal = (await response.json()) as ApiErrorResponse;
      expect(refusal.error).toContain(routePath);
      expect(refusal.error).not.toContain('    at ');
    }
  });

  test('a body that is not JSON, and one a parser refuses, are 400s that start nothing', async () => {
    const notJson = await fetch(`${probe.baseUrl}/api/operations/sync`, {
      method:  'POST',
      headers: {
        Cookie: probe.sessionCookie, 'Content-Type': 'application/json', Origin: probe.baseUrl, 'Sec-Fetch-Site': 'same-origin'
      },
      body: '{ "mode": ',
    });
    expect(notJson.status).toBe(400);
    const unknownMode = await callApi(probe, 'POST', '/api/operations/sync', { mode: 'everything', acceptDeletions: false });
    expect(unknownMode.status).toBe(400);
    expect(((await unknownMode.json()) as ApiErrorResponse).error).toContain('"mode"');
    const leftOutFlag = await callApi(probe, 'POST', '/api/operations/sync', { mode: 'full' });
    expect(leftOutFlag.status).toBe(400);
    expect((await callApi(probe, 'GET', '/api/search?q=budget&top=0')).status).toBe(400);
    expect((await operationState(probe)).sequence, 'nothing was started').toBe(0);
  });
});

/**
 * Any root-relative file name, deliberately not the shape the server names files in: a pattern for
 * that shape could only find files already named as expected.
 */
const PAGE_FILE_REFERENCE = /["'(](\/[\w.-]+\.[a-z0-9]+)(?=["')])/gi;

/** Follows references transitively: some chunks are imported only by other chunks. */
async function pageFilePathsOf(probe: RunningProbe): Promise<string[]> {
  const reached = new Set<string>();
  const waiting = [...(await (await fetch(`${probe.baseUrl}/`)).text()).matchAll(PAGE_FILE_REFERENCE)].map((match) => match[1]!);
  for (let filePath = waiting.pop(); filePath !== undefined; filePath = waiting.pop()) {
    if (reached.has(filePath)) continue;
    reached.add(filePath);
    const response = await fetch(probe.baseUrl + filePath);
    // A reference that is not a served file would mean the pattern is reading something else.
    expect([filePath, response.status]).toEqual([filePath, 200]);
    waiting.push(...[...(await response.text()).matchAll(PAGE_FILE_REFERENCE)].map((match) => match[1]!));
  }
  return [...reached].sort();
}

describe('the page', () => {
  let probe: RunningProbe;
  beforeAll(async () => {
    probe = await startProbe();
  });

  test('/ answers with the bundle, to any loopback client, under this server\'s headers', async () => {
    // No cookie: the page is public on loopback and carries no corpus text.
    const pageResponse = await fetch(`${probe.baseUrl}/`);
    expect(pageResponse.status).toBe(200);
    expect(pageResponse.headers.get('content-type')).toContain('text/html');
    const contentSecurityPolicy = pageResponse.headers.get('content-security-policy') ?? '';
    expect(contentSecurityPolicy).toContain('default-src \'self\'');
    expect(contentSecurityPolicy).toContain('frame-ancestors \'none\'');
    expect(pageResponse.headers.get('x-content-type-options')).toBe('nosniff');
    expect(pageResponse.headers.get('cache-control')).toBe('no-store');
    const pageHtml = await pageResponse.text();
    expect(pageHtml).toContain('<title>vkb open</title>');
    // No inline script, which is what lets the policy stay 'self'.
    expect(pageHtml).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);

    const referencedPaths = [...pageHtml.matchAll(/\s(?:src|href)="([^"]+)"/g)].map((match) => match[1]!);
    expect(referencedPaths.length).toBeGreaterThan(0);
    for (const referencedPath of referencedPaths) {
      expect(referencedPath.startsWith('/')).toBe(true);
      const assetResponse = await fetch(probe.baseUrl + referencedPath);
      expect([referencedPath, assetResponse.status]).toEqual([referencedPath, 200]);
      expect(assetResponse.headers.get('content-security-policy')).toBe(contentSecurityPolicy);
    }
  });

  /** Lazy tab chunks are named by no `<script>` in the document, so this follows the entry chunk's imports. */
  test('every lazy chunk the entry imports is served from /, after /auth, under this server\'s headers', async () => {
    const pageResponse = await fetch(`${probe.baseUrl}/`, { headers: { Cookie: probe.sessionCookie } });
    const contentSecurityPolicy = pageResponse.headers.get('content-security-policy') ?? '';
    const entryPath = /<script[^>]*\ssrc="([^"]+\.js)"/.exec(await pageResponse.text())?.[1];
    expect(entryPath, 'the page names its entry chunk').toBeDefined();
    const entrySource = await (await fetch(probe.baseUrl + entryPath!, { headers: { Cookie: probe.sessionCookie } })).text();
    const chunkPaths = [...new Set([...entrySource.matchAll(/["'](\/?[^"'\s]*chunk-[a-z0-9]+\.js)["']/g)].map((match) => match[1]!))];
    expect(chunkPaths.length, 'the entry imports a chunk per lazy tab').toBeGreaterThanOrEqual(OPEN_TAB_NAMES.length);
    for (const chunkPath of chunkPaths) {
      expect(chunkPath.startsWith('/'), `${chunkPath} is written from /, not from the directory the server started in`).toBe(true);
      const chunkResponse = await fetch(probe.baseUrl + chunkPath, { headers: { Cookie: probe.sessionCookie } });
      expect([chunkPath, chunkResponse.status]).toEqual([chunkPath, 200]);
      expect(chunkResponse.headers.get('content-type')).toContain('javascript');
      expect(chunkResponse.headers.get('content-security-policy')).toBe(contentSecurityPolicy);
      expect(chunkResponse.headers.get('x-content-type-options')).toBe('nosniff');
      expect(chunkResponse.headers.get('cache-control')).toBe('no-store');
    }
  });

  /** Bun's chunk names hash the working directory; the probes start in different ones and must agree. */
  test('two servers started in different directories name every file of the page alike', async () => {
    const startedInItsCorpus = await startProbe({ startedInCorpusDirectory: true });
    const [namesFromHere, namesFromTheCorpus] = await Promise.all([pageFilePathsOf(probe), pageFilePathsOf(startedInItsCorpus)]);
    expect(namesFromHere.length, 'the entry, the stylesheet and a chunk per lazy tab').toBeGreaterThan(OPEN_TAB_NAMES.length);
    expect(namesFromTheCorpus).toEqual(namesFromHere);
  });

  test('/favicon.ico is a 204 with no body, to any loopback client, under this server\'s headers', async () => {
    // No cookie, as for the page.
    const faviconResponse = await fetch(`${probe.baseUrl}/favicon.ico`);
    expect(faviconResponse.status).toBe(204);
    expect(await faviconResponse.text()).toBe('');
    expect(faviconResponse.headers.get('content-security-policy')).toContain('default-src \'self\'');
    expect(faviconResponse.headers.get('x-content-type-options')).toBe('nosniff');
    expect(faviconResponse.headers.get('set-cookie')).toBeNull();
  });

  test('everything else outside /api/ is a 404, and / answers GET alone', async () => {
    for (const routePath of ['/OpenPage.html', '/LabelView.js', '/dashboard.html', '/index.html', '/../.vkb/config.json', '/api']) {
      expect([routePath, (await fetch(probe.baseUrl + routePath)).status]).toEqual([routePath, 404]);
    }
    expect((await fetch(`${probe.baseUrl}/`, { method: 'POST', body: '{}' })).status).toBe(404);
  });

  test('the label routes are mounted behind the guards and answer under this server\'s headers', async () => {
    expect((await fetch(`${probe.baseUrl}/api/labels/state`)).status).toBe(401);
    const response = await callApi(probe, 'GET', '/api/labels/state');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain('default-src \'self\'');
    const state = (await response.json()) as { mode: string; tree: { name: string }[] };
    expect(state.mode).toBe('blacklist');
    expect(state.tree.map((node) => node.name)).toEqual(['Alpha', 'Beta', 'root.docx']);
  });
});

describe('the org lookup route', () => {
  /** The org tool is a heavy child process; the route must hand it the request's signal so it stops with the client. */
  test('a lookup the client gives up on aborts the signal its operation was handed', async () => {
    const probe = await startProbe();
    const lookupPath = (query: string): string => `/api/orgcharts/EXA%20organogram/lookup?q=${encodeURIComponent(query)}`;
    const outcomeOfHeldLookup = async (): Promise<unknown> =>
      ((await (await callApi(probe, 'GET', lookupPath(LOOKUP_OUTCOME_QUERY))).json()) as { heldLookupOutcome: unknown }).heldLookupOutcome;
    const clientGivesUp = new AbortController();
    const heldLookup = fetch(probe.baseUrl + lookupPath(HELD_LOOKUP_QUERY), { headers: { Cookie: probe.sessionCookie }, signal: clientGivesUp.signal }).catch(() => null);
    while (await outcomeOfHeldLookup() !== 'waiting') await Bun.sleep(10);
    clientGivesUp.abort();
    await heldLookup;
    let outcome = await outcomeOfHeldLookup();
    for (; outcome === 'waiting'; outcome = await outcomeOfHeldLookup()) await Bun.sleep(20);
    expect(outcome).toBe('aborted');
  });
});

describe('reading writes nothing', () => {
  test('every GET route, the page and the exchange leave the working directory untouched', async () => {
    const probe = await startProbe();
    const getRoutes = OPEN_API_ROUTES.filter((route) => route.method === 'GET');
    expect(getRoutes.length, 'the sweep has routes to sweep').toBeGreaterThanOrEqual(14);
    // Size and mtime rather than names, so a file rewritten at the same length fails.
    const before = await snapshotDirectory(probe.corpusDirectory);
    for (const route of getRoutes) {
      const response = await callApi(probe, 'GET', routeCaseFor(route).requestPath);
      expect([routeKeyOf(route), response.status]).toEqual([routeKeyOf(route), 200]);
    }
    for (const pagePath of ['/', '/auth', `/auth?token=${probe.bootstrapToken}`, '/nowhere', '/favicon.ico']) await fetch(probe.baseUrl + pagePath, { redirect: 'manual' });
    expect(await snapshotDirectory(probe.corpusDirectory)).toEqual(before);
  });
});

describe('an operation refuses by throwing, and the route answers with its status', () => {
  const routesThatRunAnOperation = OPEN_API_ROUTES.filter((route) => route.kind === 'read' || route.kind === 'action' || route.kind === 'operation');

  test('a refusal thrown by any operation is that route\'s answer, and the server lives on', async () => {
    const probe = await startProbe({ refusalStatus: 422 });
    expect(routesThatRunAnOperation.length, 'the sweep has routes to sweep').toBeGreaterThanOrEqual(20);
    for (const route of routesThatRunAnOperation) {
      const routeCase = routeCaseFor(route);
      const body = routeCase.body ? await routeCase.body(probe) : undefined;
      const response = await callApi(probe, route.method, routeCase.requestPath, body);
      expect([routeKeyOf(route), response.status]).toEqual([routeKeyOf(route), 422]);
      expect(((await response.json()) as ApiErrorResponse).error).toStartWith('The fake refused ');
    }
    const state = await operationState(probe);
    expect(state.running).toBe(false);
    expect(state.outcome).toEqual({ ok: false, error: 'The fake refused installModel.' });
    expect(probe.probeProcess.exitCode).toBeNull();
  });

  test('a refusal carrying a status that is not an error is answered as the internal error it is', async () => {
    const probe = await startProbe({ refusalStatus: 200 });
    const response = await callApi(probe, 'GET', '/api/status');
    expect(response.status).toBe(500);
    expect(((await response.json()) as ApiErrorResponse).error).toContain('vkb open');
  });

  test('a refusal\'s message is redacted before it reaches the response, and in the operation state too', async () => {
    const secretPath = '/Users/alex.example/Secret Corpus/01 - Sources';
    const probe = await startProbe({
      refusalStatus:   422,
      refusalMessage:  `Could not read ${secretPath}/Alpha/one.docx: permission denied.`,
      redactSubstring: secretPath,
    });
    const response = await callApi(probe, 'POST', '/api/operations/render', { path: 'Alpha/one.docx' });
    expect(response.status).toBe(422);
    const body = (await response.json()) as ApiErrorResponse;
    expect(body.error).not.toContain(secretPath);
    expect(body.error).toBe('Could not read <source "mount">/Alpha/one.docx: permission denied.');
    const state = await operationState(probe);
    expect(state.outcome).toEqual({ ok: false, error: 'Could not read <source "mount">/Alpha/one.docx: permission denied.' });
  });
});

describe('one mutating operation at a time', () => {
  test('two concurrent starts: the second is refused with a 409 naming the first, and so is everything that would change the corpus', async () => {
    const probe = await startProbe({ operationDelayMilliseconds: 1500 });
    const labelsBefore = await labelsOnDisk(probe);
    const commitPreview = await previewFingerprintFor(probe, UNCHANGED_STAGED_STATE);

    const [firstStart, secondStart] = await Promise.all([
      callApi(probe, 'POST', '/api/operations/sync', { mode: 'full', acceptDeletions: false }),
      (async () => {
        // Admission is synchronous, so the first request only has to have reached it.
        await Bun.sleep(100);
        return callApi(probe, 'POST', '/api/operations/index', {});
      })(),
    ]);
    expect(firstStart.status).toBe(202);
    expect(await firstStart.json()).toEqual({ name: 'sync', sequence: 1 });
    expect(secondStart.status).toBe(409);
    const refusal = (await secondStart.json()) as ApiErrorResponse;
    expect(refusal.runningOperation).toBe('sync');
    expect(refusal.error).toContain('sync is running');

    const refusedWhileSyncing: [string, string, unknown][] = [
      ['POST', '/api/operations/extract-all', {}],
      ['POST', '/api/worklist/checkpoint', {}],
      ['POST', '/api/sources', { kind: 'folder', path: '/tmp/example-source', mount: 'Strategie' }],
      ['DELETE', '/api/sources?mount=Strategie', undefined],
      ['POST', '/api/config', { key: 'corpus_name', value: 'VWO' }],
      ['POST', '/api/shutdown', {}],
    ];
    for (const [method, routePath, body] of refusedWhileSyncing) {
      const response = await callApi(probe, method, routePath, body);
      expect([method, routePath, response.status]).toEqual([method, routePath, 409]);
      expect(((await response.json()) as ApiErrorResponse).runningOperation).toBe('sync');
    }
    const commit = await callApi(probe, 'POST', '/api/labels/commit', { ...UNCHANGED_STAGED_STATE, ...commitPreview });
    expect(commit.status).toBe(409);
    expect(((await commit.json()) as ApiErrorResponse).error).toContain('sync');
    expect(await labelsOnDisk(probe)).toEqual(labelsBefore);
    expect((await callApi(probe, 'GET', '/api/status')).status).toBe(200);

    const running = await operationState(probe);
    expect(running).toMatchObject({
      running: true, name: 'sync', sequence: 1, stage: 'runSync stage', completed: 1, total: 2, outcome: null,
    });
    expect(running.log).toEqual(['runSync started']);

    const finished = await waitUntilIdle(probe);
    expect(finished).toMatchObject({
      running: false, name: 'sync', sequence: 1, stage: null, outcome: { ok: true },
    });
    expect(finished.log).toEqual(['runSync started', 'runSync finished']);
    expect((await callApi(probe, 'POST', '/api/operations/index', {})).status).toBe(202);
  });

  test('an action that changes the corpus holds it for as long as it runs: an operation started meanwhile is refused naming the action', async () => {
    const probe = await startProbe({ actionDelayMilliseconds: 800 });
    const slowActions: [string, string, string, unknown][] = [
      ['setting the review checkpoint', 'POST', '/api/worklist/checkpoint', {}],
      ['adding a source', 'POST', '/api/sources', { kind: 'folder', path: '/tmp/example-source', mount: 'Strategie' }],
      ['removing a source', 'DELETE', '/api/sources?mount=Strategie', undefined],
      ['setting a config key', 'POST', '/api/config', { key: 'corpus_name', value: 'VWO' }],
    ];
    for (const [action, method, routePath, body] of slowActions) {
      const actionResponse = callApi(probe, method, routePath, body);
      // Long enough for the action to be admitted; far short of its end.
      await Bun.sleep(150);
      const syncDuringAction = await callApi(probe, 'POST', '/api/operations/sync', { mode: 'full', acceptDeletions: false });
      expect([action, syncDuringAction.status]).toEqual([action, 409]);
      const refusal = (await syncDuringAction.json()) as ApiErrorResponse;
      expect(refusal.error).toBe(`${action} is in progress, so sync was not started. Wait for it to finish, then start sync again.`);
      // Not an operation, so named in the sentence alone.
      expect(refusal.runningOperation).toBeUndefined();
      expect((await callApi(probe, 'POST', '/api/config', { key: 'corpus_name', value: 'Example Agency' })).status).toBe(409);
      expect((await callApi(probe, 'POST', '/api/shutdown', {})).status).toBe(409);
      expect([action, (await actionResponse).status]).toEqual([action, 200]);
    }
    expect((await operationState(probe)).running).toBe(false);
    expect((await callApi(probe, 'POST', '/api/operations/index', {})).status).toBe(202);
  });

  test('an accepted shutdown refuses whatever arrives between its answer and the stop', async () => {
    const probe = await startProbe();
    expect((await callApi(probe, 'POST', '/api/shutdown', {})).status).toBe(200);
    // Inside the delay before the stop, so the page still gets its answer.
    const syncAfterShutdown = await callApi(probe, 'POST', '/api/operations/sync', { mode: 'full', acceptDeletions: false });
    expect(syncAfterShutdown.status).toBe(409);
    expect(((await syncAfterShutdown.json()) as ApiErrorResponse).error).toBe('The server is stopping, so sync was not started.');
    const configAfterShutdown = await callApi(probe, 'POST', '/api/config', { key: 'corpus_name', value: 'VWO' });
    expect(configAfterShutdown.status).toBe(409);
    expect(((await configAfterShutdown.json()) as ApiErrorResponse).error).toContain('The server is stopping');
    expect(await probe.probeProcess.exited).toBe(0);
  });

  test('a label commit runs under the registry as label-commit: its stage is polled, and a sync waits for it', async () => {
    const probe = await startProbe({ labelPipelineDelayMilliseconds: 1500 });
    const stagedState = { ...UNCHANGED_STAGED_STATE, reliability: { Alpha: 0.5 } };
    const commit = callApi(probe, 'POST', '/api/labels/commit', { ...stagedState, ...(await previewFingerprintFor(probe, stagedState)) });

    let duringCommit: OperationState | null = null;
    for (let attempt = 0; attempt < 80; attempt++) {
      duringCommit = await operationState(probe);
      if (duringCommit.stage === 'Rebuilding the search index') break;
      await Bun.sleep(25);
    }
    expect(duringCommit).toMatchObject({
      running: true, name: 'label-commit', stage: 'Rebuilding the search index', completed: 3, total: 7,
    });
    const syncDuringCommit = await callApi(probe, 'POST', '/api/operations/sync', { mode: 'full', acceptDeletions: false });
    expect(syncDuringCommit.status).toBe(409);
    expect(((await syncDuringCommit.json()) as ApiErrorResponse).runningOperation).toBe('label-commit');

    const commitResponse = await commit;
    expect(commitResponse.status).toBe(200);
    expect(((await commitResponse.json()) as { pipelineRan: boolean }).pipelineRan).toBe(true);
    const afterCommit = await operationState(probe);
    expect(afterCommit).toMatchObject({ running: false, name: 'label-commit', outcome: { ok: true } });
    expect(((await labelsOnDisk(probe)) as { reliability: unknown }).reliability).toEqual({ Alpha: 0.5 });
  });
});
