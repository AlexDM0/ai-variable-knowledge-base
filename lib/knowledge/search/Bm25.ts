import { createHash }                                                           from 'crypto';
import { readdir, stat }                                                        from 'fs/promises';
import { join, relative }                                                       from 'path';
import { anchorUniverseKeyOf, anchorUniverseOfExtraction, type AnchorUniverse } from '../../content/extraction/Anchors';
import { readExtractionSidecar }                                                from '../../content/extraction/ExtractionMeta';
import { fullTextStructureOf }                                                  from '../../content/extraction/FullText';
import { chunkExtraction, CORPUS_STOPWORDS, type Chunk }                        from '../../content/extraction/Text';
import { LANGUAGE_CODES, stopwordsForLanguagesPresent, type LanguageCode }      from '../../content/language/Language';
import { tokenize }                                                             from '../../content/language/Tokenize';
import { documentPathOfWalkedFolder, loadManifest, walkedExtractionScopeOf }    from '../../corpus/Manifest';
import {
  effectiveReliabilityOf,
  isDocumentAllowed,
  loadSourceLabels,
  sourceLabelsFingerprint
} from '../../corpus/SourceLabels';
import { cardRestsOnlyOnIgnoredDocuments }                 from '../../corpus/label/LabelEnforcement';
import { writeFileAtomically }                             from '../../platform/AtomicFile';
import { EXTRACTION_TEXT_BASENAME, walkExtractionFolders } from '../../platform/ExtractionLayout';
import {
  BM25_FILE,
  CORPUS_CONFIG,
  INDEX_DIR,
  KB,
  SUMMARIES,
  categoryOf
} from '../../platform/Paths';
import { toPosixPath }                                                  from '../../platform/Platform';
import { confidentialMarkersIn }                                        from '../card/Card';
import { CARD_FILE_EXTENSION, walkCards }                               from '../card/CardFiles';
import { loadCard }                                                     from '../card/CardIo';
import { anchoredKeyPointsOf, searchableTextOf, type AnchoredKeyPoint } from '../card/CardRender';
import { isStubCard, normalizeLanguageTag, type CardStatusValue }       from '../card/CardSchema';
import { Bm25Util }                                                     from './util/Bm25Util';
import {
  QueryExpansionUtil,
  type ExpansionTable,
  type IsIndexedTerm,
  type QueryExpansion,
  type WeightedQueryToken
}                                         from './util/QueryExpansionUtil';
import { RankFusionUtil, type WeightOf } from './util/RankFusionUtil';
import { ReliabilityWeightUtil }         from './util/ReliabilityWeightUtil';

/**
 * The language a chunk is written in — recorded, and deliberately **not** a statistics population:
 * two populations cannot be sorted together, so IDF is counted over the whole corpus. The language
 * describes the hit and decides which stopword packs `buildIndex` drops.
 */
export type ChunkLanguage = string;

/** A language tag reduced to its base language, region dropped (`nl-NL` and `nl` group together). */
export function statisticsLanguageOf(languageTag: ChunkLanguage): ChunkLanguage {
  return (languageTag.split('-')[0] ?? '').toLowerCase() || 'und';
}

interface IndexedChunk {
  doc:                string;
  anchor:             string;
  /**
   * 0-based position among the chunks of its document sharing its anchor. An anchor is not unique
   * (one worksheet yields several `sheet <name>` chunks), so hit keys are `doc#anchor#ordinal`.
   */
  ordinal:            number;
  category:           string;
  /**
   * SHA-256 of exactly the text handed to `tokenize`, nothing else mixed in — a consumer adds its
   * own inputs in its own digest, so a chunk's identity moves only when its text does.
   */
  textSha256:         string;
  /** Absent on an index written before languages were recorded; read as the corpus language. */
  language?:          ChunkLanguage;
  weight:             number;
  /**
   * The rating of this chunk's document, in `[0, 1]`, stamped at build time. Deliberately **not**
   * folded into `weight`: scaling a score would make its effect depend on the query, so the rating
   * acts on the rank instead (`ReliabilityWeightUtil`). One rating per `doc`.
   */
  reliability:        number;
  tokenCount:         number;
  termFrequencies:    Record<string, number>;
  /** Stored for every chunk, cards included; `hitFromChunk` decides what a hit may show. */
  snippet:            string;
  /**
   * The `status.value` of the card kept for this chunk's document. Absent means no card, not
   * `unknown`. Labels a hit; never read by the ranking.
   */
  status?:            CardStatusValue;
  /**
   * Set when a card naming the document says confidential or, for an uncarded document, its filename
   * carries a `confidential_markers` entry. Only ever set, never false; moves no score.
   */
  confidential?:      true;
  /** Set when the document's extracted text is an agent's authored reading (an image), not a measurement. */
  reading?:           true;
  /**
   * Set on a picture-description chunk only: the picture's twelve-hex label (`pictureLabelOf`).
   * The identity, never the kind — an English kind word would get a high IDF in a Dutch corpus.
   */
  image?:             string;
  /**
   * On a card chunk only: the key points that cite an anchor, each with its anchors and its tokens.
   * **Anchors and tokens, never prose** — a card's words may not reach a search reader.
   */
  anchoredKeyPoints?: IndexedAnchoredKeyPoint[];
}

export interface IndexedAnchoredKeyPoint {
  /** In `lib/content/extraction/Anchors.ts`'s vocabulary. */
  anchors: string[];
  /** Distinct tokens, tokenized exactly as the chunk was. */
  tokens:  string[];
}

