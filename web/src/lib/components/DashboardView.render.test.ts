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
  downloadShareBundle: vi.fn((_json: string, filename: string) => filename),
}));

vi.mock('../exportChart', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../exportChart')>();
  return {
    ...actual,
    copyChartCardToClipboard: exportMocks.copyChartCardToClipboard,
    downloadChartCardPng: exportMocks.downloadChartCardPng,
  };
});

vi.mock('../shareBundle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shareBundle')>();
  return {
    ...actual,
    downloadShareBundle: exportMocks.downloadShareBundle,
  };
});

import App from '../../App.svelte';
import { GLOBAL_CHART_SYNC_GROUP } from '../echarts';
import { MIN_VERTICAL_ROW_HEIGHT, SPLIT_GUTTER_PX } from '../layoutTree';
import { WorkspaceStore } from '../store/workspace.svelte';
import { EDITOR_PANE_DRAG_MIME, EDITOR_TAB_DRAG_MIME, tabDrag } from '../tabDrag.svelte';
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
  exportMocks.downloadShareBundle.mockClear();
  tabDrag.end();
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

    // Update global window via timeline range sliders.
    const startSlider = container.querySelector('input[aria-label="Start frame slider"]') as HTMLInputElement;
    const endSlider = container.querySelector('input[aria-label="End frame slider"]') as HTMLInputElement;
    startSlider.value = '50';
    startSlider.dispatchEvent(new Event('input', { bubbles: true }));
    endSlider.value = '150';
    endSlider.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();

    expect(store.windowStart).toBe(50);
    expect(store.windowEnd).toBe(150);

    const zoomedCall = chartMocks.instances[0]?.setOption.mock.calls.at(-1)?.[0] as {
      xAxis?: { min?: number; max?: number };
    };
    expect(zoomedCall?.xAxis?.min).toBe(50);
    expect(zoomedCall?.xAxis?.max).toBe(150);

    // Reset global window.
    store.resetGlobalWindow();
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

    // Pane split and close-pane buttons are removed from PaneTabBar.
    expect(container.querySelector('[data-split-horizontal]')).toBeNull();
    expect(container.querySelector('[data-split-vertical]')).toBeNull();
    expect(container.querySelector('[data-close-pane]')).toBeNull();

    // Split pane side-by-side via HeaderBar layout preset and toggle orientation to stacked.
    const splitHorizontal = container.querySelector('[data-layout-preset="horizontal"]') as HTMLButtonElement;
    splitHorizontal.click();
    flushSync();

    expect(store.panes).toHaveLength(2);
    expect(container.querySelector('[data-pane-grid]')?.getAttribute('data-orientation')).toBe('horizontal');

    const stackedBtn = container.querySelector('[data-layout-preset="vertical"]') as HTMLButtonElement;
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

    // PNG export via Save dropdown on the tab bar works.
    const saveTrigger = container.querySelector('[data-save-chart-trigger]') as HTMLButtonElement;
    saveTrigger.click();
    flushSync();
    const copyPng = container.querySelector('[data-copy-png-action]') as HTMLButtonElement;
    copyPng.click();
    await Promise.resolve();
    await tick();

    saveTrigger.click();
    flushSync();
    const savePng = container.querySelector('[data-save-png-action]') as HTMLButtonElement;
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
    expect(trigger.textContent?.trim()).toBe('Share');
    trigger.click();
    flushSync();

    // Full 8,000f payload is blocked in Link mode.
    expect(container.querySelector('[data-share-blocked-reason]')).not.toBeNull();
    const copyButton = container.querySelector('[data-share-copy-button]') as HTMLButtonElement;
    expect(copyButton.disabled).toBe(true);

    // Switching to File mode allows uncapped JSON bundle export with Lossless selected by default.
    const fileModeTab = container.querySelector('[data-share-mode="file"]') as HTMLButtonElement;
    fileModeTab.click();
    flushSync();

    const losslessButton = container.querySelector('[data-bundle-quality="lossless"]') as HTMLButtonElement;
    expect(losslessButton).not.toBeNull();
    expect(losslessButton.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-bundle-size-readout]')).not.toBeNull();

    const saveFileButton = container.querySelector('[data-share-save-file-button]') as HTMLButtonElement;
    expect(saveFileButton.disabled).toBe(false);
    saveFileButton.click();
    flushSync();
    expect(exportMocks.downloadShareBundle).toHaveBeenCalledTimes(1);

    // Switch back to Link mode and verify "Only selected window" brings payload < 4 KB and enables Copy Link.
    const linkModeTab = container.querySelector('[data-share-mode="link"]') as HTMLButtonElement;
    linkModeTab.click();
    flushSync();

    const windowOnlyCheckbox = container.querySelector('[data-share-window-only]') as HTMLInputElement;
    windowOnlyCheckbox.click();
    flushSync();

    const activeCopyButton = container.querySelector('[data-share-copy-button]') as HTMLButtonElement;
    expect(container.querySelector('[data-share-blocked-reason]')).toBeNull();
    expect(activeCopyButton.disabled).toBe(false);

    activeCopyButton.click();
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

    // Clearing the workspace via clearAll removes the #d= share fragment from browser history.
    store.clearAll();
    flushSync();
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('');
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

    // Open Datasets dropdown popover and click Clear all to return to LandingView.
    const datasetsButton = container.querySelector<HTMLButtonElement>('[data-datasets-trigger]');
    expect(datasetsButton).not.toBeNull();
    expect(datasetsButton?.textContent).toContain('Datasets');
    expect(datasetsButton?.querySelector('[data-datasets-count]')?.textContent).toBe('(2)');
    datasetsButton?.click();
    flushSync();

    const popover = container.querySelector('[data-datasets-popover]');
    expect(popover).not.toBeNull();

    const clearButton = popover!.querySelector<HTMLButtonElement>('[data-datasets-clear-all]');
    clearButton?.click();
    flushSync();

    expect(container.querySelector('[data-dashboard-view]')).toBeNull();
    expect(container.querySelector('[data-landing-view]')).not.toBeNull();
  });

  it('places layout helper controls inside HeaderBar with no main toolbar and supports single/horizontal/vertical/equalize and nested split gutter drag', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();
    store.setSinglePaneLayout();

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

  it('renders an always-present bottom drop zone in a scrollable main container, highlights on tab dragover, and stacks a new bottom row on drop', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();
    store.setSinglePaneLayout();

    const container = render(DashboardView, { store, onAddFiles: vi.fn() });

    const main = container.querySelector('main')!;
    expect(main.className).toContain('overflow-y-auto');

    const paneGrid = container.querySelector<HTMLDivElement>('[data-pane-grid]')!;
    expect(paneGrid.style.minHeight).toBe(`${MIN_VERTICAL_ROW_HEIGHT}px`);

    const bottomZone = container.querySelector<HTMLDivElement>('[data-bottom-drop-zone]')!;
    expect(bottomZone).not.toBeNull();
    expect(bottomZone.getAttribute('data-drop-active')).toBe('false');
    expect(bottomZone.textContent?.trim()).toBe('');

    const sourcePaneId = store.panes[0].id;
    const draggedTabId = store.panes[0].tabs[1].id;
    const payload = JSON.stringify({ paneId: sourcePaneId, tabId: draggedTabId });
    const dataTransfer = {
      types: [EDITOR_TAB_DRAG_MIME],
      getData: (mime: string) => (mime === EDITOR_TAB_DRAG_MIME ? payload : ''),
    };

    tabDrag.begin({
      paneId: sourcePaneId,
      tabId: draggedTabId,
      index: 1,
      sourceTabCount: store.panes[0].tabs.length,
    });
    flushSync();

    expect(bottomZone.textContent).toContain('Drop tab here to stack below');

    const dragOverEvent = new Event('dragover', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(dragOverEvent, 'dataTransfer', { value: dataTransfer });
    bottomZone.dispatchEvent(dragOverEvent);
    flushSync();

    expect(dragOverEvent.defaultPrevented).toBe(true);
    expect(bottomZone.getAttribute('data-drop-active')).toBe('true');

    const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(dropEvent, 'dataTransfer', { value: dataTransfer });
    bottomZone.dispatchEvent(dropEvent);
    flushSync();

    expect(dropEvent.defaultPrevented).toBe(true);
    expect(bottomZone.getAttribute('data-drop-active')).toBe('false');
    expect(tabDrag.current).toBeNull();
    expect(store.panes).toHaveLength(2);
    expect(store.paneOrientation).toBe('vertical');
    expect(store.panes[1].tabs.map((tab) => tab.id)).toEqual([draggedTabId]);
    expect((store.layoutTree as LayoutSplitNode).orientation).toBe('vertical');
    expect(paneGrid.style.minHeight).toBe(`${2 * MIN_VERTICAL_ROW_HEIGHT + SPLIT_GUTTER_PX}px`);

    // MetricChart canvas fills tile height flexibly with no hardcoded inline height.
    const chartBg = container.querySelector<HTMLDivElement>('[data-chart-bg]')!;
    expect(chartBg.style.height).toBe('');
    expect(chartBg.className).toContain('flex-1');

    // Bottom edge workspace height handle resizes the last stacked row independently on drag and resets on double-click.
    const bottomRowId = store.panes[1].id;
    const heightHandle = container.querySelector<HTMLDivElement>('[data-workspace-height-handle]')!;
    expect(heightHandle).not.toBeNull();

    const down = new Event('pointerdown', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(down, 'button', { value: 0 });
    Object.defineProperty(down, 'pointerId', { value: 3 });
    Object.defineProperty(down, 'clientY', { value: 930 });
    heightHandle.dispatchEvent(down);

    const move = new Event('pointermove', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(move, 'pointerId', { value: 3 });
    Object.defineProperty(move, 'clientY', { value: 1090 });
    heightHandle.dispatchEvent(move);

    const up = new Event('pointerup', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(up, 'pointerId', { value: 3 });
    heightHandle.dispatchEvent(up);
    flushSync();

    expect(store.rowHeights[bottomRowId]).toBe(MIN_VERTICAL_ROW_HEIGHT + 160);
    expect(paneGrid.style.minHeight).toBe(`${2 * MIN_VERTICAL_ROW_HEIGHT + 160 + SPLIT_GUTTER_PX}px`);

    heightHandle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    flushSync();
    expect(store.rowHeights[bottomRowId]).toBeUndefined();
    expect(paneGrid.style.minHeight).toBe(`${2 * MIN_VERTICAL_ROW_HEIGHT + SPLIT_GUTTER_PX}px`);

    // HeaderBar Reset button clears all loaded datasets and panes.
    const resetBtn = container.querySelector<HTMLButtonElement>('[data-header-reset]')!;
    expect(resetBtn).not.toBeNull();
    resetBtn.click();
    flushSync();
    expect(store.hasDatasets).toBe(false);
    expect(store.panes).toHaveLength(0);
  });

  it('supports default stacked initial graphs, icon-only + button, custom FPS dropdown, Highlights popover, and Help popover', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();
    store.addHighlightRange({ start: 20, end: 80 });
    store.addHighlightRange({ start: 120, end: 200 });

    const container = render(DashboardView, { store, onAddFiles: vi.fn() });

    // Default stacked initial load: 2 demo datasets -> 2 vertically stacked panes
    expect(store.panes).toHaveLength(2);
    expect(store.paneOrientation).toBe('vertical');

    // PaneTabBar "+" button has aria-label="Add tab" and no "Tab" text
    const addTabTrigger = container.querySelector<HTMLButtonElement>('[data-add-tab-trigger]')!;
    expect(addTabTrigger).not.toBeNull();
    expect(addTabTrigger.getAttribute('aria-label')).toBe('Add tab');
    expect(addTabTrigger.textContent?.trim()).toBe('');

    // HeaderBar custom FPS dropdown supports rational num/den fractions and stays open on inside interaction
    const fpsTrigger = container.querySelector<HTMLButtonElement>('[data-fps-trigger]')!;
    fpsTrigger.click();
    flushSync();

    const fpsPopover = container.querySelector('[data-fps-popover]')!;
    expect(fpsPopover).not.toBeNull();
    const customFpsInput = fpsPopover.querySelector<HTMLInputElement>('[data-fps-custom-input]')!;
    customFpsInput.value = '24000/1001';
    customFpsInput.dispatchEvent(new Event('input', { bubbles: true }));
    fpsPopover.querySelector<HTMLButtonElement>('[data-fps-custom-apply]')!.click();
    flushSync();

    expect(store.fps).toBeCloseTo(24000 / 1001, 6);
    expect(fpsTrigger.textContent).toContain('23.976 fps');
    // Popover stays open after clicking Apply inside it
    expect(container.querySelector('[data-fps-popover]')).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-fps-popover]')).toBeNull();

    // HighlightsPopover shows live count badge, color picker, Global/Local scope, click-to-zoom, delete, Clear all
    const highlightsTrigger = container.querySelector<HTMLButtonElement>('[data-highlights-trigger]')!;
    expect(highlightsTrigger.textContent).toContain('Highlights');
    expect(highlightsTrigger.querySelector('[data-highlights-count]')?.textContent).toBe('(2)');

    highlightsTrigger.click();
    flushSync();

    const highlightsPopover = container.querySelector('[data-highlights-popover]')!;
    expect(highlightsPopover).not.toBeNull();
    expect(highlightsPopover.querySelectorAll('[data-highlight-item]')).toHaveLength(2);

    // Open swatch color picker and pick Cyan on highlight 0 -> stays open
    const swatchBtn = highlightsPopover.querySelector<HTMLButtonElement>('[data-highlight-color-swatch="0"]')!;
    swatchBtn.click();
    flushSync();

    const cyanBtn = highlightsPopover.querySelector<HTMLButtonElement>(
      '[data-highlight-colors="0"] [data-highlight-color="cyan"]',
    )!;
    cyanBtn.click();
    flushSync();
    expect(store.highlightRanges[0].color).toBe('#22d3ee');
    expect(container.querySelector('[data-highlights-popover]')).not.toBeNull();

    // Toggle Local scope on highlight 0 and toggle dataset checkbox -> stays open
    const localBtn = highlightsPopover.querySelector<HTMLButtonElement>(
      '[data-highlight-scope="0"] [data-scope-option="local"]',
    )!;
    localBtn.click();
    flushSync();
    expect(store.highlightRanges[0].datasetIds).toEqual([store.datasets[0].id]);
    expect(container.querySelector('[data-highlights-popover]')).not.toBeNull();

    // Click to zoom on highlight 1
    highlightsPopover.querySelector<HTMLButtonElement>('[data-highlight-zoom="1"]')!.click();
    flushSync();
    expect(store.windowStart).toBe(120);
    expect(store.windowEnd).toBe(200);

    // Two-click delete on highlight 0 -> first click arms confirmation, second click deletes
    const deleteBtn = highlightsPopover.querySelector<HTMLButtonElement>('[data-highlight-delete="0"]')!;
    deleteBtn.click();
    flushSync();
    expect(store.highlightRanges).toHaveLength(2);
    deleteBtn.click();
    flushSync();
    expect(store.highlightRanges).toHaveLength(1);
    expect(highlightsTrigger.querySelector('[data-highlights-count]')?.textContent).toBe('(1)');

    // Two-click Clear all -> first click arms confirmation, second click clears
    const clearAllBtn = highlightsPopover.querySelector<HTMLButtonElement>('[data-highlights-clear-all]')!;
    clearAllBtn.click();
    flushSync();
    expect(store.highlightRanges).toHaveLength(1);
    clearAllBtn.click();
    flushSync();
    expect(store.highlightRanges).toHaveLength(0);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-highlights-popover]')).toBeNull();

    // HelpPopover opens with cheat sheet sections and closes on Escape
    const helpTrigger = container.querySelector<HTMLButtonElement>('[data-help-trigger]')!;
    helpTrigger.click();
    flushSync();

    const helpPopover = container.querySelector('[data-help-popover]')!;
    expect(helpPopover).not.toBeNull();
    expect(helpPopover.textContent).toContain('Zoom & Hover');
    expect(helpPopover.textContent).toContain('Multi-Section Highlights');
    expect(helpPopover.textContent).toContain('Tab Docking & Bottom Stack');
    expect(helpPopover.textContent).toContain('Ctrl/Cmd + Z');
    expect(helpPopover.textContent).toContain('Ctrl/Cmd + Shift + Z');
    expect(helpPopover.textContent).toContain('Share & Saved Sessions');
    expect(helpPopover.textContent).not.toContain(';');
    expect(helpPopover.querySelectorAll('kbd').length).toBeGreaterThanOrEqual(8);
    expect(helpPopover.querySelectorAll('section h3 svg').length).toBe(4);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-help-popover]')).toBeNull();
  });

  it('renders Datasets dropdown popover with count badge, inline rename, metric override, tab actions, remove, and click-away/Escape close', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const onAddFiles = vi.fn();
    const container = render(DashboardView, { store, onAddFiles });

    const trigger = container.querySelector<HTMLButtonElement>('[data-datasets-trigger]')!;
    expect(trigger).not.toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.querySelector('[data-datasets-count]')?.textContent).toBe('(2)');
    expect(container.querySelector('[data-datasets-popover]')).toBeNull();

    trigger.click();
    flushSync();

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const popover = container.querySelector('[data-datasets-popover]')!;
    expect(popover).not.toBeNull();
    expect(popover.className).toContain('w-[32rem]');
    expect(popover.querySelector('[data-datasets-add]')).not.toBeNull();

    const firstId = store.datasets[0].id;
    const secondId = store.datasets[1].id;
    const firstRow = popover.querySelector(`[data-drawer-dataset="${firstId}"]`)!;
    expect(firstRow).not.toBeNull();

    // Start inline rename: Escape cancels rename without closing the popover.
    const renameButton = firstRow.querySelector<HTMLButtonElement>(`button[aria-label^="Rename "]`)!;
    renameButton.click();
    flushSync();

    const renameInput = firstRow.querySelector<HTMLInputElement>('input[aria-label="Dataset name"]')!;
    expect(renameInput).not.toBeNull();
    renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();

    expect(firstRow.querySelector('input[aria-label="Dataset name"]')).toBeNull();
    expect(container.querySelector('[data-datasets-popover]')).not.toBeNull();

    // Inline rename commit via Enter updates store and keeps popover open.
    firstRow.querySelector<HTMLButtonElement>(`button[aria-label^="Rename "]`)!.click();
    flushSync();
    const editInput = firstRow.querySelector<HTMLInputElement>('input[aria-label="Dataset name"]')!;
    editInput.value = 'renamed-clip';
    editInput.dispatchEvent(new Event('input', { bubbles: true }));
    editInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    flushSync();

    expect(store.datasets[0].name).toBe('renamed-clip');
    expect(container.querySelector('[data-datasets-popover]')).not.toBeNull();

    // Metric override updates store and keeps popover open.
    const cvvdpButton = Array.from(firstRow.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'CVVDP',
    )!;
    cvvdpButton.click();
    flushSync();

    expect(store.datasets[0].metric).toBe('cvvdp');
    expect(container.querySelector('[data-datasets-popover]')).not.toBeNull();

    // Open Graph & Analytics tabs keep popover open.
    const initialTabCount = store.panes.reduce((sum, pane) => sum + pane.tabs.length, 0);
    const graphButton = Array.from(firstRow.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Graph',
    )!;
    graphButton.click();
    flushSync();

    const analyticsButton = Array.from(firstRow.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Analytics',
    )!;
    analyticsButton.click();
    flushSync();

    const updatedTabCount = store.panes.reduce((sum, pane) => sum + pane.tabs.length, 0);
    expect(updatedTabCount).toBe(initialTabCount + 2);
    expect(container.querySelector('[data-datasets-popover]')).not.toBeNull();

    // Removing second dataset updates badge count and keeps popover open.
    const secondRow = popover.querySelector(`[data-drawer-dataset="${secondId}"]`)!;
    secondRow.querySelector<HTMLButtonElement>(`button[aria-label^="Remove "]`)!.click();
    flushSync();

    expect(store.datasets).toHaveLength(1);
    expect(trigger.querySelector('[data-datasets-count]')?.textContent).toBe('(1)');
    expect(container.querySelector('[data-datasets-popover]')).not.toBeNull();

    // Clicking outside closes the popover.
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-datasets-popover]')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    // Re-open and press Escape (when not editing inline) closes the popover.
    trigger.click();
    flushSync();
    expect(container.querySelector('[data-datasets-popover]')).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-datasets-popover]')).toBeNull();
  });

  it('supports independent pixel row-height resizing, global keyboard undo/redo ignoring inputs, and outer left/right column drop zones', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const container = render(DashboardView, { store, onAddFiles: vi.fn() });

    // Default stacked layout renders 2 independent fixed-height vertical rows (460px each).
    const topPaneId = store.panes[0].id;
    const bottomPaneId = store.panes[1].id;
    const topRow = container.querySelector<HTMLDivElement>(`[data-vertical-row="${topPaneId}"]`)!;
    const bottomRow = container.querySelector<HTMLDivElement>(`[data-vertical-row="${bottomPaneId}"]`)!;
    expect(topRow).not.toBeNull();
    expect(bottomRow).not.toBeNull();
    expect(topRow.style.height).toBe(`${MIN_VERTICAL_ROW_HEIGHT}px`);
    expect(bottomRow.style.height).toBe(`${MIN_VERTICAL_ROW_HEIGHT}px`);
    expect(topRow.className).toContain('shrink-0');
    expect(bottomRow.className).toContain('shrink-0');

    // Drag horizontal divider beneath top row by +180px -> ONLY top row grows; bottom row stays 460px.
    const rowGutter = container.querySelector<HTMLDivElement>(`[data-row-resize-gutter="${topPaneId}"]`)!;
    expect(rowGutter).not.toBeNull();

    const down = new Event('pointerdown', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(down, 'button', { value: 0 });
    Object.defineProperty(down, 'pointerId', { value: 7 });
    Object.defineProperty(down, 'clientY', { value: 460 });
    rowGutter.dispatchEvent(down);

    const move1 = new Event('pointermove', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(move1, 'pointerId', { value: 7 });
    Object.defineProperty(move1, 'clientY', { value: 560 });
    rowGutter.dispatchEvent(move1);

    const move2 = new Event('pointermove', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(move2, 'pointerId', { value: 7 });
    Object.defineProperty(move2, 'clientY', { value: 640 });
    rowGutter.dispatchEvent(move2);

    const up = new Event('pointerup', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(up, 'pointerId', { value: 7 });
    rowGutter.dispatchEvent(up);
    flushSync();

    expect(topRow.style.height).toBe(`${MIN_VERTICAL_ROW_HEIGHT + 180}px`);
    expect(bottomRow.style.height).toBe(`${MIN_VERTICAL_ROW_HEIGHT}px`);

    // Global Ctrl+Z undoes the entire row drag in a single step, and Ctrl+Shift+Z / Ctrl+Y redoes it.
    const undoEvent = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(undoEvent);
    flushSync();
    expect(undoEvent.defaultPrevented).toBe(true);
    expect(topRow.style.height).toBe(`${MIN_VERTICAL_ROW_HEIGHT}px`);

    const redoShiftZ = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(redoShiftZ);
    flushSync();
    expect(redoShiftZ.defaultPrevented).toBe(true);
    expect(topRow.style.height).toBe(`${MIN_VERTICAL_ROW_HEIGHT + 180}px`);

    // Double-clicking the row divider resets that row to default height; Ctrl+Z undoes the reset, Ctrl+Y redoes it.
    rowGutter.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    flushSync();
    expect(topRow.style.height).toBe(`${MIN_VERTICAL_ROW_HEIGHT}px`);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true }));
    flushSync();
    expect(topRow.style.height).toBe(`${MIN_VERTICAL_ROW_HEIGHT + 180}px`);

    const redoCtrlY = new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(redoCtrlY);
    flushSync();
    expect(redoCtrlY.defaultPrevented).toBe(true);
    expect(topRow.style.height).toBe(`${MIN_VERTICAL_ROW_HEIGHT}px`);

    // Global Ctrl+Z MUST be ignored when focus/target is inside <input>, <textarea>, <select>, or [contenteditable].
    store.setGlobalWindow(40, 140);
    flushSync();
    expect(store.windowStart).toBe(40);

    const textInput = document.createElement('input');
    const textArea = document.createElement('textarea');
    const selectEl = document.createElement('select');
    const editableDiv = document.createElement('div');
    editableDiv.setAttribute('contenteditable', 'true');
    container.append(textInput, textArea, selectEl, editableDiv);

    for (const el of [textInput, textArea, selectEl, editableDiv]) {
      el.focus();
      const blockedUndo = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
      el.dispatchEvent(blockedUndo);
      flushSync();
      expect(blockedUndo.defaultPrevented).toBe(false);
      expect(store.windowStart).toBe(40);
      el.blur();
    }

    // Outer left & right drop zones are hidden while idle and appear during tab drag.
    expect(container.querySelector('[data-left-drop-zone]')).toBeNull();
    expect(container.querySelector('[data-right-drop-zone]')).toBeNull();

    const draggedTabId = store.panes[1].tabs[0].id;
    const payload = JSON.stringify({ paneId: bottomPaneId, tabId: draggedTabId });
    const dataTransfer = {
      types: [EDITOR_TAB_DRAG_MIME],
      getData: (mime: string) => (mime === EDITOR_TAB_DRAG_MIME ? payload : ''),
    };

    tabDrag.begin({
      paneId: bottomPaneId,
      tabId: draggedTabId,
      index: 0,
      sourceTabCount: 1,
    });
    flushSync();

    const leftZone = container.querySelector<HTMLDivElement>('[data-left-drop-zone]')!;
    const rightZone = container.querySelector<HTMLDivElement>('[data-right-drop-zone]')!;
    expect(leftZone).not.toBeNull();
    expect(rightZone).not.toBeNull();
    expect(leftZone.textContent).toContain('New column');
    expect(rightZone.textContent).toContain('New column');

    const overRight = new Event('dragover', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(overRight, 'dataTransfer', { value: dataTransfer });
    rightZone.dispatchEvent(overRight);
    flushSync();
    expect(overRight.defaultPrevented).toBe(true);
    expect(rightZone.getAttribute('data-drop-active')).toBe('true');

    const dropRight = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(dropRight, 'dataTransfer', { value: dataTransfer });
    rightZone.dispatchEvent(dropRight);
    flushSync();

    expect(dropRight.defaultPrevented).toBe(true);
    expect(store.paneOrientation).toBe('horizontal');
    expect(store.panes).toHaveLength(2);
    expect((store.layoutTree as LayoutSplitNode).orientation).toBe('horizontal');
    expect(store.panes[1].tabs.map((tab) => tab.id)).toEqual([draggedTabId]);
    expect(container.querySelector('[data-right-drop-zone]')).toBeNull();
  });

  it('supports pane-group dragging to outer columns & bottom stack and smart Open Graph focus/flash', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const container = render(DashboardView, { store, onAddFiles: vi.fn() });

    const pane0Id = store.panes[0].id;
    const pane1Id = store.panes[1].id;
    const ds0Id = store.datasets[0].id;

    // Add a second tab to pane0 so it is a multi-tab pane group.
    store.openAnalyticsTab(ds0Id, pane0Id);
    flushSync();
    const pane0TabIds = store.panes[0].tabs.map((tab) => tab.id);
    expect(pane0TabIds).toHaveLength(2);

    // Start pane-group drag from pane0's top-left handle.
    const handle = container.querySelector<HTMLButtonElement>(`[data-pane-drag-handle="${pane0Id}"]`)!;
    expect(handle).not.toBeNull();
    const dragStart = new Event('dragstart', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(dragStart, 'dataTransfer', {
      value: { effectAllowed: '', setData: vi.fn() },
    });
    handle.dispatchEvent(dragStart);
    flushSync();

    // Outer left/right drop zones and bottom drop zone appear.
    const rightZone = container.querySelector<HTMLDivElement>('[data-right-drop-zone]')!;
    expect(rightZone).not.toBeNull();

    const panePayload = JSON.stringify({ paneId: pane0Id });
    const paneDataTransfer = {
      types: [EDITOR_PANE_DRAG_MIME],
      getData: (mime: string) => (mime === EDITOR_PANE_DRAG_MIME ? panePayload : ''),
    };

    const dropRight = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(dropRight, 'dataTransfer', { value: paneDataTransfer });
    rightZone.dispatchEvent(dropRight);
    flushSync();

    // Entire pane0 (both tabs) moved into a right column.
    expect(store.paneOrientation).toBe('horizontal');
    expect(store.panes.map((pane) => pane.id)).toEqual([pane1Id, pane0Id]);
    expect(store.panes[1].tabs.map((tab) => tab.id)).toEqual(pane0TabIds);

    // Open Analytics for ds0 on pane1 and click "Open Graph" -> focuses & flashes pane0's existing Graph tab!
    store.openAnalyticsTab(ds0Id, pane1Id);
    flushSync();
    const totalTabsBefore = store.panes.reduce((sum, pane) => sum + pane.tabs.length, 0);

    const openGraphBtn = container.querySelector<HTMLButtonElement>(
      `[data-editor-pane="${pane1Id}"] [data-open-graph]`,
    )!;
    expect(openGraphBtn).not.toBeNull();
    openGraphBtn.click();
    flushSync();

    expect(store.activePaneId).toBe(pane0Id);
    expect(store.flashedPaneId).toBe(pane0Id);
    expect(store.panes.reduce((sum, pane) => sum + pane.tabs.length, 0)).toBe(totalTabsBefore);
    expect(container.querySelector(`[data-editor-pane="${pane0Id}"]`)?.getAttribute('data-pane-flashed')).toBe('true');
  });

  it('unfocuses the active pane when clicking outside any editor pane and preserves the timeline sparkline', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const container = render(DashboardView, { store, onAddFiles: vi.fn() });

    const pane0Id = store.panes[0].id;
    const pane1Id = store.panes[1].id;
    const pane0El = container.querySelector<HTMLElement>(`[data-editor-pane="${pane0Id}"]`)!;
    const pane1El = container.querySelector<HTMLElement>(`[data-editor-pane="${pane1Id}"]`)!;
    expect(store.activePaneId).toBe(pane0Id);
    expect(pane0El.getAttribute('data-active-pane')).toBe('true');

    // Pointer down on dead <main> background outside any [data-editor-pane] clears active pane focus
    const main = container.querySelector('main')!;
    main.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    flushSync();

    expect(store.activePaneId).toBeNull();
    expect(pane0El.getAttribute('data-active-pane')).toBe('false');
    expect(pane1El.getAttribute('data-active-pane')).toBe('false');
    expect(container.querySelector('[data-global-timeline]')).not.toBeNull();
    expect(container.querySelector('[data-timeline-sparkline]')).not.toBeNull();
  });

  it('distributes nested vertical stack heights evenly inside horizontal splits while keeping top-level vertical stacks fixed-height', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();
    store.splitPane(store.panes[1].id, 'vertical');

    const container = render(DashboardView, { store, onAddFiles: vi.fn() });
    expect(store.panes).toHaveLength(3);
    const [pane0Id, pane1Id, pane2Id] = store.panes.map((pane) => pane.id);

    // Top-level vertical stack keeps fixed pixel row heights and shrink-0.
    const topLevelVertical = container.querySelector<HTMLDivElement>(
      '[data-split-node][data-split-orientation="vertical"]',
    )!;
    expect(topLevelVertical).not.toBeNull();
    expect(topLevelVertical.className.split(/\s+/)).not.toContain('flex-1');

    for (const paneId of [pane0Id, pane1Id, pane2Id]) {
      const row = container.querySelector<HTMLDivElement>(`[data-vertical-row="${paneId}"]`)!;
      expect(row.className).toContain('shrink-0');
      expect(row.style.height).toBe(`${MIN_VERTICAL_ROW_HEIGHT}px`);
      expect(row.style.flex).toBe('');
    }

    // Move 3rd pane to the right side -> horizontal root with 2-row vertical stack on left and 1 pane on right.
    store.dockPaneToSide(pane2Id, 'right');
    flushSync();

    const horizontalRoot = container.querySelector<HTMLDivElement>(
      '[data-split-node][data-split-orientation="horizontal"]',
    )!;
    expect(horizontalRoot.className).toContain('items-stretch');

    const nestedVertical = horizontalRoot.querySelector<HTMLDivElement>(
      '[data-split-node][data-split-orientation="vertical"]',
    )!;
    expect(nestedVertical.className).toContain('flex-1');

    for (const paneId of [pane0Id, pane1Id]) {
      const row = nestedVertical.querySelector<HTMLDivElement>(`[data-vertical-row="${paneId}"]`)!;
      expect(row.className).toContain('min-h-[260px]');
      expect(row.className).not.toContain('shrink-0');
      expect(row.style.height).toBe('');
      expect(row.style.flex).toBe(`${MIN_VERTICAL_ROW_HEIGHT} 1 0px`);
    }

    // Single leaf pane in the right column fills 100% of column height with min-h-[320px].
    const sideLeafWrapper = container.querySelector<HTMLElement>(`[data-editor-pane="${pane2Id}"]`)!.parentElement!;
    expect(sideLeafWrapper.className).toContain('flex-1');
    expect(sideLeafWrapper.className).toContain('min-h-[320px]');

    // Dragging the row gutter inside the nested vertical stack adjusts proportional flex weights.
    const rowGutter = nestedVertical.querySelector<HTMLDivElement>(`[data-row-resize-gutter="${pane0Id}"]`)!;
    const down = new Event('pointerdown', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(down, 'button', { value: 0 });
    Object.defineProperty(down, 'pointerId', { value: 11 });
    Object.defineProperty(down, 'clientY', { value: 400 });
    rowGutter.dispatchEvent(down);

    const move = new Event('pointermove', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(move, 'pointerId', { value: 11 });
    Object.defineProperty(move, 'clientY', { value: 520 });
    rowGutter.dispatchEvent(move);

    const up = new Event('pointerup', { bubbles: true, cancelable: true }) as PointerEvent;
    Object.defineProperty(up, 'pointerId', { value: 11 });
    rowGutter.dispatchEvent(up);
    flushSync();

    const row0 = nestedVertical.querySelector<HTMLDivElement>(`[data-vertical-row="${pane0Id}"]`)!;
    const row1 = nestedVertical.querySelector<HTMLDivElement>(`[data-vertical-row="${pane1Id}"]`)!;
    expect(row0.style.height).toBe('');
    expect(row0.style.flex).toBe(`${MIN_VERTICAL_ROW_HEIGHT + 120} 1 0px`);
    expect(row1.style.flex).toBe(`${MIN_VERTICAL_ROW_HEIGHT} 1 0px`);
  });
});
