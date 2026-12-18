# Design decisions — what was rejected, and the measurement that rejected it

> **This is a dated record, and every path in it is as-of-then.** An entry describes a decision
> taken on a given day against the file layout of that day, so a module it names may since have
> moved, been renamed, or been split in two — `lib/labels.ts` and the flat `lib/*.ts` layout appear
> here and no longer exist. **Do not repoint those paths.** Rewriting one would make the document
> claim a decision was taken about a file that did not exist when it was taken, which is the one
> thing a record must not do. `lib/DocumentedPaths.spec.ts` deliberately declines to scan this file
> for that reason, and pins the omission so it cannot be undone by accident. To find where something
> lives now, read the Map in `CLAUDE.md`; this file is for *why*, not *where*.

**Not a backlog, and not a status page.** There is no outstanding work in this repo's staged designs;
what shipped is described as behaviour in [`reference.md`](./reference.md), `CLAUDE.md` and `skill/`, and git history has
the order it happened in. This file holds the one thing a shipped tool cannot carry: the case against
the alternatives.

Every entry below is a design that was proposed and rejected, or built and then withdrawn, with the
number that decided it. They are here because each one is an appealing idea that will be proposed
again by someone who has not seen that number — several already were, and were built twice.

**Read this before proposing a change that sounds obvious.** It is deliberately not loaded into every
session the way `CLAUDE.md` is: it is reference for the moment someone is about to redesign
something, not context for ordinary work.

This file was `IMPROVEMENTS.md` until 2026-08-27, when the last unbuilt item of the 2026-08-13 staged
design was implemented and the name stopped being true.

## Decisions log

Rejected and deferred alternatives, so the reasoning survives the people who made it:

- **The knowledge graph, and the dashboard views built on it — removed 2026-09-08, by decision
  rather than by measurement.** Every other entry in this file pairs a design with the number that
  settled it. This one has no number and inventing one would be worse than saying so: **the repo
  owner decided the graph was not worth what it cost to keep**, and that is the whole of the
  evidence. What went: `lib/knowledge/graph/`, `cli/graph/`, the `vkb graph` command and every
  subcommand of it, the identity ledger and the adjudication workflow around it, the seven entity and
  relation fields on every card, and everything the dashboard compiled from them: the Graph,
  Timeline and Survey tabs, the entity panel and detail dialog behind the Graph tab (`Entities.js`),
  the Footprint view, and `GraphBrowser.ts` — the page's only `Bun.build` bundle entry point, which
  is why there is no bundle on that page at all any more. Nothing was found wrong with the design — the derived build, the flag-never-merge funnel
  and the append-only ledger all did what they were built to do. Four consequences outlive the code,
  and they are the reason this entry exists at all:
  - **`vkb update` step 8 destroys corpus data, on instruction.** Per corpus it removes the three
    `graph_*` config keys, the derived `index/graph.json`, the whole `<kb>/graph/` directory —
    `ledger.jsonl` included, the append-only record of identity verdicts carrying a person's evidence
    on every one — and the seven graph fields from every card. The ledger and the entity descriptions
    are work nothing can regenerate, and corpus working directories are not under version control.
    The earlier decision was to leave corpus data alone; the owner superseded it, and the migration is
    written to match rather than to hope: the recursive delete carries the two guards
    `removeExtractionArtifactsOf` uses (`resolveInsideRoot`, checking the real path as well as the
    lexical one, and an `lstatSync` refusal to follow a symlink planted where the directory should
    be), the card rewrite reads raw JSON instead of `loadCard`/`saveCard` — a load-and-save merges the
    file over `emptyCardDocument()` and would write straight back the keys it is meant to remove — and
    every removal is reported, ledger verdict count included, rather than done in the one line of
    output nobody reads.
  - **The two-section search collapsed to one population, index format 15 → 17.** The entities
    section, its separate BM25 statistics and `--top-entities` are gone; `search()` returns
    `{documents, documentMatchCount}`, `vkb search --json` emits `documents`, and a v15 index has to
    be rebuilt. It shipped as 16 on this branch and became **17** when the branch was merged: `main`
    had independently reached 16 for a reason this branch knew nothing about (every chunk now
    carries its ordinal), so two different on-disk shapes were both calling themselves 16 and
    neither number could be trusted as a claim about the shape. A v16 index is therefore rebuilt
    too, whichever 16 it is. The measurement that produced the two sections was not overturned — two populations
    genuinely cannot be sorted together — there is simply one population left. The stopword union, the
    case-sensitive stopword match and the per-document language resolution are untouched: none of them
    was ever a graph feature.
  - **`vkb new --done` now gates the review checkpoint on card lint alone**, and this is the removal's
    one real weakening of a guarantee. It used to refuse the checkpoint while `vkb graph check`
    reported errors as well. The failure mode is that it looks like good news: anyone whose CI is
    keyed on that exit code sees **fewer** failures after the upgrade and reads it as an improvement,
    when it is removed coverage. `cli/lint/FindingsReport.ts`'s "the exit code a CI script reads"
    contract is now shared by `vkb lint` and `vkb new` only.
  - **`lib/dashboard/web/Explorer.js` now carries its own copy of the tokenizer**, which the bundled
    graph-query layer used to supply — there is no `Bun.build` bundle on that page any more, and no CDN
    request at all. A second copy of scoring logic is exactly what this file exists to argue against,
    so what keeps it honest is stated rather than assumed: `lib/dashboard/Dashboard.search.spec.ts`
    executes the shipped search region, tokenizer included, against a real index and compares it with
    `search()` hit for hit, so a one-token drift fails the pin.

  Five entries that existed only to record graph designs were **purged from this log** in the same
  change, on the owner's instruction: the merged corpus+graph ranking, the content-hash cache of
  parsed card fragments, the stateful sequentially-built `graph.json`, auto-linking on a single fuzzy
  hit, and the model tier for graph passes. Each argued against an alternative *inside* a subsystem
  that no longer exists. Surviving entries still name `docs/GRAPH_KNOWLEDGE_BASE.md` and
  `lib/graph-ledger.ts`, which went with the code; by this file's as-of-then rule they stand exactly
  as written, because they are statements about what was true when the decision was taken.

- **Verification as a recorded state: keyed on the document version alone — rejected before it was
  built, 2026-08-27.** The design agreed 2026-08-13 said the verifying pass "records the document
  version it verified against, beside `sourceVersion`". Measured against the live corpus first: 467
  of its 496 extractions were at extractor v3 or v4 against an `EXTRACTOR_VERSION` of 6, and v5/v6
  changed the layout-risk ranking that decides which claims a verifier opens a rendered page for. A
  card is verified against the *extraction*, which moves on its own schedule — so a stamp naming only
  the manifest version would have reported all 499 cards as verified-and-current while standing on
  evidence replaced under 94% of them, a false negative on exactly the population most worth
  re-checking. What shipped carries `extractorVersion` beside `sourceVersion`. Its rule compares
  against the sidecar **on disk**, never against `EXTRACTOR_VERSION`: v3 text that is still v3 text
  is not evidence that moved, and a rule keyed on the constant would have ordered a corpus-wide pass
  that could not change one verdict.

- **Verification staleness keyed on the extractor version — built, shipped, and taken back out the
  same day, 2026-08-27.** The rule was written to fire when a card's recorded `extractorVersion`
  trailed the sidecar on disk, on the reasoning that a redone extraction means the pass read
  different text. It does not. Of the four extractor bumps to date, **v4, v5 and v6 changed the
  sidecar only** — docx headers/footers, picture coverage, grouped-picture coordinates — and left the
  emitted `.txt` byte-identical; `py/extract.py` says so at the emission point, "deliberately NOT
  part of the flowing text". Caught by the corpus owner rather than by the tests: re-extracting the
  real corpus's 490 documents from v3/v4 to v6 left the BM25 index at exactly its 7 238 chunks, so
  the rule would have fired on all 490 already-verified cards and ordered a ~22M-token
  re-verification of text nothing had touched — the precise waste the record was built to prevent,
  committed by the record itself. What shipped instead stamps a **digest of the extracted text**
  (`extractionDigestOf`), which is the `AuthoredReading.sourceSha256` pattern one layer up and was
  the stated precedent for the whole field from the start. `extractorVersion` stays recorded as
  context and is compared by nothing. **The residue is a real, unclosed gap**: a bump can re-rank
  which pages a verifier is told to open (v6 moved 16 units of 3 614, six `medium`→`high` full-bleed
  diagrams) without changing a byte of text, and nothing reports that. Closing it means diffing
  per-unit layout-risk priorities, not versions — and emphatically not by making the version a
  trigger again, which is where this started.