// Bump when the on-disk index shape changes; any other version is rebuilt rather than misread.
// v4: extractions + cards only (no syntheses/overviews).
// v5: spreadsheets anchored per worksheet.
// v6–v8: knowledge-graph entities indexed (removed in v16).
// v9: `sourceLabelsFingerprint`.
// v10: per-chunk `language`, per-language statistics.
// v11: recorded `stopwords` (union of the packs present).
// v12: one statistics population again.
// v13: case-sensitive stopwords; `stopwords` carries both spellings.
// v14: `readPhaseStartedAtMs`.
// v15: `reading` flag.
// v16 (graph removal): no `collection`, no `statisticsPerGroup`.
// v16 (ordinals): per-chunk `ordinal` — a second, different shape under the same number.
// v17: both v16 changes together.
// v18: card `images` entries as chunks carrying `image`.
// v19: per-chunk `textSha256` (with `image`).
// v20: per-chunk `reliability`.
// v21 (join): cut from `full.txt`; fence lines stripped; `image` is a picture label.
// v21 (card stamps): per-chunk `status`/`confidential`, top-level `confidentialMarkersFingerprint`.
// v22: both v21 shapes together.
// v23: card text stripped of resolving anchors; card chunks carry `anchoredKeyPoints`. No mtime
//      moves for this change, so only the version can order the rebuild.
const INDEX_FORMAT_VERSION = 23;

export interface Bm25Index {
  formatVersion:                  number;
  builtAt:                        string;
  /** Card mtimes are compared against this rather than the write, so an edit during the build is not missed. */
  readPhaseStartedAtMs:           number;
  chunkCount:                     number;
  /** Which documents are indexed depends on the labels, so a later run must know which were in force. */
  sourceLabelsFingerprint:        string;
  /** Digest of the `confidential_markers` this index was built under; a mismatch reads as stale. */
  confidentialMarkersFingerprint: string;
  /** The corpus `content_language` this index was built under — the fallback for a document that settles its language no other way. */
  contentLanguage:                ChunkLanguage;
  /**
   * The stopwords every chunk was tokenized with; a query must use the same list. Recorded because it
   * depends on which languages the corpus held at build time.
   */
  stopwords:                      string[];
  documentCount:                  number; // distinct documents, not chunks
  averageDocumentLength:          number;
  documentFrequencies:            Record<string, number>; // per token: distinct documents containing it
  chunks:                         IndexedChunk[];
}

export const DEFAULT_SEARCH_RESULT_LIMIT = 12;

/** One indexed chunk with its text, so a derived artifact cannot disagree with the index about what a chunk is. */
export interface EnumeratedChunk {
  /** Exactly what `textSha256` digests. */
  text:       string;
  doc:        string;
  anchor:     string;
  ordinal:    number;
  textSha256: string;
  category:   string;
  weight:     number;
  reading?:   true;
  image?:     string;
}

/**
 * The anchor universe of a document this build never opened. Unlike `null` ("unknown document",
 * read wide) it offers no numbered unit, so nothing in its card's prose is stripped as a citation.
 */
const DOCUMENT_WITH_NO_EXTRACTION: AnchorUniverse = { numberedUnit: null, highestNumber: 0, sheetNames: [] };

export interface BuildIndexOptions {
  /** Called once, after the index is written, with every chunk in `index.chunks` order. */
  onChunks?: (chunks: EnumeratedChunk[]) => void;
}

