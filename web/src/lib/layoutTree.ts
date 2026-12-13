import type { DropZoneDirection, LayoutLeafNode, LayoutNode, PaneOrientation } from './types';

export const MIN_SPLIT_RATIO = 0.15;
export const MAX_SPLIT_RATIO = 0.85;
export const DROP_EDGE_THRESHOLD = 0.28;
export const MIN_VERTICAL_ROW_HEIGHT = 440;
export const SPLIT_GUTTER_PX = 10;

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

export function computeMinLayoutHeight(node: LayoutNode | null): number {
  const rowCount = countVerticalRows(node);
  if (rowCount <= 0) {
    return 0;
  }

  return rowCount * MIN_VERTICAL_ROW_HEIGHT + (rowCount - 1) * SPLIT_GUTTER_PX;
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
