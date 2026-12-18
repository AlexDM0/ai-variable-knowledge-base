/**
 * How a label key is spelled and how two are ordered. Keep exactly one copy of each:
 * `lib/corpus/label/LabelKeyAgreement.spec.ts` guards against a second one drifting.
 */
import { toPosixPath } from '../../platform/Platform';

/** Not `localeCompare`: stored orderings must not depend on who ran the command. */
function compareByCodePoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * "/"-separated, unanchored, NFC. Interior separators are left as written — collapsing `a//b` would
 * be a guess that could resolve to a different document than the one labelled.
 */
function normalizeLabelKey(key: string): string {
  return toPosixPath(key)
    .replace(/^\/+|\/+$/g, '')
    .normalize('NFC');
}

export const LabelKeyUtil = { compareByCodePoint, normalizeLabelKey } as const;
