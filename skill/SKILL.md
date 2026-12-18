---
name: vkb
description: >-
  Use the vkb CLI to search, maintain and answer questions from a variable
  knowledge base built from a document corpus. Invoke this skill whenever the
  user asks about documents in a vkb working directory, its categories,
  acronyms, or "what's new" — and whenever the user asks you to process the
  documents they have just synced. Also use it before writing summaries, briefings or
  overviews that draw on the corpus, so answers are grounded in indexed sources
  with slide/page references.
---

# vkb — working with a variable knowledge base

`vkb` is the **variable knowledge base** CLI: it mirrors a source document directory into a
disconnected working copy, extracts text, keeps AI-written summary cards, and searches
everything with BM25 (slide/page anchors). One installation of the tool serves many corpora;
each corpus is a separate *working directory* holding its own copy + knowledge base.

Run it as `vkb …` (globally linked; it finds the working directory by walking up from the
current directory for `.vkb/config.json`, like `git`). Corpus-specific settings live in
`.vkb/config.json` (git-ignored). Read the working directory's agent instructions first — they
record that corpus's exact folder names, content language, and any local conventions. They live in
`CLAUDE.md`, where vkb owns the region between the `<!-- vkb:managed:start -->` / `<!-- vkb:managed:end -->`
markers and everything below it ("Local conventions") is the corpus's own — read both, and never
write inside the managed region, since `vkb update` rewrites it. Some working directories keep the
instructions in `AGENTS.md`, from when vkb wrote them there; `vkb update` moves those back into
`CLAUDE.md`. Where an `AGENTS.md` still holds text of its own beside `CLAUDE.md`, read both — vkb
leaves that alone and only says the two will drift.

## Ground rules

- A working directory has three content folders (names in `.vkb/config.json`; defaults shown):
    - `docs_dir` (`01 - Sources/`) — a **read-only mirror** maintained by `vkb sync` — never
      write there; edits would be overwritten and must not leak toward the source.
    - `kb_dir` (`02 - Knowledgebase/`) — the **system** knowledge base: summary cards,
      `_extracted/` — one folder per document, holding its extracted text, its sidecar and its rendered
      pages — the search index, glossary and INDEX.md.
      Everything vkb (or you) generates while *processing* the corpus goes here — never documents
      meant for the user. `INDEX.md` is **generated** by vkb: never edit it by hand — a
      hand-written one is moved to `INDEX.manual.md` the first time vkb regenerates it (it says so
      in its output), and its content has to be moved into the cards to survive.
    - `output_dir` (`03 - Output/`) — every Markdown document written **for the user to read**
      (overviews, briefings, analyses, answers). Organise it however suits the work; there is no
      prescribed subfolder structure, and nothing here is guaranteed to exist. Crucially, this
      folder is **write-only for the workflow**: you never read from it to answer a question or
      to build a new deliverable (see below).
- **Air-gap**: `vkb sync` only ever copies *from* the source *to* the working copy, never back.
  The source path is stored outside the working directory and
  is deliberately not shown by the CLI — treat it as none of your business: work from the copy,
  never search for the original location.
- The CLI interface is English; KB *content* (cards, syntheses) is written in the corpus's
  `content_language` (see `.vkb/config.json` / `CLAUDE.md`), which is also the language a
  deliverable is written in unless the user asks for another. `vkb init` leaves it at `en` as a
  placeholder — determine the corpus's actual language from the extracted text and correct it
  with `vkb config set content_language <code>`. It still matters after this fix: it selects the
  tokenizer's stopwords (and so search quality) and the words vkb *writes* into a scaffold.
- **A card is JSON, and its field names are fixed English keys** — `title`, `purpose`,
  `keyPoints`, `status`. Only the *values* are in the corpus language. There is nothing to
  translate and no second spelling of a label to get right: a JSON key cannot be mistranslated
  into a free-form property, so a translated heading can never silently drop whatever sat under it.
- **A card is a search signal, never something you read.** Its words decide which documents a
  `vkb search` finds, and `vkb open` shows it to the user — but no agent reads a card except
  through `vkb search`, where a hit that matched a card names its document and quotes nothing of
  the card. Card prose can mislead you, and nothing verifies it. So never open a card file, never
  quote one, and never use `vkb doc --card` (that rendering is for people): the evidence is the
  document's extraction, at the anchors the search hits name. The working directory's
  `.claude/settings.json` denies Claude's file tools the summaries folder — and `<kb_dir>/INDEX.md`
  and the search index `<kb_dir>/index/`, which carry card prose too — to back this up; the one way you touch a card
  is writing it, through `vkb card packet` and `vkb card fill`, and only the card you were handed to
  write — `vkb card packet` prints any card in full.
- Python (`sync.py` / `extract.py`) runs via the tool's shared venv — the CLI does this
  itself; never call system Python directly.
