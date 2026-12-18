# The glossary and language packs

The glossary is a file a person owns, and `vkb glossary add` is the one command in the tool that
writes to it. The language packs are the other half of the same subject: one `content_language` per
corpus decides how text is tokenized and which words vkb writes into prose, while what it *reads* is
deliberately unioned across every pack it ships.

## How it works

### The glossary file

The glossary lives at `<kb_dir>/<glossary_file>` — by default `glossary.md` under
`02 - Knowledgebase` — and it is Markdown a reader writes: a table of abbreviation, meaning and
context, grouped under `##` sections. `lib/knowledge/glossary/Acronyms.ts` parses it.
`parseAcronymEntries` is split out from `loadAcronyms` for one reason: a writer has to read the file
once, under its lock, and parse the very bytes it is about to modify, where re-reading through
`loadAcronyms` would open a window between the decision and the write. A `##` inside a fenced block
is example text and not a section — a glossary that documents its own format in a code fence used to
file every row after it under a heading no reader sees.

The rows also become query expansions. `lib/pipeline/ExpansionTable.ts` turns each row into both
directions of one substitution — the abbreviation for the spelled-out name and back — keyed on the
index-tokenized spelling of the side a query might contain, and writes them to `index/expansion.json`;
it is a stage rather than part of `buildIndex` because the glossary moves on its own schedule, and
compiling it inside the index build would pay for the glossary on every rebuild and still leave the
table stale after a glossary-only edit. It reads the abbreviation cell's **raw** spellings rather
than `entry.variants` or `normalizeAcronymKey`, both of which lower-case, because the tokenizer
decides stopwords case-sensitively and the glossary's most valuable rows are exactly the
abbreviations that collide with a function word. The weights an expansion carries, and how they reach
a ranking, are in [`search.md`](./search.md).

### `vkb glossary add`, the one authored write

Glossary (changed 2026-08-13): `vkb glossary add` is the **one command in vkb that writes a file a
person otherwise owns**, and the narrowness is the point — a caller supplies the meaning; what moved
into the tool is the writing. `lib/knowledge/glossary/GlossaryWrite.ts` locks the file, replaces it atomically
(preserving mode, following a symlink, fsync before rename), and is **additive**: it never edits or
deletes a row. New term → `added`; same meaning after light normalisation → `unchanged`; a
*different* meaning → **nothing written**, `undecided-sense`, with the meanings already recorded on
the report, until the caller passes `--new-sense` to say its meaning is a genuinely different sense
rather than a paraphrase — then the row joins the main table like any other (`another-meaning-added`).
Exit codes carry that: 0 written-or-already-there (`added`, `another-meaning-added`, `unchanged`), 1
nothing written, 2 `undecided-sense` — a decision owed by the caller, never a blind retry. That
safety is what retired `process-batch.workflow.js`'s serial glossary merge — do not reinstate a
"report candidates, merge later" stage. `vkb glossary scan` still only reports.

Three properties in `lib/knowledge/glossary/GlossaryWrite.ts` make that safe, and none of them is
optional. **Mutual exclusion**: read-modify-write on a shared file is not made safe by an atomic
write, since two agents that both read the table before either wrote it produce two new files, each
missing the other's row, and the second rename wins silently — an exclusive lock file around
read-decide-write is what actually serialises them. **Atomic replacement**: the new content is
written to a temporary file and renamed over the glossary, so a crash mid-write leaves the previous
glossary intact rather than a truncated table. **Additive only**: a term arriving with a meaning the
glossary already records is skipped, and one arriving with a *different* meaning is either refused
(`undecided-sense`) or, under `--new-sense`, appended as one more row beside the meanings already
there — never written over one.

**Why the caller has to say `--new-sense`.** Acronyms legitimately have several meanings, and
sameness of meaning is judged only by exact match after normalisation, so the command cannot tell
`Total Cost of Ownership` against `Totale eigendomskosten` (one meaning, two wordings) from `PR` as
a press release against `PR` as a pull request (two meanings). The agent that read the document can,
so the command makes it state that judgement instead of guessing: a paraphrase is dropped and the
glossary's wording reused, a different sense is re-run with the flag. The tool still authors no
meaning — the flag is the caller's claim, recorded by where the row lands. Until 2026-09-16 the
second meaning was filed as a `conflict` row in a conflicts section, with a "conflicts with" note, for
a person to settle, and exit 2 meant a person was needed; one batch run filed ~155 such rows, most of
them paraphrases, and the entry in [`decisions.md`](./decisions.md) records what that cost. `--new-sense`
on a term with no meaning yet is harmless (`added`); together with `--uncertain` it is refused, since
a meaning nobody has settled cannot be claimed as a distinct sense of anything.

