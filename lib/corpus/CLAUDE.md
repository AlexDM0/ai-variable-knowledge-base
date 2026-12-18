# CLAUDE.md — lib/corpus/

The mirrored working copy and its ledgers: where a corpus draws from, how the copy is made to match,
what changed between two runs, and which of it is in scope at all. Everything here is about *files
and their identity*. A module that wants to know what a document **says** belongs one layer up, not
in this folder.

**The rule is about meaning, not about imports, and the difference is `label/`.** The flat part of
this folder opens no card and no extraction at all. `label/` opens both —
`label/LabelEnforcement.ts` imports `knowledge/card/CardFiles`, `knowledge/card/CardIo` and
`knowledge/card/CardSchema`, and `label/server/LabelRoutes.ts`
adds `knowledge/card/Card` and `content/extraction/ImageReading` — and it is still in scope here,
because of *what it takes from them*. It reads `card.sources`: the list of document paths a card
names. It never reads a title, a purpose, a key point or a claim; the sweep's own delete is one
folder named by `lib/platform/ExtractionLayout.ts`, which every feature may reach and which is not
an edge at all (it replaced a shared filename predicate in the global util leaf, and that in turn a
shared sidecar-suffix constant — the layout made both unnecessary), `collectCards()` is a path-keyed
map answering "has this document got a card at all", and
`imageReadingFactsOf` answers a hash comparison. Every one of those is a fact about *which file*,
which is this folder's whole subject. Read that as the tighter rule it is: **`label/` may ask a card
which documents it rests on, and may never ask it what it says.** State it by property, not by a
list of named fields to refuse — `.sources` is the one card property this folder may read, and
anything else read off a card (`.title` included, not only `purpose` or `keyPoints`) is the change
this sentence exists to refuse.

**The scope question is no longer in `label/` at all, and that is what makes the sentence above a
line rather than a hedge.** `SourceLabels.ts` sits at this flat level: it reads `.vkb/labels.json`
and resolves a path to `data` or `ignored`, opening nothing. `label/LabelEnforcement.ts` is the
sweep, and every one of the folder's `knowledge/card/` imports is in it. Before the split both lived
in one module, so `Changelog.ts` in this folder — the corpus's own event ledger — imported *down*
into a feature to find out whether a document counted, and got a card-walking module with it. That
was the last flat-level-to-feature edge anywhere in `lib/`, and `lib/ImportDirection.spec.ts` no
longer allowlists one.

Be honest about what it did not do: `corpus/label -> knowledge/card` survives verbatim, pointing at
`LabelEnforcement.ts` and `LabelRoutes.ts` instead of at the module that was split. What the
split bought is the proof that the edge belongs to the **sweep alone** — and the sweep deletes
cards and whole extraction folders, rendered pages included, which makes it a pipeline stage rather
than corpus bookkeeping. Moving it to `lib/pipeline/` would point both its imports downward and retire the
allowlist entry outright, leaving only `LabelRoutes.ts`'s `collectCards()`. That is the scoped
follow-up, and it is why nothing here should re-argue the edge from first principles.

Moving `label/` wholesale under `knowledge/` was weighed and is not the answer either.
`SourceLabels.ts` imports `Manifest.ts` in this folder, `content/extraction/ImageReading.ts` imports
it, and four modules under `lib/knowledge/` ask it — `lib/knowledge/card/Card.ts`,
`lib/knowledge/glossary/Glossary.ts`, `lib/knowledge/lint/Lint.ts` and
`lib/knowledge/search/Bm25.ts`, one per feature — so the move would create a content↔knowledge
pair that does not exist today while removing nothing. Labelling is keyed on the mirrored working
copy, and everything downstream asks it before reading anything.

## Files

- `Source.ts` — the private source config: `SourceEntry` = `FolderSource | OrgchartSource`,
  `PrivateProjectConfig`, `PRIVATE_ROOT`, `privateConfigFile`, `readPrivateConfig`, and the three
  writers. `isUsableSourceEntry` names both kinds, the org chart **first** and only with a mount of
  its own — before the kind existed every org-chart entry was dropped with a warning on every
  invocation, and a kind it does not name never reaches the three switches below. The `<project-id>`
  those paths are keyed by is **not** derived here — see `lib/platform/ProjectId.ts`. Its module
  docstring is the rule the whole design rests on and is not a preference:
  source paths live in `~/.vkb/<project-id>/config.json`, **outside** the working directory, so an
  assistant working inside a corpus cannot discover — let alone reach — the originals. Nothing here
  may write a source path into the working directory, and no command may print one.
