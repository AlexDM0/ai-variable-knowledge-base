# Picture descriptions and the per-document extraction folder — the design of record

Status: **built 2026-09-11, merged to `main` 2026-09-12.** Everything in §§1–11 is built: the
per-document extraction folder and its guard, extractor v13 and the crops, the picture store and
`vkb picture`, the join `full.txt`, the index format, and the two picture batch stages. The three
gates of §10 are taken; the numbers there were measured on the reference corpus on 2026-09-11 and are
what the thresholds were set against. The index format this page numbered **21 ships as 22** — the
other line of development reached 21 too, and a second line of development reaching the same number
is a collision rather than a merge. The behaviour is described where behaviour is described —
[`reference.md`](../reference.md), `CLAUDE.md`, **[`docs/pictures.md`](../pictures.md) above all** — and this page stays as the design of
record: what was decided, and against what. **§11's alternatives are in [`docs/decisions.md`](../decisions.md)**, dated
2026-09-11 and moved there when this landed, so the next reader does not rebuild the argument; §11
stays as the record of what this page argued. What it left behind rather than finished is the
backlog entry [`docs/backlog.md`](../backlog.md) records as the picture work's residue.

**What §12 named that is *not* built**, and why, so the difference is not read as an omission:

- **The card side**, all of §7's second half. It was owned by the card work running beside this
  (branch `cards-search-signal`), and nothing under `lib/knowledge/card/`, `lib/knowledge/lint/` or
  `cli/card/` was edited here. **That work has since landed and settled most of it by removal**, and
  §7 now says so: a card's `images` map is retired rather than reconciled, so the 468 of 1 369
  Office keys whose stored hash had moved name entries no card holds; a card is verified by nothing,
  so neither the record nor the digests it would have keyed on exist; and the card lint's citation
  checks went with the field. What survives is one deliberate keep — `vkb new --json`'s
  `extractionPath` still names the mechanical text (§9), with `fullTextPath` beside it rather than
  replacing it, so `cli/card/CardPacket.ts` still prints `text.txt`. That is the one entry
  [`docs/backlog.md`](../backlog.md) still carries out of this list. *(Note of 2026-09-15: that entry landed — the
  card packet composes its extraction section from the join through `fullTextOf`, and
  `extractionPath` still names `text.txt` beside it.)*
- **One place where the built form differs from this page**, because the implementation found the
  page wrong rather than because something was skipped: §6.6's one-line
  `[[vkb:link]] <text> → <url>` form is a **paired fence** like every other block, since a block
  whose body sits on its own fence line cannot be both stripped of that fence and indexed. The same
  correction applies to the header and footer rows. [`docs/pictures.md`](../pictures.md) describes the built form.

Two things that *are* built and were open questions here: gate 1's merge tolerance is 18 pt with a
0.5 %-of-page floor, and gate 3 **refuted** this page's proposed `.docx` matching rule in favour of
the placed box. Both tables in §10 carry the sweep.

> **A design somebody is meant to act on, so its paths are kept current.** `lib/DocumentedPaths.spec.ts`
> scans `docs/design/`; every path here is checked, and its `PROPOSED_PATHS_NOT_YET_BUILT` list holds
> **no entry of this design any more** — every module it would create is a real module. The
> alternatives §11 decided against have moved to [`docs/decisions.md`](../decisions.md), dated 2026-09-11, and stay
> here as the record of what this page argued.

---

## 1. What this exists to fix

A card's `images` map was the only place a picture's content reached the knowledge base, and it was the
wrong place three times over. It lived inside an index: `vkb card fill` replaces a card wholesale, so
a description an agent paid a page read for is gone on the next fill. It is keyed on the document: a
diagram pasted into three decks is described three times, and a renamed deck's description has to be
migrated with the card. And it reaches search as a card chunk rather than as part of the document, so
the text a reader got from `vkb context` for slide 7 never contained what the chart on slide 7 says.
The map is retired; what follows is the design that replaced it.

Beside it sits text the extractor already reads and search never sees. A reviewer's comment, a
chart's series names and values, a tracked deletion, a link's target, a PDF's outline all land in the
sidecar and nowhere else, because `buildIndex` cuts the `.txt` alone. Measured (§10): 303 000
characters across 221 of 411 documents, 5% of the corpus's text, invisible.

Underneath both sits a layout problem, and the fix for it is the fix for the other two. A document's
derived files are spread over two trees and four name patterns — `_extracted/<relpath>.txt`,
`<relpath>.meta.json`, `<relpath>.v<N>.txt` and `_rendered/<relpath>/page-N.png` — and the code
that has to find them all carries that knowledge in twenty places (§3.2): six independent walks of
`_extracted/`, a dozen hand-joined paths, and the shipped workflow script deriving a sidecar's name
by string replacement on the text's. A shared filename predicate in `lib/utils/` exists because two
of those copies once disagreed. Pictures and a joined text would have been a fifth and sixth pattern.

The design in one paragraph: **every document gets one folder under `_extracted/`, holding everything
derived from it, with one module owning that layout and a guard that fails a second join; every
picture in it gets one file, keyed on what the document stores, holding an agent's description that a
second agent has verified; and vkb joins the mechanical extraction, the sidecar's own text and those
descriptions into one full text, which is what agents read and what the index cuts.** Delete the
folder and nothing is left behind. Rename the document and one directory moves. The extraction stays
purely mechanical; the only authored content is the description, it is written through one command,
and it is marked where it is spliced.

Two invariants from `CLAUDE.md` bound it. *The tool never authors an interpretation*: descriptions
are an agent's, `vkb picture fill` validates and stores them, the join copies them, and no line of
vkb composes one. And *everything summarised is adversarially verified against the extraction and the
rendered page*: the joined text is what a **writer** reads, and a **verifier** reads the same text
without the description blocks and checks a picture claim against the crop or the page — never
against another agent's description of it.

---

## 2. Settled decisions

Made 2026-09-11; not to be re-asked.

1. **One folder per document** under `_extracted/`, named with the document's relative path
   including its extension (`_extracted/decks/roadmap.pptx/`), and `_rendered/` folds into it.
2. **One archived predecessor**, `previous.v<N>.txt`, replaced on each version bump; never a series.
3. **Descriptions are per picture, keyed on what the document stores** (§4): the bytes for a plain
   placement, the bytes plus the crop and the overlays for a placement that shows something else, the
   normalised source for vector content. No page-keyed descriptions.
4. **The joined `full.txt` is what agents read and what BM25 cuts.** `text.txt` stays the mechanical
   half — the ground truth an authored claim is checked against. `full.txt` is a pure function of (`text.txt`, `meta.json`,
   `pictures/*.json`) and nothing else, regenerable from a change on any side and computed in memory
   by any reader that finds it absent or stale; extraction stays purely mechanical; agents describe
   separate picture files; the join is a CLI stage and never an agent.
5. **Card `images` goes**, and prose cites the spliced picture by its label (§6.3). The removal was
   the card work's, and it has happened: the field is on `RETIRED_CARD_FIELDS`, `loadCard` drops it,
   and this design's label and store are what replaced it.
6. **Furniture is not described.** A hash the rule in §8 classifies as furniture gets a one-line
   marker, no crop and no listing.
7. **The describer looks at one file per key**: a crop from the rendered page at the picture's first
   placement, between 1 200 and 1 560 pixels wide, the same operation for raster and vector content.
   Raw bytes only as the fallback when no placement resolves.
8. **A description gets a verification pass during processing** (§6.5), by a second agent that is
   not its describer. The processing cycle is sync → extract → describe → verify descriptions →
   join → create the cards. A picture is the **only** thing that gets a second opinion: the card
   pass that once followed was withdrawn with card verification.
