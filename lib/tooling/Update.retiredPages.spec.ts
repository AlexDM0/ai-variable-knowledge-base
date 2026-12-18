/**
 * `vkb update` step 9: the retired `dashboard.html` and `glossary.html` deleted, while a person's own
 * look-alike files and a symlink in a page's place are left alone; each removal is reported and a
 * second run finds nothing. Runs in a probe process (`WORK_ROOT` binds at import).
 */
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import { DEFAULTS }                                 from '../constants/CorpusDefaults';
import { runScratchCorpusProbe, withScratchCorpus } from './dev/CompileScratchCorpus';
import { libraryModulePath }                        from './dev/LibraryModule';

const GENERATED_PAGE = '<!doctype html><title>Example Agency — Knowledge Base Explorer</title>';

/** What an atomic write leaves beside a page when killed between open and rename. */
const INTERRUPTED_DASHBOARD_WRITE = 'dashboard.html.4242.0badc0de.tmp';

const NAMES_THAT_ONLY_LOOK_LIKE_PAGES = ['dashboard.html.bak', 'glossary.html.notes.tmp', 'Reports/dashboard.html'];

interface SweepReport {
  firstRun:          string[];
  secondRun:         string[];
  leftAfterSweep:    string[];
  symlinkRun:        string[];
  symlinkLeft:       boolean;
  symlinkTargetLeft: boolean;
}