**Nothing writes a conflicts section any more, and every reader still accepts one.** A legacy or
hand-made conflicts section still parses, its rows still count as meanings the glossary claims — so
a new meaning arriving against one is `undecided-sense` like any other — `--uncertain` still never
lands in it, and `vkb open`'s Glossary tab still marks its rows disputed. Existing conflict rows are
not migrated; a person may move them into the main table by hand.

The report a caller gets back carries the outcome (`added`, `another-meaning-added`, `unchanged` or
`undecided-sense`), the section written to, the meanings the glossary already held that a reader
should see — the other senses beside an `another-meaning-added` or behind an `undecided-sense`, the
settled ones that refused an `--uncertain` filing, or, on a plain `added`, the
unresolved rows this new meaning now leaves standing as stale — and the reason nothing was written,
or what still needs attention. `--uncertain` files a term whose meaning the corpus never settles
rather than an established one; `--section` writes into a named section instead of the one the
outcome would choose.

### The lock

Four things about that lock cost a review round each, and all four are counter-intuitive:
**an empty lock file means ALIVE** (it is the window between exclusive-create and writing the pid —
reading it as "nobody home" let a waiter evict a holder standing right there); **`EPERM` from
`kill(pid, 0)` means ALIVE** (the process exists, it is just another user's); **release verifies
ownership** before unlinking, because a process that had stolen a lock otherwise deletes its
successor's; and matching is **exact after normalisation**, so a paraphrase of a meaning already in
the glossary is `undecided-sense` rather than `unchanged` — which is why the batch prompt tells agents
to `vkb acronym` first, and why a paraphrase is the caller's to drop rather than the tool's to spot.
`variantsOf` must never word-split a multi-word cell: doing so made every word of a phrase a key, so
an unrelated term sharing one word was refused as a competing meaning of it.

### Acronyms

The key an abbreviation is matched on is `normalizeAcronymKey`: lowercased, with every dot removed
and runs of whitespace collapsed. Dots are a spelling choice rather than part of the term — a row for
`B.V.` must answer a lookup of `B.V`, `BV` or `b.v.`, and must stop `vkb glossary scan` from
re-suggesting the same term because it spelled the dots differently. Both sides of every comparison
go through that one function. `variantsOf` gives a first cell its keys: the `/`-separated parts, each
with any parenthesised note stripped, **plus the whole cell as one key**, because a separator can
occur inside one term — `I/O` split into `I` and `O` yields two forms the tokenizer drops as too
short, so the row would compile to nothing while `vkb acronym "I/O"` went on matching it.

`vkb glossary scan` is `lib/knowledge/glossary/Glossary.ts`, and it is deliberately an **assist, not
an author**. It produces a to-resolve list — term, how often, where, one snippet, and the spelled-out
form when the document itself spells it out — and it never writes to the glossary, because deciding
what a term *means* in this corpus takes reading the full context around every occurrence, which is
exactly the judgement this tool does not have. A candidate is 2–6 characters starting with a capital.
The noise filtering is kept simple on purpose, so its behaviour stays predictable: anything the
glossary already lists, in any of its variants; roman numerals, which are chapter and version
numbering and never abbreviations; a short list of all-caps words that are ordinary words in any
corpus (`OK`, `FAQ`, `NB`, …); stopwords of the corpus language written in caps, since headings shout
"DE", "THE", "VAN"; and occurrences on a shouting line, where every word looks like an acronym.

### Per-document language

The stopword scoring behind the corpus-wide `content_language`
suggestion runs per document at extract time, is recorded in the sidecar and prefills the card's
`language` field. Empty is a real answer, not a gap: a title slide or a sheet of figures is not
one language or the other, and the corpus setting applies. It is *prefilled*, not derived — a
stopword vote loses on a deck of English product names in a Dutch corpus — so a reader confirms or
corrects it like the title.

The corpus-wide suggestion itself is `lib/content/language/Detect.ts`, and it is a **suggestion
only**: `content_language` selects the tokenizer stopwords and the card labels, so a wrong value
quietly degrades search quality, but it is also a corpus-wide editorial decision, so vkb prints the
command and leaves the choice to the human. It samples 25 extracted files at 4,000 bytes each —
enough text to be conclusive, cheap enough to run on every sync — and says nothing at all below 500
sampled words, where the stopword ratio is noise and a corpus of three title slides can put any
language on top by accident. Above that it opens its mouth only when the winner actually looks like
prose in that language (a stopword ratio of at least 0.08) and beats the configured one by a clear
margin (1.5×) rather than a rounding difference.

### Stopwords and field labels

Language: one `content_language` per corpus; stopwords come from that pack only, but **label
parsing is unioned across all packs** — the glossary's header cells and the markers of an uncertain
section — so a mislabeled corpus still parses. That union is a
trap for anything vkb *writes*: reading `glossaryHeader[0]` to build a header row put "Abbreviation"
into a Dutch glossary. Written vocabulary comes from the pack's own single-value fields
(`affirmativeValue`, `glossarySections`, `glossaryColumns`), never from a unioned list.
`glossarySections` holds one title, `uncertain`, since 2026-09-16: the `conflicts` title and the
`conflictsWithLabel` phrasing went when nothing wrote a conflicts section any more, and what still
recognises a legacy one is a reader, which never needed the written vocabulary.

Two packs ship in `lib/content/language/Language.ts`: `en` (English) and `nl` (Dutch). A pack carries
the language's display name, its stopwords, the card-field labels, the written yes/no words, the
glossary header cells, the markers that make a
section an uncertain one, and the glossary's own uncertain-section title and column names. Adding a language is adding one entry to `LANGUAGE_PACKS`.

### The Glossary tab

`vkb open`'s Glossary tab (`lib/ui/web/GlossaryTab.tsx`) is the lookup built for the situation the
glossary exists for — a document full of abbreviations and a reader who needs to resolve them faster
than a table scroll allows: search on the left, a stack of opened entry cards on the right, newest on
top. It is a **projection**: nothing on it is authored, and everything comes from the glossary file,
read through `loadAcronyms` when the tab asks `GET /api/glossary`, so there is no generated copy to
fall behind the file. The search ranks an exact token of the abbreviation first, then a prefix, then
a substring, then the same three over the meaning, and a context or section match last. Entries in a section the language pack recognises as "uncertain / still to verify" carry a badge,
so an unresolved meaning can never read as a settled one. A **disputed** entry is the other
unresolved state and is deliberately not the same badge — an uncertain row is nobody's reading, a
disputed one is two readings of the same term — and that badge has to reach *both* rows, because the
older one sits in the main table and would otherwise read as settled while the file it lives in says
it is contested. vkb no longer writes a conflicts section, so a disputed badge now marks a legacy or
hand-made one; several meanings of a term in the main table, which is what `--new-sense` writes, are
not disputed — each is a settled reading of a different sense.

## Rules and invariants

- The tool never authors an interpretation. `vkb glossary add` is the single, deliberate
  exception, and only to the *writing*: the caller supplies the meaning, the command supplies
  concurrency-safety. It is additive — nothing in vkb edits or deletes a glossary row, and a second
  meaning is written only as one more row, when the caller says with `--new-sense` that it is a
  different sense; without that it is `undecided-sense` and nothing is written, never an overwrite.
- The tool, code and comments are English; only corpus *content* vocabulary is localized,
  and all of it lives in `lib/content/language/Language.ts`.
- Do not reinstate a "report candidates, merge later" stage.
- `vkb glossary scan` still only reports.
- **An empty lock file means ALIVE.** **`EPERM` from `kill(pid, 0)` means ALIVE.** **Release verifies
  ownership** before unlinking.
- `variantsOf` must never word-split a multi-word cell.
- Written vocabulary comes from the pack's own single-value fields (`affirmativeValue`,
  `glossarySections`, `glossaryColumns`), never from a unioned list.
