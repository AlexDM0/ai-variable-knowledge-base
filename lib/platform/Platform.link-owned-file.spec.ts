import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'fs';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import { SKILL_ROOT }     from '../tooling/dev/CliProcess';
import {
  fileLinksTo,
  linkOwnedFile,
  removeDanglingOwnedFileLink,
  VKB_OWNED_FILE_MARKER
} from './Platform';
import { BATCH_AGENT_DEFINITION_SOURCE } from './ToolRoot';

const SOURCE_TEXT = `---\nname: vkb-document\n---\n<!-- ${VKB_OWNED_FILE_MARKER}; edits are overwritten. -->\n`;

function scratchInstall(): { sourceFile: string; sharedDirectory: string; installPath: string } {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'vkb-link-owned-'));
  const sourceFile = join(root, 'repo', 'vkb-document.md');
  mkdirSync(join(root, 'repo'), { recursive: true });
  writeFileSync(sourceFile, SOURCE_TEXT);
  // Not created: `~/.claude/agents/` does not exist until something puts an agent in it.
  const sharedDirectory = join(root, 'home', '.claude', 'agents');
  return { sourceFile, sharedDirectory, installPath: join(sharedDirectory, 'vkb-document.md') };
}

describe('linkOwnedFile', () => {
  test('creates the missing parent directory and links', () => {
    const { sourceFile, sharedDirectory, installPath } = scratchInstall();
    expect(existsSync(sharedDirectory)).toBe(false);

    expect(linkOwnedFile(sourceFile, installPath)).toBe('symlink');
    expect(lstatSync(installPath).isSymbolicLink()).toBe(true);
    expect(readFileSync(installPath, 'utf8')).toBe(SOURCE_TEXT);
    expect(fileLinksTo(installPath, sourceFile)).toBe(true);
  });

  test('is idempotent: a second run reports nothing changed', () => {
    const { sourceFile, installPath } = scratchInstall();
    expect(linkOwnedFile(sourceFile, installPath)).toBe('symlink');
    expect(linkOwnedFile(sourceFile, installPath)).toBe('unchanged');
    expect(linkOwnedFile(sourceFile, installPath)).toBe('unchanged');
  });

  test('repoints a link aimed somewhere else — a repo that moved is still ours', () => {
    const { sourceFile, sharedDirectory, installPath } = scratchInstall();
    mkdirSync(sharedDirectory, { recursive: true });
    const staleSource = join(sharedDirectory, '..', 'old-vkb-document.md');
    writeFileSync(staleSource, 'an older install\n');
    symlinkSync(staleSource, installPath);

    expect(linkOwnedFile(sourceFile, installPath)).toBe('symlink');
    expect(fileLinksTo(installPath, sourceFile)).toBe(true);
    // The stale target is a file we did not create; unlinking the link must not have removed it.
    expect(existsSync(staleSource)).toBe(true);
  });

  test('REFUSES to replace a real file it cannot prove it wrote', () => {
    const { sourceFile, sharedDirectory, installPath } = scratchInstall();
    mkdirSync(sharedDirectory, { recursive: true });
    const handWritten = '---\nname: vkb-document\n---\nSomebody\'s own agent, same name.\n';
    writeFileSync(installPath, handWritten);

    expect(linkOwnedFile(sourceFile, installPath)).toBe('foreign-file-left-alone');
    expect(readFileSync(installPath, 'utf8')).toBe(handWritten);
    expect(lstatSync(installPath).isSymbolicLink()).toBe(false);
  });

  test('refreshes a marked copy — what Windows gets when symlinks are unavailable', () => {
    const { sourceFile, sharedDirectory, installPath } = scratchInstall();
    mkdirSync(sharedDirectory, { recursive: true });
    writeFileSync(installPath, `stale but ours\n<!-- ${VKB_OWNED_FILE_MARKER} -->\n`);

    expect(linkOwnedFile(sourceFile, installPath)).not.toBe('foreign-file-left-alone');
    expect(readFileSync(installPath, 'utf8')).toBe(SOURCE_TEXT);
  });

  test('an identical marked copy is already correct', () => {
    const { sourceFile, sharedDirectory, installPath } = scratchInstall();
    mkdirSync(sharedDirectory, { recursive: true });
    writeFileSync(installPath, SOURCE_TEXT);
    expect(linkOwnedFile(sourceFile, installPath)).toBe('unchanged');
  });

  test('replacing the link never deletes the file it points at', () => {
    const { sourceFile, installPath } = scratchInstall();
    linkOwnedFile(sourceFile, installPath);
    rmSync(installPath);
    // `unlinkSync` removes the link, never the repo's own source it points at.
    expect(existsSync(sourceFile)).toBe(true);
    expect(readFileSync(sourceFile, 'utf8')).toBe(SOURCE_TEXT);
  });
});

