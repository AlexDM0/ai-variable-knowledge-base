# Dense retrieval and coverage checks — the design of record

> **A design somebody is meant to act on, so its paths are kept current.** This document is not a
> decision log: [`reference.md`](../reference.md) sends a reader here for the numbers phase 2 has yet to take, and a stale
> module path sends that reader to a file that does not exist. `lib/DocumentedPaths.spec.ts`
> **scans** `docs/design/` for that reason. Citations name constructs rather than line numbers,
> which is the half of a reference that stays true. What was *rejected* on the way here is in
> [`docs/decisions.md`](../decisions.md), which is frozen and is not scanned; what is agreed and unbuilt is in
> [`docs/backlog.md`](../backlog.md).

Status: **implemented behind `embedding_model`; fused by default since 2026-09-17, phase 2 still
pending** (design agreed 2026-09-09,
code landed the same day). The store, the fusion, `vkb coverage`, `vkb embed`, `vkb serve`
— since 2026-09-12 `vkb embed serve`, with `vkb open` holding the model beside its page — and the evaluation
harness all ship. Most of what does **not** ship is still a number: the model has not been
chosen by measurement, the fusion constant is the shipped `RECIPROCAL_RANK_CONSTANT`, the
quantisation has not been checked against float32; the three timings in §3.6 are taken. **One
question was answered outside this protocol**: on 2026-09-17 the owner promoted the fusion from
`--hybrid` to the default on a 33-question reading (nDCG@10 0.69 lexical, 0.76 fused, 0.81 fused in
both languages — the table is in [`docs/dense-retrieval.md`](../dense-retrieval.md), the decision in
[`docs/decisions.md`](../decisions.md)). 33 is above §3.2's veto set of 30 and below its floor of 100
for reading a gate, so **no gate in §5 was met and none may be claimed as met**; its tables stay
empty, and these numbers are not in them. Until
phase 2 fills them, `embedding_model` defaults to `none` — a corpus that never set one pays nothing
for the new default — and every other claim in [`reference.md`](../reference.md) about dense retrieval is a claim about *mechanism*
rather than about *quality*. `--lexical` is the way back to BM25 alone.

Read this before proposing a change to the store, the fusion or the model set: §6 records what was
considered and left unmeasured, and each of those has an appealing shape that will be proposed again.

---

## 1. What this exists to fix

An agent writing a deliverable from a vkb corpus reaches its evidence through `vkb search`: BM25 over
roughly 7 200 chunks of a Dutch-majority corpus with English documents and English-speaking readers,
widened at query time by the corpus glossary in both directions, a stripped inflectional suffix and a
split compound (`lib/knowledge/search/util/QueryExpansionUtil.ts`), and able to fuse several
phrasings by rank (`--also`). Two things stood between that and "finds every relevant passage and
forgets nothing important". Extraction gaps are a separate line of work and are out of scope here.

1. **Lexical misses no expansion reaches.** Expansion widens a word to its glossary spelling, its
   stem or its compound halves. It cannot widen *klantreis* to *customer journey*, and it has
   nothing to offer a question about "who signs off on spend" against a slide that says *mandaat*
   and *goedkeuring*.
2. **No check for omission.** The deliverable workflow in [`skill/SKILL.md`](../../skill/SKILL.md) ends with citation
   discipline; nothing asked, before delivery, which in-scope documents the draft never came near.

The evidence for dense embeddings on Dutch retrieval is positive and **modest**, which is why this
design measures before it commits: BM25 fused with Qwen3-Embedding-0.6B by equal-weight reciprocal
rank fusion was the robust choice in every fold of arXiv 2608.02112 (+0.004 to +0.061 MRR); MTEB-NL
(arXiv 2509.12340) puts `multilingual-e5-large-instruct` (61.4), `bge-m3` (60.0) and
Qwen3-Embedding-0.6B (57.1) within four points of each other on Dutch retrieval; BEIR-NL
(arXiv 2412.08329) shows BM25 plus a multilingual reranker reaching dense-model parity. A margin
that small is exactly the size at which a similarity number must never be allowed to pose as a score.

---

## 2. The design as landed

Concise on purpose: each module's own header carries the reasoning, and the folder `CLAUDE.md` files
carry the rules that only matter when editing there.

