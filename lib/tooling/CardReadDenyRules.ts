/**
 * The Claude Code permission deny rules that keep an agent's file tools out of every file holding
 * card prose: the card directory, the knowledge base's `INDEX.md` and the search index directory
 * (`bm25.json` keeps a snippet of every card chunk).
 *
 * Rule spelling (Claude Code permissions docs): a leading `/` anchors at the project settings'
 * working directory; a directory is `dir/**`, a file its own path; `Read` rules do not cover every
 * edit, so an `Edit` rule stands beside each; gitignore pattern characters are escaped.
 *
 * A path outside the working directory is refused rather than written, since no anchored rule could
 * match it. Known limit: the rules do not stop a subprocess or `grep -r` reading a card, which is
 * also what leaves `vkb card packet`/`fill` working.
 */
import { existsSync, readFileSync }                                       from 'fs';
import { join, posix, relative }                                          from 'path';
import { KNOWLEDGE_BASE_INDEX_BASENAME, SEARCH_INDEX_DIRECTORY_BASENAME } from '../constants/WorkingDirectoryFiles';
import { writeFileAtomically }                                            from '../platform/AtomicFile';
import { relativePathStaysStrictlyInside, toPosixPath }                   from '../platform/Platform';

const PROJECT_SETTINGS_RELATIVE_PATH = '.claude/settings.json';

/** The directories the rules are derived from, as the paths vkb actually uses. */
export interface CardProseLocations {
  workRoot:               string;
  knowledgeBaseDirectory: string;
  summariesDirectory:     string;
}

export type CardReadDenyRulesOutcome =
  | { kind: 'added'; addedRules: string[] }
  | { kind: 'current' }
  // Nothing written: the file holds something vkb will not rewrite; the rules are carried for the report.
  | { kind: 'left-untouched'; problem: string; rules: string[] }
  // Nothing written: no rule anchored at the working directory could match.
  | { kind: 'outside-working-directory'; problem: string };

export type CardReadDenyRulesPlan =
  | { kind: 'rules'; rules: string[] }
  | { kind: 'outside-working-directory'; problem: string };

/** A settings file's text merged with the rules, or the reason it cannot be. */
export type CardReadDenyRulesMerge =
  | { kind: 'merged'; settingsText: string; addedRules: string[] }
  | { kind: 'current' }
  | { kind: 'unusable'; problem: string };

/** `*`, `?`, `[` and `]` are pattern syntax in gitignore and `\` escapes them; a folder name means itself. */
function escapeGitignorePatternCharacters(pathSegment: string): string {
  return pathSegment.replace(/[\\*?[\]]/g, (patternCharacter) => `\\${patternCharacter}`);
}

/**
 * The deny rules, card directory first, then `INDEX.md`, then the index directory, each `Read` then
 * `Edit`. New targets go at the end so an older corpus gains exactly the new rules. A path that is
 * not strictly inside the working directory is refused: `/**` over the root would deny everything.
 */
function rulesFor(locations: CardProseLocations): CardReadDenyRulesPlan {
  const { workRoot, knowledgeBaseDirectory, summariesDirectory } = locations;
  const targets = [
    { description: 'the card directory', absolutePath: summariesDirectory, isDirectory: true },
    { description: `the knowledge base's ${KNOWLEDGE_BASE_INDEX_BASENAME}`, absolutePath: join(knowledgeBaseDirectory, KNOWLEDGE_BASE_INDEX_BASENAME), isDirectory: false },
    { description: 'the search index directory', absolutePath: join(knowledgeBaseDirectory, SEARCH_INDEX_DIRECTORY_BASENAME), isDirectory: true },
  ].map((target) => ({ ...target, relativePath: relative(workRoot, target.absolutePath) }));

  const outside = targets.filter((target) => !relativePathStaysStrictlyInside(target.relativePath));
  if (outside.length) {
    const named = outside.map((target) => `${target.description} (${toPosixPath(target.relativePath) || '.'})`).join(' and ');
    return { kind: 'outside-working-directory', problem: `${named} ${outside.length === 1 ? 'is' : 'are'} not strictly inside the working directory` };
  }

  return {
    kind:  'rules',
    rules: targets.flatMap((target) => {
      // Claude Code matches POSIX paths; `posix.join` folds a `./` or trailing slash into one spelling.
      const anchoredPath = `/${posix.join(toPosixPath(target.relativePath)).split('/').map(escapeGitignorePatternCharacters).join('/')}`;
      const pattern = target.isDirectory ? `${anchoredPath}/**` : anchoredPath;
      return [`Read(${pattern})`, `Edit(${pattern})`];
    }),
  };
}

