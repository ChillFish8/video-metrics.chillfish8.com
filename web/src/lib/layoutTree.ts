import type { DropZoneDirection, EditorPaneState, LayoutLeafNode, LayoutNode, PaneOrientation } from './types';

export const MIN_SPLIT_RATIO = 0.15;
export const MAX_SPLIT_RATIO = 0.85;
export const DROP_EDGE_THRESHOLD = 0.28;
export const DEFAULT_ROW_HEIGHT_PX = 460;
export const MIN_ROW_HEIGHT_PX = 260;
export const MAX_ROW_HEIGHT_PX = 2400;
export const MIN_VERTICAL_ROW_HEIGHT = DEFAULT_ROW_HEIGHT_PX;
export const SPLIT_GUTTER_PX = 10;

export function clampRowHeight(heightPx: number): number {
  if (!Number.isFinite(heightPx)) {
    return DEFAULT_ROW_HEIGHT_PX;
  }

  return Math.max(MIN_ROW_HEIGHT_PX, Math.min(MAX_ROW_HEIGHT_PX, Math.round(heightPx)));
}

export function getLayoutNodeRowKey(node: LayoutNode): string {
  return node.kind === 'leaf' ? node.paneId : node.id;
}

export function resolveRowHeight(rowKey: string, rowHeights?: Readonly<Record<string, number>>): number {
  const custom = rowHeights?.[rowKey];
  if (custom === undefined) {
    return DEFAULT_ROW_HEIGHT_PX;
  }

  return clampRowHeight(custom);
}

export function collectVerticalChildren(node: LayoutNode): LayoutNode[] {
  if (node.kind === 'split' && node.orientation === 'vertical') {
    return [...collectVerticalChildren(node.first), ...collectVerticalChildren(node.second)];
  }

  return [node];
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) {
    return 0.5;
  }

  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, ratio));
}

export function createLeafNode(paneId: string): LayoutLeafNode {
  return { kind: 'leaf', paneId };
}

export function collectLeafPaneIds(node: LayoutNode | null): string[] {
  if (node === null) {
    return [];
  }

  if (node.kind === 'leaf') {
    return [node.paneId];
  }

  return [...collectLeafPaneIds(node.first), ...collectLeafPaneIds(node.second)];
}

export function countLeaves(node: LayoutNode | null): number {
  if (node === null) {
    return 0;
  }

  if (node.kind === 'leaf') {
    return 1;
  }

  return countLeaves(node.first) + countLeaves(node.second);
}

export function countVerticalRows(node: LayoutNode | null): number {
  if (node === null) {
    return 0;
  }

  if (node.kind === 'leaf') {
    return 1;
  }

  const firstRows = countVerticalRows(node.first);
  const secondRows = countVerticalRows(node.second);
  if (node.orientation === 'vertical') {
    return firstRows + secondRows;
  }

  return Math.max(firstRows, secondRows);
}

export function computeVerticalChildHeight(child: LayoutNode, rowHeights?: Readonly<Record<string, number>>): number {
  const ownHeight = resolveRowHeight(getLayoutNodeRowKey(child), rowHeights);
  if (child.kind === 'leaf' || countVerticalRows(child) <= 1) {
    return ownHeight;
  }

  return Math.max(ownHeight, computeMinLayoutHeight(child, rowHeights));
}

export function computeMinLayoutHeight(node: LayoutNode | null, rowHeights?: Readonly<Record<string, number>>): number {
  if (node === null) {
    return 0;
  }

  if (node.kind === 'leaf') {
    return resolveRowHeight(node.paneId, rowHeights);
  }

  if (node.orientation === 'vertical') {
    const children = collectVerticalChildren(node);
    const totalRowsHeight = children.reduce((sum, child) => sum + computeVerticalChildHeight(child, rowHeights), 0);
    return totalRowsHeight + Math.max(children.length - 1, 0) * SPLIT_GUTTER_PX;
  }

  return Math.max(computeMinLayoutHeight(node.first, rowHeights), computeMinLayoutHeight(node.second, rowHeights));
}

