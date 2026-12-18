# Processing a batch in parallel — the Workflow fan-out

Part of the vkb skill: SKILL.md's "Workflow: processing new/changed documents" sends you here
whenever a batch is big enough to fan out. Read this file **before** launching a run, not while
one is failing — the rules below are each the residue of a measured incident, and the expensive
ones (overlapping runs, agents loading the skill) cannot be corrected mid-flight.

**Around four or more pending documents: run the batch as a `Workflow` fan-out, one agent per
document.** Three or fewer: process them inline. Four is a rule of thumb, not a measured crossover —
each agent *carries* the corpus's `CLAUDE.md` in its context on every turn whether or not it reads
it (measured 2026-09-09, before the managed region was cut: ~13.9k tokens of a `vkb-document` agent's
27.4k-token start), so that fixed onboarding
cost is paid once per agent and has to be earned back. Big decks cross over earlier, a handful of one-page memos
later; adjust when the batch is obviously one or the other.

Past that point the fan-out is *cheaper* than working through the batch inline, not just faster.
Processed in one context, every extraction you read stays in context for the rest of the batch, so
the tenth document carries the nine before it in context, and a long enough run ends in a
compaction that costs fidelity. An agent per document reads its own extraction and nothing else.
The reason this is safe here is that a card is written from one document alone: two agents
processing two documents are never writing to the same place.

**Every agent runs on `model: 'opus'` — set it explicitly on each `agent()` call, never inherit.**
Never pass `isolation: 'worktree'`: the cards have to land in the
real working directory, and a worktree would strand them (a corpus need not be a git repository at
all).

## Concurrency: what actually limits a run

The runtime caps concurrent `agent()` calls at `Math.min(16, Math.max(2, availableParallelism() - 2))`
— read from the CLI binary, not inferred. It is a pure function of the machine's logical core count:
**no environment variable, setting or argument changes it**, and only more cores do (18 logical cores
reaches the ceiling of 16; nothing above that helps). A 10-core machine gets 8 slots.

The cap was **measured as per workflow** rather than per session, on 2026-09-09, so two runs in
flight were two full fleets. Take that with the caveat in the next paragraph: the binary reads as
keyed per **host**, and the two have not been reconciled.

**What that means for the batch driver is not settled.** The driver starts every generated script of
a batch through `workflow({ scriptPath })`, and those children run concurrently unless a token target
is set. What is **known**: the workflow authoring reference says a child script shares the parent's
concurrency cap, agent counter, abort signal and token budget, that scripts nest one level deep, and
that `workflow()` throws when the `scriptPath` cannot be read; the Claude Code binary confirms that
`workflow()` is a script global. What is **unverified**: read out of that same binary (2.1.250, on
2026-09-09) the limiter above appears to be keyed per **host**, while the measurement this section
records made it per workflow. So whether concurrent children share one pool or multiply fleets is not
settled, and the first real batch decides it. Read the run's wall-clock and machine load before
concluding either way.

**`groupSize` does not raise the cap — but it decides how much of the cap you actually use.** It
controls how many documents are admitted to the pipeline before the run waits at a barrier, and a
group no larger than the slot count drains toward idle at every barrier: the group's tail is one
straggler holding the barrier while the other slots sit empty. Measured on one 72-document batch of
the earlier pipeline, whose documents each ran a writer and then a verifier in series, changing
nothing else:

| `groupSize` | mean concurrency (cap 8) | at the cap |
|---|---|---|
| 8 | 4.6 | — |
| 24 | **7.8** | 91% of samples |

So set `groupSize` comfortably **above** the slot count — there is then always work queued, and a
finishing agent's slot refills instead of draining. Size the last group deliberately too: a run of 97
documents at `groupSize: 24` ends on a group of **one**, which is one document running alone with
seven slots idle for its full latency. `groupSize: 25` ends on a group of 22 instead.

**These agents are blocked on inference, not on the machine.** Across a completed 34-agent run, 93%
of wall-clock was model turn latency and 7% was tool execution; no single command was a bottleneck,
and machine load sat at roughly a third of capacity throughout, including with two runs overlapping.
The practical consequence is that the *cap* is a CPU-shaped heuristic applied to I/O-bound work, and
the throughput lever is **turns per agent** — each turn re-reads the agent's whole context — not more
agents. The shipped prompts are built around that: with the packet fetched at run time a card agent's
task is four turns (`vkb card packet`, the pages in one message, one `vkb card fill`, the result),
where the design before the packet measured a median of 17 with exactly one tool call per turn.
**In a batch `vkb batch prepare` generated the fetch turn is gone**, so it is three: the packet is in
the prompt before the agent's first message. The run summary reports
`turnsUsed.card` — one count per document's card agent — so a regression shows up there rather than
in the bill.

