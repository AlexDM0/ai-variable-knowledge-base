# Confluence support for vkb

**Status: design accepted, not yet built.**

> **A design somebody is meant to act on, so its paths are kept current.** This is not a decision
> log. It names the modules a builder would open, and a stale one sends that builder to a file that
> does not exist — which is why `lib/DocumentedPaths.spec.ts` **scans** `docs/design/` rather
> than exempting it. Citations name **constructs, never line numbers** (§4 says why), and the three
> paths a phase would *create* rather than open are held by name in that guard's
> `PROPOSED_PATHS_NOT_YET_BUILT` list.

> **Part of this design predates the removal of the knowledge graph (2026-09-08), and that part does
> not survive it.** The graph, its lint and its audit are gone from vkb; anchor checking against a
> card now lives entirely in `lib/knowledge/lint/Lint.ts`. Where a citation here had a surviving
> home it has been repointed, and where a check simply went it is marked in place rather than
> quietly deleted (§7). **The identity work of §5 is the part to rethink before building.** Its
> argument was written in a tool where a retitled page also dangled graph edges; that consequence is
> gone, and the case for the id-to-path side-car has to be re-made on cards, the changelog and BM25
> alone. It probably still holds — the failure is a rename the hash cannot see, which none of those
> three survives either — but it has not been re-argued, and "design accepted" at the top of this
> file does not cover the version of the argument that is left.

**Prerequisite — now built.** `~/.vkb/<project-id>/config.json` holds a uniform tagged `sources[]`
array (`{kind: "folder", …}` / later `{kind: "confluence", …}`), where each entry carries a *mount*:
the subdirectory under `docs_dir` that entry populates, which becomes the first segment of every
document identity below it.

Three things about that foundation matter to this design and are easy to get wrong:

- **Two functions switch on `kind`, not one.** `sourceIsReachable` decides whether a source is
  skipped this run and `mirrorSource` populates its mount, both in `lib/corpus/SourceMirror.ts`, and they run in that
  order. A new kind that implements only the second is declared unreachable and never fetched. Both
  have `assertNever` defaults, so neither compiles away silently.
- **A mount cannot be changed without renaming every document under it**, which is why a corpus
  migrated from the old single `source_root` stays mounted at the copy root, and why nothing may
  re-root a corpus whose documents already carry mount prefixes.
- **Empty-mount deletion is already guarded.** `runSync` refuses when a populated mount comes out
  empty, and `vkb sync --accept-deletions` is the override, forwarded to `py/sync.py`. Section 4
  relies on this rather than adding a guard of its own.

Settled decisions, not to be re-litigated:

1. **Confluence Cloud only** (`*.atlassian.net`). REST v2 (`/wiki/api/v2`) for pages, descendants
   and attachments; v1 only where v2 has no equivalent. Authentication is Atlassian account email +
   API token over HTTP Basic.
2. A source entry targets **either a space key or a root page id**, and pulls all descendants
   recursively.
3. First cut = **pages + attachments + heading anchors** (a new `section` anchor kind).

## 1. Why

The folder mirror reaches whatever a SharePoint/Drive sync client puts on disk. Confluence content
never lands on anyone's disk: the project wiki — decisions, meeting notes, runbooks, the prose that
explains the decks — is invisible to `vkb search` and uncited by cards.
Teams that keep half their knowledge in Confluence get half a knowledge base.

The approach in one paragraph: a new fetch adapter (`lib/corpus/Confluence.ts`) materializes Confluence
pages as real files — one `.html` file per page in Confluence storage format, attachments beside it
— under the source entry's mount inside `01 - Sources/`, staged and committed atomically. From that
point on the entire existing pipeline runs unchanged: `py/sync.py` fingerprints the files, a new
`.html` extractor in `py/extract.py` produces text with `=== Section: … ===` markers,
`chunkExtraction()` chunks it, cards cite `section <heading>` anchors, and `vkb lint` checks them
like any other anchor.

## 2. The load-bearing decision: materialize to files

The alternative — teaching vkb a remote document model, where a "document" may be a file *or* an API
resource — touches everything. The corpus-relative path resolving to a local file is assumed,
concretely, in:

- `lib/content/extraction/Anchors.ts` — `anchorUniverseOf()` opens the document's `text.txt` inside its
  extraction folder directly, at the path `extractionAbsolutePathFor()` in
  `lib/content/extraction/ExtractionFiles.ts` derives from the corpus-relative path; the anchor
  universe behind every citation check comes from a file read.
