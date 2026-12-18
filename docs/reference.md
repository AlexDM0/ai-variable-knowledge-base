# vkb — install and command reference

A small, corpus-agnostic CLI (Bun + a little Python) for turning **any** folder of documents
into an AI-friendly, searchable knowledge base — with a hard disconnect between the original
source and everything the tooling touches. Runs on macOS, Linux and Windows.

The model:

```
one or more sources         working directory (self-contained, disposable)
(read-only; e.g. a     ─▶    ├── 01 - Sources/       mirror of the sources, one folder each
 SharePoint/Drive sync)     ├── 02 - Knowledgebase/ system artifacts: summary cards, one folder per
                            │                       document under _extracted/ (its text, sidecar,
                            │                       rendered pages, picture crops and descriptions,
                            │                       and the joined full.txt an agent reads), search
                            │                       index, glossary, INDEX.md
                            ├── 03 - Output/        documents written FOR the user (freeform
                            │                       structure); write-only for the workflow
                            ├── .vkb/config.json    corpus settings (git-ignored; no source path)
                            └── CLAUDE.md           workflow for the AI assistant working in here

~/.vkb/<project-id>/config.json    the source path — deliberately outside the working directory
```

Agent instructions live in `CLAUDE.md`: Claude Code is what a vkb working directory is actually
worked in, and it loads that file by itself, so there is one file and no second copy to drift. The
tool-owned part of `CLAUDE.md` sits between `<!-- vkb:managed:start -->` and
`<!-- vkb:managed:end -->` markers: `vkb update` rewrites exactly that region, so template
improvements reach existing working directories while the "Local conventions" section below it
stays whatever the corpus made of it. A working directory from before the markers is migrated on
the next `vkb update` — an `AGENTS.md` from the spell where vkb wrote the instructions there (with
`CLAUDE.md` reduced to `@AGENTS.md`) moves back into `CLAUDE.md` and is deleted, sections appended
to a generated file are carried over, and an instructions file that was written by hand is kept
alongside as `<name>.manual.md` (so `AGENTS.manual.md` for a legacy one) rather than overwritten.
Two edge cases are named rather than guessed at: a file whose
markers are *malformed* (one of the pair missing, or reversed) is moved aside with that as the
stated reason, not as "hand-written"; a file holding *two* managed regions has its first one
refreshed and the rest reported as stale copies to delete. The refresh does not depend on the
layout migration below — declining that only skips the folder work, and `vkb update` lists what it
skipped.

`vkb sync` mirrors the source into the working copy and never writes back, so processing,
summaries and any AI artifacts stay fully separated from the source of truth.

## Install & set up

From a clean checkout, install the tooling once — this also `bun link`s the global `vkb` command:

```bash
bun run setup            # setup.sh (Windows: bun run setup:windows)
```

Then set up a working directory, once per corpus:

```bash
vkb init                 # interactive: paths, tooling, working directory
```

(`bun run init` is the same command run straight from the checkout, for a machine where `vkb` is not
on the PATH yet.)

`vkb init` asks for a working directory, a **source directory** (required) and a corpus name; checks or
installs the tooling (Bun; a Python venv holding the document parsers `python-pptx`, `python-docx`,
`extract-msg` and `openpyxl` beside **PyMuPDF** and **Pillow**, which read a PDF's own picture
streams and cut every picture crop; `pdftotext`; and — optionally — `llama-server` plus the default
embedding model), runs `bun install` in the checkout — the page `vkb open` serves is built from
React, which lives in `node_modules` — and `bun link`s the
global `vkb` command, asks about **dense retrieval** — only when `llama-server` and the default model are already on the
machine; otherwise it prints one line saying how to turn it on — and then about **labelling before
processing**, scaffolds the working
directory (KB skeleton, `.vkb/config.json`, `CLAUDE.md`, `.gitignore`), links the bundled Claude
skill (`skill/`) and batch agent into the working directory's own `.claude/` without asking (see
"How the Claude skill reaches a working directory" below) and then — once
the tooling checks pass — runs the first `vkb sync` and prints a full report (`status` + everything
to process). Tooling-only setup lives in `bun run setup` (`setup.sh`, or `setup.ps1` on
Windows — `init` picks the right one for the platform).

That dense-retrieval question is asked **after** the tooling step and only when both halves are
already on the machine — `llama-server` found and the default model's GGUF in `~/.vkb/models/`, the
two things the setup script has just offered to install:
`Enable dense retrieval for this corpus (fused into every vkb search and vkb coverage)? [y/N]`. A `y`
writes `embedding_model: qwen3-embedding-0.6b` into `.vkb/config.json` before the first sync, so that
sync builds the dense store; anything else leaves the key at its `none` default. When either half is
missing nothing is asked and one line is printed instead, naming the commands that switch it on
later — an offer to enable a feature that would then need a 639 MB download is a question with no
yes in it. Nothing about the corpus waits on the answer: `embedding_model` is an ordinary config key
and `vkb config set embedding_model <id> && vkb index` is the same decision made afterwards.

The content language is *not* asked: `init` writes `en` as a placeholder and the Claude session
working in the corpus determines the real one from the documents
(`vkb config set content_language <code>`). `vkb sync` and `vkb status` help by scoring stopword
hits in the extracted text and printing that exact command when the corpus convincingly disagrees
with the configured value — a suggestion only, since which language a corpus is "in" is an
editorial call.

The `skill/` directory holds a corpus-agnostic **Claude skill** so an AI assistant knows how to
drive `vkb` (search before answering, and process new/changed docs when the user asks — syncing is
the user's own command, never the assistant's). `vkb init` and `vkb update` link it into the
working directory at `.claude/skills/vkb`, so a Claude session loads it only inside a corpus, and
edits to the bundled skill reach every corpus instantly.

Beside [`SKILL.md`](../skill/SKILL.md) it ships `process-batch.workflow.js`, the Claude Code **Workflow** script every
fan-out is built from, for batches of four or more pending documents. One run is one stage:
`describe` hands each agent a group of picture keys to describe, `verify-pictures` a group of stored
descriptions to check against their crops, and `create` gives one agent per document that document's
card to write. That is the whole fan-out — cards are search signals and nothing verifies them, and the glossary is written by the
agents themselves through `vkb glossary add`, which is safe to run concurrently, so the agent that
works a term out records it there and then. It deliberately never checkpoints: `vkb lint` and
`vkb new --done` stay with the orchestrator.

**`vkb batch prepare <describe|verify-pictures|create>` is the launcher an orchestrator
reaches for**, one command per stage, run in that order — the pictures before the cards, because a
description is spliced into the joined text a card agent reads. Each writes that shipped script out again with one data block replaced
— the stage it runs and the batch it runs on, each document carrying its half of `vkb card packet`
as parts the script composes back and the batch carrying the corpus-wide half once — under
`.vkb/batches/<batch id>/`, and writes a `<stage>.workflow.js` **driver** beside them that runs every
one of those scripts and merges what they return. That driver's path is the one the orchestrator
hands the workflow runner; a single generated script is still a `scriptPath` of its own, which is how
one group is redone after a fix.
There is therefore exactly one copy of the prompts in the tool and a generated script cannot have
drifted from it, while the orchestrator hands the runner a path instead of ~30 KB of JSON and no
agent spends a turn fetching text vkb had on disk before it existed. The shipped script stays
runnable on its own, with the batch passed to it through `args`, and that is the **fallback**: the
route for a batch nobody prepared, not the one to reach for first.

**That fallback is run from a copy inside the working directory, at `.vkb/process-batch.workflow.js`,
and not from the linked skill** — the same constraint puts the prepared scripts under `.vkb/batches/`
rather than beside the skill. Claude Code's workflow runner executes a script only from a path it
already has access to — the working directory, or one the user has added — and the skill link
`.claude/skills/vkb` resolves to the vkb checkout, outside every corpus by construction. Naming the shipped path therefore failed on
every corpus and every run, and it failed at exactly the point where the manual is telling the agent
*not* to improvise a fan-out. So `vkb update` installs the copy (step 4d) and **`vkb new` reinstalls
it whenever it prints a worklist**, publishing its absolute path as `batchWorkflowScriptPath` in
`vkb new --json`. `vkb new` rather than `vkb update` alone is what makes staleness impossible in
practice: it is the one command that always runs immediately before a fan-out, and unlike a
reference template this file is *executed* and spells this version's CLI flags, so a copy left
behind by an older vkb would fan out a full fleet of agents against a CLI that has moved and fail
all of them at once. The copy is git-ignored — it is a reproducible artifact of the tool, not
corpus content.

[`SKILL.md`](../skill/SKILL.md) itself stays lean by design — it holds the ground rules, the command table and the
workflows, and defers the mode-specific manuals to companion files loaded only when that mode is
the work at hand: [`card-guide.md`](../skill/card-guide.md) (what belongs in each card field) and [`batch-processing.md`](../skill/batch-processing.md) (the
fan-out's measured rules, the `vkb batch prepare` sequence, the fallback's `args` schema and the
result states).

### Windows

Everything works the same; only the setup script and a few OS details differ (all of them live in
`lib/platform/Platform.ts`):

```powershell
powershell -ExecutionPolicy Bypass -File .\setup.ps1    # or: bun run setup:windows
vkb init
```