export function appendLeafToBottom(node: LayoutNode | null, newPaneId: string, splitId: string): LayoutNode {
  const bottomLeaf = createLeafNode(newPaneId);
  if (node === null) {
    return bottomLeaf;
  }

  const existingRows = countVerticalRows(node);
  const ratio = clampSplitRatio(existingRows / (existingRows + 1));

  return {
    kind: 'split',
    id: splitId,
    orientation: 'vertical',
    ratio,
    first: node,
    second: bottomLeaf,
  };
}

export function appendLeafToSide(
  node: LayoutNode | null,
  newPaneId: string,
  side: 'left' | 'right',
  splitId: string,
): LayoutNode {
  const sideLeaf = createLeafNode(newPaneId);
  if (node === null) {
    return sideLeaf;
  }

  const existingColumns = countAlongAxis(node, 'horizontal');
  const ratio =
    side === 'left'
      ? clampSplitRatio(1 / (existingColumns + 1))
      : clampSplitRatio(existingColumns / (existingColumns + 1));

  return {
    kind: 'split',
    id: splitId,
    orientation: 'horizontal',
    ratio,
    first: side === 'left' ? sideLeaf : node,
    second: side === 'left' ? node : sideLeaf,
  };
}

export function findLeaf(node: LayoutNode | null, paneId: string): boolean {
  if (node === null) {
    return false;
  }

  if (node.kind === 'leaf') {
    return node.paneId === paneId;
  }

  return findLeaf(node.first, paneId) || findLeaf(node.second, paneId);
}

export function splitLeafInTree(
  node: LayoutNode,
  targetPaneId: string,
  newPaneId: string,
  orientation: PaneOrientation,
  position: 'before' | 'after',
  splitId: string,
): LayoutNode {
  if (node.kind === 'leaf') {
    if (node.paneId !== targetPaneId) {
      return node;
    }

    const newLeaf = createLeafNode(newPaneId);
    const first = position === 'before' ? newLeaf : node;
    const second = position === 'before' ? node : newLeaf;

    return {
      kind: 'split',
      id: splitId,
      orientation,
      ratio: 0.5,
      first,
      second,
    };
  }

  const nextFirst = splitLeafInTree(node.first, targetPaneId, newPaneId, orientation, position, splitId);
  if (nextFirst !== node.first) {
    return {
      ...node,
      first: nextFirst,
    };
  }

  const nextSecond = splitLeafInTree(node.second, targetPaneId, newPaneId, orientation, position, splitId);
  if (nextSecond !== node.second) {
    return {
      ...node,
      second: nextSecond,
    };
  }

  return node;
}

export function removeLeafFromTree(node: LayoutNode | null, paneId: string): LayoutNode | null {
  if (node === null) {
    return null;
  }

  if (node.kind === 'leaf') {
    return node.paneId === paneId ? null : node;
  }

  const nextFirst = removeLeafFromTree(node.first, paneId);
  const nextSecond = removeLeafFromTree(node.second, paneId);

  if (nextFirst === null) {
    return nextSecond;
  }

  if (nextSecond === null) {
    return nextFirst;
  }

  if (nextFirst === node.first && nextSecond === node.second) {
    return node;
  }

  return {
    ...node,
    first: nextFirst,
    second: nextSecond,
  };
}

export function updateSplitRatio(node: LayoutNode | null, splitId: string, ratio: number): LayoutNode | null {
  if (node === null || node.kind === 'leaf') {
    return node;
  }

  if (node.id === splitId) {
    const clamped = clampSplitRatio(ratio);
    if (clamped === node.ratio) {
      return node;
    }

    return {
      ...node,
      ratio: clamped,
    };
  }

  const nextFirst = updateSplitRatio(node.first, splitId, ratio);
  const nextSecond = updateSplitRatio(node.second, splitId, ratio);

  if (nextFirst === node.first && nextSecond === node.second) {
    return node;
  }

  return {
    ...node,
    first: nextFirst ?? node.first,
    second: nextSecond ?? node.second,
  };
}

