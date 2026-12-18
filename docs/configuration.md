# Configuration

Everything a corpus decides for itself is a key in one small JSON file, and the one thing a corpus
must never state — where its documents come from — is deliberately not in it.

## How it works

### What `.vkb/config.json` holds

Everything corpus-specific is config, so the tool stays generic:

| key | meaning |
|---|---|
| `project_id` | key into `~/.vkb/<project_id>/config.json`, which holds the source path (written by `init`; not settable through `vkb config set`) |
| `docs_dir` | the working copy (default `01 - Sources`), relative to the working directory |
| `kb_dir` | system knowledge-base artifacts (default `02 - Knowledgebase`), relative to the working directory |
| `output_dir` | documents written for the user (default `03 - Output`), freeform structure; write-only for the workflow (never read back to answer or synthesise) |
| `summaries_dir` / `glossary_file` | where cards and the glossary live, relative to `kb_dir` (defaults `summaries`, `glossary.md`) |
| `corpus_name` | display name |
| `content_language` | `en` or `nl` — selects the **language pack** (`lib/content/language/Language.ts`): tokenizer stopwords, the glossary's header cells and the markers of its uncertain sections (`lib/knowledge/glossary/Acronyms.ts`, `lib/knowledge/glossary/GlossaryWrite.ts`, `cli/open/OpenOperations.ts`), and the words vkb writes into prose (`ja`/`nee` in a Dutch corpus — `affirmativeValue`/`negativeValue` in `lib/knowledge/card/Card.ts`). It does **not** rename anything structural: a card's fields are English in every corpus |
| `card_source_labels` | accepted by `vkb config set` and read by nothing: the "Source" labels it overrides were how a Markdown card was recognised, and every card is JSON |
| `confidential_markers` | markers that mark a document confidential (e.g. `vertrouwelijk,conf`); `vkb card new` prefills the card's Confidential field from them. A marker matches as a **whole token of the filename**, case-insensitively — tokens being what splitting on every non-letter/digit gives — so `conf` marks `Report [conf].pptx` but not `Conference 2024.pptx`, a multi-word marker needs all of its tokens present, and folder names are never consulted. Empty by default |
| `embedding_model` | which model this corpus's dense store is built with, or `none` (the default). `none` needs no downloaded model and no `llama-server`, and a corpus that leaves it alone behaves exactly as it did before dense retrieval existed. Any other value is one of the ids in `lib/content/Embedding.ts`'s model table — `vkb config set` refuses one it does not know, and lists the ones it does — and then needs `vkb embed install` and a `vkb index` before `vkb search` has anything to fuse — fusion being the default, a corpus that sets a model and builds no store searches lexically and says so on stderr. A model change invalidates the whole store, which is a full re-embed rather than a migration |
| `render_converter` | which application `vkb render` converts documents to PDF with: `auto` (default — LibreOffice first, the native office application as fallback), or a pinned `powerpoint` / `keynote` / `word` / `soffice`. Pin `powerpoint` when a document needs the native typography; avoid `keynote`, which loses charts and highlighting |
| `picture_coverage_floor` | how much of its unit a picture has to cover before it is listed for description, `0.06` by default and any number from 0 to 1. It bounds what a describe run **looks at** and nothing about what is stored: a picture under the floor is not listed and no crop is cut for it, while a description that exists is spliced wherever its key appears whatever this says — and a unit the layout-risk ranking already calls `high` is exempt, because a near-empty page whose only content is a small picture is the case that ranking knows about. The default is measured rather than chosen: without a floor the reference corpus holds ≈4 520 describable pictures, 85 % of them PDF-side and half of those one-off icons under 6 % of a page, at ≈19M tokens per describe pass; at 0.06 it holds ≈3 100, at ≈13M. Set it to 0 to describe every picture that has a record. A hand-edited value outside 0 to 1 is refused by `vkb config set` and, if it reaches the file anyway, reads as **unstated**: one stderr line naming the key and the default in use, for every reader of it at once |
| `render_dpi` | resolution of the page images under `_extracted/<relpath>/pages/`, in dots per inch: `150` by default (an A4 page at 1241×1754, a 16:9 slide at 2001×1125 — what every rendering was made at before the key existed), any whole number from 50 to 300. A page an agent opens costs tokens by its pixels, but the model also downscales large images on its side, so whether a lower value saves anything is unmeasured — lower it only after measuring, never on the assumption. A changed value takes effect when a document is next rendered — on `vkb sync` for the documents that run (re-)extracts, on `vkb render`, and for the whole corpus on `vkb extract --all`; the cached PDFs are kept, so that is a `pdftoppm` run per document, not a conversion |

