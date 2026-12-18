# CLAUDE.md — lib/publish/copilot/

Prompt packs for an **external** assistant (concretely: Microsoft 365 Copilot on the SharePoint site
the source folder syncs from). Guidance out only — nothing here reads an answer back; a deliverable
returns as an ordinary document through the source folder and `vkb sync`. Packs are written under
`OUTPUT/copilot/`, which is write-only for the workflow.

## Two entry points

**`buildBrief` (`lib/publish/copilot/Brief.ts`)** — task-scoped. Selects `--docs` first (never
dropped by the `--top` cap), then BM25 hits (`searchMany(...).documents`, which is the only hit list
a search returns — the accompanying `documentMatchCount` is the "showing N of M" figure a pack has
no use for), or a whole `--category` when no search terms are given. `searchTerms` is a
**list**: `--search` is repeatable and the rankings are fused by rank, so several phrasings of one
task select together instead of the last one winning. The table it expands the queries with comes
from `readExpansionTableIfCurrent` (`lib/knowledge/search/ExpansionTableFile.ts`) and never from
`ensureExpansionTable` — `lib/publish/` sits below `lib/pipeline/`, so this layer may read a
compiled table and may not compile one. **The index itself is refused on the same grounds, not
built**: `loadIndex` returning null throws ``No search index — run `vkb index` first.``, which
`cli/copilot/CopilotCommand.ts` prints before exiting 1. It called `buildIndex` until 2026-09-09,
which is a whole BM25 pass over every extraction written into `index/` because somebody passed
`--search` — the frozen-working-directory invariant in the root `CLAUDE.md`, and the more expensive
half of the same mistake the line below it already refused. Writes `00 - Working
rules`, `01 - Documents`, one `NN - Prompt i of n` per batch, a consolidation prompt when
`promptCount > 1`, a verification prompt, `README.md` and `pack.json` (every document's manifest
version at build time). Limits: `COPILOT_FILE_REFERENCE_LIMIT = 10` file references per prompt,
`DEFAULT_DOCUMENTS_PER_PROMPT = 7` to leave room for the rules file; the verification step is
budgeted as draft + rules + every source against that same 10. An existing pack directory is never
reused — the next one is `slug (2)`.

**The pack directory's slug is `slugifyName` (`lib/publish/copilot/util/SlugUtil.ts`), not a local
copy.**
It was a local copy until 2026-08-28, differing in one character class — `[^a-z0-9]+` where the
shared one has `[^\p{Letter}\p{Number}]+u`. NFKD decomposes precomposed Latin letters and nothing
else, so the ASCII filter deleted Cyrillic, Greek and CJK outright and every pack a non-Latin corpus
generated fell through to the `synthesis` fallback: `synthesis`, `synthesis (2)`, `synthesis (3)`,
none of them saying which pack was which. Latin input with combining accents slugged identically
under both (`Café Zürich` → `cafe-zurich`), which is why the divergence survived unnoticed — though
**not** all Latin input: `Æ`, `Ø`, `Ł` and `ß` are letters rather than accented forms, NFKD leaves
them whole, and the ASCII filter deleted them (`Æther Group` → `ther-group` before, `æther-group`
now), so a Danish, Norwegian, Polish or German corpus does see its pack names change. Nothing on
disk was rewritten — the slug only names a directory that does not exist yet, and
`resolveFreePackDirectory` never touches an existing one. The `|| 'synthesis'` fallback stays in
`Brief.ts`: an empty slug is legal, an empty directory name is not.

**This folder is now that slug's only consumer, and that is why its behaviour is frozen rather than
merely stable.** The function was `slugifyNodeName` and belonged to the knowledge
graph, which computed node ids with it and wrote them into a derived graph file and an append-only
ledger; when the graph was removed on 2026-09-08 the module was renamed to `SlugUtil.ts` and every
character of the slug's behaviour was kept, precisely so that no pack directory a reader had already
published would move. `SlugUtil.spec.ts` pins it against a frozen input→output table, non-ASCII rows
included — a rule can be restated to match a mistake, an expected output cannot. Reading that table
as "graph leftovers" and simplifying it renames published files.

**This file argued until 2026-09-08 that the slug did not belong in this folder's own `util/`, and
that argument was wrong the moment the graph left: a helper with one reader belongs in that reader's
own `util/`, which is exactly where the promotion ladder puts it, and this folder is the reader.**
What the old sentence leaned on was the shape of the *import* — the module sat on a shared leaf
inside `lib/knowledge/` that imported nothing at all, so the edge pointed up rather than the
implementation sitting here — and a shared leaf is for what a **second** feature needs. The graph
was the second feature. With it gone, no feature of `lib/knowledge/` read the slug at all, and a
leaf holding what one folder in another layer needs is a folder outliving its reason; the owner
dissolved it and moved the module down to its reader. The second half of the old argument — that
what the module is about is where the output lands rather than any mechanics — survives and now
cuts the other way: published pack directory names are *this feature's* concern, and the module
reads correctly beside the code that publishes them. Nothing about the
behaviour, the frozen table or the Unicode handling changed in the move, and nothing may.