export async function buildIndex(options: BuildIndexOptions = {}): Promise<Bm25Index> {
  const readPhaseStartedAtMs = Date.now();
  // `anchoredKeyPoints` carries text here: the stopword list is known only after every document's
  // language has been read, and key points must be tokenized in the same pass as their chunk.
  const chunks: (Chunk & { image?: string; anchoredKeyPoints?: AnchoredKeyPoint[] })[] = [];
  const cardOfDoc = new Map<string, string>();
  /** Set in the same statement as `cardOfDoc`, so the two maps name the same card. */
  const statusOfDocument = new Map<string, CardStatusValue>();
  const documentsCardsMarkConfidential = new Set<string>();
  /** Sidecar detection, overridden by a single-source card; otherwise the corpus `content_language`. */
  const detectedLanguageOfDocument = new Map<string, ChunkLanguage>();
  /** Keyed by statistics language, so a region-subtag difference is not a disagreement. */
  const authoredLanguagesOfDocument = new Map<string, Map<ChunkLanguage, ChunkLanguage>>();
  const documentsWithAuthoredReadings = new Set<string>();
  /** Keyed through `anchorUniverseKeyOf` (the lint's spelling rule): the walk and a card spell paths differently. */
  const anchorUniversePerDocument = new Map<string, AnchorUniverse>();
  const corpusLanguage = normalizeLanguageTag(CORPUS_CONFIG.content_language ?? '') || 'und';

  // A second line behind sync: a hand-edited labels.json or a card citing a since-ignored source must
  // not re-admit a document before the next sync.
  const sourceLabels = await loadSourceLabels();

  // A deleted document can still stand in both trees (held for the review window); none is searchable.
  const extractionScope = walkedExtractionScopeOf(await loadManifest());
  const { deletedDocuments } = extractionScope;

  const reliabilityPerDocument = new Map<string, number>();
  const reliabilityOfDocument = (documentPath: string): number => {
    const alreadyResolved = reliabilityPerDocument.get(documentPath);
    if (alreadyResolved !== undefined) return alreadyResolved;
    const reliability = effectiveReliabilityOf(sourceLabels, documentPath);
    reliabilityPerDocument.set(documentPath, reliability);
    return reliability;
  };

  /** Read only after the card walk: a card is the authored answer, filename markers the fallback. */
  const confidentialityPerDocument = new Map<string, boolean>();
  const documentIsConfidential = (documentPath: string): boolean => {
    const alreadyResolved = confidentialityPerDocument.get(documentPath);
    if (alreadyResolved !== undefined) return alreadyResolved;
    const confidential = cardOfDoc.has(documentPath)
      ? documentsCardsMarkConfidential.has(documentPath)
      : confidentialMarkersIn(documentPath).length > 0;
    confidentialityPerDocument.set(documentPath, confidential);
    return confidential;
  };

  // 1. Extractions (anchors per slide/page)
  for (const { folder, relativeDocumentPath: walkedDocumentPath } of walkExtractionFolders()) {
    const file = join(folder, EXTRACTION_TEXT_BASENAME);
    if (!(await Bun.file(file).exists())) continue;
    // A folder whose on-disk name is a deleted record's while a live document opens it is indexed
    // under that live document.
    const documentPathToIndex = documentPathOfWalkedFolder(extractionScope, walkedDocumentPath);
    if (documentPathToIndex === null) continue;
    const relativeDocumentPath = documentPathToIndex.normalize('NFC');
    // Search reads files, not labels, so an extraction left from before the label must be skipped.
    if (!isDocumentAllowed(sourceLabels, relativeDocumentPath)) continue;
    const sidecar = await readExtractionSidecar(relativeDocumentPath);
    if (sidecar?.provenance === 'authored-reading') documentsWithAuthoredReadings.add(relativeDocumentPath);
    const detectedLanguage = sidecar?.language;
    // Only a confident detection: a wrong language pulls a whole stopword pack into the tokenizer.
    if (detectedLanguage?.confident && detectedLanguage.code) detectedLanguageOfDocument.set(relativeDocumentPath, normalizeLanguageTag(detectedLanguage.code));
    // Cut from the join's structure — what a reader reads — not re-parsed from `full.txt`; nothing is written.
    const joined = await fullTextStructureOf(relativeDocumentPath);
    if (joined === null) continue;
    for (const chunk of chunkExtraction(relativeDocumentPath, joined.documentText)) chunks.push(chunk);
    // A document with no markers records a universe naming no unit — distinct from never walked.
    anchorUniversePerDocument.set(anchorUniverseKeyOf(relativeDocumentPath), anchorUniverseOfExtraction(joined.documentText));
    // One chunk per fenced block under its unit's anchor, weight 1 (2.5 is for a whole-document
    // reading). Blocks the join marks unindexed never arrive here.
    for (const block of joined.blocks) {
      chunks.push({
        doc:    relativeDocumentPath,
        anchor: block.anchor,
        weight: 1,
        text:   block.text,
        ...(block.image === undefined ? {} : { image: block.image }),
      });
    }
  }

  // 2. Summary cards (high weight) + doc→card mapping
  for await (const file of walkCards(SUMMARIES)) {
    let card;
    try {
      card = await loadCard(file);
    } catch (error) {
      console.error(`Warning: ${(error as Error).message}`);
      continue;
    }
    // A card resting only on ignored documents copies out-of-scope content; a mixed bundle is kept whole.
    if (cardRestsOnlyOnIgnoredDocuments(card, sourceLabels)) continue;
    const cardRelativePath = toPosixPath(relative(KB, file));
    // Only allowed sources, NFC-normalized as the extraction walk is: `doc` is the identity every hit
    // answers with, so a bundled card must never be indexed under an ignored document.
    const allowedCardSources = card.sources.map((source) => source.normalize('NFC')).filter((source) => isDocumentAllowed(sourceLabels, source));
    // A card resting only on deleted documents is skipped whole; a bundle with a live source keeps it.
    const cardSources = allowedCardSources.filter((source) => !deletedDocuments.has(source));
    if (allowedCardSources.length > 0 && cardSources.length === 0) continue;
    for (const source of cardSources) {
      cardOfDoc.set(source, cardRelativePath);
      statusOfDocument.set(source, card.status.value);
      // "Any card says so": which card `cardOfDoc` keeps depends on walk order.
      if (card.confidential.value) documentsCardsMarkConfidential.add(source);
    }
    // A card's `language` outranks detection, but only for a single-source card: a bundle's one
    // language says nothing about which source is in which.
    const authoredLanguage = normalizeLanguageTag(card.language ?? '');
    if (authoredLanguage && cardSources.length === 1) {
      const onlySource = cardSources[0]!;
      const claims = authoredLanguagesOfDocument.get(onlySource) ?? new Map<ChunkLanguage, ChunkLanguage>();
      claims.set(statisticsLanguageOf(authoredLanguage), authoredLanguage);
      authoredLanguagesOfDocument.set(onlySource, claims);
    }
    // An unfilled scaffold stamps its document but contributes no chunk: its title alone, at weight
    // 2.5, would outrank the document's own text for its own name.
    if (isStubCard(card)) continue;
    const primarySource = cardSources[0] ?? cardRelativePath;
    // Anchors are judged against the hit document's own units, so another deck's `slide 30` never
    // lands on this document's hit.
    const documentUnits = anchorUniversePerDocument.get(anchorUniverseKeyOf(primarySource)) ?? DOCUMENT_WITH_NO_EXTRACTION;
    const anchoredKeyPoints = anchoredKeyPointsOf(card, documentUnits);
    chunks.push({
      doc:    primarySource,
      anchor: 'card',
      weight: 2.5,
      text:   searchableTextOf(card, documentUnits),
      ...(anchoredKeyPoints.length ? { anchoredKeyPoints } : {}),
    });
  }

  /**
   * A reader's claim, then detection, then the corpus setting. Two cards claiming different languages
   * for one document cancel out rather than letting walk order decide.
   */
  const languageOfDocument = (documentPath: string): ChunkLanguage => {
    const claims = authoredLanguagesOfDocument.get(documentPath);
    if (claims?.size === 1) return [...claims.values()][0]!;
    return detectedLanguageOfDocument.get(documentPath) ?? corpusLanguage;
  };

  // One document is enough for a language to contribute its stopword pack: `the` is an article
  // whatever the corpus size, and foreign function words are rarest (highest-scoring) at one document.
  const corpusLanguagesPresent = new Set<ChunkLanguage>();
  for (const chunk of chunks) corpusLanguagesPresent.add(statisticsLanguageOf(languageOfDocument(chunk.doc)));
  const stopwords = stopwordsForLanguagesPresent(corpusLanguage, corpusLanguagesPresent);
  const stopwordSet = new Set(stopwords);

  // Document frequency counts distinct documents, not chunks, so one large deck cannot deflate its own IDF.
  const documentsPerToken = new Map<string, Set<string>>();
  const documentsSeen = new Set<string>();
  let totalTokenCount = 0;
  const indexedChunks: IndexedChunk[] = [];
  const enumeratedChunks: EnumeratedChunk[] = [];
  const chunksWrittenPerAnchor = new Map<string, number>();
  for (const chunk of chunks) {
    const language = languageOfDocument(chunk.doc);
    const tokens = tokenize(chunk.text, stopwordSet);
    const termFrequencies: Record<string, number> = {};
    for (const token of tokens) termFrequencies[token] = (termFrequencies[token] ?? 0) + 1;
    for (const token of Object.keys(termFrequencies)) {
      let documentsContainingToken = documentsPerToken.get(token);
      if (!documentsContainingToken) {
        documentsContainingToken = new Set();
        documentsPerToken.set(token, documentsContainingToken);
      }
      documentsContainingToken.add(chunk.doc);
    }
    documentsSeen.add(chunk.doc);
    totalTokenCount += tokens.length;
    const anchorKey = `${chunk.doc}#${chunk.anchor}`;
    const ordinal = chunksWrittenPerAnchor.get(anchorKey) ?? 0;
    chunksWrittenPerAnchor.set(anchorKey, ordinal + 1);
    const textSha256 = createHash('sha256').update(chunk.text).digest('hex');
    const category = categoryOf(chunk.doc);
    // Flags are only ever set, never written as false, to keep the index small.
    const readingFlag = documentsWithAuthoredReadings.has(chunk.doc) ? { reading: true as const } : {};
    const imageFlag = chunk.image ? { image: chunk.image } : {};
    // Tokenized in the same pass and with the same stopwords as the chunk; a key point that tokenizes
    // to nothing can never be matched, so it is dropped.
    const anchoredKeyPointsOfChunk = (chunk.anchoredKeyPoints ?? [])
      .map((keyPoint) => ({ anchors: keyPoint.anchors, tokens: [...new Set(tokenize(keyPoint.searchableText, stopwordSet))] }))
      .filter((keyPoint) => keyPoint.tokens.length > 0);
    const anchoredKeyPointsFlag = anchoredKeyPointsOfChunk.length ? { anchoredKeyPoints: anchoredKeyPointsOfChunk } : {};
    const status = statusOfDocument.get(chunk.doc);
    const statusFlag = status ? { status } : {};
    const confidentialFlag = documentIsConfidential(chunk.doc) ? { confidential: true as const } : {};
    indexedChunks.push({
      doc:         chunk.doc,
      anchor:      chunk.anchor,
      ordinal,
      category,
      textSha256,
      language,
      weight:      chunk.weight,
      reliability: reliabilityOfDocument(chunk.doc),
      tokenCount:  tokens.length,
      termFrequencies,
      snippet:     chunk.text.slice(0, 350).replace(/\s+/g, ' ').trim(),
      ...statusFlag,
      ...confidentialFlag,
      ...readingFlag,
      ...imageFlag,
      ...anchoredKeyPointsFlag,
    });
    enumeratedChunks.push({
      text:   chunk.text,
      doc:    chunk.doc,
      anchor: chunk.anchor,
      ordinal,
      textSha256,
      category,
      weight: chunk.weight,
      ...readingFlag,
      ...imageFlag,
    });
  }

  const documentFrequencies: Record<string, number> = {};
  for (const [token, documentsContainingToken] of documentsPerToken) documentFrequencies[token] = documentsContainingToken.size;
  const index: Bm25Index = {
    formatVersion:                  INDEX_FORMAT_VERSION,
    builtAt:                        new Date().toISOString(),
    readPhaseStartedAtMs,
    chunkCount:                     indexedChunks.length,
    sourceLabelsFingerprint:        sourceLabelsFingerprint(sourceLabels),
    confidentialMarkersFingerprint: confidentialMarkersFingerprintOfConfig(),
    contentLanguage:                corpusLanguage,
    stopwords,
    documentCount:                  documentsSeen.size,
    // Averaged over chunks: it is what a chunk's `tokenCount` is normalized against.
    averageDocumentLength:          totalTokenCount / Math.max(1, indexedChunks.length),
    documentFrequencies,
    chunks:                         indexedChunks,
  };
  await Bun.write(join(INDEX_DIR, '.keep'), '');
  // Atomic: other commands read this file while `vkb sync` rewrites it.
  await writeFileAtomically(BM25_FILE, JSON.stringify(index));
  // After the write, so a consumer never records chunks of an index that did not reach disk.
  options.onChunks?.(enumeratedChunks);
  return index;
}

