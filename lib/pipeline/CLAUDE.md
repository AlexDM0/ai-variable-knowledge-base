# CLAUDE.md — lib/pipeline/

The **stages** vkb runs, as opposed to the things they operate on. What its modules have in common
is that each one is a sequence somebody could have written twice: the extraction pass, the
derived-artifacts rebuild, the glossary's compiled query expansions, the dense embedding store, the
picture index, and the argument pair the Python scripts are handed. Three of them *were* written
twice at some point, and each duplicate drifted; the three derived stores are here to keep it from
happening again — three commands refresh the expansion table, the dense store and the picture
index, and they must agree about when each is rebuilt.

A stage composes the library, so this folder imports **down** into `lib/content/`,
`lib/knowledge/`, `lib/corpus/`, `lib/publish/` and `lib/platform/`, and none of them may import
back. `lib/ui/` sits below it too and nothing here reaches it: the last stage that did, the
regeneration of the two HTML pages, went with them on 2026-09-11. `cli/` is the only caller above it.

## Files

- `lib/pipeline/ExtractPass.ts` — the extraction pass `vkb sync` and `vkb extract` share:
  `enrichExtractions`, `extractableDocumentsAmong`, `extractedPathsInOutput`,
  `changedTextPathsInOutput`, `readExtractionOutputReportingProgress`, `extractionOutputForDisplay`,
  `PRE_RENDERED_EXTENSIONS`. The two **path** readers of the script's output are
  separate functions over **separate blocks of lines**, and must stay that way: the `[ok]` pattern
  takes everything after the marker as the path, untrimmed, because a filename may begin or end with
  a space — so "which documents' text actually changed" could not be a suffix there and is its own
  `[text-changed]` block, printed only when `--report-changed-text` asks for it — which `vkb extract`
  does and `vkb sync` deliberately does not, since sync extracts exactly the documents that changed
  and echoes this output as it stands. Python writes the `.txt` and the sidecar's measured half; this finishes
  the sidecar with the two things Python cannot do — the document's own language, and the
  pre-render. Both commands coming through here is what makes a re-extracted corpus
  byte-for-byte the corpus a sync would have produced. It reaches the `.txt` through
  `extractionAbsolutePathFor` (`lib/content/extraction/ExtractionFiles.ts`) rather than joining
  `_extracted/` itself, which is this folder's rule seen from the other side: a stage composes what
  the library already answers, and never restates it.
  It runs one more thing after the pre-render, `py/pictures.py`, for **every document whose sidecar
  states a picture record** and whatever the render did. The render's status is not a precondition
  and must not become one again: the script cuts from the rendered page where there is one —
  `pages/source.pdf` for an Office document, the mirror copy for a `.pdf`, which is passthrough —
  and answers a record with no page from the stored bytes, which is its own `no-crop-source` row.
  Gating on `rendered` left three populations with a key, an index entry, a `vkb new` row and no
  file for a describer to open: a workbook (never rendered by design), every document on a machine
  with no LibreOffice (`failed`), and every document of a `vkb extract --no-render` run, which
  returns before the render branch entirely. The one skip that remains is `CONFIG.testSkipRendering`
  — the suite's "do none of this", which must keep covering the crops, because a Python process per
  document is exactly the cost it exists to avoid. Three things about it are decisions. It **throws nothing** — `writePictureCrops`
  answers `{written}` or `{reason}` and the summary carries both, which is `renderDocument`'s catch
  one step later in the same loop and for the same reason: this pass losing a corpus's card
  scaffolding and index rebuild over one document is a bug that has already been paid for once. A
  record the script could not write is **not** a failure and is not counted here: the script prints
  one line per record, and a picture nobody can crop is a fact about that picture, so counting those
  would report a corpus's every logo as a broken run. And the coverage floor is **not read here at
  all**: `configuredPictureCoverageFloor` in `lib/platform/Paths.ts` is the one reader, range-checked
  beside the config it comes from, because this pass and `cli/worklist/WorklistRecords.ts` held two
  opinions about a hand-edited value the container guard lets through — crops cut at the default
  while `vkb new` listed nothing and `vkb new --done` passed over all of it.
