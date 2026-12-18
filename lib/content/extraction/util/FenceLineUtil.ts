/**
 * Every `[[vkb:` fence line, open or close. It must stay whole-line, so a document's own
 * `[[wiki links]]` never match it. Lives here so `PictureStore.ts` can use it without a cycle.
 */
const LINE_PATTERN = /^\[\[\/?vkb:[^\n]*\]\]$/;

function isFenceLine(line: string): boolean {
  return LINE_PATTERN.test(line);
}

export const FenceLineUtil = {
  LINE_PATTERN,
  isFenceLine,
};
