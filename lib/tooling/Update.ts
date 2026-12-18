import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'fs';
import { homedir } from 'os';
import {
  basename,
  dirname,
  join,
  relative,
  sep
} from 'path';
import { DEFAULTS }               from '../constants/CorpusDefaults';
import {
  AGENT_INSTRUCTIONS_BASENAME,
  AGENT_INSTRUCTIONS_TEMPLATE,
  DASHBOARD_BASENAME,
  GLOSSARY_PAGE_BASENAME,
  KNOWLEDGE_BASE_INDEX_BASENAME,
  LEGACY_AGENTS_IMPORT_LINE,
  LEGACY_AGENT_INSTRUCTIONS_BASENAME,
  LEGACY_AGENT_INSTRUCTIONS_TEMPLATE,
  OPERATING_SYSTEM_METADATA_FILE_NAMES,
  ORGCHARTS_DIRECTORY_BASENAME,
} from '../constants/WorkingDirectoryFiles';
import { loadManifest }                                from '../corpus/Manifest';
import { buildIndex, loadIndex, type EnumeratedChunk } from '../knowledge/search/Bm25';
import {
  EXTRACTION_ROOT,
  EXTRACTION_SIDECAR_BASENAME,
  EXTRACTION_TEXT_BASENAME,
  PAGES_DIRECTORY_BASENAME,
  containedExtractionFolderFor,
  knowledgeBaseRelativeExtractionFolderFor,
  previousExtractionBasenameFor,
} from '../platform/ExtractionLayout';
import {
  BATCHES,
  BM25_FILE,
  CORPUS_CONFIG,
  CONFIG_FILE,
  DOCS,
  INDEX_DIR,
  KB,
  KB_INDEX_FILE,
  OUTPUT,
  SUMMARIES,
  WORK_ROOT,
  requireConfig,
  statesAUsableValue,
} from '../platform/Paths';
import { resolveInsideRoot, toPosixPath }                        from '../platform/Platform';
import { deriveProjectId }                                       from '../platform/ProjectId';
import { makeAsker }                                             from '../platform/Prompt';
import { TOOL_ROOT }                                             from '../platform/ToolRoot';
import { buildKnowledgeBaseIndex, isGeneratedIndex }             from '../publish/catalog/KbIndex';
import { TemplateUtil }                                          from '../utils/TemplateUtil';
import { installBatchWorkflowScript }                            from './BatchWorkflowScript';
import { CardReadDenyRules }                                     from './CardReadDenyRules';
import { PreparedBatches }                                       from './PreparedBatches';
import { installSkillIntoWorkingDirectory, SKILL_INSTALL_PATHS } from './SkillInstallation';

/**
 * Bring an existing working directory up to date with the latest vkb layout without touching
 * human-authored content (cards, glossary, output documents). Idempotent: a second run reports
 * "already up to date".
 */