- `Source.spec.ts` — the private-config round trip, and `deriveProjectId` from `platform/` (the ids
  it produces are what this file's paths are keyed by, so the two are tested together). Guards with
  `pythonVenvIsAvailable`, so it **skips** rather than fails in a fresh worktree. Its `org charts`
  block needs no venv and pins every place that used to count sources as though all were folders:
  attaching beside a root-mounted folder, the kind in `vkb source list`, the mount a chart needs,
  one mount namespace across kinds, `--purge` deleting the copy and nothing in the working copy,
  `config set-source` keeping the chart, and `vkb init` refusing rather than detach it.
- `ConfiguredSources.ts` — `SOURCES`: the source list, resolved once at module load from the private
  config and frozen for the life of the process. It was one line of `lib/platform/Paths.ts` and the
  only reason that file imported this folder; see the layering note below for why it could simply
  leave. The `WORK_ROOT ?` guard came with it and is load-bearing: a corpus between `vkb init` and
  its first `vkb sync` has no private config at all, `cli/sync/SyncCommand.ts` reads the empty list
  as "prompt for a first source", and a throw on that line would take down every command at import
  rather than just `vkb sync`. Beside it, `currentSources()` reads the same file **on every call**:
  the constant is right for a one-command CLI process and wrong for `vkb open`, where a source added
  from the page must be what the next sync mirrors — and a read-modify-write on a list frozen at the
  server's start writes back a list missing it. Whatever changes the list reads it through here.
- `SourcePlan.ts` — what may be mirrored, and how the sources are changed: `validateMirrorPlan`
  (structural checks only — reachability is a sync-time skip, not a refusal), the guard
  `refuseRootMountOverNamedMounts`, and the two writers `setSourceRoot` and `setSources`.
  `validateMirrorPlan` counts the kinds apart: the root-mount and overlap rules are about what shares
  `docs_dir`, so they run over folders only — a lone root-mounted folder may have an org chart
  beside it — while mount uniqueness runs over both, because the mount is what `vkb source remove`
  addresses. One rule does cross the kinds: an org chart whose dataset sits inside a folder source's
  tree is refused, naming both mounts and neither
  path, because the folder's mirror would copy the people dataset into `docs_dir` as a document;
  `lib/corpus/SourcePlan.spec.ts` pins it, symlinked folder included. `setSourceRoot` replaces the one **folder** and writes any org chart back untouched.
  **Every containment question about a configured source path is asked of the filesystem**, through
  `isInsideOnThisFilesystem` — the deepest existing ancestor canonicalised and walked up by
  `(dev, ino)` — because two spellings can be one directory (a case-folding volume, which macOS
  ships by default; a symlink; a Windows junction) and the lexical answer let a working copy sitting
  inside its own source through, after which `Mirror.ts` deleted 28 entries of it in one sync. It
  therefore **refuses plans this function used to accept**, which is the point of it, and it **fails
  closed**: a `stat` this machine cannot answer — an unsearchable ancestor, a symlink cycle, a path
  through a regular file — reads as "inside", so the error is never raised out of a function
  documented to return a list, carrying a source path in its message.
  **What that `true` is not is a refusal to print, and telling the two sides apart is the whole of
  the 2026-09-16 fix.** Printed straight through it said "would recurse" — twice per mount, once per
  direction, plus one more through the org-chart rule naming a mount the locked path had never been
  near — so one stale or hung share (EIO, ETIMEDOUT, EPERM; ENOENT is safe and is probed) refused the
  whole plan and blocked every *other* source of the corpus. So each path is screened once with
  `pathReadabilityOnThisFilesystem` before any containment question is asked of it: **an unreadable
  source is refused nowhere here** — the same `stat` failure fails its `readdirSync`, so
  `sourceIsReachable` skips it, `runSync` says so per source and it is never mirrored, which is what
  makes it safe — while **an unreadable working copy refuses the plan**, with
  `workingCopyCannotBeReadRefusal`'s one sentence naming the mount, because the mirror writes there
  and could not. It is still fail-closed: the only answer that ever reached the deletion pass was a
  lexical `false`, and neither of those two outcomes can produce one.
  `cli/sync/SyncCommand.refusals.spec.ts` pins the source half where a person meets it — under EACCES
  the sync returns, the locked mount is reported unreachable and skipped, nothing of it reaches the
  working copy, and the source beside it is mirrored. The
  **identity** question is the filesystem's too (`isTheSameFolderOnThisFilesystem`): source and
  working copy being one directory was compared byte-wise, so the pair the filesystem check exists
  for — `/x/Corpus` and `/x/corpus` — was diagnosed as a recursion instead. Two questions
  stay lexical and say so in the docblock: `docs_dir` against `WORK_ROOT`, which is a config value
  judged before either directory need exist, and the folder-source **overlap** rule, where two
  mounts over one tree index it twice and neither mirror deletes what the other owns. What went with
  the change is a local `fileIsInsideFolder` that compared the two real paths as *text*: real-path
  text still reads two spellings of one directory as two, so it asked a strictly weaker question
  than the predicate every rule here now shares.
  All four came from
  `lib/platform/CorpusConfig.ts`, each because it types a `SourceEntry` or reads the manifest; the
  plain-string helpers they call (`mountDirectoryOf`, `validateMountName`, `isInside`,
  `isInsideOnThisFilesystem`, `pathReadabilityOnThisFilesystem`, `resolvePath`)
  stayed there and are imported *downward*. `refuseRootMountOverNamedMounts` is the check every path
  that can write a `""` mount goes through, and the destructive paths are the three that look
  harmless: the first-source prompt, `vkb config set-source`, and removing the last source.
- `SourceMirror.ts` — reaching a source and populating its copy: `sourceIsReachable`,
  `mountDirectoryFor` and `mirrorSource`, the **three** functions a new source *kind* has to handle,
  each switching on `kind` with a `const unhandled: never` default so none can be forgotten silently.
  Reachability runs first, so implementing only the mirror means the source is never fetched at all.
  `mountDirectoryFor` is the one a kind added: a folder's copy is its mount of `docs_dir`, an org
  chart's is `<kb_dir>/orgcharts/<mount>/`, and every caller asks it rather than joining a mount onto
  `DOCS` — which for an org chart copies a dataset into the working copy, where it is a document,
  and makes `vkb source remove --purge` delete an empty path and orphan the real copy.
  `mirrorSource` refuses an org chart handed any other directory, loudly, for that reason. For an org
  chart it reports in `MirrorStats` too: `changedPaths` is `[<dataset basename>]` or empty,
  `deletedPaths` the strays it removed from the copy's folder; neither is a document path.
- `Orgchart.ts` — everything vkb does with an org chart, which is four things and never parsing
  it: **check** (`checkOrgchartDataset`, the tool's `describe` question over the file where it
  lies, asked by `vkb source add` before the config is written and by nothing else — exit 0 is a
  dataset, exit 3 the tool refusing the file with its code passed through and its message dropped,
  since that message names the private source folder; a tool that is absent or unsupported cannot
  check, and the attach refuses on every outcome but a dataset, the one place a wrong file can be
  turned away before anything is recorded about it), **copy** (`mirrorOrgchartFile`, when the source's SHA-256 differs from `snapshot.json`'s or the
  copy no longer hashes to it; the snapshot's `version` moves only with the digest), **describe**
  (`describeOrgcharts`, `orgchartQueryCommand` — twins of `OrgchartStatus` and `OrgchartsResponse`
  in `lib/ui/Contracts.ts`, which this layer may not import), and **ask** (`lookupPerson`, exactly
  `teams-org query person "<query>" --folder <copy folder> --file <basename> --json`, its JSON
  passed through; exit 0 and 4 are answers — 0 with nobody matching included, as an empty list, and 4
  `NOT_FOUND` or `AMBIGUOUS` with candidates — anything else an `OrgchartLookupError` carrying the HTTP
  status `vkb open` answers with). `--contact` is never passed, and a query starting with `-` is
  refused because it would be one. A tool that cannot answer is a feature that is off —
  `MissingRenderToolError`'s posture, never a refusal to serve — and "cannot answer" is two states,
  not one: `absent` (nothing named `teams-org` on `PATH`) and `unsupported` (something is, and a
  capability probe, run once per executable per process, finds no `query person … --json`: a build
  without the `query` command family — and its version decides nothing, since the build with the
  family still reports the same 1.0.0). A probe that ran out of time is not kept — it says
  nothing about the tool, and kept it turned the lookup off for a whole `vkb open` session — and with
  no chart attached the tool is not asked at all: `describeOrgcharts` answers `tool: null`. Either way the copy is kept and described with the
  one line saying why, and only a lookup refuses — `MissingOrgchartToolError` or
  `UnsupportedOrgchartToolError`, both 503 — with one exception since 2026-09-17: the attach itself,
  which needs the tool to read the file and refuses without it rather than copying what nothing can
  check — the unsupported line saying what to do, install a
  `teams-org` that has `teams-org query`, and naming no repository path, since the person reading it
  has a corpus rather than a checkout. Detecting the tool by its name alone called a build without
  `query` installed, and every lookup then answered 502. The tool delivered the command family on
  2026-09-15: its own QUERY.md is the contract now, and `docs/design/orgchart-tool-request.md` records
  what vkb asked and where the delivered tool differs. A lookup answers in about half a second on a
  synthetic 50 000-person dataset — the tool's own figures are
  0.73 s, and 0.95 s enriched (`docs/design/open-ui.md` §11) — so `PERSON_LOOKUP_TIMEOUT_MILLISECONDS`, a
  minute, is a runaway bound rather than a latency budget. `lookupPerson` takes the asker's
  `AbortSignal` — `vkb open` hands down its request's — and an abort before the tool starts starts
  nothing, while one during the run stops the process through `Bun.spawn`'s `signal`; both refuse
  with `AbandonedOrgchartLookupError` (499, a status no client reads), never as the minute running
  out. The copy's folder has two writers, this module's mirror and
  `vkb source remove --purge`; anything else found there is removed on the next sync, which is what
  makes the request's "the tool writes nothing" a contract — except the copy itself under the spelling
  it had before a case-only rename of the dataset, on a filesystem that ignores case: judged by device
  and inode (`classifyCopyFolderEntries`), it is renamed rather than deleted as a stray.
- `Orgchart.spec.ts` — the copy in-process over a scratch folder (digest not clock, the version
  counter, a damaged copy restored, strays removed, a dry run writing nothing, an unreadable source
  a problem and not a change), and the invocation in a probe process against a **fake `teams-org`
  on `PATH`** that records its arguments and answers in the shapes and codes the tool's QUERY.md
  documents — the envelope, every key of the person shape, nobody as exit 0 with an empty list,
  `NOT_FOUND` and `AMBIGUOUS` at exit 4, `USAGE_ERROR`, `DATASET_UNREADABLE` and `INTERNAL_ERROR` as
  failures — plus a second fake for a build without the `query` command family, which must come out
  `unsupported` rather than installed, with a line saying what to install and no repository path. The argument list is pinned element for element; change one
  and the suite fails, which was checked. Three later cases: a case-only rename of the dataset,
  asserted by its end state so it runs on either kind of filesystem, with the decision itself
  unit-tested on names and identities; no process spawned when nothing is attached; and a probe that
  ran out of time (a fake killed by a signal, as the deadline does) asked again the next time. And an
  abandoned lookup: a slow fake says which process it is, the probe aborts, and the operating system
  is asked whether that process still exists — the one thing a lookup that stopped waiting and left
  the tool running would get wrong — while one abandoned before it starts never reaches the tool.
- `Mirror.ts` — the copy itself. `EXCLUDED_NAMES` here (built on
  `OPERATING_SYSTEM_METADATA_FILE_NAMES` in `lib/constants/WorkingDirectoryFiles.ts`) and `SKIP_NAMES`
  in `py/sync.py` are two halves of one list and must agree; `py/extract.py` names this file for the same reason.
- `Mirror.spec.ts` — the copy/delete decisions, including the equal-size-different-digest case.
- `Manifest.ts` — the document ledger: `loadManifest`, `findManifestRecord`, `activeDocuments`,
  `versionByDocument`, `deletedDocumentsOf`, `deletedSpellingsOfLiveDocuments`,
  `documentsNowHoldingAnotherDocument`, `walkedExtractionScopeOf` + `documentPathOfWalkedFolder`,
  `mountsInUseBy`. The last pair is **the one rule every walker of `_extracted/` applies** — the
  search index, the picture index and `vkb context`'s sweep: a folder named like a deleted record
  whose folder is the same directory as a live record's (asked of the filesystem by device and inode,
  through `extractionFolderIdentityOf` in `lib/platform/ExtractionLayout.ts`) is indexed and listed
  under that live record, and every other deleted name is skipped. On a filesystem that folds case,
  `Budget/x.docx` renamed to `budget/x.docx` and edited leaves its folder spelled the old way, and
  skipped as deleted the live document was never searchable. The deleted *document* stays deleted:
  its card, which sync may be holding, is still indexed by nobody. A card's `sourceVersion` is a
  manifest version, so a change to what a version *means* is a change to every card in every corpus.
  **`py/sync.py` keys a record by the exact bytes of its path, and every reader here composes**, so a
  deleted record and a live one sharing a name once composed are one name — and the live one wins in
  all four readers: `deletedDocumentsOf` leaves that name out, `versionByDocument` and
  `findManifestRecord` answer with the live record, and `deletedSpellingsOfLiveDocuments` names the
  deleted spelling for the folder it may have of its own. Keyed on the composed name alone, a
  document re-saved under the other composition read as deleted, lost its extraction on every sync
  and was never searchable. `documentsNowHoldingAnotherDocument` is sync's step 3a2 question: which
  paths hold a record that is not the record they held, with other bytes, which no version
  comparison can see. A record renamed away in the same run is no earlier occupant of any path — its
  card goes with it in step 3b — so a decomposed `Café.docx` renamed unchanged to `Other.docx` beside a
  new composed `Café.docx` does not have its card stamped adopted.
- `Manifest.spec.ts` — both halves in process, since the functions read no file: the two-record case
  in both orders of the file (which record came last decided `versionByDocument` before) and with the
  compositions swapped, each beside an unrelated deletion as the control that deletions are still
  reported; and `documentsNowHoldingAnotherDocument` for a rename onto a deleted path, the same bytes
  coming back, a rename that only changed its own composition, a new record under another
  composition in the deleting run and a later one, a resurrection left to its version, and a record
  renamed away in the run a new one arrives under its old name. `walkedExtractionScopeOf` asks the
  filesystem, so it is pinned where a real folder is: `lib/knowledge/search/Bm25.indexScope.spec.ts`,
  over a symlink, and `cli/sync/SyncCommand.deletionHold.spec.ts`, over a real case-only rename.
- `DeletedContentSurvival.ts` — `deletedContentStillInTheWorkingCopy`: the guard in front of
  `vkb sync`'s deletion sweep, answering whether the content of a document the manifest calls deleted
  is still in the working copy under **another** name. A deletion is a classification, and one shape
  of it is wrong — a document whose only `data` label is exact resolves to `ignored` under its new
  path, so `py/sync.py` is never shown the new file, cannot hash-match it and reports a deletion —
  after which the sweep destroyed a card's prose, a folder's picture descriptions and an image's
  authored reading for content that never left. Four rules decide a survivor and three of them are
  the false positives: the deleted document's **own** path does not count (somebody labelled it
  ignored, and the sweep is carrying that out), a path something **explicitly** ignores does not
  count, and a path some **written card already reads** does not count (an ordinary duplicate, read
  where it stands). The explicit-ignore rule is a release that would otherwise never come: ignored
  paths are walked on purpose, because the misclassified rename hides at one, but that verdict is
  the **mode default** and not a decision — where a label names the path or a folder above it,
  `applySourceLabels` in `lib/corpus/label/LabelEnforcement.ts` deletes any card resting only on ignored
  documents, so such a survivor could never enter the card-reads-it set and would hold a real
  deletion for ever while the printed advice contradicted the owner. `resolveLabelFromIndex`'s
  `route` is the line: `exact` and `inherited` are decisions, `default` is not.
  Liveness is deliberately not the card test: `vkb card move` takes an *active* document, so the
  person told to label the new path and sync
  has to get through that sync with the old card still standing. The match is the record's SHA-256
  and the recorded size is only the pre-filter — a record without one is **not guarded**, since
  `ManifestRecord.size` is not optional and a corpus-wide hash is no price for a state the schema
  forbids. **It reads nothing at all when the caller hands it nothing with anything to lose**, which
  is the property `vkb sync` leans on: `deletedDocumentsOf` never shrinks, so a caller that passed
  every deletion walked the whole working copy on every sync for ever. The walk is a parameter for
  that reason alone — a cost is proven by counting reads, never by reading the answer. It reads files
  and decides nothing — which paths are swept, which of them a card reads, and what to do about a
  survivor are all `cli/sync/SyncCommand.ts`'s, which keeps the pair and prints it.