/**
 * Merge the rules into a settings file's text, keeping every existing key and rule and appending the
 * missing ones to `permissions.deny`. `null` is a missing file. Anything vkb cannot read as that shape
 * is `unusable` and nothing is written.
 */
function merge(existingSettingsText: string | null, rules: readonly string[]): CardReadDenyRulesMerge {
  let settings: Record<string, unknown> = {};
  if (existingSettingsText !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(existingSettingsText);
    } catch (error) {
      return { kind: 'unusable', problem: `it is not valid JSON (${(error as Error).message})` };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { kind: 'unusable', problem: 'it does not hold a JSON object' };
    }
    settings = parsed as Record<string, unknown>;
  }

  const permissions = settings['permissions'] ?? {};
  if (typeof permissions !== 'object' || permissions === null || Array.isArray(permissions)) {
    return { kind: 'unusable', problem: '"permissions" is not an object' };
  }
  const permissionRules = permissions as Record<string, unknown>;
  const denyRules = permissionRules['deny'] ?? [];
  if (!Array.isArray(denyRules)) return { kind: 'unusable', problem: '"permissions.deny" is not a list' };

  const addedRules = rules.filter((rule) => !denyRules.includes(rule));
  if (!addedRules.length) return { kind: 'current' };
  permissionRules['deny'] = [...denyRules, ...addedRules];
  settings['permissions'] = permissionRules;
  return { kind: 'merged', settingsText: `${JSON.stringify(settings, null, 2)}\n`, addedRules };
}

/**
 * Create, merge into, or leave `.claude/settings.json` alone and say why. Atomic, because Claude Code
 * may be reading it.
 */
async function install(locations: CardProseLocations): Promise<CardReadDenyRulesOutcome> {
  const plan = rulesFor(locations);
  if (plan.kind === 'outside-working-directory') return plan;
  const { rules } = plan;
  const settingsPath = join(locations.workRoot, PROJECT_SETTINGS_RELATIVE_PATH);
  const merged = merge(existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : null, rules);
  if (merged.kind === 'unusable') return { kind: 'left-untouched', problem: merged.problem, rules };
  if (merged.kind === 'current') return { kind: 'current' };
  await writeFileAtomically(settingsPath, merged.settingsText);
  return { kind: 'added', addedRules: merged.addedRules };
}

/** The one wording of an outcome for `vkb init` and `vkb update`; `current` says nothing. */
function describe(outcome: CardReadDenyRulesOutcome): { change: string | null; notice: string | null } {
  switch (outcome.kind) {
    case 'added':
      return {
        change: `${PROJECT_SETTINGS_RELATIVE_PATH}: added permission deny rule(s) ${outcome.addedRules.join(', ')}`
          + ' — agents read cards only through `vkb search`',
        notice: null,
      };
    case 'current':
      return { change: null, notice: null };
    case 'left-untouched':
      return {
        change: null,
        notice: `${PROJECT_SETTINGS_RELATIVE_PATH} left untouched: ${outcome.problem}. `
          + `Add these to its "permissions" → "deny" list by hand: ${outcome.rules.map((rule) => JSON.stringify(rule)).join(', ')}`,
      };
    case 'outside-working-directory':
      return {
        change: null,
        notice: `${PROJECT_SETTINGS_RELATIVE_PATH} left untouched: ${outcome.problem}. A rule in that file is anchored at `
          + 'the working directory, so none vkb could write would ever match — nothing keeps Claude\'s file tools off the cards '
          + 'but the instruction in CLAUDE.md. An absolute rule (`Read(//<absolute path>/**)`) in settings you do not commit would.',
      };
  }
}

export const CardReadDenyRules = {
  settingsRelativePath: PROJECT_SETTINGS_RELATIVE_PATH,
  rulesFor,
  merge,
  install,
  describe,
};