`vkb` finds its working directory by walking up from the current directory for `.vkb/config.json`
(like `git`). Point at a source anytime with `vkb config set-source "<path>"`.

`vkb open`'s Config tab sets the same keys through the same function as `vkb config set`
(`setConfigKey` in `cli/config/ConfigCommand.ts`), refuses `source_root` because the Sources tab
owns sources, and says when a restart is needed — which today is every key: each is read once, when a
process loads it, so the running server goes on using the value it started with while the new one is
already on disk.

### How a corpus is created

![The install and first-sync flow](./images/install-flow.png)

`vkb init` is `lib/tooling/Init.ts`. It asks for the source and the corpus name, then asks its two
questions in one block so both answers are known before anything is written: whether to enable dense
retrieval for this corpus — only offered when the machine already has both `llama-server` and the
default model, and otherwise reported as off with the commands that would turn it on — and whether to
label documents before processing, which is always asked because there is nothing to install.
`scaffoldWorkingDirectory` then writes the config (with `embedding_model` set when the first answer
was yes), the directory layout, the reference templates, the agent instructions, the knowledge-base
skeletons and the `.gitignore`, while `writePrivateSourceRoot` puts the source path in the private
per-project file outside the working directory. `runFirstProcessingPass` does the rest: normally one
full `vkb sync`, and — when labelling was asked for — `vkb sync --mirror-only`, then `vkb open` for
its Labels tab, then that same full sync. The order is the whole feature, because `--mirror-only` returns before the
manifest reconcile, so a folder marked ignored in the browser is never extracted, pre-rendered,
carded or embedded in the first place rather than being built and then swept. The install steps
around it are in the reference page's [install flow](./reference.md).

### Every key

The table above says what each key *means*. This one says what it is when a corpus says nothing —
`DEFAULTS` in `lib/constants/CorpusDefaults.ts`, a file that imports nothing so that any layer can
reach it without creating an edge.

| key | default | meaning |
|---|---|---|
| `corpus_name` | none (written by `vkb init`) | display name for this corpus |
| `content_language` | `en` | which language pack is active: tokenizer stopwords, the words vkb writes into prose, the glossary's own headings |
| `project_id` | none (derived by `vkb init`) | key into `~/.vkb/<project_id>/config.json`, which holds the source path; not settable through `vkb config set` |
| `docs_dir` | `01 - Sources` | the mirrored working copy, relative to the working directory |
| `kb_dir` | `02 - Knowledgebase` | system knowledge-base artifacts — cards, extractions, index — relative to the working directory |
| `output_dir` | `03 - Output` | documents written for the user to read, relative to the working directory |
| `summaries_dir` | `summaries` | where cards live, relative to `kb_dir` |
| `glossary_file` | `glossary.md` | the glossary file, relative to `kb_dir` |
| `card_source_labels` | unset — `vkb config` names the active language pack's labels as the fallback | read by nothing; the "Source" labels of a Markdown card, and every card is JSON |
| `confidential_markers` | `[]` | filename tokens that mark a document confidential, each matched as a whole token (see above); empty because what marks one is a per-corpus convention, so `vkb card new` prefills "no" until a corpus declares its markers |
| `render_converter` | `auto` | which application converts documents to PDF for `vkb render`; `auto` walks the converter chain for the platform, and a corpus can pin one instead |
| `render_dpi` | `150` | dots per inch of the rendered page images; part of the render cache key, so a page at another dpi is re-rasterised from its cached PDF the next time its document is rendered (`vkb extract --all` for the whole corpus) |
| `picture_coverage_floor` | `0.06` | the share of a unit a picture must cover to be listed for description; a bound on the describe run and never on the store, so lowering it costs reads and raising it costs pictures nobody is offered — never a description that already exists |
| `embedding_model` | `none` | which model this corpus's dense store is built with; `none` needs no downloaded model and no `llama-server`, and is the honest default because a corpus with neither must behave exactly as it did before the feature existed rather than announce a missing tool on every sync |