- `DeletedContentSurvival.spec.ts` — in process over a real directory of real bytes, since the digest
  is the whole mechanism: the survivor found at an ignored path and at an allowed one, the exact
  spelling it comes back under, the digest beating an equal size, an unsized record guarded not at
  all, and the things that are deliberately not survivors (its own path, the other
  composition of its own path, a path somebody labelled ignored by name or through a folder, a path a
  written card reads, a path with no deleted record). One case **counts the walk** rather than reading
  the answer, because the guard's cost is what a steady-state sync pays — and it says in so many words
  which half of that cost it can see: its own two early returns, handed nothing and handed a name the
  manifest cannot speak about. **The other half is unobservable and is written down rather than
  faked**: `runSync` builds `deletionsWithSomethingToLose` before it calls the guard at all, that
  selection was measured to be a pure *cost* (removing it changes no printed line, because the rows are
  filtered a second time on the same question), and `runSync` takes no `walkDocuments` for a spec to
  count through — so `cli/sync/SyncCommand.deletionHold.spec.ts` pins the reachable consequence
  instead, a deletion this corpus finished with never named again on a sync where the guard is
  demonstrably walking for the deletion beside it. The
  end-to-end half — the rename an exact label could not follow, and the release once `vkb card move`
  has carried the reading — is that same file's.