**`buildCorpusMap` (`lib/publish/copilot/CorpusMap.ts`)** — open-ended. The whole corpus, or one
category, as one Markdown file plus `sources.json`, for a chat where the question is not settled
yet. A `--category` map rewrites `description` and `categories` and drops the "folder tree here is
complete" usage note; an unknown category throws rather than overwriting a good map with an empty
one.

Both go through `collectDocumentFacts` (`lib/publish/copilot/Facts.ts`) over the **same**
`buildSourceCatalog` result — the boundary rule must not have two implementations, so `Brief.ts`
filters the whole-corpus catalog rather than assembling per document.

## The boundary rule

Enforced in `lib/publish/catalog/ListSources.ts`, not here: every catalog entry is a manifest fact, an
extraction-derived fact, or verbatim user input. **Card prose never leaves, and there is no flag
for it any more**: `--include-prose` exits 1, because an external assistant is an agent too and card
prose can mislead an agent, and the gate it had ("never from an unverified card") had nothing left to
check once cards stopped being verified. A pack carries whether a card exists and is current, the
card's status as a tag, and a `title` that is the filename stem; every run prints that card content
never leaves the working directory. The glossary is never exported; only per-document tags, matched over the
extraction and the path and deliberately **not** the card. Paths stay corpus-relative; the private
source path never appears.

**A picture description never crosses it either** (`docs/design/picture-descriptions.md` §7, default
B), and the two doors need two different answers. The catalog reads `text.txt`, so it has nothing to
exclude — `lib/publish/catalog/ListSources.spec.ts` pins that a glossary term written only in a
description is not a tag and is not in the file. The brief *searches*, and since the index was cut
from the join a
picture block is an ordinary hit whose snippet is somebody's reading of a picture, so `Brief.ts`
passes `excludeImageChunks: true` to `searchMany` — one flag, and the only rule that can hold the
line, because a picture in a confidential deck and a public one has **one** description. `Brief.ts`
is that flag's one caller, and a join-derived picture block is now the only thing it drops: the card
`images` map contributed chunks it also caught, and that map is retired.
`Brief.spec.ts` pins it with its control first: the same query is shown to find the description
through `vkb search`, and only then that the brief **selects nothing** and refuses. The assertion is
the selection and not the pack's bytes, and that distinction is the whole guard — a pack writes no
search snippet, so a byte sweep over its files is green with `excludeImageChunks` deleted. The
sentinel is one token (`ZQPICTOKEN`) for the same reason: spelled `ZZPICTURE-SENTINEL` it shared
`sentinel` with the prose sentinel, and the deck was selected through its card chunk either way. `Facts.ts` adds the **anchor universe** (`anchorUniverseOf`,
`lib/content/extraction/Anchors.ts`) as an instruction — "24 slides — cite slide N between 1 and 24"
— turning an invented citation into a contradiction the prompt itself catches. `highestNumber` is
the document's real length, not the extraction's, so image-only trailing slides stay citable; no
extraction, and an extraction without markers, each get wording scoped to what vkb can see, never a
claim about the document.

## Files

- `lib/publish/copilot/Brief.ts` — selection, batching, pack layout, `pack.json`. Its `searchMany`
  carries `excludeImageChunks: true`; see the boundary rule above.
- `lib/publish/copilot/Facts.ts` — `DocumentFacts`, the anchor instruction, the Markdown blocks both
  entry points render.
- `lib/publish/copilot/CorpusMap.ts` — the corpus map and its scoped-catalog rewrite. Named for what
  it builds, not for the type it would otherwise shadow: a module called `Map` shadows the global
  type in every import line and in every grep for it.
- `lib/publish/copilot/Sources.ts` — copies documents into `Sources/NN - <file>` from the working
  copy (`DOCS`), streamed through `Bun.write` (Office binaries), self-ignoring `.gitignore`, missing
  files named not thrown on.
- `lib/publish/copilot/util/CopilotFormatUtil.ts` — `formatByteSize` and `chunkIntoBatches`, with
  their own spec. Little of this folder qualifies for a `util/` and that is the honest result
  rather than a small harvest: this module is prose an external assistant will read, and every
  sentence it writes is the export boundary deciding something — as is every filename inside a pack,
  which is that boundary's visible shape. So `packFileName`, `packSourceFileName`,
  `documentCountSentence`, `anchorInstructionFor` and `documentFactsBlock` all stayed put.
- `lib/publish/copilot/util/SlugUtil.ts` — `slugifyName` and `MAXIMUM_SLUG_CHARS`, with their own
  spec and its frozen table. The folder's second tenant, and it arrived by demotion rather than by
  harvest: see the slug section above for why it came down here on 2026-09-08 and why not one
  character of it may move. It exports two named bindings rather than the single object R5 asks a
  util for, which is inherited from where it used to live and is the tool's only remaining exception;
  the root `CLAUDE.md` says what would have to be true to convert it. Its `slugWasTruncated`
  predicate did **not** come along: it existed so a graph lint could warn that two names had been cut
  down to one node id, `Brief.ts` never overwrites an existing pack directory, and a predicate kept
  for a hazard nothing checks reads as coverage.
