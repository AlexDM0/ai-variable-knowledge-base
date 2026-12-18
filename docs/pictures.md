# Pictures and the joined text

A chart, a diagram or a screenshot says things the text layer never carried, and until this subsystem
existed the only place that content could reach was a card's `images` map — an authored reading
stored inside an index, replaced wholesale on the next fill, keyed on the document rather than on the
picture, and reaching search as a *card* chunk rather than as part of the document it sits in. That
map is retired: a picture is described once per picture now, and a card carries no reading of one at
all. Beside
it sat text the extractor already read and search never saw: a reviewer's comment, a chart's plotted
values, a tracked deletion, a PDF's links and outline, a Word document's headers and footers —
measured at 303 000 characters across 221 of 411 documents, 5.25 % of the corpus's text, invisible.

What replaced both is one idea applied three times. **Every document gets one folder** under
`<kb_dir>/_extracted/`, holding everything vkb derives from it. **Every picture in it gets one file**,
named by the picture's own identity, holding what one agent wrote about it and what a second agent
concluded. And **vkb joins** the mechanical extraction, the sidecar's own text and those descriptions
into one `full.txt`, which is what an agent reads and what BM25 cuts — while `text.txt` stays exactly
what it was, the mechanical ground truth every claim is checked against. Delete the folder and the
document leaves nothing behind. Rename the document and one directory moves.

The extraction stays purely mechanical. The only authored content anywhere here is the description,
it is written through one command, and it is marked in the joined text wherever it is spliced. The
command flags are in the [command reference](./reference.md); this page is the mechanism and the reasons.

## How it works

### One document, one folder

`_extracted/<relpath>/` — the relative path keeps its extension, because `a.pptx` and `a.pdf` beside
each other are two documents and must be two folders, and a folder named like a file collides with
nothing (a source directory cannot hold a directory and a file of the same name). Inside it:

| File | What it is |
|---|---|
| `text.txt` | The mechanical extraction — what `py/extract.py` measured, and the ground truth a claim is checked against. |
| `previous.v<N>.txt` | The one archived predecessor, named with the manifest version it was the extraction of. Never a series. |
| `meta.json` | The sidecar. |
| `full.txt` | The join: what an agent reads and what BM25 cuts. |
| `pictures/<key>.png` | What a describer looks at — one crop per picture key. |
| `pictures/<key>.json` | The description, written only by `vkb picture fill`. |
| `pages/page-N.png` | The rendered pages, with `pages.json` beside them and, for an Office document, the `source.pdf` the converter produced. |

The predecessor carries its version in the name rather than implying it, because it is not
`current − 1`: `archive_extraction` in `py/sync.py` archives only when an extraction exists, so a
version bump that followed a failed extraction leaves a gap, and `summarizeDiff` in
[Diff.ts](../lib/content/extraction/Diff.ts) prints the version it compared against.

**One module knows all of that and a guard keeps it that way.**
[ExtractionLayout.ts](../lib/platform/ExtractionLayout.ts) owns the folder's name, its basenames,
`walkExtractionFolders` — the one walk of the tree — and `existingExtractionFolderFor` +
`removeExtractionFolder`, the one guarded delete of a document's folder, which the deleted-document
sweep and the ignored-document sweep both call rather than copy. That function is also where the
folder is found *as the filesystem spelled it*: `py/extract.py` creates it from the manifest's own
path while both sweeps arrive with NFC, which is one directory entry on APFS and two on ext4 and
NTFS — so each segment is resolved against its parent's listing, exact spelling first and then by
composed form. `ExtractionLayout.spec.ts` reads every TypeScript
source through the parser and fails on a second module naming `EXTRACTED` or `RENDERED`, or writing
either tree as a string literal under `lib/`, `cli/` or `skill/process-batch.workflow.js`. Two
exemptions exist and each has its count asserted in both directions:
[Init.ts](../lib/tooling/Init.ts) creates the tree for a corpus that does not exist yet, and
[Update.ts](../lib/tooling/Update.ts) names the tree its migration retires.

