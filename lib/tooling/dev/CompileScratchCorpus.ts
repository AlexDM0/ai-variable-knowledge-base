/**
 * A corpus in a temporary directory, and a probe process to run against it. `lib/platform/Paths.ts`
 * resolves the working directory once, at module load, so every scratch-corpus check runs in a fresh
 * process with `VKB_WORK_ROOT` already set; the directory is deleted whatever happens.
 */
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir }      from 'os';
import { join }        from 'path';

import { CARD_FILE_EXTENSION }                  from '../../knowledge/card/CardFiles';
import { emptyCardDocument, type CardDocument } from '../../knowledge/card/CardSchema';

export interface ScratchCorpusLayout {
  /** Keyed by path relative to `kb/summaries/`, without the extension. Build one with `cardStating`. */
  cards?:  Record<string, CardDocument>;
  /** Anything else, keyed by path relative to the working directory (`kb/index/bm25.json`, …). */
  files?:  Record<string, string>;
  /** Written into `.vkb/config.json`; `content_language` defaults to the `en` placeholder `vkb init` leaves. */
  config?: Record<string, unknown>;
}

/**
 * Write `layout` into a fresh working directory, run `probeSource` there with `VKB_WORK_ROOT` set, and
 * return the JSON on the probe's last stdout line (Bun and the library may print before it). Import
 * the library through `libraryModulePath()`: a relative specifier does not resolve out of a temp directory.
 */
export async function runScratchCorpusProbe<ProbeResult>(layout: ScratchCorpusLayout, probeSource: string): Promise<ProbeResult> {
  return withScratchCorpus(layout, async (workingDirectory) => {
    const probePath = join(workingDirectory, 'scratch-corpus-probe.ts');
    await Bun.write(probePath, probeSource);
    const probeProcess = Bun.spawn(['bun', 'run', probePath], {
      env:    { ...process.env, VKB_WORK_ROOT: workingDirectory },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [standardOutput, standardError, exitCode] = await Promise.all([
      new Response(probeProcess.stdout).text(),
      new Response(probeProcess.stderr).text(),
      probeProcess.exited,
    ]);
    if (exitCode !== 0) throw new Error(`the scratch-corpus probe exited with ${exitCode}:\n${standardError}`);
    const lastLine = standardOutput.trimEnd().split('\n').at(-1) ?? '';
    try {
      return JSON.parse(lastLine) as ProbeResult;
    } catch {
      throw new Error(`the scratch-corpus probe printed no JSON on its last line:\n${standardOutput}\n${standardError}`);
    }
  });
}

/** Create the temporary working directory, hand it to `useWorkingDirectory`, and remove it however that ends. */
export async function withScratchCorpus<Outcome>(
  layout: ScratchCorpusLayout,
  useWorkingDirectory: (workingDirectory: string) => Promise<Outcome>,
): Promise<Outcome> {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-scratch-corpus-'));
  try {
    await writeScratchCorpus(workingDirectory, layout);
    return await useWorkingDirectory(workingDirectory);
  } finally {
    await rm(workingDirectory, { recursive: true, force: true });
  }
}

/** Write a corpus layout into an existing directory; exposed for a test that makes its own. */
export async function writeScratchCorpus(workingDirectory: string, layout: ScratchCorpusLayout): Promise<void> {
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({ content_language: 'en', kb_dir: 'kb', ...layout.config }),
  );
  for (const [relativePath, card] of Object.entries(layout.cards ?? {})) {
    await Bun.write(join(workingDirectory, 'kb', 'summaries', `${relativePath}${CARD_FILE_EXTENSION}`), `${JSON.stringify(card, null, 2)}\n`);
  }
  for (const [relativePath, contents] of Object.entries(layout.files ?? {})) {
    await Bun.write(join(workingDirectory, relativePath), contents);
  }
}

/** A card about one document, filled in enough not to read as a stub. */
export function cardStating(sourceDocument: string): CardDocument {
  const card = emptyCardDocument();
  card.sourceVersion = 1;
  card.title = 'A card';
  card.sources = [sourceDocument];
  card.date = { text: '2024-03-01' };
  card.status = { text: 'current', value: 'current' };
  card.confidential = { text: 'no', value: false, markers: [] };
  card.purpose = `Something about ${sourceDocument}.`;
  card.keyPoints = '- One point.';
  return card;
}