- `lib/pipeline/ExtractPass.pictures.spec.ts` — the crop step from both ends, skipping without the
  venv. Its wiring half is about what the step does **not** depend on: a rendered document, a
  workbook that is never rendered, and a `--no-render` run all write their pictures, while
  `VKB_TEST_SKIP_RENDERING` writes none — the two skips being two decisions is the whole of that
  suite's second half. `py/pictures.py`'s decision table is driven directly over **hand-written v13 sidecars**, so
  this file states the record shape it consumes rather than agreeing with whatever the extractor
  happens to emit; the wiring is driven through `enrichExtractions` in a scratch corpus. Neither half
  needs LibreOffice or `pdftoppm`: the wiring suite writes a complete render cache beside a `.pdf`,
  which `renderDocument` answers from before it looks for a converter, and the fixture page is built
  by PyMuPDF rather than by hand — a PDF assembled without a correct cross-reference table is a
  byte-offset bug waiting to be mistaken for a defect in the code under test. The opt-out is set
  **inside the probe**, because `CONFIG.testSkipRendering` is a getter rather than a snapshot and
  setting it on the parent would leak into every other scratch-corpus probe running beside it.
- `lib/pipeline/Rebuild.ts` — `rebuildDerivedArtifacts`, whose two options are `reportProgress` —
  each step named as it starts, for `vkb open`'s page to show while it waits — and `embedder`, handed
  straight to `ensureDenseIndex` so `vkb open`, which holds the llama.cpp child itself, never finds
  its own child through the server record it wrote. The sequence is the joined texts → BM25 → the
  expansion table → the dense store → the picture index → `INDEX.md`, in that order. The join goes
  first, and its place there is a *reader's* concern rather than a correctness one: `buildIndex`
  joins in memory whatever it finds, so an index built before `full.txt` was refreshed is still
  right — but a person opening `full.txt` after the rebuild would be reading an older corpus than
  the search had just answered from. The picture index goes last of the derived stores because it is
  keyed on what the extraction folders hold after the join has pruned them. Shared by `vkb index` —
  typed in a terminal, or the page's Rebuild index button — and a label commit from the Labels tab.
  Every stage is imported **lazily**, because
  the card and tokenizer stack is what a command that only *might* rebuild must not pay for at
  startup. Nothing in `lib/corpus/label/` reaches this module: the server takes a required
  `runPipeline` callback, and `cli/open/OpenOperations.ts` supplies `labelCommitRebuild`, whose
  own `import()` of this file is lazy for the same reason.
- `lib/pipeline/ExpansionTable.ts` — `buildExpansionTable` (pure: glossary entries + the index's
  tokenizer → the table) and `ensureExpansionTable` (read-if-current, else recompile, write, and say
  so in one line). Writes `index/expansion.json` through
  `lib/knowledge/search/ExpansionTableFile.ts`, which owns the file and its two fingerprints; the
  rules a query is then expanded by are `lib/knowledge/search/util/QueryExpansionUtil.ts`. Lazily
  imported by all three callers, and lazily importing the glossary parser and the tokenizer itself,
  for this folder's usual reason. **Those three callers are the whole list** — see below.
- `lib/pipeline/ExpansionTable.spec.ts` — both halves, tested two ways. `buildExpansionTable` runs in
  process against real `parseAcronymEntries` output and the tokenizer an index records, over a
  glossary holding one row per trap: an abbreviation that is also a function word (`IT`, the case
  the file exists for), a slash inside one term, a note on the meaning cell, two spellings of one
  abbreviation, a Dutch row keyed through the stopword union, a term with two readings keeping both,
  and the weight a whole expansion carries. `ensureExpansionTable` runs in a spawned probe over a
  scratch corpus, because `lib/platform/Paths.ts` resolves a working directory at module load: it
  writes, leaves a current table alone, rebuilds on a glossary edit and removes the table when the
  glossary goes.
