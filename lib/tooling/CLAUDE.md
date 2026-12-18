# CLAUDE.md — lib/tooling/

The commands that act on **vkb itself and on the working directory as a whole**, rather than on
anything a corpus contains: creating one, migrating one across a vkb upgrade, teaching a shell to
complete the CLI, and building a throwaway corpus to run against. Nothing here reads a card or an
extraction in order to understand it — `Update.ts` walks cards only to migrate their file format,
which is the same kind of act as moving a directory.

Everything here sits at the top of the library and imports **down**: `lib/constants/`,
`lib/utils/`, `lib/platform/`, `lib/corpus/`, `lib/content/`, `lib/knowledge/`, `lib/publish/`,
`lib/ui/` and `lib/pipeline/` are all fair game, and none of them may import back. The one thing this folder must never grow is a caller: if a
module in a lower folder needs something from here, the thing it needs is in the wrong place.

`lib/tooling/dev/` is the test-only half and is covered below rather than in its own file — eleven
helpers do not justify a second document that would then drift from this one. `lib/tooling/batch/`
is covered below on the same terms: two emitters and their specs, and a second CLAUDE.md for them
would be a paragraph about a paragraph.

## Files

- `lib/tooling/Init.ts` — `vkb init`: `scaffoldWorkingDirectory`, the config, the numbered folders,
  the templates, the private source registration, and the card-access deny rules —
  `denyAgentFileAccessToCards`, run straight after the scaffold so the rules name the knowledge-base
  and summaries paths the scaffold derived rather than ones spelled from a default. It exports
  `EXTRACTION_DIRECTORY_BASENAME`, the one name in this folder that is **not** reached through
  `lib/platform/ExtractionLayout.ts`: that module resolves against the working directory this
  *process* was started in, and a scaffolder writes into one that did not exist a moment ago.
  `lib/tooling/Fixture.ts` reads it from here for the same reason. `Init.ts` only ever creates the
  directory and names it in `.gitignore`, and `Fixture.ts` only joins onto it the folder each
  document's `text.txt` is written into — the basenames *inside* a document's folder come from the
  layout module. It renders those templates through
  `TemplateUtil.substituteTemplate` (`lib/utils/TemplateUtil.ts`), which used to live here — until
  `lib/publish/copilot/Template.ts` reaching three lines of string replacement was pulling the whole
  scaffolder into `vkb copilot pack`.
  It also holds the **dense-retrieval opt-in**: `DEFAULT_DENSE_RETRIEVAL_MODEL_ID`,
  `readDenseRetrievalCapability` and `askDenseRetrievalOptIn`. Three things about it are decisions
  rather than implementation. The capability is read **after** `setup.sh` has returned, because that
  script is what may have just installed either half — so the question and the offer cannot be one
  step, and the id is a constant here so the script and the command offer the same model. It is
  asked **only** when both halves are already on the machine, and prints one pointer line otherwise:
  an offer to enable something that then needs a 639 MB download is a question with no yes in it,
  and `embedding_model` is an ordinary config key a reader can set any day. And the answer goes into
  `scaffoldWorkingDirectory`'s `configOverrides` rather than through a `vkb config set` afterwards,
  so the config is written once and the first sync below it builds the dense store on the first pass.
  The capability check lives here rather than in `lib/platform/Prompt.ts` beside the asker because it
  reads `lib/content/Embedding.ts`, which that folder may not import.
  It holds the **labelling offer** beside it: `askLabelBeforeProcessing` and
  `runFirstProcessingPass`. The question is asked in the same block as the dense one — one block of
  questions, both answers known before anything is written — but, unlike that one, on **every** run:
  there is nothing to install and nothing about the machine that could make it moot, because
  `lib/corpus/label/server/LabelRoutes.ts` walks the working copy from the filesystem rather than
  from the manifest and so answers before a document has been extracted. A yes replaces the single
  first sync with `vkb sync --mirror-only`, then `vkb open` as a child process — the reader labels in
  its Labels tab, commits, and stops the server from the Operations panel — and then that same full
  sync, which is the
  whole feature: a document marked ignored after the first sync has already been mirrored,
  extracted, pre-rendered, carded and embedded, and the label sweep then deletes all of it. Two
  details are decisions. **Exit 0 and exit 130 are both a completed step**, and any other code stops
  `vkb init` before anything is extracted — Stop server ends a labelling session with 0, and Ctrl-C
  ends it with 130; that signal reaches the whole foreground process group rather than only the child, so this
  process installs a do-nothing `SIGINT` listener **around that child only** (a listener replaces
  its signal's default action for the whole process, so one left installed would make every later
  step unstoppable) and lets `vkb open` own the interrupt. And a failed step is **returned, not
  exited on**: `runInit` owns the exit code, and a function calling `process.exit` cannot be driven
  by a test. A failed labelling step says what failed and the exact commands that go on from there —
  `vkb open` to label, then `vkb sync` — naming `bun install` in the checkout for the likeliest cause
  (the page's dependencies, which only the setup scripts install), and never `vkb init` again, the
  wrong advice once the working directory exists.
- `lib/tooling/Init.denseRetrieval.spec.ts` — that question alone, through a scripted asker and the
  production scaffolder: the exact words, `y` reaching `.vkb/config.json`, `n` and an empty line both
  leaving the key unstated, and the question skipped with the pointer line printed on each of the
  three ways a machine can be missing a half. The capability is a **parameter**, which is the whole
  reason the suite says the same thing on a machine with `llama-server` and a GGUF and on one with
  neither — asserting a skip against the real machine would be asserting a fact about the machine.
- `lib/tooling/Init.labelFirst.spec.ts` — that question and the pass it decides, through a scripted
  asker and a **recording runner**: the exact words, `y` running `['sync','--mirror-only']`,
  `['open']` and `['sync']` in that order with the three headings printed, `n` and an empty line
  running the single `['sync']` it always ran, a labelling exit of 130 continuing into the sync and
  one of 1 stopping before anything is extracted. The runner is the seam and there is no real
  mirror, server or browser anywhere in it. It scaffolds the corpus before running the pass, exactly
  as `runInit` does, and records the config's `embedding_model` beside each run — which is how the
  suite states that the full sync finds the dense answer already written.
- `lib/tooling/Update.ts` — `vkb update`: the numbered migration steps that bring an older working
  directory up to the current vkb, including the card-access deny rules (4e), the sweep of batches
  an earlier vkb prepared (4f), the card `language` backfill (5b), the skill links (6), the graph
  clean (8) and the per-document extraction folder (10). It is the only place in the tool that **destroys work nothing can regenerate**, and step 8 is
  the reason that sentence had to be written: it deletes `<kb>/graph/` including `ledger.jsonl` —
  an append-only record of identity verdicts a person made, each with evidence — and strips seven
  fields off every card, among them entity descriptions a reader wrote. Three properties follow, and
  none of them is optional. The step **reports every item it removed**, counting the ledger's
  verdicts before deleting them, because an update that takes unrecoverable work must not be the one
  line of output nobody reads. The recursive delete carries the two guards
  `removeExtractionArtifactsOf` in `lib/knowledge/card/Card.ts` gives the same job —
  `resolveInsideRoot`, real path as well as lexical, so a `graph_dir` left configured as `../..`
  cannot take a tree outside the knowledge base with it, and an `lstatSync` refusal to follow a
  symlink planted where the directory should be. And `stripGraphFieldsFromCards` reads and writes
  **raw JSON rather than `loadCard`/`saveCard`**: `loadCard` merges the file over
  `emptyCardDocument()`, so a key the schema no longer declares survives the round trip and would be
  written straight back out. The property that keeps an old card readable after an upgrade is
  exactly the property that stops a load-and-save from cleaning it. `RETIRED_CARD_FIELDS` and
  `RETIRED_CARD_SUBFIELDS` in
  `lib/knowledge/card/CardSchema.ts` are the other answer to the same problem, for the eleven names
  and two subfield names this build drops on load: they are *listed*, so `loadCard` and `saveCard`
  drop them and no step is needed. The graph's seven are not on that list and must not be put there after the fact — the list
  is explicit precisely so a load never deletes a field it merely does not know.
  **Step 9** deletes `dashboard.html` and `glossary.html` from the working-directory root — and from
  the knowledge-base folder, where the pre-Output layout kept the dashboard, which step 0's migration
  therefore no longer moves to the root first — when a
  corpus generated them before `vkb open` replaced both on 2026-09-11, and reports each removal like
  every other step, together with any `dashboard.html.<pid>.<hex>.tmp` or `glossary.html.<pid>.<hex>.tmp`
  an interrupted atomic write left beside them: the page entries have left the inline `.gitignore`
  lists in `lib/tooling/Init.ts` and this file, so a leftover would otherwise surface in `git status`.
  It destroys nothing a person wrote — every file it takes was generated — which is why it carries
  none of step 8's guards; what it must leave alone is ordinary names, and that is what its spec
  pins. `DASHBOARD_BASENAME` and `GLOSSARY_PAGE_BASENAME` stay in
  `lib/constants/WorkingDirectoryFiles.ts` for this step alone, so it has something to delete by.
- `lib/tooling/Update.retiredPages.spec.ts` — step 9 alone, through a scratch-corpus probe: both pages
  and an interrupted write's temporary removed and each reported, the knowledge-base folder's pair
  too, a second run finding nothing, and what only looks like a page left where it is — a person's
  own `dashboard.html` in a subfolder, names that merely start with a page's name, and a symlink
  standing where a page was. And a pre-Output working directory taken through step 0's migration,
  answered from stdin, whose plan names no retired page and moves none, followed by step 9 in a
  fresh process finding both in the migrated knowledge base.
  **Step 10 is the layout migration, and it is numbered 10 while running before step 5**: the index
  has to be cut from the new layout, so the call sits above the rebuild with the header list carrying
  the description — the number is its place in the migration history, not in the run. It moves every
  manifest document's derived files into `_extracted/<relpath>/` (`text.txt`, `meta.json`, the
  **newest** `<name>.v<N>.txt` as `previous.v<N>.txt` with the superseded ones dropped and counted,
  and the retired `_rendered/<relpath>/` as `pages/`), and rewrites each moved sidecar's
  `render.directory`. Four properties are the design rather than the implementation. **A file under
  `_extracted/` that no manifest entry maps is listed and left exactly where it is** — an authored
  image reading is an extraction nothing can regenerate, sitting under a path a sweep would take for
  a leftover, and `docs/backlog.md` records five of them in the reference corpus. **It is
  idempotent**, and the one thing it still checks on an already-migrated document is that
  `render.directory`, so a run interrupted between the move and the rewrite heals itself. **It
  processes documents shortest path first**, because `A/Deck.pptx.txt` is both the extraction of
  `A/Deck.pptx` and the folder of the text document beside it, and the shorter path frees the name.
  And it **returns rather than throws**, for the reason every step here does. `RETIRED_RENDER_TREE_BASENAME`
  is the one string literal in the tool naming `_rendered/`: the layout guard
  (`lib/platform/ExtractionLayout.spec.ts`) fails one anywhere under `lib/` or `cli/`, and a
  migration is the exception that rule needs — it names a directory the tool no longer creates,
  reads or writes, and it goes when the step does.
