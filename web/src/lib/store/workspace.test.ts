import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { generateSampleDatasets } from '../sampleData';
import type { GraphTab } from '../types';
import { buildShareFragment } from '../urlShare';
import { initWasmFromBytes } from '../wasm/client';
import { WorkspaceStore } from './workspace.svelte';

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
    expect(store.panes).toHaveLength(1);
    expect(store.panes[0].tabs).toHaveLength(2);

    const firstTab = store.panes[0].tabs[0] as GraphTab;
    const secondTab = store.panes[0].tabs[1] as GraphTab;
    expect(firstTab.kind).toBe('graph');
    expect(firstTab.invertY).toBe(false);
    expect(secondTab.invertY).toBe(true);

    // Appending a mismatched file leaves store state untouched.
    const appendResult = store.ingestRawFiles([{ filename: 'mismatch.json', raw: makeSeriesJson(240) }]);
    expect(appendResult.added).toHaveLength(0);
    expect(appendResult.errors).toHaveLength(1);
    expect(appendResult.errors[0].message).toContain('Frame count mismatch');
    expect(store.datasets).toHaveLength(2);
    expect(store.panes[0].tabs).toHaveLength(2);
  });

  it('supports Graph and Analytics tabs, splitting, moving with empty-pane pruning, reordering, and dataset deletion', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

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
});
