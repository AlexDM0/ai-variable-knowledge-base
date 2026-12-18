import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync
} from 'fs';
import { homedir }                  from 'os';
import { basename, join }           from 'path';
import { DEFAULTS, type VkbConfig } from '../constants/CorpusDefaults';
import {
  AGENT_INSTRUCTIONS_BASENAME,
  AGENT_INSTRUCTIONS_TEMPLATE,
  KNOWLEDGE_BASE_INDEX_BASENAME,
  ORGCHARTS_DIRECTORY_BASENAME,
} from '../constants/WorkingDirectoryFiles';
import {
  EMBEDDING_MODELS,
  findEmbeddingTool,
  installedModelFileSize,
  type EmbeddingModelId,
} from '../content/Embedding';
import { readPrivateConfig, writePrivateSourceRoot }             from '../corpus/Source';
import { resolvePath, writeConfig }                              from '../platform/CorpusConfig';
import { setupScriptCommand }                                    from '../platform/Platform';
import { deriveProjectId }                                       from '../platform/ProjectId';
import { makeAsker, type Asker }                                 from '../platform/Prompt';
import { TOOL_ROOT }                                             from '../platform/ToolRoot';
import { GENERATED_HEADER }                                      from '../publish/catalog/KbIndex';
import { TemplateUtil }                                          from '../utils/TemplateUtil';
import { CardReadDenyRules }                                     from './CardReadDenyRules';
import { installSkillIntoWorkingDirectory, SKILL_INSTALL_PATHS } from './SkillInstallation';

/**
 * The extraction directory's name. Spelled here rather than asked of lib/platform/ExtractionLayout.ts,
 * which resolves against this process's working directory; the scaffold writes into one being created.
 */
export const EXTRACTION_DIRECTORY_BASENAME = '_extracted';

export interface WorkingDirectoryScaffold {
  config:           VkbConfig;
  projectId:        string;
  knowledgeBaseDir: string;
}

/**
 * Everything `vkb init` writes into a working directory once the questions are answered, shared with
 * `vkb fixture new` so a fixture is a real working directory. The source registration is left to the
 * caller.
 */