- Always cite the source document (relative path under the docs folder) and, where available, the
  slide/page anchor. **Never cite a slide, page or sheet the document does not have** — a reference
  the reader cannot look up is worse than none, and line numbers of the extraction file are not
  slide numbers. Anchors that `vkb search` returns are always safe. Beyond those, a slide or page
  *number within the document's real range* is also legitimate and is what a layout-verified claim
  needs: a slide holding only a chart yields no text, so search can never return it, yet it is
  exactly the slide a `vkb render` check is about. `vkb lint` enforces the range (it reads the
  document's declared slide/page count, not just the anchors search can return) and reports a
  worksheet name the workbook lacks. A document vkb has no page information for at all — a Word
  file, an e-mail — cannot be checked either way: cite its own numbering if it has one and say so,
  and lint will warn rather than block.
- Every path you hand to vkb (`card new`, `card move`, `diff`, `doc`, `glossary scan`, `render`) is
  relative to the working copy; one that resolves outside it is refused, so never pass an absolute
  path or a `../` path.
- Respect any confidentiality convention the corpus's `CLAUDE.md` defines: content may be usable,
  but warn the user when output might travel outside the workspace. The `confidential_markers`
  config key drives the card's Confidential field — a marker matches as a whole token of the
  *filename*, case-insensitively (tokens = split on everything that is not a letter or digit), so
  `conf` marks `Report [conf].pptx` but not `Conference 2024.pptx`, and a folder name marks
  nothing. Treat the prefilled value as a starting point, not a verdict.
- **Only documents the source labels allow may be used as corpus evidence.** `.vkb/labels.json` is
  optional — no file means every document is allowed, as it always was — and holds
  `{"mode": "blacklist"|"whitelist", "labels": {"<relpath>": "data"|"ignored"}}` over paths under the
  docs folder, each naming a file or a folder. The exact entry wins, else the deepest labelled
  ancestor folder, else the mode default (`blacklist` allows unlabelled documents, `whitelist`
  ignores them). An ignored document has no manifest record, extraction, card or index
  entry, so vkb commands can never show you one — but the docs folder still physically contains it,
  so **resolve the labels before using anything you opened, listed or grepped there by hand**. A card
  bundling ignored *and* allowed sources is kept (sync warns); read it as covering the allowed ones.

## Commands

Every option may be written `--top 5` or `--top=5`; an option given no value at all is refused
rather than quietly defaulted, because a `--depth` with the number forgotten asked for something.

| Command                                                       | Purpose                                                                                                                                                                                                                                                                                                                                                                                                       |
|---------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `vkb sync [--dry-run] [--no-copy] [--accept-deletions]`       | Mirror every source → working copy, each into its own mount (prompts for a source when none is set — required). A source that cannot be reached is skipped with a warning and the rest still sync; its documents are left as the manifest has them rather than being marked deleted. A source that *is* reachable but came out empty stops the run instead of invalidating a whole mount's cards — confirm with `--accept-deletions`. Then: diff vs manifest (SHA-256), log events, extract new/changed docs to `_extracted/`, **scaffold a card for every active document that has an extraction but no card**, rebuild the picture index and copy in any description the corpus already holds for a picture a freshly extracted document places, write each document's joined `full.txt`, rebuild the BM25 index, regenerate INDEX.md, **list the abbreviations this batch introduced that the glossary lacks**, and suggest a `content_language` when the text says otherwise. It also reconciles the changelog with the manifest, writing any event an interrupted earlier sync never appended (reported as "Recovered N changelog entr(y/ies)"). `--dry-run` writes nothing and names the files the mirror *would* copy or remove (up to 25, then "… and N more") — those are still unclassified, which is why the classification line beside them reads "No changes to the documents already in the working copy"; with `--no-copy` the source is not consulted at all and the dry run says so rather than claiming nothing is pending. **A human's command** — run it only when the user asks; a session never opens by syncing. |
| `vkb new [--done]`                                            | **The authoritative worklist**, printed as sections that answer different questions. **(1) What changed** since the last review checkpoint, grouped by category (top-level folder; a document in the corpus root gets `(root)`), with per-doc status (`extraction ✔/✘, card ✔/✘/stub/stale`), **the card's path**, a one-line diff summary for changed documents (`diff: 1 slide changed, 1 added`), the batch's unknown glossary candidates, and any possible move+edit. **(2) Cards needing prose** — every active document in the corpus whose card is an unfilled scaffold, was adopted by `vkb card move`, or is stamped behind its document, each with the card's path — the one to hand to `vkb card packet` and `vkb card fill`, never a file to open. **(3) Images awaiting a read decision** — a person's call (an exact `data` label on the file itself, set in the Labels tab of `vkb open`); report them and stop. **(4) Images needing a read** — yours: an image already labelled `data` on its own path whose reading is missing, or describes bytes the picture no longer has (`vkb extract fill`). An image is routinely labelled *after* the batch it arrived in was checkpointed, which is exactly why section 4 does not depend on the window. **(5) Pictures awaiting a description** — a picture **key** nobody has described that the coverage floor and the furniture rules offer a reader, listed once however many documents place it — and, whatever those rules say, every key whose description a check found unsound, its packet then carrying the rejected reading. **(6) Picture descriptions awaiting a check** — a stored description carrying no verdict. Sections 2–6 ignore the checkpoint entirely and are printed even when section 1 is empty: a checkpoint marks *events* reviewed, and work that was never done cannot be checkpointed away. All of it is re-derived from the files and the manifest, so it never depends on the output of an earlier sync. `card ✘` comes with the reason. `--done` sets the checkpoint after running `vkb lint` corpus-wide; the exact refusal conditions are in step 6 of "Workflow: processing new/changed documents". It also **installs the batch fan-out script** at `.vkb/process-batch.workflow.js`, refreshing a copy an older vkb left behind, and prints its absolute path when there is pending work (`batchWorkflowScriptPath` in `--json`) — this command runs immediately before every fan-out, which is what keeps that copy from ever being the stale one a batch is launched from. |
| `vkb batch prepare <describe\|verify-pictures\|create> [--group-size N] [--only "<relpath>\|<key>"] [--json]` | **How a fan-out is launched.** Generates the batch's workflow scripts under `.vkb/batches/<batch id>/`, one per group of documents (default 20), with **every document's whole `vkb card packet` already inside its agent's opening prompt** — so no agent spends a turn fetching text vkb had on disk before it existed, and the ~30 KB one tool result carries inline can no longer spill a packet to a file. It also writes a `<stage>.workflow.js` **driver** beside them and names it as `driver` in `--json` and the manifest: hand the workflow runner **that one path**, with **no `args`** — it starts every generated script, keeps a script that throws away from the ones beside it, and returns one merged summary. A single generated script is still a `scriptPath` of its own, which is how one group is redone after a fix. `create` covers the cards that still need prose (the worklist's own second section, plus a document that changed in this window whose card has not been re-read). `describe` covers every picture **key** nobody has described that the coverage floor and the furniture rules offer a reader, plus every key whose description a check found unsound (its packet carrying the rejected reading), and `verify-pictures` every stored description carrying no verdict — and they come **first**, because a description reaches a card's writer only spliced into the joined text its packet prints: a card written before its pictures are described is written from a document with holes in it, and nothing afterwards says so — a description moves no manifest version, so the card never reads as stale. They are two commands because the checking prompt is built around what the describing run stored, which does not exist until that run has ended. `verify-pictures` also prints that its driver sends you back to `describe` when a verdict comes back unsound. A picture stage packs twenty keys to an agent and hands a key to **exactly one** agent: two readings of one crop is a finding for a person, which `vkb picture fill` reports at exit 2 rather than resolving. **A card has no second stage**: cards are search signals and nothing verifies them, so `vkb batch prepare verify` and `vkb card verify` exit 1 saying so. `--only` (repeatable) narrows the batch — a relpath on the card stage, a key or label on a picture one — and refuses an item this stage has no work for. A packet too large to embed is **never truncated**: that document keeps the fetch-based prompt and is named on stdout and in the batch manifest — and so does a document whose card already holds authored prose (stale, adopted, or a scaffold somebody half filled), because card prose is never written under `.vkb/batches/`, which every agent of the batch can read. A document with no extraction is skipped rather than prepared, and `vkb new` still lists its card with the reason. Images awaiting a read decision are listed and never prepared. Reads the corpus and writes only under `.vkb/` — safe in the orchestrator, banned in an agent like every other write. |
| `vkb card new "<relpath>"`                                    | Scaffold the summary card (`<name>.json`) at the right place, with only the deterministic fields prefilled (source path, title from the filename stem, language, confidentiality marker) and the source version stamped in. The date is **not** prefilled — a file's `created`/`modified` property dates the file, not the document, and corpus files are copied and re-exported — so it is written by whoever reads the document, from the date the document gives itself. The authored fields stay empty — they are yours to write, with `vkb card fill`. `vkb sync` does this automatically; use the command for one-offs and for corpora synced before that existed. Two documents with the same filename get distinct card names (`Report (Q2).json`).  |
| `vkb card fill "<card path>" [--restamp]`                     | **How a card is written.** Pipe the fields you authored as one JSON object on stdin; the command merges them into the card, validates the result and only then writes, so a card that would not load never reaches disk — a defect comes back as a field path (`keyPoints`) with nothing written, while you still hold the reason you wrote it. Fields you omit are left as they are, so a second fill can correct one field. The derived fields are **ignored** and reported as ignored — which fields those are, and why you never edit the card file directly, is step 2 of "Workflow: processing new/changed documents". The card path is the one `vkb new` prints (absolute, or relative to the knowledge base). **`--restamp` is the one way a card's version ever moves forward**: it stamps the card against the document's current manifest version, a claim you may only make having re-read the card against the current extraction — so it goes on the *final* fill of a `stale` or `adopted` card, and without it such a card keeps reporting as pending and `vkb new --done` refuses. It refuses, writing nothing, while a source of a format vkb extracts has no extraction — there was nothing to re-read — and warns on stderr when the fill changed neither `purpose` nor `keyPoints`. |
| `vkb card packet "<card path>"`                                | **Everything needed to write or revise one card, in one read** — run it before anything else on that card. It prints the card as stored (the exact shape to send back to `card fill`, derived fields left out) with the field contract; the document map from the sidecar, every flagged anchor resolved to the `page-<N>.png` an agent opens and the tables with their cells in a grid; the glossary rows the document already uses (reuse their wording) and the candidates it does not define; the diff for a stale card; this corpus's own conventions from below the managed region of `CLAUDE.md`; and the extraction itself, cut into parts under the 30 KB one tool result may carry inline (`--part 2`, `--part 3`, … continue it; the first line of every part says how many there are). Measured reason: a card agent used to spend thirteen of its seventeen turns fetching these one command at a time, re-reading its whole context on each. |
| `vkb card move "<old relpath>" "<new relpath>"`               | Adopt the existing card of a document that moved *and* was edited (which sync cannot detect, so it surfaces as DELETED + NEW): rewrites the card's source path, moves the card to the location the new path implies, removes the unfilled scaffold sync wrote for the new document wherever it stands, and sets its `sourceVersion` to `"adopted"` — *adopted, not yet re-read*. When another card already occupies the target location — a written one, or the scaffold of a different document sharing the name — the **file move** is skipped and the collision printed — the card is still re-pointed at the new document and stamped, so reconcile the two by hand. **Run it before `vkb new --done`**: sync holds the old card and extraction of a possible move + edit until the checkpoint and removes them at the first sync after it. Whether the two paths are the same document is your call, and so is the follow-up work — see "When documents move or disappear". |
| `vkb picture packet "<key>" ["<key>" …] [--json]`             | **Everything needed to describe one or more pictures, in one read** — run it before writing anything about a picture. Per key: the crop's path (`_extracted/<relpath>/pictures/<key>.png`), the record's kind and coverage, and, per document that places it, the unit it sits on with that unit's own text. **The unit text is for legibility only.** The description must not depend on it: the same words are spliced at every placement of that key the corpus holds, so a description says what the picture SHOWS and never what it is doing in this document. For a key whose description a check found unsound it also prints that reading under a `REJECTED` heading, with the checker's `unresolved` notes as what did not hold — evidence of a mistake, never a draft: describe the crop afresh. It writes nothing; a key no document places is reported and exits non-zero, and over a missing or out-of-date `index/pictures.json` it says to run `vkb index` rather than that no document places the key. |
| `vkb picture fill "<key>" [--replace] [--json]`               | **How a description is written**, and the only writer of one. Pipe `{ "kind": "chart\|diagram\|screenshot\|photo\|table\|map\|other\|logo\|decoration", "description": "what the picture shows and what it says", "text": "the words legible in it, verbatim — '' when it carries none", "describedFrom": "crop"\|"bytes" }` on stdin. The key is the 64-character sha256 the sidecar's `pictureRecords` state — **the picture's identity, not the document's** — so one diagram pasted into three decks is described ONCE and the description is written into all three of their folders. `logo` and `decoration` are how you say a picture is furniture the rules missed; the join splices such a description as a one-line marker. A stored verification is DROPPED when the description or the legible text changes, and kept when an identical re-fill changes neither — so new words for a key a check found unsound go to the next check. **The exact words a check judged NOT sound are refused at exit 1**: write a fresh description from the crop; a person who disagrees with the checker records their own verdict with `vkb picture verify "<key>"` instead. It **refuses at exit 2** when the copies already stored disagree with each other — two describers were handed one picture, which is a finding for a person and not yours to settle; `--replace` is theirs. Exit 1 is an unusable patch, a key no document places, or those rejected words; over a missing or out-of-date `index/pictures.json` it says to run `vkb index` rather than that no document places the key. |
| `vkb picture verify "<key>" [--json]`                         | **How the checking pass leaves a trace**, and the only writer of that record — never the describer's to run. Pipe `{"sound": true\|false, "unresolved": ["…"]}` on stdin once you have checked a description somebody else wrote, against the **crop** and not against the document's text: a description that agrees with the slide's prose and disagrees with the chart is exactly the case this pass exists to catch. You may not rewrite the description — a correction signed by the reviewer is one agent writing and approving one reading. An unsound verdict sends the key back among the pictures awaiting a description, with your `unresolved` notes in its packet as what did not hold — so write them as what the crop does or does not show. Absent means unknown, never unsound. A person who disagrees with a checker's verdict records their own the same way. Over a missing or out-of-date `index/pictures.json` it says to run `vkb index`, as `fill` and `packet` do. |
| `vkb search ["<terms>"] [--nl "<terms>"]... [--en "<terms>"]... [--also "<terms>"]... [--top N] [--category X] [--lexical] [--json]`     | BM25 over summary cards (2.5×) and full extracted texts (1×), chunked per slide/page so hits carry anchors like "slide 12". **A card ranks and is never shown**: a hit that matched a document's card names that document with `(matched on its summary)` and no snippet, and carries no card path — what the document says is in its extraction, at the anchors its other hits name. It answers in **one section, DOCUMENTS**, ranked and limited as a whole — `--top` is the documents (default 12); at most 3 chunks per document are returned, so a `--top 20` is spread across documents rather than 20 hits in one deck — use `vkb context "<string>" --path "<relpath>"` when you need every occurrence inside one document. The heading says "showing N of M", so you can see when the list was cut. `--category` filters by top-level folder (case-insensitive; root documents are `(root)`). Every hit is scored against **one population**, so `--top N` is the N best and two scores mean the same thing. A corpus holding more than one language is **tokenized** with the stopwords of all of them, so an English document in a Dutch corpus is not ranked first for the word "the". Stopwords are matched **case-sensitively**: `the` and `The` are function words, `THE` is not, which is what keeps `IT` and `AS` searchable as the abbreviations they are rather than deleting them as English pronouns. Every hit carries a `language` — its card's, or the extraction sidecar's confident detection, or the corpus `content_language` — and the human output prints it once the documents in the results span more than one. **Beside the document a hit names, it shows what that document's card says about its standing when that is worth your attention — `[draft]`, `[archived]`, `[duplicate]`, `confidential`** — and none of them moves the ranking: a draft is still evidence of what it says, and an answer resting on one says so. Stale indexes rebuild themselves: search notices a card newer than the index and rebuilds before answering, so a session that has just written cards searches the corpus as written. Output documents are not indexed. **Always ask in both languages: `--nl "<terms>"` and `--en "<terms>"` each give the question in one language**, repeatable, and the bare terms become optional once either is given. Each phrasing is one more ranking fused by rank, and **each language's own best 3 documents stay in the answer however the other phrasings rank them** — a document only one language reaches is exactly the one a fused ranking would otherwise cut, because a document both phrasings reach outranks it. The `matched:` line tags each phrasing `[nl]` or `[en]`. **`--also "<terms>"` is repeatable and asks the same question in another phrasing** — an acronym, a synonym — in **one call**, and the rankings are fused by **rank**, so a document answering two phrasings beats one answering either alone. A fused hit prints `#N` and a `matched:` line and **no score**: several queries are several scales, so there is no number to compare. One query alone is the search it always was, scores included. **A query word the index holds no document for is widened for you** — a glossary abbreviation expands to its meaning and back, an inflectional suffix is stripped, a compound is split into two indexed halves — always below the weight of what you typed, and always reported on an `expanded "<query>":` line before the results, so read it: a hit reached by an addition is otherwise indistinguishable from one that matched what you asked. If it says the glossary expansions are not built, run `vkb index`; search never builds them itself. **DENSE retrieval is fused in as one more ranked list BY DEFAULT** (since 2026-09-17 — you ask for nothing), so a slide that says the thing in other words is reachable by a query sharing no token with it — expansion can widen `klanten` to `klant`, and cannot widen `klantreis` to `customer journey`. Every hit then carries a `rankers:` line (`matchedRankers` in `--json`): `bm25, dense` is a hit the two agreed on, and **`dense` alone is a hit no word you typed occurs in** — read those first, they are what the fusion is for, and the heading counts them as "(N found only by meaning)". A fused answer is fused whatever the query count is, so it prints `#N` and never a score. It needs a corpus that has a dense store; when there is none the search answers lexically and exits 0 — **on one stderr line naming the command that fixes it**, unless the corpus never configured a model at all, where it says nothing and `--json` reports `fallback: "disabled"` instead. So read that line rather than checking first. `--lexical` is BM25 alone, for when you want to see what the words alone reach; `--hybrid` is still accepted and changes no hit. After a session in which you wrote cards, run `vkb index` before searching: search rebuilds the BM25 index when it finds a newer card and never rebuilds the dense store, so the store is behind until `vkb index` runs. **On a corpus whose owner has rated its documents, every hit also carries a `reliability:` line** — five stars and the number — and a single-query hit then prints `#N` beside its score, because the rating has reordered the list and the position, not the score, is the ranking; a corpus that has rated nothing prints neither. Prefer `--json` for machine-readable hits: it emits `documents` with `documentMatchCount`, plus `queries`, `languagesPerQuery`, `expansionsPerQuery`, `ranking` / `fallback` / `denseModel` / `denseOnlyDocumentCount`, and `rank` / `matchedQueries` / `matchedLanguages` / `matchedRankers` / `reliability` / `status` / `confidential` / `matchedKeyPointAnchors` on every hit — present with or without any flag, so read `ranking` rather than assuming what you asked for is what you got. A hit that matched a card carries `anchor: "card"` and an empty `snippet` — and **`matchedKeyPointAnchors` names where in the document to start reading**: the anchors (`"slide 12"`, `"page 4"`) cited by the key points your words occur in **and held by this document** — a citation the document cannot support is a `vkb lint` finding rather than an anchor here — which are the document's own unit names and not a word of the card. Take one to `vkb context --anchor "slide 12" "<relpath>"` and read the document. It is empty on every other hit, and empty on a card hit whose matched key point cites nothing; the human output never prints it. |
| `vkb coverage [<file>] [--nl <file>] [--en <file>] [--per-section N] [--depth N] [--category X] [--not-near] [--max-sections N] [--lexical] [--json]` | **A draft or an outline read as a set of queries.** It cuts the file into sections — blank-line paragraphs under the nearest Markdown heading, fenced code dropped, a paragraph under 200 characters merged into the next — searches the corpus once per section, and lists per section the documents that came nearest, each marked `cited` or `UNCITED`. **Give it the draft in both languages: `--nl <file>` and `--en <file>` are two versions of one draft** — the deliverable and its translation — and every section is searched once with every version's phrasing, tagged with its language, and once per language on its own; each language's own best 3 documents are then kept among that section's candidates (so a section can list more than `--per-section`), and a document only one language reaches is not missed. The versions must share a **heading skeleton** — text before the first heading in all of them or none, and the same heading levels in the same order; the heading words are never compared — or coverage refuses and names the first difference (`en has 3 heading(s) (levels 1 2 2), nl has 2 (levels 1 1); they first differ at heading 2 — …`). Inside a heading, equal section counts pair by position and unequal ones search each version's text under that heading whole (`pairing: "section"` or `"heading"`). A citation in either version counts, and `--not-near` lists only what no language came near. A bare `<file>` is a version with no language and reserves nothing of its own, so tag both versions; a language given twice, or two versions that are one file, is refused. `--json` adds `versions` (language, file, section count) at the top, `pairing` and each version's heading and excerpt per section, and `matchedLanguages` per candidate. Two moments, one command: over an **outline before you write** it is a reading list (per heading, the passages to open); over a **finished draft before you deliver** it is the omission check (per section, what the corpus holds that the draft never cites). `cited` is read off the **whole** draft, not the section a row appears under, and it recognises a corpus path, or a basename of six characters or more that has a letter, belongs to no other document and is not written after a folder — a draft citing a document by *title* alone counts as UNCITED, so a false UNCITED is the usual mistake; a false `cited` remains possible only where a basename is also a word the draft uses. Candidates are deduplicated **by document**: the question is which document was missed. `--not-near` additionally lists the in-scope documents no section came near at all, and **requires `--category`** — unscoped it names most of the corpus on any draft, which says nothing about the draft. `--per-section` is how many documents a section reports (default 5), `--depth` how far down each section's ranking a candidate may come from (default 20). A draft over 120 sections or 200 000 characters is refused with a message to split it. **The file is a query, never a source**: every candidate comes from the search index, which holds nothing under `<output_dir>`, so a draft can neither cite itself nor find the deliverable written beside it — this is the one command you may point at a path inside the output directory. Every row is a **candidate, not a finding**: whether an uncited passage belongs in the draft is your reading to make. |
| `vkb acronym "<abbr>" ["<abbr>" …] [--json]`                  | Glossary lookup (`glossary_file`, variants, double meanings); falls back to corpus occurrences when the term is unknown — including when the glossary has no rows yet (it says so and searches anyway). Only a *missing* glossary file is an error; an unknown term exits 0, the way `search` answers "no match". **It takes as many terms as you have, and asking for them in one call is the point**: one call parses the glossary and loads the search index once, and each answer costs you its prose for the rest of the session — a measured batch run spent 565 one-term calls on ~90 documents because the CLI allowed nothing else. Each term is answered under its own heading; a single term prints the plain form it always did. `--json` is the terse form for a caller that only wants the meanings: `{ schemaVersion, glossaryFile, glossaryEntryCount, results }` with one `{ term, outcome, glossaryMatches, nearMatches, corpusSearch, documents }` per term. `outcome` is `glossary` \| `corpus` \| `unknown` \| `not-checked`, and the last two are **not** the same answer: `unknown` says the corpus was searched and holds no occurrence, `not-checked` says the fallback never ran — so only `unknown` is a term to record as unresolved. `corpusSearch` says which fallback fate produced it: `not-attempted` (the glossary answered) \| `searched` \| `term-too-short` (nothing survives tokenization, as for "R&D") \| `no-index` (no readable index — every index-format bump makes every corpus's index unreadable at once, so this is the answer for every term in the call, not an odd one; run `vkb index` and ask again). |
| `vkb glossary scan [<relpath>] [--pending] [--json]`          | Abbreviation candidates in the extracted text that the glossary does not list yet: term, occurrence count, documents, one context snippet, and a spelled-out *hint* when the text defines it itself. Scope is explicit: one named document, `--pending` for exactly the documents `vkb new` lists (what a batch run wants), or — with neither — the **whole corpus**. On a document without an extraction it says so and exits non-zero. **It never writes to the glossary** — it is a to-resolve list. The meaning stays yours to research; `vkb glossary add` does the writing.                                                                                            |
| `vkb glossary add "<term>" "<meaning>" [--context "<t>"] [--uncertain] [--new-sense] [--section "<h>"] [--json]` | **Record one term.** The only command in vkb that writes a file a person otherwise owns, and the reason a fan-out no longer needs a serial glossary pass: it takes a lock around read-decide-write, so concurrent callers cannot lose each other's rows, and replaces the file atomically. **Additive only** — it never edits or deletes a row. A new term is written (`added`). A term the glossary already records with this meaning, after light normalisation, is left alone (`unchanged`, and a success). A term it records with a *different* meaning is **not written** (`undecided-sense`, and the report's `existingMeanings` lists what it already says): sameness is judged only by exact match, so the command cannot tell a paraphrase from a genuinely different sense, and you — who read the document — must say which. A paraphrase is dropped: reuse the glossary's wording. A genuinely different sense (acronyms legitimately have several — `PR` is a press release in one deck and a pull request in another) is re-run with **`--new-sense`**, which appends it to the main table as one more row (`another-meaning-added`); `vkb acronym` then prints every meaning with "context decides". `--new-sense` on a term with no meaning yet is harmless (`added`), and it is refused together with `--uncertain`. `--uncertain` files a term the corpus never spells out into the uncertain section instead of forcing a guess, and is **refused** for a term the glossary already settles — filing that as unknown would shadow a reading somebody made. `--section` overrides where the row lands. A `\|` in any cell is refused rather than escaped, and so is a term the glossary's own parser could not read back (under two characters, a table separator, a column heading). **Exit codes:** 0 written or already there (`added`, `another-meaning-added`, `unchanged`), 1 nothing written, **2 `undecided-sense`, nothing written** — the one outcome a caller must decide on rather than treat as done or retry blindly: drop the paraphrase, or re-run with `--new-sense`. It still never *invents* a meaning: what moved into the tool is the writing, not the judgement — and `--new-sense` is the caller's judgement stated, not the tool's. |
| `vkb doc "<relpath>" [--card] [--json]`                       | One document: manifest metadata, its history in the corpus event log, its reliability rating, and **the card's path** — the one to hand to `vkb card packet` and `vkb card fill` — but never what the card says. `--json` is those facts as data. `--card` renders the card and `--card --json` prints it as stored: both are for a person looking at the card, **never for you** — a card ranks documents in `vkb search` and is never read, and a correction is written from `vkb card packet`, which prints the card in the shape `card fill` takes back. |
| `vkb extract "<relpath>" \| --all [--no-render]`               | Re-run the extraction machinery on one document or the whole corpus — extraction, the `meta.json` sidecar, per-document language detection, layout-risk flags and pre-rendering — outside sync's "the source changed" trigger. **Version-neutral by construction**: the source bytes are unchanged, so no manifest version moves, no changelog entry is written and no card is touched or reported stale. `vkb status` says how many extractions predate the current extractor and prints this command; run `--all` once after a vkb upgrade, not document by document, because a corpus that straddles two extractors buries the next `vkb diff`'s real change under reorder noise. **A human's decision** on a whole corpus — it can take minutes and re-renders every document; run `--all` when asked, and the single-document form freely. |
| `vkb extract fill "<relpath>"`                                | **Store your reading of an image as its extraction** — the one extraction vkb keeps rather than produces. A picture has no text layer, so its content reaches the corpus only if you look at it and write it down; the fields you wrote arrive as a JSON object on stdin, exactly like `vkb card fill`: `{ "text": …, "shape": "nodes-and-edges" \| "chart" \| "prose" \| "table", "legibility": "full" \| "partial" \| "none", "method": "how you read it" }`. In `text`, write down what only the pixels carry — colour codes, connector styles, the legend, what is illegible — and mark every charted value `[labelled]` (read off a data label) or `[measured: …]` (read off an axis, with how), so a later reader knows which numbers are the chart's own and which are yours. vkb validates them, stamps the image's sha256, the provenance marker, one unit with **no anchor** and `extractorVersion: null` (there is no extractor, so nothing may ever think it can regenerate a reading), and ignores those fields if you send them. Call it **before** `vkb card new` / `vkb card fill`. **An image is unpaginated**, like a `.docx` or an `.msg` — no regions, no grid, no per-part anchors: a citation names the image and the lookup is its extracted text, reached with `vkb context --path "<relpath>"`. **Permission is per file and is not yours to grant**: only an exact `data` label on the image's own path allows a read, and a `data` label inherited from a folder does not — a folder marked `data` says its documents are corpus evidence, not that this picture is worth a read and that your reading may be quoted as evidence. `vkb new` lists undecided images in their own group; report them and stop, and never edit `.vkb/labels.json`. The reading is keyed on the image's sha256, so a changed picture reports stale rather than being served silently, and `vkb context`, `vkb search` and `vkb doc` all label the text as an authored reading where they serve it. |
| `vkb render "<relpath>" [--page N]`                           | Render the document's pages to PNG under `<kb_dir>/_extracted/<relpath>/pages/` and print the file paths so you can open them — the renderer the verification workflow requires. Converts to PDF along a chain per file type and platform, **LibreOffice first everywhere** (a deck: LibreOffice → PowerPoint → Keynote on macOS, LibreOffice → PowerPoint on Windows; a Word document: LibreOffice → Word; a spreadsheet: **LibreOffice only, deliberately**, because Excel's scripted export covers just the active sheet; a PDF passes through unconverted; on Linux every type goes through LibreOffice, there being no native office application to fall back to), then rasterizes with `pdftoppm`. LibreOffice leads because it is the only converter measured to keep every chart — Keynote exports native charts as empty plot areas and drops text highlighting, which looks like a finding about the document rather than a converter failure. Its own cost is cosmetic: substituted metric-compatible fonts, and U+2011 rendered as `□`. Cached per page, and a fresh run names the converter that produced the PDF — worth noting in what you verified (a cached run reports `[cache]`, a PDF `[none (already a PDF)]`). `--page N` counts from 1. |
| `vkb context --anchor "slide 12" "<relpath>" [--extracted-only] [--json]` | **One anchor's text, instead of the whole extraction.** The read to reach for when you are verifying a single claim: a 90-slide deck costs one slice rather than a full-document read. The slice is cut out of the JOINED text at that unit's own offsets, so what comes back is exactly the span the citation stands for — the slide's own text plus the blocks spliced under it (a reviewer's comment, a chart's plotted values, whatever anybody wrote about a picture), and never a neighbouring slide. The join's header line and its document-level blocks — the outline, the headers and footers, written once at the top — stand above every unit and are in no slice. `--extracted-only` gives the measurements-only view instead: the mechanical extraction and the sidecar's own blocks, with no picture description anywhere — what to ask for when a claim rests on a picture and has to be checked against the crop rather than against another agent's words. An anchor the document does not have is refused with the ones it does have. |
| `vkb diff "<relpath>" [--json]`                               | Slide/page-aware diff between the archived predecessor (`_extracted/<relpath>/previous.v<N>.txt`) and the current extraction: which anchors were added, removed or changed, with the changed lines. What a stale card is revised against — `vkb card packet` prints the same diff for one.                                                                                                                                                                        |
| `vkb lint [<subfolder>] [--json]`                             | Check every summary card's slide/page/sheet references against the anchors its sources actually have, so no card cites a slide the document does not contain. Also flags unfilled scaffolds (`card-is-stub` — `purpose` or `keyPoints` empty) and cards `vkb card move` adopted (`card-adopted`) — **always errors**, wherever in the corpus they are, since only vkb itself creates those two states. A card trailing its source's version (`card-stale`) is an error for a document in the batch `vkb new --done` is about to checkpoint and a warning outside it. A card that does not parse or does not match the schema is `card-unreadable`. A source that left the corpus (`source-deleted`), a sheet citation naming an unknown worksheet and a unit mismatch only ever warn. A `<subfolder>` scopes the run to the cards under it. Exits non-zero on errors (warnings never block). |
| `vkb status`                                                  | Key figures: corpus, working copy, documents, last sync, index size, pending events, checkpoint, cards (with the count whose *anchors* do not resolve) and **Cards awaiting prose** — documents without a card, unfilled scaffolds and cards behind their source, counted from the worklist's own rows — in-scope documents only, the ones `vkb new` lists under "Documents needing a card" and "Cards needing prose" — rather than from a sync's output. A non-empty "Cards awaiting prose" means `vkb new` has work for you even if the last sync was quiet. (The source path is not disclosed.) |
| `vkb config [show \| set-source <path> \| set <key> <value>]` | Show config, point vkb at a source directory to mirror (stored privately), or update one of the settable keys (it lists them when you name an unknown one; `project_id` is not among them). The keys worth knowing: `content_language`, `confidential_markers`, `render_converter` — `auto` by default (walk the chain above, LibreOffice first), or pin `powerpoint` / `keynote` / `word` / `soffice` when the chain picks the wrong application (pin `powerpoint` when a document needs the native typography; avoid pinning `keynote`, which loses charts and highlighting) — and `render_dpi`, the resolution of the page images agents read (`150` by default, 50–300 — lower it only after measuring page reads at both resolutions, since the model downscales large images on its side and legibility is the certain cost; a changed value applies when a document is next rendered — sync re-renders only what it re-extracts, so `vkb extract --all` is the corpus-wide re-rasterisation, from the PDFs already on disk).                                                                                                                                                                                                                                                                                                          |
| `vkb source [list \| add <path> [--mount <name>] \| remove <mount> [--purge]]` | The sources this corpus draws from. A corpus may have several, each mirrored into its own folder of `01 - Sources/` — its **mount** — which is then the first segment of every document path below it. `list` shows mount, kind and reachability but never the paths (they are private, like the rest of the source configuration). Adding a source to a corpus whose existing source is mounted at the copy *root* is refused once anything is indexed: re-mounting it would rename every document its cards cite. `remove` keeps the copy and the manifest untouched unless `--purge` is given. |
| `vkb index`                                                   | Rebuild the search index and the generated INDEX.md (sync normally does both).                                                                                                                                                                                                                                                                                                       |
| `vkb update`                                                  | After a vkb tool upgrade: bring this working directory up to the latest layout (new config keys, missing directories, .gitignore entries, reference templates, stale index), rewrite the managed region of `CLAUDE.md` from the current template (creating it when absent, or — when `CLAUDE.md` is missing or is only the old `@AGENTS.md` import — migrating a legacy `AGENTS.md` into it and deleting that file; an unmarked hand-written file is kept as `<name>.manual.md` instead of being overwritten, and so is one whose markers are *malformed*, which it reports as such rather than as "no markers"), link this skill into the working directory at `.claude/skills/vkb` and `.claude/agents/vkb-document.md` — the restricted agent type the batch scripts ask for — to the repo's copy (a file of the user's own already at that path is left alone), and remove the `~/.claude/` install an earlier vkb made, so the skill loads only inside a corpus, install the batch fan-out script at `.vkb/process-batch.workflow.js` (a workflow runner reads only a script inside the working directory), remove the `.vkb/batches/` directories an earlier vkb prepared (their drivers spell a CLI that has moved), delete the `dashboard.html` and `glossary.html` an earlier vkb generated in the working-directory root (`vkb open` replaced both), and merge into the working directory's `.claude/settings.json` the permission deny rules that keep Claude's file tools out of every file holding card prose — the summaries folder, `<kb_dir>/INDEX.md` and the search index (`Read(/<kb_dir>/<summaries_dir>/**)`, `Read(/<kb_dir>/INDEX.md)` and `Read(/<kb_dir>/index/**)`, each with an `Edit(…)` beside it, added once and never duplicated; `vkb init` writes the same rules, and a knowledge base configured outside the working directory gets none and a notice) — they do not stop `grep -r` or a subprocess, and a session started in a subdirectory does not load them, so the rule that you never read a card stays yours to keep. If the file somehow holds two managed regions, only the first is refreshed and the rest are reported as stale — delete them. A pre-Output working directory is offered a folder migration first — the exact plan is printed and applied only after confirmation; **declining it skips only the folder work**, the `CLAUDE.md` refresh and everything else still run, and what was skipped is listed. Never touches human-authored content. |
| `vkb open [--port N] [--no-browser]`                          | **The user's local UI — never start it, with or without a browser.** It serves one page on 127.0.0.1 where a person reads the corpus and its cards, searches, reads the worklist and the lint, runs `vkb sync`, the index rebuild and the review checkpoint, attaches sources and org charts, edits the config, and — in the Labels tab — marks documents and folders DATA or IGNORED and rates how much they are trusted, writing `.vkb/labels.json`: a folder label applies to everything beneath it, a deeper label overrides it, nothing is written until Commit, and Commit enforces the result (an ignored document's card and extraction are deleted and the index is rebuilt without it; un-ignoring one makes the next sync treat it as brand new). **That page is a human's**: never start it, open it, act in it, or hand-edit the labels file to bring a document into scope. The embedding model you need is `vkb embed serve`'s, below. |
| `vkb embed serve`                                             | **Yours: start it once, in the background, at the top of a session in which you will search**, do not wait on it, and stop it at the end. It holds the corpus's embedding model open until stopped (Ctrl-C or SIGTERM), so every `vkb search` and `vkb coverage` — both of which fuse dense retrieval in by default — reuses the loaded model instead of paying a one-to-three-second model load per query. It serves no web server, no page and no token — it prints one line naming the model and port. There is one server per model per machine, shared across corpora: if the model is already served — by the user's `vkb open`, or another session — it says so and exits 0, and your searches reuse that one. With no `embedding_model` it says there is nothing to serve and exits 0; without `llama-server` or the downloaded model it names the fix and exits 1 — tell the user, and install nothing yourself. A `vkb sync` or `vkb index` beside it is ordinary. **Never start it inside a fan-out**: a long-lived process started by a subagent is one nobody is left to stop. |
| `vkb embed install [<model>]` · `vkb embed status`            | `install` downloads the embedding model into `~/.vkb/models/` — **the only command in vkb that reaches the network**, pinned to a revision hash and refused unless the sha256 matches. It is a several-hundred-megabyte download and machine-wide rather than corpus-wide, so it is **the user's call**: report that the model is missing and what to run, do not run it yourself. `status` is yours to run freely — it says where `llama-server` is, which models are on disk, which one this corpus is configured for and whether this machine has the model loaded, by `vkb embed serve` or by `vkb open`. It reads and probes only. |
| `vkb copilot brief "<task>" [--search "<terms>"]... [--category X] [--docs "a;b"] [--top N] [--per-prompt N] [--name <slug>] [--no-sources] [--json]` | Build a prompt pack for an *external* assistant that can read the source documents but cannot browse folders (the case it is written for: Microsoft 365 Copilot on the SharePoint site the source syncs from). vkb selects the documents — BM25 search, a whole category, or by name — and writes self-contained prompts under `<output_dir>/copilot/<slug>/`: the working rules, the documents with their deterministic facts and **real anchor ranges**, one prompt per batch of `--per-prompt` documents (default 7, under Copilot's cap of 10 file references), a consolidation prompt when there is more than one, and an adversarial verification prompt. It also copies the documents themselves into the pack's `Sources/` folder, numbered as the prompts number them (`Sources/03 - <file>` is document 3), so the user drags files out of one folder instead of hunting the synced tree — `--no-sources` suppresses that, and a document the working copy has no file for is reported, never silently dropped. Only each document's deterministic facts and its status leave the working directory, never card prose: an external assistant is an agent too, and cards reach agents only through search (`--include-prose` is refused). How to select documents and how the finished synthesis comes back are under "Workflow: handing a synthesis task to an external assistant". |
| `vkb copilot map [--category X] [--json]`            | Write `<output_dir>/copilot/`: the corpus as a Markdown map to attach to an open-ended chat (path, type, date, version, tags and anchor count per document, grouped by category — deterministic facts only, never card prose), plus the same catalog as `sources.json`. Prefer `brief` whenever the task is known — it picks the documents rather than leaving that to the assistant. |

## Workflow: when the user asks you to process

**`vkb sync` is the user's command — never run it, and never open a session with it.** They refresh
the working copy in their own terminal, then ask you to process what came in. A normal session runs
no vkb command at all until the question calls for one: answer what was asked (search first, cite
anchors) and leave the worklist alone. Processing is a mode the user asks for — "I synced, process
it", "what's new", "process the new documents" — not a preamble to every request. When a document
the user is asking about has no extraction, report that and ask them to sync; do not sync it in
yourself.

Once they ask:

1. `vkb new` — **the authoritative worklist**; report the result to the user. `card ✘` = no card
   (with the reason printed); `card stub` = a card was scaffolded but nobody has written its prose;
   `card stale` = the card is written against an older version of the document, or was adopted by
   `vkb card move` and not re-read yet. All three are pending work.
   Read **every** section it prints: the first is what changed in the current review window; the
   rest — "Documents needing a card", "Cards needing prose", the two image groups and the two
   picture groups — are the work
   outstanding in the whole corpus regardless of the checkpoint, which is where work left over from
   an earlier session, or waved through with `--force`, shows up. Each entry names the card's path —
   the one to hand to `vkb card packet` and `vkb card fill`, never a file to open; use that path,
   never one you reconstruct from the document name.
2. Process every pending document (see next section), then `vkb new --done`. **Four or more pending
   documents go through the `Workflow` fan-out** described in the next section and in
   `batch-processing.md` beside this file — one opus agent per document — not through one context
   reading the whole batch. Its scripts are generated by `vkb batch prepare`, one command per stage
   and the pictures before the cards — `describe`, `verify-pictures`, `create`; you never
   author one and never build a batch by hand.
A `card ✘` is the one state that used to be fixed by syncing again. When the cause is a missing
scaffold, `vkb card new "<relpath>"` writes it without a sync and is the command to reach for. When
the cause is a missing extraction, there is nothing to write from: report it and let the user sync.
When the reason says **scaffolding is blocked**, a card file cannot be read, and neither `vkb sync`
nor `vkb card new` scaffolds anything until a person repairs the file it names (`vkb lint` reports it
as `card-unreadable`): report that file rather than retrying.

**The worklist is the only thing you know.** The sync ran in someone else's terminal, so its output
is not yours to read: a run that reported no changes says nothing about whether the prose and the
glossary rows were ever written, and nothing printed by it was necessarily seen
or acted on. Never infer "nothing pending" from what the user says their sync said — read `vkb new`.

## Workflow: processing new/changed documents

The user's `vkb sync` has already created the card files and produced the candidate lists. What is
left is exactly the part that requires reading: the prose and the meanings.

For each document `vkb new` lists as pending (`card ✘`, `card stub` or `card stale`):

1. Read the **joined** text: `<kb_dir>/_extracted/<relpath>/full.txt`, **and the sidecar**
   `<kb_dir>/_extracted/<relpath>/meta.json`. Everything vkb derives from a document — the mechanical
   `text.txt`, the sidecar, the archived predecessor, this join, the rendered `pages/` and the
   picture crops and descriptions in `pictures/` — is in that one folder, named after the
   document's own relative path, extension included.

   **`full.txt` is what a writer reads and `text.txt` is what a verifier is checked against**, and
   the difference is what is spliced into the first: everything the extractor recorded but the
   flowing text never carried — a reviewer's comment, a chart's plotted values, a tracked deletion,
   the links, a PDF's outline, a Word document's headers and footers — and, fenced beside the unit it
   sits on, whatever an agent wrote about a picture through `vkb picture fill`. Every line vkb added
   is fenced `[[vkb:…]]` on a line of its own, so what is the document's own words and what is vkb's
   bookkeeping are never in doubt. A writer reads the join, which the card packet prints as its
   extraction (below); a **verifying** agent asks for
   `vkb context --extracted-only` (or `vkb context --anchor … --extracted-only` for one unit), which
   is the same text with **no picture description in it at all** — a comment or a chart's cached
   numbers are measurements and are ground truth exactly as the text is, while a description is
   another agent's reading, so a claim resting on a picture is checked against that picture's crop or
   its rendered page and never against what somebody else wrote about it.

   `vkb card packet` prints the join as its extraction, so a picture's description is in front of
   you under the unit that places it, fenced with its verdict; it is another agent's reading, and a
   value↔item claim resting on it is still checked on the page. Outside a packet, `vkb new --json`
   gives each document's `full.txt` as `fullTextPath`.

   The sidecar is one read that replaces several tool calls, and it is written by the extraction
   pass while the document was already open. It tells you, before you have read a word:

   - **which anchors hold a claim the text layer cannot support** — `flags` per anchor: `chart`,
     `picture`, `diagram`, `table`, `near-empty-text` — **ranked** by `layoutRiskPriority`
     (`high` / `medium` / `low` / `none`). The rank is what makes the flags usable: `picture` fires
     on any picture shape at all, so a wordmark repeated across a deck flags every slide of it.
     `high` is a page a claim probably rests on; `medium` is worth opening when a claim points at
     it; `low` means the only thing flagged here is furniture — a mark recurring across the document
     at ornament size (`templatePictures`), with `pictureCoverage` giving the largest picture's share
     of the page. Work the anchors highest-first, and read `low` as *this flag is decoration*, never
     as *this page is safe*: a value living only in a colour, a vector chart or a marked scale was
     never flagged by anything, at any priority.
   - **which slides a deck hides, and which rendered page each slide is** — `hidden` and
     `renderedPage` per anchor, on `.pptx`/`.pptm`. LibreOffice does not export a hidden slide while
     the extractor numbers every slide there is, so from the first hidden one onward `page-N.png`
     shows a *different* slide than `slide N`, and every later page is off by one more. Take the
     page number from `renderedPage`, never by counting PNGs; `renderedPage: null` means the slide
     is hidden and THIS export has no page for it, so a layout-dependent claim about it is
     unverifiable rather than confirmable from the text. Never renumber an anchor to match a page — the anchor is
     what the `.txt` and `vkb lint` agree on, and this is the mapping between the two. Absent on
     every other format and on decks extracted before this field existed, where `anchors.count`
     above `render.pageCount` is the only tell. It is read off the deck, not off the pages, and the
     sidecar does not record which converter made them — so where `render.pageCount` *equals*
     `anchors.count` while some anchor is `hidden: true`, those pages came from a converter that
     kept the hidden slides and `renderedPage` does not describe them: confirm the page from its own
     content before you read anything off it.
   - **where the rendered pages already are** — `render.directory` and `render.pageCount`. They are
     on disk before you start; open `page-<N>.png` under that directory directly. **Do not call
     `vkb render` mid-pass** — it is a fallback for a document the pre-render could not handle
     (`render.status: "failed"`), and reaching for it routinely means waiting on LibreOffice inside
     a pass whose whole point is reading.
   - **the tables, structurally** — `tables[].rows`, cells intact. Answer a person↔role question
     from the grid rather than by zipping the two flat pipe-joined lists in the `.txt`, which pair
     correctly only by luck. The rendered page still arbitrates when the structure is *visual*: an
     unnamed extra column that shifts people onto the wrong job titles never reached the
     text layer at all.
   - **the numbers a deck's charts plot** — `charts`, read out of the cache each chart part keeps of
     its own worksheet range. One entry per chart with its `anchor`, `chartType`, `title` and
     `plots[].series[].values`, so a figure a chart states can be quoted rather than estimated off a
     plot — which is what a page read amounts to whenever the plot prints no data labels. **It
     settles the values and not the pairing**: `categories` and `series[].name` are the document's
     own cached labels, and most decks cache neither, so an empty `categories` and a `name` of `null`
     mean UNKNOWN — never "unlabelled", and never a licence to match a value to a name by counting
     positions. That is why a chart's anchor still ranks `high`: which item a number belongs to, the
     colour coding, the axis scale and any annotation exist only on the rendered page. More than one
     entry in `plots` is a combination chart (a column plot with a line over it), each plot with its
     own type and its own categories, so one plot's labels are never another's. A `null` inside
     `values` is a point the chart plots nothing for — a blank cell, or an Excel error — and is not
     a zero. Present only for
     `.pptx`/`.pptm` — absent means the extractor does not look, an empty list means the deck plots
     nothing, and `truncated` says there is more in the chart than the entry lists (a cap, most
     often, with a `pointCount` larger than the `values` beside it).
   - **what a deck's SmartArt connects** — `diagrams`, one entry per graphic with its `anchor`, its
     `nodes` (each with the `depth` it sits at, `null` for a node the diagram states no path to) and
     its `edges` (`from`/`to` as node ids, `from: null` for a top-level node, and the `label` written
     on the arrow). Unlike `charts`, the node **text** is in the `.txt` too, at the frame's place in
     the slide's reading order — so this block is not where the words come from; it is where the
     *hierarchy* and the arrow labels are, both of which the flat text loses. Order is the diagram's
     own, so a snake-shaped process comes out in its stated sequence rather than left to right. The
     anchor still ranks `high`: a cycle, a funnel, a matrix and a flat process produce identical
     entries, and the colour coding and the icons are not here at all. Present only for
     `.pptx`/`.pptm`; an empty list means the deck draws none. **`diagramsUnreadable` above zero is
     the one to act on** — those graphics' words are missing from the `.txt` as well, so the rendered
     page is their only record.
     text layer at all. A **PDF's** tables come from the tag tree the file carries, so three things
     differ: a table's `anchor` is always `null` (the tag tree names no page at all — cite such a
     table by document, and find its page yourself if you need one); cell text is glued where the
     page wraps (`…the objectives thecustomer aims…`), so **quote from the `.txt` and use the cells
     for the pairing**; and an **untagged** PDF — a Power BI, Visio or print-to-PDF export — has no
     `tables` key at all, which means nothing looked, not that it has none. Its pages may be full of
     tables drawn as lines; the rendered page is the only evidence there.
   - **the document's own language** — `language.code`, which prefills the card's `language` field.
   - **a Word document's headers and footers** — `headers`/`footers`, paragraph text that lives
     outside the flowing body and never reaches the `.txt`. This is where a confidentiality footer
     is visible, and the one place a footer-only edit — which moves the document's hash while the
     extraction stays identical — can be seen at all. Absent on formats whose extractor does not
     examine them and on extractions that predate v4; an empty list means "looked, found none".
   - **what a Word document marks up** — `emphasis`, the spans it highlights, colours away from its
     body text, underlines or strikes through. These are the half of a `.docx` the `.txt`
     structurally cannot carry: the words reach the text layer, the fact that somebody marked them
     does not — and the mark is routinely the meaning. A colour-coded interview note read from text
     alone is undifferentiated prose, with no way to tell the question from the answer; a line
     marked Done reads like every other line; a struck-through option reads as a live one. Read this
     before deciding a Word page needs its rendered image: it is usually what you were going to open
     the page for. `summary` counts every span, `spans` lists them to a cap and `omitted` says how
     many are not shown, so "uses one colour throughout" and "colour-codes three speakers" are told
     apart without reading a span. Absent before v8; a present block with empty `spans` means the
     document marks nothing up.
   - **a Word document's comments** — `comments`, each with the passage it hangs off in
     `anchoredText`. The only field here whose content is reachable nowhere else: a comment is not
     in the flowing text and no converter renders one onto a page, so it exists in the sidecar or
     not at all. A comment is somebody asking or proposing — never quote one as something the
     document asserts. `commentsOmitted` and `commentsUnreadable` sit beside it and mean here
     exactly what they mean for a deck and a workbook: how many the cap refused, and how many reads
     failed outright. **A non-zero `commentsUnreadable` says the list is short by an unknown
     amount** — one comment missing a required attribute ends the read, and the entries after it are
     in no record at all.
   - **its hyperlink targets** — `links`, deduplicated on (text, url). A link's visible text is
     often a bare citation label whose referent lives only in the URL, and in this corpus the
     targets are frequently other documents of the same corpus.
   - **its outline** — `headings`, in order with levels. A `.docx` has no anchors at all, so this is
     the nearest thing to a citable position it offers.
   - **what a workbook hides, and what its numbers mean** — `spreadsheet.sheets`, one entry per
     worksheet, present for `.xlsx` only. This block carries more weight than any other, because a
     spreadsheet is the one format vkb never renders (`render.status: "not-renderable"` — an export
     covers the active sheet only): there is no page image to fall back on, so what is not here is
     nowhere. Four things it settles that the `.txt` cannot:
     - **What is not on screen.** `state` is `visible` / `hidden` / `veryHidden`, and `hiddenRows` /
       `hiddenColumns` are inclusive ranges (`[[4, 6]]`, `[["G", "H"]]`) with an exact
       `hiddenRowCount` / `hiddenColumnCount` beside them. A hidden sheet's rows reach the `.txt`
       under exactly the same `=== Sheet: … ===` marker as a live one — the marker is a parsing
       contract and cannot carry the state — but a `[hidden sheet — …]` / `[very hidden sheet — …]`
       line now sits directly beneath that marker, so the text itself says which sheet you are in.
       A hidden ROW still reads exactly like its neighbours, and for those this block remains the
       only record. Nothing is withheld from the `.txt`: the rows are all there. Somebody hid them,
       usually because they are last year's plan or a superseded scenario, so a card quoting one as
       current is wrong — the notice tells you that for a sheet, and only this block tells you for
       a row.
     - **What a number is displayed as.** `columnFormats` gives a column letter, Excel's own
       `format` mask and a `kind` (`percentage` / `currency` / `number`). The `.txt` carries the
       *stored* value: a euro column arrives as `187500.66666666666` where the sheet reads
       `€ 187,501`, and a `percentage` column as `0.0685` where the sheet reads `7%` — quoting the
       stored figure as a percentage is out by a factor of a hundred. Dates are the exception and
       need no warning: they are already converted in the text. A column with no entry has no mask,
       holds text or dates, or holds numbers that disagree about their mask — an absent entry is a
       weaker statement than a present one, so check the workbook rather than assume. `share` below
       1 says the same thing within a column: some of its numbers carry another mask or none, and
       which ones is not recorded.
     - **What its charts plot.** `spreadsheet.charts` lists each chart with the sheet it is drawn on
       (`anchor`), its `title`, and the worksheet ranges behind it — `references[].ref`, the `sheet`
       that range names, and the `role` it has there (`categories`, `values`, `xValues`, `yValues`,
       `bubbleSizes`, `name`, `title`, or `null` for a wrapper the extractor does not recognise). It
       records **ranges and never values**: the cells are in the `.txt`, so read the figures there
       rather than off the picture. What makes it worth reading is the join to the sheet list beside
       it — a chart on a `visible` sheet whose ranges all live on a `hidden` one plots numbers that
       are not current, and neither field says that on its own. `chartsUnreadable` above zero says
       the list is incomplete; `charts: []` with it at zero says the workbook draws none.
     - **What the sheet says in colour.** `fills` gives the `palette` a sheet paints with — each
       fill's `cells`, `rows` and `emptyCells` counts and its `role` — and `cells`, the map of the
       cells carrying a fill that *marks*, as `{ cell: "D5", fill: 0 }` into that palette. A fill is
       routinely a cell's **only** content (an empty swatch keying a legend, a heatmap drawn as a
       grid of blanks) and no workbook is ever rendered, so this is the only record such a cell has.
       Three things to hold on to: only `source: "rgb"` carries a hex, and a `theme` / `indexed` /
       `auto` / `tinted-rgb` fill is a colour that could **not** be resolved (counted in
       `unresolvedCells`) rather than a cell that is not filled — never write it as a colour;
       a `role` of `banding` or `background` is table furniture the map leaves out, but a status
       colour painted across a whole record lands there too, so read a furniture entry's `rowRanges`
       before concluding nothing is marked; and `conditionalFormats` are **rules, never evaluated** —
       `$G5="Kritiek"` painting a red `dxf` says which cells *would* be red, so never write that a
       cell is red because a rule covers it.
   - **the comments a deck was reviewed with** — `comments` (`.pptx`/`.pptm`), each with its
     `anchor` (`"slide N"`), `author`, `date`, `text` and threaded `replies`, and `commentsOmitted`
     beside it for whatever a cap refused. `replyCount` is the whole thread including the posts
     `repliesOmitted` refused, and `truncated` says a cap bit somewhere inside the entry — the same
     four fields a workbook's comments carry, because it is one shape. This is the one part of a deck that reaches no other
     artefact at all: it is not in the `.txt`, and it is not on the rendered page either, because
     no converter draws a deck's markup. A deck can therefore look finished everywhere you can
     see it while three named people are still arguing on slide 6.
     **A comment is conversation *about* the document, never something the document asserts** —
     which is exactly why it stays out of the `.txt`, and the same rule holds for anything you write
     from it. Never state a comment's content as a fact, a decision or a key point, and never quote
     one as the document's words. What
     it does support is a statement about the document's *status*, attributed to the reviewer and to
     the slide they wrote on: "op slide 6 is de capability-indeling door twee reviewers betwist". An
     empty `[]` means nobody commented; the key absent means this format's extractor does not look —
     or that its comment parts could not be read at all, which is withheld rather than answered `[]`.
   - **the comments hung on a workbook's cells** — `comments`, one entry per note with its sheet,
     its cell, its author, its date and the replies its thread carries. A spreadsheet is the one
     format with **no fallback**: it is never rendered, so where a deck or a Word document can be
     checked against a page image, a workbook's sidecar is the only record there will ever be — and
     comments are where a workbook keeps its reasoning (the caveat on a number, the objection to a
     plan, the "done" on a request). They are deliberately kept out of the `.txt`, because a comment
     is conversation *about* the content and not something the workbook asserts: write one as
     somebody's remark, attributed and dated, never as a claim the sheet makes, and cite the sheet
     the comment sits on. Excel stores most comments twice — a modern thread plus a legacy copy for
     older readers — and the copy is dropped, so one comment is one entry. Three numbers say what is
     *not* there, and all three are worth a glance before writing a workbook's card: `commentsOmitted`
     is how many entries the cap refused, an entry's `repliesOmitted` how many of its replies were
     (Excel appends, so a capped thread loses its latest posts — often the resolution), and
     `commentsUnreadable` how many comment reads failed outright. Absent before v10; an empty
     array with a zero `commentsUnreadable` means the workbook carries none.

   - **where a PDF points** — `links.targets`, one row per target with the page it is on, the
     words that carry it and the url. `pdftotext` keeps a link's visible text and deletes its href,
     so this is a whole layer of reference the `.txt` throws away: in a wiki export
     the anchor text is routinely the bare `#1`, which without its target is a reference to nothing.
     Measured on one real corpus, 4 047 link annotations across 243 PDFs, none of them reaching any
     `.txt`. `repeatedOnPages` marks a target recurring across the document — usually a header logo,
     recorded once rather than per page — and `intraDocumentJumps` counts contents-style links that
     go nowhere but this document, which are not listed because `outline` answers that better. A url
     is evidence of what the document **points at**, never of what the target says. An empty
     `targets` means nothing links from this document's **text**: a link sitting on a logo or a
     picture is named by no text and reaches no record, so never read `[]` as "this document points
     nowhere".
   - **how a PDF says it is organised** — `outline`, the document's own bookmarks as `title` /
     `page` / `level`, in document order, `level` 0 being a top-level entry. It exists in no other
     place: not in the `.txt`, not printed on any page. Long consultancy reports carry substantial
     ones (175, 106, 74 and 67 items in the corpus measured) exactly where finding the right page is
     most expensive, so read it before skimming a hundred-page extraction. `omitted` counts the
     bookmarks that are not shown, including any whose destination could not be placed on a page of
     this document — so an outline is short *and says so* rather than quietly missing an entry. Both
     fields are absent on formats whose extractor does not examine them and when poppler could not
     answer; a present block with an empty list means "looked, found none", with the narrower
     reading of `links.targets` noted above.

   A document with **no** sidecar was extracted before this machinery existed. Nothing is wrong with
   it; you simply have to work as before. Tell the user that `vkb extract --all` would fix it
   corpus-wide, and do not run it yourself on a whole corpus.

   Verifying one claim does not need the whole extraction: `vkb context --anchor "slide 12"
   "<relpath>"` returns exactly that anchor's text.

   **`extraction ✘`** has two causes, and they are answered differently. **A format vkb extracts**
   (a deck, a Word document, a PDF, a workbook, a mail) whose extraction is missing or failed has
   nothing to read: report it to the user, write no card — not from the filename either — and leave
   it; the next `vkb sync` retries the extraction. **A format vkb has no extractor for** (a `.txt`,
   say) is never given to a batch agent: you, the orchestrator, read the document yourself from the
   sources folder and fill its card, as `vkb card new` says. `vkb glossary scan` on either says there
   is no extraction and stops.