- **The same field as a boolean — rejected.** Every other stamp vkb writes is a fact the tool knows:
  a manifest version, a hash, an extractor version. This one is a claim by the agent that made it,
  which is the class of thing `lib/graph-ledger.ts` requires evidence for. The record therefore
  carries the verdict and what stayed open (`sound`, `unresolved`), and `sound: false` is a real
  recorded answer. This cost nothing to decide: the verify pass was already producing both fields and
  throwing them away.

- **Reporting a rewritten card's verification as stale, rather than dropping it — rejected,
  2026-08-27.** `vkb card fill` can replace every word of a card without any version moving, since
  the document is untouched. Left alone, the card goes on certifying prose that no longer exists with
  every lint rule silent — the precise state the record was added to abolish. There is nothing left
  to call stale: the verdict was about text this command deleted, so the record goes and absent means
  unknown, which `vkb status` counts. It is *compared* rather than assumed, so a fill that changes
  nothing keeps the record and a pipeline may still write prose and graph in two calls.

- **Verification as a `vkb new` worklist section — rejected, 2026-08-27.** A card needing
  re-verification does not need *prose*, and that worklist means prose: it is what the batch workflow
  fans out over. `vkb lint --json` already emits the rule names, which is the machine-readable list a
  re-verification sweep needs. For the same reason the record never appears in the rendered card —
  it is bookkeeping about a reading, not something the reading says about its document.

- **Worth knowing before re-opening any of the four above: the record buys nothing in steady state.**
  On the day it shipped the live corpus was at a clean fixed point — 499 cards, all stamped current,
  no stubs, none adopted, none stale — so incremental verification saved nothing then and the batch
  pipeline already verifies each card as it writes it. What it insures against is the next sweep: at
  the workflow's measured ~45k output tokens per verify agent, re-verifying 499 cards is ~22M output
  tokens, and the 2026-08-13 review actually paid ~35M of its ~150M because the pass left no trace.
  The value is entirely in not having to do that again, which is why the field records what the pass
  *stood on* rather than merely that it ran.

- **It is not the per-card processing state `docs/GRAPH_KNOWLEDGE_BASE.md` rejected**, and the
  distinction is recorded because the objection will be raised again. That failure was "correctness
  depended on state that lived outside the unit of work": a serial find-before-create lookup, and a
  partial graph that could never be clean. A card's verification lives *in* the card, and no other
  card's correctness reads it.

- **A cap on what a subagent reports — proposed by the 2026-08-13 processing review, solved
  differently.** No cap was needed: the batch workflow's agents return schema-validated JSON rather
  than prose, so there is no narration to trim.

- **Per-language BM25 — implemented 2026-08-14, superseded the same day by the stopword union.**
  Statistics per (collection, language), an 8-document floor, a proportional-allocation merge, index
  format v10 — all built, all tested, all removed. What replaced it is a **tokenizer** change:
  `buildIndex` drops the function words of every language the corpus holds, records that list in the
  index, and keeps one population. Superseded is the precise word, and it is not the same as solved:
  the split's premise — that IDF is incomparable across languages — remains true, and the union does
  not make it comparable. It removes the *failure* that premise was blamed for, which measurement
  showed to be a different bug wearing its clothes, and it pays a cost the split would not have (see
  the over-stripping note below). The language axis survives everywhere except scoring: `buildIndex`
  needs the set of languages present in order to build the tokenizer's list at all. The record of
  why, because the split is an appealing idea that will be proposed again:
  - **Measured on the real corpus** (279 documents, 243 Dutch and 36 English — both languages far
    above any floor), against four builds differing only in these two axes.
  - **The failure the split was built for is a tokenizer failure.** "An English chunk scores high on
    words that carry no information" describes function words the corpus's single pack never knew to
    drop. `the` in 5 of 50 documents has an IDF of 2.21 and hands `the budget` a top result chosen
    by its article — and the split cannot fix it, because below the floor the minority language is
    folded into the default group where `the` is at its *rarest*. Measured: `the budget` returned an
    English document at rank 1 with the split on. With the union it returns exactly what `budget`
    returns, to six decimal places.
  - **The merge was visible.** Two populations cannot be sorted together, so the result had to be
    allocated. On every cross-language query that produced ranks 1, 3, 5 in the majority language
    scoring 6–9 and 2, 4, 6 in the minority scoring 0.4–2.3. The reader sees an interleave and reads
    it as a ranking.
  - **The query vocabulary is shared.** In a mixed business corpus people search for budget, data,
    strategy, customer, roadmap — words both languages use. Two populations give one word two IDFs
    and no honest way to merge the two lists.
  - Kept from the phase: the per-document language resolution (card of a single-source document →
    confident sidecar detection → `content_language`), region-subtag folding, the `language` field
    on the card, the language on every hit, and the dashboard parity pin.
  - **The union's cost was an abbreviation problem, and casing settled it.** All-or-nothing per pack,
    the union deleted every word that is a stopword in one language and a term in the other: `vkb
    search "IT"` returned nothing in a Dutch corpus containing English, though the term was in 124 of
    279 documents. The first candidate fix was a frequency gate — the two classes do separate cleanly
    by how a word's document share splits between the languages (`it` 1.9× where `the` is 3.7× and
    `those` is 18×) — but it needs a counting pass before tokenization and a threshold with its own
    small-sample floor. The rule that shipped instead needs neither: **match stopwords
    case-sensitively, before lower-casing.** A function word is written `the` or `The`; an
    abbreviation is written `IT`. Measured: `IT` is back, `the budget` is still byte-identical to
    `budget`, and the residue — a shouted `THE` — is in 6 documents of 279 and reachable only by an
    all-capital query. `lib/glossary.ts` had already reached the same conclusion about
    `CAN`/`IT`/`OM`/`PER` from the other direction.

- **Snowball stemming instead of the query-side fallbacks — rejected, 2026-09-08.** The obvious
  answer to `klanten` missing `klant` is a stemmer, applied on both sides. Three costs, and the
  first two are structural rather than a matter of effort. It re-tokenizes **everything**: every
  chunk and every document frequency in the index, so the whole corpus is re-indexed and every
  stored `df` changes meaning, for a class of miss that the query side alone can close. It
  **lower-cases**, which is the one thing this file already has an entry against two bullets up —
  the case-sensitive stopword decision exists precisely so `IT`, `AS`, `CAN`, `OM` and `PER` survive
  as terms, and a stemmer folding them back in would undo a measured fix to buy an unmeasured one.
  And a Dutch Snowball implementation is ~300 lines of rules with **no oracle**: nothing in this
  repository can say whether one of them is right, so every future edit to it is a change nobody can
  review. What shipped instead is query-side only, fires **only** on a token the index holds no
  document for, and is checked against the index's own vocabulary — so it can add a word the corpus
  actually uses and can never remove one, and a query that already matched is byte-identical to
  before. If a corpus is later measured to need real morphology, that is the case to make, and it
  will still have to answer the lower-casing objection.

- **Spelling-variant and Dutch-grapheme fuzzy matching in search — rejected, 2026-09-08.** The
  knowledge graph had this machinery already: a near-match funnel classifying `Wyk`/`Wijk`,
  `ij`↔`y`, transpositions and one-edit pairs. Lifting it into BM25 was considered and refused on
  two grounds. It would have been **borrowing from a subsystem that was being retired** — the graph
  went on the same day — so the cost was never "reuse a function" but "keep a funnel alive for a
  second consumer", and today there is no funnel to reuse at all.
  And the demand is unmeasured: nobody has produced a list of real corpus queries that miss for a
  spelling reason, and the three classes the owner named as the misses that hurt — inflection, compounds,
  abbreviations — are closed without any edit distance at all. Fuzzy matching also fails
  asymmetrically in search in a way it did not there: a flagged candidate was shown to a
  person who accepted or rejected it, while a fuzzy search hit is simply a result, indistinguishable
  from a real one once it is on screen. Re-derive it only from a measured miss list that shows the
  class, not from the fact that the code once existed.

- **Printing a fused score as a score — rejected, 2026-09-08.** With `--also`, several rankings are
  merged by reciprocal rank, and the merge does produce a number. Publishing it was the obvious
  shape and there is no honest spelling of it: an RRF sum is `0.032` where a single query's BM25
  score is `12.4`, so a reader — or a script — comparing the two compares nothing, which is the
  exact error the separate corpus and entity statistics were kept apart to prevent, on the axis
  that split had (the entity population went with the graph on 2026-09-08; the lesson did not). Printing `0` instead is
  worse, because a zero looks like a measurement that came out low. So a fused hit publishes
  **`rank` and no `score` at all**, the field is absent rather than null in `--json` (a consumer
  reading it gets `undefined` and has to look), the human output prints `#3` with a `matched:` line,
  and one line under the results says the number changed meaning for this call. A single query keeps
  its BM25 score, unchanged.

