# Cards

A card is one JSON document per source document, and it is a **search signal**: the text
`vkb search` ranks its document by, and the content `vkb open` shows the people who browse a
corpus. **No agent reads a card except through `vkb search`**, where it ranks its document and shows
no prose of its own, and **nothing verifies it**. Anything written from the corpus takes its facts,
figures and quotations from the extraction, and — when a claim depends on layout — from the rendered
page; a card is what helped the search put that document in front of the reader. The format is JSON
at schema v3, validated against `lib/knowledge/card/CardSchema.ts` before a byte reaches disk, and
Markdown is produced from it on demand for the places a person reads one. What a well-written card
*says* in each field — the part no schema can check — is
[`skill/card-guide.md`](../skill/card-guide.md), one copy for the tool rather than one per corpus, so
an upgrade can correct it.

## How it works

### The card file

One `<name>.json` per card under `<kb_dir>/<summaries_dir>/`, validated against
`lib/knowledge/card/CardSchema.ts` before it is written. The fields are the ones the old Markdown
format spelled out in headings and bullets, less the ones schema v2 and v3 retired: `title`,
`sources`, `language`, `date`, `status`, `confidential`, `purpose`, `keyPoints` (one Markdown string,
so a lead-in paragraph, a wrapped bullet and a nested point survive being stored) and
`quality`, plus `sourceVersion` (a whole number from 1, `"adopted"`, or `null`), which is the one
fact left of the two that used to live in HTML comments — the other, whether the card is still an
unfilled scaffold, is asked of the prose.

A card is written by `vkb card new` and `vkb card fill`, never by hand: a patch that would make the
card invalid is refused with the offending field path before a byte is written, which is the whole
reason the format changed. Markdown is what a person reads — `vkb doc --card` and `vkb open`'s card
dialog render it through `lib/knowledge/card/CardRender.ts` as title, metadata, Purpose, Key points
and the Quality estimate, in that order, and `INDEX.md` takes each document's description from its
`purpose`; `vkb doc --card --json` returns the card exactly as stored. **`vkb doc` without `--card`
shows the document's facts and the card's path, never what the card says**, and an agent never passes
`--card`. Headings and labels
in that rendering are **always English**, in every corpus: the card's own field names are English, so
a rendering that translated them would name a structure the file does not have, and
`content_language` governs the prose inside those containers rather than the containers.

JSON is the only card format vkb knows. The one-off Markdown → JSON conversion that brought existing
corpora across lived in a `migrate/` directory, together with the `card_format` config key and the
guard that refused a corpus lacking it; all three were removed once every corpus had been converted.
A working directory that somehow still holds Markdown cards now reads as one with no cards at all, so
recover it from a vkb predating that removal rather than pointing this one at it.

Two principles decide every field below. **Fidelity over tidiness**: `status` and `confidential`
carry both the author's own words and the value the tool keys on (`text` beside `value`), because
Date, Status and Confidential were free prose on a Markdown card and a typed enum alone would quietly
delete what a person wrote. Date is the one that lost its derived half in v3, and only because
nothing ever keyed on it. **Absence and emptiness are different**: a field that says nothing and a
field somebody deliberately emptied are two answers, and `quality` has the shape it has to keep them
apart.

| Field | Type | What it holds |
|---|---|---|
| `schemaVersion` | `number` | Schema v3. Bumped only for a change an older reader could misread. |
| `sourceVersion` | whole number ≥ 1 `\| "adopted" \| null` | The manifest version this card was written against; `null` is a card never stamped. Derived and stamped, never authored. |
| `title` | `string` | The document as a reader would name it. Prefilled from the filename stem, then authored. |
| `sources` | `string[]` | Corpus-relative document paths, POSIX-separated, NFC-normalized. Derived from the manifest. |
| `language` | `string` | The language tag this document is written in (`nl`, `en`, `nl-BE`). Prefilled by detection, authored. Empty is a real third answer: the corpus's `content_language` applies. |
| `date` | `{ text }` | The date the *document* gives itself, in the words a reader wrote. Authored, never derived; nothing parses it. |
| `status` | `{ text, value }` | `value` is one of `current`, `archived`, `draft`, `duplicate`, `unknown`; `text` is what a reader sees. |
| `confidential` | `{ text, value, markers }` | `markers` (which configured filename markers matched) is derived; `text` and `value` are a reader's judgment. |
| `purpose` | `string` | Markdown prose: what this document is for. `INDEX.md` takes its description from here. |
| `keyPoints` | `string` | The search signal, as Markdown — one string, not an array of points: every important topic, each with its anchor, in the words a deliverable would search for. The people and decisions that matter are said here. |
| `quality` | `CardQualityEstimate \| null` | How good this document is **as evidence**, in the estimate of whoever read it. Authored; validated only when present; read by nothing. |