2. **`card stub`:** the scaffold already exists, with `sources` / `title` / `language` /
   `confidential` filled in and the source version stamped — do not re-scaffold it. **Use the card path `vkb new`
   prints for it** (`vkb doc "<relpath>"` prints it too). Never derive the path from the document
   name: cards usually sit at `<kb_dir>/<summaries_dir>/<category>/<name>.json`, but two documents
   with the same filename in one category get distinct names (`Report (Q2).json`), so a
   reconstructed path silently writes into the *other* document's card.

   **Write it with `vkb card fill "<card path>"`, piping the fields you authored as a JSON object
   on stdin.** Do not edit the card file, even though it is JSON and you could: `card fill`
   validates the merged card before anything is written, so a defect comes back as a field path
   (`keyPoints`) while you still hold the reason you wrote it, instead of being discovered by
   whichever command reads the card next. It also *ignores* the derived fields — `sources`,
   `sourceVersion` and `confidential.markers` — because those belong to the manifest and
   the document; a hand-set version stamp is exactly how a card once came to certify a document
   nobody had read. `confidential.text` and `confidential.value` are yours: the prefill is a
   starting point, not a verdict, and correcting it when the content says otherwise is exactly what
   the field's own instructions ask. `date` is **not** among them: it is yours to write, from the date the *document* gives
   itself, never from the file's `created`/`modified` metadata (see the card guide). Neither is
   `language`: the scaffold prefills it from detection over the extracted text, and you confirm or
   correct it — a stopword vote loses on a deck of English product names in a Dutch corpus, and an
   empty value is the right answer for a document with too little prose to be either. Fields you leave out keep their current value, so a later fill can correct one field
   without re-sending the rest:

   ```
   vkb card fill "summaries/Finance/Jaarverslag 2025.json" <<'VKB_CARD'
   {"title": "…", "purpose": "…", "keyPoints": "- …", "date": "2025-03", "status": "current"}
   VKB_CARD
   ```

   **Write the card for search, because that is the only place an agent ever meets it.**
   `keyPoints` names **every important topic of the document, each with its slide/page anchor, in
   the words a deliverable would search for** — a topic left out is a question that never finds this
   document, and one written only in the document's own jargon misses every question asked in plain
   words. The people and the decisions that matter go there too; a card has no other field for them.
   What belongs in each field is `card-guide.md` beside this file.

   A quoted heredoc carries a card's prose — apostrophes, newlines and all — unchanged, and leaves
   no scratch file behind for a parallel agent to overwrite. Send what you wrote in one fill — the
   whole card on a first reading, only the fields your re-reading changed on a revision (below); run
   `vkb card packet "<card path>"` first, which prints the card as stored in exactly the shape to
   send back, beside the document map, the glossary and the extraction.

   Write every value in the corpus `content_language` (see existing cards for tone). The card is a
   *reading* of the document: an empty `purpose` or `keyPoints` is what makes it a stub, and no
   amount of the other fields substitutes for either.
   **`card ✘`** — `vkb new` prints which of the three causes it is: *no extraction* (see step 1 —
   `vkb card new` would still scaffold a card, but there is nothing to write in it, and the
   checkpoint blocks on the missing extraction anyway), a *name collision* with a card describing
   another document (ask the user to re-run `vkb sync`, which scaffolds under a distinct name like
   `Report (Q2).json`), or a document synced before scaffolding existed, which
   `vkb card new "<relpath>"` fixes.
   **`card stale` or an existing card:** fill it the same way — the patch is merged into what is
   already there, so send only the fields your re-reading changed — and put `--restamp` on your
   final fill, which is what moves the card's stamp to the document's current version. A `sourceVersion` of `"adopted"`
   means the card was adopted by `vkb card move` and still describes the *old* document — see "When
   documents move or disappear".
