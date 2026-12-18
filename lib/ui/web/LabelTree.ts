/**
 * The Labels tab's model: the flattened tree and every question the tab asks of it against the staged
 * labels and ratings. Pure functions — no React, no DOM.
 *
 * Two independent axes (scope and reliability) resolve by one rule: exact entry, nearest entered
 * ancestor, mode default. Every path-keyed dictionary is a `Map`, never an object: a folder named
 * `__proto__` or `constructor` would otherwise hit the prototype. Keys are the server's spelling and
 * are never normalised — off Windows a backslash is part of a filename.
 */
import type {
  LabelTreeNode,
  WireImageReadingState,
  WireLabelMode,
  WireReliabilityMode,
  WireSourceLabel
} from '../Contracts';
import { RELIABILITY_STAR_COUNT, reliabilityLabel } from './ReliabilityStars';

export const LABEL_DATA: WireSourceLabel = 'data';
export const LABEL_IGNORED: WireSourceLabel = 'ignored';

export const RELIABILITY_MODE_OPT_OUT: WireReliabilityMode = 'opt-out';
export const RELIABILITY_MODE_OPT_IN: WireReliabilityMode = 'opt-in';

/** Five stars in half steps. The page rounds what it stages, never what it reads: a hand edit may be finer. */
export const RELIABILITY_HALF_STEP = 0.1;

/** The four keys of `.vkb/labels.json`, with the path-keyed halves as `Map`s. */
export interface StagedLabelState {
  mode:            WireLabelMode;
  labels:          ReadonlyMap<string, WireSourceLabel>;
  reliabilityMode: WireReliabilityMode;
  reliability:     ReadonlyMap<string, number>;
}

/** Disk facts only; everything a label or rating decides is resolved beside it. */
export interface LabelNode {
  name:                       string;
  relativePath:               string;
  isDirectory:                boolean;
  inManifest:                 boolean;
  hasCard:                    boolean;
  isImage:                    boolean;
  readingState:               WireImageReadingState;
  depth:                      number;
  /** Always smaller than the node's own index, or -1 at the top level. */
  parentIndex:                number;
  childIndexes:               number[];
  fileCountBeneath:           number;
  /** Kept only to compare with the page's resolution on load. */
  serverEffectiveLabel:       WireSourceLabel;
  serverEffectiveReliability: number;
}

/**
 * Flattened once into pre-order, so every later pass is a linear sweep: a parent's index is always
 * smaller than its children's, so a forward sweep reads the parent and a backward sweep accumulates.
 */
export interface FlattenedLabelTree {
  nodes:       readonly LabelNode[];
  rootIndexes: readonly number[];
}

export const EMPTY_LABEL_TREE: FlattenedLabelTree = { nodes: [], rootIndexes: [] };

export function flattenLabelTree(treeNodes: readonly LabelTreeNode[]): FlattenedLabelTree {
  const nodes: LabelNode[] = [];
  const rootIndexes: number[] = [];
  const appendLevel = (level: readonly LabelTreeNode[], depth: number, parentIndex: number): void => {
    for (const treeNode of level) {
      const nodeIndex = nodes.length;
      nodes.push({
        name:                       treeNode.name,
        relativePath:               treeNode.relativePath,
        isDirectory:                treeNode.isDirectory,
        inManifest:                 treeNode.inManifest,
        hasCard:                    treeNode.hasCard,
        isImage:                    treeNode.isImage,
        readingState:               treeNode.readingState ?? 'none',
        depth,
        parentIndex,
        childIndexes:               [],
        fileCountBeneath:           treeNode.isDirectory ? 0 : 1,
        serverEffectiveLabel:       treeNode.effectiveLabel,
        serverEffectiveReliability: treeNode.effectiveReliability,
      });
      if (parentIndex === -1) rootIndexes.push(nodeIndex);
      else nodes[parentIndex]?.childIndexes.push(nodeIndex);
      if (treeNode.children.length) appendLevel(treeNode.children, depth + 1, nodeIndex);
    }
  };
  appendLevel(treeNodes, 0, -1);
  // Backwards, so every child has been totalled before its parent.
  for (let nodeIndex = nodes.length - 1; nodeIndex >= 0; nodeIndex -= 1) {
    const node = nodes[nodeIndex];
    const parentNode = node && node.parentIndex >= 0 ? nodes[node.parentIndex] : undefined;
    if (node && parentNode) parentNode.fileCountBeneath += node.fileCountBeneath;
  }
  return { nodes, rootIndexes };
}

