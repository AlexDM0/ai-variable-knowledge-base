# The agent workflow

`vkb sync` is the user's command: they run it in their own terminal when they want new documents
pulled in, and then ask Claude to process what arrived. Everything after that happens through the
CLI — the worklist, the card packet, the fill, the glossary, the lint and the checkpoint — and
nothing in the working directory is edited by hand. The session has a shape:
sync → extraction → picture descriptions → card filling → index rebuild, and it **ends when `vkb new`
reports no work left**. After that the working directory is frozen: querying the corpus and writing
a deliverable from it must not touch the config, the index directory or a card. The agent contract
that a corpus working directory carries is `templates/CLAUDE.md.tmpl`; the workflows themselves are
[`skill/SKILL.md`](../skill/SKILL.md), with [`skill/card-guide.md`](../skill/card-guide.md) and
[`skill/batch-processing.md`](../skill/batch-processing.md) beside it.

## The shape of a session

**Never run `vkb sync` yourself, and never open a session by running it.** Refreshing the working
copy from the sources is the user's call. If a document the user is asking about has no extraction
yet, say so and ask them to sync — do not sync it in to unblock yourself.

**A normal session therefore starts with no vkb command at all.** Answer the question that was
asked — search first, cite anchors — and leave the worklist alone. Processing is a mode you enter
when the user asks for it ("I synced, process it", "what's new", "process the new documents"), not a
preamble to every other request.

![The card loop across five roles](./images/card-loop.png)

When the user does ask for processing, the order is fixed:

1. The session that owns the batch runs **`vkb new`** and reports the result. `vkb new` is the
   authoritative worklist, and it is the only one you get: the sync ran in someone else's terminal,
   so its output is not yours to read, and a sync that reported no changes says nothing about
   whether the cards were ever written.
2. **Describe the pictures `vkb new` lists, then have a second agent check each description** —
   `vkb picture packet` prints the crop and its placements, `vkb picture fill` stores what the picture
   shows, `vkb picture verify` records the verdict. This comes before the cards, because a description
   is spliced into the joined text a card agent reads.
3. **Process every document `vkb new` lists as pending** — read the **joined** text
   (`_extracted/<relpath>/full.txt`) and its sidecar, open the pages the layout-risk flags name,
   write the card with `vkb card fill` — for a changed document, revised against what `vkb diff`
   says moved — and record terms with `vkb glossary add` as they resolve. Roughly four or more
   documents run as a fan-out rather than inline.
4. **`vkb new --done`**, which runs `vkb lint` over the whole corpus first and refuses the
   checkpoint if anything is still owed — and refuses while either picture collection is non-empty.

Five roles appear in that loop and they are not interchangeable: the human who syncs, the agent that
describes a picture, the agent that checks that description, the agent that writes a card, and the
orchestrator that reads the worklist before the batch and sets the checkpoint after it. **Nothing
here signs off its own work**: a description's own describer is handed `vkb picture fill` and no
command that could record a verdict on it. A card has no checker at all, and that is the other half
of the same rule rather than an exception to it — **none of these roles reads a card as a source.**
The writer reaches its own card through `vkb card packet` and `vkb card fill`; every other agent
reaches cards only through `vkb search`, where a card ranks its document and shows no text, so there
is no reading of a card left for a second pass to refute. A picture is what a second pass checks,
and it checks it against the crop.

## The worklist

`vkb new` derives its worklist from changelog + checkpoint + cards + manifest; it reads extractions
only to build diff summaries. Cards record the **manifest** version in `sourceVersion`; the file
value `"adopted"` (in memory: the sentinel `0`) means adopted-not-reread, and there is no malformed
state any more — the schema rejects anything else as `card-unreadable`, so comparisons still fail
closed.

It prints seven groups. The first is what changed since the last checkpoint, one row per document,
each carrying its card state and — for a changed document — a one-line diff summary. The second and
third are images awaiting a read decision and images needing a read, both corpus-wide and both
ignoring the checkpoint. The fourth and fifth are the **pictures**, on the same terms and keyed on a
picture rather than on a document (below). The sixth is **documents needing a card over the whole
corpus, checkpoint ignored**: every document in scope with no card at all, with the reason and the
command that settles it — most often `vkb sync`, which extracts a document and scaffolds its card.
The seventh is **cards needing prose over the whole corpus, checkpoint ignored**: every active
document whose card is a stub, was adopted by `vkb card move`, or trails its document's version,
with the card path to open.

**The sixth group exists because the window is a list of events, and a document can lose its card
without one.** Ignoring a folder sweeps its cards and its extractions; readmitting it brings the
documents back unchanged, so no event records their return. While the window was the only place a
missing card was named, those documents were in no list at all — `vkb new --json`, the Worklist tab
and `GET /api/worklist` said nothing needed a card — while `vkb status` counted them from the
manifest without asking the labels, and so counted the folder while it was still ignored as well.
Both now read one pair of functions — `collectMissingCards` in
[`lib/knowledge/card/MissingCards.ts`](../lib/knowledge/card/MissingCards.ts) and
`collectCardsNeedingProse` in [`cli/worklist/WorklistRecords.ts`](../cli/worklist/WorklistRecords.ts):
`vkb status`'s "Cards awaiting prose" figures are the counts of those two groups' rows, so the Corpus
tab's tile and the Worklist tab are one count, and an ignored document is counted by neither. The
first sits in the card feature rather than beside the command because `INDEX.md` counts the same
thing, and `vkb index` and `vkb sync` print that count: the three say one number. An image joins the
sixth group once its reading is current; before that it is in one of the two image groups, which name
the step that comes first. A document whose own card file will not load is in no group: it has a
card, `vkb lint` reports it as `card-unreadable`, and `vkb new` names the file under a heading of its
own, printed only while one exists. Meanwhile every missing card's reason says scaffolding is blocked
until the file is repaired, because `vkb sync` and `vkb card new` scaffold nothing while any card
cannot be read. `--json` carries the group as `documentsNeedingACard`, in `changed`'s row shape,
under `schemaVersion` 4: it was first published as additive to 3, and moved the number because a
consumer that does not know the key decides that no document needs a card.
[`cli/worklist/NewCommand.labels.spec.ts`](../cli/worklist/NewCommand.labels.spec.ts) takes a folder
out and puts it back, and
[`cli/worklist/NewCommand.unreadableCard.spec.ts`](../cli/worklist/NewCommand.unreadableCard.spec.ts)
puts one unreadable card among documents that have none.