describe('the bundled agent definition', () => {
  test('carries the marker, so a later update can tell its own copy from someone else\'s file', () => {
    const bundled = join(SKILL_ROOT, 'agents', 'vkb-document.md');
    expect(existsSync(bundled)).toBe(true);
    const text = readFileSync(bundled, 'utf8');
    expect(text).toContain(VKB_OWNED_FILE_MARKER);
    // Without a `tools:` list the agent inherits the full harness surface, which is its point.
    expect(text).toMatch(/^tools:\s*Bash,\s*Read\s*$/m);
    expect(text).toMatch(/^name:\s*vkb-document\s*$/m);
  });
});

describe('removeDanglingOwnedFileLink', () => {
  test('removes our own link once its target is gone', () => {
    const { sourceFile, installPath } = scratchInstall();
    linkOwnedFile(sourceFile, installPath);
    rmSync(sourceFile);

    expect(removeDanglingOwnedFileLink(sourceFile, installPath)).toBe(true);
    expect(lstatSync(installPath, { throwIfNoEntry: false })).toBeUndefined();
  });

  test('leaves a live link alone — a working install is not something to tidy away', () => {
    const { sourceFile, installPath } = scratchInstall();
    linkOwnedFile(sourceFile, installPath);
    expect(removeDanglingOwnedFileLink(sourceFile, installPath)).toBe(false);
    expect(fileLinksTo(installPath, sourceFile)).toBe(true);
  });

  test('leaves a dangling link that is NOT ours — somebody else\'s to explain', () => {
    const { sourceFile, sharedDirectory, installPath } = scratchInstall();
    mkdirSync(sharedDirectory, { recursive: true });
    symlinkSync(join(sharedDirectory, 'somewhere-else.md'), installPath);

    expect(removeDanglingOwnedFileLink(sourceFile, installPath)).toBe(false);
    expect(lstatSync(installPath).isSymbolicLink()).toBe(true);
  });

  test('leaves a real file alone, marker or not', () => {
    const { sourceFile, sharedDirectory, installPath } = scratchInstall();
    mkdirSync(sharedDirectory, { recursive: true });
    writeFileSync(installPath, `a real file\n<!-- ${VKB_OWNED_FILE_MARKER} -->\n`);
    rmSync(sourceFile);

    // Only ever removes a LINK. A real file is never deleted by an update, whoever wrote it.
    expect(removeDanglingOwnedFileLink(sourceFile, installPath)).toBe(false);
    expect(existsSync(installPath)).toBe(true);
  });

  test('says nothing happened when there is nothing there', () => {
    const { sourceFile, installPath } = scratchInstall();
    expect(removeDanglingOwnedFileLink(sourceFile, installPath)).toBe(false);
  });
});

describe('the shipped agent definition carries the marker', () => {
  // A copy installed where linking is unavailable is recognised as vkb's by this text alone.
  test('skill/agents/vkb-document.md contains the marker the constant holds', () => {
    expect(readFileSync(BATCH_AGENT_DEFINITION_SOURCE, 'utf8')).toContain(VKB_OWNED_FILE_MARKER);
  });
});
