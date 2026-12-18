import {
  mkdtemp,
  readdir,
  rm,
  symlink
} from 'fs/promises';
import { tmpdir } from 'os';
import { join }   from 'path';
import {
  afterAll,
  describe,
  expect,
  test
} from 'bun:test';

import type { Manifest, ManifestRecord } from './Manifest';
import {
  DEFAULT_SOURCE_LABELS,
  allowedDocuments,
  effectiveLabelOf,
  ignoredDocumentPathsUnder,
  isDocumentAllowed,
  loadSourceLabels,
  migrateLabelsForRenames,
  normalizedLabelIndex,
  saveSourceLabels,
  sourceLabelsFingerprint,
  storedLabelKeyFor,
  type LabelsAfterMigration,
  type SourceLabel,
  type SourceLabels,
} from './SourceLabels';

/**
 * The reliability half at its untouched default. A fresh object per call: the index memoizes on the
 * record, and this suite must not rely on that memo.
 */
function unrated(): Pick<SourceLabels, 'reliabilityMode' | 'reliability'> {
  return { reliabilityMode: 'opt-out', reliability: {} };
}

const temporaryDirectories: string[] = [];

afterAll(async () => {
  for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
});

async function createTemporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

/** Run `body` with `console.error` captured, so a tolerance test can assert on the warning it emits. */
async function collectingWarnings<Result>(body: () => Promise<Result>): Promise<{ result: Result; warnings: string[] }> {
  const warnings: string[] = [];
  const originalConsoleError = console.error;
  console.error = (...messageParts: unknown[]) => void warnings.push(messageParts.join(' '));
  try {
    return { result: await body(), warnings };
  } finally {
    console.error = originalConsoleError;
  }
}