- **No retrieval measurement exists for any of this, and item 1 shipped unmeasured — the owner's
  decision, 2026-09-08.** Everything above is reasoned from the corpus's shape and from what BM25
  is, not from a scored question set: there is no recall@k, no before/after over real queries, and
  the weights 1.0 / 0.5 / 0.35 are **ordered rather than tuned** — the claim they carry is that a
  literal cannot be outranked by a guess, which is a property of the ordering and needs no
  calibration. That is a real gap and is recorded as one. What was rejected is the shape a fix would
  obviously take: a **shipped** `vkb search eval` command, and an automatically collected miss list
  fed by agent queries. A harness for this is a dev tool — a hand-written question set with known
  answers, run by a person when a retrieval change is being weighed — and the moment it becomes a
  command in the tool it acquires a contract, a JSON schema and a corpus of its own, for a
  measurement that is taken a handful of times a year. Agent-collected misses are worse than
  nothing: an agent that phrases a query badly and finds nothing generates a "miss" indistinguishable
  from a corpus that genuinely holds no answer, and tuning weights against that population optimises
  for bad queries.

- **The extracted-file format (JSON vs txt/md) — deferred.** The `.txt` anchor-marker format
  is a parsing contract with `lib/anchors.ts`, `vkb diff`, `vkb context` and the BM25
  chunker. Switching it is a separate effort with its own migration; the layout-risk and language
  metadata ride alongside the extraction in the sidecar rather than inside it, so nothing here
  blocks or depends on that switch. The recommendation on record is text + JSON sidecar as the end
  state — extractions are transcripts agents read — not a stopgap before a JSON switch.
- **Revision-stage duplicates are excluded by labelling, not detected by machinery.** The
  `01-draft`/`02-processing`/`03-review` copies of one document produced triplicate cards
  and identity churn. Rather than teaching sync near-duplicate
  detection, the superseded stages are excluded from the corpus with `vkb label` — a
  judgment call a human makes once per document lineage, which is exactly what labels are
  for. Automated shingle/hash duplicate detection is deferred until a corpus shows this
  problem at a scale labelling cannot keep up with.
- **A canonical OOXML content hash as the staleness trigger — rejected, 2026-08-28.** The appeal is
  obvious: `.docx`/`.pptx`/`.xlsx` are ZIP archives, so opening and saving one rewrites entry
  timestamps and `docProps/core.xml` and stales a card over nothing. Hash only the semantically
  meaningful parts instead. Deciding which parts those are re-implements the extractor's judgment
  once per format, and **every exclusion is a place a change can hide** — which is the failure the
  whole-file hash exists to prevent, rebuilt on purpose. It also covers nothing for PDF or `.msg`,
  and breaks on the quirks inside the parts it would keep (rsid churn within `document.xml`,
  theme-driven colour data). Measured against the real corpus, what it would buy is small: the
  documents whose text is genuinely untouched by a version bump are cheap to recognise from the
  archived `.vN.txt` that already exists, and saying so on the worklist row costs no new hash.
- **Staleness keyed on the extracted-text digest instead of the file hash — rejected, 2026-08-28,
  with a counterexample.** This is the same idea as the version-keyed rule rejected on 2026-08-27,
  one axis over, and it fails in the opposite direction: it **fails open**. On the live corpus,
  a workshop-notes `.docx` moved v2 → v3 on 2026-08-28 carrying
  16 `w:ins`, 2 `w:rPrChange` and 1 `w:pPrChange` from a named author — five substantive statements
  of new content — while `vkb diff` reported `0 anchor(s) differ, 1 unchanged` and the two `.txt`
  files were byte-identical. A text-digest trigger would have skipped that document in silence. The
  extractor's blind spots are what make this unsafe, and closing the known ones does not make it
  safe: the reason the whole-file hash catches a revision the text layer cannot see is precisely
  that it knows nothing about the text layer. The digest keeps the job it already has — deciding
  when a *verification* is standing on replaced evidence (`lib/knowledge/lint/Lint.ts`) — where
  failing open is not the failure mode.

- **A Python ONNX runtime in the shared venv, and an npm native dependency, as the embedding engine
  — both rejected 2026-09-09, in favour of llama.cpp as an external binary.** vkb needed something
  that turns text into vectors on a laptop, and the two dependency-shaped answers both make the
  engine *vkb's* problem rather than the machine's. `onnxruntime` in the `.venv` `setup.sh` already
  builds would put a multi-hundred-megabyte per-platform, per-accelerator wheel matrix beside four
  small extraction libraries, and would tie every corpus's ability to embed to whether that venv
  resolved on this machine today — in a repo whose own worktrees routinely have no venv at all,
  which is why `lib/tooling/dev/TestPythonVenv.ts` exists. An npm native addon is worse in the same
  direction: vkb ships as a Bun script run out of a checkout whose devDependencies are a linter and a
  type-checker, and a compiled addon makes `bun install` a build. What was chosen instead is the
  shape this repository already runs twice: an **external tool discovered on the machine**, like
  poppler and LibreOffice. `llama-server` is one `brew install llama.cpp` or
  `winget install ggml.llamacpp`, it is found through the same `findExecutable` and per-OS install
  hint as the renderer, and a machine without it is a corpus with no dense store rather than a
  corpus that fails to install — `MissingEmbeddingToolError` is its own subclass for
  `MissingRenderToolError`'s reason, so a batch caller stops after one attempt instead of saying it
  once per document. The cost is real and was accepted: vkb speaks HTTP to a child process it has to
  spawn, poll and `SIGKILL` in a `finally`, which is exactly the shape `lib/content/Render.ts`
  already had. The posture that makes it safe is written into every spawn — `--offline`, so a model
  that is not on disk is a reported fact rather than a download during a search — and into the one
  command that reaches the network at all, `vkb embed install`, pinned to a revision hash and
  SHA-256 verified.

- **The digest-keyed dense store is not the content-hash fragment cache this file rejected, and the
  distinction is the one that entry named (2026-09-09).** Both cache derived work under a hash of the
  text it was derived from, so the store looks like a re-proposal and is in fact the opposite corner
  of the same trade. The fragment cache saved **30 ms of a 13 200 ms build — 0.2%** — and bought a
  staleness surface with it, which is why it was measured away and never built. Here the cached thing
  **is** the cost: one row is one model forward pass, a corpus is thousands of them, and a full
  re-embed is minutes rather than milliseconds. And a cache *miss* is a re-embed rather than a wrong
  answer — the property that entry names as the one that would have changed its verdict. So every row
  is keyed on `sha256(model \0 dims \0 title line \0 part text)`: a rename embeds nothing, a
  one-slide edit embeds that slide, a deleted document's rows are simply not copied forward, and a
  model switch invalidates everything with no migration code. What is *not* carried over from the
  rejected design is the idea that a key set is enough. The currency check compares
  `(parent key, textSha256)` pairs, because a card edited under the unchanged key `doc#card#0` is a
  different chunk with the same name and a key-set comparison would serve the pre-edit vector as
  current — which is what `textSha256` was added to the index format for.

- **Score fusion between BM25 and dense similarity — rejected 2026-09-09, and deliberately not even
  measured.** A convex combination `α · bm25 + (1 − α) · cosine` is the obvious way to combine two
  rankers, and it is the strongest case there is against itself. A BM25 score is the sum of one
  query's terms' contributions against one population, so it grows with how many terms a query has
  and how rare they happen to be; a cosine similarity is a number between −1 and 1 that says nothing
  about a population at all. There is no honest conversion — worse than between two queries' BM25
  scores, which are at least the same kind of quantity, and that pair is already why `--also` fuses
  by rank. A combination also needs a weight, and a weight has to be tuned against a population and
  re-tuned whenever the model changes, which is a calibration this tool has nowhere to keep and no
  way to check. **No score-fusion arm is in the evaluation**, and that omission is the decision
  rather than an oversight: a 0.03 margin on a hand-written set of a hundred questions could not
  overturn the recorded finding it would be arguing against, and an arm that cannot ship is not worth
  its wall clock. `design-documents/DENSE_RETRIEVAL.md` states it beside the arms that are measured,
  so a later reader sees what was left out and why.

