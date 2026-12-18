/**
 * Recognition unions every language pack, so a card in any supported language is read whatever the
 * config says; generation and stopwords stay corpus-specific. The `en` placeholder `vkb init` writes
 * is the case asserted here. Known limit: nothing guards the `nl`-configured half.
 */
import { describe, expect, test } from 'bun:test';

import { resolveLanguagePack } from './Language';

describe('recognition unions every pack, so an unconfigured corpus still reads its own glossary', () => {
  test('an unset language recognizes English and Dutch glossary labels alike', () => {
    const pack = resolveLanguagePack(undefined);
    expect(pack.glossaryHeader).toEqual(expect.arrayContaining(['Abbreviation', 'Afkorting']));
    expect(pack.uncertainSectionMarkers).toEqual(expect.arrayContaining(['uncertain', 'onzeker']));
  });

  test('the `en` placeholder recognizes exactly what an unset language does', () => {
    // `vkb init` writes `en`, nobody changes it, and the corpus is Dutch.
    expect(resolveLanguagePack('en').glossaryHeader).toEqual(resolveLanguagePack(undefined).glossaryHeader);
    expect(resolveLanguagePack('en').uncertainSectionMarkers).toEqual(resolveLanguagePack(undefined).uncertainSectionMarkers);
  });
});

describe('generation and tokenization stay corpus-specific', () => {
  test('the written affirmative and negative are the corpus\'s own words, never a union', () => {
    expect([resolveLanguagePack('nl').affirmativeValue, resolveLanguagePack('nl').negativeValue]).toEqual(['ja', 'nee']);
    expect([resolveLanguagePack('en').affirmativeValue, resolveLanguagePack('en').negativeValue]).toEqual(['yes', 'no']);
  });

  test('stopwords are the corpus\'s own list, so two languages never end up in one index', () => {
    expect(resolveLanguagePack('nl').stopwords).toContain('het');
    expect(resolveLanguagePack('en').stopwords).not.toContain('het');
  });

  test('an unknown code reports itself as what it is rather than as English', () => {
    // Falling back for the display name would call an unsupported language English.
    expect(resolveLanguagePack('de').displayName).not.toBe(resolveLanguagePack('en').displayName);
  });
});
