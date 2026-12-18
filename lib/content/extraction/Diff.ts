/** Anchor-aware diff between the archived extraction (`previous.v<N>.txt`) and the current one. */
import { readdir }                                          from 'fs/promises';
import { join }                                             from 'path';
import { PREVIOUS_EXTRACTION_PATTERN, extractionFolderFor } from '../../platform/ExtractionLayout';
import { extractionAbsolutePathFor }                        from './ExtractionFiles';
import { chunkExtraction }                                  from './Text';
import { DiffUtil }                                         from './util/DiffUtil';

export interface AnchorDiff {
  anchor:          string; // "slide 12", "sheet Orders", "" for an unanchored document
  kind:            'added' | 'removed' | 'changed';
  previousAnchor?: string; // set when the anchor also moved
  addedLines:      string[];
  removedLines:    string[];
}

/** An anchor whose content is byte-identical to the archive's, but under a different number. */
export interface RenumberedAnchor {
  anchor:         string;
  previousAnchor: string;
}

export interface ExtractionDiff {
  document:          string;
  archivedVersion:   number;
  archivedFile:      string;
  currentFile:       string;
  anchors:           AnchorDiff[];
  unchangedAnchors:  number;
  // Kept out of `anchors`: one inserted slide renumbers every slide after it without editing them.
  renumberedAnchors: RenumberedAnchor[];
  /**
   * The two extractions are identical text, so the hash change is outside the text layer. A
   * classification of what the staleness trigger caught, never a staleness test itself.
   */
  textIdentical:     boolean;
}

/** The archived extraction, or null when the document never changed; the highest version wins. */
async function newestArchive(relativeDocumentPath: string): Promise<{ file: string; version: number } | null> {
  const directory = extractionFolderFor(relativeDocumentPath);
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch {
    return null;
  }
  let newest: { file: string; version: number } | null = null;
  for (const entry of entries) {
    const match = PREVIOUS_EXTRACTION_PATTERN.exec(entry);
    if (!match) continue;
    const version = Number(match[1]);
    if (!newest || version > newest.version) newest = { file: join(directory, entry), version };
  }
  return newest;
}

/** Text per anchor. Several chunks can share one anchor (a large worksheet), so they are joined. */
function textByAnchor(relativeDocumentPath: string, text: string): Map<string, string> {
  const byAnchor = new Map<string, string>();
  for (const chunk of chunkExtraction(relativeDocumentPath, text)) {
    const existing = byAnchor.get(chunk.anchor);
    byAnchor.set(chunk.anchor, existing ? `${existing}\n\n${chunk.text}` : chunk.text);
  }
  return byAnchor;
}

/**
 * One line summarizing a diff: "1 slide added, 7 renumbered". The "nothing differs" cases are worded
 * so a reader can tell a re-save from an edit outside the anchors.
 */
export function summarizeDiff(diff: ExtractionDiff): string {
  if (diff.textIdentical) return `extracted text identical to v${diff.archivedVersion} — the change is outside the text layer`;
  const nothingDiffers = 'no anchor changed — the text differs outside the anchors (spacing, or the extractor\'s own marker lines)';
  const renumberedCount = diff.renumberedAnchors.length;
  const anchorNames = [...diff.anchors.map((anchorDiff) => anchorDiff.anchor), ...diff.renumberedAnchors.map((renumbered) => renumbered.anchor)];
  if (!anchorNames.length) return nothingDiffers;
  const units = new Set(anchorNames.map((anchor) => anchor.replace(/\s*\d+$/, '').trim() || 'section'));
  const unit = units.size === 1 ? [...units][0]! : 'anchor';
  const countOf = (kind: AnchorDiff['kind']) => diff.anchors.filter((anchorDiff) => anchorDiff.kind === kind).length;
  const parts = (['changed', 'added', 'removed'] as const)
    .map((kind) => ({ kind: kind as string, count: countOf(kind) }))
    .filter((part) => part.count > 0);
  if (renumberedCount) parts.push({ kind: 'renumbered', count: renumberedCount });
  if (!parts.length) return nothingDiffers;
  return parts.map((part, partIndex) => `${part.count}${partIndex === 0 ? ` ${unit}${part.count === 1 ? '' : 's'}` : ''} ${part.kind}`).join(', ');
}

interface AnchoredText {
  anchor: string;
  text:   string;
}

function anchoredTexts(relativeDocumentPath: string, text: string): AnchoredText[] {
  return [...textByAnchor(relativeDocumentPath, text).entries()]
    .map(([anchor, anchorText]) => ({ anchor, text: anchorText }))
    .sort((left, right) => DiffUtil.compareAnchors(left.anchor, right.anchor));
}

// Low on purpose: a slide whose body was rewritten but whose title survived is still that slide.
const SMALLEST_SAME_ANCHOR_SIMILARITY = 0.25;

