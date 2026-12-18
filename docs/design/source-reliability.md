# Source reliability — the design of record

> **A design somebody is meant to act on, so its paths are kept current.** `lib/DocumentedPaths.spec.ts`
> scans `docs/design/`, and every module this page named before it existed has since been built, so
> the guard's `PROPOSED_PATHS_NOT_YET_BUILT` holds no entry of this design's any more. What was
> rejected on the way here now lives in [`docs/decisions.md`](../decisions.md); §7 stays as the record of what this page
> argued, and says so at the top.

Status: **landed 2026-09-11.** Everything below is built: the record and its two modes, the rank-side
multiplier and the weighted fusion, index format v20, the two-mode label screen, the card's `quality`
estimate, the CLI and dashboard surfaces, and the documentation. The behaviour is described where
behaviour is described — [`reference.md`](../reference.md), `CLAUDE.md`, [`docs/labels.md`](../labels.md), [`docs/search.md`](../search.md),
[`docs/cards.md`](../cards.md) — and this page stays as the design of record: what was decided, and against what.
One thing it left behind rather than finished: the backlog entry deciding what the `quality` estimate
is *for*, gated on a corpus that actually carries estimates.

Two of its surfaces moved the same day, when `vkb open` replaced `vkb label`, `vkb serve` and the
generated dashboard ([`docs/design/open-ui.md`](./open-ui.md)). The label screen of §4 is now the Labels tab of that
page, ported whole — its routes are `/api/labels/state`, `/api/labels/preview` and
`/api/labels/commit`, and [`lib/ui/CLAUDE.md`](../../lib/ui/CLAUDE.md) says where each rule of §4 now lives — and the
dashboard's stars and its browser copy of the one-list reorder went with the dashboard, the page
asking the server's search instead. Where this page says `vkb label` or the dashboard, it describes
what was built when the design landed.

---

## 1. What this exists to fix

A corpus is a mirror of somebody's folder, and the documents in it are not equally trustworthy. A
signed contract, a board decision and a vendor's sales deck all extract, card and index the same way,
and `vkb search` ranks them by how well their words match the query and by nothing else. The labels
([`docs/labels.md`](../labels.md)) answer *whether* a document counts; nothing answers *how much*. A reader who knows
that one folder holds drafts and another holds the reviewed versions has nowhere to say so, and an
agent answering from the corpus is told nothing about it.

Two things are wanted, and they are kept apart because they come from different people:

1. **Reliability** — a person's rating of a document or folder, stated once, which moves the ranking
   and is shown on every hit. It is set the way scope is set, in the label screen (since
   2026-09-11 the Labels tab of `vkb open`), stored in the same
   file, and follows the same resolution and rename rules, so a reader learns one mechanism.
2. **Quality** — an agent's estimate, written onto the card while writing the card, of how good the
   document is as evidence. It is **stored and not used**: it moves nothing, is indexed nowhere and
   is printed only where the card is printed. It exists so that a later decision about what to do
   with it is made against a corpus that already carries estimates rather than against a guess.

The line between them is the first design invariant: vkb never authors an interpretation. A rating is
a person's; an estimate is an agent's and is labelled as such; the tool computes neither.

---

## 2. Reliability — the record

### 2.1 The file

`.vkb/labels.json` grows two keys. Beside the config and outside the knowledge base, for the reason
labels are there: a rating is a statement *about* the corpus and must survive the knowledge base
being wiped.

```json
{
  "mode": "blacklist",
  "labels": {
    "Drafts": "ignored"
  },
  "reliabilityMode": "opt-out",
  "reliability": {
    "Vendor decks": 0.4,
    "Vendor decks/Contract 2025 (signed).pdf": 1
  }
}
```

- `reliabilityMode` is `opt-out` or `opt-in`. **`opt-out` is the default and what an untouched
  corpus is in**: an unrated document is fully reliable (1). `opt-in` is the whitelist of this axis:
  an unrated document is unreliable (0), and a corpus in that mode rates what it trusts.
- `reliability` maps corpus-relative POSIX paths — the same keys as `labels`, spelled by
  `lib/corpus/util/LabelKeyUtil.ts`, naming a file or a folder — to a finite number in `[0, 1]`. The
  screen writes multiples of 0.1 (five stars in half steps); the file accepts any number in range,
  because a hand edit is allowed to be finer than a star.
- **Both keys are optional on read, and absent means `opt-out` with no ratings**, which resolves
  every document to 1: a corpus that never touched reliability ranks and prints exactly as it did
  before this page existed. `loadSourceLabels` reads them with the tolerance it already has — an
  unknown mode reads as `opt-out` with a warning, a value that is not a finite number in range is
  dropped with a warning naming the path, and nothing throws. `saveSourceLabels` writes both keys
  always, entries collapsed to their canonical spelling and sorted by code point, **never dropped**:
  `canonicalEntriesOf` — the function this design called `prunedLabelEntries` while it was still a
  proposal, renamed as it was built because the old name described the one thing it must not do —
  deliberately keeps an entry an ancestor agrees with, because the folder may be re-rated tomorrow
  and the file must still say what was decided about the document. (The sentence in [`docs/labels.md`](../labels.md)
  claiming the opposite about labels was wrong and was corrected by this change, 2026-09-11.)
