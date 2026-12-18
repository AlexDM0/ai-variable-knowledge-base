# Architecture

vkb turns a folder of documents into a knowledge base an AI assistant can answer from without ever
touching the originals: it **mirrors** a read-only source into a disposable working copy,
**extracts** each document into plain text plus a structured sidecar, has a reader write one
**card** per document, builds a search **index** over both, and then **answers** with slide- and
page-level citations. Everything after the mirror is derived and disposable; the source is only ever
read. There is one interface to all of it — the `vkb` CLI — and both audiences use it: a person runs
`vkb sync` and `vkb search` from a terminal, or the same operations from the page `vkb open` serves,
which calls the commands' own functions; and the Claude session working *inside*
the working directory runs the same commands, under that directory's own `CLAUDE.md` and the skill
in [`skill/SKILL.md`](../skill/SKILL.md). This page is the narrative; the normative module-by-module description is the
`## Map` section of the root [`CLAUDE.md`](../CLAUDE.md), and where the two could be read as
disagreeing, the Map wins.

## The shape of a corpus session

![What vkb does, in three bands](./images/vkb-overview.png)

A corpus session has a shape, and it is the same five stages every time.

1. **Mirror and classify** — `vkb sync`. `lib/corpus/Mirror.ts` makes the working copy match the
   source, deletions included; `py/sync.py` then fingerprints the copy — SHA-256 of every file,
   every run — against the manifest and classifies each document as new, changed, renamed or
   deleted. No timestamp decides anything at either step.
2. **Extract and pre-render** — the same `vkb sync`, through `lib/pipeline/ExtractPass.ts`.
   `py/extract.py` turns each supported document into text plus a `meta.json` sidecar in the document's own
   extraction folder, and the
   renderable formats become page images in the same pass, so a reader who needs to look at a page
   does not wait for a converter. `vkb extract` re-runs the machinery outside sync's trigger,
   version-neutral by construction.
3. **Describe the pictures** — `vkb picture packet` prints the crop and its placements,
   `vkb picture fill` stores what one agent wrote about one picture, and `vkb picture verify` records
   a second agent's verdict on it: the picture verifier tries to *refute* the description against the
   **crop**, never against the document's text and never against another agent's description. The
   unit of work is the **picture** and not the document, so one diagram pasted into three decks is
   described once. It comes before the cards because a description is spliced into the joined text a
   card agent reads, and a picture is now the only thing in vkb a second pass checks at all.
4. **Write the cards** — `vkb new` lists what needs a reader, `vkb card packet` prints everything
   about one card and its document in a single read, and `vkb card fill` writes it. With stage 3 this
   is the only place an interpretation is authored at all — and what a card authors is a **search
   signal**: no agent reads a card except through `vkb search`, and nothing verifies one. A stage
   that adversarially verified every card was withdrawn on 2026-09-11 ([`cards.md`](./cards.md));
   every claim written from the corpus is taken from `_extracted/` and, for a layout-dependent claim,
   from the rendered page or the picture's crop, never from a card.
5. **Rebuild** — `vkb index`, or the tail of `vkb sync`. `lib/pipeline/Rebuild.ts` does the joined
   texts → BM25 → INDEX.md, while `lib/pipeline/ExpansionTable.ts`, `lib/pipeline/DenseIndex.ts` and
   `lib/pipeline/PictureIndex.ts` refresh the query-expansion table, the dense store for a corpus
   that has opted in, and the corpus-wide picture cache.

**The session ends when `vkb new` reports no work left, and after that the working directory is
frozen.** Querying it must not touch the config, the index directory or a card: `vkb search` and
`lib/publish/copilot/Brief.ts` *read* the compiled expansion table and never compile one, because a
query that quietly recompiled a derived artefact would move a file under a reader who had asked a
question. One exception stands and is flagged rather than defended — `vkb search` rebuilds the index
in place when it finds a card newer than it, which is what makes cards written between syncs
searchable.

