import { describe, expect, test } from 'bun:test';

import {
  deletedDocumentsOf,
  deletedSpellingsOfLiveDocuments,
  documentsNowHoldingAnotherDocument,
  findManifestRecord,
  versionByDocument,
  type Manifest,
  type ManifestRecord
} from './Manifest';

const COMPOSED = 'Finance/Café memo.docx'.normalize('NFC');
const DECOMPOSED = 'Finance/Café memo.docx'.normalize('NFD');
const UNRELATED_DELETION = 'Finance/Withdrawn memo.docx';

const LIVE_DIGEST = 'a'.repeat(64);
const DELETED_DIGEST = 'b'.repeat(64);

function liveRecord(documentPath: string, overrides: Partial<ManifestRecord> = {}): ManifestRecord {
  return {
    path: documentPath, sha256: LIVE_DIGEST, size: 1, mtime: '2026-09-01T00:00:00', version: 1, ...overrides 
  };
}

function deletedRecord(documentPath: string, overrides: Partial<ManifestRecord> = {}): ManifestRecord {
  return liveRecord(documentPath, {
    sha256: DELETED_DIGEST, version: 3, status: 'deleted', deleted_at: '2026-09-02', ...overrides 
  });
}

/** The deleted decomposed record first and the live composed one second, and the other way round. */
const manifestsInBothOrders: [string, Manifest][] = [
  ['deleted record first', { files: { [DECOMPOSED]: deletedRecord(DECOMPOSED), [COMPOSED]: liveRecord(COMPOSED), [UNRELATED_DELETION]: deletedRecord(UNRELATED_DELETION) } }],
  ['live record first', { files: { [COMPOSED]: liveRecord(COMPOSED), [DECOMPOSED]: deletedRecord(DECOMPOSED), [UNRELATED_DELETION]: deletedRecord(UNRELATED_DELETION) } }],
];

/** The same two records with the compositions swapped: the deleted one is the composed spelling. */
const composedSpellingDeleted: Manifest = { files: { [COMPOSED]: deletedRecord(COMPOSED), [DECOMPOSED]: liveRecord(DECOMPOSED) } };

describe('a deleted record and a live one sharing a name once composed', () => {
  for (const [order, manifest] of manifestsInBothOrders) {
    test(`the name is not deleted (${order})`, () => {
      const deleted = deletedDocumentsOf(manifest);
      expect(deleted.has(COMPOSED)).toBe(false);
      // Control: a deletion with no live twin is still reported.
      expect(deleted.has(UNRELATED_DELETION)).toBe(true);
    });

    test(`the deleted spelling is named, for the folder it may have of its own (${order})`, () => {
      expect(deletedSpellingsOfLiveDocuments(manifest)).toEqual([DECOMPOSED]);
    });

    test(`the version is the live record's (${order})`, () => {
      expect(versionByDocument(manifest).get(COMPOSED)).toBe(1);
      expect(versionByDocument(manifest).get(UNRELATED_DELETION)).toBe(3);
    });

    test(`a lookup by either spelling finds the live record (${order})`, () => {
      expect(findManifestRecord(manifest, COMPOSED)?.status).toBeUndefined();
      expect(findManifestRecord(manifest, DECOMPOSED)?.status).toBeUndefined();
      expect(findManifestRecord(manifest, UNRELATED_DELETION)?.status).toBe('deleted');
    });
  }

  test('the same holds when the composed spelling is the deleted one', () => {
    expect(deletedDocumentsOf(composedSpellingDeleted).size).toBe(0);
    expect(deletedSpellingsOfLiveDocuments(composedSpellingDeleted)).toEqual([COMPOSED]);
    // The direct hit on the composed key is the deleted record; the live one is still the answer.
    expect(findManifestRecord(composedSpellingDeleted, COMPOSED)?.status).toBeUndefined();
    expect(versionByDocument(composedSpellingDeleted).get(COMPOSED)).toBe(1);
  });
});