**The two picture groups are keyed on a KEY, never on a document**, and that is the design rather than
a convenience: one chart pasted into three decks is ONE description, stored in all three folders, so a
listing per document would order the same read three times and `vkb picture fill` would refuse the
three answers that came back at exit 2. `picturesAwaitingDescription` is a key no folder describes,
that the corpus-wide furniture rule does not call an ornament, and that at least one of its placements
makes eligible under `picture_coverage_floor` — *at least one*, because a chart that is an ornament on
the title slide and the whole of slide 7 is still worth a reader, and the rule is a property of a
placement while a description is a property of a key. It also holds every key whose description a
check found unsound, whatever the floor and the furniture rule say, and that key's packet carries
the rejected reading and the checker's notes. `picturesAwaitingVerification` is a key some folder
describes whose description carries no verdict, and it is filtered by nothing else: a
description is spliced wherever its key appears whatever the listing rules say, so one nobody checked
is work however it came to be written — including one `vkb sync` copied in from another document.

That listing rule exists **twice**, in `describeEligibilityOf`
([`lib/content/extraction/PictureStore.ts`](../lib/content/extraction/PictureStore.ts)) and in
`py/pictures.py`'s decision table, because one decides what is listed and the other decides what a
crop is cut for. A drift between them is silent in the worst direction — a listed key whose crop was
never written — so
[`lib/content/extraction/PictureStore.pythonAgreement.spec.ts`](../lib/content/extraction/PictureStore.pythonAgreement.spec.ts)
runs the real script over a fixture carrying every verdict and asserts the keys it crops are exactly
the keys the TypeScript copy calls eligible.

A row's state — the `CardState` of the `--json` rendering — is one of `none`, `stub`, `adopted`,
`stale` and `current`. The human listing prints `card ✘`, `card stub`, `card stale` and `card ✔`,
and spells out `card adopted by \`vkb card move\`` and `card stale — written against vN, the
document is at vM` where the detail is known. A `card ✘` row says *why* where the reason is knowable from state — no
extraction yet, no extractor for this file type, a name collision, an image awaiting a read
decision — so the next command is in the line rather than in a reader's head. The states themselves
are [`cards.md`](./cards.md)'s subject; what matters here is that the worklist is derived from them
and never stored.

`--json` widens nothing by itself and describes the same worklist as the human listing; `--all`
widens the JSON to the whole corpus and is refused without `--json`, so the human listing always
stays scoped to the review window.
`--done` is an action rather than a listing, so `vkb new --done --json` is refused.

**`--done` is the gate.** Four checks stand behind it and no more. The first is the card lint, run
over *every* card in the corpus rather than over the event window, because a stub or an adopted
stamp is machine-written work that no checkpoint may ever declare finished — scoping those to the
window let one `--done --force` hide them from every later run. The second is a sweep for a pending
document that no card describes, or that has no extraction to describe it from: lint can only ever
inspect cards that exist, so a pending document with no card at all passes every card rule by having
nothing to fail, which is exactly the hole the checkpoint must not have. The reasons are reported
separately, because the two need different work — a missing card is written, while a missing
extraction is a failure upstream that no amount of writing can fix. The window still decides the
rest: whether a card that trails its document is an error rather than a warning, and which documents
must have a card and an extraction at all. The third and fourth are the two picture collections: a
picture the rules offer a reader that nobody has read, or whose reading a check rejected, is a claim
the corpus is missing or has wrong, and a description nobody checked is a draft — the card rule one
artifact over. Both are derived from state rather than from the window, so a `--done --force` can
hide them and a `--done` cannot.

An image nobody has consented to reading is **not** unprocessed work — it is a question waiting for a
person, it has no card and must not be asked for one, and blocking the batch on it would make
finishing a batch of cards depend on a decision the batch cannot take. `--force` sets the checkpoint
without any of the four checks; it is the escape hatch, and the refusal names it.

## Writing a card

**`vkb card packet "<card path>"` is the first command on any card**, before anything else. It is
everything needed to write one card in a single read: the card as stored, in exactly the
shape to send back to `vkb card fill`; the document map from the sidecar, with the layout-risk
ranking and the rendered-page paths; the glossary's answers for the terms this document uses; what changed since the card
was written; this corpus's own conventions, taken from the part of its `CLAUDE.md` below vkb's
managed region; and the extraction, in full.

Bundling is not a convenience. Measured over 298 fan-out agents on a real corpus, a card agent spent
a median of 17 API turns on one document and every turn re-sent the whole context; only four of
those turns were the document, and the rest were the agent collecting one command at a time what the
packet prints at once. With the turn count as the cost driver, one command that answers everything is
the difference between ~1M and ~200k tokens per card. Claude Code hands an agent at most 30 KB of
one tool result inline and writes anything larger to a file, so a packet is cut into parts of at most
`LARGEST_PART_BYTES` (28 000 bytes) — the extraction filling whatever the fixed sections leave of
part 1 and continuing in `--part 2`, `--part 3`. An agent asks for those in one message, but as one
**separate Bash tool call per part**, and never joined into a single command with `&&` or `;`: each
part is cut to fit under the 30 KB alone, so a joined pair exceeds it and is spilled to a file the
agent then spends turns paging back. `--part N` is the only flag the command has: `--section images`,
which cut the packet down to the document map and the previous reading's images, went with the card
`images` field, and nothing in the fan-out was asking for it by then — pictures are described in
their own stages now, once per key rather than once per placement of every batch that touches the
document.

**The packet's extraction is the joined text.** [`CardPacket.ts`](../cli/card/CardPacket.ts) reads
it through `fullTextOf`, which answers from `full.txt` when its header is current and computes the
join in memory when it is absent or stale — and writes nothing, which is what a packet run by agents
in the middle of a batch must do. So every stored picture description sits in place under the unit
that places it, with a one-paragraph note saying that every `[[vkb:…]]` line is vkb's and a picture
block is another agent's reading; the glossary's "used here" match scans the document's own words —
the join with no picture description, reviewer comment or tracked deletion in it, since a row matched
only in one of those is not a term the document uses; and the `✘ MISSING` packet
still keys on whether `text.txt` exists. `extractionPath` in `vkb new --json` and in a generated
batch script still names `text.txt`, the file a reader recognises, with `fullTextPath` beside it.
A stale card written two or more versions back is compared against a predecessor it never saw — a
document keeps **one** archived extraction — so its diff section says **⚠ PARTIAL** and the writer
re-reads the whole extraction instead of revising against the last step alone.

**Open the flagged pages before writing a claim that rests on them.** The sidecar's per-anchor
`flags` and `layoutRiskPriority` say which anchors are worth opening and in what order: every `high`,
`medium` when a claim points at it, `low` only when a claim rests on that page. The pages are
normally already on disk under the sidecar's `render.directory` as `page-<N>.png`. **On a deck, N
comes from the anchor's own `renderedPage`, not from its slide number** — a hidden slide is never
exported, so from the first one onward `page-N.png` shows a different slide than `slide N`, and a
`renderedPage` of `null` says the slide is hidden and has no page image, which makes a
layout-dependent claim about it unverifiable. `vkb render "<relpath>" [--page N]` is the fallback
when the sidecar records `render.status: "failed"`; if no converter is installed at all, mark the
claim unverifiable rather than asserting it from the text. `none` is not a clearance: vector-drawn
content carries no picture flag at all.