export function scaffoldWorkingDirectory(options: { workRoot: string; corpusName: string; configOverrides?: Partial<VkbConfig> }): WorkingDirectoryScaffold {
  const { workRoot, corpusName } = options;
  const docsDir = options.configOverrides?.docs_dir ?? DEFAULTS.docs_dir;
  const projectId = options.configOverrides?.project_id ?? deriveProjectId(workRoot);
  const config: VkbConfig = {
    corpus_name:          corpusName,
    // A starting point; the Claude session sets the real one with `vkb config set content_language`.
    content_language:     'en',
    project_id:           projectId,
    docs_dir:             docsDir,
    kb_dir:               DEFAULTS.kb_dir,
    output_dir:           DEFAULTS.output_dir,
    summaries_dir:        DEFAULTS.summaries_dir,
    glossary_file:        DEFAULTS.glossary_file,
    confidential_markers: DEFAULTS.confidential_markers,
    // Written out at its default so the key is discoverable in the config file.
    render_converter:     DEFAULTS.render_converter,
    render_dpi:           DEFAULTS.render_dpi,
    ...options.configOverrides,
  };

  const knowledgeBaseDir = join(workRoot, config.kb_dir!);
  // The output directory has no prescribed structure; its subfolders are created on demand.
  for (const directory of [
    join(workRoot, docsDir),
    join(knowledgeBaseDir, config.summaries_dir!),
    join(knowledgeBaseDir, EXTRACTION_DIRECTORY_BASENAME),
    join(knowledgeBaseDir, 'index'),
    join(workRoot, config.output_dir!),
  ]) {
    mkdirSync(directory, { recursive: true });
  }

  writeConfig(workRoot, config);
  // Reference copies of the templates. There is no card template: the card guide lives in skill/card-guide.md.
  cpSync(join(TOOL_ROOT, 'templates'), join(workRoot, '.vkb', 'templates'), { recursive: true });

  const templateVariables = {
    CORPUS_NAME:      corpusName,
    DOCS_DIR:         docsDir,
    KB_DIR:           config.kb_dir!,
    OUTPUT_DIR:       config.output_dir!,
    CONTENT_LANGUAGE: config.content_language!,
    GLOSSARY_FILE:    config.glossary_file!,
    SUMMARIES_DIR:    config.summaries_dir!,
  };
  const agentInstructionsFile = join(workRoot, AGENT_INSTRUCTIONS_BASENAME);
  if (!existsSync(agentInstructionsFile)) {
    writeFileSync(agentInstructionsFile, TemplateUtil.substituteTemplate(readFileSync(join(TOOL_ROOT, 'templates', AGENT_INSTRUCTIONS_TEMPLATE), 'utf8'), templateVariables));
  } else {
    console.log(`${AGENT_INSTRUCTIONS_BASENAME} already exists — left untouched (template: .vkb/templates/${AGENT_INSTRUCTIONS_TEMPLATE}).`);
  }

  // KB skeletons, only if absent. INDEX.md is a placeholder until the first sync generates it.
  const indexFile = join(knowledgeBaseDir, KNOWLEDGE_BASE_INDEX_BASENAME);
  if (!existsSync(indexFile)) writeFileSync(indexFile, `# ${corpusName} — index\n\n${GENERATED_HEADER}\n`);
  const glossaryFile = join(knowledgeBaseDir, config.glossary_file!);
  if (!existsSync(glossaryFile)) writeFileSync(glossaryFile, `# ${corpusName} — glossary\n\n| Abbreviation | Meaning | Context |\n|---|---|---|\n`);

  // Keep the working copy, local config and every derived artifact carrying corpus text out of
  // version control; only human-authored artifacts are tracked.
  const gitignorePath = join(workRoot, '.gitignore');
  if (!existsSync(gitignorePath)) {
    writeFileSync(
      gitignorePath,
      [
        '.vkb/config.json',
        '.vkb/process-batch.workflow.js',
        '.vkb/batches/',
        `${docsDir}/`,
        `${config.kb_dir}/${EXTRACTION_DIRECTORY_BASENAME}/`,
        `${config.kb_dir}/index/`,
        `${config.kb_dir}/${ORGCHARTS_DIRECTORY_BASENAME}/`,
        '.vkb/libreoffice-profile/',
        ...SKILL_INSTALL_PATHS,
        // `vkb glossary add`'s lock and temp file, which a killed agent can leave behind.
        `${config.kb_dir}/${config.glossary_file}.lock`,
        `${config.kb_dir}/${config.glossary_file}.*.tmp`,
        '.venv/',
        '.DS_Store',
        '',
      ].join('\n'),
    );
  }

  return { config, projectId, knowledgeBaseDir };
}

/**
 * Merge the deny rules that keep an agent's file tools out of card prose into `.claude/settings.json`.
 * Kept out of `scaffoldWorkingDirectory`, which is synchronous and shared with `vkb fixture new`.
 */
export async function denyAgentFileAccessToCards(workRoot: string, scaffold: WorkingDirectoryScaffold) {
  return CardReadDenyRules.install({
    workRoot,
    knowledgeBaseDirectory: scaffold.knowledgeBaseDir,
    summariesDirectory:     join(scaffold.knowledgeBaseDir, scaffold.config.summaries_dir!),
  });
}

/** The model `vkb init` offers and `setup.sh` offers to download: one id, so both offer the same. */
export const DEFAULT_DENSE_RETRIEVAL_MODEL_ID: EmbeddingModelId = 'qwen3-embedding-0.6b';

export interface DenseRetrievalCapability {
  embeddingToolFound:    boolean;
  defaultModelInstalled: boolean;
}

