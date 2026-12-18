// Takes its settings rather than importing them, so this module has no imports and a test renders it hermetically.

export interface HelpSettings {
  /** The corpus's documents folder, e.g. "01 - Sources". */
  documentsDirectory:            string;
  searchResultLimit:             number;
  contextWindowCharacters:       number;
  contextMaximumHits:            number;
  contextMaximumHitsPerDocument: number;
}

export function helpText(settings: HelpSettings): string {
  return `vkb — variable knowledge base

  init                  Interactive setup: choose a working directory and a source directory
                        (required; stored outside the working directory), check/install tooling
                        (Bun, Python venv + parsers, pdftotext), scaffold the knowledge base and
                        CLAUDE.md, link the global \`vkb\`, link the Claude skill into this
                        working directory's .claude/, then run the first sync and report.

  update                Bring an existing working directory up to the latest layout: add new
                        config keys (existing values kept), create missing directories, extend
                        .gitignore, refresh the reference templates, rebuild a stale index,
                        link the Claude skill and batch agent into .claude/ (removing the
                        ~/.claude/ install an earlier vkb made) and refresh an installed
                        shell-completion script.
                        A pre-Output working directory is offered a folder migration first —
                        the plan is printed and applied only after confirmation.

  sync [--dry-run]      Mirror every configured source into a disconnected working copy, each into
      [--no-copy]       its own mount (sources are only ever read), then reconcile against the
      [--accept-       manifest, extract text for new/changed documents, scaffold a card for every
       deletions]       document that has an extraction but no card, rebuild the search index and
      [--mirror-only]   INDEX.md, list the abbreviations the batch introduced that the glossary
                        lacks, and suggest a content_language when the text disagrees with the
                        configured one. A source that cannot be reached is skipped with a warning
                        and its documents are left as they are. --no-copy scans the existing copy
                        without re-mirroring. --dry-run writes nothing and names the files the
                        mirror would copy or remove; those are only classified (new/changed/renamed)
                        by the next real sync. --accept-deletions confirms the deletions when a
                        whole mount came out empty, which sync otherwise refuses to record.
                        --mirror-only performs the mirror and returns: the manifest, the changelog,
                        the extractions, the cards and every derived artifact are left untouched.
                        It is the first step of the flow \`vkb init\` sets up — mirror, mark what to
                        leave out in \`vkb open\`'s Labels tab, then run a full \`vkb sync\` — so a document
                        somebody is about to ignore is never extracted, pre-rendered, carded or
                        embedded. It composes with --dry-run and is refused with --no-copy.
                        Run this daily.

  source [list]         The sources this corpus draws from. Each is mirrored into its own folder of
      [add <path>       the working copy — its mount — which becomes the first segment of every
       [--mount <name>] document path below it. \`list\` shows mount, kind and reachability, never the
       [--kind          paths. \`remove\` keeps the copy and the manifest untouched unless --purge is
        folder|orgchart]] given. A corpus whose one source is mounted at the copy root stays
      [remove <mount>   single-source until its documents are re-mounted.
       --purge]         --kind orgchart attaches an org chart instead of a folder: one dataset file,
                        copied under its own --mount (required) into <kb_dir>/orgcharts/ rather than
                        into the working copy, so it is never a document. vkb never parses it; the
                        org tool answers from it, and \`vkb status\` names the command that queries it.
                        --kind folder is the default, and a folder's --mount defaults to the
                        folder's own name.

  new [--done]          The worklist, in seven groups. First what *changed* since the last review
      [--force]         checkpoint, grouped by category, with per-document status (extraction ✔/✘,
      [--json] [--all]  card ✔/✘/stub/stale), the card's real path and a one-line diff summary for
                        changed documents. Then, always and regardless of the checkpoint, the images
                        awaiting a read decision, the images needing a read, the pictures awaiting a
                        description, the descriptions awaiting a check, every document in scope
                        with no card at all — never one whose own card cannot be read, which is
                        named apart, since no card is scaffolded until it is repaired — and what
                        still needs
                        *prose*: every active document whose card is an unfilled scaffold, was
                        adopted by \`card move\`, or is stamped behind its document — with the path
                        of the card to open. --done sets the checkpoint; it refuses while any
                        card in the corpus is a stub or adopted, while a card of a pending document
                        trails its version, while a pending document has no card or no extraction,
                        and while any card cites a slide or page its sources lack. --force overrides.
                        --json prints the same worklist as machine-readable JSON and nothing else,
                        so no caller has to parse the table above (--done has no JSON form):
                          { schemaVersion, since, workRoot, documentsDirectory,
                            knowledgeBaseDirectory, extractedDirectory,
                            batchWorkflowScriptPath,
                            changed: [ { documentPath, absolutePath, category, eventType, oldPath,
                                         version, manifestVersion, changedInWindow, hasExtraction,
                                         extractionPath, extractionAbsolutePath, fullTextPath,
                                         cardState,
                                         cardPath, cardAbsolutePath, cardSourceVersion,
                                         missingCardReason, diffSummary,
                                         imageRead: { labelRoute, labelVia, labelDescription,
                                                      readPermitted, readingState, shape,
                                                      legibility } | null,
                                         extraction: { metaPath, detectedLanguage,
                                                       languageConfident, anchorUnit, anchorCount,
                                                       renderStatus, renderDirectory,
                                                       renderedPageCount, layoutRiskAnchors,
                                                       layoutRiskHighAnchors, tableCount } } ],
                            documentsNeedingACard: [ /* changed's row shape */ ],
                            cardsNeedingProse: [ { documentPath, absolutePath, category, cardState,
                                                   stateDescription, cardPath, cardAbsolutePath,
                                                   cardSourceVersion, manifestVersion,
                                                   hasExtraction, extractionPath,
                                                   extractionAbsolutePath, fullTextPath } ],
                            imagesAwaitingReadDecision: [ { documentPath, absolutePath, category,
                                                            labelRoute, labelVia,
                                                            labelDescription } ],
                            imagesNeedingARead: [ { documentPath, absolutePath, category,
                                                    readingState } ],
                            picturesAwaitingDescription: [ { key, label, kind, largestCoverage,
                                                             documentCount, folders, cropPath } ],
                            picturesAwaitingVerification: [ /* the same row shape */ ],
                            allDocuments: null,
                            possibleMoves: [ { oldPath, newPath } ] }
                        cardState is one of none | stub | adopted | stale | current — the finer set
                        the human listing folds into "card stale". It describes the *card*, not the
                        document: a deleted document keeps its card state and its card paths, and
                        eventType "deleted" is what says the document is gone. cardSourceVersion is
                        null for an unstamped card and 0 for one \`card move\` adopted, which
                        cardState reports as "adopted". extractionPath and cardPath are both
                        relative to the knowledge-base directory; extractionAbsolutePath and
                        cardAbsolutePath are the absolute forms. fullTextPath beside extractionPath
                        names the JOINED text — the mechanical extraction, the sidecar's own text and
                        the picture descriptions read as one document, which is what an agent reads
                        and what the index cuts; extractionPath goes on naming text.txt, the
                        mechanical half a verification is checked against.
                        batchWorkflowScriptPath is the absolute path of the fan-out script this
                        command installs at .vkb/process-batch.workflow.js when the copy there is
                        missing or out of date — published whether or not one is there — and the
                        fallback for a batch nobody prepared with \`batch prepare\`.
                        picturesAwaitingDescription and picturesAwaitingVerification are keyed on a
                        picture KEY, never on a document: one chart in three decks is ONE
                        description, stored in all three folders, so a listing per document would
                        order the same read three times. A key is listed for description when no
                        folder describes it, the corpus-wide furniture rule does not call it an
                        ornament, and at least one placement is at or above picture_coverage_floor
                        — and, whatever those rules say, when a check found its description
                        unsound, its packet then carrying the rejected reading; for verification
                        when a description exists and carries no verdict. --done
                        refuses over either list, and while index/pictures.json cannot be read,
                        because both lists are then empty for no reason the corpus gives. Fan them
                        out with \`batch prepare describe\` and \`batch prepare verify-pictures\`.
                        --all (with --json) fills allDocuments with every active, label-allowed
                        document in the corpus in the same row shape, eventType null for the ones
                        that did not change in the window — the whole-corpus "document → card path"
                        map neither window-scoped section can give. The glossary candidates are left
                        out: \`vkb glossary scan --pending --json\` answers that question properly.
                        imagesAwaitingReadDecision is its own list, kept out of both sections above:
                        an image may only be read once a person has labelled that file explicitly
                        \`data\` (see \`extract fill\`), so these are neither work an agent may do nor
                        necessarily work at all — the answer may turn out to be \`ignored\`. They are
                        derived from state on every run, whatever the checkpoint says, and imageRead
                        on a row carries the same facts for one document (null when it is not an
                        image, and on a deleted row), so a batch runner can skip them without
                        reading a sentence.
                        imagesNeedingARead is the other half: an image a person HAS labelled \`data\`
                        on its own path, whose reading is missing (readingState "none") or describes
                        bytes the picture no longer has ("stale"). It is derived from state on every
                        run for the reason cardsNeedingProse is — the decision and the read happen at
                        different moments, so an image is routinely labelled after the checkpoint has
                        already moved past it, and this is then the only list it appears in.

  batch prepare         Generate the fan-out's workflow scripts for one stage, with every item's
    <describe|          packet already written into its agent's opening prompt, so no agent spends a
     verify-pictures|   turn fetching text vkb had on disk before it existed. The three stages run in
     create>            that order, and the pictures come first because a description is spliced into
    [--group-size N]    the joined text a card agent reads. \`describe\` covers every picture KEY
    [--only "<path>"]   nobody has described that the floor and the furniture rules offer a reader,
    [--json]            and every key whose description a check found unsound, with the rejected
                        reading in its packet; \`verify-pictures\` covers every stored description
                        carrying no verdict, and is a command of its own because the checking
                        prompt is built around what the describing run stored, which does not exist
                        until that run has ended. \`verify-pictures\` also prints that its driver
                        sends you back to \`describe\` when a verdict comes back unsound.
                        \`create\` covers the cards that still need prose — the worklist's own list,
                        plus a document that changed in this window whose card has not been re-read.
                        Cards are search signals and nothing verifies them, so a card has no second
                        stage; only the pictures do.
                        Writes \`.vkb/batches/<batch id>/<stage>-N.workflow.js\`, a
                        \`<stage>.workflow.js\` driver that runs every one of them and merges what
                        they return, and a manifest.json naming both, then prints the paths — hand
                        the workflow runner the DRIVER's path; one generated script is still a
                        scriptPath of its own, which is how one group is redone after a fix.
                        --group-size is items per script (default 20 documents, 320 pictures —
                        sixteen agents of twenty keys, the runtime's own concurrency ceiling);
                        --only (repeatable) narrows the batch, by relpath on a card stage and by key
                        or label on a picture one, and an item this stage has no pending work for is
                        refused rather than skipped. A picture key is handed to exactly ONE agent:
                        two readings of one crop is a finding for a person, not something to resolve.
                        A packet too large to embed is NEVER truncated: that one document keeps the
                        fetch-based prompt and is named on stdout and in the manifest. Images
                        awaiting a read decision are listed and never prepared, and a pending
                        document with no card is reported rather than handed to an agent — scaffold
                        it with \`card new\` first.

  card new "<relpath>"  Scaffold a summary card at the right place, with only the deterministic
                        fields prefilled (source path, title from the filename stem, language,
                        confidentiality marker) and the manifest version stamped in. The prose
                        sections stay placeholders: read the extraction and write them. Refuses to overwrite an existing card. sync does
                        this for new documents; use it for one-offs and older working directories.

  card fill             Write the fields you authored into a card, as a JSON object on stdin. The
    "<card path>"       one way an agent writes a card: only the keys present are replaced, and the
    [--restamp]         derived fields are ignored.
                        --restamp records that you re-read the card against the document as it
                        stands now, which is the only way a card's sourceVersion moves forward.

  card packet           Everything needed to write or revise one card, in one read: the card as
    "<card path>"       stored (the exact shape to send back), the document map from the sidecar
                        with the pages worth opening resolved to their PNG paths, the glossary rows
                        the document already uses and the candidates it does not, the diff for a
                        stale card, this corpus's own conventions, and the extraction itself —
    [--part N]          cut into parts under the 30 KB one tool result may carry; every part's
                        first line says how many there are, and --part N prints the N-th.

  card move             Adopt an existing card for a document that moved AND was edited (which sync
    "<old>" "<new>"     cannot detect: it shows up as DELETED + NEW). Rewrites the card's source
                        path, moves it to the location the new path implies and replaces the stub
                        scaffolded there. The card is stamped as *adopted*, not as current: its
                        prose still describes the old file, so it reports "card stale", lint raises
                        "card-adopted", and new --done refuses until the prose is revised and the
                        stamp is set to the document's manifest version. A clean rename needs none
                        of this — sync migrates it by itself.

  picture fill          Store what you wrote about ONE PICTURE, as a JSON object on stdin:
    "<key>"               { "kind": "chart|diagram|screenshot|photo|table|map|other|logo|decoration",
    [--replace]             "description": "what the picture shows and what it says",
    [--json]                "text": "the words legible in it, verbatim — '' when it carries none",
                            "describedFrom": "crop" | "bytes" }
                        The key is the 64-character sha256 a sidecar's pictureRecords state — the
                        picture's identity, not the document's — so one diagram pasted into three
                        decks is described ONCE and the description is written into all three of
                        their folders. Describe the picture, never its role in the document: the
                        same description is spliced at every placement the corpus holds.
                        A stored verification is DROPPED when the description or the legible text
                        changes, and kept when an identical re-fill changes neither — so new words
                        for a key found unsound go to the next check. The exact words a check
                        judged NOT sound are refused (exit 1): write a fresh description, and a
                        person who disagrees with the checker records their own verdict with
                        \`picture verify "<key>"\`.
                        It refuses (exit 2) when the copies already stored disagree with each other
                        — two describers were handed one picture — and --replace writes over them
                        once a person has looked at the crop and settled it. Exit 1 is also an
                        unusable patch or a key no document places; a missing or out-of-date
                        index/pictures.json is named, with \`vkb index\` to run, rather than
                        reported as a key no document places.

  picture verify        Record the verifying pass's verdict on a description, as a JSON object on
    "<key>"             stdin: {"sound": true, "unresolved": ["what the pass could not settle"]}.
    [--json]            The only writer of that record, and never the describer's to write: it is
                        checked against the CROP, not against the document's text, because a
                        description that agrees with the slide and disagrees with the chart is the
                        case the pass exists to catch. Absent means unknown, never unsound. An
                        unsound verdict puts the key back among the pictures awaiting a
                        description, its unresolved notes printed in the packet as what did not
                        hold. A person who disagrees with a checker records their own verdict
                        here. Like fill and packet, it names \`vkb index\` over a missing or
                        out-of-date picture index.

  picture packet        Everything needed to describe one or more pictures, in one read: the crop's
    "<key>" ["<key>" …] path, the record's kind and coverage, and per document that places it the
    [--json]            unit it sits on with that unit's own text. The text is for legibility only —
                        the description must not depend on it. For a key whose description a check
                        found unsound it also prints that REJECTED reading and what did not hold —
                        evidence of a mistake, not a draft. Writes nothing; a key no document
                        places is reported and exits non-zero, and a missing or out-of-date
                        picture index is named with \`vkb index\` to run.

  search ["<terms>"]    BM25 over summary cards (2.5×) and full extracted texts (1×), chunked per
    [--en "<terms>"]    slide/page so hits carry anchors like "slide 12". --category filters by
    [--nl "<terms>"]    top-level folder. Ranked and tokenized, so it answers "what does the corpus
    [--also "<terms>"]  say about X"; for an exact string, a short token like R&D, or a regex, use
    [--top N]           \`vkb context\`, which scans instead of ranking.
    [--category X]      A CARD RANKS AND IS NEVER READ: a hit that matched on a summary card names
    [--lexical]         its document "(matched on its summary)" and quotes nothing of the card —
    [--embedding-only]  open the document's own text, at the anchors its other hits name.
    [--json]            --top is how many documents come back (default ${settings.searchResultLimit}). At most 3 chunks
                        per document, so a \`--top 20\` is spread across documents rather than 20
                        hits in one deck, and the heading says how many of the matching documents it
                        is showing. --json emits \`documents\` with its match count — there is no
                        \`hits\` array.
                        LANGUAGES are not a population: a mixed corpus is one ranking, tokenized
                        with the stopwords of every language it holds.
                        --en and --nl each ask the question in ONE LANGUAGE — repeatable, and the
                        bare terms become optional once either is given. Ask a mixed corpus in
                        both: each phrasing is one more ranking, fused by rank, and each language's
                        own best 3 documents are kept in the answer however the other phrasings rank
                        them — a document only one language reaches is exactly the one a fused
                        ranking would otherwise cut. \`matched:\` tags each phrasing with its
                        language (matched: klanttevredenheid [nl], customer satisfaction [en]), and
                        one text given under both flags is one phrasing carrying both. --json always
                        carries languagesPerQuery and each hit's matchedLanguages, empty without
                        the flags.
                        --also asks a second phrasing of the same question — repeatable — and the
                        rankings are fused by RANK, not by score, so the printed number is a fused
                        one and not a BM25 score.
                        DENSE retrieval is fused in BY DEFAULT as one more ranked list, the same
                        way, so a slide that says the thing in other words is reachable by a query
                        that shares no token with it. Each hit then states \`rankers: bm25, dense\`
                        — one marked \`dense\` alone was found by meaning and by nothing you typed.
                        It needs an \`embedding_model\` and a dense index (\`vkb embed install\`,
                        \`vkb index\`); without one the search answers lexically and exits 0 — quietly
                        when the corpus never set an \`embedding_model\`, with one stderr line naming
                        the remedy in every other state. --lexical leaves the model out (BM25 alone,
                        the ranking this command had before 2026-09-17); --hybrid is accepted and
                        changes nothing, except that it also names the opted-out state on stderr.
                        Ask in BOTH LANGUAGES (--nl and --en): measured on 33 judged questions, the
                        fused ranking scored 0.76 nDCG asked once and 0.81 asked in both.
                        --embedding-only ranks by dense retrieval ALONE — BM25 is not consulted — for
                        seeing what the model finds by itself; \`ranking\` is \`dense\`, every hit's
                        \`matchedRankers\` is \`dense\`, and the legend says so — no \`rankers:\` line,
                        there being one ranker to name. In every state where the default would fall
                        back it refuses instead (stderr, exit 1, nothing printed), and it contradicts
                        --lexical and --hybrid.
                        A query word the index holds no document for is retried with an inflectional
                        suffix stripped or split into two indexed words, and a glossary abbreviation
                        expands to its meaning and back — all below the exact match's weight, and
                        each addition is printed under \`expanded "<query>":\`.

  coverage [<file>]     Read an OUTLINE or a finished DRAFT as a set of queries and print, per
    [--en <file>]       section, the corpus passages nearest to it. Before writing it is a reading
    [--nl <file>]       list: per heading, the passages to open. After writing it is the omission
    [--per-section N]   check: per section, the nearest passages the draft does NOT cite. Sections
    [--depth N]         are blank-line paragraphs under the nearest Markdown heading, fenced code
    [--category X]      dropped, short paragraphs merged into the next; each is searched with its 15
    [--not-near]        highest tf-idf terms and, unless --lexical, embedded whole as one more ranked
    [--max-sections N]  list (fusion is the default, as in search; --hybrid is accepted).
    [--lexical] [--json] --en and --nl each give ONE VERSION of the draft in that language — the
                        deliverable and its translation — read as one draft: every section is asked
                        in both languages in one search, and each language's own best 3 documents
                        stay among its candidates, so a document only one language reaches is not
                        missed. The versions must share a heading skeleton — the same headings at
                        the same levels, and text before the first heading in all or none; heading
                        words are never compared — or coverage refuses and names the first
                        difference. Within a heading, equal section counts pair section by section;
                        unequal ones search each version's text under that heading whole. A
                        citation in either version counts, and --not-near lists only what no
                        version came near. A flag given twice, or two versions that are one file,
                        is refused. The bare file is a version with no language.
                        Rows are marked cited or UNCITED — a draft naming a document by its
                        path, or by a basename of six characters or more that has a letter, belongs
                        to no other document and is not written after a path separator, counts as
                        citing it; one named by title alone does not. A false UNCITED is the usual
                        mistake; a false "cited" remains possible only where a basename is also a
                        word the draft uses. --per-section is how
                        many documents a section reports (default 5), --depth how far down each
                        section's ranking a candidate may come from (default 20).
                        --not-near additionally lists the in-scope documents NO section came near.
                        It requires --category: unscoped it names most of the corpus on any draft.
                        The file is a QUERY, never a source — hits come from the search index, which
                        holds nothing under the output directory, so a draft can neither cite itself
                        nor find the deliverable beside it. A draft over --max-sections 120 sections
                        or 200 000 characters is refused with a message to split it.
                        --json prints { schemaVersion, file, ranking, fallback, sectionCount,
                        citedDocuments, documentsInScope, sections, documentsNotNear?, versions };
                        file is the first version's, each section carries its pairing and every
                        version's own heading and excerpt, and each candidate its matchedLanguages.
                        Every row is a candidate, not a finding: whether an uncited passage belongs
                        in the draft is a reading, and vkb does not author readings.

  context "<regex>"     Every occurrence of a string or regular expression in the extracted texts,
    [--path "<relpath>"] with a whitespace-collapsed window of context and the citable anchor —
    [--category X]      "slide 12", "page 4", "sheet Orders" — rather than a line number, which the
    [--window N]        extractions do not have in any useful sense (a whole slide is one line).
    [--max-hits N]      The counterpart to \`search\`: this one neither ranks nor tokenizes, so an
    [--per-file N]      exact phrase, punctuation and a one- or two-character abbreviation each
    [--extracted-only]  reach every occurrence they have — the lookups \`acronym\` has to decline
    [-i] [--json]
                        because they vanish in tokenization. Defaults: ±${settings.contextWindowCharacters} characters of context,
                        at most ${settings.contextMaximumHits} hits over the corpus and ${settings.contextMaximumHitsPerDocument} per document, case-sensitive (-i or
                        --ignore-case for case-insensitive). Identical snippets under the same
                        anchor are printed once, and each cap says when it truncated.
                        The sweep reads the JOINED text — the extraction, the sidecar's own blocks
                        (comments, a chart's plotted values, a tracked deletion, links, the outline,
                        headers and footers) and whatever anybody wrote about a picture — so a
                        picture is findable by the words describing it. --extracted-only sweeps the
                        mechanical extraction alone, which is what a pass VERIFYING a claim wants: a
                        claim resting on a picture is checked against the rendered page, never
                        against another agent's description of it.
                        --path narrows the sweep to ONE DOCUMENT or one subtree, as a corpus-relative
                        path — "Finance/deck.pptx" or "Finance/Plans" — and --category to
                        one top-level folder, spelled as \`search --category\` spells it. The boundary
                        is a path segment, so "Finance/Plans" never admits "Finance/Plans archive".
                        Reach for --path whenever the question is about one document: it is what
                        makes "every occurrence in THIS deck" a single call, where the corpus-wide
                        sweep needs --per-file raised over every extraction and filtering afterwards.
                        A scope matching no document EXITS NON-ZERO rather than reporting no
                        occurrences — the sweep did not fail to find the pattern, it never looked.
                        Version archives (<name>.v<N>) are left out of every scope, the corpus-wide
                        one included, exactly as \`search\` and the glossary leave them out: an
                        archive has no path under the sources directory, so a hit in one cannot be
                        cited. Naming one outright — --path "Focus/deck.pptx.v1" — is how a sweep of
                        an archive is asked for; \`vkb diff\` is the better tool for what changed.
                        --json prints { schemaVersion, pattern, ignoreCase, window, maxHits, perFile,
                        scopePath, scopeCategory, hitCount, extractionsScanned, documentsInScope,
                        documentsWithHits, stoppedAtMaxHits,
                        documentsCappedByPerFile, hits: [ { documentPath, category, anchor,
                        matchedText, snippet, precededByMoreText, followedByMoreText,
                        crossesAnchorBoundary } ] }. A HIT IS ONE DISTINCT, NON-EMPTY SNIPPET UNDER
                        ONE ANCHOR, NOT AN OCCURRENCE: repeats that fall inside one window collapse
                        into a single hit, and a match whose window collapses to nothing but
                        whitespace is dropped. So hitCount is a FLOOR on how often the term occurs
                        and on how many anchors carry it, and a wider --window collapses more. What
                        stoppedAtMaxHits false and an empty documentsCappedByPerFile certify is
                        narrower than that: only that neither CAP truncated the sweep. Together they
                        make "which documents mention X" trustworthy; nothing here makes "X occurs N
                        times" trustworthy. The defaults are tuned for a peek, so raise both caps
                        when the question is "everywhere X occurs".
                        A snippet never leaves the anchor it is cited
                        by; a match that itself runs past that boundary is still reported, cited by
                        the anchor it starts in, with crossesAnchorBoundary set and the snippet cut
                        at the boundary. matchedText is the document's own text over the matched
                        range, marker line included where one falls inside it.

  context               One anchor's own text out of one document, instead of a corpus sweep — so
    --anchor "slide 12" verifying a single claim costs a slice rather than a read of the whole
    "<relpath>"         extraction. It slices the JOINED text at that unit's own offsets, so it is
    [--extracted-only]  exactly the span the citation stands for — the slide's own text plus the
    [--json]            blocks spliced under it (a comment, a chart's plotted values, whatever
                        anybody wrote about a picture) and never a neighbouring slide. The join's
                        header line and its document-level blocks — the outline, the headers and
                        footers, written once at the top — stand above every unit and are in no
                        slice. --extracted-only asks for the measurements-only view here exactly as it does
                        for the sweep: the mechanical extraction and the sidecar's own blocks, with
                        no description anywhere. An anchor the
                        document does not have exits non-zero and names the ones it does have. This
                        form takes a version archive (<name>.v<N>) like any other path — naming one
                        outright is how an archive is read, the same opt-in the sweep's --path has.
                        --path and --category are refused here: this form already names one document.

  acronym "<abbr>"      Look up abbreviations in the glossary; each one the glossary does not know
    ["<abbr>" …]        falls back to its corpus occurrences. Takes as many terms as you have: one
    [--json]            call parses the glossary and loads the search index once, and an agent that
                        looked up twenty terms one call at a time carried twenty answers' worth of
                        prose for the rest of its run. Every term is answered under its own heading;
                        a single term prints exactly what it always did.
                        Finding nothing is not a failure — an unknown term exits 0, the way search
                        and context do; non-zero means the lookup could not run at all
                        (no glossary file, no term given).
                        --json emits { schemaVersion, glossaryFile, glossaryEntryCount, results },
                        one result per term in the order asked:
                          { term, outcome, glossaryMatches, nearMatches, corpusSearch, documents }
                        outcome is glossary | corpus | unknown | not-checked, where unknown means
                        the corpus WAS searched and holds none and not-checked means the fallback
                        never ran — so only unknown is a term to record as unresolved. corpusSearch
                        says which: not-attempted (the glossary answered) | searched | term-too-short
                        (nothing survives tokenization, as for "R&D") | no-index (no readable search
                        index — run vkb index and ask again); and documents holds the same Hit
                        objects search --json returns under that key.

  glossary scan         Abbreviation candidates in the extracted texts that the glossary does not
    [<relpath>]         list yet, with occurrence counts, the documents they appear in, a context
    [--pending]         snippet and — when the text spells it out — a hint. It never writes to the
    [--json]            glossary: read the full context, then record what you worked out with
                        glossary add. Scope: one named document, or --pending for exactly the
                        documents vkb new lists (what a batch run wants), or — with neither — the
                        whole corpus.

  glossary add          Record one term in the glossary. The only command that writes a file a
    "<term>"            person otherwise owns, and the reason parallel agents no longer have to
    "<meaning>"         funnel their findings through a serial merge pass: it takes a lock, so
    [--context "<t>"]   concurrent calls cannot lose each other's rows, and replaces the file
    [--new-sense]       atomically. It is additive and never edits or deletes a row. A term the
    [--uncertain]       glossary already records with this meaning is left alone (unchanged). A
    [--section "<h>"]   term it records with a DIFFERENT meaning is not written (undecided-sense,
    [--json]            exit 2) until you decide: if yours is the recorded meaning in other words,
                        write nothing and reuse that wording; if it is a genuinely different sense
                        — abbreviations often have several — add it again with --new-sense, and it
                        is appended to the main table beside the others (another-meaning-added).
                        Exit codes: 0 = written or already there, 1 = nothing written, 2 = nothing
                        written, a sense decision owed. --uncertain files a term whose meaning the
                        corpus never settles into the uncertain section instead of forcing a guess.
                        It still never invents a meaning: what moved into the tool is the writing,
                        not the judgement.

  doc "<relpath>"       Manifest metadata, history and rating for one document, and the PATH of its
    [--card]            summary card — never what the card says: a card ranks documents in
    [--json]            \`search\` and is not read, because its prose can mislead. --card prints the
                        card for a person, rendered — an agent never passes it; --card --json
                        prints it exactly as stored. --json alone is the metadata without the
                        card's content.

  extract "<relpath>"   Re-run the extraction machinery — extraction, the meta.json sidecar,
    | --all             per-document language detection, layout-risk flags and pre-rendering —
    [--no-render]       outside sync's "the source changed" trigger, for one document or the whole
                        corpus. Version-neutral by construction: the source bytes are unchanged, so
                        no manifest version moves, no changelog entry is written and no card is
                        touched or reported stale. The index is rebuilt afterwards. Run --all once
                        after upgrading vkb — \`vkb status\` says how many extractions predate the
                        current extractor — rather than letting a corpus straddle two of them,
                        which buries the next \`vkb diff\`'s real change under reorder noise.
                        An image is not extractable and never becomes so: see \`extract fill\`.

  extract fill          Store a reading of an image (.png/.jpg/.jpeg) as its extraction. A picture
    "<relpath>"         has no text layer, so the only way its content reaches the corpus is for
                        somebody to look at it and write the content down; vkb validates that,
                        stamps what is derived and never afterwards pretends it measured anything.
                        The fields you wrote arrive as a JSON object on stdin, like \`card fill\`:
                          { "text": "…the image as readable text…",
                            "shape": "nodes-and-edges" | "chart" | "prose" | "table",
                            "legibility": "full" | "partial" | "none",
                            "method": "how you read it, e.g. docpix tile --grid 3x3" }
                        vkb stamps the image's sha256, the provenance marker, one unit with no
                        anchor, and extractorVersion null — an image is UNPAGINATED, like a .docx
                        or an .msg, so a citation names the image and the lookup is this text.
                        Sent values for the stamped fields are ignored and reported.
                        Permission is per image and comes from \`vkb open\`'s Labels tab: only an exact \`data\`
                        entry on the image's own path allows a read. A \`data\` label inherited from
                        a folder does NOT — it says the documents there are evidence, not that this
                        picture is worth a model read. \`vkb new\` lists the undecided ones in their
                        own group; a person settles each one in the browser. Never edit
                        .vkb/labels.json to grant it.
                        The reading is keyed on the image's sha256, so a changed picture reports as
                        stale rather than being served silently, and \`vkb context\`, \`vkb search\`
                        and \`vkb doc\` all label the text as a reading rather than a measurement.

  render "<relpath>"    Render a document's pages to PNG beside its extraction, for checking
    [--page N]          layout-dependent claims against the page instead of the text layer.
                        A manual fallback: \`vkb sync\` pre-renders every renderable document, and
                        the sidecar records where the pages are.
                        Converts through LibreOffice, falling back to the office application
                        installed here (PowerPoint, Keynote, Word), then rasterizes with
                        pdftoppm; cached per page. Pin one with: config set render_converter
                        — powerpoint for the native typography; keynote loses charts and
                        highlighting. Resolution: config set render_dpi <50–300>, 150 by
                        default; change it only after measuring page reads. A changed value
                        applies when a document is next rendered (\`extract --all\` for the
                        whole corpus), from the cached PDFs.

  diff "<relpath>"      Slide/page-aware diff between the newest archived extraction in the
    [--json]            document's own extraction folder and the current one — raw material for
                        revising a card.

  lint [<subfolder>]    Check every summary card's slide/page/sheet references against the
    [--json]            anchors its sources actually have, so no card cites a slide the document
                        does not contain; the subfolder narrows the scan. An unfilled scaffold and
                        a card adopted by \`card move\`
                        are errors wherever they are; a card trailing its source's version is an
                        error inside the batch \`new --done\` is about to checkpoint and a warning
                        outside it; an unknown worksheet name only warns.
                        Exits non-zero on errors; \`new --done\` runs it over the whole corpus.

  status                Key figures: corpus, working copy, documents, index, checkpoint, and
                        "Cards awaiting prose" — documents without a card, unfilled scaffolds and
                        cards behind their source, derived from the cards rather than from a sync.

  config                Show config, or: config set-source <path> · config set <key> <value>.
                        set-source writes to ~/.vkb/<project-id>/config.json, never here.

  completion <shell>    Print the completion script for zsh or bash. \`completion install\` writes it
    install [<shell>]   to ~/.vkb/completions/ and makes your rc file source it (the shell is taken
                        from $SHELL when not named). setup.sh offers to run it; \`vkb update\`
                        refreshes an installed script but never installs one.
                        The script is static — it completes commands, subcommands, options and the
                        option values that come from a closed set, never runs vkb, and so says
                        nothing about document paths or categories, which are corpus state.

  index                 Rebuild the derived artifacts without syncing: the search index and the
                        generated INDEX.md (sync does both too).

  open [--port N]       The one local UI, served on 127.0.0.1 and opened in the browser: the corpus
       [--no-browser]   and its cards, search, the worklist and its checkpoint, the lint and the
                        notices \`status\` prints, coverage over a pasted draft, the glossary, the
                        sources and org charts, and the configuration — plus the operations a
                        person runs: sync, rebuild the index, re-extract, render, install the
                        embedding model, one at a time. Opening a document hands the working-copy
                        file to its own application; a source path is never shown.
                        Its Labels tab is where the documents and folders of
                        "${settings.documentsDirectory}" are labelled DATA or IGNORED and rated for
                        reliability. Only DATA documents are extracted, carded and searchable; a
                        folder label applies to everything beneath it and a deeper label overrides
                        it; the mode decides what happens to everything unlabelled — blacklist (the
                        default) treats it as DATA, whitelist as IGNORED. Nothing is written until
                        you press Commit, so marking a folder ignored and then keeping four files
                        inside it never destroys those files' work, and un-ignoring a document
                        brings it back as a brand-new document on the next sync.
                        --no-browser serves without opening a browser, for a person who opens the
                        address themselves (over SSH, say); the address carries the session's
                        credential and is printed only when stdout is a terminal.
                        It holds the embedding model open for as long as it runs — or, when
                        \`vkb embed serve\` or another \`vkb open\` already holds this corpus's
                        model on this machine, reuses that one rather than loading a second copy —
                        so every \`vkb search\` or \`vkb coverage\` reuses one load. It is a
                        person's command: an agent starts \`vkb embed serve\` instead. With
                        embedding_model: none, or without llama-server or the model file, it still
                        serves the page and lexical search and says in one line why dense retrieval
                        is off. Reading the page writes nothing; only what you start on it does.
                        Ctrl-C or SIGTERM stops the server and the model together.

  embed install         Download the embedding model dense retrieval uses, into ~/.vkb/models/.
    [<model>]           THE ONLY COMMAND IN VKB THAT REACHES THE NETWORK: everything else runs the
                        model strictly offline, so a model that is not on disk is reported rather
                        than fetched during a search. The URL is pinned to a revision hash and the
                        download is refused unless its sha256 is the one this build records — a
                        mismatch installs nothing. With no argument it takes the corpus's configured
                        model, and this build's default when there is none. A model already on disk
                        is re-checked against the pin rather than downloaded again. The models are
                        machine state, not corpus state: several working directories share one,
                        nothing is written inside this one, and NO WORKING DIRECTORY IS NEEDED —
                        setup.sh offers this download before any corpus exists.

  embed status          What this machine can do about embeddings: where llama-server is (or how to
                        install it), which models are downloaded and how large they are, which one
                        this corpus is configured for, and which process — \`vkb embed serve\` or
                        \`vkb open\`, by pid — holds each one open or is starting it. Reads and
                        probes only — it writes nothing, and a server record that has gone stale
                        is reported and left alone rather than deleted. It runs outside a working
                        directory too, and then simply omits the configured-model line.

  embed serve           Hold this corpus's embedding model open until stopped, so every
                        \`vkb search\` and \`vkb coverage\` reuses one load instead of paying
                        one to three seconds per query. It serves no web server, no page and no
                        token — it is the one an agent starts: once, in the background, at the top
                        of a session that will search — fusion is the default — never inside a fan-out, and
                        stopped at the end. One server per model per machine, shared across
                        corpora: when this model is already served or being started — by another
                        \`vkb embed serve\` or a \`vkb open\`, for this corpus or another — it says
                        so and exits 0, and it never overwrites or removes a record another process
                        wrote. With embedding_model: none it says there is nothing to serve and
                        exits 0; without llama-server or the model file, with a model that will
                        not load, or when the process holding the model's slot has a model server
                        that does not answer, it names the fix and exits 1. Ctrl-C or SIGTERM
                        stops it: the record is released and the model unloaded. If the model
                        server dies on its own, it releases the slot, names how it died and exits 1.

  copilot brief         Build a prompt pack for one synthesis task, for an external assistant that
    "<task>"            can read the source documents but cannot browse folders (the case this is
    [--search "<terms>"] written for: Microsoft 365 Copilot on the SharePoint site the source syncs
    [--category X]      from). vkb picks the documents — by BM25 search, by a whole category, or by
    [--docs "a;b"]      name — and writes self-contained prompts under <output_dir>/copilot/<slug>/:
    [--top N]           the working rules, the documents with their deterministic facts and real
    [--per-prompt N]    anchor ranges ("24 slides", so an invented slide number is checkable), one
    [--name <slug>]     prompt per batch of --per-prompt documents (default 7, under Copilot's cap
    [--no-sources]      of 10 file references), a consolidation prompt when there is more than one,
    [--json]            and an adversarial verification prompt. The documents themselves are copied
                        into the pack's Sources/ folder — numbered as the prompts number them, so
                        the pack is one folder to drag from; --no-sources leaves them out. Only
                        deterministic facts and each document's status leave the working directory,
                        never card prose: an external assistant is an agent too, and cards reach
                        agents only through search. --search is repeatable: each one is a phrasing
                        of the task, and the rankings are fused by rank rather than concatenated.
                        Save the finished document as .docx into the source folder: the next
                        \`vkb sync\` takes it in as an ordinary corpus document, like any other.

  copilot map           Write <output_dir>/copilot/ a map of the whole corpus (Markdown to attach,
    [--category X]      plus the same catalog as sources.json): every active document with its
    [--json]            path, type, date, version, tags and anchor count, grouped by category —
                        deterministic facts only, never card prose. For open-ended chats, where the
                        question is not settled enough for a brief — an assistant can search the
                        site but cannot enumerate what is in it.
`;
}