3. For a CHANGED document: `vkb new` shows a one-line diff summary; run `vkb diff "<relpath>"` for
   the detail — it reports per slide/page what was added, removed or changed against the archived
   extraction — and revise the card's `purpose`, `keyPoints`, `date` and `status` against what
   moved, with `--restamp` on the final fill. A topic the new version adds belongs in `keyPoints`
   with its anchor; one it drops comes out. Slides that only shifted number after an insertion are
   reported as *renumbered*, not as changed: do not treat them as edits, but do check every anchor
   the card cites against the new numbering. The diff says *what* changed; what it *means* for the
   card is still your reading.
4. **Feed the glossary as you read**, with `vkb glossary add`, at the moment you work a term out.
   Any term the document uses that a newcomer could not decode — an abbreviation, an acronym, a
   corpus-specific word — and that `<kb_dir>/<glossary_file>` does not list yet gets a row:

   ```
   vkb glossary add "<term>" "<meaning>" --context "<where it is used>"
   ```

   `vkb new` lists the batch's unknown candidates (term + count) every time it runs, so nothing
   depends on having seen an earlier sync — and it says "…and N more" when that list is capped, so
   never read it as complete. `vkb glossary scan --pending` adds the context snippets and the
   spelled-out hints for exactly that batch (a bare `vkb glossary scan` covers the whole corpus,
   which is a different, much larger job). Both only *report*. For each candidate, search the corpus
   and read the full context around its occurrences in `_extracted/` before you write the row; a
   spelled-out "hint" is a lead to verify, not an answer. If the corpus never spells it out and the
   meaning stays uncertain, add it with `--uncertain` and what *is* known about it, instead of
   guessing silently or skipping it. Nothing you write can clobber somebody else's row: the command
   is additive and it locks the file. When the term already has a *different* meaning the command
   writes nothing and exits **2** (`undecided-sense`), listing what the glossary already says —
   **decide, never retry blindly**: if yours is a paraphrase of one of those, drop it and reuse the
   glossary's wording; if it is a genuinely different sense of the term, re-run with `--new-sense`
   and it is added beside the others (`another-meaning-added`). Only you, having read the passage,
   can tell those two apart.