**Overlapping two runs is a decision for the person running the batch, not a default.** It does work:
two concurrent 72-document runs each slowed by about a fifth while combined throughput rose by about
half, with the machine still far from saturated. But it multiplies fleets rather than raising the cap,
and it multiplies the blast radius of any interruption — a run stopped mid-write leaves cards in
`documentsDropped`, whose state is unknown and must be hand-inspected, rather than the recoverable
`documentsNotStarted`. Default to one run at a time; overlap only when the person asks for it, and
chunk a batch too big for one run into consecutive runs otherwise. `resumeFromRunId` (below) makes
that cost nothing but wall-clock.

**If agent spawns are blocked, stop and ask — never reshape the workflow to get past the block.**
A safety classifier once refused a batch of spawns, reading a standing "one workflow at a time"
instruction as a ban on spawning agents at all. Restructuring the call to slip past such a check is
exactly the failure mode the check exists to catch, and the work being legitimate does not make it
acceptable. Report what was blocked and get explicit authorisation before running again.

## Measuring a batch

`py/measure_batch_runs.py` reads Claude Code's own subagent transcripts, deduplicates usage per
API response (a transcript line repeats per streamed block, so counting lines inflates every figure),
classifies each run from its prompt — a card write, or, for batches run before 2026-09-11 when the
pipeline still had a verify stage, a verify — and prints turns, tokens raw and
cost-weighted, context at the first and the last turn, pages opened, and wall time. It warns when a
run did not run on the restricted `vkb-document` agent (from the transcript's own agent type; by
turn-1 context when that is missing): the default agent carries every tool definition and cost
roughly half again as much per document, silently.

Run it after a batch, and again before changing any prompt — a prompt edit is only worth shipping
against a before-figure. From the vkb repository checkout (the script is not part of the installed
skill): `python3 py/measure_batch_runs.py --corpus "<working directory>"`, with `--since YYYY-MM-DD`
to scope it to one batch. The design target is **4–5 turns for a card write**; the numbers above are
what to compare against.

## A batch agent must NOT load this skill

