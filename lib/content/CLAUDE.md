# CLAUDE.md — lib/content/

What a document *becomes* once vkb has a copy of it: the text pulled out of it, the sidecar that
describes that extraction, the anchors a citation is allowed to name, the pages it renders to, and
the language it is written in. One layer above `lib/corpus/`, which knows only files and their
identity — a module that asks *which* documents exist belongs down there, a module that asks what a
document **says** belongs here.

Nothing here ranks, scores or indexes. `lib/knowledge/` — search, the cards, the glossary and the
card lint — is the layer *above*, and it imports this folder; **no module here may import one of
them.** Two specs reach outside the layer — one into `lib/knowledge/card/`, one into
`lib/pipeline/` — and both are named below and in `lib/ImportDirection.spec.ts`'s allowlist, so a
third cannot appear quietly. Inside the layer, `lib/content/extraction/` reaches its sibling
`lib/content/language/` — `Text.ts` for the tokenizer, `ExtractionMeta.ts` for the per-document
language reading — and that one sibling edge is allowlisted in the same file, with its reason.

This file covers `lib/content/language/` and `lib/content/extraction/` as well — neither has enough
of its own to justify a second document that would then drift from this one.

## Files

- `lib/content/Render.ts` — the converter chain: document → PDF → one PNG per page, cached in the
  `pages/` folder of the document's own extraction folder (`renderDirectoryFor`, which is now
  `lib/platform/ExtractionLayout.ts`'s folder plus one basename — there is no second tree).
  `renderDocument`, `RenderError`, `MissingRenderToolError`, `displayPath`, and
  `isRenderableDocumentPath` + `unrenderableFormatMessage` — the one list of renderable formats,
  asked by `vkb open`'s render operation (`cli/document/DocumentCommand.ts`) before it reports a
  stage, so a `.txt` is refused at the door with the words `vkb render` uses. `renderDocument` asks
  it itself before reading the cache or creating `pages/`: until 2026-09-15 the check sat inside
  `ensurePdf`, after the `mkdirSync`, and a refused render left an empty `pages/` behind — pinned
  by `lib/content/Render.format.spec.ts`. What both ask first is `lookUpWorkingCopyDocument`, one
  answer for the operation's door and for `renderDocument`: both containments, the document's and
  its extraction folder's; the path normalised, so `Finance/Statement 2026.pdf/.` is the PDF; and the
  working copy's own spelling, segment by segment and **case included** — on a filesystem that
  ignores case `finance/…` opened `Finance/…` and the render grew a second extraction folder — with
  a case-only difference refused naming the spelling that works, pinned by
  `cli/document/DocumentCommand.render.spec.ts`. The private LibreOffice
  profile is the one thing that did not move with the pages: it is `LIBREOFFICE_PROFILE` under
  `.vkb/`, because it belongs to this machine's LibreOffice rather than to any one document. Installed office
  applications are preferred over LibreOffice because a rendering used as *evidence* has to lay the
  document out the way its author saw it; LibreOffice stays last in every chain as the one converter
  that needs no GUI.
- `lib/content/Render.format.spec.ts` — a format nothing converts, through the real binary: refused
  for the format rather than for the machine, and the working directory byte-for-byte unchanged, no
  `pages/` folder included. Needs no `pdftoppm`, because the refusal comes before it is looked for.
- `lib/content/Render.cache.spec.ts` — the cache-key suite, and it reads `Render.ts` as *text*
  through `libraryModulePath` rather than importing it. Skips itself when `pdftoppm` is missing.
