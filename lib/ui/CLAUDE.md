# CLAUDE.md — lib/ui/

`vkb open`'s local UI, and nothing else: the server (`lib/ui/server/`), the contracts it shares with
the page (`lib/ui/Contracts.ts`), the one payload builder the command hands it
(`lib/ui/CorpusPayload.ts`), and the React page (`lib/ui/web/`). `docs/design/open-ui.md` is the
design of record and `docs/ui.md` describes the behaviour; where this file and the design differ,
the difference was measured and is written here.

**Nothing here generates a file.** Until 2026-09-11 this layer was `lib/dashboard/`, named for the two
pages it wrote into a working directory's root — `dashboard.html` and `glossary.html`, self-contained
files opened over `file://` — and it held their generators, their inlined assets and a hand-written
browser copy of `search()` that existed only because a `file://` page cannot ask a server. All of it
went when `vkb open` replaced `vkb dashboard`, `vkb serve` and `vkb label`; `docs/decisions.md` says
why, and `vkb update`'s step 9 deletes the pages a working directory still carries.

## Where it sits, and what may import what

`lib/ui/` is above `lib/publish/` and below `lib/pipeline/` in `LAYER_ORDER`
(`lib/ImportDirection.spec.ts`), and that position decides two things. The server may import what
lies below it — the index, the label routes, the platform — and nothing above, so it cannot reach
`runSync`, `rebuildDerivedArtifacts` or any command: every operation is **injected**, as the
`OpenOperations` object `cli/open/OpenOperations.ts` builds. And the contracts live here rather than
beside the commands, because `lib/` may not import `cli/`: each command's `--json` printer is typed
against the shape declared here (`satisfies`), which is how a route and its command stay one shape.

Inside the layer, `server/` and `web/` are two feature folders under rules R2 and R3: neither imports
the other, and the flat level imports neither. The server reaches `lib/ui/Contracts.ts` and nothing
else of the flat level — `lib/ui/CorpusPayload.ts` is reached by the command that builds the
operations, not by the server, so a module that walks cards and the manifest is never one import
away from a process whose read routes must write nothing. The server hands the page's entry to
`Bun.build` as a *path*, so not one page module enters its module graph. The page imports
`lib/ui/Contracts.ts` (its parent, up the tree) and its own siblings, and nothing else in `lib/`.

## The contracts and the payload

- `lib/ui/Contracts.ts` — every request and response shape of the server's routes, a pure parser
  per request body that refuses with `OperationRefusal` (status 400), `OpenOperations` — every
  operation the server is handed, named for the data functions the design's §5 lists — the
  registry's `OperationState`, `OperationName` and `OperationProgress`, and the five `--json`
  documents the commands print (`vkb new`, `vkb doc`, `vkb lint`, `vkb search`, `vkb coverage`),
  which the printers are typed against. It re-exports the label feature's wire shapes from
  `lib/corpus/label/LabelPayloads.ts`. **It is environment-neutral all the way down**: the page's
  project compiles it with no Bun or Node types, so it imports only modules that import nothing
  themselves, and everything else a response mirrors is declared as a structural twin.
- `lib/ui/Contracts.spec.ts` — the parsers' accept and refuse cases, and the twins held to the keys
  of the types they mirror and assignable to them both ways — both halves, because assignability
  alone cannot see an optional field renamed. That second half of the file is a compile-time pin:
  `bun run typecheck` fails it, `bun test` cannot.
- `lib/ui/CorpusPayload.ts` — `buildCorpusPayload`, the answer to `GET /api/corpus`, and the
  builders under it: `buildCatalog` and `collectCorpusOverview`, the dashboard generator's own
  builders, moved out of it rather than copied before it was deleted. Two differences from the
  generated page's payload, both decisions: **it writes nothing** — the generator embedded the index
  and rebuilt a stale one; this carries no index, because search is `GET /api/search` — and the two
  keys the generator wrote only when true, to keep an untouched corpus's page byte-identical, are
  **always present**.