function countAlongAxis(node: LayoutNode, orientation: PaneOrientation): number {
  if (node.kind === 'leaf' || node.orientation !== orientation) {
    return 1;
  }

  return countAlongAxis(node.first, orientation) + countAlongAxis(node.second, orientation);
}

export function equalizeSplitRatios(node: LayoutNode | null): LayoutNode | null {
  if (node === null || node.kind === 'leaf') {
    return node;
  }

  const first = equalizeSplitRatios(node.first) ?? node.first;
  const second = equalizeSplitRatios(node.second) ?? node.second;
  const firstCount = countAlongAxis(first, node.orientation);
  const secondCount = countAlongAxis(second, node.orientation);
  const ratio = clampSplitRatio(firstCount / (firstCount + secondCount));

  return {
    ...node,
    ratio,
    first,
    second,
  };
}

export function buildBalancedSplitTree(
  paneIds: string[],
  orientation: PaneOrientation,
  createSplitId: () => string,
): LayoutNode | null {
  if (paneIds.length === 0) {
    return null;
  }

  if (paneIds.length === 1) {
    return createLeafNode(paneIds[0]);
  }

  const mid = Math.floor(paneIds.length / 2);
  const first = buildBalancedSplitTree(paneIds.slice(0, mid), orientation, createSplitId);
  const second = buildBalancedSplitTree(paneIds.slice(mid), orientation, createSplitId);

  if (first === null) {
    return second;
  }

  if (second === null) {
    return first;
  }

  return {
    kind: 'split',
    id: createSplitId(),
    orientation,
    ratio: clampSplitRatio(mid / paneIds.length),
    first,
    second,
  };
}

export function getRootOrientation(node: LayoutNode | null, fallback: PaneOrientation): PaneOrientation {
  if (node !== null && node.kind === 'split') {
    return node.orientation;
  }

  return fallback;
}

function allSplitsMatchOrientation(node: LayoutNode, orientation: PaneOrientation): boolean {
  if (node.kind === 'leaf') {
    return true;
  }

  if (node.orientation !== orientation) {
    return false;
  }

  return allSplitsMatchOrientation(node.first, orientation) && allSplitsMatchOrientation(node.second, orientation);
}

export function isUniformOrientation(node: LayoutNode | null, orientation: PaneOrientation): boolean {
  if (node === null || node.kind !== 'split') {
    return false;
  }

  return allSplitsMatchOrientation(node, orientation);
}

export function resolveDropZone(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  allowSplit: boolean,
): DropZoneDirection {
  if (!allowSplit || rect.width <= 0 || rect.height <= 0) {
    return 'center';
  }

  const normalizedX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const normalizedY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));

  const distanceLeft = normalizedX;
  const distanceRight = 1 - normalizedX;
  const distanceTop = normalizedY;
  const distanceBottom = 1 - normalizedY;
  const minEdge = Math.min(distanceLeft, distanceRight, distanceTop, distanceBottom);

  if (minEdge > DROP_EDGE_THRESHOLD) {
    return 'center';
  }

  if (distanceLeft === minEdge) {
    return 'left';
  }

  if (distanceRight === minEdge) {
    return 'right';
  }

  if (distanceTop === minEdge) {
    return 'top';
  }

  return 'bottom';
}

export interface PaneLayoutMutationResult {
  layoutTree: LayoutNode | null;
  panes: EditorPaneState[];
  paneOrientation: PaneOrientation;
  activePaneId: string | null;
}

function collectOrderedPanes(nextTree: LayoutNode | null, paneMap: Map<string, EditorPaneState>): EditorPaneState[] {
  return collectLeafPaneIds(nextTree)
    .map((id) => paneMap.get(id))
    .filter((pane): pane is EditorPaneState => pane !== undefined);
}

