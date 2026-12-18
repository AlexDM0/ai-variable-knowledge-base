# The local UI

`vkb open` is the one local UI: one command, one loopback server, one React page, one theme. It is
for **corpus management by a person** — syncing, labelling and rating, attaching sources and org
charts, editing the configuration, reading the worklist and the lint, searching, checking a draft's
coverage, and opening a document in its own application. It exposes every command a person runs and
none an agent runs. Agents keep the CLI and never start `vkb open`: the one thing they used to take
from it, the embedding model, is `vkb embed serve`'s, which holds it with no page and no token. The
flags are in the
[command reference](./reference.md); the design of record is [`design/open-ui.md`](./design/open-ui.md).

## How it works

![vkb open: the process, the server, the operations and the page](./images/open-ui.png)

Four parts, each with one job. The **process** is `cli/open/OpenCommand.ts`: the terminal half, the
embedding model, and Ctrl-C. The **server** is `lib/ui/server/OpenServer.ts`: the session, the
guards, the route table and the page. The **operations** are `cli/open/OpenOperations.ts`: every
command the page can run, built from the commands' own data functions and handed to the server. And
the **page** is `lib/ui/web/`: a React application that asks the server for everything it shows.
`lib/ui/Contracts.ts` is the typed form of what the three speak to each other, imported by all of
them, so they agree by compilation rather than by care.

### The process

`vkb open [--port N] [--no-browser]` requires a working directory, refuses a `--port` that is not a
number, and then does five things in order.

1. **It installs the interrupt handler, before anything else**, on SIGINT and SIGTERM alike. The first
   signal stops the server and the model together; the second exits at once with 130 (143 for
   SIGTERM). It is registered before the model's slot is claimed and its child spawned, because a GGUF
   load is one to three seconds with no server yet, and a signal in that window on the default handler
   would kill the process without the unwind that kills the child and releases the claim.
2. **It holds the embedding model — or reuses the process already holding it.** The lifecycle is
   `cli/embed/EmbeddingSession.ts`, shared with `vkb embed serve`. `denseCapabilityOfThisMachine`
   answers from the config and a stat of two files — `embedding_model` set to a known model,
   `llama-server` found, the GGUF on disk. Then the model's slot is claimed. **There is one server per
   model per machine, shared across corpora**, and different models run side by side; the slot is
   claimed by exclusive create and released only by its owner (`claimServerSlot` in
   `lib/content/Embedding.ts`). When the slot is free, `withEmbeddingServer` starts llama.cpp and kills
   it however the command ends, and once the child answers, the claim becomes the per-model
   `EmbeddingServerRecord` a `vkb search` or a `vkb coverage` in any terminal reuses; the
   record is released in a `finally`. When the slot is already held — by `vkb embed serve`, or by a
   `vkb open` on another corpus configured for the same model — or is being started, this command
   **reuses that holder** rather than loading a second copy: it writes no record and removes none, and
   when that holder goes away each search degrades the way `vkb search` does, to a one-shot
   load. When the child it holds dies on its own, it releases the slot at once, says so in the
   terminal, and goes on serving the page, its searches degrading the same way. Unavailability is never a refusal: `embedding_model: none`, no `llama-server`, no GGUF, **or a
   GGUF that exists and will not load** each prints one line naming what would change it, and the
   page and lexical search are served as usual. The last case is the one no pre-check can see, and
   `holdEmbeddingModel` returns it as `load-failed` — the `embedding-failed` fallback — rather than
   throwing it.
3. **It starts the server** with the operations and a redactor, below.
4. **It builds the page, in process, before it announces anything** (`RunningOpenServer.preparePage`).
   A page that does not build is then a failed start — `vkb open did not start: …` and exit 1 — rather
   than a blank tab with the error in a terminal nobody is watching, and when what is missing is the
   page's own dependencies the sentence says to run `bun install` in the checkout. It sends no
   request: it used to fetch `/` from itself, and that fetch went through `HTTP_PROXY`, which
   `NO_PROXY=localhost` does not cover for 127.0.0.1. A Ctrl-C during the build stops the server, and
   then nothing is announced and no browser is opened.
5. **It announces the address and opens it**, unless `--no-browser` — for a person who opens the
   address themselves, over SSH, say. The address carries the bootstrap
   token below, and it is the only way into the API — so **it is printed only when stdout is a
   terminal**. Otherwise the command says that it is serving and on which port; a browser it opens is
   handed the address directly.

### The server's posture

`lib/ui/server/OpenServer.ts` keeps the strictest posture any earlier server had, because it can do
everything any of them could: delete cards a person wrote (a label commit), rewrite the corpus (a
sync), download half a gigabyte (a model install). The argument for each rule is in that file's
header; the mechanics of the session are `lib/ui/server/util/LocalSessionUtil.ts`.

