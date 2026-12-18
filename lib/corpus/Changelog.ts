import { CHANGELOG, REVIEW }                                      from '../platform/Paths';
import { activeDocuments, type Manifest }                         from './Manifest';
import { isDocumentAllowed, loadSourceLabels, type SourceLabels } from './SourceLabels';

export interface Event {
  ts:                 string;
  type:               'new' | 'changed' | 'renamed' | 'deleted';
  path:               string;
  old_path?:          string;
  version?:           number;
  moved_extractions?: string[]; // renamed only: the extraction files sync.py moved along
}

export async function appendEvents(events: Omit<Event, 'ts'>[]): Promise<void> {
  if (!events.length) return;
  const timestamp = new Date().toISOString();
  const lines = events.map((event) => JSON.stringify({ ts: timestamp, ...event })).join('\n') + '\n';
  const changelogFile = Bun.file(CHANGELOG);
  const existing = (await changelogFile.exists()) ? await changelogFile.text() : '';
  await Bun.write(CHANGELOG, existing + lines);
}

/**
 * Drop every event naming an ignored document, on either end of a rename. A corpus with no labels
 * gets the array back untouched.
 */
function withoutIgnoredDocuments(events: Event[], sourceLabels: SourceLabels): Event[] {
  if (sourceLabels.mode === 'blacklist' && Object.keys(sourceLabels.labels).length === 0) return events;
  // `isDocumentAllowed` rebuilds its index per call, and a changelog holds many events per path.
  const allowedByDocumentPath = new Map<string, boolean>();
  const isAllowed = (documentPath: string): boolean => {
    const memoized = allowedByDocumentPath.get(documentPath);
    if (memoized !== undefined) return memoized;
    const allowed = isDocumentAllowed(sourceLabels, documentPath);
    allowedByDocumentPath.set(documentPath, allowed);
    return allowed;
  };
  return events.filter((event) => isAllowed(event.path) && (!event.old_path || isAllowed(event.old_path)));
}

/**
 * The changelog minus every event naming an ignored document. The file itself is append-only history
 * (sync's drift healing depends on it), so the labels are applied here, at the one boundary every
 * reader passes through, and there is deliberately no unfiltered variant.
 */
export async function readEvents(): Promise<Event[]> {
  const changelogFile = Bun.file(CHANGELOG);
  if (!(await changelogFile.exists())) return [];
  const events: Event[] = [];
  for (const line of (await changelogFile.text()).split('\n')) {
    if (!line) continue;
    try {
      events.push(JSON.parse(line) as Event);
    } catch {
      console.error(`Skipping unparseable changelog line: ${line.slice(0, 120)}`);
    }
  }
  return withoutIgnoredDocuments(events, await loadSourceLabels());
}

export async function lastReviewed(): Promise<string | null> {
  const reviewFile = Bun.file(REVIEW);
  if (!(await reviewFile.exists())) return null;
  return ((await reviewFile.json()) as { lastReviewed: string }).lastReviewed ?? null;
}

export async function markReviewed(): Promise<string> {
  const timestamp = new Date().toISOString();
  await Bun.write(REVIEW, JSON.stringify({ lastReviewed: timestamp }, null, 2));
  return timestamp;
}

export interface PossibleMove {
  oldPath: string; // the deleted document
  newPath: string; // the new document that looks like the same file
}

/** The comparable part of a filename: lowercased, without extension, punctuation or spaces. */
function comparableStem(path: string): string {
  const name = path.split('/').pop() ?? path;
  return name
    .slice(0, name.lastIndexOf('.') > 0 ? name.lastIndexOf('.') : name.length)
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

// Short stems ("v2", "notes") collide across unrelated documents; an exact stem match is accepted at any length.
const SHORTEST_CONTAINMENT_STEM = 6;

/**
 * Documents that may have been moved and edited in one interval (a DELETED plus an unrelated NEW),
 * matched on filename alone — only ever a hint. Both ends are checked against the current manifest,
 * since the review window can hold later events that moved the document back or deleted it again.
 * Paths are compared NFC, as `py/sync.py` keys by exact bytes while macOS hands out decomposed names.
 */
export function detectPossibleMoves(events: Event[], manifest: Manifest): PossibleMove[] {
  const activeDocumentPaths = new Set(activeDocuments(manifest).map(([documentPath]) => documentPath.normalize('NFC')));
  const isActive = (documentPath: string): boolean => activeDocumentPaths.has(documentPath.normalize('NFC'));
  const deletedPaths = events.filter((event) => event.type === 'deleted').map((event) => event.path).filter((documentPath) => !isActive(documentPath));
  const newPaths = events.filter((event) => event.type === 'new').map((event) => event.path).filter((documentPath) => isActive(documentPath));
  if (!deletedPaths.length || !newPaths.length) return [];
  const possibleMoves: PossibleMove[] = [];
  for (const oldPath of deletedPaths) {
    const oldStem = comparableStem(oldPath);
    if (!oldStem) continue;
    for (const newPath of newPaths) {
      // Same path is not a move: py/sync.py resurrects the record in that case.
      if (oldPath.normalize('NFC') === newPath.normalize('NFC')) continue;
      const newStem = comparableStem(newPath);
      if (!newStem) continue;
      const isSameName = oldStem === newStem;
      const isNearName =
        Math.min(oldStem.length, newStem.length) >= SHORTEST_CONTAINMENT_STEM && (oldStem.includes(newStem) || newStem.includes(oldStem));
      if (isSameName || isNearName) possibleMoves.push({ oldPath, newPath });
    }
  }
  return possibleMoves;
}

export async function eventsSinceReview(): Promise<Event[]> {
  const sinceTimestamp = await lastReviewed();
  const allEvents = await readEvents();
  return sinceTimestamp ? allEvents.filter((event) => event.ts > sinceTimestamp) : allEvents;
}
