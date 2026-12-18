# CLAUDE.md — lib/corpus/label/ (enforcing the labels, and the routes that set them)

The label feature: the three routes `vkb open` mounts under `/api/labels/` — the state, the preview
and the commit — through which a person marks documents and folders DATA or IGNORED **and rates how
much they trust them**, the sweep that makes an IGNORED label true of what is already on disk, and
the wire shapes the routes speak. **There is no server here and no page.** The loopback bind, the
session, the same-origin proof and the JSON `Content-Type` demand are `lib/ui/server/OpenServer.ts`'s,
applied before any route in this folder is called. The screen is the Labels tab of `vkb open`'s page,
in `lib/ui/web/`, and what that port has to keep is written in `lib/ui/CLAUDE.md`. The `vkb label`
command, its server and the `web/` folder that held its screen went on 2026-09-11.

**The routes carry two axes and the sweep enforces one.** Scope says whether a document counts;
reliability says how much a ranking should weigh it, and it deletes nothing — `applySourceLabels`
reads no rating at all. An ignored document may carry one: it is inert while the document is
ignored and in force again the day it is readmitted, which is why nothing here prunes a rating and
why the two axes are never resolved from each other.

**The rule that says whether a document counts is not in this folder.** It is
`lib/corpus/SourceLabels.ts`, one level up, and everything downstream — extraction, cards, search,
`INDEX.md`, and `Changelog.ts` beside it — asks *that* rather than deciding for itself. The two used
to be one module, and the cost was structural: the corpus's own event ledger had to reach down into
a feature to ask a scope question, and got a card-walking module with it. Read `lib/corpus/CLAUDE.md`
before moving anything back across that line; it is the file that carries the reasoning, and the
split is what let `lib/ImportDirection.spec.ts` drop its last flat-level-to-feature entry.

What stayed here is what opens a card. This folder is the one place under `lib/corpus/` that imports
from `lib/knowledge/card/` and `lib/content/extraction/`, and `lib/corpus/CLAUDE.md` states the rule
that permits it: **it may ask a card which documents it rests on, and never what the card says.**
`LabelEnforcement.ts` reads `card.sources` and nothing else off a card; the routes' `collectCards()`
is a path-keyed "has this got a card", and `imageReadingFactsOf` is a hash comparison. Reaching for
`purpose`, `keyPoints` or a rendered card would move this folder out of `corpus/` — read the
rationale there before adding an import, because the alternative (relocating `label/` under
`knowledge/`) was measured against the import graph and removes no folder-level cycle at all.

## Files

- `LabelEnforcement.ts` — `applySourceLabels`, the sweep deleting an ignored document's cards,
  extractions, sidecars and renderings, plus `cardRestsOnlyOnIgnoredDocuments`, the rule the linter
  and the index skip cards by. Those two answer by **one** function (`labelCardSources`),
  because a card the sweep removes and a card the pipeline skips have to be the same card. Its
  characteristic failure is as silent as the resolver's: a document left half-swept has an
  extraction search still reads. It resolves through `../SourceLabels` and never re-derives a label.
  *Which* files an ignored document left is no longer a question: everything derived from a document
  is **one folder**, named by `lib/platform/ExtractionLayout.ts`, and the sweep removes it through
  that module's `removeExtractionFolder` — which is where the guards a recursive delete needs now
  live: `resolveInsideRoot`, real path as well as lexical; an `lstatSync` refusal to follow a symlink
  planted where the folder should be; and the resolution of a folder whose name the filesystem stored
  in a different Unicode composition from the NFC path arriving here, which on ext4 and NTFS was the
  difference between a swept document and one whose text stayed in the index. The containment
  question is still asked here separately, because *this* sweep reports a path that escapes the tree
  and a silent refusal is a document nobody knows is still there.
  `lib/knowledge/card/Card.ts` removes the identical folder for a *deleted* document by calling the
  same function, so the two cannot disagree; they used to hold a list of filename patterns each and agreed only by coincidence
  (the sidecar was missing from both), then shared a predicate in the global util leaf, and the
  layout ended the question rather than patching it. `pruneDirectoriesEmptiedBySweep` is exported
  for that second sweep's sake too: `cli/sync/SyncCommand.ts` runs it over `SUMMARIES` after
  removing the cards of deleted documents. The two still do not agree fully — that path prunes
  `summaries/` alone, where this one also prunes the extraction tree — and closing it means this
  function reaching a home `lib/knowledge/` may import, which is the same placement question as the
  move below rather than a separate one.
  **Not its final home** — it deletes files, which makes it a stage; `lib/pipeline/` is where it is
  scheduled to go, and that move is what would retire the `corpus/label -> knowledge/card` edge.
