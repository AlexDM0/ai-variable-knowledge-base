# Backlog

Work that is agreed and not yet done, one entry per task, each carrying the reasoning and the
measurement so the case never has to be rebuilt from memory. An entry leaves this file by
**landing** — and is then described as behaviour in [`reference.md`](./reference.md) and the topic page under `docs/`,
never re-described here — or by being **abandoned**, in which case it moves to [`docs/decisions.md`](./decisions.md)
with the reason. That file is the opposite of this one: alternatives rejected, or built and
withdrawn, so nobody re-proposes them.

> **Every path in this file must be current, and that is enforced.** An entry is an instruction to
> somebody who will carry it out against the tree *as it is today*, so `lib/DocumentedPaths.spec.ts`
> scans this file and fails on a path that names nothing. [`docs/decisions.md`](./decisions.md) is the reverse — a
> dated record whose paths are as-of-then, frozen and unscanned. Keep this file's paths up to date
> with every move; never repoint the decision log's.

Entries are grouped by kind. The first group is ordered by priority; the others are not ordered, and
each says what it is waiting for when it is waiting for something.

## Priority, as of 2026-09-16

Every entry was re-verified against the tree on 2026-09-16 (HEAD `7039f5c`). The next fix is
**what is left of the rename hazard** (first entry below), and what is left is *prevention*: the
destructive half landed that day — a "deleted" document whose content is still in the working copy
under another name is kept and reported rather than swept — so the loss is no longer irreversible,
and the cheapest of the three options that remain is the last of them, the Labels tab flagging an
exact `data` label with no `data` ancestor in whitelist mode. It is first because it is nearly
finished rather than because it is the most severe: the entry that was, path containment folding
case, landed on the same day.

The rest of the data-safety group follows in order of irreversible loss × likelihood ÷ cost.

The last two entries of **Code health** were added on 2026-09-16 out of the card review; they are
agreed rather than ordered, and neither is a data-safety matter.

## Data safety

### A renamed document can be excluded before the rename exists to follow (found 2026-08-27)

`vkb sync` follows a renamed document with its label (`migrateLabelsForRenames` in
`lib/corpus/SourceLabels.ts`), which closes the ordinary case. One shape stays open, and it is open
*before* that function is reached.

#### What happens

The ignored paths handed to `py/sync.py` are built by `ignoredPathsArgumentsFor`
(`lib/pipeline/PythonScripts.ts`) through `ignoredDocumentPathsUnder`, which walks the **working
copy** — and by then the mirror has already put the document there under its *new* name. So in
`whitelist` mode, a document whose only `data` label is **exact, with no `data` ancestor**:

1. resolves to `ignored` under its new path, because the exact entry still names the old one;
2. is excluded from `scan_disk`, so `py/sync.py` never sees the new file;
3. cannot be hash-matched to the missing old path, so no rename is detected;
4. is classified as a **deletion** of the old path.

No rename event reaches `migrateLabelsForRenames`. The deleted-document sweep in
`cli/sync/SyncCommand.ts` then removes the card and, through `removeExtractionArtifactsOf`, the
document's whole extraction folder — `removeExtractionFolder` in `lib/platform/ExtractionLayout.ts`
is a recursive delete with no provenance check. The label entry orphans, and the file sits in the
working copy, ignored. `blacklist` mode is not affected: an exact `ignored` label orphans to the
default `data`, the rename is detected normally, and the label follows.

#### Why it is worth fixing rather than tolerating

What the folder loses is **authored**, and nothing regenerates it: the card's prose, every picture
description under `pictures/` that no other document's folder also holds, and — for an image
document — the authored reading (`provenance: "authored-reading"`, `extractorVersion: null` in
`lib/content/extraction/ExtractionMeta.ts`). Image documents are exactly the ones that carry exact
`data` labels, because image read permission requires an exact label on the file's own path and a
folder-inherited one deliberately does not grant it (`lib/content/extraction/ImageReading.ts`).
Re-labelling the new path brings the document back as NEW; only somebody reading it again brings the
reading back.

#### How exposed a corpus is

Not very. An exact `data` label almost always sits under a `data` folder, because that is how a
corpus that whitelists anything is built: measured on the 497-card corpus on 2026-08-27, **all six
exact `data` labels had a `data` ancestor**, so every one survives a rename. The shape to watch is a
document exact-labelled into an otherwise ignored tree.

#### Options, none of them free

1. **Apply labels after classification instead of before.** The principled fix — labels are a
   statement about documents, and a rename is something the classifier discovers — but a real
   restructuring of the sync contract, and `py/sync.py`'s own comment explains why the current order
   was chosen (an ignored path can never be picked up as deleted, nor be either end of a rename).
2. **Resolve the ignored list against the manifest as well as the disk**, so a document allowed under
   its old name is not excluded before it can be matched. Cheaper, but it weakens what a label means
   for a document that was genuinely newly ignored between two syncs.
3. **Warn at labelling time**: the Labels tab of `vkb open` flags an exact `data` label with no `data`
   ancestor in whitelist mode. Prevention, and only for corpora labelled after it ships.

A fourth option — guard the destructive step rather than the classification — **landed on
2026-09-16** and is `lib/corpus/DeletedContentSurvival.ts`, called from step 4a2 of
`cli/sync/SyncCommand.ts`: a "deleted" document whose content is still in the working copy under
another name — at a path no written card reads and nothing explicitly ignores — keeps whichever of
its card and its extraction folder is still standing, and is named on stdout instead. What is left of this entry is therefore **prevention** — the loss is reportable
rather than unrecoverable, and nothing above it is fixed. Options 1, 2 and 3 all still stand, and 3
is the cheapest of them.

