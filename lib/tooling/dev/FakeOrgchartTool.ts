/**
 * A fake `teams-org` for suites that attach an org chart, put first on `PATH` so the machine's own
 * tool cannot decide a test. It answers in the shapes and exit codes of the tool's QUERY.md: the
 * capability probe (`USAGE_ERROR`, exit 2), `query describe` (exit 0 for a `{ nodes, edges }` file,
 * `DATASET_UNREADABLE` or `NOT_A_DATASET` at exit 3, naming the folder), `query person` (no match),
 * `--version`, and `USAGE_ERROR` for anything else. When `FAKE_TEAMS_ORG_LOG` is set, every run's
 * arguments are appended to it as one JSON line.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'fs';
import { join }                                from 'path';

const FAKE_TOOL_SOURCE = `
import { createHash } from 'crypto';
import { appendFileSync, readFileSync } from 'fs';
import { join } from 'path';
const argumentsReceived = process.argv.slice(2);
if (process.env.FAKE_TEAMS_ORG_LOG) appendFileSync(process.env.FAKE_TEAMS_ORG_LOG, JSON.stringify(argumentsReceived) + '\\n');
function answer(document, exitCode) {
  console.log(JSON.stringify(document));
  process.exit(exitCode);
}
function optionValue(name) {
  const at = argumentsReceived.indexOf(name);
  return at === -1 ? null : argumentsReceived[at + 1] ?? null;
}
if (argumentsReceived[0] === '--version') {
  console.log('1.0.0');
  process.exit(0);
}
if (argumentsReceived.join(' ') === 'query person --json') {
  answer({ error: { code: 'USAGE_ERROR', message: 'Example usage error: a person question needs a query.' } }, 2);
}
const folder = optionValue('--folder');
const file = optionValue('--file');
if (argumentsReceived[0] === 'query' && argumentsReceived[1] === 'describe' && folder && file) {
  let bytes;
  try {
    bytes = readFileSync(join(folder, file));
  } catch {
    answer({ error: { code: 'DATASET_UNREADABLE', message: file + ' in ' + folder + ' could not be read.' } }, 3);
  }
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    answer({ error: { code: 'DATASET_UNREADABLE', message: file + ' in ' + folder + ' is not valid JSON.' } }, 3);
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
    answer({ error: { code: 'NOT_A_DATASET', message: file + ' in ' + folder + ' is not a dataset this command can read.' } }, 3);
  }
  const contentHash = createHash('sha256').update(bytes).digest('hex');
  answer({
    schemaVersion: 1,
    dataset:       { file, contentHash, personCount: parsed.nodes.length, edgeCount: parsed.edges.length },
    question:      { name: 'describe', args: {} },
    result:        {
      dataset: {
        file, contentHash, byteSize: bytes.length, graphFormatVersion: 2, nodeCount: parsed.nodes.length, personCount: parsed.nodes.length, edgeCount: parsed.edges.length,
      },
    },
  }, 0);
}
if (argumentsReceived[0] === 'query' && argumentsReceived[1] === 'person' && folder && file) {
  const contentHash = createHash('sha256').update(readFileSync(join(folder, file))).digest('hex');
  answer({
    schemaVersion: 1,
    dataset:       { file, contentHash, personCount: 0, edgeCount: 0 },
    question:      { name: 'person', args: { query: argumentsReceived[2], limit: 10, contact: false } },
    result:        { query: argumentsReceived[2], totalMatchCount: 0, matches: [] },
  }, 0);
}
answer({ error: { code: 'USAGE_ERROR', message: 'Example usage error: the fake does not answer this question.' } }, 2);
`;

/**
 * Write the fake under `directory` and return the folder to put first on `PATH`. The shim runs this
 * process's own Bun, so a `PATH` holding nothing but this folder still works.
 */
export function installFakeOrgchartTool(directory: string): string {
  const binDirectory = join(directory, 'bin');
  mkdirSync(binDirectory, { recursive: true });
  const scriptFile = join(directory, 'fake-teams-org.ts');
  writeFileSync(scriptFile, FAKE_TOOL_SOURCE);
  const shim = join(binDirectory, 'teams-org');
  writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptFile)} "$@"\n`);
  chmodSync(shim, 0o755);
  return binDirectory;
}