**Eleven names and two subfields are retired**, by two explicit lists, `RETIRED_CARD_FIELDS` and
`RETIRED_CARD_SUBFIELDS`. Eight are v1's — `people`, `decisions` and `changelog`, the Markdown-era
`preamble`, `extraSections`, `sectionOrder` and `trailer`, and `verified`, the record the withdrawn
adversarial pass wrote. `images` was a v2 field until a picture's reading moved off the card
entirely (below). `scaffold` and `type` are v3's, and with them `date.value` and `date.origin` — the
two subfields. `loadCard` drops the lot from an older card without judging them and `saveCard` never
writes them, so a v1 card reads as v3 and its next save writes it clean, with no migration step;
`vkb card fill` ignores a patch that names one, with a line saying the people and decisions that
matter belong in `keyPoints`. A retired *subfield* is deleted from a **copy** of the object that
holds it, because `saveCard` promises not to mutate the card it is handed and the spread above it
shares every nested value; a pair rather than a dotted path, because two levels is the whole depth a
card has. **One retired subfield is read before it goes, on the load path alone**: `date.value`, and
only into a `text` that says nothing — `loadCard` adopts and `saveCard` strips and never adopts,
because the shared strip is handed whatever a caller happens to hold, and a `date.text` a reader
cleared to `""` would otherwise come back as the legacy value at the next save, un-saying the one
thing that says the document dates itself nowhere — a v2 card whose reader wrote no prose kept its date in the derived half alone, and
`text` being the whole field now, dropping it unread would lose that date silently at the card's
first save. A `text` that says anything is left alone: the words a reader wrote outrank a value
derived beside them. Both lists are explicit rather than "every key the schema does not declare" because a card
has to stay readable across an upgrade in both directions of time: a later build may add a field
under validated-only-when-present, and an earlier build that stripped keys it did not know would
delete that field on its next save.

**The bump is decided by the rule and not by the count.** v2 exists because a v1 reader *requires*
five of the retired fields — stamped v2, a clean card is refused by an older vkb with "upgrade vkb"
rather than field by field as though it were broken. v3 is the same case: `type`, `date.value` and
`date.origin` were all *required* by the outgoing v2 validator, so a v3 card stamped v2 would reach
an older vkb as three missing fields. `scaffold` alone, validated only when present, would have moved
nothing — and retiring `images` moved the number not at all, which *Where a picture's reading lives*
below explains as the rule rather than an oversight.

Validation in `lib/knowledge/card/CardSchema.ts` is deliberately *structural* only: shape and
required fields — everything that used to be a parse defect. It no longer checks a date grammar,
because there is no longer a machine-readable date to check: with `date.value` retired, a date the
document gives itself is whatever the document says, and refusing "the spring before the merger"
would refuse the answer rather than the error. Whether a card's citations resolve against the
document is `vkb lint`'s question, which needs context that module has no business reading. A failure
is located by a field path (`status.value`, `quality.estimate`) rather than by a line number, because
line numbers were the Markdown format's way of pointing at a defect and survive nowhere in a JSON
card.

### `date`, `keyPoints` and the other authored fields

Card `date` is **authored, never derived**, and since schema v3 it is one field, `date.text`: the
derived `date.value` and the `date.origin` enum that had been down to `"stated"` are retired, and the
private date grammar that checked one went with them. The scaffold does not read the file's
`created`/`modified`; `card fill` accepts `date` (only `sources`, `sourceVersion` and `confidential`
stay derived). The conversion drops a Date line that is purely the scaffold's own wording and keeps
every character of one a reader wrote. Do not add a rule that parses a value out of that prose:
scanning grabbed the date the author had just disowned, and taking the leading token grabs it too,
because fields lead with the property date precisely in order to dispute it.

**The title went the same way on 2026-09-16, one field over.** `scaffoldCard` prefilled it from the
document's `Title` core property, read by spawning `py/extract.py --properties` once per scaffolded
card — one process per document on a first sync. A core property is inherited from whatever template
the document was made from exactly as `created` is, so the tool was again standing behind a value the
document had not really stated. The prefill is the **filename stem** now, which is at least what this
corpus calls the document, and `vkb card new` prints it as such for a reader to rename. Nothing else
read a document's properties, so `readDocumentProperties` and the `--properties` mode of
`py/extract.py` are both gone.

The measurement behind that is in `lib/knowledge/card/Card.ts`: a file property dates the *file*, and
a corpus's files are copied and recopied — six decks in the live knowledge base carry `2021-04-22`
inherited from one export template, and one carries `2013-12-23` with `python-docx` as its creator.
Cards written by readers say so; 137 of 278 Date fields exist to argue that the property date is not
the document's, and prefilling a date the tool cannot stand behind put that argument on the reader
every time.

**`keyPoints` is where a card earns its place, and it earns it twice.** Measured on a live corpus
(2026-09-11, 98 filled cards), a median **66%** of a filled card's distinct terms do not occur in its
own document's extraction: the card is the only place those words meet that document, which is what
lets a search for them find it. Re-measured on 2026-09-16 over the same 98 cards, split by language
and with anchor words excluded, that figure is **66.3%** for the 59 cards written in their document's
own language — so it is reader vocabulary rather than translation, and the two cards written in the
other language are too few to say anything. The split also found the half nobody had measured:
the remaining **37** cards describe a document with under 200 extracted words (21 of them under 20),
and for those a median **100%** of the card's terms are absent, because the document has almost no
searchable text at all. A scanned PDF or a full-bleed deck is findable through its card or not at
all, which is the stronger half of the case and the one that does not weaken as extraction improves. So `keyPoints` names **every important topic, each with its anchor, in the words a
deliverable would search for** — the people and the decisions that matter included, since the fields
that used to hold them separately were searched by nothing. It is written in the corpus
`content_language`, which is also the default language of a deliverable; a document in the other
language is found by asking in both languages (`--en`/`--nl` on `vkb search`), not by carding it in
the opposite one.

