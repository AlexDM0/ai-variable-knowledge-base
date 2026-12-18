/**
 * How the page spells a time, a count and a size. A value that does not parse as a date is shown as
 * written rather than as "Invalid Date".
 */
import { ROOT_CATEGORY } from '../Contracts';

const TIMESTAMP_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function formatTimestamp(written: string | null): string {
  if (written === null || !written.trim()) return 'never';
  const parsed = Date.parse(written);
  return Number.isNaN(parsed) ? written : TIMESTAMP_FORMAT.format(parsed);
}

export function countOf(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

const BYTE_UNITS = ['bytes', 'KB', 'MB', 'GB', 'TB'];

export function formatBytes(byteCount: number): string {
  let value = byteCount;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const digits = unitIndex === 0 || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${BYTE_UNITS[unitIndex] ?? 'bytes'}`;
}

/**
 * The wire's `category` is a lower-cased key; this shows it as the document's own path spells its
 * top-level folder, or `ROOT_CATEGORY` in the corpus root.
 */
export function categoryAsSpelledIn(documentPath: string): string {
  const pathSegments = documentPath.split('/');
  const topLevelFolder = pathSegments[0];
  return pathSegments.length > 1 && topLevelFolder ? topLevelFolder : ROOT_CATEGORY;
}

/** Rounded as `vkb status` prints it. */
export function formatPercentage(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}
