/** LCS length table filled from the bottom right: `lengths[i][j]` covers `left[i…]` and `right[j…]`. */
function longestCommonSubsequenceLengths(left: readonly string[], right: readonly string[]): number[][] {
  const lengths: number[][] = Array.from({ length: left.length + 1 }, () => new Array<number>(right.length + 1).fill(0));
  for (let leftIndex = left.length - 1; leftIndex >= 0; leftIndex--) {
    for (let rightIndex = right.length - 1; rightIndex >= 0; rightIndex--) {
      lengths[leftIndex]![rightIndex] =
        left[leftIndex] === right[rightIndex]
          ? lengths[leftIndex + 1]![rightIndex + 1]! + 1
          : Math.max(lengths[leftIndex + 1]![rightIndex]!, lengths[leftIndex]![rightIndex + 1]!);
    }
  }
  return lengths;
}

const LARGEST_LCS_INPUT = 600;

/**
 * The lines added and removed between two versions of one anchor. Above `LARGEST_LCS_INPUT` it falls
 * back to a set comparison, which is blind to a change in how often a line occurs.
 */
function diffLines(oldLines: readonly string[], newLines: readonly string[]): { addedLines: string[]; removedLines: string[] } {
  if (oldLines.length > LARGEST_LCS_INPUT || newLines.length > LARGEST_LCS_INPUT) {
    const oldSet = new Set(oldLines);
    const newSet = new Set(newLines);
    return { addedLines: newLines.filter((line) => !oldSet.has(line)), removedLines: oldLines.filter((line) => !newSet.has(line)) };
  }
  const lengths = longestCommonSubsequenceLengths(oldLines, newLines);
  const addedLines: string[] = [];
  const removedLines: string[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < oldLines.length && newIndex < newLines.length) {
    if (oldLines[oldIndex] === newLines[newIndex]) {
      oldIndex++;
      newIndex++;
    } else if (lengths[oldIndex + 1]![newIndex]! >= lengths[oldIndex]![newIndex + 1]!) {
      removedLines.push(oldLines[oldIndex++]!);
    } else {
      addedLines.push(newLines[newIndex++]!);
    }
  }
  while (oldIndex < oldLines.length) removedLines.push(oldLines[oldIndex++]!);
  while (newIndex < newLines.length) addedLines.push(newLines[newIndex++]!);
  return { addedLines, removedLines };
}

/**
 * Index pairs of identical entries, aligned by an LCS so an inserted slide leaves every other slide
 * matched to itself. No size fallback: this runs over anchors, not lines.
 */
function alignIdenticalEntries(previousTexts: readonly string[], currentTexts: readonly string[]): [number, number][] {
  const lengths = longestCommonSubsequenceLengths(previousTexts, currentTexts);
  const pairs: [number, number][] = [];
  let previousIndex = 0;
  let currentIndex = 0;
  while (previousIndex < previousTexts.length && currentIndex < currentTexts.length) {
    if (previousTexts[previousIndex] === currentTexts[currentIndex]) pairs.push([previousIndex++, currentIndex++]);
    else if (lengths[previousIndex + 1]![currentIndex]! >= lengths[previousIndex]![currentIndex + 1]!) previousIndex++;
    else currentIndex++;
  }
  return pairs;
}

/**
 * Jaccard similarity over words rather than lines, so a one-line slide whose figure was corrected
 * still pairs with its successor. Two empty texts count as identical.
 */
function contentSimilarity(leftText: string, rightText: string): number {
  const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const leftWords = wordsOf(leftText);
  const rightWords = wordsOf(rightText);
  if (!leftWords.size && !rightWords.size) return 1;
  let shared = 0;
  for (const word of leftWords) if (rightWords.has(word)) shared++;
  return shared / (leftWords.size + rightWords.size - shared);
}

/** Sort anchors the way a reader expects: slide 2 before slide 10, names alphabetically. */
function compareAnchors(left: string, right: string): number {
  const leftNumber = Number(left.match(/(\d+)$/)?.[1] ?? NaN);
  const rightNumber = Number(right.match(/(\d+)$/)?.[1] ?? NaN);
  const leftUnit = left.replace(/\s*\d+$/, '');
  const rightUnit = right.replace(/\s*\d+$/, '');
  if (leftUnit === rightUnit && Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) return leftNumber - rightNumber;
  return left.localeCompare(right);
}

export const DiffUtil = {
  diffLines,
  alignIdenticalEntries,
  contentSimilarity,
  compareAnchors,
} as const;
