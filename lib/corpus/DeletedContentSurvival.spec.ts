// In process over real bytes: the digest is the whole mechanism, so faking it would test nothing.
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'fs';
import { tmpdir }        from 'os';
import { dirname, join } from 'path';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test
} from 'bun:test';

import { deletedContentStillInTheWorkingCopy }          from './DeletedContentSurvival';
import type { Manifest, ManifestRecord }                from './Manifest';
import { partitionDocumentsByLabel, type SourceLabels } from './SourceLabels';

const MOVED_AWAY = 'Finance/Budget memo.docx';
const MOVED_TO = 'Finance/2026/Budget memo.docx';
const BASELINE = 'Other/Notulen overleg.docx';

const MOVED_CONTENT = 'The Example Agency memo sets out the budget.\n';
const BASELINE_CONTENT = 'The Example Agency minutes record the planning meeting.\n';

/** Whitelist with nothing labelled: every document in the copy is ignored, which is where it hides. */
const EVERYTHING_IGNORED: SourceLabels = {
  mode: 'whitelist', labels: {}, reliabilityMode: 'opt-out', reliability: {}
};
const EVERYTHING_ALLOWED: SourceLabels = {
  mode: 'blacklist', labels: {}, reliabilityMode: 'opt-out', reliability: {}
};

/** Blacklist — everything counts — with one decision written down against a path or a folder. */
function ignoringExactly(...ignoredPaths: string[]): SourceLabels {
  return {
    mode:            'blacklist',
    labels:          Object.fromEntries(ignoredPaths.map((ignoredPath) => [ignoredPath, 'ignored' as const])),
    reliabilityMode: 'opt-out',
    reliability:     {},
  };
}

/** Nothing in the corpus has been read yet — the state every case but the duplicate one is in. */
const NOTHING_IS_READ: ReadonlySet<string> = new Set();

let documentsRoot = '';

function writeDocument(relativeDocumentPath: string, contents: string): void {
  const absolutePath = join(documentsRoot, relativeDocumentPath);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, contents);
}

function digestOf(contents: string): string {
  return new Bun.CryptoHasher('sha256').update(contents).digest('hex');
}

function recordOf(documentPath: string, contents: string, overrides: Partial<ManifestRecord> = {}): ManifestRecord {
  return {
    path:    documentPath,
    sha256:  digestOf(contents),
    size:    Buffer.byteLength(contents),
    mtime:   '2026-09-01T00:00:00',
    version: 2,
    ...overrides,
  };
}

function deletedRecordOf(documentPath: string, contents: string, overrides: Partial<ManifestRecord> = {}): ManifestRecord {
  return recordOf(documentPath, contents, { status: 'deleted', deleted_at: '2026-09-02', ...overrides });
}

/** The baseline live document every manifest holds, so "found nothing" can never be "walked nothing". */
function manifestHolding(...records: ManifestRecord[]): Manifest {
  const files: Record<string, ManifestRecord> = { [BASELINE]: recordOf(BASELINE, BASELINE_CONTENT) };
  for (const record of records) files[record.path] = record;
  return { files };
}

beforeEach(() => {
  documentsRoot = mkdtempSync(join(tmpdir(), 'vkb-deleted-content-survival-'));
  writeDocument(BASELINE, BASELINE_CONTENT);
});

afterEach(() => {
  if (documentsRoot) rmSync(documentsRoot, { recursive: true, force: true });
});