describe('effectiveLabelOf', () => {
  const nestedLabels: SourceLabels = {
    ...unrated(),
    mode:   'blacklist',
    labels: {
      Drafts:                       'ignored',
      'Drafts/final':               'data',
      'Drafts/final/rejected.docx': 'ignored',
    },
  };

  test('an exact entry beats every ancestor', () => {
    expect(effectiveLabelOf(nestedLabels, 'Drafts/final/rejected.docx')).toBe('ignored');
  });

  test('the deepest labeled ancestor wins over a shallower one', () => {
    expect(effectiveLabelOf(nestedLabels, 'Drafts/final/accepted.docx')).toBe('data');
    expect(effectiveLabelOf(nestedLabels, 'Drafts/early/sketch.docx')).toBe('ignored');
  });

  test('an unlabeled path falls through to the mode default, which differs per mode', () => {
    expect(effectiveLabelOf(nestedLabels, 'Reports/q1.docx')).toBe('data');
    expect(effectiveLabelOf({ ...nestedLabels, mode: 'whitelist' }, 'Reports/q1.docx')).toBe('ignored');
  });

  test('precedence is identical in whitelist mode — only the fallback changes', () => {
    const whitelisted: SourceLabels = { ...unrated(), mode: 'whitelist', labels: { Reports: 'data', 'Reports/internal': 'ignored' } };
    expect(effectiveLabelOf(whitelisted, 'Reports/q1.docx')).toBe('data');
    expect(effectiveLabelOf(whitelisted, 'Reports/internal/notes.docx')).toBe('ignored');
    expect(effectiveLabelOf(whitelisted, 'Elsewhere/q1.docx')).toBe('ignored');
  });

  test('a folder entry never matches a sibling whose name merely starts with it', () => {
    const labels: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { Draft: 'ignored' } };
    expect(effectiveLabelOf(labels, 'Drafts/plan.docx')).toBe('data');
    expect(effectiveLabelOf(labels, 'Draft/plan.docx')).toBe('ignored');
  });

  test('leading and trailing slashes in a hand-written key are not part of the path', () => {
    const labels: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { '/Drafts/': 'ignored' } };
    expect(effectiveLabelOf(labels, 'Drafts/plan.docx')).toBe('ignored');
  });

  test('a decomposed path matches a composed key, and the other way round', () => {
    const composedKey = 'Café/plan.docx'.normalize('NFC');
    const decomposedKey = 'Café/plan.docx'.normalize('NFD');
    expect(composedKey).not.toBe(decomposedKey); // the test is meaningless if these are already equal

    expect(effectiveLabelOf({ ...unrated(), mode: 'blacklist', labels: { [composedKey]: 'ignored' } }, decomposedKey)).toBe('ignored');
    expect(effectiveLabelOf({ ...unrated(), mode: 'blacklist', labels: { [decomposedKey]: 'ignored' } }, composedKey)).toBe('ignored');
    expect(effectiveLabelOf({ ...unrated(), mode: 'blacklist', labels: { ['Café'.normalize('NFD')]: 'ignored' } }, composedKey)).toBe('ignored');
  });

  test('isDocumentAllowed is the same question, phrased for a filter', () => {
    expect(isDocumentAllowed(nestedLabels, 'Drafts/final/accepted.docx')).toBe(true);
    expect(isDocumentAllowed(nestedLabels, 'Drafts/early/sketch.docx')).toBe(false);
  });

  /**
   * The memoized index must never change an answer: each precedence case is asked twice of one record
   * and once of a fresh record with the same entries, and all three must agree.
   */
  describe('memoization cannot change an answer', () => {
    const precedenceCases: { description: string; sourceLabels: SourceLabels; documentPath: string; expected: SourceLabel }[] = [
      {
        description: 'an exact entry', sourceLabels: nestedLabels, documentPath: 'Drafts/final/rejected.docx', expected: 'ignored' 
      },
      {
        description: 'the deepest ancestor', sourceLabels: nestedLabels, documentPath: 'Drafts/final/accepted.docx', expected: 'data' 
      },
      {
        description: 'a shallower ancestor', sourceLabels: nestedLabels, documentPath: 'Drafts/early/sketch.docx', expected: 'ignored' 
      },
      {
        description: 'the blacklist default', sourceLabels: nestedLabels, documentPath: 'Reports/q1.docx', expected: 'data' 
      },
      {
        description:  'the whitelist default',
        sourceLabels: { ...unrated(), mode: 'whitelist', labels: { Reports: 'data', 'Reports/internal': 'ignored' } },
        documentPath: 'Elsewhere/q1.docx',
        expected:     'ignored',
      },
      {
        description:  'an anchored, decomposed key',
        sourceLabels: { ...unrated(), mode: 'blacklist', labels: { [`/${'Café'.normalize('NFD')}/`]: 'ignored' } },
        documentPath: 'Café/plan.docx'.normalize('NFC'),
        expected:     'ignored',
      },
      {
        description:  'a sibling whose name merely starts with a folder entry',
        sourceLabels: { ...unrated(), mode: 'blacklist', labels: { Draft: 'ignored' } },
        documentPath: 'Drafts/plan.docx',
        expected:     'data',
      },
    ];

    for (const {
      description, sourceLabels, documentPath, expected 
    } of precedenceCases) {
      test(`${description} answers the same warm, cold and repeated`, () => {
        const coldRecord: SourceLabels = { ...unrated(), mode: sourceLabels.mode, labels: { ...sourceLabels.labels } };
        expect(effectiveLabelOf(sourceLabels, documentPath)).toBe(expected);
        expect(effectiveLabelOf(sourceLabels, documentPath)).toBe(expected);
        expect(effectiveLabelOf(coldRecord, documentPath)).toBe(expected);
      });
    }

    test('two records that differ are never answered from each other\'s index', () => {
      const ignoringDrafts: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { Drafts: 'ignored' } };
      const allowingDrafts: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { Drafts: 'data' } };
      expect(effectiveLabelOf(ignoringDrafts, 'Drafts/plan.docx')).toBe('ignored');
      expect(effectiveLabelOf(allowingDrafts, 'Drafts/plan.docx')).toBe('data');
      expect(effectiveLabelOf(ignoringDrafts, 'Drafts/plan.docx')).toBe('ignored');
    });

    /** The index is keyed on the label record, so a spread changing only the mode shares it and must still use the new mode. */
    test('a mode changed by spreading the same record still resolves through the new mode', () => {
      const asBlacklist: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { Reports: 'data' } };
      expect(effectiveLabelOf(asBlacklist, 'Elsewhere/q1.docx')).toBe('data');
      expect(effectiveLabelOf({ ...asBlacklist, mode: 'whitelist' }, 'Elsewhere/q1.docx')).toBe('ignored');
      expect(effectiveLabelOf({ ...asBlacklist, mode: 'whitelist' }, 'Reports/q1.docx')).toBe('data');
    });
  });
});

describe('allowedDocuments', () => {
  function manifestRecordFor(path: string, status?: string): ManifestRecord {
    return {
      path, sha256: '0'.repeat(64), size: 1, mtime: '2026-01-01T00:00:00Z', version: 1, ...(status ? { status } : {}) 
    };
  }

  test('filters the active documents, leaving deleted ones out as activeDocuments already does', () => {
    const manifest: Manifest = {
      files: {
        'Drafts/sketch.docx': manifestRecordFor('Drafts/sketch.docx'),
        'Reports/q1.docx':    manifestRecordFor('Reports/q1.docx'),
        'Reports/q2.docx':    manifestRecordFor('Reports/q2.docx', 'deleted'),
      },
    };
    const allowed = allowedDocuments(manifest, { ...unrated(), mode: 'blacklist', labels: { Drafts: 'ignored' } });
    expect(allowed.map(([relativePath]) => relativePath)).toEqual(['Reports/q1.docx']);
  });

  test('an empty labels file leaves every active document in place', () => {
    const manifest: Manifest = { files: { 'Reports/q1.docx': manifestRecordFor('Reports/q1.docx') } };
    expect(allowedDocuments(manifest, DEFAULT_SOURCE_LABELS).map(([relativePath]) => relativePath)).toEqual(['Reports/q1.docx']);
  });
});

