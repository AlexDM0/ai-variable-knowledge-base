# CLAUDE.md — lib/platform/

Where things are, what the operating system does differently, and how a file is replaced without a
reader seeing half of it. Eight modules that read no card, no manifest and no extraction, and none
should start — `ExtractionLayout.ts` is the newest and the one that comes closest, and it stays on
the right side of that line by reading directory *entries* and never a file's contents. It
*deletes* a directory as of the sweeps' shared `removeExtractionFolder`, which is a stronger thing
to do and not a different one: the folder is still addressed by path and nothing in it is opened.

**There is no exception. This folder imports no feature module at all, and that is the property to
keep.** It had one — every module here reached `../corpus/Source` — and the paragraph justifying it
survived three narrowings because it was never checked against the code. It claimed that `SOURCES`
is a `SourceEntry[]` and mount names are path segments, so a corpus's derived paths could not be
computed without knowing what the corpus draws from. **`SOURCES` occurred in `Paths.ts` exactly
once, in its own definition, and no path derivation in that file read it**; every `join()` there is
built from `WORK_ROOT` or `CORPUS_CONFIG`, and `mountDirectoryOf` — the only function anywhere that
turns a mount into a path — receives the mount as a plain string. The export was a convenience
re-export on the wrong side of the boundary, and it is `lib/corpus/ConfiguredSources.ts` now.
`CorpusConfig.ts`'s half went the same way and for a real reason rather than an assumed one: four of
its functions typed a `SourceEntry` or read the manifest, and they are `lib/corpus/SourcePlan.ts`.

Two lessons are worth more than the edge was. **A stated exception is prose, and prose does not fail
a build.** This one had already been narrowed twice — `deriveProjectId` left for `ProjectId.ts` when
it turned out to be no part of a corpus — and each narrowing re-copied the sentence instead of
re-reading the file. And **the list below was called exhaustive while missing an import**: the third
edge behind the pair was a `await import('../corpus/Manifest')` written inside
`refuseRootMountOverNamedMounts`, which no reader of the import block at the top of the file would
ever see. `lib/ImportDirection.spec.ts` sees dynamic imports with a literal specifier, and it is the
guard that now refuses the next edge out of this folder — not this paragraph.

## Files

- `ToolRoot.ts` — `TOOL_ROOT`, `LIB_ROOT`, `SYNC_PY`, `EXTRACT_PY`, `PICTURES_PY`,
  `SKILL_SOURCE`, `BATCH_WORKFLOW_SCRIPT_SOURCE`, `BATCH_AGENT_DEFINITION_SOURCE`,
  and the exported
  `findToolRootFrom` the spec walks with. The script paths are here for `LIB_ROOT`'s reason one
  step on: they are locations inside the checkout, and the modules that need one sit at different
  heights (`lib/pipeline/PythonScripts.ts` builds their ignore list, `cli/sync/SyncCommand.ts` runs
  both scripts, `cli/document/DocumentCommand.ts` runs the extractor for `vkb extract`). Anchored on
  `TOOL_ROOT`, each reaches them without an edge to the others — the argument `../constants/` makes
  for values that need no anchor at all. The lowest reader was `lib/knowledge/card/Card.ts`, which
  spawned the extractor for a document's core properties until 2026-09-16; it and
  `py/extract.py --properties` are both gone, and the rule is unchanged because it was about the
  layering rather than that caller. `PICTURES_PY` — the picture crops, spawned by
  `lib/pipeline/ExtractPass.ts` after the pre-render — has **one** caller and is here on the rule
  rather than on the count: the three scripts are one family, and a reader looking for the
  extractor's location should find the crop script's beside it rather than joining `'py'` onto
  `TOOL_ROOT` in a fourth place. `BATCH_WORKFLOW_SCRIPT_SOURCE` is here on that same
  argument, for two readers at two heights: `lib/tooling/BatchWorkflowScript.ts` copies the batch
  fan-out script into a working directory (the install `lib/tooling/Update.ts` and
  `cli/worklist/NewCommand.ts` run), and `cli/batch/BatchCommand.ts` reads it as the template a
  batch's scripts are generated from — and neither should join `'skill'` onto `TOOL_ROOT` itself.
  `SKILL_SOURCE` and `BATCH_AGENT_DEFINITION_SOURCE` are the same kind of location, read by
  `lib/tooling/SkillInstallation.ts`, which links both into a working directory's `.claude/`.
  **Only a location belongs here**: what is *said to*
  those scripts needs the label resolution and stays in `lib/pipeline/PythonScripts.ts`, and why a
  *copy* of the workflow script has to reach the working directory at all is
  `lib/tooling/BatchWorkflowScript.ts`'s subject rather than this folder's.