- Exit codes carry the outcome: 0 written-or-already-there, 1 nothing written, 2 `undecided-sense`
  (nothing written; the caller drops a paraphrase or re-runs a different sense with `--new-sense`).
- Nothing writes a conflicts section; every reader still accepts a legacy or hand-made one.

## Rejected alternatives

- **Filing a second meaning as a conflict for a person to settle — built, withdrawn 2026-09-16.**
  Most of what it filed were paraphrases, not disagreements; the caller now states the judgement with
  `--new-sense`. The measurement is in [`decisions.md`](./decisions.md).
- **Per-language BM25 — implemented 2026-08-14, superseded the same day by the stopword union.**
  Statistics per (collection, language), an 8-document floor, a proportional-allocation merge, index
  format v10 — all built, all tested, all removed. What replaced it is a **tokenizer** change:
  `buildIndex` drops the function words of every language the corpus holds, records that list in the
  index, and keeps one population. Superseded is the precise word, and it is not the same as solved:
  the split's premise — that IDF is incomparable across languages — remains true, and the union does
  not make it comparable. The measurement, and the over-stripping the union pays for, are in
  [`decisions.md`](./decisions.md); the ranking side of it is in [`search.md`](./search.md).

## Related

- [`search.md`](./search.md) — the tokenizer, the stopword union and the query expansions the
  glossary compiles into.
- [`extraction.md`](./extraction.md) — the sidecar the per-document language is recorded in.
- [`cards.md`](./cards.md) — the card's `language` field, prefilled from that detection.
- [`agent-workflow.md`](./agent-workflow.md) — why a batch agent runs `vkb acronym` before it adds a
  row.
- [`configuration.md`](./configuration.md) — `content_language` and `glossary_file`.
- [`ui.md`](./ui.md) — the page the Glossary tab lives in.
- [`reference.md`](./reference.md) — the flags of `vkb glossary` and `vkb acronym`, and the rest of the
  command reference.