- `Changelog.ts` — the event ledger: `Event`, `readEvents`, `appendEvents`, `eventsSinceReview`,
  `lastReviewed`, `markReviewed`, `detectPossibleMoves`. It filters through `SourceLabels.ts` beside
  it — which is the whole reason that module is beside it rather than in `label/`.
  `detectPossibleMoves` takes the **manifest** as well as the events, and stays pure by taking it
  rather than reading one: the window says what happened and the manifest says what still stands, so
  a pair whose new path is no longer active, or whose old path is active again, is dropped there —
  once, for every caller, since a hint the reader cannot act on is worse than none. Both ends are
  **composed** before they are matched against the manifest, which is load-bearing in both
  directions: `py/sync.py` keys by the exact bytes, so a composed record can stand beside a
  decomposed deleted one (nothing is stranded, and the pair must go) and an arriving document can be
  live under the other spelling (something is stranded, and the pair must stay).
- `Changelog.spec.ts` — reading and review-marking, through a `VKB_WORK_ROOT` subprocess probe.
- `Changelog.possibleMoves.spec.ts` — the move + edit hint against the manifest: the pair reported
  while both ends stand, and dropped for the new document renamed back, the new document deleted in
  its turn, a document arriving at the old path, and a move back under the other Unicode
  composition — each with the control that says the two names paired in the first place. Two cases
  exist because the composition check was **unproven** until 2026-09-16: removing both `normalize`
  calls passed every assertion in the file, since the move-back case had already emptied the pairing
  at its other end. They are the shapes where the folding alone decides — a live record standing
  beside a deleted one in the other spelling (the pair must go), and an arriving document active only
  under the other spelling (the pair must stay). **Each is staged in both compositions, because
  `detectPossibleMoves` composes twice and only one of the two spellings kills each call**: with the
  *event* path decomposed and the manifest's live key already NFC, deleting the manifest-side
  `normalize` is the identity and changes no verdict — which is what a second review found, by
  deleting it and watching all eight tests pass. The flipped pairs — event composed, live key
  decomposed, which is the same `py/sync.py` run with the two saves in the other order — are the
  ones that fail without it. Both calls are now killed by a mutation, in both directions.