/** Read after `setup.sh` has run, since setup may have just installed either. */
export function readDenseRetrievalCapability(): DenseRetrievalCapability {
  return {
    embeddingToolFound:    findEmbeddingTool() !== null,
    defaultModelInstalled: installedModelFileSize(EMBEDDING_MODELS[DEFAULT_DENSE_RETRIEVAL_MODEL_ID]) !== null,
  };
}

/**
 * `vkb init`'s dense-retrieval question; returns the model id to configure, or null. Asked only when
 * `llama-server` and the model are both already present — otherwise a one-line pointer is printed.
 */
export async function askDenseRetrievalOptIn(asker: Asker, capability: DenseRetrievalCapability): Promise<EmbeddingModelId | null> {
  if (!capability.embeddingToolFound || !capability.defaultModelInstalled) {
    console.log(
      'Dense retrieval is off for this corpus — install llama.cpp and run `vkb embed install`, then '
      + `\`vkb config set embedding_model ${DEFAULT_DENSE_RETRIEVAL_MODEL_ID} && vkb index\`.`,
    );
    return null;
  }
  // `[y/N]` is in the question, not the default slot: that slot is echoed as the answer, and "y/N" starts with a y.
  const answer = await asker.ask('Enable dense retrieval for this corpus (fused into every vkb search and vkb coverage)? [y/N]');
  return /^y/i.test(answer) ? DEFAULT_DENSE_RETRIEVAL_MODEL_ID : null;
}

/**
 * `vkb init`'s labelling question, always asked. A yes labels between the copy and the extraction,
 * the one moment an exclusion costs nothing.
 */
export async function askLabelBeforeProcessing(asker: Asker): Promise<boolean> {
  // `[y/N]` is in the question for the same reason as in the dense one.
  const answer = await asker.ask('Label documents before processing (mark folders or documents as ignored or data on the Labels tab of vkb open, then continue)? [y/N]');
  return /^y/i.test(answer);
}

/** How `runFirstProcessingPass` reaches vkb; a parameter so the spec can watch what it runs. */
export type VkbSubcommandRunner = (workRoot: string, commandArguments: string[]) => Promise<number>;

export interface FirstProcessingPassFailure {
  step:    'copy' | 'label' | 'sync';
  message: string;
}

/** 128 + SIGINT: `vkb open` stopped by Ctrl-C. */
const INTERRUPTED_EXIT_CODE = 130;

/**
 * What failed, the working directory's state, and the commands that finish the job — re-running
 * `vkb init` is the wrong advice once the source is copied.
 */
function labellingFailureMessage(workRoot: string, exitCode: number): string {
  return [
    `Labelling stopped: \`vkb open\` exited with code ${exitCode} — its reason is above.`,
    'The source is copied, and nothing has been extracted, carded or indexed yet. To continue:',
    '  1. fix what `vkb open` named (if it says the page\'s dependencies are not installed, run `bun install` in the vkb checkout);',
    `  2. in ${workRoot}, run \`vkb open\`, label on its Labels tab, commit, and press Stop server — or skip labelling;`,
    '  3. then run `vkb sync` there to process the corpus.',
  ].join('\n');
}

/**
 * `vkb init`'s processing: the full sync, or — when labelling first — `vkb sync --mirror-only`, a
 * `vkb open` labelling session run as a child, then the full sync, so labels are in force before
 * anything is extracted. A failure is returned, not exited on, so a test can drive it.
 */