9. **A global picture index is a derived cache, never a source of truth.** Folders are the truth; the
   index says where descriptions are and how often a picture recurs, never what a description says,
   and the join never reads it.
10. **A coverage floor bounds the describe run**, `picture_coverage_floor` in `.vkb/config.json`,
    0.06 by default, with the units the layout-risk ranking already marks `high` exempt (§8). Set
    against §10: without it the first run on the reference corpus is ≈19M tokens per pass.
11. **Scope now:** `.pptx`/`.pptm`, `.docx`/`.docm`, `.pdf`, and `.xlsx` pictures as bytes (no
    rendering). **Web/Confluence:** deferred until a source exists. **`.msg` attachments:** not
    pictures of the document; out of scope.
12. **PyMuPDF** joins the venv for PDF picture identity, placement, vector clustering and crops,
    installed by `setup.sh` beside the existing extraction libraries. PDF *text* stays with
    `pdftotext`, so no character of any existing extraction moves.

Defaults taken by the design and open to one objection each: **(A)** the joined text's digest, with
fence lines excluded, is the digest this design exposes for a card's verification record to key on —
whether it does is the card work's call, and the answer turned out to be that there is no such
record, so the digest went with it (§7); **(B)** descriptions never cross the export boundary, and the
brief's search is told so; **(C)** vector identity in Office formats comes from the source XML, never
from a LibreOffice render; **(D)** a key that has a description is spliced wherever it appears, and
the furniture marker is only for a key never described; **(E)** the describer's prompt forbids
describing a picture's *role* in the document — one description serves every placement of the same
key.

---

## 3. The folder

### 3.1 The layout

```
_extracted/<relpath>/               e.g. _extracted/decks/roadmap.pptx/
  text.txt                          the mechanical extraction — the ground truth claims are checked against
  previous.v3.txt                   the one archived predecessor, named with its manifest version
  meta.json                         the sidecar
  full.txt                          the join (§6) — what agents read and BM25 cuts
  pictures/<key>.png                what the describer looks at (§5)
  pictures/<key>.json               the description, written only by `vkb picture fill`
  pages/page-N.png                  the rendered pages, and pages.json beside them
  pages/source.pdf                  the PDF LibreOffice produced (Office formats only; a .pdf
                                    document is rendered from the mirror and copies nothing here)
```

**Why the extension stays in the folder name.** `a.pptx` and `a.pdf` beside each other are two
documents and must be two folders. It reads oddly and is the only collision-free choice; a source
directory cannot share a name with a file beside it, so a folder named like a file collides with
nothing.

**Why the predecessor carries its version.** `archive_extraction` in `py/sync.py` archives only when
an extraction exists, so after a failed extraction the predecessor is not `version − 1`, and
`summarizeDiff` in `lib/content/extraction/Diff.ts` prints the version it compared against. One file,
found by the pattern `previous.v*.txt`; a second one is a defect the join reports.

### 3.2 One module owns the layout, and a guard fails a second join

`lib/platform/ExtractionLayout.ts` is the only module that knows how a document's folder is named
and what is in it: `extractionFolderFor(relativeDocumentPath)`, the basenames (`text.txt`,
`meta.json`, `full.txt`, `pictures`, `pages`, the `previous.v<N>.txt` pattern), and
`walkExtractionFolders()`, the one walk that yields `(relativeDocumentPath, folder)` for every
folder under `_extracted/`. It sits in `lib/platform/` because the label sweep in `lib/corpus/` and
the render cache in `lib/content/` both need the folder and neither may import the other's layer, and
because a walk that yields paths and reads nothing else is a fact about where things are, which is
what that layer holds. `lib/content/extraction/ExtractionFiles.ts` keeps every exported form it has
today and derives each from the layout module, so its eleven callers keep their calls.

**The guard.** `lib/platform/ExtractionLayout.spec.ts` walks every TypeScript source through
`lib/tooling/dev/TypeScriptSourceFiles.ts` and fails on any reference to `EXTRACTED` or `RENDERED`
outside `lib/platform/Paths.ts` (which defines the first) and the layout module, and on the string
literals `_extracted` and `_rendered` anywhere in `lib/`, `cli/` or `skill/process-batch.workflow.js`
outside those two files and the documentation. It is shown to fail by introducing one join of each
form before it is trusted. The inventory it replaces, so the builder opens each and nothing is
missed:

- *Independent walks of `_extracted/`:* `lib/knowledge/search/Bm25.ts`, `lib/knowledge/lint/Lint.ts`
  (card work's folder — the walk moves through the layout module's function without touching the
  check), `lib/knowledge/glossary/Glossary.ts`, `lib/content/language/Detect.ts`,
  `lib/tooling/dev/RetrievalEval.ts`, `lib/content/extraction/ExtractionMeta.ts`, and
  `lib/content/extraction/Context.ts`, which has no `.v<N>` filter today and would search the archive.
- *Hand-joined paths:* `lib/content/extraction/Diff.ts`, `lib/content/extraction/Anchors.ts`,
  `lib/ui/CorpusPayload.ts` (the generated dashboard's builder when this was written; `vkb open`
  replaced it on the same day), `cli/search/SearchCommand.ts`, `lib/tooling/Fixture.ts`,
  `lib/tooling/Init.ts` and `lib/tooling/Update.ts` (the `.gitignore` they write names
  `_rendered/`), `lib/content/Render.ts` (`renderDirectoryFor`, and the LibreOffice profile at
  `_rendered/.libreoffice-profile`, which moves to `.vkb/libreoffice-profile`),
  `lib/knowledge/card/Card.ts` (`migrateRenderCacheForRename` and `removeExtractionArtifactsOf` — card
  work's folder; both collapse to the layout module's folder and are the one edit there this design
  needs, agreed with that work), `lib/corpus/label/LabelEnforcement.ts`, `py/sync.py`,
  `py/extract.py`, `skill/process-batch.workflow.js` (derives the sidecar from the text path by
  string replacement), [`skill/SKILL.md`](../../skill/SKILL.md) and `templates/CLAUDE.md.tmpl` (prose naming both trees).

**What collapses.** `removeExtractionArtifactsOf` and the label sweep become one recursive `rm` of
the folder behind the same `resolveInsideRoot` and symlink refusal; `migrateRenderCacheForRename`
goes, because the rename is `py/sync.py` moving one folder; the shared filename predicate in
`lib/utils/`
goes with its spec and its entry in that folder's pin in `lib/ImportDirection.spec.ts`, because
two callers that delete one folder cannot disagree about which files it holds. `py/sync.py`'s move
**replaces** a destination folder that already exists and never nests — `shutil.move` onto an
existing directory produces `_extracted/new.pptx/old.pptx/`, and a folder already at the new path
belongs to a document the manifest no longer has there.

### 3.3 What the sidecar records about the folder

`render.directory` stays, and is written as `_extracted/<relpath>/pages` relative to the knowledge
base, because three readers open pages through it — [`skill/SKILL.md`](../../skill/SKILL.md), `cli/card/CardPacket.ts` and
`skill/process-batch.workflow.js` — and the first two are not this design's to edit. `vkb update`
step 10 rewrites the field in every existing sidecar as it moves the pages; a sidecar it cannot
rewrite is reported, not skipped silently.

### 3.4 `vkb update` step 10

For every document in the manifest: the text, the newest `<name>.v<N>.txt` (renamed
`previous.v<N>.txt`; older archives deleted, with the count printed), the sidecar and
`_rendered/<relpath>/` into the folder, `render.directory` rewritten, the empty `_rendered/`
removed. Idempotent: a document already in folder form is skipped. A file under `_extracted/` that no
manifest entry maps — the orphan extraction [`docs/backlog.md`](../backlog.md) records for a deleted document with no
card — is **listed and left in place**, never deleted, because deletion is the destructive direction
and the five authored image readings in the reference corpus are exactly what a path-driven sweep
would take. The step runs before step 5's index rebuild, so the index is cut from the new layout.