**`vkb card fill "<card path>"` is how a card is written**, with the authored fields as one JSON
object on stdin. Send what you wrote in one fill — the whole card on a first reading, only the fields
a re-reading changed on a revision — because every refused or partial fill is a round trip, and the
packet already printed the card in the shape to send back. `date` and `status` may be sent as
bare strings (`"2026-05"`, `"current"`); the command stores the object form, and one the card
**already says** is a no-op rather than a rewrite — for `date` that means the stored text is left
standing whenever the string sent occurs in it on **token boundaries**, since `date.text` is routinely
a value with the reason for it beside it and a re-read re-sends the value alone. `""` withdraws a
date, a date spelled another way replaces (nothing has parsed a date since schema v3), and
`{"text": …}` replaces unconditionally — narrowing included, which is what the printed line tells
you to send. A field the patch names
is replaced; a field it omits is left as it was. `sources`, `sourceVersion` and
`confidential.markers` are ignored with a line saying so; a retired field that held prose —
`people`, `decisions`, `changelog`, `images` — is ignored with a line saying the people and
decisions that matter belong in `keyPoints`; and `type` or `scaffold` is ignored with the one line
saying where that answer comes from now that no card stores it. A picture's reading is not among the fields a
card agent writes at all any more: it is `vkb picture fill`'s, one stage earlier, and it reaches this
agent already spliced into the joined text its packet prints ([`pictures.md`](./pictures.md)).

**What a card is for decides what goes in it.** It is a search signal, so `keyPoints` names every
important topic in the document, each with its anchor, in the words a deliverable would search for —
the people and decisions that matter included — and a card is written in the corpus
`content_language` whatever language the document is in. What a well-written card says field by field
is [`skill/card-guide.md`](../skill/card-guide.md).

**`--restamp` goes on the *final* fill of a `stale` or `adopted` card**, and only there. It is the
one way a card's version ever moves forward, and it is deliberately not a number the caller supplies:
it sets the version to whatever the manifest says the document is at now, which is a claim the caller
can only honestly make by having re-read the card against the current extraction. Without it such a
card keeps reporting as pending and `vkb new --done` refuses. It **refuses**, writing nothing, while a
source of a format vkb extracts has no extraction — there was nothing to re-read — and a restamp that
changes neither `purpose` nor `keyPoints` is written with one line on stderr saying so.

## Glossary as you go

**`vkb acronym` first**, and in one call for every term you are unsure of. For each term that comes
back `unknown` or `corpus`, check the corpus hits it suggests, then look online, and only then record
what you found. A term that comes back `not-checked` has not been looked at by anything yet — do not
file it as uncertain.

Then `vkb glossary add "<term>" "<meaning>" --context "<where>"`. It is the **one command in vkb that
writes a file a person otherwise owns**, and the narrowness is the point: a caller supplies the
meaning, and what moved into the tool is the writing. `lib/knowledge/glossary/GlossaryWrite.ts` locks
the file, replaces it atomically and is **additive** — it never edits or deletes a row. New term →
`added`; same meaning → `unchanged`; a *different* meaning → **nothing written**, `undecided-sense`,
with the meanings already recorded listed. The exit codes carry that: 0 written-or-already-there, 1
nothing written, 2 `undecided-sense`. Exit 2 is a decision the agent owes, never a blind retry:
matching is exact after normalisation, so the command cannot tell a paraphrase from a genuinely
different sense, and the agent that read the passage can. A paraphrase is dropped and the glossary's
wording reused; a different sense — acronyms legitimately have several — is re-run with
`--new-sense` and lands in the main table as one more row (`another-meaning-added`). Running
`vkb acronym` first is what keeps exit 2 rare.

`vkb glossary scan` still only reports; it never touches the glossary file.

## Taking a claim from a document

**Nothing verifies a card, and no agent reads one as a source.** An adversarial pass used to try to
refute every card after it was written; it was withdrawn on 2026-09-11, together with
`vkb card verify` (which now exits 1 saying so) and the batch stage that ran it, because a card's
prose can mislead an agent and the answer to that is never to quote a card, not to check the prose
nobody should be quoting. So what the pass enforced moved to whoever takes a claim from the corpus —
a card writer reading its document, and an agent answering a question or writing a deliverable. The
reasoning and the cost are [`cards.md`](./cards.md)'s subject.

**Read to refute, not to confirm.** Text extraction emits text boxes in arbitrary order, not visual
order, and charts, colour codes, icons and marked scales often yield no text at all — so an
extraction can be complete and still make you write something false. Watch for transposed labels
between compared series, a value sliding into a neighbouring row, content that exists only in a chart
or colour, an empty template element read as data, and two flat lists zipped in reading order.

Five rules:

1. Any claim of the form *"value X belongs to item Y"* is checked against the **rendered page**,
   never the text layer. For a chart, the sidecar's `charts` block settles the *value* — a figure
   appearing in neither `values` nor the `.txt` was read off a plot by eye — and never the *item*: an
   empty `categories` or a `name` of `null` means the document caches no label, so the pairing is
   still the page's to answer, and matching a value's position in `values` to a position in a list of
   names on the slide is that transposition performed by the reader. Where a page could not be
   rendered, mark the claim unverifiable rather than presenting it as checked.
2. "X appears nowhere" requires a corpus-wide search, in both languages; otherwise write "not in the
   documents checked".
3. Never correct a claim without quoting the original — correcting something a source never said is
   worse than the original error.
4. When sources disagree, record both with provenance instead of quietly picking one.
5. **An image's extracted text is a reading, not a measurement, and rule 1 cannot be met by
   re-reading it** — the text layer and the reading are the same file, so checking one against the
   other only confirms that a sibling agent was consistent with itself. For an image, go back to the
   pixels and look at the file itself.

**Rule 5 has a command behind it: `vkb context --extracted-only`.** It — and
`fullTextOf(relpath, { withoutDescriptions: true })` under it — is the measurements-only view of a
document: the extraction plus the sidecar's own blocks (a reviewer's comment, a chart's plotted
values, a tracked deletion, the links and the outline), with **no picture block in it at all, not
even a marker**. That is rule 5 generalised. A comment or a chart's cached numbers are measurements
and are ground truth exactly as the text is, while a picture description is another agent's reading
that `vkb sync` splices into the joined text every reader of that document sees — so an agent
checking a claim that rests on a picture asks for this view and then goes to the crop or the rendered
page, and never lets the description confirm itself. It is what the picture checker of the batch
gets, one step further: the crop and the stored description, and none of the document's text at all.


## Lint and done