- `lib/pipeline/DenseIndex.ts` — `ensureDenseIndex`: read-if-current, else recompose the dense
  embedding store from the chunks `buildIndex` just handed over, embed only what is missing, write,
  and say so in one line. Writes `index/dense.json`, `index/dense.vec` and `index/dense.scale`
  through `lib/knowledge/search/DenseIndexFile.ts`, which owns the files and their currency rules;
  the vectors come from an `Embedder` (`lib/content/Embedding.ts`), which is a parameter so a test
  injects a counting fake and never needs the binary or a 600 MB model. Lazily imported by all three
  callers and lazily importing the file module, for this folder's usual reason. It is the **second**
  stage the callers rule below covers.
  Four things about it are decisions rather than mechanics. Every row is keyed on a **digest** of
  `model \0 dims \0 title line \0 part text`, so a rename embeds nothing, a one-slide edit embeds
  that slide, a deleted document's rows are simply not copied forward — that non-copy *is* the
  delete — and a model switch invalidates everything with no migration code. A chunk becomes several
  **parts**: a card splits per bullet and an over-long slide or page splits through the chunker's own
  `groupParagraphs`, because the index's chunk is the unit a *citation* names and the store's part is
  the unit a *meaning* fits in. That card split is **`proseUnitsOf` + `bulletTextOf`, imported from
  `lib/knowledge/card/CardRender.ts`** rather than spelled here, so a dense part and an attributable
  key point are the same unit of what somebody wrote: this module cut on every bullet *line* until
  2026-09-16 while the card feature folded a bullet's wrapped lines into it, which made a wrapped
  bullet two rows here and one key point there — the second row being the tail of a line, `"zie ."`
  once its citation had gone, embedded and rankable. The **fold** is that splitter's now and happens
  before the card's strip rather than after it: `bulletTextOf` folding here re-formed a citation the
  strip had left standing because it crossed the wrap (`"…op dia\n  11 van de presentatie"`), putting
  `dia 11` into a vector and into no chunk. What `searchableTextOf` returns is one folded unit per
  line with a blank line between units, which is what lets this module recover exactly those units —
  a bullet delimits itself, two adjacent prose lines do not. And it **strips nothing**: the card text it is
  handed *is* `searchableTextOf`'s output, and `withoutAnchorCitations` is not idempotent — taking
  "dia 3" out of "zie slide dia 3 4 procent" leaves "slide  4", a citation the card never wrote and
  which a second pass duly deletes — so a docblock here claiming idempotency and stripping again put
  parts in the store whose text no chunk of the index held. A card's strip has one owner, and it is
  the only one that knows the document's anchor universe. **No failure of it is a throw** — a missing `llama-server` or GGUF,
  a server killed mid-batch, a full disk and an answer of the wrong shape are all outcomes, the
  `MissingRenderToolError` posture one layer up; see the failure contract below. And a stale store
  with `chunks === null` answers `needs-index-rebuild` rather than re-reading the corpus: a stage
  composing rows from keys it has no text for is a stage storing nothing.
- `lib/pipeline/DenseIndex.spec.ts` — what the stage pays a model for, counted with a fake embedder
  over real scratch corpora: the first build, the second build contacting no embedder at all, a
  rename, a one-slide edit, a deleted document shrinking `dense.vec` by exactly `dims` bytes,
  identical text embedding once into two rows, a model change, a label ignoring a document, the
  `needs-index-rebuild` handshake, a truncated `.vec`, an opted-out corpus, and the card's per-bullet
  split — which is three cases now: a cited anchor embedded nowhere, every part being text the index
  chunk really holds (the assertion a second strip fails, character for character), and a wrapped
  bullet arriving as one part rather than as a thought and a leftover. Also the steps it reports through `reportProgress`: none for a current store, and an
  embedding count that starts at 0 and ends at the number of passages it pays for. Plus the two failure cases, which are about what it does **not** do: an embedder that dies
  mid-batch answers `failed` with the reason and one announced line, leaves the previous manifest and
  `.vec` byte-for-byte as they were — so the next run reuses every row it had — and throws nothing;
  and a first build that fails leaves no store at all rather than a manifest promising rows nobody
  embedded.
- `lib/pipeline/Rebuild.denseFailure.spec.ts` — the same claim one caller up: with a directory
  standing where `index/dense.vec` belongs, `rebuildDerivedArtifacts` still writes `INDEX.md` and
  still returns, carrying the failure as `denseIndex.outcome` and `denseIndexLine`. The failure is
  induced through the write rather than through an embedder because a throwing embedder only proves
  the stage's own catch, which `lib/pipeline/DenseIndex.spec.ts` pins, and because "`llama-server`
  is absent" is a property of the machine running the suite.
  `lib/tooling/Update.staleFormatIndex.spec.ts` is the third caller's copy of it.
