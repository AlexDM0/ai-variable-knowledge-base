import { mkdtemp, rm } from 'fs/promises';
import { tmpdir }      from 'os';
import { join }        from 'path';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  test
} from 'bun:test';
import { writeTestCardSync } from '../../lib/knowledge/card/CardFixtures';
import type { CardDocument } from '../../lib/knowledge/card/CardSchema';
import { runVkb }            from '../../lib/tooling/dev/CliProcess';

const KB_DIRECTORY = '02 - Knowledgebase';
const SUMMARIES_DIRECTORY = 'summaries';
const SOUND_DOCUMENT_PATH = 'Finance/Quarterly deck.pptx';
const UNSOUND_DOCUMENT_PATH = 'Finance/Annual plan.pptx';

/** A record as the withdrawn `vkb card verify` wrote one. */
const recordedVerification = (sound: boolean) => ({
  sourceVersion:    1,
  extractionSha256: null,
  extractorVersion: 7,
  sound,
  unresolved:       sound ? [] : ['The headline figure on slide 3 could not be found in the text.'],
});

let workingDirectory: string;

beforeAll(async () => {
  workingDirectory = await mkdtemp(join(tmpdir(), 'vkb-status-'));
  const knowledgeBase = join(workingDirectory, KB_DIRECTORY);
  await Bun.write(
    join(workingDirectory, '.vkb', 'config.json'),
    JSON.stringify({
      corpus_name: 'Example', content_language: 'en', kb_dir: KB_DIRECTORY, summaries_dir: SUMMARIES_DIRECTORY
    }),
  );
  await Bun.write(
    join(knowledgeBase, 'manifest.json'),
    JSON.stringify({
      files: {
        [SOUND_DOCUMENT_PATH]: {
          path: SOUND_DOCUMENT_PATH, sha256: 'quarterly', size: 1, mtime: '2026-01-01', version: 1
        },
        [UNSOUND_DOCUMENT_PATH]: {
          path: UNSOUND_DOCUMENT_PATH, sha256: 'annual', size: 1, mtime: '2026-01-01', version: 1
        },
      },
    }),
  );
  for (const [documentPath, sound] of [[SOUND_DOCUMENT_PATH, true], [UNSOUND_DOCUMENT_PATH, false]] as const) {
    // Written around the card type, which no longer lets a card declare `verified`.
    const cardAsAnOlderVkbWroteIt = {
      sources:       [documentPath],
      title:         documentPath,
      sourceVersion: 1,
      purpose:       'A written reading of this deck.',
      keyPoints:     '- Revenue is reported for two regions.',
      verified:      recordedVerification(sound),
    } as unknown as Partial<CardDocument>;
    writeTestCardSync(join(knowledgeBase, SUMMARIES_DIRECTORY, documentPath.replace(/\.pptx$/, '.json')), cardAsAnOlderVkbWroteIt);
  }
});

afterAll(async () => {
  await rm(workingDirectory, { recursive: true, force: true });
});

describe('vkb status and a private config with an unusable source entry', () => {
  test('says so once, however many times the command reads the list', async () => {
    const statusCorpus = await mkdtemp(join(tmpdir(), 'vkb-status-sources-'));
    const privateHome = await mkdtemp(join(tmpdir(), 'vkb-status-sources-home-'));
    const sourceFolder = await mkdtemp(join(tmpdir(), 'vkb-status-sources-folder-'));
    try {
      const projectId = 'vkb-status-unusable-source-test';
      await Bun.write(
        join(statusCorpus, '.vkb', 'config.json'),
        JSON.stringify({
          corpus_name: 'Example', content_language: 'en', kb_dir: KB_DIRECTORY, project_id: projectId 
        }),
      );
      await Bun.write(join(statusCorpus, KB_DIRECTORY, 'manifest.json'), JSON.stringify({ files: {} }));
      await Bun.write(join(privateHome, projectId, 'config.json'), JSON.stringify({
        work_root: statusCorpus,
        sources:   [
          { kind: 'folder', path: sourceFolder, mount: 'Alpha' },
          { kind: 'example-kind-nobody-supports', path: '/Example Agency/elsewhere', mount: 'Beta' },
        ],
      }));
      const { standardError, exitCode } = await runVkb(['status'], { workingDirectory: statusCorpus, environment: { VKB_HOME: privateHome } });
      expect(exitCode, standardError).toBe(0);
      expect(standardError.split('unusable source entr').length - 1, standardError).toBe(1);
    } finally {
      for (const directory of [statusCorpus, privateHome, sourceFolder]) await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('vkb status and an old verification record', () => {
  test('prints no verification line, whatever the stored records say', async () => {
    const { standardOutput, standardError, exitCode } = await runVkb(['status'], { workingDirectory });
    expect(exitCode, standardError).toBe(0);
    // The command reached the card figures, so an absent line is not an early exit.
    expect(standardOutput).toContain('Cards awaiting prose  : none');
    expect(standardOutput).not.toMatch(/verif/i);
    expect(standardOutput).not.toContain('NOT sound');
  });
});
