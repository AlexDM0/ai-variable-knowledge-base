/**
 * Install the batch fan-out script as `.vkb/process-batch.workflow.js`. Claude Code's workflow runner
 * only runs a script already readable in the session, and the skill link `.claude/skills/vkb` resolves
 * into the vkb checkout, outside every corpus. Refreshed by `vkb new`, which always runs just before a fan-out, so a copy stale against
 * this version's CLI is never used.
 */
import { existsSync, readFileSync } from 'fs';

import { writeFileAtomically }          from '../platform/AtomicFile';
import { BATCH_WORKFLOW_SCRIPT }        from '../platform/Paths';
import { BATCH_WORKFLOW_SCRIPT_SOURCE } from '../platform/ToolRoot';

/** `current` must stay silent, or an idempotent run looks like it did work. */
export type BatchWorkflowScriptOutcome = 'installed' | 'refreshed' | 'current' | 'unavailable';

/**
 * Copy the shipped script into `.vkb/` unless the bytes already match (bytes, never a timestamp).
 * `unavailable` — no script in this checkout — is returned rather than thrown, so a worklist still prints.
 */
export async function installBatchWorkflowScript(): Promise<BatchWorkflowScriptOutcome> {
  if (!BATCH_WORKFLOW_SCRIPT) return 'unavailable';
  if (!existsSync(BATCH_WORKFLOW_SCRIPT_SOURCE)) return 'unavailable';

  const shippedScript = readFileSync(BATCH_WORKFLOW_SCRIPT_SOURCE, 'utf8');
  const alreadyInstalled = existsSync(BATCH_WORKFLOW_SCRIPT);
  if (alreadyInstalled && readFileSync(BATCH_WORKFLOW_SCRIPT, 'utf8') === shippedScript) return 'current';

  await writeFileAtomically(BATCH_WORKFLOW_SCRIPT, shippedScript);
  return alreadyInstalled ? 'refreshed' : 'installed';
}