export function moveTabBetweenPanes(params: {
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  paneOrientation: PaneOrientation;
  fromPaneId: string;
  tabId: string;
  toPaneId: string;
  toIndex?: number;
}): PaneLayoutMutationResult | null {
  const { panes, layoutTree, paneOrientation, fromPaneId, tabId, toPaneId, toIndex } = params;
  if (fromPaneId === toPaneId) return null;

  const sourcePane = panes.find((pane) => pane.id === fromPaneId);
  const destPane = panes.find((pane) => pane.id === toPaneId);
  if (!sourcePane || !destPane) return null;

  const tabIndex = sourcePane.tabs.findIndex((tab) => tab.id === tabId);
  if (tabIndex === -1) return null;

  const movedTab = sourcePane.tabs[tabIndex];
  const remainingSourceTabs = sourcePane.tabs.filter((tab) => tab.id !== tabId);
  const destTabs = destPane.tabs.slice();
  const insertAt =
    toIndex !== undefined ? Math.max(0, Math.min(destTabs.length, Math.trunc(toIndex))) : destTabs.length;
  destTabs.splice(insertAt, 0, movedTab);

  const paneMap = new Map<string, EditorPaneState>();
  for (const pane of panes) {
    if (pane.id === fromPaneId) {
      const nextSourceActive =
        pane.activeTabId === tabId
          ? (remainingSourceTabs[Math.min(tabIndex, remainingSourceTabs.length - 1)]?.id ?? null)
          : pane.activeTabId;
      paneMap.set(pane.id, { ...pane, tabs: remainingSourceTabs, activeTabId: nextSourceActive });
    } else if (pane.id === toPaneId) {
      paneMap.set(pane.id, { ...pane, tabs: destTabs, activeTabId: movedTab.id });
    } else {
      paneMap.set(pane.id, pane);
    }
  }

  let nextTree = layoutTree;
  if (remainingSourceTabs.length === 0 && panes.length > 1) {
    paneMap.delete(fromPaneId);
    nextTree = removeLeafFromTree(nextTree, fromPaneId);
  }

  return {
    layoutTree: nextTree,
    panes: collectOrderedPanes(nextTree, paneMap),
    paneOrientation: getRootOrientation(nextTree, paneOrientation),
    activePaneId: toPaneId,
  };
}

export function dockTabInLayout(params: {
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  fromPaneId: string;
  tabId: string;
  targetPaneId: string;
  direction: Exclude<DropZoneDirection, 'center'>;
  maxPanes: number;
  createPaneId: () => string;
  createSplitId: () => string;
}): PaneLayoutMutationResult | 'fallback-move' | null {
  const { panes, layoutTree, fromPaneId, tabId, targetPaneId, direction, maxPanes, createPaneId, createSplitId } =
    params;
  const sourcePane = panes.find((pane) => pane.id === fromPaneId);
  const targetPane = panes.find((pane) => pane.id === targetPaneId);
  if (!sourcePane || !targetPane) return null;

  const tabIndex = sourcePane.tabs.findIndex((tab) => tab.id === tabId);
  if (tabIndex === -1) return null;
  if (fromPaneId === targetPaneId && sourcePane.tabs.length <= 1) return null;

  const willPruneSource = sourcePane.tabs.length === 1;
  if (!willPruneSource && panes.length >= maxPanes) {
    return fromPaneId !== targetPaneId ? 'fallback-move' : null;
  }

  const movedTab = sourcePane.tabs[tabIndex];
  const remainingSourceTabs = sourcePane.tabs.filter((tab) => tab.id !== tabId);
  const nextSourceActive =
    sourcePane.activeTabId === tabId
      ? (remainingSourceTabs[Math.min(tabIndex, remainingSourceTabs.length - 1)]?.id ?? null)
      : sourcePane.activeTabId;

  const newPane: EditorPaneState = { id: createPaneId(), tabs: [movedTab], activeTabId: movedTab.id };
  const orientation: PaneOrientation = direction === 'left' || direction === 'right' ? 'horizontal' : 'vertical';
  const position: 'before' | 'after' = direction === 'left' || direction === 'top' ? 'before' : 'after';

  const baseTree = layoutTree ?? createLeafNode(targetPaneId);
  let nextTree: LayoutNode | null = splitLeafInTree(
    baseTree,
    targetPaneId,
    newPane.id,
    orientation,
    position,
    createSplitId(),
  );

  const paneMap = new Map(panes.map((pane) => [pane.id, pane]));
  paneMap.set(newPane.id, newPane);
  if (willPruneSource) {
    paneMap.delete(fromPaneId);
    nextTree = removeLeafFromTree(nextTree, fromPaneId);
  } else {
    paneMap.set(fromPaneId, { ...sourcePane, tabs: remainingSourceTabs, activeTabId: nextSourceActive });
  }

  return {
    layoutTree: nextTree,
    panes: collectOrderedPanes(nextTree, paneMap),
    paneOrientation: getRootOrientation(nextTree, orientation),
    activePaneId: newPane.id,
  };
}

