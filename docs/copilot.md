# Cooperating with Microsoft 365 Copilot

Copilot reads the real files and vkb reads their extracted text, so each sees what the other loses.
`vkb copilot brief` writes a self-contained prompt pack that gives Copilot the selection, the facts
and the discipline it cannot supply itself — and nothing that vkb authored.

## How it works

### A second reader of the same corpus

The source folder usually syncs from a SharePoint site — the same site a Microsoft 365 Copilot
licence can already search. That makes Copilot a second reader of the *same* corpus, with a
complementary set of strengths. It reads the real files, so it sees the charts, colour coding and
layout that text extraction throws away; but it cannot list a folder, cannot look a filename up,
and will invent a slide number rather than admit it found nothing.

### The prompt pack

`vkb copilot brief` hands it the part it is missing: which documents to read, what is really in
them, and the discipline to apply — as a self-contained prompt pack under
`03 - Output/copilot/<task>/`. Nothing about the knowledge base is fed back into it; the pack is
guidance out, and the finished document comes back the ordinary way.

The pack carries the documents too, in a `Sources/` folder, numbered the way the prompts number
them — so running a prompt is dragging `01`–`07` into a chat rather than reassembling a selection
out of a synced folder tree, and the file attached is by construction the version `pack.json` pins
the answer to. The copies come from the working copy and are git-ignored where they lie, so the raw
corpus does not reach version control through the output directory. `--no-sources` leaves them out.

The pack's folder is named after the task, slugged. **That slug now keeps every letter, in any
script.** It used to keep only `a`–`z` and `0`–`9`, which deleted Cyrillic, Greek and CJK outright —
so a corpus working in one of those scripts got `synthesis`, `synthesis (2)`, `synthesis (3)`, names
saying nothing about which pack was which. Latin task names with ordinary accents are unaffected
(`Café Zürich` slugs to `cafe-zurich` either way), but names containing `Æ`, `Ø`, `Ł` or `ß` do
change, because those are letters rather than accented forms and the old filter dropped them:
`Æther Group` was `ther-group` and is now `æther-group`. Nothing on disk is rewritten — the slug
only names a directory that does not exist yet — so an existing pack keeps its folder, and only the
next pack for a task with such a name lands somewhere new.

![The Copilot round trip](./images/copilot-round-trip.png)

A pack is built from vkb's own machinery — the BM25 index picks the documents, the manifest
supplies their versions and dates, and the extraction supplies each one's **anchor universe**. That
last one is the reason the packs work: telling Copilot *"this deck has 24 slides"* turns its worst
failure mode into a checkable one, because an invented `slide 31` now contradicts the prompt that
produced it. The generated prompts also translate vkb's own rules — cite everything, never build a
synthesis from another synthesis, say what you could not find — and add the one instruction vkb
cannot follow itself: **read the charts**, because that is exactly the evidence extraction loses.

Each pack ends with an adversarial **verification prompt**, to be run in a fresh chat. It checks the
*deliverable*, where claims are quoted, and it carries the rule vkb's own readers follow when they take
a claim from a document: a reviewer asked *"is this right?"* says yes, so the prompt asks it to refute
the draft instead.

The command is `cli/copilot/CopilotCommand.ts` and the pack itself is built by
`lib/publish/copilot/Brief.ts`, which reaches the corpus through the machinery every other reader
uses: `loadIndex` and `searchMany` pick the documents, `loadManifest` supplies their versions and
dates, and the extraction supplies the anchor universe. It **reads** `index/expansion.json` through
`readExpansionTableIfCurrent` and never compiles one, because writing a deliverable must not move a
file under the reader who asked for it; a corpus with no index is refused with the `vkb index` to run
rather than being rebuilt underneath.

### What leaves the working directory

