# CLAUDE.md — lib/knowledge/

What the corpus is understood to **say**, and every check that the understanding still holds: the
cards a reader writes, the search index over the corpus, the glossary, and the card lint. One layer
above `lib/content/`, which knows what a document *contains* — a module that reads an extraction
belongs down there; a module that ranks, scores or judges a claim belongs here.

This is the top of the pure library. Everything here may import `lib/content/`, `lib/corpus/`,
`lib/utils/`, `lib/platform/` and `lib/constants/`; a spec here may also import the
`lib/tooling/dev/` helpers, which nothing shipped may (R9). **Nothing here
may import a generator, a stage or a command** — no `lib/ui/`, no `lib/publish/`, no `lib/pipeline/`, no
`cli/`. All four import *down* into this folder; the day one of them is imported back is the day the
layering stops meaning anything. **Not one import leaves this folder sideways or upward today**, and
the rule below records what that cost, because both of the edges that used to exist looked
reasonable from inside the file that carried them.

A feature's own `util/` folder — `lib/knowledge/search/util/` is the only one here now — is the
feature's busywork lifted into pure tested functions, reached by that feature alone. **This layer has
no shared leaf of its own**, and that is a fact about today rather than a prohibition: one existed
at this flat level, holding what `lib/knowledge/card/` and the graph feature both needed, and it was
dissolved on 2026-09-08 once the graph's removal left its two modules with one reader and none. A
shared leaf here is a shape the layer may want again; what it must not be is a folder holding what a
single feature needs, so promote to one only when a second feature genuinely reads the thing, and
when a second reader goes, send what is left down to the one that remains.

This file covers all four folders here: `lib/knowledge/card/`, `lib/knowledge/search/`,
`lib/knowledge/glossary/` and `lib/knowledge/lint/`. There is no subfolder
with a CLAUDE.md of its own any more — the graph folder had one, and it went with the folder when
the knowledge graph was removed on 2026-09-08.

## Files

### `lib/knowledge/card/` — the card as data

- `lib/knowledge/card/CardSchema.ts` — the card's shape and its validation, schema v3.
  `CardDocument`, `CARD_SCHEMA_VERSION`, `RETIRED_CARD_FIELDS`, `RETIRED_CARD_SUBFIELDS`, `emptyCardDocument`,
  `validateCardDocument`, `isStubCard`, `normalizeLanguageTag`, and the
  one survivor of the retired `images` vocabulary — `withoutImageReferences`, which strips the
  `[image: <id>]` citations out of a card written before the map went, so they reach neither the
  search index nor the dense store. The citation regex behind it is **private**: a `/g`
  regex is stateful across `.test()`/`.exec()`, so a shared one is a bug waiting on call order. A card
  *used to be* Markdown; this module is what replaced roughly 1 500 lines of grammar. **There is no
  date grammar left.** It was private here — `validateDateGrammar` and the proleptic Gregorian
  arithmetic under it — having arrived by salvage rather than by design: a shared module the
  knowledge graph owned, whose last consumer was the card's `date.value`. v3 retired that field, and
  the grammar went with it: a card's date is `date.text` and nothing else, so "the spring before the
  merger" is the answer the document gives rather than a defect to refuse a whole card over.
  **No problem it reports quotes the card.** A problem travels — `loadCard`'s error, which
  `collectCards` prints and `vkb lint` and `vkb new --done` report as `card-unreadable` — and every
  one of those reaches an agent, while card prose reaches an agent only as a search ranking; a date
  that fails the grammar is exactly the one most likely to be prose. So a message names the field by
  its location and says what is wrong, and the value stays in the card. `sourceVersion` is held to a
  whole number from 1, `"adopted"` or null — `0` on disk read to the worklist as adopted while the lint
  raised nothing.
  **v2 is v1 with eight fields taken out**, and what decided it is what a card is for: a search
  signal — the text `vkb search` ranks a document by — and what `vkb open` shows people, read
  by no agent except through a search hit and verified by nothing. `people`, `decisions`,
  `preamble`, `extraSections`, `sectionOrder` and `trailer` held prose nothing searches, `changelog`
  was the card's own revision history (0 of 98 filled cards on a live corpus carried one), and
  `verified` was the adversarial pass's record. They are `RETIRED_CARD_FIELDS`, an **explicit** list
  rather than "every key the schema does not declare": a later build may add a field under the
  validated-only-when-present rule, and an earlier build that stripped unknown keys would delete it
  on its next save. No retired name may also be a live field — `loadCard` deletes them, so a live
  field listed there would be thrown away on every load. **A ninth name joined them later and moved
  the schema version not at all**: `images`, the map of picture readings, which a reader now writes
  once per picture into the picture store (`lib/content/extraction/PictureStore.ts`) instead of once
  per card that places it. The difference from the eight is exactly why the number stayed — the
  validator returned before checking anything when the field was absent, so a v2 reader meets a card
  that no longer states one and reads it as it reads every card written before the field existed,
  and a bump is for a change an older reader could **misread**.
  **v3 takes out four more and does move the number**, by exactly that rule. `scaffold` was a stored
  copy of what `isStubCard` reads off the prose, re-derived after every fill; `type` was the kind of
  document, worked out from the path by `documentTypeOf` and then stored, so it was a copy that could
  disagree with the path it came from — every reader computes it now
  (`lib/knowledge/card/CardRender.ts`, `lib/ui/CorpusPayload.ts`,
  `lib/publish/catalog/ListSources.ts`, which always did); and `date.value` and `date.origin` were
  the machine half of a field nothing sorts, compares or keys on. Three of the four — `type`,
  `date.value`, `date.origin` — were **required** by the outgoing v2 validator, so a v3 card stamped
  v2 would reach an older vkb as three missing fields rather than as a card from a later schema; that
  is what moves `CARD_SCHEMA_VERSION`, and `scaffold` alone (validated only when present) would not
  have. The two `date` names are `RETIRED_CARD_SUBFIELDS`, a list of `{ field, subfield }` pairs
  rather than dotted paths: two levels is the whole depth a card has, so a path walker would be
  machinery for a shape nothing has. `CardIo.ts` deletes a pair from a **copy** of the object that
  holds it, because `saveCard` states that it does not mutate what it is handed. The bump itself exists because a v1 reader *requires* `people`,
  `decisions`, `preamble`, `trailer` and `changelog`: stamped v2, a clean card is refused by an older
  vkb with the one true message, "upgrade vkb", rather than field by field as if it were broken.
  `quality` is the newest field — `CardQualityEstimate`, `{estimate, basis}` or null — and the first
  one the tool **stores and does not use**. It is the reading agent's estimate of the document *as
  evidence*, authored through `vkb card fill` (`null` **withdraws** one, omitting the field keeps
  it), validated only when present, rendered as its own last section, and stored losslessly because
  `basis` is prose somebody wrote. Three absences are its whole contract, and each is pinned rather
  than merely intended, because nothing in the code would notice any of them being undone:
  **not in `searchableTextOf`**, so it is indexed nowhere and a card's chunk is byte-identical with
  and without an estimate (`lib/knowledge/card/CardRender.quality.spec.ts`);
  **isolated on the card**, so restating, revising or withdrawing an estimate changes no other byte
  the card stores (`cli/card/CardCommand.quality.spec.ts` — the narrower property left of its old pin,
  that an estimate kept a recorded verification, now that there is no record to keep);
  and **nothing ranks or scans it** — no ranking, lint, worklist, pack or hit reads it. The one
  place it is *shown* is `vkb open`'s card dialog, which is handed the card `renderCardMarkdown`
  writes and therefore renders the section, exactly as `vkb doc --card` prints it: putting what a
  reader wrote back in front of a reader is not a consumer. The lint's
  half of that is a *mechanism* rather than an omission, because what the citation scan reads is the
  card `renderCardMarkdown` writes: it renders with `includeQuality: false`, which is the **only**
  render option left — there was an `includeImages` beside it, off for the same scan and for the
  same kind of reason, and it went with the card `images` map itself. A basis says why a document is weak
  evidence, so it names the units where it is weak — "the totals on slide 30 do not add up" — and
  read as prose that is `anchor-out-of-range` at severity `error`, which `vkb new --done` gates on.
  A reader would have been blocked from closing the round by having written down why the deck is
  thin (`lib/knowledge/lint/Lint.quality.spec.ts`).
  Do not give it a consumer here: what it is eventually for is a `docs/backlog.md` entry gated on a
  real corpus carrying estimates, and the field is named for what it is rather than for what it
  might one day drive. It is also **not** the corpus owner's *reliability* rating, which is a
  person's, lives in `.vkb/labels.json` and does move the ranking — vkb authors neither.
- `lib/knowledge/card/CardIo.ts` — `loadCard` / `saveCard`, the one boundary where bytes become a
  validated `CardDocument`. No consumer anywhere gets a half-parsed card. It is also the one place
  the retired fields are dropped: `loadCard` validates, deletes `RETIRED_CARD_FIELDS` and every
  `RETIRED_CARD_SUBFIELDS` pair unjudged, stamps the current version and merges over
  `emptyCardDocument()`, so a v1 or v2 card reads as v3 with no migration step; `saveCard`
  strips and stamps a *copy* as well, because an object spread from raw JSON and cast to a card would
  otherwise write them straight back. A subfield is deleted from a copy of its container for the
  same reason one rung down — the card's shallow copy shares every nested object with the caller's. A key that is neither declared nor retired survives both.
  **Loading adopts; saving only strips.** The one retired subfield vkb reads rather than drops — a v2
  `date.value` on a card whose reader left `date.text` empty, which would otherwise lose its date
  irreversibly at its first save — is `withALegacyDateAdopted`, on the **load path alone**. It sat in
  the shaping function both directions share until 2026-09-16, where a `date.text` a reader had
  cleared to `""` came back as the legacy value at the next save, un-saying the one thing that says
  "this document dates itself nowhere".
  `saveCard` writes through `writeFileAtomically` (`lib/platform/AtomicFile.ts`), because cards are
  read while they are written — `vkb open` serves them for a session, a rebuild walks every one — and
  a truncate-then-write left a short card to a reader in that window and a `card-unreadable` one to a
  killed process. A card that is not valid JSON is reported by **its path alone**: the parser's own
  message quotes the token it stopped at, which is a word of the card's prose, and `collectCards`'
  warning and `vkb lint`'s `card-unreadable` both reach an agent.