`vkb lint` is the card check, and `vkb new --done` runs it over the whole corpus before setting the
checkpoint. Errors block: `card-is-stub`, `card-adopted`, `card-unreadable`, `card-stale` for a
document inside the pending window, and a citation whose anchor is
knowably wrong — `anchor-out-of-range`, and
`anchor-unavailable` whenever vkb knows the document's anchor universe
or its sheet names and the citation names something outside them — because an untraceable citation
is a defect and not a style note. `anchor-unavailable` drops to a warning only when vkb knows no
anchor universe for the document at all, no unit count and no sheet names, since an *unverifiable*
citation is not a wrong one. Among the rules that do not block (`lib/knowledge/lint/Lint.ts` holds
the full list): `source-deleted`, `duplicate-source`, `missing-extraction`, `anchor-unit-mismatch`,
`anchor-external-document` and `anchor-unknown-sheet`. The three
verification rules and `missing-changelog` are gone, with the pass and the card changelog they
read, and the six `image-*` rules went with the card `images` map they checked — a picture is a
described key now, and what stands behind a description is a verdict rather than a citation
([`pictures.md`](./pictures.md)). Both `vkb lint` and `vkb new` print through `cli/lint/FindingsReport.ts`, so the block a
reader sees and the exit code a CI script reads are the same in either command.

When the checkpoint is refused, each group it refused on is printed under a heading that counts
exactly its own rows: the lint's `Linted N card(s)` line over the card errors, then the pending
documents nothing describes, then the picture work. The lint line was once the only heading, and read
as "3 error(s)" above five ERROR rows; the Worklist tab's refusal counts the same three kinds apart in
one sentence. `vkb new` lists what is left — including work from before the last checkpoint, and every
picture — and `vkb lint` shows every *card* finding, warnings included; it reports no picture work,
because a picture is not a card, and neither does `vkb open`'s Quality tab. When the checkpoint is
set, the run prints the timestamp and how many events it marked reviewed, and the corpus is frozen
until the next sync.

The gate's own sweep for a document with no card is still scoped to the window, and that is a
decision rather than an omission: a document outside the window with no card is kept in view past
every checkpoint by the sixth group of the listing, as a card that trails its document is by the
seventh, and widening the gate would also block every checkpoint on a document whose extraction
fails — work no author can do, which `vkb lint` already refuses to fail a run over.

## Batch processing

![The batch fan-out](./images/batch-fanout.png)

**Where the tool can run parallel subagents, a batch of roughly four or more pending documents is
processed as a fan-out — one agent per document, each on opus — rather than by one context reading
the batch end to end.** Three or fewer, or a tool with no subagents at all: process them inline,
which is always correct, just slower. Four is a rule of thumb rather than a measured crossover; the
per-agent onboarding cost has to be earned back, so large decks cross over earlier and one-page memos
later. In Claude Code this is the `Workflow` tool, and the scripts it runs are **generated by
`vkb batch prepare`** — never authored by hand and, normally, never assembled from `args` either.

This is safe because of how the cards are built, not by luck: each card states what its own document
says and lives in its own file, so two agents on two documents never write to the same place. It is
also *cheaper* than processing inline — an agent pays for its own extraction instead of carrying
every earlier document in the batch in context.

### Why the scripts are generated

A Workflow script has no filesystem and no process access, so text reaches an agent's first message
by exactly two routes: through `args`, which the orchestrator pays for as output tokens and gets
echoed back at it in the completion notification, or **baked into the script file** the runner reads
from disk and the orchestrator never loads at all. Measured on a 50-document batch (2026-09-09):
turn 1 of every agent was `vkb card packet`, a turn spent fetching text vkb had on disk before the
agent existed, and 21 of those results overran the ~29 KB Claude Code inlines from one tool result
and were spilled to a file — whose agents ran 7–19 turns instead of 4. A prompt has no such cap.

So `vkb batch prepare <describe|verify-pictures|create>` writes
`.vkb/batches/<batch id>/<stage>-N.workflow.js`, each item carrying its own packet — the `create`
stage's in parts the script composes back, beside the corpus-wide half the batch states once; a
describe stage's whole, since one key's packet shares nothing with the next, and a verify-pictures
stage's none at all, because its checker reads the crop and the stored description and nothing
else — and the orchestrator hands the runner a
path and no `args` at all. A generated script is `skill/process-batch.workflow.js` with **one data
block replaced** — the stage and the batch — so there is exactly one copy of the prompts in the tool
and a generated script cannot have drifted from it; `lib/tooling/batch/GeneratedBatchWorkflow.ts` is
the emitter and `cli/batch/BatchCommand.ts` the command that reads the corpus for it.

**The path the orchestrator is handed is the batch's driver**, `<stage>.workflow.js`, written beside
the group scripts and named as `driver` in the manifest and in `--json`. A batch is several scripts
rather than one because a group closes on `GENERATED_SCRIPT_BYTE_BUDGET` as well as on the group
size, and running those one at a time costs an orchestrator turn each while a group smaller than the
concurrency cap leaves most of the pool idle for its whole length. The driver starts every one of
them, keeps a script that throws away from the ones beside it — those documents are then in no state
list, which the summary says rather than counting them as not started — and returns one merged
summary in the shape a single script already returned. It spawns **no agent**:
`lib/tooling/batch/BatchDriverScript.ts` emits it, and every prompt in a batch still lives in exactly
one file. Running one generated script directly is how a single group is redone after a fix, and it
is also the resume route: resuming a generated script is documented, resuming the driver is not.

**Three stages and three commands, in that order — `describe`, `verify-pictures`, `create`.** The
pictures are described and checked before a card is written, because a description reaches a card
agent only spliced into the joined text its packet prints: a card written before its document's
pictures are described is written from a document with holes in it, and nothing afterwards says so —
staleness keys on the manifest version, which a description does not move. `vkb index` runs between the two picture stages as well as after them: a stage
prepares from `index/pictures.json`, whose `described`, `verified` and `unsound` flags only
`vkb sync`, `vkb index` and `vkb update` write, so a `verify-pictures` prepared straight after a
describe run would find nothing to check. The picture pair is two commands because the checking
prompt is built around what the describing run **stored**, which does not exist until that run has
ended — and
because a second opinion signed by the agent that wrote the thing is not one. The cost is pipelining
— a picture is no longer checked the moment its own description is written — and wall-clock is
bounded by the concurrency cap either way. `create` takes the worklist's "cards needing prose" plus
any document that changed in the window whose card has not been re-read.

