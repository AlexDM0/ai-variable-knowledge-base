import { describe, expect, test } from 'bun:test';

import { detectPossibleMoves, type Event } from './Changelog';
import type { Manifest, ManifestRecord }   from './Manifest';

const OLD_PATH = 'Programme/kickoff deck.pptx';
const NEW_PATH = 'Programme/2026 kickoff deck.pptx';
const UNRELATED_PATH = 'Finance/quarterly budget.xlsx';

/** A manifest record carrying only what the active/deleted question reads. */
function manifestOf(records: { path: string; deleted?: boolean }[]): Manifest {
  const files: Record<string, ManifestRecord> = {};
  for (const [index, record] of records.entries()) {
    files[record.path] = {
      path:    record.path,
      sha256:  `${index}`.repeat(8),
      size:    1024 + index,
      mtime:   '2026-01-01T00:00:00.000Z',
      version: 1,
      ...(record.deleted ? { status: 'deleted', deleted_at: '2026-01-05T00:00:00.000Z' } : {}),
    };
  }
  return { files };
}

/** The two events that make the pair: the old document goes, a similarly named one arrives. */
const PAIRING_EVENTS: Event[] = [
  { ts: '2026-01-02T00:00:00.000Z', type: 'deleted', path: OLD_PATH },
  {
    ts: '2026-01-02T00:00:00.000Z', type: 'new', path: NEW_PATH, version: 1
  },
];

describe('detectPossibleMoves pairs a deletion with a similarly named new document', () => {
  test('the pair is reported while the deletion and the new document both still stand', () => {
    const manifest = manifestOf([{ path: OLD_PATH, deleted: true }, { path: NEW_PATH }]);
    expect(detectPossibleMoves(PAIRING_EVENTS, manifest)).toEqual([{ oldPath: OLD_PATH, newPath: NEW_PATH }]);
  });

  test('an unrelated deletion and an unrelated new document are not paired', () => {
    const events: Event[] = [
      { ts: '2026-01-02T00:00:00.000Z', type: 'deleted', path: OLD_PATH },
      {
        ts: '2026-01-02T00:00:00.000Z', type: 'new', path: UNRELATED_PATH, version: 1
      },
    ];
    expect(detectPossibleMoves(events, manifestOf([{ path: OLD_PATH, deleted: true }, { path: UNRELATED_PATH }]))).toEqual([]);
  });
});