---

## 4. Identity — extractor v13

The sidecar's `pictureRecords` (v12: `{sha256, coverage, placement}` on `.pptx`/`.docx` units)
becomes the identity of everything the join splices. v13 extends it, and **every extension is
sidecar-only**: the emitted text does not change, so the bump re-chunks nothing in the index and
dropped no card's verification record in the days when cards still carried one.
`lib/content/extraction/ExtractionMeta.spec.ts` pins that with frozen v12 digests of the fixture
set's `text.txt` files, compared against what v13 emits — not v13 against itself.

### 4.1 The record

```jsonc
{ "sha256": "…",          // the KEY: what the description file is named and copied by
  "bytesSha256": "…",     // the stored bytes, or null when the document holds none
  "kind": "raster",       // "raster" | "vector"
  "coverage": 0.31, "placement": "914400,685800,7315200,4114800",
  "paragraph": null,      // an integer on .docx records, null elsewhere
  "furniture": false }    // the per-document rule's verdict on THIS placement (§8)
```

`kind`, `bytesSha256` and `furniture` are required in v13; a v12 record reads as `kind: "raster"`,
`bytesSha256` equal to its `sha256` and `furniture: false`. `furniture` is the per-document rule
written per record rather than only counted per unit as `templatePictures` is, because the crop
script and the listing both have to know *which* record is the ornament, and the record is the only
place that can say so without re-running the rule. The key and the bytes are two fields because they answer two
questions: *what did the reader see* and *is this the same picture*. Deduplication and the furniture
rules use `bytesSha256`; the description file and its copies use the key.

### 4.2 What the key is over

The rule is one sentence — **the key is over what the document stores that decides what the page
shows** — and the cases are where the stored bytes are not that:

- **A plain raster placement** (`.pptx`, `.docx`, `.xlsx`): the bytes. The v12 identity, unchanged.
- **A cropped or overlaid placement.** Word and PowerPoint crop by storing an `a:srcRect` beside the
  untouched original, and a label or arrow drawn over a picture is a separate shape; the same bytes
  then show different content per placement, and a description copied from one placement to the
  other would be wrong. The key is `sha256(bytes ‖ srcRect ‖ the normalised XML of every shape drawn
  over the picture on the same unit)`, and **drawn over** is three tests rather than an intersecting
  box: the shape comes **later in the unit's drawing order** (a `p:spTree` is drawn in document
  order; in a Word body, `behindDoc` then `relativeHeight`), it **draws something** (text, a fill or
  a line — an empty placeholder does not), and it covers at least
  `PICTURE_OVERLAY_MIN_AREA_FRACTION` (2%) of the picture's own area. A Word drawing's box counts
  only when both axes are stated against something fixed on the page, because a `paragraph`-relative
  offset says nothing about where a drawing in *another* paragraph sits. A placement with no
  `srcRect` and nothing drawn over it is plain. Gate 4 in §10 has the measurement, which is also
  written beside the constant in `py/extract.py`.
- **A picture shape with no bytes.** 20% of the reference corpus's picture shapes (41% of those in
  extracted decks) carry a blip with no `r:embed` — linked pictures, placeholders, media
  references — and v12 gave them no record. v13 keys them on the normalised `p:pic` element, with
  `bytesSha256: null`. They get a crop and a description like any other; they simply never
  deduplicate across documents unless the shape XML is identical, which a copied shape's usually is.
- **A PDF raster.** PyMuPDF's `xref_stream_raw(xref)` is the stream as stored — `extract_image`
  re-encodes non-JPEG streams to PNG, the poppler problem over again — and `get_image_rects(xref,
  transform=True)` gives every placement, including one reached through a nested form XObject, where
  `get_image_bbox` raises. When a placement's rectangle has an aspect ratio more than 2% off the
  image's pixel aspect, the image was clipped or scaled non-uniformly and the key is
  `sha256(stream ‖ placed width ‖ placed height)`; otherwise the stream alone.
- **Office vector content** — a chart (`c:chart` part), a SmartArt (its `dgm:` data part), a group of
  drawn shapes: the part's XML normalised (whitespace collapsed, `r:id`/`r:embed` and relationship
  target names removed, and every `a:off` removed so the key is origin-relative and the same chart at
  another position on another slide hashes alike). Its placement is the frame box; its coverage the
  frame's share of the unit. Never from a LibreOffice render, which churns per version (default C).
- **PDF-native drawings.** `page.cluster_drawings()` groups paths into regions; the key is over the
  path commands translated to the cluster's origin and rounded to 0.5 pt, colours and widths kept.
  Which clusters count is §8's floor and the merge step §10 gate 1 sets: on the reference corpus 51%
  of raw clusters are rules and bullets under 0.5% of the page, and the one page the known
  vector-chart gap was named for fragments into 20 clusters none above 7.5%, so clusters are merged
  by proximity before the floor is applied, and the merge tolerance is the number gate 1 still owes.
- **Location.** `.pptx`/`.pdf` records carry the unit and the box; `.docx` records carry the
  paragraph index, because `_docx_pictures` walks `wp:inline` and then `wp:anchor` as two passes today
  and its order is not document order — v13 walks the body once, in order. `.xlsx` records come from
  the package's `xl/drawings/*.xml` and `xl/media/*` read through `zipfile`, never through a
  non-read-only `openpyxl` load; each carries its anchor cell as the placement.

### 4.3 Setup

`setup.sh` step 3 installs `pymupdf` and `pillow` into the venv on the same line as `python-pptx`,
`python-docx`, `extract-msg` and `openpyxl` — the create path, the repair path and both printed
fallback commands — so a venv that exists without them is offered the install rather than failing
inside `py/extract.py`; its import check grows `fitz` and `PIL`, and so does
`lib/tooling/dev/TestPythonVenv.ts`'s, so a suite that shells out to the extractor skips rather than
fails on a venv from before this design. PyMuPDF is AGPL-licensed, which binds a distributed
derivative and not a local CLI invoking it as a library in the user's own venv; the decision record
says so, so the question is not re-opened by the next reader who notices the licence.

---

## 5. The describer's input — `pictures/<key>.png`

One file per key, written after the pre-render pass by `py/pictures.py`, which is handed the folder
and, for a `.pdf` document, the mirror path of the source — a PDF is passthrough in
`lib/content/Render.ts` and nothing is copied into `_extracted/`; an Office document's pages come
from `pages/source.pdf`, the file the converter already keeps under that name.

- **The crop.** PyMuPDF renders the record's placement rectangle at the DPI that makes the crop
  `PICTURE_CROP_MIN_WIDTH` (1 200 px) wide, capped at `PICTURE_CROP_MAX_WIDTH` (1 560 px). The floor
  is what makes a 6%-coverage chart's axis labels legible where a 150-DPI page would not; the cap is
  where the vision API downscales anyway (≈1 568 px on the long edge), so pixels above it are paid
  for in file size and thrown away. At the stated rate a crop costs half to one page read; a 2 400 px
  crop would have cost two (§10). Written once per key, at the **first** placement.
- **Why a crop and not the bytes.** Word's own picture cropping is an instruction beside an untouched
  original; labels and arrows drawn over a picture are separate shapes; vector content has no bytes;
  EMF/WMF pictures are unreadable outside a renderer. The crop is what the reader sees, uniformly.
  The bytes remain the *identity*, which is a different job.
