# Labelling sources

A mirror brings across everything the source folder holds, and not all of it is corpus material.
The Labels tab of `vkb open` is the scope decision — which documents the pipeline may look at —
together with the sweep that makes an exclusion true of what is already on disk.

It is also where the second thing a person says about a document is said: **how much they trust it**.
Scope answers *whether* a document counts and reliability answers *how much*, and the two are
independent axes over one file, one screen, one fingerprint and one rename migration — the
*Reliability* section below, and [`search.md`](./search.md) for what a rating does to a ranking.

## How it works

### The Labels tab

A mirrored folder rarely holds source material and nothing else. Beside the documents worth
summarising it carries drafts, personal folders, exports, and write-ups synthesized *from* the corpus
— and a synthesis that gets extracted, carded and indexed hands one summariser's earlier reading back
to the next one as if it were evidence. The Labels tab of `vkb open` is where a person marks
documents and whole folders **DATA** or **IGNORED**. It is served by the one local server, on
127.0.0.1 behind a session cookie, whose posture is [`ui.md`](./ui.md)'s subject; its three routes
are the label feature's own — `lib/corpus/label/server/LabelRoutes.ts`, mounted under
`/api/labels/` — and the tab itself is `lib/ui/web/LabelsTab.tsx`, with the tree in
`lib/ui/web/LabelTree.ts`, the staging and the commit in `lib/ui/web/UseStagedLabels.ts` and the
windowed rows in `lib/ui/web/LabelTreeViewport.tsx`.

The tree lists each folder's subfolders before its files, each group in the order a person expects —
numbers compared as numbers, so `document-24` comes before `document-120`, and letters by an English
collation named in the code rather than taken from the machine, so every reader of one corpus sees one
order. The state route decides it (`compareNamesForDisplay`) and the page keeps it for the rows, the
arrow keys and the jump tiles alike. It is the one ordering in the feature that is not by code point,
because it is display: every ordering that is *stored* — the labels file, the list handed to
`py/sync.py` — stays code point (`lib/corpus/util/LabelKeyUtil.ts`), since a collation there would
reorder a git-tracked file depending on who ran the command.

`vkb init` offers a labelling session once, between copying the source and extracting anything: it
runs `vkb open` there, and a Ctrl-C after the commit ends the session and continues into the first
sync. A folder excluded then is never extracted, pre-rendered, carded or embedded in the first place
— see the install flow in the [command reference](./reference.md). It is an offer, not a step: the default
is no, and labelling a corpus later is the same tab doing the same thing, only with the sweep
deleting what has meanwhile been built.

All of it is optional and backward compatible. A working directory with no labels file is a blacklist
with no entries: every document is allowed and every command behaves exactly as it did before the
feature existed. Nothing has to be labelled, ever.

### The file

**The file** is `.vkb/labels.json` — beside the config rather than inside `kb_dir`, because labels
are a statement *about* the corpus rather than something derived from it, so they survive the
knowledge base being wiped and rebuilt. Ignoring a whole folder but keeping one finished report in it
looks like this:

```json
{
  "mode": "blacklist",
  "labels": {
    "Drafts": "ignored",
    "Drafts/Annual report 2025 (final).docx": "data"
  },
  "reliabilityMode": "opt-out",
  "reliability": {
    "Vendor decks": 0.4,
    "Vendor decks/Contract 2025 (signed).pdf": 1
  }
}
```

Keys are corpus-relative POSIX paths under `docs_dir`, each naming a file or a folder. The file is
written atomically (temp file plus rename in the same directory), with sorted keys and 2-space
indentation, and **all four keys are written every time** — a `reliabilityMode` of `opt-out` over an
empty `reliability` included, because a writer that left the defaults out would make the file's
silence mean two things at once, "never rated anything" and "written by a vkb that had no ratings".

**Nothing is ever dropped on save.** An entry a labelled ancestor already implies is kept, and so is
one that merely agrees with the mode default, in both maps. Dropping the redundant ones shrinks a
git-tracked file and is tempting, and it loses a decision: mark `Legal/nda.docx` ignored, then mark
`Legal` ignored, and the exact entry looks redundant — until `Legal` goes back to `data` and the
document somebody personally excluded comes back with it, silently, with no way to see it happen and
no way to get it back. An entry is redundant only under the assumption that its ancestor never
changes. What normalisation still collapses is two keys naming the *same* path (`Drafts`, `/Drafts/`,
the decomposed spelling of an accented folder), which is one decision written twice rather than two
decisions — and the survivor is by construction the one resolution was already using, since
`canonicalEntriesOf` writes out the index resolution itself consults. (This page said the opposite
until 2026-09-11, describing an optimisation the code has never performed.)

