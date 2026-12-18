/**
 * The local server behind `vkb open`: the page, its session, and every route the page calls.
 *
 * Loopback is not a trust boundary on a shared desktop — other accounts and other tabs can reach the
 * port — so every `/api/` call needs a session. The opened URL carries a bootstrap token (visible in
 * argv and history) that buys only a port-scoped `HttpOnly`, `SameSite=Strict` cookie, and is retired
 * once the cookie works. A request that changes anything must declare JSON (which a cross-site form
 * cannot send) and positively prove same-origin, so the check fails closed. Every GET writes nothing,
 * and every refusal is thrown, never exited on.
 */
import { createHash }                              from 'crypto';
import { extname, join }                           from 'path';
import type { BuildArtifact, Server }              from 'bun';
import { createLabelRoutes, type LabelCommitGate } from '../../corpus/label/server/LabelRoutes';
import { toPosixPath }                             from '../../platform/Platform';
import { LIB_ROOT, TOOL_ROOT }                     from '../../platform/ToolRoot';
import {
  OperationRefusal,
  parseAddSourceRequest,
  parseCoverageRequest,
  parseDocumentFactsRequest,
  parseEmbedInstallRequest,
  parseEmptyRequest,
  parseLintRequest,
  parseOpenDocumentRequest,
  parseOrgchartLookupRequest,
  parseRemoveSourceRequest,
  parseRenderRequest,
  parseSearchRequest,
  parseSetConfigRequest,
  parseSyncRequest,
  type ApiErrorResponse,
  type ConfigResponse,
  type OpenOperations,
  type OperationCompletion,
  type OperationName,
  type OperationProgressReporter,
  type ShutdownResponse
} from '../Contracts';
import { createOperationRegistry, describeCorpusHolder, OperationBusyRefusal } from './OperationRegistry';
import { LocalSessionUtil }                                                    from './util/LocalSessionUtil';

// What the caller supplies, and what it gets back

export interface OpenServerOptions {
  operations:  OpenOperations;
  /** Absent or 0 asks the OS for a free port; pass a number to pin one. */
  port?:       number;
  /** Applied to the operation log and to every refusal's message, so a quoted source path never reaches the page. */
  redactText?: (text: string) => string;
}

export interface RunningOpenServer {
  port:         number;
  origin:       string;
  bootstrapUrl: string;
  /** Read back off the listening socket rather than restated, so loopback can be asserted against the bind. */
  hostname:     string;
  stop(): void;
  stopped:      Promise<void>;
  isStopped(): boolean;
  /**
   * Builds the page in process and rejects with `OpenPageBuildError` when it does not build. It sends
   * no request to itself: a self-fetch would go through `HTTP_PROXY`, which does not exempt 127.0.0.1.
   */
  preparePage(): Promise<void>;
}

// The route table

/**
 * `read` writes nothing whatever its method; `action` changes something and holds the corpus-wide
 * lock until it answers; `operation` is started through the registry and answered at once.
 */
export type OpenApiRouteKind = 'read' | 'action' | 'operation' | 'labels' | 'registry' | 'shutdown';

export interface OpenApiRoute {
  method: 'GET' | 'POST' | 'DELETE';
  /** A `:name` segment matches one non-empty path segment, percent-decoded. */
  path:   string;
  kind:   OpenApiRouteKind;
}