- **Scope and reliability are independent axes.** An ignored document may carry a rating; it is
  inert while the document is ignored and applies again when the document is readmitted. The sweep in
  `lib/corpus/label/LabelEnforcement.ts` reads no rating and deletes nothing over one.

### 2.2 The type

`SourceLabels` in `lib/corpus/SourceLabels.ts` gains two **required** fields:

```ts
export type ReliabilityMode = 'opt-out' | 'opt-in';

export interface SourceLabels {
  mode:            LabelMode;
  labels:          Record<string, SourceLabel>;
  reliabilityMode: ReliabilityMode;
  /** Same keys as `labels` → a finite number in [0, 1]. */
  reliability:     Record<string, number>;
}
```

Required on purpose: every place that constructs a `SourceLabels` then fails to compile until it says
what it means, and the compiler is the sweep. The places it names today are `DEFAULT_SOURCE_LABELS`,
`parseStagedLabelsPayload` in `lib/corpus/label/server/LabelRoutes.ts`, `sourceLabelsFor` in
`lib/tooling/Fixture.ts`, the literals in `lib/corpus/SourceLabels.spec.ts`,
`lib/corpus/label/server/LabelRoutes.spec.ts` and `lib/content/extraction/ImageReading.spec.ts` —
whose label-building helper the compiler named as soon as the fields went in, and which this list
missed while it was a prediction — and, at run time rather than compile time, the
`toEqual` pins of the written file in `lib/tooling/Fixture.spec.ts` and the same server spec, which
saw four keys where they expected two. Optional fields would let a constructor forget them and
read as opt-out by accident, which is the right default reached for the wrong reason.

### 2.3 Resolution

The same three-step rule as a label, over the other map: the exact entry for the path, else the
deepest rated **proper** ancestor folder, else the mode default — 1 under `opt-out`, 0 under
`opt-in`.

```ts
export interface ResolvedReliability {
  reliability: number;
  route:       LabelResolutionRoute;   // 'exact' | 'inherited' | 'default', as for labels
  viaPath:     string | null;
}
export function normalizedReliabilityIndex(sourceLabels: SourceLabels): Map<string, number>;
export function resolveReliabilityFromIndex(index: Map<string, number>, mode: ReliabilityMode, documentPath: string): ResolvedReliability;
export function resolveReliability(sourceLabels: SourceLabels, documentPath: string): ResolvedReliability;
export function effectiveReliabilityOf(sourceLabels: SourceLabels, documentPath: string): number;
export function reliabilityIsInUse(sourceLabels: SourceLabels): boolean;
/** `★★★½☆ (0.7)`: five glyphs always — ★ full, ½ half, ☆ empty — then the number. */
export function describeReliability(reliability: number): string;
```

- One walk, generic over the value: `normalizedLabelIndex` becomes a thin wrapper over a private
  `normalizedIndexOf<Value>(record)` memoised in **one** `WeakMap` keyed on the record object, and
  `normalizedReliabilityIndex` is the second wrapper. `nearestAncestorEntry` and the resolver are
  generic over the value the same way. `lib/corpus/label/LabelKeyAgreement.spec.ts` asserts from
  source that only `lib/corpus/util/LabelKeyUtil.ts` defines a normaliser, that the server contains
  the literal call `normalizedLabelIndex(sourceLabels)` and defines no index function of its own;
  that assertion is extended to require `normalizedReliabilityIndex(sourceLabels)` in the server as
  well, so the second axis cannot grow a second walk any more than the first could.
- `reliabilityIsInUse` is true when the mode is `opt-in` or the map has an entry. It is the one
  question every *human-readable* surface asks: a corpus that never rated anything must not grow a
  `reliability:` line on every hit, and a corpus in `opt-in` with no ratings yet must, because there
  every document is at 0 and the reader has to see it.
- `describeReliability` is here, beside the resolver, because it is this feature's vocabulary and
  `vkb search`, `vkb doc`, `vkb status` and the label screen all spell it. It prints nothing and
  opens nothing, which is the Map's own test for what belongs in `lib/`. The stars are the rating
  rounded to the nearest half step (`Math.round(reliability × 10) / 2`), the number is the file's.
  `lib/ui/web/ReliabilityStars.ts` spells it a second time for `vkb open`'s page, and
  `lib/ui/ReliabilityStars.spec.ts` executes that copy against it; until 2026-09-11 the dashboard's
  `Explorer.js` mirrored it by hand.

### 2.4 The fingerprint

`sourceLabelsFingerprint` hashes all four fields. Which documents an index holds is a function of the
labels; how they rank is a function of the ratings; a reader asking "was this index built under the
labels in force" wants both answers, and the BM25 index and the dense store already record and
compare this one string. Three consequences, all accepted:

- Every existing corpus's index announces itself stale once after the upgrade. The index format bump
  in §3.2 forces that rebuild anyway.
- A rating change makes the dense store's recorded fingerprint disagree with the rebuilt BM25 index,
  so `ensureDenseIndex` in `lib/pipeline/DenseIndex.ts` runs; its rows are keyed on a digest of the
  text, reliability is not in the digest, and the run **reuses every row and embeds nothing** — the
  manifest is rewritten and that is all. A spec pins the zero: a rating-only change reports
  `embedded: 0`.