export function dockTabAtRootEdge(params: {
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  sourcePaneId: string;
  tabId: string;
  edge: 'bottom' | 'left' | 'right';
  maxPanes: number;
  createPaneId: () => string;
  createSplitId: () => string;
}): PaneLayoutMutationResult | null {
  const { panes, layoutTree, sourcePaneId, tabId, edge, maxPanes, createPaneId, createSplitId } = params;
  const sourcePane = panes.find((pane) => pane.id === sourcePaneId);
  if (!sourcePane) return null;

  const tabIndex = sourcePane.tabs.findIndex((tab) => tab.id === tabId);
  if (tabIndex === -1) return null;

  const willPruneSource = sourcePane.tabs.length === 1;
  if (willPruneSource && panes.length <= 1) return null;
  if (!willPruneSource && panes.length >= maxPanes) return null;

  const movedTab = sourcePane.tabs[tabIndex];
  const remainingSourceTabs = sourcePane.tabs.filter((tab) => tab.id !== tabId);
  const nextSourceActive =
    sourcePane.activeTabId === tabId
      ? (remainingSourceTabs[Math.min(tabIndex, remainingSourceTabs.length - 1)]?.id ?? null)
      : sourcePane.activeTabId;

  const newPane: EditorPaneState = { id: createPaneId(), tabs: [movedTab], activeTabId: movedTab.id };
  const paneMap = new Map(panes.map((pane) => [pane.id, pane]));
  paneMap.set(newPane.id, newPane);

  const fallbackOrientation: PaneOrientation = edge === 'bottom' ? 'vertical' : 'horizontal';
  let baseTree = layoutTree ?? createLeafNode(sourcePaneId);
  if (willPruneSource) {
    paneMap.delete(sourcePaneId);
    const prunedTree = removeLeafFromTree(baseTree, sourcePaneId);
    if (prunedTree === null) {
      const leafTree = createLeafNode(newPane.id);
      return {
        layoutTree: leafTree,
        panes: collectOrderedPanes(leafTree, paneMap),
        paneOrientation: getRootOrientation(leafTree, fallbackOrientation),
        activePaneId: newPane.id,
      };
    }
    baseTree = prunedTree;
  } else {
    paneMap.set(sourcePaneId, { ...sourcePane, tabs: remainingSourceTabs, activeTabId: nextSourceActive });
  }

  const nextTree =
    edge === 'bottom'
      ? appendLeafToBottom(baseTree, newPane.id, createSplitId())
      : appendLeafToSide(baseTree, newPane.id, edge, createSplitId());

  return {
    layoutTree: nextTree,
    panes: collectOrderedPanes(nextTree, paneMap),
    paneOrientation: getRootOrientation(nextTree, fallbackOrientation),
    activePaneId: newPane.id,
  };
}

