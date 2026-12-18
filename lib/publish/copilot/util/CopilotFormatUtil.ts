/** A `batchSize` below 1 is refused rather than looping forever on a bad `--per-prompt`. */
function chunkIntoBatches<Item>(items: readonly Item[], batchSize: number): Item[][] {
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new Error(`batch size must be a whole number of at least 1, got ${batchSize}`);
  const batches: Item[][] = [];
  for (let start = 0; start < items.length; start += batchSize) batches.push(items.slice(start, start + batchSize));
  return batches;
}

/** Binary units under decimal names, as file managers show them; whole units from 10 up. */
function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['kB', 'MB', 'GB'];
  let size = bytes / 1024;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex++;
  }
  return `${size >= 10 ? Math.round(size) : size.toFixed(1)} ${units[unitIndex]}`;
}

export const CopilotFormatUtil = { chunkIntoBatches, formatByteSize } as const;
