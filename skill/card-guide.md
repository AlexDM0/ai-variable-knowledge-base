# What a summary card says

A card is a JSON document, one per source document, at
`<kb_dir>/<summaries_dir>/<category>/<name>.json`. Its shape is the schema, and the schema is
enforced when the card is written — so this page is not the format. It is what a well-written card
*says* in each field, which is the part no validator can check for you.

**What a card is for decides what it says.** A card is a search signal and what `vkb open` shows
people. No agent reads a card except through `vkb search`, where its words decide which
documents a question finds, and nothing verifies it: a deliverable cites the document and its
anchor, never the card. So a card is worth exactly as much as the questions its document answers
that find it — which is why `keyPoints` below asks for every important topic, in the words a
deliverable would search for.

You never hand-edit the file. Write the fields you authored as one JSON object and pipe it to
`vkb card fill "<card path>"`: it merges your fields into the card, validates the result, and
refuses the whole patch with a field path (`quality.estimate`) rather than leaving a card on disk that
the next command cannot read. Anything you leave out is left as it was. Send what you wrote in one
fill — the whole card on a first reading, only the fields your re-reading changed on a revision —
because every refused or partial fill is a round trip; `vkb card packet "<card path>"` prints the
card as stored in exactly the shape to send back, beside everything else you need to write it. Run
it only on the card you were handed to write: it prints any card in full.
`date` and `status` may be sent as bare strings (`"2026-05"`, `"current"`); the command stores the
object form.

When the document has changed since the card was written, the packet carries the diff. Revise
`purpose`, `keyPoints`, `date` and `status` against what moved, and fill with `--restamp`, which
stamps the card against the version the document is at now. The diff says which slides changed;
what the change *means* for the card is your reading. When the diff says **PARTIAL**, the card is
older than the one archived version it is compared with, so re-read the whole extraction rather
than only what the diff lists. `--restamp` refuses, writing nothing, while a source of a format vkb
extracts — an image included — has no extraction to have re-read. A format vkb has no extractor for
never gets one, so its card is re-read from the document itself and its restamp is not refused.

**Three things are not yours to write.** `sources` and `sourceVersion` are derived from the manifest;
`card fill` ignores them and tells you it did. A hand-set version stamp is exactly how a card once
came to certify a document nobody had read. `confidential` is split: its `markers` (which configured
filename markers matched) stay derived, but `text` and `value` are yours — the prefill is a starting
point, not a verdict, and you correct it when the content says otherwise.

Cards written by an older vkb had more fields than the ones below — separate sections for people,
decisions and a revision history, a verification record, a kind-of-document field and a scaffold
marker. They are gone, and a fill that names one is told so and writes nothing for it.

## The prose

- `title` — the document as a reader would name it.
- `language` — the language code this document is written in (`nl`, `en`). **Prefilled** by
  detection over the extracted text and yours to confirm or correct: detection is a stopword vote,
  and a deck of English product names in a Dutch corpus loses it every time. Leave it empty when the
  document has too little prose to be one language or the other — empty means "this card says
  nothing", and the corpus's own `content_language` applies, which is the right answer for a sheet
  of figures. Nothing ranks on it — but the search **tokenizer** reads it: a corpus with Dutch and
  English documents drops the function words of both, and getting this field wrong is what makes it
  drop the wrong ones. (Abbreviations are safe either way — the stopword match is case-sensitive, so
  a capitalised "IT" is never read as the English pronoun.) It also lets a reader tell a Dutch
  document from an English one without opening it.
- `date` — **the date the document gives itself**, and nothing else: a title slide, a mail header, a
  survey period, the deadline a memo sets. `{"text": "2026-05 (titelpagina: \"May 2026\")"}`, or the
  bare string `"2026-05"` — one field, holding what a reader sees, at the coarsest precision that is
  true. Nothing parses it, so write the date the way the document writes it. **Never take it from the
  file's metadata** — `created`, `modified`, the filesystem timestamp. Those date the *file*, and
  corpus files are copied, re-exported and re-saved: one export template put `2021-04-22` on six
  unrelated decks. A document that does not date itself leaves it empty, and that is the right
  answer, not a gap to fill. On a re-reading: a bare string the stored text already states changes
  nothing, so a date the card already carries need not be re-sent — and anything else **replaces**
  the field, so a correction carries the whole sentence you mean it to read, not only its date.
  `{"text": …}` always replaces, whatever the card says — that is how a date the stored sentence
  already states is narrowed or rewritten.
- `purpose` — one short paragraph: what this document is *for*. `INDEX.md` takes its description
  from here, so it has to read on its own, away from the card.
- `keyPoints` — **every important topic of the document, each with its slide/page anchor, in the
  words a deliverable would search for.** This is the field the card exists for: a question finds
  this document through these words or not at all, so a topic left out is a question that misses
  it, and a topic written in the document's own jargon misses every question asked in plain words.
  Give the figures that matter with their anchors. **The people and the decisions that matter go
  here too** — who decided, who owns what, what was agreed or ruled out — since a card has no other
  place for them. Write the prose in the corpus content language. It is **Markdown**, one string,
  not a list of points: a bold lead-in introducing a group, a sub-bullet qualifying the point above
  it and an emphasised figure all survive here, and none of them survives being flattened into an
  array of sentences.
- `status` — `{"text": "…", "value": "current" | "archived" | "draft" | "duplicate" | "unknown"}`.
  `value` is what code keys on, `text` is what a reader sees, so a retired card can say why
  ("archived — superseded by the Q3 deck"). A card is retired here and never by deleting the file —
  that is for a document still in the corpus. When the document itself is deleted, `vkb sync` removes
  the card: a reading of a document nobody can open again cannot be corrected, only found by search.
- `quality` — **your estimate of this document as evidence**, or `null` when you would rather not
  give one. `{"estimate": 0.85, "basis": "Signed and dated; every figure in the text matches the
  table on page 4."}` — `estimate` is a number from 0 to 1, `basis` is Markdown saying what the
  estimate rests on, and the sentence matters more than the number: a bare figure is an assertion,
  and the next reader has to be able to see what you were looking at. Sending `null` **withdraws** an
  estimate somebody made; leaving the field out keeps it.
  Roughly: **near 0.9** a final, dated, internally consistent document that says what it is, whose
  figures agree with its own tables. **Near 0.5** a working document — undated or unmarked, claims
  plausible but unsupported inside it, a deck presenting conclusions you cannot check from the
  document. **Near 0.2** a draft, a fragment, a deck of slogans, or something that contradicts
  itself.
  Three things it is **not**. It is not a judgement of **the extraction** — a scanned, badly
  converted or picture-heavy document can be first-rate evidence, and how well vkb read it is layout
  risk, which lives in the sidecar. It is not a judgement of **the topic** — an unimportant subject,
  covered properly, scores high. And it is not the corpus owner's **reliability** rating, which is a
  person's and is set in the Labels tab of `vkb open`; yours is an agent's estimate, labelled as such wherever it is
  shown.
  **Nothing in vkb uses it yet**, on purpose: it is not indexed, not ranked on, not linted and not
  shown in search results. It is stored so that the decision about what to do with it can be made
  against a corpus that already carries estimates. Estimate honestly rather than generously — a
  corpus of 0.8s is worth nothing to that decision.
