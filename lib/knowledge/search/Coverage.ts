/**
 * `vkb coverage`: a draft read as a set of queries. The draft is a query, never a source — every
 * candidate comes out of the index and nothing here reads a file. The ranking is deliberately
 * reliability-blind (each row carries the rating instead), and a row claims only `cited` or not.
 * Versions in several languages are paired section by section and searched as one draft.
 */
import type { LanguageCode } from '../../content/language/Language';
import {
  queryTokensFor,
  reliabilityWeightFor,
  reservedDocumentsPerLanguage,
  type Bm25Index,
  type Hit
} from './Bm25';
import {
  hybridSearch,
  type DensePort,
  type HybridFallback,
  type HybridSearchOptions,
  type Ranker
} from './Hybrid';
import { DraftSegmentUtil, type PairedSectionVersion } from './util/DraftSegmentUtil';
import type { ExpansionTable }                         from './util/QueryExpansionUtil';

const DEFAULT_CANDIDATES_PER_SECTION = 5;
/** Both how deep a candidate may come from and how near a document must get to count as near under `--not-near`. */
const DEFAULT_POOL_DEPTH = 20;
const TERMS_PER_SECTION_QUERY = 15;
const DEFAULT_MAXIMUM_SECTIONS = 120;
const DEFAULT_MAXIMUM_CHARACTERS = 200_000;

export interface CoverageOptions {
  perSection?:    number;
  depth?:         number;
  category?:      string;
  /** Needs `category`. */
  notNear?:       boolean;
  maxSections?:   number;
  maxCharacters?: number;
  hybrid:         boolean;
  dense?:         DensePort | null;
  fallback?:      HybridFallback;
  expansion?:     ExpansionTable | null;
}

export interface CoverageCandidate {
  doc:              string;
  anchor:           string;
  ordinal:          number;
  category:         string;
  /** Empty when the best chunk is a card: a draft must never be checked against card prose. */
  snippet:          string;
  status:           Hit['status'];
  confidential:     boolean;
  /** The snippet is an authored reading of an image rather than extracted text. */
  reading?:         true;
  /** The twelve-hex label of the picture whose description the snippet is. */
  image?:           string;
  /** Shown rather than ranked by: a coverage check must not hide a document a person rated low. */
  reliability:      number;
  /** Whether the **draft as a whole** names this document — not whether this section does. */
  cited:            boolean;
  /** 1-based position in the section's ranking; never a score. */
  rank:             number;
  matchedRankers:   Ranker[];
  matchedLanguages: LanguageCode[];
}

export interface CoverageDraftVersion {
  language: LanguageCode | null;
  text:     string;
}

export interface CoverageSectionVersion {
  language:   LanguageCode | null;
  heading:    string | null;
  excerpt:    string;
  characters: number;
  startLine:  number;
}

export interface CoverageSection {
  index:      number;
  /** `heading`, `excerpt` and `characters` are the first version's; `versions` carries each one's own. */
  heading:    string | null;
  excerpt:    string;
  characters: number;
  candidates: CoverageCandidate[];
  pairing:    'section' | 'heading';
  versions:   CoverageSectionVersion[];
}

export interface CoverageReport {
  schemaVersion:     1;
  ranking:           'lexical' | 'hybrid';
  fallback:          HybridFallback;
  sectionCount:      number;
  citedDocuments:    string[];
  /** The corpus, or one category of it. */
  documentsInScope:  number;
  sections:          CoverageSection[];
  /** Present only when `notNear` and `category` were both given. */
  documentsNotNear?: string[];
  versions:          { language: LanguageCode | null; sectionCount: number }[];
}

/**
 * A draft too large to read as queries, or versions whose heading skeletons cannot be paired — refused
 * rather than guessed, since a misaligned pairing would search one section off.
 */
export class CoverageRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CoverageRefusedError';
  }
}

const EXCERPT_CHARACTERS = 160;

function excerptOf(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > EXCERPT_CHARACTERS ? `${collapsed.slice(0, EXCERPT_CHARACTERS).trimEnd()}…` : collapsed;
}

/**
 * Answers from vectors already computed, so the whole draft is one embedding call. A text it does not
 * hold falls through to the real port rather than returning a wrong vector.
 */
function memoisingDensePort(port: DensePort, texts: readonly string[], vectors: readonly Float32Array[]): DensePort {
  const vectorPerText = new Map<string, Float32Array>();
  texts.forEach((text, position) => {
    const vector = vectors[position];
    if (vector && !vectorPerText.has(text)) vectorPerText.set(text, vector);
  });
  return {
    model:        port.model,
    neighbours:   (vector, depth, category) => port.neighbours(vector, depth, category),
    embedQueries: async (requestedTexts: string[]) => {
      const missing = requestedTexts.filter((text) => !vectorPerText.has(text));
      if (missing.length) {
        const freshVectors = await port.embedQueries(missing);
        missing.forEach((text, position) => {
          const vector = freshVectors[position];
          if (vector) vectorPerText.set(text, vector);
        });
      }
      return requestedTexts.map((text) => vectorPerText.get(text) ?? new Float32Array());
    },
  };
}