## `vkb open`

### No `vkb context` route, so a search hit shows only its snippet (found 2026-09-11)

`vkb open`'s Search tab shows each hit with the snippet the hit carries and nothing wider:
`OPEN_API_ROUTES` in `lib/ui/server/OpenServer.ts` has no route for `vkb context`, although
[`docs/design/open-ui.md`](./design/open-ui.md) §4 had the Search tab carrying "the window on a hit".

The window around a hit is how a reader decides whether the hit is about what they asked without
opening the document, and it is what `vkb context --anchor "<anchor>" "<relpath>"` already prints in a
terminal. Without it the page's only next step is Open in application, which is a slow way to read two
sentences and cannot show the anchor's text as the extraction holds it — the text vkb actually cites.

**How:** a read route, `GET /api/context?path=&anchor=`, answering what `vkb context --anchor … --json`
prints — the response declared in `lib/ui/Contracts.ts` with the command's printer typed against it, a
data function split out of `contextCommand` in `cli/search/SearchCommand.ts`, and one more
`OpenOperations` member. The path goes through `resolveInsideRoot` exactly as `GET /api/documents`
does. The server's write-nothing sweep covers it the moment it is in the route table.

### The served search misses a card or a label edit made since the last rebuild (found 2026-09-11)

`GET /api/search` answers from the index on disk, reloaded whenever `bm25.json`, `expansion.json` or
the three dense files move (`lib/ui/server/SearchOperation.ts`), and never rebuilds. `vkb search`
rebuilds in place when a card is newer than the index (`searchIndexIsStale`) or the index was built
under other labels or ratings (`sourceLabelsFingerprint`) — the one flagged exception to the frozen
working directory in `CLAUDE.md`. So a card written between syncs, or a `labels.json` edited by hand,
reaches the Search tab only after `vkb index` or the Operations panel's Rebuild index. A commit from
the Labels tab needs neither, because the commit rebuilds; [`docs/search.md`](./search.md) states the behaviour.

Two surfaces answering one query differently on one corpus is the divergence the one-implementation
rule ended for the ranking, arriving again through freshness. The served search is right not to
rebuild — a read route writes nothing — so the fix is to *say* it is answering from an index older
than its inputs.

**How:** detect and say, never build. The search operation compares the index's recorded
`sourceLabelsFingerprint` with the labels file's and runs the newer-card check — both reads — and
answers with a flag the Search tab renders as a notice naming Rebuild index. Keep the size-and-mtime
reload for the artifacts; this check is about their inputs. Measure the newer-card check on the
574-document fixture before running it per request rather than once per reload, since it stats every
card, and pin in `lib/ui/server/SearchOperation.spec.ts` that it writes nothing.

### The Python scripts' stderr reaches the terminal, not the page's log (found 2026-09-11)

`cli/sync/SyncCommand.ts` and `cli/document/DocumentCommand.ts` spawn `py/sync.py` and
`py/extract.py` with `stderr: 'inherit'`, and the operation registry captures only `console.log` and
`console.error` (`lib/ui/server/OperationRegistry.ts`). So a library's warnings or a Python traceback —
usually the only statement of *why* an extraction failed — reach the terminal that runs `vkb open` and
never the log the Operations panel shows. `py/pictures.py` is piped rather than inherited
(`lib/pipeline/ExtractPass.ts`), but its stderr only feeds a one-line failure reason, so its traceback
is lost to both. Nothing leaks: the terminal already sees everything, so this is a gap in what the page
can tell somebody, not a breach of the source-path redaction.

**How:** pipe the two inherited streams and forward them line by line through `console.error` — in a
terminal it looks as it does now, and under the registry's patch each line lands in the log, redacted
like every other line — and forward `py/pictures.py`'s the same way. Keep stdout's handling untouched:
`readExtractionOutputReportingProgress` in `lib/pipeline/ExtractPass.ts` reads that stream and its
contract is exact. Check that a script killed mid-line still flushes what it wrote.

### Config is read once at module load, so every key needs a restart (found 2026-09-11)

`POST /api/config` writes the key and answers `restartRequired: true` for every key there is, and the
Config tab says so with a Stop server button (`lib/ui/web/StopServer.tsx`). `CORPUS_CONFIG` in
`lib/platform/Paths.ts` is read at module load and every path derived from it is a module-level
constant; `CONFIG_KEY_RULES` in `cli/config/ConfigCommand.ts` records where each key is read. A page
that edits configuration and then asks for a restart half-edits it — the load-time state `CLAUDE.md`'s
R7 says this repository has paid for twice, and `vkb open` is the first process that lives long enough
to pay for it a third time.

**How:** route every read the server's operations make through a function that re-reads
`.vkb/config.json` when it has moved — the shape `currentSources()` in
`lib/corpus/ConfiguredSources.ts` took for the source list — key by key, turning `restartRequired`
false per key as each is converted. The directory keys (`docs_dir`, `kb_dir` and the rest) are the
hard half, since every derived path moves with them; a key whose change means a different working
directory may honestly stay a restart.

### No key can be cleared from the page (found 2026-09-11)