- `LabelEnforcement.spec.ts` — the sweep against a real temporary corpus in a subprocess: a dry run,
  the real run it had to predict exactly, and a second run that must find nothing left to do. It
  builds cards, which is why it is here and not beside `SourceLabels.ts`.
- `LabelPayloads.ts` — every body the Labels tab and these routes exchange (`LabelTreeNode`,
  `LabelStateResponse`, the preview and commit requests and responses, `LabelCommitStageReport`),
  the commit callback's type `LabelCommitPipeline`, and `LabelEnforcementSummary`, which moved
  here from `LabelEnforcement.ts` and is re-exported there. It **imports nothing**: `lib/ui/Contracts.ts`
  re-exports these for `vkb open`'s page, which compiles with no Bun or Node types, so the unions
  `lib/corpus/SourceLabels.ts` and `lib/content/extraction/ImageReading.ts` own are declared here
  as `Wire…` twins (`WireSourceLabel`, `WireLabelMode`, `WireReliabilityMode`, `WireSourceLabels`,
  `WireImageReadingState`) — `SourceLabels.ts` cannot import them back, that being a flat level
  importing its own feature — and `lib/ui/Contracts.spec.ts` holds each twin to its original's
  keys and assignable to it both ways. The design had the contracts re-export these out of the routes
  module instead; `docs/decisions.md` records why a type-only import could not carry them. What a
  running commit reports is `LabelCommitStageReport`, handed to the gate's ticket. The body of the
  412 for labels that moved on disk is `LabelsChangedOnDiskRefusal`, whose `labelsChangedOnDisk` is how
  the page tells it from the other 412.
- `LabelFiltering.spec.ts` — the downstream filters (`buildIndex` in
  `lib/knowledge/search/Bm25.ts`, `scaffoldCards` in `lib/knowledge/card/Card.ts`) and the corpus
  with no labels file at all. It spans both halves of the split and imports each by name. It used to
  cover a third filter, the graph build; a filter that is removed is not one this suite can go on
  asserting, so it went with it.
- `LabelKeyAgreement.spec.ts` — `normalizeLabelKey`, `compareByCodePoint` and
  `isSkippableDocumentName`: the three functions the key spelling has to agree on with `py/sync.py`
  and with the page. Its own suite because a key that normalises differently on two sides
  fails as a label that quietly applies to nothing. It reaches up for all three — the first two
  from `../util/LabelKeyUtil`, the third from `../SourceLabels` — which is the shape of the split
  rather than a weakening: the agreement it pins is the feature's, so the suite stays in the
  feature's folder.
  **It also reads source rather than only calling functions**, and that half is the half that
  matches the file's name. Behavioural assertions describe what the surviving normaliser does; they
  cannot notice a *second* one appearing, which is the failure the docblock claims to hold shut —
  so re-inlining the drifted copy in the old label server left the whole suite green. Its source
  assertions close it: only `../util/LabelKeyUtil.ts` may define a normalizer, nothing under
  `lib/corpus/` may convert a backslash unconditionally, and `server/LabelRoutes.ts` must resolve
  through `normalizedLabelIndex` and `normalizedReliabilityIndex` rather than build an index of its
  own. The backslash sweep deliberately reaches **outside** this folder as well, into the page
  modules in `lib/ui/web/` that key documents — a copy reappearing there would reopen the same gap
  one layer up — and it asserts each file it sweeps still exists by path, because a sweep of a
  renamed file reads nothing. Its code-point pin is about what is *stored*: the tree the state route
  answers is shown in a numeric-aware collation instead (`compareNamesForDisplay` in
  `server/LabelRoutes.ts`), which is display order and reaches no file.
- The two functions it pins live in `lib/corpus/util/LabelKeyUtil.ts`, at the **layer's** util
  folder rather than this feature's, because `SourceLabels.ts` one level up needs them too and a
  feature's `util/` is not reachable from the folder above it. `isSkippableDocumentName` did **not**
  travel with them — it mirrors `py/sync.py`'s skip list and so answers "is this a document at
  all", which is a scope question, and it sits beside `SKIPPED_DOCUMENT_NAMES` in `SourceLabels.ts`.