- **`.docx` matching.** A Word file has no pages until LibreOffice makes them, and nothing in the PDF
  names paragraph 12's picture. Records are matched to the PDF's image placements by their **placed
  box**: `wp:extent` states it in EMU, `get_image_info` states each placement's bbox in points,
  EMU→points is exact, and the two are compared within **0.5 pt**, greedily, taking each body
  drawing in document order and the first unconsumed placement in page order. An unmatched record
  falls back to the bytes and is **never** assigned by position, because a crop of the wrong picture
  is a described picture that is not the picture.
  *This bullet said **exact pixel dimensions** with repeated XObjects set aside until gate 3 measured
  it; LibreOffice resamples every picture to its placed resolution, so that rule assigned 4 of 1 162
  placements against the placed box's 1 159, and the set-aside applied on top of the placed box drops
  it to 18 by removing one avatar per utterance. §10 gate 3 carries the numbers.*
  Vector records — a chart, a SmartArt, a group, all of them drawings with no `a:blip` — are matched
  to `page.cluster_drawings()` regions by order and by aspect within 2%; the reference corpus holds
  none, so that half is unmeasured and `py/pictures.py` says so.
- **Fallback.** A record whose placement is null, or a `.docx` record the match could not place,
  gets its raw bytes written as the file (raster only). A vector record with no placement gets no
  file and is listed by `vkb new` as undescribable. `.xlsx` records always get the bytes, since a
  workbook is never rendered. The file's provenance — crop or bytes — is carried into the description
  as `describedFrom`.
- **Furniture and the floor are not cropped.** A key the rules in §8 exclude from the describe run
  gets no `.png`; if the corpus-wide index later finds it described elsewhere, copy-at-sync (§9)
  supplies the description without a crop ever existing here.

The describer's packet is `vkb picture packet <key>…` in `cli/picture/PictureCommand.ts`: per key,
the crop's path, the record's kind and coverage, the unit it sits on in each folder that places it,
and that unit's text from `text.txt` — the last for legibility only, since the description must not
depend on it (default E).

---

## 6. The store, the two writers and the join

### 6.1 `pictures/<key>.json`

```jsonc
{
  "schemaVersion": 1,
  "key": "…",
  "kind": "chart",                       // IMAGE_KINDS as today, plus "logo" and "decoration"
  "description": "…",                    // prose: what the picture shows and what it says
  "text": "…",                           // the words legible in it, verbatim; '' is allowed
  "describedFrom": "crop" | "bytes",
  "describedAt": "2026-09-11T…",         // recorded and displayed, compared by nothing
  "verified": null | { "sound": true, "unresolved": [], "verifiedAt": "…" }
}
```

The shape was drawn as `ImageDescription` minus `anchor` — the anchor is a property of a placement, and a
description serves every placement — and minus `pictureSha256`, which is the file's name. Both of
those names are gone with the card's map; the shape above is the whole of it now, and its `kind` list
is `PICTURE_DESCRIPTION_KINDS` in `lib/content/extraction/PictureStore.ts`, the tool's definition of
record rather than a restatement of `IMAGE_KINDS`. `kind`
gains `logo` and `decoration` so the describer can say a picture is furniture the rule missed; the
join splices those as the marker. Every copy of a key is byte-identical by construction; nothing
anywhere asks which copy is newest, because that question is a clock.

### 6.2 `vkb picture fill <key>`

