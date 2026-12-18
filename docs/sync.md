# Sync

`vkb sync` is the run that makes the working copy, the extractions and the bookkeeping agree again.
It mirrors each configured source into a disconnected working copy, has `py/sync.py` classify what
changed against the manifest, extracts and pre-renders the new and changed documents, follows
renames with every artifact keyed on a path, scaffolds the cards that are missing, enforces the
source labels, writes each document's joined text, and rebuilds the index and `INDEX.md`. What it
never does is decide anything on a
person's behalf — every judgement it cannot make (an unreachable source, a mount that came out
empty, an abbreviation nobody has defined, a language that looks wrong) is reported and left
standing. Its flags are documented with the other commands in the [command reference](./reference.md).

## How it works

![The vkb sync pipeline, step by step](./images/sync-pipeline.png)

Two properties are worth knowing before changing anything in
[SyncCommand.ts](../cli/sync/SyncCommand.ts). It is *self-healing*: the scaffolding and the two
changelog-recovery steps derive their work from state — manifest, cards, extractions — rather than
from this run's events, so a sync interrupted between `py/sync.py`'s manifest commit and the
changelog append is repaired by the next one. And it is *ordered*: the label sweep runs before the
index rebuild, so the index is never built over cards that are about to be deleted.

### The steps, in the order `runSync` runs them

The numbering is the code's own, kept here so a step in the file and a step on this page are the
same step — which is why it passes from 6 to 8: the code has no step 7.

1. **Step 1 — Mirror.** `mirrorSource` in [SourceMirror.ts](../lib/corpus/SourceMirror.ts) reaches
   each configured source and copies it to the place `mountDirectoryFor` names for its kind. A
   **folder** is made to match its mount of the documents directory (`docs_dir`, `01 - Sources/` by
   default) by [Mirror.ts](../lib/corpus/Mirror.ts). An **org chart** is one dataset file, copied by
   `mirrorOrgchartFile` in [Orgchart.ts](../lib/corpus/Orgchart.ts) into `<kb_dir>/orgcharts/<mount>/`
   beside a `snapshot.json` — only when the source's SHA-256 differs from the snapshot's or the copy
   no longer hashes to it, and anything else found in that folder is removed. Its path is never folded
   into the document change set, because it is not a document: it sits outside `docs_dir`, so
   `py/sync.py` never scans it, and the run's summary names an org chart that changed instead. Reads
   the sources (read-only, in full); writes `docs_dir` and `<kb_dir>/orgcharts/`, and nothing else.
   No Python.
2. **Step 1a — the `--mirror-only` return.** The run stops here with the mirror's own report already
   printed and nothing else touched: no manifest, no changelog, no `_extracted/`, no card, no index.
   It is deliberately *before* the empty-mount refusal as well as before the reconciliation, because
   that guard reads the manifest in order to decide whether a mount's documents are about to be
   marked deleted, and this run marks nothing deleted — it records no classification at all.
3. **Step 1b — the empty-mount refusal.** Reads `<kb_dir>/manifest.json` and refuses to reconcile a
   mount that was mirrored but came out empty while the manifest still lists documents there.
   `py/sync.py` has the same guard for the working copy as a whole, but it cannot see a *single*
   collapsed mount when the other mounts are populated. Writes nothing.
4. **Step 2 — Reconcile.** Spawns **`py/sync.py`** with `--docs-root`, `--kb-root`, `--json`, the
   `--ignored-paths` pair built by [PythonScripts.ts](../lib/pipeline/PythonScripts.ts), a
   `--skip-prefix` per source that could not be reached, and `--accept-deletions` / `--dry-run` when
   asked for. It reads the working copy and `<kb_dir>/manifest.json`, writes the manifest back,
   archives a changed document's old extraction as `_extracted/<relpath>/previous.v<N>.txt` — one
   predecessor, replaced rather than accumulated — and deletes the `meta.json` in that folder,
   moves a renamed document's whole extraction folder, and returns the classified events as JSON on
   stdout. The events are
   appended to `<kb_dir>/changelog.jsonl` by
   [Changelog.ts](../lib/corpus/Changelog.ts)'s `appendEvents`.
