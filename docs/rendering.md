# Rendering

Rendering is how a claim that lives in a document's *layout* gets checked. `lib/content/Render.ts`
converts a document to PDF and rasterizes its pages into
`<kb_dir>/_extracted/<relpath>/pages/page-N.png`,
which is what a reader opens when the extracted text cannot settle a question — a chart's
colour coding, an unnamed column, a value that exists only in the picture. `vkb sync` does it for
every new and changed document as it extracts, so the pages are already on disk by the time anyone
needs them, and `vkb render` remains the manual fallback. The command flags are documented in the
[command reference](./reference.md); the colours of `vkb open`'s page are [`ui.md`](./ui.md)'s subject.

## How it works

![The render chain](./images/rendering-pipeline.png)

### Pre-render at sync

Every new or changed pptx/pptm/docx/docm/pdf has its pages rendered into its own extraction folder
(`<kb_dir>/_extracted/<relpath>/pages/`) during
the sync that extracts it, through the same converter chain and cache `vkb render` uses — that set is
`PRE_RENDERED_EXTENSIONS` in [ExtractPass.ts](../lib/pipeline/ExtractPass.ts), and it is narrower
than what the renderer can be asked to do by hand. When a card is written the pages are already on
disk, so no agent spends a tool call, a skill invocation or a wait on LibreOffice mid-synthesis.
**xlsx stays unrendered, deliberately**: no converter can be trusted with more than the active sheet,
and a rendering that silently shows one sheet of ten is worse evidence than none. A machine with no
converter installed says so once and carries on — extraction, language detection and the index are
unaffected.

The result is recorded in the sidecar rather than inferred from what happens to be on disk: `render`
carries a `status` of `rendered`, `not-renderable` or `failed`, the `directory`, the `pageCount` and,
where there is one, the `reason`.

### The converter chain

[Render.ts](../lib/content/Render.ts) converts a document to PDF and rasterizes its pages with
`pdftoppm` (`-png -r <render_dpi>`, 150 by default — see [`configuration.md`](./configuration.md))
into `<kb_dir>/_extracted/<relpath>/pages/page-N.png`. PDFs pass through
unconverted — re-laying one out would defeat the point.

The conversion walks an ordered chain per document type and platform, **preferring LibreOffice
headless everywhere** and falling back to the office application on the machine:

- **macOS**: LibreOffice, then PowerPoint, then Keynote, for a deck; LibreOffice, then Word, for a
  text document.
- **Windows**: the same without Keynote.
- **Linux**: LibreOffice only, for every type — there is no native office application to fall back
  to.

`render_converter` in `.vkb/config.json` pins one instead. LibreOffice leads because it is the only
converter measured to preserve every chart: Keynote exports native PowerPoint charts as empty plot
areas — axes, legend and title intact, all data gone — and drops text highlighting, a failure that
reads as a finding about the document rather than a converter bug. It is also the only converter that
runs headless and deterministically; the others are driven over AppleScript or COM and depend on a
GUI session, per-application automation consent and the running application's state. The cost is
typography — metric-compatible font substitution (Carlito for Calibri, Caladea for Cambria) and
U+2011 rendered as a missing-glyph box — which is cosmetic, and preserves line breaking. Pin
`powerpoint` when a document needs the native faces.

Spreadsheets have no native converter at all, on any platform, because Excel's scripted export covers
only the *active sheet* and a rendering that silently shows one sheet of ten is worse evidence than
none. A converter that fails, times out or produces an unreadable PDF hands over to the next, and the
result names the converter that produced the PDF. A file type with no converter (`.txt`, `.png`, …)
is refused with the list of supported extensions.

### The page cache

The cache keeps a `pages.json` recording the SHA-256 of the source document and the PDF's true page
count, so a `--page N` render can never be mistaken for a complete one later and a re-export that
kept its timestamp can never be served the previous document's pages. Freshness is that digest and
nothing else: the same invariant as everywhere else in vkb, where a clock never decides anything.

A renamed document takes its pages with it for free: they sit inside the extraction folder, so
`py/sync.py` moving that one directory moves the cache too. There is no separate render-cache
migration any more — of the three artifacts keyed on a document's path, `py/sync.py` moves the folder
and `vkb sync` step 3b follows with the card and the label.

### The picture crops

A rendered page settles a claim about the page. A **crop** settles a claim about one picture on it,
and it is what a describing agent is given to look at: one file per picture, at
`<kb_dir>/_extracted/<relpath>/pictures/<key>.png`, where `<key>` is the identity the sidecar's
`pictureRecords` gives that picture. [pictures.py](../py/pictures.py) writes them, and
[ExtractPass.ts](../lib/pipeline/ExtractPass.ts) runs it straight after the pre-render, for every
document whose sidecar states a picture record. The render decides where a crop is cut from, not
whether the script runs: a document whose `render.status` is `rendered` has a page to cut a picture
out of — `pages/source.pdf` for an Office document, the mirror copy itself for a `.pdf`, which is
passthrough — and a record with no page is answered from the stored bytes.

It is a crop of the **page** and not the picture's stored bytes, because the bytes are not what the
reader saw: Word and PowerPoint crop by storing an instruction beside an untouched original, a label
or an arrow drawn over a picture is a separate shape, vector content has no bytes at all, and an
EMF/WMF picture cannot be opened outside a renderer. The bytes stay the *identity*, which is a
different job, and they are the fallback where no placement resolves. Each crop is rendered at the
DPI that makes it 1 200 px wide, capped at 1 560 on the long edge — roughly half to one page read against
the ≈1 568 px the vision API keeps.