The guard is there because of what it replaced: two trees and four name patterns
(`_extracted/<relpath>.txt`, `<relpath>.meta.json`, `<relpath>.v<N>.txt`,
`_rendered/<relpath>/page-N.png`), six independent walks of the extraction directory, a dozen
hand-joined paths, and a shipped workflow script deriving a sidecar's name by string replacement on
the text's. A util in the global leaf existed purely because two of those copies had once disagreed
about which files belong to one document; it went with the layout it was patching, because two
callers that delete one folder cannot disagree about which files it holds. It is in `lib/platform/`
because two layers need the folder and neither may import the other — the label sweep in
[LabelEnforcement.ts](../lib/corpus/label/LabelEnforcement.ts) deletes it,
[Render.ts](../lib/content/Render.ts) writes pages into it — and because a walk that yields paths and
opens no file is a fact about where things are, which is that layer's subject.

An existing corpus is moved onto the layout by `vkb update` step 10, which runs **before** step 5's
index rebuild so the index is cut from the new layout. It is idempotent, it rewrites each moved
sidecar's `render.directory`, and a file under `_extracted/` that no manifest entry maps — the orphan
extraction the [backlog](./backlog.md) records for a deleted document with no card — is **listed and
left exactly where it is**, because deletion is the destructive direction and an authored image
reading is precisely what a path-driven sweep would take.

### What a picture *is* — the key

The sidecar's `pictureRecords` is the identity of everything spliced, and the field that decides it
is `sha256`. **The key is over what the document stores that decides what the page shows**, which is
the stored bytes only where the bytes are that: a cropped or overlaid placement, a picture shape with
no bytes at all, a PDF stream, a chart part. `bytesSha256` beside it is the stored blob and answers
the different question of whether two placements are the same picture. Deduplication and the
furniture rules read the bytes; the description file and its copies read the key.
[extraction.md](./extraction.md) carries the record's fields and the measurements behind the overlay
rule and the PDF drawing-region merge; what matters here is the consequence — **a description is a
claim about a key**, so one diagram pasted into three decks is one description stored in all three of
their folders, and a placement showing something else is a different key with a description of its
own.

### The crop a describer looks at

`py/pictures.py` writes one `pictures/<key>.png` per eligible key, at the key's **first croppable**
placement,
run by [ExtractPass.ts](../lib/pipeline/ExtractPass.ts) straight after the pre-render — for every
document whose sidecar states a picture record, and whatever the render did. The render's status is
not a precondition: the script cuts from a rendered page where there is one and answers a record
with none from the stored bytes, so gating on it left a workbook, every document on a machine with
no LibreOffice, and every `vkb extract --no-render` run with keys, index entries, `vkb new` rows and
no file for a describer to open. It is a crop
of the **rendered page** and never of the stored bytes, because the bytes are not what the reader
saw: Word and PowerPoint crop by storing an instruction beside an untouched original, a label or an
arrow over a picture is a separate shape, vector content has no bytes at all, and an EMF/WMF picture
cannot be opened outside a renderer. The crop is what the reader saw, uniformly; the bytes remain the
*identity*, which is a different job, and the fallback where no placement resolves.

Sizes and their reasons are in [rendering.md](./rendering.md) with the `.docx` matching measurement:
1 200 px wide, capped at 1 560 on the long edge — roughly half to one page read against the ≈1 568 px
the vision API keeps, where a 2 400 px crop was measured at two page reads and rejected on that
number.

**Every record is an outcome and no record is an abort.** The script prints one JSON line per record
and exits 0 whenever the sidecar could be read, so the pass that calls it never loses three hundred
records to one; the pass in turn counts no record as a failure, because a picture nobody can crop is
a fact about that picture. That holds for a venv missing PyMuPDF or Pillow too — both are reached
through a guarded import and become the outcome reasons `no-pymupdf` and `no-pillow`, where an
import at module scope had made a machine's missing library a traceback in place of every one of
those lines. Its decision table — furniture, below the floor, already written, workbook, placement
rendered, and the fallback reasons — is in that script's docblock.

**"Already written" counts a crop and never the bytes**, and the difference is a picture described
from the wrong input. Only some of a key's placements can be cropped: the first may sit on a hidden
slide, which has no rendered page, or be a `.docx` record the match could not place. Counting any
written file as finished let that first placement's raw bytes — Word's uncropped original, a picture
without whatever is drawn over it — block the crop a later placement could have produced. A crop now
finishes the key and overwrites whatever bytes an earlier placement left at the same destination,
and the bytes are written at most once per key.