### How a label is resolved

**Resolution** is: the exact entry for the path, else the label of the deepest labelled ancestor
folder, else the mode's default. In the example every document under `Drafts/` resolves through the
folder entry and is ignored, while the one report resolves through its own entry and stays in the
corpus. That is what makes "ignore this folder except these four files" two gestures rather than an
enumeration of every sibling.

![How a label is resolved and what ignoring removes](./images/label-resolution.png)

`lib/corpus/SourceLabels.ts` answers that question for the whole tool, and `resolveLabelFromIndex`
is the one implementation of it: the exact entry for the normalised path, else the deepest labelled
*proper* ancestor folder, else the mode default — `ignored` under `whitelist`, `data` under
`blacklist`. There are two values (`data`, `ignored`) and two modes (`blacklist`, `whitelist`), and
that is the whole vocabulary. One resolver returns the route alongside the label rather than a fast
path beside a detailed one, because two resolvers over the same normalisation is exactly the drift
that puts a document the reader withdrew back into the corpus. The route is `exact`, `inherited` or
`default`, with `viaPath` set for `inherited` alone, and it exists because reading an image is the
first decision where the route matters as much as the answer: a folder marked `data` says the
documents under it are corpus evidence, which is not the same judgement as "this particular picture
is worth a model read".

Absence means allow everything. A corpus with no `.vkb/labels.json` degrades to
`DEFAULT_SOURCE_LABELS` — a blacklist with no entries — and so does one whose file was hand-edited
into nonsense: nothing in that module throws, because an unreadable labels file stopping `vkb search`
turns a typo into an outage. How a key is spelled and how two are ordered is
`lib/corpus/util/LabelKeyUtil.ts`, at the layer's own `util/` rather than the feature's, because both
halves of the split need it; `normalizedLabelIndex` is the one place a labels record becomes an index,
exported so that it stays the one place, and memoised per label record in a `WeakMap` because
resolution is asked per *document* — a corpus with 5,000 labels and 5,000 documents normalised
25,000,000 keys per pipeline pass before it was. `sourceLabelsFingerprint` hashes all four fields — both modes
and both maps' normalised entries, sorted by code point — into 16 hex characters and writes them into the index, so an
index built under different labels announces itself rather than going on answering from documents
somebody has just put out of bounds.

`migrateLabelsForRenames` is how a label follows its document. Only an **exact** entry moves — a
document that inherited its label from a folder keeps inheriting it, and writing an exact entry for
every renamed file underneath would turn one decision into hundreds — and a new path that already
carries an exact label of its own is reported and left, because two decisions have collided and only
a person knows which stands. Two gaps are recorded rather than closed. A renamed *folder* is reported
by sync as a rename per contained document, so each exact entry follows its own document while the
folder's own entry orphans. And in `whitelist` mode a document whose only `data` label is exact, with
no `data` ancestor, is excluded before a rename exists to follow: the ignored-path list handed to
`py/sync.py` resolves the *working copy*, which already holds the new name, so the change arrives as
a deletion of the old path. What makes that survivable is that an exact `data` label almost always
sits under a `data` folder — every one of the real corpus's six did, checked 2026-08-27.

### The mode

**The mode** decides what an *unlabelled* document means — one with no label of its own and none on
any folder above it — and not only today's, but every document the source adds later:

- `blacklist` (the default, and the only mode an existing corpus can be in) — unlabelled is DATA.
  New documents arrive in scope, and you exclude by naming; one that lands under a folder labelled
  `ignored` is ignored with the rest of that folder.
- `whitelist` — unlabelled is IGNORED. New documents stay out of scope until somebody labels them —
  unless they land under a folder labelled `data`, whose label they inherit like everything already
  in it. It is the setting for a corpus that is a named subset of a much larger folder.

### Reliability — the second axis over the same keys

