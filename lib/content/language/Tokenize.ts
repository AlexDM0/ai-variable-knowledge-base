/**
 * The one tokenizer: lowercase, strip diacritics, split on non-alphanumerics, drop too-short,
 * too-long and stopword tokens. Takes its stopwords as an argument and imports only `Language.ts`,
 * so it runs without a corpus and never pulls in `lib/platform/Paths.ts`'s load-time walk.
 */
import { resolveLanguagePack, stopwordFormsOf } from './Language';

const MINIMUM_TOKEN_CHARS = 2;
const MAXIMUM_TOKEN_CHARS = 40;

/** Both cases of every stopword, as `tokenize` wants them — see `stopwordFormsOf`. */
export function stopwordSetForLanguage(languageCode: string | undefined): ReadonlySet<string> {
  return new Set(stopwordFormsOf(resolveLanguagePack(languageCode).stopwords));
}

/**
 * Stopwords are required: forgetting them silently builds a different index. Pass an empty set to
 * keep everything. They are compared before lower-casing, so `IT` or `OM` written in capitals
 * survives; `stopwords` must therefore hold both `the` and `The`.
 */
export function tokenize(text: string, stopwords: ReadonlySet<string>): string[] {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word.length >= MINIMUM_TOKEN_CHARS && word.length <= MAXIMUM_TOKEN_CHARS && !stopwords.has(word))
    .map((word) => word.toLowerCase());
}