describe('loadSourceLabels', () => {
  async function loadFromContents(contents: string | null): Promise<{ result: SourceLabels; warnings: string[] }> {
    const directory = await createTemporaryDirectory('vkb-labels-load-');
    const labelsFilePath = join(directory, 'labels.json');
    if (contents !== null) await Bun.write(labelsFilePath, contents);
    return await collectingWarnings(() => loadSourceLabels(labelsFilePath));
  }

  test('a missing file is the permissive default, and says nothing about it', async () => {
    const { result, warnings } = await loadFromContents(null);
    expect(result).toEqual({ ...unrated(), mode: 'blacklist', labels: {} });
    expect(warnings).toEqual([]);
  });

  test('a well-formed file round-trips', async () => {
    const { result, warnings } = await loadFromContents(JSON.stringify({ mode: 'whitelist', labels: { Reports: 'data' } }));
    expect(result).toEqual({ ...unrated(), mode: 'whitelist', labels: { Reports: 'data' } });
    expect(warnings).toEqual([]);
  });

  test('invalid JSON degrades to the default with a warning rather than throwing', async () => {
    const { result, warnings } = await loadFromContents('{"mode": "blacklist", "labels": {');
    expect(result).toEqual({ ...unrated(), mode: 'blacklist', labels: {} });
    expect(warnings.join('\n')).toContain('not valid JSON');
  });

  test('valid JSON that is not an object degrades to the default', async () => {
    const { result, warnings } = await loadFromContents('["Drafts"]');
    expect(result).toEqual({ ...unrated(), mode: 'blacklist', labels: {} });
    expect(warnings.join('\n')).toContain('does not hold a JSON object');
  });

  test('an unknown mode reads as blacklist, keeping the labels it can understand', async () => {
    const { result, warnings } = await loadFromContents(JSON.stringify({ mode: 'greylist', labels: { Drafts: 'ignored' } }));
    expect(result).toEqual({ ...unrated(), mode: 'blacklist', labels: { Drafts: 'ignored' } });
    expect(warnings.join('\n')).toContain('unknown mode');
  });

  test('entries with a value that is not a label are dropped, the rest survive', async () => {
    const { result, warnings } = await loadFromContents(JSON.stringify({ mode: 'blacklist', labels: { Drafts: 'maybe', Reports: 'ignored', '': 'data' } }));
    expect(result).toEqual({ ...unrated(), mode: 'blacklist', labels: { Reports: 'ignored' } });
    expect(warnings.length).toBe(2);
  });

  test('keys are normalized on the way in, so the stored spelling never decides a match', async () => {
    const { result } = await loadFromContents(JSON.stringify({ mode: 'blacklist', labels: { [`/${'Café'.normalize('NFD')}/`]: 'ignored' } }));
    expect(Object.keys(result.labels)).toEqual(['Café'.normalize('NFC')]);
  });

  test('a folder called __proto__ is stored as a label, not applied to the prototype', async () => {
    const { result } = await loadFromContents('{"mode": "blacklist", "labels": {"__proto__": "ignored"}}');
    expect(effectiveLabelOf(result, '__proto__/secret.docx')).toBe('ignored');
    expect(Object.getPrototypeOf(result.labels)).toBe(Object.prototype);
  });
});