- **127.0.0.1 only**, on an OS-assigned port unless `--port` pins one.
- **A bootstrap token in the opened URL, traded for a session cookie.** `GET /auth?token=…` sets
  `vkb_open_session_<port>` — `HttpOnly`, `SameSite=Strict` — and answers 303 to a bare `/`, which strips
  the token from the address bar and the history entry. The exchange has a pathname of its own
  because `/` is the page. The bootstrap is retired the moment the cookie is seen working, so a token
  read off a process list a second later is spent. The session token also works as the
  `X-Vkb-Open-Token` header, for a scripted client with no cookie jar; `/api/` never accepts the
  bootstrap. The cookie has a name of its own because cookies have no port scope: every loopback
  server shares one jar. For the same reason a request is authenticated when *any* cookie of that
  name matches, so one planted ahead of it by another loopback program cannot lock a person out.
- **The page is public on loopback; every `/api/` route is gated.** The page interpolates no corpus
  text — all of it arrives through gated JSON — so serving it to any loopback client gives away the
  bundle and nothing else.
- **Same-origin, failing closed.** A declared foreign `Origin`, or a `Sec-Fetch-Site` other than
  `same-origin`, is refused with 403 on every route. A request that changes anything — a `DELETE`
  included — must also *prove* same-origin (a matching `Origin` or `Sec-Fetch-Site: same-origin`) and
  declare `Content-Type: application/json` (415 otherwise), because a cross-site
  `<form enctype="text/plain">` POST sends neither and would otherwise be a working transport for a
  JSON body.
- **Every response carries the headers**: a `Content-Security-Policy` of `default-src 'self'`,
  `base-uri 'none'`, `form-action 'none'` and `frame-ancestors 'none'`, `X-Content-Type-Options:
  nosniff` and `Referrer-Policy: no-referrer`.
  `default-src 'self'` means no inline script, no inline `<style>` and no `data:` URI anywhere in
  the page.

**The page is built by `Bun.build`, in process, before the address is announced** (`preparePage`), and held in memory
for the life of the server. It is built rather than served as an HTML import because an HTML-import
route, measured on Bun 1.3.14, wrote its chunk URLs relative to the process's working directory —
and `vkb open` runs from a corpus, never from the checkout, so every chunk 404'd — carried none of
the headers above, and answered a `POST /` with the page. The build splits: each lazily loaded tab is
a chunk of its own, addressed from `/` whatever the working directory. Bun names a chunk with a hash
that also covers the directory the build ran in, so the same bytes built from two corpora came out
under two names, and a page loaded before a restart asked the new server for tabs it had never built.
So the server renames every file but the document after its content, rewriting every reference —
the path, and the bare hash Bun's module-preload table keys each chunk by
(`renamedAfterTheirContent`): identical sources give identical names from any directory, and
`lib/ui/server/OpenServer.spec.ts` builds from two and pins every file named alike. React's production build is
selected by defining `process.env.NODE_ENV` for the page, and `Bun.serve` is given
`development: false` explicitly, because its default follows `NODE_ENV` and would hand every user a
hot-reloading dev server. Nothing built is committed.

**Every read writes nothing.** A read route answers from an operation, and an artifact that is
missing is a 503 naming the command that builds it — `vkb index` for a corpus with no index — never
a build. `lib/ui/server/OpenServer.spec.ts` sweeps every GET route with a before-and-after snapshot
of the working directory. That is the frozen-working-directory invariant applied to the page: a
*query* never writes. A person pressing Sync is the processing cycle starting, which is a different
thing and was always allowed.

**Every refusal is thrown, never exited on.** The commands the page wraps used to refuse with
`console.error` and `process.exit(1)`, which inside a server ends the process mid-request. What an
operation cannot do is an `OperationRefusal {status, message}`, declared in `lib/ui/Contracts.ts`;
the server answers with its status and its sentence, and a 409 from the registry also names the
running operation. Anything else thrown is a bug whose message may quote a path on somebody's disk:
the page gets a 500 sentence, and the terminal gets the truth through `writeToTerminal`, past the
registry's console capture.

**No source path reaches the page.** `cli/open/OpenCommand.ts` hands the server
`createSourcePathRedactor()` from `cli/open/SourcePathRedaction.ts`, and it is applied to every
captured log line, to every outcome and to every refusal message before any of them is stored or
answered — a mirror or filesystem error that quotes a source path reads `<source "vendor">` by the
time the page sees it. A path is redacted wherever it is quoted — before a separator, a quote, a
full stop or a line break — unless the next character carries on a longer name, so `/…/CorpusBackup`
beside a source `/…/Corpus` is left alone. The redactor reads `currentSources()` on every call rather than once at
start, because a source added from the page a minute ago is a path it has to know about.

### The operations

