# vkb documentation

Start at the root [`README.md`](../README.md), the overview, then [`reference.md`](./reference.md): the
install flow, the daily loop and the full command reference, and the only document that describes
every flag. The
pages under `docs/` are the *why* and the *how* behind each subsystem — what the design is trying to
be true of, which measurement decided it, and where the code that keeps it true actually lives. They
assume the command reference rather than repeating it, so a question of the form "what does this
flag do" is answered in the reference and a question of the form "why does it work that way" is
answered here. The third document at the root is `CLAUDE.md`, which is the agent contract for
working on this repository: the Map of every module, the layout rules R1–R10 and the design
invariants. It is normative where these pages are explanatory, and where the two disagree it wins.

## Reading order for a newcomer

1. [`architecture.md`](./architecture.md) — the shape of the whole tool, the layer stack, and which
   module writes which artefact. Read it first; every other page assumes it.
2. [`sync.md`](./sync.md) — how a source becomes a working copy, and the ledgers that record what
   changed.
3. [`extraction.md`](./extraction.md) — what a document becomes: the `.txt`, the sidecar, and the
   anchors a citation names.
4. [`cards.md`](./cards.md) — the JSON summary card, its schema, its staleness rules, and why
   nothing verifies one.
5. [`agent-workflow.md`](./agent-workflow.md) — what the Claude session inside a working directory
   actually does, and the batch fan-out that scales it.
6. [`search.md`](./search.md) — one population, one ranking: BM25, query expansion and rank fusion.
7. [`dense-retrieval.md`](./dense-retrieval.md) — the opt-in embedding store and `--hybrid`.

The rest are read when the subject comes up: [`ui.md`](./ui.md), [`rendering.md`](./rendering.md),
[`pictures.md`](./pictures.md), [`labels.md`](./labels.md),
[`glossary-and-language.md`](./glossary-and-language.md),
[`copilot.md`](./copilot.md) and [`configuration.md`](./configuration.md).

## Pages

| Page | What it covers |
|---|---|
| [`reference.md`](./reference.md) | Install and set up, the daily workflow, and every command with every flag. |
| [`architecture.md`](./architecture.md) | The five-stage session, the working directory, the ten-layer stack and the import rules, who writes which artefact, and the two Python scripts. |
| [`sync.md`](./sync.md) | The mirror, SHA-256 fingerprinting, the manifest and changelog, renames and deletions, and what `vkb sync` runs in order. |
| [`extraction.md`](./extraction.md) | `py/extract.py`: the text contract, the `meta.json` sidecar, layout-risk ranking, and what each format still hides. |
| [`rendering.md`](./rendering.md) | The converter chain, pre-rendering at sync, and why a layout-dependent claim is checked against the page rather than the text. |
| [`pictures.md`](./pictures.md) | One folder per document, what a picture's key is over, the crop a describer looks at, the description store and its two writers, and the joined `full.txt` the index cuts. |
| [`cards.md`](./cards.md) | The card as a search signal: schema v3 and its retired fields, authored versus derived fields, staleness grading, and why nothing verifies a card or reads one outside search. |
| [`agent-workflow.md`](./agent-workflow.md) | The skill, the worklist, the card-writing pass, the picture passes, the batch fan-out, and answering and writing in both languages. |
| [`search.md`](./search.md) | The index format, the chunker, the stopword union, query expansion, rank fusion, language phrasings, and `vkb search` versus `vkb context`. |
| [`dense-retrieval.md`](./dense-retrieval.md) | The digest-keyed dense store, `vkb embed`, the model `vkb embed serve` and `vkb open` hold, `--hybrid` and `vkb coverage`. |
| [`ui.md`](./ui.md) | `vkb open`: the one local server, its security posture, the operation registry, the routes, the tabs, the theme, and why agents start `vkb embed serve` rather than it. |
| [`labels.md`](./labels.md) | Scope and reliability: the modes, inheritance, the Labels tab of `vkb open`, and the enforcement sweep. |
| [`glossary-and-language.md`](./glossary-and-language.md) | The glossary a person owns, `vkb glossary add`'s lock and conflicts, the language packs, and what is localised. |
| [`copilot.md`](./copilot.md) | The prompt packs, the export boundary, and what may leave a working directory. |
| [`configuration.md`](./configuration.md) | Every `.vkb/config.json` key, the private per-project config, multiple sources, and the org-chart source kind. |

## Records

Four kinds of record sit alongside the topic pages, and they are kept to different rules.

- [`decisions.md`](./decisions.md) — **frozen and dated.** Every entry is a design that was rejected,
  or built and then withdrawn, with the measurement that decided it. Its paths are as-of-then and
  are deliberately never repointed, because an entry is a record of what was true when the decision
  was made; for that reason it is the one document `lib/DocumentedPaths.spec.ts` does not scan. Read
  it before proposing anything that sounds obvious in this codebase.