- A hand-edited `labels.json` is noticed by the one fingerprint comparison `vkb search` already
  makes before answering (`cli/search/SearchCommand.ts`, beside its stale-card check), and the index
  is rebuilt in place. That is the flagged exception to the frozen working directory, one file
  wider, and `CLAUDE.md`'s sentence on it is amended to say "labels or ratings".

### 2.5 Renames

`migrateLabelsForRenames` moves the exact entry of **both** maps when sync reports a rename, under the
rule it already has: only an exact entry moves, an inherited one keeps inheriting, and a new path that
already carries an exact entry of its own is reported and left. `LabelMigration` becomes a
discriminated union so the report cannot lie about what moved:

```ts
type LabelMigration =
  | { record: 'label';       oldPath; newPath; label: SourceLabel; blockedByExistingLabel: SourceLabel | null }
  | { record: 'reliability'; oldPath; newPath; reliability: number; blockedByExistingReliability: number | null };
```

The loop that moves one exact entry is extracted once, generic over the record, and `storedLabelKeyFor`
is generalised over the record it walks. The file is saved when **either** map moved. Sync's step 3b
in `cli/sync/SyncCommand.ts` gains the second printout branch — `rating moved: ★★★½☆ (0.7) follows
<new path>` and `rating kept on <old path>: <new path> already carries its own ★☆☆☆☆ (0.2) —
reconcile the two by hand` — in the voice of
the two label lines it already prints. The invariant in `CLAUDE.md` that every path-keyed artifact
follows a rename stays a list of four; its sentence is amended to say the rating travels inside the
fourth's migration, because a reader counting maps would otherwise find five.

---

## 3. Reliability — the ranking

### 3.1 One rule, on the rank

**A ranked list's contribution for a document is multiplied by that document's reliability
multiplier.** Every ranking in vkb is either one ranked list or a reciprocal-rank fusion of several,
so this is one rule stated once:

- In a fusion, the item at position `rank` of a list contributes `m / (k + rank)` instead of
  `1 / (k + rank)`, `k` being `RECIPROCAL_RANK_CONSTANT` (60). A document in several lists has one
  `m`, so this equals multiplying its fused sum by `m`.
- A single ranked list is the one-list case of the same formula: order by `m / (k + rank)`, ties by
  the same `doc#anchor#ordinal` order the fusion breaks ties by. With every `m` at 1 this is the
  identity, so an unrated corpus produces the identical order and the identical scores.

The multiplier is `lib/knowledge/search/util/ReliabilityWeightUtil.ts`, a pure util exporting one
object, tested beside itself:

```ts
export const ReliabilityWeightUtil = {
  /** The least reliable document a person chose to keep still counts half. */
  RELIABILITY_FLOOR: 0.5,
  /** `RELIABILITY_FLOOR + (1 − RELIABILITY_FLOOR) · reliability`, reliability clamped to [0, 1]. */
  multiplierOf(reliability: number): number,
};
```

What the rule does is a statement about positions, and it is the same on every query and on every
ranker — which is the property the score-side design in §7 turned out not to have:

| stars | m    | a hit found 1st ranks as if found | found 5th | found 20th |
|------:|-----:|----------------------------------:|----------:|-----------:|
| 5     | 1.00 | 1st                               | 5th       | 20th       |
| 4     | 0.90 | 8th                               | 12th      | 29th       |
| 2½    | 0.75 | 21st                              | 27th      | 47th       |
| 0     | 0.50 | 62nd                              | 70th      | 100th      |

(Equivalent position `(k + rank) / m − k`.) Nothing is removed: a 0-star document is in the ranked
population at the position the table says, and `--top` reaches it. Exclusion is what IGNORED is for.
`RELIABILITY_FLOOR` is not a config key and must not become one: a knob per corpus is a calibration
this tool has nowhere to check, which is the finding [`docs/decisions.md`](../decisions.md) recorded against score
fusion.

**Where it is applied.** `RankFusionUtil.reciprocalRankFusion` in
`lib/knowledge/search/util/RankFusionUtil.ts` grows an optional `weightOf(item) => number`, default
1. Then:

- `searchMany` and `hybridSearch` pass `(hit) => ReliabilityWeightUtil.multiplierOf(hit.reliability)`
  to the fusion they already run. The dense list is built **unweighted** — `denseNeighbours`,
  `DensePort` and `DenseNeighbour` do not change, and no similarity is ever multiplied by anything —
  so the model's ranking is what fuses, and the rating acts on it at the same point and by the same
  arithmetic as on the BM25 list.
- `search` — one query, one list — applies the one-list case after `capChunksPerDocument` and before
  the document limit, over the whole scored list. The cap is invariant under the reorder (every chunk
  of a document shares its `m`), so cap-then-reorder and reorder-then-cap agree; the limit must come
  last or a 5-star document at position 13 could never enter a `--top 12`.
- The dashboard's `Explorer.js` mirrored the one-list case in its search region — after its sort
  and cap, the same reorder by `m / (60 + rank)`, with `RELIABILITY_FLOOR` and the constant 60
  written out beside `BM25_K1` and `BM25_B` — and the dashboard's search spec executed that region
  against a real index hit for hit, gaining a rated fixture so the mirror was pinned where it
  mattered. Both went with the dashboard on 2026-09-11: `vkb open`'s Search tab asks the server, so
  the reorder has one implementation.