**There is no fourth stage.** A `verify` stage, prepared by its own command after the create run had
ended, once took every written card whose verification was missing or no longer stood on what it
read; it went with card verification on 2026-09-11, and `vkb batch prepare verify` now exits 1 with
the same sentence `vkb card verify` does, so an orchestrator following older instructions is told why
rather than that the word is unknown; that refusal comes before any sweep. A `verify` batch directory
an earlier vkb left is deleted by `vkb update` step 4f, because its manifest predates this vkb's
`schemaVersion` and every agent in it would be told to run a command that only refuses — which is
the whole reason `lib/tooling/PreparedBatches.ts` still recognises the name. That module compares a
directory's stage for **equality** rather than by prefix, so the live `verify-pictures` stage is
never swept as the dead one. The manifest is at `schemaVersion` 6 — 5 was a bump for what an earlier batch
may hold rather than for a key: until 2026-09-15 a stale or adopted card's prose was embedded in the
scripts, and now a document whose stored card holds prose fetches its own packet at run time
(`fallbackReason` names it), because `.vkb/batches/` is readable by every agent and no deny rule
covers it. 6 is the same kind of bump: until 2026-09-16 the embedded card prompt said a second
meaning of a glossary term was written as a conflict and exit 2 was not to be retried, and that exit
now writes nothing. Every prepare clears every
earlier batch **of the stage it is preparing** — a prepare with nothing to prepare too, which used to
return before its sweep and so left a runnable driver behind for as long as nothing needed writing;
a sweep over every stage would have each prepare delete the run before it — and `vkb update` clears
each batch whose manifest predates this vkb's `schemaVersion`, whatever its stage, keeping one this
vkb prepared since it may be about to run.

**A packet too large to embed is never truncated.** Over `EMBEDDED_PACKET_LIMIT_BYTES` (200 000) that
one document is emitted with the fetch-based prompt and flagged, on stdout and in the batch manifest;
the script chooses per document, so a batch may carry both shapes.

The batch id is `<stage>-<yyyymmdd>-<8 hex>`, and the hash is over the documents and their packets
and **never over the clock** — an unchanged batch re-prepares to the same directory and replays from
the workflow cache, while a batch whose packet text moved is a new run, because a resume must never
replay agent calls made against text that is gone.

The script runs **three phases**, each on opus, one per generated stage:

- **`Describe`** — the crops of a whole group, packed **twenty keys to an agent**. The agent looks at
  each crop and writes what it shows through `vkb picture fill`, which is the only command it is
  given. Twenty is the measurement the page-describing stage this replaces settled on and it carries
  over unchanged, because the arithmetic is: ~16.9k new tokens of onboarding per agent against ~3.4k
  per read, so one read per agent spends 83% of a stage saying hello. Measured 2026-09-09 over 18
  decks and 236 pages against one agent per ten reads of one document: **-15% new tokens, -68% cache
  re-reads**, at 95% judged correctness against 94%, nothing missed in either arm. A key is handed to
  **exactly one** agent, which is what keeps the fan-out clear of the two-readings case
  `vkb picture fill` refuses rather than resolves. A key a check found unsound comes back with the
  rejected reading in its packet under `REJECTED`, which the prompt calls evidence of a mistake
  rather than a draft, and `vkb picture fill` refuses the rejected words themselves.
- **`Check`** — the same packing, and one thing deliberately withheld: the crop and the stored
  description, and nothing else. Not the unit's text, because a description that agrees with the
  slide's prose and disagrees with the chart is exactly the case the pass exists to catch. It records
  a verdict through `vkb picture verify` for every picture it could open, sound ones included, and it
  may not rewrite a description — a correction signed by the reviewer is one agent writing and
  approving one reading. An unsound verdict sends the key back to the next describe run with its
  `unresolved` notes in that packet.
- **`Cards`** — one agent per document: the packet (in the prompt, or one read), the pages at once,
  one fill.

The page-describing stage a `create` run used to begin with — `pagesWorthDescribing`, the
first-fit-decreasing packing of page anchors across a group, the card `images` entries handed to each
document's writer — **is gone**, and the two picture stages are what replaced it: a picture is
described once per key in its own run rather than once per placement inside every batch that happens
to touch the document, and the reading is stored against the picture rather than against every card
that places it.

`buildGroundRules()` writes one set of instructions for every document agent, and takes no argument
any more: it carried `mayRecordVerification` while a verify agent existed, because the record was
worth having only if something other than the writer produced it, and there is no second document
role left to withhold a command from.

Two ceilings sit around the fan-out. `COST_REVIEW_THRESHOLD` (50) logs a warning suggesting the batch
be chunked into runs of about fifty; `PIPELINE_ITEM_CAP` (4096) is a hard refusal, the runtime's own
per-call cap.

**No agent runs a command that writes shared state**, and the ban is by effect rather than by a list
of spellings: `vkb sync` (mutates the mirror mid-batch), `vkb new --done` (checkpoints work you
cannot see), `vkb index` (rebuilds the shared search index while siblings are still writing cards),
`vkb search` (rebuilds that same index in place whenever any card is newer than it — see below),
`vkb card move` (moves other documents' cards), `vkb update` and `vkb config set` (reconfigure the
working directory), and anything with `--force`. The orchestrator reads the worklist with `vkb new`
**before** the fan-out and sets the checkpoint **after** `vkb lint` passes; sync is at neither end,
because it is the user's command and they have already run it.

Three exceptions, each safe by construction. `vkb glossary add` is locked, additive and never
overwrites. `vkb card fill` writes only the agent's own card, at the exact path `vkb new` printed —
never a path reconstructed from the document's name, which in a collision case silently opens another
document's card, and in a fan-out nobody is watching that agent work. `vkb extract fill` writes only
its own document's extraction, and only for an image the user has already labelled `data` on its own
path: there is nobody in a fan-out to ask, so an agent that meets an undecided image reports it and
stops. **Images awaiting a read decision are settled before the fan-out, never inside it** — `vkb new`
lists them in their own group precisely because reading one is a human's yes and the answer may be
`ignored`, so hand no such image to an agent and hand no agent a licence to edit `.vkb/labels.json`.
An agent must never write into the mirror: it is a working copy, an edit there is lost on the next
sync and must not leak back to the source.

**No batch agent searches.** `vkb search` is on the prompt's by-effect ban list since 2026-09-15:
it looks like a read and is not one, because it rebuilds the whole index in place whenever it finds a
card newer than the index — mid-batch that is every search after any sibling's fill, up to sixteen
agents each running the full rebuild `vkb index` is banned for. A card writer has nothing to look up
in the rest of the corpus anyway: its card describes one document, and everything that document says
is in its packet, and `vkb acronym` answers what the glossary already holds. `--hybrid` belongs to
the answering and deliverable workflows, where one reader
asks a broad question and a model load is paid once. An agent in a fan-out
never starts `vkb embed serve` either — a long-lived process started inside a fan-out is one nobody
is left to stop — and no agent ever starts `vkb open`, which is a person's page.

**Do not tell a batch agent to invoke the `vkb` skill**, and do not tell it to read
[`skill/SKILL.md`](../skill/SKILL.md): it is tens of kilobytes the agent would then carry on every
turn, and a subagent re-reads its entire context on every turn — a median of 17 for a card agent,
counted over 298 runs. The corpus's own `CLAUDE.md` is already in that context
whether or not it is read: a zero-tool `vkb-document` probe started at 27.4k tokens, ~13.9k of it
that file. The agent definition the pipeline uses is [`skill/agents/vkb-document.md`](../skill/agents/vkb-document.md), which is
installed by vkb, owned by `vkb update`, and carries `Bash` and `Read` and nothing else.