The human is in the loop at three places: choosing what is in scope (the Labels tab of `vkb open`,
offered once between the mirror and the extraction), supplying a meaning the tool refuses to invent
(`vkb glossary add`), and reading what lands in `03 - Output/`. The agent is in the loop at stages 3
and 4 — one picture per agent for the first, one document per agent for the second — and
`skill/process-batch.workflow.js` — generated per batch by
`vkb batch prepare`, with every packet already in its agent's prompt — is how that scales. The split
falls there because of the first design invariant: **the tool never authors an interpretation.**

## The working directory

![The working directory and the private config beside it](./images/working-directory.png)

`vkb init` scaffolds a self-contained, disposable directory — `scaffoldWorkingDirectory` in
`lib/tooling/Init.ts` is the whole of it — and every name below is a config key with a default in
`lib/constants/CorpusDefaults.ts`, so a corpus may spell any of them differently.

- `01 - Sources/` (`docs_dir`) — the mirror, one folder per mount. An edit there is lost on the next
  sync.
- `02 - Knowledgebase/` (`kb_dir`) — everything vkb derives: `summaries/` (`summaries_dir`, one JSON
  card per document), `_extracted/` (one folder per document, holding its `text.txt`, its
  `meta.json` sidecar, the one archived predecessor `previous.v<N>.txt`, the joined `full.txt`, the
  rendered `pages/` and `pictures/` — one `<key>.png` crop and one `<key>.json` description per
  picture), `index/`
  (`bm25.json`, `expansion.json`, `pictures.json`
  and the three dense-store files), `INDEX.md` (a placeholder until the first sync), `glossary.md`
  (`glossary_file`, a header row — the file a *person* owns), the three ledgers `manifest.json`,
  `changelog.jsonl` and `review.json`, and `orgcharts/` — one folder per attached org chart, holding
  the dataset's copy and its `snapshot.json`, written by the mirror and by nothing else, and kept
  out of `docs_dir` so it is never a document.
- `03 - Output/` (`output_dir`) — documents written *for* the reader, with no prescribed structure,
  so it is created empty and its subfolders appear on demand. Write-only for the workflow: a new
  deliverable is never built from an existing one. The three things vkb itself writes there — the
  source catalogue and the two halves of a Copilot pack — each get their own subtree.
- `.vkb/config.json` — this corpus's settings, and the file `lib/platform/Paths.ts` walks up from
  the working directory to find, the way git finds a repository. Beside it: `.vkb/templates/` (the
  whole of `templates/`, copied in for reference), `.vkb/labels.json` (the scope decision, once
  somebody has made one), `.vkb/process-batch.workflow.js`, which `vkb init` does not write —
  `vkb update` installs it and `vkb new` refreshes it before every worklist — and `.vkb/batches/`,
  where `vkb batch prepare` writes each prepared fan-out's generated scripts and its manifest.
- `CLAUDE.md` — the agent instructions, substituted from `templates/CLAUDE.md.tmpl`, with the
  tool-owned region between markers that `vkb update` rewrites.
- `.gitignore` — written so only human-authored artefacts (cards, glossary, output documents) are
  trackable; the copy, the extractions, the index, the renderings and the org-chart copies are
  ignored, because every one of them carries raw corpus data.

Nothing is generated at the root. A working directory that still holds `dashboard.html` or
`glossary.html` from an older vkb has both deleted by `vkb update`'s step 9, with any
`dashboard.html.<pid>.<hex>.tmp` or `glossary.html.<pid>.<hex>.tmp` an interrupted write left beside
them — the inline `.gitignore` lists no longer name the pages, so a leftover would otherwise show in
`git status`. The page that replaced
them is served by `vkb open` and writes no copy of the corpus anywhere.

**The source paths are not in there, deliberately.** They live in `~/.vkb/<project-id>/config.json`
— `PRIVATE_ROOT` in `lib/corpus/Source.ts`, written at mode `0600` inside a directory at `0700` —
because a working directory is meant to be a disconnected copy: an assistant operating inside it
should not be able to discover, let alone reach, the original sources of truth. The project id is
either stated in the config or derived from the working directory's path by
`lib/platform/ProjectId.ts`, and no command prints a source path.