`lib/ui/` sits below `lib/pipeline/` and `lib/tooling/` in the layer stack, and nothing under `lib/`
may import `cli/`, so the server cannot reach `runSync`, the rebuild or any command itself. It is
handed them instead, as one `OpenOperations` object declared in `lib/ui/Contracts.ts` and built in
`cli/open/OpenOperations.ts`, one method per route. The server's spec drives every route with a fake,
and `lib/tooling/dev/OpenPageHarness.ts` serves the real page over a fixture of static, synthetic
data — the way to look at the page without a corpus behind it.

Each command the page covers is split into a **data function** that takes typed parameters and
returns what the command prints, and a thin command that parses argv and prints it: `runSync`
(`cli/sync/SyncCommand.ts`) with a `SyncOptions` object, `statusFacts` (`cli/status/StatusCommand.ts`),
`worklistDocument` and `checkpointWorklist` (`cli/worklist/NewCommand.ts`), `lintReport`
(`cli/lint/LintCommand.ts`), `coverageReport` (`cli/coverage/CoverageCommand.ts`), `documentFacts`,
`extractAll` and `renderDocument` (`cli/document/DocumentCommand.ts`), `configView` and `setConfigKey`
(`cli/config/ConfigCommand.ts`), `sourceList`, `addSource` and `removeSource`
(`cli/source/SourceCommand.ts`), and `embedStatus` and `installModel` (`cli/embed/EmbedCommand.ts`).
A route that mirrors a `--json` document — `vkb new`, `vkb doc`, `vkb lint`, `vkb search`,
`vkb coverage` — returns that document unchanged, and its type is declared in the contracts with the
command's printer typed against it, so the CLI and the route cannot drift apart without the compiler
saying so.

Four rules hold across every method, and each is quiet when broken:

- **A refusal is thrown, never exited on** — above.
- **Every command module is imported lazily**, inside the method that needs it. The object is built
  before the first page is served, and importing the sync, the card stack and the extraction pass
  eagerly would make every start pay for buttons that may never be pressed.
- **The operations that embed are handed the running embedder.** A sync, an index rebuild and a label
  commit each compose the dense store, and inside this process the model is this process's own child:
  `SyncOptions.embedder` and `RebuildOptions.embedder` (`lib/pipeline/Rebuild.ts`) carry it to
  `ensureDenseIndex`, so `vkb open` never finds its own child by reading the record it wrote. With
  no model loaded they fall back to what a terminal run does.
- **No source path leaves through here.** The sources route answers mounts, kinds and reachability,
  and the document opener answers with the corpus-relative path it was asked about.

### The operation registry

`lib/ui/server/OperationRegistry.ts`. **At most one mutating operation runs at a time, corpus-wide**
— a sync, an index rebuild, a label commit, a re-extraction of everything, a render, a model install
— and a second is refused with a 409 naming the first. It is refused rather than queued: the person
pressed the second button looking at a corpus the first is halfway through changing, and running it
afterwards would apply a decision about a state that no longer exists. The actions that change the
corpus without being operations — setting the checkpoint, adding or removing a source, setting a
config key — **hold the same lock for as long as they run** (`hold`): each is refused with the same
409 while an operation runs, and while it runs every operation, every other such action and the
shutdown are refused with a sentence naming it. They are not operations — nothing is logged and
`GET /api/operation` does not show them — and holding rather than asking at the door is the point: a
checkpoint that only asked could have a sync start halfway through its lint gate. **Accepting
`POST /api/shutdown` is a state** (`beginStopping`): refused while anything holds the corpus, and from
its answer on every start and every action is refused, through the short delay before the stop.

`GET /api/operation` answers the registry's `OperationState`: whether something is running, its name,
a `sequence`, its stage and counter, the last 200 lines it printed (`OPERATION_LOG_LINE_LIMIT`), and
its outcome. The sequence moves with every start, and a report or a finish from a run that is no
longer current is dropped, so a late progress line is never shown as the stage of an operation it
does not belong to. The page polls the route every 500 ms while it has started something, while
something is running, or while a tab is watching, and every 3 s otherwise, so an operation started
from another tab or a script shows with its outcome; a hidden page does not poll at all
(`lib/ui/web/UseOperation.ts`). **Progress is
polled, not streamed**: every refusal is a status line, and a status line cannot follow a progress
event already sent. An operation started from the page runs to completion if the browser closes,
as a command started in a terminal would.

**An operation route waits up to 250 ms for an early refusal** (`OPERATION_START_GRACE_MILLISECONDS`).
It holds the request until the operation has reported its first stage, has settled, or the grace has
passed, whichever is first — so a refusal made at the operation's door, a sync with no source
configured or a render of a document that is not there, is the route's own status rather than a line
in a log somebody has to go and read. Every operation that does something slow reports a stage
before it starts.