`parseSetConfigRequest` in `lib/ui/Contracts.ts` reads `value` through `requiredText`, which refuses
an empty or whitespace-only string, so the Config tab can set every settable key and clear none. Two
keys have a meaningful empty state: `corpus_name` (empty is a corpus with no name) and
`card_source_labels` (unset means the language pack's own). A person who set one from the page has to
go to a terminal to undo it.

**How:** accept an empty `value` for exactly the keys whose rule in `CONFIG_KEY_RULES`
(`cli/config/ConfigCommand.ts`) says empty or unset is meaningful, and refuse it for the rest as now —
never a blanket relaxation, since an empty directory key is a broken corpus. Decide once whether
"clear" writes an empty string or removes the key, mirror whatever `vkb config set` does, and pin both
halves in `lib/ui/Contracts.spec.ts`.

### `OperationState` has no start time (found 2026-09-11)

`GET /api/operation` answers the running operation's name, stage and counter, and not when it started
(`OperationState` in `lib/ui/Contracts.ts`). A page can only count from the moment it saw the
operation start; a reload or a second tab has nothing to count from, and "is it still moving" is the
question a person watching a many-minute sync actually has.

**How:** record `startedAt` in `createOperationRegistry` (`lib/ui/server/OperationRegistry.ts`) when
`begin` admits a run, carry it on `OperationState`, and have the page compute the elapsed time. A start
time recorded and displayed is within the rule that a clock decides nothing; comparing it to decide
anything — a timeout, a staleness — would not be, and the field's docblock should say so.

### The embedding model table has no download size (found 2026-09-11)

`EmbeddingModel` in `lib/content/Embedding.ts` records a pinned URL and a SHA-256 for each model and
no size, so the Config tab's Install confirmation cannot say how large a download it is asking for —
`lib/ui/web/ConfigTab.tsx` says as much rather than invent a number. `vkb embed install` is the one
network action in the tool, several hundred megabytes, and a confirmation that cannot state the cost
asks a person to agree to something they have not been told.

**How:** record the byte count beside `sha256`, from the same pinned revision's Hugging Face API
response the digest came from (its `lfs` block carries both), show it in the confirmation and in
`vkb embed status`, and have `cli/embed/EmbedCommand.ts` refuse a download whose length disagrees
before it hashes — a cheap second check that fails a wrong file sooner.

### The theme flashes on load (found 2026-09-11)

A reader whose chosen theme differs from the operating system's sees the page paint in the operating
system's scheme for a moment and then switch. `lib/ui/web/Main.tsx` applies the stored choice before
React renders — the earliest a module can — but the module is the page's first script, and the
stylesheets have painted by then. The usual cure is an inline `<head>` script, which the server's
`default-src 'self'` policy in `lib/ui/server/OpenServer.ts` refuses, and relaxing that for a colour
is the wrong trade. Cosmetic, invisible to a `system` reader, and recorded because the next person to
notice it will reach for the inline script first.

**How:** two shapes keep the policy. A classic, non-module `<script src="…">` in the head of
`lib/ui/web/OpenPage.html`, before the stylesheets, served from the same origin — which means making
`Bun.build` emit it untouched, or serving it as a static file beside the bundle. Or a `'sha256-…'`
source for exactly one inline script, computed at build time and pinned by the server's spec so an
edit to the snippet cannot silently re-open the flash or widen the policy. Either must keep
`lib/ui/web/UseTheme.ts` the one place that reads the stored choice.

## Retrieval, gated on measurement

Dense retrieval shipped on 2026-09-09 with its evaluation pending: [`docs/design/dense-retrieval.md`](./design/dense-retrieval.md)
holds the protocol, the six gates and the empty tables, and `lib/tooling/dev/RetrievalEvalSet.ts`
still carries no hand-written questions. Most of this group waits on those numbers.

### Measure retrieval the way a deliverable asks (agreed 2026-09-11)

Three numbers that decide what an agent finds were chosen without a measurement: the card chunk's
`weight` of **2.5** in `lib/knowledge/search/Bm25.ts`, which predates everything that has happened to
cards since; `DOCUMENTS_RESERVED_PER_LANGUAGE` = **3**, beside it, the smallest reservation that lets a
language answer with more than one document; and — underneath both — whether card prose helps recall
at all once dense retrieval is on.

**Two of the three were touched by the question-shaped measurement of 2026-09-17, and the entry
stands anyway.** The card weight was run at 1, 1.5, 2.5 and 4 on those 33 judged questions: flat from
1.5 to 4, clearly worse at 1 (BM25 winning 16 questions to 6), so **2.5 stays**, now on a measurement
rather than on nothing ([`docs/decisions.md`](./decisions.md)). A card-prose ablation on the same set
cost 0.18 nDCG, which answers the third question for *questions*. Neither answers the one this entry
asks: a question is not a deliverable section, `DOCUMENTS_RESERVED_PER_LANGUAGE` was not varied at
all, and recall over a deliverable's sections is what would move any of the three.

#### Why

A corpus is read by agents that answer questions and, above all, **fill out deliverable description
documents**, and the requirement is **not missing important data**: recall, not top-10 precision. The
existing evaluation asks hand-written *questions*, and a question is not what a deliverable asks: a
deliverable section is several hundred words about one subject, and what fails it is a relevant
document none of its sections came near. The median card's 66% of terms absent from its own
extraction (98 filled cards, 2026-09-11 — 66.3% for the 59 written in their document's own language
when the figure was split on 2026-09-16, and 100% for the 37 whose document holds under 200 extracted
words) is the case for keeping cards; it is not a measurement of what they buy at rank, and it says
nothing about the reservation.

#### What to measure

1. **Deliverable sections as queries**, through `vkb coverage` exactly as the skill runs it
   (`lib/knowledge/search/Coverage.ts`): take real deliverables written from a corpus, have the corpus
   owner mark per section the documents it had to draw on, and score recall at the per-section
   candidate list and at `--depth`.
2. **The four query × document language cells**, with the draft given in one language and then in
   both — the case the reservation exists for. The question set already carries a language per
   relevant document, so the cells come from its schema.
3. **A card-prose ablation**: the same runs on an index rebuilt with no card chunks. If recall does not
   move, the card's job is `vkb open`'s alone and the 2.5 is moot; if it moves, it says how much the
   cards are worth and in which cells.
4. **Tuning the two numbers**: the card weight over a small grid around 2.5 — a grid the question-
   shaped run of 2026-09-17 already found flat from 1.5 to 4, so what a deliverable-shaped run adds is
   whether that flatness holds for sections — and the reservation depth
   over 0 (off), 1, 3 and 5 — reading recall in the cross-language cells against what the reservation
   displaces in the same-language ones.

#### How to do it

Extend the harness rather than write a second one: a deliverable is a new *kind* of evaluation item in
`lib/tooling/dev/RetrievalEvalSet.ts` (sections, each with its relevant documents and their
languages), and an arm in `lib/tooling/dev/RetrievalEval.ts` that runs the sections through
`coverageOf` rather than through one search. The ablation needs an index built without card chunks,
which is an option on the harness's own build and never a shipped flag. An unjudged candidate stays a
third answer, not a zero. Change the constants in the same commit as the numbers that justify them,
and record in [`docs/decisions.md`](./decisions.md) a value that was measured and kept.

### Point the harness's dense arm at the real store (agreed 2026-09-09)

`lib/tooling/dev/RetrievalEval.ts` ships a **reference** dense ranker — `createInMemoryDenseRanker`,
an `Embedder` plus brute-force cosine over the corpus's own chunks — and takes the real one through
`DenseRankerFactory`. That was right for phase 1: it proves the arms, the fusion and the metrics with a
fake embedder and no binary on the machine. It is not right for phase 2's *reported* numbers.

The reference ranker and `lib/knowledge/search/DenseIndexFile.ts` are two implementations of one thing,
and they differ in ways that move a ranking: the store embeds `<title line>\n<part text>` and splits a
card per bullet and an over-long page through `groupParagraphs`, while the reference scores whole
chunks; the store's rows are **int8** against a per-row scale, where the reference keeps float32; and
the store fuses parts onto their parent key before ranking. G5 in [`docs/design/dense-retrieval.md`](./design/dense-retrieval.md) is
*literally* "int8 agrees with float32 on ≥ 0.99 of the top 20", which an arm that never quantises
cannot check. A phase 2 table filled from the reference would measure something vkb does not ship.

**How:** a `DenseRankerFactory` that opens the real store through `readDenseIndexIfCurrent`, embeds the
query through `embedQueries` (so a running `vkb embed serve` or `vkb open` is reused), and answers with
`denseNeighbours` — which is `densePortFor` in `lib/knowledge/search/Hybrid.ts` minus the fallback
bookkeeping, so build it from that rather than beside it. Keep the reference ranker: it is what lets
`lib/tooling/dev/RetrievalEval.spec.ts` exercise the arms with no binary. Report in each table row
which of the two produced it — a run against the reference is still useful for the fusion constant,
and useless for G5 and G6.

**Measured 2026-09-17, on a live corpus (420 documents), and it is worse than the entry above says.**
The reference arm does not even rank the same *population*: `corpusChunksForDenseRanking` chunks
each document's raw `text.txt` plus the cards — **3 194** chunks, and 22 minutes to embed them float32
through a running server — while the store is cut from the joined `full.txt`, picture descriptions
included, **6 898** chunks split into parts. Over 14 hand-picked queries its dense top-10 agreed with
the shipped `vkb search --embedding-only` on 80 of 140 places and on the first document for 4 of 14.
That gap is population before it is quantisation, so G5 cannot be read off this arm at all, and the
`dense` and `rrf` numbers it prints today describe a ranking vkb does not ship. `--embedding-only`
(landed the same day) is the shipped dense ranking a store-backed arm has to reproduce.

**This entry outlived the promotion it was gating.** Fusion became the default on 2026-09-17 on a
33-question reading taken *outside* the harness, which is above the design's veto set of 30 and below
its 100-question floor for reading a gate ([`docs/dense-retrieval.md`](./dense-retrieval.md),
[`docs/decisions.md`](./decisions.md)). So what is shipped is now ahead of what has been measured
through the harness, and two things this entry names are still open and matter more than they did:
**§5's tables and G1–G6 are still empty** — no gate has been met, and no claim may say one was — and
**the harness cannot fill them while its dense arm ranks a different population**, which is this
entry's own work.

### A reranker on top of hybrid, if the ranking is the problem and retrieval is not (agreed 2026-09-09)

A cross-encoder over the fused candidate set, run as a second llama.cpp server through `/v1/rerank`,
reordering the top ~50 before the per-document cap in `lib/knowledge/search/Hybrid.ts`.

**It reorders a candidate set and cannot retrieve anything.** The failure this whole design exists for
is a slide that says *mandaat* where the query says "sign-off" — a document not in the candidate set at
all, which a reranker cannot put there. So it is filed with the number that says when it becomes the
right move. Build it when, on the hand set in [`docs/design/dense-retrieval.md`](./design/dense-retrieval.md):

> **Recall@20 − Recall@10 > 0.05** while the **nDCG@10 gain over the baseline is < 0.02**.

That pair is the signature of "the right documents are found and ranked badly". Either half alone says
nothing: a large Recall@20 − Recall@10 on an arm that also gains nDCG@10 is a ranking already
improving, and a small nDCG@10 gain on an arm whose Recall@20 is flat means the documents are not
being retrieved and a reranker has nothing to work with. `lib/tooling/dev/RetrievalEval.ts` already
reports Recall at `--depth` and nDCG@10 per arm, so the gate is read off a run.

**How:** a rerank model is a fourth kind of entry in `lib/content/Embedding.ts`'s table (or a table
beside it): a different GGUF, a different server flag, and no pooling or affixes, since a
cross-encoder scores a pair rather than embedding a side. Reuse `withEmbeddingServer` and the record
mechanics unchanged, and keep the output shape: a reranked list is still a **ranking**, so the hits
keep publishing a `rank` and no score.

