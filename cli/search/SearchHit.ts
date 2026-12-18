// Shared by `vkb search`, `vkb acronym` and `vkb coverage`, so hits are named one way.
import type { Hit } from '../../lib/knowledge/search/Bm25';

// `current` is what a reader assumes and `unknown` says nothing, so neither is shown.
const STATUSES_WORTH_SHOWING: ReadonlySet<string> = new Set(['draft', 'archived', 'duplicate']);

/** Whether the hit matched on the summary card. Asked instead of testing for an empty snippet, which an extraction chunk may have. */
export function matchedOnItsSummary(hit: Pick<Hit, 'anchor'>): boolean {
  return hit.anchor === 'card';
}

/** The document and anchor a hit names, plus the card's status and `confidential` when worth showing. */
export function describeSearchHit(hit: Pick<Hit, 'doc' | 'anchor' | 'status' | 'confidential'>): { title: string } {
  const location = matchedOnItsSummary(hit) ? ' (matched on its summary)' : hit.anchor ? `, ${hit.anchor}` : '';
  const statusMarker = hit.status !== null && STATUSES_WORTH_SHOWING.has(hit.status) ? `  [${hit.status}]` : '';
  const confidentialMarker = hit.confidential ? '  confidential' : '';
  return { title: `${hit.doc}${location}${statusMarker}${confidentialMarker}` };
}
