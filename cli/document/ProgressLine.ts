/**
 * The one rewritten progress line a long document pass writes — on standard error, and only when
 * that is a terminal.
 */

/** How much of the description is shown, counted from its end — a path's tail identifies it. */
const PROGRESS_LINE_WIDTH = 60;
/** Room for the `  [123/456] ` counter, so the clear covers the whole line. */
const PROGRESS_COUNTER_WIDTH = 16;

/**
 * A file would keep every `\r` and all the padding on one line, so a redirected run gets nothing.
 * Read per call: a test may redirect the stream after module load.
 */
function progressIsWorthWriting(): boolean {
  return process.stderr.isTTY === true;
}

/** `total` is null while the caller does not know it yet; `[7]` is rendered then. */
export function writeProgressLine(completed: number, total: number | null, description: string): void {
  if (!progressIsWorthWriting()) return;
  const counter = total === null ? `[${completed}]` : `[${completed}/${total}]`;
  process.stderr.write(`\r  ${counter} ${description.slice(-PROGRESS_LINE_WIDTH).padEnd(PROGRESS_LINE_WIDTH)}`);
}

/** Wipe the line, so whatever the command prints next starts on a clean one. */
export function clearProgressLine(): void {
  if (!progressIsWorthWriting()) return;
  process.stderr.write(`\r${' '.repeat(PROGRESS_LINE_WIDTH + PROGRESS_COUNTER_WIDTH)}\r`);
}