A corpus is a mirror of somebody's folder, and the documents in it are not equally trustworthy: a
signed contract, a board decision and a vendor's sales deck extract, card and index identically, and
BM25 ranks them by how well their words match the query and by nothing else. `reliabilityMode` and
`reliability` are where a person says otherwise, and they are in this file rather than in a file of
their own because they are the same kind of statement — one *about* the corpus, keyed on the same
paths, asked by everything downstream, and owed the same survival when the knowledge base is wiped.

`reliability` maps the same keys as `labels` — a file or a folder, spelled by
`lib/corpus/util/LabelKeyUtil.ts` — to a finite number in `[0, 1]`. The screen writes multiples of
0.1 (five stars in half steps); the file accepts any number in range, because a hand edit is allowed
to be finer than a star. `reliabilityMode` decides what an **unrated** document means, and it is the
scope mode's shape one axis over:

- `opt-out` (the default, and the only mode a corpus that never touched reliability can be in) — an
  unrated document is fully reliable, 1. A corpus in this mode rates what it distrusts.
- `opt-in` — an unrated document is 0, the bottom of every ranking. It is the whitelist of this axis,
  for a corpus that rates what it trusts and leaves the rest to be found last.

**Resolution is the label rule over the other map**: the exact rating for the path, else the rating of
the deepest rated *proper* ancestor folder, else the mode default. It is literally the same code —
`lib/corpus/SourceLabels.ts` walks one generic index, and `normalizedLabelIndex` and
`normalizedReliabilityIndex` are two wrappers over it — so a rating cannot be inherited by a rule a
label is not, which is what makes the screen teachable in one paragraph. One subtlety is load-bearing:
presence is tested as "not undefined" rather than for truthiness, because **a rating of 0 is a
decision somebody made**, and a falsy test would walk straight past it to the next ancestor up and
promote the least trusted folder in the corpus to whatever its parent says. `resolveReliability`
returns the route (`exact`, `inherited`, `default`) beside the number, as a label's resolver does,
because for a person deciding whether to rate a document the route is the useful half.

**Both keys are optional on read, and absent means `opt-out` with no ratings** — which resolves every
document to 1, so a corpus written before this file grew a second axis ranks and prints exactly as it
did. The reader has the tolerance the label half has: an unknown mode reads as `opt-out` with a
warning, a value that is not a finite number from 0 to 1 is dropped with a warning **naming the
path**, and nothing throws. The range is checked rather than clamped, because a 7 in that field is
somebody meaning something this file cannot express — five stars out of seven, a percentage — and
reading it as "as reliable as it gets" would answer a question nobody asked.

**A rating is shown to a person as `★★★½☆ (0.7)`** (`describeReliability`): five glyphs always, the
rating rounded to the nearest half step, then the number **as the file holds it** in parentheses. The
glyphs are the summary and the parenthesis is the truth, which is what lets a hand-edited 0.42 be
displayed honestly. The page cannot import the module, so `lib/ui/web/ReliabilityStars.ts` spells
the rule a second time, and `lib/ui/ReliabilityStars.spec.ts` runs that copy against
`describeReliability` so the two cannot drift.

**Scope and reliability never decide for each other.** An ignored document may carry a rating: it is
inert while the document is ignored and applies again the day it is readmitted, and the sweep in
`lib/corpus/label/LabelEnforcement.ts` reads no rating and deletes nothing over one. A rating moves a
ranking and removes nothing; excluding a document is what IGNORED is for, and the floor under the
multiplier is what keeps the two from blurring — see [`search.md`](./search.md).

**The tab is one screen with two modes, never both at once.** A two-button control in the tab's
toolbar — *Data* / *Reliability* — switches which axis the rows expose, and the choice is remembered per
browser the way the theme choice is and never sent to the server. Data mode is the screen as it
always was: the tri-state control, `d` / `i` / `u`, the blacklist/whitelist pair, the count tiles and
the image worklist. Reliability mode shows **the same rows in the same order** — row positions must
not move between modes — with five stars where the tri-state control sits, each star split into a
left half (a half step) and a right half (a whole one), a clear affordance that drops the exact entry
so the row inherits again, and an IGNORED row dimmed with no control exactly as in Data mode. In its
keys, `0`–`5` set that many stars, `+` (and `=`, the unshifted key it lives on) and `-` step by half
a star from the row's effective value, and `Backspace` clears the exact entry; `0` is an explicit
rating of zero rather than a clear, because "I have looked at this and it is worth nothing" is a
decision. **`d` / `i` / `u` are inert in Reliability mode and the star keys are inert in Data mode**,
and that is the whole point of having two modes: both edits are silent, so a key meant for one axis
must never edit the other. The arrows, Home, End and Space are shared, being about the tree rather
than about either axis. The mode tab pair for this axis is *opt-out / opt-in* in the place the
blacklist/whitelist pair occupies, and the two count tiles are *rated* and *unrated* over the DATA
documents on disk — under `opt-in` the unrated tile jumps to the next unrated document in tree order
and an **Unrated** toggle reduces the tree to those rows, the image worklist's shape, because there
"unrated" is a state somebody has to drain.

