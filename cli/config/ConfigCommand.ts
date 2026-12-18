import { readFileSync } from 'fs';
import { CONFIG }       from '../../lib/Config';
import {
  DEFAULTS,
  PICTURE_COVERAGE_FLOOR_RANGE,
  RENDER_DPI_RANGE,
  type VkbConfig
} from '../../lib/constants/CorpusDefaults';
import { LANGUAGE_CODES } from '../../lib/content/language/Language';
import {
  CONFIG_FILE,
  CORPUS_CONFIG,
  requireConfig,
  statesAUsableValue
} from '../../lib/platform/Paths';
import {
  OperationRefusal,
  type ConfigKeyView,
  type ConfigValue,
  type ConfigView,
  type SetConfigResponse
} from '../../lib/ui/Contracts';
import type { ArgumentParser } from '../arguments/ArgumentParser';

/**
 * `vkb config set-source <path>` and `vkb config set source_root <path>`. Written to the private
 * per-project file, not `.vkb/config.json`, after the mirror plan is validated.
 */
async function pointThisCorpusAtOneSource(sourcePath: string): Promise<void> {
  const { setSourceRoot } = await import('../../lib/corpus/SourcePlan');
  await setSourceRoot(sourcePath);
}

/**
 * Why an `embedding_model` value names no model, or null when it names one. Checked here because a
 * wrong id leaves the corpus with no usable dense store and nothing that says why.
 */
async function unknownEmbeddingModelRefusal(value: string): Promise<string | null> {
  const { EMBEDDING_MODEL_IDS } = await import('../../lib/content/Embedding');
  if (value === 'none' || (EMBEDDING_MODEL_IDS as readonly string[]).includes(value)) return null;
  return `Unknown embedding model: "${value}".\n` +
    `Available: none, ${EMBEDDING_MODEL_IDS.join(', ')}\n` +
    '  "none" turns dense retrieval off; any other value needs `vkb embed install <model>` first.';
}

type ConfigFileKeyTheRouteSets = Exclude<keyof VkbConfig, 'project_id'>;

interface ConfigKeyRule {
  /** The rule the key is held to, as a sentence for the page to show beside it. */
  constraint:           string;
  /** Where a running process read this key once, so a new value on disk does not reach it; null if re-read. */
  readOnceAtModuleLoad: string | null;
}

/**
 * Every settable key, and where a long-lived process (`vkb open`) keeps reading its old value.
 * `CORPUS_CONFIG` is read once at module load, so today every key needs a restart.
 */