- `lib/tooling/Update.extractionFolders.spec.ts` — step 10 alone, through a scratch-corpus probe: the
  four moves, the newest archive kept (with a `.v10` beside a `.v2`, so a string-ordered "newest"
  fails), the rewritten `render.directory`, the collision the ordering rule exists for, the orphan
  named in the notices and still on disk, the retired tree and its profile cache gone, the stale
  `.gitignore` entry dropped, and a second run that reports nothing at all.
- `lib/tooling/Update.graphRemoval.spec.ts` — the card half of step 8 alone, through a
  scratch-corpus probe: the seven fields removed, a card stating none of them left byte-for-byte
  untouched, every other field including prose preserved, and a second run a no-op. The
  `<kb>/graph/` deletion is deliberately not exercised: a test aimed at a temp tree would only be asserting that `rmSync` deletes things.
  Step 5 is a function of its own for the same reason those two are — `rebuildStaleFormatSearchIndex`
  is exported so a probe can run it against a real corpus, and what is pinned about it is not what it
  builds but that it **returns**. Every step here shares one `applied` list printed as the summary,
  so a step that throws takes the migrations after it *and* the record of what was already done; and
  this step is the one that cannot be repaired by running the command again, because the first thing
  it does is rebuild the index, so on the next run the stale format loads and the block is skipped
  for good. It calls out to an embedding model, and the resilience that makes that safe belongs to
  `lib/pipeline/DenseIndex.ts` (a `failed` outcome and an announced line, never a throw) — this file
  only has to route the line into `applied`, which is where a person reads it.
