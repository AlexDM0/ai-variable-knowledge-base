/**
 * The page's one way to reach the server: every route as a typed function, and one `ApiError` for
 * every way a request can fail. Requests authenticate by the session cookie, and every mutating one
 * declares JSON, which the server demands. A failure is thrown to the caller and also announced to
 * `subscribeToApiErrors` listeners, so the shell handles page-wide statuses (401, 503, 409) once.
 */
import type {
  AddSourceRequest,
  ApiErrorResponse,
  CheckpointResponse,
  ConfigResponse,
  CorpusResponse,
  CoverageRequest,
  CoverageResponse,
  DocumentFactsDocument,
  EmbeddingModelName,
  EmbedInstallRequest,
  GlossaryResponse,
  LabelCommitRequest,
  LabelCommitResponse,
  LabelPreviewRequest,
  LabelPreviewResponse,
  LabelStateResponse,
  LintReport,
  OpenDocumentRequest,
  OpenDocumentResponse,
  OperationName,
  OperationStartedResponse,
  OperationState,
  OrgchartLookupResponse,
  OrgchartsResponse,
  RenderRequest,
  SearchRequest,
  SearchResponse,
  SessionResponse,
  SetConfigRequest,
  SetConfigResponse,
  ShutdownResponse,
  SourceChangeResponse,
  SourcesResponse,
  StatusFacts,
  SyncRequest,
  WorklistDocument
} from '../Contracts';

const NO_ANSWER_SENTENCE = 'The vkb open server did not answer. It may have been stopped — run `vkb open` again, and open the address it prints.';

export class ApiError extends Error {
  /** 0 when nothing answered. */
  readonly status:           number;
  /** `METHOD /path`. */
  readonly route:            string;
  /** On a 409, when the server named one. */
  readonly runningOperation: OperationName | null;
  /** For a screen that reads more than the sentence (the label routes' 412). */
  readonly body:             unknown;

  constructor(status: number, route: string, message: string, runningOperation: OperationName | null, body: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.route = route;
    this.runningOperation = runningOperation;
    this.body = body;
  }
}

/** A bug in the page itself is shown as the sentence it is rather than swallowed. */
export function toApiError(failure: unknown): ApiError {
  if (failure instanceof ApiError) return failure;
  const message = failure instanceof Error ? failure.message : String(failure);
  return new ApiError(-1, 'the page', `The page hit an unexpected error: ${message}`, null, null);
}

export type ApiErrorListener = (error: ApiError) => void;

const apiErrorListeners = new Set<ApiErrorListener>();

/** Returns the unsubscribe. */
export function subscribeToApiErrors(listener: ApiErrorListener): () => void {
  apiErrorListeners.add(listener);
  return () => {
    apiErrorListeners.delete(listener);
  };
}

function announced(error: ApiError): ApiError {
  for (const listener of apiErrorListeners) listener(error);
  return error;
}

export type ApiSuccessListener = (route: string) => void;

const apiSuccessListeners = new Set<ApiSuccessListener>();

/** How the shell learns that a server it reported as not answering is answering again. Returns the unsubscribe. */
export function subscribeToApiSuccesses(listener: ApiSuccessListener): () => void {
  apiSuccessListeners.add(listener);
  return () => {
    apiSuccessListeners.delete(listener);
  };
}

type QueryParameterValue = string | readonly string[] | null | undefined;

/** A null or absent value is left out; an empty string is sent, because `mount=` is the copy root. */
function urlFor(path: string, query: Record<string, QueryParameterValue> | undefined): string {
  if (!query) return path;
  const parameters = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value === null || value === undefined) continue;
    if (typeof value === 'string') parameters.append(name, value);
    else for (const eachValue of value) parameters.append(name, eachValue);
  }
  const queryString = parameters.toString();
  return queryString ? `${path}?${queryString}` : path;
}

function isApiErrorResponse(body: unknown): body is ApiErrorResponse {
  return typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string';
}

async function errorFromResponse(response: Response, route: string): Promise<ApiError> {
  const text = await response.text().catch(() => '');
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (isApiErrorResponse(body)) return new ApiError(response.status, route, body.error, body.runningOperation ?? null, body);
  const statusLine = `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
  return new ApiError(response.status, route, `${route} failed with ${statusLine}.`, null, body);
}

type HttpMethod = 'GET' | 'POST' | 'DELETE';

interface RequestOptions {
  query?:  Record<string, QueryParameterValue>;
  /** `{}` when absent, because the server reads a body on every mutating route. */
  body?:   unknown;
  /** A request its own caller cancelled rejects with the abort and is announced to nobody. */
  signal?: AbortSignal;
}

async function requestJson<ResponseBody>(method: HttpMethod, path: string, options: RequestOptions = {}): Promise<ResponseBody> {
  const route = `${method} ${path}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  const init: RequestInit = { method, credentials: 'same-origin', headers };
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body ?? {});
  }
  if (options.signal) init.signal = options.signal;
  let response: Response;
  try {
    response = await fetch(urlFor(path, options.query), init);
  } catch (failure) {
    if (options.signal?.aborted) throw failure;
    throw announced(new ApiError(0, route, NO_ANSWER_SENTENCE, null, null));
  }
  if (!response.ok) throw announced(await errorFromResponse(response, route));
  try {
    const answer = (await response.json()) as ResponseBody;
    for (const listener of apiSuccessListeners) listener(route);
    return answer;
  } catch (failure) {
    if (options.signal?.aborted) throw failure;
    throw announced(new ApiError(response.status, route, `${route} answered with something that is not JSON.`, null, null));
  }
}

