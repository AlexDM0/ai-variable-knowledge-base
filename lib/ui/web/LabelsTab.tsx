/**
 * The Labels tab: the windowed tree, the tri-state control, the image worklist and the Reliability
 * mode, over one staged state, one preview and one Commit. Two view modes, never both at once: a row
 * carrying a tri-state control and five stars was unreadable.
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import type {
  LabelCommitResponse,
  LabelPreviewResponse,
  OperationName,
  OperationState,
  WireReliabilityMode
} from '../Contracts';
import { getLabelState }  from './Api';
import { countOf }        from './Format';
import {
  EMPTY_LABEL_TREE,
  RELIABILITY_HALF_STEP,
  RELIABILITY_MODE_OPT_IN,
  RELIABILITY_MODE_OPT_OUT,
  countDocumentsByLabel,
  countDocumentsByRatingState,
  countImagesByStatus,
  countResolutionDisagreements,
  describeImageBreakdown,
  describeRatingBreakdown,
  documentIsUnratedAndRatable,
  filterVisibleNodeIndexes,
  flattenLabelTree,
  imageStatusOf,
  nextIndexAfter,
  nodeAcceptsARating,
  nodeAt,
  reliabilityStarGlyphs,
  resolutionAt,
  resolveStagedTree,
  visibleRowIndexesOf,
  type ResolvedLabelTree,
  type StagedLabelState
} from './LabelTree';
import { LabelTreeViewport, type LabelViewMode, type TreeScrollRequest } from './LabelTreeViewport';
import { ErrorNotice, LoadingLine, SectionHeading }                      from './SharedComponents';
import { corpusPayloadResource }                                         from './SharedResources';
import { useApiResource }                                                from './UseApiResource';
import { OPERATION_DESCRIPTIONS, useOperation, useOperationFinished }    from './UseOperation';
import {
  describeStagedChangeCounts,
  useStagedLabels,
  type CommitRefusal,
  type LabelNotificationTone,
  type StagedLabelsHandle
} from './UseStagedLabels';

/** Read through a try/catch, because storage throws when site data is blocked. */
const VIEW_MODE_STORAGE_KEY = 'vkb.open.labels.viewMode';
const TOAST_MILLISECONDS = 6000;

function readStoredViewMode(): LabelViewMode {
  try {
    return window.localStorage.getItem(VIEW_MODE_STORAGE_KEY) === 'reliability' ? 'reliability' : 'data';
  } catch {
    return 'data';
  }
}

function storeViewMode(viewMode: LabelViewMode): void {
  try {
    window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, viewMode);
  } catch {
    // Forgotten on reload: better than a toast every time the pair is pressed.
  }
}

interface LabelToast {
  message: string;
  tone:    LabelNotificationTone;
  serial:  number;
}

/** A commit runs no sync, so an un-ignored document exists in name only until the next sync — and only this says so. */
function describeRestoredDocuments(response: LabelCommitResponse): string {
  const restoredCount = response.restoredDocuments.length;
  return restoredCount ? ` ${countOf(restoredCount, 'restored document')} will be brought in by the next sync.` : '';
}

function describeCommitResult(response: LabelCommitResponse): string {
  const { summary } = response;
  const parts: string[] = [];
  if (summary.removedCards.length) parts.push(`${countOf(summary.removedCards.length, 'card')} removed`);
  if (summary.removedExtractions.length) parts.push(`${countOf(summary.removedExtractions.length, 'extraction')} removed`);
  parts.push(`${countOf(summary.allowedCount, 'document')} allowed`);
  if (response.pipelineRan) parts.push('index rebuilt');
  return `Committed: ${parts.join(', ')}.${describeRestoredDocuments(response)}`;
}

function describeDeletion(preview: LabelPreviewResponse): string {
  const parts: string[] = [];
  if (preview.removedCards.length) parts.push(countOf(preview.removedCards.length, 'card'));
  if (preview.removedExtractions.length) parts.push(countOf(preview.removedExtractions.length, 'extraction'));
  return parts.join(' and ');
}

function describeElapsedSeconds(elapsedSeconds: number): string {
  const minutes = Math.floor(elapsedSeconds / 60);
  const seconds = elapsedSeconds % 60;
  return minutes ? `${minutes} min ${seconds} s` : `${seconds} s`;
}

function nodeIndexesWhere(resolved: ResolvedLabelTree, predicate: (nodeIndex: number) => boolean): number[] {
  const matching: number[] = [];
  for (let nodeIndex = 0; nodeIndex < resolved.tree.nodes.length; nodeIndex += 1) if (predicate(nodeIndex)) matching.push(nodeIndex);
  return matching;
}