- **Hybrid as the default ranking — rejected for now, 2026-09-09; it is a flag, and the reason is the
  dashboard.** The generated `dashboard.html` re-implements `search()` and the query expansion token
  for token, and `lib/dashboard/Dashboard.search.spec.ts` executes the shipped copy against a real
  index and compares it hit for hit. It mirrors **rank fusion not at all** — the page has one search
  box, so there is nothing there to fuse — and it cannot mirror dense retrieval at any price, since
  that would mean a model in a browser. Making hybrid the CLI's default would therefore make the
  tool's primary ranking one that nothing in the browser reproduces, silently, on the same corpus.
  `vkb serve` narrows that gap rather than closing it: the *served* page asks vkb's own
  `/api/search` and shows the identical fused ranking, while the `file://` copy of the same file goes
  on scoring locally, which is exactly what keeps it self-contained and offline. Two further reasons
  the flag is right today and may not be tomorrow: the quality difference is **unmeasured**
  (`design-documents/DENSE_RETRIEVAL.md` holds the gates and the empty tables), and a default would
  make every search pay a file read and, without a running `vkb serve`, a model load. Promotion is a
  later decision with its own evidence, and it is in `IMPROVEMENTS.md`.

- **One embedding model per language — rejected 2026-09-09, on four counts and a precedent.**
  Routing Dutch text to a Dutch-only model and English to an English one is the obvious design for a
  Dutch-majority corpus with English documents, and it loses on every axis that matters here. (1)
  The specialist is worse at Dutch **before a single routing error**: on MTEB-NL's retrieval task
  (arXiv 2509.12340) the Dutch-specialised `e5-large-trm-nl` scores 58.2 against
  `multilingual-e5-large-instruct`'s 61.4 and `bge-m3`'s 60.0. (2) The modal query of an
  English-speaking reader over a Dutch corpus is **cross-lingual** — English question, Dutch slide —
  which two spaces cannot answer without a translation step and a shared space answers natively
  (Goworek et al. 2025, arXiv 2511.19324). (3) A two-word query of loanwords has **no detectable
  language to route on**, and that is not speculation: the per-language BM25 split withdrawn in this
  same file was withdrawn partly on the finding that the words people search a mixed corpus for *are*
  the shared loanwords. (4) Two spaces would need the **allocation merge** that same entry withdrew —
  two populations cannot be sorted together, and the merge put the majority language at ranks 1, 3, 5
  and the minority at 2, 4, 6 on every cross-language query. What the specialist's strength buys is
  bought far more cheaply by a **query-side instruction naming both languages**, which is what the
  instruct models' `queryPrefix` carries in `lib/content/Embedding.ts`'s model table. The rejection
  is not left as an argument: phase 2 measures every model per language cell, and a Dutch-only arm on
  the Dutch→Dutch cell exists specifically to falsify point (1) on this corpus rather than on a
  benchmark.

- **An idle-timeout embedding daemon — rejected 2026-09-09 in favour of `vkb serve`, an explicit
  process.** Loading a 639 MB GGUF costs one to three seconds and embedding a query against a loaded
  model costs tens of milliseconds, so the model wants to be held open across a session of searches.
  The tempting shape is a daemon a search starts on demand and that shuts itself down after N idle
  minutes, and it breaks the rule the whole retrieval design rests on: **a search never writes**. A
  daemon a query spawns is a query that starts a long-lived process nobody asked for, writes a record
  about it, and leaves something running after the terminal it was typed in has closed. An idle timer
  also has no good value: short enough not to hold half a gigabyte all afternoon is short enough to
  have expired before the next search. So the long-lived process is a **command**, in the mould of
  `vkb label`, this repo's one precedent: it lives until Ctrl-C, it is visibly running, and it is
  worth starting for two other reasons anyway — the served pages and one search endpoint. What every
  *reader* does instead is bounded and stateless: look for a record, verify it against a live
  `/health` **and** a `/props` naming the same GGUF, and otherwise spawn a one-shot server that dies
  in a `finally`. A reader never writes a record, and never deletes a stale one either — deleting one
  races the process that wrote it, and the cost of leaving it is one `/health` on the next run.

- **Embedding the rendered page, and VLM captioning of figures — considered and not built,
  2026-09-09.** A chart-only slide has no text layer, so a text embedding of it is an embedding of
  nothing, and two answers suggest themselves: embed the `page-N.png` this tool already renders with
  a multimodal model, or run a vision model over it and embed the caption. Both are refused on an
  invariant rather than on a measurement, which is why this entry states the rule: **vkb never
  authors an interpretation.** A generated caption is a reading of a picture, indistinguishable in
  the index from a reading a person wrote and stood behind, and it would be searchable, quotable and
  citable within one sync of being generated. The corpus's answer to image-borne content is a
  reader's prose — an authored image reading through `vkb extract fill`, permitted only by an exact
  `data` label on the image's own path and marked as an authored reading everywhere it is served —
  and, for a figure inside a document, the card's own words about it. Those *are* chunks, so the
  dense store digests, embeds and fuses them with no code that knows they are about pictures, which
  is where a query about a diagram lands on the slide that holds it. The cheaper reasons are real and
  secondary: a page-image model is a different and much larger GGUF, a caption pass is one forward
  pass per page over some 1 800 PDF pages, and neither has a way to say "I could not read this" that
  survives into a ranking.
- **Seven guards were found proving less than they claimed — recorded 2026-08-28 in the findings
  record of the `lib/` + `cli/` reorganisation, moved here on 2026-09-09 when that record was
  deleted.** Not a bug in any one place: it is the most reliable defect class the refactor produced,
  and the reason the root `CLAUDE.md` now states the rule that a guard does not count until someone
  has introduced the specific violation it claims to catch and watched it fail, per form. The
  paths below are as-of-then, like every path in this file.

  | # | guard | what it actually proved |
  | --- | --- | --- |
  | 1 | help-text drift test | matched `vkb.ts`'s own docblock, not the help — hid a missing `card fill` |
  | 2 | `GLOSSARY_SUBCOMMANDS` | a constant nothing read; drifted freely from the dispatch |
  | 3 | `dispatchedCommandNames()` | scraped a `switch` block that had moved |
  | 4 | `ToolRoot.spec.ts` depth entry | `findToolRootFrom` never stats its start directory — passed if it did not exist |
  | 5 | `Paths.spec.ts` Windows rows | four of six passed incidentally; the *comment* claimed they proved the rule |
  | 6 | `CardGraphStratification` v1 | four reachable evasions (non-recursive walk, bare import, double quotes, `require`) |
  | 7 | `CardGraphStratification` v2 | AST-based, but silently returned `[]` for a computed specifier |

  Two things were consistent across all seven. Every one was written by someone who had just
  convinced themselves the underlying fix was right, and a guard authored in that state tests the
  spelling its author was thinking about. And each was caught only by an adversarial reader whose
  job was to falsify it — never by the suite, never by review in passing, and in four cases the
  guard had already been reviewed once and believed. Where a limit remains, it is written in the
  file: this repository prefers a documented limit to a silent one.

- **Multiplying the BM25 score by a source's reliability rating (compiled into `chunk.weight`), and
  scaling the dense similarity by it — rejected 2026-09-09 on arithmetic.** It is the obvious design
  and it had one real attraction: `lib/dashboard/web/Explorer.js` would have needed no change at all,
  because the rating would have been inside a number the page already reads. What it buys instead is
  a rule whose meaning changes with the query and with the ranker. Simulated with this repository's
  own BM25 (k1 1.5, b 0.75, 7 200 chunks), the top 20 of a query spans a score ratio of **0.57 to
  0.91**, so a 0.5 multiplier moves a rank-1 hit **to rank 25 on a two-rare-term query and to rank
  685 on a two-common-term query**: the displacement is a property of the query, not of the rating,
  and no sentence anywhere could then have told a reader what a rating would do. On the dense side it
  is worse than uneven — top neighbours' cosines sit in a band of about **0.2 across 200 positions**,
  so a 0.5 multiplier on a 0.75 similarity lands below every unrated candidate: a deletion from the
  list rather than a demotion, and the same document weighted three times harder through one ranker
  than through the other. This is the `ChunkLanguage` finding arriving on a third axis — a score
  states one query's terms against one population, so it is not a scale anything may be multiplied
  into. What shipped instead multiplies a *rank contribution*, `m / (k + rank)`, which is the same
  displacement on every query and on every ranker.
- **A linear rank rule, or a zero that drops the hit — rejected 2026-09-09.** A document somebody
  kept as DATA must stay findable: "0 stars means never returned" is a second spelling of IGNORED
  with weaker guarantees, reached by a different screen and with no sweep behind it. Hence the floor
  — the least reliable document a person chose to keep still counts half.
- **A per-corpus reliability floor or curve in `.vkb/config.json` — rejected 2026-09-09.** A tunable
  is exactly what the score-fusion decision refused: a calibration this tool has nowhere to check,
  which every corpus would then carry a different and unmeasured value of. One documented constant
  (`RELIABILITY_FLOOR`, 0.5) and one sentence saying what it is for.
