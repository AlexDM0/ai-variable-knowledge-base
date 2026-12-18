// The load-bearing check is LIB_ROOT holding this module: comparing TOOL_ROOT with a walk from this
// same directory restates its definition.
import { existsSync }                            from 'fs';
import { mkdtemp, rm }                           from 'fs/promises';
import { tmpdir }                                from 'os';
import { dirname, join }                         from 'path';
import { describe, expect, test }                from 'bun:test';
import { LIB_ROOT, TOOL_ROOT, findToolRootFrom } from './ToolRoot';

describe('TOOL_ROOT', () => {
  test('is the repository root, whatever depth this spec sits at', () => {
    expect(TOOL_ROOT).toBe(findToolRootFrom(import.meta.dir));
    expect(existsSync(join(TOOL_ROOT, 'vkb.ts'))).toBe(true);
    expect(existsSync(join(TOOL_ROOT, 'package.json'))).toBe(true);
  });

  test('is depth-independent: the same answer from every directory inside the checkout', () => {
    const directoriesAtDifferentDepths = [
      TOOL_ROOT,
      LIB_ROOT,
      join(LIB_ROOT, 'publish', 'copilot'),
      join(LIB_ROOT, 'ui'),
      join(LIB_ROOT, 'platform'),
      join(LIB_ROOT, 'tooling', 'dev'),
      join(LIB_ROOT, 'corpus', 'label', 'server'),
      join(TOOL_ROOT, 'py'),
    ];
    for (const directory of directoriesAtDifferentDepths) {
      // The walk never stats its start directory, so each entry must exist for it to prove anything.
      expect(existsSync(directory), `${directory} must exist for the walk from it to mean anything`).toBe(true);
      expect(findToolRootFrom(directory), `walking up from ${directory}`).toBe(TOOL_ROOT);
    }
  });

  test('LIB_ROOT is lib/ inside it, and really holds this module', () => {
    expect(LIB_ROOT).toBe(join(TOOL_ROOT, 'lib'));
    expect(existsSync(join(LIB_ROOT, 'platform', 'ToolRoot.ts'))).toBe(true);
  });

  test('throws rather than guessing when there is no checkout above the start directory', async () => {
    const outsideAnyCheckout = await mkdtemp(join(tmpdir(), 'vkb-toolroot-'));
    try {
      expect(() => findToolRootFrom(outsideAnyCheckout)).toThrow(/Could not find the vkb checkout/);
    } finally {
      await rm(outsideAnyCheckout, { recursive: true, force: true });
    }
  });

  test('answers from the filesystem root without looping forever', () => {
    let filesystemRoot = import.meta.dir;
    while (dirname(filesystemRoot) !== filesystemRoot) filesystemRoot = dirname(filesystemRoot);
    expect(() => findToolRootFrom(filesystemRoot)).toThrow(/Could not find the vkb checkout/);
  });
});