export function LabelsTab() {
  const labelState = useApiResource(getLabelState, []);
  const operation = useOperation();
  const [toast, setToast] = useState<LabelToast | null>(null);
  const toastSerial = useRef(0);
  const notify = useCallback((message: string, tone: LabelNotificationTone) => {
    toastSerial.current += 1;
    setToast({ message, tone, serial: toastSerial.current });
  }, []);
  // Set after a rebase onto labels that moved on disk, until the staging is committed or discarded.
  const [labelsMovedNotice, setLabelsMovedNotice] = useState<{ pathsNoLongerInTree: number } | null>(null);
  const onCommitted = useCallback((response: LabelCommitResponse) => {
    // A failed rebuild does not undo the commit, so the follow-up applies on both branches.
    if (response.pipelineError) notify(`Labels saved, but the rebuild failed: ${response.pipelineError}${describeRestoredDocuments(response)}`, 'bad');
    else notify(describeCommitResult(response), 'ok');
    setLabelsMovedNotice(null);
    // The catalog may have lost the cards this commit swept.
    corpusPayloadResource.reloadIfLoaded();
  }, [notify]);
  // Re-reading is the whole answer to a refusal for labels moved on disk: adoption rebases the staging.
  const reloadLabelState = labelState.reload;
  const onLabelsChangedOnDisk = useCallback(() => reloadLabelState(), [reloadLabelState]);
  const staging = useStagedLabels({ notify, onCommitted, onLabelsChangedOnDisk });
  const { staged } = staging;

  const [viewMode, setViewModeState] = useState<LabelViewMode>(readStoredViewMode);
  const [filterText, setFilterText] = useState('');
  // ANDed with the typed filter, each re-answered against the staged state; only one is live at a time,
  // since each belongs to one view mode.
  const [imagesAwaitingDecisionOnly, setImagesAwaitingDecisionOnly] = useState(false);
  const [unratedOnly, setUnratedOnly] = useState(false);
  const [expandedPaths, setExpandedPaths] = useState<ReadonlySet<string>>(() => new Set());
  // By path rather than index, so the caret survives a re-read.
  const [activePath, setActivePath] = useState<string | null>(null);
  const [scrollRequest, setScrollRequest] = useState<TreeScrollRequest | null>(null);
  const [treeOutdated, setTreeOutdated] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const scrollSerial = useRef(0);
  const lastActiveRowPosition = useRef(0);
  // Kept apart per tile, so a jump on one axis never continues from the other's position.
  const lastJumpedImageNodeIndex = useRef(-1);
  const lastJumpedUnratedNodeIndex = useRef(-1);
  const hasOpenedTopLevel = useRef(false);
  const stateToCheckAgainstServer = useRef<StagedLabelState | null>(null);
  const viewportReference = useRef<HTMLDivElement | null>(null);
  const keyHintId = useId();
  const tilesHeadingId = useId();

  const loadedState = labelState.data;
  const tree = useMemo(() => (loadedState ? flattenLabelTree(loadedState.tree) : EMPTY_LABEL_TREE), [loadedState]);
  const nodeIndexByPath = useMemo(() => new Map(tree.nodes.map((node, nodeIndex) => [node.relativePath, nodeIndex])), [tree]);

  // Before paint, so the first frame is already resolved against the server's answer.
  useLayoutEffect(() => {
    if (!loadedState) return;
    const adoption = staging.adoptServerState(loadedState);
    setTreeOutdated(adoption.kind === 'deferred');
    if (adoption.kind === 'adopted' || adoption.kind === 'rebased') {
      if (!adoption.stagedStillDiffers) stateToCheckAgainstServer.current = adoption.staged;
      // Counted from paths edited before the rebase: a clear on a renamed path was dropped and leaves no trace.
      const pathsNoLongerInTree = [...adoption.editedPaths].filter((relativePath) => !nodeIndexByPath.has(relativePath)).length;
      if (adoption.labelsMoved && adoption.stagedStillDiffers) {
        setLabelsMovedNotice({ pathsNoLongerInTree });
      } else if (adoption.labelsMoved && adoption.kind === 'rebased' && pathsNoLongerInTree) {
        // Never "nothing is left to commit" alone: the edits it names were the person's and are gone.
        notify(
          `The labels changed on disk since this tab loaded them, and ${countOf(pathsNoLongerInTree, 'staged change')} named ` +
            `${pathsNoLongerInTree === 1 ? 'a path' : 'paths'} no longer in the tree — renamed or removed since — so could not be re-applied. ` +
            'Make it again on the new path of the document; nothing else is left to commit.',
          'bad',
        );
      } else if (adoption.labelsMoved && adoption.kind === 'rebased') {
        notify('The labels changed on disk since this tab loaded them, and they already say everything that was staged here — nothing is left to commit.', 'plain');
      }
    }
    lastJumpedImageNodeIndex.current = -1;
    lastJumpedUnratedNodeIndex.current = -1;
    if (hasOpenedTopLevel.current) return;
    hasOpenedTopLevel.current = true;
    // Only the top level open: everything expanded is a wall of filenames.
    setExpandedPaths(new Set(tree.rootIndexes.map((nodeIndex) => nodeAt(tree, nodeIndex)).filter((node) => node.isDirectory).map((node) => node.relativePath)));
    setActivePath(tree.nodes[0]?.relativePath ?? null);
  }, [loadedState]);

  const resolved = useMemo(() => resolveStagedTree(tree, staged), [tree, staged]);

  // Compared once per load, when both answer the same question: drift between the page and the server
  // would otherwise show only as a commit doing something the screen did not show.
  useEffect(() => {
    if (stateToCheckAgainstServer.current === null || resolved.staged !== stateToCheckAgainstServer.current) return;
    stateToCheckAgainstServer.current = null;
    const disagreements = countResolutionDisagreements(resolved);
    if (disagreements) {
      notify(
        `This page resolves ${countOf(disagreements, 'row')} differently from the server, so what it shows may not be what a commit does. ` +
          'Reload the page; if it persists, the two resolvers have drifted.',
        'bad',
      );
    }
  }, [resolved, notify]);

  const filterVisible = useMemo(
    () => filterVisibleNodeIndexes(resolved, { text: filterText.trim(), imagesAwaitingDecisionOnly, unratedOnly }),
    [resolved, filterText, imagesAwaitingDecisionOnly, unratedOnly],
  );
  // While a filter is live every surviving branch is open, so the fold controls are suppressed rather than
  // left as silent no-ops or allowed to hide a match.
  const expansionAdjustable = filterVisible === null;
  const visibleRows = useMemo(() => visibleRowIndexesOf(tree, filterVisible, expandedPaths), [tree, filterVisible, expandedPaths]);
  const rowPositionByNodeIndex = useMemo(() => new Map(visibleRows.map((nodeIndex, rowPosition) => [nodeIndex, rowPosition])), [visibleRows]);

  // Where the caret's node has left the list it stays at the same position rather than jumping to the top.
  const activeNodeIndex = activePath === null ? undefined : nodeIndexByPath.get(activePath);
  let activeRowPosition = activeNodeIndex === undefined ? -1 : (rowPositionByNodeIndex.get(activeNodeIndex) ?? -1);
  if (activeRowPosition < 0 && activePath !== null && visibleRows.length) activeRowPosition = Math.min(lastActiveRowPosition.current, visibleRows.length - 1);
  const displayedActiveNodeIndex = activeRowPosition >= 0 ? visibleRows[activeRowPosition] : undefined;
  useEffect(() => {
    if (activeRowPosition >= 0) lastActiveRowPosition.current = activeRowPosition;
    if (displayedActiveNodeIndex !== undefined && displayedActiveNodeIndex !== activeNodeIndex) setActivePath(nodeAt(tree, displayedActiveNodeIndex).relativePath);
  });

  const labelCounts = useMemo(() => countDocumentsByLabel(resolved), [resolved]);
  const ratingCounts = useMemo(() => countDocumentsByRatingState(resolved), [resolved]);
  const imageCounts = useMemo(() => countImagesByStatus(resolved), [resolved]);

  // Re-read after any sync, whatever its outcome — a failed sync may still have migrated labels — and
  // rebase whatever is staged. A commit in flight holds it back until it answers.
  useOperationFinished((finished) => {
    if (finished.name !== 'sync') return;
    if (staging.commitRunning) setTreeOutdated(true);
    else labelState.reload();
  });
  useEffect(() => {
    if (treeOutdated && !staging.commitRunning) labelState.reload();
  }, [treeOutdated, staging.commitRunning]);
  useEffect(() => {
    if (!staging.isDirty && !staging.commitRunning) setLabelsMovedNotice(null);
  }, [staging.isDirty, staging.commitRunning]);

  // A timer of its own: a server busy with a synchronous stretch answers no poll, and a frozen clock
  // would look like a hung page.
  useEffect(() => {
    if (!staging.commitRunning) return undefined;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [staging.commitRunning]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), TOAST_MILLISECONDS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  if (!loadedState) {
    if (labelState.error) return <ErrorNotice error={labelState.error} onRetry={labelState.reload} />;
    return <LoadingLine label="Reading the source tree…" />;
  }

  const isReliability = viewMode === 'reliability';
  const optingIn = staged.reliabilityMode === RELIABILITY_MODE_OPT_IN;

  function focusTree(): void {
    viewportReference.current?.focus({ preventScroll: true });
  }

  function requestScroll(rowPosition: number, alignment: TreeScrollRequest['alignment']): void {
    scrollSerial.current += 1;
    setScrollRequest({ rowPosition, alignment, serial: scrollSerial.current });
  }

  function moveTo(rowPosition: number): void {
    if (!visibleRows.length) return;
    const clampedPosition = Math.max(0, Math.min(visibleRows.length - 1, rowPosition));
    const nodeIndex = visibleRows[clampedPosition];
    if (nodeIndex === undefined) return;
    setActivePath(nodeAt(tree, nodeIndex).relativePath);
    requestScroll(clampedPosition, 'nearest');
  }

  // The keyboard handler is bound to the viewport, so focus goes back there.
  function activate(rowPosition: number): void {
    const nodeIndex = visibleRows[rowPosition];
    if (nodeIndex !== undefined) setActivePath(nodeAt(tree, nodeIndex).relativePath);
    focusTree();
  }

  /** The one choke point for folding, so every way to fold obeys the filter rule. */
  function toggleExpansion(nodeIndex: number): void {
    const node = nodeAt(tree, nodeIndex);
    if (!node.isDirectory || !expansionAdjustable) return;
    setExpandedPaths((current) => {
      const next = new Set(current);
      if (next.has(node.relativePath)) next.delete(node.relativePath);
      else next.add(node.relativePath);
      return next;
    });
  }

  function setReliabilityFor(nodeIndex: number, reliability: number | null): void {
    if (!nodeAcceptsARating(resolved, nodeIndex)) return;
    staging.setReliability(nodeAt(tree, nodeIndex).relativePath, reliability);
  }

  /** Steps from the effective rating, not the explicit one, clamped to what the file accepts. */
  function stepReliabilityFor(nodeIndex: number, halfSteps: number): void {
    setReliabilityFor(nodeIndex, resolutionAt(resolved, nodeIndex).effectiveReliability + halfSteps * RELIABILITY_HALF_STEP);
  }

  /**
   * Clears a filter excluding the node, collapsed ancestors and the scroll, in that order. Returns
   * whether a filter was thrown away, for the caller's one toast.
   */
  function revealNode(nodeIndex: number): boolean {
    let filterAfter = filterVisible;
    let clearedAFilter = false;
    if (filterAfter !== null && !filterAfter.has(nodeIndex)) {
      clearedAFilter = true;
      setFilterText('');
      setImagesAwaitingDecisionOnly(false);
      setUnratedOnly(false);
      filterAfter = null;
    }
    const expandedAfter = new Set(expandedPaths);
    for (let ancestorIndex = nodeAt(tree, nodeIndex).parentIndex; ancestorIndex >= 0; ancestorIndex = nodeAt(tree, ancestorIndex).parentIndex) {
      expandedAfter.add(nodeAt(tree, ancestorIndex).relativePath);
    }
    setExpandedPaths(expandedAfter);
    const rowPosition = visibleRowIndexesOf(tree, filterAfter, expandedAfter).indexOf(nodeIndex);
    if (rowPosition >= 0) {
      setActivePath(nodeAt(tree, nodeIndex).relativePath);
      requestScroll(rowPosition, 'center');
    }
    // The handler only fires while the viewport has focus.
    focusTree();
    return clearedAFilter;
  }

  function jumpToNextUndecidedImage(): void {
    const candidates = nodeIndexesWhere(resolved, (nodeIndex) => imageStatusOf(resolved, nodeIndex) === 'undecided');
    const nextNodeIndex = nextIndexAfter(candidates, lastJumpedImageNodeIndex.current);
    if (nextNodeIndex === undefined) return;
    lastJumpedImageNodeIndex.current = nextNodeIndex;
    const clearedAFilter = revealNode(nextNodeIndex);
    notify(
      `${nodeAt(tree, nextNodeIndex).relativePath} — ${candidates.indexOf(nextNodeIndex) + 1} of ${candidates.length}. Press d to allow a read, i to leave it out.` +
        (clearedAFilter ? ' (Filter cleared to reach it.)' : ''),
      'plain',
    );
  }

  function jumpToNextUnratedDocument(): void {
    const candidates = nodeIndexesWhere(resolved, (nodeIndex) => documentIsUnratedAndRatable(resolved, nodeIndex));
    const nextNodeIndex = nextIndexAfter(candidates, lastJumpedUnratedNodeIndex.current);
    if (nextNodeIndex === undefined) return;
    lastJumpedUnratedNodeIndex.current = nextNodeIndex;
    const clearedAFilter = revealNode(nextNodeIndex);
    notify(
      `${nodeAt(tree, nextNodeIndex).relativePath} — ${candidates.indexOf(nextNodeIndex) + 1} of ${candidates.length}. Press 0–5 to rate it, + and - for half stars.` +
        (clearedAFilter ? ' (Filter cleared to reach it.)' : ''),
      'plain',
    );
  }

  /** A change of view, not of state. Puts away the other mode's worklist filter, whose toggle becomes hidden. */
  function setViewMode(nextViewMode: LabelViewMode): void {
    if (nextViewMode === viewMode) return;
    setViewModeState(nextViewMode);
    setImagesAwaitingDecisionOnly(false);
    setUnratedOnly(false);
    storeViewMode(nextViewMode);
    focusTree();
  }

  function chooseReliabilityMode(reliabilityMode: WireReliabilityMode): void {
    if (reliabilityMode === staged.reliabilityMode) return;
    staging.setReliabilityMode(reliabilityMode);
    setUnratedOnly(false);
  }

  /** A Discard back to opt-out would otherwise leave a live Unrated filter with no toggle on screen. */
  function discard(): void {
    staging.discard();
    setImagesAwaitingDecisionOnly(false);
    setUnratedOnly(false);
    notify('Staged changes discarded.', 'ok');
  }

  function setExpansionForAll(expand: boolean): void {
    if (!expansionAdjustable) return;
    setExpandedPaths(expand ? new Set(tree.nodes.filter((node) => node.isDirectory).map((node) => node.relativePath)) : new Set());
  }

  const expansionDisabledReason = expansionAdjustable ? undefined : 'Clear the filters first — while one is active every matching branch is shown open.';
  const treeEmptyNotice = tree.nodes.length === 0
    ? 'The documents folder holds nothing yet. A sync mirrors the sources into it.'
    : filterText.trim()
      ? 'Nothing matches this filter.'
      : imagesAwaitingDecisionOnly
        ? 'No images are awaiting a read decision.'
        : unratedOnly
          ? 'Every document in the corpus has a rating of its own or inherits one.'
          : 'Nothing matches this filter.';
  const commitProgress = operation.state?.running === true && operation.state.name === 'label-commit' ? operation.state : null;
  const otherRunningOperation = operation.state?.running === true && operation.state.name !== null && operation.state.name !== 'label-commit' ? operation.state.name : null;

  return (
    <div className="labels-tab">
      <div className="labels-toolbar">
        {/* Which axis this screen edits; it decides what every row shows. */}
        <div className="segmented segmented-primary" role="group" aria-label="Which axis this screen edits">
          <button type="button" className="segment" aria-pressed={!isReliability} onClick={() => setViewMode('data')}>Data</button>
          <button type="button" className="segment" aria-pressed={isReliability} onClick={() => setViewMode('reliability')}>Reliability</button>
        </div>
        {/* The hidden axis's staged mode still applies. */}
        {isReliability ? (
          <div className="segmented" role="group" aria-label="Default rating of unrated documents">
            <button type="button" className="segment" aria-pressed={!optingIn} onClick={() => chooseReliabilityMode(RELIABILITY_MODE_OPT_OUT)}>Opt-out</button>
            <button type="button" className="segment" aria-pressed={optingIn} onClick={() => chooseReliabilityMode(RELIABILITY_MODE_OPT_IN)}>Opt-in</button>
          </div>
        ) : (
          <div className="segmented" role="group" aria-label="Default treatment of unlabeled documents">
            <button type="button" className="segment" aria-pressed={staged.mode === 'blacklist'} onClick={() => staging.setMode('blacklist')}>Blacklist</button>
            <button type="button" className="segment" aria-pressed={staged.mode === 'whitelist'} onClick={() => staging.setMode('whitelist')}>Whitelist</button>
          </div>
        )}
        <input
          type="search"
          className="text-input labels-filter"
          placeholder="Filter by path…"
          aria-label="Filter the tree by path"
          autoComplete="off"
          spellCheck={false}
          value={filterText}
          onChange={(changeEvent) => setFilterText(changeEvent.target.value)}
        />
      </div>

      <ModeNote isReliability={isReliability} staged={staged} />

      {labelState.error ? <ErrorNotice error={labelState.error} onRetry={labelState.reload} /> : null}
      {labelsMovedNotice ? (
        <div className="notice notice-warn" role="status">
          <div className="notice-body">
            <p className="notice-title">The labels changed on disk since this tab loaded them.</p>
            <p>
              Another tab committed, or a sync moved a label. The tree has been read again, and the changes staged here are kept wherever they still change
              something, so the line at the foot of the tab now counts them against what is on disk — read it again before you commit.
              {labelsMovedNotice.pathsNoLongerInTree
                ? ` ${countOf(labelsMovedNotice.pathsNoLongerInTree, 'staged change names a path', 'staged changes name paths')} no longer in the tree — ` +
                  'renamed or removed since. One that sets a label or a rating is still staged there, and a commit would write it on that path; one that ' +
                  'cleared one there was dropped, because there is nothing left there to clear. Make either again on the new path of the document.'
                : null}
            </p>
          </div>
        </div>
      ) : null}

      <section aria-labelledby={tilesHeadingId}>
        <SectionHeading id={tilesHeadingId} title="Effect on the corpus" />
        {/* Each view mode reports on its own axis only. */}
        <div className="tiles">
          {isReliability ? (
            <>
              <ReadoutTile value={ratingCounts.rated} caption="documents rated (own or inherited)" tone={ratingCounts.rated ? 'ok' : null} />
              {/* A worklist button under opt-in, a readout under opt-out, where unrated counts as five stars. */}
              {optingIn ? (
                <JumpTile
                  count={ratingCounts.unrated}
                  caption={`${ratingCounts.unrated === 1 ? 'document counts' : 'documents count'} as ${reliabilityStarGlyphs(0)}`}
                  breakdown={describeRatingBreakdown(ratingCounts, staged.reliabilityMode)}
                  onJump={jumpToNextUnratedDocument}
                />
              ) : (
                <ReadoutTile value={ratingCounts.unrated} caption={`unrated (count as ${reliabilityStarGlyphs(1)})`} tone={null} />
              )}
            </>
          ) : (
            <>
              <ReadoutTile value={labelCounts.allowed} caption="documents allowed" tone="ok" />
              <ReadoutTile value={labelCounts.ignored} caption="documents ignored" tone={labelCounts.ignored ? 'bad' : null} />
              <ReadoutTile value={labelCounts.unlabeled} caption="unlabeled (mode decides)" tone={null} />
              {/* Absent on a corpus with no images. */}
              {imageCounts.total ? (
                <JumpTile
                  count={imageCounts.undecided}
                  caption={imageCounts.undecided === 1 ? 'image awaiting a read decision' : 'images awaiting a read decision'}
                  breakdown={describeImageBreakdown(imageCounts)}
                  onJump={jumpToNextUndecidedImage}
                />
              ) : null}
            </>
          )}
        </div>
      </section>

      <section className="label-tree-panel" aria-label="The source tree">
        <div className="label-tree-head">
          <span className="label-tree-head-name">{loadedState.docsDirectoryName || 'Sources'}</span>
          {/* A labeling question, so hidden in Reliability. */}
          {!isReliability && imageCounts.total ? (
            <button
              type="button"
              className={`label-minibutton${imagesAwaitingDecisionOnly ? ' on' : ''}`}
              aria-pressed={imagesAwaitingDecisionOnly}
              title={describeImageBreakdown(imageCounts)}
              onClick={() => setImagesAwaitingDecisionOnly((current) => !current)}
            >
              ◈ Images to decide ({imageCounts.undecided})
            </button>
          ) : null}
          {/* Under opt-in alone: there an unrated document counts as nothing. */}
          {isReliability && optingIn ? (
            <button
              type="button"
              className={`label-minibutton${unratedOnly ? ' on' : ''}`}
              aria-pressed={unratedOnly}
              title={describeRatingBreakdown(ratingCounts, staged.reliabilityMode)}
              onClick={() => setUnratedOnly((current) => !current)}
            >
              {reliabilityStarGlyphs(0)} Unrated ({ratingCounts.unrated})
            </button>
          ) : null}
          <span className="label-tree-head-spacer" />
          <button type="button" className="label-minibutton" disabled={!expansionAdjustable} title={expansionDisabledReason} onClick={() => setExpansionForAll(true)}>
            Expand all
          </button>
          <button type="button" className="label-minibutton" disabled={!expansionAdjustable} title={expansionDisabledReason} onClick={() => setExpansionForAll(false)}>
            Collapse all
          </button>
        </div>
        <LabelTreeViewport
          viewportReference={viewportReference}
          resolved={resolved}
          visibleRowIndexes={visibleRows}
          activeRowPosition={activeRowPosition}
          viewMode={viewMode}
          expandedPaths={expandedPaths}
          expansionAdjustable={expansionAdjustable}
          scrollRequest={scrollRequest}
          accessibleName={`Source documents, ${isReliability ? 'rating' : 'labeling'}`}
          describedBy={keyHintId}
          onMoveTo={moveTo}
          onActivate={activate}
          onToggleExpansion={toggleExpansion}
          onSetLabel={(nodeIndex, label) => staging.setLabel(nodeAt(tree, nodeIndex).relativePath, label)}
          onSetReliability={setReliabilityFor}
          onStepReliability={stepReliabilityFor}
        />
        {visibleRows.length === 0 ? <p className="label-tree-empty">{treeEmptyNotice}</p> : null}
        <p id={keyHintId} className="label-key-hint">
          <kbd>↑</kbd> <kbd>↓</kbd> move · <kbd>→</kbd> <kbd>←</kbd> open and close · <kbd>Space</kbd> open ·{' '}
          {isReliability
            ? <><kbd>0</kbd>–<kbd>5</kbd> stars · <kbd>+</kbd> <kbd>-</kbd> half a star · <kbd>Backspace</kbd> drops the row&apos;s own rating</>
            : <><kbd>d</kbd> data · <kbd>i</kbd> ignore · <kbd>u</kbd> inherit</>}
        </p>
      </section>

      <PreviewDetails preview={staging.preview} />

      {staging.isDirty || staging.commitRunning ? (
        <PendingBar
          staging={staging}
          commitProgress={commitProgress}
          otherRunningOperation={otherRunningOperation}
          elapsedSeconds={Math.max(0, Math.floor((clock - staging.commitStartedAtMilliseconds) / 1000))}
          onDiscard={discard}
        />
      ) : null}

      <div className="label-toast-region" role="status" aria-live="polite">
        {toast ? <div key={toast.serial} className={`label-toast ${toast.tone}`}>{toast.message}</div> : null}
      </div>
    </div>
  );
}

/** Flipping the mode reclassifies every unlabeled or unrated document; the permissive default reads green, the other amber. */
function ModeNote({ isReliability, staged }: { isReliability: boolean; staged: StagedLabelState }) {
  if (isReliability) {
    const optingIn = staged.reliabilityMode === RELIABILITY_MODE_OPT_IN;
    return (
      <p className={`label-mode-note ${optingIn ? 'restrictive' : 'permissive'}`} role="status">
        <span className="label-mode-note-mark">{optingIn ? 'Opt-in:' : 'Opt-out:'}</span>
        <span>
          documents with no rating of their own and none on a folder above them — including ones added later — count as{' '}
          <em>{reliabilityStarGlyphs(optingIn ? 0 : 1)}</em>
          {/* A low rating never removes a document; only IGNORED does. */}
          {optingIn
            ? '. Rate the ones you trust; a rating moves a document up a ranking and never removes one — excluding a document is what IGNORED is for.'
            : '. Rate the ones you trust less; a rating moves a document down a ranking and never removes one — excluding a document is what IGNORED is for.'}
        </span>
      </p>
    );
  }
  const isBlacklist = staged.mode === 'blacklist';
  return (
    <p className={`label-mode-note ${isBlacklist ? 'permissive' : 'restrictive'}`} role="status">
      <span className="label-mode-note-mark">{isBlacklist ? 'Blacklist:' : 'Whitelist:'}</span>
      {/* A document inside a labeled folder inherits its label, so "unlabeled" would overstate the mode. */}
      <span>
        documents with no label of their own and none on a folder above them — including ones added later — are <em>{isBlacklist ? 'USED' : 'IGNORED'}</em>.
      </span>
    </p>
  );
}

function ReadoutTile({ value, caption, tone }: { value: number; caption: string; tone: 'ok' | 'bad' | null }) {
  return (
    <div className="tile">
      <span className={`tile-value${tone ? ` tone-${tone}` : ''}`}>{value.toLocaleString()}</span>
      <span className="tile-label">{caption}</span>
    </div>
  );
}

/** Its cue line is the affordance while work remains, and the breakdown once none does. */
function JumpTile({
  count, caption, breakdown, onJump 
}: { count: number; caption: string; breakdown: string; onJump(): void }) {
  return (
    <button type="button" className={`tile label-jump-tile${count ? ' actionable' : ''}`} disabled={count === 0} title={breakdown} onClick={onJump}>
      <span className={`tile-value ${count ? 'tone-warn' : 'tone-ok'}`}>{count.toLocaleString()}</span>
      <span className="tile-label">{caption}</span>
      <span className="tile-detail label-jump-cue">{count ? 'Go to the first one →' : breakdown}</span>
    </button>
  );
}

function PreviewDetails({ preview }: { preview: LabelPreviewResponse | null }) {
  if (!preview || (!preview.mixedCards.length && !preview.restoredDocuments.length)) return null;
  return (
    <>
      {preview.mixedCards.length ? (
        <section className="notice notice-warn label-preview-section" aria-label="Cards needing a human decision">
          <div className="notice-body">
            <p className="notice-title">Cards needing a human decision · {preview.mixedCards.length}</p>
            <p className="notice-hint">
              These cards cite both allowed and ignored documents. A bundled card is never deleted automatically, because deleting it would throw away the part written from
              documents you kept. Edit or split them yourself.
            </p>
            <ul className="label-mixed-cards">
              {preview.mixedCards.map((mixedCard) => (
                <li key={mixedCard.card} className="label-mixed-card">
                  <span className="label-mixed-card-name">{mixedCard.card}</span>
                  <span className="label-mixed-card-sources">
                    <span className="tone-bad">ignored: {mixedCard.ignoredSources.join(', ')}</span>
                    {' — '}
                    <span className="tone-ok">allowed: {mixedCard.allowedSources.join(', ')}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}
      {preview.restoredDocuments.length ? (
        <section className="panel label-preview-section" aria-label="Documents that will come back">
          <SectionHeading title="Documents that will come back" detail={preview.restoredDocuments.length} />
          <p className="notice-hint">
            Ignored on disk today, allowed in the staged state. Committing allows them again; the next sync re-imports them as new documents, so they will need
            extraction and a card
            again.
          </p>
          <ul className="label-path-list">
            {preview.restoredDocuments.map((documentPath) => <li key={documentPath}>{documentPath}</li>)}
          </ul>
        </section>
      ) : null}
    </>
  );
}

interface PendingBarProps {
  staging:               StagedLabelsHandle;
  commitProgress:        OperationState | null;
  otherRunningOperation: OperationName | null;
  elapsedSeconds:        number;
  onDiscard():           void;
}

/** Sticky at the foot of the tab, so the consequences of the tree never scroll out of view. */
function PendingBar({
  staging, commitProgress, otherRunningOperation, elapsedSeconds, onDiscard,
}: PendingBarProps) {
  const {
    preview, previewFailure, commitRunning, destructiveCommitArmed, commitRefusal,
  } = staging;
  const deletion = preview ? describeDeletion(preview) : '';
  // No preview, no Commit: a commit inside the debounce would delete cards having shown nothing. The reason
  // is put on the control, since an unexplained disabled button makes people reload and lose their staging.
  let commitDisabledReason: string | undefined;
  if (otherRunningOperation) commitDisabledReason = `Waiting on ${OPERATION_DESCRIPTIONS[otherRunningOperation]}: a label commit cannot run beside it.`;
  else if (!preview) commitDisabledReason = previewFailure
    ? 'Committing needs a preview of what would be deleted, and the last preview failed. Retry it first.'
    : 'Waiting for the server to report what this change would delete.';
  const commitCaption = commitRunning
    ? 'Committing…'
    : destructiveCommitArmed && deletion
      ? `Delete ${deletion} and rebuild — confirm`
      : deletion ? 'Commit…' : 'Commit';

  return (
    <div className="label-pending-bar" role="region" aria-label="Staged changes">
      {commitRefusal ? <CommitRefusalNotice refusal={commitRefusal} /> : null}
      <div className="label-pending-row">
        <p className="label-pending-summary" aria-live="polite">
          {commitRunning ? (
            <>
              <strong>{commitProgress?.stage ?? 'Starting the commit'}</strong>
              {commitProgress && commitProgress.completed !== null && commitProgress.total !== null ? (
                <>
                  {` — ${commitProgress.completed} of ${commitProgress.total}`}
                  <progress
                    className="meter label-commit-meter"
                    max={Math.max(commitProgress.total, 1)}
                    value={commitProgress.completed}
                    aria-label={commitProgress.stage ?? 'Commit progress'}
                  />
                </>
              ) : null}
              {` · ${describeElapsedSeconds(elapsedSeconds)}`}
            </>
          ) : (
            <>
              <strong>{describeStagedChangeCounts(staging.staged, staging.committed)}</strong>
              {' — '}
              <StagedConsequence preview={preview} previewFailure={previewFailure} />
            </>
          )}
        </p>
        <div className="label-pending-actions">
          {previewFailure && !commitRunning ? <button type="button" className="button" onClick={staging.retryPreview}>Retry preview</button> : null}
          <button type="button" className="button" disabled={commitRunning} onClick={onDiscard}>Discard changes</button>
          <button
            type="button"
            className={`button ${destructiveCommitArmed ? 'button-danger' : 'button-primary'}`}
            disabled={commitRunning || !preview || otherRunningOperation !== null}
            title={commitDisabledReason}
            onClick={() => {
              void staging.commit();
            }}
          >
            {commitRunning ? <span className="spinner" aria-hidden="true" /> : null}
            {commitCaption}
          </button>
        </div>
      </div>
    </div>
  );
}

function StagedConsequence({ preview, previewFailure }: { preview: LabelPreviewResponse | null; previewFailure: string | null }) {
  if (previewFailure) {
    return <><strong className="tone-bad">cannot work out what this would change</strong>{` — ${previewFailure}`}</>;
  }
  if (!preview) return <>working out what this would change…</>;
  const parts: { count: number; noun: string; verb: string; tone: string }[] = [
    {
      count: preview.removedCards.length, noun: 'card', verb: 'will be removed', tone: 'tone-bad' 
    },
    {
      count: preview.removedExtractions.length, noun: 'extraction', verb: 'will be removed', tone: 'tone-bad' 
    },
    {
      count: preview.restoredDocuments.length, noun: 'document', verb: 'will be restored by the next sync', tone: 'tone-ok' 
    },
    {
      count: preview.mixedCards.length, noun: 'mixed card', verb: 'need a decision', tone: 'tone-warn' 
    },
  ].filter((part) => part.count > 0);
  // Ratings delete nothing, so a rating-only change always lands here.
  if (!parts.length) return <>nothing will be deleted or re-imported; the search index will be rebuilt.</>;
  return (
    <>
      {parts.map((part, partIndex) => (
        <span key={part.noun}>
          {partIndex ? ' · ' : null}
          <strong className={part.tone}>{countOf(part.count, part.noun)}</strong>
          {` ${part.verb}`}
        </span>
      ))}
    </>
  );
}

function CommitRefusalNotice({ refusal }: { refusal: CommitRefusal }) {
  return (
    <div className="notice notice-bad label-commit-refusal" role="alert">
      <div className="notice-body">
        <p className="notice-title">{refusal.headline}</p>
        <p>{refusal.sentence}</p>
        {refusal.followUp ? <p className="notice-hint">{refusal.followUp}</p> : null}
      </div>
    </div>
  );
}