- `lib/pipeline/Rebuild.progress.spec.ts` — the steps `rebuildDerivedArtifacts` names through
  `reportProgress`, in order, on a corpus opted into dense retrieval and on one that is not — and the
  one that is not is never shown a dense step, because `ensureDenseIndex` names its own steps and
  only once it has work. Beside those, the rebuild's two other promises: a reporter that throws is
  ignored and the rebuild still reaches the dense store and `INDEX.md`, and the `embedder` it is
  handed is the one the dense stage embeds with.
- `lib/pipeline/PictureIndex.ts` — `ensurePictureIndex` and `readPictureIndex`: `index/pictures.json`,
  which says where in the corpus every picture is placed, how often its bytes recur, whether
  anything has described it, and whether a check found that description unsound — the flag that
  puts a key back on `vkb new`'s describe list, and why a file written before the flag existed is
  refused by `readPictureIndex` rather than read without it. It is the **third** stage the callers
  rule below covers, and the one that is a *cache* rather than an artifact: the folders are the
  truth, the join of wave 3 never reads this file, and deleting it loses nothing. Two things about
  it differ from the two stages above and both are deliberate. It has **no fingerprint** — every
  rebuild is a full one, because a walk of directory entries plus one small JSON file per document
  is cheaper than a second thing that can be wrong. And it is **keyed on the extraction folders
  rather than on the index**, which is why `lib/tooling/Update.ts` calls it outside
  `rebuildStaleFormatSearchIndex`: an upgraded corpus whose index was still current has just had
  every document's folder moved by step 10 and needs one all the same. The walk **skips every
  folder whose document the manifest records as deleted**, for the reason `buildIndex` does:
  `vkb sync` holds the folder of every deletion in the review window, in case it is half of a move +
  edit, until `vkb new --done`, and indexed, a held document's undescribed picture was listed as awaiting
  description and refused the very checkpoint that releases the hold. The cost is the copy at sync
  step 4c, which reads its sources from this index: a picture only the held folder describes is not
  copied out of it, and is described again. The skip is `walkedExtractionScopeOf` in
  `lib/corpus/Manifest.ts`, the rule `buildIndex` and `vkb context` apply too, so a folder whose
  on-disk name is a deleted record's while a live document opens it is listed under that live
  document. `documentCount` counts only the documents indexed. The
  corpus-wide furniture rule lives here too
  (`CORPUS_WIDE_FURNITURE_DOCUMENTS`, `CORPUS_WIDE_FURNITURE_COVERAGE`), inherited from the
  per-document rule in `py/extract.py` rather than measured again: on the reference corpus it adds
  one key that rule missed.
- `lib/pipeline/PictureIndex.spec.ts` — the stage against a real corpus in a spawned probe, over
  hand-written v13 and v12 sidecars side by side. The furniture rule gets one case per half —
  three documents is the floor, 6 % is the ceiling, the ceiling is read against the **largest**
  coverage anywhere, and a key nobody measured is never furniture — so no case can pass by the rule
  simply never firing. A document the manifest records as deleted places no picture, so its folder
  neither lists work nor holds the checkpoint — whichever Unicode composition that folder is spelled
  in, while a live document whose composed name a deleted record also has keeps its pictures.
- `lib/pipeline/StageCallers.spec.ts` — the callers rule below, as an assertion rather than a
  paragraph, for all three stages and in both directions. It was prose here for two releases with
  nothing checking it; its one documented limit is that it is a text scan, so a comment writing a
  stage's name with its parenthesis counts as a caller. It covers a **fourth** thing on the same
  terms, and that one is not in this folder: `writeFullTextForEveryDocument` in
  `lib/content/extraction/FullText.ts`, the join's corpus sweep. Its rule is the weakest of the four
  and therefore the easiest to break — `full.txt` is regenerable from the folder, so a reader that
  wrote one would be *correct*, it would just be a query rewriting the working directory. The spec
  also pins that `writeFullText`, the per-document writer, has no caller outside its own module: a
  command reaching past the sweep is a command deciding which documents have a join.
- `lib/pipeline/PythonScripts.ts` — `ignoredPathsArgumentsFor`: the `--ignored-paths` argument pair,
  written to a temp file and cleaned up on every exit path. The TypeScript half of a contract with
  `py/sync.py` and `py/extract.py`.

