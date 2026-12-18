/**
 * `★★★½☆ (0.7)`: a second spelling of `describeReliability` in `lib/corpus/SourceLabels.ts`, which the
 * page cannot import. `lib/ui/ReliabilityStars.spec.ts` executes this file's text against the original,
 * so it imports nothing and touches no DOM. The glyphs are rounded to half stars; the number is shown
 * as the file holds it.
 */

export const RELIABILITY_STAR_COUNT = 5;

export function reliabilityLabel(reliability: number): string {
  const halfStepCount = Math.round(Math.min(Math.max(reliability, 0), 1) * 10);
  const fullStarCount = Math.floor(halfStepCount / 2);
  const halfStarCount = halfStepCount % 2;
  const stars = '★'.repeat(fullStarCount) + '½'.repeat(halfStarCount) + '☆'.repeat(RELIABILITY_STAR_COUNT - fullStarCount - halfStarCount);
  return `${stars} (${reliability})`;
}
