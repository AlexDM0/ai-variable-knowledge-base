/**
 * Language packs: the locale-specific vocabulary, keyed by language code. `content_language` drives
 * tokenization and what vkb writes; what it reads (glossary labels) is recognized across all packs,
 * so a wrong or unset `content_language` never turns a corpus's own labels into missing data.
 */
export type LanguageCode = 'en' | 'nl';

export interface LanguagePack {
  /** English name, for prose that must name the language rather than key on it. */
  displayName: string;
  stopwords:   string[];
  /** Only the English pack's first label of each is read, to spell a rendered card's headings. */
  cardLabels: {
    source:       string[];
    date:         string[];
    status:       string[];
    confidential: string[];
    purpose:      string[];
    keyPoints:    string[];
    type:         string[];
    language:     string[];
  };
  /** The yes word written into a scaffolded card's confidential field; never unioned with English. */
  affirmativeValue:        string;
  negativeValue:           string;
  /** Glossary header-cell labels to skip when parsing the acronym table. */
  glossaryHeader:          string[];
  /** Lowercased substrings marking a glossary section of unresolved terms. */
  uncertainSectionMarkers: string[];
  /** The uncertain-section heading `vkb glossary add` writes when the file has none; single-language, like `affirmativeValue`. */
  glossarySections:        { uncertain: string };
  /**
   * Column headings `vkb glossary add` writes into a table it creates. Not `glossaryHeader[0]`:
   * that list is unioned English-first and would write English headings into a Dutch glossary.
   */
  glossaryColumns:         { abbreviation: string; meaning: string; context: string };
}

const ENGLISH_STOPWORDS =
  'the a an and or of to in on for with not at by is are was were be been this that these those it its ' +
  'we you they he she i my our their from as if then than so no yes do does did done can could will would ' +
  'should has have had about into out up down more less very';

const DUTCH_STOPWORDS =
  'de het een en of in op te van voor met niet aan bij dat dit zijn is was wordt worden er om als ' +
  'naar dan nog ook wat wie hoe waar we ik je u ze hij zij mijn jouw hun onze al alle deze die door ' +
  'over onder tussen tegen tot uit heeft hebben had kan kunnen moet moeten zal zullen zou wil willen ' +
  'geen wel maar want dus per meer minder veel weinig gaat gaan doen doet echt heel erg goed';

const ENGLISH_CARD_LABELS: LanguagePack['cardLabels'] = {
  source:       ['Source', 'Sources'],
  date:         ['Date'],
  status:       ['Status'],
  confidential: ['Confidential'],
  purpose:      ['Purpose'],
  keyPoints:    ['Key points'],
  type:         ['Type'],
  language:     ['Language'],
};
const DUTCH_CARD_LABELS: LanguagePack['cardLabels'] = {
  source:       ['Bron', 'Bronnen'],
  date:         ['Datum'],
  status:       ['Status'],
  confidential: ['Vertrouwelijk'],
  purpose:      ['Doel'],
  keyPoints:    ['Kernpunten', 'Belangrijkste punten'],
  type:         ['Type', 'Soort'],
  language:     ['Taal'],
};

const LANGUAGE_PACKS: Record<LanguageCode, LanguagePack> = {
  en: {
    displayName:             'English',
    stopwords:               ENGLISH_STOPWORDS.split(/\s+/),
    cardLabels:              ENGLISH_CARD_LABELS,
    affirmativeValue:        'yes',
    negativeValue:           'no',
    glossaryHeader:          ['Abbreviation'],
    uncertainSectionMarkers: ['uncertain', 'unverified', 'to verify', 'conflict'],
    glossarySections:        { uncertain: 'Uncertain — meaning not settled' },
    glossaryColumns:         { abbreviation: 'Abbreviation', meaning: 'Meaning', context: 'Context' },
  },
  nl: {
    displayName:             'Dutch',
    stopwords:               DUTCH_STOPWORDS.split(/\s+/),
    cardLabels:              DUTCH_CARD_LABELS,
    affirmativeValue:        'ja',
    negativeValue:           'nee',
    glossaryHeader:          ['Afkorting'],
    uncertainSectionMarkers: ['onzeker', 'te verifiëren', 'niet geverifieerd', 'conflict'],
    glossarySections:        { uncertain: 'Onzeker — betekenis niet vastgesteld' },
    glossaryColumns:         { abbreviation: 'Afkorting', meaning: 'Betekenis', context: 'Context' },
  },
};

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * Every pack, English first and the corpus's own next, for recognition. Deliberately all packs:
 * `content_language` stays the `en` placeholder until someone sets it, and reading an unconfigured
 * label costs nothing while failing to read one silently deletes facts.
 */
function packsForRecognition(languageCode: string | undefined): LanguagePack[] {
  const configuredPack = LANGUAGE_PACKS[languageCode as LanguageCode];
  const ordered = [LANGUAGE_PACKS.en, ...(configuredPack ? [configuredPack] : []), ...Object.values(LANGUAGE_PACKS)];
  return [...new Set(ordered)];
}

function labelsAcrossPacks(packs: readonly LanguagePack[], select: (pack: LanguagePack) => readonly string[]): string[] {
  return unique(packs.flatMap((pack) => [...select(pack)]));
}

/**
 * The stopwords a mixed-language corpus tokenizes with: its own pack plus the pack of every other
 * language present. Under a single pack, the other language's function words become high-IDF tokens
 * and inflate document lengths. Only shipped languages count; an unknown code contributes nothing
 * rather than falling back to English. The cost is over-stripping words that are content in one
 * language and function words in the other. Sorted, so an index records a stable list.
 */