export function closeTabInLayout(params: {
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  paneOrientation: PaneOrientation;
  activePaneId: string | null;
  paneId: string;
  tabId: string;
}): PaneLayoutMutationResult | null {
  const { panes, layoutTree, paneOrientation, activePaneId, paneId, tabId } = params;
  const paneIndex = panes.findIndex((entry) => entry.id === paneId);
  if (paneIndex === -1) return null;

  const pane = panes[paneIndex];
  const tabIndex = pane.tabs.findIndex((tab) => tab.id === tabId);
  if (tabIndex === -1) return null;

  const remainingTabs = pane.tabs.filter((tab) => tab.id !== tabId);
  if (remainingTabs.length === 0 && panes.length > 1) {
    const paneMap = new Map(panes.filter((entry) => entry.id !== paneId).map((entry) => [entry.id, entry]));
    const nextTree = removeLeafFromTree(layoutTree, paneId);
    const nextPanes = collectOrderedPanes(nextTree, paneMap);
    return {
      layoutTree: nextTree,
      panes: nextPanes,
      paneOrientation: getRootOrientation(nextTree, paneOrientation),
      activePaneId:
        activePaneId === paneId ? (nextPanes[Math.min(paneIndex, nextPanes.length - 1)]?.id ?? null) : activePaneId,
    };
  }

  const nextActiveTabId =
    pane.activeTabId === tabId
      ? remainingTabs.length === 0
        ? null
        : remainingTabs[Math.min(tabIndex, remainingTabs.length - 1)].id
      : pane.activeTabId;

  return {
    layoutTree,
    panes: panes.map((entry) =>
      entry.id === paneId ? { ...entry, tabs: remainingTabs, activeTabId: nextActiveTabId } : entry,
    ),
    paneOrientation,
    activePaneId,
  };
}

export function dockPaneInLayout(params: {
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  paneOrientation: PaneOrientation;
  sourcePaneId: string;
  targetPaneId: string;
  direction: DropZoneDirection;
  createSplitId: () => string;
}): PaneLayoutMutationResult | null {
  const { panes, layoutTree, paneOrientation, sourcePaneId, targetPaneId, direction, createSplitId } = params;
  if (sourcePaneId === targetPaneId || panes.length <= 1) {
    return null;
  }

  const sourcePane = panes.find((pane) => pane.id === sourcePaneId);
  const targetPane = panes.find((pane) => pane.id === targetPaneId);
  if (!sourcePane || !targetPane) {
    return null;
  }

  const baseTree = layoutTree ?? createLeafNode(targetPaneId);
  const prunedTree = removeLeafFromTree(baseTree, sourcePaneId);
  if (prunedTree === null) {
    return null;
  }

  const paneMap = new Map(panes.map((pane) => [pane.id, pane]));

  if (direction === 'center') {
    const mergedTabs = [...targetPane.tabs, ...sourcePane.tabs];
    const nextActiveTabId =
      sourcePane.activeTabId ?? sourcePane.tabs[0]?.id ?? targetPane.activeTabId ?? mergedTabs[0]?.id ?? null;
    paneMap.delete(sourcePaneId);
    paneMap.set(targetPaneId, { ...targetPane, tabs: mergedTabs, activeTabId: nextActiveTabId });

    return {
      layoutTree: prunedTree,
      panes: collectOrderedPanes(prunedTree, paneMap),
      paneOrientation: getRootOrientation(prunedTree, paneOrientation),
      activePaneId: targetPaneId,
    };
  }

  const orientation: PaneOrientation = direction === 'left' || direction === 'right' ? 'horizontal' : 'vertical';
  const position: 'before' | 'after' = direction === 'left' || direction === 'top' ? 'before' : 'after';
  const nextTree = splitLeafInTree(prunedTree, targetPaneId, sourcePaneId, orientation, position, createSplitId());

  return {
    layoutTree: nextTree,
    panes: collectOrderedPanes(nextTree, paneMap),
    paneOrientation: getRootOrientation(nextTree, orientation),
    activePaneId: sourcePaneId,
  };
}