/** Exported so the spec sweeps the routes that exist; the handler table is typed against it. */
export const OPEN_API_ROUTES = [
  { method: 'GET', path: '/api/session', kind: 'read' },
  { method: 'GET', path: '/api/corpus', kind: 'read' },
  { method: 'GET', path: '/api/search', kind: 'read' },
  { method: 'GET', path: '/api/documents', kind: 'read' },
  { method: 'POST', path: '/api/documents/open', kind: 'action' },
  { method: 'GET', path: '/api/worklist', kind: 'read' },
  { method: 'POST', path: '/api/worklist/checkpoint', kind: 'action' },
  { method: 'GET', path: '/api/lint', kind: 'read' },
  { method: 'GET', path: '/api/status', kind: 'read' },
  { method: 'POST', path: '/api/coverage', kind: 'read' },
  { method: 'GET', path: '/api/glossary', kind: 'read' },
  { method: 'GET', path: '/api/labels/state', kind: 'labels' },
  { method: 'POST', path: '/api/labels/preview', kind: 'labels' },
  { method: 'POST', path: '/api/labels/commit', kind: 'labels' },
  { method: 'GET', path: '/api/sources', kind: 'read' },
  { method: 'POST', path: '/api/sources', kind: 'action' },
  { method: 'DELETE', path: '/api/sources', kind: 'action' },
  { method: 'GET', path: '/api/orgcharts', kind: 'read' },
  { method: 'GET', path: '/api/orgcharts/:mount/lookup', kind: 'read' },
  { method: 'GET', path: '/api/config', kind: 'read' },
  { method: 'POST', path: '/api/config', kind: 'action' },
  { method: 'POST', path: '/api/operations/sync', kind: 'operation' },
  { method: 'POST', path: '/api/operations/index', kind: 'operation' },
  { method: 'POST', path: '/api/operations/extract-all', kind: 'operation' },
  { method: 'POST', path: '/api/operations/render', kind: 'operation' },
  { method: 'POST', path: '/api/operations/embed-install', kind: 'operation' },
  { method: 'GET', path: '/api/operation', kind: 'registry' },
  { method: 'POST', path: '/api/shutdown', kind: 'shutdown' },
] as const satisfies readonly OpenApiRoute[];

type RouteKeyOf<Route> = Route extends { method: infer Method extends string; path: infer Path extends string } ? `${Method} ${Path}` : never;
type OpenApiRouteKey = RouteKeyOf<(typeof OPEN_API_ROUTES)[number]>;

type RouteHandler = (request: Request, requestUrl: URL, pathParameters: Record<string, string>) => Promise<Response>;

function matchRoutePath(pattern: string, pathname: string): Record<string, string> | null {
  const patternSegments = pattern.split('/');
  const pathSegments = pathname.split('/');
  if (patternSegments.length !== pathSegments.length) return null;
  const pathParameters: Record<string, string> = {};
  for (let segmentIndex = 0; segmentIndex < patternSegments.length; segmentIndex++) {
    const patternSegment = patternSegments[segmentIndex]!;
    const pathSegment = pathSegments[segmentIndex]!;
    if (!patternSegment.startsWith(':')) {
      if (patternSegment !== pathSegment) return null;
      continue;
    }
    let decodedSegment: string;
    try {
      decodedSegment = decodeURIComponent(pathSegment);
    } catch {
      return null;
    }
    if (!decodedSegment) return null;
    pathParameters[patternSegment.slice(1)] = decodedSegment;
  }
  return pathParameters;
}

// Responses

/**
 * Sent with every response. `default-src 'self'` forbids every outbound load, since a corpus filename
 * is untrusted text; `frame-ancestors 'none'` stops clickjacking; `Referrer-Policy` keeps the bootstrap
 * URL's credential from being quoted.
 */
const SHARED_SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': 'default-src \'self\'; base-uri \'none\'; form-action \'none\'; frame-ancestors \'none\'',
  'X-Content-Type-Options':  'nosniff',
  'Referrer-Policy':         'no-referrer',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type':  'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SHARED_SECURITY_HEADERS,
    },
  });
}

function errorResponse(status: number, body: ApiErrorResponse): Response {
  return jsonResponse(body, status);
}

/** A response the label routes built, with this server's headers added. */
function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SHARED_SECURITY_HEADERS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** An error whose message is safe for the browser. */
class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// The session

/**
 * Completed by the bound port: cookies have no port scope, so two `vkb open` servers on 127.0.0.1
 * under one name would overwrite each other's session.
 */
const SESSION_COOKIE_NAME_STEM = 'vkb_open_session';

