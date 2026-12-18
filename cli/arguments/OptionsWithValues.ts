import { LANGUAGE_CODES } from '../../lib/content/language/Language';

/** Options that take the next argument as their value. `lib/tooling/Completion.ts` must agree with this set. */
export const OPTION_NAMES_WITH_VALUES = new Set<string>([
  'top',
  // `vkb search --en "<terms>" --nl "<terms>"`: one phrasing per language, repeatable.
  ...LANGUAGE_CODES,
  // `vkb card packet --part N`: the N-th slice of a packet too long for one tool result.
  'part',
  // `vkb batch prepare --group-size N`: how many documents one generated workflow script covers.
  'group-size',
  // `vkb batch prepare --only "<relpath>"`, repeatable.
  'only',
  // `vkb search --also "<terms>"`: one more query, repeatable, fused into the ranking by rank.
  'also',
  'category',
  // `vkb coverage`: candidates per section, pool depth per section, and the section ceiling.
  'per-section',
  'depth',
  'max-sections',
  'page',
  'search',
  'docs',
  'per-prompt',
  // `vkb context`: how much text around a hit, and the two ceilings on how many hits come back.
  'window',
  // `vkb context --path "<relpath>"`: sweep one document or one subtree instead of the corpus.
  'path',
  // `vkb context --anchor "slide 12" "<relpath>"`: one anchor's text instead of a corpus sweep.
  'anchor',
  'max-hits',
  'per-file',
  'name',
  // `vkb glossary add … --context "<term in use>" --section "<heading>"`.
  'context',
  'section',
  // `vkb source add --mount <name>`.
  'mount',
  // `vkb source add <file> --kind orgchart`: which kind of source the path is; `folder` by default.
  'kind',
  // `vkb open` binds an HTTP port; pinning one is useful behind a browser that remembers tabs.
  'port',
]);
