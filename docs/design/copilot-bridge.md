# The Copilot bridge — vkb with M365 Copilot as the only reader

> **A design somebody is meant to act on, so its paths are kept current.** This document is not a
> decision log: the root `CLAUDE.md` sends a reader here before extending
> `lib/publish/copilot/`, and a stale module path sends that reader to a file that does not exist.
> `lib/DocumentedPaths.spec.ts` **scans** `docs/design/` for that reason. Citations name
> constructs rather than line numbers, which is the half of a reference that stays true.

> **The knowledge graph was removed from vkb on 2026-09-08, and this document was written when it
> was still there.** Everything the bridge said about entities, relations, identity adjudication and
> the ledger is gone with it: §5.4 (`adjudicate_identities`) is deleted rather than repointed, and
> its number is left vacant so every other section reference still points where it did, and
> the graph vocabulary is out of §5.1's template, §3's handle kinds, §6's blind-runner changes,
> §7's deny list and §12's phases. What that removes from the design is a *task type*, not a
> mechanism — the boundary, the protocol, the driver and the threat model never depended on the
> graph. §13 keeps its one graph-touching entry with a superseded marker rather than losing the
> reasoning: what that entry rejected was rejected for reasons that still hold without the graph,
> and the marker says which half of its argument the removal took.

> **On 2026-09-11 vkb stopped verifying cards, and this document was amended for it.** A card is a
> search signal: no agent reads one except through `vkb search`, where it ranks its document and shows
> no prose, and nothing verifies it — and Copilot, as the only reader of a tenant corpus, is an agent
> too. So §5.2 (`verify_card`) is **withdrawn**, its number left vacant as §5.4's was so every other
> reference still points where it did; §5.1's card-field rules follow card schema v2; §5.5 asks in
> both languages and carries each document's status into the prompt; §12's phase 4 loses the task;
> and §13 records the decision. The packs lost `--include-prose` the same day, for the same reason.

> **On 2026-09-11 a document's derived files became one folder, and only the paths here moved for
> it.** `_extracted/<relpath>.txt` is `_extracted/<relpath>/text.txt`, the sidecar sits beside it as
> `meta.json`, and `_rendered/` is gone — the rendered pages are `pages/` inside that same folder, so
> §7's deny list needs no rule for a tree that no longer exists. Nothing about the bridge depends on
> the layout: the attachments, the protocol and the threat model name the same files under a
> different spelling.

Status: **design of record, pre-implementation** (agreed 2026-08-27, amended 2026-09-08 for the
graph removal, 2026-09-11 for cards as search signals and for the per-document extraction folder).
Nothing in this
document ships yet; the phases in §12 build it. When a phase lands, this document is
updated in the same change — the discipline CLAUDE.md already applies to itself.

Read this before proposing changes to the bridge: §13 records what was
already considered and rejected, and several sections exist precisely because the
obvious design was tried on paper and falsified during review.

---

## 1. Purpose and model

Some corpora live in an M365 tenant under an authorization boundary that vkb's current
workflow inverts: **M365 Copilot is permitted to read the documents; Claude is not.**
Today, Claude-side agents read extractions and author cards. In a bridge-mode corpus
that is exactly what must never happen.

The bridge keeps vkb's structural value — sync and fingerprinting, extraction with its
anchor universe, cards-as-index, BM25, the dashboard — and moves
every act of *reading* to M365 Copilot, driven through its web chat in a browser.

**Actors.**

- **The user** — works in the corpus working directory, talks to Claude, reads
  Copilot's answers as files, settles conflicts and quarantines.
- **The corpus session (Claude, interactive)** — runs the mechanical pipeline (sync,
  worklists, scaffolds, index builds) and submits bridge tasks. Blind:
  defense-in-depth tier (§7).
- **The bridge supervisor (Sonnet agent, optional)** — babysits long batch runs
  through exactly one envelope-typed tool. Blind: structural tier (§7).
- **The driver** — a deterministic process (no LLM) that owns the browser session,
  composes turns, uploads attachments, scrapes replies, validates envelopes, runs vkb
  commands, and files everything content-bearing where no LLM looks.
- **M365 Copilot** — the only reader. Authors card patches, verification verdicts,
  glossary meanings and corpus answers; may request materials mid-task.

**The boundary, stated precisely.** No corpus-derived text ever enters any Claude
model's context, in either direction. "Corpus-derived text" includes: document and
extraction text, rendered pages, card bodies, search snippets, diff hunks, glossary
terms and meanings, sheet names, and everything Copilot writes
(answers, refusal prose, chat small talk). What Claude may see: corpus-relative paths
and filenames, content hashes, sizes, counts, versions, timestamps, enum states, exit
codes.

**Accepted risks, stated rather than hidden.**

- **Relpaths and filenames are visible to Claude.** Claude holds the synced mirror;
  filenames are often sentences. This is inherent to the model and accepted by the
  corpus owner. One narrowing: a document whose filename carries a confidential marker
  (`confidentialMarkersIn`, `lib/knowledge/card/Card.ts`) appears in LLM-visible artifacts as an
  opaque handle, never as a relpath (§8, T20).
- **Copilot believing a lying document** cannot be caught by this system — see §8,
  "unmitigable residuals".

---

## 2. Architecture overview

Two planes, one boundary:

- **Control plane** — LLM-visible protocol envelopes: JSON-RPC 2.0 subset, every value
  from a closed set of content-free kinds (§3). This is all Claude ever sees.
- **Data plane** — payloads: attachments going out, fenced payload blocks coming back,
  vkb stdout/stderr, card patches, answers. Moved exclusively by the driver; stored in
  payload-class files; never surfaced to an LLM.

