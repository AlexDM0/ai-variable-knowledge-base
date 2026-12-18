import { existsSync, readFileSync }                                                                     from 'fs';
import { dirname, join }                                                                                from 'path';
import { CONFIG }                                                                                       from '../Config';
import { ROOT_CATEGORY }                                                                                from '../constants/Category';
import { DEFAULTS, PICTURE_COVERAGE_FLOOR_RANGE, type VkbConfig }                                       from '../constants/CorpusDefaults';
import { KNOWLEDGE_BASE_INDEX_BASENAME, ORGCHARTS_DIRECTORY_BASENAME, SEARCH_INDEX_DIRECTORY_BASENAME } from '../constants/WorkingDirectoryFiles';
import { relativePathStaysStrictlyInside, toPosixPath, venvPythonPath }                                 from './Platform';
import { deriveProjectId }                                                                              from './ProjectId';
import { TOOL_ROOT }                                                                                    from './ToolRoot';

export const VENV_PY = venvPythonPath(TOOL_ROOT);

/** Walks up from `startDirectory` for `.vkb/config.json`; its keys are unchecked until `withoutUnstatedKeys`. */
function findWorkRoot(startDirectory: string): { workRoot: string; config: Record<string, unknown> } | null {
  let directory = startDirectory;
  for (;;) {
    const configPath = join(directory, '.vkb', 'config.json');
    if (existsSync(configPath)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(configPath, 'utf8'));
        // `null`, `5` or `[…]` is valid JSON but not a config object.
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          console.error(`Warning: ${configPath} does not hold a JSON object — falling back to default settings for this run.`);
          return { workRoot: directory, config: {} };
        }
        return { workRoot: directory, config: parsed as Record<string, unknown> };
      } catch {
        console.error(`Warning: ${configPath} is not valid JSON — falling back to default settings for this run.`);
        return { workRoot: directory, config: {} };
      }
    }
    const parentDirectory = dirname(directory);
    if (parentDirectory === directory) return null;
    directory = parentDirectory;
  }
}

/** One record per key, so a key added to `VkbConfig` does not compile until both questions are answered. */
interface ConfigValueRule {
  shape:             'string' | 'string[]' | 'integer' | 'number';
  isJoinedIntoAPath: boolean;
}

/**
 * A path value that collapses onto its directory aliases one tree onto another: `"docs_dir": ""` or
 * `"."` makes the documents directory the working directory, and `vkb sync`'s mirror then deletes
 * the knowledge base. Non-path strings are not held to this rule; each has its own better answer.
 */
const CONFIG_VALUE_RULES: Readonly<Record<keyof VkbConfig, ConfigValueRule>> = {
  corpus_name:            { shape: 'string',   isJoinedIntoAPath: false },
  content_language:       { shape: 'string',   isJoinedIntoAPath: false },
  project_id:             { shape: 'string',   isJoinedIntoAPath: true  },
  docs_dir:               { shape: 'string',   isJoinedIntoAPath: true  },
  kb_dir:                 { shape: 'string',   isJoinedIntoAPath: true  },
  output_dir:             { shape: 'string',   isJoinedIntoAPath: true  },
  // Joined onto `kb_dir`; the check is a property of the value, so it is the same.
  summaries_dir:          { shape: 'string',   isJoinedIntoAPath: true  },
  glossary_file:          { shape: 'string',   isJoinedIntoAPath: true  },
  card_source_labels:     { shape: 'string[]', isJoinedIntoAPath: false },
  confidential_markers:   { shape: 'string[]', isJoinedIntoAPath: false },
  render_converter:       { shape: 'string',   isJoinedIntoAPath: false },
  render_dpi:             { shape: 'integer',  isJoinedIntoAPath: false },
  embedding_model:        { shape: 'string',   isJoinedIntoAPath: false },
  picture_coverage_floor: { shape: 'number', isJoinedIntoAPath: false },
};

/**
 * Whether `config` states a value for `key` vkb can use; a null value counts as unstated. Exported
 * so `vkb update` judges a key the same way. An unknown key is kept: it may be a newer version's.
 */