Everything else about the screen is shared. The pending bar counts label changes and rating changes
as two items (`2 labels changed, 3 ratings changed`) whichever mode is showing, so switching modes
never hides a pending change; `POST /api/labels/preview` and `POST /api/labels/commit` take
`{mode, labels, reliabilityMode, reliability}` with all four **required** and reject a bad one with a 400 naming the field; the
preview fingerprint hashes all four, so a commit whose ratings were never previewed is refused
exactly as one whose labels were not; and nothing is written until Commit.

**The corpus fingerprint hashes all four fields.** Which documents an index holds is a function of
the labels, how they rank is a function of the ratings, and a reader asking "was this index built
under the file in force" wants one answer covering both — the BM25 index and the dense store record
and compare this single string. Three consequences follow and all three are accepted: every corpus's
index announced itself stale once on the upgrade (the index format bump to v20 forced that rebuild
anyway); a rating-only edit rebuilds the index, which is the cheap direction of an asymmetry whose
expensive direction is serving content somebody has disowned; and a rating-only edit **re-embeds
nothing**, because the dense store's rows are keyed on a digest of the text and a rating is not in it
— the run reuses every row and rewrites the manifest. A hand-edited `labels.json` is noticed by the
fingerprint comparison `vkb search` already makes before answering, and the index is rebuilt in
place; that is the flagged exception to the frozen working directory, one file wider than it was.

**A rating follows a rename the way a label does.** `migrateLabelsForRenames` walks both maps by one
rule: only an **exact** entry moves, an inherited one keeps inheriting, and a new path that already
carries an exact entry of its own is reported and left. `LabelMigration` is a discriminated union on
`record` — `label` or `reliability` — so a rename that moves entries in both reports two migrations
and a reader printing `rating …` for a label is a compile error rather than a line saying
`undefined`. The stake is smaller than the label's and it is not nothing: an orphaned rating falls
through to the mode default, which under `opt-out` silently promotes a document somebody distrusted
to fully reliable, and under `opt-in` drops a document somebody vouched for to the bottom of every
ranking. The two gaps recorded above — a renamed folder's own entry, and a `whitelist` exclusion that
happens before a rename exists to follow — are the label half's gaps and apply to the rating half
unchanged.

### IGNORED is total

**IGNORED is deliberately total.** The document exists in `docs_dir` and in `.vkb/labels.json`, and
nowhere else: no manifest record, no extraction, no summary card, no search-index entry, no
changelog event — and `vkb sync` never mentions it again. A document labelled
*after* it was already processed does not keep what it earned earlier: the card written for it and
its extraction folder (the archived predecessor and the rendered pages included) is deleted, and the
search index is
rebuilt without them. Un-ignoring is symmetric rather than an undo — the next sync meets the document
for the first time, so it is extracted, scaffolded, given a changelog event and listed by `vkb new`
as new work. That "next sync" is one the user runs: **committing labels never triggers a sync.** A
commit saves the labels, sweeps what they withdrew, and rebuilds the derived artifacts — the search
index, the glossary's query expansions, the dense store and INDEX.md: the same sequence as
`vkb index`, shared through `lib/pipeline/Rebuild.ts` so the two cannot drift, and handed the model
`vkb open` already holds. That is enough for correctness, because everything that reads live
(search, changelog, `vkb new`, `vkb status`, the page) filters through the labels itself; the
manifest records an ignored document leaves behind are inert until the next sync purges them. It also means
labelling needs no access to the source at all — the screen and its commit read only the working
copy — and the commit reports which restored documents now wait on a `vkb sync`.