describe('a pair whose ends have moved since is dropped', () => {
  test('the new document renamed back to the old path leaves no hint', () => {
    // Moved back: every event is still in the window, but the manifest has the old path live again.
    const events: Event[] = [
      ...PAIRING_EVENTS,
      {
        ts: '2026-01-03T00:00:00.000Z', type: 'renamed', path: OLD_PATH, old_path: NEW_PATH
      },
    ];
    const manifest = manifestOf([{ path: OLD_PATH }, { path: NEW_PATH, deleted: true }]);
    expect(detectPossibleMoves(events, manifest)).toEqual([]);
  });

  test('the new document deleted in its turn leaves no hint', () => {
    const events: Event[] = [...PAIRING_EVENTS, { ts: '2026-01-03T00:00:00.000Z', type: 'deleted', path: NEW_PATH }];
    const manifest = manifestOf([{ path: OLD_PATH, deleted: true }, { path: NEW_PATH, deleted: true }]);
    expect(detectPossibleMoves(events, manifest)).toEqual([]);
  });

  test('a document back at the old path is not a deletion to pair, whatever the events say', () => {
    const events: Event[] = [
      ...PAIRING_EVENTS,
      {
        ts: '2026-01-03T00:00:00.000Z', type: 'new', path: OLD_PATH, version: 2
      },
    ];
    expect(detectPossibleMoves(events, manifestOf([{ path: OLD_PATH }, { path: NEW_PATH }]))).toEqual([]);
  });

  test('both ends are judged by composed name, so a decomposed spelling is the same document', () => {
    const composedOldPath = 'Programme/café kickoff deck.pptx'.normalize('NFC');
    const decomposedOldPath = composedOldPath.normalize('NFD');
    const editedNewPath = 'Programme/café kickoff deck v2.pptx';
    const events: Event[] = [
      { ts: '2026-01-02T00:00:00.000Z', type: 'deleted', path: decomposedOldPath },
      {
        ts: '2026-01-02T00:00:00.000Z', type: 'new', path: editedNewPath, version: 1
      },
    ];
    expect(detectPossibleMoves(events, manifestOf([{ path: decomposedOldPath, deleted: true }, { path: editedNewPath }]))).toEqual([
      { oldPath: decomposedOldPath, newPath: editedNewPath },
    ]);
    const movedBack: Event[] = [
      ...events,
      {
        ts: '2026-01-03T00:00:00.000Z', type: 'renamed', path: decomposedOldPath, old_path: editedNewPath
      },
    ];
    expect(detectPossibleMoves(movedBack, manifestOf([{ path: composedOldPath }, { path: editedNewPath, deleted: true }]))).toEqual([]);
  });

  test('a deleted path a live record holds under the other composition is not a deletion to pair', () => {
    // Each composition is staged so that removing either `normalize` call (manifest side or event
    // side) changes a verdict.
    const composedOldPath = 'Programme/café kickoff deck.pptx'.normalize('NFC');
    const decomposedOldPath = composedOldPath.normalize('NFD');
    const editedNewPath = 'Programme/café kickoff deck v2.pptx'.normalize('NFC');
    const eventsWithADecomposedDeletion: Event[] = [
      { ts: '2026-01-02T00:00:00.000Z', type: 'deleted', path: decomposedOldPath },
      {
        ts: '2026-01-02T00:00:00.000Z', type: 'new', path: editedNewPath, version: 1
      },
    ];
    expect(detectPossibleMoves(eventsWithADecomposedDeletion, manifestOf([{ path: decomposedOldPath, deleted: true }, { path: editedNewPath }]))).toEqual([
      { oldPath: decomposedOldPath, newPath: editedNewPath },
    ]);
    expect(detectPossibleMoves(eventsWithADecomposedDeletion, manifestOf([
      { path: decomposedOldPath, deleted: true },
      { path: composedOldPath },
      { path: editedNewPath },
    ]))).toEqual([]);

    const eventsWithAComposedDeletion: Event[] = [
      { ts: '2026-01-02T00:00:00.000Z', type: 'deleted', path: composedOldPath },
      {
        ts: '2026-01-02T00:00:00.000Z', type: 'new', path: editedNewPath, version: 1
      },
    ];
    const composedControl = manifestOf([{ path: composedOldPath, deleted: true }, { path: editedNewPath }]);
    expect(detectPossibleMoves(eventsWithAComposedDeletion, composedControl), 'the control again, for this composition').toEqual([
      { oldPath: composedOldPath, newPath: editedNewPath },
    ]);
    expect(detectPossibleMoves(eventsWithAComposedDeletion, manifestOf([
      { path: composedOldPath, deleted: true },
      { path: decomposedOldPath },
      { path: editedNewPath },
    ]))).toEqual([]);
  });

  test('a new document the manifest holds under the other composition is still somewhere to move a card to', () => {
    const composedNewPath = 'Programme/café kickoff deck v2.pptx'.normalize('NFC');
    const decomposedNewPath = composedNewPath.normalize('NFD');
    const deletedPath = 'Programme/café kickoff deck.pptx'.normalize('NFC');
    expect(detectPossibleMoves([
      { ts: '2026-01-02T00:00:00.000Z', type: 'deleted', path: deletedPath },
      {
        ts: '2026-01-02T00:00:00.000Z', type: 'new', path: decomposedNewPath, version: 1
      },
    ], manifestOf([{ path: deletedPath, deleted: true }, { path: composedNewPath }]))).toEqual([{ oldPath: deletedPath, newPath: decomposedNewPath }]);

    expect(detectPossibleMoves([
      { ts: '2026-01-02T00:00:00.000Z', type: 'deleted', path: deletedPath },
      {
        ts: '2026-01-02T00:00:00.000Z', type: 'new', path: composedNewPath, version: 1
      },
    ], manifestOf([{ path: deletedPath, deleted: true }, { path: decomposedNewPath }]))).toEqual([{ oldPath: deletedPath, newPath: composedNewPath }]);
  });
});