- `lib/content/Embedding.ts` — dense embeddings from a local llama.cpp server: `EMBEDDING_MODELS`
  and `EMBEDDING_MODEL_IDS`, `MODELS_DIRECTORY` under the private home, `findEmbeddingTool` /
  `embeddingToolInstallHint` / `requireEmbeddingTool`, the three errors (`EmbeddingError`,
  `MissingEmbeddingToolError`, `MissingEmbeddingModelError`), `withEmbeddingServer`,
  `embedderAgainstServer`, `embedderFor`, `embedQueries`, and the server record
  (`serverRecordPathFor`, `readLiveServerRecord`, `readRunningServer`, `inspectServerSlot`,
  `claimServerSlot`, `publishServerRecord`, `removeServerRecord`, and `writeServerRecord` for
  fixtures).
  `withEmbeddingServer` hands its `run` a second argument, `RunningEmbeddingServer` — the child's
  port, pid and GGUF — which every caller but one simply does not declare, a function of fewer
  parameters being assignable to one of more. The exception is `holdEmbeddingModel` in
  `cli/embed/EmbeddingSession.ts`, the lifecycle `vkb embed serve` and `vkb open` share and the only
  thing allowed to publish a record: a record it could not fill in truthfully would be worse than
  none, and scraping a port out of the server's own log is exactly the guesswork the record replaces.
  For as long as the child is running, `withEmbeddingServer` also holds `SIGINT`, `SIGTERM` and
  `exit` handlers that SIGKILL it, removed again in the same `finally` that kills it — a signal runs
  no `finally`, so a Ctrl-C during the model load used to leave a 639 MB orphan on a loopback port
  with **no record naming it**, which is precisely the case a holder's record does not cover. The
  signal handlers exit `128 + <signal>` only when `process.listenerCount` says theirs is the only
  one: a holder's own two-stage stop (`installTwoStageInterrupt`) has already decided what the
  signal means.
  **The record is a slot: one server per model per machine, shared across corpora**, and different
  models run side by side. It is **claimed by exclusive create and released only by its owner** —
  `claimServerSlot` writes a whole `starting` claim naming its `ownerPid` to a temporary file and
  `link`s it into place before anything is spawned — `link` fails with EEXIST exactly as an exclusive
  create would, and the claim never exists empty — then re-reads it; `publishServerRecord` renames
  the full record over the claim once the child answers,
  and `removeServerRecord` unlinks only a file that still names that owner. `inspectServerSlot` is
  the one reading of it, which a claimant decides on and `vkb embed status` prints
  (`ServerSlotState`: `free`, `serving`, `starting`, `unresponsive`, `stale`). The glossary lock's
  rules apply as they are written there: an empty or unparseable file — which only a vkb from before
  2026-09-12 could leave — is alive while it is young, `EPERM` is alive, and only a stale slot is
  taken over, after a re-read, with one retry of the create. `STARTING_CLAIM_BOUND_MILLISECONDS` is
  the one clock in the slot and one of the three exceptions the root `CLAUDE.md` clock invariant
  lists: it turns a live-looking claim older than the bound into a stale one, because that pid has
  been reused or its owner is suspended — a slow load cannot reach it, since the owner gives up at
  its own shorter readiness deadline. `RunningEmbeddingServer.exited` is how a holder notices a child
  that died on its own, and `EmbeddingServerOptions.onClaimStep` is a spec's seam between a claim's
  two steps. `writeServerRecord` is an
  unconditional write for fixtures, and nothing that ships calls it — by convention, not by a guard.
  `EmbeddingServerOptions.spawnServerProcess` and the `EmbeddingServerProcess` shape exist for that
  suite alone — a stand-in child is the only way to test the handlers on a machine with neither the
  binary nor a GGUF.
  It is
  here for the same reason `Render.ts` is: an external tool this machine may not have, whose absence
  is a *fact about the machine* — `MissingEmbeddingToolError` is its own subclass so a batch caller
  stops after one attempt, exactly as `MissingRenderToolError` does. The model table is the **only**
  place a model is described, and it holds no working-directory path: this module imports
  `lib/corpus/Source.ts` for `PRIVATE_ROOT` and nothing from `lib/platform/Paths.ts`, so importing it
  resolves no working directory and a spec can drive it in-process.
- `lib/content/Embedding.spec.ts` — the model-table invariants and the whole wire contract against a
  fake `Bun.serve`: batching by characters, progress reported per answered batch and counted in texts, the halving retry that isolates the one failing text, truncation counting, the
  query/passage affixes, L2 normalisation, and the four ways a recorded server fails to be reusable
  — and the slot: every reading a second claimant can meet (free, a live server, a live or empty
  young claim, an owner whose server stopped answering, and each stale form) with what the claimant
  must do about it, two concurrent claims of which exactly one wins, two models side by side, and the
  owner-only release and publish.
  Two more contracts sit there now: a **single** text the server refuses is shortened and retried —
  sized by `/tokenize` where the server answers it, halved where it does not, counted once however
  many attempts it took, and rethrowing the server's own error at the 256-character floor, because
  the character cap is optimistic and one over-long chunk used to fail a whole build; and the child's
  lifetime, driven against a stand-in process through `spawnServerProcess`, which pins that a
  completed run, a run that never becomes ready, and a signal all leave the child dead and `process`
  carrying none of the handlers this module added.
  Its last suite drives the real binary and skips when `llama-server` or the GGUF is absent, with a
  separate message per reason — and `bun run test:embedding` (`CONFIG.embeddingToolRequired`) turns
  that skip into a failure, because a skip is invisible in a green run.
- `lib/content/language/Language.ts` — `LANGUAGE_PACKS` and everything derived from a pack:
  `resolveLanguagePack`, `stopwordFormsOf`, `stopwordsForLanguagesPresent`, `writtenCardVocabulary`,
  `languageDisplayName`, `countSampleWords`, `scoreLanguagePacks`. **It imports nothing at all**, and
  that is a property other modules depend on, not an accident of its current size.
- `lib/content/language/Language.spec.ts` — pack resolution, in process: recognition unions every
  pack, while the written vocabulary and the stopwords stay the corpus's own.