While a commit runs, the tab shows the step it is on — saving the labels, sweeping, each rebuild
step, and a running count while the dense index embeds new passages. The commit is admitted by
`vkb open`'s corpus-wide operation registry under the name `label-commit` and reports each step into
it, and the page polls `GET /api/operation` for them rather than having the commit stream them, so
the commit stays one request and one answer: every refusal it makes is a status line, and a status
line cannot follow a progress event that was already sent. The same registry is why a commit is
refused with a 409 while a sync or an index rebuild is running, and a sync while a commit is — a lock
the label feature kept to itself would only ever have refused a second commit.

### What the sweep removes

`lib/corpus/label/LabelEnforcement.ts` is the other half of the labels' promise, and the reason it is
a separate module from the scope question is that this one opens a card and that one does not.
`applySourceLabels` brings the knowledge base in line with the labels, because search reads files
rather than labels: a card and an extraction written before the label existed would keep answering
questions from a document the user just took out of scope.

Two things go. The **summary card** of every card whose sources are all ignored — decided by
`cardRestsOnlyOnIgnoredDocuments`, which the card lint applies to the same cards and which is called
here rather than restated, so a card the sweep removes and a card the pipeline skips can never be two
different cards. And the ignored document's **extraction folder**, `_extracted/<document>/`, holding
its text, its sidecar, the archived predecessor and the rendered `pages/` — a directory rather than
the files inside it, because "ignored" and "deleted" have to leave behind exactly the same nothing
and because a summary listing forty `page-N.png` lines would report an implementation detail where
the user is owed one fact.

What it declines to touch is as fixed. A card mixing ignored with allowed sources is reported and
left. A card naming no source is nothing a label can speak about. A card this tool cannot read is
never a card it may delete. Every deletion is containment-checked with `resolveInsideRoot` against
the directory it belongs to, and a symlink planted where a rendering should be is skipped rather than
followed, because that delete is recursive and following one would take the contents of whatever it
points at with it.

`pruneDirectoriesEmptiedBySweep` then removes the directories this sweep emptied, and only those:
scoped to the parents of the files actually deleted, deepest first, walking upward and stopping below
the root. A walk of the whole tree for anything empty would also remove the folder somebody created
ahead of writing into it, and since the sweep runs on every `vkb sync` that would turn a labelling
detail into `vkb sync` quietly deleting empty folders in every corpus. The root itself always
survives — every other stage treats a missing `summaries/` or `_extracted/` as a corpus that was
never processed.

It runs in two places. `cli/sync/SyncCommand.ts` calls it on every sync, after
`migrateLabelsForRenames` has followed that sync's renames — enforcing pre-rename labels is precisely
the deletion the migration exists to prevent. And a label commit calls it through
`lib/corpus/label/server/LabelRoutes.ts`, which takes its rebuild step as a callback rather than
importing the stage: that callback is `labelCommitRebuild` in `cli/open/OpenOperations.ts`. The
same function with `dryRun` computes the identical summary and writes nothing, which is what the page
shows before you commit — anything the preview cannot predict is a bug in the preview.

### A card citing both allowed and ignored sources

One case is never resolved automatically: **a card citing both allowed and ignored sources is kept**.
A bundled card is a human's editorial decision about which documents belong in one summary, and
deleting it over a label on one of its sources would destroy the allowed document's only summary,
while rewriting it would mean deciding what the remaining half now says. `vkb sync` and the commit
both report such a card and leave the split to a person.

### Images

**Images are singled out, because for them "allowed" is not the end of the question.** Every other
document is extracted by measurement; a picture has no text layer, so what stands in for its
extraction is a vision reading *authored* from outside the tool — and only a `data` entry written
against the image's own path counts as permission to produce one (see `vkb extract fill` in the
[command reference](./reference.md)). An image inheriting `data` from its folder is therefore in a state nothing
downstream can resolve, and it looks exactly like a settled document unless the screen says
otherwise. So it does, in four places: a distinct `◈` row icon, amber on the undecided ones; a per-row badge naming which of the
four states it is in (`needs a read decision`, `not read yet`, `reading is stale`, `read`); a fourth
count tile that clicks through to the next undecided image in tree order, wrapping, so a scattered
handful can be settled without knowing which folders they are in; and an **Images to decide** toggle
in the tree head that reduces the tree to exactly those images and drains as you press `d` or `i`.
The tile and the toggle appear only on a corpus that actually contains images.