`embedding_model` is typed as a plain `string` rather than as a model id for the same reason the file
imports nothing: the id set lives with the model table in `lib/content/Embedding.ts`, and
`vkb config set` validates against it there. Reading and writing the file is
`lib/platform/CorpusConfig.ts`, which sits beside `lib/platform/Paths.ts` because one concern has two
halves and a reader looking for the writer should find it where the reader is; `vkb config` itself is
`cli/config/ConfigCommand.ts`, which routes the `source_root` key to `lib/corpus/SourcePlan.ts`
rather than handling it inside `setConfigValue`.

### The source paths are private (`~/.vkb/<project-id>/config.json`)

The working directory is meant to be a *disconnected* copy, so it holds no trace of where the
corpus came from: an AI assistant working in it should not be able to discover — let alone reach —
the sources of truth. The `sources` list therefore lives in `~/.vkb/<project-id>/config.json` (mode
`0600`, keyed by a slug + hash of the working-directory path), the copy directory is named
neutrally `01 - Sources/`, and none of `vkb sync`, `vkb status` or `vkb source list` prints a source
path — nor does any tab of `vkb open`, whose operation log and refusals are redacted before the page
sees them. `vkb config set source_root …`, `set-source`, `vkb source add` and the Sources tab's add
forms all write to that private file, never to the working directory.

![The working directory and the private config beside it](./images/working-directory.png)

That file is `lib/corpus/Source.ts`: `PRIVATE_ROOT` under `~/.vkb`, one entry per source, each with
its `kind`, its `path` and its `mount`.

### More than one source (`vkb source`)

A corpus can draw from several sources at once. Each entry in `sources` is tagged with a `kind` —
`folder`, the default, or `orgchart`, below — and carries a **mount**: for a folder, the folder of
`01 - Sources/` it populates.

```bash
vkb source list                                  # mounts, kinds and reachability; never the paths
vkb source add "<path>" --mount vendor           # mirror this source into "01 - Sources/vendor/"
vkb source remove vendor                         # stop drawing from it; the copy is kept
vkb source remove vendor --purge                 # …and delete its copy, so the next sync records the deletions
```

The mount is part of every document identity below it: a document mirrored into `vendor/` is
`vendor/Report.pptx` everywhere — the manifest, the changelog, a card's Source line and the search
index. Changing a mount therefore renames every document under it.

That is why a corpus created before `sources` existed keeps its one source at the **root** of
`01 - Sources/` — its documents keep the paths their cards already cite. A root-mounted source
cannot have siblings (its mirror would delete their folders on every sync), so such a corpus stays
single-source until its documents are re-mounted, which is a migration `vkb` does not yet automate.
Adding a second source to a corpus that has not indexed anything yet re-mounts the first one
automatically, because there is nothing to invalidate.

**When a source cannot be reached**, `vkb sync` skips it with a warning and syncs the rest; its
documents are left exactly as the manifest has them rather than being marked deleted. A source that
*is* reachable but has come out empty is the ambiguous case — a half-finished download looks
identical to a genuinely emptied folder — so the sync stops and asks rather than invalidating the
mount's cards. Confirm with `vkb sync --accept-deletions`.

The rules about mounts are `lib/corpus/SourcePlan.ts` — `validateMirrorPlan`,
`refuseRootMountOverNamedMounts`, `setSourceRoot` and `setSources` — which live there rather than in
`lib/platform/` because each one speaks corpus vocabulary and cannot stop doing so. What stayed in
`lib/platform/CorpusConfig.ts` is the half that takes plain strings and knows nothing about a corpus:
`mountDirectoryOf`, `validateMountName`, `isInside`, `isInsideOnThisFilesystem`,
`isTheSameFolderOnThisFilesystem`, `filesystemEntryIdentity`, `pathReadabilityOnThisFilesystem` and
`resolvePath`,
plus the config reader and writer themselves (`writeConfig`, `setConfigValue`,
`SETTABLE_CONFIG_KEYS`).