5. **Nothing verifies a card, so check your own anchors before moving on.** A card is a search
   signal, never evidence: no answer or deliverable takes a fact from it, which is why there is no
   verification pass and no `vkb card verify`. What still matters is that every anchor `keyPoints`
   cites exists (`vkb lint` checks that) and that the words are the ones a question would use.
   Corrections go back through `vkb card fill` like everything else.
6. When the whole batch is done: `vkb new --done`. That runs `vkb lint` over the **whole corpus**
   first and refuses the checkpoint while any card anywhere is an unfilled scaffold or is still
   stamped as adopted, while a pending document's card trails its version, while a pending document
   has no card at all or no extraction (for the extractable formats: pptx/pptm/docx/docm/pdf/xlsx/msg), or while
   any card cites a slide or page its sources do not have — and, over the pictures, while one is still
   awaiting a description or a check (a description a check found unsound is awaiting a description
   again), or while `index/pictures.json` cannot be read (`vkb index`
   rebuilds it). (A worksheet name a card cites but the workbook no longer has is a *warning* — it does not block, so
   check it yourself.) Fix what it reports before setting the checkpoint rather than passing
   `--force`: forcing marks the events reviewed but leaves the stubs on disk, where the next
   `vkb new` still lists them under "Cards needing prose".

**Never delete a card to retire it.** Sync scaffolds a card for every active document that has an
extraction and no card, so a deleted card returns as an empty stub on the next run — and a missing
card is indistinguishable from one nobody ever wrote. Retire a card through its **`status`** field
(`archived` or `duplicate` as the `value`, with `status.text` saying why in the corpus language) and
leave the file in place.