export async function runFirstProcessingPass(options: {
  workRoot:              string;
  labelBeforeProcessing: boolean;
  runVkbSubcommand?:     VkbSubcommandRunner;
}): Promise<FirstProcessingPassFailure | null> {
  const { workRoot, labelBeforeProcessing } = options;
  const runVkbSubcommand = options.runVkbSubcommand ?? runVkbCommand;

  if (labelBeforeProcessing) {
    console.log('\n\x1b[1mCopying the source…\x1b[0m');
    if ((await runVkbSubcommand(workRoot, ['sync', '--mirror-only'])) !== 0) {
      return { step: 'copy', message: 'Copying the source failed — fix the above and run `vkb sync` again.' };
    }
    console.log('\n\x1b[1mLabelling — mark what to ignore on the Labels tab and commit, then press Stop server in the Operations panel to continue\x1b[0m');
    const leaveTheInterruptToTheLabelSession = () => {};
    process.on('SIGINT', leaveTheInterruptToTheLabelSession);
    let labellingExitCode: number;
    try {
      labellingExitCode = await runVkbSubcommand(workRoot, ['open']);
    } finally {
      process.off('SIGINT', leaveTheInterruptToTheLabelSession);
    }
    // Ctrl-C reaches the whole process group, so `vkb open` exits 130 and this process must survive
    // to run the sync: hence 130 is a normal end, and the no-op SIGINT handler around the child only.
    if (labellingExitCode !== 0 && labellingExitCode !== INTERRUPTED_EXIT_CODE) {
      return { step: 'label', message: labellingFailureMessage(workRoot, labellingExitCode) };
    }
  }

  console.log('\n\x1b[1mFirst sync…\x1b[0m');
  if ((await runVkbSubcommand(workRoot, ['sync'])) !== 0) {
    return { step: 'sync', message: 'The first sync failed — fix the above and run `vkb sync` again.' };
  }
  return null;
}

