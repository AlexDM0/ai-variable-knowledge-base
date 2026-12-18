# Search

vkb keeps **one population and one ranking**. A compact BM25 index — `index/bm25.json` inside the
working directory — is built over the chunks of every extraction and every summary card, and every
score in an answer was produced against that one population, so two scores can be compared wherever
they land. Summary cards weigh 2.5×, full text 1× — and a card *ranks* its document without ever being
shown: no hit quotes a card or names one. The on-disk format is **v23**
(`INDEX_FORMAT_VERSION` in `lib/knowledge/search/Bm25.ts`), and an index written under an older
number is rebuilt rather than answered out of. Dense retrieval is not a second scoring system: a
corpus that opts in gets one more *ranked list* fused into the same ranking, and that half is
[`dense-retrieval.md`](./dense-retrieval.md). Neither is source reliability: a person's rating of a
document reorders the ranked list and touches no score, which is *Source reliability* below and
[`labels.md`](./labels.md) for where a rating is written.

## How it works

### Building the index

![How the index is built](./images/index-build.png)

`buildIndex` in `lib/knowledge/search/Bm25.ts` walks two trees and nothing else: the document
folders under `_extracted/` — an archived `previous.v<N>.txt` sits inside its document's folder, so
the walk yields documents and has no archive to skip — and the summary cards under the summaries
tree. Output documents are deliberately not indexed — search returns corpus evidence,
never previously generated artifacts.

Two more things are left out of both walks, and neither is a label's doing. **A document the
manifest records as deleted is indexed nowhere**, its text and a card resting only on it alike: its
folder can outlive it — `py/sync.py` leaves `_extracted/` alone on a deletion, and `vkb sync` holds
the card and folder of a deletion paired as a possible move + edit until `vkb new --done` — and
kept must not mean searchable; the measured failure is the card of a document deleted three weeks
earlier coming back at rank 1 for its own subject. And **an unfilled card contributes no chunk**
(`isStubCard`: `purpose` or `keyPoints` still empty), though it still stamps its document's status
and confidentiality. The dense store takes its chunks from this builder, so it follows both.