export async function loadIndex(): Promise<Bm25Index | null> {
  const indexFile = Bun.file(BM25_FILE);
  if (!(await indexFile.exists())) return null;
  const index = (await indexFile.json()) as Bm25Index;
  if (index.formatVersion !== INDEX_FORMAT_VERSION) return null;
  // Every field `buildIndex` always writes is checked: a missing one means something else wrote the
  // file, and a comparison against `undefined` reads as fresh or silently mis-scores.
  if (typeof index.sourceLabelsFingerprint !== 'string') return null;
  if (typeof index.confidentialMarkersFingerprint !== 'string') return null;
  if (typeof index.readPhaseStartedAtMs !== 'number') return null;
  if (typeof index.contentLanguage !== 'string') return null;
  if (!Array.isArray(index.stopwords)) return null;
  // Without numeric `reliability` every hit would rank as fully trusted. `buildIndex` stamps every
  // chunk or none, so the first chunk decides.
  const firstChunk = index.chunks?.[0];
  if (firstChunk && typeof firstChunk.reliability !== 'number') return null;
  if (index.contentLanguage !== (normalizeLanguageTag(CORPUS_CONFIG.content_language ?? '') || 'und')) return null;
  return index;
}

/**
 * Is any card newer than the index, or has `confidential_markers` changed? Cards are edited between
 * syncs with nothing announcing it; extractions only change through commands that rebuild the index.
 */
