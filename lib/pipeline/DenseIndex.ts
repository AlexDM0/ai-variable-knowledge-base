/**
 * The dense embedding store refreshed. Every part is keyed on a digest of model, dimensions, title
 * line and text, so a rebuild embeds only the digests it lacks and copies the rest.
 *
 * It never throws: every failure is an outcome, because its callers run it after rewriting
 * `bm25.json`. Nothing is written until every vector is in hand, and the manifest is renamed into
 * place last, so a failure leaves the previous store readable.
 */
import { createHash } from 'crypto';

import {
  documentAffixesOf,
  embedderFor,
  embeddingModelById,
  MissingEmbeddingModelError,
  MissingEmbeddingToolError,
  type Embedder,
  type EmbeddingModel,
  type EmbeddingModelId
} from '../content/Embedding';
import { extractionAbsolutePathFor }        from '../content/extraction/ExtractionFiles';
import { groupParagraphs, MAX_CHUNK_CHARS } from '../content/extraction/Text';
import { bulletTextOf, proseUnitsOf }       from '../knowledge/card/CardRender';
import type { Bm25Index, EnumeratedChunk }  from '../knowledge/search/Bm25';
import type { DenseChunkRef }               from '../knowledge/search/DenseIndexFile';
import { VectorUtil }                       from '../knowledge/search/util/VectorUtil';
import { CORPUS_CONFIG }                    from '../platform/Paths';

/**
 * `needs-index-rebuild`: the store is stale and no chunks were handed over, so the caller rebuilds
 * the index with the `onChunks` sink and calls again. `failed` is a run that went wrong, kept apart
 * from `tool-missing`/`model-missing`, which name a machine never set up.
 */
export interface DenseIndexBuildResult {
  outcome:
    | 'disabled'
    | 'current'
    | 'rebuilt'
    | 'needs-index-rebuild'
    | 'tool-missing'
    | 'model-missing'
    | 'failed';
  /** Texts actually sent to a model — distinct digests, so identical text counts once. */
  embedded:  number;
  /** Rows copied from the previous store. */
  reused:    number;
  /** Rows the previous store held that nothing wants any more; not copying them is the delete. */
  dropped:   number;
  model:     EmbeddingModelId | null;
  /** Parts long enough that the model's context cut them — reported, because a cut vector still ranks. */
  truncated: number;
  /** The error's words when the outcome is `failed`, otherwise null. */
  reason:    string | null;
}

/** Only for reporting truncation; `lib/content/Embedding.ts` truncates by the same rule. */
const ESTIMATED_CHARACTERS_PER_TOKEN = 3;

interface DensePart {
  chunk:        EnumeratedChunk;
  part:         number;
  digest:       string;
  /** `<title line>\n<part text>` — what the model is actually handed. */
  embeddedText: string;
}

/**
 * The first non-empty, non-marker line of an extraction, embedded with every part to give it context.
 * The basename is not embedded, so a rename embeds nothing.
 */
function titleLineOf(extractionText: string): string {
  for (const line of extractionText.split('\n')) {
    const trimmed = line.replace(/\f/g, ' ').trim();
    if (!trimmed) continue;
    if (/^===\s.*\s===$/.test(trimmed)) continue;
    return trimmed;
  }
  return '';
}

function titleLineReader(): (documentPath: string) => Promise<string> {
  const titleLineByDocument = new Map<string, string>();
  return async (documentPath: string): Promise<string> => {
    const known = titleLineByDocument.get(documentPath);
    if (known !== undefined) return known;
    let titleLine = '';
    try {
      const extractionFile = Bun.file(extractionAbsolutePathFor(documentPath));
      // A card of a document with no extraction simply has no title line.
      if (await extractionFile.exists()) titleLine = titleLineOf(await extractionFile.text());
    } catch {
      titleLine = '';
    }
    titleLineByDocument.set(documentPath, titleLine);
    return titleLine;
  };
}

/**
 * A card chunk is split into its bullets and prose, since one vector of nine statements is close to
 * none of them. An uncapped chunk over `MAX_CHUNK_CHARS` (a slide or page) is split with the
 * chunker's own grouper. Everything else is one part.
 */
