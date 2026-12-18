/**
 * The Labels tab's tree: windowed, keyboard-operable, one row per visible node.
 *
 * Only the rows inside the scroll window exist in the DOM, so a keystroke on a corpus of thousands
 * touches a few dozen rows. Rows are identical in both view modes except the one control at their
 * right-hand end. The viewport is the one keyboard target, with a roving active row named by
 * `aria-activedescendant`; the row buttons stay out of the tab order.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject
} from 'react';
import type { WireSourceLabel } from '../Contracts';
import {
  IMAGE_BADGE_CAPTIONS,
  LABEL_DATA,
  LABEL_IGNORED,
  describeNodeForTooltip,
  describeReliabilityValue,
  imageStatusOf,
  nodeAcceptsARating,
  nodeAt,
  reliabilityStarGlyphs,
  resolutionAt,
  roundedReliabilityValue,
  type ResolvedLabelTree
} from './LabelTree';
import { RELIABILITY_STAR_COUNT } from './ReliabilityStars';

/**
 * Written inline on every row. Scroll offsets become row indexes by dividing by it, so row content is
 * clipped with an ellipsis rather than allowed to wrap.
 */
export const LABEL_ROW_HEIGHT = 30;

/** Scroll events arrive after paint, so without overscan a fast flick shows empty space for a frame. */
const WINDOW_OVERSCAN_ROWS = 6;
const ROW_INDENT_BASE_PIXELS = 8;
const ROW_INDENT_PER_DEPTH_PIXELS = 16;

export type LabelViewMode = 'data' | 'reliability';

export interface TreeScrollRequest {
  rowPosition: number;
  /** `nearest` for the arrow keys, `center` for a jump that has to show the neighbourhood. */
  alignment:   'nearest' | 'center';
  /** Moves with every request, so asking twice for the same row still scrolls. */
  serial:      number;
}

export interface LabelTreeViewportProps {
  viewportReference:   RefObject<HTMLDivElement | null>;
  resolved:            ResolvedLabelTree;
  visibleRowIndexes:   readonly number[];
  activeRowPosition:   number;
  viewMode:            LabelViewMode;
  expandedPaths:       ReadonlySet<string>;
  /** False while a filter decides what is shown. */
  expansionAdjustable: boolean;
  scrollRequest:       TreeScrollRequest | null;
  accessibleName:      string;
  describedBy:         string;
  onMoveTo(rowPosition: number): void;
  /** A click: activates the row and focuses the tree, without scrolling. */
  onActivate(rowPosition: number): void;
  onToggleExpansion(nodeIndex: number): void;
  onSetLabel(nodeIndex: number, label: WireSourceLabel | null): void;
  onSetReliability(nodeIndex: number, reliability: number | null): void;
  onStepReliability(nodeIndex: number, halfSteps: number): void;
}

interface RowWindow {
  first: number;
  last:  number;
}

export function rowIdOf(nodeIndex: number): string {
  return `label-tree-row-${nodeIndex}`;
}

/** The keyboard handler lives on the viewport, so a focused row button would take the next key. */
function keepFocusOnTheTree(mouseEvent: MouseEvent): void {
  mouseEvent.preventDefault();
}