5. **Step 2b — heal manifest/changelog drift.** `py/sync.py` commits the manifest before the
   TypeScript side appends the events, so a crash in that window leaves a document the manifest
   already counts as changed while nothing in the changelog says so. Every later sync then
   classifies it as "Unchanged" — no event, so `vkb new`'s window is silent about it, and a card
   stamped against the previous version certifies content that is no longer there. Reads
   `manifest.json` and `changelog.jsonl`, appends the missing events to the changelog.
6. **Step 3 — Extract.** Spawns **`py/extract.py`** with `--docs-root`, `--kb-root`, `--missing` and
   the same `--ignored-paths` pair. That covers this sync's new and changed documents (a changed
   document's old extraction was archived by `py/sync.py`) *and* retries earlier failures — a failed
   extraction writes no `text.txt`, so nothing can stay silently missing from the index forever.
   Writes `_extracted/<relpath>/text.txt` and `_extracted/<relpath>/meta.json`. Its output is read
   as it arrives rather than in one buffered gulp at the end, because a real corpus extracts for
   minutes. Just before it, **step 2c** clears a folder a new document would otherwise inherit:
   `py/sync.py` keys a document by the exact bytes of its path while the filesystem may fold two
   spellings into one folder — `Budget memo.docx` replaced by an edited `budget memo.docx` on APFS
   or NTFS, a decomposed `Café` by a composed one on APFS — and `--missing` then found the deleted
   document's text where the new one's belongs and extracted nothing. A new document has never been
   extracted, so a folder it already opens is the deleted one's
   (`documentsSharingAnExtractionFolderWith` in [Card.ts](../lib/knowledge/card/Card.ts), asked of
   the filesystem by device and inode); its text is archived the way an ordinary edit archives it —
   `archiveExtractionText` in [ExtractionLayout.ts](../lib/platform/ExtractionLayout.ts):
   `previous.v<N>.txt`, the sidecar gone, `pictures/` and `pages/` kept — and extracted again as the
   new document. Removing the folder instead lost the picture descriptions the new version still
   places. The folder keeps its on-disk spelling, which can be the deleted record's — a parent folder
   renamed by case is the plain case — so every walker of the tree lists a folder a live document
   opens under that document (`walkedExtractionScopeOf` in
   [Manifest.ts](../lib/corpus/Manifest.ts)).
7. **Step 3a — Analyse and render.** [ExtractPass.ts](../lib/pipeline/ExtractPass.ts) finishes what
   the Python pass started: it detects each new extraction's own language and renders its pages,
   both recorded in the sidecar beside the extraction. Reads `_extracted/`, writes the sidecar's
   `language` and `render` records and `<kb_dir>/_extracted/<relpath>/pages/page-N.png`. Scoped to the
   documents this run actually extracted — a corpus-wide pre-render is `vkb extract --all`, a
   deliberate command and not something a routine sync should quietly start.
   It then spawns **`py/pictures.py`** for the picture crops, for every document whose sidecar
   states a picture record and whatever the render did — the script cuts from a rendered page where
   there is one and answers a record with none from the stored bytes, so gating on `rendered` left a
   workbook, every document on a machine with no LibreOffice, and every `--no-render` run with keys
   and no file for a describer to open. That step
   throws nothing and counts no failure: the script prints one line per record, and a picture nobody
   can crop is a fact about that picture — counting those would report a corpus's every logo as a
   broken run.
8. **Step 3b — Follow the renames.** `py/sync.py` has already moved the extraction folder (it owns
   `_extracted/`), and the rendered pages move with it because they are inside it; the card and the
   document's label are the TypeScript side's. `migrateCardForRename` in
   [Card.ts](../lib/knowledge/card/Card.ts) rewrites the card's source line, and
   `migrateLabelsForRenames` in [SourceLabels.ts](../lib/corpus/SourceLabels.ts) runs after the loop
   so one sync writes `.vkb/labels.json` once rather than once per rename. Before the loop, **step
   3a2** takes a card off a path that now holds a **different record** from the one it was written
   for — a rename onto a path the manifest recorded as deleted, or a new record under another
   composition of a known name, with different bytes (`documentsNowHoldingAnotherDocument` in
   [Manifest.ts](../lib/corpus/Manifest.ts)). The version cannot see it: the held card of a document
   moved to `Archive/`, edited and moved back compared as current at the arriving record's version
   while describing the text that had been deleted. A card holding prose is stamped `"adopted"`, an
   unfilled scaffold is removed, and the run prints which.