function partTextsOfChunk(chunk: EnumeratedChunk): string[] {
  if (chunk.anchor === 'card') return cardPartTexts(chunk.text);
  if (chunk.text.length > MAX_CHUNK_CHARS) return groupParagraphs(chunk.text);
  return [chunk.text];
}

/**
 * A card's text as its bullet points plus the prose between them, split by `proseUnitsOf` so a dense
 * part is the same unit as an attributable key point. Nothing is stripped here: the text is already
 * `searchableTextOf`'s output, and stripping citations again is not idempotent.
 */
function cardPartTexts(cardText: string): string[] {
  const parts: string[] = [];
  let prose: string[] = [];
  const flushProse = () => {
    // The blank line is what `groupParagraphs` reads as a paragraph boundary.
    const joined = prose.join('\n\n').trim();
    prose = [];
    if (joined) parts.push(...groupParagraphs(joined));
  };
  for (const unit of proseUnitsOf(cardText)) {
    const bulletText = bulletTextOf(unit);
    if (bulletText === null) {
      prose.push(unit);
      continue;
    }
    flushProse();
    if (bulletText) parts.push(bulletText);
  }
  flushProse();
  // Never return no parts, or the chunk would silently vanish from the store.
  return parts.length ? parts : [cardText];
}

/** Model and dimensions are in the digest so a model switch invalidates every row with no migration. */
function digestOfPart(model: EmbeddingModel, titleLine: string, partText: string): string {
  return createHash('sha256')
    .update(`${model.id}\0${model.dims}\0${titleLine}\0${partText}`)
    .digest('hex')
    .slice(0, 32);
}

function embeddedTextOf(titleLine: string, partText: string): string {
  return titleLine ? `${titleLine}\n${partText}` : partText;
}

/** In chunk order, which is the order the rows are written in. */
async function partsOfChunks(chunks: readonly EnumeratedChunk[], model: EmbeddingModel): Promise<DensePart[]> {
  const titleLineFor = titleLineReader();
  const parts: DensePart[] = [];
  for (const chunk of chunks) {
    const titleLine = await titleLineFor(chunk.doc);
    for (const [part, partText] of partTextsOfChunk(chunk).entries()) {
      parts.push({
        chunk,
        part,
        digest:       digestOfPart(model, titleLine, partText),
        embeddedText: embeddedTextOf(titleLine, partText),
      });
    }
  }
  return parts;
}

interface ReusableRows {
  rowByDigest:    Map<string, { components: Int8Array; scale: number }>;
  storedRowCount: number;
}

/**
 * The previous store's rows, read without asking whether it is current: reuse is decided by digest.
 * The files must still agree with each other, or another model's vector would pass under this digest.
 */
async function reusableRowsFrom(model: EmbeddingModel): Promise<ReusableRows> {
  const empty: ReusableRows = { rowByDigest: new Map(), storedRowCount: 0 };
  const { readDenseManifest } = await import('../knowledge/search/DenseIndexFile');
  const manifest = await readDenseManifest();
  if (!manifest) return empty;
  if (manifest.model !== model.id || manifest.dims !== model.dims) return { rowByDigest: new Map(), storedRowCount: manifest.vectorCount };
  const { DENSE_SCALES_FILE, DENSE_VECTORS_FILE } = await import('../platform/Paths');
  const vectorsFile = Bun.file(DENSE_VECTORS_FILE);
  const scalesFile = Bun.file(DENSE_SCALES_FILE);
  if (!(await vectorsFile.exists()) || !(await scalesFile.exists())) return { rowByDigest: new Map(), storedRowCount: manifest.vectorCount };
  if (vectorsFile.size !== manifest.vectorCount * manifest.dims || scalesFile.size !== manifest.vectorCount * 4)
    return { rowByDigest: new Map(), storedRowCount: manifest.vectorCount };
  const vectors = new Int8Array(await vectorsFile.arrayBuffer());
  const scales = new Float32Array(await scalesFile.arrayBuffer());
  const rowByDigest = new Map<string, { components: Int8Array; scale: number }>();
  for (const [position, digest] of manifest.digests.entries()) {
    if (rowByDigest.has(digest)) continue;
    rowByDigest.set(digest, {
      components: vectors.subarray(position * model.dims, (position + 1) * model.dims),
      scale:      scales[position] ?? 0,
    });
  }
  return { rowByDigest, storedRowCount: manifest.vectorCount };
}