### 2.1 The embedding client — `lib/content/Embedding.ts`

Beside `lib/content/Render.ts`, because it is the same kind of module: an external tool this machine
may or may not have, wrapped so its absence is a reported fact about the machine.
`MissingEmbeddingToolError` and `MissingEmbeddingModelError` are subclasses of `EmbeddingError` for
`MissingRenderToolError`'s reason — a batch caller stops after one attempt.

- **`EMBEDDING_MODELS`** is the only place a model is described: id, GGUF file name, a download URL
  pinned to a Hugging Face **revision commit hash**, the LFS SHA-256, pooling, the query and document
  prefixes, the suffix, dimensions, the context asked of the server, and the licence. Three entries
  today — `qwen3-embedding-0.6b` (pooling `last`, no suffix of its own — the pinned GGUF sets
  `add_eos_token`, so the server appends `<|endoftext|>` and a second one from vkb made the pooled
  token the wrong one, measured 2026-09-09 — 1 024 dims, 8 192 context,
  Apache-2.0, with a query instruction naming **both** languages), `multilingual-e5-large-instruct`
  (`mean`, `query:`/`passage:`, 1 024 dims, **512** context, MIT) and `bge-m3` (`cls`, no affixes,
  1 024 dims, 8 192 context, MIT). The context figure is what the server is asked for (`-c`, `-ub`,
  `-b`), not the model's advertised maximum; e5's 512 is a real limit and is the reason chunk lengths
  per anchor type have to be measured before that model can be chosen.
- **Tool discovery** through `findExecutable` (`lib/platform/Platform.ts`) with a per-OS install
  hint; models live in `~/.vkb/models/`, beside the private source config rather than in a working
  directory, because a GGUF is machine state several corpora share.
- **`withEmbeddingServer(model, run)`** picks a free port, spawns `llama-server --embedding
  --pooling <p> --offline --no-webui --host 127.0.0.1 --parallel 4 --kv-unified`, polls `/health` to a 120 s
  deadline (`--kv-unified` because `--parallel` alone divides `-c` into per-slot contexts — 2 048 of
  the 8 192 asked for — and the first real build was refused on every part longer than that), and `SIGKILL`s in a `finally`. `--offline` on every spawn: **runtime never touches the
  network**. Requests are `POST /v1/embeddings` batched by **total characters** (24 000) rather than
  by item count, halved on refusal down to the one text that fails, which is then shortened; a
  text over `contextTokens × 3` characters is truncated
  and the count is reported, because a truncated vector still ranks and nothing downstream can tell.
- **`type Embedder = (texts, affixes?) => Promise<Float32Array[]>`** — every consumer takes one of
  these, so a test injects a counting fake and never needs the binary or a 600 MB file.
- **A server a reader may reuse but never starts.** `vkb embed serve` — or `vkb open`, beside its
  page — claims `~/.vkb/embedding-servers/<model id>.json` by exclusive create before it spawns,
  publishes the record once the model answers, and releases it on exit, only while it still names
  itself as owner: one server per model per machine, shared across corpora, different models side by
  side. Everything else only reads it, verifies it against a live `/health` **and** a `/props` naming
  the same GGUF, and otherwise spawns a one-shot server. A reader never writes a record and never
  deletes a stale one.
  `EPERM` from `kill(pid, 0)` means **alive**, the same counter-intuitive rule the glossary lock
  learned.
- **`vkb embed install` is the only network action in the feature** (`cli/embed/EmbedCommand.ts`):
  pinned URL, SHA-256 verified, written to `<name>.partial` and renamed only after the digest
  matches. `vkb embed status` reads and probes and writes nothing.

### 2.2 The dense store — `index/dense.json`, `index/dense.vec`, `index/dense.scale`

Owned by `lib/knowledge/search/DenseIndexFile.ts`, modelled on
`lib/knowledge/search/ExpansionTableFile.ts` and keeping that module's rules rather than inventing
any: its own files because its trigger is its own, fingerprints that are hashes and never mtimes,
and every way of failing to answer "is it current?" answering **no** without saying which way.