### An Ollama backend, for machines that already run one (agreed 2026-09-09)

`lib/content/Embedding.ts` spawns and owns a `llama-server` child. A machine that already runs Ollama
has a model server on `127.0.0.1:11434` with an OpenAI-compatible `/v1/embeddings`, which is the
endpoint this module already speaks: `postEmbeddings` posts `{ input: string[] }` and reads
`data[].embedding`. The one thing between a user and dense retrieval is `llama-server` plus a 600 MB
download, and for a share of developer machines both are already there under another name. What is
genuinely different is ownership: vkb must not start, stop or configure a server it does not own, and
must not assume the model loaded there is the one the store was built with.

**How:**

- A config value (`embedding_backend`, or an `embedding_model` value naming a backend) that says "do
  not spawn; talk to this base URL". `lib/constants/CorpusDefaults.ts` takes the key,
  `cli/config/ConfigCommand.ts` validates it, exactly as `embedding_model` is validated today.
- **The identity check is the load-bearing part.** `readRunningServer` trusts a server only after
  `/props` names the same GGUF; Ollama reports a model *name* rather than a file path, so the
  equivalent check has to be written rather than reused. A store built under `qwen3-embedding-0.6b` and
  served vectors from whatever Ollama happens to have loaded produces plausible rankings out of
  nonsense — the one failure this feature has no way to notice.
