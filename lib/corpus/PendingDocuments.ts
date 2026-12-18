/** Collapses a document's changelog events since the review checkpoint into one row. */
import type { Event } from './Changelog';

/** One document's whole event chain since the review checkpoint, collapsed into a single row. */
export interface PendingDocument {
  type:            Event['type']; // the newest event's type — what the row is labeled with
  oldPath?:        string; // the path the document had when the window opened, when it moved since
  version?:        number; // the highest version seen in the window (rename events carry none)
  changedInWindow: boolean; // its content changed at some point in the window
}

/**
 * One row per document, keyed by its current path. Attributes are merged across the chain, not
 * replaced by the newest event: an edit followed by a rename must still carry the edit's version and
 * `changedInWindow`, or the document reads as a bare rename. a → b → c reads as a → c.
 */
export function mergeEventsPerDocument(events: Event[]): Map<string, PendingDocument> {
  const pendingByPath = new Map<string, PendingDocument>();
  for (const event of events) {
    const predecessor = event.old_path ? pendingByPath.get(event.old_path) : undefined;
    if (event.old_path) pendingByPath.delete(event.old_path);
    const previous = predecessor ?? pendingByPath.get(event.path);
    const oldPath = previous?.oldPath ?? event.old_path;
    const version = Math.max(previous?.version ?? 0, event.version ?? 0);
    pendingByPath.set(event.path, {
      type:            event.type,
      ...(oldPath && oldPath !== event.path ? { oldPath } : {}),
      ...(version ? { version } : {}),
      changedInWindow: (previous?.changedInWindow ?? false) || event.type === 'changed',
    });
  }
  return pendingByPath;
}
