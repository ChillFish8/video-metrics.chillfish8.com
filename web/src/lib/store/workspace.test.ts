import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { collectLeafPaneIds, isUniformOrientation } from '../layoutTree';
import { generateSampleDatasets } from '../sampleData';
import type { GraphTab, LayoutSplitNode } from '../types';
import { buildShareFragment } from '../urlShare';
import { initWasmFromBytes } from '../wasm/client';
import { MAX_EDITOR_PANES, WorkspaceStore } from './workspace.svelte';

const currentDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(currentDir, '../wasm/pkg/metrics_wasm_bg.wasm');

function makeSeriesJson(length: number, base = 82): string {
  const rows = Array.from({ length }, (_, index) => [Number((base + Math.sin(index * 0.2)).toFixed(3))]);
  return JSON.stringify(rows);
}

function makeNoisySeriesJson(length: number): string {
  let seed = 0x12345678;
  const nextRand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  const rows = Array.from({ length }, () => [Number((20 + nextRand() * 75).toFixed(2))]);
  return JSON.stringify(rows);
}

beforeAll(() => {
  const bytes = readFileSync(wasmPath);
  initWasmFromBytes(bytes);
});

describe('WorkspaceStore', () => {
  it('enforces identical frame counts across mixed batches and rejects mismatched appends', () => {
    const store = new WorkspaceStore();
    const samples = generateSampleDatasets();

    const batchResult = store.ingestRawFiles([
      samples[0],
      { filename: 'short-240.json', raw: makeSeriesJson(240) },
      { filename: 'broken.json', raw: '[hello]' },
      samples[1],
    ]);

    expect(batchResult.added).toHaveLength(2);
    expect(batchResult.errors).toHaveLength(2);
    expect(batchResult.errors[0].filename).toBe('short-240.json');
    expect(batchResult.errors[0].message).toContain('Frame count mismatch');
    expect(batchResult.errors[0].message).toContain('480');
    expect(batchResult.errors[0].message).toContain('240');
    expect(batchResult.errors[1].filename).toBe('broken.json');

    expect(store.hasDatasets).toBe(true);
    expect(store.datasets).toHaveLength(2);
    expect(store.frameCount).toBe(480);
    expect(store.windowStart).toBe(0);
    expect(store.windowEnd).toBe(479);
    expect(store.panes).toHaveLength(2);
    expect(store.paneOrientation).toBe('vertical');
    expect(store.panes[0].tabs).toHaveLength(1);
    expect(store.panes[1].tabs).toHaveLength(1);

    const firstTab = store.panes[0].tabs[0] as GraphTab;
    const secondTab = store.panes[1].tabs[0] as GraphTab;
    expect(firstTab.kind).toBe('graph');
    expect(firstTab.invertY).toBe(false);
    expect(secondTab.invertY).toBe(true);
    expect(secondTab.showThreeNorm).toBe(true);
    expect(secondTab.showQnorm).toBe(false);
    expect(secondTab.showInfNorm).toBe(false);

    // Appending a mismatched file leaves store state untouched.
    const appendResult = store.ingestRawFiles([{ filename: 'mismatch.json', raw: makeSeriesJson(240) }]);
    expect(appendResult.added).toHaveLength(0);
    expect(appendResult.errors).toHaveLength(1);
    expect(appendResult.errors[0].message).toContain('Frame count mismatch');
    expect(store.datasets).toHaveLength(2);
    expect(store.panes).toHaveLength(2);
  });

  it('supports Graph and Analytics tabs, splitting, moving with empty-pane pruning, reordering, and dataset deletion', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();
    store.setSinglePaneLayout();

    const [ds0, ds1] = store.datasets;
    const pane1 = store.panes[0];

    // Open an Analytics tab in pane1.
    const analyticsTab = store.openAnalyticsTab(ds0.id, pane1.id);
    expect(analyticsTab?.kind).toBe('analytics');
    expect(store.panes[0].tabs).toHaveLength(3);
    expect(store.panes[0].activeTabId).toBe(analyticsTab!.id);

    // Split pane1 side-by-side: moves active tab (analyticsTab) to new pane2.
    const pane2 = store.splitPane(pane1.id, 'horizontal');
    expect(pane2).not.toBeNull();
    expect(store.paneOrientation).toBe('horizontal');
    expect(store.panes).toHaveLength(2);
    expect(store.panes[0].tabs).toHaveLength(2);
    expect(store.panes[1].tabs.map((tab) => tab.id)).toEqual([analyticsTab!.id]);

    // Split pane2 (1-tab analytics pane) stacked: creates complementary Graph tab in pane3.
    const pane3 = store.splitPane(pane2!.id, 'vertical');
    expect(pane3).not.toBeNull();
    expect(store.paneOrientation).toBe('vertical');
    expect(store.panes).toHaveLength(3);
    expect(store.panes[2].tabs).toHaveLength(1);
    expect(store.panes[2].tabs[0].kind).toBe('graph');

    // Reorder tabs in pane1 and duplicate tab.
    const [tabA, tabB] = store.panes[0].tabs;
    store.reorderTabsInPane(pane1.id, 0, 1);
    expect(store.panes[0].tabs.map((tab) => tab.id)).toEqual([tabB.id, tabA.id]);

    const copy = store.duplicateTab(pane1.id, tabA.id);
    expect(copy).not.toBeNull();
    expect(copy?.title).toContain('copy');
    store.closeTab(pane1.id, copy!.id);
    expect(store.panes[0].tabs).toHaveLength(2);

    // Move the only tab out of pane3 -> pane3 is pruned automatically.
    const pane3Tab = store.panes[2].tabs[0];
    store.moveTabToPane(pane3!.id, pane3Tab.id, pane1.id);
    expect(store.panes).toHaveLength(2);
    expect(store.panes.some((pane) => pane.id === pane3!.id)).toBe(false);

    // Closing the only tab in pane2 prunes pane2 automatically.
    store.closeTab(pane2!.id, analyticsTab!.id);
    expect(store.panes).toHaveLength(1);
    expect(store.activePaneId).toBe(pane1.id);

    // Add overlay ds1 to tabA, then remove ds1: overlay is stripped and ds1's own graph tab is removed.
    store.toggleOverlayOnGraphTab(pane1.id, tabA.id, ds1.id);
    const updatedTabA = store.panes[0].tabs.find((tab) => tab.id === tabA.id) as GraphTab;
    expect(updatedTabA.datasetIds).toEqual([ds0.id, ds1.id]);

    store.removeDataset(ds1.id);
    expect(store.datasets).toHaveLength(1);
    const afterRemoveTabA = store.panes[0].tabs.find((tab) => tab.id === tabA.id) as GraphTab;
    expect(afterRemoveTabA.datasetIds).toEqual([ds0.id]);
    expect(store.panes[0].tabs.some((tab) => tab.id === tabB.id)).toBe(false);

    // Closing the last remaining tab in the only pane keeps the pane empty (launcher state).
    for (const tab of [...store.panes[0].tabs]) {
      store.closeTab(pane1.id, tab.id);
    }
    expect(store.panes).toHaveLength(1);
    expect(store.panes[0].tabs).toHaveLength(0);
    expect(store.panes[0].activeTabId).toBeNull();
  });

  it('preserves true startFrameOffset across zoom, metric override, sigma re-analysis, and resets on clearAll', () => {
    const source = new WorkspaceStore();
    source.loadDemoDatasets();
    source.setGlobalWindow(100, 299);

    const share = source.buildSharePayload({ windowOnly: true });
    expect(share.allowed).toBe(true);

    const store = new WorkspaceStore();
    store.hydrateFromEncodedShare(share.encoded!);
    expect(store.startFrameOffset).toBe(100);
    expect(store.frameCount).toBe(200);
    expect(store.displayWindowStart).toBe(100);
    expect(store.displayWindowEnd).toBe(299);

    // All outliers and scene shifts carry true shifted frame numbers >= 100.
    const ds0 = store.datasets[0];
    for (const outlier of ds0.report.outliers) {
      expect(outlier.frame).toBeGreaterThanOrEqual(100);
    }
    for (const shift of ds0.report.sceneShifts) {
      expect(shift.frame).toBeGreaterThanOrEqual(100);
    }

    // Zoom to display frame 240 with radius 20 -> local [120, 160].
    store.zoomGlobalWindowToFrame(240, 20);
    expect(store.windowStart).toBe(120);
    expect(store.windowEnd).toBe(160);
    expect(store.displayWindowStart).toBe(220);
    expect(store.displayWindowEnd).toBe(260);
    expect(store.isWindowZoomed).toBe(true);

    // Metric override & sigma re-analysis keep true offset frame indices.
    store.setDatasetMetric(ds0.id, 'cvvdp');
    const afterMetric = store.getDatasetById(ds0.id)!;
    for (const span of afterMetric.report.worstSpans) {
      expect(span.peakFrame).toBeGreaterThanOrEqual(100);
    }

    const pane = store.panes[0];
    const graphTab = pane.tabs[0] as GraphTab;
    store.setGraphTabOutlierSigma(pane.id, graphTab.id, 3.0);
    const afterSigma = store.getDatasetById(ds0.id)!;
    expect(afterSigma.outlierSigma).toBe(3.0);
    for (const outlier of afterSigma.report.outliers) {
      expect(outlier.frame).toBeGreaterThanOrEqual(100);
    }

    store.resetGlobalWindow();
    expect(store.isWindowZoomed).toBe(false);
    expect(store.windowStart).toBe(0);
    expect(store.windowEnd).toBe(199);

    // clearAll resets startFrameOffset to 0 for subsequent local loads.
    store.clearAll();
    expect(store.startFrameOffset).toBe(0);
    store.ingestRawFiles([{ filename: 'fresh.json', raw: makeSeriesJson(50) }]);
    expect(store.startFrameOffset).toBe(0);
    expect(store.displayWindowStart).toBe(0);
    expect(store.displayWindowEnd).toBe(49);
  });

  it('round-trips windowed share, fps, ShareGraphSettings, metric overrides, multi-pane layout, and nested sub-window share', () => {
    // 1. 8,000-frame high-entropy dataset exceeds 4,096 B at full length, succeeds on 200-frame window.
    const noisyStore = new WorkspaceStore();
    noisyStore.ingestRawFiles([{ filename: 'noisy-8000.json', raw: makeNoisySeriesJson(8000) }]);

    const fullShare = noisyStore.buildSharePayload();
    expect(fullShare.allowed).toBe(false);
    expect(fullShare.fragmentBytes).toBeGreaterThanOrEqual(4096);

    noisyStore.setGlobalWindow(2500, 2699);
    const windowShare = noisyStore.buildSharePayload({ windowOnly: true });
    expect(windowShare.allowed).toBe(true);
    expect(windowShare.encoded).not.toBeNull();
    expect(windowShare.fragmentBytes).toBeLessThan(4096);

    const hydratedNoisy = new WorkspaceStore();
    expect(hydratedNoisy.hydrateFromUrl(buildShareFragment(windowShare.encoded!), '')).toBe(true);
    expect(hydratedNoisy.startFrameOffset).toBe(2500);
    expect(hydratedNoisy.frameCount).toBe(200);
    expect(hydratedNoisy.displayWindowStart).toBe(2500);
    expect(hydratedNoisy.displayWindowEnd).toBe(2699);

    // Nested sub-window share: local [50, 100] -> true startFrameOffset 2550.
    hydratedNoisy.setGlobalWindow(50, 100);
    const nestedShare = hydratedNoisy.buildSharePayload({ windowOnly: true });
    expect(nestedShare.allowed).toBe(true);

    const hydratedNested = new WorkspaceStore();
    hydratedNested.hydrateFromEncodedShare(nestedShare.encoded!);
    expect(hydratedNested.startFrameOffset).toBe(2550);
    expect(hydratedNested.frameCount).toBe(51);
    expect(hydratedNested.displayWindowStart).toBe(2550);
    expect(hydratedNested.displayWindowEnd).toBe(2600);

    // 2. Full metadata round-trip: fps, metric overrides, qnormExp, ShareGraphSettings, multi-pane layout.
    const source = new WorkspaceStore();
    source.loadDemoDatasets();
    source.setSinglePaneLayout();
    source.setFps(23.976);

    const [ds0, ds1] = source.datasets;
    source.setDatasetMetric(ds0.id, 'cvvdp');
    source.setDatasetQnormExp(ds1.id, 8);

    const pane1 = source.panes[0];
    const graphTab0 = pane1.tabs[0] as GraphTab;
    source.renameTab(pane1.id, graphTab0.id, 'Primary CVVDP');
    source.toggleOverlayOnGraphTab(pane1.id, graphTab0.id, ds1.id);
    source.updateGraphTab(pane1.id, graphTab0.id, {
      invertY: true,
      showRollingBaseline: true,
      showShifts: false,
      showReferenceBands: true,
      outlierMode: 'prune',
      showThreeNorm: true,
      showQnorm: false,
      showInfNorm: true,
    });
    source.setGraphTabOutlierSigma(pane1.id, graphTab0.id, 4.5);

    const pane2 = source.splitPane(pane1.id, 'vertical');
    source.openAnalyticsTab(ds1.id, pane2!.id);

    const share = source.buildSharePayload();
    expect(share.allowed).toBe(true);

    const target = new WorkspaceStore();
    expect(target.hydrateFromUrl(buildShareFragment(share.encoded!), '')).toBe(true);
    expect(target.bootError).toBeNull();
    expect(target.fps).toBeCloseTo(23.976, 3);
    expect(target.datasets[0].metric).toBe('cvvdp');
    expect(target.datasets[0].metricInferred).toBe(false);
    expect(target.datasets[1].metric).toBe('butteraugli');
    expect(target.datasets[1].qnormExp).toBe(8);
    expect(target.paneOrientation).toBe('vertical');
    expect(target.panes).toHaveLength(2);

    const restoredGraph = target.panes[1].tabs[0] as GraphTab;
    expect(restoredGraph.kind).toBe('graph');
    expect(restoredGraph.title).toBe('Primary CVVDP');
    expect(restoredGraph.datasetIds).toHaveLength(2);
    expect(restoredGraph.invertY).toBe(true);
    expect(restoredGraph.showRollingBaseline).toBe(true);
    expect(restoredGraph.showShifts).toBe(false);
    expect(restoredGraph.showReferenceBands).toBe(true);
    expect(restoredGraph.outlierMode).toBe('prune');
    expect(restoredGraph.outlierSigma).toBe(4.5);
    expect(restoredGraph.showThreeNorm).toBe(true);
    expect(restoredGraph.showQnorm).toBe(false);
    expect(restoredGraph.showInfNorm).toBe(true);

    const restoredPane2Active = target.panes[1].tabs.find((tab) => tab.id === target.panes[1].activeTabId);
    expect(restoredPane2Active?.kind).toBe('analytics');
    expect(target.sharedBanner).toEqual({
      precision: share.precision,
      datasetCount: 2,
      startFrameOffset: 0,
      frameCount: 480,
    });

    // Invalid share fails cleanly without mutating empty workspace.
    const invalidTarget = new WorkspaceStore();
    expect(invalidTarget.hydrateFromUrl('#d=!!!invalid!!!', '')).toBe(false);
    expect(invalidTarget.bootError).toContain('Failed to load shared link');
    expect(invalidTarget.hasDatasets).toBe(false);
  });

  it('supports dockTabToPane across all 5 directions, nested splits, auto-prune, and MAX_EDITOR_PANES', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();
    store.setSinglePaneLayout();

    const pane1Id = store.panes[0].id;
    const [tab0, tab1] = store.panes[0].tabs;

    // Center drop on same pane selects tab without splitting.
    store.dockTabToPane(pane1Id, tab0.id, pane1Id, 'center');
    expect(store.panes).toHaveLength(1);
    expect(store.panes[0].activeTabId).toBe(tab0.id);

    // Dock tab1 onto right edge of pane1 -> horizontal split [pane1 | pane2].
    store.dockTabToPane(pane1Id, tab1.id, pane1Id, 'right');
    expect(store.panes).toHaveLength(2);
    expect(store.paneOrientation).toBe('horizontal');
    const pane2Id = store.panes[1].id;
    expect(store.panes[0].tabs.map((tab) => tab.id)).toEqual([tab0.id]);
    expect(store.panes[1].tabs.map((tab) => tab.id)).toEqual([tab1.id]);

    // Self-split on 1-tab pane is a no-op.
    store.dockTabToPane(pane2Id, tab1.id, pane2Id, 'bottom');
    expect(store.panes).toHaveLength(2);

    // Open an analytics tab in pane2 and dock it onto pane2's bottom edge -> nested H+V tree.
    const analyticsTab = store.openAnalyticsTab(store.datasets[0].id, pane2Id)!;
    store.dockTabToPane(pane2Id, analyticsTab.id, pane2Id, 'bottom');
    expect(store.panes).toHaveLength(3);
    const pane3Id = store.panes[2].id;

    const root = store.layoutTree as LayoutSplitNode;
    expect(root.kind).toBe('split');
    expect(root.orientation).toBe('horizontal');
    expect(root.first).toEqual({ kind: 'leaf', paneId: pane1Id });
    const rightBranch = root.second as LayoutSplitNode;
    expect(rightBranch.kind).toBe('split');
    expect(rightBranch.orientation).toBe('vertical');
    expect(collectLeafPaneIds(store.layoutTree)).toEqual([pane1Id, pane2Id, pane3Id]);

    // Dock sole tab from pane3 onto pane1's left edge -> creates new pane before pane1 and prunes pane3.
    store.dockTabToPane(pane3Id, analyticsTab.id, pane1Id, 'left');
    expect(store.panes).toHaveLength(3);
    expect(store.panes.some((pane) => pane.id === pane3Id)).toBe(false);
    expect(store.panes[0].tabs.map((tab) => tab.id)).toEqual([analyticsTab.id]);
    const leftPaneId = store.panes[0].id;

    // Dock sole tab from leftPane onto pane2's top edge -> prunes leftPane and creates vertical split above pane2.
    store.dockTabToPane(leftPaneId, analyticsTab.id, pane2Id, 'top');
    expect(store.panes).toHaveLength(3);
    expect(store.panes.some((pane) => pane.id === leftPaneId)).toBe(false);
    const topPaneId = store.panes[1].id;
    expect(store.panes[1].tabs.map((tab) => tab.id)).toEqual([analyticsTab.id]);

    // Center drop across panes moves tab and auto-prunes emptied source pane.
    store.dockTabToPane(topPaneId, analyticsTab.id, pane2Id, 'center');
    expect(store.panes).toHaveLength(2);
    expect(store.panes.find((pane) => pane.id === pane2Id)?.tabs).toHaveLength(2);

    // Fill up to MAX_EDITOR_PANES = 8 and verify boundary behavior.
    while (store.panes.length < MAX_EDITOR_PANES) {
      store.openGraphTab(store.datasets[0].id, store.panes[0].id, [], 'horizontal');
    }
    expect(store.panes).toHaveLength(MAX_EDITOR_PANES);

    // Multi-tab source docking onto another pane's edge at max panes falls back to moving the tab.
    const extraTab = store.openGraphTab(store.datasets[1].id, pane1Id)!;
    const targetAtMax = store.panes[1].id;
    const prevTargetTabCount = store.panes[1].tabs.length;
    store.dockTabToPane(pane1Id, extraTab.id, targetAtMax, 'right');
    expect(store.panes).toHaveLength(MAX_EDITOR_PANES);
    expect(store.panes.find((pane) => pane.id === targetAtMax)?.tabs).toHaveLength(prevTargetTabCount + 1);
  });

  it('retains one empty launcher leaf when removeDataset empties all panes while another dataset remains', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();
    store.setSinglePaneLayout();
    const [ds0, ds1] = store.datasets;

    // Remove ds1's tab so both panes only hold tabs for ds0.
    const pane1 = store.panes[0];
    const ds1Tab = pane1.tabs.find((tab) => tab.kind === 'graph' && tab.datasetIds[0] === ds1.id)!;
    store.closeTab(pane1.id, ds1Tab.id);
    store.splitPane(pane1.id, 'horizontal');
    expect(store.panes).toHaveLength(2);

    const activeBefore = store.activePaneId;
    store.removeDataset(ds0.id);

    expect(store.datasets).toHaveLength(1);
    expect(store.datasets[0].id).toBe(ds1.id);
    expect(store.panes).toHaveLength(1);
    expect(store.panes[0].tabs).toHaveLength(0);
    expect(store.panes[0].activeTabId).toBeNull();
    expect(store.layoutTree).toEqual({ kind: 'leaf', paneId: activeBefore });
    expect(store.activePaneId).toBe(activeBefore);
  });

  it('supports resizeSplit, equalizeLayout, setSinglePaneLayout, applyLayoutOrientation, and nested share round-trip', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    // applyLayoutOrientation from 1 pane splits into 2 panes.
    store.applyLayoutOrientation('horizontal');
    expect(store.panes).toHaveLength(2);
    expect(isUniformOrientation(store.layoutTree, 'horizontal')).toBe(true);

    // Resize split and equalize back to 0.5.
    const splitNode = store.layoutTree as LayoutSplitNode;
    store.resizeSplit(splitNode.id, 0.72);
    expect((store.layoutTree as LayoutSplitNode).ratio).toBeCloseTo(0.72, 6);

    store.equalizeLayout();
    expect((store.layoutTree as LayoutSplitNode).ratio).toBeCloseTo(0.5, 6);

    // Nested split + Share Codec v2 round-trip preserves ordered leaf panes and root orientation.
    const pane2Id = store.panes[1].id;
    const analyticsTab = store.openAnalyticsTab(store.datasets[0].id, pane2Id)!;
    store.dockTabToPane(pane2Id, analyticsTab.id, pane2Id, 'bottom');
    expect(store.panes).toHaveLength(3);

    const share = store.buildSharePayload();
    expect(share.allowed).toBe(true);

    const restored = new WorkspaceStore();
    restored.hydrateFromEncodedShare(share.encoded!);
    expect(restored.panes).toHaveLength(3);
    expect(restored.paneOrientation).toBe('horizontal');
    expect(restored.panes[2].tabs[0].kind).toBe('analytics');
    expect(collectLeafPaneIds(restored.layoutTree)).toEqual(restored.panes.map((pane) => pane.id));

    // applyLayoutOrientation on 3 panes switches to uniform vertical.
    store.applyLayoutOrientation('vertical');
    expect(store.paneOrientation).toBe('vertical');
    expect(isUniformOrientation(store.layoutTree, 'vertical')).toBe(true);

    // setSinglePaneLayout merges all tabs into 1 pane preserving active tab.
    const expectedTabCount = store.panes.reduce((sum, pane) => sum + pane.tabs.length, 0);
    const activeTabBeforeMerge = store.activePane?.activeTabId ?? null;
    store.setSinglePaneLayout();
    expect(store.panes).toHaveLength(1);
    expect(store.panes[0].tabs).toHaveLength(expectedTabCount);
    expect(store.panes[0].activeTabId).toBe(activeTabBeforeMerge);
    expect(store.layoutTree).toEqual({ kind: 'leaf', paneId: store.panes[0].id });
  });

  it('supports dockTabToBottom for multi-row stacking, single-tab source prune, sole-pane no-op, and MAX_EDITOR_PANES cap', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();
    store.setSinglePaneLayout();

    const pane1Id = store.panes[0].id;
    const [tab0, tab1] = store.panes[0].tabs;

    // Dock tab1 to bottom from 2-tab pane -> 2 vertical rows.
    store.dockTabToBottom(pane1Id, tab1.id);
    expect(store.panes).toHaveLength(2);
    expect(store.paneOrientation).toBe('vertical');
    const bottomPane1Id = store.panes[1].id;
    expect(store.activePaneId).toBe(bottomPane1Id);
    expect(store.panes[0].tabs.map((tab) => tab.id)).toEqual([tab0.id]);
    expect(store.panes[1].tabs.map((tab) => tab.id)).toEqual([tab1.id]);

    const twoRowRoot = store.layoutTree as LayoutSplitNode;
    expect(twoRowRoot.orientation).toBe('vertical');
    expect(twoRowRoot.ratio).toBeCloseTo(0.5, 6);
    expect(twoRowRoot.second).toEqual({ kind: 'leaf', paneId: bottomPane1Id });

    // Open a 3rd tab in pane1 and dock it to bottom -> 3 vertical rows with 2/3 root ratio.
    const analyticsTab = store.openAnalyticsTab(store.datasets[0].id, pane1Id)!;
    store.dockTabToBottom(pane1Id, analyticsTab.id);
    expect(store.panes).toHaveLength(3);
    const bottomPane2Id = store.panes[2].id;
    const threeRowRoot = store.layoutTree as LayoutSplitNode;
    expect(threeRowRoot.orientation).toBe('vertical');
    expect(threeRowRoot.ratio).toBeCloseTo(2 / 3, 6);
    expect(threeRowRoot.second).toEqual({ kind: 'leaf', paneId: bottomPane2Id });

    // Docking the sole tab of a non-sole pane prunes the emptied source pane and places it at the bottom.
    store.dockTabToBottom(pane1Id, tab0.id);
    expect(store.panes).toHaveLength(3);
    expect(store.panes.some((pane) => pane.id === pane1Id)).toBe(false);
    expect(store.panes[2].tabs.map((tab) => tab.id)).toEqual([tab0.id]);
    expect((store.layoutTree as LayoutSplitNode).second).toEqual({ kind: 'leaf', paneId: store.panes[2].id });

    // Merge back to 1 pane with 1 tab -> sole-pane single-tab dockTabToBottom is a clean no-op.
    store.setSinglePaneLayout();
    const solePaneId = store.panes[0].id;
    for (const extraTab of store.panes[0].tabs.slice(1)) {
      store.closeTab(solePaneId, extraTab.id);
    }
    expect(store.panes).toHaveLength(1);
    expect(store.panes[0].tabs).toHaveLength(1);
    const soleTabId = store.panes[0].tabs[0].id;

    store.dockTabToBottom(solePaneId, soleTabId);
    expect(store.panes).toHaveLength(1);
    expect(store.panes[0].id).toBe(solePaneId);
    expect(store.layoutTree).toEqual({ kind: 'leaf', paneId: solePaneId });

    // Fill up to MAX_EDITOR_PANES = 8: multi-tab source cannot exceed cap, while 1-tab source can still move/prune.
    while (store.panes.length < MAX_EDITOR_PANES) {
      store.openGraphTab(store.datasets[0].id, store.panes[0].id, [], 'horizontal');
    }
    expect(store.panes).toHaveLength(MAX_EDITOR_PANES);

    const extraAtMax = store.openGraphTab(store.datasets[1].id, store.panes[0].id)!;
    const paneIdsBeforeBlocked = store.panes.map((pane) => pane.id);
    store.dockTabToBottom(store.panes[0].id, extraAtMax.id);
    expect(store.panes).toHaveLength(MAX_EDITOR_PANES);
    expect(store.panes.map((pane) => pane.id)).toEqual(paneIdsBeforeBlocked);

    const singleTabSource = store.panes[1];
    expect(singleTabSource.tabs).toHaveLength(1);
    const singleTabId = singleTabSource.tabs[0].id;
    store.dockTabToBottom(singleTabSource.id, singleTabId);
    expect(store.panes).toHaveLength(MAX_EDITOR_PANES);
    expect(store.panes.some((pane) => pane.id === singleTabSource.id)).toBe(false);
    expect(store.panes[MAX_EDITOR_PANES - 1].tabs.map((tab) => tab.id)).toEqual([singleTabId]);
  });

  it('exports Float32Array session snapshots and hydrates full layout, graph settings, window, and WASM analytics', () => {
    const source = new WorkspaceStore();
    source.loadDemoDatasets();

    const [ds0, ds1] = source.datasets;
    const pane1 = source.panes[0];
    const graphTab = pane1.tabs[0] as GraphTab;

    source.renameDataset(ds0.id, 'Main SSIMU2');
    source.setDatasetQnormExp(ds1.id, 6);
    source.toggleOverlayOnGraphTab(pane1.id, graphTab.id, ds1.id);
    source.updateGraphTab(pane1.id, graphTab.id, {
      title: 'Overlay View',
      invertY: true,
      showRollingBaseline: true,
      showShifts: false,
      showReferenceBands: true,
      outlierMode: 'prune',
      showThreeNorm: false,
      showQnorm: true,
      showInfNorm: false,
    });
    source.setGraphTabOutlierSigma(pane1.id, graphTab.id, 2.75);
    source.openAnalyticsTab(ds1.id, pane1.id, 'vertical');
    source.resizeSplit((source.layoutTree as LayoutSplitNode).id, 0.38);
    source.setFps(23.976);
    source.startFrameOffset = 100;
    source.setGlobalWindow(40, 220);

    const snapshot = source.exportSessionSnapshot();
    expect(snapshot.datasets).toHaveLength(2);
    expect(snapshot.datasets[0].primary).toBeInstanceOf(Float32Array);
    expect(snapshot.datasets[1].qnorm).toBeInstanceOf(Float32Array);
    expect(snapshot.datasets[1].infNorm).toBeInstanceOf(Float32Array);

    const restored = new WorkspaceStore();
    restored.hydrateFromSessionSnapshot(snapshot);

    expect(restored.datasets).toHaveLength(2);
    expect(restored.datasets[0].id).toBe(ds0.id);
    expect(restored.datasets[0].name).toBe('Main SSIMU2');
    expect(restored.datasets[0].primary).toBeInstanceOf(Float64Array);
    expect(restored.datasets[0].primary[0]).toBeCloseTo(ds0.primary[0], 4);
    expect(restored.datasets[1].qnormExp).toBe(6);
    expect(restored.datasets[1].qnorm).toBeInstanceOf(Float64Array);
    expect(restored.datasets[1].infNorm).toBeInstanceOf(Float64Array);
    expect(restored.datasets[0].report.summary.frameCount).toBe(480);
    expect(restored.datasets[0].report.rollingBaseline.length).toBe(480);

    expect(restored.startFrameOffset).toBe(100);
    expect(restored.windowStart).toBe(40);
    expect(restored.windowEnd).toBe(220);
    expect(restored.fps).toBe(23.976);
    expect(restored.paneOrientation).toBe('vertical');
    expect(restored.activePaneId).toBe(source.activePaneId);
    expect(restored.layoutTree).toEqual(source.layoutTree);
    expect(restored.panes).toEqual(source.panes);

    // Subsequent mutations generate non-colliding IDs after hydration.
    const extraTab = restored.openAnalyticsTab(ds0.id);
    expect(extraTab).not.toBeNull();
    const allTabIds = restored.panes.flatMap((pane) => pane.tabs.map((tab) => tab.id));
    expect(new Set(allTabIds).size).toBe(allTabIds.length);
  });

  it('persists zoom window and highlightRanges across URL share and resets them on clearAll', () => {
    const source = new WorkspaceStore();
    source.loadDemoDatasets();
    source.setGlobalWindow(45, 210);
    source.setHighlightRanges([
      { start: 60, end: 95 },
      { start: 150, end: 180 },
    ]);

    const share = source.buildSharePayload();
    expect(share.allowed).toBe(true);

    const target = new WorkspaceStore();
    expect(target.hydrateFromUrl(buildShareFragment(share.encoded!), '')).toBe(true);
    expect(target.windowStart).toBe(45);
    expect(target.windowEnd).toBe(210);
    expect(target.highlightRanges).toEqual([
      { start: 60, end: 95 },
      { start: 150, end: 180 },
    ]);

    target.clearAll();
    expect(target.highlightRanges).toEqual([]);
  });

  it('caps default stacked initial panes at MAX_EDITOR_PANES and supports multi-highlight mutations & dataset pruning', () => {
    const store = new WorkspaceStore();
    const files = Array.from({ length: 10 }, (_, index) => ({
      filename: `clip-${index + 1}.json`,
      raw: makeSeriesJson(100, 80 + index),
    }));

    store.ingestRawFiles(files);
    expect(store.datasets).toHaveLength(10);
    expect(store.panes).toHaveLength(MAX_EDITOR_PANES);
    expect(store.paneOrientation).toBe('vertical');
    expect(store.panes[MAX_EDITOR_PANES - 1].tabs).toHaveLength(3);

    const added1 = store.addHighlightRange({ start: 10, end: 25 });
    const added2 = store.addHighlightRange({ start: 40, end: 60, datasetIds: [store.datasets[0].id] });
    expect(added1?.id).toBeDefined();
    expect(added2?.color).toBeDefined();
    expect(store.highlightRanges).toHaveLength(2);

    store.updateHighlightRange(0, { color: '#22d3ee' });
    expect(store.highlightRanges[0].color).toBe('#22d3ee');

    store.zoomToHighlightRange(store.highlightRanges[1]);
    expect(store.windowStart).toBe(40);
    expect(store.windowEnd).toBe(60);

    // Removing the only dataset referenced by a local highlight resets its scope to global (null).
    store.removeDataset(store.datasets[0].id);
    expect(store.highlightRanges[1].datasetIds).toBeNull();

    store.removeHighlightRange(0);
    expect(store.highlightRanges).toHaveLength(1);
    expect(store.highlightRanges[0].start).toBe(40);
  });

  it('supports global undo/redo across highlights, window zoom, tabs, splits, row heights, and clears history on clearAll', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    expect(store.canUndo).toBe(false);
    expect(store.canRedo).toBe(false);
    expect(store.undo()).toBe(false);
    expect(store.redo()).toBe(false);

    // 1. Global window zoom & reset
    store.setGlobalWindow(50, 180);
    expect(store.canUndo).toBe(true);
    expect(store.windowStart).toBe(50);
    expect(store.windowEnd).toBe(180);

    // 2. Highlight add / update / clear
    store.addHighlightRange({ start: 60, end: 110 });
    store.updateHighlightRange(0, { color: '#22d3ee' });
    expect(store.highlightRanges).toHaveLength(1);
    expect(store.highlightRanges[0].color).toBe('#22d3ee');

    // 3. Independent pixel row height resize (clamped 260..2400) and reset
    const topPaneId = store.panes[0].id;
    const bottomPaneId = store.panes[1].id;
    store.setRowHeight(topPaneId, 720);
    expect(store.rowHeights[topPaneId]).toBe(720);
    expect(store.rowHeights[bottomPaneId]).toBeUndefined();

    store.setRowHeight(topPaneId, 50);
    expect(store.rowHeights[topPaneId]).toBe(260);
    store.setRowHeight(topPaneId, 9999);
    expect(store.rowHeights[topPaneId]).toBe(2400);

    // Undo restores 260, then 720, then undefined
    expect(store.undo()).toBe(true);
    expect(store.rowHeights[topPaneId]).toBe(260);
    expect(store.undo()).toBe(true);
    expect(store.rowHeights[topPaneId]).toBe(720);
    expect(store.undo()).toBe(true);
    expect(store.rowHeights[topPaneId]).toBeUndefined();

    // Redo re-applies 720
    expect(store.canRedo).toBe(true);
    expect(store.redo()).toBe(true);
    expect(store.rowHeights[topPaneId]).toBe(720);

    // Resetting row height records undo checkpoint and clears redo stack
    store.resetRowHeight(topPaneId);
    expect(store.rowHeights[topPaneId]).toBeUndefined();
    expect(store.canRedo).toBe(false);
    expect(store.undo()).toBe(true);
    expect(store.rowHeights[topPaneId]).toBe(720);

    // Equalize clears custom row heights and is undoable
    store.equalizeLayout();
    expect(store.rowHeights).toEqual({});
    expect(store.undo()).toBe(true);
    expect(store.rowHeights[topPaneId]).toBe(720);

    // Tab open + rename + close are undoable
    const extraTab = store.openAnalyticsTab(store.datasets[0].id, topPaneId)!;
    store.renameTab(topPaneId, extraTab.id, 'Custom Analytics');
    expect(store.panes[0].tabs.find((tab) => tab.id === extraTab.id)?.title).toBe('Custom Analytics');
    expect(store.undo()).toBe(true);
    expect(store.panes[0].tabs.find((tab) => tab.id === extraTab.id)?.title).not.toBe('Custom Analytics');
    expect(store.undo()).toBe(true);
    expect(store.panes[0].tabs.some((tab) => tab.id === extraTab.id)).toBe(false);

    // clearAll resets history and rowHeights
    store.clearAll();
    expect(store.canUndo).toBe(false);
    expect(store.canRedo).toBe(false);
    expect(store.rowHeights).toEqual({});
  });

  it('supports dockTabToSide for outer left and right columns with auto-prune, undo/redo, and MAX_EDITOR_PANES cap', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    expect(store.panes).toHaveLength(2);
    expect(store.paneOrientation).toBe('vertical');

    const topPaneId = store.panes[0].id;
    const bottomPaneId = store.panes[1].id;
    const extraTab = store.openAnalyticsTab(store.datasets[0].id, topPaneId)!;

    // Dock extraTab to outer right edge -> root becomes horizontal [verticalStack | newPane]
    store.dockTabToSide(topPaneId, extraTab.id, 'right');
    expect(store.panes).toHaveLength(3);
    expect(store.paneOrientation).toBe('horizontal');
    const rightRoot = store.layoutTree as LayoutSplitNode;
    expect(rightRoot.orientation).toBe('horizontal');
    expect(rightRoot.second).toEqual({ kind: 'leaf', paneId: store.panes[2].id });
    expect(store.panes[2].tabs.map((tab) => tab.id)).toEqual([extraTab.id]);

    // Dock sole tab from bottomPaneId to outer left edge -> prunes bottomPaneId and adds left column
    const bottomTabId = store.panes.find((pane) => pane.id === bottomPaneId)!.tabs[0].id;
    store.dockTabToSide(bottomPaneId, bottomTabId, 'left');
    expect(store.panes).toHaveLength(3);
    expect(store.panes.some((pane) => pane.id === bottomPaneId)).toBe(false);
    const leftRoot = store.layoutTree as LayoutSplitNode;
    expect(leftRoot.orientation).toBe('horizontal');
    expect(leftRoot.first).toEqual({ kind: 'leaf', paneId: store.panes[0].id });
    expect(store.panes[0].tabs.map((tab) => tab.id)).toEqual([bottomTabId]);

    // Undo restores previous layout
    expect(store.undo()).toBe(true);
    expect(store.panes.some((pane) => pane.id === bottomPaneId)).toBe(true);
    expect(store.redo()).toBe(true);
    expect(store.panes.some((pane) => pane.id === bottomPaneId)).toBe(false);

    // Fill up to MAX_EDITOR_PANES -> multi-tab source cannot exceed cap
    while (store.panes.length < MAX_EDITOR_PANES) {
      store.openGraphTab(store.datasets[0].id, store.panes[0].id, [], 'horizontal');
    }
    const overflowTab = store.openGraphTab(store.datasets[1].id, store.panes[0].id)!;
    const paneIdsBefore = store.panes.map((pane) => pane.id);
    store.dockTabToSide(store.panes[0].id, overflowTab.id, 'right');
    expect(store.panes).toHaveLength(MAX_EDITOR_PANES);
    expect(store.panes.map((pane) => pane.id)).toEqual(paneIdsBefore);
  });

  it('supports dockPaneToPane, dockPaneToSide, and dockPaneToBottom with multi-tab preservation, merge, and undo/redo', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const paneA = store.panes[0].id;
    const paneB = store.panes[1].id;
    const analyticsA = store.openAnalyticsTab(store.datasets[0].id, paneA)!;
    const paneATabIds = store.panes[0].tabs.map((tab) => tab.id);
    expect(paneATabIds).toHaveLength(2);
    expect(paneATabIds).toContain(analyticsA.id);

    // Self-drop is a clean no-op and does not push undo history.
    const undoBefore = store.canUndo;
    store.dockPaneToPane(paneA, paneA, 'right');
    expect(store.panes.map((pane) => pane.id)).toEqual([paneA, paneB]);
    expect(store.canUndo).toBe(undoBefore);

    // Dock entire paneA (with both tabs) to right edge of paneB.
    store.dockPaneToPane(paneA, paneB, 'right');
    expect(store.panes.map((pane) => pane.id)).toEqual([paneB, paneA]);
    expect(store.paneOrientation).toBe('horizontal');
    expect(store.activePaneId).toBe(paneA);
    expect(store.panes[1].tabs.map((tab) => tab.id)).toEqual(paneATabIds);

    // Dock entire paneA to outer left column.
    store.dockPaneToSide(paneA, 'left');
    expect(store.panes.map((pane) => pane.id)).toEqual([paneA, paneB]);
    expect((store.layoutTree as LayoutSplitNode).first).toEqual({ kind: 'leaf', paneId: paneA });

    // Dock entire paneA to full-width bottom row.
    store.dockPaneToBottom(paneA);
    expect(store.paneOrientation).toBe('vertical');
    expect(store.panes.map((pane) => pane.id)).toEqual([paneB, paneA]);
    expect((store.layoutTree as LayoutSplitNode).second).toEqual({ kind: 'leaf', paneId: paneA });

    // Center drop merges all tabs from paneA into paneB and removes paneA.
    store.dockPaneToPane(paneA, paneB, 'center');
    expect(store.panes).toHaveLength(1);
    expect(store.panes[0].id).toBe(paneB);
    expect(store.panes[0].tabs).toHaveLength(3);
    expect(store.activePaneId).toBe(paneB);

    // Sole pane edge dock is a no-op.
    store.dockPaneToSide(paneB, 'right');
    store.dockPaneToBottom(paneB);
    expect(store.panes).toHaveLength(1);

    // Undo restores paneA before merge.
    expect(store.undo()).toBe(true);
    expect(store.panes).toHaveLength(2);
    expect(store.panes.find((pane) => pane.id === paneA)?.tabs.map((tab) => tab.id)).toEqual(paneATabIds);
  });

  it('focuses and flashes an existing primary Graph tab via focusOrOpenGraphTab, or opens a duplicate when requested', () => {
    vi.useFakeTimers();
    try {
      const store = new WorkspaceStore();
      store.loadDemoDatasets();

      const ds0 = store.datasets[0].id;
      const pane0 = store.panes[0].id;
      const pane1 = store.panes[1].id;
      const originalGraphTabId = store.panes[0].tabs[0].id;

      // Open analytics tab on pane0 so graph tab is not active, and focus pane1.
      const analyticsTab = store.openAnalyticsTab(ds0, pane0)!;
      store.focusPane(pane1);
      expect(store.activePaneId).toBe(pane1);
      expect(store.panes[0].activeTabId).toBe(analyticsTab.id);

      const tabCountBefore = store.panes.reduce((sum, pane) => sum + pane.tabs.length, 0);

      // Default call (duplicate = false) focuses existing graph tab & flashes pane0 without creating a duplicate.
      const focused = store.focusOrOpenGraphTab(ds0, pane1, false);
      expect(focused?.id).toBe(originalGraphTabId);
      expect(store.activePaneId).toBe(pane0);
      expect(store.panes[0].activeTabId).toBe(originalGraphTabId);
      expect(store.flashedPaneId).toBe(pane0);
      expect(store.panes.reduce((sum, pane) => sum + pane.tabs.length, 0)).toBe(tabCountBefore);

      // Flash auto-clears after 1200ms.
      vi.advanceTimersByTime(1200);
      expect(store.flashedPaneId).toBeNull();

      // duplicate = true always creates a new Graph tab in sourcePaneId.
      const duplicated = store.focusOrOpenGraphTab(ds0, pane1, true);
      expect(duplicated).not.toBeNull();
      expect(duplicated?.id).not.toBe(originalGraphTabId);
      expect(store.activePaneId).toBe(pane1);
      expect(store.panes.find((pane) => pane.id === pane1)?.tabs.some((tab) => tab.id === duplicated?.id)).toBe(true);

      // When no graph tab exists for ds0, focusOrOpenGraphTab opens a new one.
      store.closeTab(pane0, originalGraphTabId);
      store.closeTab(pane1, duplicated!.id);
      const reopened = store.focusOrOpenGraphTab(ds0, pane0, false);
      expect(reopened).not.toBeNull();
      expect(reopened?.kind).toBe('graph');
      expect(reopened?.datasetIds[0]).toBe(ds0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('round-trips a 2D nested split tree with custom split ratios through URL share encode and hydrate', () => {
    const source = new WorkspaceStore();
    source.ingestRawFiles([
      { filename: 'left-top_ssimu2.json', raw: makeSeriesJson(64, 84) },
      { filename: 'left-bot_ssimu2.json', raw: makeSeriesJson(64, 80) },
      { filename: 'right-tall_ssimu2.json', raw: makeSeriesJson(64, 88) },
    ]);

    expect(source.panes).toHaveLength(3);
    expect(source.paneOrientation).toBe('vertical');

    // Move third pane to the outer right column -> horizontal root with vertical stack on the left.
    const thirdPaneId = source.panes[2].id;
    source.dockPaneToSide(thirdPaneId, 'right');

    const rootSplit = source.layoutTree as LayoutSplitNode;
    expect(rootSplit.kind).toBe('split');
    expect(rootSplit.orientation).toBe('horizontal');
    expect(rootSplit.first.kind).toBe('split');

    const leftSplit = rootSplit.first as LayoutSplitNode;
    expect(leftSplit.orientation).toBe('vertical');

    // Resize both the root horizontal split and the nested vertical split to custom ratios.
    source.resizeSplit(rootSplit.id, 0.36);
    source.resizeSplit(leftSplit.id, 0.64);

    const share = source.buildSharePayload({ precision: 'high' });
    expect(share.allowed).toBe(true);
    expect(share.encoded).not.toBeNull();

    const target = new WorkspaceStore();
    target.hydrateFromEncodedShare(share.encoded!);

    expect(target.panes).toHaveLength(3);
    expect(target.paneOrientation).toBe('horizontal');

    const restoredRoot = target.layoutTree as LayoutSplitNode;
    expect(restoredRoot.kind).toBe('split');
    expect(restoredRoot.orientation).toBe('horizontal');
    expect(Math.abs(restoredRoot.ratio - 0.36)).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
    expect(restoredRoot.second).toEqual({ kind: 'leaf', paneId: target.panes[2].id });
    expect(target.panes[2].tabs[0].title).toBe('right-tall_ssimu2');

    expect(restoredRoot.first.kind).toBe('split');
    const restoredLeft = restoredRoot.first as LayoutSplitNode;
    expect(restoredLeft.orientation).toBe('vertical');
    expect(Math.abs(restoredLeft.ratio - 0.64)).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
    expect(restoredLeft.first).toEqual({ kind: 'leaf', paneId: target.panes[0].id });
    expect(restoredLeft.second).toEqual({ kind: 'leaf', paneId: target.panes[1].id });
    expect(target.panes[0].tabs[0].title).toBe('left-top_ssimu2');
    expect(target.panes[1].tabs[0].title).toBe('left-bot_ssimu2');

    // Partial dataset share cleanly prunes omitted panes from the serialized tree.
    const partialShare = source.buildSharePayload({
      precision: 'high',
      datasetIds: [source.datasets[0].id, source.datasets[2].id],
    });
    expect(partialShare.allowed).toBe(true);
    const partialTarget = new WorkspaceStore();
    partialTarget.hydrateFromEncodedShare(partialShare.encoded!);
    expect(partialTarget.panes).toHaveLength(2);
    const partialRoot = partialTarget.layoutTree as LayoutSplitNode;
    expect(partialRoot.kind).toBe('split');
    expect(partialRoot.orientation).toBe('horizontal');
    expect(Math.abs(partialRoot.ratio - 0.36)).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
    expect(partialRoot.first).toEqual({ kind: 'leaf', paneId: partialTarget.panes[0].id });
    expect(partialRoot.second).toEqual({ kind: 'leaf', paneId: partialTarget.panes[1].id });
  });

  it('manages FormulaTab lifecycle, undo/redo, split fallback, duplicateTab, removeDataset, and URL share round-trip', () => {
    const store = new WorkspaceStore();

    // Opening and splitting a FormulaTab when no datasets are loaded falls back to another FormulaTab.
    const emptyFormula = store.openFormulaTab();
    expect(emptyFormula.kind).toBe('formula');
    expect(emptyFormula.title).toBe('Formula');
    expect(emptyFormula.expressions).toEqual([]);
    const emptyPaneId = store.panes[0].id;
    const splitWhenEmpty = store.splitPane(emptyPaneId, 'horizontal');
    expect(splitWhenEmpty).not.toBeNull();
    expect(splitWhenEmpty!.tabs[0].kind).toBe('formula');

    // Load datasets and test full formula workflow.
    store.clearAll();
    store.ingestRawFiles([
      { filename: 'clip_ssimu2.json', raw: makeSeriesJson(48, 84) },
      { filename: 'clip_butter.json', raw: makeSeriesJson(48, 1.2) },
    ]);

    const paneId = store.panes[0].id;
    const formulaTab = store.openFormulaTab(paneId);
    expect(store.panes[0].activeTabId).toBe(formulaTab.id);

    const expr1 = store.addFormulaExpression(paneId, formulaTab.id, {
      expression: 'd1 - d2',
      label: 'Delta',
    })!;
    expect(expr1.id).toMatch(/^expr-/);
    expect(expr1.color).toMatch(/^#[0-9a-f]{6}$/i);

    // Live typing (recordHistory = false) mutates expression without pushing undo history.
    store.updateFormulaExpression(paneId, formulaTab.id, expr1.id, { expression: 'd1 - d2 * 2' }, false);
    expect(store.undo()).toBe(true);
    // Undoing rolls back to before addFormulaExpression (typing did not create its own entry).
    const afterUndoTab = store.panes[0].tabs.find((tab) => tab.id === formulaTab.id);
    expect(afterUndoTab?.kind === 'formula' && afterUndoTab.expressions).toHaveLength(0);

    // Redo restores the expression.
    expect(store.redo()).toBe(true);
    const afterRedoTab = store.panes[0].tabs.find((tab) => tab.id === formulaTab.id);
    expect(afterRedoTab?.kind === 'formula' && afterRedoTab.expressions[0].expression).toBe('d1 - d2 * 2');

    // Discrete edit (recordHistory = true) pushes undo history.
    store.updateFormulaExpression(paneId, formulaTab.id, expr1.id, { visible: false }, true);
    store.updateFormulaTab(paneId, formulaTab.id, { invertY: true, title: 'My Formula' });
    expect(store.undo()).toBe(true);
    const afterInvertUndo = store.panes[0].tabs.find((tab) => tab.id === formulaTab.id);
    expect(afterInvertUndo?.kind === 'formula' && afterInvertUndo.invertY).toBe(false);
    expect(store.redo()).toBe(true);

    // Duplicate creates distinct expression IDs.
    const duplicated = store.duplicateTab(paneId, formulaTab.id);
    expect(duplicated?.kind).toBe('formula');
    if (duplicated?.kind === 'formula') {
      expect(duplicated.expressions).toHaveLength(1);
      expect(duplicated.expressions[0].id).not.toBe(expr1.id);
    }

    // Add a second expression then remove it.
    const expr2 = store.addFormulaExpression(paneId, formulaTab.id, { expression: 'mean(d1)' })!;
    store.removeFormulaExpression(paneId, formulaTab.id, expr2.id);
    const afterRemove = store.panes[0].tabs.find((tab) => tab.id === formulaTab.id);
    expect(afterRemove?.kind === 'formula' && afterRemove.expressions).toHaveLength(1);

    // Split a pane whose only tab is a FormulaTab -> falls back to GraphTab for datasets[0].
    const soloFormulaPane = store.openFormulaTab(paneId, 'vertical');
    const soloPane = store.panes.find((pane) => pane.tabs.some((tab) => tab.id === soloFormulaPane.id))!;
    const splitFromFormula = store.splitPane(soloPane.id, 'horizontal');
    expect(splitFromFormula).not.toBeNull();
    expect(splitFromFormula!.tabs[0].kind).toBe('graph');

    // Removing one dataset preserves formula tabs intact.
    store.removeDataset(store.datasets[1].id);
    const survivingFormula = store.panes.flatMap((pane) => pane.tabs).find((tab) => tab.id === formulaTab.id);
    expect(survivingFormula?.kind).toBe('formula');

    // Full URL share round-trip preserves formula tabs and expressions.
    const share = store.buildSharePayload({ precision: 'high' });
    expect(share.allowed).toBe(true);
    const restored = new WorkspaceStore();
    restored.hydrateFromEncodedShare(share.encoded!);
    const restoredFormula = restored.panes
      .flatMap((pane) => pane.tabs)
      .find((tab) => tab.kind === 'formula' && tab.title === 'My Formula');
    expect(restoredFormula?.kind).toBe('formula');
    if (restoredFormula?.kind === 'formula') {
      expect(restoredFormula.invertY).toBe(true);
      expect(restoredFormula.expressions).toHaveLength(1);
      expect(restoredFormula.expressions[0].expression).toBe('d1 - d2 * 2');
      expect(restoredFormula.expressions[0].visible).toBe(false);
    }
  });

  it('detaches FormulaEditorTab into a split pane, focuses existing without duplicating, skips it in URL share, and prunes on FormulaTab close', () => {
    const store = new WorkspaceStore();
    store.ingestRawFiles([{ filename: 'clip_ssimu2.json', raw: makeSeriesJson(32, 84) }]);

    const sourcePaneId = store.panes[0].id;
    const formulaTab = store.openFormulaTab(sourcePaneId);
    store.updateFormulaTab(sourcePaneId, formulaTab.id, { title: 'Custom Metric' });

    const detached = store.detachFormulaEditorToTab(formulaTab.id, sourcePaneId);
    expect(detached).not.toBeNull();
    expect(detached?.kind).toBe('formula-editor');
    expect(detached?.title).toBe('Custom Metric Expressions');
    expect(detached?.formulaTabId).toBe(formulaTab.id);
    expect(store.panes).toHaveLength(2);

    const detachedPane = store.panes.find((pane) => pane.tabs.some((tab) => tab.id === detached!.id))!;
    expect(detachedPane.id).not.toBe(sourcePaneId);
    expect(store.activePaneId).toBe(detachedPane.id);

    // Detaching again focuses the existing formula-editor tab without creating a duplicate.
    store.focusPane(sourcePaneId);
    const refocused = store.detachFormulaEditorToTab(formulaTab.id, sourcePaneId);
    expect(refocused?.id).toBe(detached?.id);
    expect(store.panes).toHaveLength(2);
    expect(store.activePaneId).toBe(detachedPane.id);

    // Mutating expressions from the detached pane's context updates the linked FormulaTab.
    const added = store.addFormulaExpression(detachedPane.id, formulaTab.id, { expression: 'd1 + 1', label: 'A' });
    expect(added).not.toBeNull();
    const linked = store.panes.find((pane) => pane.id === sourcePaneId)?.tabs.find((tab) => tab.id === formulaTab.id);
    expect(linked?.kind === 'formula' && linked.expressions).toHaveLength(1);

    // URL share encoding skips formula-editor tabs cleanly.
    const share = store.buildSharePayload({ precision: 'high' });
    expect(share.allowed).toBe(true);
    const restored = new WorkspaceStore();
    restored.hydrateFromEncodedShare(share.encoded!);
    expect(restored.panes.flatMap((pane) => pane.tabs).some((tab) => tab.kind === 'formula-editor')).toBe(false);

    // Closing the linked FormulaTab automatically prunes the orphan formula-editor tab and its empty pane.
    store.closeTab(sourcePaneId, formulaTab.id);
    expect(store.panes.flatMap((pane) => pane.tabs).some((tab) => tab.kind === 'formula-editor')).toBe(false);
    expect(store.panes).toHaveLength(1);
  });

  it('reorders formula expressions with undo/redo support', () => {
    const store = new WorkspaceStore();
    store.ingestRawFiles([{ filename: 'clip_ssimu2.json', raw: makeSeriesJson(24, 84) }]);

    const paneId = store.panes[0].id;
    const formulaTab = store.openFormulaTab(paneId);
    const first = store.addFormulaExpression(paneId, formulaTab.id, { expression: 'd1', label: 'First' })!;
    const second = store.addFormulaExpression(paneId, formulaTab.id, { expression: 'd1 + 1', label: 'Second' })!;
    const third = store.addFormulaExpression(paneId, formulaTab.id, { expression: 'd1 + 2', label: 'Third' })!;

    store.reorderFormulaExpressions(paneId, formulaTab.id, 2, 0);
    const getIds = () => {
      const tab = store.panes[0].tabs.find((entry) => entry.id === formulaTab.id);
      return tab?.kind === 'formula' ? tab.expressions.map((entry) => entry.id) : [];
    };

    expect(getIds()).toEqual([third.id, first.id, second.id]);

    expect(store.undo()).toBe(true);
    expect(getIds()).toEqual([first.id, second.id, third.id]);

    expect(store.redo()).toBe(true);
    expect(getIds()).toEqual([third.id, first.id, second.id]);
  });
});