- `SourceLabels.ts` — **which documents are in scope**, and the module every other subsystem asks:
  `SourceLabels`, `LABELS_FILE`, `DEFAULT_SOURCE_LABELS`, resolution (exact → nearest labeled
  ancestor folder → mode default), `loadSourceLabels` / `saveSourceLabels`, `allowedDocuments`,
  `ignoredDocumentPathsUnder`, `sourceLabelsFingerprint`, `storedLabelKeyFor`, and
  `migrateLabelsForRenames` with its `LabelMigration`. Deliberately tolerant: every branch that
  gives up warns on stderr and continues with the **permissive** default, so a mistake in here does
  not raise — it puts a withdrawn document back in the corpus. Three helpers are exported for the
  sweep in `label/LabelEnforcement.ts` (`normalizedLabelIndex`, `resolveLabelFromIndex`,
  `partitionDocumentsByLabel`), and they are exported rather than restated for exactly that reason.
  **`normalizedLabelIndex` is the one loop that turns a labels record into an index**, and everything
  calls it: resolution, the fingerprint, the canonical spelling `saveSourceLabels` writes, the sweep,
  the label routes' tree walk. It used to be private, and three copies of the loop grew instead, agreeing only by a
  comment in each — one of which is the copy that caused the backslash incident. Do not write a
  fourth: an empty key is dropped rather than matching the corpus root, and on a collision the last
  spelling wins, and both of those are decided there. **It memoizes on the labels record itself, in
  a `WeakMap`, so a caller that changes labels it has already handed to this module replaces the
  record rather than assigning into it.** `migrateLabelsForRenames` was the first caller to need that
  rule, and it now keeps it by never touching the caller's record at all: it reads the labels file
  itself immediately before it saves and answers the record it left, which `runSync` hands to
  `applySourceLabels` and `sourceLabelsFingerprint`. Handed the sync's start-of-run copy, it wrote
  over a `vkb open` commit made while the sync mirrored and classified; and a copy edited in place
  would leave both of those resolving through an index built from the *pre-rename* spellings —
  deleting the card and the extraction of exactly the document the migration exists to keep. Labels were the one path-keyed
  artifact a rename did not follow, and the gap fails silently in both directions: `blacklist`
  readmits a document somebody deliberately ignored, `whitelist` withdraws one somebody
  deliberately kept and takes its extraction with it — for an image, an authored reading nothing
  can regenerate. Only an **exact** entry moves; an inherited label still inherits, and a new path
  already carrying its own exact label is reported and left, never overwritten.
  `storedLabelKeyFor` exists because the entry has to be found by the spelling *resolution* is
  using: `Object.keys(labels).find(…)` takes the first colliding spelling where `Map.set` keeps the
  last, so on a record holding both `Drafts/` and `Drafts` the obvious lookup moves the entry that
  was deciding nothing and leaves standing the one that was. It takes the **record** rather than the
  `SourceLabels` around it, because both of that record's maps are keyed the same way and a rename
  has to find the entry in each.
  **The same module holds the second axis: how reliable a person says a document is.**
  `ReliabilityMode` (`opt-out` | `opt-in`) and `reliability` are **required** fields of
  `SourceLabels`, so a constructor that forgets them does not compile — an optional field would read
  as `opt-out` by accident, which is the right default reached for the wrong reason. Only the
  *reader* is tolerant: both keys are optional on read, absent is `opt-out` with nothing rated
  (every document at 1, so an untouched corpus ranks as it always did), an unknown mode warns and
  reads as `opt-out`, and a value that is not a finite number in [0, 1] is dropped with a warning
  naming the path. `saveSourceLabels` writes **all four keys always**, ratings in canonical spelling
  and sorted, never pruned — the labels' own argument, one axis over: a folder re-rated tomorrow
  must not take the document's own decision with it.
  The exports are `normalizedReliabilityIndex`, `resolveReliabilityFromIndex`, `resolveReliability`,
  `effectiveReliabilityOf`, `reliabilityIsInUse` and `describeReliability`. Four rules hold them
  together. **There is one walk, not two**: `normalizedLabelIndex` and `normalizedReliabilityIndex`
  are thin wrappers over a private `normalizedIndexOf`, memoized in **one** `WeakMap` keyed on the
  record object — two different objects per `SourceLabels`, so the axes cannot collide in it — and
  `nearestAncestorEntry` and the resolver are generic over the value for the same reason: a rating
  must be inherited by the rule a label is inherited by. **Presence is `!== undefined`, never
  truthiness**, because a rating of 0 is a decision and a falsy check walks past it to the ancestor
  above. **`reliabilityIsInUse` gates every human-readable surface** — it is true in `opt-in` even
  with nothing rated, since there every document sits at 0 and a reader must be told why — while
  `--json` carries the value always. And **`describeReliability`'s formatting rule is written out in
  its docblock** (`★★★½☆ (0.7)`: `Math.round(reliability × 10)` half stars, five glyphs always, then
  the number exactly as the file holds it) because `lib/ui/web/ReliabilityStars.ts` spells it a
  second time for `vkb open`'s page, and `lib/ui/ReliabilityStars.spec.ts` executes that copy
  against this one.
  `sourceLabelsFingerprint` hashes all four fields: which documents the index holds is a function of
  the labels, how they rank is a function of the ratings, and the one string both the BM25 index and
  the dense store record has to answer for both. `migrateLabelsForRenames` moves the exact entry of
  **both** maps under the one rule, through a generic `moveExactEntry`, and saves once when either
  moved; `LabelMigration` is a discriminated union on `record: 'label' | 'reliability'`, so a
  printout cannot claim a rating moved when a label did.
