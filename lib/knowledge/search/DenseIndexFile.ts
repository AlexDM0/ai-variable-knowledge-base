/**
 * `index/dense.json`, `index/dense.vec` and `index/dense.scale`: reading, writing, and deciding whether
 * they still describe the BM25 index. Every failure to answer "is it current?" answers no. The manifest
 * is renamed into place after the two binary files, so a crash between writes reads as an absent store.
 */
import { rm } from 'fs/promises';

import { embeddingModelById, type EmbeddingModelId } from '../../content/Embedding';
import { writeFileAtomically }                       from '../../platform/AtomicFile';
import {
  CORPUS_CONFIG,
  DENSE_MANIFEST_FILE,
  DENSE_SCALES_FILE,
  DENSE_VECTORS_FILE
} from '../../platform/Paths';
import type { Bm25Index } from './Bm25';
import { VectorUtil }     from './util/VectorUtil';

/** The version this module writes and is willing to read. A different one is treated as absent. */
const SUPPORTED_DENSE_FORMAT_VERSION = 1;

const BYTES_PER_SCALE = 4;

/**
 * One row of `dense.vec`. `(doc, anchor, ordinal)` is the BM25 parent key and `part` numbers the rows
 * one parent is split into. `textSha256` is the chunk's digest (what the currency check compares);
 * `digest` is this row's own, which also covers the model, dimensions and title line.
 */
export interface DenseChunkRef {
  doc:        string;
  anchor:     string;
  ordinal:    number;
  part:       number;
  textSha256: string;
  digest:     string;
}

export interface DenseManifest {
  formatVersion:           typeof SUPPORTED_DENSE_FORMAT_VERSION;
  builtAt:                 string;
  model:                   EmbeddingModelId;
  dims:                    number;
  quantisation:            'int8';
  sourceLabelsFingerprint: string;
  vectorCount:             number;
  /** Row `i` of `dense.vec` is of the text with this digest. */
  digests:                 string[];
  chunkRefs:               DenseChunkRef[];
}

export interface DenseIndex {
  model:     EmbeddingModelId;
  dims:      number;
  chunkRefs: readonly DenseChunkRef[];
  /** `vectorCount × dims` int8 components, row-major. */
  vectors:   Int8Array;
  /** One float32 per row: multiply a row's dot product by it to get the cosine (see `VectorUtil`). */
  scales:    Float32Array;
  rowOfRef(index: number): Int8Array;
}

export interface DenseNeighbour {
  doc:     string;
  anchor:  string;
  ordinal: number;
}

/** Must match the key `searchMany` and rank fusion use. */
function parentKeyOf(chunk: { doc: string; anchor: string; ordinal: number }): string {
  return `${chunk.doc}#${chunk.anchor}#${chunk.ordinal}`;
}

function chunkIdentityOf(chunk: { doc: string; anchor: string; ordinal: number; textSha256: string }): string {
  return `${parentKeyOf(chunk)}\n${chunk.textSha256}`;
}

function isDenseChunkRef(candidate: unknown): candidate is DenseChunkRef {
  if (typeof candidate !== 'object' || candidate === null) return false;
  const reference = candidate as Record<string, unknown>;
  return (
    typeof reference['doc'] === 'string' &&
    typeof reference['anchor'] === 'string' &&
    typeof reference['ordinal'] === 'number' &&
    typeof reference['part'] === 'number' &&
    typeof reference['textSha256'] === 'string' &&
    typeof reference['digest'] === 'string'
  );
}

/**
 * The manifest parsed and shape-checked, without asking whether it is current. Only the build stage
 * reads it directly (to reuse still-wanted rows); readers go through `readDenseIndexIfCurrent`.
 */
