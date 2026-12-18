/**
 * The catalog every export to an external assistant flows through — the export boundary. It holds
 * manifest facts, extraction-derived facts and verbatim user input only: a card contributes facts
 * about itself (whether it exists and is current, its status) and never a word of its prose. The
 * glossary is never exported; only the abbreviations literally occurring in a document become tags.
 */
import { mkdirSync }                          from 'fs';
import { dirname, extname, join }             from 'path';
import { ROOT_CATEGORY }                      from '../../constants/Category';
import { extractionAbsolutePathFor }          from '../../content/extraction/ExtractionFiles';
import { loadManifest }                       from '../../corpus/Manifest';
import { allowedDocuments, loadSourceLabels } from '../../corpus/SourceLabels';
import {
  ADOPTED_SOURCE_VERSION,
  collectCards,
  confidentialMarkersIn,
  documentTypeOf,
  type CardSummary
} from '../../knowledge/card/Card';
import { loadAcronyms, normalizeAcronymKey, type AcronymEntry } from '../../knowledge/glossary/Acronyms';
import { CORPUS_CONFIG, OUTPUT }                                from '../../platform/Paths';
import { toPosixPath }                                          from '../../platform/Platform';

/** A fact about the card, never its content. */
type SummaryState = 'missing' | 'not-written-yet' | 'outdated' | 'written';

export interface CatalogDocument {
  /**
   * Corpus-relative, "/"-separated. Deliberately not prefixed with the corpus's location in its
   * library: source paths are private and must not reach an exported file.
   */
  path:                 string;
  fileName:             string;
  folder:               string;
  category:             string;
  documentType:         string;
  modified:             string;
  sizeBytes:            number;
  version:              number;
  confidential:         boolean;
  confidentialMarkers?: string[];
  tags:                 string[];
  summaryState:         SummaryState;
  /** Always the filename stem: a card's title is prose and never leaves. */
  title:                string;
  /** A fixed vocabulary, never prose. */
  status:               string | null;
}

export interface SourceCatalog {
  corpus:          string;
  generatedAt:     string;
  contentLanguage: string;
  description:     string;
  usage:           string[];
  documentCount:   number;
  categories:      string[];
  documents:       CatalogDocument[];
}

export interface SourceCatalogResult {
  catalog:           SourceCatalog;
  documentCount:     number;
  confidentialCount: number;
}

const KIND_BY_EXTENSION: Record<string, string> = {
  '.pptx': 'presentation',
  '.pptm': 'presentation',
  '.docx': 'document',
  '.docm': 'document',
  '.doc':  'document',
  '.pdf':  'pdf',
  '.xlsx': 'spreadsheet',
  '.xlsm': 'spreadsheet',
  '.csv':  'spreadsheet',
  '.msg':  'email',
  '.eml':  'email',
  '.png':  'image',
  '.jpg':  'image',
  '.jpeg': 'image',
  '.txt':  'text',
  '.md':   'text',
  '.loop': 'loop',
};


/**
 * The glossary abbreviations occurring in `documentText`, normalized as the glossary normalizes them
 * ("B.V." finds "BV").
 */
function glossaryTermsIn(documentText: string, abbreviationByVariant: Map<string, string>): string[] {
  if (!abbreviationByVariant.size) return [];
  const found = new Set<string>();
  for (const rawToken of documentText.split(/[^\p{L}\p{N}.&-]+/u)) {
    const token = rawToken.replace(/^[.&-]+|[.&-]+$/g, '');
    if (token.length < 2) continue;
    const matchedAbbreviation = abbreviationByVariant.get(normalizeAcronymKey(token));
    if (matchedAbbreviation) found.add(matchedAbbreviation);
  }
  return [...found].sort();
}

function variantLookupOf(glossaryEntries: AcronymEntry[]): Map<string, string> {
  const abbreviationByVariant = new Map<string, string>();
  for (const entry of glossaryEntries) {
    const canonicalSpelling = entry.variants[0];
    if (!canonicalSpelling) continue;
    for (const variant of entry.variants) {
      if (!abbreviationByVariant.has(variant)) abbreviationByVariant.set(variant, canonicalSpelling);
    }
  }
  return abbreviationByVariant;
}

function yearTagsOf(documentPath: string): string[] {
  return [...new Set(documentPath.match(/\b(?:19|20)\d{2}\b/g) ?? [])];
}

function summaryStateOf(card: CardSummary | undefined, manifestVersion: number): SummaryState {
  if (!card) return 'missing';
  if (card.isStub) return 'not-written-yet';
  // Adopted and malformed stamps both read below every real version, so they fail closed as outdated.
  if (card.sourceVersion !== null && (card.sourceVersion === ADOPTED_SOURCE_VERSION || card.sourceVersion < manifestVersion)) return 'outdated';
  return 'written';
}

