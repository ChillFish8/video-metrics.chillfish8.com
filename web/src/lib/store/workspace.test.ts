import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { generateSampleDatasets } from '../sampleData';
import { buildShareFragment } from '../urlShare';
import { initWasmFromBytes } from '../wasm/client';
import { WorkspaceStore } from './workspace.svelte';

const currentDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(currentDir, '../wasm/pkg/metrics_wasm_bg.wasm');

beforeAll(() => {
  const bytes = readFileSync(wasmPath);
  initWasmFromBytes(bytes);
});

describe('WorkspaceStore', () => {
  it('ingests multiple files, creates overview tiles, and reports per-file errors', () => {
    const store = new WorkspaceStore();
    const samples = generateSampleDatasets();

    const result = store.ingestRawFiles([samples[0], { filename: 'broken.json', raw: '[hello]' }, samples[1]]);

    expect(result.added).toHaveLength(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].filename).toBe('broken.json');

    expect(store.hasDatasets).toBe(true);
    expect(store.datasets).toHaveLength(2);
    expect(store.tabs).toHaveLength(1);
    expect(store.activeTab?.title).toBe('Overview');
    expect(store.activeTab?.tiles).toHaveLength(2);
    expect(store.activeTab?.tiles[0].invertY).toBe(false);
    expect(store.activeTab?.tiles[1].invertY).toBe(true);
  });

  it('supports tab add, rename, reorder, duplicate, and close', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const overviewId = store.tabs[0].id;
    const tab2 = store.addTab('Details');
    const tab3 = store.addTab('Extras');

    expect(store.tabs.map((tab) => tab.title)).toEqual(['Overview', 'Details', 'Extras']);
    expect(store.activeTabId).toBe(tab3.id);

    store.renameTab(tab2.id, 'Comparison');
    expect(store.tabs[1].title).toBe('Comparison');

    store.reorderTabs(2, 0);
    expect(store.tabs.map((tab) => tab.title)).toEqual(['Extras', 'Overview', 'Comparison']);

    const copy = store.duplicateTab(overviewId);
    expect(copy).not.toBeNull();
    expect(copy?.title).toBe('Overview copy');
    expect(copy?.tiles).toHaveLength(2);
    expect(copy?.tiles[0].id).not.toBe(store.tabs[1].tiles[0].id);

    store.closeTab(copy!.id);
    expect(store.tabs).toHaveLength(3);
    expect(store.activeTabId).toBeTruthy();
  });

  it('supports tile add, overlay, reorder, move-to-tab, and close', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const [ds0, ds1] = store.datasets;
    const tab1 = store.tabs[0];
    const tab2 = store.addTab('Second');

    const tile0Id = tab1.tiles[0].id;
    const tile1Id = tab1.tiles[1].id;

    store.addOverlayToTile(tab1.id, tile0Id, ds1.id);
    expect(store.tabs[0].tiles[0].datasetIds).toEqual([ds0.id, ds1.id]);

    store.addOverlayToTile(tab1.id, tile0Id, ds1.id);
    expect(store.tabs[0].tiles[0].datasetIds).toEqual([ds0.id, ds1.id]);

    store.reorderTiles(tab1.id, 0, 1);
    expect(store.tabs[0].tiles.map((tile) => tile.id)).toEqual([tile1Id, tile0Id]);

    store.moveTileToTab(tab1.id, tile0Id, tab2.id);
    expect(store.tabs[0].tiles.map((tile) => tile.id)).toEqual([tile1Id]);
    expect(store.tabs[1].tiles.map((tile) => tile.id)).toEqual([tile0Id]);

    store.removeOverlayFromTile(tab2.id, tile0Id, ds1.id);
    expect(store.tabs[1].tiles[0].datasetIds).toEqual([ds0.id]);

    const addedTile = store.addTile(ds1.id, tab2.id);
    expect(addedTile).not.toBeNull();
    expect(store.tabs[1].tiles).toHaveLength(2);

    store.closeTile(tab2.id, addedTile!.id);
    expect(store.tabs[1].tiles).toHaveLength(1);
  });

  it('recomputes WASM analytics on metric override and outlier sigma changes', () => {
    const store = new WorkspaceStore();
    const raw = JSON.stringify([[8.9], [8.85], [8.8], [8.75], [8.7], [8.65]]);
    store.ingestRawFiles([{ filename: 'series.json', raw }]);

    const dataset = store.datasets[0];
    const tab = store.tabs[0];
    const tile = tab.tiles[0];

    store.setDatasetMetric(dataset.id, 'cvvdp');
    const asCvvdp = store.getDatasetById(dataset.id)!;
    expect(asCvvdp.metric).toBe('cvvdp');
    expect(asCvvdp.metricInferred).toBe(false);
    expect(asCvvdp.report.anomalySignal).toBe('jod_delta');
    expect(asCvvdp.report.summary.pooledScore).toBeCloseTo(8.65, 5);
    expect(store.tabs[0].tiles[0].invertY).toBe(false);

    store.setDatasetMetric(dataset.id, 'butteraugli');
    const asButteraugli = store.getDatasetById(dataset.id)!;
    expect(asButteraugli.metric).toBe('butteraugli');
    expect(asButteraugli.report.anomalySignal).toBe('frame');
    expect(store.tabs[0].tiles[0].invertY).toBe(true);

    store.setTileOutlierSigma(tab.id, tile.id, 4.5);
    expect(store.getDatasetById(dataset.id)?.outlierSigma).toBe(4.5);
    expect(store.tabs[0].tiles[0].outlierSigma).toBe(4.5);
  });

  it('encodes share payloads and hydrates a fresh workspace from URL hash', () => {
    const source = new WorkspaceStore();
    source.loadDemoDatasets();

    const [ds0, ds1] = source.datasets;
    const tab1 = source.tabs[0];
    source.renameTab(tab1.id, 'Main');
    source.addOverlayToTile(tab1.id, tab1.tiles[0].id, ds1.id);

    const share = source.buildSharePayload();
    expect(share.allowed).toBe(true);
    expect(share.encoded).not.toBeNull();
    expect(share.fragmentBytes).toBeLessThan(4096);

    const target = new WorkspaceStore();
    const hydrated = target.hydrateFromUrl(buildShareFragment(share.encoded!), '');
    expect(hydrated).toBe(true);
    expect(target.bootError).toBeNull();
    expect(target.datasets).toHaveLength(2);
    expect(target.datasets[0].name).toBe(ds0.name);
    expect(target.datasets[0].primary).toBeInstanceOf(Float64Array);
    expect(target.datasets[0].report.rollingBaseline).toBeInstanceOf(Float64Array);
    expect(target.tabs).toHaveLength(1);
    expect(target.tabs[0].title).toBe('Main');
    expect(target.tabs[0].tiles[0].datasetIds).toHaveLength(2);
    expect(target.sharedBanner).toEqual({
      precision: share.precision,
      datasetCount: 2,
    });

    const invalidTarget = new WorkspaceStore();
    expect(invalidTarget.hydrateFromUrl('#d=!!!invalid!!!', '')).toBe(false);
    expect(invalidTarget.bootError).toContain('Failed to load shared link');
    expect(invalidTarget.hasDatasets).toBe(false);
  });
});