- `scoreQuery` is untouched in its arithmetic; it copies one more field (`reliability`) onto the
  hit. `capChunksPerDocument` is untouched.
- `lib/knowledge/search/Coverage.ts` **does not weight**. A coverage check asks which in-scope
  documents a draft never came near, and a document a person rated low is exactly one the check must
  not hide. `hybridSearch` grows an option `reliabilityWeighting` (default `true`), coverage passes
  `false`, and every candidate row it prints carries the stars instead, so the reader sees the rating
  and decides.
- `lib/publish/copilot/Brief.ts` and the served search — `vkb serve`'s when this landed,
  `lib/ui/server/SearchOperation.ts` in `vkb open` since 2026-09-11 — inherit the weighting through
  `searchMany` and `hybridSearch` without knowing the word.
- `lib/tooling/dev/RetrievalEval.ts` gets **no new arm** and no change: its fusion helper passes no
  `weightOf`, its question set judges relevance, and a rating changes what the right ranking *is*
  rather than how well an arm finds it.

### 3.2 What the index carries

`buildIndex` in `lib/knowledge/search/Bm25.ts` resolves the reliability of every allowed document
once and stamps `reliability` on each of its chunks. **`weight` does not change** (2.5 for a card, 1
for text and image chunks). A card chunk carries the rating of the document it is indexed under —
`primarySource`, the same `doc` every caller answers with and `vkb doc` prints for — and so do its
image chunks; a card naming no allowed document falls back to its own path today, and that path
resolves like any other (to the mode default). One rating per `doc`, so a hit, its card and `vkb doc`
never disagree.

`INDEX_FORMAT_VERSION` becomes **20**; the bump is the whole migration, since an index of the old
format is rebuilt rather than read, and `loadIndex` additionally treats a file claiming 20 whose
first chunk has no numeric `reliability` as absent, for the reason it treats a missing `stopwords`
that way. `IndexedChunk`, `Hit` and therefore `FusedHit` and `HybridHit` gain `reliability: number`,
required; `scoreQuery` and `hitFromIndexedChunk` copy it through (both folded into the one
`hitFromChunk` in `lib/knowledge/search/Bm25.ts` on 2026-09-11). The agent that bumps the number
owns every fixture that spells the old one (`formatVersion: 19`, the `toBe(19)` in
`lib/knowledge/search/Bm25.chunkDigests.spec.ts`) and every chunk fixture the required field breaks.

The frozen working directory holds: a rating is changed through the label screen, whose commit already
rebuilds the index, and `vkb search` reads ratings out of the index it was handed; the one file
comparison it makes is the fingerprint check §2.4 describes.

### 3.3 What a reader is shown

Every human-readable surface asks `reliabilityIsInUse` and says nothing on a corpus that never rated
anything, so unrated corpora print byte for byte what they print today.

- **`vkb search`** prints, when in use, `#N` beside the score of a single-query hit — the position is
  now the ranking and the score is the match strength, and a list where 9.1 sits above 12.4 needs the
  position on the line — and one line per hit after `rankers:` and before `card:`:
  `  reliability: ★★★½☆ (0.7)`. A fused run prints `#N` and no score, as it does today.
  *(Note of 2026-09-15: there is no `card:` line any more — since cards became search signals on
  2026-09-11 no hit names a card — so the reliability line is the last line of a hit.)*
- **`--json`** carries `reliability` on **every** hit, **always**, placed after `card` and before
  `rank` in the hit's key order *(the `card` key went on 2026-09-11; `status` and `confidential`
  stand where it stood)* — before the conditional `reading` and `image` keys;
  `cli/search/SearchCommand.json.spec.ts` pins the new key in both the lexical and the hybrid shape.
  A machine consumer needs the value on an unrated corpus too (it is 1) where a person does not need
  the line. `score` stays what its docblock says it is: the BM25 score, present for one query and
  absent when anything is fused.
- **`vkb doc <path>`** prints, after `History:` and before `Image:`,
  `Reliability: ★★★★☆ (0.8), inherited from "Vendor decks"` — or `by the opt-out default (unrated)` /
  `by the opt-in default (unrated)` — through `resolveReliability`, route and all, because for a
  person deciding whether to rate a document the route is the useful half. Its `--json` gains
  `reliability: ResolvedReliability` after `imageRead`, additively, `schemaVersion` unchanged, pinned.
- **`vkb status`** adds one line beside the source-labels line, gated on `reliabilityIsInUse` rather
  than on the file existing: `Reliability           : opt-in (unrated documents count as 0 stars),
  37 rated, 12 unrated on disk` — *rated* being documents on disk with an exact entry, the *unrated*
  count printed under `opt-in` only.
- **The dashboard** showed the stars on a hit, through `renderHit` in its `Explorer.js`, gated on a
  `reliabilityInUse` key the generator wrote only when true and pinned by string beside the sliced
  search region. Since 2026-09-11 that surface is `vkb open`'s Search tab
  (`lib/ui/web/SearchTab.tsx`), whose stars are drawn by `lib/ui/web/ReliabilityStars.ts` and
  executed against `describeReliability` by `lib/ui/ReliabilityStars.spec.ts`, and
  `GET /api/corpus` (`lib/ui/CorpusPayload.ts`) carries `reliabilityInUse` always. The catalog table
  gets no column in this change.