/** The header form of the same credential, for a client with no cookie jar. */
const SESSION_TOKEN_HEADER = 'X-Vkb-Open-Token';

/** Not `/`, which is the page. */
const BOOTSTRAP_EXCHANGE_PATHNAME = '/auth';

/** Answered with an empty 204, since the policy forbids a `data:` icon and a 404 would log in the console. */
const FAVICON_PATHNAME = '/favicon.ico';

/** Resolving `stopped` inline would race the process's teardown against the shutdown response itself. */
const SHUTDOWN_DELAY_MILLISECONDS = 150;

// The page

/** Read by the bundler, so nothing type-checks this path; the spec's fetch of `/` is the check. */
const OPEN_PAGE_ENTRY = join(LIB_ROOT, 'ui', 'web', 'OpenPage.html');

/** Its messages go to the terminal, never to the browser. */
export class OpenPageBuildError extends Error {}

const UNRESOLVED_PAGE_DEPENDENCY_PATTERN = /Could not resolve: "(?:react|react-dom)(?:\/[^"]*)?"/;

/** Names the checkout when `react` is not installed, since `vkb open` runs from a corpus. Installs nothing. */
export function pageBuildFailureMessage(buildMessages: readonly string[]): string {
  if (buildMessages.some((buildMessage) => UNRESOLVED_PAGE_DEPENDENCY_PATTERN.test(buildMessage))) {
    return `the page's dependencies are not installed — run \`bun install\` in the vkb checkout (${TOOL_ROOT}), then start \`vkb open\` again`;
  }
  return `the page did not build:\n${buildMessages.join('\n')}`;
}

interface BuiltPageFile {
  body:        string | Uint8Array;
  contentType: string;
}

interface BuiltOpenPage {
  page:            BuiltPageFile;
  /** Keyed by the pathname the page refers to each file by. */
  filesByPathname: Map<string, BuiltPageFile>;
}

interface BundlerOutput {
  /** Relative to `/`: `chunk-j842nkw3.js`, `OpenPage.html`. */
  path:        string;
  kind:        BuildArtifact['kind'];
  contentType: string;
  content:     string | Uint8Array;
}

const TEXT_CONTENT_TYPE_PATTERN = /^text\/|javascript|json|svg/;

/** 64 bits of digest. */
const CONTENT_NAME_DIGEST_CHARACTERS = 16;

/** The `[hash]` in `chunk-[hash].js`, which Bun's module-preload table also writes on its own as a quoted key. */
const BUNDLER_NAME_HASH_PATTERN = /-([a-z0-9]+)\.[^./]+$/;

function digestOf(...parts: (string | Uint8Array)[]): string {
  const hasher = createHash('sha256');
  for (const part of parts) hasher.update(part).update('\0');
  return hasher.digest('hex');
}

