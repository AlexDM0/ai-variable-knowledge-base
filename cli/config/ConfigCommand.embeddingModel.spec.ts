// Through the real binary: the model-table check lives at the command surface, not in the library.
import { expect, test } from 'bun:test';

import { runVkb }            from '../../lib/tooling/dev/CliProcess';
import { withScratchCorpus } from '../../lib/tooling/dev/CompileScratchCorpus';

async function configuredModelIn(workingDirectory: string): Promise<unknown> {
  const config = JSON.parse(await Bun.file(`${workingDirectory}/.vkb/config.json`).text()) as Record<string, unknown>;
  return config['embedding_model'];
}

test('a model from the table is accepted and written, and "none" turns the store off again', async () => {
  await withScratchCorpus({}, async (workingDirectory) => {
    const set = await runVkb(['config', 'set', 'embedding_model', 'qwen3-embedding-0.6b'], { workingDirectory });
    expect(set.exitCode).toBe(0);
    expect(await configuredModelIn(workingDirectory)).toBe('qwen3-embedding-0.6b');

    const turnedOff = await runVkb(['config', 'set', 'embedding_model', 'none'], { workingDirectory });
    expect(turnedOff.exitCode).toBe(0);
    expect(await configuredModelIn(workingDirectory)).toBe('none');
  });
});

test('a value naming no model is refused, names the alternatives, and writes nothing', async () => {
  await withScratchCorpus({}, async (workingDirectory) => {
    await runVkb(['config', 'set', 'embedding_model', 'qwen3-embedding-0.6b'], { workingDirectory });
    const refused = await runVkb(['config', 'set', 'embedding_model', 'qwen-3-embedding'], { workingDirectory });
    expect(refused.exitCode).toBe(1);
    expect(refused.standardError).toContain('Unknown embedding model');
    expect(refused.standardError).toContain('none, qwen3-embedding-0.6b');
    expect(await configuredModelIn(workingDirectory), 'the previous value still stands').toBe('qwen3-embedding-0.6b');
  });
});

test('the key is offered as settable, so the refusal and the help cannot disagree about it', async () => {
  await withScratchCorpus({}, async (workingDirectory) => {
    const unknownKey = await runVkb(['config', 'set', 'embeddingmodel', 'x'], { workingDirectory });
    expect(unknownKey.exitCode).toBe(1);
    expect(unknownKey.standardError).toContain('embedding_model');
  });
});