`keyPoints` is one Markdown string because real cards write that section with structure a flat list
cannot hold — a bold lead-in paragraph introducing a group, a nested sub-bullet under a point, figures
carrying their own emphasis — so storage is lossless, and a consumer that ever wants a list of points
flattens a copy, never the stored field. (A helper that did so for the Copilot brief, taking
top-level bullets only, went on 2026-09-15 with no caller left.) The retired `changelog` taught the same lesson first: it was
`{sourceVersion, text}[]` read line by line, which turned one wrapped bullet into five entries and
lost every paragraph break, and was stored as whole Markdown strings from then on. It went in v2 for a
different reason — on the corpus above, **0 of 98** filled cards carried one, and nothing read it.

Three things are not the author's to write. `sources` and `sourceVersion` are derived from the
manifest; `vkb card fill` ignores them and tells you it did, because a hand-set version stamp is
exactly how a card once came to certify a document nobody had read. `confidential` is split: its
`markers` stay derived, but `text` and `value` are the reader's — the prefill is a starting point,
not a verdict. The document's **kind** is the fourth thing a reader does not write, and since v3 it
is not a field at all: `documentTypeOf` works it out from each path the card names, at the moment the
card is rendered and the moment the catalog is built, with distinct kinds joined `"; "` the way the
Source line joins its paths. Stored, it was a copy of a fact about the path written once by the
scaffold, which a `vkb card move` or a rename onto another extension could leave saying the wrong
thing for ever.

A patch is a JSON object on stdin holding only the authored fields, and anything it omits is left as
it is, so a second call can correct one section after a first wrote the others. A field the patch
*does* name is **replaced**, including a list — that is the honest reading of "these are the fields I
wrote", and it is what makes a correction possible, since a list that could only ever grow could not
have a wrong entry taken out of it. The one field where a replacement could lose something silently
was the `images` map, which is why `card fill` named every entry a patch dropped; with that field
retired no authored field is a map any more, and what a patch replaces is prose the packet has just
printed back in the shape to send.

