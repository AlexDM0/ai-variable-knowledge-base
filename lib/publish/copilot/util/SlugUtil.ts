// Slugs name pack directories already on disk, so `SlugUtil.spec.ts` pins them against a frozen table.
export const MAXIMUM_SLUG_CHARS = 60;

/**
 * Folds diacritics as `tokenize()` does, but keeps every letter and digit in any script (NFKD leaves
 * Cyrillic, CJK, `Æ`, `Ø`, `Ł` undecomposed). Returns `''` for a name with no letters or digits.
 */
export function slugifyName(name: string): string {
  return untruncatedSlugOf(name).slice(0, MAXIMUM_SLUG_CHARS).replace(/-+$/g, '');
}

function untruncatedSlugOf(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}
