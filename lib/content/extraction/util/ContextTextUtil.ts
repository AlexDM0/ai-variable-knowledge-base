/** UTF-16 window boundaries: every offset here is a code unit, as regex indices and `slice` are. */

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

/**
 * A window start nudged inwards so it never splits a surrogate pair: a lone surrogate serialises to
 * JSON no parser accepts. Inwards, so a clamped window never grows past its clamp.
 */
function windowStartOffSurrogateBoundary(text: string, offset: number): number {
  return isLowSurrogate(text.charCodeAt(offset)) ? offset + 1 : offset;
}

/** A window end nudged inwards, for the same reason. */
function windowEndOffSurrogateBoundary(text: string, offset: number): number {
  return offset > 0 && isHighSurrogate(text.charCodeAt(offset - 1)) ? offset - 1 : offset;
}

export const ContextTextUtil = {
  isHighSurrogate,
  isLowSurrogate,
  windowStartOffSurrogateBoundary,
  windowEndOffSurrogateBoundary,
} as const;
