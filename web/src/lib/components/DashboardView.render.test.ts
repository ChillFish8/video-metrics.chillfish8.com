// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flushSync, mount, tick, unmount, type Component } from 'svelte';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const chartMocks = vi.hoisted(() => {
  const instances: Array<{
    group: string;
    setOption: ReturnType<typeof vi.fn>;
    getOption: ReturnType<typeof vi.fn>;
    convertFromPixel: ReturnType<typeof vi.fn>;
    dispatchAction: ReturnType<typeof vi.fn>;
    getWidth: ReturnType<typeof vi.fn>;
    getHeight: ReturnType<typeof vi.fn>;
    getDataURL: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  }> = [];

  const connect = vi.fn();

  return { instances, connect };
});

vi.mock('../echarts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../echarts')>();
  return {
    ...actual,
    registerChartTheme: vi.fn(() => 'av1ate-dark'),
    echarts: {
      ...actual.echarts,
      init: vi.fn(() => {
        const instance = {
          group: '',
          setOption: vi.fn(),
          getOption: vi.fn(() => ({})),
          convertFromPixel: vi.fn((_finder: unknown, px: number) => px),
          dispatchAction: vi.fn(),
          getWidth: vi.fn(() => 640),
          getHeight: vi.fn(() => 340),
          getDataURL: vi.fn(() => 'data:image/png;base64,iVBORw0KGgo='),
          on: vi.fn(),
          off: vi.fn(),
          resize: vi.fn(),
          dispose: vi.fn(),
        };
        chartMocks.instances.push(instance);
        return instance;
      }),
      connect: chartMocks.connect,
    },
  };
});

const exportMocks = vi.hoisted(() => ({
  copyChartCardToClipboard: vi.fn().mockResolvedValue({ ok: true as const }),
  downloadChartCardPng: vi.fn().mockResolvedValue('demo-ssimu2.png'),
}));

vi.mock('../exportChart', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../exportChart')>();
  return {
    ...actual,
    copyChartCardToClipboard: exportMocks.copyChartCardToClipboard,
    downloadChartCardPng: exportMocks.downloadChartCardPng,
  };
});

import App from '../../App.svelte';
import { GLOBAL_CHART_SYNC_GROUP } from '../echarts';
import { WorkspaceStore } from '../store/workspace.svelte';
import type { GraphTab, LayoutSplitNode } from '../types';
import { buildShareFragment, extractSharePayloadFromUrl } from '../urlShare';
import { decodeSharePayload, initWasmFromBytes } from '../wasm/client';
import DashboardView from './DashboardView.svelte';

const currentDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(currentDir, '../wasm/pkg/metrics_wasm_bg.wasm');

class MockResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const mounted: Array<Record<string, unknown>> = [];

function render<Props extends Record<string, unknown>>(ComponentType: Component<Props>, props: Props): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = mount(ComponentType, { target, props });
  mounted.push(instance);
  flushSync();
  return target;
}

function makeNoisyRows(length: number): number[][] {
  let seed = 0x12345678;
  const nextRand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  return Array.from({ length }, () => [Number((20 + nextRand() * 75).toFixed(2))]);
}

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  }

  const bytes = readFileSync(wasmPath);
  initWasmFromBytes(bytes);
});

afterEach(() => {
  while (mounted.length > 0) {
    const instance = mounted.pop();
    if (instance) {
      unmount(instance);
    }
  }
  document.body.innerHTML = '';
  chartMocks.instances.length = 0;
  chartMocks.connect.mockClear();
  exportMocks.copyChartCardToClipboard.mockClear();
  exportMocks.downloadChartCardPng.mockClear();
  window.history.replaceState(null, '', '/');
});