- `dense.vec` is headerless `vectorCount × dims` int8, row-major; `dense.scale` is one float32 per
  row (`max|x| / 127`, the reciprocal of the quantisation factor, so a scan is one multiply per row —
  see `lib/knowledge/search/util/VectorUtil.ts`). Per row rather than global, because a unit
  vector's components have an RMS of ~0.03 and one global scale would land most of them in a handful
  of levels. The manifest is written **last** and deleted **first**; all three go temp-then-rename
  through `lib/platform/AtomicFile.ts`.
- **Current** means: `formatVersion`, `model`, `dims` and `quantisation` agree with the configured
  model; `sourceLabelsFingerprint` equals the BM25 index's; the two binary files are exactly the
  declared byte sizes; and the set of **`(parent key, textSha256)` pairs** equals the index's, in
  both directions. The digest is in the pair because a card edited under the unchanged key
  `doc#card#0` is a different chunk with the same name — the failure `IndexedChunk.textSha256` was
  added to the index format (v19) for.
- **Every row is keyed on `sha256(model \0 dims \0 title line \0 part text)`**, first 128 bits. A
  rename embeds nothing (the basename is not embedded; the title line is the extraction's first
  non-empty non-marker line), a one-slide edit embeds that slide, a deleted document's rows are not
  copied forward — the non-copy *is* the delete — a model switch invalidates everything with no
  migration code, and identical text embeds once into as many rows as cite it.
- **A chunk becomes several parts.** A card splits per bullet point; a slide or page the chunker left
  uncapped splits through `groupParagraphs` (`lib/content/extraction/Text.ts`). The index's chunk is
  the unit a *citation* names; the store's part is the unit a *meaning* fits in. `denseNeighbours`
  collapses parts onto their parent key before ranking and applies its `keep` filter **before** the
  depth cut, so a category filter narrows what a row may contribute rather than shortening the list
  a fusion asked for.
- **The stage is `lib/pipeline/DenseIndex.ts`**, with exactly `ensureExpansionTable`'s three callers:
  `lib/pipeline/Rebuild.ts`, `cli/sync/SyncCommand.ts` and `lib/tooling/Update.ts`. It takes the
  chunks from the `buildIndex` that just ran (`onChunks`), so the two artifacts cannot disagree about
  what a chunk is; finding the store stale on a run that built no index, it answers
  `needs-index-rebuild` rather than composing rows from keys it has no text for. A missing tool or
  GGUF is an **outcome**, never a throw, and `cli/status/CorpusNotices.ts` reports which.
- **`vkb search` is never a caller.** A search never writes.

### 2.3 `vkb search` — `lib/knowledge/search/Hybrid.ts`

Dense retrieval as **one more ranked list**, not a second scoring system. Without a dense side
`hybridSearch` calls `searchMany` and adds one field (`matchedRankers: ['bm25']`), so `--lexical` —
the un-flagged command until fusion became the default on 2026-09-17 — is byte-identical to what it
printed before. With one, every phrasing contributes two lists
at the same depth: its BM25 ranking, expansion and all, and the dense ranking of the phrasing *as
written* — expansion is a lexical device for a mismatch a sentence model does not have.
`RankFusionUtil.reciprocalRankFusion` merges them on `doc#anchor#ordinal`; the per-document cap runs
**after** the fusion, and the result is a `FusedHit` plus `matchedRankers`: a `rank`,
`matchedQueries`, and no `score`. `--json` always carries `ranking`, `fallback`, `denseModel`,
`denseOnlyDocumentCount` and per-hit `matchedRankers`, with or without the flag, so a consumer never
reads its own argv to learn what shape it holds (`cli/search/SearchCommand.json.spec.ts`).

Six fallback states, each naming a different remedy on stderr at exit 0: `disabled`, `store-missing`,
`store-stale`, `tool-missing`, `model-missing`, `embedding-failed` (`cli/search/SearchCommand.ts`,
`hybridFallbackNotice`, shared with `vkb coverage`). Since fusion became the default, `disabled` is
printed only when `--hybrid` asked for the model by name — a corpus that never set `embedding_model`
is in no state anybody has to clear — while `--json` carries it either way.

### 2.4 `vkb coverage` — `lib/knowledge/search/Coverage.ts`

