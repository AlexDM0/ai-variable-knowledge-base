/**
 * The card-prose deny rules and their merge into a settings file, driven through
 * `denyAgentFileAccessToCards` against a real scaffolded working directory (running `vkb update`
 * would link into the suite runner's home). Directory names carry spaces and parentheses, as real ones do.
 */
import { existsSync } from 'fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile
} from 'fs/promises';
import { tmpdir } from 'os';
import { join }   from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';
import { KNOWLEDGE_BASE_INDEX_BASENAME, SEARCH_INDEX_DIRECTORY_BASENAME } from '../constants/WorkingDirectoryFiles';
import { CardReadDenyRules }                                              from './CardReadDenyRules';
import { denyAgentFileAccessToCards, scaffoldWorkingDirectory }           from './Init';

const KNOWLEDGE_BASE_NAME = 'Example Agency Knowledge';
const SUMMARIES_NAME = 'Card Summaries (2024)';
const CARD_DIRECTORY_READ_RULE = `Read(/${KNOWLEDGE_BASE_NAME}/${SUMMARIES_NAME}/**)`;
const CARD_DIRECTORY_EDIT_RULE = `Edit(/${KNOWLEDGE_BASE_NAME}/${SUMMARIES_NAME}/**)`;
// The two rules an earlier vkb wrote.
const CARD_DIRECTORY_RULES = [CARD_DIRECTORY_READ_RULE, CARD_DIRECTORY_EDIT_RULE];
const KNOWLEDGE_BASE_INDEX_RULES = [
  `Read(/${KNOWLEDGE_BASE_NAME}/${KNOWLEDGE_BASE_INDEX_BASENAME})`,
  `Edit(/${KNOWLEDGE_BASE_NAME}/${KNOWLEDGE_BASE_INDEX_BASENAME})`,
];
// The pair an earlier vkb wrote for the retired dashboard page; nothing writes it now.
const RETIRED_DASHBOARD_RULES = ['Read(/dashboard.html)', 'Edit(/dashboard.html)'];
const SEARCH_INDEX_RULES = [`Read(/${KNOWLEDGE_BASE_NAME}/index/**)`, `Edit(/${KNOWLEDGE_BASE_NAME}/index/**)`];
// The six rules an earlier vkb wrote.
const EARLIER_RULES = [...CARD_DIRECTORY_RULES, ...KNOWLEDGE_BASE_INDEX_RULES, ...RETIRED_DASHBOARD_RULES];
const EXPECTED_RULES = [...CARD_DIRECTORY_RULES, ...KNOWLEDGE_BASE_INDEX_RULES, ...SEARCH_INDEX_RULES];

const temporaryDirectories: string[] = [];

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

/**
 * A scaffolded working directory one level down inside its own temporary directory, so a knowledge
 * base configured as `../…` is cleaned up with it.
 */
async function scaffoldedWorkingDirectory(configOverrides: { kb_dir?: string; summaries_dir?: string } = {}) {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'vkb-card-access-'));
  temporaryDirectories.push(temporaryRoot);
  const workRoot = join(temporaryRoot, 'Example Agency corpus');
  await mkdir(workRoot);
  const scaffold = scaffoldWorkingDirectory({
    workRoot,
    corpusName:      'Example Agency',
    configOverrides: { kb_dir: KNOWLEDGE_BASE_NAME, summaries_dir: SUMMARIES_NAME, ...configOverrides },
  });
  return { workRoot, scaffold, settingsPath: join(workRoot, CardReadDenyRules.settingsRelativePath) };
}