- `lib/tooling/Update.staleFormatIndex.spec.ts` — step 5 alone, through a scratch-corpus probe: with
  a directory standing where `index/dense.vec` belongs, the dense refresh fails, its line lands in
  `applied` carrying the `vkb index` that retries it, and control returns so a later migration runs.
  The failure is induced through the write rather than through an embedder, so the test says the same
  thing on a machine with `llama-server` and on one without.
- `lib/tooling/Update.language-backfill.spec.ts` — step 5b alone, through a scratch-corpus probe:
  cards written before the field existed get it from the sidecar's *confident* detection, and
  nothing else does — an author's deliberate empty string is never second-guessed.
- `lib/tooling/Completion.ts` — one declarative spec of the command surface, and a generator per
  shell. The generated scripts are **static**: they never run vkb, so a tab press costs nothing,
  works outside a working directory, and cannot be broken by a half-built index.
- `lib/tooling/Completion.spec.ts` — holds that spec against `COMMAND_TABLE` in
  `cli/CommandTable.ts`, so a command added there without a completion entry fails a test rather
  than going quietly uncompletable. It also holds the per-language flags (`--en`, `--nl`) of
  `vkb search` and `vkb coverage` against `LANGUAGE_CODES` and against `cli/HelpText.ts`, so a
  language pack added to `lib/content/language/Language.ts` cannot be accepted by a command while its
  help and its completion stay silent about it.
- `lib/tooling/CardReadDenyRules.ts` — `CardReadDenyRules.install` and `.describe`: the Claude Code
  permission deny rules that keep an agent's file tools out of every file holding card prose —
  `<kb_dir>/<summaries_dir>/**`, `<kb_dir>/INDEX.md` (each card's status and first `purpose`
  sentence, written by `lib/publish/catalog/KbIndex.ts`) and `<kb_dir>/index/**` (`bm25.json` keeps
  a snippet of every chunk, card chunks included)
  — merged into the working directory's `.claude/settings.json`. Card prose can mislead an agent, so
  an agent reads a card only through `vkb search`; a sentence in the agent instructions says so, and
  these rules make the file tools refuse when the sentence is not followed. Denying the card folder
  alone left the same words one `Read` away in the generated files. Two callers, which is why it
  sits here: `vkb init` through `denyAgentFileAccessToCards`, and `vkb update` step 4e, each handing
  over the knowledge-base and summaries **paths** and never the config names; the two basenames come
  from `lib/constants/WorkingDirectoryFiles.ts`, the same values the writers use. Four properties
  are the contract. **Merged, never overwritten** — an existing file keeps every key it had, and one
  that does not parse is left byte-identical and reported with the rules a person has to add by hand.
  **Idempotent** — a second run adds nothing; a corpus an earlier vkb gave only the card-folder
  pair gets exactly the other four, and one carrying the earlier six gets exactly the index pair,
  appended. **No rule names the retired dashboard page** — nothing writes it since `vkb open`, and
  `vkb update` step 9 deletes a leftover in the same run whose step 4e installs the rules — while a
  corpus already carrying that pair keeps it, since the merge only adds; `docs/decisions.md` has the
  entry. **Anchorable or nothing** — a path holding card prose that is
  not strictly inside the working directory (a `kb_dir` of `../kb`, which the scaffold spreads
  unjudged) gets no rule and a notice, because `Read(/../kb/summaries/**)` is accepted, never
  matches, and would have been reported as `added`. **Reported** in all four outcomes (`added`,
  `current`, `left-untouched`, `outside-working-directory`). The rule spelling rests on the
  permissions documentation, summarised in the module's docblock: `/path` anchors at
  the working directory for project settings, a directory is `dir/**` and a file its own path, and a
  `Read` rule stands beside an `Edit` rule because older Claude Code versions do not apply `Read` to
  writes. **What it does not stop is stated there too**: a `grep -r`, a script or any subprocess
  still reads a card — which is also exactly what leaves `vkb card packet` and `vkb card fill`
  working for the batch writers, and `vkb index` writing the generated files —
  and a session started in a subdirectory does not load the file.
- `lib/tooling/CardReadDenyRules.spec.ts` — driven through `denyAgentFileAccessToCards` against a real
  scaffolded working directory whose directory names carry spaces and parentheses, so the rule paths
  are the ones the scaffold derived, and the card-folder and `INDEX.md` rules are held to files the
  scaffold actually made and the search index rules to the configured knowledge-base name: added
  once, merged into an existing settings file without losing its keys, the four newer rules added to
  a corpus carrying the earliest pair and the index pair alone to one carrying the earlier six —
  whose dashboard pair it leaves standing — no rule written for the retired page, not duplicated on
  a second run, an
  unparseable file left untouched, and a knowledge base configured as `../…` refused with no file
  written. `vkb update` itself is not run here — its step 6 reads the real home directory and would
  remove a global skill install from the machine of whoever runs the suite.