export function nodeAt(tree: FlattenedLabelTree, nodeIndex: number): LabelNode {
  const node = tree.nodes[nodeIndex];
  if (!node) throw new Error(`The label tree has no node at index ${nodeIndex}.`);
  return node;
}

// Resolution against the staged state

export interface NodeResolution {
  effectiveLabel:           WireSourceLabel;
  /** Null when the node's own entry or the mode default decided. */
  labelInheritedFrom:       string | null;
  /** Files beneath a folder whose effective label is DATA; 1 or 0 for a file. */
  allowedFileCountBeneath:  number;
  effectiveReliability:     number;
  /** Null when the node's own entry or the mode default decided. */
  reliabilityInheritedFrom: string | null;
}

export interface ResolvedLabelTree {
  tree:        FlattenedLabelTree;
  staged:      StagedLabelState;
  resolutions: readonly NodeResolution[];
}

/**
 * Re-implements `effectiveLabelOf` and `resolveReliability` from `lib/corpus/SourceLabels.ts`, because
 * staged state exists only in the page; `countResolutionDisagreements` compares the two on every load.
 */
export function resolveStagedTree(tree: FlattenedLabelTree, staged: StagedLabelState): ResolvedLabelTree {
  const resolutions: NodeResolution[] = [];
  const modeDefaultLabel = staged.mode === 'whitelist' ? LABEL_IGNORED : LABEL_DATA;
  for (const node of tree.nodes) {
    const explicitLabel = staged.labels.get(node.relativePath);
    const parentNode = node.parentIndex >= 0 ? tree.nodes[node.parentIndex] : undefined;
    const parentResolution = node.parentIndex >= 0 ? resolutions[node.parentIndex] : undefined;
    let effectiveLabel = modeDefaultLabel;
    let labelInheritedFrom: string | null = null;
    if (explicitLabel === LABEL_DATA || explicitLabel === LABEL_IGNORED) {
      effectiveLabel = explicitLabel;
    } else if (parentNode && parentResolution) {
      ({ effectiveLabel } = parentResolution);
      // The deciding ancestor, so a reader can tell "this file is ignored" from "a folder far above is".
      labelInheritedFrom = staged.labels.has(parentNode.relativePath) ? parentNode.relativePath : parentResolution.labelInheritedFrom;
    }
    resolutions.push({
      effectiveLabel,
      labelInheritedFrom,
      allowedFileCountBeneath:  !node.isDirectory && effectiveLabel === LABEL_DATA ? 1 : 0,
      effectiveReliability:     1,
      reliabilityInheritedFrom: null,
    });
  }
  for (let nodeIndex = tree.nodes.length - 1; nodeIndex >= 0; nodeIndex -= 1) {
    const node = tree.nodes[nodeIndex];
    const resolution = resolutions[nodeIndex];
    const parentResolution = node && node.parentIndex >= 0 ? resolutions[node.parentIndex] : undefined;
    if (resolution && parentResolution) parentResolution.allowedFileCountBeneath += resolution.allowedFileCountBeneath;
  }

  // Presence is `typeof === 'number'`, never truthiness: a rating of 0 is a decision. The mode default is
  // 1 under opt-out and 0 under opt-in.
  const modeDefaultReliability = staged.reliabilityMode === RELIABILITY_MODE_OPT_IN ? 0 : 1;
  tree.nodes.forEach((node, nodeIndex) => {
    const resolution = resolutions[nodeIndex];
    if (!resolution) return;
    const explicitReliability = staged.reliability.get(node.relativePath);
    const parentNode = node.parentIndex >= 0 ? tree.nodes[node.parentIndex] : undefined;
    const parentResolution = node.parentIndex >= 0 ? resolutions[node.parentIndex] : undefined;
    if (typeof explicitReliability === 'number') {
      resolution.effectiveReliability = explicitReliability;
      resolution.reliabilityInheritedFrom = null;
    } else if (parentNode && parentResolution) {
      resolution.effectiveReliability = parentResolution.effectiveReliability;
      resolution.reliabilityInheritedFrom = staged.reliability.has(parentNode.relativePath)
        ? parentNode.relativePath
        : parentResolution.reliabilityInheritedFrom;
    } else {
      resolution.effectiveReliability = modeDefaultReliability;
      resolution.reliabilityInheritedFrom = null;
    }
  });
  return { tree, staged, resolutions };
}

