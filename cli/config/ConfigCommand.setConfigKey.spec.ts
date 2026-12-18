// A probe process, because `lib/platform/Paths.ts` resolves the working directory at module load.
import { expect, test } from 'bun:test';

import { runScratchCorpusProbe } from '../../lib/tooling/dev/CompileScratchCorpus';
import { commandModulePath }     from '../../lib/tooling/dev/LibraryModule';

interface Refusal {
  name:    string;
  status:  number | null;
  message: string;
}

interface ConfigProbeReport {
  unknownKey:              Refusal | null;
  resolutionOutOfRange:    Refusal | null;
  sourceRoot:              Refusal | null;
  unknownModel:            Refusal | null;
  projectId:               Refusal | null;
  fileUnchangedByRefusals: boolean;
  scalarSet:               unknown;
  listSet:                 unknown;
  view:                    { key: string; value: unknown; constraint: string }[];
}

const PROBE = [
  `import { configView, setConfigKey } from ${JSON.stringify(commandModulePath('config/ConfigCommand.ts'))};`,
  'import { readFileSync } from "fs";',
  'const configFile = `${process.env.VKB_WORK_ROOT}/.vkb/config.json`;',
  'const refusalOf = async (attempt: () => Promise<unknown>) => {',
  '  try { await attempt(); return null; } catch (error) {',
  '    return { name: (error as Error).name, status: (error as { status?: number }).status ?? null, message: (error as Error).message };',
  '  }',
  '};',
  'const before = readFileSync(configFile, "utf8");',
  'const report: Record<string, unknown> = {};',
  'report.unknownKey = await refusalOf(() => setConfigKey("corpus_title", "Example Agency"));',
  'report.resolutionOutOfRange = await refusalOf(() => setConfigKey("render_dpi", "9000"));',
  'report.sourceRoot = await refusalOf(() => setConfigKey("source_root", "/tmp"));',
  'report.unknownModel = await refusalOf(() => setConfigKey("embedding_model", "example-embedder"));',
  'report.projectId = await refusalOf(() => setConfigKey("project_id", "example-project"));',
  'report.fileUnchangedByRefusals = readFileSync(configFile, "utf8") === before;',
  'report.scalarSet = await setConfigKey("corpus_name", "Example Agency");',
  'report.listSet = await setConfigKey("confidential_markers", "vertrouwelijk, intern");',
  'report.view = (await configView()).keys;',
  'console.log(JSON.stringify(report));',
].join('\n');

test('refusals are thrown in the command\'s words and write nothing; a set is stored, reported and seen afresh', async () => {
  const report = await runScratchCorpusProbe<ConfigProbeReport>({ config: { corpus_name: 'VWO Example Corpus' } }, PROBE);

  expect(report.unknownKey).toMatchObject({ name: 'OperationRefusal', status: 400 });
  expect(report.unknownKey?.message).toStartWith('Unknown config key: corpus_title');
  expect(report.resolutionOutOfRange).toMatchObject({ name: 'OperationRefusal', status: 400 });
  expect(report.resolutionOutOfRange?.message).toContain('render_dpi must be between');
  expect(report.sourceRoot).toMatchObject({ name: 'OperationRefusal', status: 400 });
  expect(report.unknownModel).toMatchObject({ name: 'OperationRefusal', status: 400 });
  expect(report.unknownModel?.message).toStartWith('Unknown embedding model: "example-embedder".');
  expect(report.fileUnchangedByRefusals).toBe(true);

  expect(report.projectId).toMatchObject({ name: 'OperationRefusal', status: 400 });
  expect(report.projectId?.message).toStartWith('Unknown config key: project_id');
  const settableLine = `Settable keys: ${report.view.map((entry) => entry.key).join(', ')}`;
  expect(report.projectId?.message.split('\n')).toContain(settableLine);
  expect(report.unknownKey?.message.split('\n')).toContain(settableLine);
  expect(settableLine).not.toContain('source_root');

  expect(report.scalarSet).toEqual({ key: 'corpus_name', value: 'Example Agency', restartRequired: true });
  expect(report.listSet).toEqual({ key: 'confidential_markers', value: ['vertrouwelijk', 'intern'], restartRequired: true });

  const viewByKey = new Map(report.view.map((entry) => [entry.key, entry]));
  // The file as it stands now; the process that wrote it still holds the name it started with.
  expect(viewByKey.get('corpus_name')?.value).toBe('Example Agency');
  expect(viewByKey.get('confidential_markers')?.value).toEqual(['vertrouwelijk', 'intern']);
  expect(viewByKey.get('render_dpi')?.value).toBe(150);
  expect(viewByKey.has('source_root')).toBe(false);
  expect(report.view.every((entry) => entry.constraint.length > 0)).toBe(true);
});
