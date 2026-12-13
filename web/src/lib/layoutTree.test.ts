import { describe, expect, it } from 'vitest';

import {
  appendLeafToBottom,
  appendLeafToSide,
  buildBalancedSplitTree,
  clampRowHeight,
  clampSplitRatio,
  collectLeafPaneIds,
  collectVerticalChildren,
  computeMinLayoutHeight,
  countLeaves,
  countVerticalRows,
  createLeafNode,
  DEFAULT_ROW_HEIGHT_PX,
  dockPaneAtRootEdge,
  dockPaneInLayout,
  equalizeSplitRatios,
  findLeaf,
  getLayoutNodeRowKey,
  getRootOrientation,
  isUniformOrientation,
  MAX_ROW_HEIGHT_PX,
  MAX_SPLIT_RATIO,
  MIN_ROW_HEIGHT_PX,
  MIN_SPLIT_RATIO,
  MIN_VERTICAL_ROW_HEIGHT,
  removeLeafFromTree,
  resolveDropZone,
  resolveRowHeight,
  SPLIT_GUTTER_PX,
  splitLeafInTree,
  updateSplitRatio,
} from './layoutTree';
import type { EditorPaneState, LayoutSplitNode } from './types';

function makeSplitIdGenerator(): () => string {
  let nextId = 1;
  return () => {
    const id = `split-${nextId}`;
    nextId += 1;
    return id;
  };
}