### Nothing is written until you press Commit

**Nothing is written until you press Commit.** Every toggle changes browser-local state only; the
page previews the consequences of the *staged* result — which cards and extractions would go, which
ignored documents would come back — and the enforcement pass runs exactly once, at commit, against
the final state. So marking `Drafts/` ignored and then keeping four files inside it never deletes
those four files' cards on the way past. `vkb status` prints a source-labels line (the mode, what
unlabelled documents mean, and how many documents on disk are ignored) as soon as a labels file
exists, and says nothing at all when there is none. Beside it, and gated on the ratings rather than
on the file, comes a reliability line: the mode, what an unrated document counts as, how many
documents are rated, and — under `opt-in` only, where it is a queue rather than a fact — how many are
not.

### A commit never writes over labels saved since the tab read them

A commit writes all four keys of `.vkb/labels.json`, so a tab that commits must be committing on top of
the file it read. Before 2026-09-15 nothing checked that, and a review of `vkb open` found what it cost:
two tabs open on one corpus, the second commits *Folder 1 ignored* and its cards are deleted, then the
first commits *Folder 0 ignored* — and the file ended as the first tab's staged state alone, Folder 1
readmitted with no cards on disk, under a confirmation that had named only Folder 0. A sync that follows
a rename was the same failure one step removed: it moves the renamed document's exact label and saves
the file, and a tab loaded before it wrote the label back to a path that no longer exists.

So the labels on disk carry a **version**. `GET /api/labels/state` names it (`labelsVersion`), the
preview and the commit send it back — a request naming none is refused with a 428 — and both refuse
with a 412 carrying `labelsChangedOnDisk` when the file no longer reads as that version. The commit asks
inside the section the operation registry grants it, immediately before the save, so no other commit,
sync or operation `vkb open` runs can land between the check and the write. The version is a digest of
the record `loadSourceLabels` makes of the file, taken from the same read the tree is resolved from, so
it always names the file the page was actually shown; a byte digest would need a second read that could
pair one file's version with another's labels, and the bytes add only layout and entries the reader
drops, which decide nothing. A file that does not exist has the version of the defaults it reads as.

The page never strands the person on that refusal. It reads the labels again, re-applies every staged
edit that still changes something to what is on disk now — everything the person did not touch comes
from the new file — asks for a fresh preview, and says plainly that the labels changed on disk since the
tab loaded them, another tab or a sync, so the confirmation it then shows names every change against
the file the commit will replace. A rebase by path cannot follow a rename: a label or a rating set on a
document a sync has since renamed stays on the old path, and one cleared there is dropped, there being
nothing left to clear. The tab counts both — clears included — rather than guessing, and never says
nothing is left to commit while one of them was dropped. The
same rebase is what the tab does when a sync finishes while something is staged: it reads the tree
again at once instead of leaving an outdated one on screen until the staging was committed or
discarded.

Two windows stay open, and they are stated rather than hidden. A `vkb sync` run in a terminal is another
process, holding no lock `vkb open` can see, and one whose rename migration saves the labels between the
commit's last check and its rename — one file read wide — is written over. The sync leaves the mirror
image of it: the migration reads the labels file itself immediately before it saves, so it writes over a
commit only when that commit's save lands between its read and its rename. Until 2026-09-15 the
migration saved the copy the sync had loaded at the top of its run, minutes earlier, so a commit made
while the sync mirrored and classified was undone — a folder readmitted with its cards already swept.
From the migration on, the sync sweeps and fingerprints the labels as the migration left the file, so a
commit made mid-run is enforced by the sync as well; only its two Python calls keep the start-of-run
copy, and what they classified under it is the next sync's to settle. Closing either window would need a
lock both processes honour; vkb's one cross-process lock is the glossary's, and sharing it is a change of
its own.

## Rules and invariants