export async function runUpdate(): Promise<void> {
  requireConfig();
  const applied: string[] = [];
  // Not changes this run made; kept apart from `applied` so an idempotent run still reports nothing.
  const notices: string[] = [];

  let config: Record<string, unknown>;
  try {
    config = JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) as Record<string, unknown>;
  } catch {
    console.error(`${CONFIG_FILE} is not valid JSON — fix that file first.`);
    process.exit(1);
  }

  // 0. Layout migration: a config without `output_dir` marks the pre-Output layout.
  let legacyLayoutKept = false;
  if (!('output_dir' in config)) {
    const migrationOutcome = await offerLegacyLayoutMigration(config);
    if (migrationOutcome === 'aborted') process.exit(1);
    if (migrationOutcome === 'migrated') {
      // The path constants were computed from the pre-migration config, so re-run in a child process.
      const child = Bun.spawn([process.execPath, join(TOOL_ROOT, 'vkb.ts'), 'update'], {
        cwd:    WORK_ROOT,
        stdin:  'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
      });
      process.exit(await child.exited);
    }
    // Declined: leave the legacy layout intact so the migration is offered again next time.
    legacyLayoutKept = true;
  }

  // 1. Config: add missing keys and replace any value vkb cannot use (`statesAUsableValue`).
  // Step 0 keeps `'output_dir' in config`: a null `output_dir` is a damaged modern config, not a legacy one.
  const addedKeys: string[] = [];
  const repairedKeys: string[] = [];
  const recordRepairOf = (key: string): void => {
    (key in config ? repairedKeys : addedKeys).push(key);
  };
  for (const [key, defaultValue] of Object.entries(DEFAULTS)) {
    if (legacyLayoutKept && key === 'output_dir') continue;
    if (statesAUsableValue(config, key)) continue;
    recordRepairOf(key);
    config[key] = defaultValue;
  }
  if (!statesAUsableValue(config, 'project_id')) {
    recordRepairOf('project_id');
    config['project_id'] = deriveProjectId(WORK_ROOT);
  }
  if (addedKeys.length || repairedKeys.length) {
    writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n');
    if (addedKeys.length) applied.push(`config: added ${addedKeys.join(', ')}`);
    if (repairedKeys.length)
      applied.push(
        `config: replaced ${repairedKeys.join(', ')} — stated as a value vkb cannot use (null, the wrong type, ` +
          'or an empty path), which every command was already ignoring in favour of the default now written there',
      );
  }

  // 2. Skeleton directories. Output subfolders are created on demand.
  const skeletonDirectories = [DOCS, SUMMARIES, EXTRACTION_ROOT, INDEX_DIR, ...(legacyLayoutKept ? [] : [OUTPUT])];
  for (const directory of skeletonDirectories) {
    if (!existsSync(directory)) {
      mkdirSync(directory, { recursive: true });
      applied.push(`created ${relative(WORK_ROOT, directory)}/`);
    }
  }

  // 3. .gitignore: keep the working copy, local config and derived corpus text out of version control.
  const requiredIgnoreEntries = [
    '.vkb/config.json',
    '.vkb/process-batch.workflow.js',
    '.vkb/batches/',
    `${CORPUS_CONFIG.docs_dir}/`,
    `${toPosixPath(relative(WORK_ROOT, EXTRACTION_ROOT))}/`,
    `${CORPUS_CONFIG.kb_dir}/index/`,
    `${CORPUS_CONFIG.kb_dir}/${ORGCHARTS_DIRECTORY_BASENAME}/`,
    '.vkb/libreoffice-profile/',
    ...SKILL_INSTALL_PATHS,
    '.venv/',
    '.DS_Store',
  ];
  const gitignorePath = join(WORK_ROOT, '.gitignore');
  const existingIgnoreLines = existsSync(gitignorePath)
    ? readFileSync(gitignorePath, 'utf8').split('\n').map((line) => line.trim())
    : [];
  const missingIgnoreEntries = requiredIgnoreEntries.filter((entry) => !existingIgnoreLines.includes(entry));
  if (missingIgnoreEntries.length) {
    const existingContent = existingIgnoreLines.length ? readFileSync(gitignorePath, 'utf8').replace(/\n?$/, '\n') : '';
    writeFileSync(gitignorePath, existingContent + missingIgnoreEntries.join('\n') + '\n');
    applied.push(`.gitignore: added ${missingIgnoreEntries.join(', ')}`);
  }

  // 4. Reference templates: refresh them and retire the ones vkb no longer ships. Runs whether or
  // not the layout migration was accepted.
  const templatesDirectory = join(WORK_ROOT, '.vkb', 'templates');
  // Rendered before the refresh overwrites them: step 4b compares against these to detect hand edits.
  const previousInstructionRenders = renderInstalledInstructionTemplates(templatesDirectory, agentInstructionVariables(config));
  const currentAgentTemplate = readFileSync(join(TOOL_ROOT, 'templates', AGENT_INSTRUCTIONS_TEMPLATE), 'utf8');
  const installedAgentTemplatePath = join(templatesDirectory, AGENT_INSTRUCTIONS_TEMPLATE);
  const templatesAreStale = !existsSync(installedAgentTemplatePath) || readFileSync(installedAgentTemplatePath, 'utf8') !== currentAgentTemplate;
  if (templatesAreStale) {
    cpSync(join(TOOL_ROOT, 'templates'), templatesDirectory, { recursive: true });
    applied.push('refreshed .vkb/templates/ reference templates');
  }
  const retiredAgentTemplatePath = join(templatesDirectory, LEGACY_AGENT_INSTRUCTIONS_TEMPLATE);
  if (existsSync(retiredAgentTemplatePath)) {
    rmSync(retiredAgentTemplatePath, { force: true });
    applied.push(`removed .vkb/templates/${LEGACY_AGENT_INSTRUCTIONS_TEMPLATE} (retired template)`);
  }
  // Deleted rather than left inert: the old card template is still named where agents would follow it.
  const retiredCardTemplatePath = join(templatesDirectory, 'card.md');
  if (existsSync(retiredCardTemplatePath)) {
    rmSync(retiredCardTemplatePath, { force: true });
    applied.push('removed .vkb/templates/card.md (retired — see skill/card-guide.md)');
  }
  // 4b. The working directory's agent instructions, migrating a legacy AGENTS.md.
  refreshAgentInstructions(config, previousInstructionRenders, applied);

  // 4c. INDEX.md: regenerate a hand-maintained one once; afterwards it carries the generated header.
  if (existsSync(KB_INDEX_FILE) && !isGeneratedIndex(readFileSync(KB_INDEX_FILE, 'utf8'))) {
    const knowledgeBaseIndex = await buildKnowledgeBaseIndex();
    applied.push(`INDEX.md is generated from now on — rebuilt from the manifest + cards (${knowledgeBaseIndex.documentCount} document(s))`);
  }

  // 4d. The batch fan-out script: an agent harness only runs a workflow script inside the working directory.
  const batchScriptOutcome = await installBatchWorkflowScript();
  if (batchScriptOutcome === 'installed' || batchScriptOutcome === 'refreshed') {
    applied.push(`${batchScriptOutcome} .vkb/process-batch.workflow.js (the batch fan-out script)`);
  }
  if (batchScriptOutcome === 'unavailable') {
    notices.push('this checkout ships no skill/process-batch.workflow.js — batch processing will have no script to run');
  }

  // 4e. Card access: deny Claude's file tools the card directory, INDEX.md and the index; an
  // unmergeable settings file is a notice, never a change.
  const cardAccessReport = CardReadDenyRules.describe(
    await CardReadDenyRules.install({ workRoot: WORK_ROOT, knowledgeBaseDirectory: KB, summariesDirectory: SUMMARIES }),
  );
  if (cardAccessReport.change) applied.push(cardAccessReport.change);
  if (cardAccessReport.notice) notices.push(cardAccessReport.notice);

  // 4f. Prepared batches an earlier vkb wrote, whose scripts drive a CLI that has moved.
  const earlierBatches = await PreparedBatches.removeFromEarlierSchemas(BATCHES);
  if (earlierBatches.length) {
    applied.push(
      `removed ${earlierBatches.length} batch(es) an earlier vkb prepared from .vkb/batches/ (${earlierBatches.join(', ')}) — `
        + 'their scripts drive a CLI that has moved; `vkb batch prepare create` writes current ones',
    );
  }

  // 10. The extraction layout (numbered by migration history), run before step 5 so the index is cut
  // from the per-document folders.
  await migrateExtractionsIntoPerDocumentFolders(applied, notices);

  // 10b. The joined text, outside `rebuildStaleFormatSearchIndex` because it is keyed on the folders
  //      step 10 moved, not on the index. Prunes `pictures/` entries no sidecar names.
  const { writeFullTextForEveryDocument } = await import('../content/extraction/FullText');
  const joinedTexts = await writeFullTextForEveryDocument();
  const joinsWritten = joinedTexts.filter((joined) => joined.written).length;
  if (joinsWritten) applied.push(`joined texts written: ${joinsWritten} document(s)`);
  const picturesPruned = joinedTexts.reduce((total, joined) => total + joined.pruned.length, 0);
  if (picturesPruned) applied.push(`picture files pruned: ${picturesPruned} no longer named by any sidecar`);

  // 5. Search index: rebuild a stale on-disk format now rather than at the next sync.
  await rebuildStaleFormatSearchIndex(applied);

  // 5c. The picture index, outside `rebuildStaleFormatSearchIndex` because it is keyed on the
  // extraction folders, which every upgraded corpus has moved whether or not its index was stale.
  const { ensurePictureIndex } = await import('../pipeline/PictureIndex');
  const pictureIndex = await ensurePictureIndex();
  if (pictureIndex.keyCount) {
    applied.push(`picture index built: ${pictureIndex.keyCount} picture(s) across ${pictureIndex.documentCount} document(s), ${pictureIndex.describedCount} described`);
  }

  // 5b. Prefill a card's missing `language` from the sidecar's confident detection — single-source
  // cards only, and only where the card says nothing, so it is idempotent.
  const languageBackfilledCount = await backfillCardLanguagesFromSidecars();
  if (languageBackfilledCount) applied.push(`card language prefilled from extraction sidecars: ${languageBackfilledCount} card(s)`);

  // 6. The Claude skill and the batch agent definition, linked into this working directory's .claude/,
  //    and the global links an earlier vkb made removed.
  const skillInstallation = installSkillIntoWorkingDirectory({ workRoot: WORK_ROOT, homeDirectory: homedir() });
  applied.push(...skillInstallation.applied);
  notices.push(...skillInstallation.notices);

  // 7. Shell completion: refresh an installed script; never install one (`vkb completion install`).
  applied.push(...(await import('./Completion')).refreshInstalledCompletionScripts());

  // 8. Graph removal: the retired config keys, `index/graph.json`, `<kb>/graph/` (with its ledger)
  // and the graph fields on every card. The last two destroy work nothing can regenerate, so each
  // removal is reported.
  const retiredGraphConfigKeys = ['graph_dir', 'graph_node_types_extra', 'graph_edge_types_extra'];
  const graphDirectoryName = typeof config['graph_dir'] === 'string' && config['graph_dir'].length ? config['graph_dir'] : 'graph';
  const removedGraphConfigKeys = retiredGraphConfigKeys.filter((key) => key in config);
  if (removedGraphConfigKeys.length) {
    for (const key of removedGraphConfigKeys) delete config[key];
    writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n');
    applied.push(`config: removed ${removedGraphConfigKeys.join(', ')} — the knowledge graph is no longer part of vkb`);
  }
  const retiredGraphIndexFile = INDEX_DIR ? join(INDEX_DIR, 'graph.json') : '';
  if (retiredGraphIndexFile && existsSync(retiredGraphIndexFile)) {
    rmSync(retiredGraphIndexFile, { force: true });
    applied.push(`removed ${relative(WORK_ROOT, retiredGraphIndexFile)} (derived from the cards; nothing read it any more)`);
  }

  // Recursive delete: `resolveInsideRoot` keeps a `graph_dir` of `../..` inside the knowledge base,
  // and `lstatSync` refuses to follow a symlink planted where the directory should be.
  const retiredGraphDirectory = KB ? resolveInsideRoot(KB, graphDirectoryName) : null;
  if (retiredGraphDirectory && lstatSync(retiredGraphDirectory, { throwIfNoEntry: false })?.isDirectory()) {
    const ledgerFile = join(retiredGraphDirectory, 'ledger.jsonl');
    const ledgerVerdictCount = existsSync(ledgerFile)
      ? readFileSync(ledgerFile, 'utf8').split('\n').filter((line) => line.trim().length).length
      : 0;
    rmSync(retiredGraphDirectory, { recursive: true, force: true });
    applied.push(
      `removed ${relative(WORK_ROOT, retiredGraphDirectory)}/`
        + (ledgerVerdictCount
          ? ` — including the identity ledger and the ${ledgerVerdictCount} adjudicated verdict(s) in it, which nothing can regenerate`
          : ''),
    );
  }

  const cardsStrippedOfGraphFields = await stripGraphFieldsFromCards();
  if (cardsStrippedOfGraphFields) {
    applied.push(`removed the entity and relation fields from ${cardsStrippedOfGraphFields} card(s) — vkb no longer reads or renders them`);
  }

  // 9. Retired pages: `dashboard.html` and `glossary.html`, which `vkb open` replaced.
  applied.push(...removeRetiredGeneratedPages());

  if (!applied.length) {
    console.log('Already up to date — nothing to change.');
  } else {
    console.log('Updated this working directory:');
    for (const change of applied) console.log(`  • ${change}`);
  }
  for (const notice of notices) console.warn(`  ! ${notice}`);
}