- `lib/content/language/Detect.ts` — `suggestContentLanguage`: a corpus-wide reading of the extracted
  texts that is printed as a **suggestion with the command to apply it**, never written. It reads the
  first 4 000 bytes of each of 25 files spread evenly across the corpus (`Math.round(n * total /
  25)`, not the first 25 alphabetically — those are usually one folder, and one folder is not a
  corpus), joins them, and requires the **joined** sample to reach 500 words before it will say
  anything at all; under that the stopword ratio is noise and it returns `null`.
  This bullet used to read "samples 500 words per document", which inverted both halves: the 500 is
  a floor on the whole sample rather than an amount taken, and nothing here is per document — the
  per-document reading is `ExtractionMeta.ts`'s, and this one is deliberately coarser and corpus-wide
  because it is proposing a corpus-wide setting.
- `lib/content/language/Tokenize.ts` — the one tokenizer. Takes its stopwords as an argument. See the
  purity rule below; it is the reason this file is not merged into `Text.ts`.
- `lib/content/extraction/ExtractionMeta.ts` — the `meta.json` sidecar inside a document's folder.
  `EXTRACTOR_VERSION`, `SIDECAR_SCHEMA_VERSION`, `EXTRACTABLE_EXTENSIONS`, the layout-risk
  vocabulary, `PictureRecord` / `PictureKind` / `readPictureRecord` — the picture identity the
  sidecar states, where **`sha256` is the key and `bytesSha256` is the storage**: every field
  extractor v13 added is optional, so a sidecar from before it still loads, and `readPictureRecord`
  is the one place a v12 record's three fields are resolved into v13's seven. Read a record through
  it rather than off the object, or a corpus that has not re-extracted behaves differently from one
  that has. Also `readExtractionSidecar` / `updateExtractionSidecar`, `extractionCoverageGaps`,
  `surveyExtractorVersions` and `detectLanguageOfExtraction`. The anchor's own text is not here: it
  is `anchorTextOfJoin` in `lib/content/extraction/FullText.ts`, because what a reader wants one
  anchor of is the **join** rather than the mechanical text, and it slices at the offsets the join
  itself reports.
  `extractionDigestOf` — the digest of a card's extracted text that a recorded verification went
  stale on — was deleted with card verification on 2026-09-11, since nothing verifies a card any
  more; what tells a reader which extractions a bump actually replaced is `vkb extract`'s
  `[text-changed]` block, the extractor's own report of the bytes it rewrote. `fullTextDigestOf`
  beside it never got a production reader at all: it was the same question over the **join**, offered
  for a card's `verified.extractionSha256` by the picture design's §7, and it went in the same merge
  as the record it was for. What it would have excluded — every `[[vkb:` fence line, so a verdict
  word and a furniture flip move nothing while a description's prose does — is a property of the
  join that `lib/content/extraction/FullText.spec.ts` still pins, stripping the fence lines with
  `FENCE_LINE_PATTERN` itself.
- `lib/content/extraction/ExtractionMeta.spec.ts` — the cross-language contract, run against the real
  `py/extract.py` over fixtures. Guards with `pythonVenvIsAvailable` and **skips** without a venv.
- `lib/content/extraction/Anchors.ts` — what "slide 12" means for a given document, in one place.
  Every export has a production reader: `anchorPositionsOfExtraction` places the join and the
  keyword-in-context search, `anchorUniverseOf` + `createAnchorUniverseCache` + `namesAKnownSheet` are
  what the card lint and the Copilot facts read the universe through, and `anchorUniverseKeyOf` is
  the one spelling rule a document path is looked up by — lower case, because a path reaches a card
  with whatever casing somebody wrote while the walk that records a universe spells it as the
  filesystem listed it. It is this cache's own key, and `lib/knowledge/search/Bm25.ts`'s since
  2026-09-16, where the index resolved nothing for a card the lint resolved perfectly well.
  `declaredAnchorResolves`, the
  exact reader of an anchor *declared in a field*, was deleted on 2026-09-12 after losing its caller
  for the second time — the graph's Anchor column, then the card's `images` map — on the same count
  that took `fullTextDigestOf` (above); `docs/decisions.md` has the entry, and a field that declares
  an anchor again writes the reader again rather than finding one waiting.
- `lib/content/extraction/ExtractionFiles.ts` — which **file** inside a document's folder, where the
  folder itself is `lib/platform/ExtractionLayout.ts`'s: every form here is that folder plus a
  basename plus a decision about what to do with the result, and the folder is never spelled a
  second time. The absolute path a caller opens (`extractionAbsolutePathFor`) and whether that file
  is there (`extractionExists`); the knowledge-base-relative forms of the text, the join and the
  sidecar (`knowledgeBaseRelativeExtractionPathFor`, `knowledgeBaseRelativeFullTextPathFor`,
  `knowledgeBaseRelativeSidecarPathFor`), so `vkb new --json`'s published spellings cannot drift and
  no caller derives the sidecar by swapping a suffix;
  `containedExtractionAbsolutePathFor`, which answers **null** when the document path would take the
  file out of the tree; and the two the join reaches through — `fullTextAbsolutePathFor` and
  `pictureDirectoryFor`. The
  contained form is a separate function rather than a stricter default because the two answer
  different questions: "where would this document's extraction be" is total, "which file may I act
  on for this document" is not, and a caller made to handle null is a caller made to say what it
  does about an escaping path instead of resolving one by accident. `ImageReading.ts`'s
  `extractionTextPathFor` is that caller.