function versionNameOf(version: CoverageDraftVersion): string {
  return version.language ?? 'untagged';
}

export async function coverageOf(
  index: Bm25Index,
  versions: readonly CoverageDraftVersion[],
  options: CoverageOptions,
): Promise<CoverageReport> {
  const perSection = options.perSection ?? DEFAULT_CANDIDATES_PER_SECTION;
  const depth = options.depth ?? DEFAULT_POOL_DEPTH;
  const maximumSections = options.maxSections ?? DEFAULT_MAXIMUM_SECTIONS;
  const maximumCharacters = options.maxCharacters ?? DEFAULT_MAXIMUM_CHARACTERS;

  if (!versions.length) throw new CoverageRefusedError('Coverage needs a draft to read: give it at least one version.');
  // The reservation is per language, so two versions in one language would silently share one.
  const versionNames = versions.map(versionNameOf);
  const repeatedName = versionNames.find((name, position) => versionNames.indexOf(name) !== position);
  if (repeatedName !== undefined) {
    throw new CoverageRefusedError(`Two versions of this draft are both ${repeatedName}; give one version per language.`);
  }
  for (const version of versions) {
    if (version.text.length <= maximumCharacters) continue;
    const subject = versions.length === 1 ? 'This draft' : `The ${versionNameOf(version)} version of this draft`;
    throw new CoverageRefusedError(
      `${subject} is ${version.text.length} characters; coverage reads at most ${maximumCharacters}. ` +
        'Split it into the parts a reader would review separately and run coverage on each.',
    );
  }
  const pairing = DraftSegmentUtil.pairVersions(versions.map((version) => ({ name: versionNameOf(version), text: version.text })));
  if (pairing.outcome === 'mismatch') {
    throw new CoverageRefusedError(
      `The versions of this draft do not share a heading skeleton: ${pairing.reason}. ` +
        'Coverage pairs them heading by heading and never compares what a heading says, only where it sits — ' +
        'give every version the same headings at the same levels, and text before the first heading in all of them or in none.',
    );
  }
  const { sections } = pairing;
  if (sections.length > maximumSections) {
    throw new CoverageRefusedError(
      `This draft has ${sections.length} sections; coverage reads at most ${maximumSections}. ` +
        'Split it into the parts a reader would review separately and run coverage on each, or raise --max-sections.',
    );
  }
  const languageOf = (sectionVersion: PairedSectionVersion): LanguageCode | null => versions[sectionVersion.versionIndex]!.language;

  // Taken off the chunks, so "in scope" means exactly what the search's own category filter means.
  const categoryPerDocument = new Map<string, string>();
  for (const chunk of index.chunks) if (!categoryPerDocument.has(chunk.doc)) categoryPerDocument.set(chunk.doc, chunk.category);
  const corpusDocuments = [...categoryPerDocument.keys()].sort();
  const wantedCategory = options.category?.toLowerCase();
  const documentsInScope = wantedCategory === undefined
    ? corpusDocuments
    : corpusDocuments.filter((doc) => categoryPerDocument.get(doc) === wantedCategory);

  // Cited anywhere in the draft counts as cited. Per version then unioned — never over the versions
  // joined, where one file's end and the next's start could spell a basename neither contains.
  const citedDocuments = new Set<string>();
  for (const version of versions) {
    for (const documentPath of DraftSegmentUtil.citedDocuments(version.text, corpusDocuments)) citedDocuments.add(documentPath);
  }

  let densePort = options.hybrid ? options.dense ?? null : null;
  let fallback: HybridFallback = options.fallback ?? 'none';
  if (densePort && sections.length) {
    try {
      const sectionTexts = sections.flatMap((section) => section.versions.map((sectionVersion) => sectionVersion.text));
      densePort = memoisingDensePort(densePort, sectionTexts, await densePort.embedQueries(sectionTexts));
    } catch {
      // One fallback for the whole run: a report whose sections were ranked two ways is unreadable.
      densePort = null;
      fallback = 'embedding-failed';
    }
  }

  // Union over every language: a document any version came near is near.
  const documentsPooled = new Set<string>();
  const reportedSections: CoverageSection[] = [];
  let anySectionRankedHybrid = false;

  const searchOptions: Omit<HybridSearchOptions, 'denseQueryTextOverride' | 'queryLanguages'> = {
    top:                  depth,
    ...(options.category === undefined ? {} : { category: options.category }),
    expansion:            options.expansion ?? null,
    // Nobody typed these terms, so the suffix and compound guesses would only widen them.
    fallbacks:            false,
    // The one ranking in vkb that is unweighted by reliability: a low-rated document must not be
    // demoted out of an omission check.
    reliabilityWeighting: false,
    hybrid:               options.hybrid,
    dense:                densePort,
    fallback,
  };
  const unweighted = reliabilityWeightFor(searchOptions);

  for (const section of sections) {
    const phrasings = section.versions.map((sectionVersion) => {
      const terms = DraftSegmentUtil.topTermsByTfIdf(
        queryTokensFor(index, sectionVersion.text),
        index.documentFrequencies,
        index.documentCount,
        TERMS_PER_SECTION_QUERY,
      );
      // A section with no known term searches with its own text: BM25 scores nothing either way, and
      // the dense side can still answer it.
      return {
        lexicalQuery: terms.length ? terms.join(' ') : sectionVersion.text,
        denseText:    sectionVersion.text,
        language:     languageOf(sectionVersion),
      };
    });
    // One search per section, every version a language-tagged phrasing, so the reservation applies.
    const results = await hybridSearch(index, phrasings.map((phrasing) => phrasing.lexicalQuery), {
      ...searchOptions,
      denseQueryTextOverride: phrasings.map((phrasing) => phrasing.denseText),
      queryLanguages:         phrasings.map((phrasing) => phrasing.language),
    });
    if (results.ranking === 'hybrid') anySectionRankedHybrid = true;

    // The per-section cut is one the search above never saw, so each language's own ranking is asked
    // for and the reservation picked from them. Each is also that language's pool for `--not-near`.
    let reservedDocuments = new Set<string>();
    if (phrasings.length > 1) {
      const languageRankings = await Promise.all(phrasings.map((phrasing) => hybridSearch(index, [phrasing.lexicalQuery], {
        ...searchOptions,
        denseQueryTextOverride: [phrasing.denseText],
        queryLanguages:         [phrasing.language],
      })));
      for (const languageRanking of languageRankings) for (const hit of languageRanking.documents) documentsPooled.add(hit.doc);
      reservedDocuments = new Set(reservedDocumentsPerLanguage(
        languageRankings.map((languageRanking, phrasingIndex) => {
          const { language } = phrasings[phrasingIndex]!;
          return {
            hits:      languageRanking.documents.map((hit): Hit => ({ ...hit, score: hit.score ?? 0 })),
            languages: language === null ? [] : [language],
          };
        }),
        unweighted,
      ));
    }

    // Deduplicated by document, best rank kept. The pool keeps collecting past `perSection` for
    // `--not-near`, and a reserved document is a candidate in addition to the first `perSection`.
    const documentsTaken = new Set<string>();
    const candidates: CoverageCandidate[] = [];
    for (const hit of results.documents) {
      documentsPooled.add(hit.doc);
      if (documentsTaken.has(hit.doc)) continue;
      const withinThePerSectionCut = documentsTaken.size < perSection;
      documentsTaken.add(hit.doc);
      if (!withinThePerSectionCut && !reservedDocuments.has(hit.doc)) continue;
      candidates.push({
        doc:              hit.doc,
        anchor:           hit.anchor,
        ordinal:          hit.ordinal,
        category:         hit.category,
        snippet:          hit.snippet,
        status:           hit.status,
        confidential:     hit.confidential,
        ...(hit.reading ? { reading: true as const } : {}),
        ...(hit.image ? { image: hit.image } : {}),
        reliability:      hit.reliability,
        cited:            citedDocuments.has(hit.doc),
        rank:             hit.rank,
        matchedRankers:   hit.matchedRankers,
        matchedLanguages: hit.matchedLanguages,
      });
    }
    const firstVersion = section.versions[0]!;
    reportedSections.push({
      index:      section.index,
      heading:    firstVersion.heading,
      excerpt:    excerptOf(firstVersion.text),
      characters: firstVersion.characters,
      candidates,
      pairing:    section.pairing,
      versions:   section.versions.map((sectionVersion) => ({
        language:   languageOf(sectionVersion),
        heading:    sectionVersion.heading,
        excerpt:    excerptOf(sectionVersion.text),
        characters: sectionVersion.characters,
        startLine:  sectionVersion.startLine,
      })),
    });
  }

  // Only under a category: unscoped it names most of the corpus on any draft, which nobody reads.
  const documentsNotNear = options.notNear && options.category !== undefined
    ? documentsInScope.filter((doc) => !documentsPooled.has(doc))
    : undefined;

  return {
    schemaVersion:    1,
    ranking:          anySectionRankedHybrid ? 'hybrid' : 'lexical',
    fallback,
    sectionCount:     reportedSections.length,
    citedDocuments:   [...citedDocuments].sort(),
    documentsInScope: documentsInScope.length,
    sections:         reportedSections,
    ...(documentsNotNear === undefined ? {} : { documentsNotNear }),
    versions:         versions.map((version, versionIndex) => ({
      language:     version.language,
      sectionCount: pairing.sectionCountPerVersion[versionIndex] ?? 0,
    })),
  };
}