/** Whether `entryName` is `<pageName>.<pid>.<hex>.tmp`, the temporary sibling an interrupted atomic write leaves. */
function isInterruptedWriteOf(entryName: string, pageName: string): boolean {
  return entryName.startsWith(`${pageName}.`) && /^\d+\.[0-9a-f]+\.tmp$/.test(entryName.slice(pageName.length + 1));
}

/**
 * Step 9's sweep over the working-directory root and the knowledge-base folder. Removes only a plain
 * file under exactly one of the retired names (or its interrupted-write sibling); a symlink or
 * directory in its place is left alone. Returns one line per file removed.
 */
export function removeRetiredGeneratedPages(): string[] {
  const retiredPageNames = [DASHBOARD_BASENAME, GLOSSARY_PAGE_BASENAME];
  const removedLines: string[] = [];
  const foldersThatHeldPages = [...new Set([WORK_ROOT, KB])].filter((folder) => folder && lstatSync(folder, { throwIfNoEntry: false })?.isDirectory());
  for (const folder of foldersThatHeldPages) {
    for (const entryName of readdirSync(folder).sort((left, right) => (left < right ? -1 : 1))) {
      const isRetiredPage = retiredPageNames.includes(entryName);
      const isLeftoverWrite = retiredPageNames.some((pageName) => isInterruptedWriteOf(entryName, pageName));
      if (!isRetiredPage && !isLeftoverWrite) continue;
      const entryPath = join(folder, entryName);
      if (!lstatSync(entryPath, { throwIfNoEntry: false })?.isFile()) continue;
      rmSync(entryPath, { force: true });
      const shownPath = relative(WORK_ROOT, entryPath);
      removedLines.push(
        isRetiredPage
          ? `removed ${shownPath} (retired — \`vkb open\` replaced the generated pages)`
          : `removed ${shownPath} (left by an interrupted write of a retired page)`,
      );
    }
  }
  return removedLines;
}

/**
 * Step 5: rebuild an index whose on-disk format is stale, and refresh what is keyed on it. Must
 * return rather than throw: a throw would skip every later migration, and a re-run would not repair
 * that because the index is then current.
 */
export async function rebuildStaleFormatSearchIndex(applied: string[]): Promise<void> {
  if (!existsSync(BM25_FILE) || (await loadIndex())) return;
  let indexedChunks: EnumeratedChunk[] = [];
  const index = await buildIndex({ onChunks: (chunks) => { indexedChunks = chunks; } });
  applied.push(`search index rebuilt (stale format): ${index.chunkCount} chunks`);
  // The expansion table is keyed on the index, so a rebuilt index leaves the old table unreadable.
  const { ensureExpansionTable } = await import('../pipeline/ExpansionTable');
  await ensureExpansionTable(index);
  // The dense store is re-derived from the new chunks. Its failures are outcomes, not throws, and its
  // line goes into `applied` because that summary is what a person reads after an update.
  const { ensureDenseIndex } = await import('../pipeline/DenseIndex');
  await ensureDenseIndex(index, indexedChunks, { announce: (line) => applied.push(line) });
}

/** The retired rendering tree; a migration is the one module the extraction-layout guard exempts. */
const RETIRED_RENDER_TREE_BASENAME = '_rendered';
/** A cache with nothing of the corpus in it: deleted, not moved. */
const RETIRED_LIBREOFFICE_PROFILE_BASENAME = '.libreoffice-profile';
/** `<relpath>.meta.json` beside `<relpath>.txt` in the pre-folder layout. */
const LEGACY_SIDECAR_SUFFIX = '.meta.json';
const LEGACY_ARCHIVED_EXTRACTION_PATTERN = /\.v(\d+)\.txt$/;
const ORPHANED_FILES_NAMED_IN_NOTICE = 10;