- `server/LabelRoutes.ts` — `createLabelRoutes({ runPipeline, commitGate })`, returning the three
  handlers `state`, `preview` and `commit`, each `(request) => Promise<Response>`; plus the gate's
  contract (`LabelCommitGate`, `LabelCommitGateTicket`), `parseStagedLabelsPayload`,
  `labelsVersionOf` and `computeStagedLabelsFingerprint`. It is the feature half of the server
  `vkb label` used to start, taken out whole: validation, the filesystem tree walk, the preview, the
  commit and every refusal the feature makes. The walk orders each folder's entries for a person —
  folders first, then `Intl.Collator('en', { numeric: true })` with code point breaking its ties
  (`compareNamesForDisplay`), so `document-24` precedes `document-120` on every machine — and that is
  the one ordering here not by code point, because it is display and reaches neither the labels file
  nor py/sync.py. **Every handler answers with a `Response` and never throws**: a refusal
  is this module's private `HttpError`, answered with its status and a `{ error }` body, and anything
  else is logged to the terminal and answered with a 500 sentence, because its message may quote a
  path on somebody's disk. A working directory that is not configured is a 503 per request rather
  than a refusal to be constructed, because the server mounting these may be running anywhere —
  `lib/tooling/dev/OpenPageHarness.ts` starts one wherever it is run.
- `server/LabelRoutes.spec.ts` — the routes in a subprocess, driven with `Request` objects over the
  probe's stdin and stdout; see Tests below.

## A commit

- **It is one synchronous request, and stays one.** Every refusal it makes is a status line — 400,
  428, 412, 409, 503 — and a status line cannot follow a progress event already sent; the
  fingerprint contract, too, is a question asked and answered in one exchange. The order is the
  contract: parse (400), the claimed fingerprint (428 absent), the claimed labels version (428
  absent), the fingerprint recomputed over the staged state and that version (412 wrong), **then**
  the gate (409), then the documents-folder precondition (503), then the labels on disk at the
  claimed version (412 with `labelsChangedOnDisk`), the restored-documents walk, the same version
  check once more, and save, read back, sweep, pipeline. A malformed or unpreviewed commit is refused
  before the gate is asked, so it never holds the corpus-wide slot; a stale one is refused after,
  because only inside the grant can the check not be made false before the save.
- **The gate is the caller's, not this folder's.** `commitGate.begin()` answers granted — with a
  ticket — or refused, naming the operation that is running, which the 409 repeats. In production it
  is `vkb open`'s corpus-wide operation registry, because a label commit must not overlap a sync any
  more than a second label commit; a lock this feature kept to itself used to refuse only the
  second. The routes report every step to `ticket.reportProgress` — their own two (saving,
  sweeping), then whatever the pipeline names down to the dense stage's embedding count — write their
  own two failures, an unreadable documents folder and a failed rebuild, through
  `ticket.writeToTerminal` rather than `console.error` (a granted commit runs under the registry's
  console capture, and both quote a path the page must not show), and call
  `ticket.finish` **exactly once, from a `finally`**, on every path out of a granted commit: the
  answer (`ok: true` with a one-line summary), a pipeline that failed (`ok: false` with the same
  sentence the page is given), the 503, and a throw nobody foresaw. The reporter goes quiet the
  moment the commit is over, so a late report from a pipeline that has already been answered for can
  never be shown as the step of whatever runs next.
- **It never syncs**: it saves, sweeps, and runs the `runPipeline` callback it was constructed with
  — in production `labelCommitRebuild` in `cli/open/OpenOperations.ts`, calling
  `rebuildDerivedArtifacts` from `lib/pipeline/Rebuild.ts` (the same function `vkb index` calls,
  shared so the two cannot drift). Newly allowed documents wait for the next `vkb sync` — the commit
  response's `restoredDocuments` is how the page says so — and a commit therefore needs no access to
  the source, mounted or otherwise. Do not reintroduce a `runSync` injection; the rationale is on
  `labelCommitRebuild`, and it refuses a *sync*, never the rebuild.
- **`runPipeline` is required, and this folder does not import `lib/pipeline/`.** It once defaulted
  to a lazily-imported `rebuildDerivedArtifacts`, which made `lib/corpus/label/` depend on the
  orchestrator that composes features — an inversion `lib/ImportDirection.spec.ts` was
  allowlisting. The command supplies the callback, and the `import()` stays *inside*
  `labelCommitRebuild` so a session whose Commit button is never pressed does not pay for the card
  and tokenizer stack at startup. Do not make the option optional again: a caller that forgot it
  would commit with no rebuild, leaving search answering from documents the user had just withdrawn.
- **A failed rebuild is a saved commit.** The labels are the user's decision and are on disk by
  then; rolling them back would discard it, so the response is a 200 with `pipelineRan: false` and a
  fixed sentence naming the terminal and `vkb index`, never the exception.