- Dimensions and pooling still come from the model table, and a server answering vectors of the wrong
  width is already refused by `vectorsFromResponse`. Keep that refusal as the backstop.
- Never write a server record for a server vkb did not start, and never kill one.

### Decide what the card's `quality` estimate is for (agreed 2026-09-09)

`CardDocument.quality` is `{estimate, basis}` or null — the reading agent's estimate of a document
**as evidence**, on 0..1, with the sentence it rests on. It shipped on 2026-09-11 deliberately
**stored and unread**: not in `searchableTextOf`, so indexed nowhere; on no search hit; read by no
ranking, lint, worklist, pack or harness. `vkb doc --card` and the page's card view display it, which
is not a use. (`lib/ui/web/QualityTab.tsx` is the lint and notices tab, unrelated despite the name.)

#### Why

Three uses suggest themselves, and each is a different tool:

- **A second multiplier in the ranking**, beside the reliability rating. The most tempting and the most
  dangerous: reliability is a *person's* judgment and this is an *agent's*, so folding it into the same
  number would make the tool's own reading move its own ranking — one step from the tool-derived rating
  [`docs/decisions.md`](./decisions.md) rejects on the first design invariant.
- **A default rating under `opt-in`**, so a corpus that rates what it trusts starts from the agent's
  estimate and a person corrects rather than enumerates. The clearest shape, and only worth having if
  the estimates spread.
- **A lint, or a `vkb new` section**, surfacing documents a reader rated poorly as evidence so a person
  can decide whether to label or rate them. Cheap, and it authors nothing.

None can be chosen against a corpus holding no estimates, which is why the field ships unread: a field
designed around its expected use, whose values then turn out a flat 0.8 for nine cards in ten, would
have the use already wired in and the flatness reading as the tool working.

#### The gate

Do not decide until a real corpus carries estimates on **most of its cards** — some hundreds of
documents read by agents asked for this field. Then measure:

1. **The distribution.** Estimates clustered in a band of 0.1 measure the prompt rather than the
   corpus; the answer is then "nothing" until the guidance in [`skill/card-guide.md`](../skill/card-guide.md) changes and a fresh
   pass exists to compare against.
2. **The agreement with a person.** Sample thirty documents, have the corpus owner rate them in the
   Labels tab of `vkb open`, and compare. Close agreement makes the estimate a cheaper reliability
   rating, belonging in the `opt-in` default; wild disagreement belongs in a lint and nowhere else.
3. **What it would move.** Re-run a handful of real queries with the estimate as a multiplier and look
   at what changes position. A change nobody can account for is the score-side rejection arriving again
   through the other door.

#### How to do it

The field itself does not change shape — the decision is about who may read it. A use that moves a
ranking goes through `lib/knowledge/search/util/ReliabilityWeightUtil.ts`'s rule rather than beside
it, so there stays exactly one place a rating becomes a multiplier; a use that fills the `opt-in`
default is a *seed* a person can overwrite, written into `.vkb/labels.json` by a command somebody runs,
never resolved on the fly. Deciding on **nothing** is a real outcome, recorded in [`docs/decisions.md`](./decisions.md)
with the distribution that decided it; the field stays either way.

## Extraction and pictures

### Read the content the other Office formats hide too (found 2026-08-28)