- `lib/ui/CorpusPayload.spec.ts` — in a probe over a scratch corpus: every key present, the ignored
  document's card out of the catalog and the counts, the deleted document in neither count, the
  pending list with its extraction and card flags, and a before-and-after snapshot proving the build
  wrote nothing.
- `lib/ui/Theme.spec.ts`, `lib/ui/ReliabilityStars.spec.ts` and `lib/ui/AnswerExchange.spec.ts` — the
  page's three pins. They sit at this level because no spec may live under `lib/ui/web/`; see the
  page section.

## The server — `lib/ui/server/`

Three modules and their specs, and one more in the `util/` leaf beside them; `docs/design/open-ui.md`
§3 is the design of record.

- `lib/ui/server/OpenServer.ts` — `startOpenServer(options: OpenServerOptions): Promise<RunningOpenServer>`,
  and `OPEN_API_ROUTES`, the route table as data. Its file header carries the whole security
  argument that used to be the label server's: loopback only; a bootstrap token in the opened URL
  traded at **`GET /auth?token=`** for the session cookie, retired once the cookie works — the cookie
  named `vkb_open_session_<port>` for the port this server listens on, because cookies have no port
  scope and two `vkb open` processes serving two corpora would otherwise sign each other out —
  with `X-Vkb-Open-Token` as the cookie's equal for a scripted client; every `/api/` route gated, the
  page public on loopback, and `/favicon.ico` a 204 with no body, since the browser asks on every load
  and the policy would refuse a `data:` icon; a declared foreign origin refused everywhere, and a request that changes
  anything required to *prove* same-origin and to declare `application/json` (415) — a `DELETE`
  included, so the rule has no exception. Four things about it are decisions:
  - **The page is built in process by `Bun.build`, not served as an HTML import.** The design had the
    server import `lib/ui/web/OpenPage.html` and hand Bun the `HTMLBundle`; on Bun 1.3.14 that route
    wrote its chunk URLs relative to the process's working directory — `vkb open` runs from a corpus,
    and from any directory but the page's own the chunks 404'd — carried none of this server's
    headers, and answered `POST /` with the page. `Bun.build` over the same entry, on the first
    request and held for the server's life, is addressed from `/` and served under the headers:
    `default-src 'self'` plus `frame-ancestors 'none'`, `nosniff`, `no-referrer`. A page that does not
    build is a 500 on that request, its messages in the terminal — and `cli/open/OpenCommand.ts`
    builds it through `RunningOpenServer.preparePage` before it announces the address, so that is a
    refused start rather than a blank tab, naming `bun install` in the checkout when the page's
    dependencies are what is missing (`pageBuildFailureMessage`). No request goes to itself: the fetch
    of `/` that preceded it went through `HTTP_PROXY`, which `NO_PROXY=localhost` does not cover.
    `development: false` is still passed to `Bun.serve`, whose default follows `NODE_ENV`. The build
    **splits**: each `React.lazy` tab is its own chunk, served like every other artifact, and a
    chunk's URL is written from `/`. From two working directories the same bytes came out under
    different names, because Bun's chunk hash also covers the directory the build ran in — so a page
    loaded before a restart asked for chunks the new server had never built.
    `renamedAfterTheirContent` renames every file but the document after its content, references
    rewritten — by path, and by the bare bundler hash Bun's module-preload table keys each chunk
    by, which carries the directory too — before anything is served; the spec builds from two directories and pins every file
    named alike — every file reached from the document, transitively and whatever its name, since a
    third of the chunks are imported only by other chunks — and fetches every chunk the entry refers to.
  - **Every route in `OPEN_API_ROUTES` has a handler and every handler a route**, by the type of the
    handler table, and the spec sweeps the table rather than a list of its own.
  - **An `OperationRefusal` is answered with its status and its sentence**, a 409 from the registry
    also naming `runningOperation` (`ApiErrorResponse` in `lib/ui/Contracts.ts`); anything else is a
    500 sentence, and the truth goes to the terminal through `writeToTerminal`, past the registry's
    console patch, so a path in an error message never lands in the log the page shows. Its own
    optional `redactText` is passed straight to `createOperationRegistry` and is also applied to
    every `OperationRefusal` message the server itself turns into a response — a refusal made before
    an operation has done anything (a sync on an unreachable mount, say) can quote a source path too.
  - **The actions that change the corpus without being operations** — the checkpoint, adding or
    removing a source, setting a config key — **hold the registry's lock for their whole duration**
    (`registry.hold`), and an accepted `POST /api/shutdown` puts it in its stopping state
    (`registry.beginStopping`). The design listed only the operations as serialised; each of these
    would pull the ground out from under a sync halfway through. They first asked at their door and
    then awaited unguarded, so a sync could start inside a checkpoint's lint gate, and the shutdown
    checked once, so an operation could start in the delay before the stop.
  The label routes (`lib/corpus/label/server/LabelRoutes.ts`) are mounted as they are, their
  responses given this server's headers, and their commit gated by an adapter over the registry
  under the name `label-commit`. `DELETE /api/sources` takes the mount as a query parameter
  (`?mount=&purge=`) rather than a path segment, because the root mount is the empty string and a
  path segment cannot be empty.