- `lib/knowledge/lint/Lint.ts` — a card's `sources` are corpus-relative paths that must name a file twice over:
  `resolveUniverse()`, a `createAnchorUniverseCache()` over that same read, needs the document's
  `text.txt` (else `missing-extraction`), and
  `lintCardVersion()` looks the same path up in `versionOfDocument`/`deletedDocuments` (else
  `source-deleted`), whose entries exist only because `py/sync.py` fingerprinted a file under
  `DOCS`. A source that is not a file under `DOCS` is in neither, and loses card-to-document
  linking.
- `py/sync.py` — the whole classifier is SHA-256 over files on disk — size and mtime are recorded, never compared — (`sha256`, and
  the record comparison in `main`). Identity, versioning, rename detection and extraction archiving
  all key on files.
- `py/extract.py` — `extract_one()` dispatches on `source.suffix.lower()` into `EXTRACTORS` and
  reads `DOCS_ROOT / relative_path`.
- `lib/knowledge/card/Card.ts` — `DOCUMENT_TYPE_BY_EXTENSION` derives a card's Type from the path's extension,
  and the card's location is derived from the document path.
- `lib/content/Render.ts` — `renderDocument()` stats the file under `DOCS` and `ensurePdf()` converts *the
  file* via office applications.

A fetch-to-`.html` adapter leaves every one of these working with no modification — extraction and
type mapping merely gain an `.html` entry — because the page *is* a file, at a corpus-relative path,
with a size, an mtime and a hash.

