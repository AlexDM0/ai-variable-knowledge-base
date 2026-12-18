import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync
} from 'fs';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';
import { redactSourcePathsIn }    from './SourcePathRedaction';

describe('redactSourcePathsIn', () => {
  test('the configured spelling is redacted', () => {
    const sourcePath = join(mkdtempSync(join(tmpdir(), 'vkb-redact-')), 'Sources');
    mkdirSync(sourcePath, { recursive: true });
    const text = `Could not read ${sourcePath}/Alpha/one.docx: permission denied.`;
    expect(redactSourcePathsIn(text, [{ path: sourcePath, mount: 'Alpha' }]))
      .toBe('Could not read <source "Alpha">/Alpha/one.docx: permission denied.');
  });

  test('the resolved spelling is redacted even when the configured path carries a "."/".." segment', () => {
    const scratchRoot = mkdtempSync(join(tmpdir(), 'vkb-redact-'));
    const sourcePath = join(scratchRoot, 'Sources');
    mkdirSync(sourcePath, { recursive: true });
    // Concatenated rather than `join`ed, which would normalise the ".." away.
    const configuredWithDotDot = `${sourcePath}/../Sources`;
    const text = `ENOENT: ${sourcePath}/missing.docx`;
    expect(redactSourcePathsIn(text, [{ path: configuredWithDotDot, mount: 'root' }]))
      .toBe('ENOENT: <source "root">/missing.docx');
  });

  test('the realpath spelling is redacted through a real symlinked temporary directory', () => {
    const scratchRoot = mkdtempSync(join(tmpdir(), 'vkb-redact-'));
    const realTarget = join(scratchRoot, 'real-target');
    mkdirSync(realTarget, { recursive: true });
    const symlinkPath = join(scratchRoot, 'configured-link');
    symlinkSync(realTarget, symlinkPath);
    const realPath = realpathSync(realTarget);

    const text = `Could not read ${realPath}/report.pdf.`;
    expect(redactSourcePathsIn(text, [{ path: symlinkPath, mount: 'linked' }]))
      .toBe('Could not read <source "linked">/report.pdf.');
  });

  test('a trailing separator on either side is redacted the same way', () => {
    const sourcePath = join(mkdtempSync(join(tmpdir(), 'vkb-redact-')), 'Sources');
    mkdirSync(sourcePath, { recursive: true });
    expect(redactSourcePathsIn(`${sourcePath}/`, [{ path: sourcePath, mount: 'Alpha' }])).toBe('<source "Alpha">/');
    expect(redactSourcePathsIn(sourcePath, [{ path: `${sourcePath}/`, mount: 'Alpha' }])).toBe('<source "Alpha">');
  });

  test('a nested pair of sources is redacted longest spelling first', () => {
    const scratchRoot = mkdtempSync(join(tmpdir(), 'vkb-redact-'));
    const parentPath = join(scratchRoot, 'Parent');
    const childPath = join(parentPath, 'Child');
    mkdirSync(childPath, { recursive: true });

    const text = `${parentPath}/readme.txt and ${childPath}/notes.txt`;
    const sources = [{ path: parentPath, mount: 'Parent' }, { path: childPath, mount: 'Child' }];
    expect(redactSourcePathsIn(text, sources)).toBe('<source "Parent">/readme.txt and <source "Child">/notes.txt');
  });

  test('the root mount (\'\') is labelled "<source root>"', () => {
    const sourcePath = mkdtempSync(join(tmpdir(), 'vkb-redact-'));
    expect(redactSourcePathsIn(`Reading ${sourcePath}/root.docx`, [{ path: sourcePath, mount: '' }]))
      .toBe('Reading <source root>/root.docx');
  });

  test('a path followed by a quote, a full stop, a line break or a JSON string\'s end is redacted', () => {
    const sourcePath = join(mkdtempSync(join(tmpdir(), 'vkb-redact-')), 'Corpus');
    mkdirSync(sourcePath, { recursive: true });
    const sources = [{ path: sourcePath, mount: 'Alpha' }];
    expect(redactSourcePathsIn(`ENOENT: no such file or directory, scandir '${sourcePath}'`, sources))
      .toBe('ENOENT: no such file or directory, scandir \'<source "Alpha">\'');
    expect(redactSourcePathsIn(`Could not read ${sourcePath}.`, sources)).toBe('Could not read <source "Alpha">.');
    expect(redactSourcePathsIn(`Could not read ${sourcePath}\nnext line`, sources)).toBe('Could not read <source "Alpha">\nnext line');
    // The label is inserted unescaped; what matters is that nothing of the path is left.
    expect(redactSourcePathsIn(JSON.stringify({ path: sourcePath }), sources)).toBe('{"path":"<source "Alpha">"}');
    expect(redactSourcePathsIn(`(${sourcePath})`, sources)).toBe('(<source "Alpha">)');
  });

  test('a longer name the source path is a prefix of is left alone; a name continued by punctuation is not', () => {
    const scratchRoot = mkdtempSync(join(tmpdir(), 'vkb-redact-'));
    const sourcePath = join(scratchRoot, 'Corpus');
    mkdirSync(sourcePath, { recursive: true });
    const sources = [{ path: sourcePath, mount: 'Alpha' }];
    expect(redactSourcePathsIn(`${scratchRoot}/CorpusBackup/one.docx`, sources)).toBe(`${scratchRoot}/CorpusBackup/one.docx`);
    expect(redactSourcePathsIn(`${scratchRoot}/Corpus_old and ${scratchRoot}/Corpus-2 and ${scratchRoot}/Corpus2`, sources))
      .toBe(`${scratchRoot}/Corpus_old and ${scratchRoot}/Corpus-2 and ${scratchRoot}/Corpus2`);
    expect(redactSourcePathsIn(`${scratchRoot}/Corpusé`, sources)).toBe(`${scratchRoot}/Corpusé`);
    expect(redactSourcePathsIn(`${scratchRoot}/Corpus.bak`, sources)).toBe('<source "Alpha">.bak');
  });

  test('a mount spelled with replacement patterns is written literally, never expanded back into the path', () => {
    const sourcePath = join(mkdtempSync(join(tmpdir(), 'vkb-redact-')), 'Sources');
    mkdirSync(sourcePath, { recursive: true });
    expect(redactSourcePathsIn(`Could not read ${sourcePath}/one.docx`, [{ path: sourcePath, mount: '$&' }]))
      .toBe('Could not read <source "$&">/one.docx');
    expect(redactSourcePathsIn(`Could not read ${sourcePath}/one.docx`, [{ path: sourcePath, mount: '$`$\'$1' }]))
      .toBe('Could not read <source "$`$\'$1">/one.docx');
  });

  test('text that holds no source path is left unchanged', () => {
    const sourcePath = join(mkdtempSync(join(tmpdir(), 'vkb-redact-')), 'Sources');
    mkdirSync(sourcePath, { recursive: true });
    const text = 'Sync finished: 3 changed, 1 new.';
    expect(redactSourcePathsIn(text, [{ path: sourcePath, mount: 'Alpha' }])).toBe(text);
  });
});