export async function readDenseManifest(): Promise<DenseManifest | null> {
  if (!DENSE_MANIFEST_FILE) return null;
  const manifestFile = Bun.file(DENSE_MANIFEST_FILE);
  if (!(await manifestFile.exists())) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await manifestFile.text());
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const candidate = parsed as Record<string, unknown>;
  if (candidate['formatVersion'] !== SUPPORTED_DENSE_FORMAT_VERSION) return null;
  if (typeof candidate['model'] !== 'string') return null;
  if (typeof candidate['dims'] !== 'number' || !Number.isInteger(candidate['dims']) || candidate['dims'] <= 0) return null;
  if (candidate['quantisation'] !== 'int8') return null;
  if (typeof candidate['sourceLabelsFingerprint'] !== 'string') return null;
  if (typeof candidate['vectorCount'] !== 'number' || !Number.isInteger(candidate['vectorCount']) || candidate['vectorCount'] < 0) return null;
  const { digests, chunkRefs } = candidate;
  if (!Array.isArray(digests) || !digests.every((digest) => typeof digest === 'string')) return null;
  if (!Array.isArray(chunkRefs) || !chunkRefs.every(isDenseChunkRef)) return null;
  if (digests.length !== candidate['vectorCount'] || chunkRefs.length !== candidate['vectorCount']) return null;
  for (const [position, reference] of chunkRefs.entries()) if (reference.digest !== digests[position]) return null;
  return candidate as unknown as DenseManifest;
}

async function readVectorFiles(manifest: DenseManifest): Promise<{ vectors: Int8Array; scales: Float32Array } | null> {
  const vectorsFile = Bun.file(DENSE_VECTORS_FILE);
  const scalesFile = Bun.file(DENSE_SCALES_FILE);
  if (!(await vectorsFile.exists()) || !(await scalesFile.exists())) return null;
  // A truncated `dense.vec` is otherwise invisible: every row before the cut is still a valid vector.
  if (vectorsFile.size !== manifest.vectorCount * manifest.dims) return null;
  if (scalesFile.size !== manifest.vectorCount * BYTES_PER_SCALE) return null;
  const vectors = new Int8Array(await vectorsFile.arrayBuffer());
  const scales = new Float32Array(await scalesFile.arrayBuffer());
  return { vectors, scales };
}

function configuredEmbeddingModel(): { id: EmbeddingModelId; dims: number } | null {
  const configured = CORPUS_CONFIG.embedding_model;
  if (!configured || configured === 'none') return null;
  const model = embeddingModelById(configured);
  return model ? { id: model.id, dims: model.dims } : null;
}

/** Mere presence tells `missing` from `stale`; an unreadable or outdated manifest is still `stale`. */
async function denseManifestFileExists(): Promise<boolean> {
  return Boolean(DENSE_MANIFEST_FILE) && (await Bun.file(DENSE_MANIFEST_FILE).exists());
}

/** `stale` is the catch-all for every way of having a manifest and not being current. */
export type DenseStoreState =
  | { state: 'current'; dense: DenseIndex }
  | { state: 'missing' }
  | { state: 'stale' };

export async function denseStoreStateFor(index: Bm25Index): Promise<DenseStoreState> {
  const dense = await readCurrentDenseIndex(index);
  if (dense) return { state: 'current', dense };
  return (await denseManifestFileExists()) ? { state: 'stale' } : { state: 'missing' };
}

export async function readDenseIndexIfCurrent(index: Bm25Index): Promise<DenseIndex | null> {
  const state = await denseStoreStateFor(index);
  return state.state === 'current' ? state.dense : null;
}

async function readCurrentDenseIndex(index: Bm25Index): Promise<DenseIndex | null> {
  const configured = configuredEmbeddingModel();
  if (!configured) return null;
  const manifest = await readDenseManifest();
  if (!manifest) return null;
  if (manifest.model !== configured.id || manifest.dims !== configured.dims) return null;
  if (manifest.sourceLabelsFingerprint !== index.sourceLabelsFingerprint) return null;

  // Compared on (parent key, textSha256) so an edited chunk under an unchanged key is stale;
  // sets, because several parts of one parent collapse to one pair.
  const indexedIdentities = new Set(index.chunks.map(chunkIdentityOf));
  const storedIdentities = new Set(manifest.chunkRefs.map(chunkIdentityOf));
  if (indexedIdentities.size !== storedIdentities.size) return null;
  for (const identity of indexedIdentities) if (!storedIdentities.has(identity)) return null;

  const files = await readVectorFiles(manifest);
  if (!files) return null;
  const { dims } = manifest;
  return {
    model:     manifest.model,
    dims,
    chunkRefs: manifest.chunkRefs,
    vectors:   files.vectors,
    scales:    files.scales,
    rowOfRef:  (position: number) => files.vectors.subarray(position * dims, (position + 1) * dims),
  };
}

