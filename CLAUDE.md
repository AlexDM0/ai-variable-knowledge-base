# CLAUDE.md — working on the vkb repo

This is the **tool's source repository**. Corpus working directories (created by `vkb init`)
are a different thing: `templates/CLAUDE.md.tmpl` and `skill/SKILL.md` are *products* this
repo ships into them, never instructions for working here. When a task is about a corpus,
that corpus's own working directory is the place to be, not this repo.

## Verify with

```
bun run typecheck     # tsc -p tsconfig.json && tsc -p lib/ui/web/tsconfig.json
bun run lint          # eslint .
bun test
```

**TypeScript is pinned to `6.0.3`, deliberately and temporarily.** It is a downgrade across a major
version from `^7.0.2`, and the reason is not in this repository's code: `typescript-eslint` has no
TS 7 support yet (typescript-eslint#10940) and there is no side-by-side alias package, so adopting
the shared ESLint config meant pinning back. Nothing about the pin reaches users — `typescript` is a
devDependency, `tsc` runs with `noEmit`, and Bun runs the shipped `vkb.ts` with its own transpiler —
and no `tsconfig.json` option changed. **Revert the pin once typescript-eslint ships TS 7 support**;
the entry is in `docs/backlog.md`. It is recorded here because a major-version downgrade inside a
branch whose contract is "no behaviour change" reads as an accident, and the only evidence otherwise
was a sentence in one commit message.

## Where authority lives — read these before re-deriving anything

- `README.md` — the overview, set as an app-store-style landing page; nothing else.
- `docs/reference.md` — install, the daily workflow, and the **full command reference**.
- `docs/README.md` — the index of the topic pages, one per subsystem, each with the mechanism drawn
  and the rationale that used to live in this file and in the README. **Read the page before
  re-deriving anything**: `docs/sync.md`, `docs/extraction.md`, `docs/rendering.md`,
  `docs/pictures.md`, `docs/cards.md`,
  `docs/agent-workflow.md`, `docs/search.md`, `docs/dense-retrieval.md`, `docs/labels.md`,
  `docs/glossary-and-language.md`, `docs/copilot.md`, `docs/configuration.md`, `docs/ui.md` for
  `vkb open` — its server, its page and its theme — and `docs/architecture.md` for the layer stack
  and the working directory. Every path a page names is
  checked by `lib/DocumentedPaths.spec.ts`; the link rule is under R10.
- `skill/SKILL.md` — the agent workflow inside corpus directories. **~120 KB: grep it, never
  bulk-load it**, and never tell a batch agent to load it (the measured token cost is
  documented in `skill/batch-processing.md`). Mode-specific manuals live beside it and are
  part of the same contract: `card-guide.md` (card fields) and `batch-processing.md` (the
  fan-out).
- `docs/design/copilot-bridge.md` — the M365 Copilot bridge design of record (agreed 2026-08-27,
  pre-implementation): Copilot as a tenant corpus's only reader, Claude strictly blind, the
  `vkb-rpc/1` protocol, driver, threat model and phase plan. Read it before extending
  `lib/publish/copilot/` beyond packs or proposing any workflow where Claude reads tenant corpus
  content; its §13 decisions log records what was already rejected and why.
- `docs/design/open-ui.md` — the `vkb open` design of record (agreed and landed 2026-09-11): one
  command, one loopback server and one React page in place of `vkb dashboard`, `vkb serve`,
  `vkb label` and the two generated pages, plus org charts as a second source kind. Read it before
  adding a route, an operation or a tab; what it declined is in its §10 and, with the reasons, in
  `docs/decisions.md`.
- `docs/decisions.md` (`DECISIONS.md` at the root until 2026-09-09, and `IMPROVEMENTS.md` before 2026-08-27) — **not a backlog and not a status page.**
  Every entry is a design that was rejected, or built and then withdrawn, with the measurement that
  decided it. Read it before proposing anything that sounds obvious in this codebase — most of what
  is in there was proposed once, built, measured and taken back out, and two of them were built twice.
- `docs/backlog.md` — the backlog, and only that: work that is agreed and not yet done, each entry
  carrying the reasoning and the measurement so the case need not be rebuilt. An entry leaves it by
  landing (and is then described as behaviour in `docs/reference.md`, never re-described there) or by being
  abandoned into the decisions log.

## Subfolder CLAUDE.md files — keep them current

Eleven subfolders carry their own CLAUDE.md, auto-loaded when files there are read:
`lib/platform/`, `lib/corpus/`, `lib/corpus/label/`, `lib/utils/`,
`lib/content/` (which covers its own `language/` and `extraction/` in one file),
`lib/knowledge/` (which covers its own `card/`, `search/`, `glossary/` and `lint/`),
`lib/ui/` (which covers `web/` and `server/`), `lib/publish/` (which covers `catalog/`),
`lib/publish/copilot/` (its own, because the export boundary is a different kind of claim),
`lib/pipeline/` and `lib/tooling/` (which covers `dev/` and `batch/`).
They complement this file — per-file one-liners plus the rules that only matter when editing
there — and must never duplicate a paragraph that lives here. They nest: `lib/corpus/label/` is
two levels down, and `lib/DocumentedPaths.spec.ts` walks for them recursively for that reason.

**A change that touches one of those folders updates its CLAUDE.md in the same change**
whenever it adds/removes/renames a file, moves an entry point, or invalidates a stated
rule — exactly the discipline this file already gets. The flat part of `lib/`, `py/`,
`skill/` and `templates/` deliberately have none: this file's Map
is their documentation, and a second copy would only drift. Add a new subfolder CLAUDE.md
only when a folder grows past what a Map bullet can carry, and list it here when you do.

## The layout rules, and what enforces each

`lib/` is a stack of layers; a layer holds features; a feature lifts its busywork into a `util/`
leaf. None of this is new policy — it is what the tree already does, written down so a proposed
change can be checked against it rather than argued about. **Each rule says what enforces it, and
says "convention" where nothing does.** That distinction is the useful part: a rule with a guard
behind it can be broken loudly, a rule without one drifts silently, and this repository has been
bitten by the second kind often enough to stop pretending they are the same thing.

**A guard does not count until someone has introduced the specific violation it claims to catch and
watched it fail, per form** — not "the guard is stricter now". Seven guards in this repository were
found proving less than they claimed, every one written by somebody who had just convinced themselves
the underlying fix was right, and every one caught only by a reader whose job was to falsify it; the
table is a dated entry in `docs/decisions.md`. Where a limit remains, state it in one line where it
applies.

**Code explains itself through its names, not through comments.** Comment only what is genuinely
complex or a non-obvious why, in a line or two. History, measurements and rejected alternatives go
in the commit message — not above the code, and not into `docs/` as a way around this rule.

The statement they all come from, in the owner's words:

> The import route in our codebase is directional. You only import **up** the tree. Only sideways
> to support the util folder, not sideways to other features. We promote functions higher up the
> folder tree if they are used by more than one feature, in order to avoid features importing
> functionality from other features.

**R1 — imports run up the tree, never down it.** The top-level folders under `lib/` are a stack and
not siblings: `constants/` → `utils/` → `platform/` → `corpus/` → `content/` → `knowledge/` →
`publish/` → `ui/` → `pipeline/` → `tooling/`. A layer may reach everything below it and
nothing above. *Enforced* by `lib/ImportDirection.spec.ts` rule 1, which states the stack as
`LAYER_ORDER` and holds an allowlist of the edges that still run the wrong way, each with the reason
it is tolerated. The allowlist is exact in **both** directions: an entry whose edge has been resolved
fails as loudly as a new offence, because a list that only ever grows becomes a record of what the
code used to look like. That is how `platform → corpus` left the list rather than being narrowed
into a sentence describing an import that no longer ran.

**R2 — the only sideways import a feature gets for free is into a `util/` leaf; a sibling feature
costs an allowlist entry with the reason written out.** What more than one of
`lib/knowledge/card/`, `lib/knowledge/search/`, `lib/knowledge/glossary/` and
`lib/knowledge/lint/` needs would sit in a shared leaf at that layer's own flat level; **there is
none today**, and R4 below records the dissolution of the one that existed, because a leaf holding
what a single feature needs is a folder outliving its reason.
**The sibling edges that do exist are allowlisted one by one**, five of them, and reading that list is
how to tell a tolerated edge from a new offence. The three inside `lib/knowledge/` point at
`lib/knowledge/card/` — `lib/knowledge/lint/Lint.ts` because the card *is* what the card check
checks, `lib/knowledge/search/Bm25.ts` because a card is half the indexed collection, and
`lib/knowledge/glossary/Acronyms.batch.spec.ts` because a spec builds a card fixture. Note which
direction they all run: nothing points *out* of `card/` at a sibling, so the layer still has no
cycle. The other two are `content/extraction → content/language`, because the chunker tokenizes and
the sidecar detects a language through the language feature, and `publish/copilot → publish/catalog`,
because a pack is built out of the catalog that is also the export boundary. A sixth entry needs the
same kind of sentence, and the usual answer to writing one is the promotion instead.
*Enforced* by `lib/ImportDirection.spec.ts` rule 2 — `SHARED_LEAF_FOLDER_NAMES` is the entire
sideways permission that needs no entry — and, at the bottom of that same file, by the pair of
assertions that pin the **global** leaf `lib/utils/`: it holds exactly `TemplateUtil.ts` and its
spec, and every module in it imports nothing but `lib/constants/`.
Two others stood there until 2026-09-11, and both left the way the ladder says a leaf empties —
downward, to the one reader left. `ExtractionArtifactUtil` answered whether a filename was vkb's
own derived file for a document, and the folder layout made the question a *path* rather than a
predicate, so `lib/platform/ExtractionLayout.ts` owns it now; `LocalSessionUtil` went to
`lib/ui/server/util/`, because the two servers that shared it were replaced by one. A leaf is for
what a **second** feature needs, and neither had one any more.
That pin has moved twice and was never really about either journey. It began in a card-versus-graph
stratification suite, because `lib/knowledge/card/` and the graph feature had closed a cycle through
each other once; two of that suite's three rules were about a folder that no longer exists, so on
2026-09-08 the pin moved into the layer guard rather than going with them, still aimed at the leaf
inside `lib/knowledge/`; and when that leaf was dissolved in the same day's second move it landed on
`lib/utils/` — the folder the promotion ladder actually ends at, and the one that had no guard at
all until then. That suite is named in `lib/ImportDirection.spec.ts`, which is where a sentence about
where an assertion moved *from* is allowed to name a file that is gone.

**R3 — a layer's flat level imports none of its own features.** The parent sits above the child, so
an edge that way is a layer depending on one of its own parts. *Enforced* by
`lib/ImportDirection.spec.ts` rule 3, and it is the one rule with no exceptions left at all:
`lib/corpus/Changelog.ts` filtering its events through the label feature was the last, and it went
when the scope question moved up to `lib/corpus/SourceLabels.ts`. An empty category cannot prove
itself by counting offences, so that rule hands the classifier one constructed edge of each shape
and checks the verdicts — otherwise it could pass by classifying nothing.

**R4 — what a *second* feature needs is promoted to the level above both, never imported sideways.**
The ladder: a step of the feature's own logic stays in the feature; mechanics with one caller go to
the feature's `util/`; something a second feature needs goes up — `lib/corpus/util/`, `lib/utils/`,
or `lib/constants/` when it is only a literal. Caller count is
not the test at the first step and is the whole test at the second. *Convention*: nothing can count
what a feature "needs". What is enforced is the consequence — R2 fails the sideways import that
skipping the promotion would produce, and `lib/ImportDirection.spec.ts` pins `lib/utils/` by exact
contents, so a promotion into it is a deliberate edit to that list and never an accident.
**The ladder runs down as well as up, and 2026-09-08 is the worked example.** A shared leaf existed
at `lib/knowledge/`'s flat level because `lib/knowledge/card/` and the graph feature both needed the
slug that decided node identity; when the graph went, one of its two modules turned out to be read
by no feature of that layer at all and the other by exactly one, so both went **down to the feature
that reads them** — `lib/publish/copilot/util/SlugUtil.ts` and `lib/knowledge/lint/FindingUtil.ts` —
and the folder was deleted rather than kept for a second feature that might turn up. A shared leaf
is for what a *second* feature needs; when the second feature goes, so does the leaf.
**2026-09-11 is the second example, from the global leaf itself.** `LocalSessionUtil` had been
promoted into `lib/utils/` for two loopback servers, the label server's and `vkb serve`'s; when
`vkb open` replaced both with one, it fell to `lib/ui/server/util/LocalSessionUtil.ts`,
beside its one reader, and the exact-contents pin in `lib/ImportDirection.spec.ts` was edited in the
same change. It had been admitted with that condition written beside it, which is the part worth
copying the next time a promotion is made ahead of its second consumer.
The promotion bar itself, with the candidates that were **rejected** and why,
lives in `lib/utils/CLAUDE.md`; read it before manufacturing a util.

**R5 — a `util/` file is pure and stateless, exports one object, and is unit-tested beside itself.**
`TemplateUtil.substituteTemplate`, not a bag of loose functions; `TemplateUtil.spec.ts` next to it.
The point is readability rather than reuse: the feature file keeps its argument and the busywork
goes somewhere it can be tested on its own. *Convention*, except for the one part that is
structural — `lib/utils/` sits second from the bottom of `LAYER_ORDER`, so R1 already refuses it any
import except `lib/constants/`, which is what stops the global leaf from growing an edge back into a
feature and closing a cycle.

**Fourteen of the fifteen util modules export the single object; the one exception is
`lib/publish/copilot/util/SlugUtil.ts`, and both of its reasons have expired.** The first was
mechanical: the module sat on a leaf that was bundled into the browser by the graph browser's entry
point, which imported one function out of it *by name*, and a single `export const … = {…}` binding
could not have been taken apart that way — the whole module and everything it reached would have
shipped to the page. That bundle went with the graph, and the one vkb builds today — `vkb open`'s
page, compiled by `Bun.build` in `lib/ui/server/OpenServer.ts` — reaches `lib/ui/Contracts.ts` and
its own folder and nothing else in `lib/`, so it cannot take this module in. The second was consistency with the
file beside it in the same shape, and that file left the leaf with the leaf. What is left is a
module that nothing forces either way, whose spec pins a frozen table of outputs because a renamed
pack directory is a real cost: converting it is legitimate, changes no behaviour, and should be its
own change with that table left standing — not a line inside one that has other business.
Note what R5 does *not* reach: it governs the contents of a `util/` folder, so
`lib/knowledge/lint/FindingUtil.ts`, which kept its name when it came back down out of the leaf, is
an ordinary feature module and no exception to anything.

**R6 — `lib/constants/` imports nothing.** That is the whole reason the folder exists: reaching a
literal there can never create an edge, so a constant that grows an import has stopped being one of
these. *Enforced* by R1 for every layer target, since `constants/` is the bottom of the stack and any
import out of it inverts the order. **Not** enforced for a `lib/`-flat target: `lib/Config.ts` is
universally reachable by design, so a constant importing it would pass the guard. Nothing does, and
nothing should — that half is convention.

**R7 — a service class holding state across a sequence goes in a `logic/` folder beside `util/`.**
Same promotion and naming rules as a util; only the export differs, a class rather than an object.
**No `logic/` folder exists**, and the absence is a measurement rather than an oversight: the audit
of 2026-08-28 walked every module in `lib/` and found no candidate — vkb is written functionally,
and the one genuinely stateful thing, `createAnchorUniverseCache`, is a closure over a `Map` and
already the right shape. It is an available shape, not a quota. Two of the functional choices are
load-bearing and documented: `cli/arguments/ArgumentParser.ts` is a factory of closures **because a
class cannot be destructured**, and `lib/tooling/dev/CompileScratchCorpus.ts` exists only because
`lib/platform/Paths.ts` resolves a working directory at module load — this repo has paid twice for
load-time state, and a class doing work in its constructor repeats it. *Convention, with no members.*

**R8 — files are PascalCase, folders lower case, a test is `<Module>.spec.ts` beside its module, and
there are no barrel files.** *Convention*, with one half that is load-bearing rather than tidy:
`lib/Config.spec.ts` recognises a test by `/\.spec\.tsx?$/`, so a file named `.test.ts` is scanned as
**production code** by the guard that keeps `process.env` in one place. That is why the four
`*.test.ts` files arriving from `main` had to be renamed rather than left alone. Folders are
kebab-case where a name needs two words; none does today, so that half has never been exercised.

**R9 — nothing that ships imports the test harness, and nothing under `lib/` imports `cli/`.**
*Enforced* by `lib/ImportDirection.spec.ts` rules 4 and 5, over `cli/` as well as `lib/`. Rule 5 used
to be a sentence in `lib/tooling/CLAUDE.md` and is an assertion now because something depends on it:
`eslint.config.js` lets `lib/tooling/dev/` import the `typescript` devDependency, and a shipped module
reaching in there would put a package that is not installed for users on `vkb`'s runtime path. The one
exception is `lib/tooling/Completion.spec.ts`, which reads the real `COMMAND_TABLE` instead of
scraping source text — a spec, and the reason `cli/Main.ts` runs nothing on import.

**R10 — every path the documentation names is repo-rooted, and exists.** Write
`lib/corpus/SourceLabels.ts`, not `SourceLabels.ts` and not `corpus/SourceLabels.ts`. *Enforced* by
`lib/DocumentedPaths.spec.ts`, which scans every `CLAUDE.md` at any depth, the browser assets, `py/`,
`skill/` recursively and this file, and fails on a name that resolves to nothing. It never guesses the
fix: proving the reference is a lie is mechanical, deciding whether to repoint it or restore the file
is not. A partially-rooted citation is a known gap that the guard sees from neither pattern, measured
and left open on purpose — noted beside `BARE_MODULE_NAME_PATTERN` — and the reason
this rule says "repo-rooted" is that the gap is the one place a stale path can still hide.
The pages under `docs/` follow the same rule in prose and backticks. A Markdown link *href* from a
`docs/` page may be relative, and then it must start with `../` for a source file
(`[<Module>.ts](../lib/<layer>/<Module>.ts)`) or `./` for a sibling page or an image
(`./images/<name>.png`): the guard resolves both against the page's own directory. A bare
`images/name.png`, or a `lib/…` tail inside a longer href, matches neither pattern and is silently
unchecked, so neither may be written.

## Map

- `vkb.ts` — the path `package.json`'s `bin` points at, and nothing else: a shebang and a call into
  `cli/Main.ts`. It keeps the name because `bin` names it.
- `cli/` — the command surface.
  - `Main.ts` — the whole dispatch: the argv split, the table lookup, the unknown-command path
    (message on stderr, help on stdout, exit 1) and the help itself. Importing it runs nothing,
    which is why `lib/tooling/Completion.spec.ts` can read the real lists instead of scraping source text.
  - `CommandTable.ts` — command name → a loader that `await import()`s that command's module and
    returns its handler. Laziness is the point: `vkb --help` no longer parses every command's
    import tree. Look the name up with `commandLoaderFor`, never with a bare index — an object
    literal inherits `Object.prototype`, so `vkb constructor` finds `Object` (truthy *and*
    callable). `CommandTable.spec.ts` pins both the refusal and that every loader resolves.
  - `arguments/ArgumentParser.ts` — `createArgumentParser(argv)` returns closures over one
    command's arguments; a command destructures them so its body reads as it always did. It
    imports nothing but its own option set, deliberately: that is what lets a test build one.
  - `arguments/OptionsWithValues.ts` — which options take the next argument as their value.
  - `arguments/CorpusPathArgument.ts` — `requireCorpusRelativePath`, kept out of the parser
    because it needs `DOCS` and so resolves a working directory at module load.
  - `HelpText.ts` — `helpText(settings)`. Takes its settings rather than importing them, so it has
    no imports at all and a test can render it hermetically.
  - one folder per command group: `config/`, `source/`, `artifacts/` (index),
    `glossary/` (glossary, acronym), `document/` (doc, extract, extract fill, render, diff),
    `card/`, `picture/` (picture fill, verify, packet), `search/` (search, context), `coverage/`,
    `lint/`, `copilot/`, `status/`,
    `worklist/` (new), `batch/` (batch prepare), `sync/`, `embed/`, `open/`.
  - `cli/picture/PictureCommand.ts` is `vkb picture fill | verify | packet`, and its subject is a
    **picture** rather than a document: the key is the sha256 a sidecar's `pictureRecords` state, so
    one diagram pasted into three decks is described once and the description is written into all
    three of their folders. Four things about it are the design. It looks a key up in
    `index/pictures.json` and then **confirms it against each named folder's own sidecar** before
    writing, because that file is a cache and the folders are the truth. It **refuses at exit 2**
    when the stored copies already disagree — two describers handed one picture is the one state the
    store cannot repair, and `--replace` is how a person settles it — where exit 1 is an unusable
    patch, a key nothing places, or the exact words a check judged NOT sound, each of which a
    fan-out may retry; over a missing or version-1 `index/pictures.json` all three subcommands say
    to run `vkb index` rather than that nothing places the key. It **drops** `verified` when the
    description or the legible text changed and keeps it on an idempotent re-fill — the rule
    `vkb card fill` once followed for its own record, and the only place in vkb that still keeps one,
    since a card is verified by nothing; `verify` is the only writer of that record, and
    never the describer's. And `packet` writes nothing: the crop's path, the record's kind and
    coverage, and each placement's own unit text, carried for legibility with the ground rule saying
    a description describes the picture and never its role in the document, and, for a key a check
    found unsound, the rejected reading with the checker's notes.
  - `cli/batch/BatchCommand.ts` is `vkb batch prepare <describe|verify-pictures|create>`:
    it reads the worklist through
    `cli/worklist/WorklistRecords.ts`'s own collection functions — never a second reading of the same
    state — builds each document's packet **parts** with `assembleCardPacketParts` from
    `cli/card/CardPacket.ts` and the batch's one shared block with `buildCardPacketShared`, and
    hands the lot to `lib/tooling/batch/GeneratedBatchWorkflow.ts` to be written into
    `.vkb/batches/<batch id>/`, with a `<stage>.workflow.js` **driver** beside them from
    `lib/tooling/batch/BatchDriverScript.ts`. The corpus reading is here and the emission is there, which is what
    keeps the emitter unit-testable with no working directory and what keeps `lib/` from importing
    `cli/`. Four things about it are the design. The **driver** is the path it tells the orchestrator
    to run, because a group closes on `GENERATED_SCRIPT_BYTE_BUDGET` as well as on the group size, so
    a batch is several scripts and running them one at a time costs a turn each while a group under
    the concurrency cap leaves most of the pool idle; the group scripts stay named in the manifest
    and individually runnable, which is how one group is redone. The driver is in the set
    `removeScriptsThisRunDidNotWrite` keeps — it is a `*.workflow.js` this run wrote, and leaving it
    out would have every prepare delete the file it had just written — and the manifest's
    `schemaVersion` is 6: 2 added the `driver` key, 3 dropped the card verify stage and
    `needsAPerson`, 4 added the picture stages, whose batches carry `pictures` where a card batch
    carries `documents`, and 5 moved no key at all — it marks what an earlier batch may *hold*: until
    2026-09-15 a card's stored authored prose — a stale or adopted card's, or a half-filled
    scaffold's — was embedded in the scripts, and the bump is
    what has `vkb update` step 4f delete those; 6 is the same kind of sweep, for scripts whose prompt
    still said `vkb glossary add` files a second meaning as a conflict, where its exit 2 now writes
    nothing.
    A run with nothing to prepare writes no manifest at
    all; `driver: null` is a `--json` fact, so one shape answers that flag on both paths. It still
    clears every earlier batch on that path — returning before the sweep left a runnable driver
    behind for as long as nothing needed writing — through `lib/tooling/PreparedBatches.ts`, which
    owns the manifest's `schemaVersion` so that `vkb update` step 4f can clear the batches an earlier
    vkb wrote without `lib/` importing `cli/`. That sweep is scoped to the **stage** being prepared:
    the three stages are prepared in sequence, so one over all of them would have each prepare delete
    the run before it.
    What is embedded is the **parts**, composed back
    into a packet inside the script by the rule `composeCardPacket` states and
    `skill/process-batch.workflow.js` mirrors token for token — embedding the composed strings cost
    one measured 20-document script 116 KB of document map carried in both views plus twenty copies
    each of the field contract and the corpus's conventions. A packet over
    `EMBEDDED_PACKET_LIMIT_BYTES` is **never truncated** — that one document keeps the fetch-based
    prompt and is named on stdout and in the manifest. And the two picture stages are two commands
    because the checking prompt is built around what the describing run stored, which does not exist
    until that run has ended; **a card has no such pair**, because nothing verifies a card any more —
    `vkb batch prepare verify` exits 1 with `CARDS_ARE_NOT_VERIFIED`, the sentence `vkb card verify`
    refuses with, and a `verify-…` batch directory an earlier vkb left is deleted by
    `vkb update` step 4f, since every agent in it would be told to run a command that only refuses.
    **Two of the three stages are keyed on a picture rather than on a document**, and everything about
    them follows from that: `preparePictureBatch` reads `collectPictureWork` (the same function
    `vkb new` prints from), builds each **describe** key's packet with `buildPicturePacketSection`
    from `cli/picture/PictureCommand.ts` — the command's own builder, so what an agent reads is the
    characters `vkb picture packet` prints, handed the index entry this command already holds rather
    than re-reading `index/pictures.json` per key — and groups the keys through
    `groupPicturesIntoScripts` on the same two bounds. **`verify-pictures` embeds no packet at all**:
    that prompt is the crop and the stored description by design, so a packet there was placement
    text no agent would read, counted against the script budget and closing groups early.
    Both picture stages' `nextSteps` run `vkb index` **before** the next prepare, because a stage
    selects on `index/pictures.json`'s `described`/`verified`/`unsound` flags and
    `vkb picture fill` does not move them; a checking run that reported an unsound verdict names a
    describe run next rather than `create`, which its driver decides at run time, and a
    `verify-pictures` prepare prints a line saying so. `--only` names a key or a label there rather
    than a relpath. The default
    group size is 320 rather than 20, because a picture script spawns one agent per
    `PICTURES_PER_DESCRIBER` (20) keys rather than one per item, so 320 is sixteen agents — the
    runtime's own concurrency ceiling — and a script of 20 would be one agent and one round trip.
    The stage sweep — `PreparedBatches.removeOtherBatchesOfStage` in
    `lib/tooling/PreparedBatches.ts`, which owns the name rule and the manifest version for both
    callers — matches that pattern's **capture** for equality rather than testing a prefix:
    `verify-pictures-…` starts with `verify-`, so a prefix test would have a `verify` sweep delete
    the picture batch beside it. It is scoped to the stage for a second reason as well: the three
    stages are prepared in sequence, so a sweep over all of them would have each prepare delete the
    run before it.
    The **page-describing stage is gone** from the card run with `pagesWorthDescribing` and the
    images-packet measurement — a picture is described once per key in a run of its own instead — so a
    document embeds every part of its packet or none at all. The packet's extraction section is the
    **join** — `fullTextOf`, which computes it in memory when `full.txt` is behind and writes nothing —
    so a card agent meets every stored picture description in place, and the glossary's used-here
    match scans the join without picture descriptions, reviewer comments or tracked deletions;
    `✘ MISSING` still keys on `text.txt`. A packet is embedded only when it fits **and**
    when the stored card holds no authored prose (`cardHoldsAuthoredProse`): a script under
    `.vkb/batches/` is readable by every agent of the batch and no deny rule covers it, so the packet
    of a card holding authored prose — a stale or adopted card, or a scaffold somebody half filled (a
    date, a status or a quality note written, or one of `purpose` and `keyPoints`) — is fetched at
    run time by its own writer, with a `fallbackReason` in the
    manifest and a count on stdout. A document with no extraction is not dispatched at all — `create`
    skips it with `reasonForMissingExtraction`'s words, and `vkb new` still lists it with the same
    reason appended to its row.
  - `open/OpenCommand.ts` is `vkb open [--port N] [--no-browser]`, the terminal half of the one local
    UI — `--no-browser` is for a person who opens the address themselves; **no agent starts this
    command**, and the `--no-open` agents started it with until 2026-09-12 is refused as an unknown
    option — and it builds the page before it opens a browser, so a page that does not build is a
    refused start rather than a blank tab. It holds the embedding model through `cli/embed/EmbeddingSession.ts`,
    the lifecycle it shares with `vkb embed serve`: it claims the model's slot, loads the child,
    publishes the `EmbeddingServerRecord` a `vkb search` or a `vkb coverage` in any terminal
    reuses, and releases it in a `finally` — or, when the slot is already held or being started, by
    `vkb embed serve` or by a `vkb open` on another corpus configured for the same model, it **reuses
    that holder** through `embedderReusingTheSlotHolder`, writing no record and removing none, and
    degrading per call the way a search does when that holder goes. When it holds the model it builds
    its `DensePort` **from the child it started** rather than through `embedderFor`'s record lookup,
    which would be this process reading a file it wrote to rediscover a port it is holding. Dense
    retrieval being unavailable —
    `embedding_model: none`, no `llama-server`, no GGUF, **or a GGUF that exists and will not
    load** — is one printed line and a lexically served corpus, never a refusal:
    `MissingRenderToolError`'s posture, one command over. The last of those four is the only one no
    pre-check can answer, and `holdEmbeddingModel` returns it as `load-failed` — the
    `embedding-failed` fallback — rather than throwing; and the two-stage stop is registered on
    SIGINT **and** SIGTERM **before** the claim and the spawn, so a signal inside the load window
    runs the same unwind rather than the default kill. The in-process operations that embed — a
    rebuild, a sync, a label commit — are handed the same embedder, for the same reason. The routes are not
    here; they are `lib/ui/server/OpenServer.ts`, and what each runs is `cli/open/OpenOperations.ts`,
    injected because `lib/` may not import `cli/`. What it reports about the *store* is not its own
    either: `denseStoreStateFor` is shared with `vkb search`, and
    `cli/open/OpenCommand.denseStore.spec.ts` pins that the two say the same word about it —
    hard-coding `store-missing` here is how a reader whose store had merely fallen behind was told
    to build one that was sitting right there. `cli/open/SourcePathRedaction.ts` is the other thing
    this command hands the server: `createSourcePathRedactor()` is passed as `startOpenServer`'s
    `redactText`, so a source path (`lib/corpus/Source.ts`) that a mirror or filesystem error quotes
    never reaches the operation log or a refusal's message the page shows — it re-reads
    `currentSources()` on every call, since a source can be added from the Sources tab mid-session.
  - `coverage/CoverageCommand.ts` is `vkb coverage [<file>] [--en <file>] [--nl <file>]`: a draft —
    or the same draft once per language, read as one draft whose every section is asked in each — read
    as a set of queries, which makes it the one command that takes a path **inside `<output_dir>`**.
    Two refusals are this file's rather than the library's, because both are about what was typed: a
    language flag given twice, and two versions that are one file by real path — either would leave a
    reader believing both languages had been checked. Pairing, the per-language rankings and the
    one-language refusal are `lib/knowledge/search/Coverage.ts`'s. Its data half, `coverageReport`,
    is what `vkb open`'s Coverage tab asks, over one pasted version with no language — the page asks
    in one language, as its search box does. Two things about it are
    the design rather than the implementation. The file is a **query, never a source** — every
    candidate is materialised out of the BM25 index, which has never held anything under the output
    directory, so a deliverable can neither cite itself nor find the one written beside it, and
    `cli/coverage/CoverageCommand.spec.ts` is where that is asserted because the library module
    opens no file at all. And `--not-near` is **refused without `--category`**: unscoped it names
    most of a 250-document corpus on any draft, which reads as a defect in the draft and is a fact
    about the corpus. The ranking, the sections and the citation rule are
    `lib/knowledge/search/Coverage.ts`; what is here is arguments, one file read and the printing —
    plus the closing line saying the rows are candidates and not findings, which is the sentence
    that keeps the command inside the rule that vkb authors no interpretation.
  - `embed/EmbedCommand.ts` is `vkb embed install`, `vkb embed status` and `vkb embed serve`, and the first is the
    **only network action in the tool**: every embedding server `lib/content/Embedding.ts` starts
    carries `--offline`, so a model that is not on disk is a reported fact rather than a download
    during a search. It downloads a URL pinned to a Hugging Face revision hash, refuses anything
    whose SHA-256 is not the one the model table records, and leaves neither the file nor a partial
    behind on a mismatch — a wrong GGUF loads and embeds perfectly happily, which is why the refusal
    rather than the download is what `cli/embed/EmbedCommand.spec.ts` pins. `status` reads and
    probes; like every reader it never writes a server record, and reports a stale one instead of
    deleting it. `serve` holds the corpus's model open until Ctrl-C or SIGTERM with no web server, no
    page and no token — **the process an agent starts**, once, in the background — through
    `cli/embed/EmbeddingSession.ts`, and its exit codes are stated on `embedServeCommand`: 0 for
    nothing to serve or a model already served or being started on this machine, 1 for a model this
    machine cannot serve or a model child that died on its own, 130/143 after a stop. **Neither `install` nor `status` requires a working
    directory** (`serve` does, only to learn which model its corpus configures), and the `requireConfig()` that
    used to open the dispatch is gone: a GGUF lives beside the private per-project config, so it is
    machine state several corpora share, and `setup.sh` step 5 offers the download before any corpus
    exists — the one command a fresh machine needs must not refuse until a corpus has been created.
    What a corpus still decides is read through `HAS_CONFIG` rather than through the defaults spread:
    outside one, an unnamed `install` falls back to this build's default and `status` prints **no**
    configured-model line at all, because `none` there would report a decision nobody was asked to
    make.
  - `sync/SyncCommand.ts` is the whole `vkb sync` run — mirror, classify (`py/sync.py`), extract,
    pre-render, follow renames, scaffold, enforce labels, rebuild index → INDEX.md. Its
    `runSync` is deliberately one long function and is scheduled to be split in its own commit;
    do not fold that into an unrelated change. `--mirror-only` returns straight after step 1 —
    before the empty-mount refusal, which reads the manifest — so `vkb init`'s flow can mirror,
    let a person label the copy in the browser, and only then run a full sync, and a document
    somebody is about to ignore is never extracted, pre-rendered, carded or embedded.
  - `worklist/NewCommand.ts` is the command: the human-readable listing and the `--done` gate.
    `worklist/WorklistRecords.ts` is the row shapes, the state-derived collections *both* renderings
    walk, and the `--json` projection. The split follows the seam the group already had — only one
    of the two renderings is a published contract, and it is the one with a `schemaVersion`, now **4**:
    3 for `fullTextPath` on every document row and the two picture collections, 4 for
    `documentsNeedingACard`.
    `collectPictureWork` is the one of those collections that is **not keyed on a document**:
    `picturesAwaitingDescription` and `picturesAwaitingVerification` are one row per picture KEY,
    because one chart in three decks is one description stored in all three folders and a listing per
    document would order the same read three times. It reads `index/pictures.json` as the cache it is
    — absent or stale means two empty lists, never a rebuild — and asks each folder's own sidecar
    whether a key is eligible **anywhere**, through `eligiblePictureKeysOf`; a chart that is an
    ornament on the title slide and the whole of slide 7 is still worth a reader. A key whose
    description a check found **unsound** goes back into `picturesAwaitingDescription` unfiltered by
    the floor or the furniture rule, as the verification list is unfiltered, because the rejected
    reading is spliced wherever the key appears; its packet carries that reading under `REJECTED`
    with the checker's notes. `--done` refuses
    over either list, on the card lint's own terms: a picture nobody read is a claim the corpus is
    missing, and a description nobody checked is a draft.
    `collectMissingCards` (`lib/knowledge/card/MissingCards.ts`, in the card feature because
    `lib/publish/catalog/KbIndex.ts` counts the same thing and `lib/` may not import `cli/`) names
    every in-scope document with **no card at all**, whatever the checkpoint says — a folder ignored
    and readmitted comes back with no event to name it — as `documentsNeedingACard`, the key that
    moved the version to 4, since a consumer without it decides no document needs a card. A document
    whose own card will not load is not in it — that is `card-unreadable`, counted once — and while
    any card will not load, every row's reason says scaffolding is blocked and names the file.
    `cli/status/StatusCommand.ts` counts that list's rows and `collectCardsNeedingProse`'s for its
    "Cards awaiting prose" figures, and `INDEX.md`, `vkb index` and `vkb sync` count by the same
    rule, so every figure is one count, in scope only.
  - `search/SearchCommand.ts` prints through `hybridSearch`, which answers through `searchMany` when
    there is no dense side, so `--also` (repeatable) is a list of queries rather than a second code
    path. **Dense retrieval is fused in by default since 2026-09-17** (the measurement is in
    `docs/dense-retrieval.md`), so the three flags name the departures and are refused in pairs
    rather than resolved by precedence: `--lexical` leaves the model out, `--embedding-only` leaves
    BM25 out, and `--hybrid` asks for what already holds — accepted, moving no hit, and still meaning
    one thing, that the reader named the model, so the `disabled` fallback prints its notice where
    the default keeps quiet about it. That silence is `disabled`'s alone: a corpus that never set
    `embedding_model` is in no state anybody has to clear, while `--json` carries
    `fallback: "disabled"` regardless, and every other fallback state prints its one stderr line with
    the remedy. A corpus that opted out pays nothing for the default — `densePortFor` answers
    `disabled` before it opens a file. It **reads** the compiled glossary table and never
    compiles one — `readExpansionTableIfCurrent`, plus one stderr line naming `vkb index` when the
    corpus has a glossary whose table is stale — because a query writes nothing (see the frozen
    working directory in the design invariants). It owns the two things a reader sees and no library
    decides: the `expanded "<q>":` line, grouped by the query word each addition came from, and the
    `#N` + `matched:` spelling of a fused hit, which has no score at all. It takes a phrasing per
    language — `--en`/`--nl`, one flag per `LANGUAGE_CODES` entry, repeatable, the positional
    optional once one is given — and tags each on that line (`matched: klanttevredenheid [nl],
    customer satisfaction [en]`); `cli/search/SearchCommand.languages.spec.ts` pins the refusals, the
    order and the line. **It prints no card prose**: a hit whose best chunk is a card names its
    document with `(matched on its summary)` and no snippet (`matchedOnItsSummary` in
    `search/SearchHit.ts`), and no hit carries a card path — card prose can mislead an agent, so the
    card ranks the document and the reader opens the document's own text. The one thing that rule
    lets through is `matchedKeyPointAnchors`, and it is **`--json` only**: the anchors the matched key
    points cite are the document's own unit names rather than card prose, so an agent holding nothing
    but the hit learns where to open it, while a person reading `(matched on its summary)` has the
    corpus in front of them and nothing printed through `SearchHit.ts` reads the field.
  - `card/CardCommand.ts` is `vkb card new|fill|packet|move`. `vkb card verify` is still recognised
    and exits 1 with `CARDS_ARE_NOT_VERIFIED`: a card is a search signal, and nothing verifies it.
    `card fill --restamp` refuses, exit 1 with nothing written, while a source of a format vkb
    extracts (an image included) has no extraction — a restamp claims a re-read, and there was nothing
    to re-read — and stamps with one stderr line when the fill changed neither `purpose` nor
    `keyPoints`; `language` is stored in `normalizeLanguageTag`'s spelling. Nothing is written about
    whether the card is still a scaffold: schema v3 retired that field, and `isStubCard` is asked
    where the answer is used. A bare `status` string naming the value the card already holds is still
    a no-op, protecting the reader-facing `text`; a bare **`date`** is a no-op on wider terms — the
    stored text already **says** it, equal, or occurring in it on **token boundaries** (a
    non-alphanumeric character or the text's edge on each side, Unicode-aware because a date is
    written in the corpus's own language) — because `date.text` is
    the whole field since v3 and is routinely a value with the reason for it beside it
    (`"2026-06-25 — de eerste dia noemt de datum"`), which 66 live cards carry, while the packet
    and the guide both offer the bare form, so a re-read with nothing new to say re-sends the value
    alone and letting that replace the sentence deleted the argument for the date in a corpus with no
    version control. `''` is exempt from the containment test — it is a substring of every text, and
    the only way a reader withdraws a date. A raw `includes` was the first rule and dropped real
    corrections: `2026-1` "already said" by a stored `2026-11`, so no bare string could ever narrow a
    date. What the boundary rule keeps as a no-op on purpose is a **coarser** date the stored text
    really does state — `2026-06` inside `2026-06-25 (property date…)` — because that is a re-send far
    more often than a coarsening and the reader's richer text wins. The stated limit is that a date
    spelled another way (`"25 juni 2026"` against `"2026-06-25"`)
    does replace: nothing has parsed a date since v3 retired the grammar, so no rule here can
    recognise one spelling in another. **The object form `{"text": …}` replaces unconditionally**,
    narrowing included, being compared against nothing — and the printed line says so
    (`date left as it stood — the card already says it; send {"text": …} to replace`), since a writer
    told only what was not done learns nothing about how to do it. The bare-string line reports each field's own outcome, because
    one parenthetical over both said "unchanged where the value already stood" of a field that had
    just been written. `vkb card new` prints
    `Title: <stem> (the filename stem — …)` where a `Type:` line used to be.
    `cli/card/CardCommand.fill.spec.ts` pins all of it.
    `card fill` reports a patch naming a retired field in **two groups**, because one sentence cannot
    cover both kinds: the nine that held prose get the line saying the people and decisions that
    matter belong in `keyPoints` and that a picture is described through `vkb picture fill`, while
    `type` and `scaffold` — which never held a word anybody wrote — each get the one line an agent is
    owed, where the answer comes from now that no card stores it (the kind of document from the path,
    the scaffold question from the prose). The prose-bearing group is whatever `RETIRED_CARD_FIELDS`
    holds that the two-name table does not, so a field retired later cannot fall between them and be
    reported as something the manifest derives; `images` is one of those names now, so
    the suite that checked what a patch was allowed to say about a picture went with the field — a
    picture is described once per picture through `vkb picture fill`, and
    `cli/picture/PictureCommand.spec.ts` is where that is pinned.
  - `document/DocumentCommand.ts` is `vkb doc`, and it is **facts only** unless asked: manifest
    metadata, history, rating and the card's *path*. `--card` renders the card for a person and
    `--card --json` returns it as stored in the envelope `--json` used to have, now at `schemaVersion` 4;
    plain `--json` is the facts at `schemaVersion` 2. An agent never passes `--card`.
  - six modules exist because **two or more unrelated commands each need them**, and a second copy
    is how two commands drift apart: `search/SearchHit.ts` (search + acronym + coverage),
    `document/EnrichmentReport.ts` (sync + extract —
    sharing not only the pass but the words it reports in), `document/ProgressLine.ts` (the one
    rewritten `  [123/574] <path>` line, written by both halves of a long run — the extraction,
    streamed from `py/extract.py`, and the sidecar-finishing pass beside it — so that one `vkb sync`
    says where it is in one voice rather than two; on **stderr**, and only when stderr is a
    terminal, because `\r` is an instruction a file does not honour and 574 documents of it measured
    41 872 characters on one line), `status/CorpusNotices.ts` (the seven
    notices a run reports but never acts on — extraction gap, unread images, outdated extractions,
    dense-index state, language suggestion, glossary candidates, possible move + edit: sync prints
    all seven, status prints the first five, lint prints the gap, new prints the last two; the
    dense one is silent on every corpus that has not set `embedding_model`, which is every corpus by
    default), `lint/FindingsReport.ts`
    (the one findings block and, the part that actually has to agree, the **exit code** a CI script
    reads: lint and new both print through it — there were two blocks, cards and the graph check,
    and the graph half went when the graph did, which is also why `vkb new --done` now gates on the
    card lint alone), and `embed/EmbeddingSession.ts` (embed serve + open — how the embedding model
    is held: the capability check, the two-stage stop on SIGINT and SIGTERM, the slot claimed by
    exclusive create before the spawn and the record released only by its owner; two holders with
    two copies would be two answers to who owns the record, which is the bug the shared one closed).
    Each of the six lives in the folder of the command whose *vocabulary* it speaks, and the other
    commands import sideways into it — deliberately, because every one of them writes to stdout, and
    moving them to a folder named after a layer would file them by the least interesting thing about
    them. The line that sends a shared module the other way, into `lib/`, is the same one that
    decides what is CLI code at all: `lib/corpus/PendingDocuments.ts` (new, glossary scan --pending
    and batch prepare)
    prints nothing and is a pure reduction over `corpus/Changelog.ts`'s events, so it is not here.
    `worklist/DocumentRowFacts.ts` holds the `vkb new --json` contract's per-document facts, which
    `vkb doc` shows to a person from the same source — named for the row because
    `lib/publish/copilot/Facts.ts` owns the name `DocumentFacts` for an unrelated set of them.
- `lib/` — one folder per layer, one module per concern. `lib/Config.ts`, `lib/Config.spec.ts` and
  four cross-cutting
  suites are all that is left flat; everything else lives under one of ten layer folders, nine of
  which carry their own CLAUDE.md — `lib/constants/` is the one that does not, because a folder of
  literals with no imports has no editing rule a Map bullet cannot carry. Two more sit a level
  down — `lib/corpus/label/` and `lib/publish/copilot/` — which is how the count reaches eleven.
  Load-bearing ones:
  - `platform/` — OS differences and where things are; **its own CLAUDE.md**. `ToolRoot.ts` holds
    `TOOL_ROOT` and `LIB_ROOT`, found by walking up to the directory holding `vkb.ts` and
    `package.json` — never count `..` to reach the checkout; that breaks silently, and
    `lib/platform/ToolRoot.spec.ts` walking from eight directories — the deepest four levels down, each asserted
    to exist so the walk from it means something — is what proves the walk is depth-independent. The
    assertion that a *move* changed nothing is the one that reaches back through `LIB_ROOT` for a
    file it must find.
    `Paths.ts` is working-directory discovery and every derived path: `CORPUS_CONFIG` is the
    corpus's own `.vkb/config.json` over `DEFAULTS`, and its type says so (`VkbConfig & typeof
    DEFAULTS`) because a key stated as `null` is dropped before the spread — so no reader needs a
    `!` or a repeated fallback to reach a directory name; `lib/platform/CorpusConfig.ts` reads and
    **writes** that same file, which is why it sits beside `Paths.ts` rather than flat in `lib/` —
    one concern, two halves, and a reader looking for the writer should find it where the reader is.
    Neither module knows what a source *is* any more: `SOURCES` and the four functions that spoke
    `SourceEntry` are `lib/corpus/ConfiguredSources.ts` and `lib/corpus/SourcePlan.ts`, and the
    `source_root` key `vkb config set` accepts is routed to the latter by
    `cli/config/ConfigCommand.ts` rather than handled inside `setConfigValue`.
    `lib/platform/ExtractionLayout.ts` is **one document, one folder** and the only module that knows
    how that folder is named or what is in it: `EXTRACTION_ROOT` (the tree's boundary, for what treats
    the tree as a whole — the sweep's prune root, `vkb update`'s migration, the "has anything been
    extracted at all" check, the directory a message or `vkb new --json` names — and joining onto it
    is what the guard refuses), the basenames `text.txt` / `meta.json` / `full.txt` / `pictures` / `pages`,
    `PREVIOUS_EXTRACTION_PATTERN` + `previousExtractionBasenameFor`, the three folder forms
    (`extractionFolderFor`, the containment-checked `containedExtractionFolderFor`, the
    knowledge-base-relative one) and `walkExtractionFolders`, the one walk of the tree. It is in this
    layer because two layers need the folder and neither may import the other — the label sweep in
    `lib/corpus/label/LabelEnforcement.ts` deletes it, `lib/content/Render.ts` writes pages into it —
    and because a walk that yields paths and opens no file is a fact about where things are.
    `lib/platform/ExtractionLayout.spec.ts` is the **guard**: read through the TypeScript parser, no module but
    `lib/platform/Paths.ts` and this one may name `EXTRACTED` or `RENDERED`, and none but those two
    may write `_extracted` or `_rendered` as a string literal under `lib/`, `cli/` or
    `skill/process-batch.workflow.js` — with two exemptions whose counts are asserted in both
    directions (`lib/tooling/Init.ts` creates the tree for a corpus that does not exist yet,
    `lib/tooling/Update.ts` names the tree its migration retires). What it replaced is the reason it
    exists: two trees, four name patterns, six independent walks and a dozen hand-joined paths.
    `Platform.ts` is every Windows/macOS/Linux branch there is, `ProjectId.ts` the name a working
    directory gets in `~/.vkb/`, `Prompt.ts` the question reader.
    `lib/platform/AtomicFile.ts` is `writeFileAtomically`: temp file beside the target, fsync,
    rename. It is `lib/knowledge/glossary/GlossaryWrite.ts`'s replacement promoted here when
    `bm25.json`, `index/expansion.json`, the dense store's three files and the two HTML pages vkb
    generated until 2026-09-11 all came to need the same guarantee (a card has used it too since
    2026-09-15) — `Bun.write` truncates the target
    first, so a reader during a sync sees a file that is momentarily short, and `vkb open`, a reader
    that lives for a session, makes that likely rather than theoretical. It is here and **not** in `lib/utils/`, on that folder's own bar: it opens, stats,
    syncs and renames real files, so it is not pure and never could be, and it knows nothing about a
    corpus — the caller supplies the path.
  - `constants/` — literal values with **zero imports**, so any module may reach them without
    creating an edge; that is the whole point, and a file here that grows an import has stopped
    being one of these. `CorpusDefaults.ts` (`VkbConfig` + `DEFAULTS` — the type lives with the
    value it types, or the value would need an import), `WorkingDirectoryFiles.ts` (the reserved
    basenames, the retired ones `vkb update` migrates, and the operating system's metadata files —
    `.DS_Store` and kin — that the mirror never copies and `vkb update` never reports as orphans), `Category.ts` (`ROOT_CATEGORY`).
    **Cross-feature only**: a constant that is part of one feature's contract stays with that
    feature — `EXTRACTOR_VERSION` with the sidecar, `CARD_FILE_EXTENSION` with cards.
    The sidecar's suffix used to be the line between those two rules, in a constants module of its
    own (named for the sidecar, and spelled here without its extension because
    `lib/DocumentedPaths.spec.ts` reads any `<Name>.ts` as a claim about a module that exists):
    its *meaning* stayed in `lib/content/extraction/ExtractionMeta.ts` beside `EXTRACTOR_VERSION`
    while its *name* was needed by `lib/corpus/label/LabelEnforcement.ts` to recognise a derived
    file, and reaching it through `ExtractionMeta.ts` made `lib/corpus` import the whole schema for
    ten characters. The file is gone: the sidecar is a **basename inside a document's own folder**
    now, so its name is one of the basenames `lib/platform/ExtractionLayout.ts` owns, and the sweep
    that needed it deletes the folder rather than recognising a file.
  - `utils/` — pure functions **more than one feature** needs, one exported object per file
    (`TemplateUtil.substituteTemplate`), unit-tested beside itself;
    **its own CLAUDE.md**,
    which carries the promotion bar and the rejections. A util may import `constants/` or nothing:
    every feature imports utils, so an edge back out is a cycle. That is why `toPosixPath` is
    **not** here despite being the most widely shared pure function in the tool — see the
    `lib/platform/CLAUDE.md` note on `IS_WINDOWS`.
  - a feature's own `util/` folder is a **different thing** and is not this one. `lib/utils/` is the
    global leaf; `lib/knowledge/search/util/`,
    `lib/content/extraction/util/`, `lib/publish/copilot/util/` and `lib/ui/server/util/` are one
    feature's busywork lifted out of it into pure tested functions, reached by that feature alone,
    and free to import whatever their feature may import. `lib/corpus/util/` is the same kind of
    folder one rung higher: `LabelKeyUtil.ts` began under `lib/corpus/label/` and moved when
    `lib/corpus/SourceLabels.ts` came to need it, because a feature's `util/` is not reachable from
    the folder above it. The promotion ladder is: a step of the
    feature's own logic stays in the feature; mechanics with one caller go to the feature's `util/`;
    something a **second** feature needs goes to the level above both — `lib/corpus/util/`, or
    `lib/utils/`, or `lib/constants/` when it is only a literal. Caller count is not the test at the
    first step and is the whole test at the second, and it decides demotions too: `lib/knowledge/`
    had a shared leaf of its own until 2026-09-08, and it went when the count of features needing
    either of its two modules fell to one and zero; `LocalSessionUtil` left `lib/utils/` for
    `lib/ui/server/util/` on 2026-09-11 on the same count.
  - There is no `@types/` folder any more, and this line is here so nobody re-creates one. Its last
    tenant was the graph-fragment model on that same shared leaf, the shape
    `lib/knowledge/card/` and the graph feature both spoke, and it went with the graph — so the
    folder is not merely empty, it has no candidate. What it bought was a path segment reading
    "types only" in every import line, which is spelling rather than structure; a shape two features
    share belongs on the leaf they already share, and a shape that lives inside a module which also
    *validates* it stays there regardless, because extracting it is a code change.
  - `lib/Config.ts` — **the one place `process.env` is read.** `CONFIG` is the environment bridge:
    seven variables, each behind a getter (not a snapshot — `lib/tooling/Fixture.ts` reads its override per
    call so a test can redirect it in-process). `Config.spec.ts` fails on a read anywhere else, which
    is why `VKB_TEST_SKIP_RENDERING` has its getter here — `CONFIG.testSkipRendering` — and not
    an environment read inside `lib/pipeline/ExtractPass.ts`, which is where its value is applied.
  - `corpus/` — the mirrored working copy, its ledgers, and what is in scope; **its own CLAUDE.md**.
    `Manifest.ts`, `Mirror.ts`, `Changelog.ts` are sync's bookkeeping (fingerprinting itself is
    `py/sync.py`); `DeletedContentSurvival.ts` is the one question the destructive step asks the
    corpus rather than the classification — whether a "deleted" document's bytes are still in the
    working copy under another name — and it reads files and decides nothing, the caller saying what
    is about to be swept and what a card already reads; `PendingDocuments.ts` collapses one document's whole event chain since the review
    checkpoint into a single row, the merge `vkb new`, `vkb glossary scan --pending` and
    `vkb batch prepare` must make identically; `SourceMirror.ts` reaches a source and populates its copy, and holds the three
    functions a new source *kind* has to handle (`sourceIsReachable`, `mountDirectoryFor`,
    `mirrorSource`) — a folder and an org chart today; `Source.ts` is the private source config,
    which lives outside the working directory on purpose; `Orgchart.ts` is everything vkb does with
    an org chart — check that the tool can read the file before `vkb source add` attaches it, copy
    it by content hash to `<kb_dir>/orgcharts/<mount>/`, describe the snapshot, run the org tool's
    person lookup — and never parsing it. `SourceLabels.ts` is **the scope decision every
    other subsystem asks** — `.vkb/labels.json`, resolution exact → nearest labeled ancestor → mode
    default, `sourceLabelsFingerprint`, and `migrateLabelsForRenames` + `storedLabelKeyFor` +
    `LabelMigration`, which are how a document's label follows the document when sync reports a
    rename. It is flat rather than in `corpus/label/` because
    `Changelog.ts` one folder up asks it too, and a parent reaching into its own child was the last
    such edge in `lib/`; what kept it down there was the *sweep*, which opens cards, and the sweep
    stayed behind. `corpus/util/LabelKeyUtil.ts` is how a label key is spelled and how two are
    ordered — at the layer's `util/` and not the feature's, because both halves of that split need
    it. `corpus/label/` is the rest of the label feature — `LabelEnforcement.ts` (the sweep that
    deletes an ignored document's cards, extractions and renderings, and exports
    `pruneDirectoriesEmptiedBySweep` for the directories it empties), `server/LabelRoutes.ts` (the
    three routes `vkb open` mounts under `/api/labels/`) and `LabelPayloads.ts` (their wire shapes,
    importing nothing so the page's browser project can compile them); **its own CLAUDE.md**.
    `ConfiguredSources.ts` is `SOURCES`, the source list resolved once at module load, beside
    `currentSources()`, the same list read fresh on every call for a process that outlives a source
    change — which `vkb open` is — and
    `SourcePlan.ts` is what may be mirrored and how the sources are changed — `validateMirrorPlan`,
    whose containment questions are answered by the **filesystem** and not by the two spellings
    (`isInsideOnThisFilesystem`, `lib/platform/CorpusConfig.ts`), `refuseRootMountOverNamedMounts`,
    `setSourceRoot`, `setSources`.
    Layering note, and it is the *absence* of one now: **`lib/platform/` imports nothing in this
    folder.** It used to, and three documents including this one justified it with the same sentence
    — mount names are path segments, so a corpus's derived paths cannot be computed without knowing
    what it draws from. The sentence was false. `SOURCES` occurred in `platform/Paths.ts` exactly
    once, in its own definition; no path derived there read it, and `mountDirectoryOf` — the one
    function that turns a mount into a path — takes the mount as a plain string. So `SOURCES` came
    here, and with it the four functions of `platform/CorpusConfig.ts` that typed a `SourceEntry` or
    read the manifest. What stayed in `platform/` takes plain strings and knows nothing about a
    corpus. `deriveProjectId` had crossed the same edge and left earlier, to `platform/ProjectId.ts`.
    `lib/ImportDirection.spec.ts` no longer allowlists the pair, so the next one fails.
  - `content/` — what a document *becomes* once vkb has it: its extraction, the sidecar describing
    that extraction, the anchors a citation names, and the language it is written in; **its own
    CLAUDE.md**, which also covers the two subfolders. `Render.ts` is the converter chain (document →
    PDF → one PNG per page), and `Embedding.ts` is the other external tool of the same shape: the
    model table, `llama-server` discovery, and the short-lived server a consumer borrows an
    `Embedder` from. Pooling, the prefixes a model was trained with and how much of a passage fits
    are facts about **text**, so everything that ranks sits above this layer and takes an `Embedder`
    rather than a server. `lib/content/language/` is `Language.ts` (`LANGUAGE_PACKS`), `Detect.ts`
    (suggestion-only detection) and `Tokenize.ts` — the one tokenizer, which is here rather than with
    search because `lib/content/extraction/Text.ts` calls it and search must not be imported
    downward. `lib/content/extraction/` is `ExtractionMeta.ts` (the
    `meta.json` sidecar inside a document's folder: the TypeScript half of a contract whose other half is
    `py/extract.py` — Python owns `anchors`/`units`/`tables`, this side owns `language` and `render`,
    and `EXTRACTOR_VERSION` is written in both and pinned by
    `lib/content/extraction/ExtractionMeta.spec.ts`; it also holds `PictureRecord` and `readPictureRecord`, the one place a
    v12 record's three fields become v13's seven. It holds **no digest of either text** any more:
    `extractionDigestOf` was what a card's `verified.extractionSha256` keyed on and went with card
    verification, and `fullTextDigestOf` — over the join with every fence line excluded, so a verdict
    word or a furniture flip moved nothing — was added for that same record to key on instead and
    never got a production reader, so it went with it rather than staying as a function the tool
    computes for nobody. The lazy import into `FullText.ts` that kept the pair from closing a cycle
    went too),
    `Anchors.ts` (the anchor contract every
    citation check reads through), `ExtractionFiles.ts` (whether a document has an extraction — one
    line, called from six modules — and `containedExtractionAbsolutePathFor`, the containment-checked join
    `ImageReading.ts` routes through, which answers null for a path that would leave `_extracted/`),
    `Text.ts` (the chunker),
    `Context.ts`, `Diff.ts` and `ImageReading.ts`.
    Two of them are this layer's picture half. `PictureStore.ts` is `pictures/<key>.json` — what an
    agent wrote about one picture, plus the folder-level operations over it: the patch validation,
    `readDescription` / `writeDescription` / `listDescriptions` / `descriptionsOf`, the twelve-hex
    label (`pictureLabelOf`, `pictureLabelsOf`), `pictureRecordsOf`, and the listing rule
    `describeEligibilityOf` + `eligiblePictureKeysOf`, which is the TypeScript copy of
    `py/pictures.py`'s decision table and is held against it behaviourally by
    `PictureStore.pythonAgreement.spec.ts`. `FullText.ts` is **the join**: `joinFullText` (pure, over
    a string, a parsed sidecar and a map of descriptions), `fullTextOfFolder` / `fullTextOf` /
    `fullTextStructureOf`, `writeFullText` / `writeFullTextForEveryDocument`, `unitTextOfExtraction`,
    and `FENCE_LINE_PATTERN`, the fence **three** modules have to agree about —
    a binding now to `lib/content/extraction/util/FenceLineUtil.ts`, because the third reader is
    `PictureStore.ts`, which `FullText.ts` imports and so cannot import back. It is a
    pure function of the folder and of nothing else — `index/pictures.json` is deliberately not an
    input — so a reader that finds `full.txt` absent or stale computes it in memory and writes
    nothing, which is how the frozen working directory survives an artifact every command needs.
    `lib/pipeline/ExtractPass.ts` — the pass `vkb sync` and `vkb extract` share — deliberately stays outside:
    it *runs* the stage rather than describing what a document is, and belongs with the pipeline.
  - `knowledge/` — what the corpus is *understood* to say, and every check that the understanding
    still holds: the cards a reader writes, the search index over them and the documents, the
    glossary, and the card lint; **its own CLAUDE.md**, which also covers
    `card/`, `search/`, `glossary/` and `lint/`. `lib/knowledge/card/` is the JSON card, schema v3 —
    `CardSchema.ts` (shape + validation, and `RETIRED_CARD_FIELDS` + `RETIRED_CARD_SUBFIELDS`, the
    eleven names and two subfield names a card no longer has; see the Facts section),
    `CardAnchorCitations.ts` (how a card cites a numbered anchor, and whether the citation resolves in
    the document's own units — the one recogniser, read by the lint wide and by `CardRender.ts`
    resolved on the way into the index, importing nothing so neither reaches the other; the anchor
    universe is a structurally typed parameter for that reason), `CardIo.ts` (read/write, and the one
    place those names are
    dropped — `loadCard` on the way in, `saveCard` on the way out, which writes through
    `writeFileAtomically`; pinned by
    `lib/knowledge/card/CardIo.spec.ts`), `Card.ts` (scaffolding,
    `sourceVersion` semantics, and the deleted-document sweep `cardsWhoseDocumentsHaveAllLeft` +
    `deletedDocumentsNoCardNames` + `removeExtractionArtifactsOf`, pinned by
    `lib/knowledge/card/Card.deletedSource.spec.ts`, beside `documentsSharingAnExtractionFolderWith` —
    which names the filesystem folds into one extraction folder, asked of it by device and inode —
    and `retireCardWrittenForAnEarlierDocument`, which takes a card off a path that now holds a
    different document), `CardRender.ts`
    (Markdown/searchable text from a card),
    `CardFiles.ts` (the one summaries-tree walk), and `MissingCards.ts` (which in-scope documents lack a
    readable card — the one rule `vkb new`, `vkb status`, `vkb index` and `INDEX.md` count by, with an
    unreadable card counted once, as the lint error, and named as what blocks scaffolding).
    `lib/knowledge/search/Bm25.ts` indexes the chunks
    `lib/content/extraction/Text.ts` cuts and the tokens `lib/content/language/Tokenize.ts` emits,
    and holds `search`, `searchMany` and `capChunksPerDocument`;
    `lib/knowledge/search/ExpansionTableFile.ts` owns `index/expansion.json` (read and write only —
    compiling it is a stage, `lib/pipeline/ExpansionTable.ts`);
    `lib/knowledge/search/DenseIndexFile.ts` owns `index/dense.json`, `index/dense.vec` and
    `index/dense.scale` on the same terms (`readDenseIndexIfCurrent`, `denseNeighbours`,
    `denseIndexCoverage` — producing the vectors is a stage, `lib/pipeline/DenseIndex.ts`), with
    `lib/knowledge/search/util/VectorUtil.ts` holding its arithmetic.
    `lib/knowledge/search/Hybrid.ts` is the ranking `vkb search` prints — dense retrieval
    as **one more ranked list**, built from `scoreQuery`, `capChunksPerDocument` and
    `RankFusionUtil`, so with no dense side it *calls* `searchMany` and adds one field and
    `--lexical` — the un-flagged command until fusion became the default on 2026-09-17 — is
    byte-identical to what it printed before the module existed; `densePortFor`
    is the one thing in it that touches a store or a server, and it never builds either.
    `embeddingOnly` is `vkb search --embedding-only`, the dense list with the BM25 lists left out
    (`ranking: 'dense'`, BM25 not scored at all): the module still answers lexically without a dense
    side, and `cli/search/SearchCommand.ts` refuses that answer at exit 1 with nothing on stdout
    rather than narrating it, since "only" was asked for — the one flag that turns a fallback
    into a refusal, and it contradicts `--lexical` and `--hybrid` alike. Its
    `queryLanguages` tag each phrasing with the language it was asked in, and what a tag buys is the
    per-language reservation in `lib/knowledge/search/Bm25.ts` (`reservedDocumentsPerLanguage`,
    `DOCUMENTS_RESERVED_PER_LANGUAGE`), shared by both rankers; every hit on either path is built by
    the one `hitFromChunk` there, so the two cannot carry different fields.
    `lib/knowledge/search/Coverage.ts` is `vkb coverage` — a draft read as a set of queries — and it
    takes the draft **as a string** and opens no file, which is what makes "the draft is a query,
    never a source" a property rather than a promise; its segmentation, citation matching and tf-idf
    term selection are `lib/knowledge/search/util/DraftSegmentUtil.ts`. And
    `lib/knowledge/search/util/QueryExpansionUtil.ts` (which additions a query may carry, and at
    what weight) and `lib/knowledge/search/util/RankFusionUtil.ts` (reciprocal rank fusion, and the
    one-list case source reliability reorders by) are two files for two subjects; neither has had a
    browser copy since the dashboard went, because `vkb open`'s Search tab asks the server.
    `lib/knowledge/glossary/` is `Glossary.ts` (scan only), `GlossaryWrite.ts` (the one command that
    writes a file a person owns) and `Acronyms.ts`, whose `loadAcronyms` is also what `vkb open`'s
    Glossary tab reads through `GET /api/glossary`.
    `lib/knowledge/lint/` is `Lint.ts`, the card check — whose newest rule is `duplicate-source`,
    pinned with `source-deleted` by `Lint.sourceRules.spec.ts`. How a card cites a numbered anchor is
    **not** this module's any more: `lib/knowledge/card/CardAnchorCitations.ts` is the one
    recogniser, read by the lint and by `CardRender.ts` on the way into the index — down into the card
    feature on 2026-09-16, because this module already imports it and the card may never import this
    one; `lib/pipeline/DenseIndex.ts` calls it no longer, a card's dense parts being cut from the
    chunk's already-stripped text. `SHEET_CITATION` stayed here, having
    one reader and needing the workbook open. The `source-deleted` message no longer promises a
    removal: it names the state no checkpoint releases, where the content is still in the working
    copy, so the warning may stand indefinitely. Four rules went with card
    verification and the card changelog — `verification-unsound`, `verification-stale`,
    `verification-extraction-replaced` and `missing-changelog` — and
    `lib/knowledge/lint/Lint.retiredRules.spec.ts` pins them absent on a card built to have fired all
    four, with `card-stale` as its control. The `Finding` shape every check reports in is
    `lib/knowledge/lint/FindingUtil.ts`, beside the check — a round trip rather than a fixture: it
    was promoted to a shared leaf at this layer's flat level when the graph check came to speak it
    too, and came back on 2026-09-08 when that second speaker was removed. The command surface reads
    it from two files (`cli/lint/FindingsReport.ts` and `cli/lint/LintCommand.ts`) and
    `lib/ui/Contracts.ts` re-exports the type for the page — downward imports, not a second feature. The leaf's other module was the slug, which no feature
    of this layer read at all; it went down to its one reader as
    `lib/publish/copilot/util/SlugUtil.ts`, and the folder went with it.
  - `ui/` — `vkb open`'s local UI: the server, the contracts it shares with the page, and the React
    page; **its own CLAUDE.md**, which covers `server/` and `web/` too. Nothing here generates a
    file: the two HTML pages and their generators went on 2026-09-11. `lib/ui/Contracts.ts` is every
    route's request and response shape, a parser per request body that refuses with
    `OperationRefusal`, `OpenOperations` — every operation the server is handed, injected because
    this layer sits below `lib/pipeline/` and may not import `cli/` — the registry's state, and the
    five `--json` documents the commands' printers are typed against. It is
    **environment-neutral**: the page's own project (`lib/ui/web/tsconfig.json`) compiles it with no
    Bun or Node types, so what a response mirrors from elsewhere is a structural twin, held to its
    original both ways by `lib/ui/Contracts.spec.ts`. `lib/ui/CorpusPayload.ts` builds
    `GET /api/corpus`. `lib/ui/server/OpenServer.ts` is the server — loopback only, a bootstrap
    token traded at `/auth` for a `vkb_open_session_<port>` cookie — per port, because cookies have no
    port scope — through `lib/ui/server/util/LocalSessionUtil.ts`, the same-origin guards, the route
    table as data (`OPEN_API_ROUTES`), and the page built in process by `Bun.build` before the
    address is announced (`preparePage`), a chunk per tab — with `lib/ui/server/OperationRegistry.ts` (one mutating operation at a
    time, corpus-wide, and the console patch that is the one global vkb patches) and
    `lib/ui/server/SearchOperation.ts` (the index reload keyed on size and mtime, and the 503 naming
    `vkb index`). `lib/ui/web/` is the page: flat, React and TypeScript, importing
    `lib/ui/Contracts.ts` and nothing else in `lib/`, with every colour in `lib/ui/web/Theme.css`.
    The label routes are the label feature's and live there — `lib/corpus/label/server/LabelRoutes.ts`,
    mounted by the server.
  - `publish/` — what the corpus looks like to a reader who is not vkb; **its own CLAUDE.md**.
    `publish/catalog/` is `KbIndex.ts` (the corpus's `INDEX.md`, and `isGeneratedIndex` — the one
    answer to "did vkb write this file") and `ListSources.ts` (the catalog and the export boundary,
    with one implementation because two would be two answers to what may leave a corpus).
    `publish/copilot/` is the prompt packs and has **its own CLAUDE.md**; two of its modules are
    named for what they do rather than what they were — `CorpusMap.ts` because a module named `Map` shadows
    the global type in every import line, `Template.ts` because it substitutes `{{VAR}}` and
    `lib/content/Render.ts` is already the converter chain.
  - `pipeline/` — the **stages**, as opposed to what they operate on; **its own CLAUDE.md**.
    `ExtractPass.ts` (the pass `vkb sync` and `vkb extract` share, and where
    `CONFIG.testSkipRendering` is applied — the process-wide "never render" switch a test spawning a
    real `vkb sync` needs, because `--no-render` is an `extract` flag and sync deliberately has
    none; it is also what spawns `py/pictures.py` straight after the pre-render, for every document that
    places a picture and **whatever the render did** — the script crops a page where there is one and
    answers from the stored bytes where there is not, so gating on `rendered` must not come back — and
    it throws nothing, because a picture nobody can crop is a fact about that picture
    rather than a failed run), `Rebuild.ts` (the
    derived-artifacts rebuild: the joined texts → BM25 → the expansion table → the dense store →
    the picture index → INDEX.md, shared by
    `vkb index` and a label commit — which reaches it through `labelCommitRebuild` in
    `cli/open/OpenOperations.ts`, because the server takes the callback rather than importing the
    stage; sync composes the same stages itself because its
    index rebuild is conditional), `ExpansionTable.ts` (the glossary compiled into query
    expansions), `DenseIndex.ts` (the dense embedding store composed from the chunks `buildIndex`
    hands over, embedding only the digests it does not already hold), `PictureIndex.ts`
    (`index/pictures.json`: which documents place every picture key, how far its bytes recur,
    whether anything has described it and whether a check found that description unsound — a
    **cache** and never a source of truth, since the folders are the truth and the join never reads
    it, rebuilt whole with no fingerprint because a walk of directory entries is cheaper than a
    second thing that can be wrong; the corpus-wide furniture
    rule `CORPUS_WIDE_FURNITURE_DOCUMENTS`/`CORPUS_WIDE_FURNITURE_COVERAGE` lives here, inherited
    from the per-document rule rather than measured again) — `ensureExpansionTable`,
    `ensureDenseIndex` and `ensurePictureIndex` have exactly three callers each, the same three:
    `Rebuild.ts`,
    `cli/sync/SyncCommand.ts` and `lib/tooling/Update.ts`, and a reader must never become a fourth of
    any of them, which `lib/pipeline/StageCallers.spec.ts` pins in both directions for all three plus
    `writeFullTextForEveryDocument` — and `PythonScripts.ts` (the
    `--ignored-paths` argument pair, which must be built **after** the mirror has run). Where the
    three Python scripts *are* is not here: `SYNC_PY`, `EXTRACT_PY` and `PICTURES_PY` sit in
    `platform/ToolRoot.ts` beside `LIB_ROOT`, because where the checkout is is a fact about this
    machine that every layer may reach, not a stage. It used to be justified by
    `lib/knowledge/card/Card.ts` spawning the extractor for a document's properties without
    importing a stage, and that reader is gone — the card scaffold spawns nothing since 2026-09-16,
    the title coming from the filename stem — so only the layering reason is left, and it was always
    the real one.
  - `tooling/` — the commands that act on **vkb itself and on the working directory as a whole**;
    **its own CLAUDE.md**, which covers `dev/` and `batch/`. `Init.ts` (`vkb init`, which fills its
    templates through `TemplateUtil.substituteTemplate`;
    also `askDenseRetrievalOptIn` — the one per-corpus dense-retrieval question, asked after the
    setup script has run and only when this machine already has both `llama-server` and the default
    model, and answered before the scaffold so the first sync builds the store; and
    `askLabelBeforeProcessing` + `runFirstProcessingPass` — the labelling offer, asked in that same
    block and on every run, which turns the first pass into `vkb sync --mirror-only`, then `vkb open`
    as a child process — the reader labels in the Labels tab, commits, and stops the server from the
    Operations panel — and then the full `vkb sync`, continuing on an exit of 0 or 130 and stopping
    `vkb init` on any other, so a folder marked ignored is never extracted, pre-rendered,
    carded or embedded and then swept; and `denyAgentFileAccessToCards`),
    `CardReadDenyRules.ts` (the Claude Code permission deny rules on `<kb_dir>/<summaries_dir>/**`,
    `<kb_dir>/INDEX.md` and `<kb_dir>/index/**` — every file holding card prose —
    that `vkb init` and `vkb update` step 4e merge into the working directory's `.claude/settings.json` — never
    overwriting, idempotent, and reported, and refused with a notice for a path outside the working
    directory, which no anchored rule can match; a shell `grep -r` or a subprocess still reads a
    card, which is also what leaves `vkb card packet`/`fill` working),
    `Update.ts` (the numbered migrations; step 9 deletes the two HTML pages a working directory
    generated before 2026-09-11, and step 10 moves an older corpus onto the per-document extraction
    folder), `PreparedBatches.ts` (the batch manifest's `schemaVersion`
    and the two sweeps of `.vkb/batches/`: every prepare's — scoped to the stage it is preparing,
    the nothing-to-prepare path included — and
    `vkb update` step 4f's, which removes only the batches an earlier vkb wrote, whatever their stage), `Completion.ts` (one declarative spec, static scripts
    that never run vkb, pinned against `COMMAND_TABLE`), `BatchWorkflowScript.ts`
    (`installBatchWorkflowScript` — the copy of `skill/process-batch.workflow.js` that has to sit at
    `.vkb/process-batch.workflow.js`, now the **fallback** path since `vkb batch prepare` generates
    the scripts a batch normally runs on, because an agent harness runs a workflow script only from a
    path it can already read and the skill link resolves into the checkout, outside every corpus; installed by
    `Update.ts` and refreshed by `cli/worklist/NewCommand.ts`, which is the command that always runs
    immediately before a fan-out), `SkillInstallation.ts` (`installSkillIntoWorkingDirectory`, run
    by `vkb init` and `vkb update` step 6: links `skill/` and the batch agent definition into the
    working directory's `.claude/`, because a global install loads into every Claude session on the
    machine and twice inside a corpus, and removes the `~/.claude/` install an earlier vkb made)
    and `Fixture.ts` (`vkb fixture new`, which
    spells out content and never layout). `tooling/dev/` is test-only: `CliProcess.ts`,
    `LibraryModule.ts` (`libraryModulePath` and `commandModulePath` — the module references no
    compiler sees, kept in one greppable chokepoint because a stale one surfaces as a **skip**
    rather than a failure, which is why the skip count is asserted after every commit),
    `ModuleReferences.ts` (the TypeScript-parser reading of a file's import specifiers, read by
    `lib/ImportDirection.spec.ts` — six import
    forms evaded the regexes it replaced, and a *computed* specifier is reported rather than
    skipped, because an edge nothing can resolve is worse than a forbidden one),
    `TypeScriptSourceFiles.ts` (the one source-tree walk every such scan shares — the layer rules,
    the env-bridge guard, the documented-path sweep and the label-key agreement check),
    `OpenPageHarness.ts` (`vkb open`'s page served over a fixture `OpenOperations` of static data,
    so every tab but Labels runs without a corpus), `JavaScriptLiteralStripper.ts` (the reader
    `lib/Config.spec.ts` tells a real `process.env` read from a quoted one with),
    `CompileScratchCorpus.ts`, `TinyImage.ts`, `FakeOrgchartTool.ts` — the fake `teams-org` a
    suite that attaches an org chart puts first on `PATH`, since the attach asks the tool to read
    the file and the machine's own tool must not decide a test — `TestPythonVenv.ts` — the one
    venv check a test may make — and `RetrievalEval.ts` + `RetrievalEvalSet.ts`, the retrieval evaluation harness:
    the arms, the metrics and the accreting judgment pool that
    `docs/design/dense-retrieval.md` gates every dense-retrieval decision against. It is here
    for rule 5's reason and no other — a measurement taken a handful of times a year must not
    become a shipped command with a JSON contract, which `docs/decisions.md` already rejected once — and
    it carries **no embedding code**: the dense arms take a ranker through an injectable factory,
    and what ships is a reference implementation that proves the arms with a fake embedder and no
    binary on the machine. Anything shelling out to `vkb sync`, `py/sync.py` or `py/extract.py` guards with it
    and **skips**, per block where the file also holds tests that do not sync: `.venv/` is
    git-ignored, so every new worktree has none, and the resulting failures name neither Python nor
    the venv.
    `tooling/batch/` is the two emitters behind `vkb batch prepare`. `GeneratedBatchWorkflow.ts` is the
    shipped fan-out script with one data block replaced — the stage and the batch, each document
    carrying its half of `vkb card packet` as parts and the batch carrying the corpus-wide half
    once — so **the prompts exist in exactly one file
    in this repository** and a generated script cannot have drifted from them. It reads nothing and
    is handed the template text and the built parts, and its batch id hashes the documents, their
    parts and the shared block, and never the clock. It duplicates `CardPacketParts` and
    `CardPacketShared` structurally rather than importing them, because `lib/` may not import
    `cli/`. `BatchDriverScript.ts` is the other: the `<stage>.workflow.js` that runs every one of
    those scripts through `workflow({ scriptPath })` and merges what they return, keeping a script
    that throws away from the ones beside it. It imports nothing at all, and is the one emitter whose
    spec also *executes* what it emits, because nothing else does.
  - What is left flat in `lib/` is deliberate, and it is now six files: `lib/Config.ts` and
    `lib/Config.spec.ts` (reachable from anywhere by design, which is exactly why filing the env
    bridge under a layer would be a lie), plus four cross-cutting suites that test no single module
    — `lib/CliFixes.spec.ts` (CLI-layer regressions through the real binary),
    `lib/DocumentedPaths.spec.ts` (every path the documentation names, plus the NUL-byte census),
    `lib/ProcessBatchWorkflow.spec.ts` (the shipped `skill/process-batch.workflow.js`, and the
  scripts `vkb batch prepare` generates from it — the same fake runtime executes both) and
    `lib/ImportDirection.spec.ts` (the layer order, the sibling-feature rule and the two boundary
    rules — see below). Two files
    left: `CorpusConfig.ts` is now `lib/platform/CorpusConfig.ts`, because "reachable from anywhere"
    was never true of it — it writes the one file `lib/platform/Paths.ts` reads. And the
    `vkb new --json` contract is now `cli/worklist/NewCommand.json.spec.ts`: it spans manifest,
    changelog, cards and extraction state, but it spans them *through one command*, which is
    implemented entirely in `cli/worklist/`, so it is a command's test and not a cross-cutting one.
- `py/` — `sync.py` (fingerprint + classify new/changed/renamed/deleted; a rename moves the
  document's whole extraction folder, and archiving an extraction deletes the sidecar rather than
  archiving it), `extract.py` (document → `text.txt`
  **plus `meta.json`**), `pictures.py` (one crop per picture key into that folder's `pictures/`,
  spawned by `lib/pipeline/ExtractPass.ts` after the pre-render; every record is an outcome on
  stdout and no record is an abort, and its docblock carries the decision table plus the `.docx`
  placed-box matching), `measure_batch_runs.py` (developer tool: what the batch pipeline's agents
  cost, from Claude Code's transcripts — see `skill/batch-processing.md`, "Measuring a batch"),
  `make_test_fixture.py` (the small Office corpus `lib/publish/copilot/Brief.spec.ts` runs against)
  and `mutation_check.py` (developer tool: one literal edit at a time, to prove a test file can fail)
- `skill/` — linked into each working directory at `.claude/skills/vkb` by `vkb init` and
  `vkb update`, never into `~/.claude/`; `process-batch.workflow.js` is the
  shipped fan-out script (accepts `args` as object **or JSON string**) and the **one copy of the
  fan-out's prompts**: `vkb batch prepare` generates a batch's scripts by replacing the data block
  between its two `vkb:batch-header` marker lines and nothing else
- `templates/` — files scaffolded into working directories

## Facts that took a session to verify (rules as of 2026-09-16)

The measurements and the history behind every rule below moved to `docs/` on 2026-09-09, one page
per subsystem; what stays here is the rule an editor must obey and the page that explains it. **Read
the page before arguing with the rule** — each of these was written after something went wrong, and
the page says what.

### Extraction — `docs/extraction.md`

- The `.txt` markers `=== Slide N ===` / `=== Table N ===` / `=== Sheet: name ===` are a parsing
  contract consumed by `lib/content/extraction/Anchors.ts`, `vkb diff`, `vkb context`, the BM25
  chunker and `vkb glossary scan`. Table rows are pipe-joined in the `.txt` *and* kept structurally
  in the sidecar; speaker notes keep their `[Notes]` prefix and are excluded from the near-empty-text
  character count. `.pptm`/`.docm` route through the pptx/docx extractors.
- The sidecar `meta.json`, inside the document's own extraction folder, holds **no document path and
  no timestamp**, on
  purpose: a rename moves the folder, so a recorded path would name a document that no longer exists.
  Archiving an extraction deletes the sidecar rather than archiving it (nothing diffs it), and there
  is **one** archived predecessor, `previous.v<N>.txt`, carrying the manifest version it was current
  for — never a series, because nothing diffs v1 against v3.
- A Word paragraph is **walked**, not read through python-docx's `paragraph.text`. An insertion is
  inline in the flowing text under one `[proposed change — <author>, <date>]` marker on its
  paragraph — one per paragraph rather than per run, because `lib/content/extraction/Context.ts`
  masks only line markers — and a deletion is in the sidecar only. The marker's characters are
  excluded from the near-empty-text count exactly as `=== Table N ===` already is.
- `emphasis`, `comments`, `links` and `headings` on Word documents, `charts` on decks, `tables`,
  `links` and `outline` on PDFs and `spreadsheet` on workbooks are **sidecar-only**: the emitted
  text does not change, so none of those bumps (v8, v9, v10, v12, v13) moves a chunk's `textSha256`
  or re-embeds a dense row.
  **v11 is the exception and moves text**: SmartArt (`diagrams`) is emitted at the frame's place in
  the slide's reading order, and a `[hidden slide …]` / `[hidden sheet …]` notice line joins the
  flowing text (`HIDDEN_SLIDE_NOTICE`, `HIDDEN_SHEET_NOTICE`), so a deck or workbook that hides
  anything emits different characters and `vkb extract` lists it under `[text-changed]`. A picture recurring *within* a one-unit document is furniture, as a picture
  recurring *across* units already was; without that rule six avatar-laden documents rank `medium`
  on ornament.
- Layout-risk ranking: `flags` is unchanged and `picture` is never removed — it is the only signal
  there is for a chart pasted as a picture. Demotion happens only on positive evidence — a picture
  whose exact placement recurs on ≥3 units at ≤6% of the unit's area — never on its absence.
  **Text density was measured and rejected as a demoter.** `schemaVersion` stays 1; `extractorVersion`
  is the field that says an extraction is worth redoing.
- Grouped pptx pictures: read `CT_GroupShape.xfrm`, never `.chOff`/`.chExt` — those are get-or-add
  accessors that would write into a document being read.
- **Vector-drawn content is still a known, measured, unclosed gap at every priority, and v13 narrowed
  it without closing it.** What changed is that drawn paths now have an *identity* — one
  `kind: "vector"` record per merged region — so the content can be cropped and described. What did
  not change is `pictures`, `flags` and the ranking, which count rasters alone, so the content became
  reachable and nothing yet tells a reader to go and look. The gap is documented in
  all three semantic definitions (`_layout_risk_priority`, `LayoutRiskPriority`, and the Cards
  prompt in `skill/process-batch.workflow.js`) and `lib/content/extraction/ExtractionMeta.spec.ts` pins that all three keep
  saying it. Do not close it with a
  path-count threshold: measured over the corpus's 1 812 PDF pages, the one page that most needs a
  reader ranks below twenty others on every variant of the count, so a threshold sweeping it in
  promotes 20–160 further pages on no evidence.
- **v13 is sidecar-only, and that is proved against v12 rather than against itself.**
  `lib/content/extraction/ExtractionMeta.spec.ts` holds a **frozen** table of each fixture's `text.txt` digest *as the
  committed v12 script emitted it* and compares what v13 emits with that, which is what makes "v13
  changes no document's extracted characters" a claim rather than a tautology. Measured over 562 real
  documents: every `text.txt` byte-identical. What used to rest on that claim was every card's
  verification record, since a text-moving bump dropped the lot; card verification is gone, and what
  rests on it now is the index — cut from the join over exactly that text, so a moved character
  re-chunks every document in the corpus — and the re-read a reader would otherwise be owed.
  Re-take the table the way its comment says — check out
  the v12 script, run it over the fixtures — and never from the current run.
- `vkb extract "<relpath>" | --all` is **version-neutral by construction** — no manifest version,
  changelog entry or card is touched. Its `[text-changed]` block is behind `--report-changed-text`,
  **asked for by `vkb extract` alone** and never by `vkb sync`; `lib/content/extraction/ExtractionMeta.spec.ts` pins which
  command asks. Both commands drop exactly one line of the script's output before echoing it,
  `[extracting] N` (see `lib/pipeline/CLAUDE.md`).

### Sync — `docs/sync.md`

- Fingerprinting is **SHA-256 only, nowhere a timestamp**. The size+mtime fast path is gone and
  must not come back: it made a re-export or backup restore that preserved size *and* mtime invisible
  end-to-end. mtimes are still recorded and shown (`vkb doc` prints the hash beside one); they decide
  nothing. A fetch that times out is reported per file (`MirrorStats.problems`) and never treated as
  a change, because "could not read" is not evidence of one. One unreadable file must never abort a
  mirror: it did once, on the corpus's alphabetically first document, and nothing synced at all.
- **Every containment question `validateMirrorPlan` asks about a source path is asked of the
  filesystem**, not of the two spellings: `isInsideOnThisFilesystem` in
  `lib/platform/CorpusConfig.ts` takes the lexical answer first, then canonicalises the child's
  deepest existing ancestor and walks its prefixes up comparing `(dev, ino)` against the parent —
  about ten stats, answering case folding, Unicode-composition folding, symlinks, junctions and
  hardlinked directories in one mechanism. A case-folding volume, which macOS ships by default, made
  a working copy sitting inside its own source read as two trees, and `mirrorDirectory`'s deletion
  pass then removed 28 entries of it, `02 - Knowledgebase` and `03 - Output` among them. It
  **refuses plans that were accepted before**, which is the point of it. **It fails closed**: a
  `stat` this machine cannot answer — EACCES, ELOOP, ENOTDIR, EIO, ETIMEDOUT, uniformly across errno
  on purpose, since an errno table is a per-platform list only one platform's developer can
  exercise — reads as *inside*. Falling back to the lexical answer there was
  weighed and rejected: that `false` is exactly what let the deletion pass run, a refusal costs a
  sentence and an acceptance costs the corpus. **What the plan does with that is not one rule**:
  `validateMirrorPlan` screens each side first with `pathReadabilityOnThisFilesystem`
  (`readable`/`absent`/`unreadable`, one call rather than a walk, since `stat` needs search
  permission on every ancestor). An unreadable **source** is no refusal at all — `sourceIsReachable`'s
  `readdirSync` fails on the same denial, so the mirror skips that source and nothing of it can be
  deleted, while every other source is still judged. An unreadable **working-copy** side refuses,
  with one sentence naming the mount, never a path and never "would recurse"; before the split one
  stale share printed two recursion refusals per mount, named a mount it had never been near, and
  blocked the whole sync. Both branches stay fail-closed for what the answers are *used for*: the
  only answer that ever reached the deletion pass was a lexical `false`, and neither a refused plan
  nor a never-mirrored source can produce one. And nothing of the error travels out — its message is
  `EACCES: permission denied, stat '<source path>'`, a plan names mounts for that reason, so the
  `stat` has three answers (`identity`, `nothing`, `unreadable`) rather than throwing out of
  `validateMirrorPlan`. `isTheSameFolderOnThisFilesystem` is the companion refusal, "one directory"
  rather than "one inside the other", by identity now and not by bytes — compared as text it
  answered for `/x/Corpus` against `/x/Corpus` and not against `/x/corpus`, so the exact pair the
  filesystem question exists for was diagnosed as recursion. **The known gap is a bind mount**:
  `mount --bind` gives one tree two `dev` values on Linux, so containment across it is missed and
  the plan accepted — documented rather than closed, `/proc/self/mountinfo` being a Linux-only
  mechanism for a shape nothing has reported. `isInside` stays, and
  `isAtOrUnder` in `lib/platform/Platform.ts` must stay lexical:
  `relativePathStaysStrictlyInside` asks it about directories that do not exist yet, which no
  filesystem-aware version can answer. Two questions here stay lexical for that reason and one
  other — `docs_dir` against the working directory, and the folder-source overlap rule, where two
  mounts over one tree cost recall rather than files.
- **A rename is one directory move**, `py/sync.py`'s, because every file vkb derives from a document
  is inside that document's folder — the pages included, which is why `migrateRenderCacheForRename`
  is gone rather than moved. `shutil.move` onto an existing directory would produce
  `_extracted/new.pptx/old.pptx/`, so the move **replaces** a destination folder that already exists
  and never nests: a folder already at the new path belongs to a document the manifest no longer has
  there.
- **A deletion whose content is still in the working copy under another name is kept, never swept.**
  `py/sync.py` is never shown an ignored file, so a document whose only `data` label is exact is
  classified deleted the moment it is renamed — a deletion of a document that never left. So the
  destructive step asks the corpus rather than the classification
  (`deletedContentStillInTheWorkingCopy`, `lib/corpus/DeletedContentSurvival.ts`): the match is the
  manifest record's SHA-256, the size the pre-filter, and what is still standing is kept while sync
  prints each row as `(card, extraction)`, `(card)` or `(extraction)` — a row keeping neither is not
  a row, and `vkb card move` is named only where a card is kept, the unconditional promise having
  sent a reader to a card that run had itself removed. **Four rules decide a survivor**, each a false
  positive reasoned through rather than met. The deleted document's own path never matches — that is
  a person's `ignored` decision being carried out. Neither does a path a **written card already
  reads**, the ordinary duplicate, which would otherwise refuse that deletion for ever. Neither does
  a path something **explicitly** ignores: ignored paths are walked on purpose, the misclassified
  rename being why, but that verdict comes by the **mode default**, which is nobody's decision about
  the path, while an `ignored` label on it or on a folder above it is the owner's and the sweep's job
  is to carry it out — left in, such a survivor could never be released, since `applySourceLabels`
  deletes a card resting only on ignored documents (`resolveLabelFromIndex`'s `route`: `exact` and
  `inherited` are decisions, `default` is not). And **liveness is
  deliberately not the release test**: `vkb card move` takes an *active* document as its second
  argument, so a person told to label the new path and sync has to get through that sync with the old
  card standing — released on liveness, the guard would delete the card on the very run that carried
  out its own advice. A record carrying no size is not guarded at all rather than compared against
  the whole corpus. **A run with nothing to *remove* asks nothing**, and the guard then reads no
  directory and opens no file: `py/sync.py` prunes no deleted record, so handing over every deletion
  past the window walked the whole working copy on every sync for ever — the removals are worked out
  first with nothing guarded, and only the deletions they name are asked about.
- **Every deletion in the review window is held until the round is closed.** A move *and* an edit
  in one interval is a DELETED plus an unrelated NEW, and the remedy is `vkb card move`, which needs
  the old card — and the old extraction to compare against. So step 4a2 keeps both for every deletion
  whose event is in `eventsSinceReview()`, paired or not, until `vkb new --done`; the first sync after
  the checkpoint removes what is left, and a deletion older than the checkpoint goes at once. Holding
  only what `detectPossibleMoves` paired was the first version and is not enough: the pairing is by
  filename, so a move that also renamed the file was never held, and a deletion synced one run before
  its new document was gone by the time the pair existed — the hint that run printed then sent
  `vkb card move` to a card that no longer existed. **A pair is named only while both its ends still
  stand**: `detectPossibleMoves` takes the manifest as well as the window and drops an end that has
  moved on — a "new" document no longer active, an old path occupied again — because the window is a
  review window rather than one run, so a pair's own story can continue inside it while every event
  that made the pair is still there. **Two things are never held**: an unfilled
  scaffold, which holds nothing to adopt and would have `card-is-stub` refuse the very checkpoint that
  releases it, and a folder a live document also opens (next bullet). Held is not searchable:
  `buildIndex` skips every document the manifest marks deleted, and so do the picture index
  (`lib/pipeline/PictureIndex.ts`, so a held folder's pictures neither list work nor hold the
  checkpoint) and `vkb context`'s corpus sweep — `--anchor` still reaches the old extraction by name.
  An index an earlier vkb built did not skip them and carries no format bump to say so, so a sync
  that finds its index serving a deleted document rebuilds it, whatever else changed. A held card
  never holds the checkpoint either: a card resting only on deleted documents gets `source-deleted`
  and no other manifest rule of `vkb lint`, which is what lets an adopted card whose new document was
  then deleted — unrestampable, since its document is not active — reach the checkpoint that
  releases it. Outside the
  hold, a deleted document no remaining card names loses its folder whatever led there
  (`deletedDocumentsNoCardNames`), which is what closed the orphan a card-driven sweep could never
  reach.
- **`py/sync.py` keys a document by the exact bytes of its path, and the filesystem may fold two
  spellings into one.** A deleted record and a live one sharing a name once composed — a decomposed
  `Café` replaced by an edited, composed one — are one name to every reader, so `deletedDocumentsOf`
  leaves that name out and the live document is live; the deleted spelling's own folder
  (`deletedSpellingsOfLiveDocuments`) is removed where the filesystem keeps the two apart. Where it
  folds them into **one** extraction folder — that pair on APFS, or `Budget memo.docx` replaced by an
  edited `budget memo.docx` on APFS or NTFS — `py/extract.py --missing` found the deleted document's
  text standing where the new one's belongs, so step 2c archives that text before extracting — as an
  ordinary edit does (`archiveExtractionText`): `previous.v<N>.txt`, the sidecar gone, `pictures/` and
  `pages/` kept, since clearing the folder lost the descriptions of pictures the new version still
  places — and the deletion sweep never removes a folder a live document opens. The folder keeps its
  on-disk spelling, which can be the deleted record's (a parent folder renamed by case), so every
  walker of the tree lists a folder a live document opens under that document
  (`walkedExtractionScopeOf`), and the sweep of a deleted spelling removes only an exact-spelling
  folder. Which directory a name opens is asked of the filesystem (`extractionFolderIdentityOf`, by
  device and inode) and never worked out from the strings, because the folding rules differ per
  filesystem. **The crash-window recovery keys its map the same way** — `eventsMissingFromChangelog`
  by the exact spelling, as the manifest is, since every changelog path came from a manifest key.
  Composing them collapsed two records into one entry and was wrong both ways: a decomposed `Café`
  renamed away in the run a composed `Café` arrived deleted the *live* document's logged event, so
  the next sync "recovered" a second `new` and every checkpoint after it listed the document again;
  and an interrupted run's genuinely unlogged composed record read as logged at the decomposed one's
  version and was never recovered.
- **A path that comes to hold a different document gets its card taken off it**, in step 3a2 before
  the renames are followed: a rename onto a path the manifest recorded as deleted, or a new record
  under another composition of a known name, with bytes that differ (`documentsNowHoldingAnotherDocument`).
  A card already there was written for the earlier document and would compare as current at the new
  record's version — the held card of a document moved to `Archive/`, edited, and moved back did, and
  ranked the document by the text that had been deleted — so a card holding prose is stamped
  `"adopted"`, an unfilled scaffold is removed, and sync says which.
- **Two picture steps sit between the label sweep and the index rebuild, and both orders are
  load-bearing.** `ensurePictureIndex` runs *after* the sweep, because an index built before it would
  name folders that are already gone; the **copy-at-sync** pass then gives every document this run
  extracted the descriptions the corpus already holds for its pictures — the whole payoff of keying a
  description on the picture rather than on the document, since a diagram pasted into a second deck
  arrives already described, verdict included, before any agent runs. It never overwrites a
  description a folder already holds: papering over a disagreement is `vkb picture fill`'s to refuse
  at exit 2, and a sync that wrote over a reading would be a sync authoring one. `writeFullText` then
  runs for every document, *after* the copy (or the join would not carry what this run brought in)
  and *before* the rebuild (or a reader would open a `full.txt` older than the search had just
  answered from). Nothing there is a precondition of the index — `buildIndex` joins in memory
  whatever it finds — so what the step buys is the file agents read.

### Labels and reliability — `docs/labels.md`

- `.vkb/labels.json` holds **two independent axes over the same keys**: `mode` + `labels` (scope —
  whether a document counts) and `reliabilityMode` + `reliability` (a rating in `[0, 1]` — how much
  it counts). `opt-out` is the default and reads an unrated document as 1; `opt-in` reads it as 0.
  Resolution is one rule and one generic index for both — exact entry, else the deepest entered
  *proper* ancestor, else the mode default — and presence is `!== undefined`, never truthiness,
  because **a rating of 0 is a decision** and a falsy test walks past it to the next ancestor.
  `reliabilityIsInUse` gates every human-readable line; `--json` carries the value always.
- **One file, one screen, one fingerprint, one rename migration.** The screen is `vkb open`'s Labels tab, with two
  modes a person switches between, never both at once (a row carrying a tri-state control *and* five
  stars was judged unreadable), the star keys inert in Data mode and `d`/`i`/`u` inert in Reliability
  mode because both edits are silent. `sourceLabelsFingerprint` hashes all four fields, so a
  rating-only edit rebuilds the index and re-embeds nothing — the dense rows key on the text.
  `migrateLabelsForRenames` walks both maps and `LabelMigration` is a union on `record`.
- **Neither map is ever pruned on save**, and the `docs/labels.md` sentence claiming otherwise was
  corrected on 2026-09-11: an entry that agrees with its ancestor, or with the mode default, is a
  decision about *that* path, and an ancestor agreeing with it today says nothing about tomorrow.
  Only two spellings of one path collapse, and the survivor is the one resolution was already using.
- **The axes never decide for each other.** An ignored document may carry a rating, inert until it is
  readmitted; the sweep reads no rating and deletes nothing over one; a rating removes nothing from a
  ranking. Excluding a document is what IGNORED is for.
- **A commit never writes over labels saved since its tab read them.** `GET /api/labels/state` names
  `labelsVersion`, a digest of the record `loadSourceLabels` made rather than of the bytes (a missing
  file has the defaults' version); the preview and the commit must send it back — 428 without it,
  412 with `labelsChangedOnDisk` when the disk has moved, which the commit asks twice inside its
  gate — and the tab answers by re-reading and rebasing its staged edits by path. A terminal
  `vkb sync` saving between the last check and the save is one stated limit; its mirror image is the
  other, since the sync's rename migration reads the file itself immediately before it saves — it
  used to save the copy loaded at the top of the run, undoing a commit made while the sync ran — and
  the sweep and the fingerprint after it use what the migration left. The tree is shown in
  numeric order (`compareNamesForDisplay`); every stored order stays code point.

### Rendering — `docs/rendering.md`

- Pre-rendering happens at sync for `.pptx/.pptm/.docx/.docm/.pdf`, into the `pages/` folder of the
  document's own extraction folder (`pages.json` and, for an Office document, the converted
  `source.pdf` beside the PNGs), recorded in the sidecar as `render.directory`;
  `vkb render` remains as the manual fallback. xlsx deliberately has no converter (active-sheet-only
  exports). `MissingRenderToolError` distinguishes "this machine cannot render" from "this document
  failed", so a batch pre-render stops after one attempt. The LibreOffice profile is the one thing
  that did **not** follow the pages into a document's folder — it is `.vkb/libreoffice-profile`,
  because it belongs to this machine's LibreOffice rather than to any one document.

### The local UI and its theme — `docs/ui.md`

- `vkb open` is the one local UI: one server (`lib/ui/server/OpenServer.ts`), one React page, one
  theme. **Every GET route writes nothing**, pinned over the whole route table by
  `lib/ui/server/OpenServer.spec.ts`, and a read that needs a missing artifact answers 503 naming
  the command rather than building it. **One mutating operation at a time, corpus-wide**, a second
  refused with 409 naming the first — and the checkpoint, a source change, a config change and
  shutdown are refused the same way while one runs. **An operation refuses by throwing
  `OperationRefusal`, never by exiting**: a `process.exit` reachable from a route kills the server
  mid-request. **No source path leaves the private config through any route**: the source list
  carries mounts and kinds, and `cli/open/SourcePathRedaction.ts` takes a path an error happens to
  quote out of the operation log and out of every refusal.
- The page is built in process by `Bun.build` before `vkb open` announces its address
  (`preparePage`) — not served as an HTML import,
  which was measured and refused (`docs/decisions.md`) — and served under `default-src 'self'`: no
  inline script, no inline `<style>`, no load from anywhere else. Bun's chunk names also hash the
  directory the build ran in, so the server renames every file after its content
  (`renamedAfterTheirContent`): identical sources give identical names from any corpus, and a page
  from another build meets a 404 it answers with Reload page. It imports `lib/ui/Contracts.ts`
  and its own folder and nothing else in `lib/`; no spec lives in `lib/ui/web/`, which the root
  `tsconfig.json` excludes and `bun run typecheck` compiles as a project of its own.
- `lib/ui/web/Theme.css` is the **only** place a colour is written. Light is the bare `:root`
  default; dark is layered over it by a `prefers-color-scheme` block **and** a `[data-theme]` block,
  because the attribute is what lets a choice beat the OS in both directions; the control cycles
  system → light → dark, and `system` writes no attribute. `--accent-dim` is a **fill** and
  `--accent-edge` a **stroke**. `lib/ui/Theme.spec.ts` pins all three blocks mapping the same live
  names, every `--dark-` value having a `--light-` twin, every `var(--name)` read being declared, no
  colour literal anywhere else in the page — `.tsx` string literals, inline `style` objects and JSX
  colour attributes included — and every text colour at WCAG AA contrast (4.5:1, and 3:1 for the
  `--accent-edge` stroke) on every ground in both themes, the washes and fills composited over what
  they are really laid on included.
- Two colour sweeps were written wrong first, and the lesson outlived the pages they guarded: a
  sweep that stripped string literals before looking for a hex could never fire (it deletes the
  string the hex lives in), and one built from a single directory listing never saw the module
  outside it that also wrote colours. Sweep what the page is made of, literals included.

### Pictures and the joined text — `docs/pictures.md`

- **One document, one folder**, `_extracted/<relpath>/` with the extension kept in the name, holding
  everything vkb derives from it: `text.txt`, `meta.json`, one `previous.v<N>.txt`, `full.txt`,
  `pictures/` and `pages/`. `lib/platform/ExtractionLayout.ts` is the only module that knows any of
  that, and `lib/platform/ExtractionLayout.spec.ts` is the guard: no second module may name `EXTRACTED` or
  `RENDERED`, and none may write either tree as a string literal, with two counted exemptions
  (`lib/tooling/Init.ts` creates the tree, `lib/tooling/Update.ts` retires the old one). Delete the
  folder and the document leaves nothing behind; rename the document and one directory moves.
- **`pictureRecords[].sha256` is the KEY and `bytesSha256` is the storage**, and the two answer
  different questions: *what did the reader see* and *is this the same picture*. The key is over what
  the document stores that decides what the page shows — the bytes for a plain placement, the bytes
  plus the crop rectangle plus the normalised XML of whatever is drawn over it for an overlaid one,
  the normalised part for vector content, the stream for a PDF raster. Deduplication and the
  furniture rules read the bytes; the description file and its copies read the key. Read a record
  through `readPictureRecord` and never off the object — that function is the one place a v12
  record's three fields become v13's seven, so a corpus that has not been re-extracted behaves like
  one that has.
- **The describer looks at a crop of the rendered page, never at the stored bytes**, because the
  bytes are not what the page showed: Word crops by storing an instruction beside an untouched
  original, a label drawn over a picture is a separate shape, vector content has no bytes and EMF/WMF
  cannot be opened outside a renderer. One file per key, at the first placement, rendered at the DPI
  that makes it `PICTURE_CROP_MIN_WIDTH` (1 200 px) wide and capped at `PICTURE_CROP_MAX_WIDTH`
  (1 560) — the floor is what makes a 6%-coverage chart's axis labels legible, the cap is where the
  vision API downscales anyway, and a 2 400 px crop was measured at two page reads and rejected on
  that number. The bytes stay the fallback for a placement nothing could resolve, and `.xlsx` is
  always bytes because a workbook is never rendered.
- **The floor bounds what is *listed*, never what is used.** `picture_coverage_floor` (0.06) drops a
  record whose coverage is below it **unless its unit's `layoutRiskPriority` is `high`**, and an
  unmeasured coverage is never below it — unmeasured is not small. Furniture is the per-document
  rule's verdict written on the record, with a corpus-wide rule in `lib/pipeline/PictureIndex.ts`
  deciding only what `vkb new` lists. A description that exists is spliced wherever its key appears
  whatever any of that says. The listing rule exists **twice**, in `describeEligibilityOf` and in
  `py/pictures.py`'s decision table, and a drift is silent in the worst direction — a listed key
  whose crop was never cut — so `PictureStore.pythonAgreement.spec.ts` runs the real script over a
  fixture folder and compares the two sets.
- **Two writers, and the describer gets one of them.** `vkb picture fill` is the only writer of a
  description and `vkb picture verify` the only writer of its `verified` record; a describer is
  handed `fill` and no command that could sign off its own reading. `fill` fans a description into
  every folder whose sidecar names the key, confirms the key against each of those folders' sidecars
  rather than trusting the index, refuses at **exit 2** when the stored copies already disagree, and
  **drops** `verified` when the description or the legible text changed. An unsound verdict is not
  an end state: it puts the key back on `vkb new`'s describe list, whatever the floor and the
  furniture rules say, with the rejected reading in its packet, and `--done` refuses until new words
  are checked sound — so a `fill` with new words sends them to the next check, and `fill` **refuses
  the rejected words themselves** at exit 1, sending a person who disagrees with the checker to
  record their own verdict with `vkb picture verify`. Every copy of a key is
  byte-identical by construction — `writeDescription` serialises through one fixed field order — so
  nothing anywhere asks which copy is newest, that question being a clock.
- **`full.txt` is a pure function of `text.txt`, `meta.json` and `pictures/*.json`, and of nothing
  else** — `index/pictures.json` is deliberately not an input. A reader that finds it absent or stale
  computes the join in memory and **writes nothing**, so the frozen-working-directory rule survives
  an artifact every command needs; `writeFullText` runs only in the stages that were already rewriting
  the corpus (`vkb sync`, `vkb index`, `vkb update`, and those a person starts from `vkb open`), and is also the folder-local prune of a `pictures/` entry no sidecar names —
  skipped entirely when the sidecar is unreadable, because a folder whose record list cannot be read
  states no keys and deleting every description on that reading is the one mistake nothing could undo.
- **The fence is `[[vkb:` … `]]` on a line of its own, and a block's body never sits on a fence
  line.** Bare `[[` would have masked a Confluence export's own wiki links; a body on its fence
  cannot be both stripped and indexed, which is why links, headers and footers are paired fences
  rather than the one-line form the design sketched. Three modules read the fence from
  `lib/content/extraction/util/FenceLineUtil.ts` and a fourth must not spell it itself: `FullText.ts`
  writes it, `Context.ts` masks it through `FENCE_LINE_PATTERN`, and `PictureStore.ts` refuses a
  description whose prose is one.
- **The index cuts the join**, block by block: each fenced block is a chunk under its unit's
  anchor, a picture block carrying `image: <twelve-hex label>` where the field named a card `images`
  entry id before that map was retired. Fence words are stripped before tokenizing, for the rule
  that kept a card image's `kind`
  out of the index one format earlier — `picture`, `chart`, `crop`, `verified` are English literals
  with a high IDF in a Dutch corpus. A marker contributes no chunk, and neither does a block the
  picture verification pass called `unsound`: it is spliced so a reader can see what was rejected and never
  ranked on. That shape was the picture branch's **format 21**; `main`'s 21 was the card stamps, and
  the merge of the two is **22** (Search, below). `SearchOptions.excludeImageChunks` is what keeps a description out of
  `lib/publish/copilot/Brief.ts`, which searches rather than reading `text.txt` and is the one door a
  description could otherwise leave the working directory by — its one caller, and now that the card
  `images` map is gone the only thing it guards is a join-derived picture block.
- **Two views are what this subsystem offers, and the second is what a picture verifier reads.**
  `fullTextOf(relpath)`
  is what a *writer* reads; `fullTextOf(relpath, { withoutDescriptions: true })` — `vkb context
  --extracted-only` on the command side — is the view without a single authored description in it,
  while a comment or a chart's plotted values stay ground truth exactly as the text is. The header's
  `pictures=` field leaves with the picture blocks, so a fresh description cannot make that view
  stale. **Neither view is digested any more.** The two digests this subsystem offered — one over
  `text.txt`, one over the join with every fence line excluded, so a verdict word and a furniture
  flip moved nothing while a description's prose moved it — existed for a card's
  `verified.extractionSha256` to key on, and they went with card verification: the picture's own
  verdict is checked against the **crop**, which no digest of a document's text can speak about.

### Cards — `docs/cards.md`

- Card `date` is **authored, never derived**, and since schema v3 it is one field, `date.text`:
  `CardDateOrigin` and `date.value` are retired, and the private date grammar that checked one went
  with them — nothing sorted, compared or keyed on either. The scaffold does not read the file's
  `created`/`modified`; `card fill` accepts `date` (only `sources`, `sourceVersion` and
  `confidential` stay derived). Do not add a rule that parses a value out of that prose: scanning
  grabbed the date the author had just disowned, and taking the leading token grabs it too, because
  fields lead with the property date precisely in order to dispute it.
- **The title is authored too, prefilled from the filename stem.** It was taken from the document's
  `Title` core property until 2026-09-16, by spawning `py/extract.py --properties` once per
  scaffolded card, and a core property is inherited from a template exactly as `created` is — the
  same reason the date prefill went. Nothing else read a document's properties, so
  `readDocumentProperties` and that mode of `py/extract.py` are both gone. **The document's kind is
  not a field at all** since the same day: `documentTypeOf` computes it from each path the card
  names, at render time and at catalog time, distinct kinds joined `"; "` — stored, it was a copy of
  a fact about the path that a `vkb card move` or a rename onto another extension could leave saying
  the wrong thing.
- **A card is a search signal and what `vkb open` shows a person, and nothing else.** No agent reads one
  except through `vkb search`, where it ranks its document and shows no text of its own; nothing
  verifies it. Card prose can mislead an agent, and verifying prose cost ~22M tokens per full pass on
  a 499-card corpus. So: no `vkb card verify` (it and `vkb batch prepare verify` exit 1), no
  `verified` record, no verify batch stage, `vkb doc` shows a card only on `--card`, and
  `lib/tooling/CardReadDenyRules.ts` keeps Claude's file tools out of the summaries directory and
  out of the generated files that carry card prose, `<kb_dir>/INDEX.md` and the search index
  `<kb_dir>/index/` (whose `bm25.json` keeps a snippet of every card chunk). The retired generated
  page had a rule too; nothing writes it since `vkb open`, so it has none (`docs/decisions.md`). The
  evidence rule is untouched — a claim is taken from `_extracted/` and, when it depends on layout,
  from the rendered page. The measurements are in `docs/decisions.md` (2026-09-11).
- **Schema v2 retired eight fields and v3 four more, by two explicit lists**,
  `RETIRED_CARD_FIELDS` and `RETIRED_CARD_SUBFIELDS`: v1's eight — `people`, `decisions`,
  `changelog`, `preamble`, `extraSections`, `sectionOrder`, `trailer`, `verified` — then `images`
  with no bump, then `scaffold`, `type`, `date.value` and `date.origin`. `loadCard` drops the lot
  from an older card (never judging them) and `saveCard` never writes them, so a v1 card reads as v3
  and saves clean with no migration step. **Explicit, never "every undeclared key"**: a later build
  may add a field under validated-only-when-present, and an earlier build stripping keys it does not
  know would delete it on its next save. **`images` moved `CARD_SCHEMA_VERSION` not at all** — it was
  validated only when present, so a v2 reader meets a card that no longer states one and reads it as
  it reads every card written before the field existed, and a bump is for a change an older reader
  could *misread*. **v3 does move it, to 3**, and the rule is what decides that rather than the
  count: `type`, `date.value` and `date.origin` were each *required* by the outgoing v2 validator,
  so a v3 card stamped v2 would reach an older vkb as three missing fields rather than as a card
  from a later schema; `scaffold` alone, validated only when present, would have moved nothing.
  `RETIRED_CARD_SUBFIELDS` holds `{ field, subfield }` pairs — two levels is the whole depth a card
  has — and `CardIo.ts` deletes a pair from a **copy** of its container, because `saveCard` states
  that it does not mutate what it is handed and the shallow spread shares every nested value.
- **`keyPoints` carries the search signal**: every important topic, each with its anchor, in the
  words a deliverable would search for — the people and decisions that matter included. Measured on
  98 filled cards, a median 66% of a card's distinct terms are absent from its own extraction, which
  is the case for keeping cards at all — **66.3%** for the 59 written in their document's own
  language when the figure was split on 2026-09-16, so it is reader vocabulary and not translation,
  and **100%** for the 37 whose document has under 200 extracted words, where the card is nearly the
  only searchable text there is (`docs/cards.md`). Card prose is written in the corpus `content_language`, also
  the default language of a deliverable; cross-language recall is the query's job (Search, below).
  **A key point's anchor is stripped on the way into the index and reaches a reader as
  `matchedKeyPointAnchors` on a card hit instead** — the anchors are the document's unit names rather
  than card prose, which is why they are the one thing a card hit may say. The recogniser is
  `lib/knowledge/card/CardAnchorCitations.ts`, one pattern for two readers: the lint that judges a
  citation, and `searchableTextOf` that strips it — and strips only the ones that resolve in the
  document's own units, so a citation the document cannot support stays in the prose and stays a lint
  finding. A stripper seeing a spelling the lint did not would silently delete a word the lint still
  reports on.
- **Card `images` is retired** — a picture is described once per *picture*, in the picture store
  (`lib/content/extraction/PictureStore.ts`), and reaches a card's reader inside the joined text
  rather than as a map on every card that happens to place it. There is no `ImageDescription`, no
  `IMAGE_KINDS`, no `IMAGE_ID`, no `imageReferencesIn`, no `validateImagesField`, no
  `vkb card packet --section images`, no `image-reference-unknown` or `image-anchor-*` lint rule, and
  no `images` entry in the card field contract or in any agent prompt. What outlived the field is
  `withoutImageReferences` in `lib/knowledge/card/CardSchema.ts`, which strips the legacy
  `[image: <id>]` citations a card written before the retirement still spells: three readers call it,
  `searchableTextOf` in `lib/knowledge/card/CardRender.ts`, `cardPartTexts` in
  `lib/pipeline/DenseIndex.ts` and `lintOneCard` in `lib/knowledge/lint/Lint.ts`, so those tokens
  enter neither the search index nor the dense store, and the card lint never reads one as an anchor.
  The kind stayed out of the index for the reason it always did — an English literal with a high IDF
  in a Dutch corpus — but it is a fence word of the join now rather than a field nobody folded in.
- Picture identity (`pictureRecords`, sidecar-only) is what `vkb picture fill` keys on: it refuses a
  key no document places, because the subject is a picture and not one card's entry. **There is no
  `image-stale` lint rule and must not be** — any
  byte change moves the manifest version and `card-stale` already orders the re-read. PDFs and
  vector-drawn content carry no record, and that is a measured gap rather than an oversight.
- Card `quality` (`{estimate, basis}` or null) is the reading agent's estimate of the document **as
  evidence**, and it is **stored and not used, by construction**: not in `searchableTextOf` so
  indexed nowhere, not on a `Hit`, read by no ranking, lint, worklist, pack, page or harness.
  Authored, validated only when present, `null`
  withdraws one, and it renders as the last section of the card. It exists so the decision about what
  it is *for* (`docs/backlog.md`) is taken against a corpus that carries estimates rather than
  against a guess, which is why it is named for what it is and not for what it might drive.
- Staleness grading: the trigger is unchanged and must stay so — a card is stale when
  `card.sourceVersion < manifest.files[relpath].version`. `ExtractionDiff.textIdentical` classifies
  what that hash caught, and null is reserved for "nothing to compare against". **Do not turn that
  field into a staleness test**: the version bump is correct in both cases, and a content digest
  cannot be the trigger because the extractor has blind spots and always will (two are measured
  and open in `docs/backlog.md`: a text box in a document's body, and content controls).

### Glossary and language — `docs/glossary-and-language.md`

- `vkb glossary add` is the **one command in vkb that writes a file a person otherwise owns**, and
  the narrowness is the point: the caller supplies the meaning, the tool supplies the writing. It is
  **additive** — it never edits or deletes a row. A term that already has a *different* meaning is
  **not written** (`undecided-sense`, the existing meanings listed) unless the caller passes
  `--new-sense`, asserting a genuinely different sense rather than a paraphrase; then the row joins
  the main table like any other (`another-meaning-added`). Acronyms legitimately have several
  meanings, and only the agent that read the document can tell a paraphrase from a new sense, so the
  command makes it say so rather than guessing. Exit codes: 0 written-or-already-there (`added`,
  `another-meaning-added`, `unchanged`), 1 nothing written, 2 `undecided-sense` — decided by the
  caller, never retried blindly. **Do not reinstate the conflict row** (a conflicts section with a
  "conflicts with" note and exit 2 for a person): one batch run filed ~155 of them, most of them
  paraphrases (`docs/decisions.md`, 2026-09-16). Nothing writes a conflicts section; every reader
  still accepts a legacy or hand-made one, and it is not migrated. Do not reinstate a "report candidates, merge later" stage in the batch
  workflow. `vkb glossary scan` still only reports.
- Four things about that lock cost a review round each, and all four are counter-intuitive: **an
  empty lock file means ALIVE** (it is the window between exclusive-create and writing the pid);
  **`EPERM` from `kill(pid, 0)` means ALIVE** (the process exists, it is just another user's);
  **release verifies ownership** before unlinking; and matching is **exact after normalisation**, so a
  paraphrase of a meaning already in the glossary is `undecided-sense` — which is why the batch prompt
  tells agents to `vkb acronym` first. `variantsOf` must never word-split a multi-word cell.
- One `content_language` per corpus; stopwords come from that pack only, but **what a glossary is
  parsed by — its header labels and its uncertain-section markers — is unioned across all packs** so
  a mislabeled corpus still parses. That union is a trap for
  anything vkb *writes*: written vocabulary comes from the pack's own single-value fields
  (`affirmativeValue`, `glossarySections` — `{ uncertain }` only — and `glossaryColumns`), never from a
  unioned list — reading `glossaryHeader[0]` put "Abbreviation" into a Dutch glossary.

### Search — `docs/search.md`

- **One population, one ranking**, index format **v23** — the index is cut from the **join**
  (`lib/content/extraction/FullText.ts`), so every fenced block of `full.txt` is a chunk, fence lines
  are stripped before tokenizing, and `image` on a chunk names a picture's twelve-hex label rather
  than the card `images` entry id it named before that field was retired;
  `SearchOptions.excludeImageChunks` is what keeps a description out of
  `lib/publish/copilot/Brief.ts`. Every chunk also carries its document's card `status` and
  `confidential`. **22 rather than 21 because two lines of development each reached 21** — the card
  stamps on one, the join on the other — and a second line of development reaching the same number is
  a collision, not a merge. Any index whose `formatVersion` is not
  `INDEX_FORMAT_VERSION` is **rebuilt rather than answered out of** — v15 and v16 for their shape,
  v18 for its missing digest, v19 for its missing `reliability`, v20 for its missing `status` and
  `confidential`, **v22 for a card chunk's stripped anchors** — and an index without `ordinal` is
  rebuilt rather than read with it defaulted to 0: "unknown" may never be read as "matches". Same
  refusal for a *missing field* on a file claiming the current version, which is how `loadIndex`
  already treats an absent `stopwords` and now treats a first chunk with no numeric `reliability`:
  filling that one in with 1 would be right until the first corpus switched to `opt-in`. The format
  number is the marker of a *shape* — v18 is `image` alone, v19 is `image` and `textSha256` together,
  and 22 is the first number that means both of the things 21 was claimed for — which is why each of
  the two 21s keeps its own entry in `lib/knowledge/search/Bm25.ts` rather than being folded into the
  merge: a reader holding one of those files has to find its own shape described. A second line of
  development reaching the same number is a collision, not a merge.
  **v23 is the card chunk's anchors.** `searchableTextOf` strips "slide 12", "dia 12" and "pagina's
  3-5" on the way in — but **only a citation that resolves in the document's own anchor universe**,
  which `buildIndex` reads through `anchorUniverseOfExtraction` while the text is open, the same
  reading `vkb lint` makes, so "pagina's 2024" keeps its year and another deck's `slide 40` stays off
  this document's hit; with no document at hand a stated bound applies,
  `MOST_UNITS_A_DOCUMENT_IS_ASSUMED_TO_HAVE` (999), and the **lint keeps the wide reading** because it
  reports rather than deletes. So `slide`, `dia` and a bare page number stop being tokens of the one
  chunk weighted 2.5 — the rule that kept a card image's `kind` out of the index, two formats over —
  and the chunk carries `anchoredKeyPoints` instead, per key point its anchors and its own tokens,
  from which `hitFromChunk` builds `Hit.matchedKeyPointAnchors`. **The strip has exactly one owner**:
  `cardPartTexts` in `lib/pipeline/DenseIndex.ts` strips nothing, cutting a card's dense parts from
  the chunk's already-stripped text, the two pinned equal — only `searchableTextOf` knows the anchor
  universe and can tell a citation from a year. **The bump is the only thing that can
  order the rebuild: no file's mtime moves.** The cards on disk are untouched, so `searchIndexIsStale`
  sees a corpus that has not changed and a v22 index would go on serving chunks whose
  `termFrequencies`, `tokenCount` and `textSha256` were cut from text this build no longer produces,
  with `anchoredKeyPoints` on nothing — every card hit reading as a card that cites none. The dense
  store needs no number of its own for the same change, keying on the part's text.
- `bm25.json`, `index/expansion.json` and the dense store's three files are written through
  `writeFileAtomically` (`lib/platform/AtomicFile.ts`), because
  `Bun.write` truncates the target first and a reader during a sync saw a file that was momentarily
  short.
- **Two populations cannot be sorted together**, so keep exactly one; IDF is a statement about the
  population a term was counted in. **Do not re-propose a language axis without reading
  `ChunkLanguage` in `lib/knowledge/search/Bm25.ts`.** Tokenization is the part that is per language:
  `buildIndex` drops the function words of **all** languages present (`stopwordsForLanguagesPresent`)
  and records the list in `index.stopwords`; `queryTokensFor` is the one way to tokenize against an
  index.
- **Stopwords are matched case-sensitively, before the lower-casing** (`stopwordFormsOf`): `the` and
  `The` are function words, `THE` is not, and the stopword set must hold both spellings. Lower-casing first deleted `IT`, `AS`, `CAN`, `OM` and `PER`. The
  tokenizer still emits lower case, so only the decision is case-sensitive.
- **There is no browser copy of `search()`.** `vkb open`'s Search tab asks `GET /api/search`, which
  runs `hybridSearch` in the server — lexical when no model is loaded, fused when one is — so the
  tokenizer, the expansion, BM25 and the one-list reorder each have exactly one implementation. The
  dashboard's `Explorer.js` carried hand copies of all four until 2026-09-11, kept honest only by a
  spec that executed them against `search()`; why it went is in `docs/decisions.md`. What the page
  still spells for itself can move no hit: the `#N`, `matched:` and `expanded "<q>":` wording,
  copied from `cli/search/SearchCommand.ts` and to be changed with it; the words
  `cli/search/SearchHit.ts` prints for a card status, a summary match and `confidential`, shown as
  badges without its brackets and parentheses (`lib/ui/web/ResultRowParts.tsx`); and the star spelling of a
  rating, `lib/ui/web/ReliabilityStars.ts`, executed against `describeReliability` by
  `lib/ui/ReliabilityStars.spec.ts`.
- Query expansion: the literal at **1.0**, a glossary spelling at **0.5 for the whole expansion**
  (shared across its tokens by `lib/pipeline/ExpansionTable.ts`), a suffix-strip or compound-split
  guess at **0.35** — the two fallbacks fire **only** on a literal with zero document frequency and
  only for a candidate the index holds (`isIndexedTermIn`). A literal is never demoted. Raw glossary
  cells are tokenized **case-sensitively**, never through `normalizeAcronymKey` or `variants`.
  `index/expansion.json` is fingerprinted on the glossary's SHA-256 **and** the index's stopword
  list, refreshed **only** by the stages that were already rewriting the corpus — `vkb sync`,
  `vkb index`, `vkb update`, and the sync, rebuild and label commit a person starts from `vkb open`.
  Additions are always reported.
- Rank fusion (`lib/knowledge/search/util/RankFusionUtil.ts`, k = 60): a fused hit publishes `rank`
  and **no** `score`; each query contributes a list deeper than the final limit before fusing; one
  query is a deliberate special case identical to `search()`. The key is `doc#anchor#ordinal`, and
  `capChunksPerDocument` is exported so `search` and `searchMany` select through one rule.
- **Every chunk carries its document's card `status` and `confidential`, and nothing
  ranks by either** — the half of v22 that arrived as `main`'s v21. They label a hit (`[draft]`, `[archived]`, `[duplicate]`, `confidential`,
  printed only when informative; always present under `--json`). The index records a fingerprint of
  `confidential_markers`, and `searchIndexIsStale` reads a mismatch as stale, because an uncarded
  document's stamp is read off the markers. One exported `hitFromChunk` builds
  every hit for both rankers, because the dense-only copy was once written before `image` existed and
  served a picture description with an extraction's face — and it is what builds
  `matchedKeyPointAnchors` too, out of the chunk's `anchoredKeyPoints` and the query tokens the
  caller matched by: a caller that matched by *meaning* passes none and gets an empty list, which is
  the honest answer rather than a missing key. **A card-chunk hit has an empty snippet**
  and prints `(matched on its summary)`; no hit carries a card path, and `matchedKeyPointAnchors`
  is the one thing that rule lets through, `--json` only. The card keeps its 2.5 weight,
  so a card that matched still places its document — and an unfilled one (`isStubCard`) stamps its
  document's `status` and `confidential` but contributes **no chunk**: its only text is the title,
  usually the filename, which at that weight outranked the document's own text for its own name.
- **Language-tagged phrasings keep each language's best documents through the cut.** `--en`/`--nl`
  are fused like `--also`, and rank fusion rewards agreement: with k = 60 a document both phrasings
  place 12th scores 2/72 while the best one only one language reaches scores 1/61, so any document
  both reach within their first sixty — 2/110 at worst — outranks it, and a document only the other
  language reaches is cut exactly where cross-language recall is the point. So each language's own
  fusion, reliability-weighted like the whole, reserves its top `DOCUMENTS_RESERVED_PER_LANGUAGE`
  (**3, untuned**) through the cut, interleaved — starting from the plain fused cut, a missing
  reserved document takes the place of the lowest entry nothing secures, and the fused first is
  always secured, so `--top 1` is the fused first whatever was reserved (the reserve-first rule it
  replaced evicted it); results stay in fused order, untagged `--also` is
  unchanged, and a language is reserved only against a phrasing that does not carry it.
  `languagesPerQuery` and each hit's `matchedLanguages` are always present, so the `--json` key sets
  are equal plain, tagged and `--lexical`. `vkb coverage` takes the same flags as companion drafts,
  paired section by section by **heading skeleton** (levels and preamble, never heading text) or
  refused with `CoverageRefusedError` naming the first difference.
- **Source reliability acts on the rank and on nothing else**, and the reason is the one
  `ChunkLanguage` records, arriving on a third axis: a BM25 score states one query's terms against
  one population, so multiplying a *score* by a rating makes the displacement a property of the
  query — measured, the same 0.5 rating moved a rank-1 hit to 25 on one query and to 685 on another,
  and on the dense side below every unrated candidate. So a *list's contribution* is multiplied
  instead: `m / (k + rank)`, with `m` from `lib/knowledge/search/util/ReliabilityWeightUtil.ts`
  (`RELIABILITY_FLOOR` **0.5**, not a config key and not to become one — a calibration this tool has
  nowhere to check). A document has one `m` in every list, so a weighted fusion is the unweighted one
  with that document's sum scaled; **nothing is ever removed**, and exclusion stays IGNORED's job.
  `reliabilityWeightFor` in `lib/knowledge/search/Bm25.ts` is the one place a rating becomes that
  number, for `search`, `searchMany` and `hybridSearch` alike. Order matters in the one-query path:
  **cap → reorder → limit**, because the limit applied first would shuffle only the twelve it had
  already cut. The dense list goes in unweighted — no similarity is multiplied by anything.
- **`vkb coverage` is the one ranking that is reliability-blind**, through
  `SearchOptions.reliabilityWeighting: false`, and its rows carry the stars instead: a check for what
  a draft missed must not hide what a person rated low. The option is declared on `SearchOptions`
  rather than on the hybrid options, because `hybridSearch` answers through `searchMany` with no
  dense side and a flag the lexical path could not read would stop working exactly when hybrid
  degraded.

### Dense retrieval — `docs/dense-retrieval.md`

- Every row of the store is keyed on a digest of `model \0 dims \0 title line \0 part text`, and
  staleness is the `(parent key, textSha256)` set difference; no clock decides anything. A chunk
  becomes several **parts** that fuse back onto their parent key. `ensureDenseIndex` has exactly the
  three callers `ensureExpansionTable` has — `lib/pipeline/Rebuild.ts`, `cli/sync/SyncCommand.ts`
  and `lib/tooling/Update.ts` — and a reader must never become a fourth of either.
- **No failure of the stage is a throw, and the guarantee is the stage's, not each caller's**:
  `ensureDenseIndex` answers `failed` with the reason on the result, and callers do not wrap it. It
  briefly was not so, and the same server death a sync shrugged off aborted `vkb index` after
  `bm25.json` had been rewritten. Nothing is written until every missing vector is in hand, and the
  manifest is renamed into place after the other two files.
- Hybrid is **the default since 2026-09-17**, `vkb search` and `vkb coverage` alike, and `--lexical`
  is the way out. It was a flag from 2026-09-09 because the quality difference was unmeasured; the
  measurement that ended that — 33 judged questions over a 420-document corpus, nDCG@10 0.69 lexical
  against 0.76 fused and 0.81 fused in both languages — is in `docs/dense-retrieval.md`, and the
  withdrawn opt-in decision stays in `docs/decisions.md` as superseded. **Say the reading honestly**:
  `docs/design/dense-retrieval.md` §3.2 calls 30 questions the veto set and 100 the floor for reading
  a gate, so 33 clears the first and not the second, and the owner promoted on that. The flag had a
  second reason until 2026-09-11 — the dashboard's browser ranking could never mirror dense
  retrieval — and that one went with the dashboard: `vkb open`'s Search tab asks the server, which
  fuses whenever it holds a model, and is unchanged by the promotion.
  `cli/search/SearchCommand.json.spec.ts` pins that the `--json` key set is identical however the
  flags fall, and that an opted-out corpus now reports `fallback: "disabled"` where it used to say
  `none` — the one fallback a person is not told about, because a corpus that never set
  `embedding_model` is in no state anybody has to clear. `--hybrid` is still accepted and moves no
  hit; it only asks for that notice. In a fan-out none of this arises, because no batch agent is
  handed `vkb search` at all — it rebuilds the shared index in place whenever a sibling's card is
  newer, so it is on the prompt's by-effect ban list (`skill/batch-processing.md`).
- **Two long-lived local processes hold the model**, through one lifecycle,
  `cli/embed/EmbeddingSession.ts`: `vkb embed serve`, which holds it and nothing else — no web
  server, no page, no token — and is **the form an agent starts**: once, in the background, at the
  top of a session that searches, stopped at the end, and never inside a fan-out; and
  `vkb open`, a person's page, which no agent starts. **There is one server per model per machine,
  shared across corpora**, and different models run side by side: the record lives under `~/.vkb`,
  keyed by model. **The slot is claimed by exclusive create and released only by its owner** —
  `claimServerSlot` writes a whole `starting` claim naming its `ownerPid` to a temporary file and
  `link`s it into place before the spawn, so it never exists empty, and re-reads it;
  `publishServerRecord` renames the full record over it once the child answers; `removeServerRecord`
  unlinks only a file still naming that owner — under the glossary lock's rules: an empty file (only
  an older vkb leaves one) is alive while young, `EPERM` is alive, and only a stale slot is taken
  over, after a re-read. A holder that finds the slot held reports it (`vkb embed serve`, exit 0) or
  reuses it (`vkb open`, writing and removing nothing); one whose publish fails checks with
  `readRunningServer` that something really serves before standing down, and otherwise claims once
  more. Both treat SIGTERM as the first Ctrl-C, and both watch their model child: one that dies on
  its own has its slot released at once — `vkb embed serve` exits 1 naming how it died, `vkb open`
  says so and goes on serving the page. The operations `vkb open` runs in
  process — a rebuild, a sync, a label commit — are handed its embedder rather than finding it
  through that record. **An idle-timeout daemon a search could start was rejected.** `vkb open`'s
  index reload key is **size and mtime** over `bm25.json`, `expansion.json` and the three dense files
  (`lib/ui/server/SearchOperation.ts`) — one of the three accepted exceptions the clock invariant
  lists (`searchIndexIsStale`, this reload key, and the slot's `starting`-claim bound), since these
  are files vkb wrote minutes ago — and a corpus with no index gets a 503 naming `vkb index`.

### The worklist — `docs/agent-workflow.md`

- `vkb new` derives its worklist from changelog + checkpoint + cards + manifest; it reads extractions
  only to build diff summaries. Cards record the **manifest** version in `sourceVersion`; the file
  value `"adopted"` (in memory: the sentinel `0`) means adopted-not-reread, and there is no malformed
  state — the schema accepts a whole number from 1, `"adopted"` or null and rejects anything else as
  `card-unreadable`, `0` included (on disk it read to the worklist as adopted while the lint, asking
  for the string, raised nothing), so comparisons still fail closed.
- **A missing card and unfinished prose are state, not events.** "Documents needing a card" and
  "Cards needing prose" ignore the checkpoint and list in-scope documents only, and `vkb status`
  counts exactly their rows. The gate's own no-card sweep stays scoped to the window on purpose:
  widening it would block every checkpoint on a document whose extraction fails. A refused
  checkpoint counts card errors, pending documents and picture findings apart.

## Which way an import may point

**You only import up the tree**, where up means toward `lib/` itself: a feature reaches its group's
level, `lib/`, `lib/constants/` and `lib/utils/`. **Sideways only into its own `util/` folder** —
never into a sibling feature, because that is how two features stop being two features. Something
two of them both need is **promoted** to the level above them rather than imported across.

`lib/ImportDirection.spec.ts` is that rule as a parser-based guard, and it carries the **allowlist of
the edges that exist today** so that the current position is pinned and a *new* one fails. The
allowlist is exact both ways: an entry naming an edge that no longer exists fails too, so whoever
resolves an inversion is told the entry can go. **Two** entries are known layering inversions with a
resolution scoped as separate work — `corpus/label → knowledge/card`, from the sweep and the label
routes asking which documents a card rests on, and `corpus/label → content/extraction`, from the label
routes asking which documents are images — and two more are spec-only
(`content/extraction → knowledge/card`, `content/extraction → pipeline/(flat)`); the rest are edges
the design accepted, each with the sentence saying why.

This paragraph said *four* inversions until 2026-08-28, naming `platform → corpus` and
`corpus/label → pipeline` among them. Both had already gone — the second by the label server taking
its rebuild callback from `vkb label` rather than importing the stage, the first with it — and the
R1 section above says so correctly two screens earlier, so the file contradicted itself. Worth
knowing why it survived: a folder-edge is not a path, so `lib/DocumentedPaths.spec.ts` cannot see it
from either pattern, and the spec pins its own allowlist rather than this prose. **Read the
allowlist, not this sentence, when the two disagree** — it is the one that fails a build.

Two further rules live there because nothing else was checking them: nothing under `lib/` imports
`cli/` (one spec excepted, and named), and **nothing that ships imports `lib/tooling/dev/`** — which
is what makes that folder's devDependency exemption in `eslint.config.js` honest rather than a hope.

## Design invariants — do not propose changes that violate these without reading the rationale first

- The tool never authors an interpretation. `vkb glossary add` is the single, deliberate
  exception, and only to the *writing*: the caller supplies the meaning, the command supplies
  concurrency-safety. It is additive — nothing in vkb edits or deletes a glossary row, and a second
  meaning is written as one more row only when the caller asserts with `--new-sense` that it is a
  different sense, never as an overwrite. A picture description
  is the same division of labour one artifact over: `py/extract.py` measures which pictures a
  document holds, `py/pictures.py` cuts the crop, `vkb picture fill` validates and stores what an
  agent wrote and the join copies it — no line of vkb composes a sentence about what is in a picture,
  and a caption generated from one was refused on this invariant rather than on a measurement.
- **Reliability is a person's; quality is an agent's; vkb computes neither.** A rating in
  `.vkb/labels.json` is the corpus owner's judgment and a card's `quality` is the reading agent's,
  labelled as such and read by nothing. No detector of noisy sources, no rating derived from layout
  risk, from extraction confidence or from an estimate, and no averaging of estimates into a rating.
- **Cards are search signals, read by no agent and verified by nothing.** An agent reaches a card
  only through `vkb search`, where it ranks its document and shows no prose; people read cards in
  `vkb open`'s Corpus tab, in `INDEX.md` and through `vkb doc --card`. `03 - Output/` is write-only for the
  workflow. Every claim written from the corpus is taken from `_extracted/` and, for a
  layout-dependent claim, from the rendered page — never from a card.
- Source paths are private (`~/.vkb/<project-id>/config.json`) — the working directory must
  hold no trace of where the corpus lives, no command prints a source path, and no route of
  `vkb open` serves one — the source list carries mounts and kinds, and
  `cli/open/SourcePathRedaction.ts` takes a path an error happens to quote out of the operation log
  and every refusal.
- **A deleted document leaves nothing behind.** `vkb sync` removes its card *and* its whole
  extraction folder — the text, the sidecar, the archived predecessor, the joined text, the rendered
  pages and the picture crops and descriptions, one
  directory (`cardsWhoseDocumentsHaveAllLeft` + `removeExtractionArtifactsOf`, and
  `deletedDocumentsNoCardNames` for a deleted document no remaining card names). A description another
  document still places survives in *that* document's folder, which is what keying it on the picture
  buys. The card alone was tried first and is half a fix: `py/sync.py`
  marks the record deleted and deliberately leaves `_extracted/` alone, and `buildIndex` walked
  that directory — so the document's **full text** stayed indexed and searchable after its card had
  gone. `buildIndex` now also skips every document the manifest marks deleted, text and card alike, so
  a folder that outlives its document is never searchable. **One wait is deliberate**: every deletion
  still in the review window keeps its folder, and its card when the card holds prose, until
  `vkb new --done`, in case it is half of a move + edit — `vkb card move` needs the one and the person
  deciding needs the other.
  Only a card whose *every* source is deleted qualifies.
  **A second wait has no checkpoint at all**: while a "deleted" document's bytes are still in the
  working copy under a name no written card reads, nothing of it is removed and the sync says where
  they are (`lib/corpus/DeletedContentSurvival.ts`). A file that never left is not a deletion to
  carry out, and only a person can settle the pair.
- **Every artifact keyed on a document's path follows that path when sync reports a rename**, and the
  list is exhaustive by construction: the document's extraction folder, rendered pages and all
  (`py/sync.py`), the card (`migrateCardForRename`) and the document's label
  (`migrateLabelsForRenames`). Adding a fourth such artifact means adding it to sync's step 3b.
  It was four until the pages moved inside the extraction folder, where one directory move carries
  them and `migrateRenderCacheForRename` has nothing left to do. The list stays **three** now that
  `.vkb/labels.json` also holds a reliability rating: the rating is keyed on the same path and
  travels inside the third's migration, which walks both maps by one rule and reports each as its own
  `LabelMigration` — a reader counting *maps* would otherwise find four and go looking for a step
  that does not exist.
  Labels were the one missing until 2026-08-27, and the gap was not cosmetic: an orphaned exact entry
  falls through to the mode default, so a `blacklist` corpus silently readmitted a document somebody
  had excluded, and a `whitelist` one had `applySourceLabels` delete the renamed document's card and
  unlink its extraction — an **authored reading**, for the images whose exact `data` label is the
  thing that permits the read at all, and which nothing can regenerate.
- **The working directory is frozen once processing is done.** A corpus session has a shape:
  sync → extraction → picture descriptions → card filling → index rebuild, and it ends when `vkb new`
  reports no work left. **After that, nothing feeds back.** Querying the corpus and writing a
  deliverable from it must not touch the config, the index directory or a card — so `vkb search`
  and `lib/publish/copilot/Brief.ts` **read** `index/expansion.json` through
  `readExpansionTableIfCurrent` and never call `ensureExpansionTable`, which belongs to the stages
  that were already rewriting the corpus when they got there (`vkb sync`, `vkb index`,
  `vkb update`, and the sync, rebuild and label commit a person starts from `vkb open`).
  A query that quietly recompiled a derived artifact would move a file under a reader who had asked
  a question, and "it is only one line" is exactly how it gets written; `vkb search` had that line
  for a few hours of this branch, and `Brief.ts` had the larger version of it — a `buildIndex` on an
  absent `index/bm25.json` — until 2026-09-09, where a missing index is now refused with the
  `vkb index` to run. **One exception stands, and it predates the rule**: `vkb search` still rebuilds
  the index in place when it finds a card newer than it — **or labels or ratings it was not built
  under**, since `sourceLabelsFingerprint` hashes all four fields of `.vkb/labels.json` — which is
  what makes cards written between syncs searchable without a manual `vkb index` and what keeps a
  hand-edited scope or rating from being answered around. It is flagged here
  rather than defended — it is the same kind of write, kept because removing it would silently
  answer from the pre-edit corpus. The joined text is what a rule of that shape looks like when it is
  got right: `full.txt` is regenerable from the folder, so a reader finding it absent or stale
  **computes the join in memory and writes nothing**, and only the stages that were already
  rewriting the corpus put the file on disk — `vkb sync`, `vkb index` and `vkb update`, and the sync,
  rebuild and label commit a person starts from `vkb open`. `vkb open`
  keeps the rule over HTTP: every GET route writes nothing, pinned over the whole route table, and a
  button that syncs, rebuilds or commits is a person starting the processing cycle, not a query.
- **A clock never decides anything.** Document identity is the content hash; a card's date is
  one the *document* gives itself. File timestamps and properties are recorded and displayed,
  never compared — corpus files are copied, re-exported and re-saved, so they date the file.
  Three exceptions are accepted, and each compares times vkb itself wrote, never a corpus file's:
  **`searchIndexIsStale`**, which compares cards' mtimes against the index's own
  `readPhaseStartedAtMs`; **the served search's reload key** in `lib/ui/server/SearchOperation.ts`,
  size and mtime over index files vkb wrote minutes ago, because hashing them on every keystroke
  would cost more than the search; and **the embedding slot's `starting`-claim bound**,
  `STARTING_CLAIM_BOUND_MILLISECONDS` in `lib/content/Embedding.ts`, which makes a `starting` claim
  older than the bound stale even while its pid answers, because that pid has been reused or its
  owner is suspended (Ctrl-Z, a laptop asleep). A slow cold load cannot trigger it: the owner gives
  up at its own readiness deadline, which is shorter than the bound.
- A card must stay readable across a vkb upgrade, **for a removed field as for an added one**: a
  field added to `CardDocument` is validated **only when present**, `loadCard` merges the file over
  `emptyCardDocument()`, and a field taken out goes on `RETIRED_CARD_FIELDS`, which `loadCard` drops
  unjudged and `saveCard` never writes. Requiring `language` outright made every card in a live
  corpus unreadable the moment vkb was upgraded; a v2 validator judging a v1 `verified` record would
  have done the same.
- A field that holds what a person wrote is stored **losslessly** and flattened only on
  projection. `keyPoints` and the since-retired `changelog` were both split into arrays of sentences
  first, and both destroyed the lead-ins, wrapped bullets and paragraph breaks that carried the meaning.
- Examples in code, tests, templates and docs are always obviously synthetic — `Alex
  Example`, `Example Agency` (`EXA`), `VWO` / `Vereniging Wonen en Omgeving` are the
  established placeholders. Never invent a plausible-looking name.
- The tool, code and comments are English; only corpus *content* vocabulary is localized,
  and all of it lives in `lib/content/language/Language.ts`.

## Nothing is in flight

Nothing is half-built. Every task that is agreed and deliberately **not started** lives in
`docs/backlog.md`, with its reasoning and its measurement, and not here. The file groups them by
kind — data safety, `vkb open`, retrieval gated on measurement, extraction and pictures, code health,
and what is blocked — and its first section, dated, says which one to do next and why. Read the file
rather than a list here: this paragraph used to carry the list, with a count, and it drifted from the
file every time an entry was added or landed.

**One thing is genuinely unfinished, and it is a measurement rather than code.** Dense retrieval
shipped on 2026-09-09 — the store, the fusion `--hybrid` opted into then and every search does now,
`vkb coverage`, `vkb embed`, `vkb serve`
(since 2026-09-12 `vkb embed serve`) and the evaluation harness — and its
**evaluation is only partly done**: fusion was promoted to the default on 2026-09-17 on a
33-question reading (`docs/dense-retrieval.md`), which is above the design's veto set of 30 and
below its 100-question floor for reading a gate, so the promotion is an owner's decision on a
partial measurement and not a gate that was met. What is still unmeasured is unchanged: the model
has not been chosen by
measurement, the fusion constant is the shipped `RECIPROCAL_RANK_CONSTANT`, the quantisation has not
been checked against float32; the three timings were recorded on 2026-09-09 and stand in §3.6 of
the design document, one corpus's numbers rather than a comparison.
`docs/design/dense-retrieval.md` is the design of record, says exactly that in its status line,
and carries the protocol, the six gates and the empty tables to fill. Nothing about the tool waits
on it — `embedding_model` is `none` by default, and a corpus that has not opted in pays nothing for
the new default and behaves as it
always has — but no claim about retrieval *quality* beyond that reading may be made until those
tables have numbers.

Every staged design this repo has recorded is on main: cards-as-JSON, extraction-as-ground-truth
(the sidecar, layout-risk ranking, pre-rendering, per-document language), `vkb glossary add`, the
stopword union, query expansion with rank fusion
(2026-09-08), source reliability (2026-09-11 — the rating in `.vkb/labels.json`, the two-mode label
screen, the rank-side multiplier, index format v20, and the card's unread `quality` estimate;
`docs/design/source-reliability.md` is the design of record and says landed), cards as search
signals (2026-09-11 — card schema v2, no card verification, cards reaching agents only through
`vkb search`, bilingual phrasings with the per-language reservation, and the index format it
numbered 21 — which the merge below renumbered 22, because the other branch had reached 21 too), and
`vkb open` (2026-09-11 — one command, one server and one React page in place of
`vkb dashboard`, `vkb serve`, `vkb label` and the two generated pages, with org charts as a second
source kind; `docs/design/open-ui.md` is the design of record and says landed), and picture
descriptions with the per-document extraction folder (merged 2026-09-12, the last of them — every
derived file of a document in one folder, extractor v13 and the crops, the picture store and
`vkb picture`, the join `full.txt` and the index format it numbered 21 and the merge renumbered 22,
and the two picture batch stages; `docs/design/picture-descriptions.md` is the design of record and
says merged) — except two that are agreed and not started, the Copilot bridge
(`docs/design/copilot-bridge.md`, pre-implementation) and Confluence support
(`docs/design/confluence-support.md`, deferred until such a source exists). Verification as a
recorded state (2026-08-27) was on that list and is not any more: it was withdrawn with card
verification itself, and the reasoning is in `docs/decisions.md`. The
phase-by-phase status list that stood here has been removed rather than updated: every entry named
work that is now simply how the tool behaves, which the Facts section above and `docs/reference.md` describe
as behaviour instead of as news.

**The knowledge graph and the dashboard's timeline were removed on 2026-09-08**, and with them the
graph funnel work, the two-section search, the identity ledger and the dashboard's Graph, Timeline,
Survey and Footprint views. That entry is not a status line: it landed, so it is described as the
tool's behaviour above and in `docs/reference.md` — the note is here only because the funnel and the second
search section were named in this paragraph as staged designs on main, and they no longer exist.
`vkb update`'s step 8 removes what a corpus is still carrying, irreversibly. Its step 9 does the same
for the two HTML pages `vkb open` replaced, which were generated and cost nothing to lose.

One thing that section carried is a decision rather than status, and it lives in
`docs/decisions.md` with the measurement behind it: per-language BM25 (built, withdrawn, superseded by
the stopword union). Extracted files staying `.txt` is there too — text + JSON sidecar is the
recommendation *on record* as the end state, not a stopgap before a JSON switch. The two other
entries this paragraph used to name — the merged corpus+graph ranking and the content-hash fragment
cache — were **purged from that log** by the same change that removed the graph, along with three
more graph-only entries, because each argued against an alternative inside a subsystem that no
longer exists. Do not go looking for them there.

When something genuinely is in flight, say so here with a date and a branch, and delete it in the
change that lands it.
