/**
 * The sources this working directory draws from, resolved once at module load. The `WORK_ROOT ?`
 * guard must stay: a corpus with no source yet has no private config, and a throw here would take
 * down every command at import.
 */
import { PROJECT_ID, WORK_ROOT }               from '../platform/Paths';
import { readPrivateConfig, type SourceEntry } from './Source';

export const SOURCES: readonly SourceEntry[] = WORK_ROOT ? (readPrivateConfig(PROJECT_ID)?.sources ?? []) : [];

/**
 * The sources as the private config says now, read on every call — for a long-lived process such as
 * `vkb open`, and for any read-modify-write of the list, which must not start from a stale snapshot.
 */
export function currentSources(): SourceEntry[] {
  return WORK_ROOT ? (readPrivateConfig(PROJECT_ID)?.sources ?? []) : [];
}