- **The commit checks what is on disk as well as what was staged.** The fingerprint names the staged
  state, which proves a preview reported on it and says nothing about the file under it — and a
  commit writes all four keys, so without more a second tab's commit silently undid the first's
  (found by a UI review: Folder 1 readmitted with its cards already deleted, under a confirmation
  naming only Folder 0), and a commit from a tab loaded before a sync wrote a renamed document's
  label back to the old path. So the state carries `labelsVersion` — `labelsVersionOf`, a digest of
  the record `loadSourceLabels` made of the file, from the same read the tree was resolved from; a
  missing file's version is the defaults' — the preview and the commit must claim it (428 absent),
  the fingerprint folds the claim in, the preview refuses a moved disk so a tab learns at its next
  edit, and the commit refuses one inside the granted section. **Why the record and not the bytes**
  is written at `labelsVersionOf`: one read gives the page both the state and its version, where a
  byte digest needs a second read that can pair one file's version with another's labels, and all
  the bytes add is layout and entries the reader drops, which decide nothing. The commit answers with
  `savedState` and `labelsVersion`, read back after the save, so the page's next commit is not refused
  over its own. **Two windows are left**, both a `vkb sync` run in a terminal — another process,
  holding no lock this one can see. Its rename migration saving between the commit's second check and
  the rename is written over, one file read wide; and that migration, which reads the labels file
  itself immediately before it saves, writes over a commit only when the commit's save lands between
  its read and its rename. It used to save the copy the sync loaded at the top of its run, undoing
  any commit made while the sync mirrored and classified; from the migration on, the sync sweeps and
  fingerprints the file as the migration left it, and only its two Python calls keep the start-of-run
  copy (`cli/sync/SyncCommand.labelsDuringSync.spec.ts`). Closing either window would need a lock both
  processes honour.

## What the routes carry

**Staging is the page's, and the routes are what make it enforceable.** The page mutates only its own
state and asks the preview "what would this do" (always a dry run) until Commit, and enforcement then
runs **once against the final effective state** — applying intermediates would make "ignore this
folder, then keep four files in it" delete four hand-written cards and ask for them back. How the
page stages is `lib/ui/CLAUDE.md`'s; what this side guarantees is below.

**The payload contract, all four keys required.** The preview and the commit take
`{mode, labels, reliabilityMode, reliability, labelsVersion}` (plus `previewFingerprint` on a commit),
the version refused with a 428 when absent rather than defaulted, on the argument below, and
`parseStagedLabelsPayload` refuses anything else with a 400 naming the field or the path: an unknown
mode, an unknown reliability mode, a rating that is not a finite number in [0, 1] (a rating written
as a string included — no coercion), and a rating path it would refuse as a label path. **Required
rather than defaulted**, because the defaults were the data-loss window: a commit saves the staged
record, so a body with no reliability half wrote `"reliability": {}` over whatever the file held.
`computeStagedLabelsFingerprint` hashes `[labelsVersion, mode, labelEntries, reliabilityMode,
ratingEntries]`, so a commit whose *ratings* were never previewed is refused exactly as one whose
labels were not — the fingerprint names the state about to be written, not the damage it does — and
a preview measured against one labels file cannot be quoted for a commit claiming another. The
version enters as the payload's claim, so the function stays pure; whether the claim is still true is
`labelsOnDiskAtClaimedVersion`'s question, with its own 412. The preview's enforcement
summary is unchanged: ratings delete nothing.

**The state** carries `reliabilityMode` and the whole `reliability` record beside `labels` — the
whole record, because a rating on a path no longer on disk is still a decision and a page staging
only what the tree shows would drop it on the first Commit — plus three fields per node,
`explicitReliability` (null, and **never** falsy-tested: 0 is a rating), `effectiveReliability` and
`reliabilityInheritedFrom`, carried down the walk exactly as the label's `inheritedFrom` is and
resolved through `normalizedReliabilityIndex` + `resolveReliabilityFromIndex`, never a second walk.
`LabelKeyAgreement.spec.ts` requires both index calls in `server/LabelRoutes.ts` by name. Every node
is pre-resolved even though the page could compute `effectiveLabel` itself — and does, for the state
being edited — because the *initial* answer has to come from the resolution the pipeline will use,
so that a disagreement between the two shows as a visibly wrong first render rather than a silent
difference at commit time.

## Images are the one document decided twice

Every other document gets one question: in or out. An image gets a second, because its extraction is
a vision reading *authored* from outside vkb rather than a measurement, and `imageReadPermissionOf`
(`lib/content/extraction/ImageReading.ts`) accepts **only** a `data` entry written against the
picture's own path as permission to produce one. An image inheriting `data` from its folder is
therefore in a state nothing downstream can resolve and only the Labels tab can — and it renders
identically to a settled document unless the page says otherwise.