- `lib/tooling/BatchWorkflowScript.ts` — `installBatchWorkflowScript`: copy
  `skill/process-batch.workflow.js` to `.vkb/process-batch.workflow.js`, and say which of
  `installed` / `refreshed` / `current` / `unavailable` happened. **The copy is not a convenience.**
  An agent harness executes that script, and Claude Code's workflow runner reads one only from a
  path it already has access to — in practice inside the working directory — while the skill link
  `.claude/skills/vkb` resolves to `skill/` in the vkb checkout, outside every corpus by
  construction. So for as long as
  the documentation named the shipped path, every fan-out on every corpus was refused before an
  agent spawned. Two callers, which is why the module sits here rather than inside either: step 4d
  of `Update.ts`, so an updated working directory is complete on its own, and
  `cli/worklist/NewCommand.ts`, which is the one command that always runs immediately before a
  fan-out and so the one place a stale copy cannot survive to be used. That second call is the
  load-bearing one: unlike a `.tmpl`, this file is *executed*, and its agent prompts spell this
  version's `vkb card packet` / `vkb card fill --restamp` / `vkb glossary add`, so a copy left by an
  older vkb fans out sixteen agents against a CLI that has moved and fails all of them at once.
  Bytes decide staleness, never a timestamp — both files are ones vkb wrote, and this repo's rule is
  that a clock decides nothing. `unavailable` is returned rather than thrown: no caller's primary
  job is this file, and a worklist that refused to print because a fan-out helper is missing would
  be the worse failure. Since `vkb batch prepare` arrived this copy is the **fallback** rather than
  the ordinary path — a batch is normally run from a generated script under `.vkb/batches/` — and it
  is still installed on every `vkb new` for the same reason: it is executed, it spells this version's
  CLI flags, and it is what a batch nobody could prepare still runs on.
- `lib/tooling/BatchWorkflowScript.spec.ts` — the property from outside the process, through the
  real binary: `vkb new` installs the script byte for byte in a corpus that never had one, replaces
  a copy an older vkb left behind, publishes a `batchWorkflowScriptPath` that names a file which
  exists, and writes nothing into the JSON a caller pipes into `jq`. It spawns rather than imports
  because `lib/platform/Paths.ts` freezes the working directory at module load.
- `lib/tooling/SkillInstallation.ts` — `installSkillIntoWorkingDirectory`: links `skill/` into the
  working directory at `.claude/skills/vkb` (`linkDirectory`) and the batch agent definition at
  `.claude/agents/vkb-document.md` (`linkOwnedFile`, so a project agent of the user's own under that
  name is left and reported), and removes the global install an earlier vkb made under
  `~/.claude/`. **Per working directory because a global skill loads into every Claude session on
  the machine**, and inside a corpus it loaded twice. The removal takes only what vkb provably put
  there: any link at `~/.claude/skills/vkb` (vkb owned that path), a real directory there only when
  its `SKILL.md` declares `name: vkb`, and an agent definition only when it carries the
  ownership marker or is a link — dangling included — into some checkout's `skill/agents/`. Two
  callers, which is why it sits here: `vkb init` and `vkb update` step 6. Both also list
  `SKILL_INSTALL_PATHS` in the working directory's `.gitignore`, because the links point into one
  machine's checkout.
- `lib/tooling/SkillInstallation.spec.ts` — takes the home directory as an argument, so no case
  touches the real one: the two links made and a second run reporting nothing, the global links,
  the Windows copy fallback and a dangling agent link from a moved checkout removed, and a skill or
  agent of the user's own under those names left alone, in the home directory and in the working
  directory.
- `lib/tooling/PreparedBatches.ts` — `PreparedBatches`: the batch manifest's `schemaVersion`, the
  name rule for a directory `vkb batch prepare` writes under `.vkb/batches/`, and the two sweeps.
  The version was 5 for what an earlier batch may **hold** rather than for a key: until 2026-09-15 any
  card's stored prose — a stale or adopted card's, a half-filled scaffold's — was embedded in the
  scripts, and a batch directory is outside
  every card deny rule, so the bump is what has `vkb update` step 4f delete those scripts rather than
  leave card prose on disk until the next prepare of the same stage happens to sweep it. It is 6 for
  the same kind of reason: a script prepared before 2026-09-16 tells its agents that
  `vkb glossary add` files a second meaning as a conflict, and that exit 2 now means nothing was
  written (`undecided-sense`), so such a run would report terms the glossary never received.
  `removeOtherBatchesOfStage` is what every prepare runs — **the nothing-to-prepare path included**,
  which used to return before its sweep and so left a runnable driver behind for as long as nothing
  needed writing, which after an upgrade is a driver whose prompts send fields `vkb card fill` now
  drops with exit 0. It is scoped to the **stage** being prepared, and the stage comes from the name
  pattern's own capture compared for **equality**: `verify-pictures-…` starts with `verify-`, so a
  prefix test would have a `verify` sweep take the picture batch beside it — and the three stages are
  prepared in sequence, so a sweep over all of them would have each prepare delete the run before it,
  including one an orchestrator may still have to redo a group of.
  `removeFromEarlierSchemas` is `vkb update` step 4f, and is narrower in a different direction: an
  update has no batch of its own to supersede the others with, so it removes only batches whose
  manifest does not state this vkb's version (a missing or unreadable manifest counts as earlier) and
  keeps one this vkb prepared, which may be the one about to run. Two callers at two heights, which
  is why it is flat here: `cli/batch/BatchCommand.ts` and `lib/tooling/Update.ts`, and the version it
  owns has to be one value for both — `lib/` may not import `cli/`, and a flat module may not import
  `lib/tooling/batch/`. **Only directories named the way prepare names them are ever removed**, and a
  symlink is never followed.