export interface EnsureDenseIndexOptions {
  /** A test's counting fake, or a caller that already holds a server. Default: `embedderFor(model)`. */
  embedder?:       Embedder;
  announce?:       (line: string) => void;
  /** Called only once the stage has work; counts passages while embedding, null otherwise. */
  reportProgress?: (stage: string, completed: number | null, total: number | null) => void;
}

function nothingHappened(
  outcome: DenseIndexBuildResult['outcome'],
  model: EmbeddingModelId | null,
  reason: string | null = null,
): DenseIndexBuildResult {
  return {
    outcome, embedded: 0, reused: 0, dropped: 0, model, truncated: 0, reason,
  };
}

/**
 * `chunks` are those `buildIndex` just indexed, or null when no index was built this run. Announces
 * only when something happened. Never throws.
 */
export async function ensureDenseIndex(
  index: Bm25Index,
  chunks: EnumeratedChunk[] | null,
  options: EnsureDenseIndexOptions = {},
): Promise<DenseIndexBuildResult> {
  const announce = options.announce ?? ((line: string) => console.log(line));
  const model = configuredEmbeddingModel();
  if (!model) return nothingHappened('disabled', null);

  const { readDenseIndexIfCurrent } = await import('../knowledge/search/DenseIndexFile');
  const stored = await readDenseIndexIfCurrent(index);
  if (stored) {
    return {
      outcome: 'current', embedded: 0, reused: stored.chunkRefs.length, dropped: 0, model: model.id, truncated: 0, reason: null,
    };
  }
  if (chunks === null) return nothingHappened('needs-index-rebuild', model.id);

  // Everything past here embeds or writes, and every failure is classified in one catch. A throwing
  // progress callback is ignored rather than turned into a failed build.
  const reportProgress = (stage: string, completed: number | null, total: number | null): void => {
    try {
      options.reportProgress?.(stage, completed, total);
    } catch {
      // Deliberately ignored.
    }
  };
  reportProgress('Updating the dense index', null, null);
  try {
    return await recomposeDenseStore(index, chunks, model, announce, options.embedder, reportProgress);
  } catch (error) {
    if (error instanceof MissingEmbeddingToolError) {
      announce('Dense index: not rebuilt — llama-server is not installed on this machine.');
      return nothingHappened('tool-missing', model.id);
    }
    if (error instanceof MissingEmbeddingModelError) {
      announce(`Dense index: not rebuilt — the ${model.id} model is not downloaded (vkb embed install ${model.id}).`);
      return nothingHappened('model-missing', model.id);
    }
    // Says the search index is unaffected, since the caller has just rewritten it.
    const reason = error instanceof Error ? error.message : String(error);
    announce(`Dense index NOT rebuilt: ${reason} — the search index is unaffected; run \`vkb index\` to retry`);
    return nothingHappened('failed', model.id, reason);
  }
}

/** Null when the corpus has not opted in or names a model vkb does not have. */
function configuredEmbeddingModel(): EmbeddingModel | null {
  const configured = CORPUS_CONFIG.embedding_model;
  // A store for a switched-off model is kept, not deleted: re-enabling must not cost a full
  // re-embed, and no reader serves a store whose model disagrees with the configuration.
  if (!configured || configured === 'none') return null;
  return embeddingModelById(configured);
}