- `lib/content/extraction/Text.ts` — `chunkExtraction`, `CORPUS_STOPWORDS`, and the corpus-bound
  `tokenize`. This is the module that knows which working directory is active; `Tokenize.ts` is the
  one that refuses to.
- `lib/content/extraction/Context.ts` — the literal/regex sweep behind `vkb context`, cited by anchor
  rather than by line, because the extractor puts a whole slide on one line. It is handed the tree to
  sweep rather than reading the process-wide one, and walks it through
  `walkExtractionFolders(root)` — so an archived predecessor, being a file *inside* a document's
  folder, is no longer something a sweep can reach at all. The `--path …v1` opt-in that used to
  scope one went with it: an archive has no document path to name.
  `ContextSearchOptions.excludedDocumentPaths` is the set a sweep leaves out, handed in by the caller
  (`cli/search/SearchCommand.ts` passes the manifest's deletions) because this module never reads a
  working directory's state: `vkb sync` holds the folder of every deletion in the review window,
  search already skips it, and an exhaustive sweep that still found it would offer an agent an
  anchor nobody can open. `ContextSearchOptions.documentPathOfWalkedFolder` is the other half, handed
  in the same way — `documentPathOfWalkedFolder` in `lib/corpus/Manifest.ts`, the rule every walker of
  the tree applies — so a folder whose on-disk name is a deleted record's while a live document opens
  it is swept under that live document. `--anchor`, which names the document outright, is unaffected — the
  comparison it serves is why the folder is kept.
  It sweeps the **join** and not `text.txt`, through `fullTextOfFolder` — which is why that function
  is the primitive and `fullTextOf` the wrapper: this module is handed the tree it sweeps and never
  assumes where a knowledge base lives, `fullTextOf` resolves a document path against the
  process-wide tree, and the join reads the folder alone. `ContextSearchOptions.extractedOnly` (`vkb context
  --extracted-only`) asks for the measurements-only view instead. `maskedSpansOf` is the other half: every
  `[[vkb:` fence line is blanked out exactly as an anchor marker is, with spaces, so a hit can never
  land inside one and a window spanning a block cannot carry a fence into a snippet. A block's
  **body** is deliberately not masked — that is the whole point of a writer's `vkb context` reading
  the join. `vkb context --anchor` reads the join as well, and reaches it through the **structure**
  rather than this module: the header line and the document-level blocks sit above the first unit, so
  the marker offsets `lib/content/extraction/Anchors.ts` computes no longer locate a unit in the
  rendered text, and `anchorTextOfJoin` slices at the offsets the join itself reports.
- `lib/content/extraction/Context.spec.ts` — anchor assertions over all three vocabularies the
  extractor produces (slides, form-feed pages, worksheets), plus the two edges the library owns:
  text above the first marker belongs to no anchor, and a trailing form feed does not open a page
  nobody can be sent to. It also pins each output cap together with the flag that says it fired — a
  ceiling that truncated silently would turn an exhaustive scan into a ranked one, which is the
  distinction between `vkb context` and `vkb search`.
- `lib/content/extraction/Diff.ts` — anchor-aware diff between the archived extraction —
  `previous.v<N>.txt`, at most one, inside the document's own folder and found through
  `PREVIOUS_EXTRACTION_PATTERN` — and the current one, reported in the same vocabulary a card may
  cite. It still reports the version it compared against, because the predecessor is not
  `current − 1` when an extraction once failed. `textIdentical` is the one field that
  is not about anchors: it says the two texts are the same characters, which no anchor arithmetic can
  state, because `chunkExtraction` is silent about the marker lines and the whitespace between units.
  It is a **classification of what the staleness trigger caught and never a staleness test** — read
  `docs/decisions.md` before letting anything downstream branch on it, since keying staleness on the text
  is the rejected design that fails open.
- `lib/content/extraction/Diff.spec.ts` — the three sentences `summarizeDiff` can return, and the
  `vkb diff` output through the spawned CLI. The wording is asserted, not just the branch: this module
  had no spec at all while both of its callers were quietly turning "no differing anchor" into "no
  finding", which is how a `.docx` that Office had merely re-saved reached a reader in the same words
  as a rewritten one.
- `lib/content/extraction/ImageReading.ts` — the one extraction vkb *stores* rather than produces,
  and the permission rules around it.
- `lib/content/extraction/ImageReading.spec.ts` — validation and permission, pure and in-process.
- `lib/content/extraction/ImageReading.extraction.spec.ts` — the same feature end to end through the
  spawned CLI, which is why it is a second suite rather than a second `describe`.
- `lib/content/extraction/PictureStore.ts` — `pictures/<key>.json`: what an agent wrote about one
  picture, and the folder-level operations over it. `PICTURE_DESCRIPTION_KINDS`,
  `PICTURE_DESCRIPTION_SOURCES`, `validateDescriptionPatch`, `contentOfDescriptionForComparison`,
  `readStoredDescription` / `readDescription` / `writeDescription` / `listDescriptions` /
  `descriptionsOf` plus `NewerPictureDescription` / `StoredPictureDescription` /
  `isReadableDescription`,
  `descriptionFileContents`, `picturesDirectoryOf` / `descriptionPathOf` / `cropPathOf`,
  `pictureLabelOf` / `pictureLabelsOf`, `pictureRecordsOf`, `isPictureKey`, and the listing rule —
  `describeEligibilityOf` plus the per-document walk `eligiblePictureKeysOf`. It is
  `ImageReading.ts`'s sibling one level down — a reading vkb stores rather than produces — and six
  of its rules are the design. The **key is not the bytes**: `sha256` is over what the document
  stores that decides what the page shows, `bytesSha256` is the blob, and the two answer different
  questions. Every copy of a key is **byte-identical by construction**, which is why
  `writeDescription` serialises through one fixed field order rather than through the order of the
  object it was handed — nothing anywhere asks which copy is newest, because that question is a
  clock. `pictureRecordsOf` **flattens and never resolves**: it reads every record through
  `readPictureRecord` beside it and adds only the unit's anchor, so the v12 reading is supplied in
  one place for the whole tool rather than a second time here — and `key` is `sha256` renamed,
  because the record carries two digests and only one of them names a file.
  And `PICTURE_DESCRIPTION_KINDS` is the **definition of record** for what a picture may be called —
  it began as a restatement of the card's `IMAGE_KINDS` and became the only copy when the card's
  `images` map was retired. The describer's prompt in `skill/process-batch.workflow.js` restates it
  once more, because that script imports nothing, and `lib/ProcessBatchWorkflow.spec.ts` holds the
  two lists against each other, which is the import that cannot exist written as a test.
  The fifth is `describeEligibilityOf`, which is the **TypeScript copy of a rule that also exists in
  Python** — `py/pictures.py`'s decision table, applied in its `run`. One decides what `vkb new`
  lists and the other decides what a crop is cut for, so a drift is silent in the worst direction: a
  listed key whose crop was never written, and a describer sent to a file that is not there. Two of
  its three lines read oddly on purpose. A **null coverage is never below the floor** — unmeasured is
  not small, the rule the sidecar's own `pictureCoverage` already follows. And the `high` exemption
  reads `layoutRiskPriority` **raw**, exactly as the Python does, rather than through
  `layoutRiskPriorityOf`: that function supplies a pre-v5 reading in which every flagged anchor ranks
  `high`, which would exempt a whole corpus of flagged units from the floor.
  The sixth is that **a file a newer vkb wrote is a third answer and not a second kind of absence**.
  Absent, unparseable and an *older* schema version are all one thing — the only act any of them
  warrants is describing the picture — but a **higher** version is somebody's reading this build
  cannot read, and answering null for it listed the key as undescribed in `vkb new` and let the next
  fan-out write a shorter description over it. `readStoredDescription` is therefore the full answer
  and `readDescription` the narrowing, `NewerPictureDescription` discriminates on a `kind` of
  `'newer'` that can never be a real one, and the two writers refuse the whole key at exit 1 naming
  the version rather than writing any copy.
- `lib/content/extraction/PictureStore.pythonAgreement.spec.ts` — that rule in both of its copies,
  behaviourally rather than textually: one fixture folder carrying a record of every verdict, the
  real `py/pictures.py` run over it, and the set of keys it wrote a file for compared with the set
  this module calls eligible. The expectation is **stated** as well as compared, so a rule that moved
  on both sides at once still fails. Needs the venv and skips without one.
- `lib/content/extraction/PictureStore.spec.ts` — the patch, the file and the records, in-process
  against a temporary directory: nothing in the module resolves a working directory, and keeping
  that true is what lets the suite run without one. It pins the kind vocabulary as a list, and the
  two cases that would otherwise fail silently — a v12 record reading as a v13 one, and two copies
  of one description serialising to the same bytes whatever order their fields arrived in.
- `lib/content/extraction/FullText.ts` — **`full.txt`, the join**: the mechanical extraction, the
  sidecar's own text and the picture descriptions read as one document. `joinFullText` (pure, over a
  string, a parsed sidecar and a map of descriptions), `fullTextOfFolder` / `fullTextOf` /
  `fullTextStructureOf`, `anchorTextOfJoin`, `writeFullText` / `writeFullTextForEveryDocument`,
  `unitTextOfExtraction`, `FENCE_LINE_PATTERN` (a **binding** to
  `lib/content/extraction/util/FenceLineUtil.ts` rather than a definition, so `PictureStore.ts` can
  refuse a description that is a fence line without importing this module and closing a cycle),
  `fullTextRenderCounter` and `LINK_BLOCK_LIMIT_BYTES`. Seven of its rules are the
  design. It is a **pure function of the folder** — `text.txt`, `meta.json`, `pictures/*.json`, and
  emphatically not `index/pictures.json` — so a reader that finds the file absent or stale computes
  it in memory and writes nothing, which is how the frozen-working-directory invariant survives an
  artifact every command needs. The **fence is `[[vkb:` … `]]` on a line of its own**, because a
  document's own text can hold `[[wiki links]]` and a bare `[[` fence would have masked a Confluence
  export's every line. **A block's body never sits on a fence line** — which is why links, headers
  and footers are paired fences here rather than the one-line `[[vkb:link]] <text> → <url>` form
  `docs/design/picture-descriptions.md` §6.6 sketches: every block is a BM25 chunk with its fence
  lines stripped, and a block whose content is *on* its fence cannot have both. The **structure is
  produced once and rendered twice** — `joinFullText` returns the blocks and the units' offsets as
  well as the text, so `buildIndex` takes its chunks and `anchorTextOfJoin` its slice from the
  renderer rather than parsing the file it wrote; a slice is the unit's text and the blocks spliced
  under it, never the header line and never a document-level block. And
  **furniture is the record's own flag**, never the corpus-wide rule in `lib/pipeline/PictureIndex.ts`
  (settled decision 9). `writeFullText` is the one writer and also the **prune** of a `pictures/`
  entry no sidecar names; the prune is skipped entirely when the sidecar is unreadable **or when no
  unit of it states a `pictureRecords` array**, because a folder whose record list cannot be read states no
  keys and deleting every description on that reading is the one mistake here that nothing could
  undo — and an omitted key is unknown rather than none, the rule `headers` and `tables` already
  follow, which is what a v12 sidecar and a PDF extracted without PyMuPDF both look like.
  Two more rules are about cost and about words. The **header is computed and compared before
  anything is rendered**, so a sweep over a settled corpus (`vkb context` reads every document this
  way) costs three digests per folder rather than a full join it throws away — `fullTextRenderCounter`
  exists so a spec can assert that negative, since the text returned is the same either way. And **no
  fixed English word goes on a body line**: a block's body is its BM25 chunk, so a label belongs on
  the fence, where the tokenizer never sees it — a series with no name, a reference with no role and
  a link with no anchor text are their values alone, and the outline's page is a bare number.