## The layer stack

`lib/` is a stack of layers rather than a bag of folders, and the order is stated once, as
`LAYER_ORDER` in `lib/ImportDirection.spec.ts`. A layer may reach everything below it and nothing
above.

| Layer | What it owns | Open first |
|---|---|---|
| `lib/constants/` | Literals with zero imports, reachable from anywhere without creating an edge. | `lib/constants/CorpusDefaults.ts` |
| `lib/utils/` | Pure functions more than one feature needs; one exported object per file. | `lib/utils/TemplateUtil.ts` |
| `lib/platform/` | OS differences and where things are: the working directory, every derived path, the checkout. | `lib/platform/Paths.ts` |
| `lib/corpus/` | The mirrored working copy, its ledgers, and what is in scope. | `lib/corpus/Mirror.ts`, `lib/corpus/SourceLabels.ts` |
| `lib/content/` | What a document *becomes*: extraction, sidecar, anchors, language, rendering, embeddings. | `lib/content/extraction/ExtractionMeta.ts` |
| `lib/knowledge/` | What the corpus is *understood* to say, and every check that it still holds. | `lib/knowledge/card/CardSchema.ts`, `lib/knowledge/search/Bm25.ts` |
| `lib/publish/` | What the corpus looks like to a reader who is not vkb: catalogue, export boundary, packs. | `lib/publish/catalog/KbIndex.ts` |
| `lib/ui/` | The local UI `vkb open` serves: the server, its operation registry, the contracts every route speaks, and the React page. | `lib/ui/server/OpenServer.ts`, `lib/ui/Contracts.ts` |
| `lib/pipeline/` | The **stages**, as opposed to what they operate on. | `lib/pipeline/Rebuild.ts` |
| `lib/tooling/` | Commands acting on vkb itself and the working directory as a whole, plus a test-only `dev/` leaf. | `lib/tooling/Init.ts` |

Above the stack sits `cli/`, one folder per command group, dispatched through `cli/CommandTable.ts`
— a table of *loaders*, each an `await import()` of a command's module, so `vkb --help` no longer
parses the import tree of every command in the tool. Nothing under `lib/` imports `cli/`. Below
everything, `lib/Config.ts` is the one place `process.env` is read, and it sits flat in `lib/`
precisely because filing the environment bridge under a layer would be a lie about who can reach it.

The rule the whole stack comes from, in the owner's words:

> The import route in our codebase is directional. You only import **up** the tree. Only sideways
> to support the util folder, not sideways to other features. We promote functions higher up the
> folder tree if they are used by more than one feature, in order to avoid features importing
> functionality from other features.

Ten rules spell that out, in full, in the root [`CLAUDE.md`](../CLAUDE.md). Each says what enforces
it — the useful part being the distinction between a rule with a guard behind it, which can only be
broken loudly, and one without, which drifts in silence.

| Rule | What it says | Enforced by |
|---|---|---|
| R1 | Imports run up the tree, never down it. | `lib/ImportDirection.spec.ts` rule 1; its allowlist is exact both ways, so a resolved edge fails as loudly as a new offence |
| R2 | The only free sideways import is into a `util/` leaf; a sibling feature costs an allowlist entry with its reason. | Rule 2, plus the assertions pinning `lib/utils/` by exact contents |
| R3 | A layer's flat level imports none of its own features. | Rule 3 — no exceptions left, proved by constructed edges rather than by counting offences |
| R4 | What a *second* feature needs is promoted, never imported sideways. | Convention; the consequence is caught by R2 and that pin |
| R5 | A `util/` file is pure and stateless, exports one object, and is tested beside itself. | Convention, except the structural half R1 gives it |
| R6 | `lib/constants/` imports nothing. | R1 for every layer target; convention for a `lib/`-flat one |
| R7 | A service class holding state across a sequence goes in a `logic/` folder. | Convention with no members: the 2026-08-28 audit found no candidate |
| R8 | PascalCase files, lower-case folders, `<Module>.spec.ts` beside its module, no barrels. | Convention, except that `lib/Config.spec.ts` keys on the `.spec` suffix, so a `.test.ts` file is scanned as production code |
| R9 | Nothing that ships imports the test harness, and nothing under `lib/` imports `cli/`. | Rules 4 and 5 of the same spec |
| R10 | Every path the documentation names is repo-rooted, and exists. | `lib/DocumentedPaths.spec.ts` |