The state carries two extra fields for it: `isImage` (from `isImageDocument`, so the extension
list stays defined in one place) and `readingState` (`none` / `current` / `stale`, filled in by
`attachImageReadingStates` after the walk — a second pass because the walk is what discovers which
files are images, and because hashing is IO the directory walk must not be serialised behind, in
batches of 16 so a picture folder of a few thousand files cannot exhaust the descriptor limit).
`readingState` is the **only** node field staging cannot move; the page recomputes everything else,
and how it folds the two into the five states it shows is `imageStatusOf`, described in
`lib/ui/CLAUDE.md`.

## Who may call the routes — never put a token in a page

The routes take no credential and check no origin: `lib/ui/server/OpenServer.ts` has done both
before it calls them, and the preview and the commit are its mutating routes, so they are the ones it
refuses without a positive same-origin proof and a JSON `Content-Type`. The page's fetch client,
`lib/ui/web/Api.ts`, sends the two details that makes necessary: `credentials: 'same-origin'`, so the
session cookie travels, and `Content-Type: application/json` on the preview and the commit — the type
a cross-site `<form>` cannot send. The session cookie is `HttpOnly` and never readable from script,
so no page code ever holds a token.

## Tests

`lib/corpus/label/server/LabelRoutes.spec.ts` runs the routes in a subprocess — `lib/platform/Paths.ts`
resolves the working directory at module load — and drives them with `Request` objects it builds
itself, one JSON line per call over stdin and one answer per line back, with a fake gate recording
every call made on it. It pins the state's walk skipping what `py/sync.py` skips, tree labels
compared node-for-node with `effectiveLabelOf`, `isImage` and all three `readingState` answers
against a fixture carrying one image per state, the preview writing nothing plus its
echo/fingerprint semantics, the commit refusing an unpreviewed state (428, 412) and every payload
rejection (400) **without asking the gate**, a body that is not JSON, JSON with `no-store` on every
answer, the commit deleting what it reported, survival of a rejecting pipeline, and the production
pipeline — `labelCommitRebuild` imported from `cli/open/OpenOperations.ts`, lazily, so only that one
test depends on the command surface. On the reliability axis it pins the same shape: every node's
rating **and its route** against `resolveReliability`, the three routes named on the nodes that take
them (including the rating of 0 on an ignored document, which is both awkward cases at once), a
commit whose ratings were never previewed refused with a 412, and a commit that saves all four keys,
deletes nothing and still rebuilds. The gate: a refusal is a 409 naming the running operation that
changes nothing; the steps reach the ticket in order and a report after the answer is dropped; and
`finish` is called once on every path out of a granted commit, the 503 and a forced unforeseen throw
(a directory where `saveSourceLabels` writes its temporary file) included. Each of the gate's pins,
the gate-order pin and the `no-store` pin was watched failing against a mutation of the routes
before it was trusted. The labels version has a block of its own: the version tracking what the file
says rather than its layout, a missing file's version refusing a commit once a file with a decision
appears, a 428 for a request naming none, the review's two tabs refused **inside** the gate (begin,
then a finish carrying the refusal) with both tabs' labels on disk after the rebase, a label moved by
`migrateLabelsForRenames` — which the probe runs, as sync does — not written back to the old path,
a preview of one version refused for a commit claiming another by the fingerprint's own 412, the
version moving with each of the four fields alone, and the commit's answer read back from the file
rather than built from what was sent — the commit spells a key (`Alpha/`) the writer rewrites.
Each was watched failing against a mutation: a byte digest, no version on the preview, no in-gate
check, the check moved before the gate, no 428, and the version left out of the fingerprint; and a version blind to the ratings, to the label mode or
to the reliability mode, and a `savedState` or `labelsVersion` built from the staged state rather than
read back — five mutations that had each left the suite green. The
display order has one test, watched failing against code-point order.

The bind, the cookie exchange and bootstrap retirement, the credential and cross-origin refusals,
the `Content-Type` demand and an unknown route answering JSON are the unified server's pins, in its
own spec, once for every route it mounts.

Nothing in this folder pins the screen, and there is no headless-browser suite. The Labels tab is
verified the way `docs/design/open-ui.md` §4 says the page is: through `vkb open` on a fixture corpus,
in **both view modes** and both reliability modes inside the second. `lib/tooling/dev/OpenPageHarness.ts`
serves every other tab without a corpus, and not this one — the label routes read the working
directory rather than an operation.