function anchoredPathOf(rule: string): string {
  return rule.replace(/^(?:Read|Edit)\(\//, '').replace(/\)$/, '').replace(/\/\*\*$/, '');
}

describe('the rules vkb init writes', () => {
  test('a fresh working directory gets a Read and an Edit rule for the card directory, INDEX.md and the search index', async () => {
    const { workRoot, scaffold, settingsPath } = await scaffoldedWorkingDirectory();

    const outcome = await denyAgentFileAccessToCards(workRoot, scaffold);

    expect(outcome).toEqual({ kind: 'added', addedRules: EXPECTED_RULES });
    // A single leading slash anchors at the working directory; names are written as spelled.
    expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({ permissions: { deny: EXPECTED_RULES } });
  });

  test('each rule names the file the scaffold actually made, not one spelled beside it', async () => {
    const { workRoot, scaffold } = await scaffoldedWorkingDirectory();

    const outcome = await denyAgentFileAccessToCards(workRoot, scaffold);
    if (outcome.kind !== 'added') throw new Error(`expected rules to be added, got ${outcome.kind}`);

    for (const rule of [...CARD_DIRECTORY_RULES, ...KNOWLEDGE_BASE_INDEX_RULES]) {
      expect(existsSync(join(workRoot, anchoredPathOf(rule))), rule).toBe(true);
    }
    expect(outcome.addedRules.filter((rule) => RETIRED_DASHBOARD_RULES.includes(rule))).toEqual([]);
  });

  test('the search index rules name the directory inside the configured knowledge base, spaces and all', async () => {
    const { workRoot, scaffold } = await scaffoldedWorkingDirectory();

    const outcome = await denyAgentFileAccessToCards(workRoot, scaffold);
    if (outcome.kind !== 'added') throw new Error(`expected rules to be added, got ${outcome.kind}`);

    // The index directory does not exist before the first `vkb index`, so the rules follow the configured name.
    const searchIndexRules = outcome.addedRules.filter((rule) => anchoredPathOf(rule) === `${KNOWLEDGE_BASE_NAME}/${SEARCH_INDEX_DIRECTORY_BASENAME}`);
    expect(searchIndexRules).toEqual(['Read(/Example Agency Knowledge/index/**)', 'Edit(/Example Agency Knowledge/index/**)']);
  });

  test('gitignore pattern characters in a configured name are escaped, so the rule means the folder', async () => {
    const { workRoot, scaffold } = await scaffoldedWorkingDirectory({ summaries_dir: '[draft] cards*' });

    const outcome = await denyAgentFileAccessToCards(workRoot, scaffold);

    expect(outcome).toEqual({
      kind:       'added',
      addedRules: [
        `Read(/${KNOWLEDGE_BASE_NAME}/\\[draft\\] cards\\*/**)`,
        `Edit(/${KNOWLEDGE_BASE_NAME}/\\[draft\\] cards\\*/**)`,
        ...KNOWLEDGE_BASE_INDEX_RULES,
        ...SEARCH_INDEX_RULES,
      ],
    });
  });
});

describe('merging into a settings file a person owns', () => {
  test('every existing key and rule is kept in its order, and the rules are added once', async () => {
    const { workRoot, scaffold, settingsPath } = await scaffoldedWorkingDirectory();
    const ownSettings = {
      model:       'claude-example',
      permissions: {
        allow:       ['Bash(vkb *)'],
        // One of vkb's own rules is already there, so exactly the others may be added.
        deny:        ['Read(./.env)', CARD_DIRECTORY_EDIT_RULE],
        defaultMode: 'default',
      },
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] },
    };
    await mkdir(join(workRoot, '.claude'), { recursive: true });
    await writeFile(settingsPath, JSON.stringify(ownSettings, null, 4));

    const firstRun = await denyAgentFileAccessToCards(workRoot, scaffold);
    const afterFirstRun = await readFile(settingsPath, 'utf8');
    const merged = JSON.parse(afterFirstRun) as typeof ownSettings;

    const addedByTheFirstRun = EXPECTED_RULES.filter((rule) => rule !== CARD_DIRECTORY_EDIT_RULE);
    expect(firstRun).toEqual({ kind: 'added', addedRules: addedByTheFirstRun });
    expect(Object.keys(merged)).toEqual(['model', 'permissions', 'hooks']);
    expect(Object.keys(merged.permissions)).toEqual(['allow', 'deny', 'defaultMode']);
    expect(merged).toEqual({
      ...ownSettings,
      permissions: { ...ownSettings.permissions, deny: ['Read(./.env)', CARD_DIRECTORY_EDIT_RULE, ...addedByTheFirstRun] },
    });

    const secondRun = await denyAgentFileAccessToCards(workRoot, scaffold);
    expect(secondRun).toEqual({ kind: 'current' });
    expect(await readFile(settingsPath, 'utf8')).toBe(afterFirstRun);
    expect(CardReadDenyRules.describe(secondRun)).toEqual({ change: null, notice: null });
  });

  test('a working directory an earlier vkb gave the card-directory rules gets the other four, and says which', async () => {
    const { workRoot, scaffold, settingsPath } = await scaffoldedWorkingDirectory();
    await mkdir(join(workRoot, '.claude'), { recursive: true });
    await writeFile(settingsPath, JSON.stringify({ permissions: { deny: CARD_DIRECTORY_RULES } }, null, 2));

    const outcome = await denyAgentFileAccessToCards(workRoot, scaffold);

    const addedRules = [...KNOWLEDGE_BASE_INDEX_RULES, ...SEARCH_INDEX_RULES];
    expect(outcome).toEqual({ kind: 'added', addedRules });
    expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({ permissions: { deny: EXPECTED_RULES } });
    const report = CardReadDenyRules.describe(outcome);
    for (const rule of addedRules) expect(report.change).toContain(rule);
  });

  test('a working directory carrying the six earlier rules gains exactly the two search index rules, and keeps the retired pair', async () => {
    const { workRoot, scaffold, settingsPath } = await scaffoldedWorkingDirectory();
    await mkdir(join(workRoot, '.claude'), { recursive: true });
    await writeFile(settingsPath, JSON.stringify({ permissions: { deny: ['Read(./.env)', ...EARLIER_RULES] } }, null, 2));

    const outcome = await denyAgentFileAccessToCards(workRoot, scaffold);

    expect(outcome).toEqual({ kind: 'added', addedRules: SEARCH_INDEX_RULES });
    // The merge only adds: the earlier dashboard pair stays, matching nothing.
    expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({ permissions: { deny: ['Read(./.env)', ...EARLIER_RULES, ...SEARCH_INDEX_RULES] } });
    expect(await denyAgentFileAccessToCards(workRoot, scaffold)).toEqual({ kind: 'current' });
  });

  test('a settings file that is not valid JSON is left byte-identical, and the rules are named for a hand edit', async () => {
    const { workRoot, scaffold, settingsPath } = await scaffoldedWorkingDirectory();
    const unparseable = '{\n  "permissions": {\n    "deny": ["Read(./.env)",\n';
    await mkdir(join(workRoot, '.claude'), { recursive: true });
    await writeFile(settingsPath, unparseable);

    const outcome = await denyAgentFileAccessToCards(workRoot, scaffold);

    expect(outcome.kind).toBe('left-untouched');
    expect(await readFile(settingsPath, 'utf8')).toBe(unparseable);
    const report = CardReadDenyRules.describe(outcome);
    expect(report.change).toBeNull();
    for (const rule of EXPECTED_RULES) expect(report.notice).toContain(JSON.stringify(rule));
  });

  test('a deny entry that is not a list is not vkb\'s to repair either', async () => {
    const { workRoot, settingsPath } = await scaffoldedWorkingDirectory();
    const unexpectedShape = JSON.stringify({ permissions: { deny: 'Read(./.env)' } });
    await mkdir(join(workRoot, '.claude'), { recursive: true });
    await writeFile(settingsPath, unexpectedShape);

    const knowledgeBaseDirectory = join(workRoot, KNOWLEDGE_BASE_NAME);
    const outcome = await CardReadDenyRules.install({ workRoot, knowledgeBaseDirectory, summariesDirectory: join(knowledgeBaseDirectory, SUMMARIES_NAME) });

    expect(outcome).toEqual({ kind: 'left-untouched', problem: '"permissions.deny" is not a list', rules: EXPECTED_RULES });
    expect(await readFile(settingsPath, 'utf8')).toBe(unexpectedShape);
  });
});