- **Copilot packs** (`lib/publish/copilot/`) are untouched: their ranking inherits the rule through
  `searchMany`, and whether a pack should *state* a rating is a question for the bridge design.

### 3.4 What the agent is told

[`skill/SKILL.md`](../../skill/SKILL.md) gets two edits, both small and both greppable: the `vkb search` row of the command
table gains one sentence naming the `reliability:` line, the `#N` beside a single-query score, and
the `--json` key; and the answering workflow's bullet on reading the `rankers:` line gains a sibling:
read the rating; when a claim rests only on sources below three stars, say so where the claim is
made; when two sources disagree, lead with the higher-rated one and report the disagreement; a rating
is a person's trust in the *source* and never a fact about the *claim*. `templates/CLAUDE.md.tmpl`'s
"Source labels" section gains one paragraph saying the same in the corpus user's voice, and that an
agent never edits a rating. [`skill/batch-processing.md`](../../skill/batch-processing.md) tells subagents nothing about it: a subagent
reads one document and has no ranking to weigh.

---

## 4. Reliability — the screen

This section describes the screen as it was built in `LabelView.js`, whose names —
`renderModeControls`, `recomputeEffectiveLabels`, `loadInitialState`, the `/api/state` routes — it
uses. The Labels tab of `vkb open` is its port, made the same day, and [`lib/ui/CLAUDE.md`](../../lib/ui/CLAUDE.md) says where
each rule below now lives.

The label screen is the one screen, and it gets **two modes a person switches between, never both at
once**: *Data*, which is the screen as it exists today, and *Reliability*, which shows the same tree
with a star control on every row instead of the tri-state control. One tree, one staged state, one
preview, one Commit; the mode only decides which axis the rows expose, so neither axis crowds the
other. Everything below is staged in the browser, previewed, and written by the single Commit, which
already rebuilds the index.

- **The switch** is a two-button control in the header beside the theme toggle — *Data* /
  *Reliability* — and the choice is remembered per browser the way the theme choice is
  (`readStoredThemeChoice`'s pattern), never sent to the server. The page opens in Data mode unless
  the browser remembers otherwise.
- **Data mode is unchanged**: the tri-state control, `d` / `i` / `u`, the blacklist/whitelist tab
  pair, the count tiles and the image worklist, exactly as the folder's CLAUDE.md describes them.
- **Reliability mode** shows the same rows in the same order (row positions must not move between
  modes, so the tree is never re-flattened) with:
  - **five stars** on every row whose effective label is DATA, folders included, in the place the
    tri-state control occupies in Data mode. An IGNORED row is rendered dimmed with no control, as
    it is in Data mode; its rating stays in the staged map, inert. Clicking the left half of a star
    sets a half step, the right half a whole one; a small clear affordance beside the stars drops
    the exact entry so the row inherits again. An exact rating renders full, an inherited or default
    one dimmer, as the tri-state control already distinguishes an inherited label; under `opt-in` an
    unrated row shows five empty stars, which is the decision still to make.
  - **keys** in the viewport's `keydown`: `0`–`5` set that many stars; `+` (and `=`, its unshifted
    key) and `-` step by half a star from the row's effective value, clamped; `Backspace` clears the
    exact entry. `d` / `i` / `u` are inert in this mode and the star keys are inert in Data mode, so
    a key meant for one axis never edits the other; the arrows, Home, End and Space are shared.
  - **the mode tab pair** for this axis — *opt-out / opt-in* — in the place the blacklist/whitelist
    pair occupies in Data mode, with its own note line (`unrated documents count as ★★★★★` / `… as
    ☆☆☆☆☆`), rendered by `renderModeControls` from the same staged state.
  - **two count tiles**, *rated* and *unrated*, over the DATA documents on disk. Under `opt-in` the
    *unrated* tile is a button that jumps to the next unrated document in tree order, wrapping, and
    an **Unrated** toggle in the tree head reduces the tree to those rows — the image worklist's
    shape (`jumpToNextUndecidedImage`, the *Images to decide* toggle), sharing its `revealNode`.
    Under `opt-out` the tile is a plain count and the toggle is hidden, because there "unrated" is
    not a state anybody has to drain.
- **Shared across both modes**: the pending bar, which counts label changes and rating changes as
  two items (`2 labels changed, 3 ratings changed`) whichever mode is showing, so switching modes
  never hides a pending change; the Commit button and its fingerprint; the tooltip, which
  `describeNodeForTooltip` extends with the rating and its route in the sentence shape it uses for
  the label; and the discard path, which resets both axes.
- **`/api/state`** gains `reliabilityMode` and `reliability` at the top level and three fields per
  node — `explicitReliability: number | null`, `effectiveReliability: number`,
  `reliabilityInheritedFrom: string | null` — carried down the tree walk the way the label's
  `inheritedFrom` is, and pinned node for node against `resolveReliability` in a twin of the test
  that pins labels against `effectiveLabelOf`.