export async function searchIndexIsStale(index: Bm25Index): Promise<boolean> {
  if (index.confidentialMarkersFingerprint !== confidentialMarkersFingerprintOfConfig()) return true;
  return anyCardIsNewerThan(SUMMARIES, index.readPhaseStartedAtMs);
}

/**
 * A digest of `confidential_markers` as written, not normalized: a second copy of the matching rule
 * could disagree with `confidentialMarkersIn`, while hashing as written can only err towards a rebuild.
 */
function confidentialMarkersFingerprintOfConfig(): string {
  return createHash('sha256').update(JSON.stringify(CORPUS_CONFIG.confidential_markers ?? [])).digest('hex').slice(0, 16);
}

/**
 * Inclusive (`>=`): an edit during the build, or in the same tick on a coarse-mtime filesystem, must
 * count. A directory's own mtime is checked because it is the only trace a deleted card leaves.
 */
async function anyCardIsNewerThan(directory: string, referenceMtimeMs: number): Promise<boolean> {
  const directoryStatistics = await stat(directory).catch(() => null);
  if (!directoryStatistics) return false; // no summaries tree at all — the caller knows what the index holds
  if (directoryStatistics.mtimeMs >= referenceMtimeMs) return true;
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (await anyCardIsNewerThan(entryPath, referenceMtimeMs)) return true;
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(CARD_FILE_EXTENSION)) {
      const fileStatistics = await stat(entryPath).catch(() => null);
      if (fileStatistics && fileStatistics.mtimeMs >= referenceMtimeMs) return true;
    }
  }
  return false;
}

export interface Hit {
  doc:                    string;
  anchor:                 string;
  /** `doc` and `anchor` alone do not identify a chunk; see `IndexedChunk.ordinal`. */
  ordinal:                number;
  category:               string;
  score:                  number;
  /** Descriptive only: every hit is scored against the same statistics. */
  language:               ChunkLanguage;
  /** Always empty on a card chunk: card prose ranks a document but is never shown. */
  snippet:                string;
  /** The card's `status.value`, or null when the document has no card. */
  status:                 CardStatusValue | null;
  confidential:           boolean;
  /** Copied off the chunk; always present, 1 for an unrated document under `opt-out`. */
  reliability:            number;
  /** An authored reading of an image, not a measured extraction; every consumer showing it must say so. */
  reading?:               true;
  /** The twelve-hex label of the picture this text describes; absent on extracted text and card prose. */
  image?:                 string;
  /**
   * On a card hit: the anchors cited by the key points the query's scoring tokens occur in — document
   * unit names, never card prose. Always present; empty on other hits and on dense-only matches.
   */
  matchedKeyPointAnchors: string[];
}

export interface SearchResults {
  documents:          Hit[];
  /** Distinct documents that scored above zero, before the limit — so a truncation is visible. */
  documentMatchCount: number;
  /** Tokens `search` added on the reader's behalf; reported so every hit can be accounted for. */
  expansions:         WeightedQueryToken[];
}

/**
 * `expansion` absent or null switches off glossary expansion only; the suffix and compound fallbacks
 * read the index's own vocabulary and run unless `fallbacks` is false.
 */
export interface SearchOptions {
  top?:                  number;
  category?:             string;
  expansion?:            ExpansionTable | null;
  /**
   * Default true. False is for `vkb acronym`, which asks whether the corpus contains a word: a guess
   * that `reporting` meant `report` must not turn "unknown" into "already there".
   */
  fallbacks?:            boolean;
  /**
   * Default true. False is `vkb coverage`'s: a low-rated document is exactly what a coverage check must
   * not hide. Declared here rather than on the hybrid options because `hybridSearch` falls back to
   * `searchMany`, which must still honour it.
   */
  reliabilityWeighting?: boolean;
  /**
   * Drop every picture-description chunk. True only for `lib/publish/copilot/Brief.ts`, the export
   * boundary descriptions must never cross.
   */
  excludeImageChunks?:   boolean;
}

/** Whether any document contains the token — an expansion is only added if the corpus has the word. */
export function isIndexedTermIn(index: Bm25Index): IsIndexedTerm {
  return (token: string) => (index.documentFrequencies[token] ?? 0) > 0;
}

/** The query as BM25 scores it: its own tokens at full weight plus expansions at less. */
export function expandedQueryFor(index: Bm25Index, query: string, table: ExpansionTable | null, fallbacksEnabled = true): QueryExpansion {
  return QueryExpansionUtil.expandQueryTokens(queryTokensFor(index, query), table, isIndexedTermIn(index), fallbacksEnabled);
}

const CHUNKS_PER_DOCUMENT = 3;