describe('saveSourceLabels', () => {
  test('writes sorted, 2-space JSON and leaves no temporary file behind', async () => {
    const directory = await createTemporaryDirectory('vkb-labels-save-');
    const labelsFilePath = join(directory, '.vkb', 'labels.json');
    await saveSourceLabels({ ...unrated(), mode: 'whitelist', labels: { Zeta: 'data', Alpha: 'data' } }, labelsFilePath);

    expect(await Bun.file(labelsFilePath).text()).toBe(
      [
        '{',
        '  "mode": "whitelist",',
        '  "labels": {',
        '    "Alpha": "data",',
        '    "Zeta": "data"',
        '  },',
        '  "reliabilityMode": "opt-out",',
        '  "reliability": {}',
        '}',
        '',
      ].join('\n'),
    );
    expect(await readdir(join(directory, '.vkb'))).toEqual(['labels.json']);
  });

  test('keeps every explicit entry, including ones an ancestor or the mode default already implies', async () => {
    const directory = await createTemporaryDirectory('vkb-labels-prune-');
    const labelsFilePath = join(directory, 'labels.json');
    const written: SourceLabels = {
      ...unrated(),
      mode:   'blacklist',
      labels: {
        'Zeta/deep/nested': 'ignored', // agrees with Zeta/deep, and is still its own decision
        Alpha:              'data', // agrees with the blacklist default only — a mode flip must not lose it
        Zeta:               'ignored',
        'Zeta/deep':        'ignored', // agrees with Zeta
        'Zeta/keep.docx':   'data', // contradicts its ancestor
      },
    };
    await saveSourceLabels(written, labelsFilePath);

    const reloaded = await loadSourceLabels(labelsFilePath);
    expect(Object.keys(reloaded.labels)).toEqual(['Alpha', 'Zeta', 'Zeta/deep', 'Zeta/deep/nested', 'Zeta/keep.docx']);
    for (const documentPath of ['Zeta/deep/nested/x.docx', 'Zeta/deep/y.docx', 'Zeta/keep.docx', 'Alpha/a.docx', 'Other/b.docx']) {
      expect(effectiveLabelOf(reloaded, documentPath)).toBe(effectiveLabelOf(written, documentPath));
    }
  });

  /** An entry agreeing with its ancestor is still a decision and must not be pruned on save. */
  test('an explicit descendant survives its ancestor being flipped back', async () => {
    const directory = await createTemporaryDirectory('vkb-labels-descendant-');
    const labelsFilePath = join(directory, 'labels.json');
    await saveSourceLabels({ ...unrated(), mode: 'blacklist', labels: { 'Legal/nda.docx': 'ignored', Legal: 'ignored' } }, labelsFilePath);

    const afterFolderWasIgnored = await loadSourceLabels(labelsFilePath);
    expect(afterFolderWasIgnored.labels['Legal/nda.docx']).toBe('ignored');

    await saveSourceLabels({ ...unrated(), mode: 'blacklist', labels: { ...afterFolderWasIgnored.labels, Legal: 'data' } }, labelsFilePath);
    const afterFlip = await loadSourceLabels(labelsFilePath);
    expect(effectiveLabelOf(afterFlip, 'Legal/nda.docx')).toBe('ignored');
    expect(effectiveLabelOf(afterFlip, 'Legal/msa.docx')).toBe('data');
  });

  test('the same holds the other way round, for a document explicitly kept under a folder later ignored', async () => {
    const directory = await createTemporaryDirectory('vkb-labels-descendant-inverse-');
    const labelsFilePath = join(directory, 'labels.json');
    await saveSourceLabels({ ...unrated(), mode: 'blacklist', labels: { 'Legal/msa.docx': 'data', Legal: 'data' } }, labelsFilePath);

    const afterFolderWasAllowed = await loadSourceLabels(labelsFilePath);
    await saveSourceLabels({ ...unrated(), mode: 'blacklist', labels: { ...afterFolderWasAllowed.labels, Legal: 'ignored' } }, labelsFilePath);
    const afterFlip = await loadSourceLabels(labelsFilePath);
    expect(effectiveLabelOf(afterFlip, 'Legal/msa.docx')).toBe('data');
    expect(effectiveLabelOf(afterFlip, 'Legal/nda.docx')).toBe('ignored');
  });

  test('two spellings of one path are still collapsed, since they are one decision written twice', async () => {
    const directory = await createTemporaryDirectory('vkb-labels-spellings-');
    const labelsFilePath = join(directory, 'labels.json');
    await saveSourceLabels({ ...unrated(), mode: 'blacklist', labels: { [`/${'Café'.normalize('NFD')}/`]: 'ignored', ['Café'.normalize('NFC')]: 'ignored' } }, labelsFilePath);
    expect(Object.keys((await loadSourceLabels(labelsFilePath)).labels)).toEqual(['Café'.normalize('NFC')]);
  });

  test('a whitelist keeps an entry that merely restates its default, since flipping the mode must not rewrite intent', async () => {
    const directory = await createTemporaryDirectory('vkb-labels-whitelist-');
    const labelsFilePath = join(directory, 'labels.json');
    await saveSourceLabels({ ...unrated(), mode: 'whitelist', labels: { Drafts: 'ignored' } }, labelsFilePath);
    expect((await loadSourceLabels(labelsFilePath)).labels).toEqual({ Drafts: 'ignored' });
  });

  test('saving twice produces byte-identical files whatever order the entries were built in', async () => {
    const directory = await createTemporaryDirectory('vkb-labels-stable-');
    const firstPath = join(directory, 'first.json');
    const secondPath = join(directory, 'second.json');
    await saveSourceLabels({ ...unrated(), mode: 'blacklist', labels: { Beta: 'ignored', Alpha: 'data' } }, firstPath);
    await saveSourceLabels({ ...unrated(), mode: 'blacklist', labels: { Alpha: 'data', Beta: 'ignored' } }, secondPath);
    expect(await Bun.file(firstPath).text()).toBe(await Bun.file(secondPath).text());
  });
});