**Every containment question `validateMirrorPlan` asks about a configured source path is asked of the
filesystem**, through `isInsideOnThisFilesystem` in
[CorpusConfig.ts](../lib/platform/CorpusConfig.ts): the child's deepest existing ancestor is
canonicalised and every prefix of it walked up comparing `(dev, ino)` against the source directory,
about ten stats. Two spellings can be one directory — a case-folding volume, which macOS ships by
default; a Unicode-folding one; a symlink; a Windows junction — and the lexical check read them as
unrelated, so a working copy sitting inside its own source was accepted and the mirror's deletion
pass removed 28 entries of it, `02 - Knowledgebase` and `03 - Output` among them. It therefore
**refuses plans that were accepted before**, which is the point of it. The "same folder" refusal
beside it, `isTheSameFolderOnThisFilesystem`, asks the same question about identity rather than about
bytes: compared as text it answered for `/x/Corpus` against `/x/Corpus` and not against `/x/corpus`,
so the exact pair the filesystem question exists for was reported as recursion, which is a different
mistake with a different remedy.

**The walk fails closed, and the plan screens each side before asking it.** A `stat` this machine
cannot answer — an unsearchable ancestor (EACCES), a symlink cycle (ELOOP), a path running through a
regular file (ENOTDIR), a share that is not answering (EIO, ETIMEDOUT) — reads as *inside* in
`isInsideOnThisFilesystem`. Falling back to the lexical answer there is the wrong way round: that
`false` is exactly what let the deletion pass remove the 28 entries, and a refusal costs a sentence
while an acceptance costs the prose, the picture descriptions and the deliverables. It is uniform
across the error codes on purpose, an errno table being a per-platform list for cases only one
platform's developer can exercise. Nothing of the error leaves either: its message is
`EACCES: permission denied, stat '<source path>'`, and a source path is private — which is why a plan
error names a mount — so the `stat` answers `identity`, `nothing` or `unreadable` rather than
throwing out of `validateMirrorPlan`, which is documented to return refusals.

**But "cannot read" is not one answer, and the two sides of a containment question get opposite
ones.** `validateMirrorPlan` asks `pathReadabilityOnThisFilesystem` of each path once — `readable`,
`absent`, `unreadable`; one call rather than a walk, since `stat` needs search permission on every
ancestor, so `readable` or `absent` has already proved each existing ancestor could be stated. An
unreadable **source** is no plan refusal at all: `sourceIsReachable`'s `readdirSync` fails on exactly
the denial that fails the identity `stat`, so that source is skipped by the mirror and nothing of it
can be deleted, while every other source of the corpus is still judged. An unreadable **working-copy**
side — the copy root, a mount directory, the org-chart copies — refuses, with one sentence naming the
mount and never a path, and never "would recurse": a mirror could not write there either. Before the
split, one stale share had the predicate answer "inside" in both directions, so a single locked
folder printed two recursion refusals per mount, named a mount the locked path had never been near,
and blocked the whole sync. **Both branches are still fail-closed**, because of what the answers are
used for rather than what they are: the only answer that ever reached the deletion pass was a lexical
`false`, and neither a refused plan nor a never-mirrored source can produce one.

**The known gap is a bind mount.** `mount --bind /mnt/x /data` gives one tree two `dev` values on
Linux, so a working copy at `/data/sub` is never matched against a source configured as `/mnt/x` and
the plan is accepted — the unsafe direction, written down rather than fixed because
`/proc/self/mountinfo` is a Linux-only mechanism for a shape nothing has yet reported.

Two questions stay lexical on
purpose: `docs_dir` against the working directory, which is a config value judged before either
directory need exist, and the overlap rule between two folder sources, where two mounts over one tree
index it twice under two identities and neither mirror deletes what the other owns — that one costs
recall rather than files.

`vkb open` reads the source list through `currentSources()` in `lib/corpus/ConfiguredSources.ts`,
which reads the private file on every call rather than once at start, so a source added from the
Sources tab is the one the next sync from the page mirrors.

### Org charts (`--kind orgchart`)

An **org chart** is a dataset file the org tool answers from — `teams-org`, named once as
`ORGCHART_TOOL_EXECUTABLE` in `lib/corpus/Orgchart.ts`. What vkb asked of that tool is
[`design/orgchart-tool-request.md`](./design/orgchart-tool-request.md), delivered on 2026-09-15; the
tool's own QUERY.md, in its repository, is the contract now.
It is attached as a source of its own kind, always under a mount of its own:

