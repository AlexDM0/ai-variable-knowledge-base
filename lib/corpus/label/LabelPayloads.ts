/**
 * The label screen's wire shapes. Imports nothing, because `vkb open`'s page compiles it as a browser
 * project with no Bun or Node types. The `Wire…` types are structural twins of types whose modules are
 * not environment-neutral; `lib/ui/Contracts.spec.ts` holds each to its original both ways.
 */

/** Twin of `SourceLabel` in `lib/corpus/SourceLabels.ts`. */
export type WireSourceLabel = 'data' | 'ignored';

/** Twin of `LabelMode` in `lib/corpus/SourceLabels.ts`. */
export type WireLabelMode = 'blacklist' | 'whitelist';

/** Twin of `ReliabilityMode` in `lib/corpus/SourceLabels.ts`. */
export type WireReliabilityMode = 'opt-out' | 'opt-in';

/** Twin of `SourceLabels` in `lib/corpus/SourceLabels.ts`. */
export interface WireSourceLabels {
  mode:            WireLabelMode;
  /** Corpus-relative POSIX paths (NFC-normalized, no leading or trailing slash) → label. */
  labels:          Record<string, WireSourceLabel>;
  reliabilityMode: WireReliabilityMode;
  /** The same keys as `labels`, naming a file or a folder → a finite number in [0, 1]. */
  reliability:     Record<string, number>;
}

/** Twin of `ImageReadingState` in `lib/content/extraction/ImageReading.ts`. */
export type WireImageReadingState = 'none' | 'current' | 'stale';

/**
 * Pre-resolved by the pipeline's own resolution, so a disagreement with the page's resolution shows
 * as a wrong first render rather than silently at commit time.
 */
export interface LabelTreeNode {
  name:                     string;
  /** Corpus-relative, POSIX-separated, NFC — the spelling `lib/corpus/SourceLabels.ts` keys its entries by. */
  relativePath:             string;
  isDirectory:              boolean;
  children:                 LabelTreeNode[];
  /** The label written against this exact path, if there is one. */
  explicitLabel:            WireSourceLabel | null;
  effectiveLabel:           WireSourceLabel;
  /** The ancestor whose entry decided `effectiveLabel`; null when it is this node's own entry or the mode default. */
  inheritedFrom:            string | null;
  /** Reliability is independent of scope. A rating of 0 is a rating: test for null, not falsiness. */
  explicitReliability:      number | null;
  effectiveReliability:     number;
  reliabilityInheritedFrom: string | null;
  /** Files only: py/sync.py has seen this document, and a card exists for it. */
  inManifest:               boolean;
  hasCard:                  boolean;
  /** Files only; sent rather than inferred from the extension so `IMAGE_EXTENSIONS` stays the one definition. */
  isImage:                  boolean;
  /** Images only: whether a stored reading still describes the bytes on disk. Not changeable by staging. */
  readingState:             WireImageReadingState | null;
}

export interface LabelStateResponse {
  mode:              WireLabelMode;
  labels:            Record<string, WireSourceLabel>;
  /** Sent whole, including ratings of documents no longer on disk, so a commit does not drop them. */
  reliabilityMode:   WireReliabilityMode;
  reliability:       Record<string, number>;
  /**
   * Digest of the labels record these fields came from. Previews and commits hand it back and are
   * refused with a 412 `labelsChangedOnDisk` when the file has moved since, so a stale tab cannot
   * overwrite labels saved after it loaded.
   */
  labelsVersion:     string;
  tree:              LabelTreeNode[];
  corpusName:        string;
  docsDirectoryName: string;
}

/** What `applySourceLabels` did, or — on a dry run — would do. */
export interface LabelEnforcementSummary {
  /** KB-relative paths of the summary cards deleted, because every source they name is ignored. */
  removedCards:       string[];
  /** Corpus-relative documents whose whole extraction folder was deleted, one entry per document. */
  removedExtractions: string[];
  /** The subset whose folder held rendered pages, reported apart because they are the document as pictures. */
  removedRenderings:  string[];
  /** Cards left alone because they cite more than the ignored documents — a decision for a human. */
  mixedCards:         { card: string; ignoredSources: string[]; allowedSources: string[] }[];
  ignoredCount:       number;
  allowedCount:       number;
}

/** A preview body: all four keys required, plus the labels version the state was edited from (428 without it). */
export interface LabelPreviewRequest extends WireSourceLabels {
  labelsVersion: string;
}

export interface LabelPreviewResponse extends LabelEnforcementSummary {
  /** Ignored on disk but allowed in the staged state: re-allowing is the expensive direction, so it is shown before commit. */
  restoredDocuments:      string[];
  /** The staged state this preview was computed for; the page accepts a reply only while it still holds that state. */
  previewedState:         WireSourceLabels;
  previewedLabelsVersion: string;
  /** Fingerprint of the previewed state and version; a commit whose payload does not match it is refused. */
  stateFingerprint:       string;
}

/** A commit body: the staged state, its labels version, and the fingerprint of the preview that reported on them. */
export interface LabelCommitRequest extends LabelPreviewRequest {
  previewFingerprint: string;
}

/**
 * The 412 answered when `.vkb/labels.json` no longer reads as the requested version, told apart from
 * the stale-preview 412 because the tab must re-read the labels rather than preview again.
 */
export interface LabelsChangedOnDiskRefusal {
  error:               string;
  labelsChangedOnDisk: true;
}

export interface LabelCommitResponse {
  summary:           LabelEnforcementSummary;
  /** Un-ignored documents, which only a later `vkb sync` can bring back in: a commit runs no sync. */
  restoredDocuments: string[];
  /** The labels and version as read back from disk after the save, since the writer canonicalises spellings. */
  savedState:        WireSourceLabels;
  labelsVersion:     string;
  pipelineRan:       boolean;
  /** Non-null when the labels were saved but the rebuild failed: a fixed sentence, the exception is logged. */
  pipelineError:     string | null;
}

/** One step of a running commit, as it starts: what is happening, and its count when it has one. */
export interface LabelCommitStageReport {
  /** As a person would name it: "Rebuilding the search index". */
  stage:     string;
  /** Only embedding counts; null otherwise. */
  completed: number | null;
  total:     number | null;
}

/** What a commit runs after the labels are saved and enforced; its progress goes to the gate's ticket, not the response. */
export type LabelCommitPipeline = (reportProgress: (report: LabelCommitStageReport) => void) => Promise<void>;