describe('layoutTree', () => {
  it('splits leaves before and after across horizontal and vertical axes to build nested H+V trees', () => {
    const root = createLeafNode('pane-1');
    const horizontal = splitLeafInTree(root, 'pane-1', 'pane-2', 'horizontal', 'after', 'split-1');
    const nested = splitLeafInTree(horizontal, 'pane-2', 'pane-3', 'vertical', 'before', 'split-2');

    expect(collectLeafPaneIds(nested)).toEqual(['pane-1', 'pane-3', 'pane-2']);
    expect(countLeaves(nested)).toBe(3);
    expect(findLeaf(nested, 'pane-3')).toBe(true);
    expect(findLeaf(nested, 'pane-missing')).toBe(false);
    expect(getRootOrientation(nested, 'vertical')).toBe('horizontal');
    expect(isUniformOrientation(nested, 'horizontal')).toBe(false);
    expect(isUniformOrientation(nested, 'vertical')).toBe(false);

    const outer = nested as LayoutSplitNode;
    expect(outer.kind).toBe('split');
    expect(outer.orientation).toBe('horizontal');
    expect(outer.first).toEqual({ kind: 'leaf', paneId: 'pane-1' });

    const inner = outer.second as LayoutSplitNode;
    expect(inner.kind).toBe('split');
    expect(inner.orientation).toBe('vertical');
    expect(inner.first).toEqual({ kind: 'leaf', paneId: 'pane-3' });
    expect(inner.second).toEqual({ kind: 'leaf', paneId: 'pane-2' });
  });

  it('collapses parent splits cleanly when removing leaves at nested and root levels', () => {
    const root = createLeafNode('pane-1');
    const horizontal = splitLeafInTree(root, 'pane-1', 'pane-2', 'horizontal', 'after', 'split-1');
    const nested = splitLeafInTree(horizontal, 'pane-2', 'pane-3', 'vertical', 'after', 'split-2');

    const afterRemoveNested = removeLeafFromTree(nested, 'pane-3');
    expect(afterRemoveNested).toEqual({
      kind: 'split',
      id: 'split-1',
      orientation: 'horizontal',
      ratio: 0.5,
      first: { kind: 'leaf', paneId: 'pane-1' },
      second: { kind: 'leaf', paneId: 'pane-2' },
    });

    const afterRemoveRootChild = removeLeafFromTree(afterRemoveNested, 'pane-1');
    expect(afterRemoveRootChild).toEqual({ kind: 'leaf', paneId: 'pane-2' });

    const afterRemoveSoleLeaf = removeLeafFromTree(afterRemoveRootChild, 'pane-2');
    expect(afterRemoveSoleLeaf).toBeNull();
  });

  it('clamps split ratios between MIN_SPLIT_RATIO and MAX_SPLIT_RATIO', () => {
    expect(clampSplitRatio(0.01)).toBe(MIN_SPLIT_RATIO);
    expect(clampSplitRatio(0.99)).toBe(MAX_SPLIT_RATIO);
    expect(clampSplitRatio(Number.NaN)).toBe(0.5);

    const tree = splitLeafInTree(createLeafNode('pane-1'), 'pane-1', 'pane-2', 'horizontal', 'after', 'split-1');
    const tooSmall = updateSplitRatio(tree, 'split-1', 0.05) as LayoutSplitNode;
    expect(tooSmall.ratio).toBe(MIN_SPLIT_RATIO);

    const tooLarge = updateSplitRatio(tooSmall, 'split-1', 0.95) as LayoutSplitNode;
    expect(tooLarge.ratio).toBe(MAX_SPLIT_RATIO);

    const valid = updateSplitRatio(tooLarge, 'split-1', 0.35) as LayoutSplitNode;
    expect(valid.ratio).toBeCloseTo(0.35, 6);
  });

  it('equalizes split ratios for 3-way chains, 2x2 grids, and nested H+V splits', () => {
    // 3-way horizontal chain: pane-1 | (pane-2 | pane-3) -> 1/3 and 1/2.
    let chain = splitLeafInTree(createLeafNode('pane-1'), 'pane-1', 'pane-2', 'horizontal', 'after', 'split-1');
    chain = splitLeafInTree(chain, 'pane-2', 'pane-3', 'horizontal', 'after', 'split-2');
    chain = updateSplitRatio(chain, 'split-1', 0.7)!;
    chain = updateSplitRatio(chain, 'split-2', 0.2)!;

    const equalizedChain = equalizeSplitRatios(chain) as LayoutSplitNode;
    expect(equalizedChain.ratio).toBeCloseTo(1 / 3, 6);
    expect((equalizedChain.second as LayoutSplitNode).ratio).toBeCloseTo(0.5, 6);

    // 2x2 grid -> all 0.5.
    let grid = splitLeafInTree(createLeafNode('pane-1'), 'pane-1', 'pane-2', 'horizontal', 'after', 'split-root');
    grid = splitLeafInTree(grid, 'pane-1', 'pane-3', 'vertical', 'after', 'split-left');
    grid = splitLeafInTree(grid, 'pane-2', 'pane-4', 'vertical', 'after', 'split-right');
    grid = updateSplitRatio(grid, 'split-root', 0.72)!;
    grid = updateSplitRatio(grid, 'split-left', 0.25)!;
    grid = updateSplitRatio(grid, 'split-right', 0.8)!;

    const equalizedGrid = equalizeSplitRatios(grid) as LayoutSplitNode;
    expect(equalizedGrid.ratio).toBeCloseTo(0.5, 6);
    expect((equalizedGrid.first as LayoutSplitNode).ratio).toBeCloseTo(0.5, 6);
    expect((equalizedGrid.second as LayoutSplitNode).ratio).toBeCloseTo(0.5, 6);

    // Left pane + right stacked pair -> outer 0.5, inner 0.5.
    let mixed = splitLeafInTree(createLeafNode('pane-1'), 'pane-1', 'pane-2', 'horizontal', 'after', 'split-h');
    mixed = splitLeafInTree(mixed, 'pane-2', 'pane-3', 'vertical', 'after', 'split-v');
    mixed = updateSplitRatio(mixed, 'split-h', 0.25)!;
    mixed = updateSplitRatio(mixed, 'split-v', 0.75)!;

    const equalizedMixed = equalizeSplitRatios(mixed) as LayoutSplitNode;
    expect(equalizedMixed.ratio).toBeCloseTo(0.5, 6);
    expect((equalizedMixed.second as LayoutSplitNode).ratio).toBeCloseTo(0.5, 6);
  });

  it('builds balanced split trees for 0, 1, 2, 3, and 4 panes preserving order and ratios', () => {
    const nextId = makeSplitIdGenerator();

    expect(buildBalancedSplitTree([], 'horizontal', nextId)).toBeNull();
    expect(buildBalancedSplitTree(['p1'], 'horizontal', nextId)).toEqual({ kind: 'leaf', paneId: 'p1' });

    const two = buildBalancedSplitTree(['p1', 'p2'], 'vertical', nextId) as LayoutSplitNode;
    expect(collectLeafPaneIds(two)).toEqual(['p1', 'p2']);
    expect(two.ratio).toBeCloseTo(0.5, 6);
    expect(isUniformOrientation(two, 'vertical')).toBe(true);

    const three = buildBalancedSplitTree(['p1', 'p2', 'p3'], 'horizontal', nextId) as LayoutSplitNode;
    expect(collectLeafPaneIds(three)).toEqual(['p1', 'p2', 'p3']);
    expect(three.ratio).toBeCloseTo(1 / 3, 6);
    expect((three.second as LayoutSplitNode).ratio).toBeCloseTo(0.5, 6);
    expect(isUniformOrientation(three, 'horizontal')).toBe(true);

    const four = buildBalancedSplitTree(['p1', 'p2', 'p3', 'p4'], 'horizontal', nextId) as LayoutSplitNode;
    expect(collectLeafPaneIds(four)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(four.ratio).toBeCloseTo(0.5, 6);
    expect((four.first as LayoutSplitNode).ratio).toBeCloseTo(0.5, 6);
    expect((four.second as LayoutSplitNode).ratio).toBeCloseTo(0.5, 6);
  });

  it('resolves drop zones across all 5 directions, corner ties, allowSplit false, and zero-size rects', () => {
    const rect = { left: 100, top: 50, width: 400, height: 200 };

    expect(resolveDropZone(120, 150, rect, true)).toBe('left');
    expect(resolveDropZone(480, 150, rect, true)).toBe('right');
    expect(resolveDropZone(300, 60, rect, true)).toBe('top');
    expect(resolveDropZone(300, 240, rect, true)).toBe('bottom');
    expect(resolveDropZone(300, 150, rect, true)).toBe('center');

    // Exact top-left corner tie breaks to 'left' (order: left, right, top, bottom).
    expect(resolveDropZone(100, 50, rect, true)).toBe('left');
    // Exact top-right corner tie breaks to 'right'.
    expect(resolveDropZone(500, 50, rect, true)).toBe('right');

    // allowSplit false and zero-size rects always resolve to center.
    expect(resolveDropZone(105, 150, rect, false)).toBe('center');
    expect(resolveDropZone(105, 150, { left: 0, top: 0, width: 0, height: 0 }, true)).toBe('center');
  });

  it('appends leaves as full-width bottom rows and computes vertical row counts and min layout heights', () => {
    expect(countVerticalRows(null)).toBe(0);
    expect(computeMinLayoutHeight(null)).toBe(0);

    const fromEmpty = appendLeafToBottom(null, 'pane-1', 'split-0');
    expect(fromEmpty).toEqual({ kind: 'leaf', paneId: 'pane-1' });
    expect(countVerticalRows(fromEmpty)).toBe(1);
    expect(computeMinLayoutHeight(fromEmpty)).toBe(MIN_VERTICAL_ROW_HEIGHT);

    // Horizontal top row + appended bottom row -> root vertical split with 0.5 ratio.
    const topHorizontal = splitLeafInTree(fromEmpty, 'pane-1', 'pane-2', 'horizontal', 'after', 'split-h');
    expect(countVerticalRows(topHorizontal)).toBe(1);

    const twoRows = appendLeafToBottom(topHorizontal, 'pane-3', 'split-v1') as LayoutSplitNode;
    expect(twoRows.kind).toBe('split');
    expect(twoRows.orientation).toBe('vertical');
    expect(twoRows.ratio).toBeCloseTo(0.5, 6);
    expect(twoRows.first).toEqual(topHorizontal);
    expect(twoRows.second).toEqual({ kind: 'leaf', paneId: 'pane-3' });
    expect(collectLeafPaneIds(twoRows)).toEqual(['pane-1', 'pane-2', 'pane-3']);
    expect(countVerticalRows(twoRows)).toBe(2);
    expect(computeMinLayoutHeight(twoRows)).toBe(2 * MIN_VERTICAL_ROW_HEIGHT + SPLIT_GUTTER_PX);

    // Stacking a 3rd row assigns a balanced 2/3 ratio to keep all rows equal height.
    const threeRows = appendLeafToBottom(twoRows, 'pane-4', 'split-v2') as LayoutSplitNode;
    expect(threeRows.orientation).toBe('vertical');
    expect(threeRows.ratio).toBeCloseTo(2 / 3, 6);
    expect(threeRows.second).toEqual({ kind: 'leaf', paneId: 'pane-4' });
    expect(collectLeafPaneIds(threeRows)).toEqual(['pane-1', 'pane-2', 'pane-3', 'pane-4']);
    expect(countVerticalRows(threeRows)).toBe(3);
    expect(computeMinLayoutHeight(threeRows)).toBe(3 * MIN_VERTICAL_ROW_HEIGHT + 2 * SPLIT_GUTTER_PX);
  });

  it('clamps row heights, flattens vertical chains, and computes independent row layout heights', () => {
    expect(DEFAULT_ROW_HEIGHT_PX).toBe(460);
    expect(MIN_ROW_HEIGHT_PX).toBe(260);
    expect(MAX_ROW_HEIGHT_PX).toBe(2400);

    expect(clampRowHeight(100)).toBe(MIN_ROW_HEIGHT_PX);
    expect(clampRowHeight(5000)).toBe(MAX_ROW_HEIGHT_PX);
    expect(clampRowHeight(Number.NaN)).toBe(DEFAULT_ROW_HEIGHT_PX);
    expect(clampRowHeight(612.6)).toBe(613);

    expect(resolveRowHeight('pane-1', {})).toBe(DEFAULT_ROW_HEIGHT_PX);
    expect(resolveRowHeight('pane-1', { 'pane-1': 720 })).toBe(720);

    let stacked = appendLeafToBottom(createLeafNode('pane-1'), 'pane-2', 'split-v1');
    stacked = appendLeafToBottom(stacked, 'pane-3', 'split-v2');
    const rows = collectVerticalChildren(stacked);
    expect(rows.map(getLayoutNodeRowKey)).toEqual(['pane-1', 'pane-2', 'pane-3']);

    // Resizing row 1 independently grows total height without shrinking rows 2 and 3.
    const customHeights = { 'pane-1': 700, 'pane-3': 320 };
    expect(computeMinLayoutHeight(stacked, customHeights)).toBe(700 + 460 + 320 + 2 * SPLIT_GUTTER_PX);
  });

  it('appends leaves to outer left and right columns with balanced ratios', () => {
    const fromEmpty = appendLeafToSide(null, 'pane-1', 'left', 'split-0');
    expect(fromEmpty).toEqual({ kind: 'leaf', paneId: 'pane-1' });

    const verticalStack = appendLeafToBottom(createLeafNode('pane-1'), 'pane-2', 'split-v');

    const withRightCol = appendLeafToSide(verticalStack, 'pane-3', 'right', 'split-r') as LayoutSplitNode;
    expect(withRightCol.orientation).toBe('horizontal');
    expect(withRightCol.ratio).toBeCloseTo(0.5, 6);
    expect(withRightCol.first).toEqual(verticalStack);
    expect(withRightCol.second).toEqual({ kind: 'leaf', paneId: 'pane-3' });

    const withLeftCol = appendLeafToSide(withRightCol, 'pane-4', 'left', 'split-l') as LayoutSplitNode;
    expect(withLeftCol.orientation).toBe('horizontal');
    expect(withLeftCol.ratio).toBeCloseTo(1 / 3, 6);
    expect(withLeftCol.first).toEqual({ kind: 'leaf', paneId: 'pane-4' });
    expect(withLeftCol.second).toEqual(withRightCol);
    expect(collectLeafPaneIds(withLeftCol)).toEqual(['pane-4', 'pane-1', 'pane-2', 'pane-3']);
  });

  it('docks entire pane groups to target pane edges, merges on center, and handles root edges with self/sole no-ops', () => {
    const nextSplitId = makeSplitIdGenerator();
    const makePane = (id: string, tabIds: string[]): EditorPaneState => ({
      id,
      tabs: tabIds.map((tabId) => ({ id: tabId, kind: 'analytics', title: tabId, datasetId: 'ds-1' })),
      activeTabId: tabIds[0] ?? null,
    });

    const p1 = makePane('pane-1', ['t1', 't2']);
    const p2 = makePane('pane-2', ['t3']);
    const p3 = makePane('pane-3', ['t4', 't5']);

    // Sole pane is always a no-op.
    expect(
      dockPaneInLayout({
        panes: [p1],
        layoutTree: createLeafNode('pane-1'),
        paneOrientation: 'horizontal',
        sourcePaneId: 'pane-1',
        targetPaneId: 'pane-1',
        direction: 'left',
        createSplitId: nextSplitId,
      }),
    ).toBeNull();

    expect(
      dockPaneAtRootEdge({
        panes: [p1],
        layoutTree: createLeafNode('pane-1'),
        sourcePaneId: 'pane-1',
        edge: 'right',
        createSplitId: nextSplitId,
      }),
    ).toBeNull();

    const tree3 = buildBalancedSplitTree(['pane-1', 'pane-2', 'pane-3'], 'vertical', nextSplitId)!;

    // Self-drop is a no-op.
    expect(
      dockPaneInLayout({
        panes: [p1, p2, p3],
        layoutTree: tree3,
        paneOrientation: 'vertical',
        sourcePaneId: 'pane-1',
        targetPaneId: 'pane-1',
        direction: 'right',
        createSplitId: nextSplitId,
      }),
    ).toBeNull();

    // Dock entire pane-1 (2 tabs) to right edge of pane-3.
    const movedRight = dockPaneInLayout({
      panes: [p1, p2, p3],
      layoutTree: tree3,
      paneOrientation: 'vertical',
      sourcePaneId: 'pane-1',
      targetPaneId: 'pane-3',
      direction: 'right',
      createSplitId: nextSplitId,
    })!;
    expect(movedRight.activePaneId).toBe('pane-1');
    expect(movedRight.panes.map((pane) => pane.id)).toEqual(['pane-2', 'pane-3', 'pane-1']);
    expect(movedRight.panes.find((pane) => pane.id === 'pane-1')?.tabs.map((tab) => tab.id)).toEqual(['t1', 't2']);

    // Dock entire pane-1 to outer left column.
    const dockedLeft = dockPaneAtRootEdge({
      panes: movedRight.panes,
      layoutTree: movedRight.layoutTree,
      sourcePaneId: 'pane-1',
      edge: 'left',
      createSplitId: nextSplitId,
    })!;
    expect(dockedLeft.paneOrientation).toBe('horizontal');
    expect((dockedLeft.layoutTree as LayoutSplitNode).first).toEqual({ kind: 'leaf', paneId: 'pane-1' });
    expect(dockedLeft.panes.map((pane) => pane.id)).toEqual(['pane-1', 'pane-2', 'pane-3']);

    // Dock entire pane-1 to full-width bottom row.
    const dockedBottom = dockPaneAtRootEdge({
      panes: dockedLeft.panes,
      layoutTree: dockedLeft.layoutTree,
      sourcePaneId: 'pane-1',
      edge: 'bottom',
      createSplitId: nextSplitId,
    })!;
    expect(dockedBottom.paneOrientation).toBe('vertical');
    expect((dockedBottom.layoutTree as LayoutSplitNode).second).toEqual({ kind: 'leaf', paneId: 'pane-1' });
    expect(dockedBottom.panes.map((pane) => pane.id)).toEqual(['pane-2', 'pane-3', 'pane-1']);

    // Center drop merges all tabs from pane-1 into pane-2 and removes pane-1.
    const merged = dockPaneInLayout({
      panes: dockedBottom.panes,
      layoutTree: dockedBottom.layoutTree,
      paneOrientation: dockedBottom.paneOrientation,
      sourcePaneId: 'pane-1',
      targetPaneId: 'pane-2',
      direction: 'center',
      createSplitId: nextSplitId,
    })!;
    expect(merged.activePaneId).toBe('pane-2');
    expect(merged.panes.map((pane) => pane.id)).toEqual(['pane-2', 'pane-3']);
    expect(merged.panes[0].tabs.map((tab) => tab.id)).toEqual(['t3', 't1', 't2']);
    expect(merged.panes[0].activeTabId).toBe('t1');
  });
});