const CONFIG_KEY_RULES: Readonly<Record<ConfigFileKeyTheRouteSets, ConfigKeyRule>> = {
  corpus_name: {
    constraint:           'Any text. Empty is a corpus with no name.',
    readOnceAtModuleLoad: '`CORPUS_CONFIG` — the session header, `INDEX.md`\'s heading and `vkb status` all read it there',
  },
  content_language: {
    constraint:           `A language vkb has a pack for: ${LANGUAGE_CODES.join(', ')}. It decides the stopwords, the card vocabulary and how the index tokenizes.`,
    readOnceAtModuleLoad: '`CORPUS_CONFIG`, and `CORPUS_STOPWORDS` in `lib/content/extraction/Text.ts`, which is computed from it at module load',
  },
  docs_dir: {
    constraint:           'A folder inside the working directory: a relative path, no ".." and nothing absolute.',
    readOnceAtModuleLoad: '`DOCS` in `lib/platform/Paths.ts`, joined at module load — every document path the process resolves',
  },
  kb_dir: {
    constraint:           'A folder inside the working directory: a relative path, no ".." and nothing absolute.',
    readOnceAtModuleLoad: '`KB` in `lib/platform/Paths.ts` and every path derived from it at module load — cards, extractions, the index',
  },
  output_dir: {
    constraint:           'A folder inside the working directory: a relative path, no ".." and nothing absolute.',
    readOnceAtModuleLoad: '`OUTPUT` in `lib/platform/Paths.ts`, joined at module load',
  },
  summaries_dir: {
    constraint:           'A folder inside the knowledge-base folder: a relative path, no ".." and nothing absolute.',
    readOnceAtModuleLoad: '`SUMMARIES` in `lib/platform/Paths.ts`, joined at module load — where every card is read and written',
  },
  glossary_file: {
    constraint:           'A file inside the knowledge-base folder: a relative path, no ".." and nothing absolute.',
    readOnceAtModuleLoad: '`GLOSSARY_FILE` in `lib/platform/Paths.ts`, joined at module load',
  },
  card_source_labels: {
    constraint:           'A comma-separated list of the "Source" labels a Markdown card was recognised by. Accepted and read by nothing: every card is JSON.',
    readOnceAtModuleLoad: '`CORPUS_CONFIG`, where nothing reads it: every card is JSON',
  },
  confidential_markers: {
    constraint:           'A comma-separated list of filename fragments that mark a document as confidential.',
    readOnceAtModuleLoad: '`CORPUS_CONFIG`, read by the card scaffolder in `lib/knowledge/card/Card.ts`',
  },
  render_converter: {
    // Restates the unexported `CONVERTER_PINS` in `lib/content/Render.ts`.
    constraint:           '"auto", or one converter to pin: powerpoint, keynote, word or soffice.',
    readOnceAtModuleLoad: '`CORPUS_CONFIG`, read by `lib/content/Render.ts` on every render',
  },
  render_dpi: {
    constraint:           `A whole number of dots per inch, from ${RENDER_DPI_RANGE.lowest} to ${RENDER_DPI_RANGE.highest}.`,
    readOnceAtModuleLoad: '`CORPUS_CONFIG`, read by `lib/content/Render.ts` on every render',
  },
  embedding_model: {
    // Completed with the model ids in `configView`.
    constraint:           '"none", or a model vkb has, installed with `vkb embed install`.',
    readOnceAtModuleLoad: '`CORPUS_CONFIG`, read by the dense stage, the hybrid search and the notices — and the model `vkb open` loaded when it started',
  },
  picture_coverage_floor: {
    constraint:
      `A share of a unit's area, ${PICTURE_COVERAGE_FLOOR_RANGE.lowest} to ${PICTURE_COVERAGE_FLOOR_RANGE.highest}: the smallest a picture may be `
      + 'and still be offered for describing. 0 offers every picture that has a record.',
    readOnceAtModuleLoad:
      '`configuredPictureCoverageFloor` in `lib/platform/Paths.ts`, which range-checks `CORPUS_CONFIG` once per process '
      + '— the extraction pass\'s crops and `vkb new`\'s picture lists both read it there',
  },
};

function ruleFor(key: string): ConfigKeyRule | null {
  return (CONFIG_KEY_RULES as Readonly<Record<string, ConfigKeyRule>>)[key] ?? null;
}

function restartRequiredFor(key: string): boolean {
  return ruleFor(key)?.readOnceAtModuleLoad !== null;
}

/** `.vkb/config.json` as it stands on disk now; an unreadable file reads as empty, so every key shows its default. */
function configFileAsItStandsNow(): Readonly<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The keys `POST /api/config` sets: every settable key but `source_root`, which the Sources tab owns. */
async function keysThisRouteSets(): Promise<string[]> {
  const { SETTABLE_CONFIG_KEYS } = await import('../../lib/platform/CorpusConfig');
  return SETTABLE_CONFIG_KEYS.filter((key) => key !== 'source_root' && ruleFor(key) !== null);
}

/**
 * Every settable key and its value for the Config tab: the stated value when usable, else the default,
 * else null. `source_root` is not offered and `project_id` is not settable.
 */
export async function configView(): Promise<ConfigView> {
  const { EMBEDDING_MODEL_IDS } = await import('../../lib/content/Embedding');
  const config = configFileAsItStandsNow();
  const keys: ConfigKeyView[] = [];
  for (const key of await keysThisRouteSets()) {
    const rule = ruleFor(key);
    if (rule === null) continue;
    const value: ConfigValue = statesAUsableValue(config, key)
      ? (config[key] as ConfigValue)
      : ((DEFAULTS as Readonly<Record<string, ConfigValue>>)[key] ?? null);
    const constraint = key === 'embedding_model' ? `"none", or one of ${EMBEDDING_MODEL_IDS.join(', ')} — installed with \`vkb embed install\`.` : rule.constraint;
    keys.push({ key, value, constraint });
  }
  return { keys };
}

