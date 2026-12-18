// Found by walking up to the directory holding every root marker, never by counting `..`: a wrong
// root throws nothing, it just makes every consumer look one directory off.
import { existsSync }    from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { CONFIG }        from '../Config';

const ROOT_MARKERS = ['vkb.ts', 'package.json'] as const;

function directoryIsToolRoot(candidate: string): boolean {
  return ROOT_MARKERS.every((marker) => existsSync(join(candidate, marker)));
}

/** Exported so its test can walk from a directory other than this module's own. */
export function findToolRootFrom(startDirectory: string): string {
  let candidate = startDirectory;
  for (;;) {
    if (directoryIsToolRoot(candidate)) return candidate;
    const parent = dirname(candidate);
    if (parent === candidate) {
      throw new Error(
        `Could not find the vkb checkout above ${startDirectory}: no ancestor directory holds ${ROOT_MARKERS.join(' and ')}. `
        + 'Set VKB_TOOL_ROOT to the checkout if vkb is being run from somewhere unusual.',
      );
    }
    candidate = parent;
  }
}

/** `VKB_TOOL_ROOT` is an override, not a fallback: a wrong value there masks a broken walk. */
export const TOOL_ROOT = CONFIG.toolRootOverride ?? findToolRootFrom(dirname(fileURLToPath(import.meta.url)));

/** Every `join(TOOL_ROOT, 'lib', …)` goes through this, because a stale one fails as a test skip. */
export const LIB_ROOT = join(TOOL_ROOT, 'lib');

// Locations inside the checkout, here so any layer can reach them without importing the pipeline.
export const SYNC_PY = join(TOOL_ROOT, 'py', 'sync.py');
export const EXTRACT_PY = join(TOOL_ROOT, 'py', 'extract.py');
export const PICTURES_PY = join(TOOL_ROOT, 'py', 'pictures.py');

export const SKILL_SOURCE = join(TOOL_ROOT, 'skill');
export const BATCH_WORKFLOW_SCRIPT_SOURCE = join(SKILL_SOURCE, 'process-batch.workflow.js');
export const BATCH_AGENT_DEFINITION_SOURCE = join(SKILL_SOURCE, 'agents', 'vkb-document.md');