That is about a card whose **document is still in the corpus**, which is every card you will ever
retire by hand. Neither half of it holds once the document itself is deleted — the scaffold pass
walks active documents, so nothing recreates the card, and there is no reading still owed — and sync
removes such a card itself. You never do.

`<kb_dir>/INDEX.md` needs no attention: it is regenerated from the manifest and the cards on every
`vkb sync` and `vkb index`. Never edit it — write the description into the card's `purpose`
instead, which is where the index takes it from — and never read it either: that sentence is card
prose, which is why the file tools are denied it as they are denied the cards.

### Processing the batch in parallel — use the Workflow tool

**Around four or more pending documents, run the batch as a `Workflow` fan-out, one agent per
document — and read `batch-processing.md` beside this file before launching it.** Three or fewer:
process them inline. That file is the manual for the run: why four is the crossover and why a
fan-out past it is *cheaper* than inline work, the measured incidents behind the rules, what
`vkb batch prepare` writes and what the fallback script's `args` schema is, the result states and
what each one demands of you, and resuming a dead run. The rules that must hold even in a session that never opens the manual:

- **One `Workflow` run in flight at a time, ever.** The concurrency cap is per workflow, not per
  session; in the measured incident, agents in overlapping runs finished 38% of the time and agents
  in solo runs 100%. A batch too big for one run is chunked into consecutive runs, never parallel
  ones. If agent spawns are blocked, stop and ask — never reshape the workflow to get past the
  block.
- **A batch agent never loads this skill.** The shipped script puts what an agent needs into its
  prompt — the working agreements, the field guidance condensed from `card-guide.md`, and, in the
  packet, the corpus's own conventions from below the managed region of `CLAUDE.md`.
  Carrying SKILL.md instead measured ~59% of everything a 651-agent run spent.
- **Every agent runs on `model: 'opus'`, set explicitly on each `agent()` call — never inherit.**
  Never pass `isolation: 'worktree'`: cards must land in the real working directory.
- **Generate the scripts with `vkb batch prepare` — never author a fan-out.** The sequence is
  `vkb new` for the worklist (the user has already synced) → `vkb batch prepare describe --json` →
  one `Workflow({ scriptPath })` on the **driver path** it
  printed, **with no `args` at all** (the driver runs every generated script of the batch and merges
  what they return; a single script is still a `scriptPath` of its own, which is how one group is
  redone) → `vkb index` → `vkb batch prepare verify-pictures --json` → the same → `vkb index` →
  scaffold any `card ✘` with `vkb card new` → `vkb batch prepare create --json` → the same →
  `vkb lint` → `vkb new --done`. **Both `vkb index` steps are load-bearing** and
  `skill/batch-processing.md` says what skipping either costs: a stage prepares from
  `index/pictures.json`, whose `described`/`verified`/`unsound` flags only `vkb sync`, `vkb index`
  and `vkb update` write, so without the first one `verify-pictures` prepares an empty batch, and
  without the second the verdicts reach neither the joined text nor the search index, `vkb new`
  still lists every checked description as awaiting a check, and no description found unsound is
  sent back to be described. The generated scripts carry each item's whole packet inside its agent's opening
  prompt, so no agent spends a turn fetching text vkb already had, and the ~30 KB a tool result
  carries inline can no longer spill one to a file. The two picture stages are two commands rather
  than one because the checking prompt is built around the description as `vkb picture fill` left it,
  which does not exist until the describing run has ended, and because a second opinion signed by the
  agent that wrote the thing is not one. **A card has no such pair**: a card is a search signal and
  nothing verifies it, so `create` is the last stage of a round.
  **Read every run's result before doing anything else**: only `picturesDescribed` on a describing
  run, `picturesVerified` less the keys also under `picturesReportedUnsound` on a checking run, and
  `documentsWritten` on a card run are done. An unsound key needs no decision: once `vkb index` has
  recorded its verdict it is back on `vkb new`'s describe list, so prepare `describe` and
  `verify-pictures` once more for it — `vkb new --done` refuses until it is re-described and checked
  sound. A key reported unsound on a **second** round is a finding for a person: report it with both
  checkers' notes rather than running a third round, and they settle it with their own
  `vkb picture verify "<key>"` verdict or a corrected `vkb picture fill`. Every other state needs a
  decision from you.
  The shipped `.vkb/process-batch.workflow.js` remains as the fallback for a batch you cannot
  prepare — same file, one data block short — and `vkb new` still installs it and prints its path.
- **When a run dies part-way, resume it (`resumeFromRunId`) — do not relaunch it.** Resume the
  **generated script** that died, which is the documented route; resuming the driver is unverified.
- **A document agent writes nothing outside its own card**, with one named exception that is
  safe by construction: `vkb glossary add` (locked, additive, never overwrites).

### When documents move or disappear

- **RENAMED** — usually nothing to do. `vkb sync` recognises the file by its hash and takes
  everything keyed on the path with it: the document's whole extraction folder — its text, its
  sidecar, the archived predecessor and the rendered pages, one directory moved — and the card (its
  source line is rewritten, and it moves to the new category folder when the top-level folder
  changed). It prints one line per migrated artifact. A document that was
  *edited and then renamed* in the same window still counts as changed: `vkb new` shows the whole
  window (`old path → new path (vN)`) and keeps its card flagged, so never read a `[RENAMED]` row
  as "content untouched" when it carries a version.
  The exception is a **blocked card migration**: when another card already sits where the card
  would move to — a written one, or a different document's scaffold under the same name — sync says so (`card kept at … — reconcile the two by hand`) and two cards now
  describe one document. Read both, decide which survives, and reconcile — usually with
  `vkb card move`, which names the card that is in the way. Afterwards `vkb lint` flags the
  left-over one: its source path no longer exists, so it reports `missing-extraction`.
- **Possible move + edit** — a file that moved *and* changed content in the same interval has a
  different hash, so it cannot be recognised: it surfaces as a DELETED plus an unrelated NEW, and
  `vkb sync`/`vkb new` print a hint when a deletion and a new document have similar names. Sync
  **holds** the card and the extraction of **every** deletion in the review window until
  `vkb new --done` — paired or not, because a move that also renamed the file gets no hint — and
  removes them at the first sync after the checkpoint, so decide before it; neither is searchable
  meanwhile, and a card that was only an unfilled scaffold is not held at all. Deciding whether two
  documents are the same is your call — check both extractions before you accept it.
  If they are: `vkb card move "<old relpath>" "<new relpath>"` moves the old card over, replacing
  the stub sync scaffolded for the "new" document, and sets its `sourceVersion` to `"adopted"` —
  *adopted, not yet re-read*. That value is deliberate: the card's prose still describes the old
  file, so `vkb new` keeps it as `card stale`, `vkb lint` raises `card-adopted`, and `vkb new --done`
  refuses until you have re-read the new extraction and corrected the prose with
  `vkb card fill --restamp` — **`vkb diff` cannot help here**, because the new path has no
  archived extraction of its own, so compare against the old document's extraction by hand
  (`_extracted/<old relpath>/text.txt`, held until the checkpoint). If they
  are not the same document, ignore the hint and treat them as one deletion and one new document.