export async function runInit(): Promise<void> {
  console.log('\n\x1b[1mvkb init\x1b[0m — set up a variable knowledge base.\n');

  if (!process.stdin.isTTY) {
    console.error('(no TTY detected — reading answers from stdin)');
  }

  const asker = await makeAsker();

  // 1. Paths and metadata.
  const workRoot = resolvePath(await asker.ask('Working directory (holds the copy + knowledge base)', process.cwd()));
  // Checked before the overwrite prompt: `init` writes a single folder source as the whole list, so
  // a corpus with other sources would lose them (the next sync marking their documents deleted).
  const existingSources = readPrivateConfig(deriveProjectId(workRoot))?.sources ?? [];
  const existingFolderSources = existingSources.filter((source) => source.kind === 'folder');
  const existingOrgchartSources = existingSources.filter((source) => source.kind === 'orgchart');
  if (existingFolderSources.length > 1 || existingFolderSources.some((source) => source.mount !== '') || existingOrgchartSources.length > 0) {
    console.error(
      `\nThis working directory already draws from ${existingSources.length} source(s), mounted at: ` +
        `${existingSources.map((source) => `${source.mount || '(copy root)'}/${source.kind === 'orgchart' ? ' (org chart)' : ''}`).join(', ')}.`,
    );
    console.error('`vkb init` configures a single folder source, so continuing would drop the others: the next');
    console.error('sync would mark every document of a dropped folder deleted, and a dropped org chart would be detached.');
    console.error('\nUse `vkb source list` / `add` / `remove` to change the sources, or `vkb config set` for settings.');
    asker.close();
    process.exit(1);
  }
  if (existsSync(join(workRoot, '.vkb', 'config.json'))) {
    const overwriteAnswer = await asker.ask(`A vkb config already exists at ${workRoot}. Overwrite`, 'n');
    if (!/^y/i.test(overwriteAnswer)) {
      console.log('Aborted.');
      asker.close();
      return;
    }
  }
  // Keep asking until the source is an existing directory.
  let sourceRoot = '';
  for (let attempt = 0; !sourceRoot; attempt++) {
    const sourceInput = await asker.ask('Source directory to index (required)', '');
    const candidate = sourceInput ? resolvePath(sourceInput) : '';
    if (candidate && existsSync(candidate)) {
      sourceRoot = candidate;
    } else if (attempt >= 2 || !process.stdin.isTTY) {
      console.error(candidate ? `\n${candidate} does not exist — aborting.` : '\nNo source directory given — aborting.');
      asker.close();
      process.exit(1);
    } else {
      console.log(`  \x1b[33m•\x1b[0m ${candidate ? `${candidate} does not exist.` : 'A source directory is required.'}`);
    }
  }
  const corpusName = await asker.ask('Corpus name', basename(sourceRoot) || 'corpus');
  asker.close();

  // 2. Tooling: setup.sh offers installs and exits non-zero if a required one is declined.
  console.log('\n\x1b[1mChecking tooling…\x1b[0m');
  const setupProcess = Bun.spawn(setupScriptCommand(TOOL_ROOT, { fromInit: true }), { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' });
  if ((await setupProcess.exited) !== 0) {
    console.error('\nTooling setup did not complete — fix the above and try again.');
    process.exit(1);
  }

  // 2b. Dense retrieval, asked after setup (which may have installed it) and before the scaffold
  //     writes the config.
  const embeddingModelId = await askDenseRetrievalOptIn(asker, readDenseRetrievalCapability());
  const labelBeforeProcessing = await askLabelBeforeProcessing(asker);
  asker.close();

  // 3. Scaffold. The copy directory is named neutrally: nothing may reveal where the source lives.
  const scaffold = scaffoldWorkingDirectory({
    workRoot,
    corpusName,
    ...(embeddingModelId ? { configOverrides: { embedding_model: embeddingModelId } } : {}),
  });
  const { config, projectId } = scaffold;
  const cardAccessReport = CardReadDenyRules.describe(await denyAgentFileAccessToCards(workRoot, scaffold));
  const skillInstallation = installSkillIntoWorkingDirectory({ workRoot, homeDirectory: homedir() });
  const docsDir = config.docs_dir!;
  // The source path stays outside the working directory.
  const privateConfigPath = writePrivateSourceRoot(projectId, workRoot, sourceRoot);

  console.log(`\n\x1b[1mWorking directory ready.\x1b[0m  ${workRoot}`);
  console.log('  • config:       .vkb/config.json');
  console.log(`  • working copy: ${docsDir}/  (mirror of the source)`);
  console.log(`  • knowledge:    ${config.kb_dir}/  (summaries, ${EXTRACTION_DIRECTORY_BASENAME}, index, glossary)`);
  console.log(`  • output:       ${config.output_dir}/  (documents written for you; organise it however suits the work)`);
  console.log(`  • source:       ${sourceRoot}`);
  console.log(`                  stored in ${privateConfigPath}, outside the working directory`);
  if (cardAccessReport.change) console.log(`  • ${cardAccessReport.change}`);
  if (cardAccessReport.notice) console.warn(`  ! ${cardAccessReport.notice}`);
  for (const change of skillInstallation.applied) console.log(`  • ${change}`);
  for (const notice of skillInstallation.notices) console.warn(`  ! ${notice}`);

  // 4. First processing pass, then report.
  const firstPassFailure = await runFirstProcessingPass({ workRoot, labelBeforeProcessing });
  if (firstPassFailure) {
    console.error(`\n${firstPassFailure.message}`);
    process.exit(1);
  }
  console.log('\n\x1b[1mStatus\x1b[0m');
  await runVkbCommand(workRoot, ['status']);
  console.log('\n\x1b[1mDocuments to process\x1b[0m');
  await runVkbCommand(workRoot, ['new']);

  console.log(`\n\x1b[1mDone.\x1b[0m  Next: open a Claude session in ${workRoot} and process what is listed above.`);
}

/** Run a vkb subcommand as a child process, so it reads the config just written. */
async function runVkbCommand(workRoot: string, args: string[]): Promise<number> {
  const child = Bun.spawn([process.execPath, join(TOOL_ROOT, 'vkb.ts'), ...args], {
    cwd:    workRoot,
    stdin:  'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  return await child.exited;
}