```bash
vkb source add "<file>" --kind orgchart --mount org   # attach one dataset file
vkb source remove org --purge                          # detach it and delete its copy
```

vkb never parses it. It does four things with it, all in `lib/corpus/Orgchart.ts`:

- **Check.** `vkb source add` asks the tool to read the file before the chart is attached —
  `teams-org query describe --folder <its folder> --file <its name> --json`, over the file where it
  lies, which the tool's contract makes safe: `describe` reads that one file and writes nothing
  (`checkOrgchartDataset`). Exit 0 attaches; exit 3 refuses with the tool's own code
  (`NOT_A_DATASET`, `DATASET_UNREADABLE`) and never its message, which names the folder it read; a
  machine whose `teams-org` is absent or has no `query` refuses too, since nothing on it can check
  the file, and so does a tool that broke or ran out of time. Nothing is written on a refusal. The
  check runs at the attach and nowhere else — not at a sync, not at a lookup. It exists because on
  2026-09-17 a script beside the real graph was attached under a mistyped name, copied and versioned
  by the next sync, and every lookup then answered the tool's exit 3; the file was a file, and
  nothing else had asked what was in it.
- **Copy.** `vkb sync`'s mirror copies the file to `<kb_dir>/orgcharts/<mount>/<basename>` when the
  source's SHA-256 differs from the snapshot's, or when the copy no longer hashes to it — never on a
  timestamp — and records `snapshot.json` beside it: `{schemaVersion: 1, sha256, bytes, version}`,
  the version a counter that moves when the digest moves and only then. The copy has two writers,
  that mirror and `vkb source remove --purge`; anything else found in the folder is removed on the
  next sync, which is what makes the tool's promise to write nothing there a contract rather than a
  hope.
- **Describe.** `vkb status` prints a block per attached org chart — its mount, snapshot version and
  hash prefix, whether `teams-org` was found on this machine, and the exact command line that queries
  it — which is how an agent inside the working directory learns the chart is there
  (`describeOrgcharts`, `orgchartQueryCommand`).
- **Ask.** The Sources tab of `vkb open` has a person lookup, which runs
  `teams-org query person "<query>" --folder <copy folder> --file <basename> --json` and passes the
  JSON through unreshaped (`lookupPerson`); the page draws the documented answer as a card per person
  and anything else generically. Exit 0 is an answer — nobody matching included, as an empty list —
  and so is exit 4 (`NOT_FOUND`, or `AMBIGUOUS` with candidates); anything else is a reported
  failure. `--contact` is never passed. A lookup answers in about half a second on a synthetic
  50 000-person dataset — the tool's own figures are 0.73 s, and
  0.95 s enriched — so it runs per call ([`design/open-ui.md`](./design/open-ui.md) §11), and a
  lookup the page has typed past is cancelled, its tool process stopped with it. An agent asks the
  same tool its other questions — `chain`, `reports`, `unit`, `units`, `describe`, and `batch` for
  several at once — with the `--folder` and `--file` of the line `vkb status` prints.

The copy lives under the knowledge base and **not** under `docs_dir`, on purpose: `py/sync.py` scans
`docs_dir` into the manifest, and a dataset there would be a document to every subsystem — an
extraction gap on every sync, a card that never fills, a worklist row, a lint line. Cards, lint and
search know nothing about org charts. The `orgcharts/` folder is git-ignored by `vkb init` and
`vkb update` alike, so a dataset is never committed by a working directory that happens to be under
git. A machine without `teams-org`, or with a build of it that has no `teams-org query`, has a
feature that is off rather than a failure: the copy is kept and described regardless, and only a
lookup refuses — `MissingRenderToolError`'s posture, one tool over.

The mount rules count the kinds apart. The root-mount and overlap rules in `validateMirrorPlan` are
about what shares `docs_dir`, so they run over folders alone — a lone root-mounted folder may have an
org chart beside it — while mount uniqueness runs over both kinds, because the mount is what
`vkb source remove` addresses.

### Examples never resemble real corpus data