- `SourceLabels.spec.ts` — resolution, load/save, and the fingerprint, over the **scope** half.
  Opens no card, which is what lets it live at this level; the sweep's suite is
  `label/LabelEnforcement.spec.ts`.
- `SourceLabels.reliability.spec.ts` — the same module's **reliability** half: resolution under both
  modes, the load tolerances, the save shape, `describeReliability`'s table, the fingerprint and the
  rename. A second file rather than a second half of the first, because the two axes are independent
  and a mixed suite has to keep saying which one a case is about. Three of its cases are the traps:
  a rating of **0** is an entry (a falsy presence check silently inherits from the folder above),
  the shared memo must never answer one axis out of the other's index, and a file with neither key
  loads as the untouched state.
- `util/LabelKeyUtil.ts` — `normalizeLabelKey` and `compareByCodePoint`: how a label key is spelled
  and how two are ordered, with `util/LabelKeyUtil.spec.ts` beside it. At the layer's `util/` rather
  than the label feature's, because `SourceLabels.ts` here and `label/server/LabelRoutes.ts` both
  need it and a feature's `util/` is not reachable from the folder above it.
- `PendingDocuments.ts` — `mergeEventsPerDocument`, a pure reduction over `Event[]` that collapses
  one document's whole event chain since the last review into a single row. It lives here rather
  than in `cli/` because it is a fact about the changelog, and `vkb new`,
  `vkb glossary scan --pending` and `vkb batch prepare` read it.