- `lib/content/extraction/FullText.spec.ts` — the block grammar, the header, the three markers, the
  two views, one anchor's slice, and the writer. In-process against a temporary directory for everything that takes its
  folder as an argument, and one spawned probe for `writeFullText`, which resolves a working
  directory. Two cases would otherwise fail silently: a **fence line reaching no snippet**, proved
  by writing one, and the **form feed**, because a block appended after a PDF page's
  own feed would attribute every page's pictures to the page after it and nothing downstream could
  see that.
- `lib/content/extraction/util/` — the extraction feature's busywork, pure and unit-tested against
  its own contract. Everything a corpus measured stayed with its caller.
  - `lib/content/extraction/util/DiffUtil.ts` — `diffLines`, `alignIdenticalEntries`,
    `contentSimilarity`, `compareAnchors`, and the one LCS table both alignments now share. `diffLines`
    had **no test at all** before it moved, and exactly one caller — inside its own module on main,
    now `diffExtraction` in `lib/content/extraction/Diff.ts`. This bullet claimed it had no caller either, which
    would have made it dead code rather than what it was: a load-bearing function nothing pinned. `summarizeDiff` and the two thresholds
    `Diff.ts` applies (`SMALLEST_SAME_ANCHOR_SIMILARITY`, and the words the summary is written in)
    stayed there.
  - `lib/content/extraction/util/ContextTextUtil.ts` — the UTF-16 window clamps and the two surrogate
    predicates. Where a window is clamped *to* is `Context.ts`'s decision and stayed there;
    `compileContextPattern` stayed too, being the feature's own entry point rather than mechanics.
  - `lib/content/extraction/util/ImageHeaderUtil.ts` — `pixelSizeOfImage` and the PNG/JPEG header
    walk behind it, with `PixelSize`. A byte reader: it knows signatures and segment chains, and
    nothing about documents, consent or provenance.
  - `lib/content/extraction/util/FenceLineUtil.ts` — `LINE_PATTERN` and `isFenceLine`: the one
    definition of what a `[[vkb:` fence line is. It is on the leaf and
    not in `FullText.ts`, which writes the fences, because `PictureStore.ts` has to *refuse* a
    description whose prose is one and `FullText.ts` already imports that module — reaching back up
    would close the cycle. `FullText.ts` re-exports the pattern as `FENCE_LINE_PATTERN`, which
    `Context.ts` reads, so there is still one definition.