When the run finishes, every document lands in exactly one of four buckets, and the four always sum
to the batch size:

| Bucket | What it means |
|---|---|
| `documentsWritten` | Done — the card agent wrote the card and returned its result. |
| `documentsBlocked` | The agent read the document and deliberately wrote nothing, with a reason (usually no extraction). |
| `documentsDropped` | A stage threw, or the card agent died mid-run. State unknown: the card may be half-written. |
| `documentsNotStarted` | The run stopped between groups before this document's group began, so no agent ever opened its card. |

Beside them come `unverifiableClaims` (the claims a writer could not settle, each with the document it
came from), `turnsUsed` and `pagesOpened` per document, the glossary outcome — the terms recorded
and, as their subset, the terms given another meaning with `--new-sense`, which is information
rather than a to-do — and `nextSteps`, which is `vkb lint` then
`vkb new --done`.

## Answering a question

1. **`vkb search "<terms>" --hybrid --json`**, adding `--category` when the scope is clear. Read
   `documents` for what the corpus says: one ranking over one population.
2. **Ask the question in both languages, and in every other form you have, in one call.** A corpus is
   typically half Dutch and half English, so a question asked in one language misses the documents
   written in the other. `--nl` and `--en` each take a phrasing in that language and `--also` takes an
   untagged one; all are repeatable, and the rankings are fused by reciprocal rank rather than
   concatenated: `vkb search --nl "klanttevredenheid" --en "customer satisfaction" --also "NPS"
   --hybrid`. The language tags are what keep each language's best documents in the answer — rank
   fusion alone would let the documents both phrasings reach crowd out the ones only one of them
   does ([`search.md`](./search.md)).
3. **A hit that matched on a card says `(matched on its summary)` and quotes nothing.** It names the
   document; open that document's extraction. A card is never opened, and no hit names one.
4. **`--hybrid` costs you nothing to ask for.** With no dense store it answers lexically, prints one
   stderr line saying which state it is in, and exits 0 — read that line rather than checking
   beforehand. **If you have written cards this session, run `vkb index` first.**
5. **Read which rankers matched each hit** — the `rankers:` line in the human output, the
   `matchedRankers` field under `--json`. A hit matched by `dense` alone is one no word you typed
   occurs in; open those first.
6. **Read the rating on each hit** — the `reliability:` line in the human output, `reliability` under
   `--json`, printed for a person only on a corpus whose owner has rated something. It is a person's
   trust in the **source** and never a fact about the **claim**: when a claim rests only on sources
   below three stars, say so where the claim is made, and when two sources disagree, lead with the
   higher-rated one and report the disagreement rather than dropping the other. The rating has
   already moved the ranking ([`search.md`](./search.md)), so what it changes is what you write, not
   which hits you open. **Never edit `.vkb/labels.json`** — a rating is the corpus owner's, exactly
   as a label is.
7. **On zero or thin hits, widen before concluding anything**, in this order: drop the qualifiers and
   search the head noun alone; re-run with `--top 30`, because the default of 12 is a peek; use
   `vkb context "<string>"` for an exact string, token or regex; ask `vkb acronym "<term>"`; read the
   sidecar fields the text layer does not carry (`comments`, `emphasis`, `links`, `charts`) for the
   in-scope documents; and grep `_extracted/` for the documents the search did find. Only when all of
   that comes back empty is "the corpus holds nothing on this" an answer — and then it is reported as
   a finding, not as a failure to look.

**`vkb context` is the exact-string instrument, and the only one.** It anchors every hit to its slide
or page, and it **never** sweeps the archived `previous.v<N>.txt` — not even when `--path` names it,
because an archive is a file inside a document's folder and has no document path of its own to
spell. `vkb diff "<relpath>"` is the only way to reach it, and the right one: what an archive
answers is what changed. A deleted document whose folder sync still holds for a possible move + edit
is left out of every sweep too — search already skips it — while `--anchor` reaches it by name for
the comparison it is held for. A negative finding has to state its scope: "X appears nowhere" is only true
of what was actually searched.

Cite the source document and its slide or page in the answer — never the card, which is a search
signal and is never opened. And **never read the output directory to answer a question**: output
documents are not in the search index and are not a source.

## Writing a deliverable

**`03 - Output/` is write-only for the workflow: never read from it to answer a question or to build
a new deliverable.** The documents there are themselves derived, so building a new one from them is
synthesis-from-synthesis and compounds every earlier error. Extract fresh from `_extracted/` even
when an existing output already covers the same ground — the double work that causes is expected and
accepted. The one exception is a deliverable you are actively iterating on this session: you may open
and edit that specific document and its companion files, but only that one, and even then every fact,
figure and quotation still comes fresh from `_extracted/` and, when the claim depends on layout, from
the rendered page. A derived document's source list names the **documents**, not the cards.

A document produced by an external assistant returns by being saved into the source folder, so
`vkb sync` takes it in as an ordinary new document and scaffolds a card for it. It is nonetheless a
**derived** document: it should carry a provenance block saying so, its card should say it is a
synthesis and name what it was built from, and any later deliverable takes its facts from the primary
documents it cites rather than from it.

**At the top of a session that will search with `--hybrid`, start `vkb embed serve` once, in the
background, and stop it at the end** — coverage and every `--hybrid` search then reuse one loaded
model instead of paying one to three seconds per query. It serves no page and no token: the session
needs only the model. **Never start `vkb open`**, which is a person's page. There is one server per
model per machine, shared across corpora, so if the model is already served — by another session,
or by the user's `vkb open` — `vkb embed serve` says so and exits 0, and the searches reuse that one.
Once per session, and never inside a fan-out.

**A deliverable is written in the corpus `content_language` unless the user asks otherwise**, and
checked in both languages: keep the outline and the draft in each, the second a translation of the
first, so coverage can ask every section the way each half of the corpus is written.

**Start by writing the outline, then run `vkb coverage --nl <outline.nl.md> --en <outline.en.md>
--hybrid` on it.** Coverage reads each heading and paragraph as a question and answers it out of the
corpus, so over an outline it is the reading list: per heading, the passages to open. The versions are
paired section by section on their **heading skeleton** — the level of every heading and whether text
precedes the first, never the heading text, which a translation changes by design — and a mismatch is
refused naming the first difference, so keep the two outlines' structure identical.