export function dockPaneAtRootEdge(params: {
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  sourcePaneId: string;
  edge: 'bottom' | 'left' | 'right';
  createSplitId: () => string;
}): PaneLayoutMutationResult | null {
  const { panes, layoutTree, sourcePaneId, edge, createSplitId } = params;
  if (panes.length <= 1) {
    return null;
  }

  const sourcePane = panes.find((pane) => pane.id === sourcePaneId);
  if (!sourcePane) {
    return null;
  }

  const baseTree = layoutTree ?? createLeafNode(sourcePaneId);
  const prunedTree = removeLeafFromTree(baseTree, sourcePaneId);
  if (prunedTree === null) {
    return null;
  }

  const nextTree =
    edge === 'bottom'
      ? appendLeafToBottom(prunedTree, sourcePaneId, createSplitId())
      : appendLeafToSide(prunedTree, sourcePaneId, edge, createSplitId());
  const fallbackOrientation: PaneOrientation = edge === 'bottom' ? 'vertical' : 'horizontal';
  const paneMap = new Map(panes.map((pane) => [pane.id, pane]));

  return {
    layoutTree: nextTree,
    panes: collectOrderedPanes(nextTree, paneMap),
    paneOrientation: getRootOrientation(nextTree, fallbackOrientation),
    activePaneId: sourcePaneId,
  };
}

export function mergeAllPanesIntoSingle(
  panes: readonly EditorPaneState[],
  activePane: EditorPaneState | null,
): { layoutTree: LayoutNode; panes: EditorPaneState[]; activePaneId: string } | null {
  if (panes.length <= 1) {
    return null;
  }

  const anchorPane = activePane ?? panes[0];
  const allTabs = panes.flatMap((pane) => pane.tabs);
  const activeTabStillExists = allTabs.some((tab) => tab.id === anchorPane.activeTabId);
  const mergedPane: EditorPaneState = {
    id: anchorPane.id,
    tabs: allTabs,
    activeTabId: activeTabStillExists ? anchorPane.activeTabId : (allTabs[0]?.id ?? null),
  };

  return {
    layoutTree: createLeafNode(mergedPane.id),
    panes: [mergedPane],
    activePaneId: mergedPane.id,
  };
}

export function splitPaneInLayout(params: {
  panes: readonly EditorPaneState[];
  layoutTree: LayoutNode | null;
  paneId: string;
  orientation: PaneOrientation;
  maxPanes: number;
  createPaneId: () => string;
  createSplitId: () => string;
  createFallbackTab: (sourcePane: EditorPaneState) => EditorPaneState['tabs'][number] | null;
}): (PaneLayoutMutationResult & { newPane: EditorPaneState }) | null {
  const { panes, layoutTree, paneId, orientation, maxPanes, createPaneId, createSplitId, createFallbackTab } = params;
  if (panes.length >= maxPanes) return null;

  const sourcePane = panes.find((pane) => pane.id === paneId);
  if (!sourcePane) return null;

  let updatedSourcePane = sourcePane;
  const newPaneTabs: EditorPaneState['tabs'] = [];

  if (sourcePane.tabs.length > 1) {
    const activeIdx = Math.max(
      0,
      sourcePane.tabs.findIndex((tab) => tab.id === sourcePane.activeTabId),
    );
    const movedTab = sourcePane.tabs[activeIdx];
    const remaining = sourcePane.tabs.filter((tab) => tab.id !== movedTab.id);
    const nextSourceActive = remaining[Math.min(activeIdx, remaining.length - 1)]?.id ?? null;

    updatedSourcePane = { ...sourcePane, tabs: remaining, activeTabId: nextSourceActive };
    newPaneTabs.push(movedTab);
  } else {
    const fallbackTab = createFallbackTab(sourcePane);
    if (fallbackTab !== null) {
      newPaneTabs.push(fallbackTab);
    }
  }

  const newPane: EditorPaneState = {
    id: createPaneId(),
    tabs: newPaneTabs,
    activeTabId: newPaneTabs[0]?.id ?? null,
  };

  const baseTree = layoutTree ?? createLeafNode(paneId);
  const nextTree = splitLeafInTree(baseTree, paneId, newPane.id, orientation, 'after', createSplitId());
  const paneMap = new Map(panes.map((pane) => [pane.id, pane]));
  paneMap.set(sourcePane.id, updatedSourcePane);
  paneMap.set(newPane.id, newPane);

  return {
    layoutTree: nextTree,
    panes: collectOrderedPanes(nextTree, paneMap),
    paneOrientation: orientation,
    activePaneId: newPane.id,
    newPane,
  };
}