**When a crop is not made**, each reported as its own line of the script's output rather than as a
failure of the run: a picture the per-document rule classified as furniture, one whose coverage is
below `picture_coverage_floor` (0.06 by default, and skipped entirely on a unit the layout-risk
ranking marks `high`), a key already written at an earlier placement, a hidden slide LibreOffice
never exported, and a `.docx` picture the page match could not place — the last three fall back to
the stored bytes where there are any. A **workbook** is the one format with no crop source at all —
`.xlsx` is never pre-rendered — so every one of its records is answered from the stored bytes, and
`lib/pipeline/ExtractPass.ts` runs the crop step for every document that places a picture, whatever
the render did, so a sync writes those files like any other document's.

Matching a `.docx` picture to its place on the page is its own problem, because a Word file has no
pages until LibreOffice makes them and nothing in the resulting PDF names paragraph 12's picture.
The rule is the **placed box** — `wp:extent` in EMU against `get_image_info`'s bbox in points, EMU
to points being exact, greedily, each body drawing in document order against the first unconsumed
placement in page order, within `PLACED_BOX_TOLERANCE_POINTS` (half a point) — and it was chosen by
measurement over the corpus's 10 `.docx` carrying picture records, 1 162 placements over 40
stored-byte hashes. The placed box assigns **1 159 of 1 162 (99.7 %)** and every key in 9 of the 10
documents, identically at 0.5 pt and at 2 pt. The first proposal — exact stored pixel dimensions with
repeated XObjects set aside — assigns **4 of 1 162**, because LibreOffice does not preserve pixel
dimensions: it resamples to the *placed* resolution, so 100×100 avatars arrive as 91×91 and 69×69.
The set-aside applied on top of the placed box drops it to 18, by removing one avatar per utterance
of a meeting transcript, and is not applied; requiring the assignment to be monotone in page order
costs 7 and buys nothing. The three failures are one document LibreOffice re-laid out at sizes the
file states nowhere, and they fall back to their bytes — **an unmatched record is never assigned by
position**, because a crop of the wrong picture is a described picture that is not the picture. The
numbers are in that script's docblock and in [the design's gate 3](./design/picture-descriptions.md).

A `.docx` **vector** record — a chart, a SmartArt, a group of drawn shapes, all of them drawings with
no `a:blip` — is matched instead to `page.cluster_drawings()` regions by order and by aspect within
`VECTOR_ASPECT_TOLERANCE` (2 %). The reference corpus holds none, so that half is **unmeasured**, and
`py/pictures.py` says so beside the constant rather than in a comment nobody reads.

### When a machine cannot render

`MissingRenderToolError` distinguishes "this machine cannot render" from "this document failed", so a
batch pre-render stops after one attempt. It is raised only when no converter in the selected chain
was installed to attempt the job at all; a converter that ran and failed produces an ordinary
`RenderError` and the chain moves on to the next one. [ExtractPass.ts](../lib/pipeline/ExtractPass.ts)
catches the first kind per extension and short-circuits the rest of the run rather than re-attempting
and re-reporting once per document.

All of it is optional: without any of these tools `vkb render` stops working and `vkb sync` /
`vkb extract` record `render.status: "failed"` in the sidecar instead of pre-rendering — the
extraction itself, the cards and the index are unaffected — with an install hint for the current
platform.

## Rules and invariants

- pre-rendered at sync for `.pptx/.pptm/.docx/.docm/.pdf`, into the `pages/` folder of the document's
  own extraction folder and recorded in the sidecar; `vkb render`
  remains as the manual fallback.
- a crop is of the **page**, never of the picture's stored bytes; the bytes are the identity and the
  fallback. 1 200 px wide, capped at 1 560 on the long edge.
- a workbook is the one format with no crop source at all, so every `.xlsx` picture record is
  answered from the stored bytes — and `lib/pipeline/ExtractPass.ts` runs the crop step whatever the
  render did, so a sync writes those files like any other document's.
- LibreOffice-first chain; xlsx deliberately has no converter (active-sheet-only exports).
- `MissingRenderToolError` distinguishes "this machine cannot render" from "this document failed", so
  a batch pre-render stops after one attempt.

## Rejected alternatives

Each of these is an entry in [decisions.md](./decisions.md), with the reasoning that settled it.

- **Embedding the rendered page, and VLM captioning of figures — considered and not built,
  2026-09-09.** Refused on an invariant rather than a measurement: a generated caption is a reading of
  a picture, and vkb never authors an interpretation.
- **A Python ONNX runtime in the shared venv, and an npm native dependency, as the embedding engine —
  both rejected 2026-09-09, in favour of llama.cpp as an external binary.** The renderer is the
  precedent it argues from: an external binary with a clear "this machine cannot" answer, spawned and
  killed in a `finally`, is a shape this repository already runs.

## Related

- [Extraction](./extraction.md) — the sidecar that records where these pages are, and the layout-risk
  ranking that decides which of them a reader opens.
- [Pictures and the joined text](./pictures.md) — what happens to a crop once it has been cut.
- [Sync](./sync.md) — step 3a, where the pre-render happens.
- [Cards](./cards.md) — the layout-dependent claims these pages arbitrate.
- [The local UI](./ui.md) — `vkb open`, whose Quality tab starts a render of one document or a
  re-extraction of all of them, and the theme that used to be described here.
- [Architecture](./architecture.md) — where `lib/content/` sits in the layer stack.
- [command reference](./reference.md) — the command reference for `vkb render`.
