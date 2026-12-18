# Generated batch workflows: the packet in the prompt, not in a tool result

Status: design of record. Author: the orchestrating session. Shipped 2026-09-09 on branch
`batch-script-budget` — the packet embedded as parts, the manifest's `schemaVersion` 2, and the
per-stage driver. **Amended 2026-09-11: the card stage lost its second opinion.** Card verification
was withdrawn — a card
is a search signal, read by no agent except through `vkb search` and verified by nothing (the
reasoning is in [`docs/decisions.md`](../decisions.md)) — so the verify workflow, its prompt, its agent and its
command went, `vkb batch prepare verify` exits 1 with `CARDS_ARE_NOT_VERIFIED`, and the manifest moved
to `schemaVersion` 3 (3 dropped the verify stage and `needsAPerson`). **Amended again by the picture
work: there are three stages, `describe` → `verify-pictures` → `create`, and only a PICTURE gets a
second opinion** — checked against the crop it was cut from, which is the one piece of evidence a
describer's own words cannot stand in for. The two picture stages are keyed on a picture rather
than on a document, so a chart pasted into three decks is described once; they moved the manifest to
`schemaVersion` **4**, where a batch is documents or pictures and the three image keys a describer
stage once carried are gone. The body below is in the present
tense and describes what the tool does; the measurements under "Why" were taken when the two stages
were card stages and still name the verify agents they counted.
Supersedes the "TURN 1 — fetch the packet" shape of `skill/process-batch.workflow.js`.

## Why

Measured on the first 50-document batch of a real corpus (2026-09-09; the numbers are in
the output folder of that corpus and summarised here):

- A card agent took 4 turns median (3–9), a verify agent 4 (3–19). Every turn re-reads the whole
  context: card agents re-read 87 K tokens each on average, verify agents 179 K. Turn 1 of every
  agent was `vkb card packet` (plus `--part 2`), i.e. a turn spent only on fetching text vkb already
  had on disk before the agent existed.
- The Claude Code harness inlines at most ≈29 KB of one Bash tool result; anything larger is spilled
  to a file. Agents joined `packet` and `packet --part 2` into one command and 21 results in 8
  agents were spilled; those agents ran 7–19 turns instead of 4. The fix in the prompt wording
  ("two separate tool calls") treats the symptom; a prompt has no such cap.
- The orchestrator passed the whole worklist through the Workflow tool's `args` (≈30 KB of JSON
  that also comes back verbatim in the completion notification) and re-read a 130–390 K context on
  every one of its 45 steady-state requests.

