/**
 * The render `vkb open` runs must refuse a document nobody can render before it reports a stage, so
 * the refusal is the route's own status rather than a failed outcome in the log. Runs in a probe
 * because `lib/platform/Paths.ts` resolves the working directory at module load.
 */
import { expect, test } from 'bun:test';

import { runVkb }                                   from '../../lib/tooling/dev/CliProcess';
import { runScratchCorpusProbe, withScratchCorpus } from '../../lib/tooling/dev/CompileScratchCorpus';
import { commandModulePath, libraryModulePath }     from '../../lib/tooling/dev/LibraryModule';

/** A document that exists: its bytes are no PDF, so the control's render fails — after its stage. */
const EXISTING_DOCUMENT = 'Finance/Statement 2026.pdf';
const TEXT_DOCUMENT = 'Finance/Meeting notes.txt';
const EXTENSIONLESS_DOCUMENT = 'Finance/Notes';
/** A document that exists, whose extraction folder the probe replaces with a symlink out of the tree. */
const LINKED_OUT_DOCUMENT = 'Legal/Contract 2026.pdf';
const SCRATCH_CORPUS = {
  files: {
    [`01 - Sources/${EXISTING_DOCUMENT}`]:      'not a PDF, only a placeholder a render will fail on',
    [`01 - Sources/${TEXT_DOCUMENT}`]:          'Plain meeting notes by Alex Example.',
    [`01 - Sources/${EXTENSIONLESS_DOCUMENT}`]: 'Notes by Alex Example, saved without an extension.',
    [`01 - Sources/${LINKED_OUT_DOCUMENT}`]:    'not a PDF either',
  },
};