### What gets described, and what does not

Three rules decide what is *listed* for a describer, and none of them decides whether a description
that exists is used: a key with one is spliced wherever it appears, whatever any of this says.

- **The per-document furniture rule**, unchanged from v12 and still only demoting: a picture is
  furniture when the same picture recurs on at least three units of the document *and* covers at most
  6 % of one. v13 writes the verdict on the record, because the crop script and the listing both have
  to know *which* record is the ornament.
- **The corpus-wide rule** in [PictureIndex.ts](../lib/pipeline/PictureIndex.ts): the same
  `bytesSha256` in at least three documents, small wherever anybody measured it. It adds **one** key
  the per-document rule missed on the reference corpus (5 corpus-wide, 21 per-document, 17
  per-document only) and is insensitive to the threshold between 3 % and 10 %, which is why its two
  constants are inherited rather than measured again. It decides what `vkb new` lists and is
  deliberately **not** an input to the join.
- **The coverage floor**, `picture_coverage_floor` in `.vkb/config.json`, 0.06 by default: a record
  below it is not listed **unless its unit's `layoutRiskPriority` is `high`** — a near-empty page
  whose only content is a small picture is exactly the case that ranking already knows about. An
  unmeasured coverage is never below the floor: unmeasured is not small. The default is set against
  the measured population, not chosen: without a floor the reference corpus holds ≈4 520 describable
  keys, 85 % of them PDF-side and half of the PDF rasters one-off icons under 6 % of a page — ≈19M
  tokens per describe pass at the describer's measured rate. At 0.06 it holds ≈3 100, ≈13M. A corpus
  that wants everything sets it to 0. See [configuration.md](./configuration.md).

**That listing rule exists twice**, in `describeEligibilityOf`
([PictureStore.ts](../lib/content/extraction/PictureStore.ts)) and in `py/pictures.py`'s table,
because one decides what `vkb new` offers and the other decides what a crop is cut for. A drift is
silent in the worst direction — a listed key whose crop was never written, and a describer sent to a
file that is not there — so
[PictureStore.pythonAgreement.spec.ts](../lib/content/extraction/PictureStore.pythonAgreement.spec.ts)
runs the real script over a fixture folder carrying a record of every verdict and compares the keys it
wrote a file for against the keys the TypeScript calls eligible, with the expectation *stated* as
well as compared so a rule that moved on both sides at once still fails.

### The store, and its two writers

`pictures/<key>.json` holds `schemaVersion`, the `key` repeated inside it, the `kind`, the
`description` (what the picture shows and what it says), the `text` legible in it verbatim,
`describedFrom` (`crop` or `bytes` — the two are not equally good evidence and a later reader cannot
tell them apart from the prose), `describedAt`, and `verified`. `kind` is `PICTURE_DESCRIPTION_KINDS`
— the card's seven image kinds plus `logo` and `decoration`, so a describer handed a wordmark anyway
can say so from the one
position that can actually see the picture; the join splices such a description as the furniture
marker. It began as a restatement of the card schema's own list, written as literals rather than
imported because this layer sits below `lib/knowledge/`, and it is now the tool's **definition of
record**: the card's `images` map is retired, so there is no second list to agree with. One
restatement is left — the describer's prompt in `skill/process-batch.workflow.js`, which imports
nothing at all — and `lib/ProcessBatchWorkflow.spec.ts` holds that copy against this one, which is
the import that cannot exist written as a test.

`vkb picture fill` is the **only** writer of a description and `vkb picture verify` the only writer of
its verdict, and the describer is handed the first and nothing else: a verification signed by the
description's own author is not a second opinion. A picture is the only thing in vkb that gets that
second opinion — a card is a search signal, read by no agent except through `vkb search` and verified
by nothing — and it gets one because a description is an authored reading standing where a
measurement would otherwise be. `fill` looks a key up in the corpus-wide index, then **confirms it against each named
folder's own sidecar** before writing a byte, because that file is a cache and the folders are the
truth. It writes into **every** folder whose sidecar names the key. It **refuses at exit 2** when the
copies already stored disagree with each other — two describers handed one picture is the one state
the store cannot repair, and `--replace` is how a person settles it once they have looked at the crop
— where exit 1 is an unusable patch, a key nothing places, or the exact words a check judged NOT
sound, each of which a fan-out may retry; a missing or version-1 `index/pictures.json` is named as
such, with `vkb index` to run, rather than reported as a key nothing places. And it
**drops** `verified` when the description or the legible text changed, keeping it on an idempotent
re-fill: the comparison is over those two fields alone, because `kind`, `describedFrom` and
`describedAt` are not things a verifier checked.

