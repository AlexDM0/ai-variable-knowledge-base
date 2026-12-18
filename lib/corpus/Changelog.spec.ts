// Subprocess reads: `lib/platform/Paths.ts` resolves the working directory once at module load.
import { mkdtemp, rm, unlink } from 'fs/promises';
import { tmpdir }              from 'os';
import { join }                from 'path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';

import { libraryModulePath } from '../tooling/dev/LibraryModule';
import type { Event }        from './Changelog';

const IGNORED_DOCUMENT = 'Legal/settlement.docx';
const ALLOWED_DOCUMENT = 'Programme/deck.pptx';
const RENAMED_OUT_OF_IGNORED_FOLDER = 'Programme/rescued deck.pptx';

/** The checkpoint sits between the first two events, so the review window is the last three. */
const REVIEW_CHECKPOINT = '2026-01-02T12:00:00.000Z';

const CHANGELOG_EVENTS: Event[] = [
  {
    ts: '2026-01-01T00:00:00.000Z', type: 'new', path: IGNORED_DOCUMENT, version: 1 
  },
  {
    ts: '2026-01-02T00:00:00.000Z', type: 'new', path: ALLOWED_DOCUMENT, version: 1 
  },
  {
    ts: '2026-01-03T00:00:00.000Z', type: 'renamed', path: RENAMED_OUT_OF_IGNORED_FOLDER, old_path: 'Legal/draft deck.pptx' 
  },
  {
    ts: '2026-01-04T00:00:00.000Z', type: 'changed', path: ALLOWED_DOCUMENT, version: 2 
  },
  { ts: '2026-01-05T00:00:00.000Z', type: 'deleted', path: IGNORED_DOCUMENT },
];

interface ProbeResult {
  allEvents:             Event[];
  eventsSinceLastReview: Event[];
}

const temporaryDirectories: string[] = [];

async function createTemporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

afterAll(async () => {
  await Promise.all(temporaryDirectories.map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('readEvents and eventsSinceReview over a temporary working directory', () => {
  let workingDirectory: string;
  let probePath: string;
  let withoutLabelsFile: ProbeResult;
  let withLegalIgnored: ProbeResult;

  /** Read the changelog in a fresh process, so `lib/platform/Paths.ts` resolves this corpus. */
  async function runReadProbe(): Promise<ProbeResult> {
    const probeProcess = Bun.spawn(['bun', 'run', probePath], { env: { ...process.env, VKB_WORK_ROOT: workingDirectory }, stdout: 'pipe', stderr: 'pipe' });
    const [standardOutput, standardError, exitCode] = await Promise.all([
      new Response(probeProcess.stdout).text(),
      new Response(probeProcess.stderr).text(),
      probeProcess.exited,
    ]);
    if (exitCode !== 0) throw new Error(`the changelog read probe exited with ${exitCode}:\n${standardError}`);
    return JSON.parse(standardOutput.trimEnd().split('\n').at(-1) ?? '') as ProbeResult;
  }

  beforeAll(async () => {
    workingDirectory = await createTemporaryDirectory('vkb-changelog-');
    await Bun.write(join(workingDirectory, '.vkb', 'config.json'), JSON.stringify({ content_language: 'en', kb_dir: 'kb', docs_dir: 'docs' }));
    await Bun.write(join(workingDirectory, 'kb', 'changelog.jsonl'), CHANGELOG_EVENTS.map((event) => JSON.stringify(event)).join('\n') + '\n');
    await Bun.write(join(workingDirectory, 'kb', 'review.json'), JSON.stringify({ lastReviewed: REVIEW_CHECKPOINT }));

    probePath = join(workingDirectory, 'changelog-read-probe.ts');
    await Bun.write(
      probePath,
      [
        `import { eventsSinceReview, readEvents } from ${JSON.stringify(libraryModulePath('corpus/Changelog.ts'))};`,
        'console.log(JSON.stringify({ allEvents: await readEvents(), eventsSinceLastReview: await eventsSinceReview() }));',
      ].join('\n'),
    );

    // One fixture for both reads, so the unlabelled baseline cannot drift from the labelled one.
    withoutLabelsFile = await runReadProbe();
    const labelsFilePath = join(workingDirectory, '.vkb', 'labels.json');
    await Bun.write(labelsFilePath, JSON.stringify({ mode: 'blacklist', labels: { Legal: 'ignored' } }, null, 2));
    withLegalIgnored = await runReadProbe();
    await unlink(labelsFilePath);
  });

  test('with no labels file every logged event is returned, unchanged and in order', () => {
    expect(withoutLabelsFile.allEvents).toEqual(CHANGELOG_EVENTS);
    expect(withoutLabelsFile.eventsSinceLastReview).toEqual(CHANGELOG_EVENTS.slice(2));
  });

  test('no event naming an ignored document is returned', () => {
    const pathsReturned = withLegalIgnored.allEvents.map((event) => event.path);
    expect(pathsReturned).not.toContain(IGNORED_DOCUMENT);
    expect(withLegalIgnored.allEvents).toEqual([CHANGELOG_EVENTS[1]!, CHANGELOG_EVENTS[3]!]);
  });

  test('a rename is dropped when its old_path is ignored, even though the new path is allowed', () => {
    const renameEvent = CHANGELOG_EVENTS[2]!;
    expect(withoutLabelsFile.allEvents).toContainEqual(renameEvent);
    expect(withLegalIgnored.allEvents.map((event) => event.path)).not.toContain(RENAMED_OUT_OF_IGNORED_FOLDER);
    expect(withLegalIgnored.allEvents.some((event) => event.old_path !== undefined)).toBe(false);
  });

  test('eventsSinceReview inherits the filter, so the review window cannot resurrect an ignored document', () => {
    expect(withLegalIgnored.eventsSinceLastReview).toEqual([CHANGELOG_EVENTS[3]!]);
  });
});
