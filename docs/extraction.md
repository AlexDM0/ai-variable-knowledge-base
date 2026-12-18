# Extraction

Extraction is what a document *becomes* once vkb has it: a plain `text.txt` transcript in the
document's own folder under `<kb_dir>/_extracted/`, chunked per slide, page or sheet so search hits
carry anchors, and a `meta.json` sidecar beside it holding everything an agent would otherwise
reconstruct by parsing the text or calling around the CLI. One document, one folder — named with the
document's relative path, extension included — holding every file vkb derives from it: the text, the
sidecar, the one archived predecessor (`previous.v<N>.txt`), the joined `full.txt`, the `pictures/`
crops and their descriptions, and the rendered `pages/`.
`py/extract.py` writes both halves; the TypeScript side owns the sidecar's `language` and `render`
records and the schema that validates the whole of it. The
extraction is the ground truth every claim written from the corpus is taken from, which is why almost
every decision on this page is about what the text layer may and may not be made to say. The command
flags are documented in the [command reference](./reference.md).

## How it works

![Extraction dispatch and the sidecar](./images/extraction-dispatch.png)

### Formats and the marker contract

`py/extract.py` turns pptx/pptm/docx/docm/pdf/xlsx/msg into plain text under
`<kb_dir>/_extracted/<relpath>/text.txt`,
chunked per slide/page so search hits carry anchors. Any other file type is tracked in the manifest
but never extracted, so "no extraction" is its permanent state rather than a failure to retry — but
a format that holds *text* nobody reads (`.doc`, `.txt`, `.eml`, an OpenDocument file) is
**reported** as a gap by `vkb sync`, `vkb status` and `vkb lint` rather than skipped in silence. That
report exists because of a `.pptm` deck with an ordinary text layer that sat invisible to search for
a corpus's whole lifetime while nothing anywhere said it had been skipped; `.pptm` and `.docm` now
route through their existing parsers.

The emitted file is plain `.txt` with `=== Slide N ===` / `=== Table N ===` / `=== Sheet: name ===`
markers — a parsing contract consumed by
[Anchors.ts](../lib/content/extraction/Anchors.ts), `vkb diff`, `vkb context`, the BM25 chunker and
`vkb glossary scan`. Table rows are still pipe-joined in the `.txt` *and* kept structurally in the
sidecar; speaker notes keep their `[Notes]` prefix and are excluded from the near-empty-text
character count. `.pptm`/`.docm` route through the pptx/docx extractors. Two further scaffolding
markers are emitted where the format has something to say that the flowing words cannot carry:
`[proposed change — <author>, <date>]` on a Word paragraph carrying a tracked insertion, and the
`[hidden slide — not shown when the deck is presented]` / `[hidden sheet — not shown when the
workbook is opened]` notices.

### Word documents

A Word paragraph is read by **walking** it rather than through python-docx's `paragraph.text`, which
is `xpath("w:r | w:hyperlink")` — direct children only — so a run nested in `w:ins`/`w:del` reached
it through neither, and `CT_R.text` does not xpath `w:delText` either. What that emitted was an
intersection matching no state Word can show: insertions dropped as if rejected, deletions dropped
as if accepted.

Now a **tracked insertion is in the flowing text**, where its author put it, under one `[proposed
change — <author>, <date>]` marker on its paragraph — the words are content a card may need and a
search must reach, and the marker is what stops a proposal being read as an assertion. A **tracked
deletion is in the sidecar only**: a document proposing to stop saying words must not have them
quotable from its extraction. The marker is English like every other piece of scaffolding, is one
per paragraph rather than per run ([Context.ts](../lib/content/extraction/Context.ts) masks only
line markers, so a per-run wrapper would land in every `vkb context` snippet), and its characters
are excluded from the near-empty-text count exactly as `=== Table N ===` already is.

The same walk reaches header and footer **text boxes**, which `part.paragraphs` never returned — it
gives a part's direct paragraphs only, so **67 of 67 `.docx` sidecars on the real corpus stated
`headers: []` and `footers: []` while 88 of 100 carried `w:txbxContent` in one of those parts** — and
an empty array there means "looked, found none", so the feature had been *denying* since v4, never
once returning a non-empty answer. Measured blast radius: 3 of 100 `.docx` gain text (the
tracked-change ones, verified by re-extracting them under v6 and v7 and comparing bytes); the 67
footer corrections move no text digest and order no re-reading.

`.docx`/`.docm` sidecars also carry `emphasis` — the spans the document highlights, colours away
from its body text, underlines or strikes through. **Sidecar-only; the emitted text does not
change**, so the bump moves no chunk digest and re-embeds nothing. The words reach the text layer and the
fact that somebody marked them does not, which is the one part of a Word document the `.txt`
structurally cannot carry, so a reader who needed to know which passage was highlighted had no
recourse but the rendered page. Measured on the corpus that motivated it: of 35 `.docx` pages a
reference pass said needed the page image, 7 needed it for nothing but this, and exactly 1 for
something a renderer alone could settle.

Beside them sit `comments`, `links` and `headings`, and floating `wp:anchor` pictures are counted at
last. Comments are the starkest of the four — neither converter passes a markup option, so a
reviewer's question was reachable from neither the text nor the rendered page, and 113 of them
across 26 documents existed nowhere a reader could get at. Links carry the referent of a reference
the text keeps only the label of; headings are the nearest thing to an anchor a format without pages
can offer. And `document.inline_shapes` xpaths `wp:inline` only, so six documents said `pictures: 0`
while holding **1 002** `wp:anchor` pictures — the same denial `headers`/`footers` made before v7,
corrected the same way. Those 1 002 are avatars at a thousandth of a page, so counting them required
teaching `rank_layout_risk` that a picture recurring *within* a one-unit document is the furniture a
picture recurring *across* units already was; without that the six would have ranked `medium` on
ornament. Six documents move from `none` to `medium`, every one of them a document that does contain
pictures.