**`verify` makes the same two refusals and the same fan-out.** It refuses at exit 2 when the copies
disagree, because its packet is built around one folder's copy — so a verifier handed a key whose
copies differ has read one of the two readings, and recording its verdict in both would stamp
`sound: true` onto words it never saw; there is no `--replace` here, since settling which reading is
right is a `fill`. And it writes the record into **every folder that places the key**, not only into
the ones that already held a file: a folder copy-at-sync has not reached yet is one the next sync
would otherwise fill from whichever copy a directory walk found first.

**Every copy of a key is byte-identical by construction**, at each of those steps. `writeDescription`
serialises through one fixed field order rather than through the order of the object it was handed,
so a copy written from a description read off another folder's disk is the same bytes and not merely
the same fields — otherwise two copies differing only in key order would be two copies a `fill`
reports as disagreeing. The other half is that **`fill` decides the verdict once for the key** —
dropped everywhere when any copy's words moved, kept everywhere otherwise — rather than once per
copy, which is what made a `--replace` over disagreeing copies leave the verdict standing on exactly
the copy whose words had matched. Nothing anywhere asks which copy is newest, because that question
is a clock.

**A description a newer vkb wrote is neither readable nor absent**, and the difference decides two
things. `vkb new` counts the key as described and as verified, so no describer is sent to write a
second reading over somebody's first; and both writers refuse the whole key at exit 1, naming the
version, rather than writing a shorter description over a file whose fields this build does not
know. An *older* schema version, an unparseable file and no file at all stay one answer, because the
only act any of them warrants is the same one.

### The join

[FullText.ts](../lib/content/extraction/FullText.ts) is `joinFullText(text, sidecar, descriptions)`, a
pure function over a string, a parsed sidecar and a map — unit-tested with no working directory at
all. Per unit, in order: the unit's text exactly as `text.txt` has it, then the sidecar's own blocks,
then one block per picture record.

```
=== Slide 7 ===
Revenue overview.

[[vkb:comment · Alex Example · 2026-03-04 · on "the Q3 figure"]]
Is this the restated number?
[[/vkb:comment]]

[[vkb:picture ab12c3d4e5f6 · chart · 2 of 3 on this slide · from crop · verified]]
A column chart of revenue by quarter, Q4 the tallest at just over 3 M.
Revenue by quarter | Q1 | Q2 | Q3 | Q4
[[/vkb:picture]]

[[vkb:picture 9f8e7d6c5b4a · recurring ornament, not described]]
[[vkb:picture 7a6b5c4d3e2f · diagram · 3 of 3 on this slide · not yet described]]
```

Five properties of it are the design.

**It is a pure function of the folder and of nothing else** — `text.txt`, `meta.json`,
`pictures/*.json`, and emphatically not `index/pictures.json`. So any reader that finds the file
absent or stale computes the join in memory and **writes nothing**, which is how the
frozen-working-directory invariant survives an artifact every command needs: `vkb context`,
`vkb search`'s in-place rebuild and a corpus between update steps all get a current view without a
query moving a file. `writeFullText` runs in `vkb sync`, `vkb index` — and so in a label commit, which
reuses that rebuild — and `vkb update` — the same three callers `ensureExpansionTable` has — and
[StageCallers.spec.ts](../lib/pipeline/StageCallers.spec.ts) pins that set in both directions.

**The fence is `[[vkb:` … `]]` on a line of its own, and never anything else.** The extractor's own
markers are `^=== … ===$` and the form feed, and a document's text can hold `[[wiki links]]` — a
Confluence export is made of them — so a bare `[[` fence would have masked and stripped a document's
own words. The pattern is spelled once and a reader must never spell it again:
`FullText.ts` writes it, [Context.ts](../lib/content/extraction/Context.ts) masks every such line the
way it masks an anchor marker, and
[FenceLineUtil.ts](../lib/content/extraction/util/FenceLineUtil.ts) holds the pattern the two share.
A third reader used to be `fullTextDigestOf`, which excluded fence lines so that a verdict word or a
furniture flip changed no digest; it existed for a card's verification record to key on, that record
is gone, and nothing computes a digest of the join any more.