export function resolutionAt(resolved: ResolvedLabelTree, nodeIndex: number): NodeResolution {
  const resolution = resolved.resolutions[nodeIndex];
  if (!resolution) throw new Error(`The label tree has no resolution at index ${nodeIndex}.`);
  return resolution;
}

/** Meaningful only right after a load, when the staged state is exactly what the server answered. */
export function countResolutionDisagreements(resolved: ResolvedLabelTree): number {
  let disagreements = 0;
  resolved.tree.nodes.forEach((node, nodeIndex) => {
    const resolution = resolved.resolutions[nodeIndex];
    if (!resolution) return;
    if (resolution.effectiveLabel !== node.serverEffectiveLabel || resolution.effectiveReliability !== node.serverEffectiveReliability) disagreements += 1;
  });
  return disagreements;
}

// The questions a row, a tile and a filter ask

export function nodeIsUnlabeled(resolved: ResolvedLabelTree, nodeIndex: number): boolean {
  return !resolved.staged.labels.has(nodeAt(resolved.tree, nodeIndex).relativePath) && resolutionAt(resolved, nodeIndex).labelInheritedFrom === null;
}

/** Unrated means "the mode decides": a document inside a rated folder is rated. */
export function nodeIsUnrated(resolved: ResolvedLabelTree, nodeIndex: number): boolean {
  return !resolved.staged.reliability.has(nodeAt(resolved.tree, nodeIndex).relativePath) && resolutionAt(resolved, nodeIndex).reliabilityInheritedFrom === null;
}

/** An ignored document's rating is inert, so it shows no rating control; its stored rating is kept. */
export function nodeAcceptsARating(resolved: ResolvedLabelTree, nodeIndex: number): boolean {
  return resolutionAt(resolved, nodeIndex).effectiveLabel === LABEL_DATA;
}

/** What the unrated tile counts: DATA documents, not folders, with no rating in force. */
export function documentIsUnratedAndRatable(resolved: ResolvedLabelTree, nodeIndex: number): boolean {
  return !nodeAt(resolved.tree, nodeIndex).isDirectory && nodeAcceptsARating(resolved, nodeIndex) && nodeIsUnrated(resolved, nodeIndex);
}

export interface RatingCounts {
  rated:   number;
  unrated: number;
}

/** Over the DATA documents on disk; ignored documents' ratings are inert. */
export function countDocumentsByRatingState(resolved: ResolvedLabelTree): RatingCounts {
  const counts: RatingCounts = { rated: 0, unrated: 0 };
  resolved.tree.nodes.forEach((node, nodeIndex) => {
    if (node.isDirectory || !nodeAcceptsARating(resolved, nodeIndex)) return;
    if (nodeIsUnrated(resolved, nodeIndex)) counts.unrated += 1;
    else counts.rated += 1;
  });
  return counts;
}

export interface LabelCounts {
  allowed:   number;
  ignored:   number;
  unlabeled: number;
}

export function countDocumentsByLabel(resolved: ResolvedLabelTree): LabelCounts {
  const counts: LabelCounts = { allowed: 0, ignored: 0, unlabeled: 0 };
  resolved.tree.nodes.forEach((node, nodeIndex) => {
    if (node.isDirectory) return;
    if (resolutionAt(resolved, nodeIndex).effectiveLabel === LABEL_DATA) counts.allowed += 1;
    else counts.ignored += 1;
    if (nodeIsUnlabeled(resolved, nodeIndex)) counts.unlabeled += 1;
  });
  return counts;
}

export function describeRatingBreakdown(counts: RatingCounts, reliabilityMode: WireReliabilityMode): string {
  const documentCount = counts.rated + counts.unrated;
  return `${documentCount} ${documentCount === 1 ? 'document' : 'documents'} in the corpus: ${counts.rated} rated · ${counts.unrated} left to the ${reliabilityMode} default`;
}