export function statesAUsableValue(config: Readonly<Record<string, unknown>>, key: string): boolean {
  if (!(key in config)) return false;
  const value = config[key];
  if (value === null || value === undefined) return false;

  const rule = CONFIG_VALUE_RULES[key as keyof VkbConfig];
  if (rule === undefined) return true;
  // Element types are not inspected: readers tolerate a stray element, not a wrong container.
  if (rule.shape === 'string[]') return Array.isArray(value);
  if (rule.shape === 'integer') return Number.isInteger(value);
  // `NaN` would pass a range check by failing both halves of it.
  if (rule.shape === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (typeof value !== 'string') return false;
  if (!rule.isJoinedIntoAPath) return true;
  return relativePathStaysStrictlyInside(value);
}

/** Why a stated value could not be used, in words true of that value. */
function whyValueIsUnusable(key: string, value: unknown): string {
  const rule = CONFIG_VALUE_RULES[key as keyof VkbConfig];
  if (rule?.shape === 'string[]') return 'this key takes a list of strings';
  if (rule?.shape === 'integer') return 'this key takes a whole number';
  if (typeof value !== 'string') return 'this key takes a string';
  return 'a path key must stay inside the working directory: relative only, no ".." and nothing absolute';
}

/** What is used instead; `project_id` and `card_source_labels` are derived rather than defaulted. */
function whatIsUsedInsteadOf(key: string): string {
  if (key in DEFAULTS) return JSON.stringify(DEFAULTS[key as keyof typeof DEFAULTS]);
  if (key === 'project_id') return 'an id derived from the working directory path';
  if (key === 'card_source_labels') return 'the labels of the active language pack';
  return 'nothing';
}

/** Drops keys stated as something unusable, so every `DEFAULTS` key in `CORPUS_CONFIG` holds a usable value. */
function withoutUnstatedKeys(config: Readonly<Record<string, unknown>>): VkbConfig {
  const statedEntries: [string, unknown][] = [];
  const droppedKeys: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    if (statesAUsableValue(config, key)) statedEntries.push([key, value]);
    // `null` states nothing; anything else unusable is warned about.
    else if (value !== null) droppedKeys.push(key);
  }
  // Said on stderr: for `docs_dir` a silent fallback would mirror into a different tree than the config named.
  for (const key of droppedKeys) {
    console.error(
      `Warning: .vkb/config.json states ${key} = ${JSON.stringify(config[key])}, which vkb cannot use `
      + `(${whyValueIsUnusable(key, config[key])}) — using ${whatIsUsedInsteadOf(key)} instead.`,
    );
  }
  return Object.fromEntries(statedEntries) as VkbConfig;
}

const foundWorkRoot = findWorkRoot(CONFIG.workRootOverride ?? process.cwd());

export const HAS_CONFIG = foundWorkRoot !== null;
export const WORK_ROOT = foundWorkRoot?.workRoot ?? '';
/** Every `DEFAULTS` key is present; the keys `DEFAULTS` omits stay optional. */
export const CORPUS_CONFIG: VkbConfig & typeof DEFAULTS = {
  ...DEFAULTS,
  ...withoutUnstatedKeys(foundWorkRoot?.config ?? {}),
};
/**
 * The one reader of `picture_coverage_floor`: the spread above checks only the container, so an
 * out-of-range value is treated as unstated here, with one warning per process.
 */
let rangeCheckedPictureCoverageFloor: number | null = null;
export function configuredPictureCoverageFloor(): number {
  if (rangeCheckedPictureCoverageFloor !== null) return rangeCheckedPictureCoverageFloor;
  const stated = CORPUS_CONFIG.picture_coverage_floor;
  const isUsable = stated >= PICTURE_COVERAGE_FLOOR_RANGE.lowest && stated <= PICTURE_COVERAGE_FLOOR_RANGE.highest;
  if (!isUsable) {
    console.error(
      `Warning: .vkb/config.json states picture_coverage_floor = ${JSON.stringify(stated)}, which vkb cannot use `
      + `(it is a share of a unit's area, ${PICTURE_COVERAGE_FLOOR_RANGE.lowest} to ${PICTURE_COVERAGE_FLOOR_RANGE.highest}) `
      + `— using ${JSON.stringify(DEFAULTS.picture_coverage_floor)} instead.`,
    );
  }
  rangeCheckedPictureCoverageFloor = isUsable ? stated : DEFAULTS.picture_coverage_floor;
  return rangeCheckedPictureCoverageFloor;
}

