/**
 * The parts a search hit, a coverage candidate and a document's facts are built from. A snippet with
 * no marker reads as extracted text, so a reading or a picture description is always marked.
 */
import { reliabilityLabel } from './ReliabilityStars';

/** `★★★½☆ (0.7)`, read aloud as the number rather than as five glyph names. */
export function ReliabilityRating({ reliability }: { reliability: number }) {
  return (
    <span className="reliability" title={`Reliability ${reliability} of 1`}>
      <span aria-hidden="true">{reliabilityLabel(reliability)}</span>
      <span className="visually-hidden">Reliability {reliability} of 1</span>
    </span>
  );
}

/** Word for word from `cli/search/SearchHit.ts`; `current` and `unknown` say nothing worth showing. */
const STATUSES_WORTH_SHOWING: ReadonlySet<string> = new Set(['draft', 'archived', 'duplicate']);

export function CardStatusBadge({ status }: { status: string | null }) {
  if (status === null || !STATUSES_WORTH_SHOWING.has(status)) return null;
  return <span className={`badge badge-status-${status}`}>{status}</span>;
}

/** Asked of the anchor rather than the snippet, since an extraction chunk can be empty too. */
export function matchedOnItsSummary(row: { anchor: string }): boolean {
  return row.anchor === 'card';
}

/** Nothing when the snippet is extracted text. */
export function ProvenanceNote({ image, reading }: { image?: string | undefined; reading?: true | undefined }) {
  if (!image && !reading) return null;
  return (
    <p className="hit-provenance">
      {image ? `⟨image ${image}: a reader's description of a picture here, written from the rendered page, not extracted⟩` : null}
      {image && reading ? ' ' : null}
      {reading ? '⟨an authored reading of an image, written by a reader, not extracted; verify it against the picture⟩' : null}
    </p>
  );
}

function escapeForRegularExpression(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Longest first, so a longer match wins over its own prefix. */
export function highlightTokensOf(queries: readonly string[]): string[] {
  const tokens = new Set<string>();
  for (const query of queries) {
    for (const token of query.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
      if (token.length >= 2) tokens.add(token);
    }
  }
  return [...tokens].sort((a, b) => b.length - a.length);
}

/**
 * Marked as text nodes and `<mark>`, never markup built from corpus text. Whole words only: the ranking
 * matches tokens, so marking inside a word would claim a match it never made.
 */
export function HighlightedText({ text, tokens }: { text: string; tokens: readonly string[] }) {
  if (!tokens.length) return <>{text}</>;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${tokens.map(escapeForRegularExpression).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  // `split` with one capturing group puts every match at an odd index.
  return <>{text.split(pattern).map((part, index) => (index % 2 === 1 ? <mark key={index}>{part}</mark> : part))}</>;
}