describe('ignoredDocumentPathsUnder', () => {
  async function createDocumentsRoot(relativePaths: readonly string[]): Promise<string> {
    const directory = await createTemporaryDirectory('vkb-labels-docs-');
    for (const relativePath of relativePaths) await Bun.write(join(directory, ...relativePath.split('/')), 'content');
    return directory;
  }

  test('returns the sorted corpus-relative paths whose effective label is ignored', async () => {
    const documentsRoot = await createDocumentsRoot(['Reports/q2.docx', 'Drafts/early/sketch.docx', 'Drafts/final/accepted.docx', 'Reports/q1.docx']);
    const ignoredPaths = await ignoredDocumentPathsUnder({ ...unrated(), mode: 'blacklist', labels: { Drafts: 'ignored', 'Drafts/final': 'data' } }, documentsRoot);
    expect(ignoredPaths).toEqual(['Drafts/early/sketch.docx']);
  });

  test('in whitelist mode everything unlabeled is ignored', async () => {
    const documentsRoot = await createDocumentsRoot(['Reports/q1.docx', 'Drafts/sketch.docx']);
    expect(await ignoredDocumentPathsUnder({ ...unrated(), mode: 'whitelist', labels: { Reports: 'data' } }, documentsRoot)).toEqual(['Drafts/sketch.docx']);
  });

  test('applies the same skip rules py/sync.py does, so both walks agree on what a document is', async () => {
    const documentsRoot = await createDocumentsRoot([
      'Drafts/plan.docx',
      'Drafts/.DS_Store',
      'Drafts/~$plan.docx',
      'Drafts/.hidden.docx',
      '.claude/session.docx',
      'Drafts/.cache/entry.docx',
    ]);
    expect(await ignoredDocumentPathsUnder({ ...unrated(), mode: 'whitelist', labels: {} }, documentsRoot)).toEqual(['Drafts/plan.docx']);
  });

  test.skipIf(process.platform === 'win32')('a symlinked document is never walked, since it points outside the working copy', async () => {
    const documentsRoot = await createDocumentsRoot(['Drafts/plan.docx']);
    const outsideDirectory = await createTemporaryDirectory('vkb-labels-outside-');
    await Bun.write(join(outsideDirectory, 'elsewhere.docx'), 'content');
    await symlink(join(outsideDirectory, 'elsewhere.docx'), join(documentsRoot, 'Drafts', 'linked.docx'));
    expect(await ignoredDocumentPathsUnder({ ...unrated(), mode: 'whitelist', labels: {} }, documentsRoot)).toEqual(['Drafts/plan.docx']);
  });

  test('a documents root that does not exist yields nothing instead of throwing', async () => {
    expect(await ignoredDocumentPathsUnder({ ...unrated(), mode: 'whitelist', labels: {} }, join(tmpdir(), 'vkb-labels-absent-root'))).toEqual([]);
  });

  test('a decomposed filename on disk still matches a composed label', async () => {
    const documentsRoot = await createDocumentsRoot([`${'Café'.normalize('NFD')}/plan.docx`]);
    const ignoredPaths = await ignoredDocumentPathsUnder({ ...unrated(), mode: 'blacklist', labels: { ['Café'.normalize('NFC')]: 'ignored' } }, documentsRoot);
    expect(ignoredPaths.map((path) => path.normalize('NFC'))).toEqual([`${'Café'.normalize('NFC')}/plan.docx`]);
  });
});

