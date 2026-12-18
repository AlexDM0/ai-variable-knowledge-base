/**
 * Keyword-in-context over the extracted texts: an exhaustive literal/regex sweep for what BM25
 * tokenization and ranking cannot find, each hit cited by anchor rather than by line.
 */
import { join } from 'path';

import { EXTRACTION_SIDECAR_BASENAME, walkExtractionFolders } from '../../platform/ExtractionLayout';
import { categoryOf }                                         from '../../platform/Paths';
import { toPosixPath }                                        from '../../platform/Platform';
import { anchorPositionsOfExtraction }                        from './Anchors';
import type { AnchorPosition }                                from './Anchors';
import { FENCE_LINE_PATTERN, fullTextOfFolder }               from './FullText';
import { ContextTextUtil }                                    from './util/ContextTextUtil';

export interface ContextSearchOptions {
  /** Characters of context kept on each side of the match, before whitespace collapsing. */
  windowCharacters:            number;
  /** Ceiling on hits across the whole corpus; the sweep stops once it is reached. */
  maximumHits:                 number;
  /** Ceiling on hits from any one document, so a single deck cannot fill the result. */
  maximumHitsPerDocument:      number;
  ignoreCase:                  boolean;
  /** Sweep the mechanical extraction only, with no picture description (`--extracted-only`). */
  extractedOnly?:              boolean;
  /** One document or one subtree, as a corpus-relative path. */
  documentPathPrefix?:         string;
  /** Restrict the sweep to one top-level category, spelled as `vkb search --category` spells it. */
  category?:                   string;
  /**
   * NFC-normalised corpus-relative paths to leave out (deleted documents whose folder is still held).
   * Handed in because this module never reads working-directory state.
   */
  excludedDocumentPaths?:      ReadonlySet<string>;
  /** The path a walked folder is reported under, or null to leave it out; absent, the walked name. */
  documentPathOfWalkedFolder?: (walkedDocumentPath: string) => string | null;
}

export const CONTEXT_SEARCH_DEFAULTS: ContextSearchOptions = {
  windowCharacters:       120,
  maximumHits:            25,
  maximumHitsPerDocument: 3,
  // Case-sensitive by default: "IT" and "it" are different questions.
  ignoreCase:             false,
};

export interface ContextHit {
  documentPath:          string;
  category:              string;
  /** "slide 12" / "page 4" / "sheet Orders", or null where the document offers no anchors. */
  anchor:                string | null;
  /** Read from the unmasked text, so masked marker lines are never quoted as matched. */
  matchedText:           string;
  /** The window around the match, clamped to the anchor's own span, whitespace collapsed. */
  snippet:               string;
  /** The window began after the anchor's first character — the caller prints a leading ellipsis. */
  precededByMoreText:    boolean;
  /** The window ended before the anchor's text did. */
  followedByMoreText:    boolean;
  /** The match runs past the end of its anchor, so the snippet quotes less than the whole match. */
  crossesAnchorBoundary: boolean;
  /** The text is an authored reading of an image, not a measured extraction. Present only when true. */
  reading?:              true;
}

export interface ContextSearchResult {
  hits:                              ContextHit[];
  extractionsScanned:                number;
  /** Extractions the scope admits, fixed before the sweep; zero means the scope named nothing. */
  documentsInScope:                  number;
  /**
   * The `--path` scope as the corpus spells it (the scope folds case), or null. A path prefix of
   * every hit, not necessarily a document.
   */
  resolvedScopePath:                 string | null;
  documentsWithHits:                 number;
  stoppedAtMaximumHits:              boolean;
  documentsCappedByPerDocumentLimit: string[];
}

/** Global, so every occurrence is walked. Throws `SyntaxError` for an unusable expression. */
export function compileContextPattern(pattern: string, ignoreCase: boolean): RegExp {
  return new RegExp(pattern, ignoreCase ? 'gi' : 'g');
}

/**
 * Every hit in one extraction, cited by anchor. Marker and fence lines are blanked with spaces so
 * offsets stay aligned. The window is clamped to the anchor the match starts in; a match that itself
 * crosses the boundary is still reported, flagged. Identical (anchor, snippet) hits are collapsed.
 */