async function measureSweep(): Promise<SweepReport> {
  const everyNameWritten = [
    'dashboard.html', 'glossary.html', INTERRUPTED_DASHBOARD_WRITE, ...NAMES_THAT_ONLY_LOOK_LIKE_PAGES, 'kb/dashboard.html', 'kb/glossary.html',
  ];
  return runScratchCorpusProbe<SweepReport>(
    {
      files: {
        'dashboard.html':              GENERATED_PAGE,
        'glossary.html':               GENERATED_PAGE,
        // The pre-Output layout kept the dashboard in the knowledge-base folder.
        'kb/dashboard.html':           GENERATED_PAGE,
        'kb/glossary.html':            GENERATED_PAGE,
        [INTERRUPTED_DASHBOARD_WRITE]: GENERATED_PAGE.slice(0, 20),
        'dashboard.html.bak':          GENERATED_PAGE,
        'glossary.html.notes.tmp':     'a note somebody kept beside the page, not a write vkb made',
        'Reports/dashboard.html':      'a report of Example Agency\'s own that only shares the name',
      },
    },
    [
      `import { removeRetiredGeneratedPages } from ${JSON.stringify(libraryModulePath('tooling/Update.ts'))};`,
      `import { WORK_ROOT } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
      'import { existsSync, lstatSync, symlinkSync } from "fs";',
      'import { join } from "path";',

      'const report = {};',
      'report.firstRun = removeRetiredGeneratedPages();',
      'report.secondRun = removeRetiredGeneratedPages();',
      `report.leftAfterSweep = ${JSON.stringify(everyNameWritten)}.filter((name) => existsSync(join(WORK_ROOT, name)));`,

      // A symlink where the page was, pointing at the person's own report.
      'symlinkSync(join(WORK_ROOT, "Reports", "dashboard.html"), join(WORK_ROOT, "dashboard.html"));',
      'report.symlinkRun = removeRetiredGeneratedPages();',
      'report.symlinkLeft = lstatSync(join(WORK_ROOT, "dashboard.html"), { throwIfNoEntry: false })?.isSymbolicLink() ?? false;',
      'report.symlinkTargetLeft = existsSync(join(WORK_ROOT, "Reports", "dashboard.html"));',
      'console.log(JSON.stringify(report));',
    ].join('\n'),
  );
}

describe('vkb update step 9 removes the generated pages vkb open replaced', () => {
  test('removes both pages and a leftover write, reports each, and leaves every other name alone', async () => {
    const report = await measureSweep();

    expect(report.firstRun).toEqual([
      'removed dashboard.html (retired — `vkb open` replaced the generated pages)',
      `removed ${INTERRUPTED_DASHBOARD_WRITE} (left by an interrupted write of a retired page)`,
      'removed glossary.html (retired — `vkb open` replaced the generated pages)',
      'removed kb/dashboard.html (retired — `vkb open` replaced the generated pages)',
      'removed kb/glossary.html (retired — `vkb open` replaced the generated pages)',
    ]);
    expect(report.leftAfterSweep).toEqual(NAMES_THAT_ONLY_LOOK_LIKE_PAGES);

    expect(report.secondRun).toEqual([]);

    // Not a plain file, so not a page vkb generated.
    expect(report.symlinkRun).toEqual([]);
    expect(report.symlinkLeft).toBe(true);
    expect(report.symlinkTargetLeft).toBe(true);
  }, 60000);
});

interface ProbeRun<ProbeResult> {
  result:         ProbeResult;
  standardOutput: string;
}

/** A probe with `answers` on its stdin, for the layout migration's prompt. */
async function runProbeAnswering<ProbeResult>(workingDirectory: string, probeSource: string, answers: string): Promise<ProbeRun<ProbeResult>> {
  const probePath = join(workingDirectory, `update-probe-${Math.random().toString(36).slice(2)}.ts`);
  await Bun.write(probePath, probeSource);
  const probeProcess = Bun.spawn(['bun', 'run', probePath], {
    env:    { ...process.env, VKB_WORK_ROOT: workingDirectory },
    stdin:  new TextEncoder().encode(answers),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [standardOutput, standardError, exitCode] = await Promise.all([
    new Response(probeProcess.stdout).text(), new Response(probeProcess.stderr).text(), probeProcess.exited,
  ]);
  if (exitCode !== 0) throw new Error(`the update probe exited with ${exitCode}:\n${standardOutput}\n${standardError}`);
  return { result: JSON.parse(standardOutput.trimEnd().split('\n').at(-1) ?? '') as ProbeResult, standardOutput };
}

describe('a working directory still on the pre-Output layout', () => {
  /** The migration moves no retired page; step 9 finds it in the knowledge base wherever it is. */
  test('the migration moves no retired page, and step 9 then removes both from the knowledge base', async () => {
    const legacyLayout = {
      files: {
        // No `output_dir` and a legacy knowledge-base name: the pre-Output layout.
        'kb/dashboard.html':      GENERATED_PAGE,
        'kb/glossary.html':       GENERATED_PAGE,
        'sources/Alpha/one.docx': 'a document of Example Agency\'s',
      },
    };
    const migratedKnowledgeBase = DEFAULTS.kb_dir;
    const outcome = await withScratchCorpus(legacyLayout, async (workingDirectory) => {
      const migration = await runProbeAnswering<{ outcome: string; pagesAtTheRoot: string[]; pagesInTheKnowledgeBase: string[] }>(workingDirectory, [
        `import { offerLegacyLayoutMigration } from ${JSON.stringify(libraryModulePath('tooling/Update.ts'))};`,
        `import { WORK_ROOT } from ${JSON.stringify(libraryModulePath('platform/Paths.ts'))};`,
        'import { existsSync, readFileSync } from "fs";',
        'import { join } from "path";',
        'const config = JSON.parse(readFileSync(join(WORK_ROOT, ".vkb", "config.json"), "utf8"));',
        'const outcome = await offerLegacyLayoutMigration(config);',
        'const pageNames = ["dashboard.html", "glossary.html"];',
        'console.log(JSON.stringify({',
        '  outcome,',
        '  pagesAtTheRoot: pageNames.filter((name) => existsSync(join(WORK_ROOT, name))),',
        `  pagesInTheKnowledgeBase: pageNames.filter((name) => existsSync(join(WORK_ROOT, ${JSON.stringify(migratedKnowledgeBase)}, name))),`,
        '}));',
      ].join('\n'), 'y\n');
      // A fresh process, as `vkb update` re-runs itself after a migration.
      const sweep = await runProbeAnswering<string[]>(workingDirectory, [
        `import { removeRetiredGeneratedPages } from ${JSON.stringify(libraryModulePath('tooling/Update.ts'))};`,
        'console.log(JSON.stringify(removeRetiredGeneratedPages()));',
      ].join('\n'), '');
      return { migration, sweep: sweep.result };
    });

    expect(outcome.migration.result.outcome).toBe('migrated');
    // The plan (every line but the probe's JSON) names no retired page.
    const planLines = outcome.migration.standardOutput.trimEnd().split('\n').slice(0, -1).join('\n');
    expect(planLines).toContain('Proposed migration');
    expect(planLines).not.toContain('dashboard.html');
    expect(outcome.migration.result.pagesAtTheRoot).toEqual([]);
    expect(outcome.migration.result.pagesInTheKnowledgeBase).toEqual(['dashboard.html', 'glossary.html']);
    expect(outcome.sweep).toEqual([
      `removed ${migratedKnowledgeBase}/dashboard.html (retired — \`vkb open\` replaced the generated pages)`,
      `removed ${migratedKnowledgeBase}/glossary.html (retired — \`vkb open\` replaced the generated pages)`,
    ]);
  }, 60000);
});