// The read routes

export function getSession(): Promise<SessionResponse> {
  return requestJson('GET', '/api/session');
}

export function getCorpus(): Promise<CorpusResponse> {
  return requestJson('GET', '/api/corpus');
}

export function searchCorpus(searchRequest: SearchRequest): Promise<SearchResponse> {
  return requestJson('GET', '/api/search', {
    query: {
      q:        searchRequest.query,
      also:     searchRequest.also,
      top:      searchRequest.top === null ? null : String(searchRequest.top),
      category: searchRequest.category,
    },
  });
}

export function getDocumentFacts(documentPath: string): Promise<DocumentFactsDocument> {
  return requestJson('GET', '/api/documents', { query: { path: documentPath } });
}

export function getWorklist(): Promise<WorklistDocument> {
  return requestJson('GET', '/api/worklist');
}

export function getLint(subfolder: string | null): Promise<LintReport> {
  return requestJson('GET', '/api/lint', { query: { subfolder } });
}

export function getStatus(): Promise<StatusFacts> {
  return requestJson('GET', '/api/status');
}

/** A query with a body: it writes nothing. */
export function checkCoverage(coverageRequest: CoverageRequest): Promise<CoverageResponse> {
  return requestJson('POST', '/api/coverage', { body: coverageRequest });
}

export function getGlossary(): Promise<GlossaryResponse> {
  return requestJson('GET', '/api/glossary');
}

export function getLabelState(): Promise<LabelStateResponse> {
  return requestJson('GET', '/api/labels/state');
}

export function getSources(): Promise<SourcesResponse> {
  return requestJson('GET', '/api/sources');
}

export function getOrgcharts(): Promise<OrgchartsResponse> {
  return requestJson('GET', '/api/orgcharts');
}

/** Cancelling via `signal` also stops the org tool's process on the server. */
export function lookupPerson(mount: string, query: string, signal: AbortSignal): Promise<OrgchartLookupResponse> {
  return requestJson('GET', `/api/orgcharts/${encodeURIComponent(mount)}/lookup`, { query: { q: query }, signal });
}

export function getConfig(): Promise<ConfigResponse> {
  return requestJson('GET', '/api/config');
}

/** `lib/ui/web/UseOperation.ts` is the one caller that should poll it. */
export function getOperationState(): Promise<OperationState> {
  return requestJson('GET', '/api/operation');
}

// The actions — each one a person took on the page

/** 202 once spawned, 404 for no file, 400 outside the copy. */
export function openDocumentInApplication(documentPath: string): Promise<OpenDocumentResponse> {
  const body: OpenDocumentRequest = { path: documentPath };
  return requestJson('POST', '/api/documents/open', { body });
}

/** A gate that holds is an answer (`checkpointSet: false`), not a refusal. */
export function setReviewCheckpoint(): Promise<CheckpointResponse> {
  return requestJson('POST', '/api/worklist/checkpoint', { body: {} });
}

/** A 412 or 428 here is the Labels tab's to read. */
export function previewLabels(previewRequest: LabelPreviewRequest): Promise<LabelPreviewResponse> {
  return requestJson('POST', '/api/labels/preview', { body: previewRequest });
}

export function commitLabels(commitRequest: LabelCommitRequest): Promise<LabelCommitResponse> {
  return requestJson('POST', '/api/labels/commit', { body: commitRequest });
}

/** The one request that carries a source path. */
export function addSource(addSourceRequest: AddSourceRequest): Promise<SourceChangeResponse> {
  return requestJson('POST', '/api/sources', { body: addSourceRequest });
}

export function removeSource(mount: string, purge: boolean): Promise<SourceChangeResponse> {
  return requestJson('DELETE', '/api/sources', { query: { mount, purge: purge ? 'true' : 'false' } });
}

export function setConfigKey(setConfigRequest: SetConfigRequest): Promise<SetConfigResponse> {
  return requestJson('POST', '/api/config', { body: setConfigRequest });
}

/** Refused with a 409 while an operation runs. */
export function stopServer(): Promise<ShutdownResponse> {
  return requestJson('POST', '/api/shutdown', { body: {} });
}

// The operation routes — answered once started. Start them through `lib/ui/web/UseOperation.ts`, which
// also begins the polling.

export function requestSyncOperation(syncRequest: SyncRequest): Promise<OperationStartedResponse> {
  return requestJson('POST', '/api/operations/sync', { body: syncRequest });
}

export function requestIndexOperation(): Promise<OperationStartedResponse> {
  return requestJson('POST', '/api/operations/index', { body: {} });
}

export function requestExtractAllOperation(): Promise<OperationStartedResponse> {
  return requestJson('POST', '/api/operations/extract-all', { body: {} });
}

export function requestRenderOperation(documentPath: string): Promise<OperationStartedResponse> {
  const body: RenderRequest = { path: documentPath };
  return requestJson('POST', '/api/operations/render', { body });
}

/** The one network action in the tool: confirm with the size before calling. */
export function requestEmbedInstallOperation(model: EmbeddingModelName | null): Promise<OperationStartedResponse> {
  const body: EmbedInstallRequest = { model };
  return requestJson('POST', '/api/operations/embed-install', { body });
}