**A block's body never sits on a fence line.** Every block is a BM25 chunk with its fence lines
stripped before tokenizing, and a block whose content is *on* its fence cannot be both stripped and
indexed — which is why links, headers and footers are paired fences here rather than the one-line
form the design sketched. That is the one place the code and
[the design page](./design/picture-descriptions.md) §6.6 differ, and the code is right.

**The structure is produced once and rendered twice.** `joinFullText` returns the blocks as well as
the text, so `buildIndex` takes its chunks from the renderer rather than parsing the file it wrote: a
parser over the rendered form would be a second, weaker answer to which characters belong to which
block, and it would have to guess at a body line beginning `[[`, which a comment or a description may
perfectly well contain.

**Furniture is the record's own flag**, never the corpus-wide rule — settled decision 9, so the join
cannot become a function of a pipeline artifact and a third document's arrival cannot change a file
whose header could not see the change.

Line 1 is the header: `[[vkb:full-text text=<sha256 of text.txt> meta=<sha256 of meta.json>
pictures=<digest over the sorted descriptions>]]`. A reader computes those three digests from the
folder's own inputs, compares them with the line the stored file carries, and serves that file when
they match — so a citation taken out of `full.txt` quotes the bytes the agent was handed rather than
a re-render of them, and a settled corpus costs three digests per document instead of a join that is
built and thrown away. Rendering first and comparing afterwards is the version that read correctly
and cost `vkb context` a full join of every document in the corpus on every sweep.

`writeFullText` is also the **prune**: anything in `pictures/` the current sidecar does not name is
deleted. It is folder-local and needs no lookup — a key this document no longer places has no
description *of this document* to be, and a copy in another folder that still places it is untouched
— and it is skipped entirely when the sidecar is missing or unreadable, **or when no unit of it
states a `pictureRecords` array at all**, because a folder whose record list cannot be read states no
keys and deleting every description on that reading is the one mistake here that nothing could undo.
An omitted key is unknown rather than none, the rule `headers` and `tables` already follow, and the
two populations it covers are real: every sidecar written before extractor v13, and every PDF
extracted on a machine where PyMuPDF was absent.

### Sidecar-only text joins too

Everything the extractor recorded but the flowing text never carried becomes visible here, and it
costs nothing authored: these are mechanical projections of `meta.json`, which is the extraction as
much as `text.txt` is. Comments with their author, date and anchored passage, replies indented; a
deck's chart categories and plotted series; a workbook chart's referenced ranges by role; tracked
deletions; the document's links; a PDF's outline, once at the top, indented by level; a Word
document's headers and footers, once at the top and deduplicated.

**No fixed English word is written into a block's body.** A body is the block's BM25 chunk with the
fence lines stripped, so a word written there is a term in the index — and `categories`, `series`,
`role`, `page` and `(no text)` would each carry a high inverse document frequency in a Dutch corpus
and rank every charted, linked or bookmarked document first for any query that happened to contain
one. It is the `kind`-in-a-Dutch-corpus rule reached from the other side: what *labels* a line goes
on the fence, where the tokenizer never sees it, and a series with no name, a reference with no role
and a link with no anchor text are their values alone rather than a stand-in word standing where the
name is missing. `Bm25.pictures.spec.ts` asserts those five words are absent from the vocabulary —
and, beside it, that the values a person wrote into each of those blocks are present, since otherwise
the absence would be an assertion about blocks nothing built.

Measured on the reference corpus: 302 973 characters, 5.25 % of 5 767 549, over 221 documents — links
247 300 across 152 documents, comments 31 706 across 18, outline 15 399 across 13, spreadsheet chart
references 3 371, chart values 3 128, headers and footers 1 742 across 53, tracked deletions 327. Per
document the median is +31 characters, the p90 +1 092 and the maximum +66 135, which is why links
carry a cap: `LINK_BLOCK_LIMIT_BYTES` (20 KB) per **document**, the rest becoming one
`[[vkb:links · N omitted]]` notice, because eleven documents of that corpus gain more text from their
links than their own `.txt` holds and a document whose every chunk is link text is a document that
floods the index.