- **`/api/preview` and `/api/commit`** take `{mode, labels, reliabilityMode, reliability}`, all four
  **required**. `parseStagedLabelsPayload` rejects with a 400 naming the field: an unknown mode, a
  value that is not a finite number in `[0, 1]`, a path it already refuses.
  `computeStagedLabelsFingerprint` hashes `[mode, labelEntries, reliabilityMode, ratingEntries]`, so a
  commit whose ratings were never previewed is refused exactly as one whose labels were not. The
  preview's enforcement summary is unchanged — ratings delete nothing — and the pending bar says
  the search index will be rebuilt.
- **The page's state** grows the parallels of everything the label already has:
  `stagedReliabilityMode` and a `stagedReliability` `Map` (a `Map`, never an object, for the
  `__proto__` folder reason the file states) beside their `committed…` twins; the reliability pass
  inside `recomputeEffectiveLabels`; the four places the staged state is compared or serialised
  (`stagedStateDiffersFromDisk`, `previewDescribesCurrentStagedState`, the preview and commit
  bodies), the discard path and `loadInitialState`. Every value staged from a key or a click is
  rounded to one decimal before it enters the map, so the file and the fingerprint never carry
  `0.7999999999999999`.
- **Nothing about images changes.** Their read permission is a label question and stays one, and
  the image worklist belongs to Data mode.

`lib/corpus/label/server/LabelRoutes.spec.ts` grows: the state fields, every payload rejection, the
fingerprint refusing a rating change that was not previewed, a commit that saves ratings and runs the
pipeline, and its `labelsOnDisk` pins reading four keys. There is still no headless-browser suite;
the screen was verified by running `vkb label` against a throwaway corpus in both modes, and its
port is verified the same way through `vkb open`.

---

## 5. Quality — what an agent estimates and the tool stores unread

A card gains one field, authored by whoever fills it:

```ts
export interface CardQualityEstimate {
  /** 0..1: how good this document is as evidence, in the reader's estimate. */
  estimate: number;
  /** Markdown, lossless: what the estimate rests on. */
  basis:    string;
}
// on CardDocument:
quality: CardQualityEstimate | null;
```

- **Authored**: `vkb card fill` accepts it in the patch, and accepts `null` to withdraw one; the
  scaffold writes `null`; `emptyCardDocument()` gives `null`, so a card written before this field is
  readable after the upgrade (the invariant that requiring `language` once broke). Validated **only
  when present**: `estimate` a finite number in `[0, 1]`, `basis` a string. It joins `AUTHORED_FIELDS`
  and `fieldContract` in `cli/card/CardPacket.ts`, because the batch agent reads field shapes from
  the packet and not from the guide.
- **Rendered as a section**: `quality` gets its heading from `writtenCardVocabulary()` in
  `lib/content/language/Language.ts` (a literal entry, as `images` is) and is rendered last, after
  Images. As built it was appended to a `DEFAULT_SECTION_ORDER` and reached cards whose stored
  `sectionOrder` predated it by a fallthrough; card schema v2 (2026-09-11) retired `sectionOrder`, so
  `renderCardMarkdown` now writes one fixed order and neither mechanism exists. `vkb doc --card`
  prints it under `Quality estimate:` with the basis, labelled as the reader's estimate.
- **Unused, by construction**: not in `searchableTextOf`, so not indexed; not on `Hit`, so not in
  `vkb search` or its `--json`; not read by the ranking, the lint, `vkb new`, the dashboard, the packs
  or the harness.
- **Outside verification**, as built: kept out of the list of fields whose change dropped a card's
  `verified` record, because it is an opinion about the document rather than a reading of it, and
  the verify prompt did not ask about it. Card verification was withdrawn on 2026-09-11, and the list,
  the record and the prompt went with it; what `cli/card/CardCommand.quality.spec.ts` pins now is
  the narrower property that remained — writing, revising or withdrawing an estimate changes no other
  byte the card stores.
- **The prompt**: [`skill/card-guide.md`](../../skill/card-guide.md) gets the field with a scale a reader can apply from what they
  already read for the card — near 0.9 a final, dated, internally consistent document whose figures
  agree with its own tables and that says what it is; near 0.5 a working document, undated or
  unmarked, whose claims are plausible but unsupported inside it; near 0.2 a draft, a fragment, a deck
  of slogans, or something contradicting itself. The estimate is of the **document as evidence**,
  never of the extraction's fidelity (that is layout risk) and never of the topic's importance. The
  create prompt in `skill/process-batch.workflow.js` — the one copy of the fan-out's prompts — asks
  for it in the sentence that asks for `language`, and the digest pins in
  `lib/ProcessBatchWorkflow.spec.ts` are re-pinned with a dated comment.
- **The backlog** gets one entry — *decide what the quality estimate is for* — gated on the corpus
  carrying estimates for most of its cards, so the decision (a second multiplier, a default rating
  under `opt-in`, a lint, a worklist section, or nothing) is made against numbers. Nothing here
  pre-empts it: the field is named for what it is, not for what it might drive.

---

## 6. Rules and invariants this adds

- **Reliability acts on the rank and on nothing else.** One rule — a list's contribution times the
  document's multiplier — applied in `RankFusionUtil.reciprocalRankFusion` and, for a single list,
  as the one-list case of the same formula. No score and no similarity is ever multiplied by a
  rating; `chunk.weight` stays 2.5 / 1.