**`date` and `status` may arrive as bare strings, and one the card already says writes nothing.**
Measured at 13 rejected fills in 131 runs for `date` alone, an agent sends the bare form far more
often than the object, so the shape is normalised. For `status` the no-op protects the reader-facing
`text` ("actueel") from being overwritten by its own `value`. For `date` it is wider and it is the
whole point: the stored text is left standing whenever it already **says** what was sent — equal, or
occurring in it on **token boundaries**, a non-alphanumeric character or the text's edge on each side
and Unicode-aware, since a date is written in the corpus's own language — because `date.text` is the
entire field since v3 and is routinely a
value with the reason for it beside it ("2026-06-25 — de eerste dia noemt de datum"), which 66
cards on the live corpus carry. The packet and the guide both offer the bare form, so a re-reading
with nothing new to say about the date re-sends the value alone; letting that replace the sentence
deleted the argument for the date, in a corpus that is a mirror with no version control. `""` is
exempt from the containment test on purpose — it is a substring of every text, and it is the only
way a reader says the document dates itself nowhere. A raw `includes` was the first rule and was
wrong in the one direction that writes nothing: a stored `2026-11` "already said" `2026-1`, so a
re-send that was in fact a correction was dropped with a line claiming the card already said it, and
no bare string could narrow a date at all. What the boundary rule keeps as a no-op **on purpose** is
a coarser date the stored text really does state — `2026-06` inside
`2026-06-25 — de eerste dia noemt de datum` — because that is a re-send far more often than a
coarsening, and the reader's richer text wins. **The object form `{"text": …}` replaces
unconditionally**, narrowing included: it is compared against nothing. **The stated limit**: a date
spelled another way ("25 juni 2026" against "2026-06-25")
replaces, because nothing has parsed a date since v3 retired the grammar, so no rule here can
recognise one spelling of a date in another. The line `card fill` prints reports each normalised
field's own outcome and names the escape — `date left as it stood — the card already says it; send
{"text": …} to replace` — since a writer told only what was not done learns nothing about how to do
it; one parenthetical over both fields had claimed "unchanged where the value already
stood" of a field that had just been written.

There is deliberately no `vkb card patch`
beside this: "replace the fields I wrote" already expresses every edit including a correction, whereas
an append-only verb cannot take a wrong entry back out.

### `quality`: an estimate the tool stores and never reads

Card `quality` is `{estimate, basis}` or `null`, and the word *estimate* is doing work. A
**reliability** rating is a person's judgment of a document or a folder, lives in `.vkb/labels.json`
and moves the ranking ([`labels.md`](./labels.md)); `quality` is the *reading agent's* opinion,
written onto the card while the card is written, and it moves nothing. The two are kept apart because
they come from different people, and the invariant behind the split is the first one this tool has:
**vkb authors neither**.

| Field | Type | What it holds |
|---|---|---|
| `estimate` | `number` | 0..1. Near 0.9 a final, dated, internally consistent document that says what it is; near 0.5 a working document whose claims are plausible but unsupported inside it; near 0.2 a draft, a fragment, or something contradicting itself. Of the **document as evidence** — never of the extraction's fidelity, which is layout risk, and never of the topic's importance. |
| `basis` | `string` | Markdown, stored losslessly: what the estimate rests on. A bare number is an assertion; the sentence beside it is what makes the estimate auditable by the next reader. |

- **Authored.** `vkb card fill` accepts it, and accepts `null` to *withdraw* an estimate — a
  first-class value here rather than a way of saying nothing, since omitting the field leaves the
  stored estimate alone as it does for every other field. The scaffold and `emptyCardDocument()`
  write `null`, so a card written before the field existed stays readable across the upgrade, and the
  schema validates it **only when present**. It is in `AUTHORED_FIELDS` and in the field contract of
  `cli/card/CardPacket.ts`, because a batch agent reads field shapes from the packet rather than from
  the guide; what a good estimate *says* is
  [`skill/card-guide.md`](../skill/card-guide.md).
- **Rendered as the last section**, after Key points — it is the reader's opinion *about* the
  document rather than a reading of it.
- **Unused, by construction.** It is not in `searchableTextOf`, so it is indexed nowhere: its `basis`
  is prose about the document's standing, and indexing it would let "draft", "unsigned" or
  "internally consistent" match a query as if the document had used those words — inside the chunk
  that carries the whole card's weight. It is not on a search hit, and no ranking, lint, worklist,
  pack, page or harness reads it.
- **Isolated.** Writing, revising or withdrawing an estimate changes no other byte the card stores
  (`cli/card/CardCommand.quality.spec.ts`).

It exists so that a later decision about what to do with it — a second multiplier, a default rating
under `opt-in`, a lint, a worklist section, or nothing — is taken against a corpus that already
carries estimates rather than against a guess. That decision is an entry in
[`backlog.md`](./backlog.md), and the field is named for what it is rather than for what it might one
day drive.

### `sourceVersion` and staleness

![Card states](./images/card-states.png)

`sourceVersion` is the manifest version this card was written against — a whole number from 1,
because that is what `py/sync.py` numbers a document's versions from — or `"adopted"` for a card
`vkb card move` re-pointed at a different document and nobody has re-read yet. Null is a card that
predates stamping at all — the legacy state every version rule treats as unknown-therefore-fine. The
Markdown format wrote this as an HTML comment and had to cope with a *malformed* third state
(`<!-- vkb:source-version v3 (checked) -->`), which was a whole lint rule; a union type cannot be
malformed, so the schema rejects anything else as `card-unreadable` and that rule has nowhere to fire
from.

In memory `"adopted"` is the sentinel `0` — `ADOPTED_SOURCE_VERSION` in `lib/knowledge/card/Card.ts`,
folded in only by the summary `collectCards` builds; `loadCard` hands back exactly what the file
holds. The sentinel is `0` because 0 is older than every manifest version, and that is what makes
every existing comparison fail closed: `vkb new` reports `card stale`, lint raises `card-adopted`,
and the checkpoint refuses until the card is actually revised. It is also why the schema holds a
stored number to a whole number from 1 rather than to any number: a file stamped `0` read to
`vkb new` as adopted while `vkb lint`, asking the stored field for the string, raised neither
`card-adopted` nor `card-stale`, so `vkb new --done` passed a card the worklist said still needed a
reader. A negative or a fraction is the same fail-open one step removed, and all three are
`card-unreadable` now, which blocks the checkpoint by itself. Nothing a person reads shows the
sentinel: the rendered card and `vkb doc` both say *adopted*.

The five states `cli/worklist/WorklistRecords.ts` names are `none`, `stub`, `adopted`, `stale` and
`current`; the human listing says `card stub` / `card stale` / `card ✔`, and `cardState` is what
names an adopted card as adopted rather than merely behind. `isCardStale` compares a stamped card
with the manifest version, and treats an unstamped one as *unknown* rather than stale — except when
the document itself changed in this pending batch, which is precisely the case that needs re-reading.
That last flag comes from the whole merged event chain rather than from the newest event: a rename on
top of an edit must not talk the card back into looking current. `vkb lint` grades the same fact by
scope — `card-stale` is an **error** inside the pending window, because the document changed in the
very window the checkpoint is about to declare reviewed, and a **warning** outside it, because the
card resolves and an old corpus must remain lintable.

A revised document owes a re-read and nothing more: `vkb card packet` prints what moved, the reader
revises `purpose`, `keyPoints`, `date` and `status` against it, and the final fill carries
`--restamp`. `card-stale` is the rule that asks. There was a second one, `missing-changelog`, which
asked for a changelog entry too; it went with the card changelog.

`--restamp` is the one way a card's version ever moves forward, and it is deliberately not a number
the caller supplies: it sets the version to whatever the manifest says the document is at *now*,
which is a claim the caller can only honestly make by having re-read the card against the current
extraction. So it **refuses**, exit 1 with nothing written, while any source of a format vkb extracts
— an image included, whose extraction is its stored reading — has no extraction to have been re-read:
`echo '{}' | vkb card fill <card> --restamp` used to stamp such a card current and drop it from the
worklist. A format vkb has no extractor for (a `.txt`, say) is still restamped, since it will never
have an extraction and refusing would leave its card unclearable. And a restamp that changes neither
`purpose` nor `keyPoints` is written with one line on stderr saying so — a warning rather than a
refusal, because a real re-read can find nothing to change, and that is also exactly what an empty
patch looks like. Without it a card adopted by `vkb card move`, or one left behind by a revised document,
could never be cleared and `vkb new --done` would refuse forever. For a card bundling several
documents the stamp is the **highest** of its sources — it describes all of them, so it is only
current once it accounts for the most recently revised one — and every source has to resolve, because
a card certified from the subset that happened to be in the manifest would claim to have been read
against documents the command never saw.

### Staleness grading

The trigger is unchanged and must stay so — a card is stale when `card.sourceVersion <
manifest.files[relpath].version`, a serial over the SHA-256 of the whole source file. What changed is
that the diff now **classifies** what that hash caught. `diffSummaryFor` in
`cli/worklist/WorklistRecords.ts` returned null both when no archived extraction existed *and* when
the comparison found no differing anchor, so a `.docx` re-saved with no edit at all — a ZIP whose
entry timestamps and `docProps/core.xml` moved — reached a reader as `card stale` in exactly the
words a rewritten document gets. `ExtractionDiff.textIdentical` states it, and null is now reserved
for "nothing to compare against". **Do not turn that field into a staleness test**: the version bump
is correct in both cases, and [`decisions.md`](./decisions.md) carries the corpus counterexample
where a `.docx` gained five substantive statements — 16 `w:ins` from a named author — with both
`.txt` files byte-identical, because python-docx's `paragraph.text` xpaths direct children only and
never sees a run nested in `w:ins`. **That extractor gap is closed**: v7 walks the paragraph, so
tracked insertions reach the text and the 67 `.docx` sidecars that denied having headers and footers
stopped denying it. What the counterexample keeps proving is the rule around it — a content digest
still cannot be the staleness trigger, because the extractor has further blind spots and always will.
Two of them are measured and open in [`backlog.md`](./backlog.md): a text box in a document's body,
and content controls (`w:sdt`).

`diffSummaryFor` itself is three lines over `lib/content/extraction/Diff.ts`: it diffs the extraction
against its archived predecessor and summarises the result, and it answers null when there is nothing
to compare against. What a reader sees is therefore either *extracted text identical to v2 — the
change is outside the text layer* or *3 slides changed*, which are two different jobs, and the card
is honestly stale in both. `vkb new` appends that line to every changed document it lists; see
[`agent-workflow.md`](./agent-workflow.md) for where in the loop it is read.

### Written once, read through search, verified by nothing

![The card loop](./images/card-loop.png)

A card is written by one agent, from the packet, and that is the whole of its life until its document
changes. **Nothing verifies it.** An adversarial pass used to try to refute every card, and recorded
its verdict on the card so it need not be repeated; it was withdrawn on 2026-09-11, because what it
protected was a reading nobody should be quoting in the first place. A card's prose can mislead an
agent — it is one reader's paraphrase, and a paraphrase that is fluent and wrong reads exactly like
one that is right — so the rule became structural instead: **an agent reads a card only through
`vkb search`**, where the card ranks its document and shows no text of its own, and every claim is
taken from `_extracted/` and, when it depends on layout, from the rendered page. Verifying prose that
nobody quotes costs ~22M output tokens per full pass on a 499-card corpus, at the ~45k per verify
agent the batch workflow measured, for a check on text whose only remaining job is to be searched.

Four things hold the rule in place, from the softest to the hardest.

- **The instructions.** [`skill/SKILL.md`](../skill/SKILL.md) and the corpus's `CLAUDE.md` tell an agent that a search hit
  names the document and the anchor, and that a card is never opened.
- **Search shows no card prose.** A hit whose best chunk is a card prints `(matched on its summary)`
  with no snippet, `--json` keeps `snippet` empty, and no hit carries a card path
  ([`search.md`](./search.md)). The card keeps its 2.5 weight, so a card that matched still places its
  document where the match deserves; an unfilled card contributes no chunk at all, because its only
  text is the title and at that weight it outranked the document's own text for its own name.
  **A key point's anchor is stripped on the way into the index when it names a unit the document
  actually has** — `slide`, `dia` and a bare page
  number would otherwise be tokens of the one chunk weighted 2.5, which is the argument that kept a
  card image's `kind` out of the index one format earlier — **and reaches a reader as
  `matchedKeyPointAnchors` on a card hit instead**, under `--json` only. A citation the document
  cannot support is left in the prose and left to `vkb lint`, which reports rather than deletes: that
  is what keeps "pagina's 2024" from losing its year and another deck's `slide 40` off this
  document's hit. Those anchors are the
  document's own unit names rather than card prose, which is why they are the one thing a card hit
  may say: an agent holding nothing but the hit learns where to open the document, and goes to
  `vkb context --anchor` to read it.
- **`vkb doc` shows facts, not the card.** The card itself is behind `--card`, which is for a person.
- **The file tools refuse.** `vkb init` and `vkb update` step 4e merge Claude Code permission deny
  rules for reads and edits of `<kb_dir>/<summaries_dir>/**`, `<kb_dir>/INDEX.md` and
  `<kb_dir>/index/**` into the working directory's `.claude/settings.json`
  (`lib/tooling/CardReadDenyRules.ts`) — merged into what is there, never overwriting, idempotent,
  and reported. The generated files are denied because they carry card prose too: `INDEX.md`
  each card's status and first `purpose` sentence, and the search index's `bm25.json` a snippet of
  every chunk, card chunks included — search withholds a card's snippet from a hit, the file on disk
  does not. The generated dashboard page had a rule as well until `vkb open` retired it
  ([`docs/decisions.md`](./decisions.md)). A
  knowledge base configured outside the working directory gets no rules at all and a notice saying
  why, because a rule anchored at the working directory cannot match it. Its limit is stated rather than hidden: a shell `grep -r`,
  a script or any subprocess still reads a card, which is also exactly what leaves the card writers
  working, since `vkb card packet` and `vkb card fill` open the card in their own process.

What went with the pass: `vkb card verify` (still recognised, and exits 1 saying cards are not
verified), the `verify` batch stage (`vkb batch prepare verify` exits 1 the same way), the `verified`
field, the digest it stood on, and three lint rules — `verification-unsound`, `verification-stale`
and `verification-extraction-replaced`. A card written by an earlier vkb still carries its record on
disk; `loadCard` drops it unread, and `vkb status` no longer counts it, because counting would report
progress on work nobody is asked to do. The five decisions about how that record should behave stand
in [`decisions.md`](./decisions.md) as the record of a withdrawn design, beside the entry that
withdrew it.

### Picture identity

Picture identity arrived with extractor **v12** and is extractor **v13**'s now, and it is
sidecar-only throughout: each unit carries `pictureRecords`, which in v12 was
the SHA-256 of every picture's **stored bytes** (the zip entry for `.pptx`/`.docx`) beside the
placement key. What it identifies is what the description store is now keyed on
([`pictures.md`](./pictures.md)), so a picture is read once however many documents place it. On the
card it existed for the narrower version of the same purpose — a re-read should describe only what
changed: a card goes stale on any new version and the `images` map was replaced wholesale, so
without a hash a deck with 15 described charts and one edited sentence sent the reader back to all 15
pages. A digest of the extracted text cannot serve either way —
a picture can change under byte-identical text, which is the v7 counterexample in reverse.

While the card held the readings, `vkb card packet` classified a stale card's stored entries against
the new sidecar and `vkb card fill` refused one naming a hash the sidecar no longer held. Both went
with the field: a packet carries no images section any more, and the store answers the same question
once per picture instead of once per card that places it.

**There is no `image-stale` lint rule and must not be**: any byte change moves the file's SHA-256, so
the manifest version moves and `card-stale` already orders the re-read. That was the answer while a
card stated the readings, and retiring `images` took away the field such a rule could have fired on
at all — whether a *description* still stands for its key is the picture store's own question and
[`pictures.md`](./pictures.md)'s subject. **PDFs and vector-drawn content carried no record until
extractor v13**, and until then that was a measured gap rather than an oversight: `py/extract.py`
reached PDFs through poppler's CLI only, `pdfimages -all` re-encodes non-JPEG streams, and hashing
poppler's *output* would move on a poppler upgrade — marking every PDF entry `gone` at once, the
exact failure a version-keyed staleness rule was once built, shipped and withdrawn for. v13 reads
the stored stream instead (PyMuPDF's `xref_stream_raw`) and records every format that places a
picture, drawn paths included. **What v13 also changes is what `sha256` is over**: it is the key for
*what the reader saw*, so a cropped or overlaid placement no longer hashes to its bytes, and
`bytesSha256` beside it is the storage. A card written before the retirement therefore carries
entries whose stored hash a v13 sidecar no longer states — measured at 468 of 1 369 Office keys on
the reference corpus.

### Where a picture's reading lives

That reconciliation was the last thing the card side owed the picture work, and it is settled by
subtraction rather than scheduled: **the card `images` map is retired**, and the description store of
[pictures.md](./pictures.md) is its sole home. A picture is now described once per *picture*, keyed
by the twelve-hex label `pictureLabelOf` in
[PictureStore.ts](../lib/content/extraction/PictureStore.ts) gives it, rather than once per card that
happens to place it — so the same diagram pasted into three decks is read once instead of three
times, and there are no stored card entries left to re-point at v13's new keys. `images` goes on
`RETIRED_CARD_FIELDS` in [CardSchema.ts](../lib/knowledge/card/CardSchema.ts) with no schema bump:
it was validated only when present, so a card written without it is one an older reader still reads
correctly, which is exactly the case the retired list exists to keep from becoming a version. v3 is
the counter-example, and the two together are the rule: `type`, `date.value` and `date.origin` were
each *required* by the v2 validator, so a card written without them is one an older reader refuses
field by field — and that, not the number of names on the list, is what moves
`CARD_SCHEMA_VERSION`.

What survives on the card side is the stripping and nothing else: `withoutImageReferences` takes a
legacy `[image: …]` citation out of a card written before the retirement, so the token never reaches
the index as vocabulary, which is the same reason the citation was stripped from a card's searchable
text while the field was still live.

Two things the picture work kept unchanged on purpose, and both are the card readers' footing: the
sidecar still records `render.directory`, now written as `_extracted/<relpath>/pages` relative to the
knowledge base, because [`skill/SKILL.md`](../skill/SKILL.md), `cli/card/CardPacket.ts` and
`skill/process-batch.workflow.js` open pages through it; and `extractionPath` in `vkb new --json`
still names `text.txt`, the mechanical half, with the joined text arriving beside it as
`fullTextPath`.

The join has two views, and which one a reader gets is the whole of what separates a writer from a
checker. `fullTextOf(relpath)` is what a *writer* reads — the extraction, the sidecar's own text and
the picture descriptions, joined. `fullTextOf(relpath, { withoutDescriptions: true })`, which is
`vkb context --extracted-only` on the command line, is what the **picture verifier** reads: the same
text with no picture block in it, so a description is checked against the crop and never against
another agent's prose about it, while a reviewer's comment or a chart's plotted values stay ground
truth exactly as the text is. A picture is the only thing a second pass checks at all now — the card
verifier went with the card `verified` record, and the two digests it stood on
(`extractionDigestOf` over `text.txt`, and `fullTextDigestOf` over the join with every `[[vkb:` fence
line excluded) went with it, having no remaining reader once no card records what it was written
from.

### What a deleted or ignored document leaves behind

`cardsWhoseDocumentsHaveAllLeft` is the set `vkb sync` removes. A card is a reading OF a document:
once the document is deleted the reading can never be checked against anything again — `vkb diff`
has nothing to compare, `card fill --restamp` cannot stamp it — while
it goes on being indexed and returned by `vkb search` exactly like a live one. Measured on a real
corpus: the card for a document deleted three weeks earlier came back at RANK 1 for its own subject,
above the live document that superseded it, citing a file nobody can open. **Every** source has to be
deleted, never merely one: a card is 1:1 with a document by construction, but the test is written
against what is on disk rather than against that guarantee, because the one shape this must never
destroy is a card whose other document is still live. A card naming no source at all answers `false`
— nothing connects it to a deletion, so nothing here may act on it.

The card was only half the problem, and the smaller half. `py/sync.py` marks a record deleted and
deliberately leaves `_extracted/` alone, and `buildIndex` walked that directory rather than the
manifest — so the **full text** of a document nobody can open went on being indexed and returned by
`vkb search` indefinitely. `cardsWhoseDocumentsHaveAllLeft` and `removeExtractionArtifactsOf` in
`lib/knowledge/card/Card.ts` are the pair that closes it: the document's whole extraction folder
goes too — the text, the sidecar, the archived predecessor and the rendered pages, one directory.
A sweep led by cards reaches a folder only through a card, so a third function covers the rest:
`deletedDocumentsNoCardNames` names every deleted document no remaining card names — one never carded,
a leftover from syncs before the sweep existed, or the old path of a move + edit whose card
`vkb card move` carried away — and its folder goes the same way. Two orphans measured on the reference
corpus on 2026-08-29 were exactly those shapes, each still one chunk in `bm25.json`. And `buildIndex`
now skips every document the manifest records as deleted, text and card alike, whatever is left on
disk, so a folder that outlives its document is never searchable in the meantime.

**A deletion in the review window waits.** A document moved *and* edited in one interval is a
DELETED plus an unrelated NEW, and the remedy is `vkb card move "<old>" "<new>"` — which needs the
old card, and whose own instructions send the person to the old extraction to compare against.
Removing both a few lines above the hint that recommends the command answered it with "no card names
it" and lost the prose for good in a corpus with no version control. So every deletion whose event is
in the review window keeps its folder, and its card when the card holds prose, until `vkb new --done`
closes the round; the first sync after that removes what is left. Holding only the deletions
`detectPossibleMoves` paired with a new document came first and was not enough — the pairing is by
filename, so a move that also renamed the file was never held, and a deletion synced a run before its
new counterpart was already gone when the hint named it. An unfilled scaffold is never held: there is
nothing in it to adopt, and `card-is-stub` would refuse the one checkpoint that releases it. Nor is a
folder a live document also opens — on a filesystem that folds case or composition, `Budget memo.docx`
and `budget memo.docx` are one folder, which `vkb sync` gives to the live document before extracting
it (`documentsSharingAnExtractionFolderWith`). And a held card that another document later lands on
— the file moved back, renamed onto the held path — is stamped `"adopted"` by
`retireCardWrittenForAnEarlierDocument`, because at the arriving record's version it would otherwise
read as current. Held is not searchable, because of the manifest skip
above; a held folder's pictures are not listed for describing either
(`lib/pipeline/PictureIndex.ts` skips it the same way), and `vkb context`'s corpus sweep leaves it
out, while `vkb context --anchor` still reaches the old extraction by name for the comparison.
Deleted rather than archived, unlike the `previous.v<N>.txt` an ordinary version bump leaves — an
archive exists so `vkb diff` can compare a reading against the text it was written from, and a
deleted document has no next version to compare with.

An **ignored** document is the same set of files removed by a different sweep, for a different
reason: `applySourceLabels` in `lib/corpus/label/LabelEnforcement.ts` removes exactly this set when a
label puts a document out of scope. The two remove the **same folder**, named by
`lib/platform/ExtractionLayout.ts`, so the sentence "it is one set" is true by construction — they
held a list of filename patterns each until a shared predicate made them agree, and the
per-document folder removed the question. The alternative that was rejected on the way, one sweep
importing the other's private predicate, put a downward edge in the tree that fails no guard at
all. One asymmetry is deliberate and open: `applySourceLabels` also prunes the
directories its deletions empty in `_extracted/` as well as in `summaries/`, while the deletion path
prunes only `summaries/`.

A card for a document that is still in the corpus is retired through its `status` field and never by
deleting the file — a retired card can then say why ("archived — superseded by the Q3 deck"). When
the document itself is deleted, `vkb sync` removes the card — once the round is closed, when the
deletion may be half of a move + edit — because a reading of a document nobody can open again cannot
be corrected.

## Rules and invariants

- **Cards are search signals, read by no agent and verified by nothing.** An agent reaches a card
  only through `vkb search`, which shows no card prose; every claim is taken from `_extracted/` and,
  for a layout-dependent claim, from the rendered page.
- **A card is written by `vkb card new` and `vkb card fill`, never by hand.** A patch that would make
  the card invalid is refused with the offending field path before a byte is written.
- **`sources`, `sourceVersion` and `confidential.markers` are derived**; `card fill` ignores
  them and says so, and ignores a retired field the same way. The document's kind is not a field at
  all since v3 — `documentTypeOf` computes it from the path wherever it is shown.
- **`keyPoints` names every important topic with its anchor, in the words a deliverable would search
  for**, in the corpus `content_language`.
- Card `date` is **authored, never derived**, and since v3 it is one field, `date.text`, that nothing
  parses. Do not add a rule that parses a value out of that prose, and do not reinstate the grammar.
- **The card title is prefilled from the filename stem**, not from the document's core properties: a
  core property is inherited from a template exactly as `created` is.
- A field that holds what a person wrote is stored **losslessly** and flattened only on projection.
- **A card must stay readable across a vkb upgrade**, for a removed field as for an added one: a field
  added to `CardDocument` is validated **only when present**, `loadCard` merges the file over
  `emptyCardDocument()`, and a field taken out goes on the explicit `RETIRED_CARD_FIELDS` — or on
  `RETIRED_CARD_SUBFIELDS` when it is a key inside one of the card's small objects — dropped
  unjudged by `loadCard` and never written by `saveCard`. Requiring `language` outright made every
  card in a live corpus unreadable the moment vkb was upgraded.
- The staleness trigger is unchanged and must stay so — a card is stale when `card.sourceVersion <
  manifest.files[relpath].version`. **Do not turn `ExtractionDiff.textIdentical` into a staleness
  test.**
- **There is no `image-stale` lint rule and must not be.**
- **`quality` is stored and not used.** It is indexed nowhere, is on no search hit, and is read by
  no ranking, lint, worklist, pack or page. **Reliability is a person's; quality is an agent's;
  vkb computes neither.**
- **A deleted document leaves nothing behind**: `vkb sync` removes its card *and* its whole
  extraction folder — text, sidecar, archived predecessor, picture crops and descriptions, and
  rendered pages — and the folder of a deleted document no card names. Only a card whose *every*
  source is deleted qualifies, and a deletion still in the review window waits for
  `vkb new --done`; `buildIndex` skips every deleted document meanwhile.
- **Every artifact keyed on a document's path follows that path when sync reports a rename** — the
  extraction folder (rendered pages and all), the card and the document's label. Adding a fourth
  such artifact means adding it to sync's step 3b.
- A card is retired through its **Status** field, never by deleting the file.

## Rejected alternatives

The measurements are in [`decisions.md`](./decisions.md); each entry there is a design that was
proposed and rejected, or built and then withdrawn.

- **Card verification — withdrawn 2026-09-11.** Cards are search signals: ~22M tokens per full pass
  on a 499-card corpus bought a check on prose no agent should be quoting. The five 2026-08-27
  entries on how the recorded verification should behave stand in the log as the record of that
  design.
- **Agents reading a card directly — rejected 2026-09-11.** Card prose can mislead an agent; a card
  reaches one only through `vkb search`.
- **`--include-prose` on the Copilot packs — removed 2026-09-11.** An external assistant is an agent
  too.
- **Writing cards in the language opposite to their document — rejected 2026-09-11**, by the owner,
  in favour of asking in both languages on the query side.
- **Dropping `keyPoints` now that the extraction is searchable — rejected 2026-09-11**: a median 66%
  of a filled card's distinct terms are absent from its extraction.
- **`changelog`, `people` and `decisions` — retired 2026-09-11**: 0 of 98 filled cards carried a
  changelog, and nothing read any of the three.
- **Reading a document's pages only where layout risk is ranked — rejected 2026-09-11**: `none` is
  not a clearance, since vector-drawn content is flagged at no priority.
- **Staleness keyed on the extracted-text digest instead of the file hash — rejected, 2026-08-28,
  with a counterexample.**
- **A canonical OOXML content hash as the staleness trigger — rejected, 2026-08-28.**
- **Revision-stage duplicates are excluded by labelling, not detected by machinery.**
- **Using the quality estimate — as a second ranking multiplier, as a default rating under `opt-in`,
  or as a lint — deferred 2026-09-09** until estimates exist on a real corpus. Deferred, not
  rejected, so it is the one entry in this list with nothing in the decisions log — it was taken out
  of that log for exactly that reason. The reasoning and the gate are in
  [`backlog.md`](./backlog.md), and nowhere else.
- **A tool-derived rating — from layout risk, from extraction confidence, or from this estimate —
  rejected 2026-09-09.** It is the first design invariant.

## Related

- [`agent-workflow.md`](./agent-workflow.md) — who writes a card, and the batch fan-out that scales
  the writing.
- [`extraction.md`](./extraction.md) — the `.txt`, the sidecar and the anchors a card cites, which is
  where every claim is taken from.
- [`search.md`](./search.md) — how a card's prose reaches the index, and at what weight.
- [`pictures.md`](./pictures.md) — where a picture's reading lives now that the card does not hold
  it, and how it reaches a card's reader through the joined text instead.
- [`sync.md`](./sync.md) — the manifest version a card is stamped against, and how a rename moves the
  card with the document.
- [`skill/card-guide.md`](../skill/card-guide.md) — what a well-written card *says* in each field.
- [`reference.md`](./reference.md) — the full command reference, including every flag of `vkb card`,
  `vkb new` and `vkb lint`.
- [`CLAUDE.md`](../CLAUDE.md) — the design invariants and the module Map, normative where this page
  is explanatory.
- [`decisions.md`](./decisions.md) and [`backlog.md`](./backlog.md) — what was rejected, and what is
  agreed and not yet done.
- The code: `lib/knowledge/card/CardSchema.ts`, `lib/knowledge/card/CardIo.ts`,
  `lib/knowledge/card/Card.ts`, `lib/knowledge/card/CardRender.ts`, `lib/knowledge/card/CardFiles.ts`,
  `cli/card/CardCommand.ts`, `cli/card/CardPacket.ts`, `cli/worklist/WorklistRecords.ts` and
  `lib/knowledge/lint/Lint.ts`.