- `lib/ui/server/OperationRegistry.ts` — `createOperationRegistry`, `OperationBusyRefusal`,
  `OPERATION_START_GRACE_MILLISECONDS`. One mutating operation at a time, corpus-wide, a second
  refused with a 409 naming the first; a `sequence` so a superseded run's late report or finish is
  dropped; the `GET /api/operation` state. It **patches `console.log` and `console.error` while its
  one run stands** to keep the last 200 lines for the page, and restores them when the run
  finishes — the deliberate exception its header names, safe only because runs are serialised. What
  a spawned Python script writes to an inherited stderr is not captured, and `docs/backlog.md`
  carries that. An operation route holds its request until the operation has reported a stage,
  settled, or 250 ms have passed, so a refusal made at the operation's door becomes the route's
  status rather than a line in a log; the label commit is admitted by hand (`begin`) and stays one
  synchronous request. `hold` runs an action under the same lock without making it an operation —
  nothing logged, nothing in `GET /api/operation` — and a start it refuses names the action and
  carries no `runningOperation`; `beginStopping` is the one-way state an accepted shutdown sets. A
  granted label commit's ticket also carries `writeToTerminal`, so the routes' own two failures reach
  the terminal past the console patch. Its optional `redactText` — `cli/open/OpenCommand.ts` passes
  `createSourcePathRedactor()` (`cli/open/SourcePathRedaction.ts`) — is applied to every captured log
  line and to both kinds of outcome before they are stored, so a source path a mirror or filesystem
  error happens to quote never reaches the page. Paths *inside* the working directory — a card path,
  a lint message, an org chart's query command — are not source paths and do reach it, on purpose.
- `lib/ui/server/SearchOperation.ts` — `createSearchOperation(handler: OpenSearchHandler)`, which is
  `OpenOperations['search']`, plus `OpenSearchRequest` and `NO_SEARCH_INDEX_SENTENCE`. It is what the
  dashboard server did around its search route, moved behind the operation because a `Bm25Index` is
  not a shape the environment-neutral contracts can name. Three properties are the module, and each
  can be quietly undone:
  - **It writes nothing**, so a corpus with no index answers 503 naming `vkb index` rather than
    building one the way `vkb search` does. A person at a terminal can wait for a corpus-wide build;
    a search box cannot ask for one.
  - **The index is reloaded whenever the artifacts move**, behind a key of size and mtime over
    `bm25.json`, `expansion.json` and the three dense files — **one of the three accepted exceptions
    to the clock invariant** (`searchIndexIsStale`, this key, and the embedding slot's
    `starting`-claim bound), on the invariant's own terms, since these are files this tool wrote minutes ago rather
    than corpus documents that were re-exported. The key buys *identity* as well as freshness: the
    same `Bm25Index` object answers every request until the disk moves, which is what lets
    `cli/open/OpenCommand.ts` memoise its dense store on it.
  - **The ranking is injected.** What the command hands over is `searchHandlerFor`'s
    `hybridSearch`, closed over the llama.cpp child it started — lexical when it holds none, fused
    when it does, and saying which; what the spec hands over is a fake.
