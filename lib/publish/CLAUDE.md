# CLAUDE.md — lib/publish/

What the corpus looks like **to a reader who is not vkb**: the catalog of documents `INDEX.md` and a
Copilot pack are both projections of, and the prompt packs themselves. Everything here writes files
for somebody else to open — a person, or an assistant that has never heard of a card.

This is a generator layer, and the whole of its layering rule is one sentence: **it imports the
library, and the library never imports it.** `lib/knowledge/`, `lib/content/`, `lib/corpus/`,
`lib/platform/`, `lib/utils/` and `lib/constants/` are all fair game; an import pointing back out of
one of them into this folder is a defect, not a shortcut. `lib/ui/` sits directly above this layer in
`LAYER_ORDER` (`lib/ImportDirection.spec.ts`) and is not a generator — nothing in it has written a
file since the two HTML pages went — and the two import nothing from each other today; an edge from
here into it would point up, and that guard fails it.

`lib/publish/copilot/` carries its own `CLAUDE.md`: it holds a boundary rule about what may leave a
corpus at all, which is a different kind of claim from anything in this file. This file covers
`lib/publish/catalog/`.

## Files

### `lib/publish/catalog/` — the document catalog, in two shapes

- `lib/publish/catalog/KbIndex.ts` — `buildKnowledgeBaseIndex`, `isGeneratedIndex`,
  `GENERATED_HEADER`. Writes the corpus's `INDEX.md`: every document grouped by category, with the
  state of its card, and three counts that need no subtraction — with a card, needing one, and not
  ready for one yet. "Needing one" is `collectMissingCards`'s rule
  (`lib/knowledge/card/MissingCards.ts`), the one `vkb status` and `vkb new` count by, and it is also
  the `withoutCard` figure `vkb index` and `vkb sync` print; a document whose card will not load reads
  `card unreadable` rather than `no card`. `isGeneratedIndex` is what lets `vkb update` and `vkb index` tell a file vkb
  wrote from one a person wrote in the same place, and it is deliberately shared rather than
  re-derived at each call site — a wrong answer there overwrites somebody's own index.
- `lib/publish/catalog/ListSources.ts` — `buildSourceCatalog` and the export boundary: every entry is
  a manifest fact, an extraction-derived fact, or verbatim user input, and **no card prose crosses at
  all** — not the purpose, the key points or the card's own title. A picture's reading does not
  cross either, and it never reaches this door: the catalog is built off `text.txt`, where a
  description has never been. Of the card only
  `summaryState` (whether one exists and is current) and its status, as a tag, leave; `title` is the
  filename stem, always. `lib/publish/copilot/CLAUDE.md` carries the rule itself, because that is
  where it is felt; this is where it is enforced, once, for both entry points.
  `lib/publish/catalog/ListSources.spec.ts` runs the real `vkb copilot map` against a scratch corpus
  and reads the file it wrote — a boundary claim is about bytes that left, so a field asserted only
  through the return value proves the wrong half of it. Every card field that could leak carries its
  own sentinel, so a failure names the field, and `--include-prose` is pinned *refused* rather than
  ignored. No `py/sync.py`, so it never skips.

Named `KbIndex.ts`, not `Kbindex`: `kbindex` was a run-together compound of two words, and an
initialism capitalises its first letter only.

## Rules that only matter in here

**The boundary rule has exactly one implementation.** `buildSourceCatalog` builds the whole-corpus
catalog and callers *filter* it; nothing assembles a per-document entry of its own. Two
implementations of "what may leave the corpus" is two answers to that question, and the wrong one is
invisible — a pack looks exactly the same whether or not it leaked a card's prose.

**Nothing a card says leaves, and no flag changes that.** `--include-prose` was removed on
2026-09-11 and now exits 1 rather than being ignored, so a script that passed it learns the boundary
moved. An external assistant is an agent too, and card prose can mislead an agent; the flag's only
gate had been "never from an unverified card", and nothing verifies a card any more. So
`CatalogDocument` lost `summary`, `keyPoints`, `sections`, `images` and `proseWithheld`, the catalog
lost `proseIncluded`, and `title` became the filename stem, because a card's title is prose somebody
wrote as well — all without a version bump, since every consumer is a pack written in the same run.
What a pack carries is the deterministic facts and the status tag, and the prompts send the
assistant to the documents themselves. Adding a card field to `CatalogDocument` is therefore not an
extension of the boundary but a reversal of it, and belongs in `docs/decisions.md` before it
belongs here.

**Both files here group documents by their top-level folder, and neither lowercases.** The spelling
of the reserved root category comes from `lib/constants/Category.ts` so the three modules that derive
a category cannot disagree; `categoryOf` in `lib/platform/Paths.ts` owns the derivation itself.