- **A separate `.vkb/reliability.json` and a `vkb reliability` command — rejected 2026-09-09.** Two
  files, two commits, two fingerprints and two rename migrations, for one person's decisions about
  one tree. The screen where somebody already looks at every document once is the screen — as two
  *modes* of it rather than as a second control per row, because a row carrying a tri-state control
  and five stars at once was judged too crowded to read, and because the label keys and the star keys
  would then both be live on one row where every edit is silent.
- **The minimum reliability over a bundled card's sources — rejected 2026-09-09.** It sounds like the
  conservative choice and it produces three answers for one card: the card's own chunk, its image
  chunks and `vkb doc` on its primary source would each state a different rating, and a card naming
  no allowed source has no minimum at all. **One rating per `doc`** instead — a card chunk carries
  the rating of the document it is indexed under, so a hit, its card and `vkb doc` cannot disagree.
- **Pruning a rating an ancestor implies — rejected 2026-09-09**, for the reason pruning a *label* an
  ancestor implies was rejected, which applies verbatim: the folder may be re-rated tomorrow, and an
  entry is redundant only under the assumption that its ancestor never changes. Worth recording
  because [`docs/labels.md`](./labels.md) claimed labels *were* pruned on save while `saveSourceLabels` had never
  done it; the sentence was corrected on 2026-09-11.
- **A reliability arm in the retrieval evaluation harness — rejected 2026-09-09.** There is nothing
  to measure: the question set judges *relevance*, and a rating changes what the right ranking is
  rather than how well an arm finds it. The harness therefore passes no `weightOf` and gained no arm.
- **A tool-derived rating — from layout risk, from extraction confidence, or from the quality
  estimate — rejected 2026-09-09.** It is the first design invariant: the tool never authors an
  interpretation. A reliability rating is a person's trust in a source and a quality estimate is a
  reading agent's opinion; a number vkb computed itself would be neither, while being
  indistinguishable from both in every surface that prints one.
- **The generated pages, and `vkb dashboard`, `vkb serve` and `vkb label` with them — removed
  2026-09-11, by decision, for one command, one server and one page.** Three commands opened a
  browser, on three servers with three security postures and two palettes that had drifted apart —
  of the fourteen colour tokens the label screen's stylesheet shared with the dashboard's, three
  light values still agreed. `vkb open` replaced all three ([`docs/design/open-ui.md`](./design/open-ui.md)). **Keeping the
  `file://` dashboard beside the served one was weighed and declined**: two behaviours of one page,
  one of which nobody testing it sees — the cost `lib/dashboard/CLAUDE.md` had already named when the
  page gave up its CDN libraries, and the same cost a hand-written mirror carries. The mailed page's
  one real use, a reader without vkb, is `vkb copilot map`'s job, which exports facts rather than a
  search engine. What went with it: `lib/ui/Dashboard.ts`, `lib/ui/GlossaryPage.ts`,
  `lib/ui/DashboardAssets.ts`, `lib/ui/server/DashboardServer.ts`, the inlined assets
  (`Explorer.js`, `Explorer.css`, `Theme.js`) and `lib/corpus/label/web/`; the rebuild's page stage
  and `runSync`'s step 7; and one backlog entry, a missing sync test for the branch that regenerated
  an existing dashboard, whose subject no longer exists. `vkb update` step 9 deletes the two pages
  from a working directory's root, and `stripJavaScriptLiteralsAndComments` — kept alive only as
  `lib/Config.spec.ts`'s reader — moved to `lib/tooling/dev/JavaScriptLiteralStripper.ts`.
- **The browser mirror of `search()` in `Explorer.js` — withdrawn 2026-09-11.** It existed for one
  reason: a page opened over `file://` cannot ask a server. It held hand copies of BM25, of the
  tokenizer (the kind of copy that had drifted once before, and that the graph-era bundle had been
  built to end), of the query expansion and of the one-list reliability reorder, and each was safe
  only while `lib/ui/Dashboard.search.spec.ts` sliced the region between two literal markers out of
  the shipped file and executed it against `search()` hit for hit. That pin was load-bearing rather
  than supporting — move scoring out of the region and the copy was unguarded with nothing failing —
  and every change to ranking had to be made in two languages in one commit. With the page asking
  `GET /api/search`, all four copies were second implementations with no reason left to exist. The
  one that survives is of a different kind: the star spelling of a rating
  (`lib/ui/web/ReliabilityStars.ts`), which can move no hit and is executed against
  `describeReliability` by `lib/ui/ReliabilityStars.spec.ts`. A browser-side ranking brought back
  would have to bring its executing pin back with it.
- **Hybrid as the default ranking — one of its two legs withdrawn 2026-09-11; it stays a flag.**
  The 2026-09-09 entry above rests on two reasons: the browser page could not mirror dense retrieval,
  and the quality difference is unmeasured. The first went with the page. `vkb open`'s Search tab
  asks the server, which runs `hybridSearch` and fuses whenever it holds a model — so where a model
  is loaded the page's ranking is already the fused one, and a promotion would bring the CLI into
  line with the page rather than open a gap between them. The second reason stands, unchanged, and
  the promotion is still gated on it ([`docs/backlog.md`](./backlog.md), [`docs/design/dense-retrieval.md`](./design/dense-retrieval.md) §5); so
  does the cost that a default would make every search pay a store read and, with no `vkb open`
  running, a model load.
- **Serving the page as a Bun HTML import — rejected 2026-09-11 by measurement; `Bun.build` in
  process instead.** The design had `lib/ui/server/OpenServer.ts` import `lib/ui/web/OpenPage.html`
  and hand `Bun.serve` the `HTMLBundle`. On Bun 1.3.14 that route wrote its chunk URLs relative to
  the process's working directory — `vkb open` runs from a corpus, and from any directory but the
  page's own the chunks answered 404 — carried none of the server's security headers, and answered
  `POST /` with the page. `Bun.build` over the same entry, on the first request and held for the
  server's life, writes every chunk URL from `/` and serves them under the headers, split so each
  lazily loaded tab is a chunk of its own. Measured from two working directories, the same bytes came
  out — under different names, it was found on 2026-09-15, because Bun's chunk hash also covers the
  directory the build ran in, so the server has renamed every file after its content since. `development: false` is passed to `Bun.serve` regardless, because its default follows
  `NODE_ENV` and would hand a user a hot-reloading development server.
- **Re-exporting the label payload types out of the label routes — replaced 2026-09-11 by a
  dependency-free `lib/corpus/label/LabelPayloads.ts`.** The design had `lib/ui/Contracts.ts` import
  the label feature's wire types from the routes module and re-export them for the page. The page's
  TypeScript project has no Bun and no Node types, and a type-only import still compiles the imported
  module's whole import graph, so a payload type sitting in a module that opens files and hashes with
  `Bun` would have dragged `node:fs` and Bun's types into a project that must not know they exist.
  The shapes moved into a module that imports nothing, the unions `lib/corpus/SourceLabels.ts` and
  `lib/content/extraction/ImageReading.ts` own are declared there as `Wire…` twins, and
  `lib/ui/Contracts.spec.ts` holds each twin to its original by key set **and** by assignability in
  both directions — both, because assignability alone cannot see an optional field renamed.
- **Streaming operation progress over SSE — rejected 2026-09-11.** The label commit's reason, widened
  to every operation: each refusal is a status line, and a status line cannot follow a progress
  event already sent. The page polls `GET /api/operation` every 500 ms while an operation runs and
  every 3 s otherwise, whoever started it, and an operation route holds its request up to 250 ms
  (`OPERATION_START_GRACE_MILLISECONDS`) so a refusal made at the operation's door is still the
  route's own status.
- **A print-sink parameter through `runSync` — rejected 2026-09-11.** Some eighty step headers and
  per-document lines print through `console.log`, and threading a sink through all of them is the
  split of `runSync` that `CLAUDE.md` schedules for a commit of its own, under another name. The
  operation registry patches `console.log` and `console.error` for the one run it holds instead —
  the only global vkb patches, and safe because operations are serialised corpus-wide. Its known
  limit, what a spawned Python script writes to an inherited stderr, is in [`docs/backlog.md`](./backlog.md).
- **A framework-free page — plain modules with a template helper — declined 2026-09-11.** Offered as
  the alternative to React and declined: the page has ten tabs and a tree editor, and the label
  screen's roughly 1 500 lines of hand-written DOM were the measurement.
- **One error class shared by the label routes and the operations — rejected 2026-09-11.** The label
  routes keep their private `HttpError` and answer with a `Response`; the operations throw
  `OperationRefusal`. Two conventions are worse than one, but promoting an error class into
  `lib/utils/` for two callers is exactly the util the promotion bar in [`lib/utils/CLAUDE.md`](../lib/utils/CLAUDE.md) rejects.
