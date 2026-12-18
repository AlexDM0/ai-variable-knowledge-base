import { createHash } from 'crypto';
import { basename }   from 'path';
import { IS_WINDOWS } from './Platform';

/**
 * Stable id for a working directory: its name plus a hash of its full path. The id locates the
 * private source config, so changing the output for an existing input silently loses a corpus its sources.
 */
export function deriveProjectId(workRoot: string): string {
  const slug = basename(workRoot).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'corpus';
  // Windows spells one directory several ways (drive-letter case, \ vs /); elsewhere the path is
  // hashed verbatim so existing ids stay stable.
  const hashInput = IS_WINDOWS ? workRoot.replace(/\\/g, '/').toLowerCase() : workRoot;
  const pathHash = createHash('sha256').update(hashInput).digest('hex').slice(0, 6);
  return `${slug}-${pathHash}`;
}