- `ToolRoot.spec.ts` — the depth-independence proof. See below; it is the reason this folder can
  exist at all.
- `Paths.ts` — `WORK_ROOT` and every path derived from it, `CORPUS_CONFIG`, `requireConfig`,
  `categoryOf`, `documentAbsolutePathFor`, `VENV_PY`, and `statesAUsableValue` (below).
  `BATCH_WORKFLOW_SCRIPT` sits beside `CONFIG_FILE` under `.vkb/` rather than under the knowledge
  base, because it is neither corpus content nor a derived reading of any — it is tool machinery,
  installed from `BATCH_WORKFLOW_SCRIPT_SOURCE` above. `LIBREOFFICE_PROFILE` is there on the same
  argument, and it is the one thing that did **not** follow the page images into a document's own
  extraction folder: a converter profile belongs to this machine's LibreOffice rather than to any
  one document. `EXTRACTED` is the extraction tree's root and the **last** path derived here that
  names it — what a document's folder inside it is called is `ExtractionLayout.ts`'s and nothing
  else's, which is why `RENDERED` is gone rather than moved. A derived
  path is spelled here **once** as soon as a second subsystem needs it: `GLOSSARY_FILE` moved here
  from a `join` inside `loadAcronyms` when `lib/knowledge/search/ExpansionTableFile.ts` came to hash
  the same file's bytes, because two spellings of that path let the hash describe one file while the
  parse reads another the moment a corpus sets `glossary_file`. `EXPANSION_FILE` sits beside
  `BM25_FILE` in the index directory for the same reason it is a separate file at
  all — a different rebuild trigger. `PICTURE_INDEX_FILE` is
  there on the weakest version of that argument: it is a **cache** rather
  than an artifact anything reads for content, so what it buys by sitting beside the others is that
  a reader looking for what `index/` holds finds all of it in one place. `DENSE_MANIFEST_FILE`,
  `DENSE_VECTORS_FILE` and `DENSE_SCALES_FILE` are beside them on that same argument, one artifact
  further: three names rather than one because the vectors are binary and the manifest is the only
  one a reader opens first, which is what lets a crash mid-write read as an absent store
  (`lib/knowledge/search/DenseIndexFile.ts`). `embedding_model` is a key of `CONFIG_VALUE_RULES` and
  is **never joined onto anything** — it names a model, and `lib/content/Embedding.ts` resolves it to
  a file in the private models directory rather than to a path inside the working directory.
  `picture_coverage_floor` is the one key whose container is `number` rather than `integer`: it is a
  share of a unit's area, so `Number.isInteger` would refuse every usable value but two. The rule
  asks for a **finite** number, because `NaN` compares false against both ends of a range and would
  pass a bounds check by failing it twice. It is also the one key with a **reader of its own here**,
  `configuredPictureCoverageFloor`: the container rule cannot settle `1.5`, so the value reaches
  every reader intact and each has to decide what a share outside `[0, 1]` means — which two of them
  did differently, the extraction pass clamping to a default of its own while `cli/worklist/` took
  it raw, so a hand-edited floor cut crops nobody was ever offered and let `vkb new --done` pass over
  the lot. Out of range reads as **unstated**, which is `withoutUnstatedKeys`' posture one step on:
  the same stderr line naming the key and what is used instead, said once per process.
  `Paths.spec.ts` pins that nothing else reads the value.
- `Paths.spec.ts` — what `CORPUS_CONFIG` promises a reader when the config file is hand-edited: a
  missing key, and every way a key can be stated as something no command can use. Runs the real
  binary; see the module-scope rule below.