```mermaid
flowchart LR
  subgraph BLIND["Claude side — blind: no corpus text, ever"]
    USER["User ↔ corpus session<br/>(defense-in-depth tier)"]
    SUP["Bridge supervisor agent<br/>one envelope tool, no Bash<br/>(structural tier)"]
    STATUS[("Journal, LLM-visible half:<br/>status.json, stripped envelopes,<br/>attachment digests, exit codes")]
  end
  subgraph DRIVER["bridge driver — deterministic, sees content, no LLM"]
    COMPOSE["Turn composer<br/>templates + metadata slots"]
    SCRAPE["Scraper + validator<br/>nonce-tagged fences"]
    RUNNER["Blind runner<br/>argv in, exit code out"]
    PAYLOAD[("Journal, payload half:<br/>raw replies, blocks,<br/>handle maps, cmd out/err")]
  end
  subgraph TENANT["M365 tenant — the only authorized reader"]
    COPILOT["M365 Copilot chat<br/>work mode, fresh chat per task"]
  end
  CORPUS[("Working directory:<br/>mirror, _extracted,<br/>summaries, index")]
  USER -->|"submit / status<br/>(envelopes only)"| SUP
  SUP -->|"submit(task, handles)"| COMPOSE
  COMPOSE -->|"prompt + attachments"| COPILOT
  COPILOT -->|"reply: vkb-rpc<br/>+ vkb-payload"| SCRAPE
  SCRAPE -->|"content"| PAYLOAD
  PAYLOAD --> RUNNER
  RUNNER -->|"card fill, glossary add,<br/>extract fill"| CORPUS
  CORPUS -->|"bytes to attach"| COMPOSE
  SCRAPE -->|"validated envelopes only"| STATUS
  STATUS --> SUP
```

The driver is not an agent. It is a state machine whose every branch is code. The LLMs
in this picture orchestrate and supervise; neither can reach the data plane, and the
happy path involves no LLM at all.

---

## 3. Protocol `vkb-rpc/1`

JSON-RPC 2.0 subset, carried inside Copilot chat turns. One fenced `vkb-rpc` block per
Copilot reply holds an array of envelopes; content rides in sibling `vkb-payload`
blocks.

### 3.1 Fences and the nonce

Fence recognition requires a fresh per-turn nonce in the fence info string:

    ```vkb-rpc n=4f2a…(128-bit hex)…
    [ { "pv": 1, "id": "01J…TASK.3", "method": "done", … } ]
    ```

The driver mints the nonce when composing the turn, instructs Copilot to echo it on
every fence of the reply, and never writes it to any file Copilot could read back. A
fence without the current turn's nonce — including a literal ` ```vkb-rpc ` inside a
*document* that Copilot quotes — classifies as **payload, never control**. This is the
forged-frame defense (§8, T3): documents are untrusted input, and "text that looks
like protocol" must have no power.

### 3.2 Content-free by construction: the six value kinds

The envelope validator accepts only these value kinds anywhere in `params`/`result`;
any string not matching one is rejected before the envelope is stored:

| kind | form | example |
|---|---|---|
| enum token | closed vocabulary shipped in-repo | `"high"`, `"card_patch"`, `"refused-policy"` |
| ordinal | non-negative integer | `7` |
| attachment ref | `att:<n>` — position in the turn's attachment list | `"att:3"` |
| opaque handle | `t:<n>` term, `a:<n>` anchor, `p:<n>` payload block | `"t:12"` |
| relpath | must exist in `manifest.json` (accepted risk, §1) | `"Example Agency roadmap.pptx"` |
| digest / date | 64-hex sha256; `YYYY-MM-DD` | — |

**There are no free-text fields.** No `reason`, no `note`, no `message`. Anything
textual — a search query Copilot wants run, an evidence sentence, refusal prose — is a
payload block, referenced from the envelope as `p:<n>`. The driver pipes those bytes
where they need to go (a file, stdin) without any LLM seeing them.

**Handles are request-scoped.** `handles.json` (payload-class) maps `a:5 → sheet Orders`,
`t:3 → EXA-1`. Handles exist because some of the "ids" of this system are content: anchor labels for
workbooks embed sheet names (`lib/content/extraction/Anchors.ts`) and glossary terms are corpus
vocabulary. The driver resolves handles when building argv or composing turns — never when
reporting.

### 3.3 Method vocabulary

**Claude → Copilot (task types).** `process_document`, `answer_query`, `author_glossary` (§5;
`verify_card` was withdrawn 2026-09-11, §5.2), plus: `read_image` (an authored image
reading; permission already gated per file by `labels.json`), `settle_layout_claim` (a
claim only the rendered page arbitrates), `consolidate` (multi-chunk merge, §5.6).

**Copilot → Claude (mid-task requests).** `get_extraction{doc}`,
`get_context{doc, anchor: a:<n>}`, `get_render_pages{doc, anchors: [a:<n>]}`,
`get_source_file{doc}`, `run_search{query: p:<n>, top}`, `get_card{cardPath}` (only ever the
card `process_document` is writing — the one reader a card has outside search, as `vkb card packet`
is for a batch writer),
`list_anchors{doc}`, `get_glossary_excerpt{terms: [t:<n>]}`, `get_diff{doc}`. Three terminals: `done{payloadBlocks:[…]}`, `refuse{code}`,
`need_human{code}`. Every request is answered as a **file attachment on the next
turn**, produced by the blind runner (§6) — never as inline text composed by anything
that read it.

### 3.4 Hygiene laws

- `pv: 1` on every envelope; a version mismatch fails the task — no downgrade
  negotiation.
- `id = "<task ULID>.<seq>"`; an unknown or repeated id is `ui_drift`, not a retry —
  a drifted scrape can silently truncate, so it halts the queue (§4).
- Envelope ≤ 4 KiB, ≤ 24 keys, arrays ≤ 64 items, any string ≤ 128 chars.
- Method allowlist; every `doc`/`cardPath` validated against the manifest before use;
  per-task request budget (§8, T13/T17).