## Rules that only matter in here

**The script's output is read as it arrives, and handed back verbatim.**
`readExtractionOutputReportingProgress` consumes `py/extract.py`'s stdout line by line and reports
each finished document, so `cli/document/ProgressLine.ts` can rewrite a `[123/574]` line while the
run is in progress. Both commands read it that way and `new Response(stream).text()` must not come
back: it withheld every line until the process exited, so a 574-document sync printed its heading
and then said nothing for minutes — the only sign of life being openpyxl's warnings on the
inherited stderr. Two halves make that work and neither is optional. Python's side is
`line_buffering=True` on the `reconfigure` in `py/extract.py`: a piped stdout is block-buffered, so
without it the lines sit in an 8 KB buffer and arrive together at exit no matter how this side reads
them. This side's is that the function **returns the complete output unchanged** — every other
reader (`extractedPathsInOutput`, `changedTextPathsInOutput`, the `Done:` counts, the lines the two
commands echo) sees exactly the text a buffered read gave it, so the progress reporting is additive
and there is no second parsing to keep in step.

**The denominator comes from the script, and only the script can state it.** `[extracting] N` is
printed once, after `--all`/`--missing` has walked the working copy and applied the label filter, so
it counts the set that will actually be extracted. A caller's own count is of a different set —
`vkb sync` asks for `--missing`, which is this run's changed documents *plus* every earlier failure
being retried — and `ExtractionProgress.total` is therefore `null` until the line arrives rather
than back-filled from something the caller happens to know. `extractionOutputForDisplay` drops that
one line, and the two echoing commands call it: it is the progress line's input, and both commands
have already announced the run in their own words. `ExtractionProgress.documentDescription` is
likewise unparsed — the rest of the line after the status marker. For `ok` that is exactly the path;
for `error` and `unsupported` the script appends ` — <reason>`, and no rule separates that from a
path without guessing where a file name ends.

**The render opt-out is read here, and it is OR-ed with the option, never AND-ed.**
`CONFIG.testSkipRendering` — `VKB_TEST_SKIP_RENDERING`, behind a getter in `lib/Config.ts`, the one
place `process.env` is read — is consulted inside `enrichExtractions` rather than at the CLI edge,
because this function *is* what `skipRendering` means, so a caller reaching the pass without going
through `reportEnrichment` is covered by construction. The OR is what makes that safe: the
environment can add skipping and can never remove it, so no variable can turn a render that was
supposed to happen into a passing test. It exists for suites that sync a real fixture corpus and
open no rendered page — `lib/publish/copilot/Brief.spec.ts` was spawning four headless
LibreOffice conversions and a 12-page PDF rasterisation per run for tests about prompt packs, and
`cli/sync/SyncCommand.mirrorOnly.spec.ts` and `cli/sync/SyncCommand.descriptionRebuild.spec.ts`
one each, for a `.docx` they only extract — and each of the three pins the variable still reaching
sync, by asserting no sidecar carries a `render` key. Not by asserting the render *failed*: a
machine with no converter records `failed` anyway, so a check on the status would have held on
exactly the machine where the opt-out had broken.

**The rebuild order is load-bearing, and that is the whole reason `Rebuild.ts` exists.** The join
goes first so that `full.txt` on disk is the corpus the search has just answered from — a reader's
concern rather than the index's, since `buildIndex` joins in memory whatever it finds, as the
`Rebuild.ts` entry above says; the expansion table and the dense store come
straight after `buildIndex`, because both are keyed on the index it has just written — the table on
its tokenizer, the store on its chunks; the picture index follows them, because it is keyed on what
the extraction folders hold *after* the join has pruned them; and `INDEX.md` is last. The sequence
was **four** stages until 2026-09-08 — graph → BM25 → `INDEX.md` → pages — and three until
2026-09-11: the graph was compiled first because the index synthesized a chunk per graph node, so
indexing first indexed the previous build, and the pages came last because they read the index and
`INDEX.md`. Both stages went with what they built, the graph and then the generated `dashboard.html`
and `glossary.html`, and their ordering constraints went with them; the join and the picture index
arrived in their place with constraints of their own. A shorter
sequence does not weaken the argument for sharing it — the label server once kept a second copy and
it drifted to no page refresh at all, and the page embedded card text, so it went on publishing a
withdrawn document until some later sync happened to rebuild it. What two callers run has to be run
the same way however few stages it has. `vkb sync` composes the same stages itself rather than calling
`rebuildDerivedArtifacts`, because its index rebuild is conditional on what the run changed and its
stages interleave with reporting — the stage implementations are still the shared ones, only the
sequencing is sync's own. Do not "unify" that by making sync call this: the conditionality is the
difference, and hiding it behind a flag is how the two answers become one wrong one.