interface LegacyArchivedExtraction {
  path:    string;
  version: number;
}

/**
 * A legacy artifact at that path, and a file: once migrated, `A/Deck.pptx.txt` may be the *folder*
 * of the text document beside it, which `existsSync` cannot tell apart.
 */
function legacyFileExistsAt(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function legacyDirectoryExistsAt(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

/** The `<relpath>.v<N>.txt` files beside a document's legacy extraction, newest last. */
function legacyArchivedExtractionsBeside(legacyExtractionBasePath: string): LegacyArchivedExtraction[] {
  const directory = dirname(legacyExtractionBasePath);
  const documentFileName = basename(legacyExtractionBasePath);
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch {
    return [];
  }
  const archives: LegacyArchivedExtraction[] = [];
  for (const entryName of entries) {
    if (!entryName.startsWith(`${documentFileName}.v`)) continue;
    const versionMatch = LEGACY_ARCHIVED_EXTRACTION_PATTERN.exec(entryName.slice(documentFileName.length));
    if (!versionMatch) continue;
    const archivePath = join(directory, entryName);
    if (!legacyFileExistsAt(archivePath)) continue;
    archives.push({ path: archivePath, version: Number(versionMatch[1]) });
  }
  return archives.sort((left, right) => left.version - right.version);
}

/**
 * Move one legacy artifact into the document's folder. An occupied destination is reported, never
 * overwritten: the copy already in the folder is the newer one.
 */
function moveLegacyArtifactInto(fromPath: string, toPath: string, describeCollision: () => string, problems: string[]): boolean {
  if (!lstatSync(fromPath, { throwIfNoEntry: false })) return false;
  if (lstatSync(toPath, { throwIfNoEntry: false })) {
    problems.push(describeCollision());
    return false;
  }
  renameSync(fromPath, toPath);
  return true;
}

/** Point a moved sidecar's `render.directory` at the pages' new place; an unparseable sidecar is reported. */
function rewriteRenderDirectoryOf(folder: string, relativeDocumentPath: string): 'rewritten' | 'unchanged' | 'unreadable' {
  const sidecarPath = join(folder, EXTRACTION_SIDECAR_BASENAME);
  if (!existsSync(sidecarPath)) return 'unchanged';
  let sidecar: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(sidecarPath, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return 'unreadable';
    sidecar = parsed as Record<string, unknown>;
  } catch {
    return 'unreadable';
  }
  const renderRecord = sidecar['render'];
  if (typeof renderRecord !== 'object' || renderRecord === null || Array.isArray(renderRecord)) return 'unchanged';
  const renderFields = renderRecord as Record<string, unknown>;
  if (typeof renderFields['directory'] !== 'string') return 'unchanged';
  const pagesDirectory = `${knowledgeBaseRelativeExtractionFolderFor(relativeDocumentPath)}/${PAGES_DIRECTORY_BASENAME}`;
  if (renderFields['directory'] === pagesDirectory) return 'unchanged';
  renderFields['directory'] = pagesDirectory;
  // The indentation the sidecar writer uses, so a later update leaves the file byte-identical.
  writeFileSync(sidecarPath, JSON.stringify(sidecar, null, 1));
  return 'rewritten';
}

/** Every file under `directory`, recursively, symlinked directories unfollowed. */
function filesUnder(directory: string): string[] {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...filesUnder(entryPath));
    else if (!OPERATING_SYSTEM_METADATA_FILE_NAMES.includes(entry.name)) files.push(entryPath);
  }
  return files;
}

function removeDirectoryTreeIfEmpty(directory: string): boolean {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return false;
  }
  let isEmpty = true;
  for (const entry of entries) {
    if (entry.isDirectory() && removeDirectoryTreeIfEmpty(join(directory, entry.name))) continue;
    if (entry.isFile() && OPERATING_SYSTEM_METADATA_FILE_NAMES.includes(entry.name)) continue;
    isEmpty = false;
  }
  if (!isEmpty) return false;
  rmSync(directory, { recursive: true, force: true });
  return true;
}

/**
 * Step 10: every document's derived files into one folder under `_extracted/`, and the retired
 * `_rendered/` tree removed.
 *
 *  - Driven by the manifest. A file no manifest entry maps is listed and never deleted: it may be an
 *    authored image reading nothing can regenerate.
 *  - Idempotent. A document already in folder form only has its `render.directory` checked, which
 *    heals a run interrupted between the move and the rewrite.
 *  - Shortest document path first: `A/Deck.pptx.txt` is both a legacy extraction and possibly the
 *    folder of a document of that name, so the shorter path must move out of the way first.
 *  - Returns rather than throws; one document that cannot move is a reported problem.
 */