- **Putting an org chart in `docs_dir` — rejected 2026-09-11.** `py/sync.py` scans `docs_dir` into
  the manifest, so a dataset there would be a document to five subsystems that must each learn it is
  not: an extraction gap on every sync, a card that never fills, a `vkb new` row, a lint line. The
  copy lives under `<kb_dir>/orgcharts/<mount>/`, written only by the mirror and deleted only by
  `vkb source remove --purge`.
- **Showing source paths in the Sources tab — declined 2026-09-11.** The invariant that no command
  prints a source path holds on every surface. The tab lists mounts, kinds and reachability; adding
  takes a path in a form, and removing is by mount. As built it holds harder than it was designed to:
  a mirror or filesystem error that happens to quote a configured path is redacted out of the
  operation log and out of every refusal (`cli/open/SourcePathRedaction.ts`).
- **An in-browser document view — declined 2026-09-11.** The OS application is the reader: Open in
  application spawns it on the working-copy file, never on the source, and no file-manager reveal.
- **Embedding the org tool's own explorer — rejected 2026-09-11.** It would couple two servers and
  two sessions; the person lookup is enough for the page, and an agent uses the tool's CLI.
- **Drawing every org tool answer generically — built 2026-09-11, replaced 2026-09-15 by person
  cards.** The Sources tab drew the person lookup's JSON as labelled fields and lists, knowing only
  the not-found shape, because the tool had not shipped `query` and the request document was the one
  agreement there was. On the page it read as a raw key/value dump. Once the tool delivered and its
  own QUERY.md documented the `person` answer, the tab drew that shape as one card per person
  (`lib/ui/web/SourcesTab.tsx`); the generic view stayed as the fallback for any other shape or
  `schemaVersion`, and the server still passes the answer through untouched.
- **`schemaVersion` on `vkb lint --json` and `vkb search --json` because a route now returns them —
  rejected 2026-09-11.** Versioning a published contract is a change of its own. The routes return
  the documents unchanged, and the commands' printers are typed against the declarations in
  `lib/ui/Contracts.ts` (`satisfies`), which is what keeps route and command one shape without one.

- **Card verification — withdrawn 2026-09-11. Cards are search signals.** What went: `vkb card
  verify`, the card's `verified` record, the digest it stood on (`extractionDigestOf`), the lint rules
  `verification-unsound`, `verification-stale` and `verification-extraction-replaced`, the verify batch
  stage with its agent and its command, and the verified count in `vkb status`. The owner decided what
  a card is *for*, and verification protected neither use. A card earns its place as **search
  optimisation** — measured on the live corpus that day (411 documents, 98 filled cards), a median
  **66%** of a filled card's distinct terms are absent from its own extraction, so the card is where
  those words meet the document — and as **the dashboard's content** for people (the page the
  cards are shown on became `vkb open`'s Corpus tab the same day). Neither needs the
  prose to be verified; what verification protected was an agent quoting a card, and the answer to
  that is that no agent quotes one (the next entry). The cost it bought nothing with: **~22M output
  tokens per full pass on a 499-card corpus**, at the ~45k per verify agent the batch workflow
  measured, and the recorded state of 2026-08-27 only made the pass incremental — every new or revised
  card still paid it. The evidence rule is untouched: every claim is taken from `_extracted/` and, for
  a layout-dependent claim, the rendered page. The five 2026-08-27 entries above on how the record
  should behave stand as the record of that design; do not re-propose a recorded verification without
  first answering why an agent would be reading a card.

- **Agents reading a card directly — rejected 2026-09-11; a card reaches an agent only through
  `vkb search`.** No number decided this one, and it is recorded as a decision rather than dressed as
  a measurement: **card prose can mislead an agent** — it is one reader's paraphrase, fluent whether
  or not it is right — and once nothing verified it, nothing stood between a card sentence and a
  deliverable. So a card ranks its document in search and is never shown: a card-chunk hit has an
  empty snippet and prints `(matched on its summary)`, no hit carries a card path, `vkb doc` shows a
  card only behind `--card`, and `vkb init`/`vkb update` write Claude Code deny rules on the summaries
  directory. The rules' limit is written down rather than hidden: a `grep -r` or any subprocess still
  reads a card, which is also what keeps `vkb card packet`/`fill` working for the writers.

- **`--include-prose` on the Copilot packs — removed 2026-09-11.** Its only gate was "never from an
  unverified card" (a stub, or one adopted by `vkb card move`), and with verification withdrawn that
  gate named nothing. An external assistant is an agent too, so the same reasoning as the entry above
  applies to it with less recourse — it cannot open the extraction to check. The catalog lost
  `summary`, `keyPoints`, `sections`, `images`, `proseWithheld` and `proseIncluded`, and `title` became
  the filename stem, because a card's title is prose as well. The flag exits 1 rather than being
  ignored, so a script that passed it learns the boundary moved.

- **Writing each card in the language opposite to its document — rejected 2026-09-11, by the owner.**
  The corpora are roughly half Dutch and half English, and the proposal was to make a Dutch document
  findable by an English query by carding it in English. Rejected in favour of recall on the **query
  side**: cards are written in the corpus `content_language`, which is also the default language of a
  deliverable, and agents ask in both languages at once (`vkb search --nl … --en …`, and a version per
  language on `vkb coverage`). Fusion alone would have undone it: with k = 60 a document both phrasings
  place twelfth scores 2/72 and the best document only one language reaches 1/61, so anything both
  phrasings reach within their first sixty (2/110) outranks it — the documents only one language finds
  are cut exactly where cross-language recall was the point. Hence each language keeps its top
  `DOCUMENTS_RESERVED_PER_LANGUAGE` (3) through the cut. That 3 is **untuned**, and the measurement that
  settles it is in [`docs/backlog.md`](./backlog.md).

- **Dropping `keyPoints` — or cards altogether — now that extraction and dense retrieval are good
  enough, rejected 2026-09-11.** The question was asked straight: what does a card still bring? The
  answer was computed rather than argued: a median **66%** of a filled card's distinct terms are not in
  its own extraction (98 filled cards, 2026-09-11). Those terms are the reader's vocabulary for the
  document — the words a deliverable would search for — and removing the card removes the only place
  they are attached to it. So the field stayed and its guidance sharpened: every important topic, each
  with its anchor, in the words a deliverable would search for.

- **`changelog`, `people` and `decisions` — retired 2026-09-11, with the Markdown-era `preamble`,
  `extraSections`, `sectionOrder` and `trailer` and the `verified` record.** **0 of 98** filled cards
  on the live corpus carried a changelog, and none of the three was read by anything but the card's
  own rendering; the people and decisions that matter are said in `keyPoints`, where search finds them.
  `missing-changelog` went with the changelog — `card-stale` and `--restamp` already gate a revised
  document. The eight names are retired by an **explicit** list, `RETIRED_CARD_FIELDS`, and not by
  "strip every key the schema does not declare": a later build may add a field under
  validated-only-when-present, and an earlier build stripping keys it did not know would delete that
  field on its next save.

- **Deciding from the layout-risk ranking whether a document's pages need reading at all — rejected
  2026-09-11.** Proposed as a saving once the verify pass was gone: read the rendered pages only of
  documents whose sidecar ranks something above `none`. **`none` is not a clearance**: vector-drawn
  content carries no picture flag at any priority, the measured and unclosed gap the extraction page
  records — over the corpus's 1 812 PDF pages, the one page that most needed a reader ranked below
  twenty others on every variant of a path count. A rule keyed on the ranking would skip precisely the
  documents whose charts the flags cannot see. The guidance stands as it was: every `high`, `medium`
  when a claim points at it, `low` only when a claim rests on it, and a chart the text does not carry
  is looked at whatever the ranking says.

- **The deny rule on `dashboard.html` — withdrawn 2026-09-11, when cards as search signals met
  `vkb open`.** The card-access deny rules were written with four targets, the generated dashboard
  among them, because it embedded every card rendered in full. The same day `vkb open` removed the
  generated pages: nothing writes `dashboard.html` any more, `vkb update` step 9 deletes a leftover
  copy in the same run whose step 4e installs the rules, and `vkb init` never made one. A rule for a
  file that cannot exist guards nothing and reads, in a settings file, as though the file did, so
  `lib/tooling/CardReadDenyRules.ts` now writes rules for the card directory, `INDEX.md` and the
  search index alone. A working directory that already carries the pair keeps it — the merge only
  ever adds, and a rule matching nothing is harmless — and `lib/tooling/CardReadDenyRules.spec.ts`
  pins both halves. The card prose `vkb open` shows a person travels over its session-gated
  `GET /api/corpus`, which no file rule was ever going to reach.

