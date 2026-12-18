/**
 * The CLI and the files that ship beside it, located from `TOOL_ROOT` rather than by counting `..`,
 * which fails quietly (and behind `describe.skipIf`, as a skip) when a file moves.
 */
import { join }      from 'path';
import { TOOL_ROOT } from '../../platform/ToolRoot';

export const VKB_ENTRY_POINT = join(TOOL_ROOT, 'vkb.ts');

/** The skill directory this repo ships (linked into each working directory at .claude/skills/vkb). */
export const SKILL_ROOT = join(TOOL_ROOT, 'skill');

export interface VkbCommandResult {
  exitCode:       number;
  standardOutput: string;
  standardError:  string;
}

export interface RunVkbOptions {
  workingDirectory?: string;
  environment?:      Record<string, string>;
  /** Text for the command's stdin, for the prompts `vkb init` and `vkb update` ask. */
  stdin?:            string;
}

/** Run the real `vkb` the way a user or a script would, and collect what it printed. */
export async function runVkb(args: readonly string[], options: RunVkbOptions = {}): Promise<VkbCommandResult> {
  const spawned = Bun.spawn(['bun', VKB_ENTRY_POINT, ...args], {
    env: {
      ...Bun.env,
      ...(options.workingDirectory ? { VKB_WORK_ROOT: options.workingDirectory } : {}),
      ...options.environment,
    },
    stdin:  options.stdin === undefined ? 'ignore' : new TextEncoder().encode(options.stdin),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [standardOutput, standardError, exitCode] = await Promise.all([
    new Response(spawned.stdout).text(),
    new Response(spawned.stderr).text(),
    spawned.exited,
  ]);
  return { exitCode, standardOutput, standardError };
}