describe('documentsNowHoldingAnotherDocument', () => {
  const HELD_PATH = 'Finance/Budget memo.docx';
  const ARCHIVE_PATH = 'Finance/Archive/Budget memo.docx';

  test('a rename onto a path the manifest recorded as deleted, with other bytes, is another document', () => {
    const before: Manifest = { files: { [HELD_PATH]: deletedRecord(HELD_PATH), [ARCHIVE_PATH]: liveRecord(ARCHIVE_PATH) } };
    const after: Manifest = { files: { [HELD_PATH]: liveRecord(HELD_PATH) } };
    expect(documentsNowHoldingAnotherDocument(before, after, [{ type: 'renamed', old_path: ARCHIVE_PATH, path: HELD_PATH }])).toEqual([
      { documentPath: HELD_PATH, arrivedFrom: ARCHIVE_PATH },
    ]);
  });

  test('the same rename bringing back the bytes the deleted record had is the same content', () => {
    const before: Manifest = { files: { [HELD_PATH]: deletedRecord(HELD_PATH, { sha256: LIVE_DIGEST }), [ARCHIVE_PATH]: liveRecord(ARCHIVE_PATH) } };
    const after: Manifest = { files: { [HELD_PATH]: liveRecord(HELD_PATH) } };
    expect(documentsNowHoldingAnotherDocument(before, after, [{ type: 'renamed', old_path: ARCHIVE_PATH, path: HELD_PATH }])).toEqual([]);
  });

  test('a rename onto a path nothing held, or one that only changed the composition of its own name, is not', () => {
    const before: Manifest = { files: { [ARCHIVE_PATH]: liveRecord(ARCHIVE_PATH), [DECOMPOSED]: liveRecord(DECOMPOSED) } };
    const after: Manifest = { files: { [HELD_PATH]: liveRecord(HELD_PATH), [COMPOSED]: liveRecord(COMPOSED) } };
    expect(
      documentsNowHoldingAnotherDocument(before, after, [
        { type: 'renamed', old_path: ARCHIVE_PATH, path: HELD_PATH },
        { type: 'renamed', old_path: DECOMPOSED, path: COMPOSED },
      ]),
    ).toEqual([]);
  });

  test('a new record under the other composition of a name, in the run that deleted it or a later one, is another document', () => {
    const afterBoth: Manifest = { files: { [DECOMPOSED]: deletedRecord(DECOMPOSED), [COMPOSED]: liveRecord(COMPOSED) } };
    const newUnderTheOtherComposition = [{ type: 'new', path: COMPOSED }];
    // One run: the decomposed record was live when it began, and this run deleted it.
    const sameRun: Manifest = { files: { [DECOMPOSED]: liveRecord(DECOMPOSED, { sha256: DELETED_DIGEST }) } };
    // Two runs: an earlier one deleted it.
    const laterRun: Manifest = { files: { [DECOMPOSED]: deletedRecord(DECOMPOSED) } };
    for (const before of [sameRun, laterRun]) {
      expect(documentsNowHoldingAnotherDocument(before, afterBoth, newUnderTheOtherComposition)).toEqual([{ documentPath: COMPOSED, arrivedFrom: null }]);
    }
  });

  test('a record resurrected at its own spelling is left to its version', () => {
    // A changed record keeps its path and bumps its version, which card staleness already handles.
    const before: Manifest = { files: { [HELD_PATH]: deletedRecord(HELD_PATH) } };
    const after: Manifest = { files: { [HELD_PATH]: liveRecord(HELD_PATH, { version: 4 }) } };
    expect(documentsNowHoldingAnotherDocument(before, after, [{ type: 'changed', path: HELD_PATH }, { type: 'new', path: HELD_PATH }])).toEqual([]);
  });

  test('a record renamed away in the same run is no earlier occupant of the name it left', () => {
    const renamedTo = 'Finance/Other memo.docx';
    const before: Manifest = { files: { [DECOMPOSED]: liveRecord(DECOMPOSED, { sha256: DELETED_DIGEST }) } };
    const after: Manifest = { files: { [renamedTo]: liveRecord(renamedTo, { sha256: DELETED_DIGEST }), [COMPOSED]: liveRecord(COMPOSED) } };
    const events = [{ type: 'new', path: COMPOSED }, { type: 'renamed', old_path: DECOMPOSED, path: renamedTo }];
    expect(documentsNowHoldingAnotherDocument(before, after, events)).toEqual([]);
  });
});