- `lib/tooling/PreparedBatches.spec.ts` — both sweeps against a scratch directory carrying every shape
  at once: a current batch, earlier `create-`, `verify-`, `describe-` and `verify-pictures-` ones, a
  batch with no manifest and one with an unreadable one, a person's file and folder, and a link named
  like a batch. The update sweep clears every stage's earlier batches, keeps the current one and is
  idempotent; the prepare sweep clears only its own stage's, and a `verify` sweep leaving the
  `verify-pictures` batch alone is the case that says the stage is compared rather than prefixed.
  Neither sweep touches a name prepare never writes or follows the link. The prepare sweep is also driven through the real binary, on both of its paths,
  in `cli/batch/BatchCommand.spec.ts`.
- `lib/tooling/batch/GeneratedBatchWorkflow.ts` — what `vkb batch prepare` writes: the shipped
  fan-out script with **one data block replaced**, the block between the `vkb:batch-header` marker
  lines carrying the stage a script runs and the batch it runs on. Everything else in the emitted file is
  `skill/process-batch.workflow.js` byte for byte, which is the point: **there is exactly one copy of
  the fan-out's prompts in this repository**, and a generated script cannot have drifted from it. The
  alternative — a second builder that restates ~700 lines of prompt prose in TypeScript — is the
  two-copies-of-one-contract shape this repo has been bitten by often enough to refuse.
  A batch is **documents or pictures**, never both, and the stage says which: `create` carries
  `documents`, `describe` and `verify-pictures` carry `pictures`, and `isPictureBatchStage` is
  the one predicate that branches on it. A picture entry is a KEY with its crop's absolute path and,
  **on `describe` alone**, the whole of `vkb picture packet` — whole rather than in parts, because
  one key's packet shares nothing with the next that a batch could state once, which is exactly what
  the card side's parts exist for. A `verify-pictures` entry carries the stored description instead
  and no packet: that prompt renders the crop and the description and nothing else, so a packet there
  was text nobody printed, weighed against the script budget.
  `groupPicturesIntoScripts` closes a group on the same two bounds as `groupDocumentsIntoScripts`,
  through the generic packer both delegate to — `groupItemsIntoScripts`, whose group field is
  `items` because half the stages put pictures in it, and which measures **each item once** and
  consults a running total instead of regenerating the whole candidate group per item. That total is
  an over-estimate, so it may close a group early and never late, and the group is measured for real
  wherever it says the group is full: the boundaries are the all-measurement ones at O(N)
  serialisations rather than O(N²).
  A card batch carries a packet **in parts, never as a finished string**. Each document holds its own
  half in `packetParts` — the header, the document map, and a `writer` object
  with the card as stored, the glossary, the diff and the extraction — and the halves every document
  would otherwise repeat are stated once for the batch, in `shared`: the field contract and the
  corpus's own conventions. The reason is bytes, and bytes decide how many scripts a batch becomes: on the live
  corpus a 20-document create script weighed 485 254 bytes, of which 192 456 were the document map
  carried twice per document plus those two shared sections carried once per document, and the byte
  budget above is what had already split that batch into four scripts. Putting them back together is
  `composeCardPacket` in `cli/card/CardPacket.ts` — the **one** composition rule, mirrored token for
  token in `skill/process-batch.workflow.js` and pinned against it by `lib/ProcessBatchWorkflow.spec.ts`,
  which composes a synthetic batch with the TypeScript rule and asserts the prompt a generated script
  builds is that text verbatim. An item whose packet is still too large keeps the fetch-based
  prompt exactly as before — all of it or none of it, since the page-describing stage that used to
  read a second view of a document's packet is gone — and so does one whose **stored card holds
  authored prose** (`cardHoldsAuthoredProse` — a stale or adopted card, or a scaffold somebody half
  filled): a generated script is readable by every agent in the
  working directory, and card prose reaches no agent but the card's own writer, through
  `vkb card packet` run at run time. `packetParts` is absent for both, and the manifest's per-document
  `fallbackReason` says which. The adopted card's `previousExtractionPath` is gone: the card records
  no path it was moved from, so no builder could ever supply one.
  Three decisions in it. It **reads nothing**: the template text and the already-built parts come
  in as arguments, which is what keeps it unit-testable with no working directory and what keeps the
  corpus reading in `cli/batch/BatchCommand.ts` where a reader expects it. Every embedded string goes
  through `JSON.stringify` and never through interpolation, because a packet is prose about a CLI and
  so is full of backticks and `${`, and a surviving `${` is a syntax error nowhere and a wrong prompt
  everywhere. And `batchContentHash` covers the batch's shared strings and every document's packet
  parts and **not the clock or the script version**: an unchanged batch has to re-prepare to the same
  id so the Workflow journal can replay it, and a batch whose packet text moved — on either half, the
  shared one included — has to get a new one so a resume never replays agent calls made against text
  that is gone.
  It is a folder rather than a flat file for the layer rules' own reason — `lib/tooling/`'s flat
  level may not import one of its own features, and nothing here does: the only caller is `cli/`.
- `lib/tooling/batch/GeneratedBatchWorkflow.spec.ts` — emission only: that the emitted script parses
  the way the runtime evaluates one (top-level `await` and `return` both legal), that a packet full
  of backticks, `${}`, backslashes and line separators round-trips character for character, that
  nothing is ever truncated, and that a batch's identity moves with its content and stands still
  when only the clock moves. It also pins the split's **cost** and the estimate that buys it: the
  item-copies serialised over a 40-document split (80, where measuring every candidate cost 458) and
  that the running total never states a group smaller than the script it stands in for — the one
  property that lets the cheap total decide anything at all. What a generated script *does* is pinned
  where the fake runtime lives, in `lib/ProcessBatchWorkflow.spec.ts`, which executes a generated
  script of each stage — `create`, the one card stage there is since card verification was withdrawn,
  and the two picture stages.