- **DELETED** — **`vkb sync` removes the card and the extraction**, and there is nothing for you to
  do: both are held until `vkb new --done` in case the deletion is half of a move + edit (above), and
  the first sync after the checkpoint removes them. A card is a
  reading OF a document: once the document is gone nothing can ever re-check it — `vkb diff` has
  nothing to compare, `--restamp` nothing to stamp — and it used to stay indexed and ranked by
  `vkb search` exactly like a live card (search now skips every deleted document). Measured on a real corpus, the card of a document deleted
  three weeks earlier came back at rank 1 for its own subject, above the live document that had
  superseded it, citing a file nobody can open. Setting `status: archived` was the previous answer
  and is not one: it changes what the card says about itself and nothing about what search returns.
  `vkb lint` still warns (`source-deleted`) in the window before the next sync, for a card held
  until the checkpoint, or for a card keeping one live source. If the same path comes back later, sync resurrects the record
  rather than starting over: identical content is restored at its old version (listed as NEW —
  that is what happened on disk — with the old version number beside it, so the existing card is
  still valid), while different content becomes the next version and shows up as CHANGED, which
  correctly reports the old card as stale instead of certifying a different document. When a
  **different** document lands on a path whose card is still standing — one moved back onto a held
  path (`[RENAMED] …` onto it), or a new file whose name differs from the old one only in its accent
  encoding — the version cannot say so, so sync stamps that card `"adopted"` (an unfilled scaffold is
  removed instead) and prints it under "Cards written for a different document than the one their
  path holds now": re-read it against the document there now, or reconcile it with the card that
  document brought, before `vkb new --done`.

## Workflow: derived documents (overviews, syntheses, briefings, compendia)

Every derived document is written for the user, so it lives in `<output_dir>` — never in
`<kb_dir>`. Organise `<output_dir>` however suits the work; there is no prescribed subfolder
structure and none is guaranteed to exist.

**Write in the corpus `content_language` unless the user asks for another, and keep a translation
beside it.** A corpus holds documents in more than one language, and a draft asked in one language
finds the documents written in it. So the outline and the finished draft each exist twice: the
version in the deliverable's language and a translation into the other, **with the same headings at
the same levels** — coverage pairs them by that skeleton and refuses two versions that differ.

**Start by writing the outline, then run `vkb coverage --nl <outline.nl.md> --en <outline.en.md>`
on both versions.** The outline is the cheapest thing you will write and the most useful
query you have: coverage reads each heading and paragraph as a question, in both languages at once,
and prints per section the corpus passages nearest to it — each language keeping its own best
documents, so one only the other language reaches is on the list. That is your reading list — open
those in `_extracted/` before you write a word of the section they belong to, rather than searching
once per paragraph as you go and finding, at the end, that you searched the sections you already had
opinions about. Tag both versions: a bare `<file>` is a version with no language and keeps no
documents of its own. Run it in the working directory on the outline files themselves; it reads
those files and nothing else. Start `vkb embed serve` in the background first, as in any session
that searches — coverage and every search fuse the model in by default, and then reuse one load.

**A search hit is a pointer, never a source; a card is never read at all.** A hit tells you *where*
something is — a document and an anchor — and never *what it says*, and a card only decides which
documents a search finds. Every fact, figure and quotation in a derived document is extracted fresh
from `_extracted/` — and, when the claim depends on layout, from the rendered page (`vkb render`).

- ✅ `vkb search --nl … --en …` → a hit names document D, slide 12 → open
  `_extracted/D.pptx/full.txt` at slide 12 → take the figure from there.
- ❌ Take the figure from a card, from another synthesis, or from a helper's extraction notes.

**`<output_dir>` (`03 - Output/`) is write-only for the workflow: never read from it to answer a
question or to build a new deliverable.** Existing overviews, briefings, analyses and answers are
themselves derived, lossy readings of the corpus. Building a new deliverable from them is
synthesis-from-synthesis: it launders one author's interpretation into apparent fact and compounds
every earlier error, with nothing a later reviewer can trace. A new deliverable is always built
from the extracted source material (`_extracted/`, plus the rendered page for layout-dependent
claims), never from a sibling output document — even when an existing output already covers the
same ground and re-extracting means redoing that work. That double work is expected and accepted;
it is the price of every deliverable resting on primary evidence rather than on another deliverable.

**The one exception is a deliverable you are actively iterating on in the current session.** Then
you may open and edit that specific document and its companion files (figures, data, assets you
are producing alongside it) — but *only that document and its companions*, not sibling outputs.
And even here the exception is purely "you may edit the file": every fact, figure and quotation
still comes fresh from `_extracted/` (plus the rendered page). Prose already in the draft is not a
source of truth — a deliverable is only trustworthy once it has been adversarially reviewed, and
tracking which passages have cleared that bar is unwieldy, so always re-extract from source rather
than carrying a number forward from the draft.

The reason is compounding: a card is a lossy, unverified reading of a lossy extraction, written for
search. Quoting one into an overview silently promotes one summariser's interpretation to fact, and
no later reviewer can tell it happened. The same applies to work delegated to subagents — their
notes are a search result, not evidence. Verify against the primary extraction before writing.

Corollary: a derived document's source list names the **documents** — never a card, and never
another output document.

**Before you deliver, run `vkb coverage --nl <draft.nl.md> --en <draft.en.md> --json`
once on the finished draft and its translation**, with the translation brought up to date first so
the two share their heading skeleton. This is the omission check: citation discipline says every
claim rests on evidence, and says nothing about the evidence you never came near. Per section it
lists the nearest corpus passages, reached in either language, and marks each `cited` or
`UNCITED`; a citation in either version counts.

- **Open the UNCITED candidates that matter, in `_extracted/`.** Not all of them — the rows are
  candidates, not findings, and the command says so under every table. For each one either cite it
  (which means reading it and taking the fact fresh, exactly as for any other claim) or **drop it
  consciously**, knowing you looked. An UNCITED row you never opened is the same state you were in
  before you ran the command.
- **`cited` is read off the whole draft and matches a path or a basename**, so a document you named
  by title alone comes back UNCITED. That is deliberate — a false UNCITED costs you one look, a
  false `cited` costs the reader the passage — so check the marker against how you actually cite
  before concluding anything from it.
- **When the deliverable is scoped to one category, add `--category X --not-near`.** That lists the
  in-scope documents *no* section came near at all, which is the strongest form of the question and
  is refused without a category, since unscoped it names most of the corpus on any draft.
- Run it **once, on the finished draft**, not per paragraph as you write: it is a check on the
  whole, and per-section reading lists are what the outline pass at the top of this workflow is for.

## Workflow: handing a synthesis task to an external assistant

`vkb copilot brief "<task>"` builds a prompt pack for an assistant that can read the source
documents where they actually live (Microsoft 365 Copilot on the SharePoint site the corpus syncs
from) but knows nothing about vkb. Reach for it when the user wants a synthesis produced *there*
rather than here — typically because that assistant can see charts, colour coding and layout, which
`_extracted/` loses.

- Select the documents deliberately: `--search` runs the corpus BM25 index and packs what it
  returns — and it is **repeatable**, one per phrasing
  of the task, their rankings fused by rank rather than concatenated, so pass the Dutch and English
  wordings together instead of picking one. `--category` takes a
  whole folder, `--docs "a;b"` names them. Check the selection it prints before handing the pack
  over — the pack is only as good as the documents in it.
- The pack carries copies of those documents in its `Sources/` folder, so tell the user to attach
  from there rather than from the source folder: the copy is the version `pack.json` pins the
  answers to. Pass `--no-sources` only when the user asks for a pack without the files in it.
- **A pack carries each document's deterministic facts and its status tag, never card prose.** An
  external assistant is an agent too, and cards reach agents only through search; `--include-prose`
  is refused. The assistant reads the documents themselves, which is the point of the pack.
- Relay the confidentiality warning verbatim when it appears.
- The deliverable returns as an ordinary corpus document: the user saves it as `.docx` into the
  source folder and the next `vkb sync` picks it up. Nothing is ingested into cards, and there is no
  new card state to learn.

**A synthesis that has come back into the corpus is a derived document, not evidence.** The packs
require it to carry a provenance block saying so. When you process one — write its card, or answer a
question that touches it — treat it the way this skill treats `<output_dir>`: it tells you where
something was said, never what is true. Say in its card that it is a synthesis, and take facts for
any later deliverable from the primary documents it cites instead.

## Workflow: verifying what you wrote (mandatory)

Every deliverable written from a source or an extraction — a synthesis, a briefing, a compendium, an
answer — is adversarially reviewed before it is presented as accurate. This is not optional and not
a final polish: an unverified deliverable is a draft. (A card is not reviewed: it is a search
signal, and nothing takes a fact from it.)

### The failure mode to design against

Extraction emits text boxes in **arbitrary order, not visual order**, and charts, colour
codes, icons and marked scales often produce no text at all. So an extraction can be complete
and still make you write something false — with nothing that looks wrong.

Confirmed error classes, all observed in practice:

| Class                           | What it looks like                                                                                       |
|---------------------------------|----------------------------------------------------------------------------------------------------------|
| **Transposed labels**           | Two compared series (A/B, before/after, us/benchmark) get each other's values                            |
| **Sliding values**              | A delta or note from one row attaches to the neighbouring row                                            |
| **Invisible content**           | The real point lives only in a chart, colour or icon; the extraction is silent, so nothing seems missing |
| **Empty template read as data** | An unfilled scale or placeholder looks like a value rather than "no value exists"                        |
| **Order-derived pairing**       | Two flat lists (people ↔ roles, numbers ↔ categories) zipped in reading order                            |
| **Off-canvas content**          | A shape positioned past the slide edge: cropped out of the render *and* unremarkable in the text layer — both checks agree, and both are wrong |

### The rules

1. **Layout-dependent claims are verified against the rendered page, never the text layer.**
   Any claim of the form *"value X belongs to item Y"* — a score per category, a colour per
   status, a person per role, a figure per column — needs eyes on the rendering.

   **The pages are already on disk.** `vkb sync` renders every renderable document as it extracts
   it, and the sidecar (`_extracted/<relpath>/meta.json`) names the directory: open
   `<kb_dir>/<render.directory>/page-<N>.png` and read it — `render.directory` is relative to the
   knowledge base, not to the working directory. The sidecar's `flags` also tell you *which*
   anchors to look at without opening any of them — an anchor flagged `chart`, `picture`, `diagram`
   or `near-empty-text` is one whose claims the text layer cannot settle — and its
   `layoutRiskPriority` says in what order. Open every `high` anchor; open a `medium` one when a
   claim actually points at it; a `low` anchor is flagged only by a mark that recurs across the
   document at ornament size, so open it when a claim rests on that page and not merely because it
   is flagged. `low` is a statement about the flag, not a clearance for the page.

   For a chart, the sidecar's `charts` block splits the claim in two. The **values** it states are
   checkable without the page — a figure in the deliverable that appears in neither `values` nor the `.txt`
   was read off a plot by eye. The **pairing** is not: where `categories` is empty or a series'
   `name` is `null`, the document caches no label, so a deliverable that still says which segment or year a
   number belongs to got that from the rendering (fine, if it shows it) or from the order of two
   lists (the error) — and only the page tells you which. Matching a value's position in `values` to
   a position in a list of names on the slide is that same transposition, committed by the verifier.

   Fall back to `vkb render "<relpath>" [--page N]` only when the sidecar says `render.status:
   "failed"` or there is no sidecar at all; when you do, note which converter it names, since that
   is part of what the claim rests on. When nothing can render it — every converter in the chain
   failed or none is installed, `pdftoppm` is missing, or the file type has no converter at all
   (`cannot render a .txt file — supported: .pdf, .pptx, …`) — say so and mark the claim
   unverifiable rather than asserting it from the text layer. A spreadsheet is never rendered on
   purpose (`render.status: "not-renderable"`): no converter can be trusted with more than the
   active sheet, so a rendering showing one sheet of ten would be worse evidence than none.
   **A render is not the whole document.** It shows the slide canvas, so a shape placed beyond the
   canvas edge is cropped out of it — and such a shape is equally unremarkable in the text layer, so
   the two checks that normally cross-examine each other both come back clean. When a figure the
   document ought to state seems simply absent, or two documents disagree and one of them has
   nothing to show, read the shape geometry from the package itself (`ppt/slides/*.xml`; the
   `office-xml` skill dumps shape positions in centimetres) and compare each offset against the
   slide dimensions. Observed in practice: an index value on a row placed below the bottom edge of the
   slide — invisible in the render and when presented, recoverable only from the geometry, and the
   same defect repeated in every deck built from that template.
   **An image's extracted text is a reading, not a measurement, and this rule cannot be met by
   re-reading it.** For a standalone picture (`.png`, `.jpg`) the text layer and the reading are the
   same file — the sidecar records `provenance: "authored-reading"` — so checking one against the
   other only confirms that a sibling agent was consistent with itself. Go back to the pixels: open
   the file under the sources folder and look. `vkb context`, `vkb search` and `vkb doc` each label
   such text as an authored reading where they serve it, and a `legibility` of `partial` or `none`
   (which `vkb lint` warns about) is a statement that part of the picture is in no record at all.