**The consequence is stated rather than hidden.** A future sidecar-only extractor bump
that makes *new* text visible changes `full.txt` for exactly the documents that gained text, and
re-chunks exactly those in the index. That is the v7/v11
behaviour rather than the v8–v12 one, and it is right for the same reason: the words a reader could
have leaned on changed. A bump that only adds fields changes no block at all.

### What search does with it — index format v23

`buildIndex` cuts the join. Each fenced block is its own chunk under the anchor of the unit it sits
on, and a picture block's chunk carries `image: <the picture's twelve-hex label>` where the field
named a card `images` entry id before that map was retired — the field keeping its name and changing
what it names, which
is precisely what a format number is for. Three blocks contribute no chunk at all (the ornament
marker, the not-yet-described marker and the omitted-links notice), and neither does a block the
picture verification pass called **`unsound`**: such a block is spliced so a reader can see what was rejected,
and indexing it would rank the corpus on a reading somebody has already disowned.

**The number is 22 and not 21, and both 21s were real.** This shape was one of them; the other
stamped every chunk with its document's card `status` and `confidential` and recorded
`confidentialMarkersFingerprint` beside them. Neither describes the shape a reader now holds, and a
second line of development reaching the same number is a collision rather than a merge, so the merged
shape took the next number and an index calling itself 21 is rebuilt whichever branch wrote it.

**No fence word is a token.** A block's text is its body alone, so `picture`, `chart`, `crop`,
`ornament` and `verified` never enter the vocabulary — the rule that kept a card image's `kind` out of
the index one format earlier, and it matters for the same reason: in a Dutch corpus an English
literal carries a high document frequency and would rank every described picture first for any query
containing the word. [search.md](./search.md) has the format history and the pin.

`SearchOptions.excludeImageChunks` drops every chunk carrying `image`, and
[Brief.ts](../lib/publish/copilot/Brief.ts) sets it — its one caller, and now that the card `images`
map is retired a join-derived picture block is the only thing the flag has left to drop.
**Descriptions never cross the export boundary**,
and there are two doors: the packs and the catalog read `text.txt`, and the brief *searches* — so once
the index is cut from the join a picture block is a hit, and the flag is the only rule that can keep a description
of a confidential deck's diagram out of a pack. `Brief.spec.ts` pins that a corpus with a described
picture produces a brief that never contains the description.

### The two views, and who reads which

`fullTextOf(relpath)` is what a **writer** reads. `fullTextOf(relpath, { withoutDescriptions: true })`
— `vkb context --extracted-only` on the command line — is the view with no picture block in it at
all, not even a marker: the text plus the mechanical sidecar blocks and nothing anybody authored. A
comment or a chart's
plotted values are ground truth exactly as the text is; a picture's reading is not, and the second
view is the one place in vkb where that line is drawn in the text itself. The header's `pictures=`
field leaves with the picture blocks, so that
view is a function of `text.txt` and `meta.json` alone and a description written after a packet was
built cannot make it stale. Both forms of `vkb context` offer the switch: the corpus sweep and
`--anchor`, which slices one unit out of the join at the offsets the join itself reports — the
header line and the document-level blocks stand above every unit and are in no slice.

**The verifier it was designed for is the picture verifier, and that agent reads neither view.** A
description's second opinion is checked against the **crop** it was cut from — a description that
agrees with the document's text and disagrees with the picture is exactly the failure the pass
exists to catch, so handing it the document's words would be handing it the wrong evidence. The
reader the descriptions-free view was also meant to serve, a card verifier, does not exist: a card is
a search signal, read by no agent except through `vkb search`, and nothing verifies one. What the
view is for now is any reader who has to separate what was measured from what was read — a deliverable
being refuted, a person checking a claim — and the two digests this subsystem once offered so that a
card's `verified` record could key on one of them are gone with that record.

**`vkb card packet` prints the join** as its extraction section, through `fullTextOf`, so a card
writer meets every stored description in place, under a note saying a picture block is another
agent's reading; `extractionPath` in `vkb new --json` still names the mechanical half, with
`fullTextPath` beside it rather than replacing it.

### The corpus-wide index

`index/pictures.json` says, per key, which documents place it, how many, its `bytesSha256`, the
smallest and largest coverage seen anywhere, the kinds seen, and whether any folder holds a
description, whether that description carries a verdict, and whether the verdict is unsound. It is
a **derived cache and never a source of truth**: the folders are the truth, the join does not read
it, and deleting it loses nothing a rebuild cannot restore. What it buys is the two questions a
folder cannot answer on its own — *which other documents place this picture*, and *has anybody
described it anywhere*.

It is rebuilt **whole, with no fingerprint**: the expansion table and the dense store are keyed on
what they were compiled from because recompiling them is expensive, while this is a walk of directory
entries plus one small JSON file per document, and a fingerprint would only be a second thing that
can be wrong. The walk **skips every folder whose document the manifest records as deleted**: `vkb
sync` holds the folder of a deletion paired as a possible move + edit until `vkb new --done`, and an
undescribed picture in a held folder was otherwise listed for describing and refused the very
checkpoint that releases the hold. What that costs is the copy-at-sync below, which reads its
sources from this index — a picture only the held folder describes is described again. Its callers are `ensureExpansionTable`'s three, and a reader must never become a fourth.
Four things read it: `vkb new`'s two picture collections, the two writers (which then confirm against
the folders), the copy-at-sync pass, and the corpus-wide furniture rule.

**Copy-at-sync** is the whole payoff of keying a description on the picture. A newly synced or
re-extracted document whose sidecar names a key some folder already describes is given that
description, and its verdict, during the sync and before any agent runs — so a diagram pasted into a
second deck arrives already read. It never overwrites a description a folder already holds, copies
nothing for a key nothing describes, and re-serialises through `writeDescription` rather than copying
the file's bytes, so a copy made from a description an older layout wrote is byte-identical to the
one beside it, which is exactly what the disagreement check reads. On the reference corpus it earns
its place on Office documents — 17 keys in two or more decks — and little on PDFs, 13 raw streams in
two or more files.

### The workflow

`vkb new` lists `picturesAwaitingDescription` and `picturesAwaitingVerification`, one row per
**key** and never per document, and `--done` gates on both — **and on being able to read
`index/pictures.json` at all**: the cache is absent until a corpus has been indexed once and
unreadable when its file is damaged, and both of those produce the two empty lists a finished corpus
produces, so a gate that could not tell them apart checkpointed over every picture in the corpus and
said nothing. A row's crop is looked for in **every** folder that places the key rather than in the
first: the floor is judged per placement, so the document that earns a key a describer is routinely
not the first one holding it.

**An unsound verdict is work, never an end state.** A key whose description a check found unsound is
back in `picturesAwaitingDescription`, and neither the floor nor the furniture rule filters it out —
the rejected reading is spliced wherever the key appears, exactly as a description nobody checked
is, which is why `picturesAwaitingVerification` is unfiltered too. So `--done` refuses until a new
reading has been written and checked sound. New words drop the verdict and queue the reading for a
check; the exact words a check judged NOT sound `fill` refuses at exit 1, telling the describer to
write a fresh description and a person who disagrees with the checker to record their own verdict
with `vkb picture verify "<key>"`. A key found unsound a second time is a finding for a person
rather than a third round: the orchestrator reports it with both checkers' notes, and the person
settles it with that verdict or a corrected `vkb picture fill`. The index records the flag, and a
file written before it existed is refused rather than read without it — read without it, a rejected
key would count as done — so the next `vkb sync`, `vkb index` or `vkb update` rebuilds it; until
then `fill`, `verify` and `packet` say to run `vkb index` rather than that no document places the
key.

`vkb batch prepare describe` and `vkb batch prepare verify-pictures` fan the two out, twenty keys to
an agent, a key handed to exactly one agent — which is what makes the fan-out free of the
two-answers case `fill` refuses. Both run *before* the `create` stage, because a description reaches a card agent only
spliced into the joined text its packet prints: a card written before its pictures are described is
written from a document with holes in it, and nothing afterwards says so — a description moves no
manifest version, so the card never reads as stale. They are two commands for the reason the withdrawn card pair was: the
verify packet is built around the description as `fill` stored it, which does not exist until the
describe run has ended. A checking run that reported any unsound verdict returns `nextSteps` back
through a describe run, and `verify-pictures` says so when it prepares.
[agent-workflow.md](./agent-workflow.md) has the fan-out.

`vkb picture packet` is what an agent reads: per key, the crop's path, the record's kind and
coverage, and per document that places it the unit it sits on with that unit's own text. The unit
text is carried **for legibility only** — the description must not depend on it, because a
description serves every placement of the same key, so it says what the picture shows and never what
it is doing in this document. For a key whose description a check found unsound, the packet also
carries the rejected description and legible text under a `REJECTED` heading, clearly labelled as
rejected, with the checker's `unresolved` notes under "What did not hold" — evidence of a mistake
for the describer to re-read the crop against, never a draft to edit.

## Rules and invariants

- **One document, one folder**, and one module knows its shape. A second join of the tree fails
  `ExtractionLayout.spec.ts`, with two counted exemptions that name a corpus that does not exist yet
  and a layout being retired.
- **`sha256` is the key and `bytesSha256` is the storage.** Read a record through
  `readPictureRecord` and never off the object, or a corpus that has not been re-extracted behaves
  differently from one that has.
- **A description is a claim about a picture, never about a document**, so it is stored under the key
  in every folder that places it, copied into a new document at sync, and never written about the
  role the picture plays where it appears.
- **The describer gets `vkb picture fill` and no other writer**; `vkb picture verify` is the only
  writer of a verdict and is never the describer's to run.
- **Every copy of a key is byte-identical by construction**, so nothing anywhere asks which copy is
  newest — that question is a clock.
- **`full.txt` is a pure function of the folder.** A reader computes it in memory and writes nothing;
  only the three commands that were already rewriting the corpus write the file.
- **The fence is `[[vkb:` on a line of its own**, a block's body is never on it, and the pattern is
  spelled in exactly one place.
- **What the rules classify decides what is listed, never whether a description that exists is
  used.** A furniture key with no description gets the ornament marker; a floored key with none gets
  the not-yet-described marker, so a writer still knows a picture is there.
- **An unsound block is spliced and not indexed.** The reader sees what was rejected; the ranking
  does not.
- **An unsound verdict sends the key back to be described**, whatever the listing rules say, with the
  rejected reading and the checker's notes in its packet; `--done` refuses until a new reading is
  checked sound.
- **Descriptions never cross the export boundary.** The packs read `text.txt`; the brief passes
  `excludeImageChunks`.

## Rejected alternatives

Each of these is an entry in [decisions.md](./decisions.md), dated 2026-09-11, with the measurement
that settled it: descriptions keyed on the document and its anchor; the bytes alone as the key; a
corpus-wide content-addressed store as the source of truth; the corpus-wide furniture rule as an
input to the join; annotated full-page renders instead of crops; the stored bytes as the describer's
input; a 2 400 px crop cap; describing every picture that has a record; a coverage floor alone for
PDF drawing clusters; order-plus-aspect and exact-pixel-dimension matching for `.docx` crops;
assigning an unmatched `.docx` record by position anyway; hashing vector content from the LibreOffice
render, or PDF paths in page coordinates; exposing only the `text.txt` digest to a card's
verification record (moot twice over — card verification is gone and so is every digest of the join);
trusting a description on the describer's word; a series of archived
extractions; a bare `[[` fence; switching PDF text extraction to PyMuPDF; and indexing `full.txt`
only where a join had been written.

## Related

- [Extraction](./extraction.md) — the v13 record, the overlay rule, and the sidecar text this join
  makes visible.
- [Rendering](./rendering.md) — the pages a crop is cut from, and the `.docx` matching measurement.
- [Search](./search.md) — index format v23, blocks as chunks, and the vocabulary rule.
- [The agent workflow](./agent-workflow.md) — the worklist's two picture collections and the two
  picture batch stages.
- [Cards](./cards.md) — why a card carries no reading of a picture any more, and what a card is for.
- [Sync](./sync.md) — steps 4c and 4d, where the copy and the join happen.
- [Configuration](./configuration.md) — `picture_coverage_floor`.
- [Architecture](./architecture.md) — the working directory and who writes which artefact.
- [The design of record](./design/picture-descriptions.md) — the settled decisions, the measurement
  tables and the alternatives, as they stood when the work was agreed.