This tool runs against private client corpora, so every example in code comments, tests, templates
and docs uses an unmistakably synthetic placeholder — `Alex Example`, `Example Agency` (`EXA`),
`Example programme`, `Programme/Example deck.pptx` — never a realistic name, organization, project
or document title. An invented-but-plausible example is indistinguishable from leaked corpus data
to anyone reading the repository, so keep the placeholder obvious even when it makes a doc comment
less colourful.

### Languages

The tool, its code and its comments are English; only *content* vocabulary is localized. All
locale-specific values live in one place — `lib/content/language/Language.ts` (`LANGUAGE_PACKS`) —
keyed by language code, and `content_language` selects the active pack. Stopwords are language-specific (mixing
languages over-strips meaningful words). **Label recognition is not**: the labels vkb reads out of a
glossary — its header cells and the markers of an uncertain section — are unioned across *all*
packs, not just English plus the configured one, so a glossary written in the corpus's own language
while `content_language` is still the `en` placeholder still has its header row skipped and its
uncertain entries badged.

**A card's structure is always English, whatever the content language is.** Headings and metadata
labels are fixed: a card is stored as JSON whose field names are English, so Markdown rendered from
it names the structure the file actually has.
`content_language` governs the *prose* instead — what language a card is written in, how the
glossary reads, how text is tokenized — and the values vkb writes into that prose (`ja`/`nee` in a
Dutch card). It follows the corpus itself: `vkb sync` scores the sampled extractions by stopword
share and suggests the winner when it convincingly beats the configured value, but the setting is a
corpus-wide editorial decision, so vkb prints the `vkb config set` command rather than changing it.
A Dutch corpus therefore reads `## Purpose` above Dutch sentences, which is what both production
corpora already did. Extraction scaffolding (`=== Slide N ===`, email headers, …) is always
English — the document body carries its own language. Add a language by adding one entry to `LANGUAGE_PACKS`.

## Rules and invariants

- Source paths are private (`~/.vkb/<project-id>/config.json`) — the working directory must
  hold no trace of where the corpus lives, and no command prints a source path.
- Examples in code, tests, templates and docs are always obviously synthetic — `Alex
  Example`, `Example Agency` (`EXA`), `VWO` / `Vereniging Wonen en Omgeving` are the
  established placeholders. Never invent a plausible-looking name.
- The tool, code and comments are English; only corpus *content* vocabulary is localized,
  and all of it lives in `lib/content/language/Language.ts`.
- `lib/constants/` imports nothing. A constant that grows an import has stopped being one of these.
- A root-mounted source cannot have siblings, and a corpus created before `sources` existed keeps its
  one source at the root of `01 - Sources/` so its documents keep the paths their cards already cite.
- When a source cannot be reached, `vkb sync` skips it with a warning and syncs the rest; its
  documents are left exactly as the manifest has them rather than being marked deleted. A source that
  *is* reachable but has come out empty stops the sync and asks.
- **A card's structure is always English, whatever the content language is.**
- An org chart's copy lives under `<kb_dir>/orgcharts/`, never under `docs_dir`, and vkb never parses
  it: the org tool answers from it.

## Related

- [`architecture.md`](./architecture.md) — the working directory as a whole, and which module writes
  which artefact in it.
- [`sync.md`](./sync.md) — what a source becomes once `vkb sync` has mirrored it, and what
  `--accept-deletions` confirms.
- [`labels.md`](./labels.md) — `.vkb/labels.json`, the other file beside the config, and the labelling
  session `vkb init` offers.
- [`glossary-and-language.md`](./glossary-and-language.md) — what `content_language` and
  `glossary_file` actually select.
- [`dense-retrieval.md`](./dense-retrieval.md) — what setting `embedding_model` to something other
  than `none` turns on.
- [`rendering.md`](./rendering.md) — the converter chain `render_converter` pins.
- [`pictures.md`](./pictures.md) — what `picture_coverage_floor` bounds, and what it deliberately
  does not.
- [`ui.md`](./ui.md) — the Config and Sources tabs of `vkb open`.
- [`design/orgchart-tool-request.md`](./design/orgchart-tool-request.md) — what vkb asked of the org
  tool, delivered 2026-09-15, and where the delivered tool differs from the request.
- [`reference.md`](./reference.md) — the install flow, `vkb config` and `vkb source`, and the rest of
  the command reference.