**Before you deliver, run `vkb coverage --nl <draft.nl.md> --en <draft.en.md> --hybrid --json` once
on the finished draft.** Over a finished draft the same command is the omission check: per section,
the nearest corpus passages the text does not cite, each marked `cited` or `UNCITED` with its anchor —
a citation in either version counts, and each language keeps its own best documents among the
candidates, so a section may list more than `--per-section`. Open the `UNCITED` candidates
that matter, and for each one either cite it or drop it consciously. **When the deliverable is scoped
to one category, add `--category X --not-near`** to get the in-scope documents no section came near at
all; `--not-near` without `--category` is refused rather than answered over the whole corpus, because
unscoped the answer is most of a 250-document corpus on any draft, which reads as a defect in the
draft and is a fact about the corpus.

Four properties are the whole design of that command, and each of them is a refusal.

**The draft is a query, never a source.** Every candidate is materialised out of the BM25 index,
which holds extractions and the cards written about them and has never held anything under the output
directory — so a deliverable cannot cite itself, cannot cite its own earlier draft, and cannot lift a
passage out of a sibling document in the output folder. The file the reader points at is the only
thing opened, and this is the one command that may be pointed at a path inside the output directory.

**The tool authors no interpretation.** A row is `cited` or `UNCITED` with its anchor and that is the
end of what is claimed; there is no threshold, no relevance verdict and no score anywhere in the
report. The closing line — *these are candidates, not findings — a reader decides whether an uncited
passage belongs* — is part of the output.

**The lexical query and the dense query are different texts, on purpose.** BM25 is asked with the
section's fifteen highest tf-idf terms, because a four-hundred-word paragraph as a BM25 query is a
query about nothing in particular; the dense side is asked with the section *as written*, because a
bag of fifteen terms is exactly the shape a sentence model has nothing to say about.

**One embedding call for the whole draft.** Every section's text — of every version — is embedded in
a single call before any searching starts, and the per-section searches read the vectors back out of
a memo — a hundred-section draft would otherwise pay a hundred round trips, and without a running
`vkb embed serve` a hundred model loads.

The defaults are five candidates per section and a pool depth of 20, with the same number deciding
how near a document has to get before `--not-near` stops counting it as never approached; a draft is
refused above 120 sections or 200 000 characters. `--per-section`, `--depth`, `--max-sections` and
`--json` are the flags that move them.

## The assists are assists

`vkb card new`, `vkb glossary scan`, `vkb diff` and `vkb render` exist to remove the mechanical
part of the workflow — filling in a form, spotting candidate terms, finding what changed, getting
eyes on a page. None of them writes an interpretation: the card's prose and the glossary's meanings
stay with whoever read the source. `vkb glossary scan` in particular
never touches the glossary file; it prints a to-resolve list.

### `vkb glossary add` is the one deliberate exception

`vkb glossary add` is the one deliberate exception, and it is narrower than it looks. It still never
decides what a term *means* — a caller hands it the meaning. What moved into the tool is the
**writing**, because the writing was the bottleneck: appending to one shared Markdown table
concurrently loses rows, so a fan-out of document agents had to carry their findings through the
whole run for one serial pass to reconcile afterwards, re-deriving context every agent had already
read. The command takes a lock around read-decide-write, replaces the file atomically and is
additive — it never edits or deletes a row — so an agent records a term the moment it resolves it.
The judgement that pass really did add, reconciling one term two documents use differently, is not
lost but relocated to the agent holding the passage: a term that already means something else is
refused until the agent says whether its meaning is a paraphrase — dropped, reusing the glossary's
wording — or a genuinely different sense, re-run with `--new-sense` and added beside the others. No
meaning is ever overwritten, so no agent picks a winner. Until 2026-09-16 that second meaning was
filed as a conflict row for a person to settle instead; one batch run filed ~155 of them, most of
them paraphrases, which is the measurement in [`decisions.md`](./decisions.md) that moved the
judgement to the caller.

### The first three run inside commands the workflow already forces

The first three run by themselves inside the commands the workflow already forces, so none of them
depends on being remembered: `vkb sync` scaffolds the missing cards and lists the abbreviations the
batch introduced, and `vkb new` appends a one-line diff summary to every changed document.
Scaffolding is driven by state, not by that run's event list: every active document with an
extraction and no card gets one, so a sync interrupted between the manifest commit and the
changelog append still heals itself on the next run (and writes the changelog entry it owes). The
deliberate consequence is that a card deleted by hand comes back as an empty stub — cards are
retired through their **Status** field, never by deleting the file, because a missing card is
indistinguishable from one nobody has written yet and the next sync would scaffold it again.

### The diff summary classifies what the version bump caught

That diff summary is a **classification of what the version bump caught**, and it is never empty for
a document with an archived extraction to compare against. Staleness is decided by the SHA-256 of the
whole source file and by nothing else — that is what catches a revision living somewhere the
extractor cannot read — but `.docx`/`.pptx`/`.xlsx` are ZIP archives, so re-saving one rewrites entry
timestamps and `docProps/core.xml` and moves the hash with no change to content. Both cases arrive as
a stale card, and until the summary told them apart a reader had only the version numbers to go on:
*extracted text identical to v2 — the change is outside the text layer* is a different job from
*3 slides changed*, and the card is honestly stale in both.

### A card whose every source document has left the corpus

That holds for a card whose document is still there. **A card whose every source document has left
the corpus is removed by `vkb sync`**, and neither half of the rule survives the deletion: nothing
recreates the card, because the scaffold pass walks active documents only, and there is no reading
still owed. What forced it is that the alternative is unfixable data — a card is a reading OF a
document, so once the document is gone nothing can re-check it (`vkb diff` has nothing to compare,
`vkb card fill --restamp` nothing to stamp against) while it stayed indexed and searchable exactly
like a live card. Measured on a real corpus: the card for a document deleted three weeks earlier came
back at rank 1 for its own subject, above the live document that superseded it, citing a file nobody
can open. `status: archived` was the previous answer and is not one — it changes what the card says
about itself and nothing about what search returns. (Search now skips every document the manifest
marks deleted in any case.) A card with any live source left is never touched, and **a deletion
paired with a new document as a possible move + edit keeps its card and extraction until
`vkb new --done`**: `vkb card move` needs the one and the person deciding needs the other, so run it
before the checkpoint — the first sync after it removes what is left.

### A stub blocks the checkpoint, corpus-wide

An auto-created scaffold would otherwise hide the pending work behind an existing file, so a card
whose `purpose` or `keyPoints` is still empty reports as `card stub`, and a scaffold says so about
itself in a `scaffold: true` field. `vkb new --done` refuses the checkpoint while *any* card in the
corpus is one. That refusal is deliberately not scoped to the event window: a stub is written by vkb and
by nothing else, so no corpus is legitimately full of them, and scoping it meant a single
`--done --force` hid every stub on disk from every later checkpoint. For the same reason `vkb new`
prints two state-derived sections that ignore the checkpoint entirely: "Documents needing a card" —
every document in scope with no card at all — and "Cards needing prose" — every active document whose
card is a stub, was adopted by `vkb card move`, or trails its document's version, with the card path
to open. The same checkpoint refuses a pending document with no card at all, one whose
extractable format produced no extraction, and one whose card still records the older version.