- `lib/ui/server/util/LocalSessionUtil.ts` — `tokensMatch`, `readSessionCookieValues` (every cookie of
  the name, not the first: another loopback program can plant one ahead of the real one),
  `sessionCookieHeaderValue`, `portScopedCookieName`, `bootstrapUrlFor`, `bootstrapTokenOfferedIn`,
  `originIsThisServer` and `declaresJsonBody`: the credential mechanics as pure functions over
  strings, each taking the caller's cookie name and port rather than closing over one. It is the
  server's own `util/` because the server is its one reader: it was promoted to `lib/utils/` when a
  second loopback server was committed to, and came back down on 2026-09-11 when both that server and
  the label server were replaced by this one — `lib/utils/CLAUDE.md` keeps the history. The
  *argument* for a credential at all stays in `lib/ui/server/OpenServer.ts`'s header, and so does
  everything that is server state or policy: the bootstrap token's minting and retirement, and the
  two-tier read/mutate same-origin decision. `tokensMatch` stays the hand-written loop rather than
  `crypto.timingSafeEqual`; a move is not the place to change what a credential comparison does.
- `lib/ui/server/util/LocalSessionUtil.spec.ts` — each function against its own contract rather than
  through the server's HTTP suite, which can only ever exercise one cookie name, one port and the
  headers a browser really sends: a jar holding several cookies, a cookie planted under the same name
  ahead of the real one, a quoted value, a value containing `=`, an absent header, another server's port on the same host, and the `+json` suffixes and form
  content types the JSON check exists to refuse.
- `lib/ui/server/OpenServer.spec.ts` — in a subprocess over a fake `OpenOperations` that echoes what it
  is handed. Every route answering what its operation answered, driven off `OPEN_API_ROUTES`; every
  session and guard pin the retired label and dashboard servers' suites held; the page and its
  chunks under the headers; a write-nothing sweep over every GET route; a thrown refusal on every
  route that runs an operation; the 409 from two concurrent starts and from every corpus-changing
  action meanwhile; every such action holding the lock through a slow fake, and an accepted shutdown
  refusing what arrives before the stop; a label commit polled under `label-commit`, and its terminal
  lines kept out of the operation log; a cookie planted ahead of the session's; the build-failure
  sentence. In a subprocess because
  `lib/platform/Paths.ts` resolves the working directory at module load.
- `lib/ui/server/OperationRegistry.spec.ts` — in process: the 409, the sequence, the log's last
  lines and the console restored, the refusal before and after an operation starts, the grace, a
  hold refusing everything for as long as it runs, and the stopping state.
- `lib/ui/server/SearchOperation.spec.ts` — in a probe over a scratch corpus: the `--json` key order,
  `languagesPerQuery` present and empty, every hit carrying the card's `status` and `confidential`
  and no card path, a card hit quoting nothing (with a card chunk that matched, so the rule is
  exercised), the request as the handler receives it, one index object while unmoved and a new one
  after, the 503, and nothing written.

## The page — `lib/ui/web/`

React and TypeScript, built by `lib/ui/server/OpenServer.ts` from `lib/ui/web/OpenPage.html`.
`docs/design/open-ui.md` §4 is the design; what follows is what an editor here has to keep true.

- **Every page module is flat in `lib/ui/web/`.** A subfolder would be a sibling feature under
  `lib/ImportDirection.spec.ts`'s rules 2 and 3, and a tab importing a shared component across it
  would fail the guard. **No spec lives here**: `bun test` would find it, and the root project
  excludes this folder, so it would compile with neither set of types.