// Images: the one document this screen decides twice about

/**
 * A picture's reading is authored, not measured, so only a label on the image's own path permits one;
 * an inherited DATA leaves it `undecided`, a state only this screen can settle.
 */
export type ImageStatus = 'undecided' | 'unread' | 'stale' | 'read' | 'ignored';

export const IMAGE_BADGE_CAPTIONS: Readonly<Record<Exclude<ImageStatus, 'ignored'>, string>> = {
  undecided: 'needs a read decision',
  unread:    'not read yet',
  stale:     'reading is stale',
  read:      'read',
};

export const IMAGE_STATUS_EXPLANATIONS: Readonly<Record<ImageStatus, string>> = {
  undecided: 'An image may only be read when DATA is set on its own path. This one resolves to DATA some other way, so nothing may read it yet — ' +
    'press d here to allow it, or i to leave it out.',
  unread:  'Allowed to be read; no reading has been written yet. vkb new lists it for an agent.',
  stale:   'A reading exists, but it was written against different bytes. It needs redoing.',
  read:    'A reading is on file and still matches the image on disk.',
  ignored: 'Ignored, so nothing in the pipeline may read, summarize or quote it.',
};

/**
 * Against the staged labels, so the tile updates at once. The test is "DATA on its own path": the mode
 * default is no more a decision about this picture than an inherited label is.
 */
export function imageStatusOf(resolved: ResolvedLabelTree, nodeIndex: number): ImageStatus | null {
  const node = nodeAt(resolved.tree, nodeIndex);
  if (!node.isImage) return null;
  if (resolutionAt(resolved, nodeIndex).effectiveLabel === LABEL_IGNORED) return 'ignored';
  if (resolved.staged.labels.get(node.relativePath) !== LABEL_DATA) return 'undecided';
  if (node.readingState === 'stale') return 'stale';
  if (node.readingState === 'current') return 'read';
  return 'unread';
}

export interface ImageStatusCounts {
  total:     number;
  undecided: number;
  unread:    number;
  stale:     number;
  read:      number;
  ignored:   number;
}

export function countImagesByStatus(resolved: ResolvedLabelTree): ImageStatusCounts {
  const counts: ImageStatusCounts = {
    total: 0, undecided: 0, unread: 0, stale: 0, read: 0, ignored: 0,
  };
  resolved.tree.nodes.forEach((_node, nodeIndex) => {
    const imageStatus = imageStatusOf(resolved, nodeIndex);
    if (!imageStatus) return;
    counts.total += 1;
    counts[imageStatus] += 1;
  });
  return counts;
}

export function describeImageBreakdown(counts: ImageStatusCounts): string {
  const parts: string[] = [];
  if (counts.undecided) parts.push(`${counts.undecided} awaiting a decision`);
  if (counts.unread) parts.push(`${counts.unread} allowed, not read yet`);
  if (counts.stale) parts.push(`${counts.stale} with a stale reading`);
  if (counts.read) parts.push(`${counts.read} read`);
  if (counts.ignored) parts.push(`${counts.ignored} ignored`);
  return `${counts.total} ${counts.total === 1 ? 'image' : 'images'}: ${parts.join(' · ')}`;
}

// Filtering and the visible rows

export interface TreeFilter {
  /** Matched against the whole relative path, case-insensitively; empty matches everything. */
  text:                       string;
  /** Only the images awaiting a read decision. */
  imagesAwaitingDecisionOnly: boolean;
  /** Only the documents the opt-in default is deciding. */
  unratedOnly:                boolean;
}

/**
 * Matches plus every ancestor; null when no filter is active. The filters are ANDed, and the worklist
 * ones match files only — a folder arrives only as an ancestor.
 */