/** The half of the stage that may fail; called only inside `ensureDenseIndex`'s catch. */
async function recomposeDenseStore(
  index: Bm25Index,
  chunks: EnumeratedChunk[],
  model: EmbeddingModel,
  announce: (line: string) => void,
  injectedEmbedder: Embedder | undefined,
  reportProgress: EnsureDenseIndexOptions['reportProgress'],
): Promise<DenseIndexBuildResult> {
  const { writeDenseIndex } = await import('../knowledge/search/DenseIndexFile');
  const parts = await partsOfChunks(chunks, model);
  // Identical text embeds once, but still yields one row per chunk, since each is a citation.
  const wantedTextByDigest = new Map<string, string>();
  for (const part of parts) if (!wantedTextByDigest.has(part.digest)) wantedTextByDigest.set(part.digest, part.embeddedText);

  const { rowByDigest, storedRowCount } = await reusableRowsFrom(model);
  const missingDigests = [...wantedTextByDigest.keys()].filter((digest) => !rowByDigest.has(digest));
  const dropped = storedRowCount - [...rowByDigest.keys()].filter((digest) => wantedTextByDigest.has(digest)).length;
  const maximumCharacters = model.contextTokens * ESTIMATED_CHARACTERS_PER_TOKEN;
  const truncated = missingDigests.filter((digest) => (wantedTextByDigest.get(digest) ?? '').length > maximumCharacters).length;

  const embeddedRowByDigest = new Map<string, { components: Int8Array; scale: number }>();
  if (missingDigests.length) {
    const embed = injectedEmbedder ?? embedderFor(model);
    // One call with everything: a one-shot server pays a model load per call. Announced at 0 first
    // because loading the model takes a while.
    const embeddingStage = `Embedding ${missingDigests.length} new passage${missingDigests.length === 1 ? '' : 's'} for the dense index`;
    reportProgress?.(embeddingStage, 0, missingDigests.length);
    const vectors = await embed(
      missingDigests.map((digest) => wantedTextByDigest.get(digest)!),
      documentAffixesOf(model),
      (embeddedCount, totalCount) => reportProgress?.(embeddingStage, embeddedCount, totalCount),
    );
    if (vectors.length !== missingDigests.length)
      throw new Error(`the embedder answered ${vectors.length} vectors for ${missingDigests.length} texts.`);
    for (const [position, digest] of missingDigests.entries()) {
      const vector = vectors[position]!;
      if (vector.length !== model.dims)
        throw new Error(`the embedder answered a ${vector.length}-dimensional vector; the ${model.id} table says ${model.dims}.`);
        // An injected embedder owes nobody unit vectors, and a cosine is a dot product only between them.
      const { values, scale } = VectorUtil.quantiseInt8(VectorUtil.normalise(vector));
      embeddedRowByDigest.set(digest, { components: values, scale: 1 / scale });
    }
  }

  // Composed in `chunkRefs` order, so row `i` is part `i`.
  const chunkRefs: DenseChunkRef[] = [];
  const vectors = new Int8Array(parts.length * model.dims);
  const scales = new Float32Array(parts.length);
  let reused = 0;
  for (const [position, part] of parts.entries()) {
    const row = embeddedRowByDigest.get(part.digest) ?? rowByDigest.get(part.digest);
    if (!row) throw new Error(`the dense store has no row for digest ${part.digest} after embedding.`);
    if (!embeddedRowByDigest.has(part.digest)) reused++;
    vectors.set(row.components, position * model.dims);
    scales[position] = row.scale;
    chunkRefs.push({
      doc:        part.chunk.doc,
      anchor:     part.chunk.anchor,
      ordinal:    part.chunk.ordinal,
      part:       part.part,
      textSha256: part.chunk.textSha256,
      digest:     part.digest,
    });
  }

  reportProgress?.('Writing the dense index', null, null);
  await writeDenseIndex({
    model:                   model.id,
    dims:                    model.dims,
    sourceLabelsFingerprint: index.sourceLabelsFingerprint,
    chunkRefs,
    vectors,
    scales,
  });
  announce(
    `Dense index: ${missingDigests.length} embedded, ${reused} reused, ${dropped} dropped (${model.id})` +
      (truncated ? `, ${truncated} truncated to the model's context` : '') +
      '.',
  );
  return {
    outcome: 'rebuilt', embedded: missingDigests.length, reused, dropped, model: model.id, truncated, reason: null,
  };
}