- **A rating never removes a document from the ranked population.** The multiplier is floored at
  `ReliabilityWeightUtil.RELIABILITY_FLOOR`; exclusion is IGNORED's job.
- **The one-list case has one implementation.** The dashboard's `Explorer.js` mirrored it, executed
  against a rated fixture, until the dashboard went on 2026-09-11; a browser copy brought back would
  have to bring that executing pin back with it.
- **Coverage is reliability-blind and shows the rating.** A check for omission must not hide what a
  person rated low.
- **Reliability is a person's; quality is an agent's; vkb computes neither.** No detector of noisy
  sources, no averaging of estimates into a rating, no rating derived from a card.
- **An untouched corpus is `opt-out` with no ratings**, resolves every document to 1, ranks and
  prints byte for byte as before.
- **`reliabilityIsInUse` gates every human-readable line; `--json` carries the value always.**
- **Scope and reliability are independent axes** in one file, one screen, one fingerprint and one
  rename migration, and neither map's entries are ever pruned on save.
- **One rating per `doc`**: a card chunk carries the rating of the document it is indexed under.
- **`quality` moves nothing** until the backlog entry is decided.

---

## 7. Considered and rejected

**This section moved to [`docs/decisions.md`](../decisions.md) on 2026-09-11, when the design landed**, and is kept here
as well rather than replaced by a pointer: the decisions log is where somebody about to re-propose
one of these will look, and this page is where somebody reading the design will. The log's entries
are the authoritative ones — they carry the measurements in the same words — and the list below is
what this page argued at the time it was agreed.

- **Multiplying the BM25 score by the rating (compiled into `chunk.weight`), and scaling the dense
  similarity by it.** Rejected 2026-09-09 on arithmetic. Simulated with the repository's BM25
  (k1 1.5, b 0.75, 7 200 chunks), the top 20 of a query spans a score ratio of 0.57 to 0.91, so a
  0.5 multiplier moves a rank-1 hit to rank 25 on a two-rare-term query and to rank 685 on a
  two-common-term query: the displacement is a property of the query, not of the rating. On the
  dense side, top neighbours' cosines sit in a band of about 0.2 across 200 positions, so a 0.5
  multiplier on 0.75 lands below every unrated candidate — a deletion from the list, not a
  demotion, and the same document weighted three times harder through one ranker than the other.
  It had one attraction, that `Explorer.js` needed no change, and that bought a rule whose meaning
  changed with the query and with the ranker.
- **A linear rule, or a zero that drops the hit.** A document somebody kept as DATA must stay
  findable; "0 stars means never returned" is a second spelling of IGNORED with weaker guarantees.
- **A per-corpus floor or curve in `.vkb/config.json`.** A tunable is what the score-fusion decision
  refused: a calibration with nowhere to be checked. One documented constant, one sentence.
- **A separate `.vkb/reliability.json` and a `vkb reliability` command.** Two files, two commits, two
  fingerprints and two rename migrations for one person's decisions about one tree. The screen where
  a person already looks at every document once is the screen — as two modes of it, because a row
  carrying a tri-state control and five stars at once was judged too crowded to read.
- **The minimum over a bundled card's sources.** Three answers for one card — the card's chunk, its
  image chunks and `vkb doc` on its primary source — and an undefined minimum for a card naming no
  allowed source. One rating per `doc` instead.
- **Pruning a rating an ancestor implies.** Rejected for labels already, for a reason that applies
  verbatim: the folder may be re-rated tomorrow.
- **A reliability arm in the retrieval evaluation.** The question set judges relevance; a rating
  changes the target. Nothing to measure yet.
- **Using the quality estimate now** — as a second multiplier, as a default rating under `opt-in`,
  or as a lint. Deferred until estimates exist on a real corpus.
- **A tool-derived rating** — from layout risk, from extraction confidence, from the estimate. The
  first invariant.

---

## 8. Build plan — for Opus, in a worktree, in waves

Branch `source-reliability`, worktree `../vkb-source-reliability` (created 2026-09-09 with
`node_modules` and `.venv` symlinked). **First step, before any wave: wait for the in-flight batch
workflow change to merge to `main`, then rebase this branch onto it** — it edits `CLAUDE.md`,
[`reference.md`](../reference.md), [`skill/SKILL.md`](../../skill/SKILL.md), `templates/CLAUDE.md.tmpl`, [`docs/agent-workflow.md`](../agent-workflow.md),
`cli/card/CardPacket.ts`, `skill/process-batch.workflow.js`, `lib/ProcessBatchWorkflow.spec.ts` and
`lib/tooling/Fixture.spec.ts`, all of which waves below own. Baseline after the rebase:
`bun run typecheck && bun run lint && bun test` green, skip count recorded.

Each agent: `opus`, effort high; owns the files listed and no others; runs the three checks; reports
a failure in a file it does not own rather than fixing it. Registration files are untouched — no new
command, no new flag — so `cli/CommandTable.ts`, `cli/HelpText.ts` and `lib/tooling/Completion.ts`
stay as they are. **The agent that changes a type owns every constructor and pin the compiler or the
run then names**, so that every wave ends green.

**Wave 1 — two agents, disjoint.**