- [`backlog.md`](./backlog.md) — **live, and scanned.** Work that is agreed and not yet done, each
  entry carrying the reasoning and the measurement so the case need not be rebuilt. An entry leaves
  it by landing — and is then described as behaviour in `docs/reference.md`, never re-described there —
  or by being abandoned into the decision log.
- [`design/`](./design/) — designs somebody is meant to act on, so their paths are kept current and
  scanned:
  - [`design/copilot-bridge.md`](./design/copilot-bridge.md) — "design of record,
    pre-implementation" (agreed 2026-08-27, amended 2026-09-08 for the graph removal).
  - [`design/dense-retrieval.md`](./design/dense-retrieval.md) — "implemented behind
    `embedding_model`, evaluation pending" (design agreed 2026-09-09, code landed the same day).
  - [`design/generated-batch-workflows.md`](./design/generated-batch-workflows.md) — "design of
    record" for `vkb batch prepare`'s generated scripts and their driver (shipped 2026-09-09, amended
    2026-09-11 when card verification went and again by the picture work's three stages).
  - [`design/confluence-support.md`](./design/confluence-support.md) — "design accepted, not yet
    built."
  - [`design/source-reliability.md`](./design/source-reliability.md) — the design of record for the
    reliability rating, "landed 2026-09-11"; what was built is described as behaviour in
    [`labels.md`](./labels.md) and [`search.md`](./search.md).
  - [`design/open-ui.md`](./design/open-ui.md) — the design of record for `vkb open`, the one local
    UI that replaced `vkb serve`, `vkb label` and `vkb dashboard`; what was built is described as
    behaviour in [`ui.md`](./ui.md).
  - [`design/orgchart-tool-request.md`](./design/orgchart-tool-request.md) — what vkb asked of the
    org-chart tool: the questions, the JSON shapes, the read-only guarantee, batch mode. "Delivered,
    2026-09-15"; the tool's own QUERY.md is the contract now.
  - [`design/picture-descriptions.md`](./design/picture-descriptions.md) — "built 2026-09-11, merged
    to `main` 2026-09-12." The subsystem's own topic page is
    [`pictures.md`](./pictures.md); the design page is where the settled decisions and the
    measurement tables were written down before the build, and its alternatives are now in
    [`decisions.md`](./decisions.md).
- [`INSIGHTS.md`](./INSIGHTS.md) — what the documentation overhaul of 2026-09-09 taught, with the
  evidence for each finding. A working record rather than a rule book: the rules it produced live in
  `CLAUDE.md` and the work it produced lives in the backlog.
- [`vkb-copilot-explainer.html`](./vkb-copilot-explainer.html) — a standalone page explaining the
  Copilot bridge to a reader who is not going to open the design document. It is scanned like the
  Markdown pages.

## How these pages are kept true

`lib/DocumentedPaths.spec.ts` scans every document under `docs/` recursively — apart from the frozen
decision log — together with the root `README.md`, `CLAUDE.md` and the build and install files at the
root, every subfolder `CLAUDE.md`, `py/`, `skill/` and the page's folder `lib/ui/web/`, and fails on a
path that resolves to nothing. It sees three shapes: a repo-rooted path
(`lib/platform/Paths.ts`), a path relative to the document that names it (`../README.md`,
`./images/vkb-overview.png`) and a bare module name in `.ts`, `.tsx` or `.py`. The bare-name
extension list is narrow by measurement rather than by taste — vkb writes `.md`, `.json` and `.html`
artefacts *inside a corpus working directory*, and those share a namespace with this repository's
own files, so widening it would make the guard something to fight rather than something to read.
Corpus artefact names (`INDEX.md`, `bm25.json`, `snapshot.json`) are therefore not repository paths
and are written as prose, not as citations.

The link rule follows from what that guard can check. **Prose and backticks use repo-rooted paths**,
so `lib/knowledge/search/Bm25.ts` rather than `Bm25.ts` and never `knowledge/search/Bm25.ts` — a
citation rooted part-way is seen by neither pattern, which is the one place a stale path can still
hide. **Link hrefs are relative to `docs/`**: `../` for a source file or the root `README.md`, `./` for a
sibling page, `./design/…` for a design document, and `./images/<name>.png` for a diagram — never a
bare `images/<name>.png`, which the rooted pattern would read as a repository directory that does
not exist. Diagrams are kept as SVG sources beside their renders in `docs/images/`, and every SVG
opens with a comment naming the source module for each fact it draws, so a diagram can be checked
against the code the same way a sentence can; the page that embeds it states the same numbers in
prose with the file named, because a number that exists only inside a picture is a number nobody
will ever re-measure.