## Who writes which artefact

Every derived file has exactly one writer, and knowing which one is usually the fastest way into a
subsystem. Paths are corpus-relative with the default directory names; modules are repo-rooted.

| Artefact | Written by | Read by | Explained in |
|---|---|---|---|
| `manifest.json` | `py/sync.py`, and nothing in TypeScript | `lib/corpus/Manifest.ts`, `lib/publish/catalog/KbIndex.ts` | [`sync.md`](./sync.md) |
| `changelog.jsonl` | `lib/corpus/Changelog.ts` | `lib/corpus/PendingDocuments.ts`, `cli/worklist/NewCommand.ts` | [`sync.md`](./sync.md) |
| `review.json` | `lib/corpus/Changelog.ts` (`markReviewed`, from `vkb new --done`) | `lib/corpus/PendingDocuments.ts` | [`agent-workflow.md`](./agent-workflow.md) |
| `.vkb/labels.json` | `lib/corpus/SourceLabels.ts` | `lib/corpus/label/LabelEnforcement.ts`, `lib/pipeline/PythonScripts.ts` | [`labels.md`](./labels.md) |
| `_extracted/<rel>/text.txt` | `py/extract.py` | `lib/content/extraction/Text.ts`, `lib/content/extraction/Context.ts` | [`extraction.md`](./extraction.md) |
| `_extracted/<rel>/meta.json` | `py/extract.py` for `anchors`/`units`/`tables`; `lib/content/extraction/ExtractionMeta.ts` for `language` and `render` | `lib/content/extraction/Anchors.ts`, `lib/knowledge/lint/Lint.ts` | [`extraction.md`](./extraction.md) |
| `_extracted/<rel>/previous.v<N>.txt` | `py/sync.py`, when a changed document is re-extracted | `lib/content/extraction/Diff.ts` | [`extraction.md`](./extraction.md) |
| `_extracted/<rel>/pages/page-N.png` | `lib/content/Render.ts` | a reader opening a page; `lib/content/extraction/ImageReading.ts` | [`rendering.md`](./rendering.md) |
| `_extracted/<rel>/pictures/<key>.png` | `py/pictures.py`, spawned by `lib/pipeline/ExtractPass.ts` | a describing agent, and a verifying one | [`pictures.md`](./pictures.md) |
| `_extracted/<rel>/pictures/<key>.json` | `lib/content/extraction/PictureStore.ts`, for `vkb picture fill`, `vkb picture verify` and the copy-at-sync pass of `cli/sync/SyncCommand.ts` | `lib/content/extraction/FullText.ts`, `lib/pipeline/PictureIndex.ts` | [`pictures.md`](./pictures.md) |
| `_extracted/<rel>/full.txt` | `lib/content/extraction/FullText.ts` | `lib/knowledge/search/Bm25.ts`, `lib/content/extraction/Context.ts`, an agent reading a document | [`pictures.md`](./pictures.md) |
| `index/pictures.json` | `lib/pipeline/PictureIndex.ts` | `cli/worklist/WorklistRecords.ts`, `cli/picture/PictureCommand.ts` | [`pictures.md`](./pictures.md) |
| `summaries/<doc>.json` | `lib/knowledge/card/CardIo.ts` | `lib/knowledge/card/CardFiles.ts`, `lib/knowledge/search/Bm25.ts` | [`cards.md`](./cards.md) |
| `index/bm25.json` | `lib/knowledge/search/Bm25.ts` | `cli/search/SearchCommand.ts`, `lib/ui/server/SearchOperation.ts` | [`search.md`](./search.md) |
| `index/expansion.json` | `lib/knowledge/search/ExpansionTableFile.ts`, compiled by `lib/pipeline/ExpansionTable.ts` | `cli/search/SearchCommand.ts`, `lib/publish/copilot/Brief.ts` | [`search.md`](./search.md) |
| `index/dense.json`, `dense.vec`, `dense.scale` | `lib/knowledge/search/DenseIndexFile.ts`, composed by `lib/pipeline/DenseIndex.ts` | `lib/knowledge/search/Hybrid.ts`, `cli/open/OpenCommand.ts` | [`dense-retrieval.md`](./dense-retrieval.md) |
| `INDEX.md` | `lib/publish/catalog/KbIndex.ts` | a person, and `isGeneratedIndex` before any rewrite | [`sync.md`](./sync.md) |
| `orgcharts/<mount>/` | `lib/corpus/Orgchart.ts` (`mirrorOrgchartFile`, reached from sync's mirror); deleted by `vkb source remove --purge` | the org tool (`teams-org`), and `describeOrgcharts` for `vkb status` and `vkb open` | [`configuration.md`](./configuration.md) |
| `glossary.md` | a person, and `lib/knowledge/glossary/GlossaryWrite.ts` for `vkb glossary add` alone | `lib/knowledge/glossary/Acronyms.ts`, `lib/knowledge/search/ExpansionTableFile.ts` | [`glossary-and-language.md`](./glossary-and-language.md) |
| `03 - Output/` | the workflow; vkb only for `lib/publish/catalog/ListSources.ts` and the packs of `lib/publish/copilot/CorpusMap.ts` and `lib/publish/copilot/Brief.ts` | a person, and Copilot | [`copilot.md`](./copilot.md) |

Every row but `.vkb/labels.json` and `03 - Output/` sits under `kb_dir`; the labels file is the odd
one out because it is tool state rather than a reading of the corpus.

Two properties of the table are load-bearing. **A deleted document leaves nothing behind** — sync
removes its card *and* its whole extraction folder, rendered pages included, because the card alone
was tried first and left the document's full text indexed and searchable after its card had gone;
a deletion paired with a new document as a possible move + edit waits for `vkb new --done`, and
`buildIndex` skips every document the manifest marks deleted, so nothing that waits is searchable.
And **every artefact keyed on a document's path follows that path when sync reports a rename**: the
extraction folder (`py/sync.py`, one directory, so the pages travel inside it), the card
(`migrateCardForRename`) and the label (`migrateLabelsForRenames`). A fourth such artefact means a
fourth entry in sync's step 3b.

## The three Python scripts

Three things are Python, for one reason: the document-format libraries live there.

`py/sync.py` fingerprints the working copy and classifies it, writing the manifest back with each
document marked new, changed, renamed or deleted. It also owns the extraction files that follow a
document around: a rename moves the document's folder, and archiving a changed document's extraction
as `previous.v<N>.txt` inside it deletes the sidecar rather than archiving it, because nothing diffs
a sidecar. `py/extract.py` turns one document into text plus its sidecar; the text is a parsing
contract — `=== Slide N ===`, `=== Table N ===`, `=== Sheet: name ===` — consumed by
`lib/content/extraction/Anchors.ts`, `vkb diff`, `vkb context` and the BM25 chunker. `py/pictures.py`
cuts one crop per picture key into that document's `pictures/` folder, straight after the pre-render
— it reads the sidecar and the rendered PDF and writes image files, and every record is an outcome on
stdout rather than an abort, because a picture nobody can crop is a fact about that picture. It needs
**PyMuPDF and Pillow**, which `setup.sh` installs into the venv beside the four document parsers;
PDF *text* stays with `pdftotext`, so no character of any existing extraction moved.

TypeScript reaches them through `SYNC_PY`, `EXTRACT_PY` and `PICTURES_PY` in `lib/platform/ToolRoot.ts`, anchored
on the walked-up checkout root rather than on a counted `..`. They sit there rather than beside the
code that spawns them because the callers are at three different heights of the dependency graph.
What is *said to* the scripts does belong to the pipeline: `lib/pipeline/PythonScripts.ts` builds
the `--ignored-paths` pair, writing the list to a temp file because a corpus may legitimately ignore
thousands of paths and both Windows and macOS cap a command line's length — and it must run **after**
the mirror, since the walk reads the working copy. Neither script resolves a label itself: the
whitelist/blacklist modes and the folder inheritance live in `lib/corpus/SourceLabels.ts` alone, so
there is one implementation of the resolution rather than two that can disagree.

The sidecar is a contract with two owners, and the split is worth remembering: **Python owns
`anchors`, `units` and `tables`; TypeScript owns `language` and `render`.** `EXTRACTOR_VERSION` is
written on both sides and pinned by `lib/content/extraction/ExtractionMeta.spec.ts`.

## What ships beyond the CLI

- **`skill/`** — the Claude skill that tells an assistant how to work inside a corpus directory.
  `vkb init` and `vkb update` link it into the working directory at `.claude/skills/vkb` —
  `lib/tooling/SkillInstallation.ts` — so a Claude session loads it only inside a corpus and an edit
  to the bundled skill reaches every corpus instantly; both also remove the `~/.claude/` install an
  earlier vkb made, which loaded into every session on the machine. [`skill/SKILL.md`](../skill/SKILL.md) is the workflow itself and is large enough that it should
  be grepped rather than bulk-loaded; [`skill/card-guide.md`](../skill/card-guide.md) says what a well-written card puts in
  each field, and [`skill/batch-processing.md`](../skill/batch-processing.md) is the fan-out with the measured cost of getting it
  wrong.
- **[`skill/agents/vkb-document.md`](../skill/agents/vkb-document.md)** — the subagent definition for the batch pipeline: one corpus
  document, read and written up by one agent. It is linked by the same two commands as a single
  *file* to `.claude/agents/vkb-document.md` in the working directory, a directory that may hold
  project agents of the user's own, so a real file already at that name is left alone unless it
  carries vkb's marker.
- **`templates/`** — what `vkb init` scaffolds: `templates/CLAUDE.md.tmpl` becomes the working
  directory's `CLAUDE.md` through `lib/utils/TemplateUtil.ts`, and the seven `copilot-*.tmpl` files
  are the prompt-pack pieces. There is deliberately no card template — a card is JSON, its shape is
  the schema, and the editorial guidance lives once in [`skill/card-guide.md`](../skill/card-guide.md) so an upgrade can
  correct it.
- **The local UI's page** — `lib/ui/web/`, a React application in TypeScript that
  `lib/ui/server/OpenServer.ts` bundles with `Bun.build` from `lib/ui/web/OpenPage.html` on the first
  request and holds in memory. Nothing built is committed and nothing is written into a working
  directory: the page exists only while `vkb open` serves it, and asks the server for everything it
  shows. [`ui.md`](./ui.md) is its page.

## Related

[`sync.md`](./sync.md) · [`extraction.md`](./extraction.md) · [`rendering.md`](./rendering.md) ·
[`pictures.md`](./pictures.md) ·
[`cards.md`](./cards.md) · [`agent-workflow.md`](./agent-workflow.md) · [`search.md`](./search.md) ·
[`dense-retrieval.md`](./dense-retrieval.md) · [`ui.md`](./ui.md) · [`labels.md`](./labels.md) ·
[`glossary-and-language.md`](./glossary-and-language.md) · [`copilot.md`](./copilot.md) ·
[`configuration.md`](./configuration.md) — and the records in [`README.md`](./README.md).