/**
 * Score order capped at `CHUNKS_PER_DOCUMENT` chunks per document, then at `limit`. The one place the
 * cap lives, so a rich deck cannot fill a result. Relies on `sort` being stable, so a deliberately
 * ordered input (fusion's score-then-key) keeps its order among equal scores.
 */
export function capChunksPerDocument<HitType extends Hit>(hits: HitType[], limit: number): HitType[] {
  hits.sort((a, b) => b.score - a.score);
  const takenPerDocument = new Map<string, number>();
  const selected: HitType[] = [];
  for (const hit of hits) {
    if (selected.length >= limit) break;
    const alreadyTaken = takenPerDocument.get(hit.doc) ?? 0;
    if (alreadyTaken >= CHUNKS_PER_DOCUMENT) continue;
    takenPerDocument.set(hit.doc, alreadyTaken + 1);
    selected.push(hit);
  }
  return selected;
}

const distinctDocumentCount = (hits: readonly Hit[]): number => new Set(hits.map((hit) => hit.doc)).size;

/** The key a hit is fused, tie-broken and deduplicated on; exported so every ranking uses the same one. */
export const fusionKeyOf = (hit: { doc: string; anchor: string; ordinal: number }): string => `${hit.doc}#${hit.anchor}#${hit.ordinal}`;

/**
 * The one place a rating becomes a ranking weight, shared by `search`, `searchMany` and
 * `hybridSearch`. A property of the item, never the position.
 */
export function reliabilityWeightFor(options: SearchOptions): WeightOf<Hit> {
  if (options.reliabilityWeighting === false) return () => 1;
  return (hit: Hit) => ReliabilityWeightUtil.multiplierOf(hit.reliability);
}

/** Untuned: how many documents each query language keeps through a fused ranking's cut. */
export const DOCUMENTS_RESERVED_PER_LANGUAGE = 3;

export interface LanguageTaggedRankedList {
  hits:      readonly Hit[];
  /** Empty for a phrasing that says nothing about its language — every `--also` and the bare terms. */
  languages: readonly LanguageCode[];
}

/**
 * Each query language's own best documents (its lists fused with the same `weightOf`), interleaved.
 * Rank fusion rewards agreement, so a document only one language reaches would otherwise be cut. A
 * language is reserved only against a phrasing that does not carry it; a single-language query ranks
 * exactly as untagged ones do.
 */
export function reservedDocumentsPerLanguage(rankedLists: readonly LanguageTaggedRankedList[], weightOf: WeightOf<Hit>): string[] {
  const reservedPerLanguage: string[][] = [];
  for (const language of LANGUAGE_CODES) {
    const listsInLanguage = rankedLists.filter((list) => list.languages.includes(language));
    if (!listsInLanguage.length || listsInLanguage.length === rankedLists.length) continue;
    const ownRanking = RankFusionUtil.reciprocalRankFusion(listsInLanguage.map((list) => list.hits), fusionKeyOf, weightOf);
    const documentsOfLanguage: string[] = [];
    for (const fusedItem of ownRanking) {
      if (documentsOfLanguage.length >= DOCUMENTS_RESERVED_PER_LANGUAGE) break;
      if (!documentsOfLanguage.includes(fusedItem.item.doc)) documentsOfLanguage.push(fusedItem.item.doc);
    }
    reservedPerLanguage.push(documentsOfLanguage);
  }
  const reservedDocuments: string[] = [];
  for (let reservationPosition = 0; reservationPosition < DOCUMENTS_RESERVED_PER_LANGUAGE; reservationPosition++) {
    for (const documentsOfLanguage of reservedPerLanguage) {
      const reservedDocument = documentsOfLanguage[reservationPosition];
      if (reservedDocument !== undefined && !reservedDocuments.includes(reservedDocument)) reservedDocuments.push(reservedDocument);
    }
  }
  return reservedDocuments;
}

/**
 * `capChunksPerDocument`, then each reserved document kept without displacing the fused first hit or
 * an earlier reservation: a reserved document already in the cut is secured where it stands; a missing
 * one replaces the lowest-ranked unsecured entry. Reservation order is displacement order. Returned in
 * fused order.
 */
export function capChunksPerDocumentKeepingReserved<HitType extends Hit>(
  hits: HitType[],
  limit: number,
  reservedDocuments: readonly string[],
): HitType[] {
  // Sorts `hits` in place into the fused order every step below reads.
  const plainCut = capChunksPerDocument(hits, limit);
  if (!reservedDocuments.length) return plainCut;
  const bestChunkPerDocument = new Map<string, HitType>();
  for (const hit of hits) if (!bestChunkPerDocument.has(hit.doc)) bestChunkPerDocument.set(hit.doc, hit);
  // In fused order, except that an entering reserved chunk is appended; the final filter restores it.
  const selected = [...plainCut];
  const secured = new Set<HitType>(selected.slice(0, 1));
  for (const reservedDocument of reservedDocuments) {
    const bestChunk = bestChunkPerDocument.get(reservedDocument);
    if (!bestChunk) continue;
    if (selected.includes(bestChunk)) {
      secured.add(bestChunk);
      continue;
    }
    const displacedPosition = selected.findLastIndex((entry) => !secured.has(entry));
    if (displacedPosition < 0) break;
    selected.splice(displacedPosition, 1);
    selected.push(bestChunk);
    secured.add(bestChunk);
  }
  const selectedChunks = new Set(selected);
  return hits.filter((hit) => selectedChunks.has(hit));
}

/**
 * Cap per document, reorder by reliability, then limit — in that order: limiting before the reorder
 * would only shuffle the top `limit`, so a well-rated document just below the cut could never enter.
 * With every rating at 1 this is the identity.
 */