- `lib/ui/web/tsconfig.json` — the page's TypeScript project: the DOM library, `jsx: react-jsx`, no
  Bun or Node types, the root's strictness by `extends`, and `lib/ui/Contracts.ts` included by name.
  The root `tsconfig.json` excludes `lib/ui/web/**`, and `bun run typecheck` runs both.
- **The server's policy is `default-src 'self'`**: no inline script, no inline `<style>`, no `data:`
  URI, and no load from anywhere but this server. That is why the theme is applied in
  `lib/ui/web/Main.tsx` before React renders rather than in a `<head>` snippet — which leaves a
  brief flash for a reader whose choice differs from the operating system's, entered in
  `docs/backlog.md` — and why React's `style` objects are the only inline styling (the policy does
  not reach the CSSOM). A library the page needs arrives through the bundle as a dependency, never
  from a CDN.
- The shell: `lib/ui/web/OpenPage.html`, `lib/ui/web/Main.tsx`, `lib/ui/web/App.tsx` (header,
  tablist, the notices the page handles once — 401, no answer (taken down by the next request the
  server answers), 503 with a button when its sentence
  names `vkb index`, `vkb sync` or `vkb extract --all`, and 409 naming the running operation — and the
  tab panels, each a `React.lazy` module kept mounted once shown), `lib/ui/web/TabNavigation.ts`
  (hash, else `vkb.open.tab`, else the first — a malformed hash names no tab; `TabProps`),
  `lib/ui/web/RenderErrorBoundary.tsx` (one around each tab panel and one around the shell, so a tab
  that throws while rendering shows its error in its own panel and the others keep working; a tab
  whose module failed to load gets **Reload page** instead of Try again, since `React.lazy` keeps
  the rejection — `App.tsx`'s `lazyTab` turns the failure into a `TabModuleLoadFailure` after asking
  `/` whether the server now serves another build, and the panel then says *vkb open was restarted
  since this page loaded*),
  `lib/ui/web/UseTheme.ts` and
  `lib/ui/web/ThemeControl.tsx` (system → light → dark under `vkb.open.theme`; `system` writes no
  attribute), and the two stylesheets `lib/ui/web/OpenPage.css` (the layout) and
  `lib/ui/web/EditingTabs.css` (the editing tabs' layout, linked after it).
- The plumbing every tab uses: `lib/ui/web/Api.ts` (one function per route, one `ApiError`,
  `subscribeToApiErrors`, which is how the shell hears a failure whoever made the request, and
  `subscribeToApiSuccesses`, how it hears that a server it reported as not answering answers again),
  `lib/ui/web/UseOperation.ts` (the one copy of `GET /api/operation`, polled every 500 ms while the
  page started something, something is running, or a caller holds `watch()`, every 3 s otherwise so an
  operation started elsewhere shows, and not at all while the page is hidden; the start helpers;
  `useOperationFinished`, which is how tabs reload after a sync), `lib/ui/web/UseApiResource.ts`,
  `lib/ui/web/SharedResources.ts` (the corpus payload, fetched once for every tab that reads it),
  `lib/ui/web/SharedComponents.tsx`, `lib/ui/web/Format.ts` — whose `categoryAsSpelledIn` shows a
  category as the document's own path spells it, while the wire's `category` stays the lowercase key
  `categoryOf` makes and every comparison uses.
- **Focus never falls to `<body>`.** `lib/ui/web/SharedComponents.tsx` holds the one fallback,
  `focusSomewhereStable` — the Operations status (`OPERATIONS_STATUS_ELEMENT_ID`) when this page has
  just started an operation (`operationWasJustStartedHere` in `lib/ui/web/UseOperation.ts`: a start
  request out, or answered and not yet rendered) and the control was in a tab, else the nearest open
  dialog, `data-focus-container` or tab panel — and `useFocusKeptOnThePage`, installed once by
  `lib/ui/web/App.tsx`, which hands focus to it when the control holding it is disabled or removed,
  and records a click's target as well as `focusin`'s, since a page whose window lacks focus fires no
  `focusin`. Focus taken from a control that was only disabled is lent (`focusLoan`) and handed back
  once the control is usable again, if it still rests where it was sent — never from the Operations
  status. `ConfirmButton` moves focus to Cancel as it asks and back to the button as it is answered,
  or to the fallback when the button comes back disabled. A button busy with its own request —
  Search, Check coverage — says so with `aria-disabled` and refuses in its handler. The Operations
  panel takes focus as it opens and returns it to the toggle on Escape or close. Search and Coverage
  announce one sentence per answer (`searchAnnouncementFor`, `coverageAnnouncementFor`) from an
  always-mounted live region of their own, through `lib/ui/web/AnswerExchange.ts` — a reducer that
  holds each answer with the question it answered, empty while a question is out and a new text for
  every answer — rather than making the results live, and the stopped-server overlay makes `#root`
  inert rather than only covering it.
- The read tabs: `lib/ui/web/CorpusTab.tsx`, `lib/ui/web/SearchTab.tsx`, `lib/ui/web/WorklistTab.tsx`,
  `lib/ui/web/QualityTab.tsx`, `lib/ui/web/CoverageTab.tsx`, `lib/ui/web/GlossaryTab.tsx`, with
  `lib/ui/web/CardDialog.tsx` (a native modal; returns focus), `lib/ui/web/CardMarkdown.tsx` (card
  Markdown to elements, never to markup), `lib/ui/web/FindingList.tsx` and
  `lib/ui/web/ResultRowParts.tsx`. The Corpus tab's **ignored files** toggle reads `GET /api/labels/state`
  — the label feature's route, asked only while the toggle is on — rather than a key of its own on
  `GET /api/corpus`, so the tree's pre-resolved `effectiveLabel` decides what is listed and every other
  reader of the payload pays nothing for it. `useOpenInApplication` and `OpenAttemptStatus` in
  `lib/ui/web/SharedComponents.tsx` are the one open request, shared by the dialog's button and a
  catalog card's double click. A search hit shows the snippet it carries and nothing wider: there
  is no `vkb context` route, and `docs/backlog.md` carries one. The editing tabs and the Operations
  panel are `lib/ui/web/LabelsTab.tsx`, `lib/ui/web/SourcesTab.tsx`, `lib/ui/web/ConfigTab.tsx` and
  `lib/ui/web/OperationsPanel.tsx`. The Sources tab draws the org tool's documented `person` answer
  as one card per person and falls back to a generic view — labelled fields and lists — for any
  other shape or `schemaVersion`; the server passes the answer through untouched, and the page takes
  every `contact` key out of an answer before either view draws it. What it reads off another
  program's JSON is looked up in a `Map` (`matchedOn`), and only the documented `manager: null` is
  "the top of their chain" — an absent or malformed manager is left off the card. A lookup typed past
  is aborted, and the route hands the request's signal down so the tool's process stops with it.
  While the lookup is off, the notice shows the server's own reason and a **Check again** that
  re-reads `GET /api/orgcharts`, since a probe that ran out of time is asked again on that request.
- `lib/ui/web/ConfirmDialog.tsx` is the one modal confirmation (native `showModal`, a completed focus
  trap, focus returned to the opener or, when the opener has gone with its row, to
  `focusSomewhereStable`; the confirm button says "not now" with `aria-disabled` rather than
  `disabled`, which would drop the focus it holds), for what cannot be taken back or reaches the network; `lib/ui/web/StopServer.tsx`
  is Stop server for the Operations panel and the Config tab's restart notice, and the page that
  replaces this one once the server has gone.
- **What a row says is the CLI's.** The `expanded "<q>":` line is grouped as `cli/search/SearchCommand.ts`
  groups it, the coverage closing line is its `CANDIDATES_NOT_FINDINGS` word for word, and a fused
  rank is printed as `#N` and never as a number. None of it can move a ranking; all of it can drift,
  and the command is the reference when it does.
- **A search or coverage row quotes no card.** The served search answers a hit that matched on the
  summary card with an empty snippet, as `vkb search` does for every reader, and the row says
  *matched on its summary* instead (`matchedOnItsSummary` in `lib/ui/web/ResultRowParts.tsx`). The
  card facts a hit carries are shown as the CLI's title shows them — `[draft]`, `[archived]`,
  `[duplicate]` (`CardStatusBadge`) and the confidential mark, which follows the hit's own
  `confidential` before the catalog's, since an uncarded document marked by its filename is in no
  catalog entry. A hit names no card file, so its card is found in the catalog. **The card dialog
  and the Corpus tab's catalog do show card prose, on purpose**: the rule is that no *agent* reads a
  card, and this page is a person's — the successor of the dashboard, which went on showing cards
  whole after search stopped quoting them.
- **The stars are the one executed copy.** `lib/ui/web/ReliabilityStars.ts` spells `describeReliability`
  a second time, imports nothing, and `lib/ui/ReliabilityStars.spec.ts` transpiles and *runs* it against
  the library — reading it rather than importing it, because an import from `lib/ui/`'s flat level into
  this folder is the rule-3 edge the layer guard asserts does not exist. The same spec fails any other
  page module that writes a star glyph. It is the only copy of library code the page carries, and it
  can move no hit; a copy that could move one would need an executing pin before it could exist.
- **Colour**: `lib/ui/web/Theme.css` writes every one; `lib/ui/web/OpenPage.css` and
  `lib/ui/web/EditingTabs.css` write the layout and none. `lib/ui/Theme.spec.ts` walks the whole folder
  — `.tsx` string literals, inline `style` objects and JSX colour attributes included — and holds the
  three-block and twin rules that came from the dashboard generator's suite, plus three of its own:
  nothing outside `Theme.css` reads a `--dark-` or `--light-` value directly, every `var(--name)`
  read is declared, and every text colour clears 4.5:1 and `--accent-edge` 3:1 (WCAG 2.2 AA) on
  `--bg`, `--surface` and `--surface2` in both themes — and every colour painted over a wash or a
  fill against the composite of what it lies over (`COMPOSITED_PAIRS`, each entry naming the rule that
  paints it, which must still exist and read its tokens) — with the arithmetic and the compositing
  held to reference values. The grounds under a wash are read off the layout by hand, a stated
  limit. The palette the label screen had forked and let drift was reconciled into
  `Theme.css` in the port rather than carried.

## The Labels tab — what the port has to keep

The retired `vkb label` screen, ported whole into three modules beside `lib/ui/web/LabelsTab.tsx`:
`lib/ui/web/LabelTree.ts` (the flattened tree and every question asked of it against the *staged*
state — pure, no React), `lib/ui/web/UseStagedLabels.ts` (the staging, the preview, the commit and
its fingerprint, the 412 and 428 read from `ApiError.body`, the dirty flag the Stop server dialog
reads) and `lib/ui/web/LabelTreeViewport.tsx` (the windowed rows and the keys — windowed because a
mapped list over 574 rows is the kind of port that is only found wrong on the real corpus; the row
height is `LABEL_ROW_HEIGHT`, written onto each row inline so no stylesheet holds a second copy). The
routes behind it, and the half of every rule below the server enforces, are
`lib/corpus/label/CLAUDE.md`'s.

- **Staging is the whole design.** Every click changes page state and nothing else; the routes are
  asked only "what would this do" (the preview) until Commit, and enforcement then runs once against
  the final state — applying intermediates would make "ignore this folder, then keep four files in
  it" delete four hand-written cards and ask for them back. A preview is adopted only when its
  echoed state and labels version equal what is staged and held now (`previewDescribesStagedState`),
  never by which request was in flight; Commit sends that preview's fingerprint and the
  `labelsVersion` it was measured against, which the route recomputes and refuses on mismatch (412)
  or absence (428), and refuses again with 412 carrying `labelsChangedOnDisk` when the file has moved
  since.
- **Every path-keyed dictionary is a `Map`, never an object** — a folder can be named `__proto__` or
  `constructor`, and the ratings are keyed by the same paths — converted only at the wire, through
  the one value-agnostic pair `labelsMapFromServerRecord` / `labelsRecordForServer`. The keys are the
  state route's own spelling and the page normalises none of them, never turning a backslash into a
  separator; `lib/corpus/label/LabelKeyAgreement.spec.ts` sweeps these modules for exactly that.
- **Two view modes, one tree.** *Data* and *Reliability* show the same rows in the same order — the
  tree is flattened once and never re-flattened, so a row does not move when the mode changes — and
  the mode is remembered per browser under `VIEW_MODE_STORAGE_KEY`, never sent to the server.
  Reliability mode puts five stars on every row whose effective label is DATA, folders included, an
  exact rating drawn apart from an inherited one; an IGNORED row gets no control and its rating stays
  staged and inert. The keys are `0`–`5`, `+`/`=` and `-` (half a star from the row's *effective*
  value, clamped) and `Backspace` (clears the exact entry) — and `d`/`i`/`u` are inert in Reliability
  mode while the star keys are inert in Data mode, because both edits are silent and a key meant for
  one axis must never edit the other. The tiles become *rated* and *unrated*, where unrated means the
  mode decides (`nodeIsUnrated`: no entry of its own and no rated ancestor); under `opt-in` the
  unrated tile jumps to the next one and an Unrated toggle filters the tree. Only one worklist filter
  is live at a time: switching modes, flipping the reliability mode or Discard clears both.
- **Shared across both modes**: the pending bar, counting both kinds of change whichever mode is
  showing; the Commit button and its fingerprint; `describeNodeForTooltip`, which states the rating
  and its route in the sentence shape it uses for the label; Discard, which resets both axes. Every
  staged rating goes through `roundedReliabilityValue` first, so the file never carries
  `0.7999999999999999` — the file itself accepts any number in [0, 1], because a hand edit may be finer
  than a star — and `reliabilityStarGlyphs` draws every star the tab shows, through
  `lib/ui/web/ReliabilityStars.ts`.
- **An image is decided twice.** `imageStatusOf` (`lib/ui/web/LabelTree.ts`) folds an image's staged
  label and its `readingState` into five states — `undecided`, `unread`, `stale`, `read`, `ignored`.
  Its test is an exact staged `data` entry on the picture's own path and deliberately **not**
  `inheritedFrom === null`, since the blacklist default reaches `data` with no ancestor at all and is
  no more a decision about this picture than a folder's label is. Four affordances hang off it — the
  `◈` row icon, the badge shown *instead of* `no card`, the count tile and the image filter — and the
  tile's jump keeps a cursor (`lastJumpedImageNodeIndex`) and continues past it, wrapping
  (`jumpToNextUndecidedImage`), so the first undecided image a person means to come back to does not
  make the tile useless. `revealNode` clears whatever stands between a jump and its row — a filter,
  collapsed ancestors, a viewport scrolled elsewhere — centres the row, and hands focus back so the
  keys work without another click.
- **A tree read that lands while something is staged is rebased, never refused.** `adoptServerState`
  makes the answer what is on disk, labels version included, and `rebaseStagedEdits` re-applies every
  staged edit that still changes something — by path, so a label or rating set on a document since
  renamed stays on the old path and one cleared there is dropped, having nothing left to clear. The
  tab counts both from the paths edited before the rebase (`editedPaths`), clears included, and never
  says nothing is left to commit while one was dropped. Three reads take that route: the
  one a `labelsChangedOnDisk` refusal asks for, the one after **a sync that finishes while something
  is staged** — whatever its outcome, since a failed sync may already have saved the labels it
  migrated — and a read that was in the air when an edit was made. Only a commit in flight defers a
  read (`deferred`), and a read that answers with the very version just refused as stale hands the
  person a Retry rather than looping (`inconsistent`). The tab says *The labels changed on disk since
  this tab loaded them* whenever the version moved under staged edits that still change something.