Content a document holds and the extraction does not: a card written from the extraction cannot state
it, and a reader citing the extraction cannot see it is missing. Extractor v7 closed tracked changes
and header/footer text boxes in Word, v10 closed workbook comments (208 on the reference corpus), and
deck comments have landed too — 272 comments and 60 replies across 31 of 133 decks, every one a named
reviewer's objection, question or agreement. Two measured gaps remain, both in `py/extract.py`'s Word
reader, over the reference corpus's 100 `.docx`:

- **A text box in the document body — 0 of 100.** The `w:txbxContent` shape v7 reads in headers and
  footers is equally invisible to `paragraph.text` in the body. The reason v7 did not cover it is
  *order*, not parsing: a floating box in the body would land wherever its anchoring run sits, which is
  not where a reader sees it. Worth doing when a corpus has one, and deciding then where the text goes.
- **Content controls (`w:sdt`) — 1 of 100.** A content control wrapping paragraphs sits between the
  body and its paragraphs, so `document.paragraphs` does not return them at all — a whole-paragraph
  drop. One document is not a case for widening a shipped change; two would be.

Whatever closes them must keep what the closed ones kept: an empty result means "looked, found none";
a format whose extractor does not look omits the key; a part that cannot be read withholds the key
rather than answering `[]`. None of this weakens the staleness trigger — the extractor's blind spots
are exactly why it stays keyed on the SHA-256 of the whole source file, and [`docs/decisions.md`](./decisions.md)
carries the rejection of a content digest with its counterexample.

### What the picture work left open (recorded 2026-09-11)

Picture descriptions, the per-document extraction folder and the joined text were built on 2026-09-11
and merged on 2026-09-12 — [`docs/design/picture-descriptions.md`](./design/picture-descriptions.md) is the design, [`docs/pictures.md`](./pictures.md) the
behaviour. This entry is what that design deliberately did **not** close, each piece its own change.

#### The `.docx` paragraph index is approximate, and the join says so

`PictureRecord.paragraph` counts `w:p` elements in body order, while `py/extract.py` emits no line for
an empty paragraph and flattens a table into `=== Table N ===` rows, so the two indexes diverge in
documents with empty paragraphs or tables. The visible half is covered — a paragraph number the unit's
text does not reach appends the block at the unit's end. The invisible half is a picture block landing
a line or two from its picture: a reading aid rather than a citation, written down in `renderUnit`
(`lib/content/extraction/FullText.ts`). Closing it means emitting the line index from the extractor
beside the paragraph index — a text-layer change, and therefore a bump that moves text.

#### The overlay rule's residual inflation, with the numbers

"Drawn over" narrowed the reference corpus's Office keys from 1 735 (bounding-box intersection) to
**1 369**, against **1 198** with no overlay rule — so **17.5 %** of keys still part from their bytes
because of an overlay, and a sample says most of that is real. Of 20 sampled placements keeping an
overlay key at the 2 % minimum area above the describe floor, the rendered page showed something
genuinely drawn over the picture in **16**; the four it did not cover 2.9 %–10.0 % of the picture,
right among the genuine ones — eight of the sixteen have no overlay above 5 %. The populations
interleave and no threshold separates them; reopen it with a render-based sample, not a larger minimum
area.

#### One Word behaviour no fixture can kill

`relativeFrom` on a `wp:anchor` decides whether a drawing's box means anything on the page, and the
rule in `py/extract.py` — both axes stated against something fixed on the page — is what takes Word
from 971 keys back to 43. It was found on the corpus, and no fixture fails if the clause is removed:
the collision needs many drawings anchored `page`/`paragraph` in one document, which an exported chat
transcript is and a hand-written fixture is not. Writing one is cheap and would turn the measurement
into a guard; until then the clause is load-bearing and unpinned.

#### Web and Confluence sources, and spreadsheet rendering

**Web/Confluence** is deferred until such a source exists — [`docs/design/confluence-support.md`](./design/confluence-support.md) is its
own design, and a picture in a web export has neither a stored blob to key on nor a rendered page to
crop. **Spreadsheet rendering** stays refused rather than pending: no converter is trusted with more
than a workbook's active sheet, which is why every `.xlsx` picture record is answered from its stored
bytes. A `.docx` **vector** record's matching (order plus aspect within 2 %,
`VECTOR_ASPECT_TOLERANCE` in `py/pictures.py`) is implemented and **unmeasured**, the reference corpus
holding none.

## Code health

Small, independent, and each safe to take as a change of its own.

### `vkb help` and `vkb --help` exit 1 (carried 2026-09-09)

Both fall through the unknown-command path in `cli/Main.ts` — `Unknown command` on stderr, help on
stdout, exit 1 — because `cli/CommandTable.ts` has no `help` entry, although `cli/HelpText.ts` itself
tells the reader to run `vkb help`. A script that runs `vkb --help` to check the install sees a
failure. Add both as real cases that print the help to stdout and exit 0; the unknown-command path
keeps its exit code, which is what a typo deserves.

### `card new` scaffolding is only argument-tested (carried 2026-09-09)

`cli/card/CardCommand.spec.ts` pins the refusal paths of `vkb card new` and never runs it against a
scratch corpus; `scaffoldCard` is exercised only as fixture setup elsewhere. Write one scratch-corpus
test through `lib/tooling/Fixture.ts`, asserting the scaffold's field set. (The `card move` half of
this entry landed on 2026-09-15: `migrateCardForRename` is pinned by
`lib/knowledge/card/Card.renameMigration.spec.ts`, and `vkb card move` runs through the real binary
in `cli/sync/SyncCommand.possibleMove.spec.ts`.)