- `lib/knowledge/card/Card.ts` — the corpus-facing layer: where a card belongs on disk, what the
  scaffold may fill in without reading the document, and what happens to a card when its document is
  renamed or leaves. `ADOPTED_SOURCE_VERSION`, `cardPathFor`, `scaffoldCard`, `scaffoldCards`,
  `CardSummary`, `collectCards` (every card keyed by each source it describes; a card that does not
  parse is skipped and recorded, so the scaffold can ask `lastSweepHadUnreadableCards` before it
  reads absence as "no card yet"), `documentTypeOf` (the kind of document, by extension — read by
  the two renderers and by the catalog, and stored on no card since schema v3),
  `migrateCardForRename` (sync's step 3b: rewrite `sources[]` as data and move the card to the path
  the new name implies — a bundled card has its `sources[]` rewritten and is never moved; the one card
  it may take the place of is the renamed document's **own** unfilled scaffold, which it removes
  wherever sync wrote it, and a scaffold for another document sharing the category and basename is a
  collision like a written card — `cardPathFor` keys on both, so `Finance/2024/Report.docx` and
  `Finance/2025/Report.docx` want one file, and replacing "any stub" removed a live document's card),
  `cardsWhoseDocumentsHaveAllLeft`, `deletedDocumentsNoCardNames` (the deleted documents no card the
  caller keeps names — one never carded, a leftover from syncs before the sweep, or the old path of a
  move + edit whose card `vkb card move` carried away — which a sweep led by cards could never reach),
  `documentsSharingAnExtractionFolderWith` (which names the filesystem folds into one extraction
  folder, through `extractionFolderIdentityOf` in `lib/platform/ExtractionLayout.ts` — device and
  inode, because only the filesystem knows: APFS folds case and Unicode composition, NTFS case, ext4
  neither; sync's step 2c and its deletion sweep read it), `retireCardWrittenForAnEarlierDocument` (sync's step 3a2: a card on a path that now
  holds a different document is stamped `"adopted"`, or removed when it is an unfilled scaffold), and
  `removeExtractionArtifactsOf`. `collectCardSummaries` is `collectCards`' walk as a list, for a caller
  that must also see a second card naming one document, which the keyed map drops. And
  `migrateCardForRename` renames a card whose target is **its own file** under a spelling the
  filesystem folds — a case-only rename on APFS — rather than loading itself as the card in the way
  and reporting a blocked migration. The last of the sweep functions is
  the larger half of a bug that removing the card alone did not fix: `py/sync.py` marks a record
  deleted and leaves `_extracted/` alone, and `buildIndex` walked that directory — so the full text of
  a document nobody can open went on being returned by `vkb search`. Found on the real corpus with the
  card already gone and a chunk under the dead path still in the BM25 index; `buildIndex` now also
  skips every document the manifest marks deleted, which is what lets sync hold every deletion in the
  review window, card and folder, until the checkpoint without search paying for it. It removes the document's **whole extraction folder** through
  `removeExtractionFolder` in `lib/platform/ExtractionLayout.ts` — the function `applySourceLabels`
  calls for an *ignored* document, so the two cannot drift the way two lists of filename patterns
  did — and the guards a recursive delete needs are that module's now rather than a copy here:
  `resolveInsideRoot` over the real path as well as the lexical one, an `lstatSync` refusal to follow
  a symlink planted where the folder should be, and the resolution of a folder whose name the
  filesystem stored in a different Unicode composition from the path arriving here.
- `lib/knowledge/card/CardRender.ts` — `renderCardMarkdown` and `searchableTextOf`: Markdown and
  searchable text *from* a card, for `vkb doc --card`, `vkb open`'s card dialog and `vkb lint`'s citation scan.
  A card renders as exactly what it is for — the source-version stamp, the scaffold marker, title,
  metadata, Purpose, Key points and the Quality estimate, in that order and no other — the `Images`
  section went with the field it printed. Two of those lines are **derived here** rather than read off
  the card, both since schema v3: the scaffold marker is `isStubCard`, and the Type line is
  `documentTypeOf` over the card's `sources`, distinct kinds joined the way the Source line joins its
  paths. And
  `searchableTextOf` is title + purpose + keyPoints, **split into `proseUnitsOf` units and stripped
  one unit at a time, then written back out one folded unit per line with a blank line between
  them** — run through `withoutImageReferences` so a
  legacy `[image: <id>]` citation contributes no tokens, and then through `withoutAnchorCitations`
  so `slide`, `dia`, `pagina` and a cited number contribute none either — scaffolding in the one
  chunk the corpus weights 2.5, the argument that kept a card image's `kind` out of the index one
  field over. That order is load-bearing: `[image: page12-map]` reads to the anchor pattern as
  "page 12", so anchors first would cut an image citation in half. The **per-unit** strip and the
  blank line are load-bearing too, both since 2026-09-16: a whole-field strip could not see a
  citation split by a wrap (`HORIZONTAL_GAP` never reads across a line break) while
  `lib/pipeline/DenseIndex.ts` folded the wrap afterwards and re-formed `pagina 4` in a dense part
  the chunk did not hold; and that module re-splits this very string, where a bullet delimits itself
  and two adjacent prose lines do not, so a single-newline join folded the title into the purpose on
  the re-split. The citations stay on the card
  and in `renderCardMarkdown`, which is what a person reads and what the lint's citation scan reads.
  **Both take the document's anchor universe, and neither may be called without one.** Only a
  citation naming a place *this* document has is scaffolding: one naming a deck the card merely
  mentions is the reader's own sentence, and `pagina's 2024` is a year. Deleting either took words
  out of the heaviest chunk in the corpus over a citation `vkb lint` was already reporting, and
  naming the first put another deck's `slide 30` on a two-slide document's hit. `buildIndex` records
  each document's universe while its text is open and hands it over with the card; a caller holding
  no document passes `null` and gets the bounded wide reading (`CitedUnitUniverse`).
  `anchoredKeyPointsOf` beside it is the other half: the key points that cite an anchor, each with
  what it cites and the text an index sees of it, which is how a card hit comes to name where to
  start reading (`Hit.matchedKeyPointAnchors`). A "key point" there is a bullet plus the lines
  wrapping under it, **folded onto one line** — `proseUnitsOf`, exported beside them and **imported
  by** `lib/pipeline/DenseIndex.ts` together with `bulletTextOf`, so a dense part and a key point are
  one unit rather than two copies of a rule that had already drifted — made on
  projection only, since the field itself is stored losslessly. A `1.` or `1)` opens a bullet as
  surely as `- ` does (two digits at most, so a wrapped line opening `2024.` stays a continuation):
  read as prose, an ordered list was one dense vector and one `AnchoredKeyPoint` holding every anchor
  in it. The fold happens **before** anything is stripped, which is what makes a continuation line
  part of its own sentence — and reverses, deliberately, what `HORIZONTAL_GAP` used to say about a
  wrap; two *units* are still two statements. Neither reads a retired field, so an object that
  still holds one renders as if it did not. Headings and
  labels are always English; see the rule below. What a card contributes to the search index got
  **smaller** when the graph was removed: entity descriptions and relation connections used to be
  folded into the searchable text and are not written any more. Folding that prose forward into
  `keyPoints` was rejected rather than overlooked — it would be the tool authoring an
  interpretation, which this repository's invariants forbid outright. It got smaller again in the
  other sense with `quality`: the newest *rendered* section is the one section deliberately kept out
  of the searchable text, so adding a section here is not by itself a reason to index it.
- `lib/knowledge/card/CardAnchorCitations.ts` — how a card cites a numbered anchor, in one place:
  `numberedAnchorCitationsIn`, `resolvedAnchorCitationsIn`, `withoutAnchorCitations`,
  `anchorsCitedIn`, `CitedUnitUniverse`. The pattern and its unit
  table were `NUMBERED_CITATION` in `lib/knowledge/lint/Lint.ts` until 2026-09-16 and came down here
  when a second and a third reader arrived — `searchableTextOf` strips the citations on the way into
  the index and `anchoredKeyPointsOf` names what a matched key point cites. **Import-free**, which
  is what lets the lint, the renderer and the index reach it without reaching each other, and it
  builds its regex per call: a `/g` instance carries `lastIndex`, and three callers in three layers
  is the shape that bug hides in. Two deliberate limits, both written in the module: `p.` is absent,
  because it also introduces wiki page ids, and sheet citations are not here at all — a sheet's name
  is the document's own word and the lint's pattern sweeps up the four words after it, so stripping
  one would delete prose and labelling one would produce a sentence rather than a place.
  **The three readers recognise the same characters and then part company on one question**, and the
  split is the whole point of there being two entry points. The lint *reports*, so it reads
  `numberedAnchorCitationsIn` — every match the pattern admits — and a citation the document cannot
  support is exactly what it exists to raise. The index and the hit *delete and assert*, so they read
  `resolvedAnchorCitationsIn`, which keeps only what resolves in the document's own anchor universe
  (`lib/content/extraction/Anchors.ts`, typed structurally here so the module still imports nothing);
  `null` for a universe means "no document in hand" and is bounded at three digits, because
  `"begroting pagina's 2024 vastgesteld"` had its year deleted as a page number — a **fallback that
  is unreachable in production** and documented as such: `lib/knowledge/search/Bm25.ts` and
  `lib/tooling/dev/RetrievalEval.ts` each record every document's universe while its text is open and
  pass a resolves-nothing universe for a card whose source their walk never reached, so only a spec
  passes `null`. A citation also never spans a line break (`HORIZONTAL_GAP`), and since 2026-09-16
  every reader on the index path hands over one **folded** `proseUnitsOf` unit, so a wrap inside a
  sentence is a space by the time the pattern reads it and a boundary between two units is the
  newline the gap refuses to cross. That closed the disagreement the gap was written for: the chunk
  used to be stripped over the whole `keyPoints` field while `anchoredKeyPointsOf` stripped one key
  point at a time, so a citation crossing a newline was visible to one pass and not the other, and
  `12` became a token of a key point that its own chunk did not hold. The lint still scans the
  rendered card whole, so it sees no citation inside a wrap where the index now does — safe in that
  one direction only, because what the index deletes is by construction a citation that *resolves*,
  and a resolving citation is one the lint would have passed in silence.
- `lib/knowledge/card/CardFiles.ts` — the one walk of the summaries tree. It deliberately imports
  nothing but the paths and `toPosixPath`, which is what lets every card-reading module use it without a cycle.
- `lib/knowledge/card/MissingCards.ts` — `collectMissingCards`, `findUnreadableCards`, `MissingCards`,
  `UnreadableCards`: which in-scope documents need a card — the one rule behind `vkb new`'s
  "Documents needing a card", `vkb status`'s "without a card" and the count `INDEX.md`, `vkb index`
  and `vkb sync` state. It came down from `cli/worklist/WorklistRecords.ts` because
  `lib/publish/catalog/KbIndex.ts` may not import `cli/` and had counted by a rule of its own, one
  off. It also knows the one case where a document absent from `collectCards`'s map is **not**
  uncarded: a card file that will not load, found by difference against the walk and attributed to a
  document by the `sources` its raw JSON states, or else by the canonical path it sits at. That
  document is left out of the list — it is `card-unreadable`, counted once — and the unreadable
  cards are returned beside it, because `checkScaffoldPreconditions` scaffolds nothing while one
  exists and every reason for a missing card has to say so. Image consent and reading state come from
  `lib/content/extraction/ImageReading.ts`, one layer down.
- `lib/knowledge/card/CardFixtures.ts` — `testCard` and `writeTestCardSync`. Test-only, and beside
  the code it makes testable rather than in a tree the type-checker would have to be told about.
- `lib/knowledge/card/Card.confidential.spec.ts` — `vkb card fill` and the confidentiality marker,
  through the spawned CLI.
- `lib/knowledge/card/Card.deletedSource.spec.ts` — what `vkb sync` removes once a card's documents
  have all left, and mostly what it must **not** touch: a bundled card keeping one live source, a
  card naming no source at all, a document whose name merely starts the same way, and a symlink
  standing where a rendering should be. The rule it amends is stated at sync's scaffold pass —
  cards are retired through their Status field, never by deleting the file — and neither half of
  that rule holds for a deleted document, because the scaffold loop reads `activeDocuments` so
  nothing recreates the card, and there is no reading still owed. `deletedDocumentsNoCardNames` is
  pinned here too: a document no remaining card names is named, one a remaining card names is not,
  and the match is after NFC normalisation. The hold is sync's, and is pinned through the real binary
  in `cli/sync/SyncCommand.possibleMove.spec.ts` — the old card and extraction stay, search serves
  neither, `vkb card move` adopts the card, and the next sync after `vkb new --done` removes the old
  folder — and in `cli/sync/SyncCommand.deletionHold.spec.ts`, for what that pair did not cover: a
  deletion nothing pairs, one synced a run before its new counterpart, an unfilled scaffold that must
  not be held, a held card another document then moves onto, one name in two Unicode compositions
  and in two cases, an index an earlier vkb left, and `vkb context` — and, from the hold's second
  review, a card moved onto a document that is then deleted (the checkpoint must still close), a
  rename away beside a new document under the other composition (the moved card stays current), a
  case-only move + edit keeping its picture descriptions and predecessor, and a parent folder renamed
  by case whose document stays searchable under its new name.
- `lib/knowledge/card/Card.sharedFolder.spec.ts` — `documentsSharingAnExtractionFolderWith`, made
  deterministic with a symlink: two names for one folder are matched, and neither a name for a
  folder of its own nor one with none. Which names a filesystem folds is that filesystem's rule, so a
  fixture built on case or composition would prove nothing on the others; a symlink is a second name
  for one directory everywhere, which is exactly the question asked. The case-only move through the
  binary, on a filesystem that folds case, is in the deletion-hold suite above.
- `lib/knowledge/card/Card.renameMigration.spec.ts` — `migrateCardForRename` against the one card it
  may replace: a scaffold for **another** document at the target is a collision and survives, the
  renamed document's own scaffold at the target is replaced, and its own scaffold written beside a
  card already at the target — the same-category, same-basename move — is removed rather than left
  as a second card naming one document.
- `lib/knowledge/card/CardSchema.guide.spec.ts` — pins `skill/card-guide.md` against the schema, so
  the manual an agent reads and the fields the tool accepts cannot drift.
- `lib/knowledge/card/CardSchema.images.spec.ts` — what is **left** of the `images` map: a card that
  still states one validating, because the key is dropped unjudged rather than checked, and
  `withoutImageReferences` over prose. The stripper is tested on prose rather than on ids because
  its only real obligation is to leave everything it is not looking at exactly where it was — a
  character too many would surface only as a corpus-scale ranking change. The section renderer's own
  suite went with the field: there is no `Images` section to order, place or omit any more.
- `lib/knowledge/card/CardSchema.problemMessages.spec.ts` — that a card problem names the field and
  what is wrong and quotes none of the card: every judged leaf holding a wrong value, an object-valued
  field holding a string, a value that is not a card at all and a date range that runs backwards are
  all refused without their text, and so is the error `loadCard` throws — the text the lint and the
  worklist print.
- `lib/knowledge/card/CardSchema.quality.spec.ts` — `quality`'s validation, and first of all that a
  card written before the field existed still loads: absent and null both return before the strict
  half runs, the shape `images` used while it was live. The range is the rest of it — a number
  outside `[0, 1]` is a different *scale* rather than a stronger opinion, and `NaN` passes a bare
  comparison in one direction.
- `lib/knowledge/card/CardRender.quality.spec.ts` — the `Quality estimate` section, and the absence
  that is the field's contract: the number is never rendered without the words saying whose estimate
  it is, and `searchableTextOf` carries neither it nor a word of its basis, so a card is
  byte-identical in the index whether or not anybody estimated it.
- `lib/knowledge/card/CardIo.spec.ts` — the schema v1 → v2 crossing, **on the bytes**: a v1 file
  carrying all nine retired fields — the eight v1 had plus the `images` map a v2 card really wrote,
  which is what an upgrade day meets on a live corpus — each holding a value the v1 validator itself
  refused, loads as v2 with none of them, and once saved holds none of them while `quality` is untouched.
  The two strips are pinned separately as well as together — with both in place a round trip passes
  if either is removed, so only a case of its own can say which went — plus a key this build neither
  declares nor has retired surviving `saveCard` (the list is explicit on purpose), a card from a newer
  schema refused by both functions with nothing written, a `schemaVersion` no vkb ever wrote (0, −1,
  1.5) refused by both with the field path rather than stamped current, and no retired name being a
  live field. A `sourceVersion` no manifest ever held (`0`, a negative, a fraction) makes the card
  unreadable and is refused by `saveCard`, while `"adopted"`, a real version and `null` load as
  written; a save replaces the file by rename rather than truncating it; and a card that is not
  valid JSON is reported by its path and not one word of its prose. The four names schema v3 retired
  get a block of their own, **one case per name** — two of them are subfields, and one assertion over
  the whole card would pass with three of the four still coming through — plus the control that a
  subfield strip leaves the caller's own object alone, and that no retired pair names a subfield the
  schema still declares.
  In-process: `CardIo.ts` resolves no working directory.
- `lib/knowledge/card/CardRender.anchors.spec.ts` — the anchor citations, on both sides at once:
  `searchableTextOf` hands the tokenizer no unit word and no cited number **and** `renderCardMarkdown`
  still writes every one of them, which is the half that matters — a strip reaching the renderer would
  silence the lint's whole citation check without failing anything. Plus the recogniser's own limits
  (a spelling the unit table declines, a sheet, a range short and long), the newline the stripper must
  not swallow (it joins two bullets, which BM25 shrugs off and the dense parts do not), and
  `anchoredKeyPointsOf`'s split and its reading being taken from the card rather than from the
  stripped text beside it — the one way that function can silently answer nothing.
  And the document as an argument, which is the other half of the file: a citation of a deck the card
  merely names keeps its words and names no anchor, a unit the document does not have is not a
  citation of it, a range is judged on its far end, a four-digit year is never a unit number with no
  document in hand, a citation never reads across a line break — and the invariant the docstring
  claims, that every token of a key point is a token of its chunk, asserted across a blank line.
- `lib/knowledge/card/CardRender.spec.ts` — what `renderCardMarkdown` and `searchableTextOf` no
  longer read. On a card object carrying all seven retired prose fields, each with a marker no live
  field contains, neither function emits one. Nothing in either would notice a retired name being read
  again — the sections are a handful of lines and the searchable parts a three-name array — so the
  absence is asserted rather than trusted. It also pins the source-version stamp: an adopted card
  says `adopted`, as its file does, never the in-memory `0`; a stamped card states its version and an
  unstamped one no stamp at all.
- There is **no date-grammar spec** in this folder any more, and this line is here so nobody writes
  one: the suite went with the grammar when schema v3 retired `date.value`, so there is no date to
  parse and nothing to refuse a card over. It had already come down from a shared leaf once, with the
  module, which is why it looks like something that ought to exist. What it pinned — four-digit year
  padding (string order is chronological order only with it), proleptic-Gregorian arithmetic rather
  than `Date` (whose constructors remap years 0–99 onto 1900–1999), `..` alone being malformed rather
  than absent, and two tolerances whose removal would newly refuse cards on disk — is named here only
  so a reader meeting the history knows what left, not as work owed.

### `lib/knowledge/search/` — BM25 over the corpus

- `lib/knowledge/search/Bm25.ts` — the whole index: `buildIndex`, `loadIndex`, `search`,
  `searchMany`, `scoreQuery`, `queryTokensFor`, `searchIndexIsStale`, `statisticsLanguageOf`,
  `DEFAULT_SEARCH_RESULT_LIMIT`, `reliabilityWeightFor`, `hitFromChunk`, `mergedKeyPointAnchorsOf`,
  `SearchManyOptions`,
  `languagesPerQueryOf`, `reservedDocumentsPerLanguage`, `capChunksPerDocumentKeepingReserved`,
  `DOCUMENTS_RESERVED_PER_LANGUAGE`, index format **v23**.
  The extraction walk records each document's **anchor universe** as it goes
  (`anchorUniverseOfExtraction`, over the same `text.txt` the lint reads) and the card walk hands it
  to `searchableTextOf` and `anchoredKeyPointsOf`: a citation is stripped from a card's chunk, and
  named on its hit, only where it names a unit *that* document has. A document this walk never
  reached offers none, which is not the same answer as `null` and deletes nothing. That map is keyed
  and read through **`anchorUniverseKeyOf`** (`lib/content/extraction/Anchors.ts`), the card lint's
  own spelling rule, because the walk spells a path as the filesystem listed it and a card's
  `sources` spells it as somebody wrote it: keyed as written, a card naming `finance/deck.pptx` for a
  document walked as `Finance/Deck.pptx` resolved to nothing — every citation left in the chunk and
  no anchor on the hit, indistinguishable from a card that cites nothing.
  **v23 is a card chunk, twice over.** Its *text* no longer carries the anchors its key points cite
  — `searchableTextOf` strips them, so `slide`, `dia` and a bare page number stop being tokens of
  the chunk weighted 2.5 — and the chunk carries `anchoredKeyPoints` instead: per key point that
  cites one, the anchors and that point's own tokens, and never its prose. `hitFromChunk` takes the
  query tokens that scored on the chunk and answers `Hit.matchedKeyPointAnchors`, so a hit that
  matched a card names where to open the document while still showing no word of the card. **The
  bump is the only thing that could order the rebuild**: the strip moves no file's mtime, so
  `searchIndexIsStale` sees a corpus that has not changed. A fused hit merges the field across the
  lists it was drawn from (`mergedKeyPointAnchorsOf`, shared with
  `lib/knowledge/search/Hybrid.ts`): it is the one field of a hit that differs between its
  appearances, since two phrasings can match two different key points and the dense side matches
  none.
  **One population, one set of statistics** —
  extractions and the summary cards written about them are counted together, so every score means
  the same thing and `--top N` is the N best. `search()` returns `{documents, documentMatchCount,
  expansions}`, with no allocation of any kind. **The argument for that is in the module, not
  here**: read the comment at `ChunkLanguage` before proposing any second population, because it
  generalises and every proposal so far has read it as a fact about Dutch. Two populations have now
  been tried and withdrawn — one by language, one of graph entities — and the second one's removal
  is what took `ChunkCollection`, `IndexedChunk.collection`, `statisticsPerGroup` and
  `Hit.collection` with it. That format was **17 rather than 16 because two lines of
  development each reached 16**: one because every chunk gained its `ordinal`, one because the
  collection went away, so neither 16 described what the merged reader expected and a v16 index from
  either of them read as **absent** through `loadIndex` — which is how every caller comes to
  rebuild it without any of them knowing a format changed.
  Three things arrived with v19 and they are one change. Every chunk records **`textSha256`**, the
  digest of the text it was tokenized from — the index keeps term frequencies and throws the text
  away, so without it nothing downstream can ask whether a chunk still *says* what it said, and a key
  is not an answer to that: a card edited under the unchanged key `doc#card#0` is a different chunk
  with the same name. `buildIndex(options?)` gains **`onChunks`**, a sink called once after the write
  with every chunk as an `EnumeratedChunk` — the indexed chunk plus its text — so a second derived
  artifact takes the corpus from the builder rather than walking `_extracted/` and the summaries tree
  again with its own copy of the label filters, the NFC rule and the bundled-card source rule — and,
  since 2026-09-15, the manifest's deletions and the unfilled-card rule, which the dense store
  therefore follows without a line of its own. Neither an indexed nor an enumerated chunk carries a
  `card` path any more: every extraction chunk used to name the card written about its document,
  nothing read it, and it put a card path per chunk into `bm25.json`. No format bump — an older index
  still carrying it reads exactly as before, since no reader ever looked. And
  `scoreQuery` is **exported**, unchanged, for the same reason `capChunksPerDocument` is: a ranking
  that fuses BM25 with another ranker is built from the pieces `searchMany` is built from, or it is a
  second scoring implementation. The read phase itself did not move — every rule in it documents a
  bug it once caused. The file is written through `lib/platform/AtomicFile.ts`: a truncated
  `bm25.json` is not a smaller index, it is an index every reader treats as **absent** and rebuilds
  in place.
  **v18 is the card `images` field's own bump**, one number below: it gives an image chunk its
  per-chunk `image` id, and the digest above was written as a second 18 on a branch that could not
  see it. Both are additive fields on `IndexedChunk`, and the two were kept as **two numbers**
  rather than folded into one — v17 exists precisely because two lines of development each reached
  16 without knowing about the other, and the lesson of it is that a number naming two shapes names
  neither. v18 is `image` alone; v19 is `image` and `textSha256` together.
  **v20 is source reliability** (`docs/design/source-reliability.md`). Every chunk carries
  `reliability`, the rating `lib/corpus/SourceLabels.ts` resolves for its document, stamped once per
  document by `buildIndex` out of the `labels.json` it already has open — and **`weight` is
  unchanged**, 2.5 for a card and 1 for text and image chunks, because the rule acts on the rank and
  never on a score. A card chunk carries the rating of `primarySource`, the
  document it is indexed under, so a hit, its card and `vkb doc` cannot disagree; the minimum over
  a bundled card's sources was rejected for giving one card three answers. `Hit` gains the field and
  `scoreQuery` copies it through, its arithmetic untouched. The version gate is the whole migration,
  and `loadIndex` additionally refuses a file claiming 20 whose first chunk states no numeric
  rating — the `stopwords` guard's reasoning and its quietest case: `multiplierOf` clamps a
  non-finite value to **1**, so such an index does not fail to rank, it ranks everything as fully
  trusted while a corpus in `opt-in` sees none of the ratings it was built on.
  **v21 labels a hit and moves nothing** — `main`'s v21, and one of the two that number names. Every chunk of a document carries that document's card
  `status` (the card `cardOfDoc` keeps) and `confidential` (any card naming the document says so, or
  for an uncarded document its filename matches a `confidential_markers` entry through
  `confidentialMarkersIn` in `lib/knowledge/card/Card.ts`), stamped by `buildIndex` exactly as the
  rating is; no score and no fusion reads either. It is the v15 case again — absence would read as
  "no card" and "not confidential", so a v20 index would present every confidential document as
  open — and the version gate rebuilds rather than serve a label absence forged. The markers are a
  config setting and the stamp is read off them, so the index also records
  `confidentialMarkersFingerprint` — the configured list hashed **as written**, since normalising it
  would be a second copy of `confidentialMarkersIn`'s matching rule — and `searchIndexIsStale` reads
  a mismatch as stale before it walks a card, so `vkb search` and `vkb coverage` rebuild after a
  marker edit rather than printing an uncarded document open. `loadIndex` refuses a current-format
  file without it, as it refuses one without the labels fingerprint.
  **Every hit is built by one exported `hitFromChunk`**, for `scoreQuery` and for
  `lib/knowledge/search/Hybrid.ts` alike. There were two object literals, and the dense-only one was
  written before `image` existed and never learned it, so a picture description found by meaning
  alone was served with an extraction's face. A field a hit carries is added there once. It also
  carries the card rule: **a card chunk's snippet is empty on every path**, because an agent reads a
  card only through search and card prose can mislead one — the chunk keeps its 2.5 weight, so a card
  that matched still places its document, and the command says `(matched on its summary)`. An
  unfilled card (`isStubCard`: `purpose` or `keyPoints` still empty) stamps its document's status and
  confidentiality and contributes **no chunk** — its only text is the title, usually the filename,
  which at that weight outranked the document's own text for its own name and came back
  `(matched on its summary)` for a card with no summary in it. No hit
  carries a card path; `vkb open`'s Search tab finds a hit's card in its own catalog.
  **Language-tagged phrasings reserve each language's best documents through the cut.** Rank fusion
  rewards agreement — a document two phrasings both place twelfth scores 2/72, the best document only
  one phrasing reaches 1/61 — so on a corpus half Dutch and half English, the documents only one
  language reaches are cut exactly when twelve documents match both, which is where cross-language
  recall was the point of asking twice. `reservedDocumentsPerLanguage` fuses each language's own lists
  (both rankers, wherever the fusion has a dense side) with the **same** `weightOf`, so the reservation acts after the
  rating has, and keeps each language's top `DOCUMENTS_RESERVED_PER_LANGUAGE` — 3, **untuned**, named
  in the deliverable-shaped retrieval entry of `docs/backlog.md` beside the card's 2.5 — interleaved
  language by language. `capChunksPerDocumentKeepingReserved` **starts from the plain fused cut and
  secures its first hit**; walking the reservations in that interleaved order, one already in the cut
  is secured where it stands and one missing from it takes the place of the lowest-ranked entry
  nothing secures, until every place is. So a reservation keeps a document from being cut and never
  evicts the fused first: it shipped filling the reserved places first, and with English [E, F, E2]
  and Dutch [N, F, N2] answered `--top 1` with E and `--top 2` with E and N — a rank no fusion
  produced, without the F both languages agreed on. Results stay in fused order. A language is reserved only against a
  phrasing that does not carry it, so one language asked several ways ranks as untagged phrasings do,
  and untagged `--also` is unchanged. `languagesPerQueryOf` and each hit's `matchedLanguages` are
  always present, empty when nothing was tagged, which is what keeps the `--json` key sets equal.
  **Where the reorder sits is the part to get right.** `search` selects through `rankOneQuery`: cap
  per document over the whole scored list, reorder by `m / (k + rank)`, and cut to the limit **last**
  — applied before the reorder, the limit would shuffle twelve rows it had already chosen and a
  five-star document at position 13 could never enter a `--top 12`. `searchMany`'s single-query path
  calls the same function rather than restating it, because its promise is "one query is `search`
  with `matchedQueries` added"; its several-query path passes the same `weightOf` to the fusion and
  leaves the **per-query lists unweighted**, since a rating belongs to the item and applying it per
  list would apply it once per phrasing. `reliabilityWeightFor` is the one place a rating becomes
  that number, exported so `lib/knowledge/search/Hybrid.ts` uses it rather than a second copy, and
  `SearchOptions.reliabilityWeighting` switches it off — declared there rather than on the hybrid
  options because `hybridSearch` answers through `searchMany` whenever there is no dense side, and a
  flag the lexical path could not read would stop working exactly when hybrid degraded.
  **v21 is the join** (`docs/design/picture-descriptions.md`) — the picture branch's v21, the other
  of the two. `buildIndex` cuts
  `fullTextStructureOf(relpath)` instead of `text.txt`, so the population gains one chunk per fenced
  block of `full.txt` — a reviewer's comment, a chart's plotted values, a tracked deletion, a PDF's
  links and outline, a Word document's headers and footers, and a picture description — each under
  the anchor of the unit it sits on and at **weight 1**, the grain of the extraction chunk beside it.
  Three things about it are easy to get backwards. It takes the **structure** rather than re-parsing
  the rendered file: the join produces the blocks and the text from one function, so the two cannot
  disagree, and a parser would have to guess at a body line beginning `[[`, which a comment or a
  description may contain. The `image` field **keeps its name and changes what it names** — a v20
  chunk carried a card `images` entry id, a v21 chunk carries the picture's own twelve-hex label —
  which is exactly the kind of change a format number exists for, since nothing in the file
  distinguishes the two. And **fence lines never reach the tokenizer**, because a block's `text` is
  its body alone: `picture`, `chart`, `crop`, `ornament`, `verified` and the label are English
  scaffolding that would each carry a high IDF in a Dutch corpus, which is the `kind`-in-a-Dutch-corpus
  rule one format over, now answered by the shape rather than by a special case.
  `SearchOptions.excludeImageChunks` arrives with it: false by default, true for
  `lib/publish/copilot/Brief.ts` and nothing else, applied in `scoreQuery` so `search`, `searchMany`
  and the lexical half of `hybridSearch` honour it from one line. It drops the chunk **before** the
  arithmetic, so an excluded document is not counted in `documentMatchCount` either — a pack naming
  a document it selected nothing from would be the same leak one step removed.
  **v22 is the two v21s meeting.** Both entries above are real and neither is the other's: one line
  of development stamped the card `status` and `confidential` on every chunk and recorded
  `confidentialMarkersFingerprint` beside them, the other cut the index from the join and made
  `image` a picture label. Neither 21 describes the merged shape, and `CLAUDE.md` already says what
  that makes it — a second line of development reaching the same number is a collision, not a merge
  — so the shape carrying every field of both is **22**, and an index calling itself 21 is rebuilt
  rather than answered out of whichever branch wrote it. The two entries are kept rather than folded
  into one for v17's reason: a number has to stay readable as a claim about a shape, and a reader
  holding one of those files needs to find its own described rather than a merge that skipped it.
  `SearchOptions.fallbacks` is the one option a *reader* never
  wants: false leaves a query at its literals plus the glossary table, and exists because
  `vkb acronym` counts occurrences of a term rather than ranking documents — a suffix strip finding
  `report` for `reporting` turns "the corpus has never written this word" into an occurrence of
  another one, and the skill writes a glossary row on that answer.