**The glossary's expansion table is refreshed *here*, and never built inside `buildIndex`.** It is
read by search and compiled by this folder, on a trigger the index does not share: the glossary's
bytes and the index's stopword list, both hashed, neither an mtime. Building it inside `buildIndex`
was the obvious shape and is wrong in both directions — every index rebuild would recompile a
glossary that had not moved, and a glossary-only edit (`vkb glossary add` is one row, no document
changed) would leave the table stale until some document happened to change. That staleness
announces nothing at all: queries simply go on missing the documents that spell a term the other
way. So `rebuildDerivedArtifacts` calls `ensureExpansionTable` straight after `buildIndex`, and
`runSync` calls it after step 5 **whether or not the index was rebuilt**, on the index it loaded
from disk. It is cheap when nothing changed — two hashes, no glossary parse — and prints only when
it rebuilt.

**A glossary expansion's weight is divided here, not at the query end.** `GLOSSARY_WEIGHT` is the
weight of a whole expansion, so `buildExpansionTable` records `GLOSSARY_WEIGHT / tokens.length` on
each entry. Applied per token it broke the one invariant the weighting exists for: `AVG` expands to
three tokens, which at 0.5 each put 1.5 weight-units against the literal's 1.0, so a document that
never writes `AVG` outranked one that does on a query for `AVG`. Dividing at compile time also
means every reader of the table takes `entry.weight` as written and restates the constant nowhere,
so no reader can weigh an entry differently from the file it read.

**Both cells are read the way `variantsOf` reads them, and a note is scored in neither.** The
abbreviation cell contributes its `/`- and `,`-separated parts **and the whole cell** (a separator
can be inside one term, as in `IN/OUT`); a parenthesised note is stripped from the *meaning* cell as
well as the abbreviation cell, or `Algemene Verordening Gegevensbescherming (the privacy regulation)` compiles
`regulation` into a weighted query term and the abbreviation starts scoring every document about any
regulation. A side's tokens are deduplicated, which the whole-cell form makes necessary (`API / api`
tokenizes to `api api`) and which the weight division makes load-bearing: a token counted twice
would silently halve its own expansion.