- `SyncPython.spec.ts` — the TypeScript side of the contract with `py/sync.py`, and the target
  `py/mutation_check.py` defaults to. Guards with `pythonVenvIsAvailable` and **skips** without a
  venv.
- `label/` — the sweep that makes an IGNORED label true of what is on disk, the routes behind
  `vkb open`'s Labels tab, and the wire shapes they speak. Has its own CLAUDE.md.

## Rules that only matter in here

**A clock never decides anything, and this is the folder where that is enforced.** `Mirror.ts`
copies when the size differs or, at equal size, when the SHA-256 digests differ; `py/sync.py` hashes
every file on every run. The size+mtime fast path both once had is gone, because a re-export that
preserved size *and* mtime was invisible end to end — the mirror skipped it, sync never saw the
bytes, and the card went on certifying content that had moved on. mtimes are recorded and displayed
and decide nothing. Do not reintroduce one as an optimisation. `Orgchart.ts` holds the same line
for the one file an org chart is: its copy moves on the digest alone, and its spec re-exports a
dataset at equal size and equal mtime to prove it.

**"Could not read" is not evidence of a change.** A files-on-demand source materialises placeholders
when the mirror walks it, which is weighed and accepted; a fetch that times out is reported per file
in `MirrorStats.problems` and never counted as a change. And one unreadable file must never abort a
mirror — it did once, on a corpus's alphabetically first document, and nothing synced at all.

