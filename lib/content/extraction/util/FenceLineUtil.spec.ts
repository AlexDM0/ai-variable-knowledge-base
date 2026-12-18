/** The near misses matter: each is a line a looser pattern than "a whole fence line" would swallow. */
import { describe, expect, test } from 'bun:test';

import { FenceLineUtil } from './FenceLineUtil';

describe('isFenceLine', () => {
  test('recognises an opening fence, a closing fence and nothing else on the line', () => {
    expect(FenceLineUtil.isFenceLine('[[vkb:picture ab12c3d4e5f6 · chart · from crop · verified]]')).toBe(true);
    expect(FenceLineUtil.isFenceLine('[[/vkb:picture]]')).toBe(true);
    expect(FenceLineUtil.isFenceLine('[[vkb:full-text text=abc meta=def pictures=ghi]]')).toBe(true);
  });

  test('leaves a document\'s own bracket text alone', () => {
    expect(FenceLineUtil.isFenceLine('[[Kwartaalrapportage]]')).toBe(false);
    expect(FenceLineUtil.isFenceLine('zie [[vkb:picture]] hierboven')).toBe(false);
    expect(FenceLineUtil.isFenceLine('[[vkb:picture ab12c3d4e5f6]] en verder')).toBe(false);
    expect(FenceLineUtil.isFenceLine('[[vkb:picture')).toBe(false);
  });
});