export function contextHitsInExtraction(
  documentPath: string,
  extractionText: string,
  pattern: RegExp,
  options: ContextSearchOptions,
): { hits: ContextHit[]; cappedByPerDocumentLimit: boolean } {
  const anchorPositions = anchorPositionsOfExtraction(extractionText);
  const maskedSegments: string[] = [];
  let maskCursor = 0;
  for (const span of maskedSpansOf(extractionText, anchorPositions)) {
    maskedSegments.push(extractionText.slice(maskCursor, span.startOffset), ' '.repeat(span.length));
    maskCursor = span.startOffset + span.length;
  }
  maskedSegments.push(extractionText.slice(maskCursor));
  const searchableText = maskedSegments.join('');

  const category = categoryOf(documentPath);
  const hits: ContextHit[] = [];
  const seenSnippets = new Set<string>();
  let cappedByPerDocumentLimit = false;
  let anchorCursor = -1;

  // The pattern is shared across documents: reset its leftover `lastIndex`.
  pattern.lastIndex = 0;
  for (let match = pattern.exec(searchableText); match !== null; match = pattern.exec(searchableText)) {
    // An empty match never advances lastIndex by itself.
    if (match[0].length === 0) pattern.lastIndex += 1;

    const matchStart = match.index;
    const matchEnd = matchStart + match[0].length;
    // Matches arrive in order, so the anchor cursor only moves forward. `<=`: a form-feed page
    // starts at its own first character.
    while (anchorCursor + 1 < anchorPositions.length && anchorPositions[anchorCursor + 1]!.startOffset <= matchStart) anchorCursor++;

    const currentAnchor = anchorCursor >= 0 ? anchorPositions[anchorCursor]! : undefined;
    const nextAnchor = anchorPositions[anchorCursor + 1];
    const anchorSpanStart = currentAnchor ? currentAnchor.startOffset + currentAnchor.markerLength : 0;
    const anchorSpanEnd = nextAnchor ? nextAnchor.startOffset : searchableText.length;

    const windowStart = ContextTextUtil.windowStartOffSurrogateBoundary(searchableText, Math.max(anchorSpanStart, matchStart - options.windowCharacters));
    const windowEnd = ContextTextUtil.windowEndOffSurrogateBoundary(searchableText, Math.min(anchorSpanEnd, matchEnd + options.windowCharacters));
    const snippet = searchableText.slice(windowStart, windowEnd).replace(/\s+/g, ' ').trim();
    if (!snippet) continue;

    const anchor = currentAnchor?.label ?? null;
    // NUL cannot occur in a label or snippet, so no pair forges another's key. Keep it as the `\0`
    // escape: a literal NUL byte makes grep treat this file as binary.
    const deduplicationKey = `${anchor ?? ''}\0${snippet}`;
    if (seenSnippets.has(deduplicationKey)) continue;
    // Counted after deduplication, so collapsed duplicates never read as a cap.
    if (hits.length >= options.maximumHitsPerDocument) {
      cappedByPerDocumentLimit = true;
      break;
    }
    seenSnippets.add(deduplicationKey);

    // Without the `u` flag a match can split a surrogate pair; widen to whole characters.
    const matchedTextStart =
      match[0].length > 0 && matchStart > 0 && ContextTextUtil.isLowSurrogate(searchableText.charCodeAt(matchStart)) ? matchStart - 1 : matchStart;
    const matchedTextEnd =
      match[0].length > 0 && matchEnd < searchableText.length && ContextTextUtil.isHighSurrogate(searchableText.charCodeAt(matchEnd - 1)) ? matchEnd + 1 : matchEnd;

    hits.push({
      documentPath,
      category,
      anchor,
      matchedText:           extractionText.slice(matchedTextStart, matchedTextEnd),
      snippet,
      precededByMoreText:    windowStart > anchorSpanStart,
      followedByMoreText:    windowEnd < anchorSpanEnd,
      crossesAnchorBoundary: matchEnd > anchorSpanEnd,
    });
  }

  return { hits, cappedByPerDocumentLimit };
}

/**
 * The ranges the sweep blanks: marker lines and `[[vkb:` fence lines, which are vkb's scaffolding,
 * not the document's words. Block bodies are not masked. Sorted ascending for a single pass.
 */
function maskedSpansOf(extractionText: string, anchorPositions: readonly AnchorPosition[]): { startOffset: number; length: number }[] {
  const spans = anchorPositions
    .filter((position) => position.markerLength > 0)
    .map((position) => ({ startOffset: position.startOffset, length: position.markerLength }));
  let lineStart = 0;
  for (const line of extractionText.split('\n')) {
    if (FENCE_LINE_PATTERN.test(line)) spans.push({ startOffset: lineStart, length: line.length });
    lineStart += line.length + 1;
  }
  return spans.sort((first, second) => first.startOffset - second.startOffset);
}

/**
 * Whether the extracted text is an authored reading. Read from the caller's `extractedRoot`, since
 * this module never assumes where a knowledge base lives; a missing sidecar answers no.
 */