export async function migrateExtractionsIntoPerDocumentFolders(applied: string[], notices: string[]): Promise<void> {
  if (!EXTRACTION_ROOT || !KB || !existsSync(EXTRACTION_ROOT)) return;
  const retiredRenderTree = join(KB, RETIRED_RENDER_TREE_BASENAME);
  const manifest = await loadManifest();
  const relativeDocumentPaths = Object.keys(manifest.files).sort(
    (left, right) => left.length - right.length || (left < right ? -1 : left > right ? 1 : 0),
  );

  const problems: string[] = [];
  const documentFolders: string[] = [];
  let documentsMovedIntoFolders = 0;
  let archivedExtractionsDropped = 0;
  let renderDirectoriesMoved = 0;
  let sidecarsRewritten = 0;

  for (const relativeDocumentPath of relativeDocumentPaths) {
    const folder = containedExtractionFolderFor(relativeDocumentPath);
    if (folder === null) {
      problems.push(`${relativeDocumentPath}: its extraction folder would fall outside ${relative(WORK_ROOT, EXTRACTION_ROOT)}/ — left untouched`);
      continue;
    }
    documentFolders.push(folder);
    const pathSegments = toPosixPath(relativeDocumentPath).split('/');
    const legacyExtractionBasePath = join(EXTRACTION_ROOT, ...pathSegments);
    const legacyTextPath = `${legacyExtractionBasePath}.txt`;
    const legacySidecarPath = `${legacyExtractionBasePath}${LEGACY_SIDECAR_SUFFIX}`;
    const legacyRenderDirectory = join(retiredRenderTree, ...pathSegments);
    const legacyArchives = legacyArchivedExtractionsBeside(legacyExtractionBasePath);
    const legacyRenderDirectoryPresent = legacyDirectoryExistsAt(legacyRenderDirectory);
    const legacyArtifactsPresent =
      legacyFileExistsAt(legacyTextPath) ||
      legacyFileExistsAt(legacySidecarPath) ||
      legacyArchives.length > 0 ||
      legacyRenderDirectoryPresent;

    if (legacyArtifactsPresent) {
      try {
        mkdirSync(folder, { recursive: true });
        // Counted, so a run that hit a collision and moved nothing reports nothing.
        let artifactsMoved = 0;
        if (
          legacyFileExistsAt(legacyTextPath) &&
          moveLegacyArtifactInto(
            legacyTextPath,
            join(folder, EXTRACTION_TEXT_BASENAME),
            () => `${relativeDocumentPath}: ${EXTRACTION_TEXT_BASENAME} already in the folder, so the older ${basename(legacyTextPath)} beside it was left in place`,
            problems,
          )
        ) {
          artifactsMoved += 1;
        }
        if (
          legacyFileExistsAt(legacySidecarPath) &&
          moveLegacyArtifactInto(
            legacySidecarPath,
            join(folder, EXTRACTION_SIDECAR_BASENAME),
            () => `${relativeDocumentPath}: ${EXTRACTION_SIDECAR_BASENAME} already in the folder, so the older ${basename(legacySidecarPath)} beside it was left in place`,
            problems,
          )
        ) {
          artifactsMoved += 1;
        }
        // Only the newest archived predecessor is kept: `vkb diff` compares against nothing older.
        const newestArchive = legacyArchives.at(-1);
        if (newestArchive) {
          if (
            moveLegacyArtifactInto(
              newestArchive.path,
              join(folder, previousExtractionBasenameFor(newestArchive.version)),
              () => `${relativeDocumentPath}: an archived predecessor is already in the folder, so ${basename(newestArchive.path)} was left in place`,
              problems,
            )
          ) {
            artifactsMoved += 1;
          }
          for (const supersededArchive of legacyArchives.slice(0, -1)) {
            rmSync(supersededArchive.path, { force: true });
            archivedExtractionsDropped += 1;
          }
        }
        if (
          legacyRenderDirectoryPresent &&
          moveLegacyArtifactInto(
            legacyRenderDirectory,
            join(folder, PAGES_DIRECTORY_BASENAME),
            () => `${relativeDocumentPath}: ${PAGES_DIRECTORY_BASENAME}/ already in the folder, so the pages under the retired ${RETIRED_RENDER_TREE_BASENAME}/ were left in place`,
            problems,
          )
        ) {
          renderDirectoriesMoved += 1;
          artifactsMoved += 1;
        }
        if (artifactsMoved) documentsMovedIntoFolders += 1;
      } catch (error) {
        problems.push(`${relativeDocumentPath}: ${error instanceof Error ? error.message : String(error)} — left untouched`);
        continue;
      }
    }

    // Also for a document already in folder form, so a run interrupted before the rewrite heals.
    const renderDirectoryOutcome = rewriteRenderDirectoryOf(folder, relativeDocumentPath);
    if (renderDirectoryOutcome === 'rewritten') sidecarsRewritten += 1;
    if (renderDirectoryOutcome === 'unreadable') {
      problems.push(`${relativeDocumentPath}: its ${EXTRACTION_SIDECAR_BASENAME} is not readable JSON, so its render.directory still names where the pages were`);
    }
  }

  if (documentsMovedIntoFolders) {
    applied.push(
      `extraction layout: ${documentsMovedIntoFolders} document(s) moved into one folder each under ${relative(WORK_ROOT, EXTRACTION_ROOT)}/` +
        (renderDirectoriesMoved ? `, ${renderDirectoriesMoved} of them with their rendered pages` : '') +
        (archivedExtractionsDropped
          ? `, and ${archivedExtractionsDropped} superseded archived extraction(s) dropped (one predecessor is kept per document)`
          : ''),
    );
  }
  if (sidecarsRewritten) applied.push(`extraction layout: render.directory repointed at the new pages directory in ${sidecarsRewritten} sidecar(s)`);

  // Removed only once empty, so anything the moves did not claim stays visible.
  const retiredProfileDirectory = join(retiredRenderTree, RETIRED_LIBREOFFICE_PROFILE_BASENAME);
  if (lstatSync(retiredProfileDirectory, { throwIfNoEntry: false })?.isDirectory() === true) {
    rmSync(retiredProfileDirectory, { recursive: true, force: true });
    applied.push(`removed ${relative(WORK_ROOT, retiredProfileDirectory)}/ (a LibreOffice profile cache; the render chain keeps one at .vkb/libreoffice-profile now)`);
  }
  if (existsSync(retiredRenderTree)) {
    if (removeDirectoryTreeIfEmpty(retiredRenderTree)) {
      applied.push(`removed ${relative(WORK_ROOT, retiredRenderTree)}/ — every document's pages now sit in its own extraction folder`);
    } else {
      notices.push(
        `${relative(WORK_ROOT, retiredRenderTree)}/ still holds renderings of documents the manifest does not have, so it was left in place. ` +
          'Nothing reads it any more; delete it when you have looked.',
      );
    }
  }

  // The .gitignore line for the retired tree names a directory that cannot come back.
  const gitignorePath = join(WORK_ROOT, '.gitignore');
  if (existsSync(gitignorePath)) {
    const retiredIgnoreEntry = `${CORPUS_CONFIG.kb_dir}/${RETIRED_RENDER_TREE_BASENAME}/`;
    const ignoreLines = readFileSync(gitignorePath, 'utf8').split('\n');
    if (ignoreLines.some((line) => line.trim() === retiredIgnoreEntry)) {
      writeFileSync(gitignorePath, ignoreLines.filter((line) => line.trim() !== retiredIgnoreEntry).join('\n'));
      applied.push(`.gitignore: removed ${retiredIgnoreEntry} — the directory it names is gone`);
    }
  }

  for (const problem of problems) notices.push(problem);

  // Named in a notice, never touched.
  const orphanedFiles = filesUnder(EXTRACTION_ROOT).filter((filePath) => !documentFolders.some((folder) => filePath.startsWith(`${folder}${sep}`)));
  if (orphanedFiles.length) {
    const namedFiles = orphanedFiles.slice(0, ORPHANED_FILES_NAMED_IN_NOTICE).map((filePath) => toPosixPath(relative(EXTRACTION_ROOT, filePath)));
    notices.push(
      `${orphanedFiles.length} file(s) under ${relative(WORK_ROOT, EXTRACTION_ROOT)}/ belong to no document in the manifest and were left exactly as they are: ` +
        namedFiles.join(', ') +
        (orphanedFiles.length > namedFiles.length ? `, and ${orphanedFiles.length - namedFiles.length} more` : '') +
        '. An authored image reading is one of these and nothing can regenerate it, so nothing here deletes them.',
    );
  }
}

/**
 * Step 8's walk: remove the knowledge graph's fields from every card. Raw JSON rather than
 * `loadCard`/`saveCard`, which keep undeclared keys and would write them straight back. An unreadable
 * card is skipped. Returns how many cards were written.
 */