- `lib/knowledge/search/Hybrid.ts` — the ranking `vkb search` prints, fused by default since
  2026-09-17: dense retrieval as **one more ranked
  list**, not a second scoring system. `hybridSearch`, `densePortFor`, `Ranker`, `HybridFallback`,
  `HybridHit`, `HybridSearchResults`, `DensePort`. Built out of `scoreQuery`,
  `capChunksPerDocument` and `RankFusionUtil` — the pieces `searchMany` is made of — so **without a
  dense side it calls `searchMany` and adds one field**, `matchedRankers: ['bm25']`, and
  `vkb search --lexical` — the un-flagged command until that date — is byte-identical to what it
  printed before this module existed. With one,
  every phrasing contributes two lists at the same depth: its BM25 ranking, expansion and all, and
  the dense ranking of the phrasing *as written* — expansion is a BM25 device for the vocabulary
  mismatch a lexical index has, and a model that already places `klantreis` beside `customer
  journey` needs no glossary spelling appended to the sentence it embeds. `embeddingOnly` is that
  dense list **on its own** — `vkb search --embedding-only`: the BM25 lists left out, BM25 never
  scored (so `expansionsPerQuery` is empty per phrasing), `ranking: 'dense'`, every hit
  `matchedRankers: ['dense']`, and everything after the lists unchanged — a diagnostic for reading
  the two rankers apart. With no dense side it still answers lexically and names the fallback; it is
  `cli/search/SearchCommand.ts` that refuses that answer at exit 1, because "only" was asked for.
  Four things about it are easy to get backwards. **The dense list is never cut to the BM25 list's
  length** — that bounds the strangers dense retrieval introduces and deletes the whole case for it,
  since a query whose
  lexical answer is short is precisely the query BM25 could not answer; rank fusion already bounds
  them, because a dense-only hit at rank 40 scores 1/100 against 1/61 + 1/90 for an agreed one.
  **All the phrasings are embedded in one call**, before the first list is built. It was one call per
  phrasing, on the argument that a batch would make one phrasing's failure everybody's — which is
  true and costs nothing, since the fallback is the whole lexical answer either way and a ranking
  fused from *some* of the phrasings' dense lists is the answer nobody can read. What it did cost is
  a *model load* per `--also`: with no `vkb embed serve` or `vkb open` holding the model,
  `embedderFor` starts and kills its own
  llama-server per call.
  **`matchedKeyPointAnchors` is merged across the lists a hit was drawn from**, through
  `mergedKeyPointAnchorsOf` in `lib/knowledge/search/Bm25.ts` — the one field of a hit that differs
  between its appearances, since the dense list's copy of a card hit names no key point at all and a
  fusion keeps whichever appearance it saw first. `searchMany` merges by the same function.
  **The per-document cap runs after the fusion and not before it**, unlike `searchMany`'s per-list
  cap, which exists to make a list's positions the ones a reader of that one query would have seen —
  a dense ranking has no reader-visible form to agree with, so what a document may occupy is bounded
  once, over both rankers. And **`densePortFor` never builds anything**: a store that is absent or
  stale is a `HybridFallback` and a lexical answer, never a rebuild, because a search never writes.
  The fallback reasons are separate rather than one "unavailable" because their remedies are
  three different commands, and `store-missing` is told apart from `store-stale` by
  `denseStoreStateFor` in `lib/knowledge/search/DenseIndexFile.ts` — the one bit recovered from a
  loader that deliberately refuses to say why it answered null. That was a private helper *here*
  until 2026-09-09, which is exactly how the served handler of `vkb serve` (now `vkb open`'s) came to hard-code
  `store-missing` for every store it could not use: a distinction a second reader cannot reach is a
  distinction that second reader invents.
  **Source reliability reaches it in one line**: the fusion is handed `reliabilityWeightFor(options)`
  and `hitFromChunk` in `Bm25.ts` copies the chunk's rating, which is the whole of it — it replaced a
  local `hitFromIndexedChunk` whose literal had silently dropped `image`. **`queryLanguages`** tags
  each phrasing with the language it was asked in; the dense lists carry their phrasing's tags into
  `reservedDocumentsPerLanguage` like the BM25 ones, and deduplicating phrasings merges their
  languages rather than keeping the first — and keeps **every distinct `denseQueryTextOverride`
  text** its positions carried, one dense list each beside the phrasing's single BM25 list, where
  until 2026-09-11 it kept the first text and silently dropped the rest. The **dense list is
  built unweighted** — `denseNeighbours`, `DensePort` and `DenseNeighbour` know no such field and no
  similarity is ever multiplied by one — so the model's ranking is what fuses and the rating acts on
  it at the same point and by the same arithmetic as on the BM25 list. That is the half a score-side
  rule could not have: scaling a cosine by 0.5 lands a hit below every unrated candidate in a band
  0.2 wide, which is a deletion rather than a demotion. The `reliabilityWeighting` option a caller
  sets here is `SearchOptions`', and both paths honour it — the fused one through the `weightOf`,
  the lexical one through the `searchMany` it delegates to.
- `lib/knowledge/search/Hybrid.spec.ts` — an in-memory index and a fake `DensePort`: the no-port
  path asserted against `searchMany` **itself** rather than against a transcription of it, the tie
  order on `doc#anchor#ordinal`, a dense-only hit carrying no `score` and every field a lexical hit
  carries, equal depths, the cap after fusion, the category filter reaching the scan rather than its
  result, **one** `embedQueries` call carrying every `--also` phrasing while each phrasing still gets
  its own dense list, a failed batch taking the whole answer lexical, every fallback reason still
  answering, and `denseQueryTextOverride` — the one option whose only caller is `Coverage.ts` —
  including one lexical query given two different texts, fused with both dense lists and with its
  BM25 list once, which the order of three documents is built to tell apart from twice. Plus
  the rating: a fused hit demoted by one while the dense call's depth and query are unchanged, a
  **dense-only** hit demoted by exactly the same rule as a lexical one, and
  `reliabilityWeighting: false` restoring the unweighted order on both the fused and the lexical
  path — the second on a fixture of its own, because in the first the rated document is BM25's
  *second* answer and a pin that cannot fail is not one. And what `hitFromChunk` and the languages
  brought: a dense-only hit built from its chunk exactly as a lexical hit is — picture, rating,
  status and confidentiality included — a card chunk reached by meaning alone quoting none of the
  card, a document only the Dutch phrasing reaches surviving twelve documents both reach on the
  fused path **and** on the lexical path it falls back to, the reservation reading each language's
  ranking after the rating has acted, a limit too small for every reservation keeping each
  language's best before either language's second, the fused first document kept at `--top` 1, 2
  and 3 on both paths while the reservations fill in behind it (the first two failed against the
  reserve-first rule), phrasings all in one language reserving nothing,
  one text given under both flags being one query carrying both, and a search naming no language
  ranking exactly as an untagged one while still stating the fields.
- `lib/knowledge/search/Coverage.ts` — `vkb coverage`: a draft read as a set of queries, and the
  corpus's answer to each. `coverageOf`, `CoverageRefusedError`, `CoverageOptions`,
  `CoverageCandidate`, `CoverageSection`, `CoverageReport`. It takes the draft **as a string** and
  opens no file, which is what makes "the draft is a query, never a source" a property of the
  module rather than a promise: every candidate is materialised out of the BM25 index, and the
  index has never held a document under `<output_dir>`. Four things about it are easy to get
  backwards. **The lexical query and the dense query are different texts** — BM25 is asked with the
  section's fifteen highest tf-idf terms, because four hundred words is a query about nothing in
  particular and, with the fallbacks left on, fifteen terms become forty; the dense side is asked
  with the section *as written*, because a bag of terms is the one shape a sentence model has
  nothing to say about. That difference is the whole reason `hybridSearch` grew
  `denseQueryTextOverride`. **The whole draft is embedded in one call**, before any section is
  searched, and the per-section searches read the vectors back through a memoising `DensePort` —
  `hybridSearch` embeds per query and coverage runs one search per section, so without it a
  fifty-section draft embeds fifty times and, with no `vkb embed serve` or `vkb open` holding the
  model, loads the model fifty
  times. **Candidates are deduplicated by document**, not by chunk: the question is which document
  was missed. And **`documentsNotNear` needs a category** — unscoped it names most of a
  250-document corpus on any draft — where membership is the depth-`depth` pool of either ranker
  and never a threshold. An embedding that fails is one verdict for the whole run rather than one
  per section, because a report whose sections were ranked two different ways is the one answer
  nobody can act on. And **the ranking here is reliability-blind**: it is the one caller in vkb that
  passes `reliabilityWeighting: false`, because a check for what a draft missed must not quietly
  demote a document somebody rated low out of the pool — every candidate carries `reliability`
  instead, for `cli/coverage/CoverageCommand.ts` to print, and nothing here says what it means.
  **A draft may come in one version per language** (`CoverageDraftVersion`), and the versions are
  read as one draft, because a corpus written half in each language answers a Dutch draft with its
  Dutch half. `DraftSegmentUtil.pairVersions` pairs them; each paired section is then one search
  carrying every version's phrasing, tagged with its language, plus — when two or more versions have
  text there — one search per version, which is that language's own ranking. Those per-version
  rankings feed `reservedDocumentsPerLanguage` in `lib/knowledge/search/Bm25.ts`, and they are the
  pools `documentsNotNear` unions, so a document only the Dutch text came near counts as near.
  **Candidates are the top `perSection` plus each language's reserved documents, so a section may
  list more than `perSection`** — deliberately not `capChunksPerDocumentKeepingReserved`, which would
  push out a document both languages agree on to make room for one only a single language reached.
  Citations are read per version and unioned: a citation in either language is a citation. Every
  version's text still goes into the **one** `embedQueries` call, the per-language searches reading
  the memo. Two versions whose top terms coincide are **one** lexical query in the section's search,
  and `hybridSearch` keeps both section texts as dense lists of their own; it kept the first until
  2026-09-11, so a document only the second text reached was pooled — near, to `--not-near` — and
  listed under no section. Two versions in one language are refused here with `CoverageRefusedError`, as is a
  skeleton mismatch. With one version the report is the single-draft report, byte for byte. A
  candidate carries `status`, `confidential` and `matchedLanguages` like a hit, and a candidate found
  through a card carries no snippet — the rule `hitFromChunk` states.
- `lib/knowledge/search/Coverage.spec.ts` — an in-memory index and a fake `DensePort`: the sections
  a draft is cut into, dedupe by document, `cited` read off the **whole** draft rather than the
  section a row appears under, a document whose basename is the start of a cited one staying an
  `UNCITED` candidate, both refusal ceilings, `documentsNotNear` present only under a
  category, the dense side receiving the section text, and one `embedQueries` call for every
  section together. The reliability case is a **refusal** and so needs the extra half every refusal
  needs: it proves through `search` on the same index that the rating is one an ordinary ranking
  *would* act on, and only then that coverage's own ranks did not move and every row states the
  number. The output-directory boundary is deliberately **not** here — this module opens
  no file, so only `cli/coverage/CoverageCommand.spec.ts` can assert it. The versions add their own
  cases: one version reporting byte for byte what a single draft reported before versions existed,
  and what versions add being exactly what one version implies; each section stating every version it
  paired; a document only the Dutch version reaches staying a candidate past the per-section cut; a
  citation made only in the Dutch version counting; every version of every section embedded in ONE
  call; `--not-near` counting a document only the Dutch version reached as near; two versions whose
  terms agree still listing a document only the second text's dense neighbours reach; and both refusals —
  headings that do not line up, named at the first difference, and two versions in one language.
- `lib/knowledge/search/util/DraftSegmentUtil.ts` — the busywork under `Coverage.ts`, as four pure
  functions over strings and one exported object: `segment` (blank-line paragraphs, the nearest
  Markdown heading carried, fenced code dropped, a paragraph under 200 characters merged into the
  **next** one under the same heading — forward, because a short lead-in belongs with what it
  introduces, and stopping at a heading, because that is what makes an outline of bullets one
  section per heading. "The same heading" is the same heading **position**: it compared heading
  *text* until 2026-09-11, and so merged a short paragraph across two sibling headings that happened
  to share a title), `pairVersions` (one draft's versions paired by **heading skeleton** — whether
  text precedes the first heading, and the level of every heading — and **never by heading text**,
  because a translation's headings are exactly what two faithful versions do not share; a mismatch is
  refused with the first difference named rather than guessed across, since a pairing one heading
  off would search the Dutch "Risico's" with the English "Planning" as one section. Equal section
  counts under a heading pair by position, `pairing: 'section'`; unequal ones join that heading's text
  into one section per version, `'heading'` — expected rather than exceptional, because the
  short-paragraph merge goes by length and a translation is seldom exactly as long as its original),
  `citedDocuments` (a corpus-relative path, or a basename of at least six
  characters, case-insensitively, over the draft percent-decoded, composed to NFC and with `\` read
  as `/` — so a draft citing by *title* is not recognised, and every rule takes a false `UNCITED`,
  the cheap mistake, over a false `cited`, which deletes a row. A match the name **goes on past** at
  either end is part of a longer name and no citation — a letter, a digit or a combining mark against
  it in any script, or a hyphen or underscore with one of those beyond (`document-1-final`,
  `document-1_v2`): until 2026-09-15 it was a plain substring, and a draft citing
  `Folder 0/document-12.pdf` marked `Folder 1/document-1.pptx` cited and deleted its row. The same day
  found the basename accepting what the full-path check had just refused, so a basename now cites
  only when it holds a letter, is not written straight after a separator (`2025/Jaarplan.docx` is not
  `2024/Jaarplan.docx`), and is covered by no other document's name — the same basename, which makes
  a shared one cite neither, or a longer name around it (`Archive/Finance/Budget-2026.docx`). A dot
  stays a boundary, so `document-1.v2` reads as `document-1` unless the corpus holds a
  `document-1.v2`; that, and a unique basename that is also a word the draft uses, are the two false
  `cited` left, and the function's docblock names the second) and `topTermsByTfIdf` (a token no document holds is dropped, whatever its
  frequency in the draft: BM25 cannot score it, so carrying it spends one of fifteen slots on
  nothing). Its arithmetic is deliberately **not** `Bm25Util`'s and must not be made to match — this
  selects terms and that scores chunks, and a selector spelled like the scorer invites a reader to
  compare two numbers that mean different things. `lib/knowledge/search/util/DraftSegmentUtil.spec.ts`
  pins what a reader of a coverage report would notice if it moved — which passages became sections
  (the forward merge, the stop at a heading even when the next one repeats its title, fenced code
  dropped), which rows say `cited` (never a basename under the floor, never a title, never a name
  the draft goes on past — a dot excepted — in any script, never a basename two documents share, one
  written after a separator or one with no letter, never a name inside another document's longer
  one; and a percent-escaped, backslashed or decomposed path still citing), which terms ask
  the question, and the skeleton pairing with its three refusals; what the four are *used for* is
  `lib/knowledge/search/Coverage.spec.ts`.
- `cli/search/SearchCommand.json.spec.ts` — the `--json` contract, through the real binary, in the
  shape of `cli/worklist/NewCommand.json.spec.ts`: the top-level key set and the hit's key set, both
  in order, **identical plain, with `--en` and `--nl`, with `--hybrid` and with `--lexical`**. That
  is the claim worth
  pinning — `ranking`, `fallback`, `denseModel`, `denseOnlyDocumentCount`, `matchedRankers`,
  `languagesPerQuery` and `matchedLanguages` are present in a lexical, untagged answer too, so a
  consumer never has to read its own argv to know what shape it is holding. Since fusion became the
  default on 2026-09-17 the plain answer on a corpus with no `embedding_model` states
  `fallback: "disabled"` where it used to state `none`, and `--lexical` is the one way back to
  `none`: nothing was given up, because the model was left out on purpose. `status` and
  `confidential` stand where `card` stood — the card path no hit names any more — unconditional,
  `null` and `false` on a document with no card. It also pins the one rule about cards on the output a
  reader sees: a document found only through its card is named, and not one word of the card's
  key points reaches standard output in either rendering; and a status or confidentiality is printed
  beside a hit only when it says something.
- `lib/knowledge/search/ExpansionTableFile.ts` — `index/expansion.json`: `expansionFingerprintsFor`,
  `readExpansionTableIfCurrent`, `writeExpansionTable`, `removeExpansionTable`. Written through
  `lib/platform/AtomicFile.ts`, and this is the file where that matters most quietly: every reader
  here treats an unparseable table as **absent**, so a read landing inside a sync's rewrite is not an
  error anybody sees — it is a search that silently stops expanding. Read and write only;
  it parses no glossary, because compiling one is a **stage** and lives in
  `lib/pipeline/ExpansionTable.ts`. Its own file rather than a field of `bm25.json` because its
  trigger is different — the glossary's bytes and the index's stopword list, both hashed, never an
  mtime — so the table is neither recompiled on every index build nor left stale by a
  glossary-only edit. Every way of failing to answer "is it current?" answers **no**.
- `lib/knowledge/search/ExpansionTableFile.spec.ts` — that refusal, case by case: absent,
  unparseable, wrong version, wrong shape, and each fingerprint disagreeing on its own.
- `lib/knowledge/search/DenseIndexFile.ts` — `index/dense.json`, `index/dense.vec` and
  `index/dense.scale`: `denseStoreStateFor`, `readDenseIndexIfCurrent`, `readDenseManifest`,
  `writeDenseIndex`, `removeDenseIndex`, `denseNeighbours`, `denseIndexCoverage`, `DenseChunkRef`,
  `DenseIndex`, `DenseStoreState`, `DenseNeighbour`. The expansion table's module one artifact
  along, and it keeps that module's rules rather than inventing any: its own files because its trigger is its own (the configured model and
  the chunks' *text*, neither of which an index build decides), fingerprints that are hashes, and
  every way of failing to answer "is it current?" answering **no** without saying which way.
  Three files because the vectors are megabytes of binary — base64 inside the manifest would cost a
  parse of the whole store to read one row — and the **manifest is written last and deleted first**,
  so a crash between the writes reads as an absent store rather than as a manifest promising rows
  that are not there.
  `denseStoreStateFor` is the loader every *reporting* reader asks and answers `current` / `missing`
  / `stale`; `readDenseIndexIfCurrent` is the thin wrapper over it for the readers that only branch
  on "is there one". The `missing`-versus-`stale` bit is the manifest file's mere presence and
  nothing inside it — every other way of not being current is `stale`, because in all of them the
  corpus has had a store and the remedy is the same rebuild. It lives here rather than in a caller
  because more than one module asks it — `lib/knowledge/search/Hybrid.ts`, the served search in
  `cli/open/OpenCommand.ts` and the session's dense state in `cli/open/OpenOperations.ts` — and
  while it was private to the first, the served search reported `store-missing` for a store that was
  sitting right there.
  Two more things about it are easy to get backwards. What is compared is the set of
  **`(parent key, textSha256)` pairs**, not the key set: a card edited under the unchanged key
  `doc#card#0` is a different chunk with the same name, and that is the whole reason `textSha256`
  was added to the index format. And `denseNeighbours` **collapses parts onto their parent** and
  applies `keep` *before* the depth cut, because the index holds one chunk where the store holds
  several rows, and a filter after the cut would hand a fusion a list shorter than the depth it
  asked for without saying so.
- `lib/knowledge/search/DenseIndexFile.spec.ts` — that refusal, case by case, in
  `ExpansionTableFile.spec.ts`'s shape: absent, unparseable, wrong version, another model, another
  width, another labels fingerprint, another quantisation, a `.vec` truncated by one row, a manifest
  disagreeing with itself, and one chunk whose text moved under an unchanged key — plus the set
  comparison failing in **both** directions, since one direction alone passes half the stale stores
  there are.
- `lib/knowledge/search/util/VectorUtil.ts` — the dense store's arithmetic and nothing that knows
  what a corpus is: `normalise`, `quantiseInt8`, `dotInt8`, `topK`. One exported object, importing
  nothing, in `Bm25Util.ts`'s shape. **The one thing to read before touching it** is the two
  reciprocal scales: `quantiseInt8` returns the quantisation factor `127 / max|x|`, and
  `index/dense.scale` stores its reciprocal so a scan is one multiply per row rather than a divide.
  `VectorUtil.spec.ts` pins the relation as arithmetic, because a mix-up scales every score by the
  square of a row's magnitude and produces no wrong-looking number anywhere.
- `lib/knowledge/search/Bm25.language.spec.ts` — the stopword union across the languages present.
- `lib/knowledge/search/Bm25.stopwords.spec.ts` — the case-sensitive stopword decision.
- `lib/knowledge/search/Bm25.staleness.spec.ts` — when an index is behind the cards, and the
  boundary that decides it: a card whose mtime is *exactly* the index's read stamp reads as stale.
  The wiring cases settle a millisecond before every measurement and so pass just as well under an
  exclusive comparison; the boundary case forces the directories older and the card equal, which is
  the only shape that fails when `>=` becomes `>`. And a changed `confidential_markers`, across two
  processes because the config is read at module load: stale under new markers, current again under
  the ones it was built under, and a file with no markers fingerprint read as absent.
- `lib/knowledge/search/Bm25.matchCount.spec.ts` — `documentMatchCount` counts every matching
  document rather than the page returned, over a corpus of twenty against a limit of twelve. A
  fixture smaller than the limit makes the total and the page equal and cannot tell them apart.
- `lib/knowledge/search/Bm25.expansion.spec.ts` — what expansion does to `search`: that the weights
  reach the arithmetic, that the fallbacks are checked against the index's own vocabulary, and above
  all that a query needing no expansion scores exactly what it scored before the feature existed.
- `lib/knowledge/search/Bm25.fusion.spec.ts` — `searchMany`: one query changing nothing, several
  queries fused by rank, what a fused hit publishes — a `rank`,
  never a score — one phrasing asked twice counting once, the tie order (`doc#anchor#ordinal`
  ascending), and the depth each query's ranking is cut to before fusing. It also carries the
  **one-list reliability rule**, since `search` is here too: the reorder being the identity with
  every rating at 1 (the case every other fixture in this folder would pass without it), a 0-star
  document found first landing 62nd exactly as `ReliabilityWeightUtil`'s table says, the limit
  applied after the reorder rather than before, one query and several ranking a rated document
  alike, and `reliabilityWeighting: false` putting the unweighted order back.
  The suite that pinned the card `images` map's chunks went with the field: a described picture is
  still its own chunk at weight 1 under the anchor it sits on, and the kind is still kept out of the
  vocabulary, but both are now properties of a fenced block of the join rather than of a card entry,
  so the file below is where they are asserted.
- `lib/knowledge/search/Bm25.pictures.spec.ts` — the **current** format on what the **real** builder writes:
  one chunk per fenced block under the unit's anchor, the ordinals that keep three chunks under one
  anchor three distinct hits, a picture chunk carrying the twelve-hex label, and the three things
  that contribute **no** chunk — an ornament marker, a not-yet-described marker, and a description a
  verification pass rejected. Its other half is the **vocabulary**, which is the assertion that would
  otherwise fail silently: `picture`, `chart`, `crop`, `ornament`, `verified`, `vkb` and every label
  are absent from `documentFrequencies`, over a Dutch fixture whose prose deliberately writes none of
  those words, so the tokens can only be there if a fence line was tokenized. And
  `excludeImageChunks`, with the control first — the query is answered by a description chunk and by
  nothing else, so an exclusion that did nothing would fail rather than pass.
- `lib/knowledge/search/Bm25.ordinals.spec.ts` — the one thing the in-memory fixtures cannot pin:
  the ordinal the **real** `buildIndex` writes. Every other suite here assigns its own, so replacing
  the counter with a constant `0` failed nothing — this one builds a corpus on disk (a worksheet cut
  into two groups under one `sheet <name>` anchor) and runs the real builder over it in a spawned
  process, because `lib/platform/Paths.ts` resolves the working directory at module load.
- `lib/knowledge/search/Bm25.reliability.spec.ts` — the rating on what the **real** builder writes,
  in a spawned process for `Bm25.ordinals.spec.ts`'s reason. Every in-memory fixture in the fusion,
  hybrid and coverage suites stamps `reliability` itself, which is what lets them state the ranks
  they are about and is exactly why none of them can say whether `buildIndex` stamps anything: this
  one reads a real `.vkb/labels.json` and pins all three resolution routes (an exact entry beating
  the folder it sits in, a folder inherited by everything under it, the mode default), the card
  chunk carrying `primarySource`'s rating rather than the card's own path and a picture chunk
  carrying its document's, an unrated corpus
  at 1 on every chunk, `opt-in` at 0 on every unrated one, and the two `loadIndex` refusals — a v19
  file on the version gate, and a current-format file whose chunks state no rating.
- `lib/knowledge/search/Bm25.documentStamps.spec.ts` — `status` and `confidential` on what the
  **real** builder writes, in a spawned process for `Bm25.ordinals.spec.ts`'s reason, and on the card
  and picture chunks as well as the extraction chunks: the card chunk is pushed in a different loop
  and reaches its document only through `primarySource`, and a picture chunk is cut from the join's
  fenced blocks rather than by the chunker. Plus the two things that must not follow: a
  score identical with an `archived` or `confidential` card present, and a v20 index read as though
  it knew.
- `lib/knowledge/search/Bm25.cardAnchors.spec.ts` — the card chunk's anchors on what the **real**
  builder writes: no unit word and no cited number in its vocabulary (with the words that *are*
  about the document asserted present, since a strip that swallowed the bullet would pass the first
  half alone), `anchoredKeyPoints` pinned **by key** so a field carrying prose is caught by name,
  attribution per key point (one query naming one bullet's word, the other naming the other's, both
  together, and a bullet citing nothing), the empty field on an ordinary hit, and a v22 index read
  as absent — which fails if the format number was not moved. A **second** card is in that corpus,
  for the rule the first cannot show: a key point of a two-slide note citing slide 40 of a deck it
  merely names puts no anchor on the note's hit and loses no word from the note's chunk. Both cited
  numbers in the first card have two digits, deliberately — `MINIMUM_TOKEN_CHARS` is 2, so
  "the vocabulary does not contain `3`" is true of every index ever built and was asserted here for
  one commit.
- `lib/knowledge/search/Bm25.chunkDigests.spec.ts` — `textSha256` on what the **real** builder
  writes: present on every chunk, equal across two documents whose extracted text is byte-identical,
  different where the text differs, and a card chunk hashed as itself rather than as its document.
  Plus the other half of the same claim — a v18 index, digests stripped, reads as **absent** through
  `loadIndex`, because a digest a reader may find missing is not a digest: a consumer comparing
  against `undefined` reads "no disagreement" as "current".
- `lib/knowledge/search/Bm25.chunkSink.spec.ts` — `onChunks`: called once, the same chunks in
  `index.chunks` order with the same digests, and the digest is of the text it hands over — the one
  property nothing else can check, since the index keeps the digest and throws the text away. Two
  cases carry the rest: the worksheet cut in two under one anchor (a sink keyed on `doc` and `anchor`
  would collapse them), and an ignored document whose card is checked by asserting that **every**
  chunk belongs to the allowed document — a card whose sources are all ignored is indexed under its
  own path when it is not skipped, so looking for the ignored document's path finds nothing either
  way. It also pins that no enumerated chunk and no written chunk carries a `card` key.
- `lib/knowledge/search/Bm25.indexScope.spec.ts` — the two populations `buildIndex` leaves out that
  are not a label's doing: an unfilled card contributes no chunk and still stamps its document's
  status, and a document the manifest records as deleted is indexed nowhere, its text and its card
  alike — which is what makes sync's hold of a deletion safe. The skip composes a folder's name
  before it asks, so a folder spelled decomposed is skipped, and a live document whose composed name
  a deleted record also has is indexed. And a folder whose on-disk name is a deleted record's while a
  live document opens it — made deterministic with a symlink, which the walk does not descend — is
  indexed under the live document, while the held card of the deleted one stays out.
- `lib/knowledge/search/util/Bm25Util.ts` — the arithmetic, and nothing that knows what a corpus is:
  `BM25_K1`, `BM25_B`, `inverseDocumentFrequency`, `bm25TermScore`, `wholeCountOr`. It has no
  browser twin any more: the dashboard's hand copy, which it was spelled to match by eye, went with
  the page on 2026-09-11. `capChunksPerDocument` stayed in `Bm25.ts`: its cap
  of three chunks per document is a corpus measurement about how a rich deck crowds out the rest of
  the corpus rather than arithmetic, which is also why it is *exported* rather than a closure —
  `search` and `searchMany` both select through it and neither restates the number — and this
  file's whole claim is that it knows nothing about what a corpus is.
  `lib/knowledge/search/util/Bm25Util.spec.ts` pins the IDF smoothing at the two ends a real corpus
  reaches (a term in no document, a term in every one), the saturation and length terms, the two
  textbook constants, and `wholeCountOr` refusing a fraction, zero, a negative, `NaN` and `Infinity`.
- `lib/knowledge/search/util/QueryExpansionUtil.ts` — which extra tokens a query may carry and at
  what weight: `expandQueryTokens`, `suffixStrippedCandidate`, `compoundSplitCandidate`,
  `expansionKeyOf`, the weights and the thresholds. It was a shipped contract with the dashboard's
  browser copy until 2026-09-11; `vkb open`'s Search tab asks `GET /api/search` instead, so this is
  now the only implementation of its rules. Two things about it are easy to get backwards. **Phrase windows slide over the query as written and the
  literals are deduplicated only for scoring**: dedup moves words next to each other that nobody
  wrote next to each other, so `kosten en baten kosten overzicht` matched a key on `baten
  overzicht`. And **`GLOSSARY_WEIGHT` is the weight of a whole expansion**, divided across its tokens
  by `lib/pipeline/ExpansionTable.ts` and read back off `entry.weight` — per token, a three-token
  meaning outweighed the literal it came from.
  `lib/knowledge/search/util/QueryExpansionUtil.spec.ts` pins the phrase-window rule and the rest as
  the failures they prevent — the literal never demoted, no guess about a token the index already
  matches, a compound split only when no suffix was accepted — with no corpus, no index and no
  spawned process, because the module imports nothing.
- `lib/knowledge/search/util/RankFusionUtil.ts` — `RECIPROCAL_RANK_CONSTANT`,
  `reciprocalRankFusion` and `reorderSingleRankingByWeight`, the one way any ranking in vkb is
  ordered. It was a section of `QueryExpansionUtil.ts` and came out when the two carried different
  obligations — the dashboard's browser copy mirrored expansion token for token and fusion not at
  all, and one file made its own "the browser re-implements this" header false of half its contents.
  Nothing mirrors either since the page went on 2026-09-11; the split stands because they are two
  subjects, and a reader looking for one should not have to read past the other.
  **The weight belongs to the item.** The fusion takes an
  optional `weightOf(item) => number`, defaulting to 1 for everything — so every call that passes
  nothing gets the arithmetic and the order it got before the parameter existed — and an item at
  position `rank` of a list then contributes `weightOf(item) / (k + rank)`. Because a weight belongs
  to the *item* rather than to an appearance, a weighted fusion is the unweighted one with each
  item's fused sum scaled, which is what lets the rule be stated once for a fusion and for a single
  list. `reorderSingleRankingByWeight` is that single list — the case `search()` has, capped without
  limiting so that it can cut to the result limit after the reorder exactly as `rankOneQuery` in
  `lib/knowledge/search/Bm25.ts` does. The dashboard's browser copy of it, written out beside
  `BM25_K1` and `BM25_B`, went with the page on 2026-09-11. It is written as a delegation
  to the fusion over a one-element list of lists rather than as five lines of its own: the two must
  break ties identically, by `keyOf` ascending, and two implementations of one tie rule agree only
  until one of them is edited.
- `lib/knowledge/search/util/ReliabilityWeightUtil.ts` — `RELIABILITY_FLOOR` and `multiplierOf`,
  the whole of what a person's reliability rating does to a ranking:
  `RELIABILITY_FLOOR + (1 − RELIABILITY_FLOOR) · reliability`, clamped to `[0, 1]`, handed to the
  fusion as its `weightOf`. Three things about it are the design rather than the implementation.
  **The rule acts on the rank and never on a BM25 score** — scaling a score would make two queries'
  numbers mean two different things, which is the `ChunkLanguage` finding on a third axis — so a
  5-star document does not score more, it displaces a lower-rated one by a number of positions that
  is the same on every query and on every ranker. **The floor is a definition and must not become a
  config key**: it is what keeps a rating a re-ordering rather than a quiet exclusion, and a knob per
  corpus is a calibration this tool has nowhere to check. And **a non-finite reliability clamps to 1,
  not to 0** — an unrated document is the fully reliable one, so 1 is the value that changes nothing,
  and a `NaN` from a field a caller forgot to fill must never halve a hit's whole contribution while
  looking correct everywhere downstream. `ReliabilityWeightUtil.spec.ts` pins the floor, the exact 1
  at the top, monotonicity and both clamps; the displacement itself is pinned next door in
  `RankFusionUtil.spec.ts`, against this module rather than against a retyped `0.5`.

### `lib/knowledge/glossary/` — abbreviations, and the one file vkb writes for a person

- `lib/knowledge/glossary/Acronyms.ts` — reading the corpus glossary. Exported: `loadAcronyms`,
  `parseAcronymEntries`, `normalizeAcronymKey`, `lookupAcronym`. `variantsOf` is **private** and
  belongs in this list only as a warning — it is the rule the root `CLAUDE.md` records, that a
  multi-word cell must never be word-split, and it is private precisely so a caller cannot reach
  past `lookupAcronym` and re-derive the split for itself.
- `lib/knowledge/glossary/Glossary.ts` — `vkb glossary scan`. An assist, never an author: it reports
  candidates and writes nothing.
- `lib/knowledge/glossary/GlossaryWrite.ts` — `vkb glossary add`. The lock, the atomic replacement
  and the additive rule; see below, because all four of its counter-intuitive properties cost a
  review round each. The replacement's *mechanics* are not here any more: `writeGlossaryAtomically`
  is one call into `lib/platform/AtomicFile.ts`, which is where they were promoted when the index,
  the expansion table and the two HTML pages vkb generated until 2026-09-11 came to need the same
  guarantee. What stayed is the
  lock, which is this module's own and is the half an atomic write does not give: two agents that
  both read the table before either wrote it produce two good files, and the second rename wins.
- `lib/knowledge/glossary/GlossaryWrite.spec.ts` — concurrency, `--new-sense` and the exit codes, run
  through the real binary because that is the only way to get two writers.
- `lib/knowledge/glossary/Acronyms.batch.spec.ts` — `vkb acronym` as the batch agents use it.
- There is no glossary page here, and no generator anywhere: a person looks a term up in the Glossary
  tab of `vkb open`, answered by `GET /api/glossary` through `loadAcronyms`. The generated
  `glossary.html` it replaced had already left this folder; see the rule below for why.

### `lib/knowledge/lint/` — the card check

- `lib/knowledge/lint/FindingUtil.ts` — `Finding`, `sortFindings`, `countErrors`. One record shape
  for every check vkb runs, so the CLI printer and a reader see one vocabulary.
  `FindingUtil.spec.ts` pins the display order (which leans on `'error'` sorting before
  `'warning'`) and `countErrors` in both directions, because that count *is* the exit code
  `cli/lint/FindingsReport.ts` gives a CI script.
  **It is here because it came back, and the round trip is the useful part.** It started here, was
  promoted to this layer's shared leaf when a second *library feature* — the graph check — began
  importing it sideways out of this folder, and returned on 2026-09-08 when that feature was
  removed. What reads it now is `lib/knowledge/lint/Lint.ts` beside it, the command surface
  (`cli/lint/FindingsReport.ts`, `cli/lint/LintCommand.ts`) and `lib/ui/Contracts.ts`, which
  re-exports `Finding` as a type for the page; a layer above importing down into a feature is not a
  second feature — `cli/` and `lib/ui/` read this layer by design. Both moves were right when they
  were made; what would be wrong is a leaf kept for a reader that no longer exists.
  It stays a module of its own rather than folding into `Lint.ts`, because `countErrors` is a
  published exit code `vkb lint` and `vkb new --done` share, and a contract two commands read should
  not be reached through the file that happens to produce the findings.

- `lib/knowledge/lint/Lint.ts` — the card check: anchors a card cites against the anchor universe
  its sources actually have (`anchor-out-of-range`, `anchor-unavailable`, `anchor-unit-mismatch`,
  `anchor-unknown-sheet`, `anchor-external-document`), plus the manifest comparisons
  (`card-is-stub`, `card-adopted`, `card-stale`, `source-deleted`), `card-unreadable`,
  `missing-extraction`, `cites-version-archive`, `reading-incomplete`, `duplicate-source`, and the
  `process-trace` prose warning. A card whose **every** source is deleted gets `source-deleted` and
  no other manifest rule — it is checked first: every rule after it asks for something done against
  the document, and `--restamp` refuses a document that is not active, so `vkb card move A B` followed
  by B's deletion left an adopted card sync holds (it holds prose) that `card-adopted` refused the
  checkpoint over for good. Four rules went on
  2026-09-11: the three that read what the adversarial pass recorded (`verification-unsound`,
  `verification-stale`, `verification-extraction-replaced`), with the pass, and `missing-changelog`,
  with the card changelog — a revised document is asked to be re-read and restamped, which is what
  `card-stale` already reports and `--restamp` clears. `card-adopted` now asks for purpose and
  keyPoints to be corrected, then `--restamp`. `duplicate-source`
  is a warning because two cards on one document is sometimes deliberate; what is not optional is
  that a reader sees both, since `collectCards` keys by source path and the loser of that race
  simply stops existing — `vkb status` counted 498 written cards where the tree held 499, and which
  card survived depended on directory walk order.
  The `images` rules and their suite went with the field on the same day: `image-reference-unknown`
  compared a card with itself, and the `image-anchor-*` family checked a declared `anchor` exactly
  rather than heuristically — there is no declared anchor to check any more, because a picture is
  described once per picture and the join splices the description at each placement. What survived
  the removal is one line of the prose scan: `withoutImageReferences` still wraps
  `renderCardMarkdown`, because a card written before the retirement still spells
  `[image: page12-map]` in its prose and the anchor recogniser reads that as a citation of page 12.
  **The numbered-citation pattern itself is no longer here**: it went down to
  `lib/knowledge/card/CardAnchorCitations.ts` on 2026-09-16, when the search index came to need the
  same recognition to strip those citations out of a card's searchable text. Down rather than up —
  this module already imports the card feature and the card may never import this one — and there is
  one of it because whatever the lint judges the index must strip, or a word the lint still reports
  on has quietly stopped being in the index. `SHEET_CITATION` stayed: it has one reader, and its
  match deliberately runs on into the four words after a worksheet's name so `namesAKnownSheet` can
  grow a prefix against the workbook, which is prose to anyone without the workbook open.
  `source-deleted`'s message also names the one state no checkpoint releases — a deleted document
  whose content is still in the working copy under a name no written card reads, which `vkb sync`
  keeps and reports (`lib/corpus/DeletedContentSurvival.ts`) — because without it the finding
  promises a removal on the next checkpoint that may never come.
- `lib/knowledge/lint/Lint.quality.spec.ts` — the other half of that render call, through the real
  binary: a card whose `quality.basis` names slide 30 of a three-slide deck produces **nothing**,
  and the same sentence moved into `keyPoints` still reports `anchor-out-of-range`. The second case
  is what makes the first mean something — without it the file would pass on a lint that had stopped
  scanning anything — and dropping `includeQuality: false` from `Lint.ts` fails the first.
- `lib/knowledge/lint/Lint.retiredRules.spec.ts` — the four retired rules pinned as **absences**,
  through the real binary, on a fixture built to have fired all four: an unsound verdict, a
  verification one version behind a restamped card, a digest of text since replaced, and a card
  behind its document with no changelog. `card-stale` on that last card is the control — without it
  the file would pass on a lint that had stopped comparing cards with the manifest at all, the one
  way a list of absences can be satisfied by breaking the thing it is about.
- `lib/knowledge/lint/Lint.sourceRules.spec.ts` — `source-deleted` and `duplicate-source` through
  the real binary. `source-deleted` fires whatever the card says about itself: silencing it on
  `archived` was tried and reverted the same hour, because the archived card for a document deleted
  three weeks earlier came back rank 1 for its own subject, above the live document that superseded
  it, with a citation leading nowhere.
- `lib/knowledge/lint/Lint.proseQuotes.spec.ts` — no finding quotes card prose: a marker inside
  every phrase shape a rule reacts to is absent from `vkb lint`'s human and `--json` output, each rule
  firing as the control.

## Rules that only matter in here

**Nothing at this level is pinned by name any more, and the pin that used to be here is worth
following.** A shared leaf at this flat level was held to two assertions — exact contents, and
zero imports — in a `describe(…)` block at the bottom of `lib/ImportDirection.spec.ts`. When the
leaf was dissolved on 2026-09-08 the block was not deleted with it: it was repointed at `lib/utils/`,
the global leaf the promotion ladder actually ends at, which had no guard at all until then. So the
same two assertions still run, one folder lower: exact contents including each module's spec, and
every module importing nothing but `lib/constants/`, with the scan proving it found those modules
before concluding anything from their silence.

That is worth knowing here for two reasons. The **contents** half is the mechanism layout rule R4
leans on — nothing can count what a second reader "needs", so what is enforced instead is that a
promotion is an edit to a list somebody has to justify, and never a file that merely appears — and
if this layer ever grows a shared leaf again, it arrives with that block copied and repointed, not
on trust. The **zero-import** half is why a shared leaf is more expensive than it looks: a folder
sitting inside `knowledge/` could import `lib/content/` or `lib/corpus/` and break no layer rule,
and what that builds is a leaf every feature reaches which itself reaches back down into another
layer — the shared thing quietly becoming a dependency hub, and the promotion bar's answer to "both
need this" costing more than the sideways import it replaced.

Both assertions used to be two of three, in a card-versus-graph stratification spec at this level
that also asserted `card/` imported nothing from the graph folder and that the graph's core module
imported only that leaf. Two of its three rules were about a folder that no longer exists and went
with it; this one was never really about the graph, so it moved rather than being deleted — into
the file that already states the layering, which is where a reader looking for an import rule
starts. The zero-import rule also had a second, mechanical
reason that *did* leave with the graph — the leaf was bundled into the browser, so an import there
shipped to a page — and the rule stands without it. When only one of two reasons for a rule
disappears, the rule does not become half-enforced; it becomes a rule with one reason, which is what
most of them are.

**The two imports that used to leave this folder sideways are gone, and neither was resolved by
copying anything.** Both are worth knowing about, because the next one will arrive looking the same.

`lib/knowledge/card/Card.ts` imported `EXTRACT_PY` from what is now
`lib/pipeline/PythonScripts.ts` — a card reaching into a *stage* for the path of the script it
spawns to read a document's properties. The resolution was to move the two
`join(TOOL_ROOT, 'py', …)` constants down to `lib/platform/ToolRoot.ts`, beside `LIB_ROOT`, where
anything may reach them without an edge; what is *said to* those scripts needs the label resolution
and stayed in the pipeline. Restating the join inside `Card.ts` was the obvious alternative and is
exactly the duplication `PythonScripts.ts` had been created to end. `Card.ts` spawns nothing at all
since 2026-09-16 — the scaffold's title comes from the filename stem and `py/extract.py --properties`
is gone — so do not go looking for the import; the resolution outlived its occasion, as a layering
rule should.

The generator of the glossary page imported the dashboard's asset inliner, and the honest
resolution was that the generator itself was in the wrong folder. It was the only module here that
*generated* rather than *understood*; its browser assets were the dashboard's; the dashboard's
colour sweep already scanned it as one of that layer's own files; and it reached this layer only
through `lib/knowledge/glossary/Acronyms.ts`. It moved to the dashboard layer and the edge ceased
to exist — and on 2026-09-11 it was deleted with the page it built, the lookup becoming `vkb open`'s
Glossary tab over the same `loadAcronyms`. The glossary is what it was *about*, which is the weaker
claim; what it was *made of* won, and a module that renders belongs with what it renders into.

The pattern in both: an edge out of this folder is a question about where a module belongs, or about
how low a value can be pushed — never a licence to duplicate the thing it needed. Answer a third one
the same way, and name it here.

**`Bm25.ts` has no browser twin any more.** Until 2026-09-11 the dashboard's `Explorer.js` scored
and ranked the same one population — its own copy of `lib/content/language/Tokenize.ts`, the
expansion and the one-list reorder included — and a spec executed the shipped region against
`search()`, hit for hit, over an unrated and a rated corpus. `vkb open`'s Search tab asks
`GET /api/search`, which runs `hybridSearch` in the server, so a change to ranking, to the result
limit, to the tokenizer or to the reorder is now a change to one implementation. The one piece of
this area the page still spells for itself is how a rating is *printed* — `describeReliability`,
which is `lib/corpus/SourceLabels.ts`'s, copied into `lib/ui/web/ReliabilityStars.ts` and executed
against the library by `lib/ui/ReliabilityStars.spec.ts` — and it can move no hit. A browser-side
ranking brought back would have to bring its executing pin back with it; `docs/decisions.md`
records why the copy went.

**Stopwords are matched case-sensitively, before the lower-casing.** `the` and `The` are function
words; `THE` is not. Lower-casing first deleted `IT`, `AS`, `CAN`, `OM` and `PER` — on the real
corpus `vkb search "IT"` then returned nothing while the term was in 124 of 279 documents. The
tokenizer still emits lower case, so only the *decision* is case-sensitive.
`lib/knowledge/glossary/Glossary.ts` reached the same conclusion about the same words from the other
direction, in its comment on shouted stopwords; read that and the comment beside `stopwordFormsOf`
in `lib/content/language/Language.ts` before touching either.

**Four things about the glossary lock are counter-intuitive and all four are load-bearing.**
An **empty lock file means ALIVE** — it is the window between exclusive-create and writing the pid,
and reading it as "nobody home" let a waiter evict a holder standing right there. **`EPERM` from
`kill(pid, 0)` means ALIVE** — the process exists, it is another user's. **Release verifies
ownership** before unlinking, or a process that had stolen a lock deletes its successor's. And
matching is **exact after normalisation**, so a paraphrase of a meaning already recorded is
`undecided-sense` (nothing written, exit 2) rather than `unchanged` — which is why the batch prompt
tells agents to run `vkb acronym` first, and why only a caller that says `--new-sense` gets a second
meaning written: the tool cannot tell a paraphrase from a different sense, so it does not guess. No
writer produces a conflicts section any more; the readers still accept one. `variantsOf` must
never word-split a multi-word cell: doing so made every word of a phrase a key, and an unrelated term sharing one word was then refused as a competing meaning of it.

**Nothing in `card/` may derive a date or a title, and `CardRender.ts` may not translate a field
name.** The card's `date` is authored and is one field, `date.text`: the scaffold no longer reads the
file's `created`/`modified`, and `date.origin` — an enum down to `"stated"` once it did not — went
with `date.value` in schema v3. The **title** followed on the same reasoning on 2026-09-16: it was
prefilled from the document's `Title` core property, inherited from whatever template the document
was made from just as `created` is, so the scaffold takes the filename stem instead. That removed
`readDocumentProperties` and the `py/extract.py --properties` spawn it made per scaffolded card. Separately, headings, labels and column names are English in
every corpus (`writtenCardVocabulary`), because the card's own field names are English and a
rendering that translated them would name a structure the file does not have. `content_language`
governs the prose inside those containers, never the containers.

**A field that holds what a person wrote is stored losslessly.** `keyPoints` and the since-retired
`changelog` were both split into arrays of sentences once, and both destroyed the lead-ins, wrapped
bullets and paragraph breaks that carried the meaning. Store whole, project on read. The same
reasoning is why `validateCardDocument` checks a new field **only when present** and `loadCard`
merges the file over `emptyCardDocument()`: requiring `language` outright made every card in a live
corpus unreadable the moment vkb was upgraded. A field taken **out** follows the same rule from the
other side — it goes on `RETIRED_CARD_FIELDS`, or on `RETIRED_CARD_SUBFIELDS` when it is a key
inside one of the card's small objects, dropped unjudged, so a v3 validator never meets a v1
`verified` record or a v2 `date.value` it no longer knows how to judge.

**Several specs here build their module specifiers as strings**, through `libraryModulePath(…)`,
which no compiler and no import rewriter sees, so a stale one fails only when its probe runs — as a
probe process that exited non-zero, not as a type error. Its argument is a path relative to `lib/`, so every
rename in this folder has to be spelled there too. `grep -r 'libraryModulePath('` finds every site.
That used to require `grep -a`: two files carried a NUL byte on purpose and plain `grep` classified
them as binary and skipped them in silence. **No tracked text file in this repository holds one any
more** — the dashboard's search spec was the last, its NUL pair replaced by a printable sentinel
before the spec went with the page on 2026-09-11 — and `lib/DocumentedPaths.spec.ts` keeps an empty
allowlist so the next one has to say why it exists.