function catalogUsageNotes(): string[] {
  return [
    'Every entry\'s `path` is relative to the root of the synced source folder; `folder` and `fileName` split the same path. ' +
      'The folder tree here is complete — use it instead of trying to browse the site structure.',
    'To open a document, search for its `fileName` and verify the hit against `folder` — file names are not unique across folders.',
    'Never guess a filename. If a document named here cannot be found, say so rather than answering from a similarly named one.',
    'Match a question against `tags`, `title` and `path` to select the relevant documents, then read those documents themselves before answering.',
    'This catalog carries no descriptions of document content on purpose — `title` is the filename and `summaryState` only ' +
      'says whether a description exists locally. Everything you report must come from the documents themselves.',
    '`confidential: true` marks a document whose filename carries a confidentiality marker — apply the corresponding care ' +
      'when quoting from it, and say when a claim comes from one.',
  ];
}

export function fileNameStemOf(fileName: string): string {
  const extension = extname(fileName);
  return fileName.slice(0, fileName.length - extension.length) || fileName;
}

export async function buildSourceCatalog(): Promise<SourceCatalogResult> {
  const manifest = await loadManifest();
  const sourceLabels = await loadSourceLabels();
  const cardByDocument = await collectCards();
  const glossaryEntries = await loadAcronyms();
  const abbreviationByVariant = variantLookupOf(glossaryEntries);

  const documents: CatalogDocument[] = [];
  const categories = new Set<string>();
  let confidentialCount = 0;

  // `allowedDocuments`: an ignored document must not be exported by name, even before the next sync drops it.
  for (const [relativeDocumentPath, record] of allowedDocuments(manifest, sourceLabels)) {
    const posixPath = toPosixPath(relativeDocumentPath);
    const pathSegments = posixPath.split('/');
    const fileName = pathSegments[pathSegments.length - 1]!;
    const folder = pathSegments.slice(0, -1).join('/');
    const category = pathSegments.length > 1 ? pathSegments[0]! : ROOT_CATEGORY;

    const markers = confidentialMarkersIn(relativeDocumentPath);
    if (category !== ROOT_CATEGORY) categories.add(category);
    if (markers.length) confidentialCount++;

    const card = cardByDocument.get(relativeDocumentPath.normalize('NFC'));
    const summaryState = summaryStateOf(card, record.version);

    // Matched over the document's own text and path, never its card or the joined text with its
    // picture descriptions: an exported tag must be a term the document itself contains.
    const extractionFile = Bun.file(extractionAbsolutePathFor(relativeDocumentPath));
    const extractionText = (await extractionFile.exists()) ? await extractionFile.text() : '';
    const glossaryTerms = glossaryTermsIn(`${extractionText}\n${posixPath}`, abbreviationByVariant);

    const extension = extname(fileName).toLowerCase();
    const tags = [
      ...pathSegments.slice(0, -1).map((segment) => segment.toLowerCase()),
      ...(KIND_BY_EXTENSION[extension] ? [KIND_BY_EXTENSION[extension]!] : []),
      ...(extension ? [extension.slice(1)] : []),
      ...yearTagsOf(posixPath),
      ...(card && card.status !== 'unknown' ? [card.status] : []),
      ...(markers.length ? ['confidential', ...markers.map((marker) => marker.toLowerCase())] : []),
      ...glossaryTerms,
    ];

    documents.push({
      path:         posixPath,
      fileName,
      folder,
      category,
      documentType: documentTypeOf(relativeDocumentPath),
      modified:     record.mtime,
      sizeBytes:    record.size,
      version:      record.version,
      confidential: markers.length > 0,
      ...(markers.length ? { confidentialMarkers: markers } : {}),
      tags:         [...new Set(tags)],
      summaryState,
      title:        fileNameStemOf(fileName),
      status:       card && card.status !== 'unknown' ? card.status : null,
    });
  }

  const catalog: SourceCatalog = {
    corpus:          CORPUS_CONFIG.corpus_name ?? '(unnamed corpus)',
    generatedAt:     new Date().toISOString(),
    contentLanguage: CORPUS_CONFIG.content_language ?? 'en',
    description:
      'Machine-generated catalog of every document in this synced source folder: the complete folder structure ' +
      'and per-document tags. Generated by `vkb copilot map`; regenerate after the source changes rather than editing this file.',
    usage:         catalogUsageNotes(),
    documentCount: documents.length,
    categories:    [...categories].sort((left, right) => left.localeCompare(right)),
    documents,
  };

  return {
    catalog,
    documentCount: documents.length,
    confidentialCount,
  };
}

export const SOURCE_CATALOG_BASENAME = 'sources.json';

export async function writeSourceCatalog(catalog: SourceCatalog, catalogFile: string = join(OUTPUT, SOURCE_CATALOG_BASENAME)): Promise<string> {
  mkdirSync(dirname(catalogFile), { recursive: true });
  await Bun.write(catalogFile, JSON.stringify(catalog, null, 2) + '\n');
  return catalogFile;
}
