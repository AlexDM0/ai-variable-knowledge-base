# Insights — what the documentation overhaul of 2026-09-09 taught

Each entry is something noticed while restructuring the documentation, with the evidence and
what was done about it or what should be. It is a working record, not a rule book: the rules it
produced live in `CLAUDE.md`; the work it produced lives in [`docs/backlog.md`](./backlog.md).

1. **A documentation move is a code change in this repo.** `lib/DocumentedPaths.spec.ts` named
   documentation files in five separate places: the root-file list, the scanned-directory list,
   the top-level-directory alternation, and two tests asserting files exist by path. Scanning
   `docs/` recursively with a one-line by-name exemption list turns the next move into a
   one-list edit.

2. **Bare `.md` mentions are unguarded by design, so a rename is a grep job.** The bare-name
   pattern in that guard covers `.ts`, `.tsx` and `.py` only, for a measured reason: corpus
   artefacts share the `.md` and `.json` namespace with the repository's own files. Six source
   comments and two subfolder `CLAUDE.md` files named the decision log and the backlog by bare
   name and would have gone stale silently. A narrow allowlist of the repository's own document
   basenames would close this at near-zero false-positive cost; it is in [`docs/backlog.md`](./backlog.md).

3. **A dated record with status labels drifts.** The findings file marked 23 entries open and two partly
   resolved; an audit found nine already resolved and one duplicated in the backlog. A frozen log must carry
   no status field, and the backlog is the only live list. That is also why [`docs/decisions.md`](./decisions.md)
   stays frozen and unscanned.

4. **Rule and rationale must be separated at writing time, not at cleanup time.** Of the 36
   paragraphs in `CLAUDE.md`'s former "Facts" section, over half mixed an imperative an agent
   must obey with the history that justifies it, which is how a 109 KB auto-loaded file
   happened. The discipline going forward: a `CLAUDE.md` paragraph is one or two imperatives
   plus a pointer to the page; the story goes on the page.

5. **Paraphrased rules invert.** A planning subagent restated "SHA-256 only, never a timestamp"
   as "size and mtime, never content", and "the second long-lived process" as "the only one".
   When moving a rule sentence, copy it verbatim from its source and re-verify it against the
   code; never paraphrase it from a summary.

6. **Headings are navigation.** The README's 75 KB "How it works" section had two headings and
   about forty bold lead-ins, so nothing in it was linkable or skimmable. Every page under
   `docs/` has a heading per topic block; the bold-lead-in style is retired.

7. **The relative-path pattern in the guard had no live user until now.** It resolves `../` and
   `./` link targets against the page's own directory, so links from a `docs/` page are checked,
   but a bare `images/x.png` or a `lib/…` tail inside a longer href matches neither pattern. The
   link rule under R10 in `CLAUDE.md` exists because of this.

8. **The backlog's preamble was already wrong.** It lumped the design documents in with the
   frozen records, while the guard scans design documents as current. Corrected in the move.

9. **Subagent effort mapping held.** Sonnet traced named call paths accurately; Opus was needed
   for the completeness jobs (the document inventory, the findings audit, the structure) and
   still produced the inversions in item 5. Verification of rule statements stays on the main
   thread.

10. **A "practice note" can be the only copy of a rule.** One finding's rule — a guard counts
    only once someone has introduced the specific violation it claims to catch and watched it
    fail, per form — existed in no other file, and the deletion audit's first pass filed it as
    not actionable. Before deleting a record, grep each entry's *rule* for a second home, not
    only its *defect*. That rule is now in `CLAUDE.md`; its evidence table is a dated entry in
    [`docs/decisions.md`](./decisions.md).

11. **Diagrams carry constants the guard cannot read** — BM25's k1 and b, the chunk weights, the
    fusion constant, the order of the sync steps. Every SVG under `docs/images/` opens with a
    comment naming the source module for each constant it draws, and the page that embeds it
    states the same numbers in prose with the file named, so a stale picture is visible in the
    diff of the page beside it.