async function extractionIsAuthoredReading(extractedRoot: string, documentPath: string): Promise<boolean> {
  try {
    const sidecar = (await Bun.file(join(extractedRoot, ...documentPath.split('/'), EXTRACTION_SIDECAR_BASENAME)).json()) as { provenance?: string } | null;
    return sidecar?.provenance === 'authored-reading';
  } catch {
    return false;
  }
}

/** Every document folder under the extraction directory. Archives sit inside a folder, so none is listed. */
function extractionsUnder(extractedRoot: string, options: ContextSearchOptions): { folder: string; documentPath: string }[] {
  return walkExtractionFolders(extractedRoot).flatMap(({ relativeDocumentPath, folder }) => {
    const documentPath = options.documentPathOfWalkedFolder ? options.documentPathOfWalkedFolder(relativeDocumentPath) : relativeDocumentPath;
    return documentPath === null ? [] : [{ folder, documentPath }];
  });
}

/** Segment-wise, so `Finance/Plan` does not admit a sibling `Plans archive`. */
function pathIsWithinScope(documentPath: string, scopePrefix: string): boolean {
  const document = scopeComparable(documentPath);
  const scope = scopeComparable(toPosixPath(scopePrefix).replace(/\/+$/, ''));
  if (!scope) return true;
  return document === scope || document.startsWith(`${scope}/`);
}

/** NFC (macOS `readdir` returns decomposed names) and case-folded, as the category filter is. */
function scopeComparable(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

function documentIsInScope(documentPath: string, options: ContextSearchOptions): boolean {
  if (options.excludedDocumentPaths?.has(documentPath.normalize('NFC'))) return false;
  const categoryFilter = options.category === undefined ? undefined : scopeComparable(options.category);
  if (categoryFilter && scopeComparable(categoryOf(documentPath)) !== categoryFilter) return false;
  if (options.documentPathPrefix && !pathIsWithinScope(documentPath, options.documentPathPrefix)) return false;
  return true;
}

/** Sweeps every extraction under `extractedRoot` in sorted order, so a capped result is repeatable. */
export async function searchExtractedCorpus(
  extractedRoot: string,
  pattern: RegExp,
  options: ContextSearchOptions,
): Promise<ContextSearchResult> {
  const hits: ContextHit[] = [];
  const documentsCappedByPerDocumentLimit: string[] = [];
  let extractionsScanned = 0;
  let documentsWithHits = 0;
  let stoppedAtMaximumHits = false;

  // Counted from the path listing up front, so a `--max-hits` break cannot shrink the reported scope.
  const extractionPathsInScope = extractionsUnder(extractedRoot, options).filter(({ documentPath }) => documentIsInScope(documentPath, options));
  const documentsInScope = extractionPathsInScope.length;
  const resolvedScopePath = (() => {
    if (options.documentPathPrefix === undefined) return null;
    const firstInScope = extractionPathsInScope[0]?.documentPath;
    if (firstInScope === undefined) return null;
    const scopeSegmentCount = toPosixPath(options.documentPathPrefix).replace(/\/+$/, '').split('/').length;
    return firstInScope.split('/').slice(0, scopeSegmentCount).join('/');
  })();

  for (const { folder, documentPath } of extractionPathsInScope) {
    extractionsScanned++;
    // The join, not `text.txt`, so descriptions, comments and chart values are findable. An
    // unreadable extraction yields no hits rather than aborting the sweep.
    const extractionText = (await fullTextOfFolder(folder, { withoutDescriptions: options.extractedOnly === true })) ?? '';
    const documentResult = contextHitsInExtraction(documentPath, extractionText, pattern, options);
    if (!documentResult.hits.length) continue;
    // Opened only for documents with hits.
    if (await extractionIsAuthoredReading(extractedRoot, documentPath)) for (const hit of documentResult.hits) hit.reading = true;

    // Raised only when a hit is actually dropped, so filling the ceiling exactly is not "more".
    let emittedFromThisDocument = 0;
    for (const hit of documentResult.hits) {
      if (hits.length >= options.maximumHits) {
        stoppedAtMaximumHits = true;
        break;
      }
      hits.push(hit);
      emittedFromThisDocument++;
    }
    if (emittedFromThisDocument > 0) {
      documentsWithHits++;
      if (documentResult.cappedByPerDocumentLimit) documentsCappedByPerDocumentLimit.push(documentPath);
    }
    if (stoppedAtMaximumHits) break;
  }

  return {
    hits, extractionsScanned, documentsInScope, resolvedScopePath, documentsWithHits, stoppedAtMaximumHits, documentsCappedByPerDocumentLimit 
  };
}