- **Python venv** — `.venv\Scripts\python.exe` instead of `.venv/bin/python`.
- **pdftotext** — poppler is not bundled with Windows. `setup.ps1` offers Scoop (`scoop install
  poppler`) or Chocolatey (`choco install poppler`), and otherwise points at the
  [poppler-windows releases](https://github.com/oschwartz10612/poppler-windows/releases); add its
  `Library\bin` to PATH. Without it every PDF is skipped.
- **The linked skill** — `.claude\skills\vkb` is a directory *junction* rather than a symlink, since
  a Windows symlink needs Developer Mode or an elevated shell. If even that fails, the skill is
  copied and `vkb update` says so (a copy does not track later edits); the batch agent definition,
  a single file that no junction can link, is copied whenever a symlink is refused.
- **Paths** — corpus-relative paths are stored `/`-separated everywhere (manifest, changelog,
  cards, search index), so a knowledge base built on one OS reads correctly on another.
- **Long paths** — a deep source folder can exceed the legacy 260-character limit. If extraction
  reports missing files, enable Win32 long paths (`LongPathsEnabled`) or shorten the working
  directory's path.

### Install flow

Two entry points converge on the same tooling check; `init` continues into working-directory
scaffolding, `setup` stops after the tooling.

![The install and first-sync flow: init and setup converge on the setup script's steps, then init asks about dense retrieval and labelling before the first sync](./images/install-flow.png)

**Labelling before processing** is the last question, and unlike the dense-retrieval one it is asked on every run — there is
nothing to install and nothing about the machine that could make it moot, since `vkb open`'s Labels
tab walks the working copy from the filesystem rather than from the manifest and so works before a single
document has been extracted. Answer `y` and the first pass becomes three steps instead of one: the
copy (`vkb sync --mirror-only`, which populates the working copy and returns before the manifest
reconcile), `vkb open` with its Labels tab, and then the full `vkb sync`. The labelling session ends
when you press Stop server in the page's Operations panel — Ctrl-C in the terminal ends it too — and
init continues into the sync; any other failure of that command stops init instead.

Why the order matters: a document marked ignored *after* the first sync has already been mirrored,
extracted, pre-rendered, carded and embedded, and the label sweep then deletes every one of those
artifacts — so a corpus whose drafts folder is half its size pays for the whole of it, waits for it,
and throws it away. Between the copy and the extraction is the one moment at which excluding a
folder costs nothing. Answering `n` (the default) leaves the flow exactly as it was; labelling stays
available at any later date in `vkb open`'s Labels tab, and the dense-retrieval answer is written into the
config before the full sync either way, so the first embedding pass also runs over the labelled set.

### How the Claude skill reaches a working directory

The repo's `skill/` is the **single source of truth**; each working directory's
`.claude/skills/vkb` is a link to it — never the other way round. Running `vkb init` in a
directory is what loads the system there, and `vkb init` and `vkb update` reconcile the link on
every run, together with the batch agent definition at `.claude/agents/vkb-document.md`:

![How the skill link is reconciled: an existing link to this repo is left alone, anything else is replaced by a symlink or junction, and the global install an earlier vkb made is removed](./images/skill-link-reconcile.png)

- **Per working directory, never global** — a skill in `~/.claude/` loads into every Claude
  session on the machine, and inside a corpus it loaded twice. So both commands also **remove** the
  global install an earlier vkb made: any link at `~/.claude/skills/vkb`, a copy there whose
  `SKILL.md` names the vkb skill, and a `~/.claude/agents/vkb-document.md` that carries vkb's marker
  or links into a vkb checkout. Anything else under those names is yours and is left alone. The
  setup scripts no longer touch `~/.claude/` at all.
- **Link, not copy** — every corpus sees the repo's `skill/` live: editing the skill in the repo
  updates it everywhere instantly, with no refresh run needed. The flip side is that the repo
  checkout must stay where it is — moving or deleting it breaks the links until `vkb update`, run
  from the new location in each working directory, re-creates them.
- **Machine-local** — both paths are added to the working directory's `.gitignore`, because the
  links point into this machine's checkout.
- **Your own agent stays** — a real `.claude/agents/vkb-document.md` that vkb did not write is left
  untouched and reported; move it and re-run `vkb update` to install vkb's.
- **Idempotent** — when the link already points at this repo's `skill/`, both commands leave it
  alone and report nothing.

## Daily workflow

```bash
cd <working-directory>
vkb sync                 # mirror source → copy, extract new/changed docs, rebuild the index
# then open an AI/Claude session in this directory and process what's new
```

### Two rules that keep the knowledge base trustworthy

**1. Cards are search signals; no agent reads one.** A summary card's words decide which documents
`vkb search` finds, and `vkb open` shows cards to people — but an agent meets a card only
through `vkb search`, where it ranks its document and shows nothing of its own: a hit that matched a
card reads `(matched on its summary)`, with no snippet and no card path. Card prose can mislead and
nothing verifies it, so overviews, briefings and answers take every fact, figure and quotation fresh
from `_extracted/` — and, where a claim depends on layout, from the rendered page — and name
documents as their sources, never cards. The same bars reading `03 - Output/`: it is write-only for
the workflow, so a new deliverable is never built from an existing one (synthesis-from-synthesis) —
even when that means re-extracting ground an earlier output already covered.

**2. Every deliverable is adversarially reviewed.** An unverified overview is a draft. A separate
pass must try to *refute* each claim, because extraction is lossy in ways that are invisible in its
output: text boxes come out in arbitrary order rather than visual order, and charts, colour codes,
icons and marked scales often produce no text at all. Claims of the form *"value X belongs to item
Y"* are therefore checked against the rendered page, never the text layer.

Both rules are spelled out, with the observed failure modes, in [`skill/SKILL.md`](../skill/SKILL.md) and in the
working-directory template `templates/CLAUDE.md.tmpl`.

**What backs rule 1 up.** `vkb init` writes, and `vkb update` merges into an older working
directory, permission deny rules in the corpus's `.claude/settings.json` — the project settings
Claude Code loads — for every file holding card prose: `Read(/<kb_dir>/<summaries_dir>/**)`,
`Read(/<kb_dir>/INDEX.md)` (each card's status and first `purpose` sentence) and
`Read(/<kb_dir>/index/**)` (the search index, whose `bm25.json` keeps a snippet of every chunk, card
chunks included), each with an `Edit(…)` rule beside it.
They are added once, never duplicated, never overwrite anything already in the file, and a file vkb
cannot parse is left byte-identical and reported; so is a knowledge base configured outside the
working directory, which no rule anchored there could match. Claude's file tools and the file
commands it recognises in Bash (`cat`, `head`, `tail`, `sed`) then refuse all three. What they do **not**
stop is stated because a guard that overclaims is worse than none: a `grep -r` that names no file, a
script or any other subprocess still reads a card — which is also what keeps `vkb card packet` and
`vkb card fill` working — and a session started in a subdirectory of the working directory does not
load the file. The instruction in `CLAUDE.md` is the rule; the settings are its backstop.

## Documentation

This page is the install guide and the command reference; the root `README.md` is the overview. The *why* and the *how* behind each
subsystem live under `docs/`, one page per topic, each with a diagram of the mechanism it describes;
[`docs/README.md`](./README.md) is the index and the suggested reading order.

| Page | What it covers |
| --- | --- |
| [Architecture](./architecture.md) | The shape of a corpus session, the working directory, the layer stack, who writes which artefact |
| [Sync](./sync.md) | The mirror, SHA-256 fingerprinting, the manifest and changelog, renames and deletions, every step of `vkb sync` |
| [Extraction](./extraction.md) | Formats, the `.txt` marker contract, the per-document extraction folder, the `meta.json` sidecar field by field, layout-risk ranking, the extractor's version history |
| [Rendering](./rendering.md) | Pre-rendering at sync, the converter chain, the page images a reader opens |
| [Pictures and the joined text](./pictures.md) | Picture identity, the crop a describer looks at, the description store, `full.txt` and what the two views are for |
| [Cards](./cards.md) | The card file, its authored fields, why a card is a search signal that no agent reads and nothing verifies, and the fields schemas v2 and v3 retired |
| [The agent workflow](./agent-workflow.md) | What Claude does in a corpus: the worklist, the packet, writing a card, the picture passes, the batch fan-out, answering and deliverables in both languages |
| [Search](./search.md) | The index, one population, stopwords, BM25, query expansion, rank fusion, language phrasings, source reliability on the rank, the index format history, and the one ranking the page asks for |
| [Dense retrieval](./dense-retrieval.md) | The digest-keyed store, the fusion every search does by default and how it degrades, `--lexical`, the model `vkb open` holds, `vkb embed`, `vkb coverage`, and the measurement that promoted it |
| [The local UI](./ui.md) | `vkb open`: one loopback server and its security posture, the operation registry, the routes, the tabs, the theme, and why agents start `vkb embed serve` instead |
| [Labels](./labels.md) | The Labels tab of `vkb open`, how a label is resolved, what ignoring a document removes, and the reliability rating the same screen writes |
| [Glossary and language](./glossary-and-language.md) | The one authored write, its lock, acronyms, per-document language, the stopword and field-label rules |
| [Copilot](./copilot.md) | Cooperating with Microsoft 365 Copilot: packs, what leaves the working directory, the return path |
| [Configuration](./configuration.md) | `.vkb/config.json` key by key, the private source paths, more than one source, org charts, languages |
| [Decisions](./decisions.md) | The dated log of designs that were rejected or withdrawn, with the measurement that decided each |
| [Backlog](./backlog.md) | Work that is agreed and not yet done, with its reasoning |
| [Design documents](./design/) | The Copilot bridge, Confluence support and dense retrieval designs of record |

## Commands

```
vkb init                 interactive setup (paths, tooling, working directory; offers a
                         labelling session between the copy and the first extraction). It writes
                         the card-access deny rules into the working directory's
                         `.claude/settings.json` (see "What backs rule 1 up" above)
vkb update               bring an existing working directory up to the latest layout, and refresh
                         the managed region of CLAUDE.md (a pre-Output layout is offered a
                         prompted folder migration first; declining it skips only the folder work
                         and says so — the CLAUDE.md refresh runs either way).
                         Its step 4e merges the card-access deny rules into the corpus's
                         `.claude/settings.json` (see "What backs rule 1 up" above) — added once,
                         never duplicated, and a settings file it cannot parse is left untouched
                         and reported. Its step 4f removes the `.vkb/batches/` directories an
                         earlier vkb prepared, by name: their drivers spell a CLI that has moved.
                         Its step 8 is IRREVERSIBLE and unprompted: it removes every trace of the
                         retired knowledge graph — the three `graph_*` config keys, the derived
                         `index/graph.json`, the whole `<kb_dir>/graph/` directory INCLUDING the
                         append-only identity ledger, and the seven entity/relation fields on
                         every card. The ledger's adjudicated verdicts and the cards' entity prose
                         are work nothing can regenerate, and corpora are not under version
                         control, so back the working directory up first if either is worth
                         keeping. Its step 9 deletes dashboard.html and glossary.html from the
                         root and the knowledge base: the pages `vkb open` replaced. Its step 10
                         moves an older corpus onto the per-document extraction folder:
                         `_extracted/<relpath>/` gains `text.txt`, `meta.json`, one
                         `previous.v<N>.txt` and the `pages/` that used to sit under
                         `<kb_dir>/_rendered/`, which is then removed. A file under `_extracted/`
                         that no manifest entry maps — an authored image reading among them — is
                         listed and left exactly where it is. Its step 10b writes every
                         document's joined `full.txt` into that folder and prunes the `pictures/`
                         entries no sidecar still names. Every step reports each thing it
                         moved or destroyed, verdict count included, rather than working quietly
vkb sync [--dry-run]     mirror source → working copy; extract; rebuild index
     [--no-copy]         (--no-copy scans the existing copy without re-mirroring; --dry-run names
     [--accept-          the files the mirror would copy/remove, still unclassified;
      deletions]         --accept-deletions confirms the deletions when a whole mount came out
     [--mirror-only]     empty, which sync otherwise refuses to record; --mirror-only mirrors and
                         returns, leaving the manifest, the changelog, the extractions, the cards
                         and every derived artifact untouched — the first step of the flow
                         `vkb init` sets up, so a document you are about to mark ignored in
                         `vkb open`'s Labels tab is never extracted, pre-rendered, carded or
                         embedded. It composes with --dry-run and is refused with --no-copy)
vkb new [--done]         seven groups: changes since the last review checkpoint (per-doc status —
     [--force]           extraction ✔/✘, card ✔/✘/stub/stale — the card's path and a diff summary
     [--json] [--all]    per change), then, corpus-wide and regardless of the checkpoint, the
                         images awaiting a read decision, the images needing a read, the pictures
                         awaiting a description (a key whose description a check found unsound
                         among them), the descriptions awaiting a check, every
                         document in scope with no card at all, and every
                         active document whose card still needs prose (stub, adopted or behind
                         its source); --done refuses while any card in the corpus is a stub or
                         adopted, while a pending document's card trails its version, while a
                         pending document has no card or no extraction, while a picture awaits a
                         description or a description a check, or while index/pictures.json
                         cannot be read; --force overrides. The graph check's errors no longer
                         block it — the graph is gone — so a CI script keyed on its exit code
                         sees fewer failures than before, which reads as an improvement rather
                         than as removed coverage.
                         --json emits the same worklist as machine-readable JSON and nothing else
                         (see "The worklist as JSON" below), and --json --all adds every document
                         in the corpus in the same row shape; --done has no JSON form
vkb batch prepare        generate the fan-out's workflow scripts for one stage, with EVERY item's
     <describe|          packet already written into its agent's opening prompt.
      verify-pictures|
      create>
     [--group-size N]    A Workflow script has no filesystem access, so text reaches an agent's
     [--only "<path>"]   first message either through `args` — which the orchestrator pays for as
     [--json]            output tokens and gets echoed back — or baked into the script file the
                         runner reads from disk and the orchestrator never loads. This is the
                         second route: the fetch turn every agent used to spend disappears, and
                         the ~30 KB one tool result carries inline can no longer spill a packet to
                         a file. Writes `.vkb/batches/<batch id>/<stage>-N.workflow.js` — one per
                         group, since a group closes on the script byte budget as well as on the
                         group size — plus a `<stage>.workflow.js` DRIVER that runs every one of
                         them and merges what they return, and a manifest.json naming both. Hand
                         the workflow runner the driver's path, with no args; one generated script
                         is still a scriptPath of its own, which is how one group is redone after a
                         fix. create is the one CARD stage: it covers the cards that
                         still need prose (`vkb new`'s own second section, plus a document that
                         changed in this window whose card has not been re-read). Cards are search
                         signals and nothing verifies them, so `vkb batch prepare verify` and
                         `vkb card verify` exit 1 saying so. describe covers every picture KEY
                         nobody has described that the coverage floor and the furniture rules offer
                         a reader, plus every key whose description a check found unsound, its
                         packet carrying the rejected reading; verify-pictures every stored
                         description carrying no verdict
                         — two commands rather than one because the checking prompt is built around
                         the description AS `picture fill` STORED IT, which does not exist until
                         the describing run has ended, and packed twenty keys to an agent. A key is
                         handed to exactly ONE agent: two readings of one crop is a finding for a
                         person. verify-pictures also prints that its driver sends you back to
                         describe when a verdict comes back unsound.
                         --group-size is items per script (default 20 documents, 320 pictures —
                         sixteen agents of twenty keys, the runtime's own concurrency ceiling);
                         --only is repeatable, names a relpath on the card stage and a key or label
                         on a picture one, and refuses an item this stage has no pending work for
                         rather than silently skipping it. A packet over 200 000 bytes is NEVER truncated:
                         that one document keeps the fetch-based prompt and is named on stdout and
                         in the manifest — and so does a document whose card already holds authored
                         prose (stale, adopted, or a scaffold somebody half filled), because card
                         prose is never written under .vkb/batches/, which every agent of the batch
                         can read; the manifest's fallbackReason says which. create skips a document
                         with no extraction, and vkb new still lists it with the reason. The batch id is a hash over the documents and their
                         packets and never over the clock, so re-preparing an unchanged batch
                         lands at the same directory and replays from the workflow cache
vkb search ["<terms>"]   BM25 over summary cards (2.5×) and full extracted texts (1×); chunked per
     [--en "<terms>"]    slide/page → hits carry anchors. ONE RANKED LIST OF DOCUMENTS: there is a
     [--nl "<terms>"]    single population and a single set of statistics, so every score in the
     [--also "<terms>"]  answer means the same thing at every position. --top is how many documents
     [--top N]           come back (default 12) and --category filters by top-level folder. At most
     [--category X]      3 chunks per document, so one deck cannot fill the result, and the heading
     [--lexical]         says "showing N of M" — the limit is the one thing a reader cannot
     [--embedding-only]  otherwise see. --json emits `documents` with its match count (no `hits`
     [--json]            array, and no `entities`).
                         A CARD RANKS AND IS NEVER SHOWN: a hit that matched a document's card
                         names the document "(matched on its summary)" with no snippet, and no hit
                         carries a card path — `vkb new` and `vkb doc` print that. Under --json
                         such a hit does carry `matchedKeyPointAnchors`: the anchors ("slide 12",
                         "page 4") cited by the key points your words occur in AND HELD BY THIS
                         DOCUMENT — a citation the document cannot support is neither named here nor
                         taken out of the index, it is a `vkb lint` finding. They are the document's
                         own unit names and not a word of the card, so an agent knows where to open
                         it — take one to `vkb context --anchor`. It is present and
                         empty on every other hit, and the human output prints it nowhere. Beside
                         the document a hit shows its card's status when it is informative —
                         `[draft]`, `[archived]`, `[duplicate]` — and `confidential`; neither moves
                         the ranking, and --json carries `status` and `confidential` on every hit
                         always.
                         --en and --nl each ask the question in ONE LANGUAGE — repeatable, and the
                         bare terms become optional once either is given. Each phrasing is one
                         more ranking, fused by rank, and each language's own best 3 documents are
                         kept in the answer however the others rank them: without that, a document
                         both phrasings reach always outranks the best one only one language
                         reaches, and the cut removes exactly the documents a monolingual query
                         would have missed. `matched:` tags each phrasing (`matched:
                         klanttevredenheid [nl], customer satisfaction [en]`); --json carries
                         `languagesPerQuery` and each hit's `matchedLanguages` always, empty
                         without the flags, and unflagged output is unchanged.
                         Index format 23 — the index is cut from the JOINED text, so a reviewer's
                         comment, a chart's plotted values and what somebody wrote about a picture
                         are searchable where they used to be invisible, and every chunk carries
                         its document's card status and confidentiality; 23 also keeps the anchors
                         a card's key points cite out of the card chunk's own text, where `slide`
                         and a bare page number were tokens at the corpus's highest weight. An
                         index written by an older vkb is rebuilt rather than answered out of —
                         v22 has those anchors in it, the two v21s each lack
                         the other's half (one is cut from the mechanical text alone and spells
                         `image` as a card entry id rather than a picture label; the other states
                         no status or confidentiality), v20 lacks both, v19, v18 and v17 lack the
                         reliability rating, the chunk digest and the image marker in turn, v15
                         held one chunk per
                         compiled graph entity, and BOTH v16s are stale for a different reason
                         each, one having added a chunk ordinal and the other having dropped the
                         entity collection. A mixed-language corpus is tokenized with the
                         stopwords of every language it holds. Every hit carries its language, and
                         the human output prints it once the documents in the results span more
                         than one.
                         --also asks the same question in another phrasing, and is repeatable. The
                         rankings are fused by RANK, never by score, so a fused hit prints `#N` and
                         a `matched:` line where a single query prints `score`; one query on its own
                         is the same hits in the same order with the same scores as before.
                         DENSE retrieval is fused in BY DEFAULT, since 2026-09-17, as ONE MORE
                         RANKED LIST into that same fusion, so a slide saying the thing in other
                         words is reachable by a query that shares no token with it. Each phrasing
                         then contributes two lists at the same depth — its BM25 ranking,
                         expansion and all, and the dense ranking of the phrasing as written — and
                         every hit states `rankers: bm25, dense`; one marked `dense` alone was
                         found by meaning and by nothing that was typed, which the heading counts
                         as "(N found only by meaning)". A fused answer is fused however many
                         phrasings there were, so it carries a `rank` and no score at all. It
                         needs an `embedding_model` and a current dense store; without one the
                         search answers lexically and exits 0 — silently when the corpus never set
                         an `embedding_model`, which is nobody's state to clear, and with one
                         stderr line naming the state and the command that clears it in every
                         other. --json carries `fallback` either way, `disabled` included.
                         --lexical is the way out: BM25 alone, the ranking the un-flagged command
                         printed before 2026-09-17. --hybrid is still accepted and moves no hit —
                         the one thing it still does is make the opted-out state print its notice.
                         After a card-writing session run `vkb index` before searching: the index
                         rebuilds itself when it finds a newer card, the dense store never does,
                         and a store behind its index is one of those states
                         --embedding-only ranks by DENSE retrieval ALONE — the same run with the
                         BM25 lists left out, BM25 not consulted at all — for reading what the
                         model finds by itself against what BM25 finds. `ranking` is `dense`,
                         every hit's `matchedRankers` is `dense`, and the legend says so — no
                         `rankers:` line, since there is one ranker to name. In every
                         state where the default would fall back it refuses instead: stderr names
                         the state and the remedy, nothing reaches stdout, exit 1. It contradicts
                         --lexical and --hybrid, and either pair is refused.
                         A reliability rating set in `vkb open` REORDERS the list and changes no
                         score: each hit's contribution to the ranking is multiplied by its
                         document's rating, so a rating displaces a document by the same number of
                         positions on every query and on every ranker, and nothing is ever removed
                         — a 0-star document is still in the list, lower down, and --top reaches
                         it. On a corpus that has rated something, every hit carries a
                         `reliability: ★★★½☆ (0.7)` line and a single-query hit prints `#N` beside
                         its score, because the position is now the ranking and the score is only
                         the match strength. A corpus that has rated nothing prints exactly what it
                         always printed. --json carries `reliability` on every hit ALWAYS, rated
                         corpus or not: an unrated document reports 1
                         A query word the index holds no document for is retried with an
                         inflectional suffix stripped or split into two indexed words, and a
                         glossary abbreviation expands to its meaning and back — every addition
                         weighs less than the word the reader typed, and each is printed under
                         `expanded "<query>":` before the results. The glossary half is compiled by `vkb sync`
                         and `vkb index`; a search never writes it, and says so on stderr when the
                         corpus has a glossary whose table is missing or stale.
                         Ranked and tokenized — for an exact string, a short token like R&D or a
                         regex, use `vkb context`
vkb context "<regex>"    every occurrence of a string or regex in the extracted texts, with a
    [--path "<relpath>"] whitespace-collapsed window of context and the citable anchor ("slide 12",
     [--category X]      "page 4", "sheet Orders") instead of a line number. Neither ranks nor
     [--window N]        tokenizes, so exact phrases and one- or two-character abbreviations reach
     [--max-hits N]      every occurrence they have. Defaults: ±120 characters, 25 hits corpus-wide,
     [--per-file N]      3 per document, case-sensitive. It sweeps the JOINED text, so a picture is
     [--extracted-only]  findable by the words somebody wrote about it; --extracted-only sweeps the
     [-i] [--json]       mechanical extraction alone, which is what a pass verifying a claim wants
                         (see "Two ways to search" below). --path narrows the sweep to one
                         document or one subtree, as a corpus-relative path bounded at a path
                         segment, and --category to one top-level folder; a scope matching no
                         document exits non-zero rather than reporting no occurrences. A deleted
                         document whose folder sync still holds, until the review checkpoint, is in
                         no sweep; --anchor still reaches it by name
vkb context              one anchor's text out of one document, instead of a corpus sweep — so
     --anchor "slide 12" verifying a single claim costs a slice rather than a read of the whole
     "<relpath>"         extraction. It slices the JOINED text at that unit's own offsets, so it is
     [--extracted-only]  exactly the span the citation stands for: the slide's own text plus the
     [--json]            blocks spliced under it (a comment, a chart's plotted values, whatever
                         anybody wrote about a picture) and never a neighbouring slide. The join's
                         header line and its document-level blocks — the outline, the headers and
                         footers, written once at the top — stand above every unit and are in no
                         slice. --extracted-only asks for the mechanical text alone here exactly as
                         it does for the sweep
vkb coverage [<file>]    read an OUTLINE or a finished DRAFT as a set of queries and print, per
     [--en <file>]       section, the corpus passages nearest to it. Before writing it is a reading
     [--nl <file>]       list: per heading, the passages to open. After writing it is the omission
     [--per-section N]   check: per section, the nearest passages the draft does NOT cite. Sections
     [--depth N]         are blank-line paragraphs under the nearest Markdown heading, fenced code
     [--category X]      dropped, a paragraph under 200 characters merged into the next; each is
     [--not-near]        searched with its 15 highest tf-idf terms and, unless --lexical, embedded
     [--max-sections N]  whole as one more ranked list — fusion is the default here as in search.
     [--lexical]         --en and --nl each give ONE VERSION of the draft in that language — the
     [--json]            deliverable and its translation — read as one draft, at least one version
                         given. The versions must share a HEADING SKELETON: text before the first
                         heading in all or none, and the same heading levels in the same order
                         (heading words are never compared); a mismatch is refused naming the first
                         difference. Inside a heading, equal section counts pair by position
                         (`pairing: "section"`) and unequal ones join each version's text under it
                         (`pairing: "heading"`). Each paired section is searched once with every
                         version's phrasing, tagged with its language, and — where two or more
                         versions have text there — once per language on its own; each language's
                         best 3 documents are kept among the candidates, so a section can report
                         more than --per-section. A citation in either version counts, and
                         --not-near lists only what no language's pool came near. Refused: a
                         language flag given twice, two versions in one language, two versions
                         that are one file. A bare <file> is a version with no language, and one
                         version alone prints exactly what it always did. --json adds `versions`
                         ({language, file, sectionCount}), per section `pairing` and `versions`
                         ({language, heading, excerpt, characters, startLine}), and per candidate
                         `matchedLanguages`, besides `status` and `confidential`, which every
                         candidate carries. Candidates are deduplicated BY DOCUMENT —
                         the question is which document was missed — and each row is `cited` or
                         `UNCITED`: a draft naming a document by its corpus path or by its
                         basename counts as citing it, one naming it by title alone does not. A
                         basename cites only when it is six characters or more, holds a letter,
                         is no other document's too and is not written straight after a / or \ —
                         so a false "cited" is rare rather than impossible: a basename that is
                         also a word the draft uses (a corpus's only Jaarplan.docx, and "het
                         jaarplan") still counts. Its ranking is the
                         one ranking in vkb that is RELIABILITY-BLIND, and the rows state the
                         rating instead: a check for what a draft missed must not quietly demote a
                         document somebody rated low out of the pool, so on a corpus that rates
                         anything each row carries its stars and the reader decides. --not-near also
                         lists the in-scope documents NO section came near, and REQUIRES
                         --category: unscoped it names most of a 250-document corpus on any draft.
                         THE FILE IS A QUERY, NEVER A SOURCE — every candidate is materialised out
                         of the BM25 index, which has never held anything under <output_dir>, so a
                         draft can neither cite itself nor find the deliverable written beside it.
                         A draft over --max-sections (120) sections or 200 000 characters is
                         refused with a message to split it. Every row is a candidate and not a
                         finding: whether an uncited passage belongs in the draft is a reading,
                         and vkb authors no readings
vkb card new "<relpath>" scaffold a summary card (`<name>.json`): deterministic fields prefilled —
                         the title from the FILENAME STEM, never the document's core properties,
                         which a template hands down exactly as it hands down `created` — prose left
                         to the reader, the source version recorded
vkb card fill            write the fields a reader authored — the patch is a JSON object on stdin
     "<card path>"       holding only those fields (title, language, date, status, confidential,
     [--restamp]         purpose, keyPoints, quality). date and status may be sent as bare strings
                         ("2026-05", "current") and are stored in the object shape — but one the card
                         ALREADY SAYS writes nothing: for date the stored text stands whenever the
                         string sent occurs in it ON TOKEN BOUNDARIES, because date.text is routinely
                         a value with the reason for it beside it and a re-read re-sends the value
                         alone. "" withdraws a date; a date spelled another way does replace, nothing
                         having parsed a date since schema v3; and the object form {"text": …}
                         replaces unconditionally, narrowing included — which is what the printed
                         line tells you to send. It is merged and validated before
                         anything reaches disk, and the manifest-derived fields (sources,
                         sourceVersion, the confidential markers) are ignored if sent; so is a
                         field older cards had and this build retired (people, decisions, changelog,
                         the Markdown-era sections, verified, the images map a picture's own
                         description replaced, and schema v3's scaffold marker and type — the kind
                         of document is worked out from the path wherever it is shown), with a line
                         saying people and decisions belong in keyPoints. --restamp is the only way a
                         card's version moves forward: it records the version the document is at
                         *now*, which is a claim only a re-read makes honest — so it refuses,
                         writing nothing, while a source of a format vkb extracts has no
                         extraction, and it warns on stderr when the fill changed neither purpose
                         nor keyPoints. The one way an agent
                         writes a card: the file tools are denied the card folder
vkb card packet          everything needed to write or revise one card, in one read; --part N
     "<card path>"       continues it. Each part is its OWN Bash tool call — several such calls in
     [--part N]          one message, NEVER joined into one command with && or ;: a tool result
                         carries about 30 KB and every part is cut to fit under that on its own, so
                         a joined pair is spilled to a file the reader then spends turns paging back
vkb card verify          exits 1: cards are search signals, read by no agent except through
     "<card path>"       `vkb search`, and nothing verifies them. A deliverable is what gets the
                         adversarial pass, against the extraction and the rendered page
vkb card move            adopt an existing card for a document that moved AND was edited; the card
     "<old>" "<new>"     is recorded as adopted, not current (a clean rename is migrated by sync,
                         which follows it with the card, the rendered pages and the document's label).
                         Run it before `vkb new --done`: sync holds the card and extraction of every
                         deletion in the review window until the checkpoint, and removes them after
                         it — except where the "deleted" document's bytes are still in the working
                         copy under a name no written card reads, which sync keeps and reports with
                         the pair, no checkpoint releasing it, because a file that never left is not
                         a deletion to carry out
vkb picture fill         store what an agent wrote about ONE PICTURE — {kind, description, text,
     "<key>"             describedFrom} on stdin. The key is the 64-character sha256 a sidecar's
     [--replace]         pictureRecords state, so the subject is a PICTURE and not a document: one
     [--json]            diagram pasted into three decks is described once and the description is
                         written into all three of their folders. A description says what the
                         picture shows and never what it is doing in the document, because the same
                         words are spliced at every placement the corpus holds. A stored
                         verification is DROPPED when the description or the legible text changes
                         and kept on an identical re-fill, so new words for a key found unsound go
                         to the next check. The exact words a check judged NOT sound are refused at
                         exit 1 — write a fresh description; a person who disagrees with the
                         checker records their own verdict with `vkb picture verify "<key>"`. It
                         refuses at EXIT 2 when the stored copies already disagree — two describers
                         were handed one picture, which is a finding for a person — and --replace
                         settles it; exit 1 is also an unusable patch or a key no document places,
                         and a missing or out-of-date index/pictures.json is named, with
                         `vkb index` to run, rather than reported as a key no document places
vkb picture verify       record the second opinion on a description — {"sound": …, "unresolved":
     "<key>" [--json]    […]} on stdin, checked against the CROP and never against the document's
                         text, because a description that agrees with the slide and disagrees with
                         the chart is the case the pass exists to catch. The only writer of that
                         record, and never the describer's to write. Absent means unknown, never
                         unsound; an unsound verdict puts the key back among the pictures awaiting
                         a description, with its unresolved notes in the packet as what did not
                         hold. A person who disagrees with a checker records their own verdict
                         here. Like fill and packet, it names `vkb index` over a missing or
                         out-of-date picture index
vkb picture packet       everything needed to describe one or more pictures, in one read: the
     "<key>" ["<key>" …] crop's path, the record's kind and coverage, and per document that places
     [--json]            it the unit it sits on with that unit's own text. The unit text is for
                         legibility only — the description must not depend on it. A key whose
                         description a check found unsound also carries that REJECTED reading and
                         what did not hold, as evidence of a mistake rather than a draft. Writes
                         nothing; a key no document places is reported and exits non-zero, and a
                         missing or out-of-date picture index is named with `vkb index` to run
vkb acronym "<abbr>"     glossary lookup, with corpus-occurrence fallback. Takes as many terms
     ["<abbr>" …]        as you have — one call parses the glossary and loads the search index
     [--json]            once, and answers each term under its own heading (a single term prints
                         the plain form). --json gives { schemaVersion, glossaryFile,
                         glossaryEntryCount, results }, one result per term: { term, outcome,
                         glossaryMatches, nearMatches, corpusSearch, documents }. outcome is
                         glossary | corpus | unknown | not-checked — unknown means the corpus was
                         searched and holds none, not-checked that the fallback never ran at all
                         (corpusSearch says which: term-too-short, or no-index, which is every term
                         in the call at once), so only unknown is a finding. An unknown term
                         exits 0 — a lookup that finds nothing still ran
vkb glossary scan        abbreviation candidates the glossary does not list yet (reports only —
     [<relpath>]           it never writes to the glossary); --pending scopes it to the documents
     [--pending] [--json]  vkb new lists, no argument scans the whole corpus
vkb glossary add         record one term: additive, locked (safe from parallel agents), atomic and
     "<term>"            never overwriting. A term already recorded with this meaning is left
     "<meaning>"         alone (unchanged). One recorded with a different meaning is NOT written
     [--context "<t>"]   (undecided-sense, exit 2, the existing meanings listed): matching is exact
     [--uncertain]       after normalisation, so only the caller can tell a paraphrase — dropped,
     [--new-sense]       reusing the glossary's wording — from a genuinely different sense, which
     [--section "<h>"]   it re-runs with --new-sense to append one more row to the main table
     [--json]            (another-meaning-added). --new-sense is refused with --uncertain.
                         --uncertain files a term the corpus never spells out instead of forcing a
                         guess; --section overrides where the row lands. Exit 0 written or already
                         there, 1 nothing written, 2 undecided-sense
vkb doc "<relpath>"      manifest metadata + changelog history for one document, and the PATH of its
     [--card]            card — never what the card says, because a card ranks documents in
     [--json]            `vkb search` and is read by no agent. On a corpus that rates anything it
                         also prints the document's RELIABILITY with the route that decided it —
                         `★★★★☆ (0.8), inherited from "Vendor decks"`, or "by the opt-out default
                         (unrated)" — because for somebody deciding whether to rate a document the
                         route is the useful half. --json is those facts as data (schemaVersion 2).
                         --card renders the card for a person, --card --json prints it as stored,
                         in the current card schema's shape (schemaVersion 4: the envelope that
                         said 1 over a v1 card and 3 over a v2 one, now carrying a v3 one); agents
                         never use either.
                         The card's own
                         QUALITY ESTIMATE, if whoever read it wrote one, is a section of that
                         rendering: an agent's opinion of the document as evidence, which moves
                         nothing and is stored for a later decision about what it is for
vkb extract              re-run the extraction machinery — extraction, sidecar, per-document
     "<relpath>"         language detection, layout-risk flags and pre-rendering — outside sync's
     | --all             "the source changed" trigger, for one document or the whole corpus.
     [--no-render]       **Version-neutral by construction**: the source bytes are unchanged, so no
                         manifest version moves, no changelog entry is written and no card is
                         touched or reported stale. Run `--all` once after upgrading vkb; `vkb
                         status` says how many extractions predate the current extractor
                         version. Promptly, and once: a document that changes *before* the
                         re-extract has its old-machinery extraction archived and its new version
                         extracted with the new machinery, so the next `vkb diff` buries the real
                         change under reorder noise. A corpus re-extracted at upgrade time never
                         straddles the two. It reports **which documents' extracted text actually
                         changed** — the cards to re-read, which is the one thing version-neutrality
                         would otherwise leave nothing anywhere saying
vkb extract fill         store an authored reading of an image (.png/.jpg/.jpeg) as its extraction,
     "<relpath>"         as JSON on stdin: { text, shape: nodes-and-edges|chart|prose|table,
                         legibility: full|partial|none, method }. vkb never parses the image — it
                         stamps the file's sha256, marks the text as a reading rather than a
                         measurement, and records extractorVersion null, because no extractor
                         produced it and none can regenerate it. An image is UNPAGINATED like a
                         .docx: one unit, no anchor, so a citation names the image and the lookup is
                         this text. Permission is per file, from `vkb open`: only an exact `data`
                         entry on the image's own path allows a read — inheriting `data` from a
                         folder does not. `vkb new` lists the undecided ones in their own group
vkb render "<relpath>"   render pages to PNG under <kb_dir>/_extracted/<relpath>/pages/ (LibreOffice or the office app,
     [--page N]          then pdftoppm), for checking layout-dependent claims against the page.
                         A manual fallback: `vkb sync` pre-renders every renderable document, so a
                         pass that *needs* this mid-synthesis has found a detection gap
vkb diff "<relpath>"     slide/page-aware diff against the previous extraction version. When the
     [--json]            two texts are identical it says so and names where the change must be
                         instead (`textIdentical` in `--json`) — a version bump the text layer
                         cannot account for is a real finding, not an empty diff
vkb lint [<subfolder>]   check every card's slide/page/sheet references against the anchors its
     [--json]            sources actually have (non-zero exit on errors; `new --done` runs it over
                         the whole corpus); an unfilled scaffold and an adopted card are always
                         errors, a card trailing its source's version is one inside the batch being
                         checkpointed, and a deleted source or unknown sheet name only warns.
                         A <subfolder> narrows the scan and must exist
vkb status               key figures (corpus, copy, documents, last sync, index, changelog, cards,
                         checkpoint, and what is still awaiting prose). A corpus with a labels file
                         gets a source-labels line; one that rates anything gets a reliability line
                         beside it — the mode, what an unrated document counts as, how many
                         documents are rated, and, under opt-in only, how many are not, because
                         there "unrated" is a queue rather than a fact. Each attached org chart
                         gets a block: its snapshot version and hash prefix, whether teams-org is
                         on this machine, and the exact command that queries it
vkb config               show, or: config set-source <path> · config set <key> <value>
                         (settable keys are whitelisted; it lists them on an unknown one).
                         `config set picture_coverage_floor 0.06` is the one that bounds a describe
                         run: how much of its unit a picture must cover before it is LISTED for
                         description, 0 to 1, with a unit the layout-risk ranking marks `high`
                         exempt. It never decides whether a description that exists is used — that
                         one is spliced wherever its key appears — so lowering it costs page reads
                         and raising it costs pictures nobody is offered
vkb source               list the sources this corpus draws from — mount, kind and reachability,
                         never a path — or: source add <path> [--mount <name>]
                         [--kind folder|orgchart] · source remove <mount> [--purge]. A folder,
                         the default kind, is mirrored into its mount of the working copy. An
                         org chart is one dataset file, attached with --kind orgchart and a
                         --mount of its own and copied into <kb_dir>/orgcharts/<mount>/ beside a
                         snapshot.json rather than into the working copy, so it is never a
                         document: vkb never parses it, the org tool (teams-org) answers from
                         it, `vkb status` names the command that queries it, and `vkb sync`
                         names one that changed. It is attached only once teams-org has read
                         the file as a dataset (`teams-org query describe`, run over the file
                         where it lies, writing nothing): a file the tool cannot read is
                         refused with the tool's code, and a machine without a teams-org that
                         has `query` refuses the attach rather than copying a file nothing can
                         check. remove keeps the copy unless --purge is given
vkb index                rebuild the search index and the generated INDEX.md. It reports the
                         index's chunk count, document count and average document length — the
                         numbers behind the IDF and the length normalization
vkb open [--port N]      the one local UI, served on 127.0.0.1 and opened in the browser: the
     [--no-browser]      corpus and its cards, search, the worklist and its checkpoint, the lint
                         and the notices `status` prints, coverage over a pasted draft, the
                         glossary, the labels, the sources and org charts, and the configuration
                         — plus the operations a person runs: sync, rebuild the index, re-extract,
                         render, install the embedding model, ONE AT A TIME (a second is refused
                         with the name of the first, never queued). Opening a document hands the
                         working-copy file to its own application; a source path is never shown.
                         Its LABELS TAB is where documents and folders are labelled DATA or
                         IGNORED (optional; a corpus without labels behaves as it always has).
                         Only DATA documents are extracted, carded and searchable. Nothing is
                         written until Commit, and a commit never syncs: it sweeps what the labels
                         withdrew and rebuilds the derived artifacts (as `vkb index` does); newly
                         allowed documents are brought in by the next `vkb sync`.
                         The tab has TWO MODES a person switches between in its toolbar, never
                         both at once, over the same tree and the same staged state: Data, which is
                         the scope decision above, and Reliability, which puts FIVE STARS on every
                         DATA row in the place of the tri-state control — how much this corpus's
                         owner trusts that document or folder. A rating is inherited by the rule a
                         label is (exact entry, else the deepest rated folder, else the mode
                         default), and its mode tab pair is opt-out — the default, where an unrated
                         document counts as five stars — or opt-in, where it counts as none and the
                         corpus rates what it trusts. Keys: 0–5 set that many stars, + and - step
                         by half a star, Backspace clears the row's own rating; the label keys are
                         inert here and the star keys are inert in Data mode, so a key meant for
                         one axis never edits the other. A rating REORDERS a search and removes
                         nothing (see `vkb search`), and both axes commit together, sharing the
                         one pending bar and the one preview.
                         --no-browser serves without opening a browser, for a person who opens
                         the address themselves (over SSH, say); the page's address carries the
                         session's credential and is printed only when stdout is a terminal.
                         It holds the embedding model open for as long as it runs — or, when
                         `vkb embed serve` or another `vkb open` already holds this corpus's
                         model on this machine, reuses that one rather than loading a second
                         copy — so every `vkb search` or `vkb coverage` reuses one load.
                         Agents never start it: an agent that needs the model starts
                         `vkb embed serve`.
                         With embedding_model: none, or without llama-server or the model file,
                         it still serves the page and lexical search and says in one line why
                         dense retrieval is off. READING THE PAGE WRITES NOTHING: a corpus with no
                         index answers 503 naming `vkb index` rather than building one, and the
                         index is reloaded whenever the artifacts move, so a `vkb sync` in another
                         terminal is ordinary. Only what you start on it writes. A config key set
                         there is on disk at once and used by the server after a restart. Ctrl-C
                         or SIGTERM stops the server and the model child together; a second
                         signal exits outright
vkb embed install        download the embedding model dense retrieval uses, into ~/.vkb/models/.
     [<model>]           THE ONLY COMMAND IN VKB THAT REACHES THE NETWORK — every embedding server
                         is spawned `--offline`, so a model that is not on disk is a reported fact
                         rather than a download during a search. The URL is pinned to a Hugging
                         Face revision hash and the download is refused unless its sha256 is the
                         one this build records; a mismatch installs nothing and leaves no partial
                         file. With no argument it takes the corpus's configured model, and this
                         build's default when there is none. A model already on disk is re-checked
                         against the pin rather than fetched again. The models are machine state
                         and not corpus state: several working directories share one, nothing is
                         written inside any of them, and NEITHER THIS NOR `status` NEEDS A
                         WORKING DIRECTORY — the setup script offers this download before any corpus
                         exists. Outside one, `install` falls back to this build's default model
                         and `status` prints no configured-model line rather than reporting `none`
                         as a decision
vkb embed status         what this machine can do about embeddings: where llama-server is (or how
                         to install it), which models are downloaded and how large they are, which
                         one this corpus is configured for, and which process — `vkb embed serve`
                         or `vkb open`, by pid — holds each one open or is starting it. It reads
                         and probes only — a server record that has gone stale is reported and
                         left alone rather than deleted, because deleting one would race the
                         process that wrote it
vkb embed serve          hold this corpus's embedding model open until stopped (Ctrl-C or
                         SIGTERM), so every `vkb search` and `vkb coverage` reuses one
                         load instead of paying one to three seconds per query. No web server, no
                         page, no token: THE ONE AN AGENT STARTS — once, in the background, at the
                         top of a session that will search, never inside a fan-out,
                         and stopped at the end. One server per model per machine, shared across
                         corpora, and different models run side by side: the model's slot is
                         claimed by exclusive create before the model is loaded and released only
                         by its owner, so a model already served or being started — by another
                         `vkb embed serve` or a `vkb open`, for this corpus or another — is
                         reported with its pid and left alone (exit 0), never loaded twice. With
                         embedding_model: none there is nothing to serve (exit 0); without
                         llama-server or the model file, with a model that will not load, or
                         when the process holding the slot has a model server that does not
                         answer, it names the fix (exit 1); if the model server dies on its own,
                         it releases the slot, names how it died and exits 1. It needs a working
                         directory, only to learn which model the corpus configures
vkb copilot brief        build a prompt pack for one synthesis task, under
     "<task>"            <output_dir>/copilot/<slug>/: the working rules, the selected documents
     [--search "<terms>"]  with their deterministic facts and real anchor ranges, one prompt per
     [--category X]        batch of --per-prompt documents (default 7), a consolidation prompt
     [--docs "a;b"]        when there is more than one, and an adversarial verification prompt.
     [--top N]             Documents come from a BM25 search, a whole category, or --docs, and
     [--per-prompt N]      copies of them are placed in the pack's Sources/ folder (numbered as
     [--name <slug>]       the prompts number them) so the pack is one folder to drag from —
     [--no-sources]        --no-sources leaves them out. --search is repeatable: each one is a
     [--json]              phrasing of the task, and their rankings are fused by rank rather than
                           concatenated, so a document answering two phrasings outranks one
                           answering either alone. Only each document's deterministic facts and
                           its status tag leave the working directory, never card prose: an
                           external assistant is an agent too, and cards reach agents only through
                           search. --include-prose is refused (exit 1), and a catalog `title` is
                           the file name's stem, since a card title is prose too
vkb copilot map          write <output_dir>/copilot/: the corpus as a Markdown map to attach to an
     [--category X]      open-ended chat (path, type, date, version, tags and anchor count per
     [--json]            document, grouped by category — deterministic facts only), plus the same
                         catalog as sources.json
vkb completion <shell>   print the tab-completion script for zsh or bash
vkb completion install   write it to ~/.vkb/completions/ and source it from your shell's rc file
     [<shell>]           (the shell defaults to $SHELL)
```

### Two ways to search: `search` ranks, `context` scans

`vkb search` is BM25 over tokenized text. That makes it the right instrument for "what does the
corpus say about treasury governance" — it weighs cards above raw extractions, and returns about a
dozen document chunks with their anchors. It is **one ranked list over one population**, so a score
means the same thing at every position (see [`docs/search.md`](./search.md)). Three surfaces read
that same ranking — this command, `vkb copilot brief`, which assembles its evidence from it, and
the Search tab of `vkb open`, which asks the server for it rather than ranking in the browser. The
index keeps itself current: `vkb search` notices a card newer than
the index and rebuilds before answering, so cards written between syncs are searchable without a
manual `vkb index`.

**A query is widened before it is scored, and told what it was widened with.** A word the index
holds no document for — `klanten` against a corpus that says `klant`, `kostenoverzicht` against one
that says `kosten` and `overzicht` — used to score nothing at all, and a query naming an
abbreviation missed every document that only ever spells the name out. Three additions are now
permitted, each below the weight of what the reader typed: the corpus's own glossary in both
directions (an abbreviation to its meaning's words and back), an inflectional suffix stripped, and a
compound split into two halves the index holds. The literal always weighs most, so a document
holding the word that was typed can never be outranked by one holding only vkb's guess about it, and
every addition is printed on an `expanded "<query>":` line before the results — a hit a reader cannot account
for is worse than a hit they did not get. The glossary half is compiled into `<kb_dir>/index/expansion.json`
by `vkb sync` and `vkb index`; the other two are read out of the index's own vocabulary at query
time and need no file. See [`docs/search.md`](./search.md) for the three weights and why they are
ordered rather than tuned.

**`--also` asks the same question twice, and the answers are fused by rank.** `vkb search "klant
tevredenheid" --also "customer satisfaction" --also "NPS"` runs three rankings and merges them by
reciprocal rank, so a document that ranks respectably under two
phrasings beats one that ranks first under a single phrasing. A fused hit prints its position (`#3`)
and a `matched:` line naming the phrasings it ranked under, and prints **no score at all**: a score
states one query's terms against one population, so two queries are two scales and a fused number
would invite exactly the comparison the fusion exists to refuse. One query on its own is the search
it has always been, scores included.

**`--nl` and `--en` ask the same question in both languages, and each language keeps its best.** A
corpus often holds documents in more than one language, and a question asked in one language finds
the documents written in it. `vkb search --nl "klanttevredenheid" --en "customer satisfaction"` tags
each phrasing with its language and fuses them like `--also`, with one addition: rank fusion puts a
document both phrasings reach above the best one only one language reaches (at k = 60, 2/110 beats
1/61), so on a broad question a Dutch-only rank-1 document can fall below the cut — exactly the
document the second language was asked for. So **each language's own top 3 documents are reserved
through the cut** (`DOCUMENTS_RESERVED_PER_LANGUAGE`, untuned), ranked by that language's own lists
under the same reliability weighting, and the results stay in fused order. The `matched:` line tags
each phrasing (`klanttevredenheid [nl], customer satisfaction [en]`), and `--json` carries
`languagesPerQuery` and each hit's `matchedLanguages` always, so the key set is the same with and
without the flags. Untagged `--also` phrasings reserve nothing. A card still ranks in every
language it matches and is still never shown: a card hit reads `(matched on its summary)`, and what
it adds under `--json` is `matchedKeyPointAnchors` — the anchors its matched key points cite *and the
document holds*, always present and empty on every other hit, so the key set does not move either.

**Dense retrieval is fused in as one more ranked list, by default since 2026-09-17.** Expansion
widens a word to its glossary
spelling, its stem or its compound halves; it cannot widen `klantreis` to `customer journey`, and it
has nothing to offer a question about "who signs off on spend" against a slide that says *mandaat*
and *goedkeuring*. A corpus that has set `embedding_model` and built its dense store answers
`vkb search "…"` from **two rankers**: for each phrasing, the BM25 ranking exactly as
`--also` computes it, and the dense ranking of that phrasing *as written* — expansion is
deliberately not applied to the dense query, being a lexical device for a mismatch a sentence model
does not have. Both go into the same reciprocal rank fusion, so a hybrid hit is the fused hit this
tool already publishes: a `rank`, a `matched:` line of phrasings, a `rankers:` line naming `bm25`
and/or `dense`, and **no score**. A hit found by `dense` alone is one no word of the query occurs in,
and the heading counts them — `showing 12 of 47 (3 found only by meaning)`. The two lists are cut at
the **same** depth: cutting the dense list to the length of the BM25 list would bound the strangers
it introduces and delete the whole case for it, since a query whose lexical answer is short is
exactly the query BM25 could not answer — and rank fusion bounds them anyway, a dense-only hit at
rank 40 scoring 1/100 against 1/61 + 1/90 for one both rankers found. When there is nothing to fuse
— no store, a store behind its index, no
`llama-server`, no downloaded model, a server that did not answer — the command searches lexically,
prints one stderr line naming the command that clears that particular state, and exits 0. The
seventh such state, `embedding_model: none`, is the one that prints **nothing**: a corpus that never
opted in is not in a state anybody has to clear, and a line about dense retrieval on every one of its
searches is noise. `--json` still carries `fallback: "disabled"` there, so a consumer is told what a
person is spared, and `--hybrid` — accepted, moving no hit — is how a reader asks to be told too.

**`--lexical` is the way out, and it is BM25 alone.** It is the ranking the un-flagged command
printed before 2026-09-17, byte for byte: no port is resolved, no file is read for one, nothing is
given up and so `fallback` is `none`. `--lexical --hybrid`, `--lexical --embedding-only` and
`--hybrid --embedding-only` are each refused as a contradiction before the index is opened, rather
than resolved by precedence — a run that picked one of the two would print a legend the other flag
contradicts. What decided the promotion, and what it measured, is in
[`docs/dense-retrieval.md`](./dense-retrieval.md).

**`--embedding-only` is the dense list on its own.** The same run with the BM25 lists left out: one
dense list per phrasing through the same fusion, the same rating, the same per-language reservation
and the same per-document cap, so the answer differs from the fused one in exactly the lists that
went in. BM25 is not consulted at all — not scored and discarded — so `expansionsPerQuery` is empty
per phrasing, the stale-glossary notice is not printed, `ranking` is `dense`, every hit's
`matchedRankers` is `['dense']`, and the legend says `(#N is a rank by dense retrieval alone — BM25
was not consulted — not a score)`; the human listing prints no `rankers:` line, there being one
ranker to name. Two `--json` fields mean less than under the fused default: `documentMatchCount` is what
the dense scans reached, at their stated depth, where BM25 would have counted every document it
scored; and `matchedKeyPointAnchors` is empty on every card hit, because a match by meaning singles
out no key point. A port that returns fewer vectors than phrasings leaves a phrasing without a list;
in the fused default its BM25 list still carries it, under `--embedding-only` a run left with no list at
all is `embedding-failed` and refused like the rest. It is a diagnostic for reading the two rankers apart, not a third way to answer a question:
in every state where the default would fall back it **refuses** instead — stderr names the state and
the same remedy, nothing reaches stdout, exit 1 — because "only" was asked for and a lexical list is
not it, and a `--json` consumer of this flag must never parse one as a dense ranking. It contradicts
`--lexical` and `--hybrid`, and either pair is refused before the index is opened.

**After a card-writing session, run `vkb index` before searching.** `vkb search`
rebuilds the BM25 index when it finds a card newer than it; it never rebuilds the dense store, so
until a command that is allowed to write does, the store is behind its index, the search falls back
to lexical and says so on stderr.

**A search never writes.** `vkb search` reads the compiled glossary table only when it is current,
and otherwise prints one line on stderr naming `vkb index` and answers without the glossary
expansions. The dense store is read on exactly the same terms: the search reads it through
`readDenseIndexIfCurrent` and falls back to lexical when it is absent or no longer describes the
index, and it never builds, refreshes or repairs it — which matters more here than for the glossary
table, because compiling a glossary is milliseconds and embedding a corpus is minutes. That is the
frozen-working-directory rule stated in [`docs/search.md`](./search.md): once `vkb new` reports no work left,
nothing about querying the corpus or writing a deliverable from it feeds back into the config, the
index, the dense store or the cards.

It is the *wrong* instrument for two questions it cannot answer at all rather than answer badly:

- **An exact string.** Tokenization discards punctuation and single characters, so `R&D` reaches the
  index as nothing. `vkb acronym` already admits this in as many words when it declines to look up a
  short abbreviation ("too short after tokenization").
- **Every occurrence.** Ranking returns the top N. A question like "which documents mention this
  supplier at all" needs the whole set, and a truncated answer to it is indistinguishable from a
  complete one.

`vkb context` scans instead. It walks every document's joined text under `<kb_dir>/_extracted/` —
every document the corpus still has: a deleted one whose folder sync is holding for a possible
move + edit is left out of the sweep, and `--anchor` still reaches it by name — matches the argument
as a regular expression, and prints a whitespace-collapsed window around each hit:

```
$ vkb context "R&D" --window 60

■ Finance/Quarterly deck.pptx, slide 12  [finance]
  …the treasury programme The R&D spend was reallocated to the treasury programme in March…

■ Operations/Budget.xlsx, sheet Orders  [operations]
  R&D allocation 2026 Total…

2 hit(s) in 2 document(s), 4 scanned.
```

The **anchor is the point**. Line numbers are meaningless in an extraction — `py/extract.py` puts a
whole slide on one line — so a hit is cited as `slide 12`, `page 4` or `sheet Orders`, read through
`lib/content/extraction/Anchors.ts`, the same module `vkb lint` validates a card's citations with.
A snippet can therefore be pasted into a card's `sources` field unchanged.
The extractor's own `=== Slide 12 ===` marker lines are masked before matching, so they neither
produce hits of their own nor leak into a snippet that spans a slide boundary — and so is every
`[[vkb:` fence line of the join, for the same two reasons plus a third: a fence is vkb's own
bookkeeping, and a hit quoted out of one would be printed as the document's words. The text inside a
block — a reviewer's comment, a chart's plotted values, a description of a picture — is matched and
quoted like any other, which is the point of sweeping the join. `--extracted-only` leaves the
descriptions out and keeps the mechanical blocks.

The window is **clamped to the anchor it is cited by**, for the same reason: a snippet attributed to
slide 1 that has run on into slide 2's prose is a quote of a sentence the document does not contain.
A match that itself straddles a boundary is still reported — on a PDF the page markers occupy no
characters at all, so a sentence genuinely does continue across a page break, and dropping those
occurrences would make the one exhaustive command quietly incomplete. Such a hit is cited by the
anchor it *starts* in, its snippet stops at the boundary, and it says so: `⟨the match continues past
this anchor⟩` on screen, `crossesAnchorBoundary: true` in JSON. `matchedText` is the document's own
text over the matched range — marker line included where one falls inside it, never the masked
spaces the sweep matched against.

Defaults, and what they protect: `--window 120` characters each side; `--max-hits 25` over the
corpus and `--per-file 3` per document, so one deck that uses the term as a heading on every slide
cannot fill the result; case-sensitive, because `IT` and `it` are different questions (`-i` or
`--ignore-case` when they are not). Identical snippets under the same anchor are printed once, while
the same sentence under two anchors stays two citable hits. **Every cap announces itself** — a
silently truncated exhaustive scan is worse than no exhaustive scan. `--json` gives the same result
as data.

### `vkb coverage`: a draft read as a set of queries

Both `search` and `context` answer a question somebody thought to ask. `vkb coverage <file>` is the
one that asks on your behalf: it cuts a file into sections — blank-line paragraphs under the nearest
Markdown heading, fenced code dropped, a paragraph under 200 characters merged into the next — and
searches the corpus once per section, reporting the documents that came nearest.

**One command, two moments.** Run on an **outline before writing**, it is a reading list: per
heading, the passages to open. Run on the **finished draft before delivering**, it is the omission
check: per section, the nearest passages the text does not cite, and under `--not-near` the in-scope
documents no section came near at all. Rows are `cited` or `UNCITED`, decided against the **whole**
draft rather than the section they appear under — a document cited once in the introduction is
cited — by looking for its corpus path or its basename of six characters or more. A basename cites
only when no other document shares it, it holds a letter, and it is not written straight after a `/`
or `\`, where it is the end of some other path; a name inside another document's longer name is that
document's. A draft citing a document by *title* alone is not recognised either: every rule leans
toward a false `UNCITED`, which costs one look, over a false `cited`, which makes a row disappear.
A false `cited` is rare rather than impossible — a basename that is also a word the draft uses, a
corpus's only `Jaarplan.docx` against "het jaarplan", still counts as a citation. Candidates are
deduplicated **by document**, because the question is which document was missed and three chunks of
one deck are one answer to it.

**The file is a query, never a source.** Every candidate is materialised out of the BM25 index,
which holds extractions and the cards written about them and has never held anything under
`<output_dir>` — so a deliverable cannot cite itself, cannot cite its own earlier draft, and cannot
lift a passage out of a sibling document in the output folder. The library module reads no file at
all: the command hands it the text and that is the only text of the draft that exists. This is the
one command that takes a path *inside* `<output_dir>`, and it opens nothing else there.

**`--not-near` requires `--category`.** Unscoped, "the documents no section came near" is most of a
250-document corpus on any draft: a list nobody reads, which reads as a defect in the draft and is a
fact about the corpus. Membership is the depth-`--depth` pool of either ranker, never a threshold.

**A draft in two languages is one draft.** `vkb coverage [<file>] [--en <file>] [--nl <file>]`
takes the deliverable and its translation as versions of one draft — at least one version, a
language flag at most once, never two versions in one language or two that are the same file
(compared by real path). The versions must share a **heading skeleton**: whether there is text
before the first heading, and the level of every heading line — heading text is never compared,
since it is in two languages. A mismatch is refused with the first difference named: `en has 3
heading(s) (levels 1 2 2), nl has 2 (levels 1 1); they first differ at heading 2 — en "## Scope"
(level 2), nl "# Planning" (level 1)`. Inside a heading, equal section counts pair by position
(`pairing: "section"`) and unequal ones join each version's text under that heading
(`pairing: "heading"`); a version with nothing there is left out of that section. Each paired
section is searched once with every version's phrasing, tagged with its language — the fusion
`vkb search --en … --nl …` performs — and, when two or more versions have text there, once per
version as that language's own ranking; those rankings decide the reservation, so a section reports
its top `--per-section` documents **plus** each language's reserved three, and they are the pools
whose union `--not-near` subtracts. Every version's text still goes to the embedding model in one
call. `cited` is read per version and unioned, so a citation in either counts. `--json` adds
top-level `versions` (`{language, file, sectionCount}`), per section `pairing` and `versions`
(`{language, heading, excerpt, characters, startLine}`), and per candidate `matchedLanguages`; one
version alone prints exactly what the command printed with a single file.

The lexical query and the dense query are deliberately different texts. BM25 is asked with the
section's fifteen highest tf-idf terms — four hundred words as a BM25 query is a query about nothing
in particular, and with the fallbacks left on fifteen terms would widen into forty — while the
dense side is asked with the section *as written*, because a bag of fifteen terms is
exactly the shape a sentence model has nothing to say about. The whole draft is embedded in a single
call before any section is searched, which is what makes a hundred-section draft one model load
rather than a hundred. And every row is a **candidate, not a finding**: the command says so under
each table, because whether an uncited passage belongs in the draft is a reading, and vkb authors no
readings.

### The worklist as JSON

`vkb new --json` prints the worklist and nothing else on standard output, so it can be piped into
`jq` directly. This exists because the table is a human artifact — grouped by category, with an
em-dash separator and ✔/✘ glyphs — and anything parsing it is one wording change away from silently
reporting that there is no work to do.

```
$ vkb new --json | jq -r '.changed[] | select(.cardState == "stale") | .cardAbsolutePath'
```

```jsonc
{
  "schemaVersion": 3,          // refuse a shape you do not understand, rather than read it wrong
                               // 2 added `extraction.layoutRiskHighAnchors` to every row
                               // 3 added `fullTextPath` to every row and the two picture collections
                               // 4 added `documentsNeedingACard`, which a consumer must not read as empty
  "since": "2026-01-02T09:00:00Z",   // the review checkpoint, or null when there is none yet
  "workRoot": "…", "documentsDirectory": "…",
  "knowledgeBaseDirectory": "…", "extractedDirectory": "…",
  "batchWorkflowScriptPath": "…/.vkb/process-batch.workflow.js",   // the fallback fan-out script,
                                                      // installed by this command when missing or
                                                      // out of date; the path is published either way
  "changed": [                 // what changed since the checkpoint — the table's first section
    {
      "documentPath": "Finance/Annual report.pdf",   // corpus-relative, "/"-separated
      "absolutePath": "…/01 - Sources/Finance/Annual report.pdf",
      "category": "finance",                          // top-level folder, or "(root)"
      "eventType": "changed",                         // new | changed | renamed | deleted
      "oldPath": null,                                // the path it had when the window opened
      "version": 2, "manifestVersion": 2, "changedInWindow": true,
      "hasExtraction": true,
      "extractionPath": "_extracted/Finance/Annual report.pdf/text.txt",   // relative to kb_dir
      "extractionAbsolutePath": "…/02 - Knowledgebase/_extracted/Finance/Annual report.pdf/text.txt",
      "fullTextPath": "_extracted/Finance/Annual report.pdf/full.txt",     // the JOINED text: what an
                                                      // agent reads and what the index cuts.
                                                      // `extractionPath` keeps naming text.txt, the
                                                      // mechanical half a verifier checks against.
      "cardState": "stale",                           // see below
      "cardPath": "summaries/Finance/Annual report.json",       // relative to kb_dir
      "cardAbsolutePath": "…/02 - Knowledgebase/summaries/Finance/Annual report.json",
      "cardSourceVersion": 1,                         // the card's own sourceVersion field
      "missingCardReason": null,                      // why there is no card, when there is none
      "diffSummary": null,                            // null only when there is no archived
                                                      // extraction to compare against; otherwise a
                                                      // classification, see below
      "imageRead": null,                              // null unless the document is an image, and
                                                      // always null on a deleted row; otherwise
                                                      // { labelRoute, labelVia, labelDescription,
                                                      //   readPermitted, readingState, shape, legibility }
      "extraction": {                                 // the sidecar, flattened; with no sidecar,
        "metaPath": "_extracted/Finance/Annual report.pdf/meta.json",   // null / 0 / [] / false,
        "detectedLanguage": "en", "languageConfident": true,            // renderStatus "unknown"
        "anchorUnit": "page", "anchorCount": 42,
        "renderStatus": "rendered", "renderDirectory": "_extracted/Finance/Annual report.pdf/pages",
        "renderedPageCount": 42,
        "layoutRiskAnchors": [ /* … */ ], "layoutRiskHighAnchors": 3,
        "tableCount": 5
      }
    }
  ],
  "documentsNeedingACard": [ /* every in-scope document with no card at all, whatever the
                                checkpoint says, in `changed`'s row shape — an image only once
                                its reading is current, and never a document whose own card
                                cannot be read (that is `vkb lint`'s card-unreadable);
                                `missingCardReason` says what each needs. Added under
                                schemaVersion 4 */ ],
  "cardsNeedingProse": [ /* cards still needing prose, in a narrower row:
                            { documentPath, absolutePath, category, cardState,
                              stateDescription, cardPath, cardAbsolutePath,
                              cardSourceVersion, manifestVersion, hasExtraction,
                              extractionPath, extractionAbsolutePath, fullTextPath },
                            stateDescription being the sentence the human listing
                            prints under the path, with the reason appended when
                            the document has no extraction yet — such a card is
                            listed and never dispatched by `vkb batch prepare
                            create` */ ],
  "imagesAwaitingReadDecision": [ /* images nobody has labelled `data` on their own path:
                                     { documentPath, absolutePath, category, labelRoute,
                                       labelVia, labelDescription } */ ],
  "imagesNeedingARead": [ /* images labelled `data` whose reading is missing or stale:
                             { documentPath, absolutePath, category, readingState } */ ],
  "picturesAwaitingDescription": [                    // keyed on a PICTURE, never on a document
    {
      "key": "ab12c3d4…",                             // the sha256 a sidecar's pictureRecords state
      "label": "ab12c3d4e5f6",                        // how a card's prose cites the spliced picture
      "kind": "raster",                               // what the document stores, not what it is of
      "largestCoverage": 0.31,                        // the biggest share of a unit it covers anywhere
      "documentCount": 3,
      "folders": ["Finance/Deck.pptx", "…"],          // every document that places it
      "cropPath": "_extracted/Finance/Deck.pptx/pictures/ab12c3d4….png"    // relative to kb_dir;
                                                                          // null when none was cut
    }
  ],                           // also every key whose description a check found unsound
  "picturesAwaitingVerification": [ /* the same row shape: a description with no verdict yet */ ],
  "allDocuments": null,        // every document in the corpus with --all; null without it
  "possibleMoves": [ { "oldPath": "…", "newPath": "…" } ]
}
```

`cardState` is `none | stub | adopted | stale | current` — the vocabulary `collectCardsNeedingProse`
uses internally, which is finer than the table's: an adopted card and one that trails its document
both read as `card stale` on screen and need different work. It describes
the **card**, not the document: a deleted document keeps its real card state and its card paths,
because the card is still on disk, and `eventType: "deleted"` is what says the document is gone.
`cardState: "none"` therefore always means exactly what it says — there is no card — so a caller may
filter on it without cross-checking `cardPath`.

`cardSourceVersion` is the card's `sourceVersion` field: `null` when it has none, and `0` for a card
`vkb card move` adopted, which `cardState` reports as `"adopted"`. There is no malformed case to
report any more — a version that is not a whole number from 1, `"adopted"` or `null` fails validation, so such a
card cannot be written in the first place. A card whose JSON cannot be parsed at all is skipped with
a warning on stderr — one broken card must not make the other 264 invisible — and `vkb lint` reports
it as `card-unreadable`. Because "skipped" and "absent" look the same to a caller, the one command
that acts destructively on that reading refuses instead: scaffolding stops while any card in the
corpus is unreadable, rather than writing a second card beside one it merely could not read. The
worklist says so rather than leaving it to be discovered: `vkb new` names every such card under a
heading of its own, the document a card belongs to is not listed as needing one (its reason, where it
appears, names the file and `vkb lint`), and every other missing card's reason says scaffolding is
blocked until the file is repaired.

**The two picture collections are keyed on a picture, never on a document**, and that is the whole of
how the describe stage differs from every other queue vkb keeps: one chart pasted into three decks is
ONE description, stored in all three folders, so a listing per document would order the same read
three times and `vkb picture fill` would refuse the three answers that came back. A key is listed for
description when no folder describes it, the corpus-wide furniture rule does not call it an ornament,
and at least one of its placements is at or above `picture_coverage_floor` — "at least one", because a
chart that is an ornament on the title slide and the whole of slide 7 is still worth a reader. It is
listed for verification when a description exists and carries no verdict, and that list is filtered by
nothing else: a description is spliced wherever its key appears whatever the rules say about listing
it, so one nobody checked is work however it came to be written. `vkb new --done` refuses over either.

Three things are deliberately *not* guessable from a document's name, and are given as values
instead: `extractionPath`, `extractionAbsolutePath` and `cardAbsolutePath`. The last matters most —
a card scaffolded for a document whose basename collides with another's lives under a disambiguated
name, so a caller that rebuilds the path opens somebody else's card. `extractionPath` and `cardPath`
are both relative to `kb_dir`, which is the form that goes back into a card or a workflow file; the
`…AbsolutePath` fields are the same locations resolved.

#### `--all`: the whole corpus, not only the window

Both sections above are scoped — one to the review window, the other to cards that still need work —
so a document with a finished, current card appears in **neither**. That makes `--json` alone unable
to answer "where is the card for this document" across the corpus, which is what a batch runner
building a `document → card path` map actually needs, and it is precisely the map that cannot safely
be derived from the document name. `vkb new --json --all` fills `allDocuments` with every active,
label-allowed document, sorted by path, in the same row shape as `changed`:

```
$ vkb new --json --all | jq -r '.allDocuments[] | select(.cardPath) | [.documentPath, .cardPath] | @tsv'
```

Rows for documents that did not change in the window carry `eventType: null`, `version: null`,
`changedInWindow: false` and no `diffSummary`; rows for documents that did are the same objects the
`changed` listing holds. Deleted and label-ignored documents are left out. Without `--all` the key is
`null` rather than absent, so a consumer can tell "not requested" from "the corpus is empty". `--all`
without `--json` is refused rather than silently printing the window-scoped table.

The glossary candidates the human listing prints are left out: they cost a re-read of every pending
extraction, and `vkb glossary scan --pending --json` answers that question properly. `vkb new --done`
sets the checkpoint rather than listing anything, so it has no JSON form and says so.

### Tab completion

`setup.sh` offers to install it; `vkb completion install` does the same thing later, and
`vkb update` keeps an installed script in step with the vkb it belongs to. Open a new terminal
afterwards.

The script is **static**: it completes commands, subcommands, options and the option values that
come from a closed set (the settable config keys, a flag's own fixed words). It never runs vkb, so
a tab press costs nothing and works outside a working directory — and, deliberately, it says
nothing about document paths or categories. Those are corpus state, and `vkb search` is the
command for reaching them.