function rankOneQuery<HitType extends Hit>(hits: HitType[], limit: number, options: SearchOptions): HitType[] {
  // `hits.length` as the limit: cap without cutting.
  const cappedWithoutLimit = capChunksPerDocument(hits, hits.length);
  return RankFusionUtil.reorderSingleRankingByWeight(cappedWithoutLimit, fusionKeyOf, reliabilityWeightFor(options)).slice(0, limit);
}

/** Every scoring hit of one query, unlimited and unselected, plus what the query was expanded with. */
export interface ScoredQuery {
  hits:       Hit[];
  expansions: WeightedQueryToken[];
}

/**
 * One query scored against every chunk the category filter admits: expansion applied, no limit, no
 * cap — the pieces any fused ranking must be built from.
 */
export function scoreQuery(index: Bm25Index, query: string, options: SearchOptions): ScoredQuery {
  const expansion = expandedQueryFor(index, query, options.expansion ?? null, options.fallbacks ?? true);
  const categoryFilter = options.category?.toLowerCase();
  const defaultLanguage = index.contentLanguage || 'und';
  const hits: Hit[] = [];
  for (const chunk of index.chunks) {
    if (categoryFilter && chunk.category !== categoryFilter) continue;
    // Skipped before scoring so it cannot reach `documentMatchCount` either.
    if (options.excludeImageChunks && chunk.image) continue;
    let score = 0;
    const matchedQueryTokens: string[] = [];
    for (const queryToken of expansion.tokens) {
      const termFrequency = chunk.termFrequencies[queryToken.token];
      if (!termFrequency) continue;
      matchedQueryTokens.push(queryToken.token);
      const documentFrequency = index.documentFrequencies[queryToken.token] ?? 0;
      const inverseDocumentFrequency = Bm25Util.inverseDocumentFrequency(index.documentCount, documentFrequency);
      score += Bm25Util.bm25TermScore(inverseDocumentFrequency, termFrequency, chunk.tokenCount, index.averageDocumentLength) * queryToken.weight;
    }
    if (score <= 0) continue;
    hits.push(hitFromChunk(chunk, defaultLanguage, score * chunk.weight, matchedQueryTokens));
  }
  return { hits, expansions: expansion.expansions };
}

/**
 * The only place a hit is built from a chunk, whichever ranker found it. Everything is copied off
 * the chunk and nothing touches `score`. A card chunk's snippet is always empty; a caller that
 * matched by meaning passes no tokens and gets no key-point anchors.
 */
export function hitFromChunk(
  chunk: IndexedChunk,
  defaultLanguage: ChunkLanguage,
  score: number,
  matchedQueryTokens: readonly string[] = [],
): Hit {
  return {
    doc:                    chunk.doc,
    anchor:                 chunk.anchor,
    ordinal:                chunk.ordinal,
    category:               chunk.category,
    score,
    language:               chunk.language ?? defaultLanguage,
    snippet:                chunk.anchor === 'card' ? '' : chunk.snippet,
    status:                 chunk.status ?? null,
    confidential:           chunk.confidential === true,
    reliability:            chunk.reliability,
    ...(chunk.reading ? { reading: true as const } : {}),
    ...(chunk.image ? { image: chunk.image } : {}),
    // Last, so older `--json` consumers find every earlier field where it was.
    matchedKeyPointAnchors: anchorsOfMatchedKeyPoints(chunk, matchedQueryTokens),
  };
}

/** Anchors of the key points carrying a matched token, in card order (the document's order), deduplicated. */
function anchorsOfMatchedKeyPoints(chunk: IndexedChunk, matchedQueryTokens: readonly string[]): string[] {
  if (!chunk.anchoredKeyPoints || matchedQueryTokens.length === 0) return [];
  const matched = new Set(matchedQueryTokens);
  const anchors: string[] = [];
  for (const keyPoint of chunk.anchoredKeyPoints) {
    if (!keyPoint.tokens.some((token) => matched.has(token))) continue;
    for (const anchor of keyPoint.anchors) if (!anchors.includes(anchor)) anchors.push(anchor);
  }
  return anchors;
}

/**
 * One fused hit's anchors merged across every list it appeared in, in list order: different
 * phrasings can match different key points of one card.
 */
export function mergedKeyPointAnchorsOf(appearances: readonly Pick<Hit, 'matchedKeyPointAnchors'>[]): string[] {
  const anchors: string[] = [];
  for (const appearance of appearances) {
    for (const anchor of appearance.matchedKeyPointAnchors) if (!anchors.includes(anchor)) anchors.push(anchor);
  }
  return anchors;
}

function documentLimitFor(options: SearchOptions): number {
  return Bm25Util.wholeCountOr(options.top, DEFAULT_SEARCH_RESULT_LIMIT);
}

/**
 * A query tokenized with this index's own stopwords, so callers can ask whether it survives
 * tokenization at all. An index with no stopword list falls back to `CORPUS_STOPWORDS`.
 */
export function queryTokensFor(index: Bm25Index, query: string): string[] {
  return tokenize(query, index.stopwords ? new Set(index.stopwords) : CORPUS_STOPWORDS);
}

/**
 * BM25 over one statistics population, returned as one ranked list: plain score order, capped at
 * `CHUNKS_PER_DOCUMENT` per document, reordered by reliability (never rescored), then limited.
 * Expanded tokens weigh less than literals, so a document holding the literal always outranks one
 * holding only a guess.
 */
export function search(index: Bm25Index, query: string, options: SearchOptions = {}): SearchResults {
  const scored = scoreQuery(index, query, options);
  return {
    documents:          rankOneQuery(scored.hits, documentLimitFor(options), options),
    documentMatchCount: distinctDocumentCount(scored.hits),
    expansions:         scored.expansions,
  };
}