describe('DashboardView integration', () => {
  it('mounts GlobalTimelineBar, syncs charts with dashed crosshair, and updates window via inputs and reset', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const container = render(DashboardView, { store, onAddFiles: vi.fn() });

    expect(container.querySelector('[data-global-timeline]')).not.toBeNull();
    expect(container.querySelector('[data-compact-stats]')).not.toBeNull();
    expect(container.querySelectorAll('[data-stat-tile]')).toHaveLength(0);
    expect(chartMocks.connect).toHaveBeenCalledWith(GLOBAL_CHART_SYNC_GROUP);

    const lastCall = chartMocks.instances[0]?.setOption.mock.calls.at(-1)?.[0] as {
      axisPointer?: { lineStyle?: { type?: string } };
      xAxis?: { min?: number; max?: number };
    };
    expect(lastCall?.axisPointer?.lineStyle?.type).toBe('dashed');
    expect(lastCall?.xAxis?.min).toBe(0);
    expect(lastCall?.xAxis?.max).toBe(479);

    // Update global window via start/end inputs.
    const startInput = container.querySelector('[data-window-start-input]') as HTMLInputElement;
    const endInput = container.querySelector('[data-window-end-input]') as HTMLInputElement;
    startInput.value = '50';
    startInput.dispatchEvent(new Event('input', { bubbles: true }));
    startInput.dispatchEvent(new Event('change', { bubbles: true }));
    endInput.value = '150';
    endInput.dispatchEvent(new Event('input', { bubbles: true }));
    endInput.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();

    expect(store.windowStart).toBe(50);
    expect(store.windowEnd).toBe(150);

    const zoomedCall = chartMocks.instances[0]?.setOption.mock.calls.at(-1)?.[0] as {
      xAxis?: { min?: number; max?: number };
    };
    expect(zoomedCall?.xAxis?.min).toBe(50);
    expect(zoomedCall?.xAxis?.max).toBe(150);

    // Reset global window.
    const resetButton = container.querySelector('[data-window-reset]') as HTMLButtonElement;
    expect(resetButton.disabled).toBe(false);
    resetButton.click();
    flushSync();

    expect(store.windowStart).toBe(0);
    expect(store.windowEnd).toBe(479);
  });

  it('supports editor-pane Graph/Analytics tabs, splitting, orientation toggle, Overlays, and Chart Settings prune mode', async () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const container = render(DashboardView, { store, onAddFiles: vi.fn() });

    // Open Overlays dropdown, toggle second dataset on, close with Escape.
    const overlaysTrigger = container.querySelector('[data-dataset-overlays-trigger]') as HTMLButtonElement;
    overlaysTrigger.click();
    flushSync();

    const overlaysPopover = container.querySelector('[data-dataset-overlays-popover]');
    expect(overlaysPopover).not.toBeNull();

    const checkboxes = Array.from(overlaysPopover!.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    expect(checkboxes).toHaveLength(2);
    checkboxes[1].click();
    flushSync();

    const activeGraphTab = store.panes[0].tabs[0] as GraphTab;
    expect(activeGraphTab.datasetIds).toHaveLength(2);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-dataset-overlays-popover]')).toBeNull();

    // Open Chart Settings popover, switch outlierMode to 'prune', verify no outlier scatter series, close on outside click.
    const settingsTrigger = container.querySelector('[data-chart-settings-trigger]') as HTMLButtonElement;
    settingsTrigger.click();
    flushSync();

    const settingsPopover = container.querySelector('[data-chart-settings-popover]');
    expect(settingsPopover).not.toBeNull();

    const pruneButton = settingsPopover!.querySelector('[data-outlier-mode="prune"]') as HTMLButtonElement;
    pruneButton.click();
    flushSync();

    expect((store.panes[0].tabs[0] as GraphTab).outlierMode).toBe('prune');
    const prunedOption = chartMocks.instances[0]?.setOption.mock.calls.at(-1)?.[0] as {
      series?: { id?: string }[];
    };
    expect(prunedOption?.series?.some((entry) => entry.id === '__outliers_bad')).toBe(false);

    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-chart-settings-popover]')).toBeNull();

    // Split pane side-by-side and toggle orientation to stacked.
    const splitHorizontal = container.querySelector('[data-split-horizontal]') as HTMLButtonElement;
    splitHorizontal.click();
    flushSync();

    expect(store.panes).toHaveLength(2);
    expect(container.querySelector('[data-pane-grid]')?.getAttribute('data-orientation')).toBe('horizontal');

    const stackedBtn = container.querySelector('[data-pane-orientation="vertical"]') as HTMLButtonElement;
    stackedBtn.click();
    flushSync();
    expect(store.paneOrientation).toBe('vertical');
    expect(container.querySelector('[data-pane-grid]')?.getAttribute('data-orientation')).toBe('vertical');

    // Open an Analytics tab and click a worst-frame row to zoom the global window.
    store.openAnalyticsTab(store.datasets[0].id, store.panes[1].id);
    flushSync();

    const cadenceBadge = container.querySelector('[data-cadence-badge]');
    expect(cadenceBadge?.textContent).toContain('16f cadence');

    const worstRow = container.querySelector('[data-worst-span-row]') as HTMLButtonElement;
    worstRow.click();
    flushSync();
    expect(store.isWindowZoomed).toBe(true);

    // PNG export works.
    const copyPng = container.querySelector('button[aria-label="Copy PNG"]') as HTMLButtonElement;
    const savePng = container.querySelector('button[aria-label="Save PNG"]') as HTMLButtonElement;
    copyPng.click();
    savePng.click();
    await Promise.resolve();
    await tick();
    expect(exportMocks.copyChartCardToClipboard).toHaveBeenCalledTimes(1);
    expect(exportMocks.downloadChartCardPng).toHaveBeenCalledTimes(1);
  });

  it('SharePopover closes on outside click/Escape, blocks 8000f full share, and enables Copy Link with Only selected window', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const largeStore = new WorkspaceStore();
    largeStore.ingestRawFiles([{ filename: 'huge-noisy-ssimu2.json', raw: JSON.stringify(makeNoisyRows(8000)) }]);
    largeStore.setGlobalWindow(2500, 2699);

    const container = render(DashboardView, { store: largeStore, onAddFiles: vi.fn() });
    const trigger = container.querySelector('[data-share-trigger]') as HTMLButtonElement;
    trigger.click();
    flushSync();

    // Full 8,000f payload is blocked.
    expect(container.querySelector('[data-share-blocked-reason]')).not.toBeNull();
    const copyButton = container.querySelector('[data-share-copy-button]') as HTMLButtonElement;
    expect(copyButton.disabled).toBe(true);

    // Enabling "Only selected window" brings payload < 4 KB and enables Copy Link.
    const windowOnlyCheckbox = container.querySelector('[data-share-window-only]') as HTMLInputElement;
    windowOnlyCheckbox.click();
    flushSync();

    expect(container.querySelector('[data-share-blocked-reason]')).toBeNull();
    expect(copyButton.disabled).toBe(false);

    copyButton.click();
    await Promise.resolve();
    await tick();

    expect(writeText).toHaveBeenCalledTimes(1);
    const copiedUrl = writeText.mock.calls[0][0] as string;
    const hashPart = copiedUrl.slice(copiedUrl.indexOf('#'));
    const encoded = extractSharePayloadFromUrl(hashPart, '');
    expect(encoded).not.toBeNull();
    const decoded = decodeSharePayload(encoded!);
    expect(decoded.startFrameOffset).toBe(2500);
    expect(decoded.datasets[0].frameCount).toBe(200);

    // Escape closes SharePopover.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-share-popover]')).toBeNull();
  });

  it('auto-loads #d= share URLs into DashboardView on mount and on hashchange without client-side copy', async () => {
    const source = new WorkspaceStore();
    source.loadDemoDatasets();
    source.setFps(24);
    source.setGlobalWindow(100, 299);
    const share = source.buildSharePayload({ windowOnly: true });
    expect(share.allowed).toBe(true);

    window.history.replaceState(null, '', `/${buildShareFragment(share.encoded!)}`);

    const store = new WorkspaceStore();
    const container = render(App, { store });

    // Wait for onMount initWasm().then(...) to resolve.
    await Promise.resolve();
    await tick();
    flushSync();

    expect(container.querySelector('[data-landing-view]')).toBeNull();
    expect(container.querySelector('[data-dashboard-view]')).not.toBeNull();
    expect(store.hasDatasets).toBe(true);
    expect(store.startFrameOffset).toBe(100);
    expect(store.fps).toBe(24);
    expect(container.textContent).not.toContain('100% client-side');
    expect(container.textContent).not.toContain('computed locally in your browser');

    // Triggering hashchange with a different #d= payload re-hydrates the workspace.
    source.setGlobalWindow(200, 250);
    const secondShare = source.buildSharePayload({ windowOnly: true });
    window.history.replaceState(null, '', `/${buildShareFragment(secondShare.encoded!)}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await Promise.resolve();
    await tick();
    flushSync();

    expect(store.startFrameOffset).toBe(200);
    expect(store.frameCount).toBe(51);
  });

  it('transitions cleanly between LandingView and DashboardView on load, rejects mismatched drops, and clears', async () => {
    const store = new WorkspaceStore();
    const container = render(App, { store });

    expect(container.querySelector('[data-landing-view]')).not.toBeNull();
    expect(container.querySelector('[data-dashboard-view]')).toBeNull();

    const demoButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Load demo clip'),
    );
    demoButton?.click();
    await Promise.resolve();
    await tick();
    flushSync();

    expect(container.querySelector('[data-landing-view]')).toBeNull();
    expect(container.querySelector('[data-dashboard-view]')).not.toBeNull();
    expect(store.datasets).toHaveLength(2);

    // Mismatched append does not corrupt existing datasets or tabs.
    const mismatchResult = store.ingestRawFiles([
      { filename: 'bad-len.json', raw: JSON.stringify(Array.from({ length: 120 }, () => [80])) },
    ]);
    expect(mismatchResult.added).toHaveLength(0);
    expect(mismatchResult.errors).toHaveLength(1);
    expect(store.datasets).toHaveLength(2);

    // Open Datasets drawer and click Clear all to return to LandingView.
    const datasetsButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Datasets'),
    );
    datasetsButton?.click();
    flushSync();

    const drawer = container.querySelector('[data-dataset-drawer]');
    expect(drawer).not.toBeNull();

    const clearButton = Array.from(drawer!.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Clear all'),
    );
    clearButton?.click();
    flushSync();

    expect(container.querySelector('[data-dashboard-view]')).toBeNull();
    expect(container.querySelector('[data-landing-view]')).not.toBeNull();
  });

  it('places layout helper controls inside HeaderBar with no main toolbar and supports single/horizontal/vertical/equalize and nested split gutter drag', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const container = render(DashboardView, { store, onAddFiles: vi.fn() });

    const header = container.querySelector('header')!;
    const main = container.querySelector('main')!;
    expect(header.querySelector('[data-header-layout-controls]')).not.toBeNull();
    expect(main.querySelector('[data-pane-orientation]')).toBeNull();

    // Clicking side-by-side from 1 pane splits into 2 panes.
    const horizontalBtn = header.querySelector<HTMLButtonElement>('[data-layout-preset="horizontal"]')!;
    const verticalBtn = header.querySelector<HTMLButtonElement>('[data-layout-preset="vertical"]')!;
    const singleBtn = header.querySelector<HTMLButtonElement>('[data-layout-preset="single"]')!;
    const equalizeBtn = header.querySelector<HTMLButtonElement>('[data-layout-equalize]')!;

    expect(equalizeBtn.disabled).toBe(true);
    horizontalBtn.click();
    flushSync();

    expect(store.panes).toHaveLength(2);
    expect(store.paneOrientation).toBe('horizontal');
    expect(equalizeBtn.disabled).toBe(false);

    // Dock an analytics tab onto the right pane's bottom edge -> nested H+V split tree.
    const rightPaneId = store.panes[1].id;
    const analyticsTab = store.openAnalyticsTab(store.datasets[0].id, rightPaneId)!;
    store.dockTabToPane(rightPaneId, analyticsTab.id, rightPaneId, 'bottom');
    flushSync();

    const horizontalSplitEl = container.querySelector<HTMLDivElement>(
      '[data-split-node][data-split-orientation="horizontal"]',
    );
    const verticalSplitEl = container.querySelector<HTMLDivElement>(
      '[data-split-node][data-split-orientation="vertical"]',
    );
    expect(horizontalSplitEl).not.toBeNull();
    expect(verticalSplitEl).not.toBeNull();

    // Drag horizontal split gutter to 70% and verify ratio updates, then double-click resets to 0.5.
    vi.spyOn(horizontalSplitEl!, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 600,
      width: 1000,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const rootSplitId = horizontalSplitEl!.getAttribute('data-split-node')!;
    const gutter = container.querySelector<HTMLDivElement>(`[data-split-gutter="${rootSplitId}"]`)!;
    const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(pointerDown, 'button', { value: 0 });
    Object.defineProperty(pointerDown, 'pointerId', { value: 1 });
    gutter.dispatchEvent(pointerDown);

    const pointerMove = new Event('pointermove', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(pointerMove, 'pointerId', { value: 1 });
    Object.defineProperty(pointerMove, 'clientX', { value: 700 });
    gutter.dispatchEvent(pointerMove);

    const pointerUp = new Event('pointerup', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(pointerUp, 'pointerId', { value: 1 });
    gutter.dispatchEvent(pointerUp);
    flushSync();

    expect((store.layoutTree as LayoutSplitNode).ratio).toBeCloseTo(0.7, 4);

    // Equalize button resets resized split ratio.
    equalizeBtn.click();
    flushSync();
    expect((store.layoutTree as LayoutSplitNode).ratio).toBeCloseTo(0.5, 4);

    // Resize again and verify double-click on gutter resets ratio to 0.5.
    store.resizeSplit(rootSplitId, 0.3);
    flushSync();
    expect((store.layoutTree as LayoutSplitNode).ratio).toBeCloseTo(0.3, 4);

    gutter.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    flushSync();
    expect((store.layoutTree as LayoutSplitNode).ratio).toBeCloseTo(0.5, 4);

    // Stacked button switches layout to uniform vertical.
    verticalBtn.click();
    flushSync();
    expect(store.paneOrientation).toBe('vertical');
    expect(container.querySelector('[data-pane-grid]')?.getAttribute('data-orientation')).toBe('vertical');

    // Single pane button merges all tabs without losing any tab.
    const totalTabsBefore = store.panes.reduce((sum, pane) => sum + pane.tabs.length, 0);
    singleBtn.click();
    flushSync();
    expect(store.panes).toHaveLength(1);
    expect(store.panes[0].tabs).toHaveLength(totalTabsBefore);
  });
});