### `eventsMissingFromChangelog` has no test (carried 2026-09-09)

The crash-window recovery in `cli/sync/SyncCommand.ts`: when the manifest was written and the process
died before the changelog was appended, it heals the drift on the next run. It is private and no spec
references it. Four assertions over a scratch corpus: write the manifest, drop the changelog events,
sync, and check the events are back with the right versions.

### `deriveProjectId`'s Windows branch has no spec (carried 2026-09-09)

`lib/platform/ProjectId.ts` decides where a corpus's private source config lives, per platform, and has
no spec beside it; `lib/corpus/Source.spec.ts` only rebuilds the same path from it. Pin the hash
against frozen input/output pairs under both path flavours, so a change in the derivation is a
deliberate migration rather than a silently relocated config.

### The image-reading buckets are derived twice (carried 2026-09-09)

Both readers route through `imageReadingFactsOf` in `lib/content/extraction/ImageReading.ts`; what is
still duplicated is the **bucketing** into none/stale/current and the scope filter around it, which
differ: `cli/status/CorpusNotices.ts` filters through `isDocumentAllowed` and
`cli/worklist/WorklistRecords.ts` through `allowedDocuments`. One classifier that returns the bucket,
with one scope rule, and both callers ask it.

### Dead `??` fallbacks on `CORPUS_CONFIG`, one of them a second spelling of a default (carried 2026-09-09)

`CORPUS_CONFIG` is typed `VkbConfig & typeof DEFAULTS`, so a `?? '<literal>'` on a key `DEFAULTS`
supplies (`lib/constants/CorpusDefaults.ts`) is unreachable; `corpus_name`, `project_id` and
`card_source_labels` are not in `DEFAULTS`, and their fallbacks stay. One is wrong:
`lib/corpus/label/server/LabelRoutes.ts` falls back to `'Sources'` where the default is
`'01 - Sources'` — start there. The rest, counted 2026-09-15, are in `lib/content/language/Detect.ts`,
`lib/content/Render.ts`, `lib/publish/catalog/ListSources.ts`, `lib/knowledge/card/Card.ts`,
`lib/knowledge/search/Hybrid.ts`, `lib/knowledge/search/Bm25.ts`,
`lib/knowledge/glossary/GlossaryWrite.ts`, `cli/status/StatusCommand.ts`,
`cli/glossary/GlossaryCommand.ts`, `cli/open/OpenCommand.ts`, `cli/open/OpenOperations.ts` and
`cli/embed/EmbeddingSession.ts` — about twenty sites; grep `CORPUS_CONFIG\.[a-z_]+ \?\?` rather than
trust the list. A default that exists in two places is a default that will disagree.

### `vkb update`'s repair message omits the reason it fires most often (carried 2026-09-09)

`lib/tooling/Update.ts` says a config path was stated "as a value vkb cannot use (null, the wrong type,
or an empty path)"; `statesAUsableValue` in `lib/platform/Paths.ts` also refuses a path that escapes
the working directory, which is the reason a hand-edited config most often produces. Name the actual
per-key reason, and decide whether an escaping path should be repaired silently at all.

### Resolve the two allowlisted layering inversions out of `corpus/label` (recorded 2026-09-09)

`lib/ImportDirection.spec.ts` allowlists `corpus/label → knowledge/card` and
`corpus/label → content/extraction`, each a lower layer reaching up. Only the first points at the
sweep: `lib/corpus/label/LabelEnforcement.ts` opens cards to delete them. The second is
`lib/corpus/label/server/LabelRoutes.ts` asking `imageReadingFactsOf` and `isImageDocument`. What each
needs from above is a *name*, a *walk* or a *fact*, so either promote those or move the code up to the
layer that owns what it touches — the precedent is the sidecar's name, which stopped being a constant
the sweep imported and became a basename `lib/platform/ExtractionLayout.ts` owns, once the sweep
deleted the folder instead of recognising a file. Remove both allowlist entries in the same change;
the list is exact both ways.

### Guard bare mentions of the repository's own documents (recorded 2026-09-09)

`lib/DocumentedPaths.spec.ts` matches bare module names for `.ts`, `.tsx` and `.py` only
(`BARE_MODULE_NAME_PATTERN`), by measurement: corpus artefacts share the `.md` and `.json` namespace,
and widening the extension list produces fourteen false positives that would have to be allowlisted
forever. The documentation move of 2026-09-09 showed the cost of the gap: six source comments and two
subfolder `CLAUDE.md` files named `DECISIONS.md` and `IMPROVEMENTS.md` by bare name, and only a grep
found them. A list of the repository's *own* document basenames — `decisions.md`, `backlog.md`,
`INSIGHTS.md` ([`docs/INSIGHTS.md`](./INSIGHTS.md)), the design documents — checked as bare names closes it at
near-zero false-positive cost, because vkb writes none of those names into a corpus.

### Collapse a card's `sources` array to one document (deferred 2026-08-27)

`CardDocument.sources` is `string[]`; it should be one document path, because **a card is 1:1 with a
document.** A *corpus* draws from several sources, and that is what the multi-source machinery is for;
two documents that belong together are two cards. Nothing in vkb writes a second source: `scaffoldCard`
in `lib/knowledge/card/Card.ts` writes one element and is the only writer, `vkb card fill` ignores
`sources` as derived, and `vkb card move` rewrites in place. Measured on the live 498-card corpus on
2026-08-27: **every card has exactly one source.**