### Presentations

A deck's shapes are emitted in **approximate visual order** — top to bottom by 0.5-inch row band,
then left to right, XML index breaking ties — rather than the XML order python-pptx hands out, which
is whatever the deck's edit history left behind and the root of the order-derived-pairing and
transposed-label failure classes. Placeholders resolve their position through the slide layout, and
groups are recursed into; they were dropped entirely before. It stays an approximation:
multi-column layouts and overlapping shapes still mislead, so rendered-page verification of any
pairing claim remains mandatory.

**A hidden slide is why `page-N.png` is not always `slide N`.** LibreOffice does not export a slide
the deck marks `<p:sld show="0">`, while the extractor numbers every slide there is (python-pptx's `presentation.slides` iterates every one), so one hidden
slide shifts every later page by one. The text layer now says a slide is hidden — that is what
`[hidden slide — …]` under its marker is for — but it does not and cannot say where the *page* went,
because whether one was exported at all depends on the converter: the sidecar's per-slide
`renderedPage` is the only thing that answers that. Measured on the reference corpus when the mapping
was built: **17 of 109 rendered `.pptx` sidecars** recorded `anchors.count` above `render.pageCount`, one deck at 7 slides
to 4 pages — every reader that opened `page-3.png` to check `slide 3` on one of those was
reading a different slide, with no way to tell. Each unit of a deck therefore carries `hidden` and
the `renderedPage` it actually maps to, `null` for a hidden slide LibreOffice dropped, about which a
layout-dependent claim is then unverifiable — `null` states that *this* export has no page for the
slide, not that no converter would have made one, and PowerPoint in the same chain does keep them.
The slide's text stays in the `.txt` and its anchor stays citable: the mapping is a bridge between
the two numberings, never a renumbering of either.

**Marking hidden slides and sheets in the text is a deliberate one-off cost.** The notice changes the
emitted `.txt` of every document that hides something: on the reference corpus that is the 17 decks
whose `anchors.count` exceeds their `render.pageCount`, plus the 3 of 22 workbooks that hide a
sheet. `vkb extract --all` lists them under `[text-changed]`, and the next index rebuild re-embeds
their chunks, once. It is paid because the alternative is worse in the
direction that matters: a hidden sheet's rows reach the `.txt` under the same marker as a live
sheet's, so a reader who never opens the sidecar quotes withdrawn numbers as current.

**A deck's reviewer comments are in the sidecar and nowhere else.** PowerPoint keeps them in package
parts of their own — the modern threaded shape (`ppt/comments/modernComment_*.xml`, since 2018) and
the legacy one (`ppt/comments/commentN.xml`), both read — and python-pptx models neither, so until
now they reached no artefact vkb produces: not the extracted text, and not the rendered page either,
because none of the three converters that turn a deck into pages draws its markup. A deck could look
finished in everything a reader could see while several named people were still arguing on one
slide. On the corpus that motivated this: **272 comments and 60 replies across 31 of 133 decks**.
Each one is recorded with its slide anchor, author, timestamp, text and threaded replies; `[]` means
the deck was commented on by nobody, and the key absent means the format's extractor does not look —
or looked and could not read what it found, which is withheld rather than reported as `[]`, since a
deck whose comment part will not parse must not be served as a deck nobody commented on. They are
deliberately **not** in the `.txt`, on the same reasoning that keeps a tracked deletion out of it: a
comment is conversation *about* the content, not something the document asserts, and in the flowing
text one reviewer's doubt becomes quotable as the deck's own claim — as well as a BM25 token and a
`vkb context` snippet that nothing downstream could tell apart from the slide.

A deck's charts are recorded the same way, and with the same limit stated rather than papered over. A
`c:chart` part keeps its own cache of the worksheet range it draws — the numbers PowerPoint renders
from when the embedded workbook is closed — so `charts` carries each chart's `anchor`, `chartType`,
`title` and `plots[].series[].values`, and a figure a chart states no longer costs a page read that
recovers it only when the plot prints it. **The values are recoverable; the labels usually are not.**
On the 133-deck corpus this was measured against, all 90 chart parts across 9 decks cache their
values, 16 cache a per-point label (12 as categories, 4 as a scatter plot's X values) and 6 name
their series; the other 74 reference an embedded workbook, and all 74 of those workbooks are
`.xlsb`, which nothing in this toolchain can open. So an absent label is recorded as absent and never
index-matched onto a value — manufacturing a value↔item pairing inside `_extracted/` would put a
claim into the layer every other rule here treats as measurement. A chart's anchor therefore still
ranks `high`: which item a number belongs to, the colour coding, the axis scale and the annotations
remain the page's answer. A combination chart keeps its plots apart, each with its own type and its
own categories, so the line's labels are never offered as the columns'.

A deck's **SmartArt** is the one place this rule points the other way. A `p:graphicFrame` holding a
diagram carries no text frame at all, so its words used to reach no artefact — not the `.txt`, not
the sidecar, not the search index — and the anchor count flagged a graphic whose every label was
invisible. The words are in `ppt/diagrams/dataN.xml`, one point per element with its text in
ordinary DrawingML paragraphs, and unlike a chart's cached numbers they are the document's own words
shown on the slide: they are emitted into the `.txt` at the frame's place in the slide's reading
order, and `diagrams` records what a flat run of text cannot — each node's `depth` and the `edges`
between them, arrow labels included. Order is the diagram's own statement of sequence, not the
drawing's geometry: on the reference corpus geometry contradicts it on 2 of 6 diagrams, reversing a
snake-shaped nine-step flow and splitting four label/description pairs into two flat lists to be
zipped by position. A diagram's anchor still ranks `high` — a cycle, a funnel, a matrix and a flat
process produce identical records — and a graphic whose data part cannot be read is counted in
`diagramsUnreadable` rather than published as a diagram holding no words.

### PDFs

A **PDF's** tables come from the tag tree the file itself carries, which `pdftotext` never exposes:
poppler's `pdfinfo -struct` names the elements and `-struct-text` prints real `Table`/`TR`/`TH`/`TD`
ones with the text each cell owns, and reading them costs two more processes and no new dependency.
The cheap tag-only pass runs first, and the expensive text pass only for a document whose tags
declare a table; it is also the *check* on that pass, since parsing fewer tables than the tags
declare means the text pass lost some, and the answer to that is "nothing looked", never `[]`. It
matters most where a corpus is dominated by wiki or web exports, whose tables *are* the content —
measured on a 281-PDF corpus when the tables were built, 210 documents gain 1 091 tables and 16 000
cells, where before every
one of them stated `tables: []`. Three things to know when reading one:

- **A PDF's table has no anchor.** The tag tree is document-wide and names no page — `pdfinfo`'s
  `-f`/`-l` do not scope it — so `anchor` is `null`, exactly as it is for a Word table. Recovering
  the page by finding a table's cell text back in a rendered page was tried and removed: the cells
  that survive `pdftotext -layout` as one contiguous line are the boilerplate ones a wiki export
  repeats in every table, so the test locked onto whichever page happened not to interleave them.
  One 20-page document came out with 12 of its 17 anchors wrong and thirteen different tables all
  claiming page 18. A wrong anchor is validated by `vkb lint` and trusted by every card citing it; a
  missing one costs a reader one search.
- **Cell text is glued where the page wraps.** `-struct-text` drops a line break inside a cell
  without putting anything in its place, so a wrapped sentence reads `…the objectives thecustomer
  aims…`. The `.txt` carries it spaced correctly — quote from there, and use the cells for the
  pairing.
- **An untagged PDF has no `tables` key at all.** A Power BI, Visio or print-to-PDF export carries no
  structure tree; its pages are full of things a reader calls tables, drawn as lines, with nothing in
  the file saying so. `[]` there would be a denial nothing looked for, so the key is omitted — 12 of
  the corpus's 281 PDFs. A *tagged* PDF that declares no table does say `[]`, and that is a finding
  about what the document marks up.

**`links` and `outline` are the two things a PDF states that `pdftotext` deletes.** A link reaches
the text layer as its anchor text with the href thrown away, so the extraction carries the reference
and not the referent — and in a wiki export the anchor text is routinely the bare `#1`,
which names a work item that is now nowhere in the corpus. Measured on a real corpus: 4 047 link
annotations across 243 PDFs, of which none reached any `.txt`. `links.targets` gives each one its
page, its words and its url, deduplicated rather than dumped — poppler emits an `<a>` per text box a
link crosses, so one clicked sentence arrives as three runs, and a target on three or more pages is
furniture (a header logo) recorded once with `repeatedOnPages` saying how far it recurs. Over 281
PDFs that ladder takes 6 784 raw runs to 1 144 rows. Links that go nowhere but the document itself —
a contents entry — are counted in `intraDocumentJumps` and not listed: poppler renders them as a path
to the HTML file it *would* have written, a filename invented by the converter and present in no
PDF, and `outline` answers "which sections, on which pages" from the document's own bookmarks
instead. That outline (`title`/`page`/`level`) is in the text layer in no form at all, and the long
reports carry the big ones — 175, 106, 74 and 67 items — precisely where finding the right page costs
the most; a bookmark the converter cannot place on a page of this document is counted in `omitted`
rather than listed under a page number the document has not got. An empty `targets` says **nothing
links from this document's text**, which is less than "this document points nowhere": a link
annotation lying over a logo or a picture is named by no text and reaches no record, and of the
corpus's 245 link-bearing PDFs 151 yield an anchor at all. Both fields are **sidecar-only**: the
emitted `.txt` is byte-identical, so no chunk digest moves for them.

### Workbooks

Because a spreadsheet is never rendered, its extraction is the only record of it that will ever
exist, and anything missing from it is lost outright rather than merely expensive to reach. So the
sidecar's `spreadsheet` block states four things the `.txt` structurally cannot, one entry per
worksheet.

**Visibility.** `state` is `visible`, `hidden` or `veryHidden`, and `hiddenRows` / `hiddenColumns`
are inclusive ranges with an exact count beside them. A hidden sheet's rows reach the text under
exactly the same `=== Sheet: … ===` marker as a live one — the marker is a parsing contract with the
chunker and cannot carry the state — and a hidden row reads like its neighbours, so a card could
quote last year's plan as the current one with nothing anywhere to contradict it. Measured on a
22-workbook corpus: 3 workbooks hide 8 sheets between them (one hides four consecutive as-is
analyses), 3 hide 164 rows and 4 hide 138 columns. The ranges are compressed rather than listed per
row, because a sheet may declare a million of them; the counts stay exact when the listing is capped,
so a capped sheet says how much it hides rather than looking tidier than it is. Hidden rows and
columns are still in the `.txt` in full — the sidecar is the only thing that says they are off the
screen — and the column ranges are clamped to the sheet's used width, because a `<col>` hidden out to
XFD is Excel tidying empty space rather than a workbook concealing anything.

**What a number is displayed as.** Excel stores a value and shows it through a mask, and only the
value reaches the text: `columnFormats` gives each column its dominant mask and a `kind` —
`percentage`, `currency` or `number`. `Team budget 2026`'s cell `AL4` arrives as `187500.66666666666`
where the sheet reads `€ 187,501`, and a percentage column arrives as `0.0685` where the sheet reads
`7%` — the second changes the answer rather than its tidiness, by a factor of a hundred, and nothing
in the text betrays it. 517 columns across the corpus gain a mask (437 currency, 9 percentage, 71
plain). What has to agree is the mask and not the cell style: a banded table alternates two styles
down one column while every cell prints the same euro sign, and reading that as disagreement withheld
59 of those columns. `General` is never reported (it is the absence of a mask, where the stored
number is what is shown) and neither is a column whose numbers really do disagree, so an absent
column says less than a present one. Dates need none of this: openpyxl resolves a date-formatted
number before the text is written, which is why they were already right.

**What its charts plot.** `spreadsheet.charts` names each chart the workbook draws, the sheet it is
drawn on and the ranges behind it — the `<c:f>` string verbatim, the sheet that range names and the
role it has there (`categories`, `values`, `xValues`, `yValues`, `bubbleSizes`, `name`, `title`).
Ranges and never values, which is the difference from a deck's `charts`: a `.pptx` chart's cache is
the only copy of its numbers anywhere in that package, while an `.xlsx` chart plots cells this same
extraction already carries in full, and a second copy would go stale against them with nothing to say
which to believe. The field earns its place through the join to the sheet list above it: a chart
can sit on a *visible* sheet while every range it plots lives on a *hidden* one, so
without the ranges that honest `hidden` reads as "discount those rows" pointed at exactly the numbers
the picture is built from. Measured on the same 22 workbooks: 21 chart parts across 4 files, 18 of
them in one, 102 ranges between them, all resolving to a sheet the extraction carries. Both chart
vocabularies are read — Excel 2016 gave waterfall, treemap, sunburst, histogram, box-and-whisker,
funnel and map charts a part and a namespace of their own, and the corpus holds none, so reading only
the older one would have passed every measurement here while reporting `[]` for a workbook built in a
current Excel. `chartsUnreadable` counts the parts that could not be read at all, including one
reached through a chart relationship that turns out not to be a chart: without it a corrupt part and
a chartless workbook would make the same statement, and for the one format that is never rendered
that statement is all a reader gets.

**What it says in colour.** A fill is routinely a cell's *only* content, and a workbook is never
rendered, so a colour the text layer cannot carry reaches no artefact at all without this. `Example risk
assessment` draws its heatmap as nine empty cells filled in three colours, keyed by three more empty
swatches beside the words "Kritiek",
"Minder kritiek" and "Niet kritiek" in column I: fifteen lines of pipes with the finding rendered as
blanks. Each sheet's `fills` gives the palette it paints with — every distinct fill, with its cell,
row and empty-cell counts — and a map of the cells carrying a fill that *marks*. Only an `rgb` colour
yields a hex: a `theme`, `indexed`, `auto` or tinted colour is recorded as the reference it is and
counted into `unresolvedCells`, because resolving one would put a derived colour where measurements
go — 42,177 of the corpus's 45,829 filled cells, 92%, are those. Most of the rest is furniture: a fill
averaging three cells or more on the rows it touches is a header row or a banded table (42,887 cells)
and white is Excel killing gridlines (758), leaving 2,184 marks across 12 workbooks. Furniture keeps
its counts *and the rows it covers*, so the one shape the rule gets wrong — a status colour painted
across a whole record — is still findable. `conditionalFormats` records the rules a sheet declares and
**never evaluates one**: `$G5="Kritiek"` painting a red `dxf` says which cells *would* be red, and
deciding which ones are is a computed claim.

A workbook's `comments` are there for a reason the other fields do not have: a spreadsheet is never
rendered, so it is the one format with no page image to fall back on and the mechanical extraction is
the only record that will ever exist of it. Nothing reached that record before — openpyxl implements
threaded comments not at all, and skips even the legacy ones in the read-only mode a million-row
sheet forces — so 208 comments across 8 workbooks of the corpus that found this were lost outright.
They are kept **out of the emitted text** on the reasoning that already keeps a `.docx`'s tracked
deletions out of it: a comment is conversation *about* the content, not something the workbook
asserts, and putting it in the `.txt` would make it quotable as though the sheet said it. Excel writes
most comments twice — a modern thread plus a legacy copy so older readers can display something — and
the copy is recognised and dropped, so one comment is one record rather than two.

All of the visibility, number-format and colour work is **sidecar-only** — none of those three fields
puts a character into the emitted `.txt`, verified over every workbook in that corpus, so no chunk
digest moves for any of them. That is a claim about *these fields*, not about the file as a whole:
the hidden-sheet notice is a separate, deliberate text change, and the 3 of 22 workbooks that hide a
sheet change text once because of it. Reaching it costs no extra
read of the file: openpyxl's streaming row parser already fills the row and column dimensions as a
side effect and throws them away, so vkb drives that parser directly and keeps them. Because each
row's dimension entry is folded into a range and dropped as it goes, that is *less* memory than
before, not more: a 1,000,000 × 5 sheet with an attribute on every row peaked at 714 MB and now peaks
at 330 MB, while a plain one is unchanged at 329 → 331 MB.

It answers the person↔role question from cell structure rather than from zipping two flat lists in
reading order. The rendered page still arbitrates when the structure itself is visual — an unnamed
column that shifts people onto the wrong job titles never reaches the text layer at all.

### The sidecar (`meta.json`) field by field

Beside every `text.txt` sits a `meta.json` written by the same pass, holding what an agent
would otherwise reconstruct by parsing the text or calling around the CLI. Its TypeScript half is
`ExtractionSidecar` in [ExtractionMeta.ts](../lib/content/extraction/ExtractionMeta.ts); its Python
half is `py/extract.py`. Python owns `anchors`, `units` and `tables`; the TypeScript side owns
`language` and `render`; `extractorVersion` is written in both and pinned by
`ExtractionMeta.spec.ts`.

| Field | What it holds |
| --- | --- |
| `schemaVersion` | The sidecar's shape. It is `1` and has stayed `1` — the additions below are additive and optional, and `extractorVersion` is the field that says an extraction is worth redoing. |
| `extractorVersion` | Which extractor wrote this, so a corpus can say that its extractions predate the current machinery. Currently `13`. |
| `extension` | The source document's extension, which is what decided the dispatch. |
| `anchors` | The anchor universe: the anchor `unit` word for this format, the `count`, and a workbook's `sheetNames`. |
| `units` | One `ExtractionUnit` per anchor: `anchor`, `textCharacters`, the `charts`, `pictures`, `diagrams` and `tables` on it, the layout-risk `flags`, and then `pictureCoverage`, `templatePictures`, `layoutRiskPriority`, `hidden`, `renderedPage` and `pictureRecords`. `pictures` counts rasters and is **`null` when nobody looked** — a page whose graphics read threw, or a document whose graphics could not be opened — with `pictureRecords` absent beside it; `0` would be the page denying a picture on a read that never happened. |
| `tables`, `tablesOmitted` | Every table with its **rows and cells intact** rather than pipe-joined into a line, and the count of the ones a cap left out. |
| `headers`, `footers`, `trackedChanges`, `emphasis` | A `.docx`'s parts, its tracked deletions, and the spans it highlights, colours, underlines or strikes through — marks the flowing text cannot carry, where the mark is often the meaning. |
| `comments`, `commentsOmitted`, `commentsUnreadable` | Reviewer conversation, in one shape for every format that has it: 113 in Word, 272 in decks, 208 in workbooks. The key absent means the format's extractor does not look, or looked and could not read what it found. |
| `links`, `outline`, `headings`, `headingsOmitted` | The referents the text keeps only labels of, a PDF's own bookmarks, and a Word document's heading tree — the nearest thing to an anchor a format without pages can offer. |
| `charts`, `chartsOmitted` | A deck's chart parts with the numbers they plot. |
| `diagrams`, `diagramsOmitted`, `diagramsUnreadable` | What each SmartArt connects. The node texts reach the `.txt` as well, so the block itself is the hierarchy and the arrow labels. |
| `spreadsheet` | A workbook's per-sheet visibility, hidden ranges, number formats, chart ranges and fills. |
| `provenance`, `reading` | Where the document came from, and an authored image reading where one exists. |
| `language` | The detected per-document language, written by the TypeScript pass. |
| `render` | `status` (`rendered` / `not-renderable` / `failed`), `directory` (`_extracted/<relpath>/pages`, relative to the knowledge base), `pageCount` and `reason` — where the rendered pages are, or why there are none. |

It holds **no document path and no timestamp**, on purpose: a rename moves the folder, so a recorded
path would name a document that no longer exists. Archiving an extraction deletes the sidecar rather
than archiving it (nothing diffs it). It is derived and disposable — delete it and the next `vkb
extract` rebuilds it. `vkb new --json` flattens it into every row, so a batch agent does no discovery
of its own.

### Layout-risk ranking

The flags are the sidecar's statement of what the text layer cannot carry: `chart`, `picture`,
`diagram`, `table` and `near-empty-text`. They are **ranked**, because `picture` on its own could not
be acted on. It fires on any picture shape, so a wordmark repeated across a deck flags every slide of
it: on a real 487-document corpus 47% of all units carried a flag and 82 documents had *every* unit
flagged, and a signal meant to narrow a page-image pass was licensing one instead. Put the same way
from the other side, `picture` fired on 1 478 of 3 628 units of the real corpus and on *every* unit
of 82 documents, because a wordmark on every slide is a picture shape on every slide.

The flag stays — a chart pasted as a picture is invisible to every other signal vkb has, and `picture`
is never removed — but each unit now also carries `pictureCoverage` (the largest picture's share of
the unit's area), `templatePictures` (how many of its pictures recur across the document at ornament
size) and `layoutRiskPriority`: `high` when something demonstrably carries what the text cannot,
`medium` when the evidence points neither way, `low` when the only thing flagged is furniture, `none`
when nothing is flagged. `layoutRiskAnchorsOf` sorts by it.

The demoting evidence is **repetition plus size** — a picture whose exact placement (a shape box for
a deck, an XObject number for a PDF) recurs on ≥3 units at ≤6% of the unit's area
(`TEMPLATE_PICTURE_REPEATS_ON_UNITS` and `DECORATIVE_PICTURE_COVERAGE` in `py/extract.py`) — and
demotion happens only on that positive evidence, never on its absence, so a picture unlike anything
else in its document is never demoted, however healthy the text layer around it looks. **Text density
was measured and rejected as a demoter**: `Example dashboard export.pdf` is a Power BI export
with a 3 945-character text layer whose every value↔item pairing exists only in the rendering, so
"healthy text ⇒ the picture is decoration" would have demoted precisely the page that most needs a
reader. And `low` is a statement about the *flag*, never a clearance for the page — a value that lives
only in a colour, a vector chart or a marked scale was never flagged by anything, at any priority.

A picture inside a **group** states its box in the group's coordinate space, and until v6 it
therefore contributed no placement at all. That is safe against demotion and *not* against the
opposite error — with no placement its coverage stayed 0, so a full-bleed screenshot grouped with its
caption could never satisfy `SUBSTANTIAL_PICTURE_COVERAGE` and was ranked `medium`, i.e. "open when a
claim points at it". `_group_child_coordinate_space` composes `off`/`ext` against `chOff`/`chExt`
into a slide-space `(offset, scale)` mapping, nesting by repeated composition; rotation and flips are
ignored because they change neither the area nor the box the recurrence key is built from. Read
through `CT_GroupShape.xfrm`, never `.chOff`/`.chExt` — those are get-or-add accessors that would
write into a document being read. Corpus effect: 374 grouped pictures over 22 of 116 decks, all
measurable, 16 units of 3 614 re-ranked (6 medium→high, all genuine full-bleed diagrams and maps; 10
medium→low, all recurring ornament icons at ≤0.2%).

### Picture identity — the v13 record

Every picture a document places states a record on the unit it sits on, and the record is what
everything downstream is keyed on: the crop a describer looks at, the description file, the copy made
into a second document's folder, and the block the join splices. It is **sidecar-only** — the emitted
text does not change — and [pictures.md](./pictures.md) is where what is done with it lives. What
belongs here is what the extractor measures.

```jsonc
{ "sha256": "…",      // the KEY: what the description file is named by
  "bytesSha256": "…", // the stored blob, or null where the document holds none
  "kind": "raster",   // "raster" | "vector"
  "coverage": 0.31, "placement": "914400,685800,7315200,4114800",
  "paragraph": null,  // an integer on .docx records, null elsewhere
  "furniture": false }
```

`kind`, `bytesSha256` and `furniture` are required in v13, and a v12 record — three fields, `sha256`,
`coverage` and `placement` — reads as a raster whose `bytesSha256` is its own key and whose
`furniture` is `false`. That resolution lives in exactly one place, `readPictureRecord` in
[ExtractionMeta.ts](../lib/content/extraction/ExtractionMeta.ts), because it is a migration rather
than caution about a type: a corpus is expected to hold both shapes until it is re-extracted, and a
second reading of it anywhere is a second answer. `furniture` is written per record rather than
counted per unit as `templatePictures` is, because the crop script and the listing both have to know
*which* record is the ornament and the record is the only place that can say so without re-running
the rule.

**The key is over what the document stores that decides what the page shows**, which is the bytes
only where the bytes are that. A placement that crops (Word and PowerPoint store an `a:srcRect`
beside an untouched original) or that carries something drawn over it hashes
`sha256(bytes ‖ srcRect ‖ the normalised XML of every overlay)`; a picture shape with no `r:embed`
— 20 % of the reference corpus's picture shapes, 41 % of those in extracted decks — is keyed on its
normalised `p:pic` with `bytesSha256: null`; a PDF raster is keyed on the stream as stored, plus the
placed width and height where the placement's aspect is more than 2 % off the image's; Office vector
content (a chart part, a SmartArt's data part, a group) on the part's XML with every `a:off` removed,
so the same chart at another position hashes alike.

**A PDF's *inline* images are read beside those**, and they have no stream to key on at all: an
inline image is written into the content stream as `BI … ID … EI`, so it is in no xref and
`page.get_images()` lists none of them. They are taken from `page.get_image_info(xrefs=True)`'s
`xref: 0` entries and keyed on a **size signature** over the pixel dimensions with
`bytesSha256: null` — the role v12's `size <W>x<H>` placement key had, kept in the same spelling so
the furniture rule counts recurrence as it did. Two inline ornaments of identical pixel size
therefore share one key and one description, which is the right way round: the corpus holds 492
inline placements in 14 of its 281 PDFs, and **21 pages carry an inline image and no XObject image
at all** — pages that would otherwise publish `pictureRecords: []`, an affirmative denial of a
picture a reader can see. Counting them moves **23 pages of 2 276** on `layoutRiskPriority` and
every move is *up* the ladder (13 `none`→`low`, 7 `none`→`medium`, 1 `low`→`medium`, 2
`medium`→`high`), which is the safe direction: a page gaining a flag is one a reader may open, never
one they are told to skip. v12 counted the same population out of `pdfimages -list`, so this is a
detection v13 had briefly lost rather than a new claim.

**"Drawn over" is three tests, and it is narrow by measurement.** The first wiring was "any shape
whose bounding box intersects the picture's" and it inflated the corpus's 1 165 stored-byte hashes to
**1 735 keys**, because a slide's body placeholder routinely reaches across a picture while lying
under it. The rule is now: the shape comes **later in the unit's drawing order**, it **draws
something** (text, a fill or a line), and it covers at least `PICTURE_OVERLAY_MIN_AREA_FRACTION`
(2 %) of the picture's own area — 1 369 keys, against 1 198 with no overlay rule at all. Drawing
order is almost the whole of it: over the deck half alone, 1 675 keys become 1 341 on drawing order,
1 339 on visible content and 1 326 on the minimum area. A Word drawing's box counts only when **both
axes** are stated against something fixed on the page, and that clause is not a nicety —
`relativeHeight` alone took Word from 43 keys to **971**, because all 1 155 anchored drawings in the
corpus are positioned `page` horizontally and `paragraph` vertically (one avatar per utterance in an
exported chat transcript), so every box collided with every other in its document. The 2 % rather
than 5 % is the one number a count could not settle: of 20 sampled placements that keep an overlay
key at 2 % and sit above the describe floor, rendering the page showed something genuinely drawn over
the picture in 16, and the four it did not cover 2.9 %–10.0 % — right among the genuine ones. The
minimum area is a floor against corner touches and nothing more.

**A PDF's drawn paths are merged before they are floored.** `page.cluster_drawings()` at PyMuPDF's
default tolerance gives the reference corpus 5 714 clusters, 51 % of them under 0.5 % of the page —
rules and bullets — and leaves the one page the vector gap was named for as twenty tiles none above
7.5 %. So neighbouring paths are merged at `PDF_DRAWING_MERGE_TOLERANCE_POINTS` (**18 pt**) and what
is left is dropped below `PDF_DRAWING_REGION_FLOOR` (**0.5 % of the page**), both in `py/extract.py`
with the sweep repeated beside them. 18 pt is the smallest setting at which that page becomes one
region above the floor (48.8 %, its second region 0.3 % and dropped), 16 pt is the knee where all 13
dashboard-style pages first carry a region above 30 %, and the control — 347 pages carrying ≥2 000
characters with drawn lines on them, which must *not* merge into one region — does not move for it
(126 against 115 at 3 pt). No minimum path count is used: the floor after the merge does that job,
and a count would have had to be justified separately.

**That the bump is sidecar-only is proved against v12 rather than against itself.**
`ExtractionMeta.spec.ts` holds a **frozen** table of each fixture's `text.txt` digest as the
committed v12 script emitted it — taken by checking that script out into a scratch copy and running
it over the same fixtures — and compares what v13 emits against those, which is the difference
between pinning the claim and restating it. Measured over 562 real documents: every `text.txt`
byte-identical, and 7 PDF pages of 2 276 ranking up on rasters poppler had not reported.

### What the extractor still cannot see (the measured gaps)

**Vector-drawn content still carries no flag at any priority, and v13 narrowed the gap without
closing it.** The flags see picture *shapes* and raster XObjects; a PDF chart drawn as paths is
neither. What changed is that the paths now have an *identity*: v13 records one `kind: "vector"`
entry per merged drawing region, so the content can be cropped and described. What did not change is
`pictures`, `flags` and the ranking, which count rasters alone — so the content became reachable and
nothing yet tells a reader to go and look. The Power BI export above
ranks `medium` only because one unrelated 8.9% raster sits on it. Counting the vector paths
`pdftocairo -svg` emits was measured over the corpus's 1 812 PDF pages (2026-08-24) and does not close
it: that page ranks below twenty others on every variant of the count, and similar pages
from the same kind of report straddle any cut that catches it, so a threshold sweeping it in promotes 20–160
further pages on no evidence. Documented in all three semantic definitions instead
(`_layout_risk_priority`, `LayoutRiskPriority`, and the Cards prompt in
`skill/process-batch.workflow.js`), and `ExtractionMeta.spec.ts` pins that all three keep saying it.

Two Office gaps are measured and left open on purpose, with the numbers that make them cheap to
reopen: a Word document's **body-level text boxes** (0 of 100 documents) and its **content
controls**, `w:sdt` (1 of 100). The third that sweep measured, a workbook's comments, v10 closed.
`pictureRecords` covered
`.pptx`/`.docx` only until v13, on the grounds that `py/extract.py` reached PDFs through poppler's
CLI alone and `pdfimages -all` re-encodes non-JPEG streams, so hashing poppler's *output* would move
on a poppler upgrade and mark every PDF entry `gone` at once — the exact version-keyed failure the
text digest exists to avoid. **v13 closes that by reading the stream rather than poppler's re-encode
of it** (PyMuPDF's `xref_stream_raw`), and every format that places a picture now states records.

**PyMuPDF is therefore part of the venv contract rather than an optional extra**, exactly as
python-pptx is for a deck: a venv without it fails the PDF extraction with a line naming `setup.sh`,
and writes no text and no sidecar, so `--missing` retries the document once the library is there.
Absorbing the absence was worse than it sounds — the sidecar then said `pictures: 0`, which is the
page denying a picture on a read that never happened, and it was still stamped with the current
`extractorVersion`, so `vkb status` read the extraction as current and nothing would ever have
redone it. The same rule, one page down: a page whose graphics read *throws* carries **no**
`pictureRecords` key and `pictures: null`, because absent and null are this sidecar's two spellings
of "nobody looked" and `[]` and `0` are findings a failed read has not earned.

The deck order is the last of them, and it is stated at the point it is emitted rather than filed as a
defect: visual order is an approximation, multi-column layouts and overlapping shapes still mislead,
and rendered-page verification of any pairing claim remains mandatory.

### Extractor version history

`EXTRACTOR_VERSION` is `13`, in [ExtractionMeta.ts](../lib/content/extraction/ExtractionMeta.ts) and
in `py/extract.py`. The column that matters is the last one: a bump that moves **text** changes the
chunk digests of every document whose characters changed — `vkb extract` lists those under
`[text-changed]`, and the next index rebuild re-embeds them — and a sidecar-only bump moves none.

| Version | What moved | Text or sidecar |
| --- | --- | --- |
| v5 | Layout-risk ranking: `pictureCoverage`, `templatePictures` and `layoutRiskPriority` beside the unchanged `flags`. | Sidecar only |
| v6 | Grouped `.pptx` pictures resolve their box into slide space, so a grouped full-bleed picture is measurable at last — 374 pictures over 22 of 116 decks, 16 units of 3 614 re-ranked. | Sidecar only |
| v7 | The Word paragraph walk: tracked insertions reach the flowing text under their marker, tracked deletions go to the sidecar, and header/footer text boxes stop being denied. 3 of 100 `.docx` gain text; the 67 footer corrections move no digest. | **Text** |
| v8 | `.docx`/`.docm` `emphasis` — the spans a document highlights, colours, underlines or strikes through. | Sidecar only |
| v9 | `.docx`/`.docm` `comments`, `links` and `headings`, and floating `wp:anchor` pictures counted (1 002 of them in six documents that had said `pictures: 0`). | Sidecar only |
| v10 | Seven features at once: deck `hidden`/`renderedPage` (17 of 110 rendered decks affected, all 17 reconcile) and `charts` (90 parts across 9 decks); PDF `tables` (217 of 281 PDFs, 1 091 tables), `links` (4 047 annotations) and `outline`; workbook `spreadsheet`; `comments` in one shape everywhere (113 Word, 272 decks, 208 workbooks); and the Word work of v8 and v9 reaching main in the same release. Verified document by document on a 560-document corpus. | Sidecar only |
| v11 | SmartArt node text emitted into the `.txt`, workbook `charts`/`chartEx` and cell fill colours, and the `[hidden slide …]` / `[hidden sheet …]` notices. | **Text** |
| v12 | `pictureRecords` — the SHA-256 of every picture's stored bytes beside its placement key, for `.pptx`/`.docx` only. | Sidecar only |
| v13 | `pictureRecords` becomes the identity of every picture a reader sees, on every format that places one. `sha256` is the **key** — over what the document stores that decides what the page shows, so a cropped placement, or one with something drawn over it, parts from its bytes; **drawn over** is narrow by measurement — later in the unit's drawing order, drawing text, a fill or a line, and covering at least 2% of the picture, which took the corpus's 1 165 Office picture hashes from 1 735 keys to 1 369 — and `bytesSha256`, `kind`, `paragraph` and `furniture` join it. All three of v12's exclusions go: a PDF's rasters (PyMuPDF's `xref_stream_raw`, retiring `pdfimages -list` and `pdfinfo -f 1 -l` for this purpose) and its drawn paths as merged regions, a workbook's pictures read out of `xl/drawings/*.xml`, and a deck's charts, SmartArt and groups of drawn shapes. Measured over 562 documents: every `text.txt` digest byte-identical to v12's, and 7 PDF pages of 2 276 rank up on rasters poppler had not reported. | Sidecar only |

### `vkb extract` and the `[text-changed]` report

`vkb extract "<relpath>" | --all` re-runs the machinery outside sync's trigger and is
**version-neutral by construction** — no manifest version, changelog entry or card is touched. `vkb
status` counts extractions whose sidecar predates `EXTRACTOR_VERSION` and prints the command. That
neutrality is what makes a re-extract safe to run and is also why it used to leave no trace of what it
did, so `py/extract.py` compares the bytes it is about to write against the ones on disk and prints a
**`[text-changed]` block** — its own lines, never a suffix on the `[ok]` line, whose path runs to the
end of the line untrimmed. `changedTextPathsInOutput` reads it and `vkb extract` prints the list,
because the corpus-wide run filters the per-document lines away and is exactly the run that needs it.

It is behind `--report-changed-text`, **off by default and asked for by `vkb extract` alone**: `vkb
sync` echoes this script's output as it stands and extracts precisely the documents that changed, so
there the block would be true of nearly every line and would repeat what the changelog and `vkb new`
already say. (Both commands drop exactly one line of that output before echoing it — `[extracting]
N`, the count the progress line needs and each command has already stated in its own words; see
[lib/pipeline/CLAUDE.md](../lib/pipeline/CLAUDE.md).) `ExtractionMeta.spec.ts` pins which command
asks. It is the authoritative list of what a bump actually rewrote, and nothing else answers that
question: no lint rule does, and none should.

## Rules and invariants

- Table rows are still pipe-joined in the `.txt` *and* kept structurally in the sidecar; speaker
  notes keep their `[Notes]` prefix and are excluded from the near-empty-text character count.
- It holds **no document path and no timestamp**, on purpose: a rename moves the folder, so a
  recorded path would name a document that no longer exists.
- Archiving an extraction deletes the sidecar rather than archiving it (nothing diffs it).
- a **deletion is in the sidecar only** — a document proposing to stop saying words must not have
  them quotable from its extraction.
- an empty array there means "looked, found none".
- an absent label is recorded as absent, never index-matched onto a value.
- The demoting evidence is **repetition plus size** — a picture whose exact placement (a shape box
  for a deck, an XObject number for a PDF) recurs on ≥3 units at ≤6% of the unit's area — and
  demotion happens only on that positive evidence, never on its absence.
- Read through `CT_GroupShape.xfrm`, never `.chOff`/`.chExt` — those are get-or-add accessors that
  would write into a document being read.
- **Vector-drawn content is a known, measured, unclosed gap at every priority.**
- `vkb extract "<relpath>" | --all`: re-runs the machinery outside sync's trigger and is
  **version-neutral by construction** — no manifest version, changelog entry or card is touched.
- It is behind `--report-changed-text`, **off by default and asked for by `vkb extract` alone**.

## Rejected alternatives

Each of these is an entry in [decisions.md](./decisions.md), with the measurement that settled it.

- **The extracted-file format (JSON vs txt/md) — deferred.** Text plus a JSON sidecar is the
  recommendation on record as the end state, not a stopgap before a JSON switch.
- **Verification staleness keyed on the extractor version — built, shipped, and taken back out the
  same day, 2026-08-27.** Three of the four bumps to date changed the sidecar only and left the
  emitted `.txt` byte-identical.
- **Staleness keyed on the extracted-text digest instead of the file hash — rejected, 2026-08-28,
  with a counterexample.** The extractor's blind spots are what make it unsafe, and closing the known
  ones does not make it safe.
- **A canonical OOXML content hash as the staleness trigger — rejected, 2026-08-28.** Every exclusion
  is a place a change can hide, which is the failure the whole-file hash exists to prevent.
- **Embedding the rendered page, and VLM captioning of figures — considered and not built,
  2026-09-09.** Refused on an invariant rather than a measurement: vkb never authors an
  interpretation.

## Related

- [Sync](./sync.md) — the run that decides which documents get extracted, and when.
- [Rendering](./rendering.md) — the page images a layout-dependent claim is checked against.
- [Cards](./cards.md) — the search signals that cite these anchors.
- [Search](./search.md) — the chunker that consumes the marker contract.
- [Labels](./labels.md) — how an ignored document is kept out of `_extracted/` in the first place.
- [Architecture](./architecture.md) — where `lib/content/extraction/` sits in the layer stack.
- [command reference](./reference.md) — the command reference for `vkb extract`, `vkb diff` and `vkb context`.