- `lib/tooling/batch/BatchDriverScript.ts` — `buildBatchDriverScript`: the **driver**, one per
  prepared batch, that runs every generated script of that batch and returns one merged summary in
  the shape a single script already returned. A batch is several scripts because a group closes on
  the byte budget as well as on `--group-size`, and running them by hand costs an orchestrator turn
  each while a group that closed early on bytes leaves most of the concurrency pool idle. Three
  things in it are the design. It **spawns no agent** and restates no prompt — the whole of a
  fan-out still lives in `skill/process-batch.workflow.js` — so this emitter cannot drift from
  anything. A child that throws is recorded rather than propagated: its documents are in **no**
  state list, which is a different claim from `documentsNotStarted` (a budget stop), so they are
  counted in `scriptsFailed` with the script that was carrying them and nowhere else. And the merge
  is an explicit **whitelist** of the keys the fan-out script returns, each merged the one way that
  key can be merged, with `nextSteps` taken from the driver's own stage rather than concatenated —
  four children each reporting what follows *their* script would name the same next step four times.
  The one list chosen at run time is a checking run's: when the merged `picturesReportedUnsound` is
  not empty the driver sends the orchestrator back through a describe run instead of on to the cards,
  since `vkb index` then lists those keys for describing again.
  There are **two** whitelists, chosen by stage: a picture run answers with keys
  (`picturesDescribed`, `picturesVerified`, `picturesReportedUnsound`, `picturesBlocked`,
  `picturesDropped`, `picturesNotStarted`, `unresolvedFindings`) where a card run answers with
  relpaths, and one whitelist over both would hand a picture batch's orchestrator a summary of
  zeroes — an empty list reads as "nothing happened", never as "nobody merged it".
  The per-script `scripts` roll is a **projection** to `{ file, documentCount, error }` for the same
  reason: returning each child's whole summary under it would hand the orchestrator every document
  twice and every child's own `nextSteps` beside the driver's one list.
  The children run concurrently only when no token target is set: each generated script consults
  `budget.remaining()` once, before it starts, so children reading it at the same instant would each
  admit their whole group against the same untouched remainder. With a target, they run in order.
  It imports **nothing**, including the stage union beside it: four words are not worth coupling the
  two emitters, and a module with no imports is readable and testable on its own. What the runtime
  is known to do — a child sharing the parent's concurrency cap, agent counter, abort signal and
  token budget, one level of nesting, a throw on an unreadable `scriptPath` — and what is **not**
  known — whether concurrent children share one pool or multiply fleets, and whether the driver
  itself can be resumed — are written into the emitted file's own header comment, in those terms and
  nothing stronger.
- `lib/tooling/batch/BatchDriverScript.spec.ts` — emission **and** behaviour, unlike the emitter
  beside it: a driver is its own logic rather than a data block in somebody else's file, and nothing
  else executes it. It compiles the emitted text the way the runtime does and drives it against
  fakes of `workflow`, `parallel` and `budget`, pinning that every script runs exactly once, that a
  throwing child is isolated and named while the others still aggregate, that the merge is the
  whitelist and drops a key nobody listed, that `nextSteps` is the stage's own list (a checking run's
  turning back to describe when any script reported an unsound verdict), and that a path
  full of backticks, `${` and a line separator reaches the runtime character for character. The
  ordering pair is the one worth reading before changing anything: with a token target the second
  child must not start until the first resolves, and without one every child must start before any
  resolves — each is observable only through call ordering, and the two assertions falsify each
  other, so neither can pass by the driver doing nothing.
- `lib/tooling/Fixture.ts` — `vkb fixture new <dir>`: a throwaway corpus built out of vkb's own
  scaffolding rather than out of literals. Its extractions are written where the real ones go, one
  folder per document with `EXTRACTION_TEXT_BASENAME` inside it. A developer command, deliberately kept out of
  `vkb --help`.
- `lib/tooling/Fixture.spec.ts` — that the fixture is a real working directory: config, labels,
  mirror, cards and manifest all as the production writers would have left them.

### `lib/tooling/dev/` — helpers the suite uses, and production never does

- `lib/tooling/dev/CliProcess.ts` — `VKB_ENTRY_POINT`, `SKILL_ROOT`, `runVkb`. The one place a spec
  learns how to spawn the real binary.
- `lib/tooling/dev/LibraryModule.ts` — `libraryModulePath`, an absolute specifier for a module of
  the checkout under test, built from a path relative to `lib/`; and `commandModulePath`, the same
  rooted at `cli/`, for the specs that have to reach the command surface —
  `lib/corpus/label/server/LabelRoutes.spec.ts`, for one, imports `labelCommitRebuild` so its
  production test exercises the callback `vkb open` really passes.
- `lib/tooling/dev/LibraryModule.spec.ts` — not a test of `libraryModulePath` but of the numbers its
  docblock states about itself: how many call sites there are, across how many files, and the five
  prose mentions a reader is told to subtract from the `grep`. They were wrong once, in the one
  place a reader is invited to check them, so the suite measures the tree and asserts the docblock
  says what the tree shows, in the same English words. Add or remove a probe and it fails, naming
  the number to write.
- `lib/tooling/dev/CompileScratchCorpus.ts` — `cardStating`, `writeScratchCorpus`,
  `withScratchCorpus`, `runScratchCorpusProbe`: a corpus in a temp directory plus a probe process to
  run against it. `cardStating` takes one argument, the source document the card is about.
- `lib/tooling/dev/TinyImage.ts` — `tinyPng`, `jpegHeaders`: the smallest valid images that still
  parse.