export interface DenseIndexContents {
  model:                   EmbeddingModelId;
  dims:                    number;
  sourceLabelsFingerprint: string;
  chunkRefs:               readonly DenseChunkRef[];
  vectors:                 Int8Array;
  scales:                  Float32Array;
}

/** The manifest is written last: a crash before it leaves no manifest or one whose size check fails. */
export async function writeDenseIndex(contents: DenseIndexContents): Promise<void> {
  if (!DENSE_MANIFEST_FILE) return;
  const vectorCount = contents.chunkRefs.length;
  if (contents.vectors.length !== vectorCount * contents.dims)
    throw new Error(`the dense store was handed ${contents.vectors.length} components for ${vectorCount} rows of ${contents.dims}.`);
  if (contents.scales.length !== vectorCount)
    throw new Error(`the dense store was handed ${contents.scales.length} scales for ${vectorCount} rows.`);
  await writeFileAtomically(DENSE_VECTORS_FILE, new Uint8Array(contents.vectors.buffer, contents.vectors.byteOffset, contents.vectors.byteLength));
  await writeFileAtomically(DENSE_SCALES_FILE, new Uint8Array(contents.scales.buffer, contents.scales.byteOffset, contents.scales.byteLength));
  const manifest: DenseManifest = {
    formatVersion:           SUPPORTED_DENSE_FORMAT_VERSION,
    builtAt:                 new Date().toISOString(),
    model:                   contents.model,
    dims:                    contents.dims,
    quantisation:            'int8',
    sourceLabelsFingerprint: contents.sourceLabelsFingerprint,
    vectorCount,
    digests:                 contents.chunkRefs.map((reference) => reference.digest),
    chunkRefs:               [...contents.chunkRefs],
  };
  await writeFileAtomically(DENSE_MANIFEST_FILE, `${JSON.stringify(manifest)}\n`);
}

/** The manifest goes first, so a reader between unlinks sees an absent store. */
export async function removeDenseIndex(): Promise<void> {
  if (!DENSE_MANIFEST_FILE) return;
  await rm(DENSE_MANIFEST_FILE, { force: true });
  await rm(DENSE_VECTORS_FILE, { force: true });
  await rm(DENSE_SCALES_FILE, { force: true });
}

/**
 * The `depth` parent keys whose best part scores highest against `queryVector`, by brute force.
 * Parts fuse on their parent, and `keep` filters rows before the cut so the list is never short.
 */
export function denseNeighbours(
  dense: DenseIndex,
  queryVector: Float32Array,
  depth: number,
  keep?: (reference: DenseChunkRef) => boolean,
): DenseNeighbour[] {
  if (depth <= 0 || queryVector.length !== dense.dims) return [];
  const bestScorePerParent = new Map<string, { neighbour: DenseNeighbour; score: number }>();
  for (const [position, reference] of dense.chunkRefs.entries()) {
    if (keep && !keep(reference)) continue;
    const score = VectorUtil.dotInt8(dense.rowOfRef(position), queryVector) * (dense.scales[position] ?? 0);
    const key = parentKeyOf(reference);
    const best = bestScorePerParent.get(key);
    if (best && best.score >= score) continue;
    bestScorePerParent.set(key, {
      neighbour: { doc: reference.doc, anchor: reference.anchor, ordinal: reference.ordinal },
      score,
    });
  }
  // Sorted by key so ties break as `searchMany` breaks them, independent of row order on disk.
  const parents = [...bestScorePerParent.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const scores = Float32Array.from(parents, ([, entry]) => entry.score);
  return VectorUtil.topK(scores, depth).map((position) => parents[position]![1].neighbour);
}

/** How much of the index the store covers, for `vkb status`'s notice. */
export function denseIndexCoverage(
  dense: DenseIndex | null,
  index: Bm25Index,
): { embeddedChunks: number; totalChunks: number; model: EmbeddingModelId | null } {
  const totalChunks = index.chunks.length;
  if (!dense) return { embeddedChunks: 0, totalChunks, model: null };
  // Counted in chunks, not rows, so parts cannot report more than complete coverage.
  const coveredParents = new Set(dense.chunkRefs.map(parentKeyOf));
  const embeddedChunks = index.chunks.filter((chunk) => coveredParents.has(parentKeyOf(chunk))).length;
  return { embeddedChunks, totalChunks, model: dense.model };
}