- `ExtractionLayout.ts` — **one document, one folder**, and the only module that knows how that
  folder is named or what is in it: `EXTRACTION_ROOT`, the basenames (`text.txt`, `meta.json`,
  `full.txt`, `pictures/`, `pages/`), `PREVIOUS_EXTRACTION_PATTERN` +
  `previousExtractionBasenameFor`, `extractionFolderFor` / `containedExtractionFolderFor` /
  `existingExtractionFolderFor` / `knowledgeBaseRelativeExtractionFolderFor`,
  `removeExtractionFolder`, and `walkExtractionFolders`, the one walk of the tree. Three more
  arrived with the deletion hold's second review. `extractionFolderIdentityOf` answers which
  directory a document's folder path opens, as device and inode, because only the filesystem knows
  which names it folds (APFS case and composition, NTFS case, ext4 neither) — `lib/corpus/Manifest.ts`
  asks it for every walker of the tree and `lib/knowledge/card/Card.ts` for `vkb sync`'s sweeps.
  `archiveExtractionText` is `py/sync.py`'s `archive_extraction` from this side: the text aside as
  `previous.v<N>.txt`, the sidecar gone, `pictures/` and `pages/` kept — what `vkb sync` does to a
  folder a new document shares with a deleted one, where clearing it outright lost the picture
  descriptions an ordinary edit keeps. And `ExtractionFolderLookup.exactSpelling` makes the lookup and
  the delete take no fallback at all, for the sweep of a deleted spelling of a live document's name:
  there the composed-form match finds the live document's folder once the deleted one's is gone.
  `existingExtractionFolderFor` and `removeExtractionFolder` are the **sweeps'**, and they are here
  rather than in either sweep because both of
  them delete the same folder: `lib/knowledge/card/Card.ts` for a deleted document and
  `lib/corpus/label/LabelEnforcement.ts` for an ignored one, which neither may reach from the other.
  `existingExtractionFolderFor` resolves each path segment against its parent's own listing, exact
  spelling first and then by composed form, because `py/extract.py` names the folder with the
  manifest's spelling while the sweeps arrive with NFC — one entry on APFS, two on ext4 and NTFS,
  where the folder therefore survived the sweep with its text still in the index. Exact first is the
  safety half: a filesystem that can hold both spellings can hold two folders, and the composed
  search must never delete the neighbour of the one asked about.
  It is **here** because two layers need the folder and neither may import the other — the label
  sweep in `lib/corpus/label/LabelEnforcement.ts` deletes it, `lib/content/Render.ts` writes pages
  into it — and because a walk that yields paths and opens no file is a fact about where things are,
  which is this folder's subject. `EXTRACTION_ROOT` is for the two callers that need the tree's
  **boundary** rather than a path inside it (the prune root, and "has anything been extracted at
  all"); joining onto it is the thing the guard refuses.
  What it replaced is the reason it exists: six independent walks of that tree, a dozen hand-joined
  paths, two trees and four name patterns, and a util in `lib/utils/` whose whole job was keeping
  two of the copies in step.
- `ExtractionLayout.spec.ts` — the functions, and **the guard**: no module but `Paths.ts` and the
  layout module may name `EXTRACTED` or `RENDERED`, and none but those two may write `_extracted` or
  `_rendered` as a string literal anywhere under `lib/` or `cli/`, or in
  `skill/process-batch.workflow.js`. Specs are out of scope (a fixture spells its own layout on
  purpose) and so are comments (the tree's name in prose is documentation; a literal is a path being
  built). Two exemptions, each with its count asserted in both directions: `lib/tooling/Init.ts`
  creates the directory for a corpus that does not exist yet, and `lib/tooling/Update.ts` names the
  tree the migration retires — neither can ask a module that resolves against *this* process's
  working directory. Literal and identifier positions are read with the TypeScript parser, for
  `lib/tooling/dev/ModuleReferences.ts`'s reason: a regex comment-stripper deletes the rest of a line
  the moment a string holds `//`, and a guard wrong in that direction passes while what it guards is
  broken. **Both sweeps carry a positive control**, because each of them compares an empty list to an
  empty list and a reader that has stopped finding anything produces exactly that: the identifier
  sweep asserts the collector still finds `EXTRACTED` where `lib/platform/Paths.ts` defines it — the
  one occurrence the sweep itself skips — and the script sweep asserts the parse yielded a string
  literal at all, which is what a renamed or moved `skill/process-batch.workflow.js` would leave it
  without.
- `CorpusConfig.ts` — the **writing** half of the same file `Paths.ts` reads: `writeConfig`,
  `setConfigValue` and its throwing form `writeConfigValue` — which refuses with this folder's own
  `ConfigValueRefusal` rather than exiting, because `vkb open` sets a key inside a request and a
  `process.exit` there ends the server; `setConfigValue` is it plus the print and the exit the
  command always had — `SETTABLE_CONFIG_KEYS`, plus `expandUser`, `resolvePath`, `isInside` (which
  resolves its two arguments and hands the comparison to `isAtOrUnder` in `Platform.ts`),
  `isInsideOnThisFilesystem` (the same question asked of the disk — see the containment rule below),
  `isTheSameFolderOnThisFilesystem` (its companion: **one** directory rather than one inside the
  other, so somebody whose source *is* their working copy is not told they have a recursion),
  `pathReadabilityOnThisFilesystem` (the screen in front of both: `readable` / `absent` /
  `unreadable`, so a caller can tell "there is nothing here" from "I cannot say" **before** it asks a
  containment question and has to guess which side a fail-closed `true` came from),
  `filesystemEntryIdentity` (the `(dev, ino)` string both are built on, exported because a temporary
  directory is on one volume and the *device* half is therefore unprovable from any path a spec can
  make), `mountDirectoryOf` and `validateMountName`. Every one of those takes plain strings, which is why
  they are the ones that stayed: `validateMirrorPlan`, `refuseRootMountOverNamedMounts`,
  `setSourceRoot` and `setSources` type a `SourceEntry` or read the manifest, and they are
  `lib/corpus/SourcePlan.ts`. `source_root` is still in `SETTABLE_CONFIG_KEYS` and is deliberately
  *not* a branch of `setConfigValue` any more — it is not a key of `.vkb/config.json`, and
  `cli/config/ConfigCommand.ts` routes both spellings of the request to `setSourceRoot`.
  It lived flat in `lib/` until the folders arrived, on the same "reachable from anywhere" argument that keeps `lib/Config.ts`
  flat — and that argument does not transfer: `lib/Config.ts` is the environment bridge, read by
  anything at any layer, while this module writes exactly one file, `.vkb/config.json`, which is
  exactly the file `Paths.ts` beside it reads. Two halves of one concern in two different groups is
  how they drift. It imports `Paths.ts` and `Paths.ts` does not import it, so the pairing costs no
  cycle — and it inherits the module-scope rule below, since importing it walks the filesystem
  through `Paths.ts`.
- `CorpusConfig.spec.ts` — `isInsideOnThisFilesystem` and the identity under it, and it is here rather
  than in
  `lib/corpus/SourcePlan.spec.ts` for the reason that predicate stayed in this folder: it takes two
  plain paths and reads no config, so it can be tested in-process against a temporary tree instead
  of through a spawned binary. The identity walk is exercised by a **symlink**, deliberately: the
  defect it closes was found as case folding on APFS, and a case-folding volume cannot be assumed on
  CI. The case flip is checked too, and **asserts an answer on either kind of volume** — probed, not
  skipped, because a suite that silently skips its own coverage is what
  `lib/tooling/dev/TestPythonVenv.ts` has already cost this repository once. Three of its cases stage
  a path **no `stat` can answer** — through a regular file (ENOTDIR), through a two-link symlink cycle
  (ELOOP), under a `chmod 000` folder (EACCES, restored in the same `finally` and asserted only where
  it really denies, since `chmod` stops nobody running as root) — and each pins that the predicate
  *answers* rather than throwing. The same three shapes are then asked of
  `pathReadabilityOnThisFilesystem`, which has to keep `absent` and `unreadable` apart on every one of
  them and answer for a path's ancestors as well as for the path — the property
  `lib/corpus/SourcePlan.ts` screens a whole source with one question on.
  `filesystemEntryIdentity` is asserted over two fabricated stats,
  because a temporary directory has one `dev` and an identity built from the inode alone passes every
  other case in the file.
- `Platform.ts` — `IS_WINDOWS` and everything that follows from it: venv layout, the setup-script
  and open-file commands, `findExecutable`, `fileUrl`, `isAtOrUnder`, `resolveInsideRoot`,
  `relativePathStaysStrictlyInside`, `realPathAllowingMissingTail`, `toPosixPath`, and the two
  linkers (`linkDirectory` for a directory vkb owns, `linkOwnedFile` for one it shares).
  `removeLinkOrDirectory` — a link removed as a link, never recursively — is exported for its one
  outside reader, `lib/tooling/SkillInstallation.ts`, which retires the global skill install an
  earlier vkb made.
  `realPathAllowingMissingTail` — the deepest ancestor that exists, resolved, with the missing tail
  re-appended — is exported for its second caller, `isInsideOnThisFilesystem`, which walks the
  result rather than comparing it as text; one loop, because two would come to disagree about a path
  whose tail has not been created yet.
- `Platform.link-owned-file.spec.ts` — the shared-directory linker only. `linkOwnedFile` is the one
  function here that can destroy a file somebody else wrote, so it has a suite of its own.
- `AtomicFile.ts` — `writeFileAtomically(path, contents)`: temp file beside the target, symlink
  followed, mode carried over, bytes flushed, rename. It is the **promotion** of
  `writeGlossaryAtomically` out of `lib/knowledge/glossary/GlossaryWrite.ts`, made when
  `lib/knowledge/search/Bm25.ts`, `lib/knowledge/search/ExpansionTableFile.ts` and the generators
  of the two HTML pages vkb wrote until 2026-09-11 came to need the same guarantee — those four
  wrote in place with `Bun.write`, which truncates first, so a command reading `bm25.json` or
  reloading `dashboard.html` while a sync rewrote it saw a file that was momentarily short. The
  dense store's three files joined them, and `vkb open` — a session-long reader of `bm25.json` and
  the dense store — is what keeps the guarantee from being theoretical. It is
  **here rather than in `lib/utils/`** because it opens, stats, syncs and renames real files, and that
  folder's bar is purity; what makes it belong in this folder rather than beside any one caller is
  that it takes a plain path and knows nothing about a corpus. It creates the target's parent
  directory, deliberately: `Bun.write` did, and a first index build in a corpus that has never had an
  `index/` directory must not start failing on an `ENOENT`. It also exports `TemporaryFileCleanup`:
  the live temporary paths, and the unlink an `exit`/`SIGINT`/`SIGTERM` handler runs over them,
  because the `catch` covers a failed write and covers nothing about an interrupt between the `open`
  and the `rename` — which leaves a `*.<pid>.<hex>.tmp` sibling beside the target. Two properties are
  load-bearing and both are in its docblock: the handlers **clean up and nothing else** (no kill, no
  exit, no exit code — `cli/open/OpenCommand.ts` and
  `withEmbeddingServer` keep owning their own shutdowns), and they are installed **only while a
  temporary file is live**, because a listener replaces its signal's default action for the whole
  process and one installed on import would leave every command that had ever written a file
  unstoppable by Ctrl-C. Nothing scans for older `*.<pid>.<hex>.tmp` files on load: judging one stale
  needs a clock or a pid, and this tool trusts neither. Such a file is safe to delete by hand.
- `AtomicFile.spec.ts` — its own contract rather than any caller's: the symlink kept a symlink, the
  mode carried, the missing parent created, bytes as well as text, and the case no caller's own suite
  can observe — a write that throws leaves the previous file whole and no temporary file behind.
  The interruption half is driven through `TemporaryFileCleanup` rather than by racing a signal
  against a two-await window: the path is live during a write and gone after it either way, the
  cleanup unlinks it and tolerates one already gone, and the listeners are on the process exactly
  while something is live.
- `ProjectId.ts` — `deriveProjectId`: the name a working directory gets in `~/.vkb/`, which is where
  its source paths live. It is here rather than in `corpus/` because it reads no config and names no
  source, and it is its own module rather than a function in `Platform.ts` because a naming scheme
  with one `IS_WINDOWS` branch in it is not a platform difference — admitting it there is how the
  rule below stops meaning anything. **Its output is a location**: change what it returns for an
  input and every corpus already using that input loses its sources, silently.
- `Prompt.ts` — `makeAsker`, the interactive/piped question reader `init`, `update` and `sync` use.
  **The TTY asker reopens its readline on the first `ask` after a `close()`**, and that is the one
  property worth knowing here: `vkb init` closes the reader before spawning `setup.sh`, because that
  script prompts on the same terminal and would be reading stdin against an interface still holding
  it, and then has one more question to ask once setup has decided what the machine can do. A second
  `makeAsker()` there would be a second reader over one stdin; a final `close()` would mean the
  question could not be asked at all. The piped asker needs none of this — it already holds every
  line — so its `close()` was always a no-op and an `ask` after one reads on from where it stopped.

## Rules that only matter in here

**Never reintroduce a `dirname(dirname(…))` root.** `ToolRoot.ts` walks up to the markers instead,
and `ToolRoot.spec.ts` asserts the same answer from eight directories at different depths — the
deepest four levels down, this folder among them — each of which the spec also asserts exists,
because `findToolRootFrom` stats only *ancestors* and would answer identically for a directory that
had been deleted. A change that makes the root depth-dependent must fail that suite rather than pass
quietly: a wrong `TOOL_ROOT` throws nothing, it just misses `templates/`, `py/`, `skill/`, `.venv/`
and the browser assets. The assertion that proves a *move* of this folder was safe is a different
one, and the spec's own header names it: `existsSync(join(LIB_ROOT, 'platform', 'ToolRoot.ts'))`.
Comparing `TOOL_ROOT` to `findToolRootFrom(import.meta.dir)` from a spec in that same directory is
the definition restated, and passes at any depth.

**`Paths.ts` does its work at module scope.** Importing it walks the filesystem for
`.vkb/config.json` and freezes the answer for the life of the process. Two consequences, both of
which have already been paid for: a module that must stay runnable outside a working directory —
`lib/content/language/Tokenize.ts` is the standing case — may not import it even transitively, which
is why that module takes its stopwords as an argument instead of reading `CORPUS_CONFIG`; and a test
that needs a different working directory has to **spawn a subprocess** with
`VKB_WORK_ROOT` rather than import and re-import. That is why `Paths.spec.ts` runs the real binary
and `ExtractionLayout.spec.ts` drives its folder operations through a scratch-corpus probe.

**Nothing trusts `.vkb/config.json`, and `statesAUsableValue` is where that is enforced.** It is a
file a person hand-edits, so `findWorkRoot` hands back a `Record<string, unknown>` and every key is
judged against `CONFIG_VALUE_RULES` before it is spread over `DEFAULTS`. A key stated as `null` or
as the wrong type reads as *unstated*, because each of those threw at import and took every command
with it.

**For the six keys that are joined into a path, the test is containment, not a list of bad
spellings.** `join(WORK_ROOT, "")` is `WORK_ROOT`, so `"docs_dir": ""` resolves the documents
directory onto the working directory, where one `vkb sync` deletes `02 - Knowledgebase` and
`03 - Output` (measured: 28 entries) — `EXCLUDED_NAMES` in `lib/corpus/Mirror.ts` protects six names
and neither of those is among them. `""` was only the first spelling: `"."`, `"./"` and `"a/.."`
collapse the same way, `"/"` and `".."` land *outside* the working directory, and `"./."` is what
any enumeration would still be missing. So the value is required to resolve strictly inside the
directory it is joined onto — `relativePathStaysStrictlyInside` in `Platform.ts`, which is lexical
and root-independent on purpose, because at the moment it runs `WORK_ROOT` is still being computed
and `KB` cannot exist until `kb_dir` has passed this very check.

**Completeness of that list has to be the compiler's job, not a reviewer's.** `CONFIG_VALUE_RULES`
is one `Readonly<Record<keyof VkbConfig, …>>` holding *both* the container and the path question, so
a key added to `VkbConfig` cannot compile until someone has answered both. It was two structures,
and the second was a `Set<string>` built with `satisfies (keyof VkbConfig)[]` — which checks its
members are valid keys and says nothing about the set being complete, so a new `archive_dir` would
have compiled while silently reopening the collapse above.

Two rules follow. The containment test applies **only** to a path segment: `render_converter`,
`content_language` and `corpus_name` keep an empty string, because each already has a better answer
than a silent default and folding them in would hide a typo. And `lib/tooling/Update.ts` asks this same
exported function rather than `key in config` — the two must never disagree about a byte, or the one
command whose job is to repair the file becomes the one that cannot see the damage.

**Keep the import surface small, and know exactly what leaves the folder.** Three modules make every
edge, and the list is short enough to check by reading:

- `Paths.ts` → `../Config` (the environment) — and `ToolRoot.ts` → `../Config` too, for
  `VKB_TOOL_ROOT`. That is the second edge, and an earlier version of this file wrongly said there
  was none besides `Paths.ts`'s.
- `Paths.ts` → `../constants/Category`, `../constants/CorpusDefaults` and
  `../constants/WorkingDirectoryFiles` (the `orgcharts` basename `ORGCHARTS` is joined from, and
  the `INDEX.md` and search-index basenames, shared with the card-access deny rules in
  `lib/tooling/CardReadDenyRules.ts`), and `CorpusConfig.ts` → `../constants/CorpusDefaults`. Cheap
  by construction: those files import nothing at all.
- `ExtractionLayout.ts` → `./Paths` and `./Platform`, both inside this folder. That is the whole of
  it, and it is what lets every layer above reach the extraction layout without an edge.

There is no third bullet, and the missing one is the point: `Paths.ts` → `../corpus/Source` and
`CorpusConfig.ts` → `../corpus/Source` and `../corpus/Manifest` were here until the sources moved to
`lib/corpus/`. **Nothing in this folder imports a feature layer now**, so the list above is the whole
of it — and, unlike the version that claimed as much while a dynamic import sat two hundred lines
down, `lib/ImportDirection.spec.ts` is what says so.

`ToolRoot.ts` leaves only for `../Config`; `AtomicFile.ts`, `Platform.ts`, `ProjectId.ts` and
`Prompt.ts` import nothing out of the folder at all — `AtomicFile.ts` imports nothing but node
builtins, which is what lets `lib/corpus/`, `lib/content/`, `lib/knowledge/`, `lib/pipeline/` and
`lib/tooling/` all reach it — and
`ProjectId.ts` staying that
way is the point of it existing.
Nothing here may import a feature module — every feature imports *this*, so an edge the other way is
a cycle. When a feature needs a shared literal, put it in `../constants/`: those files import
nothing precisely so they can be reached without going through here.

**One platform branch, one place.** A `process.platform` test, a `Scripts\python.exe`, an
`explorer.exe`, a case-insensitive path comparison — all of it belongs in `Platform.ts` and the
rest of the tool stays neutral. `IS_WINDOWS` is exported for that, not as an invitation to branch
elsewhere.

That rule is what keeps `toPosixPath` here rather than in `lib/utils/`, and it is worth knowing that
the two pull against each other. `toPosixPath` is the most widely shared pure function in the tool —
every feature group calls it — so it reads as the obvious first tenant of a util folder. It cannot
move while `IS_WINDOWS` is here: `lib/platform/Paths.ts` calls `toPosixPath`, so a `PathUtil` holding
it would be imported *by* this folder while importing `IS_WINDOWS` *from* it, which trades the
`lib/publish <-> lib/tooling` cycle that folder just closed for a `lib/platform <-> lib/utils` one.
The move therefore needs `IS_WINDOWS` in `lib/constants/` first — which is a change to the rule
above, not an application of it. Decide the rule before moving the function, and never resolve it by
spelling `process.platform === 'win32'` in a second file.

**`resolveInsideRoot` checks twice, and both checks are load-bearing.** Lexical first
(separator-aware, so `…/kb-backup` is not a child of `…/kb`), then over the real form of both sides,
because a symlink keeps every path segment inside the root while naming a file anywhere on disk.
The derived path is written to and deleted from, not only read. Do not simplify it to one check.

**Containment is asked three ways, and `isAtOrUnder` is under all three.**
`relativePathStaysStrictlyInside` judges a *corpus-relative value* out of `.vkb/config.json`
(lexical, root-independent, refuses a value that collapses onto the root); `resolveInsideRoot` judges
a *user-supplied relpath* against a real directory and follows symlinks; `isInsideOnThisFilesystem`
in `CorpusConfig.ts` judges *two configured source paths* against each other and asks the disk which
directory each opens. Different questions, one shared prefix comparison — separator-aware, folding
case exactly where the *path flavour* says the filesystem does. `isInside` in `CorpusConfig.ts` had
a third implementation of that comparison, written with `relative()`, until it was made to resolve
its two arguments and defer here. Do not write a fourth: the ways this comparison can be subtly
wrong (a sibling whose name starts with the root's, a case-folding host, a trailing separator) are
exactly the ways nothing fails loudly. Note which kind of thing the newest of the three is —
`isInsideOnThisFilesystem` **reuses** `isInside` as its first answer and adds a `(dev, ino)` walk
behind it; it is not a fourth comparison, and writing one would have been.

**Only the walk knows whether two spellings are one directory, and `isAtOrUnder` must stay lexical.**
`comparesCaseInsensitively` is a property of a path *flavour*, so it folds case for Windows and
nothing else — while case-insensitivity belongs to the **volume**, and macOS ships APFS insensitive
by default. A source `/x/Corpus` whose working copy is `/x/corpus/01 - Sources` is therefore one tree
that every lexical predicate here reads as two, and `validateMirrorPlan` in
`lib/corpus/SourcePlan.ts` waved the recursive plan through until `isInsideOnThisFilesystem` was
put under it — measured at 28 entries deleted in one sync. Do not "fix" that by folding case in
`isAtOrUnder`, and do not make it filesystem-aware: `relativePathStaysStrictlyInside` asks it about
directories that do not exist on the machine at all, where there is nothing to stat and the spelling
is the whole of the evidence. The filesystem-aware answer belongs to the caller that is deciding
whether a mirror may delete.

**The walk fails closed, and never lets an error out.** `statSync` suppresses ENOENT alone, so an
unsearchable ancestor (EACCES), a symlink cycle (ELOOP) and a path running through a regular file
(ENOTDIR) each used to raise out of `validateMirrorPlan` — which then *threw* where it is documented
to return a list of refusals, with `EACCES: permission denied, stat '<source path>'` as the message a
CLI printed and `vkb open` raised through a route as something that is not an `OperationRefusal`.
Source paths are private and a plan error names a mount for exactly that reason. So a `stat` has three
answers rather than two (`identity`, `nothing`, `unreadable`), nothing of the error travels with the
third, and **uncertain means inside**: falling back to the lexical answer is the wrong way round,
because the lexical answer *is* the one that deleted the 28 entries. Uniform across the error codes on
purpose: an errno table is a per-platform list for a case only one platform's developer can exercise.
**The known gap is a bind mount**: `mount --bind` gives one tree two `dev` values on Linux, so a
working copy at `/data/sub` is never matched against a source configured as `/mnt/x` and the plan is
accepted. Documented, not closed — `/proc/self/mountinfo` is a Linux-only mechanism for a shape
nothing has reported.

**Failing closed is the predicate's rule and was never a verdict to print, which is the correction of
2026-09-16.** `validateMirrorPlan` printed the `true` straight through as "would recurse" — twice per
mount, once per direction, plus one more through the org-chart rule naming a mount the locked path had
never been near — so **one** stale or hung share refused the whole plan and blocked every *other*
source of the corpus, which is the condition `sourceIsReachable` in `lib/corpus/SourceMirror.ts`
exists to turn into a per-source skip. `pathReadabilityOnThisFilesystem` is the screen that came of
it: the same `stat` with the identity thrown away, answering `readable` / `absent` / `unreadable`, so
a caller can ask **before** a containment question instead of reading a fail-closed `true` afterwards
and guessing which of the two paths produced it. One question screens a whole path, ancestors
included, because `stat` needs search permission on every one of them to answer at all — asserted in
`CorpusConfig.spec.ts` rather than left as reasoning, since the walk's own fail-closed branch would
silently cover a machine where it is false. What the caller does with it is `lib/corpus/CLAUDE.md`'s;
what stays true here is that **it is still fail-closed**, because the only answer that ever reached
the deletion pass was a lexical `false` and neither of the screen's two outcomes — a refused plan, or
a source that is never mirrored — can produce one. The branches inside the walk stay for the window
between the screen and the walk's own `stat`, which is exactly where a share goes away.