**Do not tell a batch agent to invoke the `vkb` skill.** The skill is orchestrator instructions, not
agent baggage: SKILL.md is ~120 KB today against ~20 KB for the managed region a corpus's `CLAUDE.md`
gets from the template (~30 KB before that region was cut), and a subagent re-reads its entire context on **every turn** — a median of
**17 turns** for a card agent and **19** for a verifier, counted this week over 298 runs of the
pre-packet pipeline and deduplicated by API response. (The "43 turns" this paragraph used to quote
counted transcript lines, which repeat once per streamed block: it was ~2.5× too high. The rule did
not depend on the number, and does not now.) The old instruction ("read the corpus instructions and
invoke the `vkb` skill") made every agent carry the whole skill, on every one of those turns, for the
sake of a handful of command signatures.

The replacement keeps the corpus instructions, which are small and are the only place a corpus's own
conventions live, and drops SKILL.md. The same applies to any fan-out you write by hand: **state what
the agent needs, rather than handing it a manual to carry.**

The shipped script therefore gives each agent what it needs directly, and most of it through one
command — or, in a prepared batch, through the prompt itself, which is the same text with no turn
spent on it: `vkb card packet "<card path>"` prints the card as stored, the
document map, the glossary answers, the diff, the corpus's own conventions (the part of `CLAUDE.md`
below vkb's managed region — printed so that a runner which does not inject the file still has them,
and so the agent has no reason to open a file it is already carrying) and the
extraction itself, cut into parts under the 30 KB a tool result may carry inline (a 31 KB result is spooled
to a file and paged back at three turns' cost — measured). The prompt carries only what the packet cannot: the turn plan, what belongs in
each field, and the two layers the text cannot settle (rendered pages, Word mark-up).

The same applies to any fan-out you write by hand: state what the agent needs, rather than handing it
a manual to carry. Syntax-check one before you launch it with
`.claude/skills/vkb/check-workflow-syntax.sh <script>`, run from the working directory — a workflow script mixes top-level `await`
with top-level `return`, so plain `node --check` rejects a correct one, and a fan-out that dies on a
typo has already spent the turn. It parses only, so it catches an unescaped backtick and an empty
`${}` (both are syntax errors) but not a **misspelled** interpolation — `${workignDirectory}` parses
perfectly and then puts `undefined` into a rule, or throws, at run time. Read the rendered prompt as
well.

**A `pipeline` stage must never resolve to `null`, and the authoring reference does not say so.**
It documents that a stage which *throws* drops its item and skips the remaining stages; a stage that
**returns** null does the same thing. Measured 2026-09-09 on a 50-document batch, back when a card run
still began with a page-describing stage: that stage returned null for every document with no pages
worth describing, so 38 of the 50 never had a card agent spawned at all — and the recovery pass classified them as `dropped`, which tells a reader "an
agent died mid-edit, inspect the card" when nothing had touched them. The run reported success. A
batch of ordinary Word and PDF documents, none of which has a page worth describing, would have
processed **nothing**. Return an empty object from an optional stage, never null — and if you write
your own fan-out, make its tests' `pipeline` double drop on a null result too, because a double that
is more forgiving than the runtime cannot fail for the reason production does.

**A batch may arrive as a JSON string.** The runtime has been observed delivering a large `args`
object JSON-encoded. The shipped script accepts either shape, so this needs nothing from you — but
a fan-out you wrote yourself must parse a string `args` too, or it will reject a correct worklist.

**Do not author the script — `vkb batch prepare` generates it.** The command writes one workflow
script per group of documents under `<working directory>/.vkb/batches/<batch id>/`, with **every
document's card packet already inside its agent's opening prompt**, and one `<stage>.workflow.js`
driver beside them that runs the lot. That is the whole reason it exists, and it is worth stating why
a script has to be generated rather than parameterised.

The packet is embedded as **parts** rather than as one string, and composed in the script from
those parts by the one rule `composeCardPacket` in `cli/card/CardPacket.ts` states, mirrored in the
script and pinned by `lib/ProcessBatchWorkflow.spec.ts`. What that buys is duplication removed, not
text changed: the field contract and the corpus's own conventions are the same characters for every
document of a corpus, so a batch states them once rather than once per document. (The split was made
when the document map was carried twice per document as well, once for the writer and once for the
page describer; that second reader is gone, and the parts stayed because the shared block is most of
what they saved.)

Measured on 2026-09-09 by regenerating one corpus's create batch of 313 pending documents with the
generator before and after the split, same worklist, same group size of 20: 21 scripts weighing
10 344 357 bytes became 20 scripts weighing 9 497 861, the data blocks shrank from 8 595 456 to
7 696 341 bytes, and the scripts that reached the full group of 20 went from 3 to 7. The shipped
template grew from 83 281 to 90 076 bytes per script for the composition mirror, which is in those
totals. The byte bound still closes groups on the heavy tail — a document's own extraction is the
bulk of its packet and is not shared with anything — which is what the driver below is for.

A Workflow script has no filesystem and no process access: it sees `args`, `agent()` and what agents
return. So text can reach an agent's first message by exactly two routes — through `args`, which the
orchestrator pays for as output tokens and gets echoed back at it in the completion notification, or
**baked into the script file** the runner reads from disk and the orchestrator never loads at all.
Measured on a 50-document batch (2026-09-09): turn 1 of every agent was `vkb card packet`, a turn
spent fetching text vkb had on disk before the agent existed; and because Claude Code inlines at most
~29 KB of one tool result, 21 of those results were spilled to a file, whose agents ran 7–19 turns
instead of 4. A prompt has no such cap.

### The sequence

**Three stages, in this order: `describe`, `verify-pictures`, `create`.** The pictures come
first and that is not a preference. A description reaches a card agent only spliced into the joined
text its packet prints, so a card written before its document's pictures are described is a card
written from a document with holes in it — and nothing afterwards says so: a description moves no
manifest version, so such a card never reads as stale.

1. **`vkb new`** for the worklist. It stays in the main thread — the worklist has to be read once, by
   one reader. Syncing is not part of the batch at either end: `vkb sync` is the user's command, and
   by the time they ask for a batch they have already run it.
2. **`vkb batch prepare describe --json`**, then run its driver. The unit of work is a picture **key**
   and never a document (below).
3. **`vkb index`**, and this one is what makes the next step find anything. A stage prepares from
   `index/pictures.json`, whose `described`, `verified` and `unsound` flags only `vkb sync`,
   `vkb index` and `vkb update` write — `vkb picture fill` stores the description beside its
   document and leaves the index where it was. Skip it and `verify-pictures` prepares an empty batch
   while a second `describe` re-lists every key that was just described, and pays for a second
   reading that its re-fill writes over the first.
4. **`vkb batch prepare verify-pictures --json`**, then run its driver: the second opinion on what the
   describers wrote.
5. **`vkb index`** again, this time so the verdicts reach the joined text and the search index — a
   description found unsound is spliced for a reader to see and never ranked on — and so
   `index/pictures.json` records the verdicts: until it does, `vkb new` still lists those
   descriptions as awaiting a check, and `vkb new --done` refuses over them. Both picture drivers'
   `nextSteps` say so. Once it does, a key found unsound is back among the pictures awaiting a
   description, and a checking run that reported one returns `nextSteps` through `describe` again:
   run steps 2 to 5 once more for those keys, because `vkb new --done` refuses until each is
   re-described and checked sound. A key found unsound again on that second round is a finding for
   a person: report it with both checkers' notes rather than running a third round, and they settle
   it with their own `vkb picture verify "<key>"` verdict or a corrected `vkb picture fill`.
6. **Scaffold anything `vkb new` reports as `card ✘`** with `vkb card new "<relpath>"`. There is no
   "missing card" state in a batch: an agent handed a path with no file at it cannot tell a missing
   scaffold from a wrong path. `vkb batch prepare` reports such a document rather than preparing it.
7. **`vkb batch prepare create --json`**. It reads the worklist through the same collection functions
   `vkb new` does — no second source of truth — and prints the scripts it wrote and the driver that
   runs them:

   ```
   { "schemaVersion": 6,
     "batchId": "create-20260909-68473ef4",
     "batchDirectory": "<workRoot>/.vkb/batches/create-20260909-68473ef4",
     "scripts": [ { "file": "create-1.workflow.js", "path": "…", "documentCount": 20 } ],
     "driver": { "file": "create.workflow.js", "path": "…" },
     "documents": [ { "relpath", "cardPath", "script", "packetBytes", "packetEmbedded",
                      "fallbackReason" } ],
     "pictures": [ ],
     "skipped": [ { "documentPath", "reason" } ],
     "imagesAwaitingReadDecision": [ … ],
     "nextSteps": [ … ] }
   ```

   A picture batch prints the same document with `pictures` filled in and `documents` empty — one
   shape answers `--json` on all three stages. `driver` is `null` when there was nothing to prepare,
   which is the same run that reports a null `batchId`. `--group-size N` sets items per script
   (default 20 documents, 320 pictures — sixteen agents of twenty keys, the runtime's own concurrency
   ceiling) and `--only` (repeatable) narrows the batch, by relpath on a card stage and by key or
   label on a picture one; an item this stage has no pending work for is refused rather than skipped.
8. **Run the driver — one call for the whole batch**: `Workflow({ scriptPath: "<the driver path it
   printed>" })`. **No `args` at all** — the batch is in the files. A batch is several scripts because
   a group closes on the script byte budget as well as on the group size, and the driver is the file
   that starts every one of them, keeps a script that throws away from the ones beside it, and returns
   one merged summary in the shape a single script returns. It spawns no agent of its own.

   **Running one script directly is the fallback, and the way to redo one group**: every script is
   still named in the manifest and on stdout, and `Workflow({ scriptPath: "<that script's path>" })`
   runs exactly that group. Reach for it when a fix is scoped to one group, and when the driver
   itself will not run.
9. **`vkb lint`**, fix what it reports, then **`vkb new --done`**. There is no *card* verify stage:
   cards are search signals, read by no agent except through `vkb search`, and nothing verifies them
   — `vkb batch prepare verify` and `vkb card verify` exit 1 saying so. The pair that does exist is
   on the picture side, `describe` then `verify-pictures`, and it is two commands rather than two
   stages of one because the checking prompt is built around the description **as `vkb picture fill`
   stored it**, which does not exist until the describing run has ended. What that costs is
   pipelining — a picture no longer starts being checked the moment it is described. What it buys is
   a checking prompt carrying the real stored description, a describing run you can inspect before
   anything is checked, and selective re-checking. Wall-clock is bounded by the concurrency cap
   either way.

`vkb batch prepare` is a **read** of the corpus plus a write under `.vkb/batches/` — tool machinery,
never knowledge-base content. It is safe in the orchestrator and, like every other write, banned in
an agent. Every run clears the batches an earlier run left there, a run with nothing to prepare
included, and `vkb update` clears any an earlier vkb wrote — so the driver it names is the only one
to run.

### What each stage covers

`describe` takes `vkb new`'s `picturesAwaitingDescription`: every picture **key** no folder in the
corpus describes, that the corpus-wide furniture rule does not call an ornament, and that at least one
of its placements makes eligible under `picture_coverage_floor` — plus every key whose description a
check found unsound, which neither rule filters. `verify-pictures` takes
`picturesAwaitingVerification`: every key some folder describes whose description carries no verdict,
filtered by nothing else. Both unfiltered halves have one reason: a description that exists is
spliced wherever its key appears, so one nobody checked is work however it came to be written,
including one `vkb sync` copied in from another document — and so is one a check rejected.

`create` is the one card stage. It takes the worklist's "cards needing prose" — a scaffold, a card
`vkb card move` adopted, a card stamped behind its document — plus any document that changed in this
review window whose card has not been re-read. There is no stage after it: a card is a search signal
and nothing verifies one.

Images awaiting a read decision are listed and never prepared, exactly as `vkb new` lists them:
reading one takes a person's yes about that file, and the answer may turn out to be `ignored`.

**A packet too large to embed is never truncated.** Over 200 000 bytes the document keeps the
fetch-based prompt — `vkb card packet` on turn 1, as before — and is named on stdout and flagged in
the batch manifest. Silent truncation is the failure this refuses: a card written from two thirds of
an extraction reads exactly like one written from all of it.

**Nor is a card's prose ever written into a script.** A card holding authored prose — a stale or
adopted card, or a scaffold somebody half filled (`cardHoldsAuthoredProse`) — holds somebody's
reading, and a file under `.vkb/batches/` is readable by every agent the batch starts — no deny rule
covers it — so that document keeps the fetch-based prompt too, and its own writer is the one agent
`vkb card packet` prints the card to. The manifest's `fallbackReason` says which of the two reasons
applies, and stdout counts the second. A document with **no extraction** is not dispatched at all:
its packet would only say `✘ MISSING — write no card`, so `create` lists it under `skipped` with the
reason, and `vkb new` keeps listing its card as needing prose with the same reason beside it.

### The fallback: `.vkb/process-batch.workflow.js`

`vkb new` still installs the shipped script at `<working directory>/.vkb/process-batch.workflow.js`
and publishes its absolute path as `batchWorkflowScriptPath` in `--json`. **A generated script is
that same file with one data block replaced** — the stage it runs and the batch it runs on — so there
is exactly one copy of the prompts in the tool and a generated script cannot have drifted from it.

Run the fallback directly only when you genuinely cannot prepare a batch (a corpus whose documents
you are assembling by hand, a `documents` list you built from a dead run's journal). It takes the
whole batch through `args`, every agent fetches its own packet, and the run costs the turns the
prepared form removes:

   ```
   Workflow({
     scriptPath: "<batchWorkflowScriptPath from `vkb new --json`>",
     args: {
       workingDirectory: "<abs path to the working directory>",
       contentLanguage:  "<from .vkb/config.json>",
       glossaryPath:     "<kb_dir>/<glossary_file>",
       groupSize: 24,   // optional — documents admitted per group; set it ABOVE the slot count
                        // so the pipeline always has work queued (see Concurrency, above)
       documents: [
         {
           relpath, cardPath, extractionPath,   // cardPath is the `<name>.json` vkb printed
           metaPath: "…",  // optional — the extraction sidecar; derived from extractionPath if omitted
           cardState: "stub"|"stale"|"adopted",
           changed: true|false,
         },
       ],
     },
   })
   ```

   Run that copy, at `<working directory>/.vkb/process-batch.workflow.js`, and never the one beside
   this file: a workflow runner only executes a script it can already read, and the skill link
   `.claude/skills/vkb` resolves into the vkb checkout, outside every corpus by construction, so the
   shipped path is refused before a single agent spawns.

   The fallback fans out one opus writer per document, and nothing follows them — the glossary is
   written by the agents themselves (see below), and nothing verifies a card. It runs **card batches
   only**: its header names the card stage, so a picture batch goes through the scripts
   `vkb batch prepare describe` and `verify-pictures` generate, each naming its own stage — there is
   no combined picture stage, because a checker must not be the agent that wrote what it checks.

### The describe stage

**One agent per twenty picture KEYS, and a key is handed to exactly one agent.** That is the whole of
the packing and the whole of the safety rule at once. A picture pasted into three decks is ONE
description, stored in all three folders, so a stage keyed on documents would order the same read
three times — and `vkb picture fill` refuses the three answers that came back at exit **2**, which is
a person's finding rather than something an agent may retry with `--replace`.

Twenty per agent is the measurement the page-describing stage this replaces settled on, and it carries
over unchanged because the arithmetic is the same: a describer agent costs ~16.9k new tokens of
onboarding before it reads anything, plus ~3.4k per read, so one read per agent spends 83% of a stage
saying hello. Measured 2026-09-09 over 18 decks and 236 pages, twenty reads per agent against one
agent per ten reads of one document: **1,165k new tokens against 1,366k (-15%)** and **300k cache
re-reads against 927k (-68%)**, at **95% judged correctness against 94%**, nothing missed in either
arm. Sonnet was measured in the same run and rejected: no token saving, 85-90% correct, and it misses
the response counts on a title slide. There is no model switch.

Each key's block in the prompt is the whole of `vkb picture packet "<key>"` — the crop's path, the
record's kind and coverage, and the unit's text at every placement — plus the crop's **absolute** path
beside it, because the packet prints a knowledge-base-relative one and an agent works from the working
directory. A packet over `EMBEDDED_PACKET_LIMIT_BYTES` is never truncated: that one key gets a fetch
turn naming it, and no other key in the prompt does.

The describer writes through **`vkb picture fill` and nothing else** — no card, no glossary row, no
scratch file. What it is told, beyond the turn plan:

- **Describe the picture, never its role in the document.** One description is spliced at every
  placement of that key, in this document and in every other one that holds it, so a sentence about
  what it is doing on slide 7 is wrong the moment the same chart turns up on somebody else's slide 3.
  The unit's text is in the packet for legibility — it is what lets a reader make out an axis label —
  and never something the description may depend on.
- **`logo` and `decoration` are the answer for an ornament**, not a paragraph about a corporate logo.
  They are the two kinds `vkb picture fill` accepts beyond the seven kinds of content, they mean "this is
  furniture the rules missed", and the join splices a description filed under either as a one-line
  marker rather than as content.
- **`text` is the words legible inside the picture, verbatim, and empty is a real answer.** A
  photograph carries no words; inventing some is worse than leaving it out. Nothing is reconstructed
  from the surrounding prose — a reading nobody can check is what the next pass has to throw away.
- **A key with no crop on disk is reported and described not at all.**
- **A `REJECTED` reading in a packet is evidence of a mistake, not a draft.** A key whose description
  a check found unsound comes back with the rejected description and legible text, and the checker's
  `unresolved` notes as what did not hold; the describer reads the crop afresh and keeps nothing of
  the rejected words that the crop does not show.

### The verify-pictures stage

The same packing, the same twenty per agent, and one thing deliberately withheld: **the checker is
handed the crop and the stored description and nothing else** — not the unit's text, not the card, not
the extraction. A description that agrees with the slide's prose and disagrees with the chart is
exactly the case this pass exists to catch, so an agent holding the text has been handed the wrong
thing to agree with.

So a `verify-pictures` batch carries **no packet at all**, and its manifest rows say so: `packetBytes`
is `null`, `packetEmbedded` is `false` and `fallbackReason` stays `null`, because a fallback is a
packet that did not fit and this stage never built one. It was embedded anyway once — text no prompt
printed, counted against the script byte budget, closing groups early on a corpus of long slides.

It records a verdict through **`vkb picture verify "<key>"`** — `{"sound": …, "unresolved": [...]}` on
stdin — for every picture it could open, **including the ones it found sound**: a sound description
with no record is indistinguishable from one nobody opened, which is the whole reason the pass exists.
It may **not** rewrite a description: `vkb picture fill` is the describer's command, and a correction
signed by the reviewer is one agent writing and approving one reading. What is wrong goes in
`unresolved`, and an unsound verdict sends the key back to the next describe run with those notes in
its packet, as what did not hold.

The page-describing stage that used to run inside a `create` batch — `pagesWorthDescribing`, the
first-fit-decreasing packing of page anchors across a group, the `images` entries handed to each
document's writer — **is gone**. A picture is described once per key by the two stages above rather
than once per placement inside every batch that happens to touch the document, and the description
lives in the joined text — which is what the card packet prints as its extraction, every stored
description fenced in place with its verdict. A description is where a value↔item claim starts and
never what settles it: the page is still where the pairing is checked.

### Reading the result

**Read the run's return value before doing anything else.** Every input document comes back in
exactly one state, and only `documentsWritten` is done: the agent filled its card. Each of the
others needs a decision from you:
- `documentsBlocked` — the agent read the document and deliberately wrote nothing, with a reason
  (usually no extraction).
- `documentsDropped` — a stage threw, or the card agent died mid-run. **State unknown**: the agent
  may have filled the card or not — never half of it, since `vkb card fill` validates the whole
  patch before it writes a byte — so trust neither outcome and never open the card file to find
  out. Run `vkb card packet "<card path>"` to see the card as `card fill` stored it, and `vkb lint`
  for what is still missing; a card that is still a scaffold goes into the next batch.
- `documentsNotStarted` — the run stopped between groups before this document's group began, so no
  agent ever opened its card. Unlike `documentsDropped` there is nothing to inspect: re-run the batch
  with just these, or resume (below). This list is only ever non-empty when a target was set for the
  turn; without one, no group is skipped.
- `scripts` — **driver runs only**: `[ { file, documentCount, error } ]`, the roll call of the
  scripts it ran. A projection and not a copy of what each child returned: every child's content is
  already in the merged lists here, so a script's own summary is not repeated under it.
- `scriptsFailed` — **driver runs only**: `[ { file, documentCount, error } ]`, one entry per
  generated script that returned nothing at all. Those documents are in **no** state list above, so
  this is the only place they are counted and the only thing that explains a short batch. It is a
  different claim from `documentsNotStarted`, which is about the token budget. Re-run the named
  script directly — it is a `scriptPath` of its own.
- `unverifiableClaims` — what a writer dropped or left unasserted because it could not check the
  claim against the source (an unrenderable page, a layout-dependent claim), per document.
- `glossary.termsGivenAnotherMeaning` — terms an agent added a further meaning to with
  `--new-sense`, because the glossary already recorded a different sense of them. Informational,
  not a to-do: an acronym legitimately means different things in different documents, and
  `vkb acronym` prints every meaning with "context decides". `glossary.termsRecorded` is the full
  list, these included.
- `turnsUsed.card` and `pagesOpened` — each writer's self-reported turn count and the pages it
  opened, so a regression in the turn budget or a drift back to opening every page shows here.
- `nextSteps` — where the run says to go next. A `create` run sends you to `vkb lint` and the
  checkpoint, because a written card is a finished one.

A **picture** run answers with keys rather than relpaths, and the states mean the same things one item
shape over. `picturesDescribed` is done. `picturesVerified` is every key a verdict was recorded for,
and is done except the keys also under `picturesReportedUnsound`, whose verdict says the description
does not hold up. On a first round those need no decision, because the corpus re-offers them: once
`vkb index` has recorded the verdict, `vkb new` lists each under `picturesAwaitingDescription` again
and `vkb new --done` refuses over it, so one more `describe` and `verify-pictures` round re-reads
them — the describer handed the rejected reading and the checker's notes as evidence, never as a
draft. `vkb picture fill` with new words drops the verdict, so the next `vkb index` queues the new
reading for a check; the rejected words themselves it refuses at exit 1. A key reported unsound on
that second round is a finding for a person: report it with both checkers' notes rather than
running a third round, and they settle it with their own `vkb picture verify "<key>"` verdict or a
corrected `vkb picture fill`. `picturesBlocked` is an agent that ran and deliberately wrote nothing,
with its reason (usually no crop on disk); `picturesDropped` is an agent that returned nothing, so a
`vkb picture fill` may have landed before it died and the file on disk is the only truth;
`picturesNotStarted` is the token budget stopping a wave, with nothing written and nothing to inspect.
`unresolvedFindings` is what the checkers could not settle, per key — the same list `vkb picture verify`
records on the description itself.

The checking pass records its verdict **on the description**, with `vkb picture verify`, so these
lists are not the only copy: a description carrying no verdict is what the next `verify-pictures`
prepare picks up, which is what keeps the pass incremental — without the record, a corpus whose
history nobody can reconstruct has only one recovery, which is to re-check all of it. A picture run's
`nextSteps` therefore goes through `vkb index` — the flags a stage prepares from live in
`index/pictures.json`, which only `vkb sync`, `vkb index` and `vkb update` rebuild.

A fan-out is exactly where an unverifiable claim quietly becomes an asserted one, and where a
dropped document looks like a finished one. Then `vkb lint`, fix what it reports, and only then
`vkb new --done`.

**When a run dies part-way, resume it — do not relaunch it.** The `Workflow` tool returns a `runId`,
and `Workflow({ scriptPath, resumeFromRunId })` replays every completed `agent()` call from the run's
journal instantly, running only the calls that never finished. Relaunching instead re-pays for every
card that was already written, which is both slower and pointless. A generated script
takes no `args` at all, so an unchanged script is a 100% cache hit by itself — and a re-prepared batch
whose documents, packet parts and corpus-wide shared text are unchanged lands at the same `batchId`,
because the id is a hash over exactly those and never over the clock. Running the fallback instead, pass the same `args`: an
unchanged script plus unchanged args is the same cache hit, and a changed `documents` list re-runs
from the first entry that moved.

**Resume the generated script, not the driver.** Per-script resume is the documented route and stays
the reliable one: the run that died is a `scriptPath` in the batch manifest, and resuming it replays
that group's completed `agent()` calls. Resuming the **driver**
(`Workflow({ scriptPath: "<the driver path>", resumeFromRunId })`) is unverified — nothing has
established what a parent's journal replays for its children — so treat it as untested rather than as
broken, and reach for the per-script resume when a run has to come back.

If you are unsure what a dead run actually completed, read its journal rather than inferring it:
`<transcriptDir>/journal.jsonl` records each agent's real return value. Two traps when rebuilding a
worklist from it, both of which silently *shrink* the list of work left to do — the dangerous
direction. First, **normalize Unicode**: a path containing `ë` may be NFD in the journal and NFC in
`vkb new`'s output, so a naive comparison drops those documents as though they were done. Second,
**derive the remainder from `vkb new`'s "cards needing prose"**, never from the journal's list of
cards written this run: an agent that died mid-fill can leave a card behind with no journal entry
at all. Whether a card still needs prose is a property of the corpus — a stub, an adopted card, a
card stamped behind its document — and `vkb new` reads it from the cards themselves, whichever run
the agent died in.

Edit the shipped script rather than writing a new one when a corpus needs something different; a
hand-rolled fan-out is where the "never checkpoint from an agent" rule gets forgotten.

**The glossary is written by the agents themselves, with `vkb glossary add`.** It used to be the one
shared write the fan-out was forbidden to make: `<kb_dir>/<glossary_file>` is a single Markdown
table, concurrent appends to it lose rows, so every agent *reported* its candidates and a final opus
agent merged the lot. That barrier is gone. `vkb glossary add` locks the file around
read-decide-write, replaces it atomically and never edits or deletes a row, so the agent that worked
a term out writes it there and then — with the passage that settled the meaning still in front of
it, instead of a later agent re-deriving it from a JSON blob.

Three consequences worth stating, because the old design's failure modes are gone with it:

- **A shared term is no longer settled by whoever finished last — and no longer handed to a person
  either.** "Identical" means **byte-identical after normalisation** (case, spacing, bold markers, a
  trailing full stop) — not "means the same thing". Two agents that both resolve `TCO` correctly,
  one writing `Total Cost of Ownership` and the other `Totale eigendomskosten`, are not identical,
  and no string comparison can tell that pair from a term that genuinely means two things. So the
  command does not guess: a term that already has a different meaning is **not written**, and
  `vkb glossary add` exits **2** (`undecided-sense`) with the existing meanings listed. The agent,
  which has the passage in front of it, decides — a paraphrase is dropped and the glossary's wording
  reused; a genuinely different sense is re-run with `--new-sense` and lands in the main table as
  one more row (`another-meaning-added`). Until 2026-09-16 that case was filed as a `conflict` row
  in a section of its own for a person to settle, and one batch run over a real corpus measured what
  that cost: ~155 conflict rows, most of them paraphrases of a meaning already recorded and only a
  handful genuinely different senses of one acronym — so a person had ~155 rows to close, most of
  which were no disagreement at all. The record is in `docs/decisions.md`. The per-document prompt still tells the agent to run
  `vkb acronym` **first** — once, for every term it collected, since the command takes N of them —
  and reuse the glossary's own wording where it already has one; that is what keeps an exit 2 rare.
  One call rather than one per term is not tidiness: a measured run of 183 agents over ~90 documents
  made 565 one-term calls, and every one of those answers stayed in its agent's context for the rest
  of that agent's life.
- **Chunking a batch across consecutive runs no longer reconciles a term piecemeal.** There is no
  per-run merge to be partial: every add sees the glossary as it stands at that moment, whatever run
  wrote the rows already there.
- **Say it in the per-document prompt**: *record terms with `vkb glossary add` as you read; never
  edit the glossary file by hand* — a hand edit is exactly the read-modify-write the lock exists to
  prevent, and it is the one way an agent can still lose a sibling's row.

**What a document agent must never run — state the ban by effect, not as a list of spellings:** no
command that writes anything outside its own card. That is `vkb sync` (mutates the mirror mid-batch),
`vkb new --done` (sets the checkpoint for work it cannot see), `vkb index` (rebuilds the shared
search index while siblings are still writing), `vkb search` (rebuilds that same index in place
whenever any card is newer than it — after a sibling's fill, every search), `vkb card move`,
`vkb update`, `vkb config set`, and `--force` in any form. Banning spellings rather than effects is
how a new spelling slips through.
`vkb glossary add` is the deliberate exception (locked, additive, never overwrites), and so is
`vkb card fill` on the agent's **own** card — that is the write it exists to make, and it touches
nothing else.

**Subagents do not search at all.** `vkb search` is on the by-effect ban list with `vkb index`,
because it is one in effect: it rebuilds the whole index in place whenever it finds a card newer than
the index, and mid-batch that is every search after any sibling's fill — up to sixteen agents each
running the full rebuild. A card writer has nothing to look up in the rest of the corpus anyway: its
card describes one document and everything that document says is in its packet, and `vkb acronym`
answers what the glossary holds. Dense retrieval — the fusion every `vkb search` does by default
since 2026-09-17 — and
`vkb embed serve` belong to the answering and deliverable workflows in `skill/SKILL.md`, where one
reader asks a broad question and a model load is paid once. So do not have agents start
`vkb embed serve` either — a long-lived process started inside a fan-out is one nobody
is left to stop — and no agent starts `vkb open`, which is the user's page. Give each agent
exactly one document, and give it **the card path `vkb new` printed**, never one reconstructed from
the document name — the collision case (`Report (Q2).json`) means a reconstructed path silently
writes into another document's card, and in a fan-out nobody is watching that agent's tool calls.

Each per-document prompt has to be self-contained, because the agent starts with none of this
session's context: the working directory, the document's relpath, its card path, the corpus
`content_language`, where the packet is (in the prompt, or fetched on the first turn) and that the
card is written with `vkb card fill` rather than edited, and — for a stale or adopted card — that the
prose is revised against what moved and the fill carries `--restamp` (the packet prints the diff for
a stale card, and says **PARTIAL** when the card predates the one archived extraction; an adopted
card has nothing earlier to compare with, so its writer re-reads the whole extraction).

**The card goes through a quoted heredoc, never a scratch file.** The fan-out's agents share one
scratchpad directory, so a patch file is a race, not a convention: measured on a 17-document run,
back when the prompt said `< /tmp/patch.json`, six of the seventeen card agents had a sibling's patch
— another document's prose — land in their card between their write and their fill, invisible to a
path check because their own `sources` line still read correctly. The shipped prompt writes the card
inside the fill command itself (`vkb card fill "<card path>" <<'VKB_CARD' … VKB_CARD`), which leaves
nothing on disk to collide on and is one turn where a Write-then-fill was two.
`lib/ProcessBatchWorkflow.spec.ts` fails if a redirect from a file comes back.

The sidecar is what makes a fan-out agent cheaper *and* more accurate at once, so a hand-rolled
prompt that omits it gives up both. It carries the anchors the document really has (the only legal
citations for it), a per-anchor flag naming which ones hold a claim the text layer cannot settle,
the tables with their cells still in a grid, the detected language, a deck's per-anchor `hidden` and
`renderedPage`, and `render.directory` — the
pages **already rendered** by `vkb sync`, under the knowledge base. Tell the agent to open
`<render.directory>/page-<N>.png` and to treat `vkb render` as the fallback for a document whose
sidecar says `render.status: "failed"`. **On a deck, that `N` is the anchor's own `renderedPage`,
never its slide number**: a hidden slide is not exported, so from the first one onward `page-N.png`
shows a different slide than `slide N`, and an agent told to open the slide number reports a
confident reading of the wrong page. A `renderedPage` of `null` says the slide is hidden and has no
page image, which makes a layout-dependent claim about it unverifiable rather than settled from the
text. An agent told to render as a matter of course runs
LibreOffice once per document inside a parallel batch, which is precisely the cost the pre-render
was added to remove. Have it
return a structured result: the card path, each glossary term it recorded and the outcome vkb
printed for it (`added` / `another-meaning-added` / `unchanged` / `undecided-sense`), the pages it opened, its own turn count,
and **every claim it could not verify** (an unrenderable page, a layout-dependent claim it had to
drop). That last field is the one worth reading — a silent fan-out is exactly where an unverifiable
claim turns into an asserted one.