The one writer of a description, in `cli/picture/PictureCommand.ts`, with the shape validated in
`lib/content/extraction/PictureStore.ts`. It reads a JSON object off stdin exactly as
`vkb extract fill` does, refuses a key no folder in the corpus places (read from the index of §9,
then confirmed against each folder's own sidecar before writing), and writes the file atomically
(`lib/platform/AtomicFile.ts`) into **every** folder whose sidecar names the key. It **refuses**
when the copies it finds already disagree with each other, unless `--replace` is given, so two
describers that were handed the same key cannot leave the corpus holding both their answers; the
describe stage prevents that upstream by making the key, not the document, its unit of work (§9).
It **drops** `verified` when the new `description` or `text` differs from the old (compared before
and after, so an idempotent re-fill keeps it) — the rule `card fill` follows for the same reason.

**The describer gets this command and no other writer.** Today's describer "is handed no card to fill
and no command that could fill one" ([`skill/batch-processing.md`](../../skill/batch-processing.md)), and that stays true.

### 6.3 `full.txt` — the join

`lib/content/extraction/FullText.ts` is `joinFullText(text, sidecar, descriptions)`, a pure function
over strings and parsed JSON, unit-tested with no working directory, and two readers of the folder:
`fullTextOf(relpath)`, which returns the file when its header matches the folder and otherwise
**computes the join in memory and writes nothing**; and `writeFullText(relpath)`, which runs in
`vkb sync`, `vkb index` (and the rebuild after a label commit in `vkb open`) and `vkb update`. A read that computes is not a
write, so the frozen-working-directory rule holds, and every reader — `vkb context`, `vkb search`'s
in-place rebuild, `vkb extract fill` on an image document, a corpus
between update steps — gets a current view whether or not a join has run. **The join reads the
folder and nothing outside it**; the index of §9 is not an input (settled decision 9).

Per unit, in this order: the unit's text exactly as `text.txt` has it; the sidecar blocks of §6.6;
then one block per record, in record order (after the record's paragraph on a `.docx`):

```
=== Slide 7 ===
<the slide's text>

[[vkb:picture ab12c3d4e5f6 · chart · 2 of 3 on this slide · from crop · verified]]
<description>
<legible text>
[[/vkb:picture]]

[[vkb:picture 9f8e7d6c5b4a · recurring ornament, not described]]
[[vkb:picture 7a6b5c4d3e2f · diagram · 3 of 3 on this slide · not yet described]]
```

- **The fence is `[[vkb:` … `]]` on its own line**, and nothing else. `SLIDE_MARKER` and
  `SHEET_MARKER` in `lib/content/extraction/Anchors.ts` are `^=== … ===$`, page breaks are `\f`, and
  a document's own text can hold `[[wiki links]]` — a Confluence export is made of them — which a
  bare `[[` fence would have masked and stripped. `lib/content/extraction/Context.ts` masks every
  `[[vkb:` line the way it masks anchor markers.
- **The marker's last word** is `verified`, `unverified` or `unsound` (§6.5), so a writer knows what
  it is leaning on; it is on the fence line precisely so a verdict changes no digest.
- **The header.** Line 1 is `[[vkb:full-text text=<sha256 of text.txt> meta=<sha256 of meta.json>
  pictures=<sha256 over the sorted description files>]]`. `fullTextOf` compares all three;
  `fullTextOf(relpath, { withoutDescriptions: true })` — the measurements-only view, text plus sidecar
  blocks and no picture block — compares the first two only, so a fresh description does not make
  the verifier's text stale.
- **The label** — the first twelve hex characters of the key — is how prose cites a picture:
  `[picture: ab12c3d4e5f6]`. `lib/content/extraction/PictureStore.ts` exports the label rule and
  `pictureLabelsOf(sidecar)`, which the card work resolves a citation against (§7). Twelve is ample
  for the label's actual scope, uniqueness inside one document — 2.6 × 10⁻¹² at the corpus's largest
  document, 8 × 10⁻¹⁰ across its 673 Office keys — and a collision inside one document's records is
  checked at join time and reported.
- **Pruning.** Anything in `pictures/` that the current sidecar does not name is deleted by
  `writeFullText` — folder-local, no lookup, and no loss corpus-wide if another folder still places
  the key.

### 6.4 The index — format v22

> _[Note of 2026-09-16: the shipped number is **v23**. The join and the fence rule below are
> unchanged; 23 added the stripping of a card chunk's cited anchors, which this design does not
> touch — see [`search.md`](../search.md).]_

`buildIndex` in `lib/knowledge/search/Bm25.ts` cuts `fullTextOf(relpath)` instead of `text.txt`.
Each picture block is its own chunk under the unit's anchor, carrying `image: <label>` where a card
chunk carried the entry id, with the fence lines stripped before tokenising so `picture`, `chart`,
`crop`, `ornament`, `verified` and the label never enter the vocabulary — the `kind`-in-a-Dutch-corpus
rule, one format over. A furniture or not-yet-described marker contributes no chunk, and neither
does a block whose description is `unsound`. The `image` field stops meaning "card entry" once the
card work removes the map; that change of meaning is what the format number is for, and
`INDEX_FORMAT_VERSION` was to move from 20 to 21. **It ships as 22**: the card work reached 21 too —
stamping each chunk with its document's card `status` and `confidential`, and recording
`confidentialMarkersFingerprint` — so two different shapes called themselves 21, neither describes
what a reader holds, and a second line of development reaching the same number is a collision rather
than a merge. Both entries stand in `lib/knowledge/search/Bm25.ts`, unfolded, because a number has to
stay readable as a claim about a shape.
The page prints the same
"described from the page, not extracted" suffix it prints today; the field name does not change, so
the pin on it is unaffected. That page is `vkb open`'s, which replaced the generated dashboard on the
same day this design was built: `ProvenanceNote` in `lib/ui/web/ResultRowParts.tsx` renders the
suffix, and `lib/ui/server/SearchOperation.spec.ts` is where an `image` chunk reaching a hit is
pinned end to end. The two names this paragraph carried until that merge were the generated
dashboard's browser script and its search suite, and both went with the page.

`SearchOptions` gains `excludeImageChunks`, and `lib/publish/copilot/Brief.ts` sets it (§7).

### 6.5 `vkb picture verify <key>` — the second opinion

A description is a claim about pixels, and it is checked against them by an agent that did not write
it — as a card was checked against its document when this was written, and a card is not checked at
all any more, which leaves a picture as the one thing in vkb that gets a second opinion.
`vkb picture verify <key>` is the **only** writer of the `verified` record:
the caller supplies the verdict (`sound`, `unresolved[]`), the command stamps the time and fans the
record out to every copy as `picture fill` does. The verifier's packet is the crop and the
description, and nothing else — not the unit's text, because a description that agrees with the
slide's text and disagrees with the chart is the case the pass exists to catch.

The join marks each block `verified`, `unverified` or `unsound`; an unsound block is spliced with its
description so a reader can see what was rejected, and is not indexed. `vkb new` lists
`picturesAwaitingVerification` beside `picturesAwaitingDescription`, and `--done` gates on both. An
unsound verdict puts the key back in `picturesAwaitingDescription`, whatever the floor and the
furniture rule say, with the rejected reading and the checker's `unresolved` notes in its packet, so
`--done` refuses until a new reading is checked sound. In
the batch pipeline the two are two stages, `describe` and `verify-pictures`, because the verify
packet is built around the description as `picture fill` stored it, which does not exist until the
describe run has ended — the same reason the card pair was two commands, before that pair was
withdrawn and `create` became the one card stage.

### 6.6 Sidecar-only text joins too

Everything the extractor reads but the `.txt` never carries becomes visible to search here, and it
costs nothing authored: these are mechanical projections of `meta.json`, which is the extraction as
much as `text.txt` is. Measured on the reference corpus (§10): 303 000 characters, 5.25% of the
text, 82% of it links. Under each unit, after the text and before the picture blocks:

| Sidecar field | Block | Notes |
|---|---|---|
| `comments` (Word, deck, workbook; `replies`) | `[[vkb:comment · <author> · <date> · on "<anchoredText>"]] … [[/vkb:comment]]` | One block per comment, replies indented; `cell` named on a workbook comment. |
| `charts` (`title`, `plots[].categories`, `series[].name`/`values`) | `[[vkb:chart <n> of <m> · <chartType> · "<title>"]] … [[/vkb:chart]]` | Categories as a header row, one line per series — the values a reader sees drawn. Largest in the corpus: 2.7 KB. |
| `spreadsheet.charts` (`references` by `role`) | `[[vkb:chart <n> · "<title>"]] … [[/vkb:chart]]` | The referenced ranges' roles and sheets; values are in the sheet text already. |
| `trackedChanges` deletions | `[[vkb:deleted · <author> · <date>]] … [[/vkb:deleted]]` | Insertions are inline in the text already (v7). A deleted block supports only a claim that the text *was removed*; the verify prompt says so. |
| `links` (`text`, `url`) | `[[vkb:link]] <text> → <url>` | Capped at `LINK_BLOCK_LIMIT_BYTES` (20 KB) per document, the rest as one `[[vkb:links · N omitted]]` line: eleven documents in the corpus gain more than their own text from links alone, the largest 66 KB. |
| `outline` (PDF) | `[[vkb:outline]] … [[/vkb:outline]]` | Once, at the top, indented by `level`. |
| `headers` / `footers` | `[[vkb:header]] …`, `[[vkb:footer]] …` | Once, at the top, deduplicated. |
| `headings`, `diagrams`, `tables` | — | Already in `text.txt`; nothing to add. |

Every block is fenced on the same terms as a picture block and is its own chunk under its anchor,
fence words stripped. **Consequence for the digest, stated rather than hidden:** a future
sidecar-only extractor bump that makes *new* text visible — the workbook comments
[`docs/backlog.md`](../backlog.md) still lists, say — changes `full.txt` for exactly the documents that gained text,
and for a card keyed on the joined digest (default A) orders their re-verification and nobody
else's. That is the v7/v11 behaviour rather than the v8–v12 one, and it is right for the same
reason: the words a card could have leaned on changed. A bump that only adds fields (v13's `kind`,
`bytesSha256` and `paragraph`) changes no block and no digest.

---

## 7. The interface to the card work, and the export boundary

**Amended after the merge with `cards-search-signal`: most of this section is moot, and it is moot
by removal rather than by being built.** The card work landed while this branch was open, and it
settled three of the four things this section was written to hand over. A card is a search signal —
read by no agent except through `vkb search`, and **verified by nothing**, because verifying card
prose cost ~22M tokens per full pass on a 499-card corpus. So there is no card verification record
for a digest to key on, and default A has no subject; `extractionDigestOf` and `fullTextDigestOf`
were removed with it, the second having never acquired a production reader. And a card's `images`
map is **retired here** rather than reconciled: a picture is described once per picture, in the
picture store, so there is nothing to migrate a card's entries into and no `ImageDescription` shape
to enumerate the fields of. `PICTURE_DESCRIPTION_KINDS` began as a restatement of the card schema's
`IMAGE_KINDS` and is now the tool's definition of record for what a picture may be called; the one
restatement left is the describer's prompt in `skill/process-batch.workflow.js`, held against it by
`lib/ProcessBatchWorkflow.spec.ts`.

What this design provides, and what still stands:

- **Two views of one text.** `fullTextOf(relpath)` is what a *writer* reads; `fullTextOf(relpath, {
  withoutDescriptions: true })` — the text plus the mechanical sidecar blocks, no picture block — is
  the view with nothing authored in it, so a comment or a chart's values are ground truth exactly as
  the text is while a picture's reading is set apart. The verifier it was drawn for is the
  **picture** verifier, and that agent reads neither view: its evidence is the crop (§6.5). What the
  second view is for is any reader separating what was measured from what was read.
- **The label and its lookup.** `[picture: <twelve hex>]` is the citation form;
  `pictureLabelsOf(sidecar)` in `lib/content/extraction/PictureStore.ts` is what resolves it,
  and `readDescription(folder, key)` is what a renderer that wants the prose calls.
- **Two things kept unchanged for that work's sake, and both still earn it:** `render.directory` in
  the sidecar (§3.3), which `cli/card/CardPacket.ts` joins with a unit's `renderedPage` to name the
  page a reader opens, and `extractionPath` in `vkb new --json` (§9). That second one was the last
  piece of this handover left open, and it closed on 2026-09-15 without moving the field: the card
  packet composes its extraction section from the join through `fullTextOf`, so a card agent meets
  every stored description in place, and `extractionPath` still names `text.txt` beside
  `fullTextPath`.

**Descriptions never cross the export boundary** (default B), and there are two doors. The packs and
the catalog (`lib/publish/catalog/ListSources.ts`) read `text.txt`. The brief
(`lib/publish/copilot/Brief.ts`) *searches*, through `searchMany` over the index, and once the index
is cut from
`full.txt` a picture block is a hit; it therefore passes `excludeImageChunks` — its one caller, and
with the card `images` map gone a join-derived picture block is the only thing that flag drops — and
`lib/publish/copilot/Brief.spec.ts` pins that a corpus with a described picture produces a brief that
never contains the description. A picture in a confidential deck and a public one has one
description, and this is the only rule that cannot leak it.

---

## 8. Furniture and the floor — what gets described

**The per-document rule** in `py/extract.py` is unchanged and still only demotes: a picture is
furniture when the same picture recurs on at least `TEMPLATE_PICTURE_REPEATS_ON_UNITS` (3) units of
the document **and** covers at most `DECORATIVE_PICTURE_COVERAGE` (6%) of the unit. Unmeasured
coverage is never small.

**The corpus-wide rule** is computed over `bytesSha256` in the index of §9: furniture when the bytes
appear in at least three documents and the largest coverage seen anywhere is at most 6%. On the
reference corpus it adds **one** key the per-document rule missed (5 corpus-wide, 21 per-document,
17 per-document only) and is insensitive to the threshold between 3% and 10%, so the figure is
inherited from the per-document rule rather than load-bearing. It decides what `vkb new` lists and
what copy-at-sync may skip; it is **not** an input to the join, which reads the folder alone.

**The floor.** `picture_coverage_floor` in `.vkb/config.json`, default 0.06: a record whose
coverage is below it is not listed for description, **unless its unit's `layoutRiskPriority` is
`high`** — a near-empty page whose only content is a small picture is exactly the case the ranking
already knows about. The default is set against the measured population (§10): without a floor the
corpus holds ≈4 520 describable keys, 85% of them PDF-side and half of the PDF rasters one-off icons
under 6%; at 0.06 it holds ≈3 100, ≈13M tokens per pass at the describer's measured rate rather than
≈19M. A corpus that wants everything sets it to 0.

**What the classification decides** is what the join splices and what is listed, never whether a
description that exists is used (default D): a key with a description gets the block wherever it
appears; a furniture key with none gets the ornament marker; a floored key with none gets the
not-yet-described marker, so a writer knows a picture is there; a description whose `kind` is `logo`
or `decoration` splices as the marker.

---

## 9. The global index — `index/pictures.json`

A derived cache beside `bm25.json`, written through `writeFileAtomically`, rebuilt by
`lib/pipeline/PictureIndex.ts` from every folder's `meta.json` and `pictures/` listing in `vkb sync`,
`vkb index` and after a describe or verify stage — the same three callers `ensureExpansionTable`
has, and a reader never becomes a fourth. Delete it and nothing is lost; delete a folder and the next
rebuild drops the entry.

Per key: the folders that place it, the document count, `bytesSha256`, the smallest and largest
coverage seen, the kinds seen, whether any folder holds a description, whether it is verified, and
whether that verdict is unsound. Four readers:

1. **`vkb new`** lists a key once, as `picturesAwaitingDescription`, only when no folder has a
   description and the key is neither furniture nor under the floor, or when its description's
   verdict is unsound, whatever those rules say; and once as
   `picturesAwaitingVerification` when it has a description and no `verified` record. The `--json`
   contract's `schemaVersion` moves to 3: the two collections are new, `fullTextPath` joins
   `extractionPath` on every document row (the first names `full.txt`, the second keeps naming
   `text.txt` so the card work's readers are unmoved), and `extractionPath`'s *value* changes with the
   layout. `--done` gates on both collections being empty.
2. **`vkb picture fill` and `vkb picture verify`** fan out through it, then confirm against each
   folder's sidecar. **The describe stage's unit of work is the key, never the document**:
   `vkb batch prepare describe` groups keys, and a key is handed to exactly one agent, which is what
   makes the fan-out free of the two-answers case §6.2 refuses.
3. **Copy-at-sync.** A newly synced or re-extracted document whose sidecar names a key some folder
   already describes gets the description (and its verdict) copied into its own `pictures/` during
   sync, before any agent runs. On the reference corpus this earns its place on Office documents
   (17 keys in two or more decks) and little on PDFs (13 raw streams in two or more files).
4. **The corpus-wide furniture rule** of §8.

The index says *where* descriptions are; the join reads the folder's own file. When the two disagree
the folder wins and the next rebuild corrects the index.

---

## 10. Measurements

Taken 2026-09-11 on the reference corpus: 411 v12 sidecars (267 PDF, 63 pptx, 58 docx, 13 msg,
10 xlsx), 281 source PDFs of 2 276 pages, PyMuPDF 1.28.2 in a scratch venv. Counts only; the
scripts and their outputs hold no document name, hash or content.

**Population.** 1 976 v12 records over 673 unique bytes hashes (648 pptx, 25 docx; none spans both
formats); records per document median 12, p90 121, max 282, with seven Word files holding 1 155 of
the 1 162 docx records over 40 hashes (one Teams avatar per utterance). 575 of the 1 389 pptx
pictures the sidecar counts have no record — §4.2's no-bytes case. PDF side, from PyMuPDF: 5 595
raster placements over 1 450 raw streams (84% of placements at or under 6% of the page); 5 714 raw
drawing clusters over 2 519 origin-relative path hashes, median cluster 0.38% of the page, 51% under
0.5%, 2 031 at or over 6%, 1 285 at or over 15%; 1 147 pages (50%) with vector content and no
raster at all — the population the vector identity exists for.

**Recurrence.** Bytes in ≥2 documents: 17 (8 under 6% everywhere); ≥3: 6 (5); ≥5: 3; ≥10: none.
PDF raw streams in ≥2 files: 13; path hashes in ≥2 files: 184.

**What a describe run costs**, at the describer's measured rate (3.4k tokens per read plus 16.9k
onboarding per agent of 20 reads, ≈4.25k per key), per pass, verification doubling it:

| Population | Keys minus furniture | Under 0.06 | Under 0.15 |
|---|---|---|---|
| Office raster | 651 | 520 | 448 |
| PDF raster | 1 426 | 705 | 519 |
| PDF vector (raw clusters) | 2 429 | 1 742 | 1 129 |
| Office vector | 14 | 14 | 14 |
| **Total / tokens per pass** | **4 520 / ≈19M** | **≈3 000 / ≈13M** | **≈2 100 / ≈9M** |

Per-key versus the per-placement scheme it replaces: 4 520 reads against 13 285.

**The join's added text.** 302 973 characters, 5.25% of 5 767 549 text characters, over 221
documents: links 247 300 (152 documents), comments 31 706 (18), outline 15 399 (13), spreadsheet
chart references 3 371 (2), chart values 3 128 (3 documents, 11 charts, 132 values), headers and
footers 1 742 (53), tracked deletions 327 (1). Per document median +31, p90 +1 092, max +66 135; no
chart text above 2.7 KB.

**Crop geometry**, 4:3 picture on a 16:9 slide or an A4 page, at 1 token per 750 px² (an
assumption): a page at 150 DPI is ≈3 000 tokens; a 1 200 px crop ≈1 440 whatever the coverage; a
2 400 px crop ≈5 760, and pixels above ≈1 568 on the long edge are discarded by the API before
tokenising. A 6% picture needs ≈425 DPI for 1 200 px; a 60% one, ≈135.

**Twelve-hex labels.** Birthday bound n² / (2 · 16¹²): 2.6 × 10⁻¹² inside the largest document (39
unique), 8 × 10⁻¹⁰ across the 673 Office keys, 3.6 × 10⁻⁸ across all ≈4 520; fourteen characters
would be needed for a corpus-wide citation at 10⁻⁹, and the label is not one.

| # | Gate | Decides | Result |
|---|---|---|---|
| 1 | Merge tolerance for PDF drawing clusters: the `x_tolerance`/`y_tolerance` and minimum path count at which the known vector-chart page (318 paths, 20 raw clusters, largest 7.5%) becomes one region above 6% without merging a dashboard's tiles into its table rules. | §4.2's merge step; whether the floor alone suffices. | **Taken: 18 points, with a 0.5%-of-page floor after the merge — `PDF_DRAWING_MERGE_TOLERANCE_POINTS` and `PDF_DRAWING_REGION_FLOOR` in `py/extract.py`, where the table below is repeated beside the code.** Swept at 3 (PyMuPDF's default), 6, 9, 12, 13, 14, 15, 16, 17, 18, 20, 24 and 36 points over all 281 PDFs and 2 276 pages, against two populations: the gap page, and the 347 pages carrying ≥2 000 characters with drawn lines on them, which must **not** merge into one region. <br><br>tolerance → corpus regions / ≥0.5% / ≥6% ‖ gap page regions / largest ‖ dense-text pages whose largest region reaches 50%: **3 pt** → 5 714 / 2 774 / 2 031 ‖ 20 / 7.5% ‖ 115 of 347 · **12 pt** → 3 124 / 2 528 / 1 963 ‖ 9 / 18.4% ‖ 122 · **16 pt** → 2 688 / 2 383 / 1 956 ‖ 3 / 48.8% ‖ 126 · **18 pt** → 2 606 / 2 391 / 1 901 ‖ 2 / 48.8% ‖ 126 · **24 pt** → 2 508 / 2 350 / 1 886 ‖ 2 / 48.8% ‖ 126 · **36 pt** → 2 155 / 2 144 / 1 812 ‖ 1 / 50.7% ‖ 142.<br><br>16 pt is the knee — where the gap page's tiles stop being twenty things and where all 13 dashboard-style pages in the corpus first carry a region above 30% — and **18 pt is the smallest setting at which that page is one region above the floor**: its second region is 0.3% of the page and the floor drops it, leaving one region at 48.8%. The control does not move for it (126 against 115 at 3 pt, 11 newly merged pages), where half an inch buys nothing more and costs 27. **No minimum path count is used**: the floor after the merge does that job, and a count would have had to be justified separately. So the floor alone does **not** suffice — at 3 pt, 51% of clusters are under 0.5% and a 6% floor keeps one tile of the gap page's chart; merge first, then floor. |
| 2 | Unique keys minus furniture, and the cost of the first run. | The floor's default and that it is configurable. | **Taken**: 0.06, ≈13M per pass. |
| 3 | `.docx` picture-to-page match by exact pixel dimensions with header/footer XObjects set aside, on a sample with more than three informative documents. | Whether Word crops are relied on or Word descriptions come from the bytes. | **Taken, and it refuted the proposed rule.** Measured over the corpus's 10 `.docx` with picture records — 1 162 placements, 40 stored-byte hashes. **Exact pixel dimensions with XObjects on ≥3 pages set aside: 4 of 1 162 placements, 4 of 40 keys, every key in 2 of 10 documents.** LibreOffice does not preserve pixel dimensions; it resamples to the *placed* resolution (100×100 avatars arrive as 91×91 and 69×69; one 2 400×1 350 picture placed three times arrives as 755×331, 771×324, 783×319 and 786×318, three of them crops whose aspect does not survive either). The rule settled on is the **placed box**: `wp:extent` in EMU against `get_image_info`'s bbox in points, EMU→pt exact, greedy in document order over page order, tolerance 0.5 pt — **1 159 of 1 162 placements (99.7%), every key in 9 of 10 documents**, identical at 0.5 pt and 2 pt. The repeated-XObject set-aside applied on top drops it to 18 of 1 162 (it removes one avatar per utterance) and is **not applied**; requiring the assignment to be monotone in page order costs 7 and buys nothing. The three failures are one document LibreOffice re-laid out at sizes the file states nowhere, and they fall back to their bytes. So **Word crops are relied on**, and an unmatched record is never assigned by position. `py/pictures.py`'s docblock carries the same numbers beside the code. |
| 4 | What "drawn over" means, once the first wiring measured 49% key inflation: the rule was "any shape whose bounding box intersects the picture's", and a slide's body placeholder routinely reaches across a picture while lying under it. | Whether a key parts from the bytes, and how often. | **Taken, and every part of it moved.** Measured over the corpus's 242 Office source documents — every `.pptx`/`.pptm`/`.docx`/`.docm` it holds, which is a wider population than the extracted sidecars §10's header counts — 3 768 raster placements (2 588 in decks, 1 180 in Word files) over 1 165 stored-byte hashes, keys · hashes split · largest split: **intersecting box 1 735 · 191 · 44**, narrowed with no minimum area 1 382 · 91 · 23, **at 2% 1 369 · 85 · 22**, at 5% 1 361 · 81 · 22, at 10% 1 330 · 67 · 17, at 25% 1 281 · 54 · 12, and with no overlay rule at all (crops only) 1 198 · 20 · 5. The narrowing is three tests and they are worth very different amounts: over the deck half alone, 1 675 keys become 1 341 on **drawing order**, 1 339 on **visible content** and 1 326 on the **2% minimum area**. Drawing order is almost the whole of it. The Word half is a separate finding: `relativeHeight` alone takes Word from 43 keys to **971**, because all 1 155 anchored drawings in the corpus are positioned `page` horizontally and `paragraph` vertically — one avatar per utterance in exported chat transcripts — so every one of their boxes collided with every other in its document (121 drawings each seeing the other 120, up to 282 seeing 281). Requiring both axes to be stated against something fixed on the page returns it to 43. The 2% rather than 5% is the one number a count could not settle: of **20** sampled placements that keep an overlay key at 2% and sit above the describe floor, rendering the page showed something actually drawn over the picture in **16**, and the four it did not cover 2.9%–10.0% of it — right among the genuine ones, eight of which have no overlay above 5%. The two populations interleave, so the minimum area is a floor against corner touches and nothing more. |

---

## 11. Alternatives decided against

Recorded so the next reader does not rebuild the argument. **They have moved to [`docs/decisions.md`](../decisions.md),
dated 2026-09-11**, and stand here as the record of what this page argued before the build.

- **Descriptions keyed on the document and its anchor** (page-keyed). Covers vector content for free
  and dies with the document, but describes context rather than the picture, is re-done for every
  reuse, and has no identity a `card fill`-style refusal can check.
- **The bytes alone as the key.** The bytes are not what the page shows where a placement is cropped
  or overlaid, and copy-at-fill would then copy one placement's reading onto another's content. The
  key covers what the describer saw; the bytes stay beside it for recurrence.
- **A corpus-wide content-addressed store as the source of truth** (`_pictures/<key>.json`, one
  copy). Cleanest deduplication and no fan-out on write; rejected because deletion then needs an
  orphan sweep with a lookup, which is what the folder layout exists to remove, and because a
  confidential document's description could outlive it.
- **The corpus-wide furniture rule as an input to the join.** It would have made `full.txt` a
  function of a pipeline artifact, put a content → pipeline import into the tree (R1), and let a
  third document's arrival change a file whose header could not see the change.
- **Annotated full-page renders instead of crops.** Keeps the caption and needs no matching step;
  rejected once the store became one file per key, because a picture then wants looking at once,
  not once per placement.
- **The picture's stored bytes as the describer's input.** Loses Word's crops and every overlaid
  label, cannot show vector content, and cannot open EMF/WMF. Kept only as the fallback.
- **A 2 400 px crop cap.** Two page reads per crop at the stated rate, and above what the API keeps.
- **Describing everything with a record.** ≈19M tokens per pass on the reference corpus, 85% of it
  PDF-side, half of that one-off icons under 6% of a page. The floor with the `high` exemption keeps
  the pages that need a reader and drops the icons.
- **A coverage floor alone for PDF drawing clusters.** 15% loses the motivating page entirely; 6%
  keeps one of its twenty tiles; wholesale is 5 714 clusters, half of them rules and bullets. Merge
  first, then floor.
- **Order + aspect-ratio matching for `.docx` crops.** Fails wherever a header carries a logo, which
  is most corporate templates.
- **Exact pixel dimensions for `.docx` crops, with repeated XObjects set aside.** This was the rule
  this page named until gate 3 measured it, and it is wrong on both halves: LibreOffice resamples a
  picture to its placed resolution rather than preserving its pixel dimensions (4 of 1 162 placements
  matched), and the set-aside removes a picture legitimately repeated across pages — one avatar per
  utterance of a meeting transcript — which costs the placed-box rule 1 141 of its 1 159. The placed
  box (`wp:extent` against the PDF's bbox, within 0.5 pt) is the rule.
- **Assigning an unmatched `.docx` record by position anyway.** A crop of the wrong picture is a
  described picture that is not the picture; the uncropped bytes are a worse input rather than a
  wrong one.
- **Hashing vector content from the LibreOffice render.** Churns on every LibreOffice upgrade.
- **Hashing PDF paths in page coordinates.** The same chart at another position gets another key;
  translate to the cluster origin first. The same for `a:off` in Office group XML.
- **Exposing only the `text.txt` digest for a card's verification record.** A re-description would
  then leave every card that leaned on the old description verified. Moot twice over now: cards carry
  no verification record, and no digest of the join is computed at all (§7).
- **Trusting a description on the describer's word.** Every other authored claim in vkb got a
  second opinion when this was written; the verify pass costs one crop read per key, once. Cards
  have since stopped getting one — verifying prose cost ~22M tokens per full pass — and the argument
  survives the change, because a crop is a page a verifier can read in one look while a card is the
  whole of a document restated.
- **A series of archived extractions.** Nothing diffs v1 against v3; the diff summary compares
  against the predecessor and nothing else, so one file is the whole need.
- **A bare `[[` … `]]` fence.** Would mask and strip a document's own wiki links.
- **Switching PDF text extraction to PyMuPDF while it is in the venv anyway.** Would move characters
  on every PDF page — which then dropped every verification record in the corpus, and now re-chunks
  every PDF in the index — for no gain a reader can see.
- **Indexing `full.txt` only where a join has been written.** Every path that reaches `buildIndex`
  without a sync — an image reading, a label commit, `vkb search`'s in-place rebuild, a corpus
  mid-update — would have lost the document; the in-memory join costs a string operation.
- **An `image-stale` lint rule.** Already rejected in [`docs/cards.md`](../cards.md) and still wrong here.

---

## 12. Build plan

Worktree `.claude/worktrees/picture-descriptions`, branch `picture-descriptions`, Opus agents by
file ownership, each slice with its own typecheck, lint and tests, shared registration files
(`cli/CommandTable.ts`, `cli/HelpText.ts`, `lib/tooling/Completion.ts`) edited additively after a
re-read. The review before merge is at high effort and every new guard is shown to fail when its fix
is reverted.

**Wave 1 — the folder (no behaviour change beyond the paths).** One agent on the layout module and
its guard plus the TypeScript inventory of §3.2 (`lib/platform/ExtractionLayout.ts` and its spec,
`lib/content/extraction/ExtractionFiles.ts`, `lib/content/Render.ts`, `lib/platform/Paths.ts`, the
seven walkers, the hand-joins in `lib/` and `cli/`, `lib/knowledge/card/Card.ts`'s two functions,
`lib/corpus/label/LabelEnforcement.ts`, deletion of the shared filename predicate in `lib/utils/`
and its pin); one on the Python side (`py/sync.py`, `py/extract.py`, `py/make_test_fixture.py`); one on
`lib/tooling/Update.ts` step 10, `lib/tooling/Init.ts`'s `.gitignore`, `skill/process-batch.workflow.js`,
[`skill/SKILL.md`](../../skill/SKILL.md), `templates/CLAUDE.md.tmpl` and the docs rows. Contract between them: §3, stated in
each prompt. Lands as one commit and is the baseline the rest builds on.

**Wave 2 — identity and the store, in parallel.** Extractor v13 (`py/extract.py`,
`lib/content/extraction/ExtractionMeta.ts` and its frozen-digest pin, `setup.sh` installing `pymupdf`
and `pillow`, `lib/tooling/dev/TestPythonVenv.ts`) and the crops (`py/pictures.py`, wired into
`lib/pipeline/ExtractPass.ts` after the pre-render), with gates 1 and 3 taken first by that agent and
their numbers written into §10 before the merge tolerance and the `.docx` rule are final; beside it
the store, its writers and its packet (`lib/content/extraction/PictureStore.ts`,
`cli/picture/PictureCommand.ts` — `fill`, `verify`, `packet` — `lib/pipeline/PictureIndex.ts`, the
`picture_coverage_floor` default in `lib/constants/CorpusDefaults.ts`, the registration files).

**Wave 3 — the join and the workflow, in parallel.** The join and what reads it
(`lib/content/extraction/FullText.ts`, `lib/content/extraction/Context.ts`,
`lib/knowledge/search/Bm25.ts` v21 with `excludeImageChunks`, `fullTextDigestOf`,
`lib/publish/copilot/Brief.ts` and its spec); beside it the workflow surface
(`cli/worklist/WorklistRecords.ts`, `cli/worklist/NewCommand.ts`, `cli/batch/BatchCommand.ts` with
the `describe` and `verify-pictures` stages keyed on pictures, `lib/tooling/batch/GeneratedBatchWorkflow.ts`,
`skill/process-batch.workflow.js`, [`skill/batch-processing.md`](../../skill/batch-processing.md)). The card stages of the batch,
`cli/card/CardPacket.ts` and [`skill/card-guide.md`](../../skill/card-guide.md) are left as they are for the card work.

**Wave 4 — documentation.** [`reference.md`](../reference.md), `CLAUDE.md` (the Map, the Facts, the in-flight note),
[`docs/extraction.md`](../extraction.md), [`docs/search.md`](../search.md), [`docs/rendering.md`](../rendering.md), [`docs/agent-workflow.md`](../agent-workflow.md),
[`docs/architecture.md`](../architecture.md), [`docs/configuration.md`](../configuration.md); the [`docs/decisions.md`](../decisions.md) entries from §11; this
page's status line. [`docs/cards.md`](../cards.md) is the card work's.