- **`vkb open` printing its page's address wherever its output went — withdrawn 2026-09-11, when
  agent-only card access met `vkb open --no-open`.** An agent starts `vkb open --no-open` for one
  thing, the embedding model it holds, and works under the rule that card prose reaches it only
  through `vkb search`, with deny rules on every file that holds some. The command printed its
  bootstrap address to stdout all the same, and that address is a credential: it buys the session
  every `/api/` route accepts, `GET /api/corpus` among them, which answers with every card rendered
  whole. So the one command the skill tells an agent to start handed it a way past the rule the deny
  rules exist for — the entry above records why no file rule was ever going to reach that route. The
  address is now printed **only when stdout is a terminal**; without one the command says that it is
  serving and on which port, and a browser it opens is handed the address directly. Two alternatives
  were rejected on the way: a flag that suppresses the address, because the leak would stay the
  default and depend on an agent remembering the flag; and an environment variable that restores it
  for tests, because anything an agent can set is no boundary — `cli/open/OpenCommand.spec.ts` gets
  its session the way a browser does, from the address handed to a recording opener. What this does
  not close is said rather than implied: a process that runs `vkb open` inside a pseudo-terminal, or
  reads the opener's command line while a browser is being opened, can still recover an address. The
  rule holds on the ordinary path an agent takes, not against one working to defeat it.

- **`vkb open --no-open`, the browserless form agents started for the model — replaced 2026-09-12
  by `vkb embed serve` and `vkb open --no-browser`.** The flag's name described a suppression rather
  than a purpose: "open, but do not open" said nothing about what the process was for, and what it
  was for, whenever an agent started it, was the embedding model alone. Agents need the model and
  never the page, and starting `vkb open` for it handed every such agent a loopback HTTP server and a
  session token that buys `GET /api/corpus`, every card's text included — kept from the agent only by
  the terminal check the entry above records, which that entry itself says holds on the ordinary path
  and not against a process working to defeat it. Moving agents onto `vkb embed serve`, which loads
  the model, publishes the record and serves no web server, no page and no token, removes the HTTP
  surface and the session token from them entirely rather than hiding them behind the terminal check.
  A person who wants the page without a browser — over SSH, say — has `--no-browser`, a name that
  says what is left out and for whom; `--no-open` is refused as an unknown option rather than kept as
  an alias, so no script goes on starting a page for want of a model. Two holders made two writers of
  the per-model record, and the same change made the slot race-safe, because it had not been: two
  starts both loaded the model, the last write won, and the first to exit deleted the survivor's
  record. There is now one server per model per machine, shared across corpora, claimed by exclusive
  create before the load and released only by its owner (`claimServerSlot` in
  `lib/content/Embedding.ts`).

- **Filing a second meaning of a known term as a conflict for a person to settle — built 2026-08-13,
  withdrawn 2026-09-16.** `vkb glossary add` used to answer a term the glossary already defined
  differently by writing the new row into a conflicts section of its own, with a "conflicts with"
  note naming the reading it disagreed with, and exiting **2** — "a person is needed". The premise was
  that a wrong reconciliation looks exactly like a right one, so no agent should pick a winner. That
  premise still holds; what failed was the assumption that a different *string* is a disagreement.
  Sameness of meaning is judged only by exact match after light normalisation, and acronyms
  legitimately have several meanings, so the conflict row caught two unlike things under one
  outcome. **The measurement**: one batch run over the live corpus filed **~155 conflict
  rows**. Most were paraphrases of a meaning already recorded, and a few were genuinely
  different senses — one acronym carried three unrelated meanings. A person had ~155
  rows to close, most of which were not disagreements at all, and the batch result's
  `glossary.conflictsNeedingAReader` listed them as work. **What replaced it**: the agent that read
  the passage — the only party that can tell a paraphrase from a new sense — states the judgement.
  Without `--new-sense` a term with a different meaning is `undecided-sense`, **nothing is written**,
  and exit 2 now means "decide": drop a paraphrase and reuse the glossary's wording, or re-run a
  genuinely different sense with `--new-sense`, which appends it to the main table like any other row
  (`another-meaning-added`), with no note. `vkb acronym` already printed every row of a term and
  "(N meanings — context decides.)", so a reader needed nothing new. The batch result's
  `glossary.termsGivenAnotherMeaning` is informational, not a to-do. Still additive, and the tool
  still authors no meaning: the flag is the caller's claim. What went with it: the writer-only pack
  vocabulary `glossarySections.conflicts` and `conflictsWithLabel`. What stayed, deliberately: every
  reader's tolerance of a conflicts section — a legacy or hand-made one still parses, still counts as
  a claimed meaning, never receives an `--uncertain` row, and still marks its rows disputed in
  `vkb open`'s Glossary tab. Existing conflict rows are **not migrated**, on the owner's standing
  rule to design forward; a person may move them by hand. Do not re-propose the conflict row, or a
  tool-side paraphrase detector in its place, without an answer to how a string comparison would tell
  `Totale eigendomskosten` beside `Total Cost of Ownership` (one meaning) from `Product Owner`
  beside `Purchase Order` (two).

**Pictures, the per-document folder and the joined text — the alternatives decided against
2026-09-11.** The design of record is [`docs/design/picture-descriptions.md`](./design/picture-descriptions.md), accepted and built that
day; these moved here when it landed, so the next reader does not rebuild the argument. The
measurements are its §10's, taken on the reference corpus — 411 v12 sidecars, 281 source PDFs of
2 276 pages, PyMuPDF 1.28.2.

- **Descriptions keyed on the document and its anchor (page-keyed) — rejected.** It covers vector
  content for free and dies with the document, but it describes *context* rather than the picture, is
  re-done for every reuse, and has no identity a `card fill`-style refusal could check. Per key
  against per placement, on that corpus: 4 520 reads rather than 13 285.
- **The bytes alone as the key — rejected.** The bytes are not what the page shows where a placement
  is cropped or has something drawn over it, so copy-at-fill would copy one placement's reading onto
  another's content. The key covers what the describer saw; `bytesSha256` stays beside it for
  recurrence.
- **A corpus-wide content-addressed store as the source of truth (`_pictures/<key>.json`, one copy) —
  rejected.** Cleanest deduplication and no fan-out on write; rejected because deletion then needs an
  orphan sweep with a lookup, which is exactly what the folder layout exists to remove, and because a
  confidential document's description could outlive it.
- **The corpus-wide furniture rule as an input to the join — rejected.** It would have made
  `full.txt` a function of a pipeline artifact, put a `content → pipeline` import into the tree
  against R1, and let a third document's arrival change a file whose own header could not see the
  change.
- **Annotated full-page renders instead of crops — rejected.** They keep the caption and need no
  matching step, but once the store became one file per key a picture wants looking at once rather
  than once per placement.
- **The picture's stored bytes as the describer's input — rejected, kept only as the fallback.** They
  lose Word's crops and every overlaid label, cannot show vector content, and cannot open EMF/WMF.
- **A 2 400 px crop cap — rejected on the number.** ≈5 760 tokens, two page reads per crop, and
  pixels above ≈1 568 on the long edge are discarded by the API before tokenising. The cap is 1 560
  and the floor 1 200.
- **Describing every picture that has a record — rejected.** ≈4 520 keys, ≈19M tokens per pass, 85 %
  of it PDF-side and half of that one-off icons under 6 % of a page. `picture_coverage_floor` at 0.06
  with the `high`-layout-risk exemption keeps the pages that need a reader and drops the icons:
  ≈3 100 keys, ≈13M.
- **A coverage floor alone for PDF drawing clusters — rejected; merge first, then floor.** At
  PyMuPDF's default tolerance the corpus has 5 714 clusters, 51 % of them under 0.5 % of the page, and
  a 6 % floor keeps exactly one of the twenty tiles the motivating page's chart fragments into while a
  15 % floor loses the page entirely. Merging at 18 pt and flooring at 0.5 % afterwards makes that
  page one region at 48.8 %, and the control — 347 dense-text pages carrying drawn lines, which must
  not merge into one region — moves from 115 to 126. **No minimum path count is used**: the floor
  after the merge does that job, and a count would have had to be justified separately.
- **Exact pixel dimensions for `.docx` crops, with repeated XObjects set aside — rejected, and it was
  the design's own first proposal until gate 3 measured it.** It is wrong on both halves: LibreOffice
  resamples every picture to its *placed* resolution rather than preserving pixel dimensions (4 of
  1 162 placements matched), and the set-aside removes a picture legitimately repeated across pages —
  one avatar per utterance of a meeting transcript — which costs the placed-box rule 1 141 of its
  1 159. The rule is the **placed box**: `wp:extent` in EMU against the PDF's bbox in points, within
  0.5 pt, greedy in document order over page order — 1 159 of 1 162, identical at 0.5 pt and 2 pt.
