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
    dispatchAction: ReturnType<typeof vi.fn>;
    getWidth: ReturnType<typeof vi.fn>;
    getHeight: ReturnType<typeof vi.fn>;
    getDataURL: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  }> = [];

  return { instances };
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
          getOption: vi.fn(() => ({ dataZoom: [{ start: 0, end: 100 }] })),
          dispatchAction: vi.fn(),
          getWidth: vi.fn(() => 640),
          getHeight: vi.fn(() => 280),
          getDataURL: vi.fn(() => 'data:image/png;base64,iVBORw0KGgo='),
          on: vi.fn(),
          off: vi.fn(),
          resize: vi.fn(),
          dispose: vi.fn(),
        };
        chartMocks.instances.push(instance);
        return instance;
      }),
      connect: vi.fn(),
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
import { WorkspaceStore } from '../store/workspace.svelte';
import { initWasmFromBytes } from '../wasm/client';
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
  exportMocks.copyChartCardToClipboard.mockClear();
  exportMocks.downloadChartCardPng.mockClear();
  window.history.replaceState(null, '', '/');
});

describe('DashboardView', () => {
  it('supports tab creation, renaming, switching, reordering, and closing', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const container = render(DashboardView, { store, onAddFiles: vi.fn() });

    const newTabButton = container.querySelector('button[aria-label="New tab"]') as HTMLButtonElement | null;
    expect(newTabButton).not.toBeNull();
    newTabButton?.click();
    flushSync();

    expect(store.tabs).toHaveLength(2);
    expect(store.activeTab?.title).toBe('Tab 2');

    // Inline rename active tab.
    const renameButton = container.querySelector('button[aria-label="Rename tab Tab 2"]') as HTMLButtonElement | null;
    expect(renameButton).not.toBeNull();
    renameButton?.click();
    flushSync();

    const renameInput = container.querySelector('input[aria-label="Rename tab"]') as HTMLInputElement | null;
    expect(renameInput).not.toBeNull();
    if (renameInput) {
      renameInput.value = 'Comparison';
      renameInput.dispatchEvent(new Event('input', { bubbles: true }));
      renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      flushSync();
    }

    expect(store.tabs[1].title).toBe('Comparison');

    // Reorder active tab left via Alt+ArrowLeft.
    const tabButtons = Array.from(container.querySelectorAll('[role="tab"]')) as HTMLButtonElement[];
    expect(tabButtons).toHaveLength(2);
    tabButtons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true }));
    flushSync();
    expect(store.tabs.map((tab) => tab.title)).toEqual(['Comparison', 'Overview']);

    // Switch to Overview tab.
    const updatedTabs = Array.from(container.querySelectorAll('[role="tab"]')) as HTMLButtonElement[];
    updatedTabs[1].click();
    flushSync();
    expect(store.activeTab?.title).toBe('Overview');

    // Close Overview tab.
    const closeButton = container.querySelector('button[aria-label="Close tab Overview"]') as HTMLButtonElement | null;
    expect(closeButton).not.toBeNull();
    closeButton?.click();
    flushSync();

    expect(store.tabs).toHaveLength(1);
    expect(store.tabs[0].title).toBe('Comparison');
  });

  it('renders metric override, Butteraugli norm toggles, overlays, analytics cadence & worst-frame zoom, and PNG export', async () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const container = render(DashboardView, { store, onAddFiles: vi.fn() });
    const tiles = Array.from(container.querySelectorAll('[data-metric-tile]'));
    expect(tiles).toHaveLength(2);

    const ssimuTile = tiles[0];
    const butterTile = tiles[1];

    // Metric override on first tile: SSIMU2 -> CVVDP -> SSIMU2.
    const cvvdpSwitch = ssimuTile.querySelector('[data-metric-switch="cvvdp"]') as HTMLButtonElement | null;
    expect(cvvdpSwitch).not.toBeNull();
    cvvdpSwitch?.click();
    flushSync();
    expect(store.datasets[0].metric).toBe('cvvdp');
    expect(cvvdpSwitch?.getAttribute('aria-pressed')).toBe('true');

    const ssimuSwitch = ssimuTile.querySelector('[data-metric-switch="ssimu2"]') as HTMLButtonElement | null;
    ssimuSwitch?.click();
    flushSync();
    expect(store.datasets[0].metric).toBe('ssimu2');

    // Butteraugli norm toggles on second tile.
    const qnormToggle = butterTile.querySelector('[data-norm-toggle="qnorm"]') as HTMLButtonElement | null;
    const infToggle = butterTile.querySelector('[data-norm-toggle="inf"]') as HTMLButtonElement | null;
    expect(qnormToggle?.getAttribute('aria-pressed')).toBe('true');
    expect(infToggle?.getAttribute('aria-pressed')).toBe('true');

    qnormToggle?.click();
    flushSync();
    expect(qnormToggle?.getAttribute('aria-pressed')).toBe('false');

    // Overlay controls popover on first tile.
    const overlaysTrigger = ssimuTile.querySelector('[data-overlays-trigger]') as HTMLButtonElement | null;
    overlaysTrigger?.click();
    flushSync();
    const overlaysPopover = ssimuTile.querySelector('[data-overlays-popover]');
    expect(overlaysPopover).not.toBeNull();

    // Add second dataset as overlay on first tile.
    const overlaySelect = ssimuTile.querySelector(
      'select[aria-label="Add overlay dataset"]',
    ) as HTMLSelectElement | null;
    expect(overlaySelect).not.toBeNull();
    if (overlaySelect) {
      overlaySelect.value = store.datasets[1].id;
      overlaySelect.dispatchEvent(new Event('change', { bubbles: true }));
      flushSync();
    }
    expect(store.activeTab?.tiles[0].datasetIds).toHaveLength(2);

    // Open analytics panel, verify cadence badge and worst-frame zoom interaction.
    const analyticsToggle = ssimuTile.querySelector('[data-analytics-toggle]') as HTMLButtonElement | null;
    expect(analyticsToggle).not.toBeNull();
    analyticsToggle?.click();
    flushSync();

    const cadenceBadge = ssimuTile.querySelector('[data-cadence-badge]');
    expect(cadenceBadge?.textContent).toContain('16f cadence');

    const worstRow = ssimuTile.querySelector('[data-worst-span-row]') as HTMLButtonElement | null;
    expect(worstRow).not.toBeNull();
    worstRow?.click();
    flushSync();

    expect(chartMocks.instances[0].dispatchAction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'dataZoom',
        dataZoomIndex: 0,
      }),
    );

    // PNG export buttons (Copy PNG + Save PNG).
    const copyPngButton = ssimuTile.querySelector('button[aria-label="Copy PNG"]') as HTMLButtonElement | null;
    const savePngButton = ssimuTile.querySelector('button[aria-label="Save PNG"]') as HTMLButtonElement | null;
    expect(copyPngButton).not.toBeNull();
    expect(savePngButton).not.toBeNull();

    copyPngButton?.click();
    savePngButton?.click();
    await Promise.resolve();
    await tick();

    expect(exportMocks.copyChartCardToClipboard).toHaveBeenCalledTimes(1);
    expect(exportMocks.downloadChartCardPng).toHaveBeenCalledTimes(1);
  });

  it('SharePopover enables Copy Link under 4,096 B and strictly disables it when >= 4,096 B', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    // Case 1: compact dataset well under 4,096 bytes.
    const smallStore = new WorkspaceStore();
    smallStore.ingestRawFiles([
      {
        filename: 'tiny-ssimu2.json',
        raw: JSON.stringify(Array.from({ length: 120 }, (_, i) => [84.5 + Math.sin(i / 4)])),
      },
    ]);

    const smallContainer = render(DashboardView, { store: smallStore, onAddFiles: vi.fn() });
    const smallTrigger = smallContainer.querySelector('[data-share-trigger]') as HTMLButtonElement | null;
    smallTrigger?.click();
    flushSync();

    const smallGauge = smallContainer.querySelector('[data-share-size-gauge]');
    expect(smallGauge?.textContent).toContain('/ 4096 B');
    expect(smallContainer.querySelector('[data-share-blocked-reason]')).toBeNull();

    const smallCopyButton = smallContainer.querySelector('[data-share-copy-button]') as HTMLButtonElement | null;
    expect(smallCopyButton).not.toBeNull();
    expect(smallCopyButton?.disabled).toBe(false);

    smallCopyButton?.click();
    await Promise.resolve();
    await tick();

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain('#d=');

    // Case 2: high-entropy large dataset exceeding 4,096 bytes even in Compact precision.
    const largeStore = new WorkspaceStore();
    let seed = 0x12345678;
    const nextRand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };
    const hugeRows = Array.from({ length: 8000 }, () => [Number((20 + nextRand() * 75).toFixed(2))]);
    largeStore.ingestRawFiles([{ filename: 'huge-noisy-ssimu2.json', raw: JSON.stringify(hugeRows) }]);

    const largeContainer = render(DashboardView, { store: largeStore, onAddFiles: vi.fn() });
    const largeTrigger = largeContainer.querySelector('[data-share-trigger]') as HTMLButtonElement | null;
    largeTrigger?.click();
    flushSync();

    const largeGauge = largeContainer.querySelector('[data-share-size-gauge]');
    expect(largeGauge?.textContent).toContain('/ 4096 B');

    const blockedReason = largeContainer.querySelector('[data-share-blocked-reason]');
    expect(blockedReason).not.toBeNull();
    expect(blockedReason?.textContent).toContain('4096');

    const largeCopyButton = largeContainer.querySelector('[data-share-copy-button]') as HTMLButtonElement | null;
    expect(largeCopyButton).not.toBeNull();
    expect(largeCopyButton?.disabled).toBe(true);
  });

  it('transitions cleanly between LandingView and DashboardView on load and clear', async () => {
    const store = new WorkspaceStore();
    const container = render(App, { store });

    expect(container.querySelector('[data-landing-view]')).not.toBeNull();
    expect(container.querySelector('[data-dashboard-view]')).toBeNull();

    // Click "Load demo clip" to enter DashboardView.
    const landingButtons = Array.from(container.querySelectorAll('button'));
    const demoButton = landingButtons.find((button) => button.textContent?.includes('Load demo clip'));
    expect(demoButton).toBeDefined();
    demoButton?.click();
    await Promise.resolve();
    await tick();
    flushSync();

    expect(container.querySelector('[data-landing-view]')).toBeNull();
    expect(container.querySelector('[data-dashboard-view]')).not.toBeNull();
    expect(container.querySelectorAll('[data-metric-tile]')).toHaveLength(2);

    // Open Datasets drawer and click "Clear all" to return to LandingView.
    const dashButtons = Array.from(container.querySelectorAll('button'));
    const datasetsButton = dashButtons.find((button) => button.textContent?.includes('Datasets'));
    expect(datasetsButton).toBeDefined();
    datasetsButton?.click();
    flushSync();

    const drawer = container.querySelector('[data-dataset-drawer]');
    expect(drawer).not.toBeNull();

    const clearButton = Array.from(drawer?.querySelectorAll('button') ?? []).find((button) =>
      button.textContent?.includes('Clear all'),
    );
    expect(clearButton).toBeDefined();
    clearButton?.click();
    flushSync();

    expect(container.querySelector('[data-dashboard-view]')).toBeNull();
    expect(container.querySelector('[data-landing-view]')).not.toBeNull();
  });
});