### Rendering happens at extract time, not mid-synthesis

Rendering used to stay on demand, and no longer does: `vkb sync` renders every new or changed
renderable document as it extracts it. The reasoning reversed because the cost is the same either
way and the *timing* is not — rendering at extract time is one deterministic pass over documents
that are already being read, while rendering mid-synthesis is a tool call, a skill invocation and a
wait on LibreOffice inside every agent pass that needs a page. `vkb render` remains as a manual
fallback, but an agent that *needs* it mid-pass has found a gap in the layout-risk flags, and the
fix belongs in the extract stage rather than in normalising on-demand rendering back into the
workflow.

### Every card records the version it was written against

Every card records the manifest version it was written against in `sourceVersion`, so `vkb new` can
report `card stale` instead of `card ✔` when the document has moved on. A `null` there means the
card predates the field and is treated as unknown rather than stale — except when the document
itself changed in the pending batch. `"adopted"` is reserved for a card `vkb card move` adopted for
a document that moved *and* was edited: it is not current and vkb refuses to pretend otherwise until
the prose has been re-read against the new extraction and the real version recorded by
`vkb card fill --restamp`.

## Rules and invariants

- **`vkb sync` is the user's command — never run it, and never open a session with it.**
- **A normal session starts with no vkb command at all.** Processing is a mode you enter when the
  user asks for it.
- **`vkb new` is the authoritative worklist**, and it is the only one you get.
- **`vkb card packet` is the first command on any card** — run it before anything else on that card,
  unless a prepared batch has already put it in the prompt.
- **An agent reads a card only through `vkb search`**, where it ranks its document and shows no
  prose. Card prose can mislead an agent; the file tools are denied the summaries directory,
  `<kb_dir>/INDEX.md` and `<kb_dir>/index/**` — every file holding card prose
  (`lib/tooling/CardReadDenyRules.ts`) — and `vkb doc --card` is for a person. `vkb card packet`
  prints any card in full, so an agent runs it, and `vkb card fill`, only on the card it was handed to
  write.
- **Cards are search signals and syntheses are not sources.** Never lift a number out of a card, out
  of another synthesis, or out of a helper's notes.
- **`03 - Output/` is write-only for the workflow**: never read from it to answer a question or to
  build a new deliverable.
- **Never read the output directory to answer a question** — output documents are not in the search
  index and are not a source.
- **Ask in both languages** — `--nl` and `--en` on `vkb search`, a version per language on
  `vkb coverage`.
- **A description's own describer never checks it** — it is given `vkb picture fill` and no command
  that could record a verdict on what it wrote, and the checker is handed the crop and the stored
  description and none of the document's text.
- **A description describes the picture and never its role in the document** — the same words are
  spliced at every placement of that key the corpus holds.
- **A card writer reads the joined text — its packet prints it; anyone checking a claim that rests on a picture reads
  `vkb context --extracted-only`** and then the crop or the rendered page, never another agent's
  description of it.
- **Layout-dependent claims are checked against the rendered page, never the text layer.** Where a
  page could not be rendered, mark the claim unverifiable rather than presenting it as checked.
- **The glossary is written only through `vkb glossary add`, never by editing the file.** An exit 2
  (`undecided-sense`) wrote nothing and is decided, never retried blindly: a paraphrase is dropped, a
  genuinely different sense is re-run with `--new-sense`.
- **No agent in a fan-out runs a command that writes shared state**, and the ban is by effect:
  `vkb sync`, `vkb new --done`, `vkb index`, `vkb search` (it rebuilds the shared index in place
  whenever any card is newer than it), `vkb card move`, `vkb update`, `vkb config set`, anything
  `--force`.
- **Each agent gets exactly one document and the card path `vkb new` printed for it** — never a path
  reconstructed from the document's name.
- **Images awaiting a read decision are settled before the fan-out, never inside it.**
- **Subagents do not search** — `vkb search` rebuilds the shared index in place whenever a sibling's
  card is newer, so it is on the batch prompt's ban list — and never start `vkb embed serve`; the
  session that will search with `--hybrid` starts it once, in the background, at its top, and stops
  it at the end. No agent starts `vkb open`.
- **A reliability rating is the corpus owner's**, read where a claim is written and never edited by
  an agent. A subagent is told nothing about it: it reads one document and has no ranking to weigh.
- **Do not tell a batch agent to invoke the `vkb` skill or read [`skill/SKILL.md`](../skill/SKILL.md).**
- **The working directory is frozen once processing is done.** Querying the corpus and writing a
  deliverable from it must not touch the config, the index directory or a card.

## Related

- [`cards.md`](./cards.md) — the card schema, the staleness rules, and why nothing verifies a card
  or reads one outside search.
- [`search.md`](./search.md) — what `vkb search` ranks, what `--also` fuses, and what a reliability
  rating does to the order.
- [`labels.md`](./labels.md) — where a rating is written, and why an agent never writes one.
- [`dense-retrieval.md`](./dense-retrieval.md) — `--hybrid`, the model `vkb embed serve` holds,
  and what `vkb coverage` asks the dense side.
- [`rendering.md`](./rendering.md) — why a layout-dependent claim is checked against the page.
- [`pictures.md`](./pictures.md) — the crop a describer looks at, the description store behind
  `vkb picture fill`, and the join the two views are taken of.
- [`glossary-and-language.md`](./glossary-and-language.md) — the lock, `--new-sense` and the
  language packs behind `vkb glossary add`.
- [`skill/SKILL.md`](../skill/SKILL.md) — the workflows themselves, and the only normative statement
  of their order. Grep it; do not bulk-load it.
- [`skill/card-guide.md`](../skill/card-guide.md) — what a well-written card says in each field.
- [`skill/batch-processing.md`](../skill/batch-processing.md) and
  `skill/process-batch.workflow.js` — the fan-out, its cost model and the script that runs it;
  `lib/tooling/batch/GeneratedBatchWorkflow.ts` is what `vkb batch prepare` writes it out as, and
  `lib/tooling/batch/BatchDriverScript.ts` the driver that runs those scripts.
- [`skill/agents/vkb-document.md`](../skill/agents/vkb-document.md) — the agent definition the
  pipeline fans out over.
- [`reference.md`](./reference.md) — the full command reference, including every flag named above.
- `templates/CLAUDE.md.tmpl` — what a corpus working directory tells the agent working in it.
- The code: `cli/worklist/NewCommand.ts`, `cli/worklist/WorklistRecords.ts`, `cli/batch/BatchCommand.ts`, `cli/card/CardCommand.ts`,
  `cli/card/CardPacket.ts`, `cli/coverage/CoverageCommand.ts`, `lib/knowledge/search/Coverage.ts`,
  `lib/knowledge/lint/Lint.ts` and `lib/knowledge/glossary/GlossaryWrite.ts`.