/** `vkb config set <key> <value>` for one key, refusing by throwing `OperationRefusal`; a refusal writes nothing. */
export async function setConfigKey(key: string, value: string): Promise<SetConfigResponse> {
  if (key === 'source_root') throw new OperationRefusal(400, 'source_root is not set here: sources are added and removed in the Sources tab.');
  const settableKeys = await keysThisRouteSets();
  if (!settableKeys.includes(key)) throw new OperationRefusal(400, `Unknown config key: ${key}\nSettable keys: ${settableKeys.join(', ')}`);
  if (key === 'embedding_model') {
    const refusal = await unknownEmbeddingModelRefusal(value);
    if (refusal) throw new OperationRefusal(400, refusal);
  }
  const { ConfigValueRefusal, writeConfigValue } = await import('../../lib/platform/CorpusConfig');
  try {
    return { key, value: await writeConfigValue(key, value), restartRequired: restartRequiredFor(key) };
  } catch (error) {
    if (error instanceof ConfigValueRefusal) throw new OperationRefusal(400, error.message);
    throw error;
  }
}

/** Shell completion. Never calls `requireConfig()`: it is installed per machine, often before any working directory exists. */
export async function completionCommand(commandArguments: ArgumentParser): Promise<void> {
  const { positionals, rejectExtraPositionals } = commandArguments;
  const {
    SUPPORTED_COMPLETION_SHELLS, completionScriptFor, detectShell, installShellCompletion, isSupportedCompletionShell
  } =
    await import('../../lib/tooling/Completion');
  const usage =
    `Usage: vkb completion <${SUPPORTED_COMPLETION_SHELLS.join('|')}>       print the script\n` +
    '       vkb completion install [<shell>]  write it and source it from your shell rc file';
  const [subcommand, shellArgument] = positionals();

  if (subcommand === 'install') {
    rejectExtraPositionals(2, 'vkb completion install [<shell>]');
    const shell = shellArgument ?? detectShell();
    if (!shell || !isSupportedCompletionShell(shell)) {
      console.error(
        shellArgument
          ? `Completion is not available for "${shellArgument}" — supported: ${SUPPORTED_COMPLETION_SHELLS.join(', ')}.`
          : `Cannot tell which shell to install for ($SHELL is ${CONFIG.loginShell ?? 'unset'}).` +
              `\n  Name it: vkb completion install <${SUPPORTED_COMPLETION_SHELLS.join('|')}>`,
      );
      process.exit(1);
    }
    const applied = installShellCompletion(shell);
    if (!applied.length) {
      console.log(`${shell} completion is already installed and up to date.`);
      return;
    }
    console.log(`Installed ${shell} completion:`);
    for (const change of applied) console.log(`  • ${change}`);
    return;
  }

  if (subcommand && isSupportedCompletionShell(subcommand)) {
    rejectExtraPositionals(1, `vkb completion ${subcommand}`);
    // Straight to stdout, to be redirected into a file or sourced.
    process.stdout.write(completionScriptFor(subcommand));
    return;
  }

  if (subcommand) console.error(`Unknown shell or subcommand: "${subcommand}".`);
  console.error(usage);
  process.exit(1);
}

export async function configCommand(commandArguments: ArgumentParser): Promise<void> {
  const { positionals } = commandArguments;
  const { setConfigValue } = await import('../../lib/platform/CorpusConfig');
  // Through the positional scanner, so a trailing flag is not folded into the value.
  const configArguments = positionals();
  const subcommand = configArguments[0];
  if (!subcommand || subcommand === 'show') {
    requireConfig();
    console.log(JSON.stringify(CORPUS_CONFIG, null, 2));
    return;
  }
  if (subcommand === 'set-source') {
    const value = configArguments[1];
    if (!value) {
      console.error('Usage: vkb config set-source "<path to the source directory>"');
      process.exit(1);
    }
    requireConfig();
    await pointThisCorpusAtOneSource(value);
    console.log('Source set (stored outside this working directory). Run `vkb sync` to mirror it into the working copy.');
    return;
  }
  if (subcommand === 'set') {
    const [key, ...valueParts] = configArguments.slice(1);
    if (!key || !valueParts.length) {
      console.error('Usage: vkb config set <key> <value>');
      process.exit(1);
    }
    requireConfig();
    const value = valueParts.join(' ');
    // Not a key of the config file, so routed before the writer below.
    if (key === 'source_root') {
      await pointThisCorpusAtOneSource(value);
      console.log(`${key} updated.`);
      return;
    }
    // Before the write: a refused value must leave the config file exactly as it was.
    if (key === 'embedding_model') {
      const refusal = await unknownEmbeddingModelRefusal(value);
      if (refusal) {
        console.error(refusal);
        process.exit(1);
      }
    }
    await setConfigValue(key, value);
    console.log(`${key} updated.`);
    return;
  }
  console.error('Usage: vkb config [show | set-source <path> | set <key> <value>]');
  process.exit(1);
}