- `lib/tooling/dev/FakeOrgchartTool.ts` — `installFakeOrgchartTool`: a fake `teams-org`, written
  under a scratch folder and returned as the directory to put first on `PATH`, answering the
  capability probe, `query describe` (a `{ nodes, edges }` file is a dataset, anything else exit 3
  with a message that names the folder, as the real tool's does) and `query person` in the tool's
  own shapes and codes. Every suite that attaches an org chart needs it, because
  `vkb source add --kind orgchart` asks the tool to read the file, and with the machine's own tool
  first on `PATH` a fixture would pass on one machine and fail on another.
  `lib/corpus/Orgchart.spec.ts` keeps its own scenario-driven fake, which pins every exit code.
- `lib/tooling/dev/TestPythonVenv.ts` — `pythonVenvIsAvailable`, `TEST_VENV_PYTHON`. See the rule
  below; it is the most consequential file in this folder and it is not a test.
- `lib/tooling/dev/ModuleReferences.ts` — `moduleReferencesOf`, `moduleReferencesUnder`,
  `computedReferenceComplaint`: which modules a TypeScript file references, read with the TypeScript
  parser rather than a regex. The **one** reader the structural guards share — today that is
  `lib/ImportDirection.spec.ts`, whose layer rules and shared-leaf pin both read through it, and it
  stays a shared module rather than folding into that file because a second copy of a lexer is how
  two guards come to disagree about what an import is. Its docblock names
  what a regex, `Bun.Transpiler.scanImports` and `ts.preProcessFile` each miss, and a
  *computed* specifier is reported rather than skipped. `ModuleReferences.spec.ts` is its self-test
  and stays green with no corpus at all.
- `lib/tooling/dev/TypeScriptSourceFiles.ts` — `typeScriptSourceFilesUnder`, the one whole-tree walk
  the suite's structural guards share. Returns absolute `.ts`/`.tsx` paths in a deterministic order;
  exclusions are the caller's list, and the difference between callers stays at the call site.
  Its callers besides its own spec are the suites `lib/Config.spec.ts`,
  `lib/DocumentedPaths.spec.ts`, `lib/ImportDirection.spec.ts`, `lib/pipeline/StageCallers.spec.ts`,
  `lib/platform/Paths.spec.ts`, `lib/platform/ExtractionLayout.spec.ts`,
  `lib/corpus/label/LabelKeyAgreement.spec.ts`, `lib/tooling/dev/LibraryModule.spec.ts` and
  `lib/tooling/dev/ModuleReferences.spec.ts`, plus `lib/tooling/dev/ModuleReferences.ts` itself;
  `lib/Config.spec.ts` and the card-versus-graph stratification spec that has since been folded into
  `lib/ImportDirection.spec.ts` had each grown a private copy, and the two had already drifted on
  whether they followed symlinked directories. **It does not** —
  `.venv/` and `skill/` are symlinks out of the checkout, so descending them would scan a tree that
  is not the source under test. Do not "fix" that into a `statSync`, which follows.
- `lib/tooling/dev/TypeScriptSourceFiles.spec.ts` — the walk proved on its own, against a scratch
  tree built to carry every property its callers depend on at once (a `.tsx` file, a symlinked
  directory, a name pair a locale collator orders differently from a byte comparison) — none of
  which the checkout itself contains.
- `lib/tooling/dev/OpenPageHarness.ts` — `OPEN_PAGE_FIXTURE_OPERATIONS`: an `OpenOperations`
  (`lib/ui/Contracts.ts`) of static, obviously synthetic data that fills `vkb open`'s tabs, so the
  page can be run before the real operations exist and without a corpus afterwards. Every read
  answers after a short delay and every operation reports its stages and prints a line per stage,
  so the Operations panel has a stage, a counter and a log to show; a document the fixture does
  not hold answers 404, the checkpoint's gate holds, and a mirror-only sync stops partway and
  finishes failed, so the error paths render too. The Labels
  tab is the one it cannot fill, because the label routes read the working directory rather than
  an operation. **Run as a script it serves the page** through the real
  `lib/ui/server/OpenServer.ts` and prints the address to open: from inside a working directory —
  `vkb fixture new <dir>` makes one — `bun run <checkout>/lib/tooling/dev/OpenPageHarness.ts [port]`.
  Started anywhere else, `lib/platform/Paths.ts` finds no working directory and the Labels tab
  answers 503; every other tab is the fixture's.
- `lib/tooling/dev/JavaScriptLiteralStripper.ts` — `stripJavaScriptLiteralsAndComments`: a source
  with its comments, string and template literals and regular expressions blanked, so
  `lib/Config.spec.ts` can tell a real `process.env` read from one a string or a comment merely
  mentions. It was written for a bundle guard in the generated dashboard's generator and outlived
  both; it came here when the generator was deleted, because a spec is its only caller and nothing
  that ships may reach this folder. Its behaviour is pinned in `lib/Config.spec.ts`, beside the
  census that depends on it — a stripper that ran off the end of a file would blank the tail and let
  a second environment read through green.
- `lib/tooling/dev/RetrievalEvalSet.ts` — the retrieval evaluation set: the hand-written question
  file (`{ id, query, language, also, relevant, notes }`, every relevant document carrying its own
  language so a result can be sliced by the four query-language × document-language cells) and the
  judgment file that accretes beside it, both carrying a `schemaVersion`, plus `poolUnjudged` — every
  `(question, document)` an arm retrieved that nobody has ruled on. **Absence is a third answer**
  beside 0 and 1: "nobody looked" and "somebody looked and said no" are the difference between an
  honest recall number and one that flatters whichever arm the pool was built from, which is why an
  unjudged candidate makes the harness print a pair of numbers rather than one. It imports **nothing**,
  deliberately, so its validation and its readable errors are testable with no working directory at
  all.
- `lib/tooling/dev/RetrievalEval.ts` — the harness itself, phase 1 of the dense-retrieval plan and
  the thing every later phase is gated against. Its corpus walk is `walkExtractionFolders` from
  `lib/platform/ExtractionLayout.ts` — it composes the chunks `buildIndex` composes, so it has to
  read the same files as that build, and a private walk of the extraction tree was one of the six
  copies the layout module ended:
  `VKB_WORK_ROOT=<corpus> bun run lib/tooling/dev/RetrievalEval.ts --questions <file> --judgments
  <file> --arms bm25,bm25also[,dense,rrf] [--model <id>] [--depth 20] [--k 60] [--out <report.md>]
  [--pool-out <file>]`. Document-level Recall@20, nDCG@10 and MRR@10 per arm, the four language
  cells, per-question deltas and a paired exact sign test against **`bm25also`** — the baseline is
  the multi-phrasing arm rather than the single-phrasing one, because the plan gates against the tool
  as `skill/SKILL.md` instructs it be used, and gating against `bm25` would credit a dense ranker with
  recall `--also` already buys. It **uses** the embedding client and reimplements none of it:
  `dense` and `rrf` take a `DenseRanker` through an injectable factory, and `withDenseRankerFactory`
  is the one a command line gets — it resolves `--model` in `lib/content/Embedding.ts`, refuses an id
  the table does not name, and opens **one** embedding session around the whole evaluation (the server
  this machine holds for the model — `vkb embed serve` or `vkb open` — when there is one, otherwise a
  single `llama-server` child), because
  `withEmbeddingServer` kills its child in `finally` and `embedderFor` starts a one-shot *per call*,
  so anything narrower would load the model once per question. The corpus is embedded once per run
  per model and the ranking is the in-memory reference implementation's — float32 over whole chunks,
  not the store's int8 rows — so the cold start, the corpus embed and the mean warm query are printed
  in the report's "Dense embedding cost" table and `docs/backlog.md` carries the agreed entry that
  points this arm at the real store. `DenseRankerSessionOptions.embedder` is the seam a fake goes
  through, which is what lets `RetrievalEval.spec.ts` run the dense arms end to end with no binary and
  no GGUF. The one thing it duplicates is fusion at a k other than 60, and only that: at the shipped
  constant it delegates to `RankFusionUtil.reciprocalRankFusion`, so the harness can never measure a
  fusion the tool would not run.

## Rules that only matter in here

**`TestPythonVenv.ts` decides whether roughly eight suites run at all, and it fails silently.**
Anything that shells out to `vkb sync`, `py/sync.py`, `py/extract.py` or `py/pictures.py` guards with
`pythonVenvIsAvailable` and **skips** — `.venv/` is git-ignored, so every fresh worktree has none,
and the resulting failures would name neither Python nor the venv. The cost of that kindness is that
a wrong answer here turns every Python-dependent suite green by not running it. So: guard **per
block**, not per file, wherever a file also holds tests that need no venv; and after any move or
rename that touches this module, check the skip count, not just the pass count.

**It checks the libraries too, and `REQUIRED_PYTHON_MODULES` is `setup.sh` step 3's own import
line.** An interpreter that exists is not the answer the callers need: a venv created before a
package was added to that step runs perfectly and fails *inside* the script it was asked to run,
which is the failure shape this module exists to prevent one level in — `pymupdf` and `PIL` arrived
with `py/pictures.py` and are exactly that case. A package added to `setup.sh` is added to that list
in the same change, and the probe is run at most once per process because eight suites ask at module
scope and a Python start-up each is paid by every run of the whole suite.

**`lib/tooling/dev/` is the only folder allowed to import a devDependency, and that permission is
now paid for.** `eslint.config.js` widens `import/no-extraneous-dependencies` here so
`ModuleReferences.ts` can import `typescript` outside a `*.spec.ts`. What makes it safe is that
nothing shipped reaches this folder — which was a convention stated in this file and is now an
assertion: `lib/ImportDirection.spec.ts`'s rule 5 fails the moment a non-spec module under `lib/` or
`cli/` imports anything from here, which is exactly the import that would put `typescript` on
`vkb`'s runtime path where it is not installed.

**Nothing in `Fixture.ts` may spell out the on-disk layout.** The config and directory layout come
from `scaffoldWorkingDirectory`, the labels file from `saveSourceLabels`, the private source
registration from `lib/corpus/Source.ts`, the working copy from `lib/corpus/Mirror.ts`, the cards
from `emptyCardDocument`, and `manifest.json` is typed as `lib/corpus/Manifest.ts`'s own `Manifest`.
The paths joined here rather than asked for are `.vkb/labels.json`, `manifest.json`,
`changelog.jsonl` and the extraction root, for `EXTRACTION_DIRECTORY_BASENAME`'s reason: `LABELS_FILE`
in `lib/corpus/SourceLabels.ts`, `MANIFEST` and `CHANGELOG` in `lib/platform/Paths.ts` and
`lib/platform/ExtractionLayout.ts` resolve against the working directory this process was started
in, and a fixture is written into one that did not exist a moment ago. The extraction root's name is
that constant rather than a literal, and the basenames inside a document's folder still come from
the layout module.
Sixteen hand-rolled corpus builders preceded this module and every one of them fell behind — one
still wrote entity node files under a `graph/` directory long after entities had moved into the
cards, so a fixture built from it exercised a corpus vkb no longer had. That example has aged into
something better than an anecdote: vkb no longer has entities at all, and a fixture builder spelling
out layout would now be wrong twice over while still producing a directory that looks plausible.
What *is* spelled out here is content: names, prose, hostile filenames. Content is the point of a
fixture; layout is a copy.

**The completion spec is the single source of truth for both shells**, so a new command reaches zsh
and bash together. Only what is knowable from the source is offered — commands, subcommands,
options, and option values from a closed set. Document paths and categories are corpus state and are
left uncompleted rather than guessed at, because a static script that guesses is wrong in exactly
the corpora it was meant to help.

**`libraryModulePath` is a module reference no compiler sees**, and `commandModulePath` beside it
is the same thing rooted at `cli/`. The argument is a path built into a string, and several call
sites sit behind a `describe.skipIf` — so a stale one
surfaces as a **skip**, not a failure. Every rename anywhere under `lib/` or `cli/` has to be
spelled there too; `grep -r 'libraryModulePath(\|commandModulePath('` finds every site. That used to
need `grep -a`, because two files carried a NUL byte on purpose and plain `grep` classifies such a
file as binary and skips it in silence. **No tracked text file holds one any more** — the
dashboard's search spec was the last, its NUL pair replaced by a printable sentinel well before the
spec went with the page on 2026-09-11 — and `lib/DocumentedPaths.spec.ts` keeps its allowlist **empty** so the next NUL has
to arrive with a written reason rather than inheriting an old one.