function escapeForRegularExpression(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isTheDocument(output: BundlerOutput): boolean {
  return output.kind === 'entry-point' && output.path.endsWith('.html');
}

/**
 * Renames every file but the document after its content, rewriting every reference. Bun's chunk names
 * also hash the working directory, and `vkb open` runs from each corpus, so a page loaded before a
 * restart would ask for chunks that no longer exist.
 *
 * A file is referred to by its path, or by its bare bundler hash as a quoted preload key; both
 * spellings are rewritten.
 *
 * Files import each other in cycles, so a file's own digest is taken with every other name blanked;
 * its name digests its own, those of the files it refers to in order, and the whole build's — so any
 * change renames every file. Identical files get an ordinal suffix in output order.
 */
function renamedAfterTheirContent(outputs: readonly BundlerOutput[]): BundlerOutput[] {
  const renamablePaths = outputs.filter((output) => !isTheDocument(output)).map((output) => output.path);
  if (!renamablePaths.length) return [...outputs];
  const pathBySpelling = new Map<string, string>();
  for (const renamablePath of renamablePaths) {
    pathBySpelling.set(renamablePath, renamablePath);
    const bundlerHash = BUNDLER_NAME_HASH_PATTERN.exec(renamablePath)?.[1];
    if (bundlerHash) pathBySpelling.set(bundlerHash, renamablePath);
  }
  // Longest first, so a name that extends another is still matched whole.
  const referenceAlternatives = [...pathBySpelling.keys()].sort((a, b) => b.length - a.length).map((spelling) =>
    (pathBySpelling.get(spelling) === spelling ? escapeForRegularExpression(spelling) : `(?<=["'])${escapeForRegularExpression(spelling)}(?=["'])`));
  const referencePattern = new RegExp(referenceAlternatives.join('|'), 'g');
  const referencesIn = (output: BundlerOutput): string[] =>
    (typeof output.content === 'string' ? [...output.content.matchAll(referencePattern)].map((match) => pathBySpelling.get(match[0])!) : []);
  const ownDigests = new Map(outputs.map((output) => [
    output.path,
    digestOf(typeof output.content === 'string' ? output.content.replace(referencePattern, '\0') : output.content),
  ]));
  const structuralDigests = new Map(outputs.map((output) => [
    output.path,
    digestOf(ownDigests.get(output.path) ?? '', ...referencesIn(output).map((referencedPath) => ownDigests.get(referencedPath) ?? '')),
  ]));
  const buildDigest = digestOf(...[...structuralDigests.values()].sort());

  const newNames = new Map<string, string>();
  const namesTaken = new Set<string>();
  for (const bundlerPath of renamablePaths) {
    const nameStem = `chunk-${digestOf(buildDigest, structuralDigests.get(bundlerPath) ?? '').slice(0, CONTENT_NAME_DIGEST_CHARACTERS)}`;
    const extension = extname(bundlerPath);
    let newName = `${nameStem}${extension}`;
    for (let ordinal = 2; namesTaken.has(newName); ordinal += 1) newName = `${nameStem}-${ordinal}${extension}`;
    namesTaken.add(newName);
    newNames.set(bundlerPath, newName);
  }
  const replacementFor = (spelling: string): string => {
    const bundlerPath = pathBySpelling.get(spelling);
    const newName = bundlerPath === undefined ? undefined : newNames.get(bundlerPath);
    if (newName === undefined) return spelling;
    return spelling === bundlerPath ? newName : newName.slice(0, -extname(newName).length);
  };
  return outputs.map((output) => ({
    ...output,
    path:    newNames.get(output.path) ?? output.path,
    content: typeof output.content === 'string' ? output.content.replace(referencePattern, replacementFor) : output.content,
  }));
}

async function buildOpenPage(): Promise<BuiltOpenPage> {
  const build = await Bun.build({
    entrypoints: [OPEN_PAGE_ENTRY],
    target:      'browser',
    minify:      true,
    publicPath:  '/',
    // One chunk per `React.lazy` tab.
    splitting:   true,
    // React picks its production build from this.
    define:      { 'process.env.NODE_ENV': '"production"' },
    throw:       false,
  });
  if (!build.success) throw new OpenPageBuildError(pageBuildFailureMessage(build.logs.map((buildMessage) => String(buildMessage))));
  const outputs = await Promise.all(build.outputs.map(async (output): Promise<BundlerOutput> => ({
    path:        toPosixPath(output.path).replace(/^\.\//, ''),
    kind:        output.kind,
    contentType: output.type,
    content:     TEXT_CONTENT_TYPE_PATTERN.test(output.type) ? await output.text() : new Uint8Array(await output.arrayBuffer()),
  })));
  let page: BuiltPageFile | null = null;
  const filesByPathname = new Map<string, BuiltPageFile>();
  for (const output of renamedAfterTheirContent(outputs)) {
    const file: BuiltPageFile = { body: output.content, contentType: output.contentType };
    if (isTheDocument(output)) page = file;
    else filesByPathname.set(`/${output.path}`, file);
  }
  if (!page) throw new OpenPageBuildError('The build of the page produced no HTML document.');
  return { page, filesByPathname };
}

/** No caching: over loopback the bytes cost nothing, and a stale script is a confusing bug. */
function builtPageFileResponse(file: BuiltPageFile): Response {
  return new Response(file.body, { headers: { 'Content-Type': file.contentType, 'Cache-Control': 'no-store', ...SHARED_SECURITY_HEADERS }, });
}

// The server

export async function startOpenServer(options: OpenServerOptions): Promise<RunningOpenServer> {
  const { operations } = options;
  const redactText = options.redactText ?? ((text: string): string => text);
  const registry = createOperationRegistry({ redactText });

  /**
   * Two credentials: the bootstrap is exposed through argv, history and `Referer` and buys only the
   * session token, which never appears in a URL.
   */
  const bootstrapToken = crypto.randomUUID();
  const sessionToken = crypto.randomUUID();
  /**
   * Retired once the cookie is seen working, not on first use, so a browser refusing the cookie can
   * retry the original address.
   */
  let bootstrapTokenIsSpent = false;

  let resolveStopped: () => void = () => {};
  const stopped = new Promise<void>((resolve) => {
    resolveStopped = resolve;
  });
  let hasStopped = false;
  let stopServer: () => void = () => {};

  let listeningPort = 0;

  /** Set with `listeningPort`, before any request can arrive. */
  let sessionCookieName = '';

  let pageBuild: Promise<BuiltOpenPage> | null = null;

  /** Built on first request and held; a failed build is retried next time. */
  function builtOpenPage(): Promise<BuiltOpenPage> {
    if (pageBuild === null) {
      const attempt = buildOpenPage();
      pageBuild = attempt;
      attempt.catch(() => {
        if (pageBuild === attempt) pageBuild = null;
      });
    }
    return pageBuild;
  }

  /** Registered as the `label-commit` operation so a commit and a sync can never overlap. */
  const commitGate: LabelCommitGate = {
    begin() {
      const admission = registry.begin('label-commit');
      if (!admission.admitted) return { granted: false, runningOperationName: describeCorpusHolder(admission.holder) };
      const { run } = admission;
      return {
        granted:         true,
        reportProgress:  (report) => run.reportProgress({ stage: report.stage, completed: report.completed ?? null, total: report.total ?? null }),
        // Past the console patch: these failures quote filesystem paths, and the page shows the log.
        writeToTerminal: (...values) => registry.writeToTerminal(...values),
        finish:          (outcome) => run.finish(outcome),
      };
    },
  };
  const labelRoutes = createLabelRoutes({ runPipeline: operations.runLabelPipeline, commitGate });

  async function readJsonBody(request: Request): Promise<unknown> {
    try {
      return await request.json();
    } catch {
      throw new HttpError(400, 'The request body is not valid JSON.');
    }
  }

  async function startOperation(
    name: OperationName,
    work: (reportProgress: OperationProgressReporter) => Promise<OperationCompletion>,
  ): Promise<Response> {
    return jsonResponse(await registry.start(name, work), 202);
  }

  const routeHandlers: Record<OpenApiRouteKey, RouteHandler> = {
    'GET /api/session':         async () => jsonResponse(await operations.session()),
    'GET /api/corpus':          async () => jsonResponse(await operations.corpusPayload()),
    'GET /api/search':          async (_request, requestUrl) => jsonResponse(await operations.search(parseSearchRequest(requestUrl.searchParams))),
    'GET /api/documents':       async (_request, requestUrl) => jsonResponse(await operations.documentFacts(parseDocumentFactsRequest(requestUrl.searchParams).path)),
    'POST /api/documents/open': async (request) => {
      const { path } = parseOpenDocumentRequest(await readJsonBody(request));
      return jsonResponse(await operations.openDocument(path), 202);
    },
    'GET /api/worklist':             async () => jsonResponse(await operations.worklistDocument()),
    'POST /api/worklist/checkpoint': async (request) => {
      parseEmptyRequest(await readJsonBody(request), 'POST /api/worklist/checkpoint');
      // Held for the whole check, so a sync cannot change the corpus the gate has just passed.
      return jsonResponse(await registry.hold('setting the review checkpoint', () => operations.checkpointWorklist()));
    },
    'GET /api/lint':      async (_request, requestUrl) => jsonResponse(await operations.lintReport(parseLintRequest(requestUrl.searchParams).subfolder)),
    'GET /api/status':    async () => jsonResponse(await operations.statusFacts()),
    'POST /api/coverage': async (request) => {
      const { text, ...reportOptions } = parseCoverageRequest(await readJsonBody(request));
      return jsonResponse(await operations.coverageReport(text, reportOptions));
    },
    'GET /api/glossary':        async () => jsonResponse(await operations.glossaryEntries()),
    'GET /api/labels/state':    async (request) => withSecurityHeaders(await labelRoutes.state(request)),
    'POST /api/labels/preview': async (request) => withSecurityHeaders(await labelRoutes.preview(request)),
    'POST /api/labels/commit':  async (request) => withSecurityHeaders(await labelRoutes.commit(request)),
    'GET /api/sources':         async () => jsonResponse(await operations.sourceList()),
    'POST /api/sources':        async (request) => {
      const addSourceRequest = parseAddSourceRequest(await readJsonBody(request));
      return jsonResponse(await registry.hold('adding a source', () => operations.addSource(addSourceRequest)));
    },
    'DELETE /api/sources': async (_request, requestUrl) => {
      const { mount, purge } = parseRemoveSourceRequest(requestUrl.searchParams);
      return jsonResponse(await registry.hold('removing a source', () => operations.removeSource(mount, purge)));
    },
    'GET /api/orgcharts':               async () => jsonResponse(await operations.describeOrgcharts()),
    'GET /api/orgcharts/:mount/lookup': async (request, requestUrl, pathParameters) => {
      const { mount, query } = parseOrgchartLookupRequest(pathParameters['mount'] ?? '', requestUrl.searchParams);
      return jsonResponse(await operations.lookupPerson(mount, query, request.signal));
    },
    'GET /api/config': async () => {
      const [view, embedding] = await Promise.all([operations.configView(), operations.embedStatus()]);
      const configResponse: ConfigResponse = { ...view, embedding };
      return jsonResponse(configResponse);
    },
    'POST /api/config': async (request) => {
      const { key, value } = parseSetConfigRequest(await readJsonBody(request));
      return jsonResponse(await registry.hold('setting a config key', () => operations.setConfigKey(key, value)));
    },
    'POST /api/operations/sync': async (request) => {
      const syncRequest = parseSyncRequest(await readJsonBody(request));
      return startOperation('sync', (reportProgress) => operations.runSync(syncRequest, reportProgress));
    },
    'POST /api/operations/index': async (request) => {
      parseEmptyRequest(await readJsonBody(request), 'POST /api/operations/index');
      return startOperation('index', (reportProgress) => operations.rebuildDerivedArtifacts(reportProgress));
    },
    'POST /api/operations/extract-all': async (request) => {
      parseEmptyRequest(await readJsonBody(request), 'POST /api/operations/extract-all');
      return startOperation('extract-all', (reportProgress) => operations.extractAll(reportProgress));
    },
    'POST /api/operations/render': async (request) => {
      const { path } = parseRenderRequest(await readJsonBody(request));
      return startOperation('render', (reportProgress) => operations.renderDocument(path, reportProgress));
    },
    'POST /api/operations/embed-install': async (request) => {
      const { model } = parseEmbedInstallRequest(await readJsonBody(request));
      return startOperation('embed-install', (reportProgress) => operations.installModel(model, reportProgress));
    },
    'GET /api/operation': async () => jsonResponse(registry.state()),
    'POST /api/shutdown': async (request) => {
      parseEmptyRequest(await readJsonBody(request), 'POST /api/shutdown');
      // Refused while anything holds the corpus; once accepted the registry refuses every start and hold,
      // so nothing can begin between the answer and the stop.
      registry.beginStopping('stopping the server');
      setTimeout(stopServer, SHUTDOWN_DELAY_MILLISECONDS);
      const shutdownResponse: ShutdownResponse = { stopping: true };
      return jsonResponse(shutdownResponse);
    },
  };

  /**
   * Any token is redirected away, valid or not, so the address bar never keeps a credential; only an
   * unspent match buys a cookie. The target has no query, so a refused token cannot loop.
   */
  function exchangeBootstrapToken(requestUrl: URL): Response {
    const offeredBootstrapToken = LocalSessionUtil.bootstrapTokenOfferedIn(requestUrl);
    const headers: Record<string, string> = { Location: '/', 'Cache-Control': 'no-store', ...SHARED_SECURITY_HEADERS };
    if (offeredBootstrapToken !== null && !bootstrapTokenIsSpent && LocalSessionUtil.tokensMatch(offeredBootstrapToken, bootstrapToken)) {
      headers['Set-Cookie'] = LocalSessionUtil.sessionCookieHeaderValue(sessionCookieName, sessionToken);
    }
    return new Response(null, { status: 303, headers });
  }

  /** The cookie or the session header — never the bootstrap token, so reading `ps` is not a way in. */
  function assertApiRequestIsAuthenticated(request: Request): void {
    // Every cookie under this name: another loopback program can plant one ahead of ours.
    const cookieTokens = LocalSessionUtil.readSessionCookieValues(request.headers.get('Cookie'), sessionCookieName);
    if (cookieTokens.some((cookieToken) => LocalSessionUtil.tokensMatch(cookieToken, sessionToken))) {
      bootstrapTokenIsSpent = true;
      return;
    }
    const headerToken = request.headers.get(SESSION_TOKEN_HEADER) ?? '';
    if (headerToken.length > 0 && LocalSessionUtil.tokensMatch(headerToken, sessionToken)) return;
    throw new HttpError(401, 'This request did not carry this session\'s credential. Open the address `vkb open` printed, so the browser can pick up its session.');
  }

  /**
   * `Origin` and `Sec-Fetch-Site` cannot be written by page script. A read passes when both are absent
   * (a hostile page cannot read the reply; `curl` can debug), but a mutation must prove same-origin,
   * because a cross-site `<form enctype="text/plain">` POST is a simple request no preflight refuses.
   */
  function assertApiRequestIsSameOrigin(request: Request, isMutating: boolean): void {
    const declaredOrigin = request.headers.get('Origin');
    // Host and port: another loopback server shares this cookie jar.
    const originIsOurs = LocalSessionUtil.originIsThisServer(declaredOrigin, listeningPort);
    if (declaredOrigin !== null && !originIsOurs) throw new HttpError(403, 'This request came from another origin.');
    const fetchSite = request.headers.get('Sec-Fetch-Site');
    // "none" is a navigation the person started, which no /api/ call is.
    if (fetchSite !== null && fetchSite !== 'same-origin') throw new HttpError(403, 'This request was not made by this server\'s own page.');
    if (!isMutating || originIsOurs || fetchSite === 'same-origin') return;
    throw new HttpError(403, 'This request proved no origin, so it was refused. A request that changes anything must come from this server\'s own page.');
  }

  async function handleApiRequest(request: Request, requestUrl: URL): Promise<Response> {
    const isMutating = request.method !== 'GET' && request.method !== 'HEAD';
    assertApiRequestIsAuthenticated(request);
    assertApiRequestIsSameOrigin(request, isMutating);
    // A type a cross-site form cannot send, demanded even of a bodiless `DELETE`.
    if (isMutating && !LocalSessionUtil.declaresJsonBody(request.headers.get('Content-Type'))) {
      throw new HttpError(415, 'A request that changes anything must send a JSON body with Content-Type: application/json.');
    }
    for (const route of OPEN_API_ROUTES) {
      if (route.method !== request.method) continue;
      const pathParameters = matchRoutePath(route.path, requestUrl.pathname);
      if (pathParameters === null) continue;
      const routeKey = `${route.method} ${route.path}` as OpenApiRouteKey;
      return await routeHandlers[routeKey](request, requestUrl, pathParameters);
    }
    throw new HttpError(404, `No such API route: ${request.method} ${requestUrl.pathname}.`);
  }

  async function handleRequest(request: Request): Promise<Response> {
    const requestUrl = new URL(request.url);
    const routePath = requestUrl.pathname;
    if (routePath.startsWith('/api/')) return await handleApiRequest(request, requestUrl);
    if (request.method !== 'GET' && request.method !== 'HEAD') return errorResponse(404, { error: 'Not found.' });
    if (routePath === BOOTSTRAP_EXCHANGE_PATHNAME) return exchangeBootstrapToken(requestUrl);
    if (routePath === FAVICON_PATHNAME) return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store', ...SHARED_SECURITY_HEADERS } });
    const builtPage = await builtOpenPage();
    if (routePath === '/') return builtPageFileResponse(builtPage.page);
    const file = builtPage.filesByPathname.get(routePath);
    if (file) return builtPageFileResponse(file);
    return errorResponse(404, { error: 'Not found.' });
  }

  const server: Server<undefined> = Bun.serve({
    // Never 0.0.0.0: this process deletes files and rewrites a corpus.
    hostname:    '127.0.0.1',
    port:        options.port ?? 0,
    // The default follows NODE_ENV, and Bun's development error pages quote source and stack.
    development: false,
    async fetch(request) {
      try {
        return await handleRequest(request);
      } catch (error) {
        if (error instanceof OperationBusyRefusal) {
          return errorResponse(409, {
            error: redactText(error.message),
            ...(error.runningOperationName === null ? {} : { runningOperation: error.runningOperationName }),
          });
        }
        if (error instanceof OperationRefusal) {
          // A non-error status is a bug in the operation. Redacted: a refusal can quote a source path.
          if (error.status >= 400 && error.status <= 599) return errorResponse(error.status, { error: redactText(error.message) });
        }
        if (error instanceof HttpError) return errorResponse(error.status, { error: error.message });
        if (error instanceof OpenPageBuildError) {
          registry.writeToTerminal(`vkb open: ${error.message}`);
          return new Response('The page did not build. See the terminal running `vkb open`.', {
            status:  500,
            headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...SHARED_SECURITY_HEADERS },
          });
        }
        // A bug: its message may quote a path or a stack, so the browser gets a sentence and the terminal
        // the truth, past the console patch so it stays out of the page's log.
        registry.writeToTerminal('vkb open: unhandled error while serving a request:', error);
        return errorResponse(500, { error: 'The vkb open server hit an internal error. See the terminal running `vkb open`.' });
      }
    },
  });

  if (server.port === undefined || server.hostname === undefined) {
    server.stop(true);
    throw new Error('The vkb open server started without a TCP address, which should be impossible over 127.0.0.1.');
  }
  listeningPort = server.port;
  sessionCookieName = LocalSessionUtil.portScopedCookieName(SESSION_COOKIE_NAME_STEM, listeningPort);
  const listeningHostname = server.hostname;

  stopServer = (): void => {
    if (hasStopped) return;
    hasStopped = true;
    void server.stop();
    resolveStopped();
  };

  return {
    port:         listeningPort,
    origin:       `http://127.0.0.1:${listeningPort}`,
    bootstrapUrl: LocalSessionUtil.bootstrapUrlFor(listeningPort, bootstrapToken, BOOTSTRAP_EXCHANGE_PATHNAME),
    hostname:     listeningHostname,
    stop:         () => stopServer(),
    stopped,
    isStopped:    () => hasStopped,
    preparePage:  async () => {
      await builtOpenPage();
    },
  };
}