export async function stripGraphFieldsFromCards(): Promise<number> {
  if (!existsSync(SUMMARIES)) return 0;
  const { walkCards } = await import('../knowledge/card/CardFiles');
  const retiredCardFields = [
    'entities',
    'declaredNoEntities',
    'entitiesNote',
    'entitiesNotePosition',
    'relations',
    'relationsTableWritten',
    'relationsNote',
  ];
  let strippedCount = 0;
  for await (const cardPath of walkCards(SUMMARIES)) {
    let card: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(readFileSync(cardPath, 'utf8'));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
      card = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    const presentFields = retiredCardFields.filter((field) => field in card);
    if (!presentFields.length) continue;
    for (const field of presentFields) delete card[field];
    writeFileSync(cardPath, `${JSON.stringify(card, null, 2)}\n`);
    strippedCount += 1;
  }
  return strippedCount;
}

/** Step 5b's walk: fill a single-source card's missing `language` from a confident sidecar detection. */
export async function backfillCardLanguagesFromSidecars(): Promise<number> {
  if (!existsSync(SUMMARIES)) return 0;
  const { walkCards } = await import('../knowledge/card/CardFiles');
  const { loadCard, saveCard } = await import('../knowledge/card/CardIo');
  const { readExtractionSidecar } = await import('../content/extraction/ExtractionMeta');
  let backfilledCount = 0;
  for await (const cardPath of walkCards(SUMMARIES)) {
    let card;
    try {
      card = await loadCard(cardPath);
    } catch {
      continue;
    }
    if (card.language || card.sources.length !== 1) continue;
    const sidecar = await readExtractionSidecar(card.sources[0]!);
    const detection = sidecar?.language;
    if (!detection?.confident || !detection.code) continue;
    card.language = detection.code;
    await saveCard(cardPath, card);
    backfilledCount++;
  }
  return backfilledCount;
}

// The fence of CLAUDE.md's tool-owned region; nothing outside it is ever read or touched.
export const MANAGED_REGION_START = '<!-- vkb:managed:start -->';
export const MANAGED_REGION_END = '<!-- vkb:managed:end -->';

/** The values this working directory's agent instructions are rendered with. */
function agentInstructionVariables(config: Record<string, unknown>): Record<string, string> {
  const stringValue = (key: string, fallback: string): string => {
    const value = config[key];
    return typeof value === 'string' && value.length ? value : fallback;
  };
  return {
    CORPUS_NAME:      stringValue('corpus_name', ''),
    DOCS_DIR:         stringValue('docs_dir', DEFAULTS.docs_dir),
    KB_DIR:           stringValue('kb_dir', DEFAULTS.kb_dir),
    OUTPUT_DIR:       stringValue('output_dir', DEFAULTS.output_dir),
    CONTENT_LANGUAGE: stringValue('content_language', DEFAULTS.content_language),
    GLOSSARY_FILE:    stringValue('glossary_file', DEFAULTS.glossary_file),
    SUMMARIES_DIR:    stringValue('summaries_dir', DEFAULTS.summaries_dir),
  };
}

/**
 * The agent instructions as the templates installed in this working directory render them. A file
 * equal to one was never hand-edited; a file that starts with one had sections appended.
 */
function renderInstalledInstructionTemplates(templatesDirectory: string, variables: Record<string, string>): string[] {
  return [AGENT_INSTRUCTIONS_TEMPLATE, LEGACY_AGENT_INSTRUCTIONS_TEMPLATE]
    .map((templateName) => join(templatesDirectory, templateName))
    .filter((templatePath) => existsSync(templatePath))
    .map((templatePath) => TemplateUtil.substituteTemplate(readFileSync(templatePath, 'utf8'), variables))
    // An empty template would prefix-match every file.
    .filter((render) => render.trim().length > 0);
}

function markerOffsets(content: string, marker: string): number[] {
  const offsets: number[] = [];
  for (let offset = content.indexOf(marker); offset >= 0; offset = content.indexOf(marker, offset + marker.length)) offsets.push(offset);
  return offsets;
}

/** A broken fence must not be reported as a hand-written file with no markers. */
type ManagedRegion =
  | { kind: 'absent' }
  | { kind: 'malformed'; problem: string }
  // `extraPairs` counts fences beyond the first, which is the only one rewritten.
  | { kind: 'present'; start: number; end: number; extraPairs: number };

function inspectManagedRegion(content: string): ManagedRegion {
  const startOffsets = markerOffsets(content, MANAGED_REGION_START);
  const endOffsets = markerOffsets(content, MANAGED_REGION_END);
  if (!startOffsets.length && !endOffsets.length) return { kind: 'absent' };
  if (!startOffsets.length) return { kind: 'malformed', problem: 'an end marker without a start marker' };
  if (!endOffsets.length) return { kind: 'malformed', problem: 'a start marker without an end marker' };
  if (endOffsets[0]! < startOffsets[0]!) return { kind: 'malformed', problem: 'the end marker comes before the start marker' };
  return {
    kind:       'present',
    start:      startOffsets[0]!,
    end:        endOffsets[0]! + MANAGED_REGION_END.length,
    extraPairs: Math.max(startOffsets.length, endOffsets.length) - 1,
  };
}

/** Swap the file's first fenced region for the current template's. */
function spliceManagedRegion(existingContent: string, existingRegion: { start: number; end: number }, freshRender: string): string | null {
  const freshRegion = inspectManagedRegion(freshRender);
  if (freshRegion.kind !== 'present') return null;
  return (
    existingContent.slice(0, existingRegion.start) +
    freshRender.slice(freshRegion.start, freshRegion.end) +
    existingContent.slice(existingRegion.end)
  );
}

/** Where a hand-written file goes: <name>.manual.md, or the first numbered variant still free. */
function freeManualBackupPath(filePath: string): string {
  const withoutExtension = filePath.replace(/\.md$/i, '');
  if (!existsSync(`${withoutExtension}.manual.md`)) return `${withoutExtension}.manual.md`;
  for (let attempt = 2; attempt <= 999; attempt++) {
    const candidate = `${withoutExtension}.manual.${attempt}.md`;
    if (!existsSync(candidate)) return candidate;
  }
  return `${withoutExtension}.manual.${Date.now()}.md`;
}

/**
 * Rewrite the region between the managed markers from the current template; everything outside it
 * is the corpus's own. A file without markers is replaced only when it is an untouched previous
 * render (appended sections carried over); otherwise it is moved aside as `<name>.manual.md` first.
 * A legacy AGENTS.md is migrated into CLAUDE.md the same way.
 */