The honest counter-argument: materialization is lossy and lagging. A file cannot express
Confluence's live version history, permissions, comments or labels, and the working copy is only as
fresh as the last `vkb sync`. It loses because the folder mirror already accepts exactly this trade
for SharePoint (a sync client's copy is equally lagging and permission-blind), because vkb's design
is a *disconnected, disposable* working copy rather than a live view, and because the remote-model
alternative would fork every code path listed above for a feature whose first cut is pages and
attachments.

## 3. The fetch adapter (`lib/corpus/Confluence.ts`)

**Traversal.** For a space-key target: `GET /wiki/api/v2/spaces?keys=<key>` to resolve the space id,
then `GET /wiki/api/v2/spaces/{id}/pages` with cursor pagination (`limit=100`, follow `_links.next`
until absent). For a root-page target: `GET /wiki/api/v2/pages/{id}/descendants`, also cursor
paginated. Do **not** pass `depth=all` — on the v2 descendants endpoint `depth` is an integer, and
`all` is a REST v1 idiom (`GET /rest/api/space/{key}/content` takes `depth=all|root`) that would
either 400 or be ignored; omitting the parameter returns the whole subtree. Every page fetch
requests `body-format=storage`.

**Per-page fields captured** into the fetch plan, and later the identity side-car (section 5):
`id`, `title`, `version.number`, `version.createdAt`, `_links.webui`, `parentId`/ancestors,
`spaceId`/space key, and restrictions (v1 `GET /wiki/rest/api/content/{id}/restriction` — v2 has no
equivalent yet; used only for the confidentiality note in section 10, never for enforcement).

**Rate limiting and retry.** One request at a time per host, honouring `Retry-After` on HTTP 429;
exponential backoff (1 s, 2 s, 4 s, at most 5 attempts) on 429/5xx/network errors; hard failure on
401/403/404 with a message naming the entry and never the token. A completed traversal is required
before commit (section 4).

**Tree to path mapping** under the entry's mount:

```
<docs_dir>/<mount>/<ancestor title>/…/<page title>/<page title>.html
<docs_dir>/<mount>/<ancestor title>/…/<page title>/_attachments/<filename>
```

Each page is a *directory* named after it, holding the page file plus its attachments — so a page
and its children nest naturally and an attachment lands beside the page that owns it.

**Title sanitization**, in order: normalize to **NFC**, collapse whitespace, strip characters
illegal on any supported platform (`/ \ : * ? " < > |` and control characters), trim trailing dots
and spaces (Windows). NFC first because `lib/knowledge/card/Card.ts` already normalizes path
keys to NFC and `migrateCardForRename` explicitly repairs NFC/NFD drift — emitting NFC at the source
avoids that machinery entirely.

Then three reserved-name rules, each of which produces a path the layout above cannot otherwise
represent:

- **A title that sanitizes to the empty string** (`???`, `///`) becomes `page <pageId>`. Without
  this the page's directory segment is empty, so the page merges into its parent's directory or the
  write fails outright.
- **A page titled `_attachments`** takes the collision suffix below, because that name is the
  layout's own attachment folder for its parent — a page landing there would sit among attachments
  and could be overwritten by one.
- **Windows reserved device names** (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, with
  or without an extension) take the collision suffix too. `setup.ps1` ships, so Windows is
  supported, and such a name cannot be created as a directory there at all.

**Collisions.** Sibling pages whose sanitized titles collide get a ` (id <pageId>)` suffix on the
later sibling, deterministically, because siblings are sorted by page id before assignment.

**Length.** Each path *segment* is capped at 80 characters: a longer one is truncated and given the
` (id <pageId>)` suffix, which keeps it stable across runs and unique among its siblings. A
whole-path cap alone cannot work here — the layout writes the title twice
(`…/<title>/<title>.html`), so a single long-titled page blows a 200-character budget with no
ancestor left to flatten, and on Windows (MAX_PATH 260 unless long paths are enabled) the file
simply cannot be created, which under section 4 refuses that mount's commit on every run. After
per-segment truncation, if the full path still exceeds 200 characters, ancestor directories beyond
the first two levels are **dropped** (not concatenated) from the path; the true tree position is
preserved in the identity side-car, and the manifest never cares. Both rules are functions of the
page's own id and title, so the same page maps to the same path whatever its siblings do.

## 4. Transactional fetch — the highest-risk area

`mirrorDirectory` in `lib/corpus/Mirror.ts` deletes every copy entry the source lacks, and `py/sync.py`
marks every manifest path missing from disk as DELETED (the `# 3. Whatever is left in missing_paths`
loop in `main`). A Confluence fetch that dies halfway — network drop, expired token, rate-limit
exhaustion — and then feeds a half-populated mount into sync would mark half the wiki deleted: cards
swept away with their extractions and renderings, and the changelog polluted with hundreds of false
events.

> **Citations in this document name constructs, not line numbers**, for `py/sync.py` and the
> command surface especially. Both moved by tens of lines during the `sources[]` work alone, and
> a stale number sends a reader to the wrong branch of a file whose branches all look alike.
>
> The reorganisation that split `vkb.ts` into `cli/` and `lib/` is why this note earned its
> keep: every line number in it would now name a file of eight lines, and an existence check
> cannot see that, because `vkb.ts` still exists.

**Design: stage, verify, swap.**

1. Fetch the full page inventory first (ids and versions only — cheap). This is the *commit
   manifest*: the fetch now knows exactly what a complete result looks like.
2. Download every page body and attachment into a staging directory **outside** `docs_dir`
   (`.vkb/staging/<entry-mount>/` in the working directory root, which mirror and sync never scan —
   `.vkb` is in `EXCLUDED_NAMES` in `lib/corpus/Mirror.ts`, and `scan_disk` in `py/sync.py` skips paths
   with a dot-prefixed parent directory).
3. Only when every item in the inventory is present in staging, swap it in: rename the live mount to
   `.vkb/staging/<mount>.previous`, rename staging into place, delete the previous. On any failure
   *before* this step the staging directory is discarded, the existing mount is untouched, and
   `vkb sync` reports the entry as skipped with its previous state kept, then continues with the
   other sources.

**The swap is not atomic, so it needs a recovery step.** Those are three filesystem operations with
a window in which the mount does not exist at all; a kill, a power loss, or (on Windows) a sharing
violation from a process holding a handle under the mount can stop between them. So **every fetch
begins by reclaiming a leftover `.vkb/staging/<mount>.previous`**: restore it if the mount is
absent, delete it if the mount is present, before anything else runs. A failure on the second
rename must roll the first one back rather than leave the mount missing. Without this the mount can
be left empty with its only copy in a staging directory nothing ever looks at again — and while the
default sync path survives that (the fetch fails, the entry is skipped, and its documents are set
aside), it is precisely the state that makes the *next* command destructive.

**No additional deletion guard is needed** — this document originally proposed one, and the
`sources[]` work has since shipped it in a better place. `runSync` in `cli/sync/SyncCommand.ts` already refuses when
a mount that *was* populated comes out empty while the manifest still lists documents under it, and
`vkb sync --accept-deletions` is the deliberate override (forwarded to `py/sync.py`, which has a
matching guard for the case where the emptied mount is the whole working copy). A Confluence mount
is a mount like any other, so it inherits both.

Do not re-propose the per-top-level-folder variant that stood here. It would duplicate the shipped
guard, extend the refusal to ordinary *category* folders inside a root mount — which are not mounts
and whose deletion is routine — and its stated motivation, a detached drive under a multi-source
config, is already handled by `sourceIsReachable` plus `--skip-prefix`. Any guard added inside
`py/sync.py` must honour `--accept-deletions`, or it becomes an unbypassable refusal.

## 5. Identity and change detection

Confluence gives a stable `pageId` and a monotonic `version.number` — strictly better signals than
path + mtime + hash. But the manifest is path-keyed and hash-based and must stay so, because every
consumer (cards, changelog, BM25) keys on the corpus-relative path.

**The concrete failure this must solve:** a retitled or moved page changes its path (title becomes
directory and filename) *and* its bytes (the new title is in the stored body, and the version stamp
changes). `py/sync.py`'s rename detection — the `# 2. New paths` branch in `main`, which matches a
hash against exactly one disappeared path — will therefore never fire. The page is recorded as
DELETED + NEW: its version history restarts at 1, and the deleted-document sweep takes the card, the
extraction, the version archives and the rendered pages of a page that never left. On a wiki,
retitling is routine — this is the common case, not the edge case.

**Mechanism: a side-car id-to-path map, consulted by sync.py before the hash fallback.** The adapter
writes `<kb_dir>/confluence-pages.json`, merged across entries:

```json
{ "<pageId>": { "path": "<corpus-relative path>", "version": 7,
                "spaceKey": "ENG", "webUrl": "…", "headings": ["…"] } }
```

It lives under `kb_dir`, not `docs_dir` — it is derived system state, like the manifest.

The alternative — a `vkb:page-id` header comment inside each written file — was rejected: it puts
adapter metadata into document bytes, so every page's hash would change whenever the header format
changed, and the extractor would have to strip it. A side-car keeps document bytes exactly what
Confluence served.

Flow, per sync: from the previous side-car versus the new inventory, the adapter knows that page 123
moved from path A to path B. It passes an explicit rename list to the sync step, and `py/sync.py`
gains an optional `--renames <json-file>` argument.

**Where the rename is applied is load-bearing, so pin it.** Apply it as a **pre-pass over `records`,
before the step-1 loop runs** — re-key the record from A to B, set `path`, and move the folder with
`stage_extraction_folder()` followed by `commit_staged_extraction()` (unchanged, and they touch no
`sha256`/`size`/`version` field — but they do move files on disk, so they must sit behind the same
`if not dry_run` guard the existing caller uses, and the staging of *every* rename in the run must
precede the first commit, which is what keeps a swap from destroying one of its two folders), and leave `sha256`,
`size` and `mtime` alone. Step 1 then walks
the record at its new path like any other and does the normal stat-then-hash comparison, which finds
changed bytes, bumps the version, archives the old extraction as `<name>.v<N>.txt` and emits the
CHANGED event.

The tempting alternative — a pass *between* steps 1 and 2, gated on `missing_paths` — cannot deliver
that, and the failure is quiet. Step 2 skips any disk path already present in `records`, so the
re-keyed record keeps A's `sha256` and `size`: no CHANGED event, no archived extraction, and
`migrateCardForRename()` moves the card without anything marking it stale, so a card describing the
old text certifies the new page as current. Worse, if the pass also writes B's mtime, the size+mtime
fast path declares the file unchanged on every later run and the stale hash never heals.

**Side-car commit ordering.** The side-car is the *only* record of a rename — section 5 exists
because the hash cannot recover one — so it must not be rewritten before the manifest it feeds is
written. Keep the committed `confluence-pages.json` in place and stage the new inventory beside it,
together with a pending-renames journal; promote the staged copy only once `py/sync.py` has exited 0
and the manifest is on disk. Otherwise an interrupted run (Ctrl-C, a manifest write failure, or the
non-zero exit `runSync` already handles) loses the rename permanently: the next fetch compares the
new inventory against a side-car that already matches it, produces an empty rename list, and
sync.py falls through to DELETED + NEW. Pending renames must survive to the next run, including one
whose old path sat under a `--skip-prefix` mount this time round.

Files that change: `lib/corpus/Confluence.ts` (produces the list and owns the side-car's two-phase commit),
`cli/sync/SyncCommand.ts` `runSync()` (plumbs the argument and the promotion), `py/sync.py` (consumes it). No
manifest schema change.

## 6. The `.html` extractor

Additions to `py/extract.py`: `.html` in `SUPPORTED`; `".html": extract_html` in `EXTRACTORS`;
`".html": properties_html` in `PROPERTY_READERS`, reading title,
author and dates from the side-car via a small JSON lookup (kb-root is already a parameter) with a
graceful empty-dict fallback for non-Confluence HTML.

> _[Note of 2026-09-16: `PROPERTY_READERS` and the whole `--properties` mode of `py/extract.py` were
> removed that day, with the card title's last reader — a card's title is the filename stem now.
> Nothing in vkb reads a document's core properties. The `.html` extractor below is unaffected; the
> property half of this section, and the open question about a Type and date prefill at the end, have
> no code left to attach to.]_

**New dependency:** `beautifulsoup4` + `lxml`. Confluence storage format is XHTML with `ac:` and
`ri:` namespaces; lxml handles it, `html.parser` mangles it. Added to the package list in `setup.sh`
and `setup.ps1`, and to the import checks beside `pptx`, `docx`, `extract_msg`, `openpyxl`.

Degradation rules for storage-format XHTML:

- **Headings** `<h1>`-`<h6>` become `=== Section: <text> ===` markers (the anchor contract,
  section 7). Body **before** the first heading gets a marker too — `=== Section: (intro) ===` —
  rather than being left unmarked. This is not the deck case it resembles: `chunkExtraction`'s
  marker branches all loop from the first marker, so `parts[0]` is never emitted as a chunk, and a
  deck gets away with it only because `extract_pptx` always writes `=== Slide 1 ===` first, making
  the preamble empty by construction. A wiki page's lede is not empty — it is usually the summary
  paragraph and the status table — and leaving it unmarked would drop it from the search index and
  from `vkb diff` while it sat visible in `_extracted/`.
- **`ac:structured-macro`**: `code` emits its `ac:plain-text-body` verbatim behind a `[Code]`
  marker; `panel`/`info`/`note`/`warning` emit an `[Info]`-style prefix plus body text; `expand`
  emits its body inline, since a collapsed state is presentation, not content.
- **`ac:task-list`** emits one line per task: `[ ] text` / `[x] text`.
- **`ac:link` / `ri:page`** emit the link text plus the target page title in parentheses;
  **`ri:attachment`** emits `[Attachment: <filename>]`; **`ac:image`** emits
  `[Image: <filename or alt>]`.
- **Child-page and include macros** (`children`, `include`, `excerpt-include`) emit a one-line note
  naming the macro. The included content is *not* inlined — it is its own page, and inlining would
  double-index it.
- **Tables** emit `=== Table N ===` then one ` | `-joined line per row, byte-identical to
  `extract_docx`'s convention in `py/extract.py`, so card prose about tables reads the same
  everywhere.

Deliberately dropped: layout macros and column markup, status lozenges beyond their text, comments
and inline comments, page-properties reports, and third-party macro bodies with no text content. The
rule: drop silently only what has no text; anything with text degrades to text.

## 7. The `section` anchor kind, end to end

**Marker:** `=== Section: <heading text> ===`, written by `extract_html`. Heading text is trimmed and
whitespace-collapsed; nesting level is deliberately not encoded, because a citation names a heading,
not a depth.

**Repeated headings must be disambiguated in the marker.** A runbook with four `Notes` headings is
routine, and the sheet machinery this branch is modelled on gives no guidance: Excel forbids
duplicate sheet names, so the `[...new Set(sheetNames)]` dedupe in `anchorUniverseOfExtraction` is a
no-op today and would silently collapse four sections into one. The second and later occurrences of
a heading therefore get an ordinal: `=== Section: Notes (2) ===`. `namesAKnownSection` accepts the
qualified form only — a bare `section Notes` on a page with four of them resolves to nothing and is
reported as `anchor-unknown-section`, which is honest, because the card did not say which one.

**`chunkExtraction()` (`lib/content/extraction/Text.ts`):** the section split is inserted **after** the slide and
sheet splits and **before** the `\f` page split. An `.html` extraction can never contain slide or
sheet markers, so that ordering is theoretical, but placing it before `\f` keeps a stray form feed
inside pasted content from shattering a page into fake pages. Each section's body is grouped through
`groupParagraphs()` with the anchor `section <name>`, mirroring the sheet branch — sections, like
sheets, can be long.

**`AnchorUniverse` (`lib/content/extraction/Anchors.ts`)** gains `sectionNames: string[]` beside `sheetNames`,
populated from a `SECTION_MARKER` regex in `anchorUniverseOfExtraction()` at the same precedence
position. The ripple:

- **There is no exact reader of a declared anchor to extend any more.** `declaredAnchorResolves()`
  and its `DECLARED_ANCHOR` grammar were deleted on 2026-09-12 ([`docs/decisions.md`](../decisions.md)): nothing in
  vkb declares an anchor in a field since the card's `images` map went, so this design builds its
  section check on the prose matching `lib/knowledge/lint/Lint.ts` already does for sheets rather
  than on a function nothing calls. That check gets a `namesAKnownSection()` beside
  `namesAKnownSheet` in `lib/content/extraction/Anchors.ts` — case-insensitive, prefix-growing like
  the sheet one but without the `!`-reference and ordinal rules, since headings are not ordinal —
  and a miss is reported as `anchor-unknown-section` at warning level, mirroring the lint's own
  `anchor-unknown-sheet`: a heading may simply have been reworded since the card was written.
- `lib/knowledge/lint/Lint.ts` gains a section citation pattern beside its sheet handling, equally conservative
  (delimited or capitalized names only). `UNIT_OF_CITATION_WORD` is untouched: sections are named,
  not numbered.
- **Two checks this design leaned on went with the knowledge graph (2026-09-08), and neither has a
  card-level equivalent.** `universeOffersAnchors()` and `describeAnchorUniverse()` made
  `missing-anchor` fire for an anchorless *graph row* citing a page that does have headings; and
  `UNPAGINATED_EXTENSIONS` deliberately excluded `.html` from the audit's "unpaginated, so thin
  evidence is honest" list. There are no graph rows and no audit any more, so a card that cites
  nothing on a page full of headings is now unreported. That is a gap this feature would open rather
  than one it inherits — decide in phase 1 whether the check is worth rebuilding over cards in
  `lib/knowledge/lint/Lint.ts`, and do not assume the old machinery is waiting for it.

**Fallback:** a page with no headings has an empty universe, exactly like a `.docx`. Citations on it
become `anchor-unverifiable` warnings, never errors, per the rule that an honest citation is never
an error. This is the direct precedent of `extract_docx`'s docstring (in `py/extract.py`):
fabricating anchors a reader cannot look up is worse than offering none.

**The deep-link payoff — a new capability.** A Confluence heading is a real URL fragment, so
`_links.webui` plus the heading's anchor id yields a clickable deep link no existing source type can
offer. **Capture the anchor id Confluence itself generates, per heading, in the side-car** — do not
reconstruct it from the heading text. Confluence suffixes the generated id to disambiguate repeated
headings, so a reconstructed fragment lands on the first `Notes` regardless of which one the card
meant. First-cut surfacing: `vkb doc "<relpath>"` prints the page's web URL, and `vkb search --json`
includes a `webUrl` field on hits whose document has one. Card Source lines stay corpus-relative
paths — a card's `sources` entries are corpus-relative document paths (`lib/knowledge/card/CardSchema.ts`), and a
URL among them would resolve against neither `DOCS` nor `EXTRACTED` — and `vkb open`'s page can
link later.

**This deliberately relaxes half of the privacy rule, and that has to be said out loud.** Section 9
invokes the rule from `lib/corpus/Source.ts` that an assistant in the working directory "should not be able
to discover — let alone reach — the original sources of truth", and `vkb source list` upholds it by
refusing to print source paths. A `webUrl` in `<kb_dir>/confluence-pages.json` that `vkb doc` prints
tells that assistant the tenant and space it was otherwise not told. The scope is therefore: the
rule covers **credentials absolutely** and **locations only by default**. A deep link is a
deliberate, opt-in exception, because a citation you can click is most of the value of indexing a
wiki at all. If a corpus wants the stricter reading, `webUrl` stays out of `kb_dir` and is resolved
from the private config at print time behind a config key. Decide this before phase 4 ships, not
after — it is much easier to withhold the field than to withdraw it.

## 8. Attachments

An attachment lands in `_attachments/` inside its page's directory (section 3). Delete semantics come
free: an attachment removed in Confluence is absent from the next inventory, absent from staging, so
the commit swap removes it and `py/sync.py` marks it DELETED. The same attachment uploaded to several
pages is downloaded per page; cross-page dedup is deliberately not attempted, because each copy is a
distinct corpus path with distinct citations and dedup would re-introduce the identity problem the
mount layout avoids.

**An allowlist is required, not optional.** Every inline pasted image in Confluence is stored as a
page attachment, so a real space is mostly `image-2024-03-11-10-42-07-123.png` and
`Screenshot 2025-06-02 at 14.31.02.png`. Nothing downstream filters them by *type*: `scan_disk` in
`py/sync.py` admits every file whose name and parent directories are not dot-prefixed, and
`all_docs` in `py/extract.py` is looser still (its `is_skippable` inspects only the leaf name, so it
also walks files inside dot-directories). So without a filter a 300-page space contributes several
thousand manifest records and NEW changelog
events, each reported by `py/extract.py` as unsupported, each mapped to a document type by
`documentTypeOf`, and each counted by `INDEX.md` and `vkb new` as a document awaiting a card. The
card queue would present paste artefacts as work.

So: download only the extensions `py/extract.py` supports (`.pptx`, `.docx`, `.pdf`, `.xlsx`,
`.msg`), widened by a per-corpus config key. Section 6's `ac:image` rule already preserves the
reference as `[Image: <filename>]` in the extracted text, so the bytes add nothing a reader needs.

The payoff, for what remains: attachments are then `.docx`/`.pdf`/`.xlsx`/`.pptx`, so they flow into
the existing extractors, anchor universes, cards, rendering and Copilot briefs with **no new code**.
This is where the materialize-to-files decision pays a second time.

## 9. Credentials

vkb has never stored a secret; the API token is its first. It follows the same rule that hides the
source path (the module docstring of `lib/corpus/Source.ts`): **it must never reach the working directory** — not the config,
not the side-car, not an error message.

- **Storage:** on the `{kind: "confluence"}` entry in the private config, as `api_token_env` (the
  name of an environment variable) or `api_token` (a literal). That file is already mode `0600`
  inside a `0700` directory, which is the standard `~/.aws/credentials` posture. OS keychain
  integration is a later refinement, not a first-cut requirement.
- **Precedence:** the environment variable named by `api_token_env`, then the literal `api_token`,
  then an error naming the entry and both options.
- **Never printed:** `vkb status` and `vkb config show` display `api_token: ****` (at most the last
  4 characters). The token never appears in logs, in spawned-process argument lists (the Basic auth
  header is built in-process), or in exceptions.

**The CLI surface that creates such an entry has to be built too** — the shipped `vkb source add` is
folder-only: it resolves its argument as a filesystem path, exits on `!existsSync`, derives the
mount from `basename`, and hard-codes `kind: "folder"`. Without an addition, the only way to
configure a Confluence source is to hand-edit `~/.vkb/<project-id>/config.json`. Specify, in phase 2:

```
vkb source add --confluence <base-url> (--space <key> | --page <id>)
               --email <address> --token-env <VAR> [--mount <name>]
```

with the mount defaulting to the space key or the root page's sanitized title, and validation that
resolves the space or page once — authenticating, so a bad token or an unreadable space fails at
`add` time rather than at the first sync.

`sourceIsReachable` in `lib/corpus/SourceMirror.ts` needs a `confluence` branch at the same time. It runs *before*
`mirrorSource` and its `default` case throws, so a new kind that reaches only the mirror switch is
still never fetched. Define what "reachable" means for a network source: a cheap authenticated
probe, with a timeout, treating a slow or 5xx endpoint as reachable-but-failing (so the fetch runs
and its own retry logic applies) and only a resolution or auth failure as unreachable.

## 10. What must skip or adapt

- **`vkb render`** (`lib/content/Render.ts`): `ensurePdf` cannot drive Word or PowerPoint on an `.html` page.
  First cut refuses `.html` with a message saying the page is text-first, and names its web URL.
  Headless Chromium print-to-PDF is a later item in the converter chain's style.
- **`vkb copilot brief` / `map`** (`lib/publish/copilot/`, `templates/copilot-*.tmpl`): the pack machinery is
  hard-wired to the source being a SharePoint site Copilot can read. Confluence is outside M365
  Copilot's reach, so a brief must not silently claim coverage it does not have — documents under a
  Confluence mount are excluded from packs, and the pack README states the exclusion and the count.
  Including them silently would make Copilot invent readings of files it cannot open, its documented
  worst failure mode.
- **`confidential_markers`** (`confidentialMarkersIn` in `lib/knowledge/card/Card.ts`) is filename-token based and keeps working on page
  filenames, but Confluence has *real* restrictions. First cut: a restricted page (section 3's
  restriction fetch) is recorded as restricted in the side-car and `vkb card new` prefills
  Confidential as yes. vkb never enforces access — the fetching account's visibility is the corpus
  boundary, and the docs must say so.
- **`documentTypeOf`** (`lib/knowledge/card/Card.ts`): add `".html": "web page (html)"` — a generic label, since
  non-Confluence HTML can enter through folder sources.
- **`DOCUMENT_EXTENSION`** (`lib/knowledge/lint/Lint.ts`), the list deciding whether a mention in prose names a
  document: add `html`. That list is deliberately limited to document formats, because a card is
  prose and an extension common in prose starts matching sentences — `.html` is filename-shaped
  enough to be safe on that test, unlike `.md` or `.txt`.

## 11. Test strategy

The API cannot be hit in tests.

- **Canned JSON fixtures** for the client: recorded response shapes for space resolution, cursor
  pagination across two pages, descendants, attachments, a 429 carrying `Retry-After`, and a
  mid-traversal failure. `lib/corpus/Confluence.spec.ts` injects a fake fetch; the transactional test
  asserts the mount is byte-identical after a failed run.
- **An HTML fixture generator** — `py/make_confluence_fixture.py` beside `py/make_test_fixture.py`,
  same philosophy: the fixtures must exercise real `ac:`/`ri:` namespaced markup. Pages with
  headings, a headingless page, code/panel/task-list/link/table macros, and non-ASCII titles.
- **Existing suites gaining cases:** the anchors and text tests (section universe, chunk precedence,
  `namesAKnownSection`), the card lint suite beside `lib/knowledge/lint/Lint.sourceRules.spec.ts`
  (`anchor-unknown-section`, an unverifiable headingless page; section citations in prose), and a
  sync-level test for the `--renames` path proving a card followed a retitled page.

## 12. Phased delivery

Each phase leaves `bun test` green and the tool fully working for folder sources.

1. **`.html` extractor + `section` anchors** — `py/extract.py`, `lib/content/extraction/Text.ts`, `lib/content/extraction/Anchors.ts`,
   `lib/knowledge/lint/Lint.ts`, `lib/knowledge/card/Card.ts`, plus tests. No network code at
   all, and hand-dropped HTML files in a folder source already benefit. **This is the smallest
   useful version.**
2. **Fetch adapter, read-only** — `lib/corpus/Confluence.ts`, credentials, staging and commit, the side-car,
   and `vkb sync` integration on top of the `sources[]` prerequisite.
3. **Identity plumbing** — `--renames` in `py/sync.py`, the adapter's rename list, and tests for card
   migration.
4. **Polish** — deep links in `vkb doc` and `vkb search --json`, the Copilot-brief exclusion, the
   restriction-to-Confidential prefill, and the deep-link privacy decision from section 7.

Phases 1 and 2 are independently shippable. Phase 3 should not lag phase 2 by long, because until it
lands every retitle costs a card.

## 13. Open questions and risks

- **Restrictions are still v1-only.** If Atlassian changes the v1 endpoint before build time,
  restriction capture needs rework or deferral.
- **Body-format drift.** Storage format is stable, but ADF (`atlas_doc_format`) is Atlassian's
  strategic direction. If v2 ever drops `body-format=storage` the extractor needs an ADF-JSON path.
  Not expected soon; worth one line in the adapter's docstring.
- **Version-only re-publishes.** Confluence bumps `version.number` on edits that do not change
  storage bytes (labels, restrictions). The hash-based manifest correctly says unchanged while the
  side-car version drifts ahead. Harmless, but `vkb doc` should print the manifest version as
  authoritative.
- **The path-length rules** (section 3) are heuristics: the 80-character segment cap and the
  200-character whole-path budget may need tuning against a real corpus. Both are functions of the
  page's own id and title, so tuning them re-paths pages — treat a change as a migration, not a
  setting. The side-car preserves the true tree position either way.
- **The deep-link privacy decision** (section 7) is the one open question that should be settled
  *before* phase 4 ships rather than after: withholding `webUrl` is easy, withdrawing it once cards
  and dashboards link to it is not.
- **Whether `vkb card new`'s Type and date prefill should prefer side-car metadata over HTML `<meta>`**
  — proposed yes (section 6), but `properties_html` needs the kb-root lookup wired in, and this is
  the one place `py/extract.py` reads outside `docs_root`. If that coupling feels wrong during build,
  dropping properties for `.html` is acceptable: property failure is non-fatal by design.