const PROBE_SOURCE = [
  'import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "fs";',
  'import { tmpdir } from "os";',
  'import { join } from "path";',
  `import { renderDocument } from ${JSON.stringify(commandModulePath('document/DocumentCommand.ts'))};`,
  `import { EXTRACTED } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
  '',
  'const workingDirectory = import.meta.dir;',
  'const outsideDirectory = mkdtempSync(join(tmpdir(), "vkb-render-outside-"));',
  'const outsideFile = join(outsideDirectory, "outside.pdf");',
  'writeFileSync(outsideFile, "a file that is no part of any corpus");',
  'symlinkSync(outsideFile, join(workingDirectory, "01 - Sources", "Finance", "link to outside.pdf"));',
  // The document is in the working copy; its extraction folder's parent links out of the tree.
  'const extractionOutsideDirectory = mkdtempSync(join(tmpdir(), "vkb-render-extraction-outside-"));',
  'mkdirSync(EXTRACTED, { recursive: true });',
  'symlinkSync(extractionOutsideDirectory, join(EXTRACTED, "Legal"));',
  '',
  '/** Every entry under the working directory, so "nothing was written" is one comparison. */',
  'const snapshot = () => readdirSync(workingDirectory, { recursive: true }).map(String).sort();',
  '',
  'async function outcomeOf(documentPath) {',
  '  const reportedStages = [];',
  '  try {',
  '    const completion = await renderDocument(documentPath, (progress) => { reportedStages.push(progress.stage); });',
  '    return { completion, reportedStages };',
  '  } catch (error) {',
  '    return { status: error?.status ?? null, message: String(error?.message ?? error), reportedStages };',
  '  }',
  '}',
  '',
  'const before = snapshot();',
  'const refusals = {',
  '  parentTraversal: await outcomeOf("../../etc/hosts"),',
  '  absoluteOutside: await outcomeOf(outsideFile),',
  '  symlinkOut:      await outcomeOf("Finance/link to outside.pdf"),',
  '  missing:         await outcomeOf("Finance/nothing here.pdf"),',
  '  folder:          await outcomeOf("Finance"),',
  `  unsupportedFormat: await outcomeOf(${JSON.stringify(TEXT_DOCUMENT)}),`,
  `  extensionless:     await outcomeOf(${JSON.stringify(EXTENSIONLESS_DOCUMENT)}),`,
  `  extractionLinkedOut: await outcomeOf(${JSON.stringify(LINKED_OUT_DOCUMENT)}),`,
  `  wrongCase:         await outcomeOf(${JSON.stringify(EXISTING_DOCUMENT.toLowerCase())}),`,
  '  nulByte:           await outcomeOf("Finance/nothing\\u0000here.pdf"),',
  '};',
  'const afterRefusals = snapshot();',
  'const extractionOutsideEntries = readdirSync(extractionOutsideDirectory, { recursive: true }).map(String);',
  `const control = await outcomeOf(${JSON.stringify(EXISTING_DOCUMENT)});`,
  `const normalisedControl = await outcomeOf(${JSON.stringify(`${EXISTING_DOCUMENT}/.`)});`,
  'rmSync(outsideDirectory, { recursive: true, force: true });',
  'rmSync(extractionOutsideDirectory, { recursive: true, force: true });',
  'console.log(JSON.stringify({',
  '  refusals, control, normalisedControl, before, afterRefusals, outsideDirectory, extractionOutsideDirectory, extractionOutsideEntries,',
  '}));',
  '',
].join('\n');

interface Outcome {
  completion?:    unknown;
  status?:        number | null;
  message?:       string;
  reportedStages: string[];
}

interface ProbeReport {
  refusals:                   Record<string, Outcome>;
  control:                    Outcome;
  normalisedControl:          Outcome;
  before:                     string[];
  afterRefusals:              string[];
  outsideDirectory:           string;
  extractionOutsideDirectory: string;
  extractionOutsideEntries:   string[];
}

test('a render of a document nobody can render is refused with its own status, having reported and written nothing', async () => {
  const report = await runScratchCorpusProbe<ProbeReport>(SCRATCH_CORPUS, PROBE_SOURCE);
  const expectedStatuses = {
    parentTraversal:     400,
    absoluteOutside:     400,
    symlinkOut:          400,
    extractionLinkedOut: 400,
    missing:             404,
    folder:              404,
    wrongCase:           404,
    nulByte:             404,
    unsupportedFormat:   422,
    extensionless:       422,
  };
  for (const [name, status] of Object.entries(expectedStatuses)) {
    const outcome = report.refusals[name];
    expect(outcome?.status, `${name}: ${JSON.stringify(outcome)}`).toBe(status);
    // A stage reported before the refusal would demote it to a log line behind a 202.
    expect(outcome?.reportedStages, `${name} reported a stage before refusing`).toEqual([]);
  }
  expect(report.afterRefusals, 'a refused render wrote nothing into the working directory').toEqual(report.before);
  expect(JSON.stringify(report.refusals)).not.toContain(report.outsideDirectory);
  expect(JSON.stringify(report.refusals)).not.toContain('/etc/hosts');
  expect(report.extractionOutsideEntries, 'a refused render wrote where the extraction folder\'s link points').toEqual([]);
  expect(JSON.stringify(report.refusals)).not.toContain(report.extractionOutsideDirectory);

  expect(report.refusals['wrongCase']?.message).toContain(`it spells that path "${EXISTING_DOCUMENT}"`);
  expect(report.refusals['nulByte']?.message).toContain('Finance/nothing\\u0000here.pdf');
  expect(report.refusals['nulByte']?.message).not.toContain('\u0000');
  expect(report.refusals['extensionless']?.message).toContain('Cannot render: cannot render an extension-less file — supported: .pdf, ');

  // The control's bytes are no PDF, so its render may fail — as the run's outcome, never a 400/404.
  expect(report.control.reportedStages).toEqual([`Rendering ${EXISTING_DOCUMENT}`]);
  expect([400, 404]).not.toContain(report.control.status ?? 0);
  expect(report.normalisedControl.reportedStages).toEqual([`Rendering ${EXISTING_DOCUMENT}`]);
  expect(report.normalisedControl.message ?? '').not.toContain('extension-less');
  expect([400, 404]).not.toContain(report.normalisedControl.status ?? 0);
}, 30000);

test('vkb render answers the same paths with the words and the exit code it always did', async () => {
  await withScratchCorpus(SCRATCH_CORPUS, async (workingDirectory) => {
    const outside = await runVkb(['render', '../../etc/hosts'], { workingDirectory });
    expect(outside.exitCode).toBe(1);
    expect(outside.standardError).toContain('Cannot render: refusing to render "../../etc/hosts": it points outside the working copy.');
    const missing = await runVkb(['render', 'Finance/nothing here.pdf'], { workingDirectory });
    expect(missing.exitCode).toBe(1);
    expect(missing.standardError).toContain('Cannot render: not in the working copy: Finance/nothing here.pdf');
    const wrongCase = await runVkb(['render', EXISTING_DOCUMENT.toLowerCase()], { workingDirectory });
    expect(wrongCase.exitCode).toBe(1);
    expect(wrongCase.standardError).toContain(`The working copy spells it "${EXISTING_DOCUMENT}" — a path is matched exactly, case included.`);
  });
}, 30000);