export async function diffExtraction(relativeDocumentPath: string): Promise<ExtractionDiff | null> {
  const currentFile = extractionAbsolutePathFor(relativeDocumentPath);
  if (!(await Bun.file(currentFile).exists())) throw new Error(`no current extraction for ${relativeDocumentPath} — expected ${currentFile}`);
  const archive = await newestArchive(relativeDocumentPath);
  if (!archive) return null;

  const previousText = await Bun.file(archive.file).text();
  const currentText = await Bun.file(currentFile).text();
  const previousEntries = anchoredTexts(relativeDocumentPath, previousText);
  const currentEntries = anchoredTexts(relativeDocumentPath, currentText);

  // 1. Unchanged anchors, matched by content rather than by number.
  const unmatchedPrevious = new Set(previousEntries.map((_, index) => index));
  const unmatchedCurrent = new Set(currentEntries.map((_, index) => index));
  const renumberedAnchors: RenumberedAnchor[] = [];
  let unchangedAnchors = 0;
  for (const [previousIndex, currentIndex] of DiffUtil.alignIdenticalEntries(previousEntries.map((entry) => entry.text), currentEntries.map((entry) => entry.text))) {
    unmatchedPrevious.delete(previousIndex);
    unmatchedCurrent.delete(currentIndex);
    const previousAnchor = previousEntries[previousIndex]!.anchor;
    const currentAnchor = currentEntries[currentIndex]!.anchor;
    if (previousAnchor === currentAnchor) unchangedAnchors++;
    else renumberedAnchors.push({ anchor: currentAnchor, previousAnchor });
  }

  // 2. The rest is an edited anchor (paired with its most similar leftover, in order) or an addition/removal.
  const anchors: AnchorDiff[] = [];
  const remainingCurrent = [...unmatchedCurrent].sort((left, right) => left - right);
  const nonEmptyLinesOf = (text: string) => text.split('\n').filter((line) => line.trim());
  const pairedCurrentPositions = new Set<number>();
  let searchFrom = 0;
  for (const previousIndex of [...unmatchedPrevious].sort((left, right) => left - right)) {
    const previousEntry = previousEntries[previousIndex]!;
    let bestPosition = -1;
    let bestSimilarity = SMALLEST_SAME_ANCHOR_SIMILARITY;
    for (let position = searchFrom; position < remainingCurrent.length; position++) {
      const similarity = DiffUtil.contentSimilarity(previousEntry.text, currentEntries[remainingCurrent[position]!]!.text);
      if (similarity >= bestSimilarity) {
        bestSimilarity = similarity;
        bestPosition = position;
      }
    }
    if (bestPosition < 0) {
      anchors.push({
        anchor: previousEntry.anchor, kind: 'removed', addedLines: [], removedLines: nonEmptyLinesOf(previousEntry.text) 
      });
      continue;
    }
    const currentEntry = currentEntries[remainingCurrent[bestPosition]!]!;
    const { addedLines, removedLines } = DiffUtil.diffLines(nonEmptyLinesOf(previousEntry.text), nonEmptyLinesOf(currentEntry.text));
    pairedCurrentPositions.add(bestPosition);
    // Same lines, differing only in whitespace or number (e.g. two swapped slides): not a change.
    if (!addedLines.length && !removedLines.length) {
      if (currentEntry.anchor === previousEntry.anchor) unchangedAnchors++;
      else renumberedAnchors.push({ anchor: currentEntry.anchor, previousAnchor: previousEntry.anchor });
      searchFrom = bestPosition + 1;
      continue;
    }
    anchors.push({
      anchor: currentEntry.anchor,
      kind:   'changed',
      ...(currentEntry.anchor === previousEntry.anchor ? {} : { previousAnchor: previousEntry.anchor }),
      addedLines,
      removedLines,
    });
    // Monotone pairing keeps a rewritten slide from pairing with a much later one.
    searchFrom = bestPosition + 1;
  }
  // Every unpaired current entry is new, including ones before the last pairing.
  remainingCurrent.forEach((currentIndex, position) => {
    if (pairedCurrentPositions.has(position)) return;
    const currentEntry = currentEntries[currentIndex]!;
    anchors.push({
      anchor: currentEntry.anchor, kind: 'added', addedLines: nonEmptyLinesOf(currentEntry.text), removedLines: [] 
    });
  });
  anchors.sort((left, right) => DiffUtil.compareAnchors(left.anchor, right.anchor));
  renumberedAnchors.sort((left, right) => DiffUtil.compareAnchors(left.anchor, right.anchor));

  return {
    document:        relativeDocumentPath,
    archivedVersion: archive.version,
    archivedFile:    archive.file,
    currentFile,
    anchors,
    unchangedAnchors,
    renumberedAnchors,
    // Whole file, since the anchors drop marker lines and inter-unit whitespace.
    textIdentical:   currentText === previousText,
  };
}