/** A fingerprint that stays put when labels moved leaves search answering from out-of-scope documents. */
describe('sourceLabelsFingerprint', () => {
  test('is stable across key order, so a UI that rewrites the file does not force a rebuild', () => {
    const oneOrder: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { Zeta: 'ignored', Alpha: 'data', Middle: 'ignored' } };
    const anotherOrder: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { Middle: 'ignored', Alpha: 'data', Zeta: 'ignored' } };
    expect(sourceLabelsFingerprint(oneOrder)).toBe(sourceLabelsFingerprint(anotherOrder));
  });

  test('is stable across the spellings that name the same path, exactly as resolution is', () => {
    const composed: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { ['Café'.normalize('NFC')]: 'ignored' } };
    const decomposedAndAnchored: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { [`/${'Café'.normalize('NFD')}/`]: 'ignored' } };
    expect(sourceLabelsFingerprint(composed)).toBe(sourceLabelsFingerprint(decomposedAndAnchored));
    expect(effectiveLabelOf(composed, 'Café/plan.docx')).toBe(effectiveLabelOf(decomposedAndAnchored, 'Café/plan.docx'));
  });

  test('changes when the mode changes, even though not one label entry moved', () => {
    const labels = { Reports: 'data' } as const;
    expect(sourceLabelsFingerprint({ ...unrated(), mode: 'blacklist', labels: { ...labels } })).not.toBe(
      sourceLabelsFingerprint({ ...unrated(), mode: 'whitelist', labels: { ...labels } }),
    );
  });

  test('changes on every kind of edit a user can make to a single entry', () => {
    const before = sourceLabelsFingerprint({ ...unrated(), mode: 'blacklist', labels: { Drafts: 'ignored' } });
    expect(sourceLabelsFingerprint({ ...unrated(), mode: 'blacklist', labels: { Drafts: 'data' } })).not.toBe(before);
    expect(sourceLabelsFingerprint({ ...unrated(), mode: 'blacklist', labels: { Drafts: 'ignored', Reports: 'ignored' } })).not.toBe(before);
    expect(sourceLabelsFingerprint({ ...unrated(), mode: 'blacklist', labels: {} })).not.toBe(before);
    expect(sourceLabelsFingerprint({ ...unrated(), mode: 'blacklist', labels: { 'Drafts/early': 'ignored' } })).not.toBe(before);
  });

  test('the permissive default and a missing labels file fingerprint alike, so an unlabeled corpus never rebuilds twice', async () => {
    const directory = await createTemporaryDirectory('vkb-labels-fingerprint-');
    const loadedFromNothing = await loadSourceLabels(join(directory, 'labels.json'));
    expect(sourceLabelsFingerprint(loadedFromNothing)).toBe(sourceLabelsFingerprint(DEFAULT_SOURCE_LABELS));
  });

  /**
   * Two keys normalizing alike: resolution keeps the later entry and the fingerprint must hash the
   * same one. The swapped pair tests "last wins" rather than "`ignored` wins".
   */
  test('two spellings of one path collide the way resolution collides them — last wins, in both', () => {
    const collidingSpellings: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { '/Drafts/': 'ignored', Drafts: 'data' } };
    const lastSpellingAlone: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { Drafts: 'data' } };
    const firstSpellingAlone: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { Drafts: 'ignored' } };

    expect(effectiveLabelOf(collidingSpellings, 'Drafts/plan.docx')).toBe('data');
    expect(sourceLabelsFingerprint(collidingSpellings)).toBe(sourceLabelsFingerprint(lastSpellingAlone));
    expect(sourceLabelsFingerprint(collidingSpellings)).not.toBe(sourceLabelsFingerprint(firstSpellingAlone));

    const reversed: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { Drafts: 'data', '/Drafts/': 'ignored' } };
    expect(effectiveLabelOf(reversed, 'Drafts/plan.docx')).toBe('ignored');
    expect(sourceLabelsFingerprint(reversed)).toBe(sourceLabelsFingerprint(firstSpellingAlone));

    // The golden value, so a change to the canonical form has to be seen rather than inferred.
    expect(sourceLabelsFingerprint(collidingSpellings)).toBe('578dabf254fb2426');
  });

  /** A key normalizing to nothing names no path, so the fingerprint drops it as the index does. */
  test('a key that normalizes to nothing is dropped by the fingerprint exactly as the index drops it', () => {
    const withEmptyKeys: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { '': 'ignored', '///': 'ignored', Drafts: 'ignored' } };
    expect(effectiveLabelOf(withEmptyKeys, 'Reports/q1.docx')).toBe('data');
    expect(sourceLabelsFingerprint(withEmptyKeys)).toBe(sourceLabelsFingerprint({ ...unrated(), mode: 'blacklist', labels: { Drafts: 'ignored' } }));
  });

  test('is a short stable hex digest rather than the labels themselves, since the index is read by humans too', () => {
    const fingerprint = sourceLabelsFingerprint({ ...unrated(), mode: 'blacklist', labels: { Drafts: 'ignored' } });
    expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
    // Deterministic across processes: an index built yesterday is compared against labels fingerprinted today.
    expect(fingerprint).toBe('cd4258d1669c94f2');
  });
});

/**
 * `migrateLabelsForRenames` reads the labels file, never a record handed in, so a commit saved while
 * a sync ran is not overwritten. Each case writes its starting labels to the file.
 */