/**
 * A fused hit: always its 1-based `rank`, and a BM25 `score` only for a single query. A fused score
 * is not comparable with a BM25 one, so it is absent rather than zero or a reciprocal-rank sum.
 */
export type FusedHit = Omit<Hit, 'score'> & {
  score?:         number;
  rank:           number;
  matchedQueries: string[];
};

/** Separate from `SearchOptions`: one query has nobody to be outvoted by. */
export interface SearchManyOptions extends SearchOptions {
  /**
   * Position by position over the requested queries; null for a phrasing with no language. Moves a
   * ranking only through `reservedDocumentsPerLanguage`, never a score.
   */
  queryLanguages?: readonly (LanguageCode | null)[];
}

/**
 * Every distinct (trimmed) phrasing's languages, in `LANGUAGE_CODES` order. One text given under two
 * languages is one query carrying both. A `Map` because the keys are typed text (`__proto__`).
 */
export function languagesPerQueryOf(
  requestedQueries: readonly string[],
  queryLanguages: readonly (LanguageCode | null)[] | undefined,
): Map<string, LanguageCode[]> {
  const languagesGivenPerQuery = new Map<string, Set<LanguageCode>>();
  requestedQueries.forEach((requestedQuery, position) => {
    const query = requestedQuery.trim();
    const languagesGiven = languagesGivenPerQuery.get(query) ?? new Set<LanguageCode>();
    const language = queryLanguages?.[position] ?? null;
    if (language !== null) languagesGiven.add(language);
    languagesGivenPerQuery.set(query, languagesGiven);
  });
  return new Map([...languagesGivenPerQuery].map(([query, languagesGiven]) => [query, LANGUAGE_CODES.filter((code) => languagesGiven.has(code))]));
}

export interface FusedSearchResults {
  /** Deduplicated, in input order — what `matchedQueries` refers to. */
  queries:            string[];
  documents:          FusedHit[];
  /** Distinct documents matching **any** of the queries, before any limit. */
  documentMatchCount: number;
  expansionsPerQuery: Record<string, WeightedQueryToken[]>;
}

/**
 * Several queries fused by rank, never by score: two queries' BM25 scores are two scales. With one
 * query this is `search` plus `matchedQueries` — same hits, order and scores. Duplicate queries are
 * dropped first, since fusion counts lists and one phrasing twice is one opinion counted twice.
 */
export function searchMany(index: Bm25Index, requestedQueries: string[], options: SearchManyOptions = {}): FusedSearchResults {
  const queries = [...new Set(requestedQueries.map((query) => query.trim()))];
  const scoredPerQuery = queries.map((query) => scoreQuery(index, query, options));
  const limit = documentLimitFor(options);

  const fusedDocuments = (): FusedHit[] => {
    const onlyQuery = queries.length === 1 ? queries[0] : null;
    if (onlyQuery !== null && onlyQuery !== undefined) {
      // Through `rankOneQuery`, so one query stays exactly `search` plus `matchedQueries`.
      return rankOneQuery(scoredPerQuery[0]!.hits, limit, options)
        .map((hit, position) => ({ ...hit, rank: position + 1, matchedQueries: [onlyQuery] }));
    }
    // Per-query lists deeper than the final limit, so a document ranked low under one query but high
    // under another survives into the fusion.
    const rankedListLimit = Math.max(limit, 50) * queries.length;
    // Not reordered by reliability per list: the fusion applies a rating once per document.
    const rankedLists = scoredPerQuery.map((scored) => capChunksPerDocument(scored.hits, rankedListLimit));
    const weightOf = reliabilityWeightFor(options);
    const fused = RankFusionUtil.reciprocalRankFusion(rankedLists, fusionKeyOf, weightOf);
    // Per-list lookup, to merge `matchedKeyPointAnchors` across the lists a hit appeared in.
    const hitsByFusionKeyPerList = rankedLists.map((hits) => new Map(hits.map((hit) => [fusionKeyOf(hit), hit])));
    const languagesPerQuery = languagesPerQueryOf(requestedQueries, options.queryLanguages);
    const reservedDocuments = reservedDocumentsPerLanguage(
      rankedLists.map((hits, queryIndex) => ({ hits, languages: languagesPerQuery.get(queries[queryIndex]!) ?? [] })),
      weightOf,
    );
    const orderedByFusedScore = capChunksPerDocumentKeepingReserved(
      fused.map((fusedItem) => ({
        ...fusedItem.item,
        score:                  fusedItem.score,
        matchedQueries:         fusedItem.matchedListIndexes.map((listIndex) => queries[listIndex]!),
        matchedKeyPointAnchors: mergedKeyPointAnchorsOf(
          fusedItem.matchedListIndexes
            .map((listIndex) => hitsByFusionKeyPerList[listIndex]!.get(fusionKeyOf(fusedItem.item)))
            .filter((appearance) => appearance !== undefined),
        ),
      })),
      limit,
      reservedDocuments,
    );
    // The fused score only orders; a caller gets the position (see `FusedHit`).
    return orderedByFusedScore.map(({ score: fusedScoreUsedOnlyForOrdering, ...hit }, position) => ({ ...hit, rank: position + 1 }));
  };

  const unionOfDistinctDocuments = (): number => {
    const documents = new Set<string>();
    for (const scored of scoredPerQuery) for (const hit of scored.hits) documents.add(hit.doc);
    return documents.size;
  };

  const expansionsPerQuery: Record<string, WeightedQueryToken[]> = {};
  queries.forEach((query, queryIndex) => {
    expansionsPerQuery[query] = scoredPerQuery[queryIndex]!.expansions;
  });

  return {
    queries:            [...queries],
    documents:          fusedDocuments(),
    documentMatchCount: unionOfDistinctDocuments(),
    expansionsPerQuery,
  };
}