9. **Step 4 — Scaffold the missing cards.** Reads the manifest, the summaries tree and `_extracted/`;
   writes a card under `<kb_dir>/<summaries_dir>/` for every active document that has an extraction
   but no card, and appends a `new` changelog event for any of them this run did not otherwise
   report. Derived from state rather than from this run's events, for the same reason extraction is.
10. **Step 4a2 — Remove the cards of documents that have left.** `cardsWhoseDocumentsHaveAllLeft`
    plus `removeExtractionArtifactsOf` delete the card file and the document's whole extraction
    folder — the text, the sidecar, the archived predecessor, the joined text, the rendered pages and
    the picture crops and descriptions, all of it one
    directory — and `pruneDirectoriesEmptiedBySweep` removes only the directories *this* pass
    emptied. `deletedDocumentsNoCardNames` then removes the folder of every deleted document no
    remaining card names, which a sweep led by cards could never reach. A description another
    document still places survives in *that* document's folder, which is what keying it on the
    picture rather than on the document buys. **Every deletion in the review window is held**: a
    deletion whose event is in `eventsSinceReview()` keeps its folder, and its card when the card
    holds prose, until `vkb new --done`, because it may be half of a move + edit and `vkb card move`
    needs the one while the person deciding needs the other. Holding only the pairs
    `detectPossibleMoves` names was the first version and is not enough: it matches filenames, so a
    move that also renamed the file was never held, and a deletion synced a run before its new
    counterpart was gone by the time the pair was named. The first sync after the checkpoint removes
    what is left; a deletion older than the checkpoint goes at once. Two things are never held: an
    unfilled scaffold, which holds nothing to adopt and would have `card-is-stub` refuse the very
    checkpoint that releases it, and a folder a live document also opens (step 2c's case) — which the
    sweep never removes either. **A third thing is never *removed*:** a deletion whose bytes are
    still in the working copy under another name (`deletedContentStillInTheWorkingCopy` in
    [DeletedContentSurvival.ts](../lib/corpus/DeletedContentSurvival.ts)). A document whose only
    `data` label is exact resolves to `ignored` under its new path, so `py/sync.py` is never shown
    the new file, cannot hash-match it and reports a deletion of a document that never left. What
    is still standing is kept, and each printed row says which — `(card, extraction)`, `(card)` or
    `(extraction)` — a row that keeps neither not being a row at all; the closing advice names
    `vkb card move` only when a card is kept, and otherwise says there is nothing to carry anywhere
    and to label the path as data so the document arrives as NEW. It used to promise the card
    unconditionally, and `vkb card move` then answered "No card names …" to advice the same run had
    printed, the survivor's card having been an unfilled scaffold removed three lines earlier.
    What releases a survivor is a **reading** rather than liveness — a card that is not an
    unfilled scaffold naming the surviving path — because `vkb card move` takes an *active* document
    as its second argument, so the run that carries out the printed advice must still find the old
    card standing; released on liveness, the guard would delete it on that very run.
    **Four rules decide a survivor.** The match is the manifest record's SHA-256, never a name — the
    recorded size is the pre-filter, so a record carrying none is not guarded at all rather than
    compared against the whole corpus, `ManifestRecord.size` not being optional and `py/sync.py`
    writing it beside the digest. A deletion at its own path never matches, that being a person's
    `ignored` decision carried out. A path a card already reads never matches, that being the
    ordinary duplicate. And **a path something *explicitly* ignores never matches**: ignored paths
    are walked on purpose, the misclassified rename being why, but that verdict comes by the **mode
    default**, which is nobody's decision about that path — an `ignored` label on the path itself or
    on a folder above it is the owner's, and the sweep's job is to carry it out. Left in, such a
    survivor could never be released, since `applySourceLabels` deletes any card resting only on
    ignored documents while the printed advice told the owner to label as data a path they had just
    excluded. `resolveLabelFromIndex`'s `route` draws the line: `exact` and `inherited` are
    decisions, `default` is not.
    **A run with nothing to *remove* asks nothing**, and the guard then reads no directory and opens
    no file. That is a property sync depends on rather than a nicety: `py/sync.py` prunes no deleted
    record, so the deletions past the review window are non-empty on every steady-state run for
    ever, and handing them all over walked the whole working copy and `stat`ed every document in it
    on every sync. So the removals are worked out first with nothing guarded — which card would go,
    which extraction folder is really on disk and would go — and only the deletions those two
    answers name are asked about. The saving is **cost only**: handing every released deletion over
    changes no printed line, because the survivors are filtered again on the same question before
    anything is said, which is why the spec pins the observable consequence and states that limit
    rather than claiming the narrowing is visible. No checkpoint releases a survivor: what holds it is a file that is
    still there, and only a person can settle what it is doing.
    The folder of a deleted record whose name a live document has in the
    other Unicode composition (`deletedSpellingsOfLiveDocuments` in
    [Manifest.ts](../lib/corpus/Manifest.ts)) is removed where it is a directory of its own, and only
    under its exact spelling — the lookup's composed-form fallback would find the live document's
    folder once the deleted one's is gone, on every sync, since the record is never pruned. A held
    card never holds the checkpoint: `vkb lint` gives a card resting only on deleted documents
    `source-deleted` and no other manifest rule, so an adopted card whose new document was then
    deleted, which nobody can restamp, still lets `vkb new --done` release it. The run
    names every held document with what of it still stands. Neither is searchable meanwhile:
    `buildIndex` skips every document the manifest marks deleted — and an index an earlier vkb built,
    which did not, is rebuilt by step 5 whenever it is found serving a deleted document or a folder
    this step removed, even on a run with no event.
11. **Step 4b — Enforce the source labels.** `applySourceLabels` in
    [LabelEnforcement.ts](../lib/corpus/label/LabelEnforcement.ts) removes the cards, extractions
    and rendered pages of documents that were labelled *after* they were already processed. It runs
    before the index rebuild, so the rebuild reads a corpus the labels already agree with.
12. **Step 4c — Rebuild the picture index, and copy in the descriptions it finds.**
    `ensurePictureIndex` ([PictureIndex.ts](../lib/pipeline/PictureIndex.ts)) walks the extraction
    folder of every document the corpus still has — a folder whose document the manifest records as
    deleted is skipped, so one step 4a2 holds for a possible move + edit lists no picture work and
    never refuses `vkb new --done` — and writes `index/pictures.json`: which documents place each
    picture key, how far its bytes recur, and whether anything has described it. The copy below reads
    its sources from that index, so a picture only a held folder describes is described again. It runs **after** the label sweep, because an
    index built before it would name folders that are already gone, and **before** the rebuild below,
    because a description copied in is content the index will come to cut. The copy is the payoff of
    keying a description on the picture rather than on the document: every document this run
    extracted is given the descriptions the corpus already holds for its pictures, verdicts included,
    before any agent runs — so a diagram pasted into a second deck arrives already described.
    Nothing is copied for a key nothing describes, and **nothing overwrites a description a folder
    already holds**: papering over a disagreement is `vkb picture fill`'s to refuse, and a sync that
    wrote over a reading would be a sync authoring one.
13. **Step 4d — Write the joined texts.** `writeFullTextForEveryDocument`
    ([FullText.ts](../lib/content/extraction/FullText.ts)) writes each document's `full.txt` and
    prunes whatever its `pictures/` directory is still carrying for a key its sidecar no longer
    states. Both orders around it are wrong the other way round: a join written before the copy above
    would not carry what this run brought in, and an index built before the join would cut a text a
    reader is about to see change under them. Nothing here is a precondition of the index —
    `buildIndex` joins in memory whatever it finds — so what the step buys is the file agents read.
    Two records of one document whose keys share a twelve-hex label are **reported and never
    resolved**: a `[picture: …]` citation there resolves to whichever was walked first, which is a
    silent wrong answer rather than a missing one.
14. **Step 5 — Rebuild the search index.** `buildIndex` in
    [Bm25.ts](../lib/knowledge/search/Bm25.ts) runs whenever a document changed, an extraction
    happened, the label sweep removed content, **step 4d rewrote a joined text**, the index states a
    different label fingerprint, the index on disk still serves a document the manifest records as
    deleted or one whose folder step 4a2 just removed (an index an earlier vkb built did not skip
    them, and no event need arrive to replace it), or no index exists at all. Reads every document's joined text and
    the summaries tree, writes `index/bm25.json`. The join term is the one that can be true on its
    own: a describe pass writes into `pictures/` and moves no document, so without it the run above
    spliced the descriptions into `full.txt` and then left an index that had never seen them —
    `vkb search` answering without a word of a reading somebody had just paid for, until some later
    sync happened to move a document.
15. **Step 5b — Compile the glossary's query expansions.** `ensureExpansionTable` refreshes
    `index/expansion.json` even when the index was *not* rebuilt, because `vkb glossary add` moves
    the glossary without moving a single document, and a stale table announces nothing.
16. **Step 5c — Refresh the dense embedding store.** `ensureDenseIndex` writes `index/dense.json`,
    `index/dense.vec` and `index/dense.scale`, on the same footing as the expansion table. It is
    called unwrapped, which is not the same thing as unguarded: every failure of the embedding and
    write path comes back as an outcome with a line announced. What stays sync's own is the
    handshake — the stage refuses to compose rows from keys it has no text for, so an
    `needs-index-rebuild` answer makes this run build the index it did not need and ask again.
17. **Step 6 — Regenerate `INDEX.md`.** Generated from the manifest plus the cards, so it is rebuilt
    on every sync, and marked with a "generated by vkb" header. A working directory whose `INDEX.md`
    was still hand-maintained (the old workflow asked for that) keeps it: the file is moved to
    `INDEX.manual.md` once, with a printed notice, before the generated one takes its place.
18. **Step 8 — Report the glossary candidates.** Abbreviations this batch introduced that the
    glossary does not know, and the possible move-plus-edit pairs. A prompt, not a gate: candidates
    are guesses about what a token is, and only reading the context settles it.
19. **Step 9 — Report the language suggestion.** `content_language` drives tokenization and card
    parsing, and a wrong value degrades search silently. Only ever a suggestion: the corpus language
    is an editorial decision.
20. **Step 10 — Report what nothing acted on.** Documents whose format nothing extracts, images
    nobody has read, extractions older than the current machinery, and whether a corpus that opted
    into a model actually has a dense store for the index this run just left behind. Both halves of
    the first pair are reported rather than acted on: routing a new extension and re-extracting a
    whole corpus are decisions with consequences a sync has no business taking on someone's behalf.

### The mirror

![How the mirror decides what to copy](./images/mirror-decision.png)

[Mirror.ts](../lib/corpus/Mirror.ts) walks the source and makes the working copy match it, deletions
included (junk and symlinks excluded — a link could point back out of the copy; the excluded names
are `.DS_Store`, `Thumbs.db`, `desktop.ini`, `.git`, `.vkb` and `.venv`, plus Office's `~$` lock
files and LibreOffice's `.~lock.` ones). A file is copied when its size differs or, when the sizes
agree, when its SHA-256 differs: **no timestamp decides anything**. The source's mtime is carried
onto the copy so it can still be *shown*. The source is only ever read — but it *is* read in full,
so a cloud-synced source (OneDrive, Dropbox) kept as files-on-demand placeholders will materialise
as it is mirrored. A file that will not come down (a fetch that times out) is **reported and
skipped, never fatal and never counted as changed**: the working copy keeps the last version vkb did
get, and the sync says which documents it could not compare. It is implemented natively rather than
shelling out to rsync or robocopy: one code path with identical exclude semantics on every OS, and
nothing extra to install.

What the mirror may be pointed at is settled before it runs, by `validateMirrorPlan` in
[SourcePlan.ts](../lib/corpus/SourcePlan.ts), which asks the **filesystem** rather than the two
spellings whether the working copy and a source are one tree — a case-folding volume made one of
them look like two, and this deletion pass then removed 28 entries of a working copy that was sitting
inside its own source. See [configuration.md](./configuration.md).

`vkb sync --mirror-only` runs this step **and nothing after it** — no reconciliation, no manifest
record, no changelog event, no extraction, no card, no index — which is what makes the labelling
step of `vkb init`'s flow (mirror → the Labels tab of `vkb open` → a full `vkb sync`) worth having: a
document somebody is about to mark ignored is never extracted, pre-rendered, carded or embedded, so
the label sweep has nothing to undo. It composes with `--dry-run`, and is refused with `--no-copy`
because a mirror-only run that may not copy has no step left to perform.

### Fingerprinting

**SHA-256 only, nowhere a timestamp**. `py/sync.py` hashes every file of the working copy on every
run (~3.5 s/GB) and `lib/corpus/Mirror.ts` copies when the size differs or, at equal size, when the
digests differ. The size+mtime fast path both had is gone: it made a re-export or backup restore
that preserved size *and* mtime invisible end-to-end — the mirror skipped it, so sync never saw the
bytes and the card kept certifying content that had moved on. mtimes are still recorded and shown
(`vkb doc` prints the hash beside one); they decide nothing. On a files-on-demand source this
materialises placeholders, which was weighed and accepted — and a fetch that times out is reported
per file (`MirrorStats.problems`) and never treated as a change, because "could not read" is not
evidence of one. One unreadable file must never abort a mirror: it did once, on the corpus's
alphabetically first document, and nothing synced at all.

### Reconciliation: what `py/sync.py` classifies

`py/sync.py` fingerprints the copy against `<kb_dir>/manifest.json`, classifying new / changed /
renamed / deleted; a changed doc keeps its old extraction as `previous.v<N>.txt` inside the
document's own folder. A renamed document is recognised by its hash — exactly one missing path whose
digest matches, since two candidates sharing a hash are treated as new rather than guessed between —
and everything keyed on its path follows it: the extraction folder, rendered pages and all, moved as
one directory (`py/sync.py`), and the summary card, whose source line is rewritten and which moves
to the new category folder when the top-level folder changed
([Card.ts](../lib/knowledge/card/Card.ts)) — unless another card already occupies that location, a
written one or a scaffold for a different document sharing the name, which sync reports as a blocked
migration to reconcile by hand. The renamed document's own unfilled scaffold is the one card the
migration replaces, wherever sync wrote it.

**The folder move is staged, and that is not tidiness.** Every rename's folder is first moved to a
temporary sibling inside `_extracted/`, and only once the whole run's renames are staged is a folder
still standing at a destination removed and a staged one put down in its place. Doing it in one step
— remove the destination, then move the source onto it — deleted the source itself in two shapes the
corpus really produces: a **case-only rename**, which `lib/corpus/Mirror.ts` reports as a rename
because its path set is case-sensitive while macOS and Windows make the two folders one directory,
so the extraction, the authored picture descriptions and the crops went and the move then raised
with the manifest unwritten; and a **swap**, where one rename's destination is a folder another
rename of the same run still has to move. NFC/NFD spellings of one accented name are the first case
again.

A file that moved *and* changed content in the same interval cannot be recognised — it is a deletion
plus a new file — so vkb only prints a "possible move + edit" hint on similar names and leaves the
call to a human; `vkb card move` then does the transcription. Sync names **every** pair in the review
window, not only this run's, and holds more than it names: the card and extraction of every deletion
in the window are kept until `vkb new --done` (step 4a2), so a deletion and its new document arriving
in two different runs still find the card, and so does a move that also renamed the file and is named
by no hint at all — the list printed is exactly `vkb new`'s. **A pair is named only while both its
ends still stand**: `detectPossibleMoves` ([Changelog.ts](../lib/corpus/Changelog.ts)) takes the
manifest as well as the window and drops an end that has moved on — a "new" document that is no
longer active, or an old path that is occupied again. Both ends are composed before they are
compared, and that composing is mutation-proven in both directions: a decomposed manifest key against
a composed event, and the reverse. The window is a review window rather than one
run, so a pair's own story can continue inside it; without the manifest, a document renamed back to
the old path kept every event that made the pair and went on sending a reader to `vkb card move`
onto a path holding nothing. A document deleted and later re-added
at the same path is resurrected rather than restarted: identical content is restored at its old
version, different content becomes the next one, so an existing card cannot silently certify a
different document. What the version cannot see is a path that comes to hold a **different record**:
a document moved back onto a path whose card is still held, or a new file whose name differs from a
deleted one only in its Unicode composition — which `py/sync.py`, keying by exact bytes, starts at
version 1. Step 3a2 stamps a card standing there `"adopted"` (or removes it, if it was an unfilled
scaffold) and says so.

Because the manifest is committed before the changelog is appended, every sync also reconciles the
two ledgers: an active document whose manifest version is ahead of its newest changelog entry (or
that has none at all) gets the missing event written now, so a run killed in that window cannot
leave a changed document invisible to `vkb new` forever. That map is keyed by the **exact spelling**
of a path, as the manifest is, and never by the composed one: every path in the changelog came from
a manifest key, so the two ledgers agree byte for byte. Composing them collapsed two records into
one entry and was wrong in both directions — a decomposed `Café.docx` renamed away in the same run
as a composed `Café.docx` arrived deleted the **live** document's entry, so the next sync
"recovered" a second `new` for a document that was not new and every checkpoint after it listed it
again; and an interrupted run's genuinely unlogged composed record read as logged at the decomposed
one's version and was never recovered at all.

## Rules and invariants

- **SHA-256 only, nowhere a timestamp**.
- mtimes are still recorded and shown (`vkb doc` prints the hash beside one); they decide nothing.
- a fetch that times out is reported per file (`MirrorStats.problems`) and never treated as a
  change, because "could not read" is not evidence of one.
- One unreadable file must never abort a mirror: it did once, on the corpus's alphabetically first
  document, and nothing synced at all.

## Rejected alternatives

Each of these is an entry in [decisions.md](./decisions.md), with the measurement that settled it.

- **A canonical OOXML content hash as the staleness trigger — rejected, 2026-08-28.** Deciding which
  parts of a ZIP are semantically meaningful re-implements the extractor's judgment once per format,
  and every exclusion is a place a change can hide.
- **Staleness keyed on the extracted-text digest instead of the file hash — rejected, 2026-08-28,
  with a counterexample.** It fails open: a document gained five substantive statements while the
  two `.txt` files were byte-identical.
- **Revision-stage duplicates are excluded by labelling, not detected by machinery.** Near-duplicate
  detection in sync is deferred until a corpus shows the problem at a scale labelling cannot keep up
  with.
- **Verification staleness keyed on the extractor version — built, shipped, and taken back out the
  same day, 2026-08-27.** Of the four extractor bumps to date, three changed the sidecar only, so
  the rule would have fired on all 490 already-verified cards.

## Related

- [Extraction](./extraction.md) — what `py/extract.py` does with the documents this run hands it.
- [Rendering](./rendering.md) — the converter chain step 3a drives.
- [Cards](./cards.md) — what steps 4, 4a2 and 4b scaffold, remove and sweep.
- [Labels](./labels.md) — the scope decision step 4b enforces.
- [Configuration](./configuration.md) — the two source kinds step 1 mirrors, and where an org chart's
  copy lives.
- [Search](./search.md) — the index steps 5, 5b and 5c rebuild.
- [Pictures and the joined text](./pictures.md) — the copy and the join of steps 4c and 4d.
- [Architecture](./architecture.md) — where each of these modules sits in the layer stack.
- [command reference](./reference.md) — the command reference, including every flag named above.