/** An anchored rule cannot name anything outside the anchor, so such a path is refused rather than written. */
describe('a path holding card prose outside the working directory', () => {
  test('is refused with the reason, and no settings file is created', async () => {
    const { workRoot, scaffold, settingsPath } = await scaffoldedWorkingDirectory({ kb_dir: '../Example Agency Knowledge' });

    const outcome = await denyAgentFileAccessToCards(workRoot, scaffold);

    expect(outcome.kind).toBe('outside-working-directory');
    expect(existsSync(settingsPath)).toBe(false);
    const report = CardReadDenyRules.describe(outcome);
    expect(report.change).toBeNull();
    expect(report.notice).toContain(`../Example Agency Knowledge/${SUMMARIES_NAME}`);
    expect(report.notice).toContain(`../Example Agency Knowledge/${KNOWLEDGE_BASE_INDEX_BASENAME}`);
    expect(report.notice).toContain(`../Example Agency Knowledge/${SEARCH_INDEX_DIRECTORY_BASENAME}`);
    expect(report.notice).toContain('left untouched');
  });

  test('an existing settings file is left byte-identical, even when only the card directory is outside', async () => {
    const { workRoot, settingsPath } = await scaffoldedWorkingDirectory();
    const ownSettings = JSON.stringify({ permissions: { deny: ['Read(./.env)'] } }, null, 4);
    await mkdir(join(workRoot, '.claude'), { recursive: true });
    await writeFile(settingsPath, ownSettings);
    const elsewhere = await mkdtemp(join(tmpdir(), 'vkb-card-access-elsewhere-'));
    temporaryDirectories.push(elsewhere);

    const outcome = await CardReadDenyRules.install({ workRoot, knowledgeBaseDirectory: join(workRoot, KNOWLEDGE_BASE_NAME), summariesDirectory: elsewhere });

    expect(outcome.kind).toBe('outside-working-directory');
    expect(await readFile(settingsPath, 'utf8')).toBe(ownSettings);
  });

  test('a card directory that is the working directory itself is refused too, since `/**` there would deny every file', async () => {
    const { workRoot, settingsPath } = await scaffoldedWorkingDirectory();

    const outcome = await CardReadDenyRules.install({ workRoot, knowledgeBaseDirectory: workRoot, summariesDirectory: workRoot });

    expect(outcome).toEqual({ kind: 'outside-working-directory', problem: 'the card directory (.) is not strictly inside the working directory' });
    expect(existsSync(settingsPath)).toBe(false);
  });
});