One command, two moments: a reading list over an outline, an omission check over a finished draft.
Segmentation and citation matching are `lib/knowledge/search/util/DraftSegmentUtil.ts`; the terminal
half is `cli/coverage/CoverageCommand.ts`. The four properties that are the design are each a
refusal — the draft is a **query, never a source** (the library module opens no file, and every
candidate is materialised out of the BM25 index, which has never held anything under
`<output_dir>`); the tool authors **no interpretation** (`cited` / `UNCITED`, and a closing line
saying the rows are candidates); the lexical and dense queries are **different texts** (fifteen
tf-idf terms with `fallbacks: false`, versus the section as written — the one caller of
`denseQueryTextOverride`); and **the whole draft is embedded in one call**, memoised, so a
fifty-section draft is one model load rather than fifty.

### 2.5 The long-lived server — `vkb open` and `lib/ui/server/SearchOperation.ts`

Built as `vkb serve` on 2026-09-09 and folded into `vkb open` on 2026-09-11
([`docs/design/open-ui.md`](./open-ui.md)); what this design needed from it survived the fold unchanged. Loopback
only, an OS-assigned port, a bootstrap credential traded for a session cookie
(`lib/ui/server/util/LocalSessionUtil.ts`), a declared foreign `Origin` refused. Its search **writes
nothing** — a corpus with no index gets a 503 naming `vkb index` rather than the build `vkb search`
would run. The index is reloaded whenever `bm25.json`, `expansion.json` or the three dense files
move, keyed on size and mtime — one of the three accepted exceptions to the clock invariant
(`searchIndexIsStale`, this key, and the embedding slot's `starting`-claim bound), on the invariant's own
terms, and it buys object *identity* as well as freshness so the dense store can be memoised on the
index it was handed. The model child is started by `withEmbeddingServer` and dies with the command;
the per-model record is written inside its `run` and removed in a `finally`, and the operations
`vkb open` runs in process — a rebuild, a sync, a label commit — are handed the child's embedder
rather than finding it through that record. An agent starts `vkb embed serve`, which holds the
model with no page and no token, and never `vkb open`.

The page it serves ranks nothing itself: its Search tab asks this search. Until 2026-09-11 the
served page was the generated `dashboard.html`, which carried a browser copy of the lexical ranking
and asked the server only when it found itself served; that page and its copy are gone.

### 2.6 What ships with it

Index format **v19** (`textSha256` on every chunk, plus the `onChunks` sink — v18 is the card `images` marker it landed beside, since retired; the shipped number is **v23** [note of 2026-09-16: 23 keeps a card chunk's cited anchors out of its text, and strips them from a card's dense *parts* too — which needs no number of this store's own, the rows keying on the part text], source reliability having stamped each chunk's rating on 2026-09-11 as v20 and two lines of development having both reached 21 — the card `status` and `confidential` stamps on one, the index cut from the join on the other — which is a collision rather than a merge and so numbered 22. None of it changes anything this design rests on, the store keying on the text);
`lib/platform/AtomicFile.ts`, promoted out of `lib/knowledge/glossary/GlossaryWrite.ts` so
`bm25.json`, `expansion.json` and the two HTML pages vkb then generated stop being written in place;
`embedding_model` in `lib/constants/CorpusDefaults.ts`, `lib/platform/CorpusConfig.ts` and
`lib/platform/Paths.ts`, validated in `cli/config/ConfigCommand.ts`; a dense notice in
`cli/status/CorpusNotices.ts`, printed by `vkb sync` and `vkb status`; and
`bun run test:embedding`, which turns `lib/content/Embedding.spec.ts`'s real-server skips into
failures, because a skip is invisible in a green run.

---

## 3. The evaluation protocol

The harness is `lib/tooling/dev/RetrievalEval.ts` and `lib/tooling/dev/RetrievalEvalSet.ts`,
dev-only — rule 5 of `lib/ImportDirection.spec.ts` fails the moment a shipped module reaches into
`lib/tooling/dev/`, which is what lets the harness import the whole library while being part of none
of it. It ships **no embedding code**: the dense arms take a `DenseRanker` through an injectable
factory, and what is in the file is a reference implementation (an `Embedder` and brute-force cosine
over the corpus's own chunks) sufficient to prove the arms, the fusion and the metrics with a fake
embedder and no binary.

```
VKB_WORK_ROOT=<corpus> bun run lib/tooling/dev/RetrievalEval.ts \
  --questions <file> --judgments <file> --arms bm25,bm25also[,dense,rrf] \
  [--model <id>] [--depth 20] [--k 60] [--out <report.md>] [--pool-out <file>]
```

### 3.1 The two baseline arms, and which one gates

- **`bm25`** — one phrasing, expansion and fallbacks on. The tool as somebody uses it carelessly.
- **`bm25also`** — the phrasings a querying agent writes for each question (the Dutch wording, the
  English one, the acronym), fused by rank. The tool **as [`skill/SKILL.md`](../../skill/SKILL.md) instructs it be used**.

**Every gate is against `bm25also`.** Gating against the single-phrasing arm would credit a dense
ranker with recall that `--also` already buys for nothing. `BASELINE_ARM` in the harness states this,
so no run can accidentally compare against the wrong one.

### 3.2 The question set

Hand-written, in `lib/tooling/dev/RetrievalEvalSet.ts`'s schema: a question, its language, the
paraphrases the querying agent would write, and the documents a person says answer it — each
relevant document tagged with **its own** language.

- **100 questions is the floor for reading a gate; 30 is the veto set**, below which no gate is read
  at all. A gate on fewer than 30 hand-judged questions is a number, not a measurement.
- **Four language cells**, from the question's language crossed with its relevant documents':
  nl→nl, nl→en, en→nl, en→en. Every result is sliced by them, because the whole point of measuring
  a Dutch-majority corpus read by English speakers is the cross-lingual cells, and an aggregate
  hides the cell the feature exists for. `QuestionLanguage` is a closed union rather than an open
  string for exactly that reason: a typo would silently create a fifth cell nobody looks at.
- **No generated query population.** [`docs/decisions.md`](../decisions.md) already records one as worse than nothing — an
  agent that phrases a query badly and finds nothing produces a "miss" indistinguishable from a
  corpus that genuinely holds no answer, and tuning against that population optimises for bad
  queries.
- Every failed question is classified **by hand** as paraphrase-or-cross-language, tokenizer (what
  expansion still misses), extraction gap, or query discipline. If the classification says most
  failures are extraction or discipline, those go first and phase 2 waits for its own number.

### 3.3 Judgments accrete, and unjudged candidates are reported both ways

An arm that has never been run has never had its finds looked at, so scoring it against judgments
written for somebody else's arm scores it on a pool that could not contain its hits — the oldest
failure in retrieval evaluation, and one that flatters the arm the pool was built from. So:

1. Phase 1 judges the two BM25 arms' pools.
2. Each phase 2 arm's unjudged candidates are listed by `poolUnjudged` (`--pool-out`), ruled on by a
   person, and only then is that arm scored.
3. Until they are judged, every aggregate is printed as a labelled **pessimistic/optimistic pair** —
   the unjudged read as not relevant, and then as relevant. **Arms are compared on the pessimistic
   column alone**; the optimistic one is a per-arm ceiling and not a comparison.

Metrics are at **document** level: an arm's chunk ranking is deduplicated to its documents, best
chunk first, and cut at `--depth`. Recall@20 is the gate metric; nDCG@10 and MRR@10 are reported at
10. Gains are binary, so nDCG's ideal ranking is the relevant documents first.

### 3.4 Phase 2's arms

- `dense(model)` and `rrf(bm25also, model, k ∈ {10, 30, 60})` for the three models in
  `EMBEDDING_MODELS`.
- `int8` against `float32`, on the real corpus.
- Two arms would need a **fourth and fifth table entry** before they can be run, and that is stated
  here rather than assumed: the Dutch-specialised `e5-large-trm-nl` (Dutch→Dutch cell only, as a
  check on §4's argument rather than as a candidate), and Qwen3 truncated to 512 dimensions, since
  Matryoshka representation applies to Qwen3 alone. Adding either is one entry in
  `lib/content/Embedding.ts`'s table with a verified pin; if a run is reported below without one, say
  so in its row.

### 3.5 The gates

Hybrid ships as measured only if **all** of these hold against the `bm25also` baseline:

| # | Gate | Read at |
|---|---|---|
| G1 | best fusion beats the baseline by **≥ +0.03 Recall@20** on the hand set | ≥ 100 questions |
| G2 | that difference passes a **paired sign test at p < 0.1** | ≥ 100 questions |
| G3 | it loses **≤ 0.01 nDCG@10** against the baseline | ≥ 100 questions |
| G4 | **no** hand question drops from rank 1 to worse than rank 5 (the veto) | ≥ 30 questions |
| G5 | int8 agrees with float32 on **≥ 0.99** of the top 20, on the real corpus | whole corpus |
| G6 | 512-d ships only if within **0.01 Recall@20** of 1 024-d | ≥ 100 questions |

Fusion constant: RRF at the winning k. Model: best Recall@20 **over the four language cells**, with
the cross-lingual cells weighted by their share of the hand set. G5 is re-checked whenever the model
changes.

**2026-09-17 — a 33-question reading exists, and it is not one of these gates.** The owner promoted
the fusion to the default on it (the table is in [`docs/dense-retrieval.md`](../dense-retrieval.md),
the decision in [`docs/decisions.md`](../decisions.md)). At 33 questions it can be read against G4,
the veto, and against nothing else: G1, G2, G3 and G6 are all read at ≥ 100 and G5 needs a
store-backed arm the harness does not have. **None of its numbers goes into §5**, whose tables stay
empty until a run of the protocol fills them.

### 3.6 The timings to record

Three numbers, each answering a question somebody will ask:

| Measurement | What it decides | Value |
|---|---|---|
| Full embed wall clock, all chunks, Metal | whether a first `vkb index` is a coffee break | **588 s** — 4 780 parts (4 880 rows) over 3 120 chunks of 411 documents, `qwen3-embedding-0.6b` Q8_0, llama.cpp 0.4.0 on an Apple M1 Pro with 32 GB, one-shot server start included, 10 texts truncated to the context; measured 2026-09-09 on the first real build, which also found the per-slot context and the once-only halving that the same change fixed |
| One-shot server start **plus** one query | what a fused search costs with no `vkb open` running | **1.10 s** end to end (three runs: 1.09, 1.11, 1.10) with the GGUF in the page cache, which it is after any build or earlier search in the session; a truly cold load — first start after the download — measured 17 s to `/health`. The same query lexically is 0.19 s. Same machine and build as the row above, 2026-09-09 |
| Warm query against a running `vkb open` (measured as `vkb serve`, the same child and record) | what it costs with one | **0.30 s** end to end (three runs: 0.32, 0.30, 0.30), against 0.19 s lexical — the dense side of a query is about a tenth of a second once nothing has to load. The record appeared 2 s after `vkb serve` started, was removed on Ctrl-C, and no `llama-server` outlived it. Same machine and build, 2026-09-09 |

---

## 4. Why one multilingual model, and not one per language

The question is asked once here, and the answer is the same one [`reference.md`](../reference.md) states in short. Routing
Dutch text to a Dutch-only model and English to an English one loses on **four** axes:

1. **The specialist is worse at Dutch before a single routing error.** On MTEB-NL's retrieval task
   (arXiv 2509.12340), `e5-large-trm-nl` scores 58.2 against `multilingual-e5-large-instruct`'s 61.4
   and `bge-m3`'s 60.0.
2. **The modal query is cross-lingual** — an English-speaking reader asking about a Dutch slide —
   which two spaces cannot answer without a translation step and a shared space answers natively
   (Goworek et al. 2025, arXiv 2511.19324).
3. **A short query has no detectable language to route on.** That is not a guess: the per-language
   BM25 split in [`docs/decisions.md`](../decisions.md) was withdrawn on the finding that the words people search a mixed
   corpus for *are* the shared loanwords.
4. **Two spaces need an allocation merge**, and the same decisions entry withdrew one — two
   populations cannot be sorted together, and the merge put the majority language at ranks 1, 3, 5
   and the minority at 2, 4, 6 on every cross-language query.

What the specialist's strength buys is bought more cheaply by a **query-side instruction naming both
languages** on the instruct models, which is what `queryPrefix` carries in the model table. Phase 2
measures every model per language cell, so the choice is a number rather than this paragraph — and
§3.4's Dutch-only arm exists to falsify point 1 on this corpus rather than on a benchmark.

---

## 5. Results — to be filled by phase 2

All tables below are empty. A blank cell means the measurement has not been taken; it does not mean
zero. Fill them in the change that takes them, and update the Status line at the top.

### 5.1 Phase 1 — the two baselines

Corpus: — · questions: — · judged pairs: — · date: —

| Arm | Recall@20 (pess.) | Recall@20 (opt.) | nDCG@10 | MRR@10 |
|---|---|---|---|---|
| `bm25` | | | | |
| `bm25also` (baseline) | | | | |

**Per cell, `bm25also`:**

| Cell | Questions | Recall@20 | nDCG@10 |
|---|---|---|---|
| nl → nl | | | |
| nl → en | | | |
| en → nl | | | |
| en → en | | | |

**Failure classification** (every question the baseline missed, by hand):

| Class | Count | Notes |
|---|---|---|
| paraphrase / cross-language | | |
| tokenizer (what expansion still misses) | | |
| extraction gap | | |
| query discipline | | |

### 5.2 Phase 2 — the dense and fused arms

| Arm | k | Recall@20 (pess.) | Δ vs baseline | sign test p | nDCG@10 | Δ nDCG@10 | rank-1 regressions |
|---|---|---|---|---|---|---|---|
| `dense(qwen3-embedding-0.6b)` | — | | | | | | |
| `dense(multilingual-e5-large-instruct)` | — | | | | | | |
| `dense(bge-m3)` | — | | | | | | |
| `rrf(bm25also, qwen3…)` | 10 | | | | | | |
| `rrf(bm25also, qwen3…)` | 30 | | | | | | |
| `rrf(bm25also, qwen3…)` | 60 | | | | | | |
| `rrf(bm25also, e5…)` | 60 | | | | | | |
| `rrf(bm25also, bge-m3)` | 60 | | | | | | |

**Per cell, winning arm:**

| Cell | Questions | Recall@20 | Δ vs baseline |
|---|---|---|---|
| nl → nl | | | |
| nl → en | | | |
| en → nl | | | |
| en → en | | | |

**Quantisation and width:**

| Check | Result | Gate |
|---|---|---|
| int8 vs float32, top-20 agreement | | ≥ 0.99 (G5) |
| Qwen3 512-d vs 1 024-d, Recall@20 | | within 0.01 (G6) |

**Gate verdicts:**

| Gate | Met? | Evidence |
|---|---|---|
| G1 ≥ +0.03 Recall@20 | | |
| G2 sign test p < 0.1 | | |
| G3 ≤ 0.01 nDCG@10 loss | | |
| G4 no rank-1 → worse-than-5 | | |
| G5 int8 ≥ 0.99 agreement | | |
| G6 512-d within 0.01 | | |

---

## 6. Considered and not measured

Recorded here rather than in [`docs/decisions.md`](../decisions.md), because these are choices about *this* evaluation
rather than designs that were built and withdrawn. The ones that are decisions about the tool are in
the decisions log, dated 2026-09-09.

- **No score-fusion arm.** A convex combination of a BM25 score and a cosine similarity needs a
  weight, and a weight has to be tuned against a population and re-tuned whenever the model changes.
  A 0.03 margin on a hundred hand-written questions could not overturn the repo's recorded finding
  that several rankings fuse by rank, and an arm that cannot ship is not worth its wall clock.
- **No approximate nearest-neighbour structure.** Brute force over 7 000 rows is under 10 ms, so an
  index would be a cost with no benefit and one more thing that can go stale.
- **A reranker on top of hybrid is filed, not built.** It reorders a candidate set and cannot
  retrieve *klantreis* for *customer journey*, so it is the wrong first move. Its gate is in
  [`docs/backlog.md`](../backlog.md): build it when Recall@20 − Recall@10 > 0.05 while the nDCG@10 gain is < 0.02,
  which is the shape of "the right documents are being found and ranked badly".
- **Token lengths per anchor type are unmeasured**, and `multilingual-e5-large-instruct` cannot be
  chosen until they are: its 512-token context is the shortest of the three, and the server's
  `/tokenize` is what settles whether a slide or a PDF page part fits it. The store's
  character-based truncation reports a count for exactly this reason.
- **A bare extractor bump may re-rank which pages a verifier opens** and is not a trigger for
  anything here; that gap is documented in `CLAUDE.md` and unchanged by this design.