**`SourceLabels.ts` is the scope decision, and its failures are silent.** An IGNORED document that
stays in the corpus renders identically to one nobody ignored. Treat any change there as
behavioural even when it looks like a rename.

That is also the line to hold when anything in here is split or duplicated again. Reading a file,
parsing its JSON and shaping the result are safe to say twice; **any rule deciding identity or
scope is not** — and the test is sharper than it looks, because the reader is tolerant and every
failure it absorbs resolves to the permissive default. A difference is safe only if it can change
*whether a caller gets a value*; it is unsafe if it can change *which documents that value puts in
or out of scope*, including by handing back the permissive default instead of nothing. Under that
test the path to the ledger is itself a scope rule, not data access: a second, wrong `LABELS_FILE`
raises nothing — it reads as "no labels file", which allows everything.

**There is no upward edge left. `lib/platform/` imports nothing in this folder, and the layering
runs `constants` → `utils` → `platform` → `corpus` → outward with no exception at all.** The one
that existed said the opposite of what was true, and it said it here as well as in
`lib/platform/CLAUDE.md` and the root: that `SOURCES` is a `SourceEntry[]` and mount names are path
segments, so a corpus's derived paths genuinely could not be computed without knowing what the
corpus draws from. **`SOURCES` occurred in `platform/Paths.ts` exactly once, in its own definition,
and nothing derived in that file read it.** Mount names *are* path segments, but the only function
that turns one into a path is `mountDirectoryOf`, which receives the mount as a plain string. So
`SOURCES` is `ConfiguredSources.ts` above, and the four functions of `platform/CorpusConfig.ts` that
genuinely spoke corpus vocabulary are `SourcePlan.ts`.

**This file previously said the edge was "one", and it was three.** The third was
`platform/CorpusConfig.ts` doing `await import('../corpus/Manifest')` inside a function —
invisible to anyone reading an import block, visible to `lib/ImportDirection.spec.ts`, which reads
dynamic imports with a literal specifier and is now the only thing that states the rule. When a
paragraph and that spec disagree, the spec is right; when a paragraph *cannot* disagree with it,
the paragraph is decoration. That is why the allowlist entry was deleted rather than narrowed.

`deriveProjectId` was the first piece to leave, before any of this — it reads no config, names no
source and would answer the same for a directory holding no corpus, so it lives in
`lib/platform/ProjectId.ts`. What that bought is not the import line: `Source.ts` needed
`../platform/Platform` only for that function's `IS_WINDOWS` branch, so **`Source.ts` imports
`../Config` and nothing else in `lib/` at all**, which is a far easier invariant to keep than a
two-module allowance. Keep it that way. `ConfiguredSources.ts` and `SourcePlan.ts` beside it import
`../platform/` freely, which is the allowed direction and costs no cycle.