- **Content-free error contract**: a validator error names a JSON Pointer and a rule
  id from a closed enum — never a value:

  ```json
  {"error": {"code": -32602, "data": {"pointer": "/params/anchor", "rule": "not-an-anchor-handle", "pv": 1}}}
  ```

  This contract binds the bridge's own validators *and* every vkb command the bridge
  invokes (§6): today `card fill` echoes the card's own prose in its messages
  (`lib/knowledge/card/CardSchema.ts` quotes a date's text back when its grammar does not parse),
  and JSON-schema libraries quote instances by default. Neither is acceptable on this
  path.

---

## 4. The driver

### 4.1 Process model

Split, on the label-server precedent (now `lib/ui/server/OpenServer.ts` — loopback-only, token
gate at startup, guarded commit): **`vkb bridge serve`** owns the persistent
logged-in browser profile behind a `127.0.0.1` socket, because the login is
interactive and expensive; **short-lived per-task processes** run one task each
against it, so a crashed task takes neither the session nor the next task's fresh
chat with it.

The profile directory is a live credential store: `0700`, outside the working
directory, git-ignored everywhere, never journaled.

### 4.2 Task lifecycle

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> composing
  composing --> attaching
  attaching --> sent
  sent --> awaiting
  awaiting --> scraping
  scraping --> parsing
  parsing --> serving_request : Copilot rpc method
  serving_request --> composing
  parsing --> applying : done envelope
  applying --> done
  parsing --> repair : malformed or missing block
  repair --> composing : repairs < 2
  repair --> failed : budget exhausted
  parsing --> refused : refuse envelope
  scraping --> ui_drift : selector or envelope id mismatch
  awaiting --> expired : replyWaitMs elapsed
  attaching --> human_handoff : challenge or upload rejected
  human_handoff --> parsing : inbox reply arrives
  done --> [*]
  failed --> [*]
  refused --> [*]
  ui_drift --> [*]
  expired --> [*]
```

Rules the diagram cannot carry:

- **Fresh chat per task, always.** A verification pass over an answer (`answer_query --verify`,
  §5.5) additionally requires a chat that has never held the draft. The rationale is recorded in
  `templates/copilot-verify.md.tmpl` and is a protocol rule here, not advice: asked in
  the same conversation that wrote the draft, the model defends it.
- **A policy refusal is terminal.** No rewording, no reframing, no retry — the refusal
  prose is payload-class; the envelope carries a code.
- **`ui_drift` halts the whole queue**, not just the task: a drifted selector can
  scrape half a payload and no checksum exists on the far side to catch it.
- **Repair re-asks for the block, never re-argues the content.** Repair prompts are
  deterministic templates slot-filled with pointers and rule ids (§3.4).

### 4.3 Journal

`.vkb/bridge/tasks/<taskId>/`, two classes with a hard line between them:

- **LLM-visible**: `status.json` (state, counts, timings), `rpc-NN.json`
  (validator-stripped envelopes only), `attachments.json` (relpath + sha256 + bytes),
  `applied.json` (per payload block: sha256, argv shape, exit code).
- **Payload** (`0700`, never enumerated in status): `reply-NN.raw.md`, `blocks/`,
  `handles.json`, `cmd-NN.out` / `cmd-NN.err`, `diag/`, `turn-NN.md`.

Resumability: attachments are content-addressed, so a resumed task re-attaches
identical bytes or fails closed; `applied.json` makes apply idempotent — a replay
re-runs only blocks with no recorded exit code. `glossary add` is additive, so a double
apply lands as `unchanged`, not damage.

### 4.4 Diagnostics without content

The primary diagnostic is a **structure digest** of the chat's accessibility tree —
roles, tags, counts, no text. Masked screenshots (a stylesheet hides message bodies
and attachment names before capture) exist as a secondary aid but are payload-class
regardless, because the mask is a rule in a page the driver does not control: a DOM
change moves the selector and the mask stops masking *silently*. Any screenshot is
gated by a canary check — a planted DOM canary must be absent from the rendered
pixels, and the masked region must cover the message bounds — and the gate fails
closed (§8, T12).

Driver exceptions are caught at the boundary: Playwright error text embeds page HTML
(a timeout message resolves its locator), so the raw exception goes to the payload
class and a coded error travels onward (§8, T9). Tracing, video and HAR capture are
off by default and payload-class when enabled.

### 4.5 Automation posture

**No bot-detection evasion, ever.** No CAPTCHA solving, no user-agent spoofing, no
automation-flag hiding, no retry-after-block. The human performs the login and every
challenge; a challenge mid-run is `human_handoff`. Driving the web chat with a browser
sits outside any documented API surface, so the posture is conservative by
construction: per-day turn budget in config, serial by default (§10), and a
**manual-turn fallback mode** that must always work — the driver writes `turn-NN.md`
plus the attachment list, a human executes the turn in their own browser, and the
reply lands in an inbox directory the driver watches. The manual mode reuses the
existing copilot-pack format (§11), so degrading to it costs a workflow, not a
redesign.

---

## 5. Task specs

### 5.1 `process_document` — card authoring

**Attach** (priority order, truncated to the calibrated per-turn budget):
① `bridge-rules.md` (shipped, static); ② `_extracted/<relpath>/text.txt` — the citation
vocabulary; its `=== Slide N ===` markers are the whole anchor discipline;
③ the original from the mirror — the only channel for charts, colour and layout;
④ one rendered PNG per `layoutRiskAnchors[]` entry with `priority: "high"`;
⑤ the `meta.json` sidecar when tables exist. `medium` renders are not pre-attached —
they arrive on request via `get_render_pages`. `low`/`none` never (they are
furniture: a wordmark recurring on every slide). If `renderStatus` is not
`"rendered"`, attach no renders and let the template say so; a batch never runs
`vkb render` inline. Renders are not redundant with the original: long files are
RAG-chunked on Copilot's side and attended to at their beginning and end, while a
single-page PNG cannot be chunked away.

**The template conveys**: the working rules (reused from
`templates/copilot-rules.md.tmpl` — anchor law, read the charts, value↔item caution,
"not in the documents provided" as a legitimate answer, answer in the corpus
`content_language`, confidential markers); the anchor universe as a slot-filled range
("24 slides — cite slide N, 1..24") **plus an explicit escape hatch** — `"anchor":
null` with a location description — because inventing a slide number is what Copilot
does when refusal has no syntax; the card-field rules distilled from
[`skill/card-guide.md`](../../skill/card-guide.md) (derived fields it must not write, and the fields
card schema v2 retired — `RETIRED_CARD_FIELDS` — never written [note of 2026-09-16: schema v3 added
`scaffold` and `type` to that list, and `date.value`/`date.origin` to `RETIRED_CARD_SUBFIELDS`; the
rule this paragraph states is unchanged, only the list is longer]; `date` is the date the document
gives itself, never file metadata; `keyPoints` names every important topic with its anchor, in
the words a deliverable would search for, the people and decisions that matter included,
and is stored losslessly; the card is written in the corpus `content_language`; `purpose`
reads standalone). The card is a search signal and the template says so: nothing will
verify it and no agent will read it except through search. Any part of the template that restates a
vocabulary vkb owns is **generated from the module that owns it and pinned by a test**,
exactly as `skill/process-batch.workflow.js`'s inlined copy is today — the rule outlived
the graph vocabulary that first needed it.

**Payload** — one block, split mechanically by the driver:

```json
{ "cardPatch": { "…the authored fields…": "…" },
  "glossary": [ { "term": "…", "meaning": "…", "context": "…" } ],
  "unverifiableClaims": [], "anchorsUsed": [] }
```

`cardPatch` is piped verbatim to `vkb card fill` on stdin (the authored-field
whitelist is the contract; the stdin path exists today in `cli/card/CardCommand.ts`, as `card fill`);
`glossary[]` becomes one `vkb glossary add --from-file` row each. The shape mirrors
`CARD_RESULT_SCHEMA` in `skill/process-batch.workflow.js`.

**Validation chain** (all content-free): fence pairing → JSON parse → key whitelist →
anchor resolution of every cited anchor against `anchorUniverseOf` (`lib/content/extraction/Anchors.ts`)
→ date grammar → `vkb card fill --check` (§6). Errors report as
pointer + rule id (`date/value: not-a-date-grammar`; `keyPoints/anchor:
outside-range`). **Two repair rounds**, then quarantine with a reason code.

**Mid-task requests** it may use: `get_context`, `get_render_pages`,
`get_glossary_excerpt` (which re-homes the "run `vkb acronym` first" rule that keeps a
paraphrased meaning from being refused as a glossary `undecided-sense`), `get_card` (this task's own card),
`get_diff` (what a changed document's card has to be revised against), `run_search`.

```mermaid
sequenceDiagram
  participant S as Supervisor (blind)
  participant D as Driver
  participant C as M365 Copilot
  participant V as vkb CLI (blind runner)
  S->>D: submit process_document {doc}
  D->>C: new chat · turn 1: rules, anchor range 1..24,<br/>att extraction.txt, att original.pptx, att page-07.png
  C-->>D: vkb-rpc get_render_pages {doc, anchors: [a12, a13]}
  D->>V: vkb render (stdout and stderr to payload files)
  V-->>D: exit 0
  D-->>S: status serving_request (1 method, 0 values)
  D->>C: turn 2: result {attachments: [att4, att5]}
  C-->>D: vkb-rpc done {payloadBlocks: [card_patch]}<br/>plus vkb-payload block
  D->>V: vkb card fill < blocks/card_patch.json (VKB_BLIND=1)
  V-->>D: exit 0
  D-->>S: status done · applied exit 0
```

### 5.2 `verify_card` — withdrawn 2026-09-11

Withdrawn with card verification in vkb itself; the number is left vacant so every other
section reference still points where it did. A card is a search signal: no agent reads one
except through search, and nothing verifies it, so there is no card for a second session to
refute — and verifying prose nobody quotes cost ~22M tokens per full pass on a 499-card
corpus in the Claude-side pipeline this task mirrored. What the task carried that still
matters has a home elsewhere: the refutation checks of `templates/copilot-verify.md.tmpl`
are what `answer_query --verify` (§5.5) runs over an *answer*, where a claim is quoted, and a
claim only the rendered page can settle is `settle_layout_claim` (§3.3). The payload shape it
named, `VERIFY_RESULT_SCHEMA`, no longer exists in `skill/process-batch.workflow.js`, so nothing
here may cite it.

### 5.3 `author_glossary`

Normally a section of the `process_document` payload. The standalone form drains scan
candidates: attach the current glossary rows for the candidate terms (driver-sliced)
plus the extractions where they occur; renders only when the defining anchor is
high-risk. Apply is `vkb glossary add --from-file` per row, reading the outcome enum
only (`added` / `another-meaning-added` / `unchanged` / `undecided-sense`). **An
`undecided-sense` is not a repair** — nothing was written, and whether the row is a
paraphrase to drop or a different sense to re-apply with `--new-sense` is a judgement only the
Copilot turn holding the passage can make; the driver counts it and reports the count, and
how that judgement is asked for blind is not designed yet. (Until 2026-09-16 this outcome was
`conflict`, a row filed for a person, which is what this section was written against.)

### 5.5 `answer_query`

The user's question is user input, not corpus content — it may be slot-filled into
the template, and so may its translation: a corpus is typically half Dutch and half
English, so the supervisor phrases the question in both languages (the question and its
translation are both user input) and the blind runner asks them together —
`vkb search --nl "<phrasing>" --en "<phrasing>" --json` — which keeps each language's best
documents in the answer through the per-language reservation. Attachment selection is blind:
the driver **machine-slices** the result by rank — `documents[].doc` deduped
(a hit is a chunk; several may share a document), truncated to budget, mapped to
mirror path + extraction path. `documentMatchCount` says how many matched in all, so the
driver can record that its slice was a limit rather than the corpus. A hit carries no card
prose and names no card; it does carry the document's card `status`, a fixed five-value
vocabulary and therefore a value kind rather than content, and **each attached document's
status fills a slot beside it in the template**, so Copilot is told a document is
`archived`, a `draft` or a `duplicate` before it cites it as current. `confidential` travels
the same way.

Copilot answers with anchor citations; up to three in-session `run_search`
refinements. The answer payload is written under `03 - Output/` and the user is given
**the path only**. The driver validates every cited anchor against the cited
document's universe and prepends a machine-written banner ("3 of 11 citations did not
resolve") — that banner is the only thing Claude ever says about the answer's
content. `--verify` runs the refutation checks of `templates/copilot-verify.md.tmpl` in a
fresh session over the answer plus its sources.

### 5.6 Chunking

The driver cannot measure "too big" from content, so chunking triggers on metadata
only: anchor count, high-risk render count, file bytes, table count against
calibrated thresholds.

- **Shape 1 (default)** — anchor-range turns in ONE session: turn *k* covers anchors
  `[a_k, b_k]` with only that range's renders; extraction and original stay resident
  from turn 1. Range findings are stored unread; a final consolidation turn merges
  them into the single `cardPatch` under `templates/copilot-consolidate.md.tmpl`'s
  merge rules (carry every citation, add no facts, record disagreements rather than
  averaging).
- **Shape 2** — multiple sessions plus a fresh consolidation session, when shape 1
  would blow the session turn ceiling: each session emits a findings file; the
  consolidation session receives rules + findings files + extraction. This is the
  existing pack shape (batch → consolidate → verify) with documents-per-prompt
  replaced by anchors-per-turn.

Verification is always its own fresh session and chunks by the anchors the card
**cites**, not by the authoring ranges.

---

## 6. The blind runner and the vkb changes it needs

The runner is one function: argv in, exit code out. stdout and stderr are both
redirected to payload files it never returns — stderr is not optional hygiene: the
leak audit found `search`/`acronym` rebuild notes, `context` anchor-miss lists (sheet
names) and `lint` quoting prose all on
stderr. Exit codes are the only LLM-visible signal, and the CLI already makes them
meaningful (`glossary add` 0/1/2 with 2 = `undecided-sense`, nothing written).

**Reused as-is** (verified): `vkb card fill` consumes the authored-fields JSON patch
on stdin (`cli/card/CardCommand.ts`). It is the only such command left — `vkb graph resolve
--from-file` was the second until the graph went, and its `--from-file` shape is the precedent
change 1 below asks for.

**Required changes:**

1. `--from-file` for `vkb glossary add` (today term and meaning are argv).
2. `VKB_BLIND=1` / `--blind`: every diagnostic becomes `{pointer, rule}` with no
   instance values. Concretely needed at: `card fill` validation
   (`lib/knowledge/card/CardSchema.ts` quotes a card's own date prose back today),
   `glossary add` `undecided-sense` output (it echoes existing
   meanings, `cli/glossary/GlossaryCommand.ts`), `context --anchor` miss lists, rebuild notes,
   `lint`.
3. `vkb card fill --check --json`: validate-only, emitting `{problems: [{location,
   rule}]}` — the repair loop's input.
4. **Sheet-name suppression.** A verified leak inside the otherwise metadata-only
   surface: workbook anchor labels are `sheet <name>` (`lib/content/extraction/Anchors.ts`), so
   `vkb new --json`'s `layoutRiskAnchors[].anchor` and `context`'s available-anchor
   lists carry sheet names today. Blind mode reports anchor ordinals; the
   ordinal↔label table is payload-class.
5. **`vkb bridge` command family**: `serve`, `submit <type> …`, `status [--json]`,
   `show <taskId> --envelopes`, `apply <taskId>`, `handoff <taskId>`,
   `inbox <taskId>`, `calibrate`, `doctor`. Each prints states, counts, digests and
   exit codes — nothing else. `doctor` audits the journal's class separation.
6. **The bridge's LLM-visible manifest is its own metadata-only projection.** Never
   `buildSourceCatalog`: its `tags` deliberately include glossary terms matched over
   the extraction (`lib/publish/catalog/ListSources.ts`) — the right boundary for
   content flowing *toward* Copilot, and exactly wrong for anything flowing toward
   Claude. See §11 on this direction inversion.

---

## 7. Enforcement tiers and audit

Three tiers, named honestly — review of the first draft falsified "deny rules make it
structural", so the doc does not claim it.

**Structural (the supervisor).** The bridge supervisor agent has exactly **one
envelope-typed tool** — no Bash, no Read/Grep/Glob, no WebFetch. There is nothing to
discipline: the tool's output schema *is* the boundary. Corollary: when the
content-free contract itself fails (a validator bug, a mask failure), escalation goes
**to the human, never to an LLM** — the supervisor is summoned precisely when the
contract broke, so "let the agent look at what went wrong" is the one move that must
not exist.

**Defense-in-depth (the interactive corpus session).** The session that runs sync and
submits tasks holds Bash by nature, so its tier is tripwires plus audit, stated as
such: deny rules on the content-bearing paths (`_extracted/**`,
`summaries/**`, `index/*.json`, `INDEX.md`, `glossary.md`,
`*.html`, `03 - Output/**`), a Bash path-filter hook, blind-mode vkb, and the
template's working rules. Honest limits, on record: hook deny-messages and
`additionalContext` are themselves fed back into model context, a Bash filter sees
argv rather than what a shell expands (`cat "$file"`, a heredoc, `bun -e` all pass
it), and the corpus template's CLAUDE.md is auto-loaded — so the tripwire tier
*detects and deters*; it does not guarantee. The guarantee lives in the structural
tier and in what the runner never returns.

**The git problem.** Corpus working directories are deliberately git repositories
whose *tracked* files are the content-bearing ones — `lib/tooling/Init.ts`'s gitignore
comment says it outright: extractions, index and dashboard are ignored so that "only
human-authored artifacts (cards, glossary, output documents) should be tracked". So
`git log -p`, `git show` and `git grep` reach card bodies regardless of any path
deny-list. **Decision: in bridge-mode corpora, git is driven only by the blind-side
machine** — the bridge process commits with coded messages (the label server's
guarded-commit flow is the precedent), and LLM contexts get the `git` binary denied
as a tripwire. The alternative — not initializing git at all — is recorded in §13;
it is stronger on paper and loses the only history a corpus has, cards included.

**Audit.** An end-to-end sentinel-canary suite over a synthetic corpus (`Alex
Example`, `Example Agency`, VWO — the repo's established placeholders): plant
sentinel strings in documents, run the full loop, and assert the sentinels absent
from every LLM-visible artifact — envelopes, status files, logs, supervisor
transcript. The assertion runs over a **normalization family** — raw, lowercased,
slugified, tokenized, NFC/NFD, escape-encoded — because vkb transforms text (a Copilot
pack's directory name is a slug of its task, tags are lowercased), and a raw substring
check passes silently while the slug leaks. Each family member carries a positive control, the discipline
`lib/publish/copilot/Brief.spec.ts` already applies. Hygiene rules: payload scratch `0700`
under the working directory (never `/tmp` — today's batch scratch
`/tmp/vkb-patch-*.json` is the counterexample), profile directory `0700` outside the
working directory, `bridge serve` refuses to start while a label server is up (it
serves corpus text over loopback).

---

## 8. Threat model

Ranked severity × likelihood. Every mitigation is a testable MUST; the phase that
implements a row ships its test.

| # | Threat | Sev × Lik | MUST |
|---|---|---|---|
| T1 | Blind-side agent shells into tracked content (`git log -p`, `cat`, `jq`) | crit × near-certain | Supervisor has zero Bash/Read/Grep/Glob/WebFetch; one envelope tool. Fixture test pins the tool set. |
| T2 | vkb stdout/stderr returns to an LLM caller | crit × near-certain | No LLM-context process invokes content-class vkb; runner redirects both streams; exit code + coded status only. Sentinel test over envelopes. |
| T3 | Corpus document forges a ` ```vkb-rpc ` fence | crit × moderate | Per-turn nonce in the fence info string; nonces never written where Copilot can read them back. Planted-fence fixture classifies as payload. |
| T4 | Prose-in-argv (`--evidence`, `--observation`, glossary args) | crit × certain if used | Every prose-bearing input accepts stdin/file; bridge never invokes an argv-content command. Test enumerates option() call sites. |
| T5 | Envelope free-text fields smuggle quotes | crit × high | No free-text fields exist; schema asserts no unconstrained string property. |
| T6 | Validator errors echo instances (card-schema interpolates names; schema libraries quote by default) | crit × high | `{pointer, rule}` contract everywhere on the blind path; no library default messages. Test enumerates producible problems on a sentinel corpus. |
| T7 | Bridge manifest built on `buildSourceCatalog` (tags carry glossary terms) | crit × high | Own metadata-only projection (§6). Sentinel scan of the manifest. |
| T8 | Copilot refusal prose quotes the document | high × high | Refusal text payload-class; envelope carries a code. Fixture transcript test. |
| T9 | Playwright exception/trace embeds page text | high × high | Boundary catch: raw to payload, coded error onward; tracing/video/HAR off by default, payload-class if on. Forced-timeout sentinel test. |
| T10 | Sheet names in anchor labels reach blind-side JSON | high × certain for xlsx | Ordinal-only anchor vocabulary in envelopes and blind output (§6.4). |
| T11 | Silent 10-file cap / attached-but-unreadable upload | high × high | Proof-of-read ack: Copilot's first envelope states each attachment's unit count; driver compares to the sidecar. Over-budget fixture aborts. |
| T12 | Masked screenshot with a drifted selector | high × moderate | DOM canary + coverage assertion before any capture; fail closed; screenshots payload-class regardless. |
| T13 | Injected rpc: out-of-manifest paths, floods, traversal, disk exhaustion | high × moderate | Method allowlist; handle/manifest validation; per-task request budget; driver-generated payload filenames; byte caps. Adversarial fixture document. |
| T14 | Journal-cat temptation when the supervisor is stuck | high × high | Status/payload segregation (§4.3); escalation to human on contract failure; status schema has no unconstrained string. |
| T15 | `.git` as a content route; LLM-authored commit messages quoting prose | high × moderate | Machine-only git in bridge corpora (§7); `git` denied to LLM contexts as tripwire; coded commit messages. |
| T16 | Label server serves corpus text over loopback | med-high × low-mod | `bridge serve` refuses to start alongside it; WebFetch/loopback denied in the corpus session. |
| T17 | Oracle attack: repeated blind validator calls reconstruct names | med-high × moderate | Per-task validator budget; bounded repair loop; budget exhaustion → human. |
| T18 | Payload scratch in `/tmp` under guessable names | med × high | `0700` scratch under the working dir; no `/tmp`. |
| T19 | Canary test passes while a *transformed* sentinel leaks | med × high (silent) | Normalization-family assertions with positive controls (§7). |
| T20 | Confidential-marker filenames surface in class-A output | med × certain | Marker-bearing documents appear in LLM-visible artifacts as handles only. |
| T21 | Hallucinated-but-valid anchors; Copilot model drift | med × high | Spec states plainly: mechanical resolution catches range errors only; fresh-session verify is the gate; calibration corpus re-runs on drift. |
| T22 | Corpus session "helpfully" summarizes the answer file it delivered | med × high | Answer delivery is a path emission plus the machine-written citation banner, nothing else; `03 - Output/**` denied. |
| T23 | ToS / bot detection / tenant DLP flags the account | med × moderate | No evasion ever; human login and challenges; manual-turn fallback always works; per-day turn budget. |
| T24 | Playwright as vkb's first runtime dependency; profile is a credential store | med × moderate | Own package under `bridge/` (§12); dynamic import with install instruction (the `MissingRenderToolError` pattern); profile `0700` outside the working dir. |
| T25 | Copilot outage mid-batch | low-med × moderate | Resumable journal; content-addressed attachments; sha256 + provenance on every payload. |

**Unmitigable residuals, stated plainly.** Copilot believing a document's false
content: nothing here distinguishes a correct reading of a lying document from a
wrong reading of a true one — fresh-session verification catches *inconsistency*,
not *falsehood*. Second-order injection is bounded, not eliminated: the nonce stops
injected prose from becoming *control*, and human review is what stands between
injected prose in a card and belief.

---

## 9. Copilot limits and calibration

Every number below is **spike input, not gospel** — they differ by licence, mode
(Work vs Web), surface and rollout wave, and they move quarterly. Sources conflict
and the conflicts are recorded rather than resolved:

| Question | Best current source (checked 2026-08-27) | Number |
|---|---|---|
| Files per conversation (upload) | support.microsoft.com "File upload in Microsoft Copilot" | up to 20 per conversation; 50 MB/file |
| Files per prompt (reference path) | support.microsoft.com "Refer to specific files" | 10 — the origin of `COPILOT_FILE_REFERENCE_LIMIT` (`lib/publish/copilot/Brief.ts`) |
| Per-file size, licensed | learn.microsoft.com Q&A (2025-03) | "up to 512 MB", elsewhere "no limit with licence" — conflicts with the 50 MB above |
| Daily upload cap | learn.microsoft.com Q&A (2025-06) | none published; user reports of 3/24 h on some SKUs |
| Types | support.microsoft.com "File formats supported" | docx/doc/docm/pdf/txt/rtf/md/html; xlsx/xls/xlsm/csv/tsv; pptx/ppsm; png/jpg/gif/bmp/tiff |
| Prompt length | community reports only | 4 000–16 000 chars depending on surface; no authoritative figure |
| Turns per conversation | community reports only | ~30, with reports as low as 5; undocumented |
| Throttling | API documentation only | API: 200 req/user/hour with Retry-After; no published chat-UI figure |
| Tenant control | learn.microsoft.com "file upload control" | upload can be disabled tenant-wide or restricted to Work mode; changes take ≤24 h |

**Consequence**: every number lives in `.vkb/bridge.json` (machine-local, beside —
not inside — the committed corpus config) with a `calibratedAt` date and tenant id;
**the driver refuses to start when the calibration is older than 90 days**. The
posture stays conservative because the known failure mode is *silent* — excess file
references are ignored without an error.

**Calibration spike, in order** (each probe fills a config value; later probes assume
earlier ones):

1. **Fence fidelity** — round-trip a 3 KB JSON fixture through a payload block.
   Byte-identical? Smart quotes? Truncation? *If this fails, the transport changes*
   (fallback: file-download payloads or a line protocol) — which is why it is probe 1.
2. **Attachment count** — attach N, ask for the list back; silent-ignore means a good
   answer is not evidence, so binary-search the boundary.
3. **Per-file size** — against the corpus's largest deck; is refusal loud or silent?
4. **Types** — including: do `=== Slide N ===` markers survive in .txt, is the
   sidecar JSON readable, is a PNG genuinely looked at (ask for a colour only the
   render shows).
5. **Message length** — grow the rules block to truncation; is truncation announced?
   Decides inline rules vs rules-as-attachment.
6. **Session turn ceiling** — drive to it; sets §5.6's chunk arithmetic.
7. **Throttle shape** — sustained turns to refusal; sets K and backoff (§10).
8. **Grounding channel** — the same question over an uploaded copy vs the
   SharePoint-resident original; compare anchor accuracy.
9. **Anchor-invention rate** — request a claim from a slide that does not exist, with
   and without the anchor-universe sentence and the `anchor: null` escape hatch. This
   probe measures whether the anchor law works at all, and re-runs whenever Copilot's
   underlying model changes.

---

## 10. Throughput and batch operations

**Turn math.** Author 1 + repairs 0–2 (budget ~0.5) + fresh-session verify 1 +
correction apply 0–1 ≈ **3.5 turns per document median**; 6–8 for a chunked deck;
~15% overhead for session setup. The driver is serial.

| Corpus | @60 s/turn | @90 s/turn |
|---|---|---|
| 50 documents | ≈ 3.5 h | ≈ 5.3 h |
| 250 documents | ≈ 15 h | ≈ 22 h |

Fifty documents is one overnight run; 250 is two to three runs, not one.

**Parallelism, honestly.** Ceilings are per conversation, so K concurrent chats are
conceptually possible, and the only published per-user rate (the API's 200/h) would
not bind at K ≤ 3 — but that is an inference, not a measurement, and a throttle
mid-authoring-turn is indistinguishable from a bad answer. **Ship K = 1**; raise to 2
only after probe 7 measures real throttle behaviour; never above 3.

**Budgets.** Two schema repairs; one network retry per turn honouring Retry-After;
one session restart per document (a session that hits the turn ceiling mid-document
is abandoned and re-authored fresh — its remaining context is unknown); then
quarantine with a reason code. **Global stop after 5 consecutive quarantines**: a
behavioural change at Copilot's end — fence stripping, a new refusal pattern — looks
exactly like fifty bad documents in a row, and the right response is to stop, not to
quarantine the corpus.

**Overnight runs.** Bounded by wall clock (`--until 07:00`), ending on a document
boundary; per-document state journaled; resume derives the remainder as *all pending
cards minus the ones written and applied* — never from a remembered worklist — and normalizes Unicode on
relpaths. Both traps are documented in [`skill/batch-processing.md`](../../skill/batch-processing.md) and both shrink a
worklist silently when ignored.

---

## 11. Relationship to the existing integration

`vkb copilot brief|map` (the packs, `lib/publish/copilot/`) **stay**, in two roles: the
manual workflow for corpora without a bridge, and the bridge's own manual-turn
fallback format (§4.5) — `bridge handoff` emits what a pack emits.

What the bridge reuses: the rules/verify/consolidate templates (§5), the
batch → consolidate → verify shape (§5.6), `COPILOT_FILE_REFERENCE_LIMIT` as the
uncalibrated default, and the sentinel-test discipline (§7).

One inversion to keep firmly in mind: `lib/publish/catalog/ListSources.ts` is the boundary for
content flowing **toward Copilot** — it deliberately exports extraction-derived facts
and glossary-derived tags, which is correct in that direction and exactly what must
never flow toward Claude. That is why turns are composed inside the driver process
and why the bridge's LLM-visible manifest is its own projection (§6). The two
boundaries share a test style, not code.

Superseded for bridge corpora only: the LLM fan-out of
`skill/process-batch.workflow.js` (its schemas live on as the payload shapes, §5.1),
and the human drag-files-into-chat step. Classic corpora keep both.

---

## 12. Phased implementation plan

Each phase lands with its tests and updates this document in the same change.

- **Phase 0 — calibration spike.** The nine probes (§9) against the real tenant,
  driven manually or half-manually; output is `.vkb/bridge.json` plus go/no-go on
  fence fidelity. No vkb changes.
- **Phase 1 — the blind vkb surface.** `--from-file` for `glossary add`;
  `VKB_BLIND` error contract; `card fill --check --json`; anchor
  ordinals; the sentinel-canary suite over the blind surface (T2, T4, T6, T10).
- **Phase 2 — driver core.** `bridge/` package (own `package.json`; Playwright stays
  out of the root, which has zero runtime dependencies today); `bridge serve` +
  per-task processes; journal with class separation; nonce fences; scraper +
  validator; manual-turn mode as the first working transport (it needs no
  automation); `bridge doctor`.
- **Phase 3 — `process_document` end-to-end** on a synthetic corpus, then on a real
  one: templates, proof-of-read ack, repair loop, quarantine, apply. The canary suite
  runs the full loop.
- **Phase 4 — `author_glossary`** (`verify_card` was withdrawn 2026-09-11, §5.2), chunking
  shapes, batch runner with budgets and the global stop.
- **Phase 5 — `answer_query`** + the supervisor agent (one envelope tool) + the
  corpus-session template changes for bridge mode.
- **Phase 6 — enforcement hardening**: deny rules and hooks (tripwire tier),
  machine-only git flow, `doctor` audits, the full threat-table test sweep.

---

## 13. Decisions log

- **LLM-driven browser as the primary transport — rejected** (2026-08-27). The
  original sketch had a Sonnet agent talking to Copilot directly. Everything an agent
  looks at enters its context, so under the strict boundary it may not read the chat
  transcript at all — and for 250-document batches a deterministic driver is also the
  robustness choice. The agent survives as the supervisor of envelopes; the fallback
  transport is the *human*, not an LLM.
- **`buildSourceCatalog` as the bridge's LLM-visible manifest — rejected.** Its
  `tags` deliberately carry glossary terms matched over the extraction
  (`lib/publish/catalog/ListSources.ts`); right toward Copilot, wrong toward Claude. Own projection
  instead (§6).
- **Free-text envelope fields (`reason`, `note`) — rejected.** Copilot fills prose
  fields with quotes. Anything textual is a payload block (§3.2).
- **Fences without a nonce — rejected.** A document containing a literal
  ` ```vkb-rpc ` fence would otherwise be scraped as control the moment Copilot
  quotes it (§3.1).
- **Git-as-is in bridge corpora — rejected; machine-only git chosen over no-git.**
  *(Superseded in part by the graph removal, 2026-09-08: the history this weighed was
  the one identity-adjudication rollback leaned on, and there is no adjudication any
  more. The decision stands on what is left — a corpus's cards, glossary and output
  documents are tracked and have no other history — and the rejection of git-as-is is
  untouched, since `git log -p` reaching card bodies is what it was about.)*
  Tracked files are the content-bearing ones, so `git log -p` bypasses path denies.
  No-git is stronger but loses the only history those artifacts have; the
  guarded-commit precedent (label server) already exists. Recorded alternative:
  `vkb init --bridge --no-git` stays on the table if machine-only git proves leaky in
  practice.
- **`/tmp` payload scratch — rejected** (guessable names, world-readable parent).
  `0700` under the working directory.
- **A bespoke YAML "turn contract" instead of JSON-RPC — considered, not taken.**
  The value was never JSON-RPC itself but correlation ids, batching and a standard
  error object; the subset costs nothing and the vocabulary + value-kind laws are
  where the real design lives. Revisit only if probe 1 shows fenced JSON does not
  survive Copilot.
- **Letting the supervisor debug with masked screenshots — rejected.** A mask in a
  page the driver does not control fails silently; screenshots are payload-class,
  the supervisor gets structure digests, and a broken contract escalates to the
  human (§4.4, §7).
- **Reusing the per-prompt `10` as a constant — rejected.** Every limit is
  calibrated config with an expiry (§9); the shipped value is only the uncalibrated
  default.
- **`verify_card` — withdrawn (2026-09-11)**, with card verification in vkb itself, not by
  a finding about the bridge. vkb decided that a card is a search signal and a person's page
  content: no agent reads one except through search, where it ranks its document and shows no
  prose, and nothing verifies it — because card prose can mislead an agent, and the answer to
  that is never to quote a card rather than to pay ~22M tokens per full pass checking prose
  nobody quotes. Copilot is an agent too, so the same day the packs lost `--include-prose` and
  this task lost its reason to exist. Not re-proposable as a bridge-only task: a bridge that
  verified cards would be spending a tenant's Copilot budget on the check the Claude-side
  pipeline stopped making. Measurements and the related decisions (opposite-language cards,
  dropping `keyPoints`, the retired card fields) are in [`docs/decisions.md`](../decisions.md).