export function stopwordsForLanguagesPresent(contentLanguage: string | undefined, otherLanguagesPresent: Iterable<string>): string[] {
  const stopwords = new Set(resolveLanguagePack(contentLanguage).stopwords);
  for (const languageCode of otherLanguagesPresent) {
    const pack = LANGUAGE_PACKS[languageCode as LanguageCode];
    if (pack) for (const stopword of pack.stopwords) stopwords.add(stopword);
  }
  return stopwordFormsOf(stopwords);
}

/**
 * The spellings the tokenizer matches as a function word, case-sensitively: `the` and `The`, never
 * `THE`. An all-capital spelling is an abbreviation the corpus is about (`IT`, `OM`, `PER`), and
 * matching case-insensitively removed those from the index.
 */
export function stopwordFormsOf(stopwords: Iterable<string>): string[] {
  const forms = new Set<string>();
  for (const stopword of stopwords) {
    const lowerCased = stopword.toLowerCase();
    forms.add(lowerCased);
    forms.add(lowerCased.charAt(0).toUpperCase() + lowerCased.slice(1));
  }
  return [...forms].sort();
}

/**
 * Not routed through `resolveLanguagePack`, which falls back to English: an unknown code is returned
 * as it stands rather than claiming the corpus is English.
 */
export function languageDisplayName(languageCode: string | undefined): string {
  const code = (languageCode ?? '').trim();
  return LANGUAGE_PACKS[code as LanguageCode]?.displayName ?? (code || 'the language of the corpus');
}

/**
 * The active pack for a corpus. Stopwords and every written word are the corpus's own; the glossary
 * labels vkb reads are unioned across all packs (`packsForRecognition`). Falls back to English for
 * an unknown code.
 */
export function resolveLanguagePack(languageCode: string | undefined): LanguagePack {
  const english = LANGUAGE_PACKS.en;
  const corpus = LANGUAGE_PACKS[languageCode as LanguageCode] ?? english;
  const packs = packsForRecognition(languageCode);
  return {
    // Not from `corpus`, which has already fallen back to English for an unknown code.
    displayName: languageDisplayName(languageCode),
    stopwords:   corpus.stopwords,
    cardLabels:  {
      source:       labelsAcrossPacks(packs, (pack) => pack.cardLabels.source),
      date:         labelsAcrossPacks(packs, (pack) => pack.cardLabels.date),
      status:       labelsAcrossPacks(packs, (pack) => pack.cardLabels.status),
      confidential: labelsAcrossPacks(packs, (pack) => pack.cardLabels.confidential),
      purpose:      labelsAcrossPacks(packs, (pack) => pack.cardLabels.purpose),
      keyPoints:    labelsAcrossPacks(packs, (pack) => pack.cardLabels.keyPoints),
      type:         labelsAcrossPacks(packs, (pack) => pack.cardLabels.type),
      language:     labelsAcrossPacks(packs, (pack) => pack.cardLabels.language),
    },
    // The corpus's own word, not a union: this is written into a card.
    affirmativeValue:        corpus.affirmativeValue,
    negativeValue:           corpus.negativeValue,
    glossaryHeader:          labelsAcrossPacks(packs, (pack) => pack.glossaryHeader),
    uncertainSectionMarkers: labelsAcrossPacks(packs, (pack) => pack.uncertainSectionMarkers),
    glossarySections:        corpus.glossarySections,
    glossaryColumns:         corpus.glossaryColumns,
  };
}

/**
 * The words vkb writes as a card's structure: always English, whatever `content_language` says,
 * because a card is JSON with English field names and the Markdown is only a rendering of it.
 */
export interface WrittenCardVocabulary {
  source:       string;
  type:         string;
  language:     string;
  date:         string;
  status:       string;
  confidential: string;
  purpose:      string;
  keyPoints:    string;
  quality:      string;
}

export function writtenCardVocabulary(): WrittenCardVocabulary {
  const pack = LANGUAGE_PACKS.en;
  const first = (labels: readonly string[], fallback: string): string => labels[0] ?? fallback;
  return {
    source:       first(pack.cardLabels.source, 'Source'),
    type:         first(pack.cardLabels.type, 'Type'),
    language:     first(pack.cardLabels.language, 'Language'),
    date:         first(pack.cardLabels.date, 'Date'),
    status:       first(pack.cardLabels.status, 'Status'),
    confidential: first(pack.cardLabels.confidential, 'Confidential'),
    purpose:      first(pack.cardLabels.purpose, 'Purpose'),
    keyPoints:    first(pack.cardLabels.keyPoints, 'Key points'),
    // Distinct from the reliability a person rates a document with: this is the agent's estimate.
    quality:      'Quality estimate',
  };
}

export const LANGUAGE_CODES = Object.keys(LANGUAGE_PACKS) as LanguageCode[];

export interface LanguageScore {
  code:          LanguageCode;
  stopwordRatio: number;
}

function wordsOfSample(sampleText: string): string[] {
  return (
    sampleText
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .match(/[a-z]+/g) ?? []
  );
}

/** Counted exactly as `scoreLanguagePacks` counts, so a caller can refuse to judge a small sample. */
export function countSampleWords(sampleText: string): number {
  return wordsOfSample(sampleText).length;
}

/**
 * Score every pack by the share of the sample that is its stopwords, highest first; an empty
 * sample scores everything 0.
 */
export function scoreLanguagePacks(sampleText: string): LanguageScore[] {
  const words = wordsOfSample(sampleText);
  const scores = LANGUAGE_CODES.map((code) => {
    const stopwords = new Set(LANGUAGE_PACKS[code].stopwords);
    const stopwordCount = words.reduce((count, word) => count + (stopwords.has(word) ? 1 : 0), 0);
    return { code, stopwordRatio: words.length ? stopwordCount / words.length : 0 };
  });
  scores.sort((a, b) => b.stopwordRatio - a.stopwordRatio);
  return scores;
}