## Rules that only matter in here

**`ExtractionMeta.ts` is one half of a contract whose other half is written in Python.** Python owns
`anchors`, `units` and `tables`; this side owns `language` and `render`, and the merge in
`py/extract.py` preserves them. `EXTRACTOR_VERSION` and `SIDECAR_SCHEMA_VERSION` are written in
*both* files, and `ExtractionMeta.spec.ts` reads the Python source to hold each against this
side's copy. Changing either here without changing `py/extract.py` does not fail to compile — it
fails a test, and only because that test exists. The same spec also pins that all three semantic
definitions of the vector-drawn-content gap keep saying the same thing — `_layout_risk_priority`,
`LayoutRiskPriority` and the Cards prompt in `skill/process-batch.workflow.js`; there were four until
the Verify prompt went with card verification — so treat the wording as load-bearing.

**The `.txt` marker format is a parsing contract, and this folder holds four of its readers.**
`=== Slide N ===`, `=== Table N ===`, `=== Sheet: name ===` are produced by `py/extract.py` and
parsed by `Anchors.ts`, `Text.ts` (`chunkExtraction`, and through it the BM25 chunker), `Context.ts`
and `Diff.ts`. `vkb glossary scan` reads it too. A change to the markers is a change to all of them
plus the extractor, and none of it is type-checked.

