/**
 * Tests for `vkb fixture new`: determinism under `--seed`, and the shapes of the builders it replaced.
 * The office-xml skill is not run; its two degradation paths are. No `--force` test ever lets a
 * deletion of anything but a fixture through.
 */
import { createHash } from 'crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'fs';
import { homedir, tmpdir } from 'os';
import { join, relative }  from 'path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test
} from 'bun:test';
import type { VkbConfig }                               from '../constants/CorpusDefaults';
import type { Manifest }                                from '../corpus/Manifest';
import { readPrivateConfig, type PrivateProjectConfig } from '../corpus/Source';
import type { SourceLabels }                            from '../corpus/SourceLabels';
import { isStubCard, type CardDocument }                from '../knowledge/card/CardSchema';
import {
  BODY_VOCABULARY,
  buildFixture,
  createSeededRandom,
  normalizeArchiveTimestamps,
  officeXmlArgumentsFor,
  parseFixtureArguments,
  planDocuments,
  resolveFixtureTarget,
  sourceLabelsFor,
  type FixtureOptions,
} from './Fixture';

function cardAt(workRoot: string, folder: string, stem: string): CardDocument {
  return JSON.parse(readFileSync(join(knowledgeBaseOf(workRoot), 'summaries', folder, `${stem}.json`), 'utf8')) as CardDocument;
}

let temporaryRoot = '';

beforeEach(() => {
  // Resolved through symlinks (macOS `tmpdir()` is a link), matching the spelling the `--force` guard returns.
  temporaryRoot = realpathSync(mkdtempSync(join(tmpdir(), 'vkb-fixture-test-')));
});

afterEach(() => {
  rmSync(temporaryRoot, { recursive: true, force: true });
});

function optionsFor(directoryName: string, overrides: Partial<FixtureOptions> = {}): FixtureOptions {
  return { ...parseFixtureArguments([join(temporaryRoot, directoryName)]), ...overrides };
}

function fileDigestsUnder(root: string): Map<string, string> {
  const digests = new Map<string, string>();
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) walk(entryPath);
      else digests.set(relative(root, entryPath), createHash('sha256').update(readFileSync(entryPath)).digest('hex'));
    }
  };
  walk(root);
  return digests;
}

function crc32Of(data: Uint8Array): number {
  let remainder = 0xffffffff;
  for (const byte of data) {
    remainder ^= byte;
    for (let bit = 0; bit < 8; bit++) remainder = remainder & 1 ? (remainder >>> 1) ^ 0xedb88320 : remainder >>> 1;
  }
  return (remainder ^ 0xffffffff) >>> 0;
}

interface ZipEntrySpecification {
  name:                       string;
  data:                       Uint8Array;
  localExtraField?:           Uint8Array;
  centralExtraField?:         Uint8Array;
  /** Point the central directory's local-header pointer somewhere it does not belong. */
  localHeaderOffsetOverride?: number;
}

const ARBITRARY_ZIP_TIME = 0x1234;
const ARBITRARY_ZIP_DATE = 0x5678;