- **A. The record.** `lib/corpus/SourceLabels.ts` (type, defaults, load, save, the generic index and
  both wrappers, resolution, `reliabilityIsInUse`, `describeReliability`, fingerprint, the migration
  union), `lib/corpus/SourceLabels.spec.ts`, the step-3b printout in `cli/sync/SyncCommand.ts`,
  `lib/tooling/Fixture.ts` and `lib/tooling/Fixture.spec.ts`'s file pins,
  `lib/corpus/label/server/LabelRoutes.ts`'s `parseStagedLabelsPayload` **defaults only**
  (`reliabilityMode: 'opt-out', reliability: {}` — D replaces them with parsing) and the file pins in
  `lib/corpus/label/server/LabelRoutes.spec.ts`, the extended source assertion in
  `lib/corpus/label/LabelKeyAgreement.spec.ts`, [`lib/corpus/CLAUDE.md`](../../lib/corpus/CLAUDE.md). Contract out: §2.3.
- **B. The multiplier and the fusion hook.** `lib/knowledge/search/util/ReliabilityWeightUtil.ts`
  and its spec; `weightOf` on `lib/knowledge/search/util/RankFusionUtil.ts` and its spec; the
  removal of the util's entry from `PROPOSED_PATHS_NOT_YET_BUILT` in `lib/DocumentedPaths.spec.ts`
  in the same change that creates the file. No dependency on A.

**Wave 2 — three agents, after wave 1.**

- **C. The ranking.** `lib/knowledge/search/Bm25.ts` (v20, `reliability` on chunk and hit, the
  `loadIndex` guard, the one-list reorder in `search`, `weightOf` into `searchMany`'s fusion),
  `lib/knowledge/search/Hybrid.ts` (`weightOf` into its fusion, the `reliabilityWeighting` option),
  `lib/knowledge/search/Coverage.ts` (passes `false`, carries the rating on its candidates), the
  search region of the dashboard's `Explorer.js` and its search spec (the rated fixture; both
  removed with the dashboard on 2026-09-11), every spec under `lib/knowledge/search/` that spells `formatVersion: 19` or
  builds a chunk, the `embedded: 0` pin beside `lib/pipeline/DenseIndex.ts`, [`lib/knowledge/CLAUDE.md`](../../lib/knowledge/CLAUDE.md).
- **D. The screen.** `lib/corpus/label/server/LabelRoutes.ts` (parsing, state fields, fingerprint),
  `lib/corpus/label/server/LabelRoutes.spec.ts` (behaviour, not the file pins A already moved),
  the screen's `LabelView.js`, `LabelView.css` and `LabelPage.html` (ported into `vkb open` and
  removed on 2026-09-11), [`lib/corpus/label/CLAUDE.md`](../../lib/corpus/label/CLAUDE.md).
  Verified by running `vkb label` against a fixture corpus.
- **F. The card field.** `lib/knowledge/card/CardSchema.ts`, `lib/knowledge/card/CardRender.ts`,
  `lib/content/language/Language.ts` (the heading), `cli/card/CardCommand.ts` (accept in fill, and —
  until card verification was withdrawn on 2026-09-11 — keep out of the fields whose change dropped a
  verification), `cli/card/CardPacket.ts` and `cli/card/CardCommand.packet.spec.ts`,
  specs beside each, [`skill/card-guide.md`](../../skill/card-guide.md), `skill/process-batch.workflow.js` and the re-pinned
  digests in `lib/ProcessBatchWorkflow.spec.ts`.

**Wave 3 — two agents, after wave 2.**

- **E. The CLI and the dashboard.** `cli/search/SearchCommand.ts`,
  `cli/search/SearchCommand.json.spec.ts` (the key pin), `cli/coverage/CoverageCommand.ts` (the
  stars on a row), `cli/document/DocumentCommand.ts` (the reliability line and `--json` key; the
  quality section), `cli/status/StatusCommand.ts`, the dashboard generator and `renderHit` in its
  `Explorer.js` (adding to the string pin, removing nothing; both removed on 2026-09-11),
  [`lib/ui/CLAUDE.md`](../../lib/ui/CLAUDE.md).
- **G. The documents.** [`docs/labels.md`](../labels.md) (a *Reliability* section, the invariants, the corrected
  pruning sentence), [`docs/search.md`](../search.md) (the rank rule, v20), [`docs/dense-retrieval.md`](../dense-retrieval.md) (the fusion
  hook), [`docs/cards.md`](../cards.md) (`quality`), [`docs/agent-workflow.md`](../agent-workflow.md) (the answering step), [`reference.md`](../reference.md)
  (`vkb label`, `vkb search`, `vkb doc`, `vkb status`, `vkb coverage`), [`skill/SKILL.md`](../../skill/SKILL.md) (the two
  edits in §3.4), `templates/CLAUDE.md.tmpl`, the root `CLAUDE.md` (Facts: labels, search, cards;
  the rename invariant's sentence; the frozen-directory exception's sentence; *Nothing is in flight*
  while the branch is open), [`docs/decisions.md`](../decisions.md) (§7, as dated entries), [`docs/backlog.md`](../backlog.md) (the
  quality entry), and this page's status line, repointed to *landed*.

**Then**: the code-review skill at high effort over the branch, every finding processed, `bun test`
run once with no agents active (a full run under load can exceed the ten-minute cap), the skip count
compared with the baseline, merge to `main`, and the worktree removed.