**The `[[vkb:` fence is a second parsing contract, and it has three readers.** `FullText.ts` writes
it, `Context.ts` masks it, and `PictureStore.ts` refuses a
description whose prose is one — the two that match it through the single pattern in
`lib/content/extraction/util/FenceLineUtil.ts`, `Context.ts` as `FENCE_LINE_PATTERN` off
`FullText.ts` and `PictureStore.ts` as `FenceLineUtil.isFenceLine`. It is a **whole-line** pattern and
must stay one: what makes it safe to strip at all is that a document's own `[[wiki links]]` never
match it, and what makes it safe to *ignore* is that every block's body is on lines of its own. A
reader spelling the pattern itself is how they would come to disagree about which characters vkb
wrote — which is the whole reason the third one moved the definition down to the leaf rather than
writing a regex of its own.

`[proposed change — <author>, <date>]` (extractor v7) is scaffolding too, and is the one piece of it
that is **not** a line of its own: it prefixes a paragraph carrying a tracked change. Nothing parses
it and nothing should — it is written for the reader of an extraction, and the structured answer is
the sidecar's `trackedChanges`. It is therefore *not* masked the way the anchor markers are:
`Context.ts` masks by offset from `anchorPositionsOfExtraction`, which knows only line markers, so
this text does reach `vkb context` snippets and the BM25 tokens. That was weighed rather than
overlooked — one marker per revised paragraph is the smallest thing a reader and a tokenizer both
meet once, and wrapping each inserted run would have put two markers inside every quoted sentence.

**The anchor universe is derived from the markers, not from the chunks, and that is deliberate.** A
chunk exists only where there is *text*, so a full-bleed diagram slide produces none — but a reader
can open the deck at that slide perfectly well. `Anchors.ts` describes what the document *has*, not
what happens to be searchable. Do not "simplify" it to read `chunkExtraction`'s output.

**`Tokenize.ts` may import `Language.ts` and nothing else, ever, and it takes its stopwords as an
argument rather than reading `CORPUS_CONFIG`.** An import of `lib/platform/Paths.ts` — directly or
transitively — walks the filesystem at module scope, which is why `Text.ts` exists as the
corpus-bound half of the pair and why the split is not decoration.

**What changed, and what the rule rests on now.** The generated `dashboard.html` once *ran this
exact function*, bundled into the page, and later carried a hand-written copy of it inside a region
a spec executed against `search()` — the copy being the thing that had quietly drifted the time
before. Both are gone: the page went on 2026-09-11, and `vkb open`'s Search tab asks the server, so
this module is the only tokenizer vkb has and a change here is a change to one file. The rule
above now rests on its own reason alone — `lib/platform/Paths.ts` walks the filesystem at module
scope — and keeping the module small and import-free is still what keeps it reviewable.

**Reading vocabulary is unioned across every pack; written vocabulary comes from the corpus's own
pack alone.** `Language.ts` recognises field labels in all languages so a mislabeled corpus still
parses, and that union is a trap for anything vkb *writes* — reading `glossaryHeader[0]` to build a
header row put "Abbreviation" into a Dutch glossary. Written values come from the pack's own
single-value fields.