Only deterministic output. A pack carries paths, folder structure, types, dates, versions, tags,
confidentiality markers and anchor ranges — every one of them a fact from the manifest or the
extraction, plus the card's **Status** as a tag, which is a fixed four-value vocabulary
(current / archived / draft / duplicate) rather than prose, and is what stops a superseded document
being cited as live. **Nothing a card says leaves** — not its purpose, its key points or its title,
which is the filename stem in a pack — and no picture description leaves either:
`lib/publish/copilot/Brief.ts` searches with `excludeImageChunks`. A card is a search signal and card
prose can mislead an agent, and an external assistant is an agent too; so `--include-prose`, which
used to release the prose of any card that was not an unfilled scaffold or adopted by `vkb card move`,
was removed on 2026-09-11 and now exits 1 rather than being ignored. Every run prints that card content
never leaves the working directory. The glossary is not exported in any form; only the abbreviations
found in a document's own text, as search tags.

That boundary is enforced by a test rather than by review: a fixture corpus's card prose carries a
sentinel token, and the test asserts the token appears in no byte of a generated pack.

The boundary itself has one implementation, `lib/publish/catalog/ListSources.ts`, because two would
be two answers to what may leave a corpus: the same module serves the catalog and the export, so a
pack cannot carry something the catalog would have withheld.

### The return path

Copilot's deliverable is saved as **.docx** into the SharePoint source folder, and the next
`vkb sync` takes it in as an ordinary new document — extracted, indexed, given a scaffolded card to
write. There is no separate ingest path and no new state: a synthesis is just another document in
the corpus.

Which is exactly why the prompts require a **provenance block** at the top of the deliverable,
recording that it is a derived synthesis rather than primary evidence. Once it is sitting in
`01 - Sources/` next to the documents it was built from, that block is the only thing distinguishing
it from one — and quoting a synthesis as if it were a source is the compounding error the rule that
no agent quotes a card exists to prevent. (Save it as `.md` and it will still sync,
but vkb has no Markdown extractor, so it would sit in the corpus permanently unreadable to search.)

## Design of record

The packs are as far as the cooperation goes today. Everything beyond them — Copilot as a tenant
corpus's only reader, with Claude strictly blind to the content — is designed and not built:
[`design/copilot-bridge.md`](./design/copilot-bridge.md) is the design of record, agreed 2026-08-27
and pre-implementation, and it carries the `vkb-rpc/1` protocol, the driver, the threat model and the
phase plan. Read it before extending `lib/publish/copilot/` beyond packs, or before proposing any
workflow where Claude reads tenant corpus content; its decisions log records what was already
rejected and why.

For a reader who is not going to open the design document,
[`vkb-copilot-explainer.html`](./vkb-copilot-explainer.html) is a standalone page explaining the
bridge.

## Rules and invariants

- Cards are search signals, read by no agent and verified by nothing; `03 - Output/` is write-only
  for the workflow; every claim is taken from `_extracted/` and, for a layout-dependent claim, from
  the rendered page.
- Source paths are private (`~/.vkb/<project-id>/config.json`) — the working directory must
  hold no trace of where the corpus lives, and no command prints a source path.
- Nothing about the knowledge base is fed back into it; the pack is guidance out, and the finished
  document comes back the ordinary way.
- Only deterministic output leaves the working directory. No card prose leaves, and no flag changes
  that — `--include-prose` was removed and exits 1. The glossary is not exported in any form.
- That boundary is enforced by a test rather than by review: a fixture corpus's card prose carries a
  sentinel token, and the test asserts the token appears in no byte of a generated pack.
- The prompts require a **provenance block** at the top of the deliverable, recording that it is a
  derived synthesis rather than primary evidence.
- Each pack ends with an adversarial **verification prompt**, to be run in a fresh chat.

## Related

- [`search.md`](./search.md) — the BM25 ranking that picks a pack's documents, and the fusion behind
  a repeatable `--search`.
- [`extraction.md`](./extraction.md) — the anchor universe a pack states, and why an invented slide
  number becomes checkable.
- [`cards.md`](./cards.md) — the card whose Status is exported as a tag and whose prose is not.
- [`sync.md`](./sync.md) — the return path: the deliverable arriving as an ordinary new document.
- [`labels.md`](./labels.md) — keeping a synthesis out of the corpus when it should not be evidence.
- [`reference.md`](./reference.md) — `vkb copilot`'s flags and the rest of the command reference.