export function LabelTreeViewport(props: LabelTreeViewportProps) {
  const {
    viewportReference, resolved, visibleRowIndexes, activeRowPosition, viewMode, expandedPaths, expansionAdjustable, scrollRequest,
  } = props;
  const rowCount = visibleRowIndexes.length;
  const rowCountReference = useRef(rowCount);
  rowCountReference.current = rowCount;
  const [rowWindow, setRowWindow] = useState<RowWindow>({ first: 0, last: -1 });

  const measureWindow = useCallback(() => {
    const viewport = viewportReference.current;
    if (!viewport) return;
    const first = Math.max(0, Math.floor(viewport.scrollTop / LABEL_ROW_HEIGHT) - WINDOW_OVERSCAN_ROWS);
    const last = Math.min(rowCountReference.current - 1, Math.ceil((viewport.scrollTop + viewport.clientHeight) / LABEL_ROW_HEIGHT) + WINDOW_OVERSCAN_ROWS);
    setRowWindow((current) => (current.first === first && current.last === last ? current : { first, last }));
  }, [viewportReference]);

  useLayoutEffect(() => {
    measureWindow();
  }, [measureWindow, rowCount]);

  // A viewport that grows fires no scroll event — a taller window, or a first render in a hidden tab at
  // zero height — so the window is recomputed on resize too.
  useEffect(() => {
    const viewport = viewportReference.current;
    if (!viewport || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => measureWindow());
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [measureWindow, viewportReference]);

  // After the render that made the requested row exist.
  useLayoutEffect(() => {
    const viewport = viewportReference.current;
    if (!scrollRequest || !viewport) return;
    const rowTop = scrollRequest.rowPosition * LABEL_ROW_HEIGHT;
    if (scrollRequest.alignment === 'center') {
      viewport.scrollTop = Math.max(0, rowTop - Math.max(0, (viewport.clientHeight - LABEL_ROW_HEIGHT) / 2));
    } else if (rowTop < viewport.scrollTop) {
      viewport.scrollTop = rowTop;
    } else if (rowTop + LABEL_ROW_HEIGHT > viewport.scrollTop + viewport.clientHeight) {
      viewport.scrollTop = rowTop + LABEL_ROW_HEIGHT - viewport.clientHeight;
    }
    measureWindow();
  }, [scrollRequest, measureWindow, viewportReference]);

  const activeNodeIndex = activeRowPosition >= 0 ? visibleRowIndexes[activeRowPosition] : undefined;

  function handleKeyDown(keyEvent: KeyboardEvent<HTMLDivElement>): void {
    if (keyEvent.metaKey || keyEvent.ctrlKey || keyEvent.altKey) return;
    const activeNode = activeNodeIndex === undefined ? null : nodeAt(resolved.tree, activeNodeIndex);
    const isReliability = viewMode === 'reliability';
    const stepFromActive = (offset: number): void => props.onMoveTo(activeRowPosition < 0 ? 0 : activeRowPosition + offset);
    let handled = true;
    switch (keyEvent.key) {
      case 'ArrowDown':
        stepFromActive(1);
        break;
      case 'ArrowUp':
        stepFromActive(-1);
        break;
      case 'Home':
        props.onMoveTo(0);
        break;
      case 'End':
        props.onMoveTo(rowCount - 1);
        break;
      case 'ArrowRight':
        // Expand, or step into an open folder; with a filter live there is no expansion, so it just moves.
        if (expansionAdjustable && activeNode && activeNodeIndex !== undefined && activeNode.isDirectory && !expandedPaths.has(activeNode.relativePath)) {
          props.onToggleExpansion(activeNodeIndex);
        } else stepFromActive(1);
        break;
      case 'ArrowLeft':
        if (expansionAdjustable && activeNode && activeNodeIndex !== undefined && activeNode.isDirectory && expandedPaths.has(activeNode.relativePath)) {
          props.onToggleExpansion(activeNodeIndex);
        } else if (activeNode && activeNode.parentIndex >= 0) {
          const parentPosition = visibleRowIndexes.indexOf(activeNode.parentIndex);
          if (parentPosition >= 0) props.onMoveTo(parentPosition);
        }
        break;
      case ' ':
        if (activeNodeIndex !== undefined) props.onToggleExpansion(activeNodeIndex);
        break;
      // Label keys are inert in Reliability mode and star keys in Data mode, because both edits are silent.
      // An inert key still counts as handled, so it does not scroll the viewport.
      case 'd':
      case 'D':
        if (activeNodeIndex !== undefined && !isReliability) props.onSetLabel(activeNodeIndex, LABEL_DATA);
        break;
      case 'i':
      case 'I':
        if (activeNodeIndex !== undefined && !isReliability) props.onSetLabel(activeNodeIndex, LABEL_IGNORED);
        break;
      case 'u':
      case 'U':
        if (activeNodeIndex !== undefined && !isReliability) props.onSetLabel(activeNodeIndex, null);
        break;
      case '0':
      case '1':
      case '2':
      case '3':
      case '4':
      case '5':
        // 0 is an explicit rating of zero, a decision; Backspace withdraws one.
        if (activeNodeIndex !== undefined && isReliability) props.onSetReliability(activeNodeIndex, Number(keyEvent.key) / RELIABILITY_STAR_COUNT);
        break;
      // `=` is the unshifted `+` on most layouts.
      case '+':
      case '=':
        if (activeNodeIndex !== undefined && isReliability) props.onStepReliability(activeNodeIndex, 1);
        break;
      case '-':
        if (activeNodeIndex !== undefined && isReliability) props.onStepReliability(activeNodeIndex, -1);
        break;
      case 'Backspace':
        if (activeNodeIndex !== undefined && isReliability) props.onSetReliability(activeNodeIndex, null);
        break;
      default:
        handled = false;
    }
    if (handled) keyEvent.preventDefault();
  }

  const rows = [];
  const lastRenderedPosition = Math.min(rowWindow.last, rowCount - 1);
  for (let rowPosition = rowWindow.first; rowPosition <= lastRenderedPosition; rowPosition += 1) {
    const nodeIndex = visibleRowIndexes[rowPosition];
    if (nodeIndex === undefined) continue;
    rows.push(
      <LabelTreeRow
        key={nodeIndex}
        resolved={resolved}
        nodeIndex={nodeIndex}
        rowPosition={rowPosition}
        isActive={rowPosition === activeRowPosition}
        viewMode={viewMode}
        isExpanded={expandedPaths.has(nodeAt(resolved.tree, nodeIndex).relativePath)}
        expansionAdjustable={expansionAdjustable}
        onActivate={props.onActivate}
        onToggleExpansion={props.onToggleExpansion}
        onSetLabel={props.onSetLabel}
        onSetReliability={props.onSetReliability}
      />,
    );
  }
  // A descendant that is not in the DOM is a reference to nothing.
  const activeRowIsRendered = activeNodeIndex !== undefined && activeRowPosition >= rowWindow.first && activeRowPosition <= lastRenderedPosition;

  return (
    <div
      ref={viewportReference}
      className="label-tree-viewport"
      tabIndex={0}
      role="tree"
      aria-label={props.accessibleName}
      aria-describedby={props.describedBy}
      aria-activedescendant={activeRowIsRendered ? rowIdOf(activeNodeIndex) : undefined}
      onScroll={measureWindow}
      onKeyDown={handleKeyDown}
    >
      <div className="label-tree-sizer" role="none" style={{ height: rowCount * LABEL_ROW_HEIGHT }}>{rows}</div>
    </div>
  );
}

interface LabelTreeRowProps {
  resolved:            ResolvedLabelTree;
  nodeIndex:           number;
  rowPosition:         number;
  isActive:            boolean;
  viewMode:            LabelViewMode;
  isExpanded:          boolean;
  expansionAdjustable: boolean;
  onActivate(rowPosition: number): void;
  onToggleExpansion(nodeIndex: number): void;
  onSetLabel(nodeIndex: number, label: WireSourceLabel | null): void;
  onSetReliability(nodeIndex: number, reliability: number | null): void;
}

function LabelTreeRow({
  resolved, nodeIndex, rowPosition, isActive, viewMode, isExpanded, expansionAdjustable, onActivate, onToggleExpansion, onSetLabel, onSetReliability,
}: LabelTreeRowProps) {
  const node = nodeAt(resolved.tree, nodeIndex);
  const resolution = resolutionAt(resolved, nodeIndex);
  const isIgnored = resolution.effectiveLabel === LABEL_IGNORED;
  const imageStatus = imageStatusOf(resolved, nodeIndex);
  const tooltipLines = describeNodeForTooltip(resolved, nodeIndex);
  const hasChildren = node.isDirectory && node.childIndexes.length > 0;
  const explicitLabel = resolved.staged.labels.get(node.relativePath) ?? null;
  const explicitReliability = resolved.staged.reliability.get(node.relativePath);
  const rowClassNames = ['label-row', node.isDirectory ? 'directory' : '', isIgnored ? 'ignored' : '', isActive ? 'active' : ''].filter(Boolean).join(' ');

  function activateThen(action: () => void) {
    return (clickEvent: MouseEvent) => {
      clickEvent.stopPropagation();
      onActivate(rowPosition);
      action();
    };
  }

  return (
    <div
      id={rowIdOf(nodeIndex)}
      className={rowClassNames}
      role="treeitem"
      aria-level={node.depth + 1}
      aria-selected={isActive}
      aria-expanded={hasChildren ? !expansionAdjustable || isExpanded : undefined}
      aria-label={`${node.name}. ${tooltipLines.slice(1).join(' ')}`}
      title={tooltipLines.join('\n')}
      style={{ top: rowPosition * LABEL_ROW_HEIGHT, height: LABEL_ROW_HEIGHT }}
      onClick={() => onActivate(rowPosition)}
      onDoubleClick={(clickEvent) => {
        const target = clickEvent.target as Element;
        if (node.isDirectory && !target.closest('button, .label-twisty')) onToggleExpansion(nodeIndex);
      }}
    >
      <span className="label-row-indent" aria-hidden="true" style={{ width: ROW_INDENT_BASE_PIXELS + node.depth * ROW_INDENT_PER_DEPTH_PIXELS }} />
      {/* With a filter live the twisty still shows the branch open but stops promising a click. */}
      <span
        className={`label-twisty${hasChildren ? '' : ' leaf'}${expansionAdjustable ? '' : ' inert'}`}
        aria-hidden="true"
        onClick={expansionAdjustable && hasChildren ? activateThen(() => onToggleExpansion(nodeIndex)) : undefined}
      >
        {!expansionAdjustable || isExpanded ? '▼' : '▶'}
      </span>
      {/* The icon survives the narrow-screen rule that drops the badges. */}
      <span className={`label-row-icon${node.isImage ? ' image' : ''}${imageStatus === 'undecided' ? ' undecided' : ''}`} aria-hidden="true">
        {node.isDirectory ? '▣' : node.isImage ? '◈' : '▪'}
      </span>
      <span className="label-row-name">{node.name}</span>
      <span className="label-row-spacer" />
      <span className="label-row-badges" aria-hidden="true">
        {explicitLabel ? <span className="label-badge override">override</span> : resolution.labelInheritedFrom ? <span className="label-badge inherited">inherited</span> : null}
        {/* A file the pipeline has never seen, where "no card" would mean something else. */}
        {!node.isDirectory && !node.inManifest ? <span className="label-badge untracked">not synced</span> : null}
        {/* An undecided image cannot have a card, so "no card" would hide the cause. */}
        {!node.isDirectory && node.inManifest && !node.hasCard && resolution.effectiveLabel === LABEL_DATA && !node.isImage
          ? <span className="label-badge nocard">no card</span>
          : null}
        {imageStatus && imageStatus !== 'ignored' ? <span className={`label-badge image ${imageStatus}`}>{IMAGE_BADGE_CAPTIONS[imageStatus]}</span> : null}
      </span>
      {node.isDirectory ? <span className="label-row-meta">{`${resolution.allowedFileCountBeneath} of ${node.fileCountBeneath} allowed`}</span> : null}
      {viewMode === 'reliability' ? (
        // An ignored row gets no rating control: its rating changes nothing until readmitted.
        nodeAcceptsARating(resolved, nodeIndex) ? (
          <StarControl
            effectiveReliability={resolution.effectiveReliability}
            isExact={typeof explicitReliability === 'number'}
            onRate={(reliability, clickEvent) => activateThen(() => onSetReliability(nodeIndex, reliability))(clickEvent)}
          />
        ) : null
      ) : (
        <TriStateControl explicitLabel={explicitLabel} onChoose={(label, clickEvent) => activateThen(() => onSetLabel(nodeIndex, label))(clickEvent)} />
      )}
    </div>
  );
}

const LABEL_CHOICES: readonly { label: WireSourceLabel | null; cssName: string; caption: string }[] = [
  { label: LABEL_DATA, cssName: 'data', caption: 'Data' },
  { label: LABEL_IGNORED, cssName: 'ignored', caption: 'Ignore' },
  { label: null, cssName: 'inherit', caption: 'Inherit' },
];

/** Three buttons rather than a cycling toggle, so "inherit" can be reached directly. */
function TriStateControl({ explicitLabel, onChoose }: { explicitLabel: WireSourceLabel | null; onChoose(label: WireSourceLabel | null, clickEvent: MouseEvent): void }) {
  return (
    <span className="label-tristate">
      {LABEL_CHOICES.map((choice) => (
        <button
          key={choice.cssName}
          type="button"
          tabIndex={-1}
          className={`label-state ${choice.cssName}${explicitLabel === choice.label ? ' on' : ''}`}
          aria-pressed={explicitLabel === choice.label}
          onMouseDown={keepFocusOnTheTree}
          onClick={(clickEvent) => onChoose(choice.label, clickEvent)}
        >
          {choice.caption}
        </button>
      ))}
    </span>
  );
}

/**
 * Five stars, each split into two click targets — left half the half step, right half the whole — with
 * the glyph behind both so a star can be drawn half filled. An exact rating is full strength, an
 * inherited or default one dimmer. The clear is always present, disabled when there is nothing to drop,
 * so the stars never shift under the pointer.
 */
interface StarControlProps {
  effectiveReliability: number;
  isExact:              boolean;
  onRate(reliability: number | null, clickEvent: MouseEvent): void;
}

function StarControl({ effectiveReliability, isExact, onRate }: StarControlProps) {
  const glyphs = Array.from(reliabilityStarGlyphs(effectiveReliability));
  return (
    <span className={`label-stars ${isExact ? 'exact' : 'derived'}`}>
      {glyphs.map((glyph, glyphIndex) => {
        const starPosition = glyphIndex + 1;
        const halves = [
          { cssName: 'left', reliability: roundedReliabilityValue((starPosition - 0.5) / RELIABILITY_STAR_COUNT) },
          { cssName: 'right', reliability: roundedReliabilityValue(starPosition / RELIABILITY_STAR_COUNT) },
        ];
        return (
          <span key={starPosition} className="label-star">
            <span className="label-star-glyph" aria-hidden="true">{glyph}</span>
            {halves.map((half) => (
              <button
                key={half.cssName}
                type="button"
                tabIndex={-1}
                className={`label-star-half ${half.cssName}`}
                title={`Rate ${describeReliabilityValue(half.reliability)}`}
                aria-label={`Rate ${describeReliabilityValue(half.reliability)}`}
                onMouseDown={keepFocusOnTheTree}
                onClick={(clickEvent) => onRate(half.reliability, clickEvent)}
              />
            ))}
          </span>
        );
      })}
      <button
        type="button"
        tabIndex={-1}
        className={`label-star-clear${isExact ? '' : ' inert'}`}
        disabled={!isExact}
        title={isExact ? 'Drop this rating, so the row inherits again' : 'No rating of its own to drop'}
        aria-label="Drop this rating"
        onMouseDown={keepFocusOnTheTree}
        onClick={(clickEvent) => onRate(null, clickEvent)}
      >
        ×
      </button>
    </span>
  );
}