function refreshAgentInstructions(config: Record<string, unknown>, previousInstructionRenders: string[], applied: string[]): void {
  const agentInstructionsPath = join(WORK_ROOT, AGENT_INSTRUCTIONS_BASENAME);
  const legacyAgentsPath = join(WORK_ROOT, LEGACY_AGENT_INSTRUCTIONS_BASENAME);
  const freshRender = TemplateUtil.substituteTemplate(
    readFileSync(join(TOOL_ROOT, 'templates', AGENT_INSTRUCTIONS_TEMPLATE), 'utf8'),
    agentInstructionVariables(config),
  );

  // AGENTS.md is authoritative when CLAUDE.md is absent or only the legacy import of it.
  const claudeIsLegacyImport =
    existsSync(agentInstructionsPath) && readFileSync(agentInstructionsPath, 'utf8').includes(LEGACY_AGENTS_IMPORT_LINE);
  const migratingFromAgents = existsSync(legacyAgentsPath) && (!existsSync(agentInstructionsPath) || claudeIsLegacyImport);
  const existingPath = migratingFromAgents ? legacyAgentsPath : existsSync(agentInstructionsPath) ? agentInstructionsPath : null;

  if (!existingPath) {
    writeFileSync(agentInstructionsPath, freshRender);
    applied.push(`created ${AGENT_INSTRUCTIONS_BASENAME} from the current template`);
  } else {
    const existingContent = readFileSync(existingPath, 'utf8');
    const region = inspectManagedRegion(existingContent);
    const merged = region.kind === 'present' ? spliceManagedRegion(existingContent, region, freshRender) : null;
    const previousRender = previousInstructionRenders.find((render) => existingContent.startsWith(render));

    let newContent: string;
    let whatHappened: string;
    if (merged !== null) {
      newContent = merged;
      whatHappened = 'tool-owned section refreshed from the current template (your own sections kept)';
    } else if (region.kind === 'malformed') {
      // Markers edited or truncated: keep the whole file as a backup and name the reason.
      const backupPath = freeManualBackupPath(existingPath);
      renameSync(existingPath, backupPath);
      newContent = freshRender;
      whatHappened =
        `its vkb:managed markers are malformed (${region.problem}), so vkb cannot tell which part it owns —` +
        ` the file is kept as ${basename(backupPath)} and replaced from the current template;` +
        ' copy anything still worth having into the "Local conventions" section of the new file';
    } else if (previousRender !== undefined) {
      // No markers but recognisably the previous render: what follows it was appended by hand.
      const appendedSections = existingContent.slice(previousRender.length);
      newContent = appendedSections.trim() ? freshRender.replace(/\n*$/, '\n') + appendedSections.replace(/^\n*/, '\n') : freshRender;
      whatHappened = appendedSections.trim()
        ? 'rewritten from the current template, with the sections you appended kept at the end'
        : 'rewritten from the current template (it had never been hand-edited)';
    } else {
      const backupPath = freeManualBackupPath(existingPath);
      renameSync(existingPath, backupPath);
      newContent = freshRender;
      whatHappened =
        `was hand-written (no vkb:managed markers), so it is kept as ${basename(backupPath)} —` +
        ' copy anything still worth having into the "Local conventions" section of the new file';
    }

    if (merged === null || merged !== existingContent || migratingFromAgents) {
      writeFileSync(agentInstructionsPath, newContent);
      applied.push(
        migratingFromAgents
          ? `${LEGACY_AGENT_INSTRUCTIONS_BASENAME} → ${AGENT_INSTRUCTIONS_BASENAME}: ${whatHappened}`
          : `${AGENT_INSTRUCTIONS_BASENAME}: ${whatHappened}`,
      );
    }
    // A leftover fenced region still claims to be tool-managed, so say it will never be refreshed.
    if (region.kind === 'present' && region.extraPairs > 0) {
      console.log(
        `Note: ${AGENT_INSTRUCTIONS_BASENAME} contains ${region.extraPairs} extra vkb:managed region(s). Only the first was refreshed —` +
          ' the others are stale copies of tool guidance that no `vkb update` will ever touch again. Delete them.',
      );
    }
    // The migrated content now lives in CLAUDE.md; a leftover AGENTS.md would be a stale duplicate.
    if (migratingFromAgents && existsSync(legacyAgentsPath)) {
      rmSync(legacyAgentsPath, { force: true });
      applied.push(`removed ${LEGACY_AGENT_INSTRUCTIONS_BASENAME} (its content is now in ${AGENT_INSTRUCTIONS_BASENAME})`);
    }
  }

  // An AGENTS.md beside a real CLAUDE.md is left alone, but said out loud: two instruction sets drift.
  if (!migratingFromAgents && existsSync(legacyAgentsPath)) {
    console.log(
      `Note: ${LEGACY_AGENT_INSTRUCTIONS_BASENAME} sits next to ${AGENT_INSTRUCTIONS_BASENAME} — left as is, and no longer refreshed by vkb.` +
        ` Move anything still worth having into the "Local conventions" section of ${AGENT_INSTRUCTIONS_BASENAME} and delete it.`,
    );
  }
}

// The folder names the pre-Output layout used when a key is absent from its config.
const LEGACY_DEFAULTS = {
  docs_dir:      'sources',
  kb_dir:        'kb',
  summaries_dir: 'summaries',
  overview_dirs: ['overviews'],
  glossary_file: 'glossary.md',
};

type MigrationOutcome = 'migrated' | 'declined' | 'aborted';

function readStringKey(config: Record<string, unknown>, key: keyof typeof LEGACY_DEFAULTS & string): string {
  const value = config[key];
  return typeof value === 'string' && value.length ? value : (LEGACY_DEFAULTS[key] as string);
}

/**
 * Offer to migrate a pre-Output working directory to the numbered layout: print the plan and act
 * only on an explicit "y". Every target is checked up front so it runs completely or not at all.
 */