Both walks are filtered by the source labels, and the filters exist for a reason worth not
deleting: `py/sync.py` drops ignored documents from the manifest and `py/extract.py` never extracts
them, so straight after a sync there is nothing to skip. The filters are the second line, covering
the three states a corpus is genuinely found in — a `labels.json` edited by hand (or from `vkb open`'s Labels tab)
with no sync since, a card a human wrote citing a source that has since been ignored, and any
command run before the next sync. An extraction left on disk by a run that predates the label is
still a full copy of the document's text, and search reads files rather than labels.

**Since v23 the on-disk format also keeps a card chunk's cited anchors out of its text.**
`searchableTextOf` (`lib/knowledge/card/CardRender.ts`) strips "slide 12", "dia 12" and "pagina's
3-5" out of the title, the purpose and the key points alike, so `slide`, `dia` and a bare page number
stop being tokens of the one chunk weighted 2.5 — the argument that kept a card image's `kind` out of
the index, two formats over: English scaffolding with a high IDF in a Dutch corpus. Image references
are stripped **before** anchors: an `[image: page12-map]` id reads to the anchor pattern as
"page 12", so the other order cuts one in half.

**Only a citation that resolves in the document's own anchor universe is stripped.**
`resolvedAnchorCitationsIn` (`lib/knowledge/card/CardAnchorCitations.ts`) is the predicate, and
`buildIndex` reads each document's `anchorUniverseOfExtraction` while its text is open — the same
reading `vkb lint` makes — so the card and the document are judged together. That is what stops
"pagina's 2024" losing its year to a page-number match, and what stops a key point citing another
deck's slide 40 putting `slide 40` on *this* document's hit. One predicate behind both the strip and
the naming is the point: a citation deleted from the chunk is exactly one whose anchors may reach a
hit, so a key point's tokens are its chunk's tokens and an anchor on a hit is somewhere
`vkb context --anchor` can go. With no document at hand — `searchableTextOf` called without a
universe — a stated bound applies instead, `MOST_UNITS_A_DOCUMENT_IS_ASSUMED_TO_HAVE` (999), which
is the no-document fallback and unreachable in production: every reader on the index path records
each document's universe while its text is open and hands over one that resolves nothing for a card
its walk never reached. **The
lint keeps the wide reading**, because it reports rather than deletes: an unresolved citation stays
in the prose, where a reader wrote it, and stays a finding, where a person can settle it.

**The strip has exactly one owner, and it runs after the fold.** `proseUnitsOf`
(`lib/knowledge/card/CardRender.ts`) splits the prose into units and folds each unit's wrapped lines
onto one line **before** anything is stripped; `searchableTextOf` strips per unit and emits the units
blank-line separated; `bulletTextOf` only removes the marker. The order is what makes a citation
split across a wrap — `"…op pagina\n  4 van het rapport"` — stripped everywhere rather than invisible
to every stripper and then re-formed by the one consumer that folded, which put `pagina 4` into a
dense vector and into no chunk. `HORIZONTAL_GAP` stays, so the gap inside a citation still never
crosses a line; the fold is what removes the line. Numbered items (`1.`, `1)`, at most two digits so
a wrapped `2024.` stays a continuation) are bullets too, under one shared marker rule.

Emitting the units that way is also what lets `lib/pipeline/DenseIndex.ts` re-split the chunk text
**exactly** — every dense part is a slice of the chunk, and that is pinned — so `cardPartTexts`
strips nothing of its own: there is no second stripper that could see a different set of characters,
and only `searchableTextOf` knows the anchor universe and can tell a citation from a year.

A document's universe is looked up by `anchorUniverseKeyOf` (`lib/content/extraction/Anchors.ts`),
the one spelling rule the card lint, `buildIndex` and the evaluation harness share, so `Slide 12` and
`slide 12` resolve alike and two paths differing only in case get one answer. **One limit is stated
rather than hidden**: the lint scans the *rendered* card, unfolded, so it sees no citation inside a
wrap where the index now does. That is safe in the one direction that matters — what the index
deletes always resolves, and a resolving citation is one the lint would have passed in silence.

What the stripped citations named reaches a reader on the hit instead, as `matchedKeyPointAnchors`.
The chunk carries `anchoredKeyPoints` — per key point that cites one, its anchors and its own tokens,
tokenized in the same pass with the same stopword list as the chunk it is part of, so "a query token
that scored on this chunk" and "a token this key point carries" are two readings of one vocabulary.
It is a second reading of the one chunk stored beside it rather than a split: a card is one chunk at
weight 2.5 and stays one, because splitting it would change what it ranks. **Anchors and tokens,
never text** — `lib/knowledge/search/Bm25.cardAnchors.spec.ts` pins the prose's absence rather than
trusting it, since nothing in the code would notice a key point's sentence being added.

**Since v22 the text a document contributes is the join, not `text.txt`.** `buildIndex` asks
`fullTextStructureOf` (`lib/content/extraction/FullText.ts`) for each document, which is the file a
reader of the corpus reads — so a writer cannot be searching one text and quoting another. It takes
the join as a **structure** rather than re-parsing the rendered `full.txt`: the same function
produces the text and the blocks, so the two cannot disagree, and a parser would have to guess at a
body line beginning `[[`, which a comment or a description may perfectly well contain. The
document's own text reaches the chunker unchanged, so every extraction chunk is byte-identical to
what earlier formats cut.

**Each fenced block of the join is one more chunk**, under the anchor of the unit it sits on and at
weight **1** — a reviewer's comment, a chart's plotted values, a tracked deletion, a PDF's links and
outline, a Word document's headers and footers, and a picture description. A picture block's chunk
carries `image: <the picture's twelve-hex label>`. Four blocks contribute **no** chunk: the
`recurring ornament` marker, the `not yet described` marker, the `links · N omitted` notice, and a
description a verification pass rejected as `unsound` — the first three carry no claim at all, and
the fourth is a reading somebody has already disowned, spliced so a reader can see what was rejected
and never ranked on.

**No fence word is a token.** A block's text is its body alone, so `picture`, `chart`, `crop`,
`ornament`, `verified`, `vkb` and the label never enter the vocabulary. That is the same rule that
kept a card image's `kind` out of the index one format earlier, and it matters for the same reason:
each of those is an English literal, which in a Dutch corpus carries a high inverse document
frequency and would rank every described picture first for any query containing the word.
`lib/knowledge/search/Bm25.pictures.spec.ts` pins it over a Dutch fixture whose prose writes none of
them.

**`SearchOptions.excludeImageChunks`** drops every chunk carrying `image` from the scan. False by
default, and true for exactly one caller — `lib/publish/copilot/Brief.ts`, because descriptions never
cross the export boundary. It is applied in `scoreQuery`, before the arithmetic, so `search`,
`searchMany` and the lexical half of `hybridSearch` all honour it and an excluded document is not
counted in `documentMatchCount` either.

**A document becomes chunks by its own structure.** `chunkExtraction` in
`lib/content/extraction/Text.ts` splits on the extractor's markers: one chunk per `=== Slide N ===`,
one anchor per `=== Sheet: name ===` (a sheet is routinely far larger than a slide, so it is still
split into ±1500-character groups that all keep the sheet anchor), one per form-feed-separated page,
and otherwise paragraph groups of ±`MAX_CHUNK_CHARS`, which is **1500** in that file. A single group
gets the empty anchor. Every extraction chunk weighs **1**.

**A card is one chunk at weight 2.5**, and the text is `searchableTextOf` rather than the JSON file:
indexing the file itself would put JSON punctuation and field names into both the tokens and the
snippets a user reads. A card is indexed under its primary *source* document — only among the
sources the labels allow, because a chunk's `doc` is the document identity the whole search layer
answers with, and taking the first source verbatim meant a bundled card whose ignored document
merely happened to be listed first handed an ignored path back to every caller as a first-class,
searchable document. Source paths are normalised to NFC on both walks, because a card whose source
is spelled NFD is the *same* document.

**A join block weighs 1 and not 2.5**, and the grain is the whole reason: a block is one anchor's
evidence at the same grain as the extraction chunk beside it — what one picture shows, what one
reviewer wrote at one place, the values one chart plots — so a hit says `deck.pptx, slide 7` and
points at the rendered page, while 2.5 stays reserved for a reading of the whole document. A
description is short and dense, so length normalisation already favours it without any help from the
weight. A **chart-only slide gets its first searchable text this way**, because `chunkExtraction`
emits no chunk where there is no text.

That last property is what the card's `images` entries bought between v18 and v20, when a picture's
reading was a field of the card: each entry was its own chunk at weight 1, anchored where the reader
said the picture sat, deliberately kept out of `searchableTextOf` so the same words could not also
score at 2.5 and let the card hit outrank the anchored one that can cite the page. **The field is
retired** and the join is what supplies those chunks now — a picture is described once per picture
rather than once per card that places it, and the description reaches the reader as part of the
document's own text ([`cards.md`](./cards.md), [`pictures.md`](./pictures.md)). One thing the field
left behind on purpose: `searchableTextOf` still runs a card's prose through
`withoutImageReferences`, because a card written before the retirement can still carry an
`[image: slide-7-revenue-chart]` citation, and the tokenizer splits on non-alphanumerics — so
without the strip that card's chunk gains `image`, `revenue` and `chart` as ordinary vocabulary.

**The chunk key is `doc#anchor#ordinal`.** An anchor was never unique inside a document and a
spreadsheet is where that stops being pedantry — the sheet groups of one worksheet all carry
`sheet <name>` — so fusing on `doc + anchor` merged two distinct chunks into one hit and the loser's
snippet disappeared. The ordinal numbers the chunk within its (document, anchor) group and is
counted at build time, because a reader would have to walk the whole index to derive it.

The index's top-level statistics are `documentCount`, `averageDocumentLength` and
`documentFrequencies`. Document frequency is counted per **distinct document**, not per chunk: one large deck split into
many chunks must not deflate the IDF of its recurring terms. `averageDocumentLength` is averaged
over chunks, because it is the length a chunk's `tokenCount` is normalized against. Each chunk keeps
a snippet of its first 350 characters for display.

**Every chunk records `textSha256`**, the digest of the text it was tokenized from — header-free and
model-free, hashed before anything is done to the text, so two chunks whose text is identical (the
same boilerplate slide in two decks) carry the same digest. The index keeps term frequencies and
throws the text away, so without the digest there is no way for anything downstream to ask whether a
chunk still says what it said: a card edited under the unchanged key `doc#card#0` is a different
chunk with the same name, and a reader comparing key sets would call it unchanged. It arrives with
an optional `onChunks` sink on `buildIndex`, called once **after** the write with every chunk *and*
its text (`EnumeratedChunk`), so a second derived artifact takes the corpus from the builder rather
than re-walking `_extracted/` and the summaries tree with its own copy of the label filters. A sink
rather than a return value, and once rather than per chunk, because returning the texts would make
every caller pay for a second copy of the corpus in memory and calling per chunk would put a
consumer's code inside the read phase.

**Every chunk also carries `reliability`**, the rating `lib/corpus/SourceLabels.ts` resolves for its
document, stamped at build time because the labels file is already open there and a search must not
stat the corpus to rank a result. It is **not** folded into `weight`: `weight` scales a BM25 score,
and scaling a score would make a rating's effect a property of the query — the rating acts on the
*rank* instead, below. **One rating per `doc`**: a card chunk is indexed under the card's primary
source and every block of a document's join under that document, so a hit, its card and
`vkb doc` cannot disagree; a card naming no allowed document falls back to its own path, which
resolves like any other path.

`bm25.json` is written temp-then-rename through `writeFileAtomically`
(`lib/platform/AtomicFile.ts`), as `index/expansion.json` and the dense store's three files
are: `Bun.write` truncates first, and a reader during a sync saw a file that was momentarily short.

### Tokens and stopwords

The tokenizer is `lib/content/language/Tokenize.ts` and there is exactly one of it. It normalises to
NFKD, strips combining marks, splits on every non-alphanumeric run, keeps words of
`MINIMUM_TOKEN_CHARS` 2 to `MAXIMUM_TOKEN_CHARS` 40, drops stopwords, and only then lower-cases.
Stopwords are a required argument rather than an optional one: a caller that forgets them does not
get slightly noisier results, it gets a *different* index from the one the rest of the tool built,
and nothing would say so.

**Tokenization drops the function words of every language the corpus holds**, not only of the one
`content_language` names. `buildIndex` collects the languages its documents are written in and drops
the function words of all of them (`stopwordsForLanguagesPresent`), recording the list in
`index.stopwords` so a query is tokenized identically; `queryTokensFor` is the one way to tokenize
against an index. A word that is a stopword in one language and content in the other otherwise
survives — and is then *rare*, because only the minority-language documents contain it. In a corpus
of fifty documents of which five are English, `the` has a document frequency of 5 and an IDF of
2.21, above anything the query was actually about, so those five documents are the answer to
`the budget`, ranked by their article. The same un-stripped words inflate those documents' token
counts, so the length normalization reads them as long and penalizes them on every query that
*doesn't* name an article. One document is enough for a language to contribute its pack: "`the` is
an article" is a fact about the language, not a statistic about the corpus.

**Stopwords are matched case-sensitively, before the lower-casing** (`stopwordFormsOf` — `the` and
`The` are function words, `THE` is not), and that is what makes the union affordable. Lower-casing
first made `IT`, `AS`, `CAN`, `OM` and `PER` into function words and deleted them: on the real
corpus `vkb search "IT"` returned nothing while the term was in 124 of 279 documents.
Residue is 6 documents of 279 carrying a shouted `THE`, reachable only by an all-capital query.
`lib/knowledge/glossary/Glossary.ts` reached the same conclusion about the same words from the other
direction; read its comment beside `stopwordFormsOf`. The tokenizer still emits lower case, so only
the decision is case-sensitive, and a surviving `IT` and a lower-case `it` are one term.

What over-stripping remains is genuine: an English corpus containing Dutch stops matching lower-case
`van`, `door`, `men`, `die`, `over`, `per`, `tot`, `heel`, `al`. Only languages actually present
contribute, and only ones vkb ships a pack for: a monolingual corpus tokenizes exactly as it did
before this existed, and a German document in a Dutch corpus adds nothing rather than falling back
to English. The packs themselves are [`glossary-and-language.md`](./glossary-and-language.md).

A document's language is its card's `language` — but only from a card about **one** document, and
only when the cards about it agree, because a bundled card states one language for a bundle and says
nothing about which of its sources is in which, and two cards claiming one document in two languages
is a corpus problem rather than a tie to break by walk order. Failing that it is the sidecar's
*confident* detection, then `content_language`, which is the right answer for a sheet of figures.
Region subtags fold (`nl-NL` → `nl`).

### One population

BM25 statistics — the document frequencies behind IDF, the document count and the average document
length — are counted over the corpus and nothing else. That was not always true.

**The second population is gone, and its measurement is the reason to keep it that way.** A second
collection of synthesized graph entities was indexed alongside the corpus. Statistics were per
collection because an entity a card states must not re-rank a document; what took a measurement is
that separate statistics also make the two sets of *scores* incomparable. IDF is a statement about
the population a term was counted in, and on the real corpus the graph population was **1 785 nodes
against 250 documents**, so the same term scored as far rarer among entities — `klant` **3.4×**,
`team` **4.7×**, `alleen` **87×** — with the skew worst for the terms most central to the corpus.
Merged, an entity took rank 1 for **80%** of that corpus's own glossary terms and **16% of queries
returned no document at all**; a search for one regulator's abbreviation answered with eight entities and no source
document. Two sections were the fix; one population is what actually settled it.

**Languages were a statistics axis for one day and are not one now.** The split, its 8-document
floor, the proportional-allocation merge and the guaranteed slot were all implemented, then measured
against the real 279-document corpus (243 nl, 36 en) and removed. Three findings, in the order they
matter: the failure the split was built for is a *tokenizer* failure the union closes and the split
cannot (below the floor the minority language folds into the default, where `the` is at its rarest);
two populations cannot be sorted together, so the allocation merge put the majority language at
ranks 1, 3, 5 scoring 6–9 and the minority at 2, 4, 6 scoring 0.4–2.3 on every cross-language query;
and the words people search a mixed corpus for are the shared loanwords (budget, data, strategy,
customer, roadmap), which two populations give two IDFs and no honest way to merge. Do not
re-propose it without reading `ChunkLanguage` in `lib/knowledge/search/Bm25.ts`.

The rule that survives both episodes is one sentence: **two populations cannot be sorted together**,
so vkb keeps exactly one. So `--top N` is the N best documents, any two scores in an answer are
comparable, and a document's language is kept for what it turned out to be good for: choosing the
tokenizer, labelling a hit, and filling in the card's `language` field.

### Answering a query

![The query path](./images/search-query-path.png)

A query is tokenized with exactly the list the index records, expanded into weighted tokens, scored
chunk by chunk, capped per document, reordered by the documents' reliability ratings, and only then
cut to a limit. The reorder is the identity on a corpus that has rated nothing, and it is *Source
reliability* below.

The arithmetic is `lib/knowledge/search/util/Bm25Util.ts`, which knows nothing about a corpus.
Term-frequency saturation `BM25_K1` is **1.5** and document-length normalization `BM25_B` is
**0.75**. IDF is `log(1 + (documentCount − documentFrequency + 0.5) / (documentFrequency + 0.5))`;
the `+ 0.5` on both sides and the `1 +` outside the logarithm are BM25's probabilistic smoothing,
and they keep the value defined and non-negative at the two ends a corpus reaches — a term in **no**
document and a term in **every** one, which without the `1 +` would take the logarithm of a number
below 1 and score the document negatively for containing a word everybody uses.

Each term's contribution is multiplied by its query token's **weight** before it is summed — the
whole of the change expansion made to the arithmetic — and the chunk's own weight multiplies the
finished score, which is where the card's 2.5 and the extraction chunk's and the join block's 1 are applied
(`scoreQuery`, `lib/knowledge/search/Bm25.ts`).

**Three chunks per document, and the number lives in one place.**
`capChunksPerDocument` in `lib/knowledge/search/Bm25.ts` sorts by score and takes at most **3**
chunks of any one document before the limit. It is a measurement about this corpus, not a rule of
BM25: one rich deck legitimately scores in twenty of its own chunks, and a section that served all
twenty answered the query with a single document. It is exported so `search`, `searchMany` and the
fused path all select through one rule, and neither restates the number.

**The default limit is 12** — `DEFAULT_SEARCH_RESULT_LIMIT` in `lib/knowledge/search/Bm25.ts`,
exported because the hybrid ranking in `lib/knowledge/search/Hybrid.ts` and the help text
`cli/Main.ts` renders have to use the same number, since a surface showing a different count than
`vkb search` reads as the two disagreeing about the corpus. `--top` is gated
twice: `wholeCountOr` in `lib/knowledge/search/util/Bm25Util.ts` takes anything that is not a
positive integer as unspecified (`Number.isFinite(x) && x > 0` was the first version and let `2.5`
through, which then sliced an array to an unpredictable length), and `cli/search/SearchCommand.ts`
refuses it outright at the CLI boundary rather than quietly serving twelve.

`search()` gives back `{documents, documentMatchCount, expansions}` — no `entities`, no
`ChunkCollection`, no per-chunk `collection`, no `statisticsPerGroup`. The flags themselves are the
[`reference.md`](./reference.md), the command reference.

### Query expansion

**A query is widened before it is scored, and every addition weighs less than a literal.** BM25
matches tokens, so a Dutch business corpus fails a reader constantly in ways that have nothing to do
with ranking: `klanten` scores nothing against an index holding `klant`, `kostenoverzicht` nothing
against one holding `kosten` and `overzicht`, and `AVG` nothing against the deck that only ever
writes *Algemene Verordening Gegevensbescherming*.

Three sources at three fixed weights, all in `lib/knowledge/search/util/QueryExpansionUtil.ts`:

- **`LITERAL_WEIGHT` 1.0 — what the reader typed.** Never demoted, and never displaced: an expansion
  that names a literal keeps the literal's weight.
- **`GLOSSARY_WEIGHT` 0.5 — the corpus's own glossary**, in both directions, and 0.5 for the
  **whole** expansion rather than for each of its tokens. Per token it was 0.5 each, so
  `AVG → algemene verordening gegevensbescherming` put 1.5 against the literal's 1.0 and broke the very invariant
  the weighting exists for; the document that never writes `AVG` won. `lib/pipeline/ExpansionTable.ts`
  divides the weight at compile time and records the per-token share on the entry, so whoever reads the
  file weighs an entry exactly as it was compiled rather than dividing again. Each row's
  abbreviation cell expands to its meaning's tokens and the meaning phrase to the abbreviation's, so
  both spellings reach both kinds of document. `MAXIMUM_PHRASE_TOKENS` 4 is the longest glossary
  phrase a query is scanned for.
- **`FALLBACK_WEIGHT` 0.35 — a guess about a word the index has never seen.** A literal with **zero**
  corpus document frequency, and only such a literal, is retried with one inflectional suffix removed
  — `STRIPPABLE_SUFFIXES` is `['ing', 'en', 's', 'e']`, longest first, and `MINIMUM_STRIPPED_CHARS` 3
  characters must survive — and then, if that found nothing, split into two indexed halves of
  `MINIMUM_COMPOUND_PART_CHARS` 4 or more, the split nearest the middle winning. Both are checked
  against the index's own vocabulary through `isIndexedTermIn`, which asks whether any document in the
  index holds the token; a fallback nothing in the corpus says is never added, and neither can regress
  a query that already matched.

The weights are **ordered, not tuned**: what matters is not their exact size but that a document
holding the literal can never be outranked by an otherwise identical one holding only vkb's guess
about it. Additions are always reported — `expansions` on the result, and an `expanded "<q>":` line
grouped by the query word that produced each addition, with the glossary cell quoted verbatim
because "algemene verordening gegevensbescherming" alone does not say which row put those tokens there. A silent
stemmer is how a search box starts answering questions nobody asked.

**The table is its own file, and its trigger is not the index's.** `index/expansion.json` is
compiled by `lib/pipeline/ExpansionTable.ts` and owned on disk by
`lib/knowledge/search/ExpansionTableFile.ts` at `SUPPORTED_TABLE_VERSION` 1. It is fingerprinted on
the glossary's SHA-256 **and** on the stopword list the index was tokenized with — two hashes, never
an mtime — and the stopword list is hashed in the index's own order rather than sorted, because any
change to it, including a reordering of the packs, is a change to the tokenizer the keys were built
under. It is refreshed by `vkb sync` and `vkb index` **only**. Its own file rather than a field of
`bm25.json` because the triggers differ: the glossary moves without a document moving
(`vkb glossary add` is one row), and an index rebuild happens without the glossary moving, so
folding it in would both recompile the glossary on every sync and still leave the table stale after
a glossary-only edit — a staleness that announces nothing, since queries simply go on missing the
documents that spell a term the other way. Every way of failing to answer "is this table current?"
— absent, unparseable, wrong version, either fingerprint disagreeing — answers **no**, and the
reader then searches with the two query-time fallbacks alone.

Two decisions inside the compiler are worth not re-deriving. The first cell is tokenized
**case-sensitively, from the raw text**, not through `normalizeAcronymKey` or `variants`: both
lower-case, and lower-casing hands the tokenizer `it` where the glossary wrote `IT` — a function
word, which it drops. That is the same trap the stopword union documents above, arriving on the
glossary side, and it costs exactly the rows a corpus most needs (`IT`, for one). The second: a term
with two glossary readings compiles to **both**, because an acronym legitimately has several
meanings — `vkb glossary add --new-sense` records another sense beside the ones already there rather
than overwriting one, and a legacy conflicts section still reads as meanings claimed — and a compiler
that picked a side would be authoring the interpretation the tool refuses to author.

### Rank fusion

![Reciprocal rank fusion](./images/rrf-fusion.png)

`searchMany` takes several queries — `vkb search --also`, `--nl` and `--en`, and
`vkb copilot brief --search`, all repeatable — and merges their rankings by reciprocal rank into one
ranking over the one population.
`RankFusionUtil.reciprocalRankFusion` in `lib/knowledge/search/util/RankFusionUtil.ts` gives each
appearance `1 / (RECIPROCAL_RANK_CONSTANT + rank)` with rank 1-based, where
`RECIPROCAL_RANK_CONSTANT` is **60**, the literature's usual value; an item's score is the sum over
the lists it appears in, sorted by score descending and then by key ascending so two equal scores
order the same way on every run and in every implementation. An item appearing twice in one list
counts its best rank only.

Same finding as the collection split that preceded it, now on the query axis: a score is one query's
terms against one population, so it grows with how many terms a query has and with how rare they
happen to be, and adding or maxing two of them lets a long query of rare words outrank a short
precise one on every document it touches. A *position* is the only unit two queries share.

Each query contributes a list deeper than the final limit before fusing — `Math.max(limit, 50) *
queries.length` in `lib/knowledge/search/Bm25.ts` — or the hit ranking 30th under one phrasing and
2nd under another, the one the feature exists to promote, would be cut before the fusion saw it. The
fusion key is `doc#anchor#ordinal`. Unless `vkb search --lexical` leaves the model out, every
phrasing also contributes a dense
list — fusion is the default since 2026-09-17 — the depth counts those lists too, and the whole path
is drawn end to end in
[The lookup, end to end](./dense-retrieval.md#the-lookup-end-to-end). Under
`vkb search --embedding-only` the BM25 lists are left out and **only** the dense lists go in — one
per phrasing, at the depth that count of lists gives — through the same fusion, rating, reservation
and cap; BM25 is not scored at all, the result says `ranking: dense`, and a run with no dense side
is refused by the command rather than answered lexically
([Dense retrieval on its own](./dense-retrieval.md#dense-retrieval-on-its-own--vkb-search---embedding-only)).

A fused hit publishes `rank` and **no** `score`: not zero and not the RRF number under that name,
because `0.032` beside another call's `12.4` reads as a comparable measurement and is not one. A
missing field is the one answer a consumer cannot misread. **One** query is a deliberate special
case, not an emergent one — it is `search()` with `rank` and `matchedQueries` added, identical hits,
order and scores — so every existing consumer of `search` moves across and sees nothing change.
**Duplicate queries are dropped first**, trimmed and compared exactly, first occurrence keeping its
place, because rank fusion counts *lists* and one phrasing asked twice would contribute twice and
beat a document that genuinely ranked under two different phrasings.

`--json` follows: `queries` is the deduplicated list as asked and `query` stays as its first
element, so a consumer written against the single-query shape goes on reading the field it always
read; `expansionsPerQuery` says what each was widened with; every hit carries `rank` and
`matchedQueries`, and `score` is present under one query and absent under several.

### Asking in both languages

A corpus is typically written half in Dutch and half in English, and a query in one language misses
the documents written in the other — BM25 has no word in common with them, and even a multilingual
dense model ranks a same-language passage first. Writing every card in the opposite language was
proposed and rejected by the owner; the answer is on the query side. `vkb search` takes a phrasing
per language — `--nl "<terms>"` and `--en "<terms>"`, one flag for each entry of `LANGUAGE_CODES` in
`lib/content/language/Language.ts`, repeatable, the positional optional once one is given — and fuses
them like `--also`, recording which language each came from (`HybridSearchOptions.queryLanguages`).
One text under both flags is one query carrying both languages.

**Fusion alone would cut exactly the documents the second language was asked for.** Reciprocal rank
fusion rewards agreement: with k = 60 a document both phrasings place twelfth scores 2/72, and the best
document only one phrasing reaches scores 1/61 — so any document both phrasings place within their
first sixty (2/110 at the sixtieth) outranks it, and once twelve documents match both, the documents
only one language reaches are gone from a `--top 12`. So with language-tagged phrasings **each
language keeps its own best `DOCUMENTS_RESERVED_PER_LANGUAGE` documents through the cut**
(`reservedDocumentsPerLanguage` in `lib/knowledge/search/Bm25.ts`). A language's own ranking is the
fusion of that language's lists alone — BM25 and, wherever the fusion has a dense side, dense — weighted by the same
reliability multiplier the whole fusion uses, so the reservation acts *after* the rating has. The
reserved documents are interleaved language by language, so a limit too small for all of them keeps
each language's best first. `capChunksPerDocumentKeepingReserved` **starts from the plain fused cut
and secures its first hit**; walking the reservations in order, one already in the cut is secured
where it stands and one missing from it takes the place of the lowest-ranked entry nothing secures,
until every place is. A reservation therefore keeps a document from being cut and never evicts the
fused first — it shipped filling the reserved places first, and with English [E, F, E2] and Dutch
[N, F, N2] answered `--top 1` with E and `--top 2` with E and N, without the F both languages agreed
on. The results stay in fused order.
A language is reserved only against a phrasing that does not carry it, so asking in one language
however many ways ranks exactly as untagged phrasings do, and untagged `--also` is unchanged. **With
a dense side — which is the default — a language's reserved places are always filled**: its phrasing has a dense list, and a dense
list has no similarity threshold, so it is never empty — the language keeps its 3 documents even when
its phrasing matched nothing lexically ([Reading a hybrid result](./dense-retrieval.md#reading-a-hybrid-result)). The
number is **3, and untuned**: it is the smallest that lets a language answer with more than its single
best document, and the deliverable-shaped retrieval measurement in [`backlog.md`](./backlog.md) is
where it gets settled, beside the card's 2.5.

The human listing tags each phrasing on the `matched:` line — `matched: klanttevredenheid [nl],
customer satisfaction [en]` — and is byte-identical to what it was when no language flag is given.
`--json` carries `languagesPerQuery` and, on every hit, `matchedLanguages`, both always present and
empty when nothing was tagged, so the key set is the same plain, tagged, under `--hybrid` and under `--lexical`
(`cli/search/SearchCommand.json.spec.ts`). `vkb coverage` takes the same flags for a draft written in
each language ([`dense-retrieval.md`](./dense-retrieval.md)).

### What a hit carries, and what it never shows

Every hit is built by **one** function, `hitFromChunk` in `lib/knowledge/search/Bm25.ts`, for BM25 and
for the dense-only hits of `lib/knowledge/search/Hybrid.ts` alike. There were two object literals, and
the dense-only one was written before `image` existed and never learned it, so a picture description
found by meaning alone was served with an extraction's face; a field a hit carries is now added once.

**A card-chunk hit has an empty snippet and names no card.** Cards reach an agent only through
search, and card prose can mislead one, so search shows none of it: the hit names the document,
the human listing prints `(matched on its summary)` where the anchor would be, `--json` keeps
`snippet` as `""`, and no hit carries a card path — `vkb open`'s Search tab, a person's page, names
such a hit *matched on its summary* too, and shows the card whole only in the dialog it opens from its
own catalog. The card chunk keeps its 2.5 weight, so
a card that matched still puts its document where the match deserves. An unfilled card has no chunk
to weigh: its only text is the title, usually the filename, which at 2.5 outranked the document's own
text for its own name and came back `(matched on its summary)` for a card with no summary in it.

**One thing such a hit does say, and only under `--json`: `matchedKeyPointAnchors`.** These are the
anchors cited by the key points the query's words occur in — `"slide 12"`, `"page 4"` — in the order
the card cites them, so an agent holding nothing but the hit knows where to open the document and
goes on to `vkb context --anchor "<one of these>" "<doc>"`. They are the names of the document's own
units rather than a word of the card, which is what makes them sayable at all under the rule above.
The field is present and **empty** on every other hit, on a card hit whose matched key points cite
nothing, and for a caller that matched by meaning rather than by token — the dense side passes no
tokens, and an empty list is the honest answer rather than a missing key. The human output prints it
nowhere: a person reading `(matched on its summary)` has the corpus in front of them, and a list of
slide numbers under that row is the card's shape on a page it does not belong on.

Two limits are stated rather than hidden, and both follow from the recogniser
(`lib/knowledge/card/CardAnchorCitations.ts`) being one pattern the lint and the index share. **A
sheet citation is neither stripped nor named**: `SHEET_CITATION` stayed in the lint because it captures up
to four words following the worksheet's name so the lint can grow a prefix against the workbook's
real sheet names, which needs the document open — stripping that match would delete the card's own
prose, and naming it without the workbook in hand would produce a sentence rather than a place. So a
workbook's anchors travel neither way. **`p.` is deliberately absent** from the pattern, on the
lint's own long-standing reason: in practice it also introduces wiki page ids. And a cited **range**
is expanded to every unit it names, up to 20; a wider one is named by its two ends, because a card
writing "pagina's 1-400" is citing the document rather than a place in it.

**Since v22 a hit also says what the document's card says about its standing**, without reading the
card: `status` (from the card `cardOfDoc` keeps) and `confidential` (any card naming the document says
so, or, for an uncarded document, its filename carries a `confidential_markers` entry), stamped per
document on every chunk by `buildIndex`. Both are always present under `--json` — `null` and `false`
for a document with no card — and printed for a person only when informative: `[draft]`,
`[archived]`, `[duplicate]`, `confidential`. **Neither touches a score or a fusion**;
`lib/knowledge/search/Bm25.documentStamps.spec.ts` pins the scores identical with an archived or
confidential card present. The markers are a config setting the stamp is read off, so the index
records `confidentialMarkersFingerprint` (the list hashed as written) and `searchIndexIsStale` reads a
mismatch as stale: `vkb search` and `vkb coverage` rebuild after a marker edit instead of printing an
uncarded document open, and `vkb open`'s Search tab locks a row on the hit's own `confidential` as
well as on the catalog, which names no uncarded document.

### Source reliability

**A ranked list's contribution for a document is multiplied by that document's reliability
multiplier, and nothing else about the ranking changes.** Every ranking in vkb is either one ranked
list or a reciprocal rank fusion of several, so that is one rule stated once:

- In a fusion, the item at position `rank` of a list contributes `m / (k + rank)` instead of
  `1 / (k + rank)`, `k` being `RECIPROCAL_RANK_CONSTANT`. A document appearing in several lists has
  one `m`, so this is exactly the unweighted fusion with that document's sum multiplied by `m` —
  which is why a rating cannot grow with the number of phrasings asked.
- A single ranked list is the one-list case of the same formula: order by `m / (k + rank)`, ties
  broken by the same `doc#anchor#ordinal` key the fusion breaks them by.
  `RankFusionUtil.reorderSingleRankingByWeight` **delegates to the fusion** rather than restating it,
  because two implementations of one tie rule agree only until one of them is edited.

The multiplier is `lib/knowledge/search/util/ReliabilityWeightUtil.ts`, and it is the whole of the
arithmetic: `RELIABILITY_FLOOR + (1 − RELIABILITY_FLOOR) × reliability`, with `RELIABILITY_FLOOR`
**0.5** and the rating clamped to `[0, 1]`. A non-finite value clamps to **1** rather than to 0,
because an unrated document is the fully reliable one and 1 is the value that changes nothing. What
the rule buys is a displacement that is the same on every query and on every ranker:

| stars | reliability | m | a hit found 1st ranks as if found | found 5th | found 20th |
|---:|---:|---:|---:|---:|---:|
| 5 | 1.0 | 1.00 | 1st | 5th | 20th |
| 4 | 0.8 | 0.90 | 8th | 12th | 29th |
| 2½ | 0.5 | 0.75 | 21st | 27th | 47th |
| 0 | 0.0 | 0.50 | 62nd | 70th | 100th |

(Equivalent position `(k + rank) / m − k`.) **Nothing is removed**: a 0-star document is in the ranked
population at the position the table gives and `--top` reaches it. Exclusion is what an `ignored`
label is for, and the floor is what keeps the two apart — a rating a person gave a document they
chose to keep must move it, not delete it. `RELIABILITY_FLOOR` is **not a config key and must not
become one**: a knob per corpus is a calibration this tool has nowhere to check, which is the finding
[`decisions.md`](./decisions.md) already records against fusing by score.

**Where it is applied, and in what order.** `RankFusionUtil.reciprocalRankFusion` takes an optional
`weightOf(item)`, defaulting to 1 for everything, which is the identity to the last bit;
`reliabilityWeightFor` in `lib/knowledge/search/Bm25.ts` is the one place a rating becomes that
number, exported so `search`, `searchMany` and `hybridSearch` cannot come to disagree about it.

- **One query** (`search`, and `searchMany`'s deliberate single-query case, which routes through the
  same `rankOneQuery`) is **cap → reorder → limit**. The cap is invariant under the reorder, since
  every chunk of a document shares its multiplier, so cap-then-reorder and reorder-then-cap agree —
  and the cap comes first so the positions the reorder reads are the positions a reader of that query
  would have seen. The **limit has to come last**: applied first it would cut the list to twelve and
  then shuffle those twelve, so a five-star document at position 13 could never enter a `--top 12`
  however badly the document above it was rated.
- **Several queries, and hybrid**, weigh in the fusion instead. The per-query lists go in
  **unweighted** — a rating belongs to the item rather than to an appearance, so applying it per list
  first would apply it once per phrasing — and `weightOf` applies it once per document over all the
  lists. The dense list is unweighted for the same reason and one more: no similarity is ever
  multiplied by a rating, so what fuses is the model's own ranking.
- **`scoreQuery` is untouched in its arithmetic**; it copies `reliability` from the chunk onto the
  hit. `capChunksPerDocument` is untouched.
- **`vkb coverage` does not weight.** `hybridSearch` takes `reliabilityWeighting` (default true) and
  coverage is the only caller in vkb that passes false: a coverage check asks which in-scope
  documents a draft never came near, and a document somebody rated low is precisely the one it must
  not quietly demote out of the pool. Every candidate row carries the stars instead, and the reader
  decides. The option is declared on `SearchOptions` rather than on the hybrid options because
  `hybridSearch` answers lexically through `searchMany` whenever there is no dense side — a flag the
  lexical path could not read would stop working at exactly the moment hybrid degraded.
- `lib/publish/copilot/Brief.ts` and `vkb open`'s served search inherit the rule
  through `searchMany` and `hybridSearch` without knowing the word.
- **The retrieval evaluation harness is not uniformly reliability-blind.** In
  `lib/tooling/dev/RetrievalEval.ts` the `bm25` and `bm25also` arms call `search` and `searchMany` with
  the default, so they **are** weighted by any rating the corpus holds, and so are the per-phrasing
  `search` lists the `rrf` arm fuses; only the `dense` arm and the `rrf` arm's own fusion apply no
  rating. Its question set judges relevance, and a rating changes what the right ranking *is* rather
  than how well an arm finds it, so on a corpus that has rated anything the arms are not compared on
  equal terms.

**What a reader is shown** is gated on `reliabilityIsInUse` — true when the mode is `opt-in` or the
map holds an entry — so a corpus that never rated anything prints byte for byte what it always did,
while a corpus in `opt-in` with no ratings yet prints the lines, because there every document is at 0
and a reader who cannot see that will read a ranking they cannot explain. In use, `vkb search` prints
`reliability: ★★★½☆ (0.7)` per hit and, for a single query, `#N` **beside** the score: the position
is now the ranking and the score is the match strength, and a list where 9.1 sits above 12.4 needs
the position on the line. A fused run prints `#N` and no score, as it always did. `--json` is the
other way round and carries `reliability` on **every** hit **always** — an unrated document reports 1
— because a consumer parsing a field cannot ask a question.

### Index format history

The version gate is the whole reason these numbers exist: an index written under an older shape is
treated as absent and rebuilt, because "unknown" may never be read as "matches". The full entries,
including the retired v4–v14 ones, are the comment block above `INDEX_FORMAT_VERSION` in
`lib/knowledge/search/Bm25.ts`.

| Version | What changed | Why an older index is rebuilt rather than read |
|---|---|---|
| v15 | A chunk of a document whose extracted text is an **authored reading** carries `reading: true`. | A v14 index carries the flag on nothing, and absence is read as "measured" — true of every chunk it holds, and a silent lie the moment one reading exists. |
| v16 (graph removal) | The knowledge graph is gone and with it the second collection: no `collection`, no `statisticsPerGroup`, three top-level numbers again. | A v15 index still holds one chunk per compiled entity, anchored `node`, describing entities nothing can resolve any more. |
| v16 (ordinals) | Every chunk carries its `ordinal` within its (document, anchor) group. | A v15 index states no ordinal, and defaulting it to 0 gives every sheet group of one worksheet the same key again — the bug, silently, on exactly the indexes that predate the fix. |
| v17 | **The two rows above are the same number**, and recording that is all this version does. | Two lines of development each bumped v15 to v16 for a reason the other knew nothing about, so two different on-disk shapes call themselves 16 and nothing in the file distinguishes them. 16 is unusable as a claim about a shape; 17 is the first number meaning "both changes". |
| v18 | A card's `images` entries are indexed, one chunk each, and such a chunk carries `image: <the entry's id>`. | Absence of `image` on a v17 index is read as "extracted", which is a face no image chunk may ever wear. Staleness was *not* the reason: a fill before the upgrade ignores an unknown patch key, and the first fill that writes one moves the card's mtime, which `searchIndexIsStale` already catches. |
| v19 | Every chunk records `textSha256`, and `buildIndex` gains the `onChunks` sink. | A v18 index states no digest and there is no honest default: a consumer keyed on it would either be unable to compare at all or would report a rewritten chunk as current, serving a vector of the pre-edit text under the post-edit key. |
| v20 | Every chunk carries `reliability`, the rating its document's owner gave it. | A v19 index states none, and the honest default reads exactly the wrong way round: 1 is right until the first corpus switches to `opt-in`, where an unrated document is 0 and every chunk of a v19 index would claim to be fully trusted. The bump costs one rebuild, which the fingerprint — now hashing the ratings too — would have forced on every corpus anyway. |
| v21 (the join) | The index is cut from the **join** rather than from `text.txt`: every fenced block of `full.txt` is a chunk, and a picture block's chunk carries `image: <the picture's twelve-hex label>` where a v20 chunk's `image` was a card `images` entry id. | A v20 index holds none of the sidecar-only text or the descriptions, so it answers a smaller corpus than the one a reader now reads. And `image` **keeps its name and changes what it names** — nothing in the file distinguishes a card entry id from a picture label, so a reader of the newer format cannot repair the older one by inspection. That is precisely what a format number is for. |
| v21 (card standing) | Every chunk of a document carries that document's card `status` and `confidential` flag, and the index records `confidentialMarkersFingerprint`. No ranking changes. | The v15 case again: the fields' *absence* is meaningful ("no card", "not confidential"), so a v20 index, which states neither, would present every confidential document as open and every archived one as uncarded. The fingerprint joined v21 before v21 reached `main`; a 21 written without it is refused by the field gate below. |
| v22 | **The two rows above are the same number**, and recording that is all this version does: the join and the card-standing stamps met in one index when the picture-description line of development was merged into `main`. | v17's case exactly, one collision later. Two lines each bumped v20 to v21 for a reason the other knew nothing about, so two different on-disk shapes call themselves 21 — one carrying the join's blocks and a picture-label `image`, the other carrying `status`, `confidential` and `confidentialMarkersFingerprint` — and nothing in either file distinguishes it from the other. The root [`CLAUDE.md`](../CLAUDE.md) states the rule the number obeys: *a second line of development reaching the same number is a collision, not a merge*. 21 is unusable as a claim about a shape; 22 is the first number meaning "both changes". |
| v23 | A card chunk's text no longer carries the anchors its key points cite, and the chunk carries `anchoredKeyPoints` instead — per key point, its anchors and its own tokens. | `slide`, `dia` and a bare page number were tokens of the one chunk weighted 2.5. Nothing's mtime moves when a stripper changes — the cards on disk are untouched — so `searchIndexIsStale` sees a corpus that has not changed, and the number is the only thing that can order the rebuild. A v22 index left serving would answer out of `termFrequencies`, `tokenCount` and `textSha256` cut from text this build no longer produces, with `anchoredKeyPoints` on nothing, so every card hit would read as a card that cites none. |

v18 and v19 were **both written as 18**, on two lines of development running in parallel — the same
collision v17 exists to record, caught this time before either shape reached a disk the other could
read. They stayed two numbers rather than being folded into one 18 naming both fields, because that
is what makes each readable as a claim about a shape: v18 is `image` alone, v19 is `image` and
`textSha256` together, and no index anywhere carries the digest without the marker.

The version is not the only gate `loadIndex` applies. A file claiming the current version but missing
a field `buildIndex` writes unconditionally was written by something else — a truncated write, a hand
edit — and is treated as absent rather than answered out of, for `sourceLabelsFingerprint`,
`confidentialMarkersFingerprint`, `readPhaseStartedAtMs`, `contentLanguage`, `stopwords` and, since
v20, a numeric `reliability` on the first chunk. Each of those fails quietly rather than loudly if it is read defaulted: an index whose
stopwords are missing is a ranking decided by articles, and one whose ratings are missing is a corpus
in `opt-in` seeing none of the ratings it was built on. The first chunk is enough, because
`buildIndex` stamps every chunk or none.

### Search never writes

Reading the expansion table is `readExpansionTableIfCurrent`; compiling it is a stage in
`lib/pipeline/`, and `vkb search` calls it not at all — it prints one stderr line naming `vkb index`
when the corpus has a glossary but no current table, and answers without the glossary expansions.
`vkb copilot brief` reaches the same rule from the layering side, since `lib/publish/` sits below
`lib/pipeline/` and cannot import a stage at all.

This is the frozen-working-directory invariant: sync, extraction, card filling and the index
rebuild are a processing phase that ends when `vkb new` reports no work left, and after that
querying the corpus and writing deliverables from it change nothing in it. A query that quietly
recompiled a derived artifact would move a file under a reader who had asked a question, and "it is
only one line" is exactly how it gets written.

The one exception predates the rule and is left standing deliberately: `vkb search` still rebuilds
the index in place when it finds a card newer than it, which is what makes cards written between
syncs searchable without a manual `vkb index`. It rebuilds for two further reasons that are not
exceptions but refusals to answer wrongly — no index at all, and a `sourceLabelsFingerprint` that no
longer matches the labels on disk, where every hit could otherwise be a snippet of a document the
corpus has disowned, which is the one thing an ignore label promises will not happen. A changed
`confidential_markers` rebuilds it too, through the same `searchIndexIsStale` the card check is: an
uncarded document's `confidential` stamp is read off the markers, so answering out of the old index
would print as open a document the corpus now marks.

### The page asks the server

`vkb open`'s Search tab ranks nothing itself. It sends the query to `GET /api/search`, and the
server answers with `hybridSearch` over the index `lib/ui/server/SearchOperation.ts` holds — the
function `vkb search` calls, so the answer is the document `vkb search --json`
prints. The tab has fused whenever the server holds a model since it was written, which is why the
CLI's promotion of fusion to the default on 2026-09-17 changed nothing here. There is therefore **one implementation of the ranking, the tokenizer and the query
expansion**, and nothing in the browser to keep in step with `search()`: no copied tokenizer, no
mirrored constant, and no spec slicing a shipped script to hold the two together. The page shows what
the CLI shows, in the CLI's words — the `expanded "<q>":` line grouped as `cli/search/SearchCommand.ts`
groups it, a fused rank as `#N`, the rankers that found a hit, and the stars when the corpus rates
anything.

The served search holds the query rule more strictly than `vkb search` does. **It writes nothing**:
a corpus with no index answers 503 naming `vkb index`, and the compiled glossary is read through
`readExpansionTableIfCurrent` and never compiled. So the in-place rebuild that is `vkb search`'s one
exception is not inherited, and neither is its rebuild on a label fingerprint that no longer matches:
a card written since the last rebuild, or a `labels.json` edited by hand since then, reaches the
page's search after `vkb index` or the Operations panel's **Rebuild index**, not before. A label
change committed from the Labels tab needs neither, because the commit rebuilds. **It reloads the
index whenever the artifacts move**, behind a key of size and modification time over `bm25.json`,
`expansion.json` and the three dense files — one of the three accepted exceptions to the clock rule
(`searchIndexIsStale`, this key, and the embedding slot's `starting`-claim bound), since these are
files vkb wrote minutes ago rather than corpus documents — so a sync in another terminal is picked
up by the next request without a restart. [`ui.md`](./ui.md) describes the page, and
[`dense-retrieval.md`](./dense-retrieval.md) the dense side the server supplies.

## Rules and invariants

- **Two populations cannot be sorted together**, so keep exactly one.
- A search never writes. `vkb search` and `lib/publish/copilot/Brief.ts` **read**
  `index/expansion.json` through `readExpansionTableIfCurrent` and never call `ensureExpansionTable`.
- A literal is never demoted and an expansion can never outrank an otherwise identical exact match;
  that ordering is the point, not the sizes.
- The per-document cap of three lives in `capChunksPerDocument` and nowhere else. A second copy of
  that number somewhere else is a second answer to how many chunks a document may occupy.
- A fused hit publishes `rank` and **no** `score`.
- **Search shows no card prose.** A card-chunk hit has an empty snippet and no hit names a card; the
  card still ranks its document at 2.5. Every hit is built by `hitFromChunk`.
- **Language-tagged phrasings keep each language's best `DOCUMENTS_RESERVED_PER_LANGUAGE` documents
  through the cut**, after the rating has acted, and never in the place of the fused first hit;
  untagged `--also` is unchanged.
- **`status` and `confidential` label a hit and move nothing.**
- **Reliability acts on the rank and on nothing else.** One rule — a list's contribution times the
  document's multiplier — applied in `reciprocalRankFusion` and, for a single list, as the one-list
  case of the same formula. No score and no similarity is ever multiplied by a rating, and
  `chunk.weight` stays 2.5 / 1.
- **A rating never removes a document from the ranked population.** The multiplier is floored at
  `RELIABILITY_FLOOR`, which is not a config key; exclusion is IGNORED's job.
- **Coverage is reliability-blind and shows the rating.** A check for omission must not hide what a
  person rated low.
- **`reliabilityIsInUse` gates every human-readable line; `--json` carries the value always.**
- Additions are always reported; a silent stemmer is how a search box starts answering questions
  nobody asked.
- Neither fingerprint of the expansion table is an mtime. **A clock never decides anything.**
- **The ranking has one implementation.** `vkb open`'s page asks `GET /api/search`; nothing in the
  browser tokenizes, expands or scores, so there is no second copy to keep in step with `search()`.
- Do not re-propose per-language statistics without reading `ChunkLanguage` in
  `lib/knowledge/search/Bm25.ts`.

## Rejected alternatives

Each of these is an entry in [`decisions.md`](./decisions.md), with the measurement that decided it.

- **Per-language BM25 — implemented 2026-08-14, superseded the same day by the stopword union.**
  Statistics per (collection, language), an 8-document floor, a proportional-allocation merge, index
  format v10 — all built, all tested, all removed, and replaced by a tokenizer change.
- **Snowball stemming instead of the query-side fallbacks — rejected, 2026-09-08.** The obvious
  answer to `klanten` missing `klant`, at the cost of re-tokenizing everything.
- **Spelling-variant and Dutch-grapheme fuzzy matching in search — rejected, 2026-09-08.** The
  machinery existed in the graph's near-match funnel and was refused rather than lifted into BM25.
- **Printing a fused score as a score — rejected, 2026-09-08.** The merge does produce a number, and
  there is no honest spelling of it beside a BM25 score.
- **Multiplying the BM25 score by a reliability rating (compiled into `chunk.weight`), and scaling
  the dense similarity by it — rejected 2026-09-09 on arithmetic.** A 0.5 multiplier moves a rank-1
  hit to rank 25 on a two-rare-term query and to rank 685 on a two-common-term query: the
  displacement becomes a property of the query rather than of the rating, and on the dense side it is
  a deletion from the list rather than a demotion.
- **A linear rank rule, or a zero that drops the hit — rejected 2026-09-09.** "0 stars means never
  returned" is a second spelling of IGNORED with weaker guarantees.
- **A per-corpus reliability floor or curve in `.vkb/config.json` — rejected 2026-09-09.** A tunable
  is what the score-fusion decision already refused: a calibration with nowhere to be checked.
- **Writing each card in the language opposite to its document — rejected 2026-09-11**, by the owner,
  in favour of asking in both languages on the query side, above.
- **Card prose in search hits — withdrawn 2026-09-11.** Card prose can mislead an agent, and search
  is the only way a card reaches one.

## Related

- [`reference.md`](./reference.md) — every `vkb search` flag, and the command reference.
- [`dense-retrieval.md`](./dense-retrieval.md) — the per-corpus dense store, the list it adds to the
  fusion described here by default, and `--lexical`, which leaves it out.
- [`ui.md`](./ui.md) — the page whose Search tab asks for this ranking.
- [`labels.md`](./labels.md) — where a reliability rating is written, how it is resolved and
  inherited, and the fingerprint that rebuilds this index when one changes.
- [`cards.md`](./cards.md) — the card whose prose weighs 2.5, and the retired `images` map whose
  entries weighed 1 until the join replaced them.
- [`extraction.md`](./extraction.md) — the `.txt` markers `chunkExtraction` splits on.
- [`pictures.md`](./pictures.md) — the join v23 cuts, the fenced blocks that become chunks, and
  `excludeImageChunks`.
- [`glossary-and-language.md`](./glossary-and-language.md) — the glossary the expansion table is
  compiled from, and the language packs the stopword union is drawn from.
- [`decisions.md`](./decisions.md) and [`backlog.md`](./backlog.md).