2. **Review adversarially, not confirmatively.** The pass must try to *refute* each claim.
   A reviewer asked "is this right?" will say yes.
3. **Negative claims need corpus-wide evidence.** "X appears nowhere" is only sayable after
   searching the whole corpus — not the handful of documents in front of you. Otherwise write
   "does not appear in <the documents checked>".
4. **Never correct a claim without quoting the original.** Correcting something a source never
   said is a worse error than the one being fixed.
5. **Corrections are themselves unreviewed prose.** Verify them in a separate pass; rewritten
   passages are where new errors enter.
6. **Mark conflicts, don't resolve them silently.** When sources disagree, record both with
   their provenance and say which is better founded — never average them or pick quietly.

Two traps bite hardest in a verification pass, and both are about the page you are reading.

- **Org charts, RACI tables and attendee lists are the highest-risk artifacts in any corpus**,
  because they are exactly the **order-derived pairing** case. The text layer emits the names and
  the roles as two flat lists in arbitrary order; zipping them produces a person↔role statement
  that is fully plausible and entirely wrong, and nothing in the extraction looks off. **Verify
  every such pairing against the rendered page**, and say in the deliverable what you checked it
  against.
  A spreadsheet can shift people onto the wrong job titles through an
  unnamed eleventh column that the text layer does not show at all: every pairing read out of the
  extraction was plausible, and every one of them was wrong. A pairing read off a layout you could
  not render is an open question, not a claim.

- **`page-N.png` is not always slide N — the sidecar says which page it is.**
  Hidden slides are not exported to PDF, so a deck with a hidden slide 3 renders its slide 4 as
  `page-3.png` and everything after it is off by one. The extraction's `slide N` anchors count *all* slides, the
  rendering counts only the exported ones, and the anchor's own `renderedPage` in the sidecar is the
  mapping between them: open `page-<renderedPage>.png`, and read `renderedPage: null` as "this slide
  is hidden and this export has no page for it", which makes a layout-dependent claim about it
  unverifiable rather than confirmable from the text. Check that the page you are looking at is the slide you
  think it is (its title, its content) before you trust a pairing you read off it, and never cite a
  `slide N` derived by counting PNGs. On a sidecar predating the field, `anchors.count` above
  `render.pageCount` is the tell.

### What to record

Note in the deliverable *what was verified and how* (text only, or against the rendering),
so a later reader can tell which claims rest on which evidence. Where a page could not be
rendered, mark the claim unverifiable rather than presenting it as checked.

## Workflow: answering questions about the corpus

1. Start with `vkb search --nl "<terms>" --en "<terms>" --json` (add `--category` when
   scope is clear). Read `documents` for where the corpus speaks to the question: one ranking over
   one population, each hit a document and an anchor to open — never an answer in itself.
   **Always ask in both languages, and in every other form you have, in one call**: the Dutch
   wording under `--nl`, the English one under `--en`, the acronym as `--also`, e.g.
   `vkb search --nl "klanttevredenheid" --en "customer satisfaction" --also "NPS"`. The
   rankings are fused by rank, so a document answering more than one phrasing rises, and each
   language's own best 3 documents stay in the answer however the other language ranks them — so a
   document written only in English is not cut from a question a Dutch phrasing dominates. A fused
   hit has `rank`, not a score, and its `matched:` line tags each phrasing `[nl]` or `[en]`.
   **A hit reading `(matched on its summary)` matched the document's card**: it shows nothing of the
   card, and the document's extraction is where you read what it says. A hit tagged `[draft]`,
   `[archived]`, `[duplicate]` or `confidential` is still evidence of what its document says — say
   so where a claim rests on one.
   **Dense retrieval is fused in by default, and costs you nothing** once `vkb embed serve` is
   running — start it in the
   background at the top of the session, as the command table says. It is one more ranked list, so
   a slide that says the thing in other words is reachable by a query sharing no token with it —
   which is precisely what `--also` and the expansion cannot do. When this corpus has no dense store
   the command answers lexically, prints one stderr line saying which state it is in, and exits 0:
   read that line rather than checking beforehand, and pass on what it says if the user should act
   on it. A corpus that never configured a model says nothing at all and reports
   `fallback: "disabled"` under `--json`, which is not a state to act on. `ranking` in `--json` says
   which you got, always. Pass `--lexical` only when you deliberately want BM25 alone. **If you have
   written cards this session, run
   `vkb index` first** — search rebuilds the BM25 index when it finds a newer card and never rebuilds
   the dense store, so without it the search falls back to lexical.
   **Read the `rankers:` line on each hit** (`matchedRankers` in `--json`): `bm25, dense` is a hit
   both rankers found, and **`dense` alone is a hit no word you typed occurs in** — open those
   first, they are the ones no phrasing of your query would have reached.
   **Read the `reliability:` line on each hit** (`reliability` in `--json`) — how much this corpus's
   owner trusts that document, shown only where somebody has rated something. It has already moved
   the ranking; what it changes is what you write. **When a claim rests only on sources below three
   stars, say so where the claim is made** rather than in a caveat at the end. **When two sources
   disagree, lead with the higher-rated one and report the disagreement** — never drop the other. And
   **a rating is a person's trust in the *source*, never a fact about the *claim***: a five-star
   document can still be wrong about something, and a one-star document's figure is still that
   document's figure. Never edit `.vkb/labels.json`, where the ratings live: they are the corpus
   owner's, exactly as the labels are.
   **Read the `expanded "<query>":` line** (`expansionsPerQuery` in `--json`) before the hits: it says which
   words vkb added on your behalf — a glossary meaning, a stripped suffix, a split compound — so you
   can tell a hit that matched what you asked from one that matched vkb's guess about it.
2. **On zero or thin hits, widen before concluding anything.** Drop the qualifiers and search the
   head noun alone; **re-run with `--top 30`**, because the default of 12 is a peek and the answer to
   a broad question is routinely a document at rank 15; then `vkb context "<string>"` for an exact
   string, a short token like R&D or a regex, which scans instead of ranking; then
   `vkb acronym "<term>"` if the term might be an abbreviation this corpus spells out; then **read
   the sidecar fields of the in-scope documents** (`_extracted/<relpath>/meta.json`: `comments`,
   `emphasis`, `links`, `charts`), because a claim living only in a reviewer's comment or a chart's
   cached values is in no `.txt` and so absent from every text search and every scan. **And grep
   `_extracted/` for the documents the search did find** — a ranking returns the passages it scored
   best, not every occurrence in the document it named, so the sentence you need is often three
   slides further into a deck the search already put at rank 1. Only when all of that comes back
   empty is "the corpus holds nothing on this" an answer — and then report it as a finding, naming
   what you searched for, rather than as a failure to look.
3. Read only the relevant extraction(s) in `_extracted/`, at the anchors the hits name — don't
   bulk-read the corpus, and never open a card: it has already done its work by ranking the
   documents you are now reading.
4. **`vkb context` is the exact-string instrument**, and the only one: it anchors every hit to the
   slide or page it sits on and to a citable corpus-relative path, it leaves the superseded
   `previous.v<N>.txt` archives out of every scope — including a `--path` naming one, which now
   names nothing at all — and a deleted document whose folder sync still holds for a possible
   move + edit out of every sweep (`--anchor` reaches it by name), and it reports the scope it swept
   and whether its caps fired. A raw grep
   of `_extracted/` has none of that — it reads the archives and the `meta.json` sidecars alongside
   the current text, and a hit in an archive names no document you may cite. A scope naming nothing (`--path` or `--category` that
   matches no document) exits non-zero rather than reporting no occurrences — a mistyped path must
   never read as "X occurs nowhere".
   **When the question is "everywhere X occurs", raise both caps and check that they did not fire.**
   The defaults are tuned for a peek — 25 hits over the corpus, 3 per document — and a truncated
   sweep reads exactly like an exhaustive one, so `vkb context "<regex>" --json --window 400
   --max-hits 500 --per-file 100` is the shape to reach for. `stoppedAtMaxHits: false` **together
   with** an empty `documentsCappedByPerFile` says no document and no anchor was left out; quote
   those two, never an impression. `hitCount` counts snippets, not occurrences, and is a floor on
   both — repeats inside one window collapse into one hit — so never write a frequency from it;
   count in the anchor's own text (`vkb context --anchor …`) when the number matters. **Scope
   rather than filter afterwards**: `--path "<relpath>"` sweeps one document or subtree,
   `--category X` one top-level folder, both reflected in `documentsInScope` and
   `extractionsScanned`. **A negative finding states its scope**: an unscoped sweep with both caps
   clear supports "nowhere in the corpus as it now stands"; a scoped one supports only "not in
   <scope>". The archived predecessor (`previous.v<N>.txt`) is **never** swept: `--path` names
   documents and an archive is a file inside one, so `vkb diff "<relpath>"` is the only way to reach
   it — and the right tool for what changed between versions anyway.
5. Cite source doc + slide/page in the answer — never a card. Prefer `--json` wherever the answer
   will be counted, grouped or handed to another command: a `vkb search` hit carries `doc`,
   `anchor` (`"card"` on a hit that matched the document's card, with an empty `snippet`, and then
   `matchedKeyPointAnchors` naming the units its matched key points cite — where to open the
   document),
   `image` (the picture's label on a hit that matched a description), `matchedLanguages`, `status`
   and `confidential`, and no card path; `vkb new --json` reports
   `cardState` as `none | stub | adopted | stale | current` (`--all` adds the whole document → card
   path map) for the card work you do; `vkb doc "<relpath>" --json` gives a document's facts; and
   `vkb glossary scan --pending --json`, `vkb lint --json` and `vkb diff --json` exist for the same
   reason.
6. **Who someone is, who they report to, what a unit holds: ask the org chart, not the search.** An
   attached org chart is a dataset the org tool (`teams-org`) answers from; cards, lint and search
   know nothing about it. `vkb status` lists each one with its snapshot version, hash prefix, whether
   the tool is installed, and the exact `teams-org query person "<query>" --folder … --file … --json`
   line to run. Keep that `--folder` and `--file` for every question: `person "<query>"` (a name,
   email, employee number or id), `chain "<person>"` (who they report to), `reports "<person>"
   [--depth N | --all]`, `unit "<query>" [--include-subunits]`, `units [--under <code>]`, `describe`
   (what the dataset holds), and — for several questions in one turn — `batch`, which reads one
   request per stdin line (`{"id":1,"question":"chain","args":{"person":"<id>"}}`) and answers one
   line each. Exit 0 is an answer, an empty list included; exit 4 `AMBIGUOUS` lists `candidates`, so
   re-ask by one of their `id`s. `batch` is the exception to reading the exit code: it exits 0 once
   the dataset has loaded, whatever its lines say, and a line that failed is
   `{"id":…,"ok":false,"error":{"code":…,"message":…}}` — `NOT_FOUND` and `AMBIGUOUS` (with
   `candidates`) included — so check `ok` on every line. The answers have no anchor and no card, so **cite an org fact as
   mount + question + person id + the answer's `dataset.contentHash`** (the digest whose prefix
   `vkb status` shows), and re-run the question rather than quoting an earlier answer. Pass
   `--contact` only when the task is about reaching people; otherwise contact details stay out of a
   deliverable.

Answer only from the source, found through the search index: the index ranks the documents and
`_extracted/` is the evidence. Never read `<output_dir>` to answer a question — output documents
are not in the search index and are not a source (see "Workflow: derived documents").

## Workflow: unknown acronyms

`vkb acronym` first — and in **one call for every term you are unsure of**
(`vkb acronym "TCO" "KPI" "ROI"`), not one call per term: the batch form parses the glossary and
loads the search index once, and every separate call's answer stays in your context for the rest of
the session. `--json` gives the same answers without the guidance prose.

**Read the outcome before you act on it: `unknown` and `not-checked` are different answers.**
`unknown` means the corpus *was* searched and holds no occurrence — that is a finding, and the term
is yours to work out. `not-checked` means the fallback never ran, so the answer is evidence about
nothing: `corpusSearch` says whether the term survives no tokenization (`term-too-short`, as for
"R&D") or there is no readable search index (`no-index` — one stale index makes this the answer for
*every* term in the call, so twenty terms come back untouched together). In the human output the
same two states are the lines "(Cannot search the corpus for this abbreviation …)" and "(No readable
search index, so the corpus was not searched. Run `vkb index` and try again.)", and the closing tally
counts them apart as "not checked against the corpus".

For each term that comes back `unknown` or `corpus`: check the corpus hits it suggests, then look
online; then record what you found with `vkb glossary add`. If it stays uncertain, `vkb glossary add
"<term>" "<what is known>" --uncertain` files it as unresolved rather than guessing silently — and
rather than leaving the next reader to do the same search again. For a term that comes back
`not-checked`, **do not file it as uncertain**: nothing has looked yet. On `no-index`, run
`vkb index` and ask again; on `term-too-short`, sweep for it with `vkb context "<term>"` yourself —
the index cannot answer for it, and the documents still can.