- **Every artifact keyed on a document's path follows that path when sync reports a rename**, and the
  list is exhaustive by construction: the document's extraction folder, rendered pages and all
  (`py/sync.py`), the card (`migrateCardForRename`) and the document's label
  (`migrateLabelsForRenames`). Adding a fourth such artifact means adding it to sync's step 3b.
  Labels were the one missing until 2026-08-27, and the gap was not cosmetic: an orphaned exact entry
  falls through to the mode default, so a `blacklist` corpus silently readmitted a document somebody
  had excluded, and a `whitelist` one had `applySourceLabels` delete the renamed document's card and
  unlink its extraction — an **authored reading**, for the images whose exact `data` label is the
  thing that permits the read at all, and which nothing can regenerate.
- **IGNORED is deliberately total.** The document exists in `docs_dir` and in `.vkb/labels.json`, and
  nowhere else: no manifest record, no extraction, no summary card, no search-index entry, no
  changelog event — and `vkb sync` never mentions it again.
- **Committing labels never triggers a sync.**
- **Nothing is written until you press Commit.**
- **A commit never writes over labels saved since its tab read them**: the preview and the commit name
  the labels version, and a moved file is a 412 the page answers by re-reading and rebasing.
- One case is never resolved automatically: **a card citing both allowed and ignored sources is
  kept**.
- Only a `data` entry written against the image's own path counts as permission to produce a vision
  reading; an image inheriting `data` from its folder does not.
- Absence means "allow everything". A corpus that predates labels has no `.vkb/labels.json`, and it
  must behave exactly as it did before this file existed.
- A card this tool cannot read is never a card it may delete.
- **Neither map's entries are ever pruned on save.** An entry that agrees with its ancestor, or with
  the mode default, is a decision about that path and is kept.
- **Scope and reliability are independent axes** in one file, one screen, one fingerprint and one
  rename migration. An ignored document may carry a rating, inert until it is readmitted; the sweep
  reads no rating and deletes nothing over one.
- **A rating never removes a document from the ranked population.** Exclusion is IGNORED's job.
- **An untouched corpus is `opt-out` with no ratings**, resolves every document to 1, and ranks and
  prints byte for byte as it did before the axis existed.
- **Reliability is a person's; quality is an agent's; vkb computes neither.** No detector of noisy
  sources, no rating derived from a card — see [`cards.md`](./cards.md) for the estimate an agent
  writes and nothing reads.
- A rating of 0 is a decision, not an absence: resolution tests for a present entry, never for a
  truthy one.

## Rejected alternatives

[`docs/decisions.md`](./decisions.md) carries one entry on this subject, and it is the reason labelling exists in the
shape it does rather than as a detector.

- **Revision-stage duplicates are excluded by labelling, not detected by machinery.** The
  `01-draft`/`02-processing`/`03-review` copies of one document produced triplicate cards and
  identity churn. Rather than teaching sync near-duplicate detection, the superseded stages are
  excluded from the corpus in the Labels tab — a judgment call a human makes once per document
  lineage, which is exactly what labels are for. Automated shingle/hash duplicate detection is
  deferred until a corpus shows this problem at a scale labelling cannot keep up with. The full entry
  is in [`decisions.md`](./decisions.md).
- **A separate `.vkb/reliability.json` and a `vkb reliability` command — rejected 2026-09-09.** Two
  files, two commits, two fingerprints and two rename migrations for one person's decisions about one
  tree. The screen where a person already looks at every document once is the screen — as two modes
  of it, because a row carrying a tri-state control and five stars at once was judged too crowded to
  read.
- **Pruning a rating an ancestor implies — rejected 2026-09-09**, for the reason it was rejected for
  labels, which applies verbatim: the folder may be re-rated tomorrow.

## Related

- [`sync.md`](./sync.md) — the mirror and the ledgers the sweep runs beside, and where in a sync it
  runs.
- [`cards.md`](./cards.md) — what the sweep deletes when a card's every source is ignored.
- [`search.md`](./search.md) — the index the label fingerprint is written into, and the one rule a
  reliability rating applies to a ranking.
- [`dense-retrieval.md`](./dense-retrieval.md) — why a rating-only edit re-embeds nothing.
- [`configuration.md`](./configuration.md) — `.vkb/config.json`, which `.vkb/labels.json` sits beside.
- [`architecture.md`](./architecture.md) — where the scope question sits in the layer stack.
- [`ui.md`](./ui.md) — the server the tab runs in, the registry that admits a commit, and the theme.
- [`reference.md`](./reference.md) — `vkb open`'s flags and the rest of the command reference.