- **Order-plus-aspect matching for `.docx` crops — rejected.** It fails wherever a header carries a
  logo, which is most corporate templates.
- **Assigning an unmatched `.docx` record by position anyway — rejected.** A crop of the wrong
  picture is a described picture that is not the picture; the uncropped bytes are a worse input
  rather than a wrong one.
- **Hashing vector content from the LibreOffice render — rejected.** It churns on every LibreOffice
  upgrade. Office vector identity comes from the source XML.
- **Hashing PDF paths in page coordinates — rejected.** The same chart at another position would get
  another key; the paths are translated to the cluster's origin first, and every `a:off` is removed
  from Office group XML for the same reason.
- **Exposing only the `text.txt` digest for a card's verification record — rejected, and then moot.**
  A re-description would have left every card that leaned on the old description verified, so the
  design offered a second digest over the join (`fullTextDigestOf`) beside the text one
  (`extractionDigestOf`) and left the choice to the card work. The card work settled it by removing
  the question: cards are not verified, so neither digest has a reader and both went with the record.
  What the entry is still worth recording is the reasoning — a digest of the mechanical text cannot
  answer whether an **authored** reading spliced into it has moved.
- **Trusting a description on the describer's word — rejected.** Every other authored claim in vkb
  gets a second opinion, and the verify pass costs one crop read per key, once.
- **A series of archived extractions — rejected.** Nothing diffs v1 against v3; the diff summary
  compares against the predecessor and nothing else, so one `previous.v<N>.txt` is the whole need.
- **A bare `[[` … `]]` fence — rejected.** It would mask and strip a document's own wiki links, and a
  Confluence export is made of them. The fence is `[[vkb:` on a line of its own.
- **Switching PDF text extraction to PyMuPDF while it is in the venv anyway — rejected.** It would
  move characters on every PDF page and drop every verification record in the corpus for no gain a
  card can see. PDF *text* stays with `pdftotext`.
- **Indexing `full.txt` only where a join had been written — rejected.** Every path that reaches
  `buildIndex` without a sync — an image reading, a label commit, `vkb search`'s in-place rebuild, a
  corpus mid-update — would have lost the document. The in-memory join costs a string operation.
- **An `image-stale` lint rule — rejected here as it already was in [`docs/cards.md`](./cards.md).**
- **Keeping `declaredAnchorResolves` for a consumer that might turn up — rejected 2026-09-12, and
  the function deleted.** The exact reader of a *declared* anchor in `lib/content/extraction/Anchors.ts`
  — `slide N` / `page N` / `sheet <name>` written in a field rather than in prose, answered with one
  of six failure reasons — was written for the knowledge graph's Anchor column, lost that caller on
  2026-09-08, was picked up by the card's `images` map and lost that one when the map was retired in
  the picture merge. The merge kept it, with two reasons in its docblock: the vocabulary is the
  extraction's rather than any consumer's, and [`docs/design/confluence-support.md`](./design/confluence-support.md) planned to give it
  a `section` branch. Neither survives the repository's own rule: a shared thing is for what a
  **second** feature needs and goes when the count falls to one — the `lib/knowledge/` leaf on
  2026-09-08, `LocalSessionUtil` on 2026-09-11 — and `fullTextDigestOf` went the same day for the
  same count, zero. Twice with no caller is the measurement. The Confluence design is deferred until
  such a source exists, so it plans against a check that does not exist rather than extending one
  that has no reader; what it would need is the prose matching `lib/knowledge/lint/Lint.ts` already
  does for sheets, which is where its section citation lands. `namesAKnownSheet`,
  `anchorUniverseOf`, `createAnchorUniverseCache` and `anchorPositionsOfExtraction` all have
  production readers and stay.

**PyMuPDF's licence, recorded so the question is not re-opened.** PyMuPDF is AGPL-licensed. That
binds a *distributed derivative*; vkb invokes it as a library inside the user's own venv, from a
local CLI that is not distributed as a combined work, so it is the same footing `pdftotext`, poppler
and LibreOffice are already on. It was checked before the dependency was added, and this is the
record of it.
- **Attaching an org chart the org tool has not read — built 2026-09-15, withdrawn 2026-09-17.**
  `vkb source add --kind orgchart` checked that the path was a file, was not named `snapshot.json`
  and was not inside the working copy, and attached it; the tool's reading was left to the first
  lookup, on the posture that a tool which cannot answer is a feature that is off. On 2026-09-17 a
  TypeScript script beside the real graph (`merge-duplicate-people.ts` next to
  `merged-graph-deduplicated.json`, a tab completion apart) was attached under a mount, copied and
  versioned by the next sync (`snapshot.json` version 1, 11 046 bytes), reported by `vkb status` as
  an org chart, and answered every person lookup with `teams-org could not answer (exit 3):
  … is not a dataset this command can read`. Nothing before the lookup had asked what was in the
  file. So the attach now runs the tool's `query describe` over the file where it lies and attaches
  on exit 0 only: measured, 0.26 s to refuse that script and about a second to accept the 34.9 MB
  graph, against a lookup that failed for as long as the chart was attached. **Attaching unchecked
  on a machine without the tool was weighed and declined**: it would have kept the attach working
  where nothing could validate it, which is exactly the state the mistake was made in, and the copy
  it produces is one no lookup on that machine can use until the tool is installed — at which point
  the attach can be made, checked. The one cost is that a chart can no longer be attached on a
  machine that only copies it for another; no such machine exists. **A vkb-side shape check was
  declined too**: `{ nodes, edges }` is the tool's rule (`shared/dataset-file-detection.ts`), a copy
  of it here would drift, and vkb never parses the dataset. The tool's message is not repeated in
  the refusal because it names the folder it read, which is the private source path.
- **Hybrid opt-in — superseded 2026-09-17; the fusion is the default and `--lexical` is the way
  out.** The 2026-09-09 entry above made it a flag for two reasons; the browser one was withdrawn on
  2026-09-11 and the remaining one — the quality difference is unmeasured — was answered on
  2026-09-17. Measured on a live corpus, 420 documents, 33 questions the reviewer wrote and judged
  (facts by grepping the extractions, topics by folder; unjudged documents count as not relevant, so
  every figure is a floor): nDCG@10 0.69 for BM25 alone, 0.72 for the model alone, **0.76** fused
  and **0.81** fused with the question asked in both languages; MRR 0.70 / 0.81 / 0.84 / 0.88;
  Recall@20 0.84 / 0.80 / 0.89 / 0.90. Per question, fusion beat BM25 14 to 8 and the model alone 18
  to 5, and the second phrasing that helped the fused ranking 8 to 4 **hurt** the model on its own
  2 to 8 — so what the second language buys is bought by the fusion and not by the model. **The
  100-question gate was not the basis and is not claimed.**
  [`docs/design/dense-retrieval.md`](./design/dense-retrieval.md) §3.2 calls 30 judged questions the
  veto set and 100 the floor for reading a gate; 33 clears the first and not the second, so what was
  in hand was a veto set that did not veto plus a consistent per-question margin, and the owner
  promoted on that rather than waiting for the protocol. The other half of the old entry — that a
  default makes every search pay a store read and, with no holder running, a model load — was
  weighed and accepted: `densePortFor` answers `disabled` before opening a file, so a corpus that
  never set `embedding_model` pays nothing, and a corpus that did has `vkb embed serve`. The one
  visible change to a published shape is that such a corpus now reports `fallback: "disabled"` where
  it reported `none`; `--lexical` is what answers `none` now. **Making `--hybrid` an error was
  declined**: it is accepted, moves no hit, and keeps one meaning — the reader named the model, so
  the `disabled` fallback prints its notice, which the default keeps quiet about because a corpus
  that never opted in is in no state anybody has to clear. **`--no-hybrid` was declined as the
  spelling** of the opt-out, which the backlog entry had proposed: `--lexical` says what the ranking
  *is* rather than which flag it negates, and a reader comparing the two rankings reads it without
  knowing that fusion was ever a flag. The numbers are in
  [`docs/dense-retrieval.md`](./dense-retrieval.md).
- **The card weight of 2.5 — re-measured 2026-09-17 and left alone.** The same 33 questions were run
  with the card chunk weighted 1, 1.5, 2.5 and 4. From 1.5 to 4 the ranking is flat, so the value is
  not delicately tuned; at 1 it is clearly worse, BM25 winning 16 questions to 6. Removing cards
  from the index altogether cost 0.18 nDCG, which is the measured size of the case for writing them
  at all. So 2.5 stays, and the tuning item that named it leaves the backlog without a change.