#### What it costs

Every carve-out for the bundled card is dead code defending a state the tool cannot produce, and some
are the *reason* a rule is shaped as it is — `cardRestsOnlyOnIgnoredDocuments` answers `false` for a
mixed card, `vkb lint` satisfies a citation when **any** source supports it, `buildIndex` attributes a
card chunk per source, `vkb card move` refuses a card naming several documents, the Labels tab's
preview reports a card it will not split. A re-count on 2026-09-15 found far fewer literal
`card.sources` branches than the 24 first measured (one in `lib/knowledge/search/Bm25.ts`, one in
`cli/sync/SyncCommand.ts`, four in `cli/card/CardCommand.ts`; `lib/knowledge/lint/Lint.ts` threads a
destructured `sources` through several functions), and about twenty files read the field, most only to
pass it through. **The real cost is that it misleads**: on 2026-08-27 the array was read as evidence
that bundling was intended, and an argument about deleted documents was built on that premise and had
to be withdrawn once the corpus was measured. A type that permits what the tool forbids will do that
again — the same reason `quality` is `null` rather than a middling estimate.

Not a behaviour change: every card on disk already holds exactly one source.

#### How to do it

1. `source: string` on `CardDocument`, replacing `sources: string[]`, validated as before — an empty
   string is refused the way an empty array is now.
2. Migrate in `vkb update`, following the `language` backfill in `lib/tooling/Update.ts` pinned by
   `lib/tooling/Update.language-backfill.spec.ts`.
3. **A card naming more than one document is refused, never collapsed.** It can only be hand-written,
   so picking one of its documents would silently discard a reading of the other. `vkb update` reports
   it and leaves it.
4. Delete the carve-outs rather than porting them: `sources.every(...)` in
   `cardRestsOnlyOnIgnoredDocuments` and `cardsWhoseDocumentsHaveAllLeft`, `sources.some(...)` in the
   lint version rules, the per-source loops in `buildIndex` and the anchor universe each become an
   equality. Keep comments that explain a decision; drop the ones that only explain the array.
5. Sweep [`reference.md`](./reference.md), [`skill/card-guide.md`](../skill/card-guide.md) and `CLAUDE.md` for the bundled-card sentences.

**Watch out:** check **every** corpus before migrating — "all cards have one source" is one working
directory on one day. `collectCards` keys its map by source; with one source per card the
last-write-wins that once hid a card from `vkb status` and `vkb new` becomes impossible except for two
cards naming the *same* document, which the `duplicate-source` lint rule still has to report.

### Three walkers of the extraction tree ignore the shared-folder rule (found 2026-09-16)

`walkedExtractionScopeOf` / `documentPathOfWalkedFolder` (`lib/corpus/Manifest.ts`) is how a folder
whose on-disk name is a deleted record's, but which is the directory a live document opens, is listed
under the live document. `buildIndex`, the picture index and `vkb context` go through it; three
readers do not, and each reports the wrong name or the wrong count for such a document:
`lib/knowledge/glossary/Glossary.ts` credits its terms to the deleted spelling,
`surveyExtractorVersions` in `lib/content/extraction/ExtractionMeta.ts` counts it as neither current
nor outdated, and `buildDocumentIndex` in `lib/knowledge/lint/Lint.ts` resolves a mention to the
deleted spelling. All three are reports rather than data, which is why they were left out of the fix;
route them through the same rule.

### The exact-spelling sweep is only exercised where NFC and NFD are separate names (found 2026-09-16)

`removeExtractionFolder`'s `exactSpelling` option (`lib/platform/ExtractionLayout.ts`) exists so the
sweep of a deleted spelling cannot match the live document's folder through the composed-name
fallback — a Windows and Linux hazard, where the two spellings are two directories. On APFS the
identity guard returns first, so removing the option from the sweep in `cli/sync/SyncCommand.ts`
still passes the whole suite on macOS; only the unit case in
`lib/platform/ExtractionLayout.spec.ts` covers the lookup, not the wiring. Either run the suite on a
case- and composition-sensitive filesystem in CI, or drive the sweep in
`cli/sync/SyncCommand.deletionHold.spec.ts` against a stubbed directory listing so the wiring is
pinned everywhere.

## Blocked

### Un-pin TypeScript once typescript-eslint supports TS 7 (blocked 2026-08-28)

`package.json` pins `typescript` to an exact `6.0.3`, down a major version from the `^7.0.2` this
repository ran before. Nothing in vkb's own code needed the move: adopting `@reliquary/eslint-config`
brought in `typescript-eslint`, which has no TS 7 support (typescript-eslint#10940), and there is no
side-by-side alias package that would let the linter and the type-checker see different compilers.
The lint step won, because it is what makes the `lib/tooling/dev/` devDependency exemption in
`eslint.config.js` checkable. Checked 2026-09-15: the installed 8.68.0 and the latest 8.70.0 both
declare `typescript` `>=4.8.4 <6.1.0`, and the issue is open with a maintainer working on it.

It costs nothing outside development: no `tsconfig.json` option changed and none in use is TS 7-only,
`bun run typecheck` passes clean, and `typescript` is a devDependency — `tsc` runs with `noEmit`, and
the shipped `vkb.ts` runs under Bun's own transpiler.

**How:** when #10940 ships, restore the caret range (`^7.x`), run `bun run typecheck` and
`bun run lint`, and delete this entry along with the paragraph in `CLAUDE.md`'s "Verify with" section
that explains the pin.
