/**
 * Redacts configured source paths out of text before `vkb open` serves it to the page: source paths
 * are private, and a mirror or filesystem error may quote one.
 */
import { realpathSync }                                              from 'fs';
import { resolve as resolveAbsolutePath, sep as PLATFORM_SEPARATOR } from 'path';
import { currentSources }                                            from '../../lib/corpus/ConfiguredSources';
import { IS_WINDOWS }                                                from '../../lib/platform/Platform';

export interface RedactableSource {
  path:  string;
  mount: string;
}

function replacementLabelFor(mount: string): string {
  return mount === '' ? '<source root>' : `<source "${mount}">`;
}

function withoutTrailingSeparator(spelling: string, separator: string): string {
  return spelling.length > separator.length && spelling.endsWith(separator) ? spelling.slice(0, -separator.length) : spelling;
}

/**
 * Configured, resolved and real (symlink-free: macOS `/var` is `/private/var`) spellings, each without
 * a trailing separator, plus the backslash form on Windows.
 */
function candidateSpellingsFor(sourcePath: string): string[] {
  const baseSpellings = new Set<string>([sourcePath, resolveAbsolutePath(sourcePath)]);
  try {
    baseSpellings.add(realpathSync(resolveAbsolutePath(sourcePath)));
  } catch {
    // Not reachable on this machine: the configured and resolved forms are all there is.
  }
  const spellings = new Set<string>();
  for (const baseSpelling of baseSpellings) {
    spellings.add(withoutTrailingSeparator(baseSpelling, PLATFORM_SEPARATOR));
    if (IS_WINDOWS && baseSpelling.includes('/')) {
      spellings.add(withoutTrailingSeparator(baseSpelling.replace(/\//g, '\\'), '\\'));
    }
  }
  return [...spellings].filter(Boolean);
}

function escapedForRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A character that continues a path segment's name, so what precedes it is a longer name. */
const SEGMENT_NAME_CONTINUATION = '[\\p{L}\\p{N}_-]';

/**
 * Redacts unless the next character continues the name — a refusal list rather than an allow list,
 * so a path followed by a quote or full stop is still caught. `/a/b/Corpus.bak` is over-redacted.
 */
function pathBoundaryPattern(spelling: string): RegExp {
  return new RegExp(`${escapedForRegex(spelling)}(?!${SEGMENT_NAME_CONTINUATION})`, 'gu');
}

/** Longest spelling first, so a nested source is named before its ancestor's prefix can match it. */
export function redactSourcePathsIn(text: string, sources: ReadonlyArray<RedactableSource>): string {
  const replacements: { spelling: string; label: string }[] = [];
  for (const source of sources) {
    const label = replacementLabelFor(source.mount);
    for (const spelling of candidateSpellingsFor(source.path)) replacements.push({ spelling, label });
  }
  replacements.sort((left, right) => right.spelling.length - left.spelling.length);
  let redacted = text;
  // A replacer function, because a replacement string would expand `$&` in a mount name back into the path.
  for (const { spelling, label } of replacements) redacted = redacted.replace(pathBoundaryPattern(spelling), () => label);
  return redacted;
}

const ABSOLUTE_PATH_PATTERN = /[A-Za-z]:[\\/][^\s"'`)]*|\/[^\s"'`)]*/g;

/**
 * `vkb open`'s `redactText`: re-reads `currentSources()` per call, since sources change mid-session.
 * Fails closed — if the sources cannot be read, every absolute path is replaced.
 */
export function createSourcePathRedactor(): (text: string) => string {
  return (text: string): string => {
    try {
      return redactSourcePathsIn(text, currentSources());
    } catch {
      return text.replace(ABSOLUTE_PATH_PATTERN, '<path>');
    }
  };
}