**`ensureExpansionTable`, `ensureDenseIndex` and `ensurePictureIndex` have exactly three callers
each — the same three, `lib/pipeline/Rebuild.ts`, `cli/sync/SyncCommand.ts` and
`lib/tooling/Update.ts` — and a reader must never become a fourth of any of them.** That is now
`lib/pipeline/StageCallers.spec.ts` rather than this sentence: it pins each stage's caller set in
both directions, so a new caller fails and so does a name that has gone. The picture index is read
whole through `readPictureIndex` — by `vkb new` (and so by `vkb open`'s Worklist tab) and by
`vkb batch prepare` — or one key at a time through `pictureIndexEntryFor`, by `vkb picture fill`,
`verify` and `packet`; none of them rebuilds an absent or stale one — the same posture
`vkb search --hybrid` takes to a stale dense store.
The rule below was written for the expansion table and holds
unchanged for the dense store, whose own reader is `vkb search --hybrid`: a store that is absent or
stale makes hybrid fall back to lexical with one stderr line naming `vkb index`, and never a rebuild,
because embedding a corpus inside a query is the same mistake as compiling a glossary inside one but
minutes rather than milliseconds long. Three things are the dense stage's own. It takes the
**chunks** from its caller's `buildIndex` through `onChunks`, so the two artifacts cannot disagree
about what a chunk is; when it is stale and the run built no index it answers `needs-index-rebuild`
and the caller builds one, which is seconds against a stage with keys and no text. And **it never
throws** — see the failure contract below, which is the part `vkb sync` used to hold on its own.
`lib/tooling/Update.ts` joined them on 2026-09-09, and it belongs there for the same reason the
other two do rather than as an exception: `vkb update` rebuilds a stale-format index in step 5, the
table is keyed on the index it was compiled against, and a rebuilt index leaves the stored table
unreadable — and `readExpansionTableIfCurrent` answering null is silent, so an upgraded corpus
searched without glossary expansion and nothing said so. (What found it was the dashboard
`vkb update` regenerated two lines later, written with `expansion: null`; the page went on
2026-09-11 and the reason did not.) `vkb search` reads the table
through `readExpansionTableIfCurrent` (`lib/knowledge/search/ExpansionTableFile.ts`) and, when the
corpus has a glossary but no current table, says so on stderr and searches without it. It called
`ensureExpansionTable` for a few hours of its branch, which is one line and the wrong shape: once `vkb new`
reports no work left the working directory is settled until the next sync, and a query is the one
command with no business moving a file in it. The three callers are the three that were already
rewriting the corpus when they got there. `lib/publish/copilot/Brief.ts` reached the same
conclusion from the layering side — `lib/publish/` sits below this folder and cannot import a stage
at all — so the read-only loader is what every reader uses, for two different reasons that agree;
that module refuses a missing **index** on the same grounds rather than building one.

**The dense stage's failure contract: it returns an outcome, and its three callers each have to put
the line somewhere.** `ensureDenseIndex` catches everything its embedding and write path can raise —
after the config and currency checks, which are the caller's business — and answers `failed` with
`reason` on the result plus one announced line, `Dense index NOT rebuilt: <reason> — the search index
is unaffected; run \`vkb index\` to retry`. `tool-missing` and `model-missing` stay separate outcomes
because they name a machine that was never set up and answer with the command that sets it up, while
`failed` names a run that went wrong and answers with `vkb index`.

The rule is here rather than in each caller **because it was in exactly one of them and that was the
bug**. `runSync` wrapped the call in a `try`; `rebuildDerivedArtifacts` and `lib/tooling/Update.ts`
did not — so a server killed mid-batch aborted `vkb index` and a label commit *after*
`buildIndex` had rewritten `bm25.json` and *before* `INDEX.md` and the dashboard were rebuilt,
leaving both describing a corpus that had moved on, and inside `vkb update` it skipped every later
migration and the `applied` summary — on a run `vkb update` would never retry, since by then
`loadIndex()` succeeds and step 5 is skipped for good. Three callers needing the same guarantee is
the definition of a guarantee the stage owes. What sync keeps is only the `needs-index-rebuild`
handshake; a `try` there now would catch nothing and would tell the next reader that this stage
throws.

The other half is that a failure is **reported**, and only the caller can do that: `vkb index`
prints `denseIndexLine` under its index line, `labelCommitRebuild` logs it to the terminal running
`vkb open` (the page is told the commit succeeded, because it did), and `vkb update` pushes it into
`applied`. A caller that drops the line turns a dense store that has stopped being rebuilt into a
silence — the same failure shape as `readExpansionTableIfCurrent` answering null.

**`ignoredPathsArgumentsFor` MUST be called after the mirror has run.** The walk reads the working
copy, so calling it earlier describes the corpus as it was before this run's documents arrived — and
a document appearing inside an already-ignored folder would then be missing from the list, get
extracted, earn a manifest record and a permanent changelog event, and surface in `vkb new` forever.
That is the single most common way an ignored document enters a corpus.

**Where the three Python scripts *are* is not in this folder.** `SYNC_PY`, `EXTRACT_PY` and
`PICTURES_PY` live in
`lib/platform/ToolRoot.ts`, beside `LIB_ROOT`, because where the checkout is is a fact about this
machine that any layer may reach — anything below this folder reaching up into the pipeline for a
path is an upward edge, while a second `join(TOOL_ROOT, 'py', …)` down there is exactly the
duplication `PythonScripts.ts` was created to end. The reader that made that concrete was
`lib/knowledge/card/Card.ts`, spawning the extractor for a document's core properties; it went on
2026-09-16 with `py/extract.py --properties`, and the rule did not. `PICTURES_PY` has only this folder as a caller and is there
anyway, on that rule rather than on a count: a reader looking for the extractor's location finds the
crop script's in the same place. What stays here is what is *said to* the scripts, which needs
the label resolution in `lib/corpus/SourceLabels.ts` and so cannot sit that low.