export async function offerLegacyLayoutMigration(config: Record<string, unknown>): Promise<MigrationOutcome> {
  const legacyDocsDir = readStringKey(config, 'docs_dir');
  const legacyKbDir = readStringKey(config, 'kb_dir');
  const legacySummariesDir = readStringKey(config, 'summaries_dir');
  const legacyGlossaryFile = readStringKey(config, 'glossary_file');
  const legacyOverviewDirs = Array.isArray(config['overview_dirs'])
    ? (config['overview_dirs'] as string[]).filter((entry) => typeof entry === 'string' && entry.length)
    : LEGACY_DEFAULTS.overview_dirs;

  const oldDocsPath = join(WORK_ROOT, legacyDocsDir);
  const newDocsPath = join(WORK_ROOT, DEFAULTS.docs_dir);
  const oldKbPath = join(WORK_ROOT, legacyKbDir);
  const newKbPath = join(WORK_ROOT, DEFAULTS.kb_dir);
  const outputPath = join(WORK_ROOT, DEFAULTS.output_dir);

  const renameDocs = legacyDocsDir !== DEFAULTS.docs_dir && existsSync(oldDocsPath);
  const renameKb = legacyKbDir !== DEFAULTS.kb_dir && existsSync(oldKbPath);

  const blockers: string[] = [];
  if (renameDocs && existsSync(newDocsPath)) blockers.push(`${DEFAULTS.docs_dir}/ already exists — cannot rename ${legacyDocsDir}/ onto it`);
  if (renameKb && existsSync(newKbPath)) blockers.push(`${DEFAULTS.kb_dir}/ already exists — cannot rename ${legacyKbDir}/ onto it`);

  // Inventory the moves while everything is still at its old path.
  const overviewMoves: { fromDirectory: string; names: string[] }[] = [];
  for (const overviewDirectory of legacyOverviewDirs) {
    const overviewPath = join(oldKbPath, overviewDirectory);
    if (!existsSync(overviewPath)) continue;
    overviewMoves.push({ fromDirectory: overviewDirectory, names: readdirSync(overviewPath) });
  }
  const synthesisFileNames = existsSync(oldKbPath)
    ? readdirSync(oldKbPath, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md') && entry.name !== KNOWLEDGE_BASE_INDEX_BASENAME && entry.name !== legacyGlossaryFile)
      .map((entry) => entry.name)
    : [];
  const movedNameCounts = new Map<string, number>();
  for (const name of [...overviewMoves.flatMap((move) => move.names), ...synthesisFileNames]) {
    movedNameCounts.set(name, (movedNameCounts.get(name) ?? 0) + 1);
    if (existsSync(join(outputPath, name))) blockers.push(`${DEFAULTS.output_dir}/${name} already exists`);
  }
  for (const [name, count] of movedNameCounts) {
    if (count > 1) blockers.push(`"${name}" would be moved into ${DEFAULTS.output_dir}/ from ${count} places — rename one first`);
  }
  if (blockers.length) {
    console.error('Cannot migrate this working directory to the new layout:');
    for (const blocker of blockers) console.error(`  ✘ ${blocker}`);
    return 'aborted';
  }

  console.log('\x1b[1mThis working directory uses the old layout.\x1b[0m Proposed migration:');
  if (renameDocs) console.log(`  • rename ${legacyDocsDir}/ → ${DEFAULTS.docs_dir}/`);
  if (renameKb) console.log(`  • rename ${legacyKbDir}/ → ${DEFAULTS.kb_dir}/`);
  console.log(`  • create ${DEFAULTS.output_dir}/ (no prescribed structure; organise it however suits the work)`);
  for (const move of overviewMoves) {
    console.log(`  • move ${legacyKbDir}/${move.fromDirectory}/ (${move.names.length} item(s)) → ${DEFAULTS.output_dir}/`);
  }
  for (const name of synthesisFileNames) console.log(`  • move ${legacyKbDir}/${name} → ${DEFAULTS.output_dir}/${name}`);
  console.log('  • config: docs_dir/kb_dir renamed, output_dir added, overview_dirs + synthesis_files removed');
  console.log('  • .gitignore: old-path entries replaced with the new ones');
  console.log(`  • ${AGENT_INSTRUCTIONS_BASENAME}: the tool-owned instructions are refreshed; anything you added is kept`);

  const asker = await makeAsker();
  const answer = await asker.ask('Apply this migration', 'n');
  asker.close();
  if (!/^y/i.test(answer)) {
    console.log('Migration skipped — the layout is unchanged. Run `vkb update` again to migrate later.');
    console.log('  Skipped by that answer:');
    if (renameDocs) console.log(`    ✘ rename ${legacyDocsDir}/ → ${DEFAULTS.docs_dir}/`);
    if (renameKb) console.log(`    ✘ rename ${legacyKbDir}/ → ${DEFAULTS.kb_dir}/`);
    console.log(`    ✘ create ${DEFAULTS.output_dir}/ and the output_dir config key`);
    console.log(
      `  The rest of the update still runs, including the ${AGENT_INSTRUCTIONS_BASENAME} refresh. It is rendered with this` +
        `\n  directory's actual folder names, but it does describe ${DEFAULTS.output_dir}/ — the folder the migration would` +
        '\n  have created — so treat that section as "once you migrate".\n',
    );
    return 'declined';
  }

  // Renames first, then everything else against the renamed paths.
  if (renameDocs) renameSync(oldDocsPath, newDocsPath);
  if (renameKb) renameSync(oldKbPath, newKbPath);
  const migratedKbPath = renameKb || legacyKbDir === DEFAULTS.kb_dir ? newKbPath : oldKbPath;
  mkdirSync(outputPath, { recursive: true });
  for (const move of overviewMoves) {
    const fromPath = join(migratedKbPath, move.fromDirectory);
    for (const name of move.names) renameSync(join(fromPath, name), join(outputPath, name));
    if (!readdirSync(fromPath).length) rmSync(fromPath, { recursive: true, force: true });
  }
  for (const name of synthesisFileNames) renameSync(join(migratedKbPath, name), join(outputPath, name));

  config['docs_dir'] = DEFAULTS.docs_dir;
  config['kb_dir'] = DEFAULTS.kb_dir;
  config['output_dir'] = DEFAULTS.output_dir;
  delete config['overview_dirs'];
  delete config['synthesis_files'];
  writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n');

  // .gitignore: drop the old-path entries; step 3 appends the new ones.
  const gitignorePath = join(WORK_ROOT, '.gitignore');
  if (existsSync(gitignorePath)) {
    const staleEntries = new Set([
      `${legacyDocsDir}/`,
      `${legacyKbDir}/${basename(EXTRACTION_ROOT)}/`,
      `${legacyKbDir}/index/`,
      `${legacyKbDir}/${DASHBOARD_BASENAME}`,
    ]);
    const keptLines = readFileSync(gitignorePath, 'utf8')
      .split('\n')
      .filter((line) => !staleEntries.has(line.trim()));
    writeFileSync(gitignorePath, keptLines.join('\n'));
  }

  // Refreshed here because this is the last moment the old folder names, which the untouched-render
  // comparison needs, are known.
  const migrationMessages: string[] = [];
  refreshAgentInstructions(
    config,
    renderInstalledInstructionTemplates(join(WORK_ROOT, '.vkb', 'templates'), {
      ...agentInstructionVariables(config),
      DOCS_DIR:      legacyDocsDir,
      KB_DIR:        legacyKbDir,
      GLOSSARY_FILE: legacyGlossaryFile,
      SUMMARIES_DIR: legacySummariesDir,
    }),
    migrationMessages,
  );
  for (const message of migrationMessages) console.log(`  • ${message}`);

  console.log('Layout migrated. Finishing the update…\n');
  return 'migrated';
}