**An image reading is never a measurement, and the sidecar has to keep saying so.**
`provenance: "authored-reading"` and `extractorVersion: null` are what stop a reader from taking
another agent's transcript for a measurement of the image, and what stop `vkb extract --all` from believing
it can regenerate the text. Permission is per file and **exact**: only a `data` label written against
the image's own path allows a read, never one inherited from a folder. `lib/corpus/label/CLAUDE.md`
carries the other half of that reasoning.

**Two rules in `Embedding.ts` are the whole posture, and both are cheap to break silently.**
*Runtime never touches the network*: every server is spawned with `--offline`, so a model that is
not on disk raises `MissingEmbeddingModelError` instead of being fetched mid-search, and the single
command that downloads anything is `cli/embed/EmbedCommand.ts`. *A reader never writes a record*:
the holder — `vkb embed serve`, or `vkb open` — claims `<private home>/embedding-servers/<model id>.json`
and its owner removes it on exit, while
everything else only reads it, verifies it against a live `/health` **and** a `/props` naming the
same GGUF, and — on any doubt — ignores it and starts a one-shot server that dies in `finally`. A
stale record is left exactly where it is: deleting one would race the writer it was tidying up
after, and the cost of keeping it is one `/health` on the next run. The pid check follows the
glossary lock's counter-intuitive rule for the same reason: **`EPERM` from `kill(pid, 0)` means
ALIVE**, and reading it as "nobody home" is how a live holder gets evicted by a passer-by.

**`Render.ts` keys its cache on nothing that is a clock**, pinned by `Render.cache.spec.ts` reading
the module's own source. `.xlsx` has no converter on purpose — an export covers the active sheet
only, and a rendering that silently shows one sheet of ten is worse evidence than none.
`MissingRenderToolError` is distinct from `RenderError` so a batch pre-render can tell "this machine
cannot render" from "this document failed" and stop after one attempt instead of once per document.

**One edge points *into* this folder from the layer below, and it predates the folder.**
`lib/corpus/label/server/LabelRoutes.ts` imports `imageReadingFactsOf` and `isImageDocument`
from `ImageReading.ts`. That is `corpus → content`, i.e. upward, and it was not
introduced by the move that created this folder — the move only made it visible as a layering edge.
`lib/ImportDirection.spec.ts` carries it in its allowlist, so a second one fails a test rather than
being added by analogy.

There used to be two, and the other one is worth knowing about because it shows the remedy:
the label feature's enforcement sweep — now `lib/corpus/label/LabelEnforcement.ts` — imported the
sidecar's name from `ExtractionMeta.ts`: the whole sidecar schema pulled in for ten characters.
It reads neither now. **The remedy was applied three times, one step further each time, and only the
third ended it.** First the shared literal went down to a constant importing nothing; then the
shared *predicate* over it went to the global util leaf, once a second sweep —
`lib/knowledge/card/Card.ts`, for a deleted rather than an ignored document — turned out to need the
identical set of filenames; and then the layout changed so that a document's derived files are one
folder, both sweeps delete that folder, and neither the predicate nor the constant had anything left
to keep in step. The sidecar's *name* is `lib/platform/ExtractionLayout.ts`'s now, and its *meaning*
stayed here beside `EXTRACTOR_VERSION`. A shared literal is the case that has an answer, and so is a
shared predicate with no feature policy in it; the label server's is neither, and stays scoped as
separate work.

**Two specs here reach outside the layer, and both are named on purpose.**
`ExtractionMeta.spec.ts` imports `extractedPathsInOutput` from `lib/pipeline/ExtractPass.ts` — the module
that *runs* the extraction stage, which stays outside this folder because running a stage is a
pipeline concern — and `ImageReading.extraction.spec.ts` imports `writeTestCardSync` from
`lib/knowledge/card/CardFixtures.ts`. Production code in this folder imports neither, and must not start.

**Nothing here may be renamed without checking the string-built imports.** Several specs construct
module specifiers through `libraryModulePath(…)`, which no compiler and no import rewriter sees, and
some of those sites sit behind a `describe.skipIf` — so a stale one surfaces as a **skip**, not a
failure. Its argument is a path relative to `lib/`, so every rename in this folder has to be spelled
there too. Six modules are reached that way today: `lib/content/Render.ts` (from
`lib/content/Render.cache.spec.ts`), `lib/content/extraction/ExtractionMeta.ts` and
`lib/content/extraction/FullText.ts` (each from its own spec), and three from specs in other layers
— `lib/content/extraction/ExtractionFiles.ts` from `lib/platform/ExtractionLayout.spec.ts`,
`lib/content/language/Language.ts` from `lib/pipeline/ExpansionTable.spec.ts` and
`lib/content/Embedding.ts` from `cli/open/OpenCommand.denseStore.spec.ts`. Those three are the ones a
rename here is likeliest to miss; `grep 'libraryModulePath('` finds every site.