export function filterVisibleNodeIndexes(resolved: ResolvedLabelTree, filter: TreeFilter): ReadonlySet<number> | null {
  const needle = filter.text.toLowerCase();
  if (!needle && !filter.imagesAwaitingDecisionOnly && !filter.unratedOnly) return null;
  const visible = new Set<number>();
  resolved.tree.nodes.forEach((node, nodeIndex) => {
    // The whole path, so a matched folder pulls in its whole subtree.
    if (needle && !node.relativePath.toLowerCase().includes(needle)) return;
    if (filter.imagesAwaitingDecisionOnly && imageStatusOf(resolved, nodeIndex) !== 'undecided') return;
    if (filter.unratedOnly && !documentIsUnratedAndRatable(resolved, nodeIndex)) return;
    visible.add(nodeIndex);
    for (let ancestorIndex = node.parentIndex; ancestorIndex >= 0; ancestorIndex = nodeAt(resolved.tree, ancestorIndex).parentIndex) {
      if (visible.has(ancestorIndex)) break; // this ancestor chain was already walked
      visible.add(ancestorIndex);
    }
  });
  return visible;
}

/** While a filter is live, surviving branches are shown open. */
export function visibleRowIndexesOf(tree: FlattenedLabelTree, filterVisible: ReadonlySet<number> | null, expandedPaths: ReadonlySet<string>): number[] {
  const rows: number[] = [];
  const appendRows = (nodeIndexes: readonly number[]): void => {
    for (const nodeIndex of nodeIndexes) {
      if (filterVisible !== null && !filterVisible.has(nodeIndex)) continue;
      const node = nodeAt(tree, nodeIndex);
      rows.push(nodeIndex);
      if (node.isDirectory && (filterVisible !== null || expandedPaths.has(node.relativePath))) appendRows(node.childIndexes);
    }
  };
  appendRows(tree.rootIndexes);
  return rows;
}

/** Wraps to the first, so a jump tile continues past where it last put the person. */
export function nextIndexAfter(candidateIndexes: readonly number[], lastIndex: number): number | undefined {
  return candidateIndexes.find((candidateIndex) => candidateIndex > lastIndex) ?? candidateIndexes[0];
}

// Ratings as a reader reads them

/** One decimal, clamped, so a staged value is never 0.7999999999999999. */
export function roundedReliabilityValue(reliability: number): number {
  return Math.round(Math.min(Math.max(reliability, 0), 1) * 10) / 10;
}

/** Taken from `reliabilityLabel`, the page's one spelling, which `lib/ui/ReliabilityStars.spec.ts` enforces. */
export function reliabilityStarGlyphs(reliability: number): string {
  return Array.from(reliabilityLabel(reliability)).slice(0, RELIABILITY_STAR_COUNT).join('');
}

/** The stars summarise; the number is the truth, so a hand-edited 0.73 is not shown as 0.7. */
export function describeReliabilityValue(reliability: number): string {
  return reliabilityLabel(reliability);
}

/** One line per axis, in both view modes; scope first, since it decides whether the rating means anything. */
export function describeNodeForTooltip(resolved: ResolvedLabelTree, nodeIndex: number): string[] {
  const node = nodeAt(resolved.tree, nodeIndex);
  const resolution = resolutionAt(resolved, nodeIndex);
  const lines = [node.relativePath];
  const explicitLabel = resolved.staged.labels.get(node.relativePath);
  if (explicitLabel) lines.push(`Labeled ${explicitLabel.toUpperCase()} explicitly.`);
  else if (resolution.labelInheritedFrom) lines.push(`${resolution.effectiveLabel.toUpperCase()}, inherited from "${resolution.labelInheritedFrom}".`);
  else lines.push(`${resolution.effectiveLabel.toUpperCase()}, by the ${resolved.staged.mode} default (this document carries no label).`);
  const explicitReliability = resolved.staged.reliability.get(node.relativePath);
  if (typeof explicitReliability === 'number') lines.push(`Rated ${describeReliabilityValue(explicitReliability)} explicitly.`);
  else if (resolution.reliabilityInheritedFrom) {
    lines.push(`${describeReliabilityValue(resolution.effectiveReliability)}, inherited from "${resolution.reliabilityInheritedFrom}".`);
  }
  else lines.push(`${describeReliabilityValue(resolution.effectiveReliability)}, by the ${resolved.staged.reliabilityMode} default (unrated).`);
  if (!nodeAcceptsARating(resolved, nodeIndex)) lines.push('Ignored, so the rating is inert until the document is allowed again.');
  const imageStatus = imageStatusOf(resolved, nodeIndex);
  if (imageStatus) lines.push(`Image — ${IMAGE_STATUS_EXPLANATIONS[imageStatus]}`);
  return lines;
}