/** A real zip assembled by hand, for archive shapes no generator here produces. */
function buildZipArchive(entries: ZipEntrySpecification[], options: { comment?: Uint8Array; declaredEntryCount?: number } = {}): Uint8Array {
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let localHeaderOffset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const localExtraField = entry.localExtraField ?? new Uint8Array(0);
    const centralExtraField = entry.centralExtraField ?? new Uint8Array(0);
    const checksum = crc32Of(entry.data);

    const localHeader = new Uint8Array(30 + nameBytes.length + localExtraField.length + entry.data.length);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(10, ARBITRARY_ZIP_TIME, true);
    localView.setUint16(12, ARBITRARY_ZIP_DATE, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, entry.data.length, true);
    localView.setUint32(22, entry.data.length, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, localExtraField.length, true);
    localHeader.set(nameBytes, 30);
    localHeader.set(localExtraField, 30 + nameBytes.length);
    localHeader.set(entry.data, 30 + nameBytes.length + localExtraField.length);
    localChunks.push(localHeader);

    const centralEntry = new Uint8Array(46 + nameBytes.length + centralExtraField.length);
    const centralView = new DataView(centralEntry.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(12, ARBITRARY_ZIP_TIME, true);
    centralView.setUint16(14, ARBITRARY_ZIP_DATE, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, entry.data.length, true);
    centralView.setUint32(24, entry.data.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint16(30, centralExtraField.length, true);
    centralView.setUint32(42, entry.localHeaderOffsetOverride ?? localHeaderOffset, true);
    centralEntry.set(nameBytes, 46);
    centralEntry.set(centralExtraField, 46 + nameBytes.length);
    centralChunks.push(centralEntry);

    localHeaderOffset += localHeader.length;
  }

  const comment = options.comment ?? new Uint8Array(0);
  const centralDirectoryOffset = localChunks.reduce((total, chunk) => total + chunk.length, 0);
  const centralDirectorySize = centralChunks.reduce((total, chunk) => total + chunk.length, 0);
  const archive = new Uint8Array(centralDirectoryOffset + centralDirectorySize + 22 + comment.length);
  let cursor = 0;
  for (const chunk of [...localChunks, ...centralChunks]) {
    archive.set(chunk, cursor);
    cursor += chunk.length;
  }
  const archiveView = new DataView(archive.buffer);
  archiveView.setUint32(cursor, 0x06054b50, true);
  archiveView.setUint16(cursor + 8, options.declaredEntryCount ?? entries.length, true);
  archiveView.setUint16(cursor + 10, options.declaredEntryCount ?? entries.length, true);
  archiveView.setUint32(cursor + 12, centralDirectorySize, true);
  archiveView.setUint32(cursor + 16, centralDirectoryOffset, true);
  archiveView.setUint16(cursor + 20, comment.length, true);
  archive.set(comment, cursor + 22);
  return archive;
}

/** 0x5455 — the Info-ZIP extended timestamp: a flags byte plus a modification and an access time. */
function extendedTimestampExtraField(unixSeconds: number): Uint8Array {
  const field = new Uint8Array(13);
  const view = new DataView(field.buffer);
  view.setUint16(0, 0x5455, true);
  view.setUint16(2, 9, true);
  view.setUint8(4, 0x03);
  view.setUint32(5, unixSeconds, true);
  view.setUint32(9, unixSeconds, true);
  return field;
}

/** 0x7875 — the Unix uid/gid block: a version byte, then a length-prefixed uid and gid. */
function unixOwnerExtraField(userId: number, groupId: number): Uint8Array {
  const field = new Uint8Array(15);
  const view = new DataView(field.buffer);
  view.setUint16(0, 0x7875, true);
  view.setUint16(2, 11, true);
  view.setUint8(4, 1);
  view.setUint8(5, 4);
  view.setUint32(6, userId, true);
  view.setUint8(10, 4);
  view.setUint32(11, groupId, true);
  return field;
}

function concatenateBytes(...chunks: Uint8Array[]): Uint8Array {
  const combined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let cursor = 0;
  for (const chunk of chunks) {
    combined.set(chunk, cursor);
    cursor += chunk.length;
  }
  return combined;
}

function knowledgeBaseOf(workRoot: string): string {
  return join(workRoot, '02 - Knowledgebase');
}

function readJson<ExpectedShape>(filePath: string): ExpectedShape {
  return JSON.parse(readFileSync(filePath, 'utf8')) as ExpectedShape;
}

describe('argument parsing', () => {
  test('a bare target directory gets every default', () => {
    const options = parseFixtureArguments(['/tmp/example']);
    expect(options.targetDirectory).toBe('/tmp/example');
    expect(options.documentCount).toBe(2);
    expect(options.formats).toEqual(['txt']);
    expect(options.configShape).toBe('sources');
    expect(options.seed).toBe(1);
  });

  test('every enumerated option rejects a value outside its set', () => {
    expect(() => parseFixtureArguments(['/tmp/x', '--cards', 'wordy'])).toThrow(/--cards must be one of/);
    expect(() => parseFixtureArguments(['/tmp/x', '--formats', 'rtf'])).toThrow(/--formats must be one of/);
    expect(() => parseFixtureArguments(['/tmp/x', '--hostile', 'sarcasm'])).toThrow(/--hostile must be one of/);
    expect(() => parseFixtureArguments(['/tmp/x', '--config-shape', 'whatever'])).toThrow(/--config-shape must be one of/);
  });

  test('list options take a comma-separated value, in either spelling', () => {
    expect(parseFixtureArguments(['/tmp/x', '--formats', 'docx,pptx,pdf']).formats).toEqual(['docx', 'pptx', 'pdf']);
    expect(parseFixtureArguments(['/tmp/x', '--formats=docx,txt']).formats).toEqual(['docx', 'txt']);
    expect(parseFixtureArguments(['/tmp/x', '--hostile', 'crlf,xss']).hostile).toEqual(['crlf', 'xss']);
  });

  test('--dates takes the two-date range and rejects anything else', () => {
    const options = parseFixtureArguments(['/tmp/x', '--dates', '2019-03-14:2026-07-10']);
    expect([options.dateRangeStart, options.dateRangeEnd]).toEqual(['2019-03-14', '2026-07-10']);
    expect(() => parseFixtureArguments(['/tmp/x', '--dates', '2019:2026'])).toThrow(/YYYY-MM-DD/);
    expect(() => parseFixtureArguments(['/tmp/x', '--dates', '2026-07-10:2019-03-14'])).toThrow(/starts after it ends/);
  });

  test('a target directory is required, and only one', () => {
    expect(() => parseFixtureArguments([])).toThrow(/exactly one target directory/);
    expect(() => parseFixtureArguments(['/tmp/a', '/tmp/b'])).toThrow(/exactly one target directory/);
    expect(() => parseFixtureArguments(['/tmp/a', '--nonsense'])).toThrow(/Unknown option/);
  });

  test('--dates rejects a date that is only date-shaped', () => {
    expect(() => parseFixtureArguments(['/tmp/x', '--dates', '2020-99-99:2021-01-01'])).toThrow(/real calendar date/);
    expect(() => parseFixtureArguments(['/tmp/x', '--dates', '2020-02-30:2021-01-01'])).toThrow(/real calendar date/);
    expect(() => parseFixtureArguments(['/tmp/x', '--dates', '2019-03-14:2019-13-01'])).toThrow(/real calendar date/);
    expect(parseFixtureArguments(['/tmp/x', '--dates', '2020-02-29:2021-01-01']).dateRangeStart).toBe('2020-02-29');
  });

  test('a count must be plain decimal digits, so no spelling of a number sneaks past', () => {
    expect(() => parseFixtureArguments(['/tmp/x', '--docs', '0x10'])).toThrow(/decimal digits/);
    expect(() => parseFixtureArguments(['/tmp/x', '--docs', ''])).toThrow(/decimal digits/);
    expect(() => parseFixtureArguments(['/tmp/x', '--docs', '  '])).toThrow(/decimal digits/);
    expect(() => parseFixtureArguments(['/tmp/x', '--docs', '1e3'])).toThrow(/decimal digits/);
    expect(() => parseFixtureArguments(['/tmp/x', '--docs', '0b11'])).toThrow(/decimal digits/);
    expect(() => parseFixtureArguments(['/tmp/x', '--docs', '-1'])).toThrow(/decimal digits/);
    expect(() => parseFixtureArguments(['/tmp/x', '--docs', '2.5'])).toThrow(/decimal digits/);
    expect(() => parseFixtureArguments(['/tmp/x', '--docs', '1_0'])).toThrow(/decimal digits/);
    expect(parseFixtureArguments(['/tmp/x', '--docs', '16']).documentCount).toBe(16);
  });

  test('--folders 0 is refused rather than clamped up to 1', () => {
    expect(() => parseFixtureArguments(['/tmp/x', '--folders', '0'])).toThrow(/--folders must be at least 1/);
    expect(parseFixtureArguments(['/tmp/x', '--folders', '1']).folderCount).toBe(1);
  });

  test('--labels blacklist over a single folder is refused, because it means --labels empty', () => {
    expect(() => parseFixtureArguments(['/tmp/x', '--labels', 'blacklist'])).toThrow(/needs --folders 2 or more/);
    expect(() => parseFixtureArguments(['/tmp/x', '--labels', 'blacklist', '--folders', '1'])).toThrow(/needs --folders 2 or more/);
    expect(parseFixtureArguments(['/tmp/x', '--labels', 'blacklist', '--folders', '2']).labels).toBe('blacklist');
  });
});

describe('determinism', () => {
  test('the same seed produces a byte-identical tree', async () => {
    const shared = { documentCount: 6, folderCount: 3, seed: 7 };
    const first = await buildFixture(optionsFor('run-a', shared));
    const second = await buildFixture(optionsFor('run-b', shared));

    const firstDigests = fileDigestsUnder(knowledgeBaseOf(first.workRoot));
    const secondDigests = fileDigestsUnder(knowledgeBaseOf(second.workRoot));
    expect([...secondDigests.keys()].sort()).toEqual([...firstDigests.keys()].sort());
    for (const [path, digest] of firstDigests) expect(secondDigests.get(path)).toBe(digest);

    expect([...fileDigestsUnder(second.sourceRoot)]).toEqual([...fileDigestsUnder(first.sourceRoot)]);
  });

  test('mtimes are part of what the seed fixes, so sync\'s change detection is reproducible', async () => {
    const first = await buildFixture(optionsFor('run-a', { documentCount: 4 }));
    const second = await buildFixture(optionsFor('run-b', { documentCount: 4 }));
    const mtimesOf = (sourceRoot: string) =>
      [...fileDigestsUnder(sourceRoot).keys()].sort().map((path) => Math.floor(statSync(join(sourceRoot, path)).mtimeMs / 1000));
    expect(mtimesOf(second.sourceRoot)).toEqual(mtimesOf(first.sourceRoot));
  });

  test('a different seed changes the content but not the shape', async () => {
    const first = await buildFixture(optionsFor('run-a', { documentCount: 4, seed: 1 }));
    const second = await buildFixture(optionsFor('run-b', { documentCount: 4, seed: 99 }));
    const firstDigests = fileDigestsUnder(knowledgeBaseOf(first.workRoot));
    const secondDigests = fileDigestsUnder(knowledgeBaseOf(second.workRoot));
    expect([...secondDigests.keys()].sort()).toEqual([...firstDigests.keys()].sort());
    expect([...secondDigests.values()]).not.toEqual([...firstDigests.values()]);
  });

  test('an OOXML package\'s per-entry timestamps are normalized away', () => {
    // A zip entry records the wall-clock second it was written; built by hand so no `uv` is needed.
    const archivePath = join(temporaryRoot, 'example.zip');
    const entryData = new TextEncoder().encode('hello');
    const crc = crc32Of(entryData);
    const nameBytes = new TextEncoder().encode('a.txt');
    const buffer = new Uint8Array(30 + nameBytes.length + entryData.length + 46 + nameBytes.length + 22);
    const view = new DataView(buffer.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(10, 0x1234, true);
    view.setUint16(12, 0x5678, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, entryData.length, true);
    view.setUint32(22, entryData.length, true);
    view.setUint16(26, nameBytes.length, true);
    buffer.set(nameBytes, 30);
    buffer.set(entryData, 30 + nameBytes.length);
    const centralOffset = 30 + nameBytes.length + entryData.length;
    view.setUint32(centralOffset, 0x02014b50, true);
    view.setUint16(centralOffset + 12, 0x1234, true);
    view.setUint16(centralOffset + 14, 0x5678, true);
    view.setUint32(centralOffset + 16, crc, true);
    view.setUint32(centralOffset + 20, entryData.length, true);
    view.setUint32(centralOffset + 24, entryData.length, true);
    view.setUint16(centralOffset + 28, nameBytes.length, true);
    buffer.set(nameBytes, centralOffset + 46);
    const endOffset = centralOffset + 46 + nameBytes.length;
    view.setUint32(endOffset, 0x06054b50, true);
    view.setUint16(endOffset + 8, 1, true);
    view.setUint16(endOffset + 10, 1, true);
    view.setUint32(endOffset + 12, 46 + nameBytes.length, true);
    view.setUint32(endOffset + 16, centralOffset, true);
    writeFileSync(archivePath, buffer);

    expect(normalizeArchiveTimestamps(archivePath)).toBe(true);
    const normalized = new DataView(readFileSync(archivePath).buffer);
    expect(normalized.getUint16(10, true)).toBe(0x0000);
    expect(normalized.getUint16(12, true)).toBe(0x0021);
    expect(normalized.getUint16(centralOffset + 12, true)).toBe(0x0000);
    expect(normalized.getUint16(centralOffset + 14, true)).toBe(0x0021);
    expect(normalized.getUint32(14, true)).toBe(crc);
    expect(readFileSync(archivePath).subarray(30 + nameBytes.length, 30 + nameBytes.length + entryData.length)).toEqual(Buffer.from(entryData));
  });

  test('a file that is not an archive is left alone rather than corrupted', () => {
    const notAnArchive = join(temporaryRoot, 'plain.txt');
    writeFileSync(notAnArchive, 'no zip here at all');
    expect(normalizeArchiveTimestamps(notAnArchive)).toBe(false);
    expect(readFileSync(notAnArchive, 'utf8')).toBe('no zip here at all');
  });

  test('the seeded random stream itself is stable and seed-dependent', () => {
    const draw = (seed: number) => Array.from({ length: 5 }, createSeededRandom(seed));
    expect(draw(42)).toEqual(draw(42));
    expect(draw(42)).not.toEqual(draw(43));
  });

  test('a known seed pins the exact bodies it draws, not merely that two seeds differ', () => {
    // Golden: only a fixed expected stream holds `--seed 7` to this output.
    const planned = planDocuments(parseFixtureArguments(['/tmp/x', '--docs', '4', '--seed', '7']));
    expect(planned.map((document) => document.bodyText)).toEqual([
      'one — treasury forecast for the programme',
      'two — three phases ending in 2027-Q1',
      'three — security review still open',
      'four — budget held at EUR 1.2M',
    ]);
  });

  test('a saturated entry *count* is recognised as ZIP64, not only a saturated offset', () => {
    // The entry count saturates long before the offset does.
    const archivePath = join(temporaryRoot, 'zip64-count.zip');
    const original = buildZipArchive([{ name: 'a.txt', data: new TextEncoder().encode('hello') }], { declaredEntryCount: 0xffff });
    writeFileSync(archivePath, original);
    expect(normalizeArchiveTimestamps(archivePath)).toBe(false);
    expect(readFileSync(archivePath)).toEqual(Buffer.from(original));
  });

  test('the extra fields holding a second copy of the clock — and the builder\'s uid — are flattened too', () => {
    const archivePath = join(temporaryRoot, 'extra-fields.zip');
    const localExtraField = concatenateBytes(extendedTimestampExtraField(1_700_000_000), unixOwnerExtraField(501, 20));
    const centralExtraField = concatenateBytes(extendedTimestampExtraField(1_700_000_000), unixOwnerExtraField(501, 20));
    const original = buildZipArchive([{
      name: 'a.txt', data: new TextEncoder().encode('hello'), localExtraField, centralExtraField 
    }]);
    writeFileSync(archivePath, original);
    expect(normalizeArchiveTimestamps(archivePath)).toBe(true);

    const normalized = readFileSync(archivePath);
    expect(normalized.byteLength).toBe(original.byteLength);
    const view = new DataView(normalized.buffer, normalized.byteOffset, normalized.byteLength);
    const localExtraStart = 30 + 'a.txt'.length;
    const centralExtraStart = 30 + 'a.txt'.length + localExtraField.length + 'hello'.length + 46 + 'a.txt'.length;
    for (const extraStart of [localExtraStart, centralExtraStart]) {
      expect(view.getUint16(extraStart, true)).toBe(0x5455);
      expect(view.getUint32(extraStart + 5, true)).toBe(315_532_800);
      expect(view.getUint32(extraStart + 9, true)).toBe(315_532_800);
      expect(view.getUint16(extraStart + 13, true)).toBe(0x7875);
      expect(view.getUint32(extraStart + 19, true)).toBe(0);
      expect(view.getUint32(extraStart + 24, true)).toBe(0);
    }
  });

  test('a `PK\\x05\\x06` inside the archive comment does not become the record that is read', () => {
    const archivePath = join(temporaryRoot, 'decoy-comment.zip');
    const decoyComment = new Uint8Array(40);
    decoyComment.set([0x50, 0x4b, 0x05, 0x06], 0);
    writeFileSync(archivePath, buildZipArchive([{ name: 'a.txt', data: new TextEncoder().encode('hello') }], { comment: decoyComment }));
    expect(normalizeArchiveTimestamps(archivePath)).toBe(true);

    const normalized = readFileSync(archivePath);
    const view = new DataView(normalized.buffer, normalized.byteOffset, normalized.byteLength);
    const centralOffset = 30 + 'a.txt'.length + 'hello'.length;
    expect(view.getUint16(centralOffset + 12, true)).toBe(0x0000);
    expect(view.getUint16(centralOffset + 14, true)).toBe(0x0021);
    expect(view.getUint16(10, true)).toBe(0x0000);
    expect(view.getUint16(12, true)).toBe(0x0021);
  });

  test('a local-header pointer that lands on something other than a local header is not written to', () => {
    const archivePath = join(temporaryRoot, 'bad-local-pointer.zip');
    const data = new TextEncoder().encode('hello');
    // Offset 4 lands on the first entry's own CRC-32 field, with no signature there.
    writeFileSync(archivePath, buildZipArchive([{ name: 'a.txt', data, localHeaderOffsetOverride: 4 }]));
    const checksum = crc32Of(data);

    expect(normalizeArchiveTimestamps(archivePath)).toBe(true);
    const normalized = readFileSync(archivePath);
    const view = new DataView(normalized.buffer, normalized.byteOffset, normalized.byteLength);
    expect(view.getUint32(14, true)).toBe(checksum);
    const centralOffset = 30 + 'a.txt'.length + data.length;
    expect(view.getUint16(centralOffset + 14, true)).toBe(0x0021);
  });

  test('a local-header pointer past the end of the file is declined rather than read', () => {
    const archivePath = join(temporaryRoot, 'out-of-bounds-pointer.zip');
    const data = new TextEncoder().encode('hello');
    const archive = buildZipArchive([{ name: 'a.txt', data, localHeaderOffsetOverride: 0xfffffffe }]);
    writeFileSync(archivePath, archive);
    expect(normalizeArchiveTimestamps(archivePath)).toBe(true);
    expect(readFileSync(archivePath).byteLength).toBe(archive.byteLength);
  });

  test('the build\'s umask does not reach the fixture\'s permissions', async () => {
    const buildUnderUmask = async (mask: number, directoryName: string) => {
      const previousMask = process.umask(mask);
      try {
        return await buildFixture(optionsFor(directoryName, { documentCount: 2 }));
      } finally {
        process.umask(previousMask);
      }
    };
    const strict = await buildUnderUmask(0o077, 'strict');
    const permissive = await buildUnderUmask(0o022, 'permissive');
    const modeOf = (path: string) => statSync(path).mode & 0o777;

    for (const result of [strict, permissive]) {
      expect(modeOf(join(result.sourceRoot, 'Finance', 'one.txt'))).toBe(0o644);
      expect(modeOf(join(result.workRoot, '01 - Sources', 'Finance', 'one.txt'))).toBe(0o644);
      expect(modeOf(join(result.workRoot, '.vkb', 'config.json'))).toBe(0o644);
      expect(modeOf(join(result.sourceRoot, 'Finance'))).toBe(0o755);
      expect(modeOf(join(result.privateRoot, result.projectId))).toBe(0o700);
      expect(modeOf(join(result.privateRoot, result.projectId, 'config.json'))).toBe(0o600);
    }
  });
});

describe('equivalence: make-corpus.ts → make-corpus2.ts → new-fixture.ts', () => {
  test('--docs 2 --formats pdf reproduces the Finance/one.pdf + two.pdf corpus', async () => {
    const result = await buildFixture(optionsFor('corpus', { documentCount: 2, formats: ['pdf'] }));
    expect(existsSync(join(result.workRoot, '01 - Sources', 'Finance', 'one.pdf'))).toBe(true);
    expect(existsSync(join(result.workRoot, '01 - Sources', 'Finance', 'two.pdf'))).toBe(true);
    const manifest = readJson<Manifest>(join(knowledgeBaseOf(result.workRoot), 'manifest.json'));
    expect(Object.keys(manifest.files).sort()).toEqual(['Finance/one.pdf', 'Finance/two.pdf']);
    expect(manifest.files['Finance/one.pdf']!.version).toBe(1);
  });

  test('the config is the one `vkb init` writes, key for key', async () => {
    const result = await buildFixture(optionsFor('corpus'));
    const config = readJson<VkbConfig>(join(result.workRoot, '.vkb', 'config.json'));
    // As a whole, so a config key fixtures never get is caught.
    expect(Object.keys(config).sort()).toEqual([
      'confidential_markers',
      'content_language',
      'corpus_name',
      'docs_dir',
      'glossary_file',
      'kb_dir',
      'output_dir',
      'project_id',
      'render_converter',
      'render_dpi',
      'summaries_dir',
    ]);
    expect(config.docs_dir).toBe('01 - Sources');
    expect(config.kb_dir).toBe('02 - Knowledgebase');
    for (const path of ['CLAUDE.md', '.gitignore', '.vkb/templates/CLAUDE.md.tmpl', '02 - Knowledgebase/INDEX.md', '02 - Knowledgebase/glossary.md']) {
      expect(existsSync(join(result.workRoot, path))).toBe(true);
    }
  });

  test('--cards prose writes cards vkb\'s own stub rule accepts (make-corpus2\'s lint fix)', async () => {
    const result = await buildFixture(optionsFor('corpus', { cards: 'prose' }));
    const card = cardAt(result.workRoot, 'Finance', 'one');
    for (const field of [card.purpose, card.keyPoints]) expect(field.trim()).not.toBe('');
    expect(isStubCard(card)).toBe(false);
  });

  test('--cards stub writes a card that same rule rejects', async () => {
    const result = await buildFixture(optionsFor('corpus', { cards: 'stub' }));
    const card = cardAt(result.workRoot, 'Finance', 'one');
    for (const field of [card.purpose, card.keyPoints]) expect(field.trim()).toBe('');
    expect(isStubCard(card)).toBe(true);
  });

  test('--cards none leaves the summaries directory empty', async () => {
    const result = await buildFixture(optionsFor('corpus', { cards: 'none' }));
    expect(readdirSync(join(knowledgeBaseOf(result.workRoot), 'summaries'))).toEqual([]);
    expect(result.cardCount).toBe(0);
  });
});

describe('equivalence: setup-corpus.ts → setup-large-corpus.ts', () => {
  test('--labels empty writes setup-corpus.ts\'s empty blacklist, through lib/corpus/SourceLabels.ts', async () => {
    const result = await buildFixture(optionsFor('corpus', { labels: 'empty' }));
    // `saveSourceLabels` always writes the reliability half.
    expect(readJson<SourceLabels>(join(result.workRoot, '.vkb', 'labels.json'))).toEqual({
      mode: 'blacklist', labels: {}, reliabilityMode: 'opt-out', reliability: {}
    });
  });

  test('--labels none writes no labels file at all (setup.sh\'s case)', async () => {
    const result = await buildFixture(optionsFor('corpus', { labels: 'none' }));
    expect(existsSync(join(result.workRoot, '.vkb', 'labels.json'))).toBe(false);
  });

  test('--labels whitelist and blacklist put a real decision in the file', async () => {
    const whitelisted = await buildFixture(optionsFor('white', { labels: 'whitelist', folderCount: 3 }));
    expect(readJson<SourceLabels>(join(whitelisted.workRoot, '.vkb', 'labels.json'))).toEqual({
      mode: 'whitelist', labels: { 'Folder 0': 'data' }, reliabilityMode: 'opt-out', reliability: {}
    });
    const blacklisted = await buildFixture(optionsFor('black', { labels: 'blacklist', folderCount: 3 }));
    expect(readJson<SourceLabels>(join(blacklisted.workRoot, '.vkb', 'labels.json'))).toEqual({
      mode: 'blacklist', labels: { 'Folder 2': 'ignored' }, reliabilityMode: 'opt-out', reliability: {}
    });
  });

  test('a blacklist declines to ignore the only folder there is', () => {
    expect(sourceLabelsFor('blacklist', ['Finance'])).toEqual({
      mode: 'blacklist', labels: {}, reliabilityMode: 'opt-out', reliability: {}
    });
    expect(sourceLabelsFor('blacklist', ['Folder 0', 'Folder 1'])).toEqual({
      mode: 'blacklist', labels: { 'Folder 1': 'ignored' }, reliabilityMode: 'opt-out', reliability: {}
    });
    expect(sourceLabelsFor('empty', ['Finance'])).toEqual(sourceLabelsFor('blacklist', ['Finance']));
  });

  test('the large-corpus mode spreads its documents over the folder ladder', async () => {
    const result = await buildFixture(optionsFor('large', { documentCount: 200, folderCount: 20, cardBodySize: 2000 }));
    expect(result.documentCount).toBe(200);
    expect(result.cardCount).toBe(200);
    const documentsRoot = join(result.workRoot, '01 - Sources');
    expect(readdirSync(documentsRoot).length).toBe(20);
    expect(existsSync(join(documentsRoot, 'Folder 0', 'document-0.txt'))).toBe(true);
    expect(existsSync(join(documentsRoot, 'Folder 19', 'document-19.txt'))).toBe(true);
    expect(cardAt(result.workRoot, 'Folder 0', 'document-0').purpose).toContain('x'.repeat(2000));
  });
});

describe('equivalence: setup_corpus.sh → setup_legacy.sh → setup.sh', () => {
  test('--config-shape sources registers the source as a mounted list', async () => {
    const result = await buildFixture(optionsFor('corpus', { configShape: 'sources' }));
    const privateConfig = readJson<PrivateProjectConfig>(join(result.privateRoot, result.projectId, 'config.json'));
    expect(privateConfig.sources).toEqual([{ kind: 'folder', path: result.sourceRoot, mount: '' }]);
    expect(privateConfig.work_root).toBe(result.workRoot);
  });

  test('--config-shape legacy-source-root writes the pre-sources[] file, which vkb still reads', async () => {
    const result = await buildFixture(optionsFor('corpus', { configShape: 'legacy-source-root' }));
    const privateConfig = readJson<PrivateProjectConfig>(join(result.privateRoot, result.projectId, 'config.json'));
    expect(privateConfig.source_root).toBe(result.sourceRoot);
    expect(privateConfig.sources).toBeUndefined();
    const normalized = readPrivateConfig(result.projectId, result.privateRoot);
    expect(normalized?.sources).toEqual([{ kind: 'folder', path: result.sourceRoot, mount: '' }]);
  });

  test('the private registry lands in the fixture, never in the real ~/.vkb', async () => {
    const result = await buildFixture(optionsFor('corpus'));
    expect(result.privateRoot.startsWith(temporaryRoot)).toBe(true);
    expect(existsSync(join(result.privateRoot, result.projectId, 'config.json'))).toBe(true);
  });

  test('the fixture is a corpus a real sync would call unchanged', async () => {
    // The manifest and changelog together make `vkb sync` report no changes over a fresh fixture.
    const result = await buildFixture(optionsFor('corpus', { documentCount: 3 }));
    const events = readFileSync(join(knowledgeBaseOf(result.workRoot), 'changelog.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(events).toHaveLength(3);
    expect(events.map((event) => event.type)).toEqual(['new', 'new', 'new']);
    const manifest = readJson<Manifest>(join(knowledgeBaseOf(result.workRoot), 'manifest.json'));
    expect(events.map((event) => event.path).sort()).toEqual(Object.keys(manifest.files).sort());
    const [firstPath, firstRecord] = Object.entries(manifest.files)[0]!;
    const bytes = readFileSync(join(result.workRoot, '01 - Sources', firstPath));
    expect(firstRecord.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(firstRecord.size).toBe(bytes.byteLength);
  });

  test('the working copy mirrors the source tree, file for file', async () => {
    const result = await buildFixture(optionsFor('corpus', { documentCount: 5, folderCount: 2 }));
    const copied = [...fileDigestsUnder(join(result.workRoot, '01 - Sources'))];
    expect(copied).toEqual([...fileDigestsUnder(result.sourceRoot)]);
    expect(copied.length).toBe(5);
  });
});

describe('dates, mtimes and formats', () => {
  test('--dates puts the range\'s own poles on the first and last document', () => {
    const planned = planDocuments({ ...parseFixtureArguments(['/tmp/x', '--docs', '5', '--dates', '2019-03-14:2026-07-10']) });
    expect(planned[0]!.date).toBe('2019-03-14');
    expect(planned.at(-1)!.date).toBe('2026-07-10');
    expect(planned.map((document) => document.date)).toEqual([...planned.map((document) => document.date)].sort());
  });

  test('a single document takes the range\'s start rather than dividing by zero', () => {
    // One document would divide by zero; the early return is load-bearing.
    const single = planDocuments(parseFixtureArguments(['/tmp/x', '--docs', '1', '--dates', '2020-01-01:2020-01-10']));
    expect(single.map((document) => document.date)).toEqual(['2020-01-01']);
    const pair = planDocuments(parseFixtureArguments(['/tmp/x', '--docs', '2', '--dates', '2020-01-01:2020-01-10']));
    expect(pair.map((document) => document.date)).toEqual(['2020-01-01', '2020-01-10']);
  });

  test('a document landing mid-day is snapped to the nearest whole day, not the one before it', () => {
    // The midpoint is 2020-01-05T12:00Z exactly; truncating would name the wrong day.
    const planned = planDocuments(parseFixtureArguments(['/tmp/x', '--docs', '3', '--dates', '2020-01-01:2020-01-10']));
    expect(planned.map((document) => document.date)).toEqual(['2020-01-01', '2020-01-06', '2020-01-10']);
  });

  test('--skew-mtime moves the file clock away from the document\'s own date', async () => {
    const aligned = await buildFixture(optionsFor('aligned', { documentCount: 2 }));
    const skewed = await buildFixture(optionsFor('skewed', { documentCount: 2, skewMtime: true }));
    const firstMtimeOf = (sourceRoot: string) => Math.floor(statSync(join(sourceRoot, 'Finance', 'one.txt')).mtimeMs / 1000);
    expect(firstMtimeOf(skewed.sourceRoot)).toBeLessThan(firstMtimeOf(aligned.sourceRoot));
    const skewedAgain = await buildFixture(optionsFor('skewed-again', { documentCount: 2, skewMtime: true }));
    expect(firstMtimeOf(skewedAgain.sourceRoot)).toBe(firstMtimeOf(skewed.sourceRoot));
  });

  test('formats are cycled per document', () => {
    const planned = planDocuments(parseFixtureArguments(['/tmp/x', '--docs', '4', '--formats', 'docx,pptx']));
    expect(planned.map((document) => document.format)).toEqual(['docx', 'pptx', 'docx', 'pptx']);
  });

  test('a .pptx extraction carries the slide markers a card\'s anchors are checked against', async () => {
    const result = await buildFixture(optionsFor('corpus', { formats: ['pptx'], documentCount: 1 }));
    const extraction = readFileSync(join(knowledgeBaseOf(result.workRoot), '_extracted', 'Finance', 'one.pptx', 'text.txt'), 'utf8');
    expect(extraction).toContain('=== Slide 1 ===');
    expect(extraction).toContain('=== Slide 3 ===');
  });

  test('an unreachable office-xml skill degrades to plain text and says which formats', async () => {
    const previous = process.env['VKB_OFFICE_XML_SCRIPT'];
    process.env['VKB_OFFICE_XML_SCRIPT'] = join(temporaryRoot, 'no-such-office-xml.py');
    try {
      const result = await buildFixture(optionsFor('corpus', { formats: ['docx'], documentCount: 2 }));
      expect(result.degradedFormats).toEqual(['docx']);
      expect(result.degradationCause).toBe('script-missing');
      expect(existsSync(join(result.workRoot, '01 - Sources', 'Finance', 'one.docx'))).toBe(true);
    } finally {
      if (previous === undefined) delete process.env['VKB_OFFICE_XML_SCRIPT'];
      else process.env['VKB_OFFICE_XML_SCRIPT'] = previous;
    }
  });

  test.if(Bun.which('uv') !== null)('a skill that ran and failed is not reported as a skill that was missing', async () => {
    // One format degraded while another succeeded: the cause must not be reported as a missing skill.
    const failingScriptPath = join(temporaryRoot, 'always-fails.py');
    writeFileSync(failingScriptPath, 'import sys\nsys.exit(1)\n');
    const previous = process.env['VKB_OFFICE_XML_SCRIPT'];
    process.env['VKB_OFFICE_XML_SCRIPT'] = failingScriptPath;
    try {
      const result = await buildFixture(optionsFor('corpus', { formats: ['xlsx'], documentCount: 1 }));
      expect(result.degradedFormats).toEqual(['xlsx']);
      expect(result.degradationCause).toBe('script-failed');
    } finally {
      if (previous === undefined) delete process.env['VKB_OFFICE_XML_SCRIPT'];
      else process.env['VKB_OFFICE_XML_SCRIPT'] = previous;
    }
  });

  test('an .xlsx is described as one sheet in one argument, which is the grammar the skill reads', () => {
    // Each positional is a sheet; two positionals declared Sheet1 twice.
    const [planned] = planDocuments(parseFixtureArguments(['/tmp/x', '--docs', '1', '--formats', 'xlsx']));
    const commandArguments = officeXmlArgumentsFor(planned!, '/tmp/out.xlsx');
    const sheetArguments = commandArguments.filter((argument) => argument.startsWith('Sheet1|'));
    expect(sheetArguments).toEqual([`Sheet1|Term,Meaning|${planned!.stem},${planned!.bodyText}`]);
  });

  test('no generated cell value carries the delimiters the sheet grammar splits on', () => {
    // Rows split on "|" and cells on ",", with no escape.
    for (const phrase of BODY_VOCABULARY) expect(phrase).not.toMatch(/[,|]/);
    const planned = planDocuments(parseFixtureArguments(['/tmp/x', '--docs', '12', '--formats', 'xlsx', '--hostile', 'nonlatin,long-names']));
    for (const document of planned) {
      expect(document.stem).not.toMatch(/[,|]/);
      expect(document.bodyText).not.toMatch(/[,|]/);
    }
  });
});

describe('hostile corpora', () => {
  test('--hostile nonlatin, long-names and xss land on the document names and folders', () => {
    const planned = planDocuments(parseFixtureArguments(['/tmp/x', '--docs', '4', '--hostile', 'nonlatin,long-names,xss']));
    expect(planned[0]!.stem).toBe('ünïcodé — naïve ✓');
    expect(planned[1]!.stem.length).toBe(200);
    expect(planned[2]!.folder).toContain('onerror=window.__XSS_CATEGORY=1');
    expect(planned[0]!.cardTitle).toContain('onerror="window.__cardTitleXss=1"');
  });

  test('--hostile case-mismatch makes the card cite a spelling the filesystem does not have', () => {
    const planned = planDocuments(parseFixtureArguments(['/tmp/x', '--docs', '4', '--hostile', 'case-mismatch']));
    expect(planned[3]!.relativePath).toBe('Finance/four.txt');
    expect(planned[3]!.citedPath).toBe('Finance/Four.txt');
  });

  test('--hostile duplicate-titles gives two cards the same heading', () => {
    const planned = planDocuments(parseFixtureArguments(['/tmp/x', '--docs', '3', '--hostile', 'duplicate-titles']));
    expect(planned[0]!.cardTitle).toBe(planned[1]!.cardTitle);
    expect(planned[2]!.cardTitle).not.toBe(planned[0]!.cardTitle);
  });

  test('--hostile xss puts its payload in the corpus name vkb open shows', async () => {
    const result = await buildFixture(optionsFor('corpus', { hostile: ['xss'], documentCount: 3 }));
    expect(readJson<VkbConfig>(join(result.workRoot, '.vkb', 'config.json')).corpus_name).toContain('<script>window.__XSS_NAME=1</script>');
  });

  test('--hostile crlf writes cards and extractions with CRLF line endings', async () => {
    const result = await buildFixture(optionsFor('corpus', { hostile: ['crlf'], documentCount: 1 }));
    const cardText = readFileSync(join(knowledgeBaseOf(result.workRoot), 'summaries', 'Finance', 'one.json'), 'utf8');
    expect(cardText).toContain('\r\n');
    expect(/[^\r]\n/.test(cardText)).toBe(false);
    expect((JSON.parse(cardText) as CardDocument).title.length).toBeGreaterThan(0);
    const extraction = readFileSync(join(knowledgeBaseOf(result.workRoot), '_extracted', 'Finance', 'one.txt', 'text.txt'), 'utf8');
    expect(/[^\r]\n/.test(extraction)).toBe(false);
  });
});

/** Every test asserts the refusal and that the bytes are still on disk, within the per-test temporary root. */
describe('safety: --force replaces a previous fixture and nothing else', () => {
  test('an existing target directory is refused unless --force is given', async () => {
    await buildFixture(optionsFor('corpus'));
    await expect(buildFixture(optionsFor('corpus'))).rejects.toThrow(/already exists/);
    const rebuilt = await buildFixture(optionsFor('corpus', { force: true, documentCount: 3 }));
    expect(rebuilt.documentCount).toBe(3);
  });

  test('a directory holding a real corpus is refused, --force or not', async () => {
    const corpusRoot = join(temporaryRoot, 'someones-real-corpus');
    mkdirSync(join(corpusRoot, '.vkb'), { recursive: true });
    writeFileSync(join(corpusRoot, '.vkb', 'config.json'), '{"corpus_name":"Client"}');
    mkdirSync(join(corpusRoot, '01 - Sources'), { recursive: true });

    expect(() => resolveFixtureTarget(corpusRoot, true)).toThrow(/never wrote/);
    await expect(buildFixture({ ...optionsFor('unused'), targetDirectory: corpusRoot, force: true })).rejects.toThrow(/never wrote/);
    expect(readFileSync(join(corpusRoot, '.vkb', 'config.json'), 'utf8')).toBe('{"corpus_name":"Client"}');
    expect(existsSync(join(corpusRoot, '01 - Sources'))).toBe(true);
  });

  test('a target that is a symlink is refused, and neither the link nor its destination is touched', () => {
    const importantFile = join(temporaryRoot, 'important.txt');
    writeFileSync(importantFile, 'keep me');
    const linkPath = join(temporaryRoot, 'link-to-important');
    symlinkSync(importantFile, linkPath);

    expect(() => resolveFixtureTarget(linkPath, true)).toThrow(/exists and is not a directory/);
    expect(readFileSync(importantFile, 'utf8')).toBe('keep me');
    expect(existsSync(linkPath)).toBe(true);
  });

  test('a symlinked parent cannot make the checked path and the deleted path two different places', () => {
    const realDirectory = join(temporaryRoot, 'real');
    mkdirSync(realDirectory);
    const linkedDirectory = join(temporaryRoot, 'linked');
    symlinkSync(realDirectory, linkedDirectory);
    expect(resolveFixtureTarget(join(linkedDirectory, 'corpus'), false)).toBe(join(realDirectory, 'corpus'));
  });

  test('`..` reaches the parent, and the parent is judged like any other directory', () => {
    const holder = join(temporaryRoot, 'holder');
    mkdirSync(join(holder, 'someone-elses-work'), { recursive: true });
    expect(() => resolveFixtureTarget(`${holder}/corpus/..`, true)).toThrow(/never wrote/);
    expect(existsSync(join(holder, 'someone-elses-work'))).toBe(true);
  });

  test('the home directory, the filesystem root and the working directory are refused by name', () => {
    // `resolvePath` expands `~`. Only the refusal is ever exercised.
    expect(() => resolveFixtureTarget('~', true)).toThrow(/that is your home directory/);
    expect(() => resolveFixtureTarget(homedir(), true)).toThrow(/that is your home directory/);
    expect(() => resolveFixtureTarget('/', true)).toThrow(/that is the filesystem root/);
    expect(() => resolveFixtureTarget(process.cwd(), true)).toThrow(/this command was run from/);
  });

  test('a path too near the root is refused whatever it holds', () => {
    expect(() => resolveFixtureTarget('/aa/bb', true)).toThrow(/near the root/);
    expect(() => resolveFixtureTarget('/aa', true)).toThrow(/near the root/);
  });

  test('an empty directory and a previous fixture are the only things --force replaces', async () => {
    const emptyDirectory = join(temporaryRoot, 'empty');
    mkdirSync(emptyDirectory);
    expect(resolveFixtureTarget(emptyDirectory, true)).toBe(emptyDirectory);

    const previousFixture = await buildFixture(optionsFor('previous'));
    expect(resolveFixtureTarget(previousFixture.targetDirectory, true)).toBe(previousFixture.targetDirectory);
    writeFileSync(join(previousFixture.targetDirectory, 'notes.md'), 'mine');
    expect(() => resolveFixtureTarget(previousFixture.targetDirectory, true)).toThrow(/"notes.md"/);
  });

  test('a rejected run leaves nothing behind at all', async () => {
    const targetDirectory = join(temporaryRoot, 'never-built');
    await expect(buildFixture({ ...optionsFor('never-built'), dateRangeStart: '2020-99-99' })).rejects.toThrow(/real calendar date/);
    expect(existsSync(targetDirectory)).toBe(false);
  });
});