export const CONFIG_FILE = WORK_ROOT ? join(WORK_ROOT, '.vkb', 'config.json') : '';
// Tool machinery for this working directory, so under `.vkb/` rather than the knowledge base.
export const BATCH_WORKFLOW_SCRIPT = WORK_ROOT ? join(WORK_ROOT, '.vkb', 'process-batch.workflow.js') : '';
export const BATCHES = WORK_ROOT ? join(WORK_ROOT, '.vkb', 'batches') : '';
// A private LibreOffice profile: with the default one a conversion silently does nothing while LibreOffice is open.
export const LIBREOFFICE_PROFILE = WORK_ROOT ? join(WORK_ROOT, '.vkb', 'libreoffice-profile') : '';

export const KB = WORK_ROOT ? join(WORK_ROOT, CORPUS_CONFIG.kb_dir) : '';
export const DOCS = WORK_ROOT ? join(WORK_ROOT, CORPUS_CONFIG.docs_dir) : '';
export const OUTPUT = WORK_ROOT ? join(WORK_ROOT, CORPUS_CONFIG.output_dir) : '';
export const PROJECT_ID = WORK_ROOT ? (CORPUS_CONFIG.project_id ?? deriveProjectId(WORK_ROOT)) : '';

// Only `lib/platform/ExtractionLayout.ts` may name this; `ExtractionLayout.spec.ts` guards it.
export const EXTRACTED = KB ? join(KB, '_extracted') : '';
export const KB_INDEX_FILE = KB ? join(KB, KNOWLEDGE_BASE_INDEX_BASENAME) : '';
// Under the knowledge base, never `docs_dir`, where the dataset file would be taken for a document.
export const ORGCHARTS = KB ? join(KB, ORGCHARTS_DIRECTORY_BASENAME) : '';
export const SUMMARIES = KB ? join(KB, CORPUS_CONFIG.summaries_dir) : '';
export const GLOSSARY_FILE = KB ? join(KB, CORPUS_CONFIG.glossary_file) : '';
export const MANIFEST = KB ? join(KB, 'manifest.json') : '';
export const CHANGELOG = KB ? join(KB, 'changelog.jsonl') : '';
export const REVIEW = KB ? join(KB, 'review.json') : '';
export const INDEX_DIR = KB ? join(KB, SEARCH_INDEX_DIRECTORY_BASENAME) : '';
export const BM25_FILE = INDEX_DIR ? join(INDEX_DIR, 'bm25.json') : '';
// A file of its own because it is rebuilt on a different trigger: the glossary and the stopword list.
export const EXPANSION_FILE = INDEX_DIR ? join(INDEX_DIR, 'expansion.json') : '';
// A cache (the folders are the truth), rebuilt whole rather than fingerprinted.
export const PICTURE_INDEX_FILE = INDEX_DIR ? join(INDEX_DIR, 'pictures.json') : '';
// The manifest is written last and read first, so a crash between the three reads as an absent store.
export const DENSE_MANIFEST_FILE = INDEX_DIR ? join(INDEX_DIR, 'dense.json') : '';
export const DENSE_VECTORS_FILE = INDEX_DIR ? join(INDEX_DIR, 'dense.vec') : '';
export const DENSE_SCALES_FILE = INDEX_DIR ? join(INDEX_DIR, 'dense.scale') : '';

/** Where the document would be; never whether it is there. */
export function documentAbsolutePathFor(documentPath: string): string {
  return join(DOCS, documentPath);
}

export function requireConfig(): void {
  if (!HAS_CONFIG) {
    console.error(
      'No vkb working directory found (looked for .vkb/config.json from here upward).\n' +
        'Run `vkb init` to create one, or cd into an existing vkb working directory.',
    );
    process.exit(1);
  }
}

export function categoryOf(path: string): string {
  const pathSegments = toPosixPath(path).split('/');
  return pathSegments.length > 1 && pathSegments[0] ? pathSegments[0]!.toLowerCase() : ROOT_CATEGORY;
}