describe('migrateLabelsForRenames', () => {
  async function labelsFileIn(prefix: string): Promise<string> {
    return join(await createTemporaryDirectory(prefix), 'labels.json');
  }

  const labelsOnDisk = async (labelsFilePath: string): Promise<SourceLabels> =>
    JSON.parse(await Bun.file(labelsFilePath).text()) as SourceLabels;

  function labels(mode: SourceLabels['mode'], entries: Record<string, SourceLabel>): SourceLabels {
    return { ...unrated(), mode, labels: { ...entries } };
  }

  /** The labels a sync started from, written where the migration reads them, and then the migration. */
  async function migrateThroughFile(
    startingLabels: SourceLabels,
    renames: { oldPath: string; newPath: string }[],
    labelsFilePath: string,
  ): Promise<LabelsAfterMigration> {
    await Bun.write(labelsFilePath, JSON.stringify(startingLabels));
    return migrateLabelsForRenames(renames, labelsFilePath);
  }

  test('moves an exact label to the new path, in its answer and on disk', async () => {
    const labelsFilePath = await labelsFileIn('vkb-labels-rename-');
    const sourceLabels = labels('whitelist', { 'Programma/organogram/teams.png': 'data' });
    const { migrations, sourceLabels: afterMigration } = await migrateThroughFile(
      sourceLabels,
      [{ oldPath: 'Programma/organogram/teams.png', newPath: 'Programma/organogram/teams v2.png' }],
      labelsFilePath,
    );

    expect(migrations).toEqual([
      {
        record: 'label', oldPath: 'Programma/organogram/teams.png', newPath: 'Programma/organogram/teams v2.png', label: 'data', blockedByExistingLabel: null 
      },
    ]);
    // In its answer too: the caller enforces these labels next, which would delete the card otherwise.
    expect(afterMigration.labels).toEqual({ 'Programma/organogram/teams v2.png': 'data' });
    expect((await labelsOnDisk(labelsFilePath)).labels).toEqual({ 'Programma/organogram/teams v2.png': 'data' });
  });

  test('keeps what was saved to the file after the caller read it — a commit made while a sync ran', async () => {
    const labelsFilePath = await labelsFileIn('vkb-labels-rename-');
    await Bun.write(labelsFilePath, JSON.stringify(labels('blacklist', { 'Programma/a.png': 'data' })));
    const labelsTheSyncLoaded = await loadSourceLabels(labelsFilePath);
    // A Labels tab commits "Other ignored" while the sync mirrors and classifies.
    await Bun.write(labelsFilePath, JSON.stringify(labels('blacklist', { 'Programma/a.png': 'data', Other: 'ignored' })));

    const { sourceLabels: afterMigration } = await migrateLabelsForRenames([{ oldPath: 'Programma/a.png', newPath: 'Programma/b.png' }], labelsFilePath);

    expect((await labelsOnDisk(labelsFilePath)).labels).toEqual({ 'Programma/b.png': 'data', Other: 'ignored' });
    expect(afterMigration.labels).toEqual({ 'Programma/b.png': 'data', Other: 'ignored' });
    expect(labelsTheSyncLoaded.labels).toEqual({ 'Programma/a.png': 'data' });
  });

  test('an `ignored` label follows too — a document excluded on purpose stays excluded', async () => {
    const labelsFilePath = await labelsFileIn('vkb-labels-rename-');
    const sourceLabels = labels('blacklist', { 'Programma/Lezen/Handboek.pdf': 'ignored' });
    const { sourceLabels: afterMigration } = await migrateThroughFile(
      sourceLabels,
      [{ oldPath: 'Programma/Lezen/Handboek.pdf', newPath: 'Programma/Lezen/Handboek (2026).pdf' }],
      labelsFilePath,
    );
    expect(afterMigration.labels).toEqual({ 'Programma/Lezen/Handboek (2026).pdf': 'ignored' });
  });

  test('leaves an inherited label alone — the ancestor still matches', async () => {
    // The folder entry already answers for the new path; no exact entry per renamed file.
    const labelsFilePath = await labelsFileIn('vkb-labels-rename-');
    const sourceLabels = labels('whitelist', { 'Programma/onderzoek': 'data' });
    const { migrations, sourceLabels: afterMigration } = await migrateThroughFile(
      sourceLabels,
      [{ oldPath: 'Programma/onderzoek/interview.docx', newPath: 'Programma/onderzoek/interview v2.docx' }],
      labelsFilePath,
    );
    expect(migrations).toEqual([]);
    expect(afterMigration.labels).toEqual({ 'Programma/onderzoek': 'data' });
  });

  test('refuses to overwrite a label the new path already carries, and reports it', async () => {
    const labelsFilePath = await labelsFileIn('vkb-labels-rename-');
    const sourceLabels = labels('whitelist', { 'Programma/a.png': 'data', 'Programma/b.png': 'ignored' });
    const { migrations, sourceLabels: afterMigration } = await migrateThroughFile(
      sourceLabels,
      [{ oldPath: 'Programma/a.png', newPath: 'Programma/b.png' }],
      labelsFilePath,
    );

    expect(migrations).toEqual([{
      record: 'label', oldPath: 'Programma/a.png', newPath: 'Programma/b.png', label: 'data', blockedByExistingLabel: 'ignored' 
    }]);
    // Both decisions stand: only a person knows which one survives.
    expect(afterMigration.labels).toEqual({ 'Programma/a.png': 'data', 'Programma/b.png': 'ignored' });
  });

  test('finds the entry however its key was spelled', async () => {
    // Stored keys keep the typed spelling; the match must normalize.
    const labelsFilePath = await labelsFileIn('vkb-labels-rename-');
    const sourceLabels = labels('whitelist', { ['/Programma/Coördinatie.png/'.normalize('NFD')]: 'data' });
    const { sourceLabels: afterMigration } = await migrateThroughFile(
      sourceLabels,
      [{ oldPath: 'Programma/Coördinatie.png', newPath: 'Programma/Coordination.png' }],
      labelsFilePath,
    );
    expect(afterMigration.labels).toEqual({ 'Programma/Coordination.png': 'data' });
  });

  test('writes nothing when no exact label moved', async () => {
    const labelsFilePath = await labelsFileIn('vkb-labels-rename-');
    const sourceLabels = labels('whitelist', { 'Programma/onderzoek': 'data' });
    await migrateThroughFile(sourceLabels, [{ oldPath: 'Programma/other.docx', newPath: 'Programma/other v2.docx' }], labelsFilePath);
    // Nothing saved: a save would reformat the file.
    expect(await Bun.file(labelsFilePath).text()).toBe(JSON.stringify(sourceLabels));
  });

  test('handles several renames in one sync with a single write', async () => {
    const labelsFilePath = await labelsFileIn('vkb-labels-rename-');
    const sourceLabels = labels('whitelist', { 'Programma/a.png': 'data', 'Programma/b.pdf': 'ignored' });
    const { migrations } = await migrateThroughFile(
      sourceLabels,
      [
        { oldPath: 'Programma/a.png', newPath: 'Programma/moved/a.png' },
        { oldPath: 'Programma/b.pdf', newPath: 'Programma/moved/b.pdf' },
      ],
      labelsFilePath,
    );
    expect(migrations).toHaveLength(2);
    expect((await labelsOnDisk(labelsFilePath)).labels).toEqual({ 'Programma/moved/a.png': 'data', 'Programma/moved/b.pdf': 'ignored' });
  });

  test('ignores a rename that does not move the path', async () => {
    const labelsFilePath = await labelsFileIn('vkb-labels-rename-');
    const sourceLabels = labels('whitelist', { 'Programma/a.png': 'data' });
    const { migrations, sourceLabels: afterMigration } = await migrateThroughFile(sourceLabels, [{ oldPath: 'Programma/a.png', newPath: '/Programma/a.png' }], labelsFilePath);
    expect(migrations).toEqual([]);
    expect(afterMigration.labels).toEqual({ 'Programma/a.png': 'data' });
  });

  /**
   * The migration answers a record no index was built on: `runSync` warms the memo before handling
   * renames, and the caller's own copy is left as it was.
   */
  test('answers a record of its own, so no index memoized on the caller\'s labels answers for it', async () => {
    const labelsFilePath = await labelsFileIn('vkb-labels-rename-');
    const labelsTheSyncLoaded = labels('whitelist', { 'Programma/teams.png': 'data' });

    // Warm the memo the way `runSync` does, before the rename is handled.
    expect(effectiveLabelOf(labelsTheSyncLoaded, 'Programma/teams.png')).toBe('data');
    expect(effectiveLabelOf(labelsTheSyncLoaded, 'Programma/teams v2.png')).toBe('ignored');
    const fingerprintBefore = sourceLabelsFingerprint(labelsTheSyncLoaded);

    const { sourceLabels: afterMigration } = await migrateThroughFile(
      labelsTheSyncLoaded,
      [{ oldPath: 'Programma/teams.png', newPath: 'Programma/teams v2.png' }],
      labelsFilePath,
    );

    expect(afterMigration).not.toBe(labelsTheSyncLoaded);
    expect(effectiveLabelOf(afterMigration, 'Programma/teams v2.png')).toBe('data');
    expect(effectiveLabelOf(afterMigration, 'Programma/teams.png')).toBe('ignored');
    expect(normalizedLabelIndex(afterMigration).get('Programma/teams v2.png')).toBe('data');
    expect(normalizedLabelIndex(afterMigration).has('Programma/teams.png')).toBe(false);
    expect(sourceLabelsFingerprint(afterMigration)).not.toBe(fingerprintBefore);
    expect(effectiveLabelOf(labelsTheSyncLoaded, 'Programma/teams.png')).toBe('data');
  });

  /** When two keys normalize alike the last spelling wins as the file is read, and that is the one that moves. */
  test('moves the spelling resolution was actually using when two keys collide', async () => {
    const labelsFilePath = await labelsFileIn('vkb-labels-rename-');
    const sourceLabels: SourceLabels = { ...unrated(), mode: 'blacklist', labels: { '/Programma/a.png/': 'data', 'Programma/a.png': 'ignored' } };
    expect(storedLabelKeyFor(sourceLabels.labels, 'Programma/a.png')).toBe('Programma/a.png');
    expect(effectiveLabelOf(sourceLabels, 'Programma/a.png')).toBe('ignored');

    const { migrations, sourceLabels: afterMigration } = await migrateThroughFile(
      sourceLabels,
      [{ oldPath: 'Programma/a.png', newPath: 'Programma/b.png' }],
      labelsFilePath,
    );

    const [firstMigration] = migrations;
    expect(firstMigration?.record === 'label' && firstMigration.label).toBe('ignored');
    expect(effectiveLabelOf(afterMigration, 'Programma/b.png')).toBe('ignored');
    expect(afterMigration.labels).toEqual({ 'Programma/b.png': 'ignored' });
    expect((await labelsOnDisk(labelsFilePath)).labels).toEqual({ 'Programma/b.png': 'ignored' });
  });

  test('sees a colliding spelling at the destination and refuses, however it was written', async () => {
    const labelsFilePath = await labelsFileIn('vkb-labels-rename-');
    const sourceLabels: SourceLabels = { ...unrated(), mode: 'whitelist', labels: { 'Programma/a.png': 'data', '/Programma/b.png/': 'ignored' } };
    const { migrations } = await migrateThroughFile(sourceLabels, [{ oldPath: 'Programma/a.png', newPath: 'Programma/b.png' }], labelsFilePath);
    expect(migrations).toEqual([{
      record: 'label', oldPath: 'Programma/a.png', newPath: 'Programma/b.png', label: 'data', blockedByExistingLabel: 'ignored' 
    }]);
    expect(await Bun.file(labelsFilePath).text()).toBe(JSON.stringify(sourceLabels));
  });

  test('storedLabelKeyFor answers null for a path no entry names', () => {
    const sourceLabels = labels('blacklist', { 'Programma/a.png': 'data' });
    expect(storedLabelKeyFor(sourceLabels.labels, 'Programma/b.png')).toBeNull();
    expect(storedLabelKeyFor(sourceLabels.labels, '///')).toBeNull();
  });
});