describe('content of a deleted document that is still in the working copy', () => {
  test('is reported under the name it now has, ignored paths included', async () => {
    writeDocument(MOVED_TO, MOVED_CONTENT);
    const manifest = manifestHolding(deletedRecordOf(MOVED_AWAY, MOVED_CONTENT));

    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [MOVED_AWAY], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_IGNORED, documentsRoot,
    })).toEqual([
      { deletedDocumentPath: MOVED_AWAY, survivingDocumentPath: MOVED_TO },
    ]);
  });

  test('is reported for an allowed path too — the label decides nothing here', async () => {
    writeDocument(MOVED_TO, MOVED_CONTENT);
    const manifest = manifestHolding(deletedRecordOf(MOVED_AWAY, MOVED_CONTENT));

    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [MOVED_AWAY], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_ALLOWED, documentsRoot,
    })).toEqual([
      { deletedDocumentPath: MOVED_AWAY, survivingDocumentPath: MOVED_TO },
    ]);
  });

  test('comes back under the exact spelling it was asked about, not the composed one', async () => {
    const DECOMPOSED = 'Finance/Café memo.docx'.normalize('NFD');
    writeDocument(MOVED_TO, MOVED_CONTENT);
    const manifest = manifestHolding(deletedRecordOf(DECOMPOSED, MOVED_CONTENT));

    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [DECOMPOSED], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_IGNORED, documentsRoot,
    })).toEqual([
      { deletedDocumentPath: DECOMPOSED, survivingDocumentPath: MOVED_TO },
    ]);
  });

  test('is matched on the digest and never on the size', async () => {
    // Exactly as long as the deleted document's content, and a different document.
    writeDocument(MOVED_TO, MOVED_CONTENT.replace('budget', 'ledger'));
    const manifest = manifestHolding(deletedRecordOf(MOVED_AWAY, MOVED_CONTENT));

    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [MOVED_AWAY], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_IGNORED, documentsRoot,
    })).toEqual([]);
  });

  test('is not looked for at all when the manifest record carries no size', async () => {
    // Only a hand-edited manifest lacks a size.
    writeDocument(MOVED_TO, MOVED_CONTENT);
    const unsized = deletedRecordOf(MOVED_AWAY, MOVED_CONTENT);
    delete (unsized as Partial<ManifestRecord>).size;

    expect(await deletedContentStillInTheWorkingCopy({
      manifest: manifestHolding(unsized), deletedDocumentPaths: [MOVED_AWAY], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_IGNORED, documentsRoot,
    })).toEqual([]);
  });

  test('is missed when the recorded size disagrees with the recorded digest — the pre-filter\'s cost, stated', async () => {
    writeDocument(MOVED_TO, MOVED_CONTENT);
    const manifest = manifestHolding(deletedRecordOf(MOVED_AWAY, MOVED_CONTENT, { size: 999_999 }));

    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [MOVED_AWAY], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_IGNORED, documentsRoot,
    })).toEqual([]);
  });
});

describe('what is deliberately not a survivor', () => {
  test('the deleted document still sitting at its own path — somebody labelled it ignored', async () => {
    writeDocument(MOVED_AWAY, MOVED_CONTENT);
    const manifest = manifestHolding(deletedRecordOf(MOVED_AWAY, MOVED_CONTENT));

    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [MOVED_AWAY], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_IGNORED, documentsRoot,
    })).toEqual([]);
  });

  test('the same path in the other Unicode composition, which is the same name', async () => {
    const DECOMPOSED = 'Finance/Café memo.docx'.normalize('NFD');
    const COMPOSED = 'Finance/Café memo.docx'.normalize('NFC');
    writeDocument(DECOMPOSED, MOVED_CONTENT);
    const manifest = manifestHolding(deletedRecordOf(DECOMPOSED, MOVED_CONTENT));

    // The sweep names a plain deletion by its composed spelling; the walk composes what it yields.
    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [COMPOSED], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_IGNORED, documentsRoot,
    })).toEqual([]);
  });

  test('a path a written card already reads — an ordinary duplicate, read where it stands', async () => {
    const DUPLICATE = 'Finance/Budget memo (copy).docx';
    writeDocument(DUPLICATE, MOVED_CONTENT);
    const manifest = manifestHolding(deletedRecordOf(MOVED_AWAY, MOVED_CONTENT), recordOf(DUPLICATE, MOVED_CONTENT));

    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [MOVED_AWAY], documentsACardAlreadyReads: new Set([DUPLICATE]), sourceLabels: EVERYTHING_ALLOWED, documentsRoot,
    })).toEqual([]);
  });

  test('but a live document whose only card is an unfilled scaffold is still a survivor', async () => {
    // The person labels the new path and syncs before running `vkb card move`, which needs the old
    // card: released on liveness, the card would go on that very sync.
    const ARRIVED = 'Finance/2026/Budget memo.docx';
    writeDocument(ARRIVED, MOVED_CONTENT);
    const manifest = manifestHolding(deletedRecordOf(MOVED_AWAY, MOVED_CONTENT), recordOf(ARRIVED, MOVED_CONTENT));

    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [MOVED_AWAY], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_ALLOWED, documentsRoot,
    })).toEqual([{ deletedDocumentPath: MOVED_AWAY, survivingDocumentPath: ARRIVED }]);
  });

  test('a path somebody labelled ignored by name — the sweep is carrying out that decision', async () => {
    // An explicit `ignored` label is the owner's decision; a survivor under one could never be
    // released and would hold the deletion up for ever.
    writeDocument(MOVED_TO, MOVED_CONTENT);
    const manifest = manifestHolding(deletedRecordOf(MOVED_AWAY, MOVED_CONTENT));

    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [MOVED_AWAY], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: ignoringExactly(MOVED_TO), documentsRoot,
    })).toEqual([]);
  });

  test('a path under a folder somebody labelled ignored — the same decision, inherited', async () => {
    const ARCHIVED = 'Archive/2019/Budget memo.docx';
    writeDocument(ARCHIVED, MOVED_CONTENT);
    const manifest = manifestHolding(deletedRecordOf(MOVED_AWAY, MOVED_CONTENT));

    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [MOVED_AWAY], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: ignoringExactly('Archive'), documentsRoot,
    })).toEqual([]);
    // Control: the same file with nothing written against it is a survivor.
    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [MOVED_AWAY], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_IGNORED, documentsRoot,
    })).toEqual([{ deletedDocumentPath: MOVED_AWAY, survivingDocumentPath: ARCHIVED }]);
  });

  test('a path the manifest has no deleted record for', async () => {
    writeDocument(MOVED_TO, MOVED_CONTENT);

    expect(await deletedContentStillInTheWorkingCopy({
      manifest: manifestHolding(), deletedDocumentPaths: [MOVED_AWAY], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_IGNORED, documentsRoot,
    })).toEqual([]);
  });

  test('nothing at all, when the caller has no deletion to clear', async () => {
    writeDocument(MOVED_TO, MOVED_CONTENT);
    const manifest = manifestHolding(deletedRecordOf(MOVED_AWAY, MOVED_CONTENT));

    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_IGNORED, documentsRoot,
    })).toEqual([]);
  });
});