- `lib/publish/copilot/Template.ts` — `WORK_ROOT/.vkb/templates/` first, `TOOL_ROOT/templates/`
  second; `{{VAR}}` through `TemplateUtil.substituteTemplate` (`lib/utils/TemplateUtil.ts`), unknown
  variables left visible. It took that function from `lib/tooling/Init.ts` until the util folder
  arrived, and that single import was the **only** back-edge of a `lib/publish <-> lib/tooling`
  cycle: `Init.ts` imports `lib/publish/catalog/KbIndex.ts`, so three lines of string replacement
  were making `vkb copilot pack` load the whole working-directory scaffolder. Do not reach back into
  `lib/tooling/` for a helper — copying one here would close the cycle just as well and is worse,
  because `vkb init`, `vkb update` and these packs must keep rendering one template grammar.
  Called `Template.ts` rather than `Render.ts` because `lib/content/Render.ts` is the
  converter chain, and two files of that name in one tool is one too many — this one substitutes
  `{{VAR}}` and renders nothing.

## Coupling outside the folder

`lib/publish/catalog/ListSources.ts`, `lib/platform/Paths.ts` (`OUTPUT`, `DOCS`, `WORK_ROOT`,
`CORPUS_CONFIG`, `categoryOf`), `lib/knowledge/search/Bm25.ts`,
`lib/knowledge/search/ExpansionTableFile.ts`, `lib/corpus/Manifest.ts`,
`lib/content/extraction/Anchors.ts`, `lib/content/language/Language.ts` (display name, not the
code), `lib/platform/Platform.ts`, `lib/platform/ToolRoot.ts` (`TOOL_ROOT`, where the shipped
templates are), `lib/utils/TemplateUtil.ts`. Every one of them points **down**: this
folder is a generator, so it may read the library and the library may never read it. **Nothing here
imports `lib/tooling/` any more**, and that is what the last entry buys: `lib/tooling/` imports
`lib/publish/catalog/KbIndex.ts`, so an edge from here into it is not merely upward — it is a cycle,
and `Template.ts`'s import of `substituteTemplate` was the whole of it. All seven
`templates/copilot-{rules,prompt,output-partial,output-final,consolidate,verify,pack-readme}.md.tmpl`
are read through `Template.ts` and rendered by **`Brief.ts`** — `CorpusMap.ts` uses no template. CLI:
`copilotCommand` in `cli/copilot/CopilotCommand.ts` (`brief` / `map`, dynamic imports), which rejects
valueless options up front and prints the prose-boundary line every run.

## Tests

`Brief.spec.ts` runs the CLI against a real fixture corpus (`py/make_test_fixture.py`, `py/sync.py`,
`py/extract.py`; needs the Python venv, and **skips every corpus-dependent block** through
`lib/tooling/dev/TestPythonVenv.ts` when there is none). Not the whole file: the `slugify` tests at
the bottom need no corpus and are deliberately left ungated, because a pure check that skips itself
alongside everything else is a check nobody runs. That is the per-block rule
`lib/tooling/CLAUDE.md` states, and this file is what it looks like applied.
Its `runVkb` sets a third env override, and
the third one is not about *which* corpus: `VKB_TEST_SKIP_RENDERING=1`. The fixtures are real Office
files and `vkb sync` pre-renders every `.docx`/`.pptx` it sees, so this file was spawning four
headless LibreOffice conversions and a 12-page PDF rasterisation per run — for tests that open no
rendered page at all, and that pass identically on a machine with no converter. It is
read through `CONFIG.testSkipRendering` (`lib/Config.ts`, the one place `process.env` is read) and
applied in `lib/pipeline/ExtractPass.ts`. "The fixture corpus is synced without rendering" pins that
it still reaches sync, by asserting each sidecar has **no** `render` key — a machine with no
converter records `failed`, so a check on the *status* would have held there on the day the opt-out
broke, and the sweep asserts it found a sidecar at all so an empty fixture cannot make it vacuous.
The pack tests then pin: the sentinel prose-leak check over
**every byte** a pack writes, `Sources/` included, with no flag able to release it and the removed
`--include-prose` refused; real anchor ranges (5 slides) and the image-only
ceiling (4, not 2); confidential markers; batching, and the consolidation prompt appearing and not
appearing; self-contained prompts; `pack.json` versions and `packFile`; byte-identical copies,
numbering, `.gitignore`, `--no-sources`; `twice (2)`; no card-only glossary term tagged (with a
control); no private source path; both refusals; the map's default silence, scoped-map caveat and
title fallback; option-value validation. The `vkb lint` anchor-range tests live in `Brief.spec.ts`
because this is the only fixture holding a deck with image-only slides.