**The log is captured, not threaded.** `runSync` prints some eighty step headers and a line per
document through `console.log`, and threading a print sink through all of it is the split of
`runSync` scheduled for a change of its own. So the registry replaces `console.log` and
`console.error` for the duration of the one operation it is running and restores them when it
finishes — every call still reaches the terminal, and is also kept. Patching a global is not a habit
of this repository, and it is safe here for one reason only: operations are serialised, so there is
exactly one writer while the patch stands.

**The label commit stays one synchronous request.** Its preview-fingerprint contract and every one of
its 400, 409, 412, 428 and 503 refusals are a question asked and answered in one exchange, so the
server admits it through the registry by hand, under the name `label-commit`, and the commit reports
its steps into the same state the page polls. [`labels.md`](./labels.md) describes the commit itself.

### The routes

`OPEN_API_ROUTES` in `lib/ui/server/OpenServer.ts` is the route table as data; the handler table is
typed against it, so a route without a handler does not compile, and the spec sweeps the table
rather than a list of its own.

| Route | Answers with, or does |
|---|---|
| `GET /`, and the chunks | the page, built as above — public on loopback |
| `GET /favicon.ico` | 204 with no body, public on loopback like the page — the browser asks on every load, and the policy would refuse a `data:` icon |
| `GET /auth?token=` | the session cookie and a 303 to `/` |
| `GET /api/session` | the corpus name, `content_language`, the dense state (`ready`, `store-missing`, `store-stale` or `unavailable` with the reason), which tools this machine has — `soffice`, `pdftoppm`, `llama-server`, the org tool, found or not and never where — and the tab list |
| `GET /api/corpus` | the tiles, what changed since the checkpoint, documents per category, and the catalog with every card rendered through `renderCardMarkdown` — `lib/ui/CorpusPayload.ts` |
| `GET /api/search?q&also&top&category` | the document `vkb search --hybrid --json` prints — `lib/ui/server/SearchOperation.ts` |
| `GET /api/documents?path=` | the document `vkb doc --json` prints; a query parameter, because a corpus path holds slashes and non-ASCII |
| `POST /api/documents/open` | hands the **working-copy** file to the operating system's opener through `openFileCommand` (`lib/platform/Platform.ts`): 202 once spawned, 400 for a path outside `docs_dir`, 404 for a file that is not there |
| `GET /api/worklist`, `POST /api/worklist/checkpoint` | the `vkb new --json` document, and `vkb new --done`, gated exactly as the CLI gates it — the corpus-wide card lint, the window's pending documents and the picture work |
| `GET /api/lint` | the `vkb lint --json` document, with the exit code the CLI would return |
| `GET /api/status` | the figures and the five notices `vkb status` prints, and a block per attached org chart |
| `POST /api/coverage` | the coverage report over pasted text — a POST because the draft is a body, and a read because nothing is written: `lib/knowledge/search/Coverage.ts` takes a string, so no file exists to cite |
| `GET /api/glossary` | the glossary entries, through `loadAcronyms` (`lib/knowledge/glossary/Acronyms.ts`) |
| `GET /api/labels/state`, `POST /api/labels/preview`, `POST /api/labels/commit` | the label feature's three routes, `lib/corpus/label/server/LabelRoutes.ts`, mounted as they are |
| `GET /api/sources`, `POST /api/sources`, `DELETE /api/sources?mount=&purge=` | `vkb source list`, `add` and `remove` — mounts, kinds and reachability, **never a path**; an org chart is attached only once the org tool has read the file as a dataset (400 with the tool's code when it cannot, 412 on a machine with no tool that can check it — not 503, which the page shows as a missing artifact with a build button); the removal takes its mount as a query parameter because the root mount is the empty string and cannot be a path segment |
| `GET /api/orgcharts`, `GET /api/orgcharts/:mount/lookup?q` | per attached org chart its snapshot version, hash prefix and whether the org tool was found — with no chart attached the tool is not asked, and its state is `null`; and the tool's person lookup, its JSON passed through untouched — the Sources tab does the presenting — `lib/corpus/Orgchart.ts` |
| `GET /api/config`, `POST /api/config` | the settable keys and their values, and the embedding status; `vkb config set` for one key — `source_root` refused, because the Sources tab owns sources |
| `POST /api/operations/sync` | `runSync` in `full`, `mirror-only` or `dry-run` mode, with `acceptDeletions` always stated; refused with 409 and the CLI's own message when no source is configured, before `runSync` is entered, because a sync on an empty source list would otherwise prompt |
| `POST /api/operations/index` | `rebuildDerivedArtifacts` with the running embedder |
| `POST /api/operations/extract-all`, `POST /api/operations/render` | `vkb extract --all`, and `vkb render "<path>"` — a render refused at the door, before its first stage: 400 for a path outside the working copy, a symlink out of it included, 404 for a path naming nothing, a folder, or a document spelled otherwise than the working copy spells it, case included, 422 for a format nothing converts (`isRenderableDocumentPath` in `lib/content/Render.ts`); only a missing `pdftoppm` is reported after the stage, because a render served from the cache needs none |
| `POST /api/operations/embed-install` | `vkb embed install` — **the one network action in the tool**, so the page asks for a confirmation before it posts |
| `GET /api/operation` | the registry's state |
| `POST /api/shutdown` | stops the server after a short delay, so the answer reaches the page first; whatever arrives in that delay is refused |

### The page

`lib/ui/web/` is React with TypeScript. `lib/ui/web/OpenPage.html` is the entry, `lib/ui/web/Main.tsx`
applies the theme and mounts `lib/ui/web/App.tsx`, and `App.tsx` is the shell: the header with the
corpus name, the tabs, the Operations panel and the theme control, and one panel per tab. Each tab is
a `React.lazy` module, loaded the first time it is shown and then kept mounted, so a half-written
coverage draft survives a look at another tab. There is no router: the active tab is the URL hash
when there is one, else the tab this browser last showed (`vkb.open.tab`), else the first
(`lib/ui/web/TabNavigation.ts`). The opened URL never carries a tab, so the bootstrap path carries no
UI state, and a hash that is not a well-formed escape (`#%`) names no tab rather than blanking the
page. Each tab panel sits inside an error boundary (`lib/ui/web/RenderErrorBoundary.tsx`), so a tab
that throws while rendering shows the error in its own panel and every other tab keeps working; one
more stands around the shell. A tab whose *code* did not load is offered no Try again, because
`React.lazy` keeps the rejection and a browser does not fetch a failed module twice: the page asks
the server whether it now serves another build, says *vkb open was restarted since this page loaded*
when it does, and offers **Reload page**.

**Every page module is flat in `lib/ui/web/`**, and it imports `lib/ui/Contracts.ts` and its own
siblings and nothing else in `lib/` — a subfolder would be a sibling feature under the layer rules.
The folder has its own TypeScript project, `lib/ui/web/tsconfig.json`, with the DOM library and no
Bun or Node types; the root project excludes it, and `bun run typecheck` compiles both. That is
also why `lib/ui/Contracts.ts` is environment-neutral all the way down, and why no spec file lives in
the page's folder. There is no headless-browser suite: what is unit-tested is everything behind the
page — every route, the registry, the contracts' parsers and the theme pins.

**One fetch client.** `lib/ui/web/Api.ts` has one function per route, sends every request with
`credentials: 'same-origin'` so the cookie travels, and raises one `ApiError`. The shell handles the
failures that are about the page rather than about one request, once, whoever made it: a 401 (the
session is gone, and the address `vkb open` printed is the only way back), no answer at all (until
the next request the server answers takes it down), a 503
(an artifact is missing — with a button when the sentence names an operation the page can start:
`vkb index`, `vkb sync` or `vkb extract --all`), and a 409 naming the running operation, which clears
itself when that operation ends. A 412 or a 428 only ever comes from the label preview or commit, and
the Labels tab handles those itself — the 412 carrying `labelsChangedOnDisk` by reading the labels
again, rebasing what is staged onto them and previewing afresh, as it also does when a sync finishes
while something is staged ([`labels.md`](./labels.md)).

The tabs, in order:

| Tab | What a person does there | Commands it carries |
|---|---|---|
| **Corpus** | the tiles, what changed since the checkpoint, documents per category, the catalog of cards with the card dialog, and **Open in application** on a card's source line. A click on a card opens its dialog and a **double click opens the document** it rests on (the first, for a card bundling several) — the click waits 300 ms to learn which it is, because the dialog is modal and would catch the second click; Enter opens the dialog at once. The **ignored files** toggle, off by default, adds a dashed card per document the labels ignore showing **its filename only**, read from the Labels tab's `GET /api/labels/state` tree once the toggle is on; the text and category filters narrow them, and the status and confidential filters hide them, an ignored document having no card to carry either. A card's row carries **one badge per kind** of document it rests on — a card bundling a deck and a workbook shows two — split on the `; ` the catalog joins them with rather than at the first parenthesis, which read a bundled card's whole string as one kind and named only the deck; the parenthesised extension is dropped in the badge and kept in the dialog, where the Source line names the files themselves, and two extensions of one kind collapse to one badge | `vkb status` (figures), `vkb doc` |
| **Search** | the search box with extra phrasings, the category filter, the `expanded` line, and hits with their rank, `matched:` phrasings, rankers and reliability stars; a hit opens its document's card | `vkb search` |
| **Worklist** | eight of the sections `vkb new` prints — the window's changes, the two image lists, the two picture lists (a key whose description a check found unsound listed among those awaiting a description), the documents needing a card, the cards needing prose and the possible moves — with card paths, and not the glossary candidates it also reports; **Set checkpoint**, refused as the CLI refuses it, the refusal counting card errors, pending documents and picture findings apart | `vkb new`, `vkb new --done` |
| **Quality** | the lint findings with the exit code they would give, the five notices, **Re-extract everything** and **Render this document** | `vkb lint`, `vkb status` (notices), `vkb extract --all`, `vkb render` |
| **Coverage** | paste a draft or an outline; per-section, depth, category, not-near and hybrid; rows marked `cited` or `UNCITED`, and the closing line that they are candidates | `vkb coverage` |
| **Glossary** | search on the left, opened entries stacked on the right, uncertain and disputed entries badged | the glossary lookup ([`glossary-and-language.md`](./glossary-and-language.md)) |
| **Labels** | the scope and reliability screen: the windowed tree, both view modes, one staged state, one preview, one Commit | [`labels.md`](./labels.md) |
| **Sources** | the mounts with kind and reachability; **Add folder** and **Attach org chart** (a path and a mount); **Remove**, with the purge choice; per org chart its snapshot, whether the org tool is installed, and a **person lookup** — the tool's documented `person` answer drawn as one card per person, any other shape in a generic view of labelled fields and lists | `vkb source list/add/remove` |
| **Config** | every settable key with its value and the constraint the CLI states; the embedding status; **Install model**, behind a confirmation — the model table records no download size, so the page states none | `vkb config`, `vkb embed status/install` |
| **Operations** — a panel in the header, always there | **Sync** (full, mirror only or dry run, accepting deletions or not), **Rebuild index**, the running operation's stage, counter and log, its outcome, and **Stop server** | `vkb sync`, `vkb index` |

Deliberately **not** in the page, because a person does not run them: `vkb card` in all its forms,
`vkb batch prepare`, `vkb copilot`, `vkb glossary add` and `scan`, `vkb acronym`, `vkb extract fill`,
`vkb diff`, `vkb init`, `vkb update`, `vkb completion` and `vkb fixture`. `vkb context` has no route
either; a search hit shows the snippet it carries. A hit that matched on the summary card carries
none — `vkb search` quotes a card to no reader — and its row says *matched on its summary*, beside
the card's `[draft]`, `[archived]` or `[duplicate]` and its confidential mark, as the CLI's title
does. The card itself is the person's to read, in the dialog the row opens: the page is not an agent,
and the catalog and the card dialog show cards whole.

Six behaviours of the page are worth knowing before changing it:

- **What a row says is the CLI's.** The `expanded "<q>":` line is grouped as
  `cli/search/SearchCommand.ts` groups it, a fused rank is printed as `#N` and never as a number, and
  the coverage closing line is the command's `CANDIDATES_NOT_FINDINGS` word for word. None of it can
  move a ranking; all of it can drift, and the command is the reference when it does.
- **The ranking has one implementation, and it is the server's.** The Search tab asks
  `GET /api/search`, which runs `hybridSearch` over the index `lib/ui/server/SearchOperation.ts` holds
  — the hybrid ranking whenever this process has a model and a current store, and otherwise the
  lexical one with the reason stated. The page tokenizes nothing, expands nothing and scores nothing.
- **The stars are the one executed copy.** `lib/ui/web/ReliabilityStars.ts` spells
  `describeReliability`'s `★★★½☆ (0.7)` a second time, because the page cannot import
  `lib/corpus/SourceLabels.ts`; `lib/ui/ReliabilityStars.spec.ts` transpiles and runs it against the
  library, and fails any other page module that writes a star glyph.
- **A document opens in its own application.** There is no in-browser document view and no
  file-manager reveal: `POST /api/documents/open` hands the working-copy file to the operating system,
  and nothing it answers carries a source path.
- **A config change is on disk at once and in force after a restart.** `POST /api/config` answers
  `restartRequired`, which is true for every key today — each is read once, at module load, through
  `CORPUS_CONFIG` or a path derived from it — and the Config tab says so beside **Stop server**.
  Sources are different: `currentSources()` in `lib/corpus/ConfiguredSources.ts` reads the private
  config on every call, so a source added from the Sources tab is what the next sync mirrors.
- **Keyboard focus never falls to `<body>`.** A browser drops it there when the focused control is
  disabled or removed, which Set checkpoint…, Re-extract everything…, a Config Save and removing a
  source all did. `lib/ui/web/SharedComponents.tsx` holds the one fallback, `focusSomewhereStable` —
  the Operations status when this page has just started an operation, else the nearest open dialog,
  panel or tab panel — and a hook the shell installs once hands focus to it. A control that was only
  disabled gets focus back once it is usable again, if focus still rests where it was sent: a refused
  checkpoint or Add folder returns to its button rather than leaving the whole panel to be read out
  again. `ConfirmButton` moves focus to Cancel as it asks and back as it is answered; `ConfirmDialog`,
  Config's Save and the Search and Coverage buttons say "not now" with `aria-disabled` rather than
  `disabled` while their own request is out; and the Operations panel takes focus when it opens and
  returns it to its toggle. Search and Coverage each announce one short sentence per answer from a
  live region of their own (`lib/ui/web/AnswerExchange.ts`) rather than making the results live —
  silent while a question is out, never pairing an answer with a question asked since, and heard
  again for a question asked twice. Search's Category and Show selects are labelled, and once the
  server has stopped the overlay makes everything behind it inert.

### The theme

`lib/ui/web/Theme.css` is the **only** file that writes a colour. `lib/ui/web/OpenPage.css` and
`lib/ui/web/EditingTabs.css` write the layout and read every colour as a `var(--…)`; React's inline
`style` objects, which the security policy does not reach, carry sizes and never a colour.

**Light is the bare `:root` default; dark is layered over it twice** — by a `prefers-color-scheme`
block, so a reader who has never touched the control gets the theme their operating system asks for,
and by a `[data-theme="dark"]` block, so the control beats the operating system in both directions.
`prefers-color-scheme` alone cannot say "dark machine, reader chose light". The control in the header
cycles **system → light → dark**, stored per browser under `vkb.open.theme`; `system` writes no
attribute at all, so the page follows the operating system when it switches on a schedule
mid-session (`lib/ui/web/UseTheme.ts`, `lib/ui/web/ThemeControl.tsx`). The theme is applied in
`lib/ui/web/Main.tsx` before React renders, because the policy forbids the inline `<head>` script
that would otherwise do it, and switching the attribute is the whole repaint — nothing in the page
reads a colour in JavaScript. Storage is wrapped in `try`/`catch`: a browser set to block site data
throws on `localStorage`, and the page must not die because a preference could not be read.

The palette's values are written once, as `--dark-*` and `--light-*` pairs, and the three blocks map
the live names onto them. The light palette is a second pass rather than the dark one inverted —
inversion turns a colour picked to glow on near-black into a pastel nothing can be read against on
white. One token had to split on the way: **`--accent-dim` is a fill** (a chip that is on) **and
`--accent-edge` a stroke** (a focus ring, a hover border).

`lib/ui/Theme.spec.ts` pins the contract over the whole folder, walked recursively:

- no file but `Theme.css` writes a colour literal — a hex, a colour function with a literal argument,
  or a named colour where a colour is being set — in a stylesheet, in a `.tsx` string literal, in an
  inline `style` object or in a JSX colour attribute;
- every `--dark-` value has a `--light-` twin, and the other way round;
- the bare `:root`, the `prefers-color-scheme` block and the `[data-theme="dark"]` block map the same
  live names;
- nothing outside `Theme.css` reads a `--dark-` or `--light-` value directly, which would freeze a
  colour into one theme;
- every `var(--name)` the folder reads is declared, because a misspelled token paints nothing and
  throws nothing;
- every text colour clears WCAG 2.2 AA's 4.5:1 and the `--accent-edge` stroke 3:1, on the page, a
  panel and a raised fill, in both themes; and every colour painted over a wash or a fill clears the
  same minimum against the composite of what that layer lies over — a keyboard-focused label row, a
  pressed chip's border, the DATA state, the danger button — each entry naming the rule that paints
  it, which must still exist and still read its tokens. The grounds beneath a wash are read off the
  layout by hand, so a new wash elsewhere is a new entry nothing finds for you, a limit the suite
  states;
- every file falls into a class the suite reads or one it names as out of scope, so a new kind of
  file is a failing test rather than an unswept one.

### Without a browser — and never by an agent

`vkb open --no-browser` serves the same page and opens no browser, for a person who opens the address
themselves — over SSH, say. **Agents never start `vkb open`.** What an agent needs is the embedding
model, and `vkb embed serve` holds it with no web server, no page and no token: **start it once, in
the background, at the top of a session that will search**, never inside a fan-out,
and stop it at the end ([`agent-workflow.md`](./agent-workflow.md)). Until 2026-09-12 an agent got
the model by starting this command without a browser, which handed a process that needed only the
model an HTTP surface and a session credential, kept from it only by the terminal check below
([`decisions.md`](./decisions.md)). The check stays, for every other process whose output is
captured: the address carries the bootstrap token, the token buys the session every `/api/` route
accepts, and `GET /api/corpus` answers with every card's text — so without a terminal the command
says only that it is serving, on which port, and that the address is printed only to a terminal.
What the process does about the store is [`dense-retrieval.md`](./dense-retrieval.md)'s subject.

### Why one server rather than three

Three commands used to open a browser. `vkb dashboard` wrote `dashboard.html` and `glossary.html`
into the working-directory root — self-contained pages opened over `file://`, which carried their own
copy of the BM25 ranking, the tokenizer and the query expansion, and which every rebuild had to
regenerate because they embedded card text. `vkb serve` served the same two files over loopback,
added a search route so the served page could rank with the hybrid ranking, and held the embedding
model. `vkb label` served the label screen from a third server, with mutation guards the other two
did not need. That was three security postures, a label palette forked from the dashboard's and
drifted until three of fourteen shared tokens still agreed, and a browser-side second implementation
of `search()` that existed only because a `file://` page cannot ask a server — kept honest by a spec
that sliced the shipped script and executed it against a real index.

One server keeps the strictest of the three postures, one palette replaces two, and the second
implementation is gone rather than pinned: the page asks the server, and the server answers with the
function the CLI calls. The two generated pages went with it — `vkb update`'s step 9 deletes them
from a working directory that still has them — so a rebuild no longer rewrites a page, and nothing
at the working-directory root carries corpus text for a browser.

## Rules and invariants

- **Every read route writes nothing.** A read that needs a missing artifact answers 503 naming the
  command that builds it, never a build; `lib/ui/server/OpenServer.spec.ts` sweeps every GET.
- **One mutating operation at a time, corpus-wide**, and a second is refused with 409 naming the
  first — never queued. The actions that change the corpus without being operations hold the same
  lock for as long as they run, and an accepted shutdown refuses everything after it.
- **The page's address is printed only to a terminal.** It is a credential for every `/api/` route,
  card text included, and an agent's captured output is not a terminal.
- **An operation refuses by throwing `OperationRefusal`, never by exiting.**
- **No source path reaches the page.** The sources and org-chart routes answer mounts, and every log
  line, outcome and refusal is redacted before it is stored or answered.
- **`lib/ui/web/Theme.css` is the only file that writes a colour**, over `.tsx` as well as `.css`.
- **The ranking has one implementation.** The page asks `GET /api/search`; nothing in the browser
  tokenizes, expands or scores.
- **The page carries no corpus text of its own**, which is what lets it be public on loopback while
  every `/api/` route is gated.
- **One server per model per machine, shared across corpora**, and different models run side by
  side. The slot is claimed by exclusive create and released only by its owner — `vkb embed serve`
  or `vkb open`, whichever claimed it; a `vkb open` that finds it held reuses the holder and writes
  and removes nothing.
- **The page covers what a person runs and nothing an agent runs**, and no agent starts `vkb open`:
  an agent that needs the model starts `vkb embed serve`, once per session, never in a fan-out.

## Rejected alternatives

Each of these is an entry in [`decisions.md`](./decisions.md), with the reasoning that decided it.

- **Keeping the `file://` dashboard beside the served page.** Two behaviours of one page, one of
  which nobody testing it sees; a reader without vkb is `vkb copilot map`'s job, which exports facts
  rather than a search engine.
- **Streaming progress over server-sent events.** Every refusal is a status line, and a status line
  cannot follow a progress event already sent; polling stays.
- **A print-sink parameter through `runSync`.** It is the scheduled split of that function by another
  name; the registry's console capture is the documented exception instead.
- **A framework-free page** — plain modules with a template helper. The page has nine tabs and a tree
  editor, and the retired label screen's 1 500 lines of hand-written DOM are the measurement.
- **Showing source paths in the Sources tab**, **an in-browser document view**, and **embedding the
  org tool's own explorer** — the first breaks an invariant that holds on every surface, the second
  is the operating system's application's job, and the third would couple two servers and two
  sessions where a person lookup is enough.
- **Adding a `schemaVersion` to `vkb lint --json` and `vkb search --json`** because a route now
  returns them. Versioning a published contract is its own change.

## Related

- [`labels.md`](./labels.md) — the Labels tab: the file, the resolution, the commit and the sweep.
- [`search.md`](./search.md) — the ranking the Search tab asks for.
- [`dense-retrieval.md`](./dense-retrieval.md) — the model `vkb open` holds, and how a hybrid search
  degrades without it.
- [`configuration.md`](./configuration.md) — the keys the Config tab sets, and the org-chart source
  kind the Sources tab attaches.
- [`agent-workflow.md`](./agent-workflow.md) — where an agent starts `vkb embed serve`, and where
  it must not.
- [`architecture.md`](./architecture.md) — where `lib/ui/` sits in the layer stack, and why it takes
  its operations rather than importing them.
- [`design/open-ui.md`](./design/open-ui.md) — the design of record.
- [command reference](./reference.md) — `vkb open`'s flags and the rest of the command reference.