describe('what this guard reads', () => {
  test('reads nothing at all when its caller hands it nothing with anything to lose', async () => {
    // Every `stat` and digest is taken over a path the walk yielded, so counting walks counts all reads.
    writeDocument(MOVED_TO, MOVED_CONTENT);
    const walkedRoots: string[] = [];
    const countingWalk = async (sourceLabels: SourceLabels, root: string): Promise<{ ignoredPaths: string[]; allowedPaths: string[] }> => {
      walkedRoots.push(root);
      return partitionDocumentsByLabel(sourceLabels, root);
    };
    const question = {
      documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_IGNORED, documentsRoot, walkDocuments: countingWalk
    };

    expect(await deletedContentStillInTheWorkingCopy({ ...question, manifest: manifestHolding(deletedRecordOf(MOVED_AWAY, MOVED_CONTENT)), deletedDocumentPaths: [] })).toEqual([]);
    expect(walkedRoots, 'an empty sweep reads nothing').toEqual([]);

    expect(await deletedContentStillInTheWorkingCopy({ ...question, manifest: manifestHolding(), deletedDocumentPaths: [MOVED_AWAY] })).toEqual([]);
    expect(walkedRoots, 'and neither does a name it cannot speak about').toEqual([]);

    // Control: the two above are not a function that never walks.
    const manifestWithTheDeletion = manifestHolding(deletedRecordOf(MOVED_AWAY, MOVED_CONTENT));
    const guarded = await deletedContentStillInTheWorkingCopy({ ...question, manifest: manifestWithTheDeletion, deletedDocumentPaths: [MOVED_AWAY] });
    expect(guarded).toEqual([{ deletedDocumentPath: MOVED_AWAY, survivingDocumentPath: MOVED_TO }]);
    expect(walkedRoots, 'a deletion with something to lose is what buys the walk').toEqual([documentsRoot]);
  });
});

describe('several deletions in one sweep', () => {
  test('answer one by one, sorted, and each names its own survivor', async () => {
    const SECOND_MOVED_AWAY = 'Finance/Aanbesteding.docx';
    const SECOND_MOVED_TO = 'Archive/Aanbesteding.docx';
    const SECOND_CONTENT = 'The Example Agency tender, moved to the archive.\n';
    const REALLY_GONE = 'Finance/Withdrawn memo.docx';
    writeDocument(MOVED_TO, MOVED_CONTENT);
    writeDocument(SECOND_MOVED_TO, SECOND_CONTENT);
    const manifest = manifestHolding(
      deletedRecordOf(MOVED_AWAY, MOVED_CONTENT),
      deletedRecordOf(SECOND_MOVED_AWAY, SECOND_CONTENT),
      deletedRecordOf(REALLY_GONE, 'Nothing in the working copy holds these bytes.\n'),
    );

    expect(await deletedContentStillInTheWorkingCopy({
      manifest, deletedDocumentPaths: [MOVED_AWAY, SECOND_MOVED_AWAY, REALLY_GONE], documentsACardAlreadyReads: NOTHING_IS_READ, sourceLabels: EVERYTHING_IGNORED, documentsRoot,
    })).toEqual([
      { deletedDocumentPath: SECOND_MOVED_AWAY, survivingDocumentPath: SECOND_MOVED_TO },
      { deletedDocumentPath: MOVED_AWAY, survivingDocumentPath: MOVED_TO },
    ]);
  });
});