The Workflow script API gives a script **no filesystem or process access** — only `args`, `agent()`
and what agents return. So text can reach an agent's first message by exactly two routes: through
`args` (paid for as the orchestrator's output tokens, and echoed back to it) or **baked into the
script file** that the tool reads from disk via `scriptPath` and that the orchestrator never loads
into its own context. The second route is free for the orchestrator and unbounded in size per
document. That is the design: **vkb generates the workflow scripts, with each document's packet
embedded in the file, and the agent's first message already contains everything it would have
fetched.** (Embedded as its *parts*, composed back into a packet inside the script — the refinement
is under "Shape" below, and it changes no character of what an agent reads.)

Expected effect per document (clean-run figures): card agent 4 → 2–3 turns; the
spill class disappears; orchestrator `args` shrink to a path; new tokens per document roughly
unchanged (the packet is the same text, now in the prompt), re-read tokens down by the turns removed
(≈25–40 %).

## Shape

One workflow per stage. `create` is the card stage — one card writer per document. There was a
second card workflow until
2026-09-11, a verify workflow generated after the create run because its prompt needed the
card as `vkb card fill` had stored it; it went with card verification. The picture stages that
replaced the describers inside `create` are `describe` and `verify-pictures`, and they are two
commands for the reason the withdrawn card pair was: the checking prompt is built around the
description as `vkb picture fill` stored it, which does not exist until the describing run has ended.

1. `vkb batch prepare create` → writes `.vkb/batches/<batchId>/create-<n>.workflow.js` (one per
   group), a `create.workflow.js` **driver** beside them, and `manifest.json`; prints the paths (and
   `--json`, where the driver is the `driver` key and the manifest is at `schemaVersion` 4 — 5 since
   2026-09-15, when a document whose stored card holds prose stopped carrying its packet in a script).
2. The orchestrator runs the create **driver** with `Workflow({ scriptPath })` (no `args` needed;
   optional `args` = `{ resumeNote }` only). One call runs the whole batch: a group closes on the
   script byte budget as well as on the group size, so a batch is several scripts, and running those
   one at a time spends an orchestrator turn each while a group smaller than the concurrency cap
   leaves most of the pool idle for its whole length. Running one generated script directly stays the
   way to redo a single group after a fix, and the fallback when the driver will not run.
3. The orchestrator runs `vkb lint`, then `vkb new --done`.

`vkb batch prepare verify` is still recognised and exits 1 with the sentence `vkb card verify` refuses
with, so an orchestrator following instructions written for two stages is told why there is one. A
`verify-…` directory an earlier vkb left under `.vkb/batches/` is deleted by the next prepare: every
agent in it would be told to run a command that now only refuses.

The driver is emitted by `lib/tooling/batch/BatchDriverScript.ts` and **spawns no agent**: every
prompt in a batch still lives in exactly one file. It starts each generated script through
`workflow({ scriptPath })`, records a script that throws rather than letting it take the ones beside
it down — those documents are then in no state list at all, which is a different thing from "not
started" — and merges what the children return through an explicit whitelist. Its own `nextSteps` are
the stage's and are never concatenated from the children, which would name the same next step once
per script; a checking run's are chosen at run time from the merged `picturesReportedUnsound`, and
go back through a describe run when it is not empty. Two things about the runtime are
**unverified**, and are written into the driver's header comment rather than assumed away: whether
concurrent children share one concurrency pool or multiply fleets, and whether resuming the driver
replays what its children completed. Per-script resume stays the documented reliable route.

### `vkb batch prepare create [--group-size N] [--json] [--only <relpath>…]`

- Reads the worklist the way `vkb new --json` does (same collection functions; **no new source of
  truth**): `create` takes `cardsNeedingProse` (+ changed documents with a card, as today). Images
  awaiting a read decision are excluded and listed, exactly as `vkb new` lists them — the generator
  never decides a label.
- For each document builds the packet's **parts** via `assembleCardPacketParts()` in
  `cli/card/CardPacket.ts`, and measures each view by composing them with `composeCardPacket()` —
  the same function `printCardPacket()` composes for `vkb card packet` (`printInParts` is not used
  here; the prompt is not cut into parts). The full view, and only that: there was an `images` view
  beside it, composed for the documents a describer was sent to, and it went with the card's `images`
  map — a picture is described once per picture now, so a describer is sent a **key** rather than a
  document, and its packet is built by `buildPicturePacketSection` in `cli/picture/PictureCommand.ts`
  from the picture's own record. **Which describer agent carries which key is still not the
  generator's business**: the keys are packed across a group at run time, inside the template, so the
  generator emits one packet per key and the script decides how many agents those keys add up to. A
  packet too large to embed is reported exactly as an oversized card packet is, and that agent
  fetches it itself.

  **As parts and not as two strings**, because measured on the first live 20-document script the
  strings were mostly duplication: 116 195 bytes of document map present in both the full packet and
  the images packet, 43 140 bytes of a field contract identical in all twenty, and 33 121 bytes of
  the corpus's conventions likewise. The parts are per document (`header`, `documentMap`, and a
  `writer` half holding the card, the glossary, the diff and the extraction — there was a
  `storedImages` part too, and it went with the card's `images` map);
  the batch states the corpus-wide half once. That script would be ≈297 KB. The composition rule
  then exists twice — `composeCardPacket` here and `composePacket` in the shipped fan-out script,
  which imports nothing — and `lib/ProcessBatchWorkflow.spec.ts` composes with the first and asserts
  the second produced the same characters.
- Writes `.vkb/batches/<batchId>/`: `batchId` = `<stage>-<yyyymmdd>-<8 hex of a hash over the
  document list + packet hashes>` — content-addressed so a regenerated batch with unchanged inputs gets the same id and
  directory (identity, not caching: the Workflow runtime replays only on an explicit
  `resumeFromRunId`, and a re-prepare overwrites the directory), while changed inputs — a packet,
  the describer page list, the group size or the prompt template — give a new id. `manifest.json` records `schemaVersion` 4 (5 since 2026-09-15), stage,
  generatedAt (from the manifest's own clock is fine — scripts must not call `Date`), groups, the
  `driver` that runs them (`{ file, path }`), and per
  document: relpath, cardPath, packet byte size, whether it was embedded or fell back (below), the
  script file it is in. A run with nothing to prepare writes **no manifest and no directory at all**;
  the `driver: null` a reader may meet is a `--json` fact, so that one shape answers both paths.
- **Group size** default 20 (the cap the measured run used), and a second bound on the FILE:
  `GENERATED_SCRIPT_BYTE_BUDGET` (512 000), which closes a group early whenever the next document
  would carry the script past it. The real cap is 524 288 bytes on the file a `scriptPath` names —
  read out of the Claude Code 2.1.250 binary on 2026-09-09 — and `import()` is unavailable inside a
  workflow script, so a script cannot be split across files.
  A document whose packet exceeds `EMBEDDED_PACKET_LIMIT_BYTES` (start at 200 000) is **not**
  truncated: it is emitted with the current fetch-based prompt (`TURN 1 — vkb card packet …`) and
  flagged in the manifest and on stdout. Silent truncation is the failure mode this repo refuses
  everywhere; a 200 KB packet is ≈50 K tokens and still cheaper in the prompt than over four
  spilled tool results. *(Note of 2026-09-15: size is not the only reason a packet is fetched. A
  document whose stored card holds authored prose — `cardHoldsAuthoredProse` in
  `cli/card/CardPacket.ts`: a stale or adopted card, or a scaffold somebody half filled — keeps the
  same fetch-based prompt, because a script under `.vkb/batches/` is readable by every agent of the
  batch and card prose reaches no agent but its own writer; the manifest's `fallbackReason` says
  which of the two it was.)* The two limits are separate per view: a document whose full packet did not
  fit keeps its embedded document map, so its describers still open pages on their first turn.
- Script text: `export const meta = {…}` pure literal; `const EMBEDDED_BATCH = {…}` where every
  string is `JSON.stringify`-ed (packets contain backticks, `${`, backslashes — never interpolate
  them into a template literal); the prompt assembly, schemas, ground rules and the per-stage turn
  plan live in the generated script as they do today; the return summary keeps the shape the docs
  describe (`turnsUsed`, `pagesOpened`, glossary outcomes, `nextSteps`).
- The generator is TypeScript in `lib/tooling/batch/` (string builders with unit tests), not a second
  hand-edited `.js`. `skill/process-batch.workflow.js` is **kept**, and the question of retiring it
  is settled: it is the shipped script, the documented fallback for a hand-built `args` batch, and
  the **one copy of the fan-out's prompts**. A generated script is that file with the data block
  between its two `vkb:batch-header` marker lines replaced and nothing else, so there is exactly one
  prompt source and a generated script cannot have drifted from it.

### The prompts

Create agent (`vkb-document` agent type, opus, effort as today):

```
<ground rules — as today, minus the packet-fetch commands>
Write the summary card for ONE document.        ← first sentence unchanged: py/measure_batch_runs.py keys on it
Document / Card / state lines
THE PACKET (verbatim, the same text `vkb card packet` prints, all parts joined) …
TURN 1 — the pages, all at once (skip when nothing to open)
TURN 2 — one Bash command: vkb card fill … <<'VKB_CARD' … + vkb glossary add …
TURN 3 — the structured result
<field guidance, layout guidance, glossary guidance — as today>
```

Describer agent: as today, with its packet embedded and TURN 1 (fetch) removed — but the packet is a
**picture's**, not a document's images view, and the agent is spawned by the `describe` stage rather
than from inside `create`.

There was a card verify agent too — four turns, the pages, targeted probes, corrections plus
`vkb card verify`, the result — and it went with card verification on 2026-09-11. The
`verify-pictures` agent is not its replacement in miniature: it embeds **no packet at all**, because
what it reads is the crop and the stored description, and placement text it would never open is
budget spent to close a group early.

Keep every phrase the existing spec pins (`lib/ProcessBatchWorkflow.spec.ts`: "Hidden slides are
not exported", "The pages are already on disk", "Do NOT run `vkb render` as a matter of course",
"`kind` is one of …;", "`date` and `language` ARE yours", "Never write a scratch file", "A missing
extraction is a stop", "RANKED SAMPLE", "open ALL of them in ONE message", the `<<'VKB_CARD'`
heredoc, the first sentences) — the spec is the contract, re-pointed at the generated scripts.
Drop "TURN 1 — fetch" and the "no tool result can refuse" sentences; the "TWO SEPARATE Bash tool
calls" rule survives only in the fallback prompt.

### Orchestrator side (skill docs)

[`skill/batch-processing.md`](../../skill/batch-processing.md) and the CLAUDE.md template's processing section change from "build
`args` from `vkb new`" to: `vkb new` → `vkb batch prepare create --json` → one `Workflow({
scriptPath })` on the batch's driver → `vkb lint` → `vkb new --done`. `vkb new` keeps installing the
fallback script as today.
`vkb batch prepare` is a **read** of the corpus plus a write under `.vkb/batches/` (tool machinery,
never knowledge-base content); it is safe in the orchestrator and banned in agents like every other
write.

### What is pinned, and where

- `lib/tooling/batch/GeneratedBatchWorkflow.spec.ts` — emission. A generated script parses as the
  runtime parses one; it is the shipped script byte for byte below the header block; `meta` is a
  pure literal and every script of a batch has a name of its own; a packet full of backticks, `${}`
  and line separators round-trips; the corpus-wide half is stated once however many documents the
  script holds; the batch id changes with a packet and never with the clock; grouping closes on the
  group size and on `GENERATED_SCRIPT_BYTE_BUDGET`.
- `lib/ProcessBatchWorkflow.spec.ts` — behaviour, for the shipped script and the generated ones
  through one fake runtime. Every pinned phrase holds in both; each document's prompt carries its
  own composed packet verbatim, composed by `composeCardPacket` itself rather than by a third copy
  of the rule, so a one-character drift between the two composition functions fails here; a
  hand-built `args` batch carrying a packet STRING still runs and pays no fetch
  turn; no embedded prompt spends a turn on `vkb card packet`.
- `lib/tooling/batch/BatchDriverScript.spec.ts` — emission **and** execution of the driver, against
  fakes mirroring the runtime: every script is run once and no agent is spawned; a child that throws
  is isolated and reported with its `documentCount`; a position the runtime returns nothing for
  becomes a named failure rather than a hole; the aggregation is exactly the whitelist; the
  per-script roll is projected and carries no child summary; with `budget.total` set the children
  run in order.
- `cli/batch/BatchCommand.spec.ts` — the command. `--json` lists scripts, driver and documents;
  `verify` exits 1 with the reason and writes nothing, and an earlier vkb's `verify-…` batch
  directory is removed with the other batches a prepare did not write; an over-large packet is
  left to be fetched, flagged in the manifest and named on stdout, and carries no embedded parts at
  all when the document has no describer to compose them.
- `bun run typecheck`, `bun run lint`, `bun test` green.

### Out of scope here

Re-rendering and CLAUDE.md size — separate levers, measured in the same analysis. The third lever
named here, whether the verify stage's full second pass was warranted, has been settled: it was not,
and the stage was withdrawn on 2026-09-11.
