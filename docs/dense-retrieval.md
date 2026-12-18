# Dense retrieval

Embeddings are **opt-in per corpus and are one more ranked list, never a second scoring system**. A
corpus that sets `embedding_model` — the default is `none` — gets a dense store beside the BM25
index, and **since 2026-09-17 `vkb search` fuses** the dense ranking of each phrasing into the reciprocal rank
fusion `--also` already runs, with no flag asked for; `--lexical` is the way out. A fused hit publishes a `rank`, `matchedQueries`, `matchedRankers` and
**no score**, because a BM25 score and a cosine similarity are two scales with no honest conversion
between them, exactly as two queries' BM25 scores are. A corpus that has not opted in behaves exactly
as it did before the feature existed, down to the byte, and pays nothing for the new default:
`densePortFor` answers `disabled` before it opens a file.

The lexical half is [`search.md`](./search.md). The quality of this ranking has been measured **once**,
on 33 judged questions — the reading that promoted the fusion, in
[Why fusion is the default](#why-fusion-is-the-default-since-2026-09-17). The design of record is
[`design/dense-retrieval.md`](./design/dense-retrieval.md), whose own protocol asks for 100
questions before a gate may be read; until its tables have those numbers, every other claim on this
page is a claim about *mechanism*, not about *quality*.

**At a glance**

| | |
|---|---|
| Turned on by | `vkb config set embedding_model <model>` — `none` by default |
| Built by | `vkb sync`, `vkb index`, `vkb update`, and a label commit — never by a search |
| Used by | `vkb search` and `vkb coverage` (by default since 2026-09-17; `--lexical` opts out), and `vkb open`'s Search and Coverage tabs |
| Stored in | `index/dense.json`, `index/dense.vec`, `index/dense.scale` |
| Lookup | a brute-force scan of every row, best part per chunk, **no similarity threshold** |
| Merged by | reciprocal rank fusion, k = 60, with the BM25 lists |
| Model runs in | `llama-server`, an external binary; held open by `vkb embed serve` or `vkb open` |
| When it cannot run | the search answers with BM25, exits 0, and says why on stderr — except on a corpus that never set `embedding_model`, where it says nothing unless `--hybrid` asked |

## How it works

### The lookup, end to end

![One hybrid search, end to end](./images/dense-lookup.png)

`hybridSearch` in `lib/knowledge/search/Hybrid.ts` adds a *list*, not a scoring system. With a dense
side, **every phrasing contributes two lists** — its BM25 ranking, expansion and all, and the dense
ranking of the phrasing as the reader wrote it. The dense list is built in five steps:

1. **Embed every phrasing, in one call.** All the phrasings' texts go to the model together, before
   the first list is built, wrapped in the model's *query* prefix (the table under
   [Embedding text](#embedding-text-models-prefixes-and-limits)) and cut to the model's context
   first. It was one call per phrasing, and with no model held open an embedding call is a *model
   load*: three phrasings paid three GGUF loads to embed three sentences.
2. **Scan every stored row.** `denseNeighbours` in `lib/knowledge/search/DenseIndexFile.ts` scores
   every row of the store — there is no approximate index — as the int8 dot product of the row with
   the float32 query vector, times the row's stored scale (`VectorUtil.dotInt8`). Both vectors are
   L2-normalised, so the score is a cosine similarity. A `--category` filter is applied **inside**
   the scan, lower-cased, not to its result: a filter applied to the top hundred of a ten-category
   corpus would return about ten.
3. **Keep the best part per chunk.** A chunk is stored as several parts (see
   [Building the store](#building-the-store)); every part scores, and only the best one per
   `doc#anchor#ordinal` goes on. A nine-point card is one candidate, not nine.
4. **Take the top of the ranking.** `VectorUtil.topK` sorts the chunks by score and takes the list
   depth. There is **no similarity threshold** — the list is always full, however far the nearest
   chunk is — and a tie goes to the lower `doc#anchor#ordinal`, the same order `searchMany` breaks
   its own ties by, so a ranking never depends on the order rows sit in a file.
5. **Turn each neighbour back into the BM25 chunk.** The store keeps vectors and keys; the snippet,
   category, language, picture label, rating, card status and confidentiality live in the index. A
   neighbour is materialised by the same `hitFromChunk` in `lib/knowledge/search/Bm25.ts` that
   builds a lexical hit, so a dense-only hit is indistinguishable from a lexical one except in
   `matchedRankers`. A neighbour naming a chunk the index does not hold is dropped.

Then the lists meet:

- **Every list reaches the same depth**, `Math.max(limit, 50) × (phrasings + dense texts)` — one BM25
  list per phrasing plus one dense list per distinct dense text, which is two lists per phrasing for
  every caller except a `vkb coverage` section whose versions share terms.
- **Reciprocal rank fusion**, k = `RECIPROCAL_RANK_CONSTANT` 60, merges them. The lists go in
  unweighted and each document's reliability multiplier is applied once, over all of them, through
  the same `reliabilityWeightFor` the lexical path uses ([Source reliability](./search.md#source-reliability)).
- **The cut** keeps each tagged language's `DOCUMENTS_RESERVED_PER_LANGUAGE` 3 documents
  ([Asking in both languages](./search.md#asking-in-both-languages)), caps each document at 3
  chunks, and stops at the limit.

**Why the dense list is shaped this way:**

- **Expansion never reaches the dense query.** It is a BM25 device for the vocabulary mismatch a
  lexical index has, and a model that already places `klantreis` beside `customer journey` does not
  need the glossary spelling appended to the sentence it is embedding.
- **The dense list is never cut to the length of the BM25 list.** That would bound the strangers
  dense retrieval can introduce, and it would also delete the entire case for the feature: a query
  whose lexical answer is short is exactly the query BM25 could not answer. Rank fusion bounds the
  strangers on its own — a dense-only hit at rank 40 scores 1/100 against 1/61 + 1/90 for a hit both
  rankers found, so only the *high* dense-only hits displace agreed ones, and those are the paraphrase
  hits this exists for.
- **The dense list is not capped per document before the fusion**, where the BM25 list is. The cap
  makes a list's positions the ones a reader of that ranking would have seen, and a dense ranking has
  no reader-visible form to agree with.
- **No similarity is ever multiplied by a rating.** `denseNeighbours`, `DensePort` and
  `DenseNeighbour` know nothing about one, so the dense opinion stays the model's own and the rating
  acts at the same point, by the same arithmetic, on both rankers.
- **A failed embedding call makes the whole answer lexical.** `hybridSearch` never returns a ranking
  fused from *some* of the phrasings' dense lists, because a ranking whose opinions are missing one
  at random is the one answer nobody can read. Batching the phrasings into one call is what puts the
  only failure point before anything has been produced.

### Dense retrieval on its own — `vkb search --embedding-only`

The dense list with the BM25 lists left out, and nothing else changed: one dense list per phrasing
goes through the same reciprocal rank fusion, the same reliability weighting, the same per-language
reservation and the same per-document cap, at the depth that count of lists gives
(`max(limit, 50) × dense lists`). BM25 is **not consulted** — not scored and then discarded — so
`expansionsPerQuery` carries an empty list per phrasing, the stale-glossary notice is not printed,
`ranking` is `dense`, every hit is `matchedRankers: ['dense']`, and `denseOnlyDocumentCount` is the
number of documents shown. The human listing prints no `rankers:` line — there is one ranker to
name, and the legend names it. The `--json` key set is the one the fused default produces, field for field
(`lib/knowledge/search/Hybrid.spec.ts`), and two of its fields mean less here than under that fusion:
`documentMatchCount` is what the dense scans reached at their stated depth, where BM25 would have
counted every document it scored, so "showing N of M" has a smaller M for the same query; and
`matchedKeyPointAnchors` is empty on every card hit, because a match by meaning singles out no key
point — it is `mergedKeyPointAnchorsOf` over dense appearances alone, which carry none.

It exists to read the two rankers apart — what the model finds by itself against what BM25 finds
against the fusion of both — and not as a third way to answer a question. So where the default fusion falls
back, `--embedding-only` **refuses**: in every one of the six fallback states (`disabled`,
`store-missing`, `store-stale`, `tool-missing`, `model-missing`, `embedding-failed`) the command
prints the same state and the same remedy on stderr, prints nothing on stdout, and exits 1, because "only" was
asked for and a lexical list is not it — a consumer of this flag must never parse one as a dense
ranking. `hybridSearch` itself still answers lexically with `embeddingOnly` and no dense side, and
names the fallback; the refusal is `cli/search/SearchCommand.ts`'s
(`cli/search/SearchCommand.json.spec.ts`). One more state is the flag's own: a port that returns
fewer vectors than phrasings leaves a phrasing without a dense list, which in the fused default its BM25
list still carries, and a run left with no list at all is `embedding-failed` rather than an empty
`dense` ranking that would read as "the model found nothing". `--embedding-only` is refused with
`--lexical` and with `--hybrid` alike, before the index is opened — one says leave BM25 out and the
other says leave the model out or fuse it in, and a run that picked either would print a legend the
other flag contradicts. `vkb open`'s Search tab has no such control: the served ranking is
lexical or hybrid.

### Reading a hybrid result

The result carries four fields that say what kind of ranking it is, **always present** whatever the
flags were — `cli/search/SearchCommand.json.spec.ts` pins that the key set is identical,
because a field that appeared only under one flag would be exactly the shape-scraping it exists to
end.

| Field | What it says |
|---|---|
| `ranking` | `hybrid` when a dense list took part, `dense` under `--embedding-only`, `lexical` otherwise — read this, not your own argv |
| `fallback` | why a run answered lexically — `disabled` included, which is the state a person is not told about — or `none`, which since 2026-09-17 means `--lexical` was asked for and nothing was given up |
| `denseModel` | the model the dense lists came from, or `null` |
| `denseOnlyDocumentCount` | returned documents none of whose **returned** hits BM25 found |
| `matchedRankers` (per hit) | `bm25`, `dense` or both, always in that order |

Four consequences of the lookup are easy to misread:

- **"Found only by meaning" is about the returned hits.** `denseOnlyDocumentCount` (printed as
  `(N found only by meaning)`) looks only at the hits the reader is shown. A document BM25 did find
  — through a chunk the per-document cap or the limit cut — still counts as dense-only when its
  returned chunk was found by the dense list alone.
- **"showing N of M" grows once a dense side takes part.** M is every document BM25 scored plus every document the
  dense scans reached, and with no threshold each dense list reaches its full depth. M is "the
  documents this run considered", not "the documents that matched".
- **A language's reserved places are always filled once a dense side takes part.** A phrasing tagged `--en` or
  `--nl` has a dense list, and that list is never empty, so its language keeps its 3 documents even
  when the phrasing matched nothing lexically.
- **A short answer from the model is not a fallback.** If the embedder returns fewer vectors than it
  was given texts, those texts contribute no dense list and the result still says `hybrid`. Only a
  call that fails outright produces `embedding-failed`.

### When dense retrieval steps aside

![When dense retrieval degrades to lexical](./images/dense-fallback-ladder.png)

`densePortFor` in `lib/knowledge/search/Hybrid.ts` decides whether there is a dense side, and **its
order is the design**: it is ordered by what it would be dishonest to report, so a reader who has not
enabled the feature is never told to install a 600 MB file, and a reader whose store is stale is
never told the tool is missing when only the store moved.

| Order | `fallback` | Means | Remedy |
|---|---|---|---|
| 1 | `disabled` | `embedding_model` is `none`, unset, or names no model vkb has | `vkb config set embedding_model <model>` |
| 2 | `store-stale` | a store exists but does not match this index | `vkb index` |
| 2 | `store-missing` | no store has been built | `vkb index` |
| 3 | `tool-missing` | `llama-server` is not on this machine | install it (the hint names how) |
| 4 | `model-missing` | the configured model's GGUF is not downloaded | `vkb embed install` |
| — | `embedding-failed` | the one embedding call did not answer — a state of this run, not the corpus | retry, or start `vkb embed serve` |
| — | `none` | there is a dense side, or `--lexical` left the model out on purpose | — |

An unknown model id is `disabled` rather than an error because a search answers the question it was
asked; `vkb config set` refuses an unknown id at the moment somebody writes it. The missing-versus-stale
split is `denseStoreStateFor`'s, and a store whose manifest is of another format version counts as
**stale**, because only the manifest's presence decides between the two. It used to be a private
helper here, which is how a served search once reported `store-missing` for every store it could not
use, stale ones included.

**Every reason is a state of the machine or the corpus, never a failed search**: a search that
cannot embed answers with BM25 and exits 0, because the reader asked about the corpus and a missing
600 MB file is not an answer to it. The reasons are kept apart because the remedies differ and cannot
be guessed from each other. `hybridFallbackNotice` in `cli/search/SearchCommand.ts` is the one wording,
on stderr so a `--json` document stays a document, and `vkb coverage` imports it rather than copying
it.

**One of the seven is silent, and only one.** Since fusion became the default on 2026-09-17, a run
that falls back with `disabled` prints nothing: a corpus that never set `embedding_model` is in no
state anybody has to clear, and a line about dense retrieval on every one of its searches would be
noise on a corpus that never asked for the feature. The other five fallbacks each name a remedy and
still print their one stderr line, `embedding-failed` included. `--hybrid` — accepted, moving no hit
— is how a reader asks to be told about `disabled` too, and it is the only thing that flag still
does. `--json` carries `fallback: "disabled"` in every case, so a consumer is told what a person is
spared, which is the one visible change to the published shape: a corpus without `embedding_model`
reports `ranking: "lexical", fallback: "disabled"` where it used to report `fallback: "none"`.
`--lexical` is now what answers `none`.

**A search that rebuilds its own index usually leaves the store behind.** `vkb search` rebuilds the
BM25 index in place when a card is newer than it or the labels have changed — the one write a search
still makes ([Search never writes](./search.md#search-never-writes)). The store is then stale against
the new index, so the search answers lexically with `store-stale` until the next `vkb index` — which
is why a card-writing session runs `vkb index` before it searches.

Without a dense side, `hybridSearch` *calls* `searchMany` and returns the same hits in the same order
— the single-query BM25 scores included — adding `matchedRankers: ['bm25']` and `matchedLanguages` to
every hit and `ranking`, `fallback`, `denseModel`, `denseOnlyDocumentCount` and `languagesPerQuery`
to the result. That is what lets `vkb search` route every call through it while `--lexical` — the
un-flagged command until 2026-09-17 — stays byte-identical.

### The store

Three files in the corpus's index directory, on the same terms as `index/bm25.json`, all owned by
`lib/knowledge/search/DenseIndexFile.ts`:

| File | Holds |
|---|---|
| `index/dense.json` | the manifest — written **last**, and the only file a reader opens first |
| `index/dense.vec` | `vectorCount × dims` int8 components, row-major |
| `index/dense.scale` | one float32 per row (`BYTES_PER_SCALE` 4) |

The manifest holds:

| Field | |
|---|---|
| `formatVersion` | `SUPPORTED_DENSE_FORMAT_VERSION` **1**; any other version is not current |
| `builtAt` | recorded, never compared |
| `model`, `dims` | must match the configured model |
| `quantisation` | `'int8'` |
| `sourceLabelsFingerprint` | the BM25 index's own, copied so the two can be compared |
| `vectorCount` | the row count the two binary files are sized by |
| `digests` | row *i* of `index/dense.vec` is of the text with this digest |
| `chunkRefs` | per row: `doc`, `anchor`, `ordinal`, `part`, `textSha256`, `digest` |

**Three files rather than one** because the vectors are megabytes of binary — 7 238 rows × 1 024
dimensions is 7.4 MB — and base64 inside the manifest would cost a parse of the whole store to read a
single row. **One scale per row rather than one global one** because a unit vector's components have
an RMS of about 0.03, so a single scale would land most of them in a handful of int8 levels.

**Quantisation** is `lib/knowledge/search/util/VectorUtil.ts`. A vector is L2-normalised, scaled by
`127 / max|x|` and rounded; `LARGEST_INT8_MAGNITUDE` is **127** and `−128` is never produced, so the
range is symmetric. On disk `index/dense.scale` stores the reciprocal, so a scan is
`dotInt8(row, query) * scales[row]` — a multiply rather than a divide in the loop that runs once per
row.

**Writing is crash-safe by order, not by rollback.** All three files go temp-then-rename through
`writeFileAtomically` (`lib/platform/AtomicFile.ts`), because a reader can be inside the store while a
sync rewrites it, and the manifest is renamed into place after the other two. A crash between the
writes reads as a stale store rather than as a manifest promising rows that are not there.

**Nothing in the shipped tool deletes the store.** Switching `embedding_model` to `none` leaves the
files where they are, so switching back reuses every row instead of re-embedding the corpus; nothing
can serve them meanwhile, because a store whose model disagrees with the configuration is never
current. (`removeDenseIndex`, which deletes the manifest first, is called only by its spec.)

### Building the store

![How a chunk becomes stored rows](./images/dense-store-build.png)

**It is refreshed where the corpus is already being rewritten, and nowhere else.** `ensureDenseIndex`
in `lib/pipeline/DenseIndex.ts` has exactly the three callers `ensureExpansionTable` has —
`lib/pipeline/Rebuild.ts` (`vkb index`, and a label commit), `cli/sync/SyncCommand.ts` and
`lib/tooling/Update.ts`'s stale-format index rebuild. `vkb search` is never one of them, because a
search never writes, and a reader must never become a fourth caller of either.

It takes its chunks from the `buildIndex` that just ran, through the `onChunks` sink, so the two
artifacts cannot disagree about what a chunk is and nothing re-walks `_extracted/` with a second copy
of the label rules. On a run that built no index and finds the store stale it answers
`needs-index-rebuild`, and the caller builds one, rather than composing rows from keys it has no text
for.

#### From chunk to parts

**A chunk becomes several parts**, because the index's chunk is the unit a *citation* names while the
store's part is the unit a *meaning* fits in — a two-thousand-character card as one vector is the
average of nine unrelated statements and close to none of them. `partTextsOfChunk`:

| Chunk | Parts |
|---|---|
| a card | one part per bullet — a `-` or `*` line **together with the lines that wrap under it** — with the prose between bullets grouped by `groupParagraphs` |
| any other chunk over `MAX_CHUNK_CHARS` (1 500) | `groupParagraphs` — in practice the slide and page chunks the chunker leaves uncapped, since a page is the citation however long it is |
| anything else | one part |

`groupParagraphs` is the chunker's own function in `lib/content/extraction/Text.ts`, deliberately not a
second paragraph grouper: two answers to "where does a block end" would put a sentence in one
artifact's part and not the other's. The bullet split is the same shared function, `proseUnitsOf` in
`lib/knowledge/card/CardRender.ts`, so a dense part and an attributable key point are one unit of what
somebody wrote: this module cut on every bullet *line* until 2026-09-16, which made
`"- De marge per regio is gestegen,\n  zie slide 12."` one key point there and two rows here, the
second of them `"zie ."` — a vector of nothing, embedded and rankable. That function folds a unit's
wrapped lines onto one line **before** the strip runs, and `searchableTextOf` writes its units back
out blank-line separated, which is what lets this module re-split them **exactly**: every part is a
slice of the chunk, and that is pinned. `bulletTextOf` only removes the marker — `-`, `*`, or a
numbered `1.`/`1)` of at most two digits, so a wrapped line opening `2024.` stays a continuation.

**Nothing is stripped here**, and that is index format **v23**'s doing rather than an omission. The
text `onChunks` hands over *is* `searchableTextOf`'s output, so the legacy `[image: <id>]` citations
and the anchor citations are already gone — and `withoutAnchorCitations` is **not idempotent**:
taking "dia 3" out of `"zie slide dia 3 4 procent"` leaves `"zie slide  4 procent"`, in which
`"slide  4"` is a citation the card never wrote and a second pass duly deletes, which put parts in the
store whose text no chunk of the index held. The strip has exactly one owner, the card's, and it is
also the only place that knows the document's anchor universe and can tell a citation from a year.
The store needs no format version of its own for any of this: a row is keyed on a digest of its
**text**, so the changed parts are simply rows it does not hold and the next `ensureDenseIndex` embeds
them.

#### What is embedded, and the digest it is keyed on

**Every part is embedded with its document's title line in front of it**: `title line` + newline +
`part`, wrapped in the model's *passage* prefix. The title line is the first non-empty line of the
document's `text.txt` that is not an `=== … ===` marker — the marker is the first line of every deck,
and taking it would give every presentation the same title. The title line comes from `text.txt`, not
from the joined `full.txt` the chunks are cut from, and a document with no extraction (an image
nobody has read) has an empty one. **The basename is never embedded**, which is what makes a rename
embed nothing.

**Every row is keyed on a digest, and that is the whole design.** `digestOfPart` hashes
`` `${model.id}\0${model.dims}\0${titleLine}\0${partText}` `` with SHA-256 and keeps the first 32 hex
characters — 128 bits — with NUL separators, so no combination of a title line and a part text can be
read as another combination. A rebuild embeds the digests it does not already hold and copies the
rest, and everything else falls out of that:

- **A rename embeds nothing** — no text moved.
- **A one-slide edit embeds that slide's parts**, and nothing else in the deck.
- **Editing a document's title line re-embeds all of that document's parts** — the right cost for the
  one line that changes what every part means.
- **A deleted document's rows are simply not copied forward.** That non-copy *is* the delete: there is
  no compaction step and nothing to leak.
- **A model switch invalidates everything** with no migration code, because the model id and its
  dimensions are inside the digest.
- **Identical text under an identical title line is embedded once**, into as many rows as cite it —
  the same boilerplate slide in two decks with the same title line, say.
- **A reliability rating embeds nothing.** A rating is in neither the digest nor the vectors, but
  `sourceLabelsFingerprint` hashes the ratings alongside the labels, so re-rating a folder makes the
  store disagree with the rebuilt index and `ensureDenseIndex` runs — reusing every row, embedding
  zero and rewriting the manifest.

#### When a store is current

`readCurrentDenseIndex` checks, in this order:

1. the corpus names a model the table knows;
2. the manifest parses, at the supported format version;
3. its `model` and `dims` agree with the configured model;
4. its `sourceLabelsFingerprint` equals the index's;
5. the set of **`(parent key, textSha256)` pairs** over its rows equals the set over the index's
   chunks — compared in both directions, since a store missing a chunk and a store holding a chunk the
   index dropped are both stale, and only the second shows up in a count;
6. the two binary files are exactly the byte sizes the manifest declares.

The digest is in that pair because a key alone cannot answer "does this chunk still *say* what it
said": a card edited under the unchanged key `doc#card#0` is a different chunk with the same name, and
a key-set comparison would serve the pre-edit vector as current. That is what `textSha256` was added
to the index format for — see the v19 row in [`search.md`](./search.md#index-format-history).

Every other outcome — absent, unparseable, a model the corpus no longer uses, a hand-edited
`labels.json`, a `.vec` truncated by one row — is **not current**, and the caller is deliberately not
told which: every one warrants the same rebuild, and a distinction nobody branches on goes stale. The
one split that *is* made is missing versus stale, in `denseStoreStateFor`, because three readers
report it — `densePortFor`, `densePortFactoryForRunningChild` in `cli/open/OpenCommand.ts`, and
`denseSessionStateOf` in `cli/open/OpenOperations.ts`. **No mtime decides anything in it.** A store can
never hold a document `labels.json` excludes, because its chunks are the ones `buildIndex` indexed
after the label filters ran.

#### Failures, and what a build reports

**No failure of this stage is a throw** — `MissingRenderToolError`'s posture, one subsystem over. A
missing `llama-server`, a missing GGUF, a server killed mid-batch, a full disk and an answer of the
wrong shape are all outcomes with one line announced: a corpus that cannot embed today is a corpus
with no dense store, not a failed sync. The result carries
`{ outcome, embedded, reused, dropped, model, truncated, reason }`:

| `outcome` | |
|---|---|
| `disabled` | the corpus has not opted in |
| `current` | nothing to do |
| `rebuilt` | written; the line says `N embedded, N reused, N dropped` |
| `needs-index-rebuild` | stale, and this run built no index to take chunks from |
| `tool-missing`, `model-missing` | nothing can embed on this machine |
| `failed` | the embedding or the write failed; `reason` says how |

`truncated` is an **estimate**: the parts longer than the model's context at three characters per
token (`ESTIMATED_CHARACTERS_PER_TOKEN`). It does not count a text the server refused and the embedder
then shortened (next section), so it can undercount.

**That guarantee is the stage's, not each caller's**, and it briefly was not. `runSync` wrapped the
call in a `try` and the other two callers did not, so the same server death a sync shrugged off
aborted `vkb index` and a label commit *after* `bm25.json` had been rewritten — leaving `INDEX.md`
describing the corpus as it was and the command exiting non-zero — and inside `vkb update` skipped
every later migration on a run that re-running would not retry. Now `ensureDenseIndex` answers
`failed` with the reason; `vkb index` prints the line under its index line, `labelCommitRebuild` logs it
to the terminal running `vkb open`, and `vkb update` puts it in the `applied` list a person reads at
the end. The store itself is untouched either way, because nothing is written until every missing
vector is in hand.

### Embedding text: models, prefixes and limits

The model table is `EMBEDDING_MODELS` in `lib/content/Embedding.ts` — the only place a model is
described. All three are 1 024 dimensions at Q8_0:

| Model | Pooling | Context | Query prefix | Passage prefix |
|---|---|---|---|---|
| `qwen3-embedding-0.6b` (**default**) | `last` | 8 192 | an instruction naming Dutch and English | — |
| `multilingual-e5-large-instruct` | `mean` | 512 | `query: ` | `passage: ` |
| `bge-m3` | `cls` | 8 192 | — | — |

**The query/passage asymmetry is the retrieval design**, which is why `embedQueries` is a separate call
rather than a flag: embedding a question as though it were a passage quietly costs recall without
failing anything. Qwen3's suffix is empty on purpose: its `last` pooling reads the final
`<|endoftext|>`, the pinned GGUF already appends it, and sending it as well ended every text on two of
them.

**How a text is cut to fit** (`embedderAgainstServer`):

1. **Cut to `contextTokens × 3` characters** (`CHARACTERS_PER_TOKEN`) before the prefix is added, so a
   passage at the limit never loses the token the pooling reads. For e5 that is 1 536 characters,
   which matters for `vkb coverage`, whose dense side embeds whole sections.
2. **Batched by characters, not by count**: at most `MAXIMUM_BATCH_CHARACTERS` 24 000 a request, since
   forty card summaries and forty PDF pages differ by an order of magnitude.
3. **A refused batch is halved**, recursively, until the refused text stands alone.
4. **A refused single text is shortened** to the budget the server's own `/tokenize` reports — the
   context minus `AFFIX_TOKEN_RESERVE` 48 tokens, at `TOKEN_BUDGET_SAFETY_FRACTION` 0.95 — or halved when
   the server will not count, down to `SMALLEST_RETRIED_TEXT_CHARACTERS` 256. Only then is the
   server's original error thrown.

Three characters per token is optimistic for Dutch compounds, which is why steps 3 and 4 exist: one
part over the server's context once failed a whole build.

**Every vector comes back L2-normalised**, and the answer is checked: the wrong vector count, an
unpooled (per-token) answer or the wrong dimension is an `EmbeddingError`, never a silently wrong row.

**llama.cpp is an external binary, discovered like poppler.** `lib/content/Embedding.ts` sits beside
`lib/content/Render.ts` because it is the same kind of module: a tool this machine may or may not
have, whose absence is a *reported fact about the machine* rather than a failure deep in a pipeline.
`MissingEmbeddingToolError` is its own subclass of `EmbeddingError`, so a batch caller stops after one
attempt. `llama-server` is one Homebrew or winget package, found with the same `findExecutable` and
per-OS `installHint` the renderer uses. Every server vkb starts runs:

```
llama-server --embedding --pooling <model's> --offline --no-webui --host 127.0.0.1 --port <free>
             -m <gguf> -c <context> -ub <context> -b <context> --parallel 4 --kv-unified
```

`--parallel 4` lets a store rebuild and a search in another terminal share one held model without
queueing; `--kv-unified` is what keeps that from dividing the context into four — without it the
8 192 tokens became 2 048 per request and the first real build failed.

| Timeout | |
|---|---|
| server readiness | 120 s (`SERVER_READINESS_TIMEOUT_MILLISECONDS`), polled every 250 ms |
| a `/health`, `/props` or `/tokenize` probe | 2 s |
| one embedding request | 300 s (`EMBEDDING_REQUEST_TIMEOUT_MILLISECONDS`) |

So a search with no model held open pays a cold model load, and one whose server hangs can
wait minutes before it answers lexically with `embedding-failed`. Holding the model open, below, is
the remedy.

### `vkb embed serve` and `vkb open`: the model held open

Loading a GGUF costs one to three seconds and embedding a query against a loaded model costs tens of
milliseconds, so a session of many hybrid searches wants the model loaded once. Two explicit commands
hold it, both until Ctrl-C or SIGTERM, through one lifecycle in `cli/embed/EmbeddingSession.ts`:

| | `vkb embed serve` | `vkb open` |
|---|---|---|
| Holds | the model, and nothing else | the model, beside the page |
| Started by | an agent, once, in the background ([`agent-workflow.md`](./agent-workflow.md)) | a person ([`ui.md`](./ui.md)) |
| Slot already held | reports it, exit 0 | reuses the holder, writes no record |
| Dense retrieval unavailable | one line naming the fix, exit 1 (exit 0 for `embedding_model: none`) | one line, then serves the corpus lexically |
| Model child dies | releases the slot, exits 1 naming how | says so, and serves the page on |

**How any other command finds the model.** `embedderFor` reads the record for the model, verifies it
against a live `/health` **and** a `/props` naming the same GGUF, and embeds against that server. With
no record it spawns a one-shot server that dies in a `finally` — a model load per call. If a request to
the recorded server fails mid-run, the reader drops to a one-shot server for the rest of that run
rather than failing. **A reader never writes a record and never deletes a stale one** — deleting one
would race the process that wrote it, and leaving it costs one `/health` on the next run.

#### One server per model per machine

The record is a JSON file per model under `~/.vkb/embedding-servers/` — the private home, not a
project — so two corpora configured for the same model share one loaded server whichever started it,
and different models run side by side.

**The slot is claimed by exclusive create and released only by its owner** (`claimServerSlot`,
`publishServerRecord` and `removeServerRecord` in `lib/content/Embedding.ts`):

1. **Claim before spawning.** A `starting` claim naming the holder's own pid as `ownerPid` is written
   whole to a temporary file and `link`ed into place, so it never exists empty.
2. **Publish once the child answers `/health`**: the full record (`pid`, `port`, `ggufPath`,
   `startedAt`, `ownerPid`, `heldBy`) is renamed over the claim.
3. **Release in a `finally` and from `process.on('exit')`**, unlinking only a file still naming this
   owner, because a record outliving its server is a wasted probe on every later run.

A second start that loses the create is told what holds the slot: a live server, or a start in
progress that is alive and younger than `STARTING_CLAIM_BOUND_MILLISECONDS` — the 120 s readiness
deadline plus 30 s. Only a **stale** slot is taken over, after a re-read, with the exclusive create
tried once more: an owner that has exited, a claim older than the bound, or a pre-owner record whose
server has gone. The glossary lock's rules apply for the same reasons — an empty or unparseable file
(only a vkb from before 2026-09-12 left one) is alive while young, and `EPERM` from `kill(pid, 0)` is
alive.

The claim bound is one of the three accepted exceptions to "a clock never decides anything": a live
pid behind a claim older than the bound has been reused, or its owner is suspended (Ctrl-Z, a laptop
asleep); a slow cold load cannot reach it, because the owner gives up at its own shorter deadline. A
publish that fails is not proof that somebody else serves — a suspended owner resuming after a
takeover can delete the new claim with its own release — so the holder asks `readRunningServer`,
stands down only when a server answers, and otherwise claims once more. Until 2026-09-12 none of this
existed: two starts both loaded the model, the last write won, and the first to exit deleted the
survivor's record.

**The two-stage stop is registered on SIGINT and SIGTERM before the claim and the spawn**, so a signal
inside the load window runs the same unwind rather than the default kill: the first signal stops the
holder and the child and releases the record, the second exits immediately. A GGUF that exists and
will not load is the one failure no pre-check can answer, so `holdEmbeddingModel` returns that
`EmbeddingError`, only before serving began, as `load-failed` — the `embedding-failed` fallback.

#### Inside `vkb open`

**Nothing inside a `vkb open` that holds the model reads the record.** Finding its own child by reading
the record it wrote is an indirection that can only ever be wrong, so:

- the served search builds its dense side from the child directly (`densePortFactoryForRunningChild`);
- a coverage run from the page takes its own from the same child (`densePortLookupFor` — a factory of
  its own, so a search and a coverage run do not evict each other's memo);
- a sync, an index rebuild and a label commit started from the page are handed the child's embedder
  through `SyncOptions.embedder` and `RebuildOptions.embedder`.

A `vkb open` that found the slot held by another process hands those same places an embedder that
reaches the holder through its record on every call (`embedderReusingTheSlotHolder`).

**The served search never writes.** A corpus with no index gets a 503 naming `vkb index`. The index is
reloaded on a key of **size and mtime** over `bm25.json`, `expansion.json` and the three dense files
(`lib/ui/server/SearchOperation.ts`) — another of the three accepted clock exceptions, since these are
files vkb wrote minutes ago — and that key buys object *identity* as well as freshness, which is what
lets the dense port be memoised on the index it was handed. A rebuilt store is a new object, so nothing
has to be restarted. `embedding_model` itself, like every config key, is read once when `vkb open`
starts, so changing the model takes a restart.

**The page does not ask for hybrid; the server decides.** The Search tab gets the fused ranking
whenever `vkb open` has a model — its own child or another holder's — and the store is current;
otherwise it gets the lexical ranking and the reason, exactly as a terminal search does.
`cli/open/OpenCommand.denseStore.spec.ts` pins that the served search and `vkb search` say the
same word about the store. The tab has worked this way since it was written, which is why the CLI's
promotion of fusion to the default on 2026-09-17 changed nothing about it — it is the terminal that
came into line with the page, rather than the other way round.

### `vkb embed`

`cli/embed/EmbedCommand.ts` is `vkb embed install`, `vkb embed status` and `vkb embed serve`, and
`install` is the **only network action in the tool**.

**Runtime never touches the network.** Every server vkb starts is spawned `--offline`, so a model that
is not on disk raises `MissingEmbeddingModelError` instead of being fetched mid-search. `install`
downloads a URL pinned to a Hugging Face **revision commit hash** rather than a branch, refuses anything
whose SHA-256 is not the one the model table records, and leaves neither the file nor a partial behind
on a mismatch. A branch pointer is a promise about the newest file; the table's hash is a claim about
one specific file, and a wrong GGUF loads and embeds perfectly happily — which is why the refusal
rather than the download is what `cli/embed/EmbedCommand.spec.ts` pins. A model whose URL or digest
could not be confirmed against the Hugging Face API carries neither, and nothing may download it.

`status` reads and probes: where `llama-server` is or how to install it, the configured model, the
models directory, each model with its installed size, and what holds each model's slot — which
command, by pid, serving or still starting. Like every reader it never writes a record, and reports a
stale one instead of deleting it. `serve` is the holder described above.

**Neither `install` nor `status` requires a working directory** — `serve` does, only to learn which
model the corpus configures. A GGUF lives beside the private per-project config, so it is machine state
several corpora share, and `setup.sh` step 5 offers the download before any corpus exists. What a corpus
still decides is read through `HAS_CONFIG`: outside one, an unnamed `install` falls back to this build's
default and `status` prints **no** configured-model line, because `none` there would report a decision
nobody was asked to make.

The per-corpus half of that decision is a question `vkb init` asks — after the tooling step, and only
when both `llama-server` and the default model's GGUF are already on the machine, because an offer to
enable a feature that would then need a 639 MB download is a question with no yes in it. The question
and what a `y` writes are in [`reference.md`](./reference.md).

### What `vkb status` says about the store

`vkb status`, `vkb sync` and `vkb open`'s Quality tab print one dense-index line, from
`denseIndexNotice` in `cli/status/CorpusNotices.ts`. It is silent on a corpus that has not opted in.

| State | Line |
|---|---|
| `unknown-model` | the configured model is not one vkb has — `vkb config set embedding_model <model>` |
| `tool-missing` | not built, `llama-server` is not installed — the install hint |
| `model-missing` | not built, the model is not downloaded — `vkb embed install <model>` |
| `not-built` | not built for this index, a search falls back — `vkb index` |
| `built` | `built — N of M chunks (<model>)` |

This notice checks in a different order from `densePortFor` — tool and model **before** the store —
and does not split missing from stale: both read "not built for this index". A store is only ever
counted when it is current, so `N of M` does not show a partial store.

### `vkb coverage`

`vkb coverage [<file>] [--en <file>] [--nl <file>] [--lexical]` reads a draft as a set of queries, which
makes it the one command that takes a path **inside** the output directory. The dense side takes part
**by default**, as in `vkb search` and since the same date — or, in `vkb open`'s Coverage tab, when
its hybrid toggle is on, which it is by
default whenever the model is ready; `--lexical` searches every section lexically, and `--hybrid` is
accepted here too and changes no ranking. The flags are in the root
[`reference.md`](./reference.md).

**The file is a query, never a source.** Every candidate is materialised out of the BM25 index, which
has never held anything under the output directory, so a deliverable can neither cite itself nor find
the one written beside it. `lib/knowledge/search/Coverage.ts` takes the draft **as a string** and opens
no file, which is what makes that a property rather than a promise; `cli/coverage/CoverageCommand.spec.ts`
is where it is asserted.

**`--not-near` is refused without `--category`**: unscoped it names most of a 250-document corpus on any
draft, which reads as a defect in the draft and is a fact about the corpus.

**Each section is asked two different ways.** The draft is segmented by
`lib/knowledge/search/util/DraftSegmentUtil.ts`, and each section is one search with a deliberate
asymmetry the rest of the tool has no use for:

| Side | Is given | Because |
|---|---|---|
| lexical | the section's `TERMS_PER_SECTION_QUERY` 15 highest-scoring tf-idf terms | a BM25 query of four hundred words is a query about nothing in particular |
| dense | the section *as written*, through `denseQueryTextOverride` | a bag of fifteen terms is exactly the shape a sentence model has nothing to say about |

That option exists for this one caller; every other gives one text to both, which is what a search is.
Sections pool `DEFAULT_POOL_DEPTH` 20 hits and report `DEFAULT_CANDIDATES_PER_SECTION` 5 candidates,
deduplicated by document keeping the best rank, each with its `rank` and `matchedRankers` and never a
score. "Cited" is judged against the **draft as a whole**. **Every section's text is embedded in one
call** before the first search, and a failure there makes the whole report lexical rather than ranking
some sections one way and some another.

**The ranking here is reliability-blind, and every row states the rating.** `hybridSearch` is asked with
`reliabilityWeighting: false`, the only place in vkb that asks for it: the check exists to find what a
draft missed, and a document somebody rated low is precisely the one it must not quietly demote out of
the pool. The stars are on the row instead, and nothing here says what they ought to mean.

**A draft may be given once per language** — the deliverable and its translation — and is then read as
one draft whose every section is asked in both, because a corpus written half in Dutch and half in
English answers a Dutch draft with its Dutch half.

- **Pairing.** `DraftSegmentUtil.pairVersions` pairs the versions on their **heading skeleton** —
  whether text precedes the first heading, and the level of every heading, never the heading text,
  which a translation changes by design. A mismatch is refused, naming the first difference. Under one
  heading, equal section counts pair by position (`pairing: "section"`) and unequal ones join that
  heading's text into one section per version (`"heading"`), which is expected: a translation is seldom
  exactly as long as its original.
- **Searching.** Each paired section is one hybrid search with every version's terms and text as
  phrasings tagged with their language, plus, when two or more versions have text there, one search per
  version as that language's own ranking. Those rankings feed the per-language reservation, so a
  section may number more than `--per-section` candidates, and they are the pools `--not-near` unions.
  The single embedding call carries every version's text, so a second language costs no second model
  load. A citation in either version is a citation.
- **Refusals.** A language flag given twice and two versions that are one file by real path (the
  command's), and two versions in one language (`lib/knowledge/search/Coverage.ts`'s).
- **`--json`** adds `versions` (`language`, `file`, `sectionCount`), each section's `pairing` and its
  per-version `heading`, `excerpt`, `characters` and `startLine`, and each candidate's
  `matchedLanguages`, `status` and `confidential`; with one version the output is byte-identical to a
  single draft's. A candidate found through a card carries no snippet — search's one rule about cards.

The command's closing line says the rows are candidates and not findings, which is the sentence that
keeps it inside the rule that vkb authors no interpretation.

### One multilingual model

**One multilingual model in a shared space, not one model per language.** The corpus this was built for
is Dutch-majority with English documents and English-speaking readers, so routing Dutch text to a
Dutch-only model and English to an English one is the obvious design — and it loses on every axis that
matters here:

- **The specialist is worse at Dutch.** On MTEB-NL's retrieval task (arXiv 2509.12340) the
  Dutch-specialised `e5-large-trm-nl` scores **58.2** against `multilingual-e5-large-instruct`'s
  **61.4** and `bge-m3`'s **60.0** — before a single routing error.
- **The modal query is cross-lingual** — an English question against a Dutch slide — which two spaces
  cannot answer without translation and a shared space answers natively.
- **A short query has no language to route on.** A two-word query of loanwords is undetectable, and the
  per-language BM25 split in [`decisions.md`](./decisions.md) was withdrawn on the finding that the
  words people search a mixed corpus for *are* the shared loanwords.
- **Two spaces need an allocation merge across two populations**, the other half of what that same entry
  withdrew.

What the specialist's strength buys is bought more cheaply by a query-side instruction naming both
languages, which is what the default model's query prefix is.

### Why fusion is the default (since 2026-09-17)

It was a flag from 2026-09-09 because the quality difference was **unmeasured**. It was measured on
2026-09-17, on a live corpus — 420 documents, 33 questions the reviewer wrote and judged, facts by
grepping the extractions and topics by folder. **Unjudged documents count as not relevant, so every
number is a floor.**

| Arm | nDCG@10 | MRR | Recall@20 |
|---|---|---|---|
| BM25 alone | 0.69 | 0.70 | 0.84 |
| Dense alone (`--embedding-only`) | 0.72 | 0.81 | 0.80 |
| Fusion | **0.76** | **0.84** | **0.89** |
| Fusion, asked in both languages (`--nl` and `--en`) | **0.81** | **0.88** | **0.90** |

Per question rather than in aggregate: fusion beat BM25 on 14 and lost on 8, and beat dense alone 18
to 5. **Asking in both languages is fusion's gain and not the model's.** On the 18 questions that had
a second phrasing, the second one helped the fused ranking 8 times to 4 — and *hurt* the dense ranker
on its own, 2 to 8. A phrasing the model does not need is still a phrasing BM25 does.

The **card weight of 2.5** was measured the same day against 1, 1.5 and 4: 1.5 through 4 are flat,
and 1 is clearly worse (BM25 wins 16 to 6 at that weight), so 2.5 stays. Removing cards from the
search altogether cost 0.18 nDCG, which is the size of the case for writing them.

**Say what this reading is.** [`design/dense-retrieval.md`](./design/dense-retrieval.md) §3.2 sets 30
judged questions as the veto set — the number below which an arm may be ruled *out* — and 100 as the
floor for reading a gate. 33 clears the first and not the second. The owner promoted fusion on that
reading, deliberately: **no gate in §5 was met**, and none of these numbers belongs in those tables.
What the promotion rests on is a veto set that did not veto and a consistent per-question margin.

What changed is `vkb search` and `vkb coverage` at a terminal, and nothing else. The browser was
never a reason: the page that used to rank in the browser carried a copy of `search()`
and could not have carried dense retrieval at any price, and `vkb open`'s page has asked the server —
which already fuses — since it replaced it. `lib/knowledge/search/Hybrid.ts` made the promotion
cheap, as it was built to: the no-dense path *calls* `searchMany`, so `--lexical` is
byte-identical to the un-flagged command of the day before, and the `--json` key set was already
identical either way. No batch agent searches at all
([`skill/batch-processing.md`](../skill/batch-processing.md)): `vkb search` rebuilds the shared index in
place whenever a sibling's card is newer than it, and a fan-out would pay a cold model load per agent
besides. The withdrawn opt-in decision is in [`decisions.md`](./decisions.md).

### Evaluation status

Dense retrieval shipped on 2026-09-09 — the store, the fusion, `vkb coverage`, `vkb embed`,
the long-lived process that holds the model (`vkb embed serve` since 2026-09-12, and `vkb open` beside
its page) and the evaluation harness. One question has been answered since, on 33 judged questions on
2026-09-17: fusion beats either ranker alone, which is what promoted it to the default above. The
rest is still **pending**:

- the model has not been chosen by measurement;
- the fusion constant is the shipped `RECIPROCAL_RANK_CONSTANT`;
- the quantisation has not been checked against float32.

[`design/dense-retrieval.md`](./design/dense-retrieval.md) is the design of record, says exactly that in
its status line, and carries the protocol, the gates and the tables to fill. Nothing about the tool
waits on it — `embedding_model` is `none` by default, and a corpus that never set one pays nothing
for the default — but **no claim about retrieval *quality* beyond that one reading may be
made until those tables have numbers**, and the reading itself is below the protocol's 100-question
floor for a gate.

The harness is `lib/tooling/dev/RetrievalEval.ts` and `lib/tooling/dev/RetrievalEvalSet.ts`: the arms,
the metrics and the accreting judgment pool. It is in `lib/tooling/dev/` and nothing that ships imports
it, because a measurement taken a handful of times a year must not become a shipped command with a JSON
contract. Its dense arms take a ranker through an injectable factory. The one a command line gets,
`withDenseRankerFactory`, opens **one** embedding session for the whole run — whatever server already
holds the model, or a single `llama-server` child — and ranks with a *reference* implementation:
brute-force cosine over float32 vectors of whole chunks, where the shipped store keeps int8 parts. So a
table filled from it answers the fusion questions and not the quantisation one. The spec injects a fake
embedder through the same seam and needs neither the binary nor a GGUF.

## Rules and invariants

- **Embeddings are opt-in per corpus and are one more ranked list, never a second scoring system.**
- A fused hit publishes `rank` and **no** `score` — not zero, and not the fusion's own number under that
  name.
- **A search never writes.** A stale store makes the fusion fall back to lexical; `ensureDenseIndex` has
  exactly the callers `ensureExpansionTable` has, and `vkb search` is never one of them.
- **No failure of this stage is a throw**, and that guarantee is the stage's, not each caller's.
- **No mtime decides anything** in the store. Staleness is the `(parent key, textSha256)` set difference,
  compared in both directions.
- **The dense list is never weighted by a reliability rating.** No similarity is multiplied by one; the
  rating acts in the fusion, once per document, exactly as it does on the lexical list — and a
  rating-only edit rewrites the manifest and embeds nothing.
- **A failed embedding call makes the whole answer lexical** — never a ranking fused from some of the
  dense lists.
- Nothing is written until every missing vector is in hand; the manifest is renamed into place after the
  other two files, and it is the only file a reader opens first.
- Every embedding server is spawned `--offline`. `vkb embed install` is the single command that downloads
  anything, against a pinned revision and a recorded SHA-256.
- A reader never writes an `EmbeddingServerRecord` and never deletes a stale one.
- No claim about retrieval quality may be made until the tables in
  [`design/dense-retrieval.md`](./design/dense-retrieval.md) have numbers.

## Rejected alternatives

Each of these is an entry in [`decisions.md`](./decisions.md), with the reasoning that decided it.

- **The digest-keyed dense store is not the content-hash fragment cache this file rejected, and the
  distinction is the one that entry named (2026-09-09).** That cache saved 30 ms of a 13 200 ms graph
  build — 0.2% — and bought a staleness surface with it. Here the cached thing **is** the cost:
  embedding 7 000 chunks is minutes on a loaded model, and a cache miss is a re-embed rather than a wrong
  answer. A fast rebuild with a cheap cache is where a staleness surface is not worth having, and this is
  the opposite corner.
- **Score fusion between BM25 and dense similarity — rejected 2026-09-09, and deliberately not even
  measured.** A convex combination needs a weight, and a weight has to be tuned against a population and
  re-tuned whenever the model changes. A 0.03 margin on a hand-written set of a hundred questions could
  not overturn the finding it would be arguing against, and an arm that cannot ship is not worth its wall
  clock.
- **Hybrid as the default ranking — rejected for now, 2026-09-09; it is a flag.** The browser half of that
  reason went with the dashboard; the measurement half stands.
- **One embedding model per language — rejected 2026-09-09, on four counts and a precedent.**
- **An idle-timeout embedding daemon — rejected 2026-09-09 in favour of an explicit long-lived process**,
  which is `vkb embed serve` today, or `vkb open` beside its page. A query starting a process nobody asked
  for breaks the rule the retrieval design rests on.
- **Embedding the rendered page, and VLM captioning of figures — considered and not built, 2026-09-09.** A
  chart-only slide has no text layer; what closed that gap instead is an authored description, written
  once per picture into the picture store and spliced into the joined text at every placement, which is
  [`pictures.md`](./pictures.md). It was the card's own `images` field when this was written, and that map
  is retired — the gap is closed the same way either way, by a person's reading rather than by a model's.
- **A Python ONNX runtime in the shared venv, and an npm native dependency, as the embedding engine — both
  rejected 2026-09-09, in favour of llama.cpp as an external binary.** Both make the engine *vkb's*
  problem rather than the machine's.

## Related

- [`search.md`](./search.md) — the BM25 half, the chunks this store embeds parts of, and the reciprocal
  rank fusion dense retrieval joins.
- [`design/dense-retrieval.md`](./design/dense-retrieval.md) — the design of record: the protocol, the
  gates and the tables phase 2 has to fill.
- [`ui.md`](./ui.md) — the server that holds the model, and its security posture.
- [`reference.md`](./reference.md) — the `vkb search`, `vkb open`, `vkb embed` and `vkb coverage`
  flags, and the install-time dense-retrieval question.
- `lib/constants/CorpusDefaults.ts` — where `embedding_model` and its `none` default are declared,
  alongside every other `.vkb/config.json` key.
- [`decisions.md`](./decisions.md) and [`backlog.md`](./backlog.md).
