// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flushSync, mount, unmount, type Component, type ComponentProps } from 'svelte';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const chartMocks = vi.hoisted(() => {
  const instances: Array<{
    group: string;
    setOption: ReturnType<typeof vi.fn>;
    getOption: ReturnType<typeof vi.fn>;
    dispatchAction: ReturnType<typeof vi.fn>;
    convertFromPixel: ReturnType<typeof vi.fn>;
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
          getOption: vi.fn(() => ({})),
          dispatchAction: vi.fn(),
          convertFromPixel: vi.fn((_finder: unknown, px: number) => px),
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
      connect: vi.fn(),
    },
  };
});

const exportMocks = vi.hoisted(() => ({
  copyChartCardToClipboard: vi.fn().mockResolvedValue({ ok: true as const }),
  downloadChartCardPng: vi.fn().mockResolvedValue('clip-a.png'),
}));

vi.mock('../exportChart', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../exportChart')>();
  return {
    ...actual,
    copyChartCardToClipboard: exportMocks.copyChartCardToClipboard,
    downloadChartCardPng: exportMocks.downloadChartCardPng,
  };
});

import { WorkspaceStore } from '../store/workspace.svelte';
import { EDITOR_PANE_DRAG_MIME, EDITOR_TAB_DRAG_MIME, tabDrag } from '../tabDrag.svelte';
import type { AnalyticsReport, EditorPaneState, EditorTab, GraphTab, WorkspaceDataset } from '../types';
import { analyzeSeries, initWasmFromBytes } from '../wasm/client';
import AnalyticsTabView from './AnalyticsTabView.svelte';
import EditorPane from './EditorPane.svelte';
import GraphTabView from './GraphTabView.svelte';
import PaneTabBar from './PaneTabBar.svelte';

const currentDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(currentDir, '../wasm/pkg/metrics_wasm_bg.wasm');

class MockResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const mounted: Array<Record<string, unknown>> = [];

function render<Props extends Record<string, any>>(ComponentType: Component<Props>, props: Props): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = mount(ComponentType, { target, props });
  mounted.push(instance);
  flushSync();
  return target;
}

function makeSsimu2Dataset(id: string, name: string, color: string, frameCount = 240): WorkspaceDataset {
  const primary = new Float64Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    primary[i] = 84 + Math.sin(i / 8) * 1.5;
  }
  primary[73] = 52;

  const report = analyzeSeries(primary, { metric: 'ssimu2', outlierSigma: 3.5 });
  return {
    id,
    name,
    metric: 'ssimu2',
    metricInferred: false,
    frameCount,
    columnCount: 1,
    primary,
    qnorm: null,
    infNorm: null,
    qnormExp: 0,
    color,
    report,
    outlierSigma: 3.5,
  };
}

function makeButteraugliDataset(id: string, name: string, color: string, frameCount = 240): WorkspaceDataset {
  const primary = new Float64Array(frameCount);
  const qnorm = new Float64Array(frameCount);
  const infNorm = new Float64Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    primary[i] = 0.8 + Math.sin(i / 6) * 0.1;
    qnorm[i] = 1.2 + Math.sin(i / 6) * 0.15;
    infNorm[i] = 2.1 + Math.sin(i / 6) * 0.2;
  }
  primary[42] = 4.6;

  const report = analyzeSeries(primary, {
    metric: 'butteraugli',
    qnorm,
    infNorm,
    qnormExp: 5,
    outlierSigma: 3.5,
  });
  return {
    id,
    name,
    metric: 'butteraugli',
    metricInferred: true,
    frameCount,
    columnCount: 3,
    primary,
    qnorm,
    infNorm,
    qnormExp: 5,
    color,
    report,
    outlierSigma: 3.5,
  };
}

function makeGraphTab(datasetIds: string[], overrides: Partial<GraphTab> = {}): GraphTab {
  return {
    id: 'tab-graph-1',
    kind: 'graph',
    title: 'Clip A',
    datasetIds,
    invertY: false,
    showThreeNorm: true,
    showQnorm: true,
    showInfNorm: true,
    outlierMode: 'markers',
    showShifts: true,
    showRollingBaseline: false,
    showReferenceBands: false,
    outlierSigma: 3.5,
    ...overrides,
  };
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
  tabDrag.end();
  chartMocks.instances.length = 0;
  exportMocks.copyChartCardToClipboard.mockClear();
  exportMocks.downloadChartCardPng.mockClear();
});

describe('PaneTabBar', () => {
  it('renders graph and analytics tabs with distinct icons, click-outside menus, no split/close-pane chrome, and keyboard reorder', () => {
    const datasetA = makeSsimu2Dataset('ds-a', 'clip-a.json', '#a78bfa');
    const datasetB = makeSsimu2Dataset('ds-b', 'clip-b.json', '#60a5fa');
    const onSelectTab = vi.fn();
    const onOpenGraphTab = vi.fn();
    const onOpenAnalyticsTab = vi.fn();
    const onReorderTabs = vi.fn();

    const tabs: EditorTab[] = [
      makeGraphTab(['ds-a'], { id: 't1', title: 'Clip A' }),
      { id: 't2', kind: 'analytics', title: 'Butteraugli Analytics', datasetId: 'ds-a' },
    ];

    const container = render(PaneTabBar, {
      paneId: 'pane-1',
      paneIndex: 0,
      tabs,
      activeTabId: 't1',
      datasets: [datasetA, datasetB],
      otherPanes: [{ id: 'pane-2', label: 'Pane 2' }],
      onSelectTab,
      onOpenGraphTab,
      onOpenAnalyticsTab,
      onRenameTab: vi.fn(),
      onDuplicateTab: vi.fn(),
      onCloseTab: vi.fn(),
      onReorderTabs,
      onMoveTabToPane: vi.fn(),
      onReceiveExternalTab: vi.fn(),
    });

    expect(container.querySelector('[data-tab-icon="graph"]')).not.toBeNull();
    expect(container.querySelector('[data-tab-icon="analytics"]')).not.toBeNull();

    // Pane split and close-pane buttons are removed.
    expect(container.querySelector('[data-split-horizontal]')).toBeNull();
    expect(container.querySelector('[data-split-vertical]')).toBeNull();
    expect(container.querySelector('[data-close-pane]')).toBeNull();

    // Open + Add Tab popover and close on outside click.
    const addTrigger = container.querySelector<HTMLButtonElement>('[data-add-tab-trigger]');
    expect(addTrigger).not.toBeNull();
    addTrigger?.click();
    flushSync();
    expect(container.querySelector('[data-add-tab-popover]')).not.toBeNull();

    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-add-tab-popover]')).toBeNull();

    // Open again and close on Escape.
    addTrigger?.click();
    flushSync();
    expect(container.querySelector('[data-add-tab-popover]')).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-add-tab-popover]')).toBeNull();

    // Open again and open Analytics tab for ds-b.
    addTrigger?.click();
    flushSync();
    container.querySelector<HTMLButtonElement>('[data-add-analytics-for="ds-b"]')?.click();
    flushSync();
    expect(onOpenAnalyticsTab).toHaveBeenCalledWith('ds-b');
    expect(container.querySelector('[data-add-tab-popover]')).toBeNull();

    // Move dropdown is removed in favor of dragging tabs directly.
    expect(container.querySelector('[data-move-tab-trigger]')).toBeNull();
    expect(container.querySelector('[data-move-tab-popover]')).toBeNull();

    // Widened tab handles fit longer titles like "Butteraugli Analytics".
    const analyticsTab = container.querySelector<HTMLDivElement>('[data-editor-tab="t2"]');
    expect(analyticsTab?.className).toContain('max-w-72');
    const analyticsTitle = analyticsTab?.querySelector<HTMLSpanElement>('[role="tab"] span');
    expect(analyticsTitle?.className).toContain('max-w-56');
    expect(analyticsTitle?.textContent).toBe('Butteraugli Analytics');

    // Alt+ArrowRight reorders first tab right.
    const firstTabButton = container.querySelector<HTMLButtonElement>('[data-editor-tab="t1"] [role="tab"]');
    firstTabButton?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    expect(onReorderTabs).toHaveBeenCalledWith(0, 1);
  });
});

describe('GraphTabView', () => {
  it('renders a single compact metric + stats bar without duplicated tab-row action buttons', () => {
    const butteraugli = makeButteraugliDataset('ds-b', 'butter.json', '#a78bfa');
    const ssimu2 = makeSsimu2Dataset('ds-s', 'ssimu2.json', '#60a5fa');

    const container = render(GraphTabView, {
      tab: makeGraphTab(['ds-b'], { showQnorm: false, showInfNorm: false }),
      datasets: [butteraugli, ssimu2],
      frameCount: 240,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 239,
      fps: 24,
      onSetMetric: vi.fn(),
      onSetQnormExp: vi.fn(),
      onToggleOverlay: vi.fn(),
      onWindowChange: vi.fn(),
      onZoomToFrame: vi.fn(),
    });

    // Compact inline stats strip with metric selector on the same bar, zero StatTile cards.
    const compactStats = container.querySelector('[data-compact-stats]');
    expect(compactStats).not.toBeNull();
    expect(container.querySelectorAll('[data-stat-tile]').length).toBe(0);

    const activeMetricBtn = compactStats?.querySelector<HTMLButtonElement>('[data-metric-switch="butteraugli"]');
    expect(activeMetricBtn).not.toBeNull();
    expect(activeMetricBtn?.className).not.toContain('text-accent');

    // Action buttons now live on PaneTabBar via EditorPane, not inside GraphTabView.
    expect(container.querySelector('[data-dataset-overlays-trigger]')).toBeNull();
    expect(container.querySelector('[data-open-analytics]')).toBeNull();
    expect(container.querySelector('[data-save-chart-trigger]')).toBeNull();
    expect(container.querySelector('[data-chart-settings-trigger]')).toBeNull();

    // Pool Q exponent selector is removed from the Butteraugli stats bar.
    expect(container.querySelector('[data-qnorm-pool-control]')).toBeNull();
    expect(compactStats?.textContent).not.toContain('Pool Q');
    expect(container.querySelector('select[aria-label="Butteraugli Q-norm pooling exponent"]')).toBeNull();

    // Butteraugli defaults with Q-norm and inf-norm off only plot 3-norm.
    const lastCall = chartMocks.instances[0].setOption.mock.calls.at(-1);
    const option = lastCall?.[0] as { series?: Array<{ id?: string; type?: string }> } | undefined;
    const lineSeriesIds = (option?.series ?? []).filter((entry) => entry.type === 'line').map((entry) => entry.id);
    expect(lineSeriesIds).toEqual(['ds-b-3norm']);
  });

  it('omits outlier scatter markers when outlierMode is prune', () => {
    const ssimu2 = makeSsimu2Dataset('ds-s', 'ssimu2.json', '#a78bfa');

    render(GraphTabView, {
      tab: makeGraphTab(['ds-s'], { outlierMode: 'prune' }),
      datasets: [ssimu2],
      frameCount: 240,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 239,
      fps: 24,
      onSetMetric: vi.fn(),
      onSetQnormExp: vi.fn(),
      onToggleOverlay: vi.fn(),
      onWindowChange: vi.fn(),
      onZoomToFrame: vi.fn(),
    });

    expect(chartMocks.instances.length).toBeGreaterThan(0);
    const lastCall = chartMocks.instances[0].setOption.mock.calls.at(-1);
    const option = lastCall?.[0] as { series?: Array<{ id?: string }> } | undefined;
    const seriesIds = (option?.series ?? []).map((entry) => entry.id);
    expect(seriesIds).not.toContain('__outliers_bad');
    expect(seriesIds).not.toContain('__outliers_good');
  });
});

describe('AnalyticsTabView', () => {
  it('displays shifted true original frame numbers and timestamps and zooms to original frame on click', () => {
    const base = makeSsimu2Dataset('ds-offset', 'shifted.json', '#a78bfa', 300);
    const offsetReport: AnalyticsReport = {
      ...base.report,
      worstSpans: [
        {
          startFrame: 573,
          endFrame: 573,
          peakFrame: 573,
          peakValue: 52.0,
          localDelta: -31.5,
          robustZ: 9.2,
        },
      ],
      sceneShifts: [
        {
          frame: 740,
          beforeMedian: 84.0,
          afterMedian: 78.2,
          delta: -5.8,
          strength: 6.4,
          unit: 'score',
        },
      ],
    };
    const shiftedDataset: WorkspaceDataset = {
      ...base,
      report: offsetReport,
    };

    const onZoomToFrame = vi.fn();
    const container = render(AnalyticsTabView, {
      dataset: shiftedDataset,
      fps: 24,
      onSetMetric: vi.fn(),
      onSetQnormExp: vi.fn(),
      onSetOutlierSigma: vi.fn(),
      onZoomToFrame,
      onOpenGraph: vi.fn(),
    });

    expect(container.querySelector('[data-cadence-badge]')).not.toBeNull();
    expect(container.querySelector('[data-analytics-summary]')).not.toBeNull();

    const worstRow = container.querySelector<HTMLButtonElement>('[data-worst-span-row="573"]');
    expect(worstRow).not.toBeNull();
    expect(worstRow?.textContent).toContain('frame 573 · 00:23.875');
    worstRow?.click();
    expect(onZoomToFrame).toHaveBeenCalledWith(573, 24);

    const shiftChip = container.querySelector<HTMLButtonElement>('[data-scene-shift-chip="740"]');
    expect(shiftChip).not.toBeNull();
    expect(shiftChip?.textContent).toContain('f740');
    shiftChip?.click();
    expect(onZoomToFrame).toHaveBeenCalledWith(740, 48);
  });
});

describe('EditorPane', () => {
  type EditorPaneProps = ComponentProps<typeof EditorPane>;

  function makeEditorPaneProps(
    overrides: Partial<EditorPaneProps> & Pick<EditorPaneProps, 'pane' | 'datasets'>,
  ): EditorPaneProps {
    return {
      paneIndex: 0,
      paneCount: 1,
      isActivePane: true,
      otherPanes: [],
      frameCount: 240,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 239,
      fps: 24,
      canSplit: true,
      onFocusPane: vi.fn(),
      onSelectTab: vi.fn(),
      onOpenGraphTab: vi.fn(),
      onOpenAnalyticsTab: vi.fn(),
      onRenameTab: vi.fn(),
      onDuplicateTab: vi.fn(),
      onCloseTab: vi.fn(),
      onReorderTabs: vi.fn(),
      onMoveTabToPane: vi.fn(),
      onReceiveExternalTab: vi.fn(),
      onDockTab: vi.fn(),
      onSplitPane: vi.fn(),
      onClosePane: vi.fn(),
      onUpdateGraphTab: vi.fn(),
      onSetMetric: vi.fn(),
      onSetQnormExp: vi.fn(),
      onSetOutlierSigma: vi.fn(),
      onSetDatasetOutlierSigma: vi.fn(),
      onToggleOverlay: vi.fn(),
      onWindowChange: vi.fn(),
      onZoomToFrame: vi.fn(),
      ...overrides,
    };
  }

  it('renders empty pane launcher when a pane has no tabs and opens graph or analytics tabs', () => {
    const dataset = makeSsimu2Dataset('ds-a', 'clip-a.json', '#a78bfa');
    const onOpenGraphTab = vi.fn();
    const onOpenAnalyticsTab = vi.fn();

    const emptyPane: EditorPaneState = {
      id: 'pane-empty',
      tabs: [],
      activeTabId: null,
    };

    const container = render(
      EditorPane,
      makeEditorPaneProps({
        pane: emptyPane,
        datasets: [dataset],
        onOpenGraphTab,
        onOpenAnalyticsTab,
      }),
    );

    expect(container.querySelector('[data-empty-pane-launcher]')).not.toBeNull();
    container.querySelector<HTMLButtonElement>('[data-empty-open-graph="ds-a"]')?.click();
    container.querySelector<HTMLButtonElement>('[data-empty-open-analytics="ds-a"]')?.click();
    expect(onOpenGraphTab).toHaveBeenCalledWith('ds-a', false);
    expect(onOpenAnalyticsTab).toHaveBeenCalledWith('ds-a', false);
  });

  function createDragEvent(
    type: string,
    payload: { paneId: string; tabId: string; index: number },
    coords: { clientX?: number; clientY?: number } = {},
  ): DragEvent {
    const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
    const serialized = JSON.stringify(payload);
    Object.defineProperty(event, 'clientX', { value: coords.clientX ?? 0 });
    Object.defineProperty(event, 'clientY', { value: coords.clientY ?? 0 });
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        types: [EDITOR_TAB_DRAG_MIME],
        getData: (mime: string) => (mime === EDITOR_TAB_DRAG_MIME ? serialized : ''),
        setData: vi.fn(),
      },
    });
    return event;
  }

  it('shows IntelliJ drop-zone overlays across all 5 directions and invokes onDockTab on drop', () => {
    const dataset = makeSsimu2Dataset('ds-a', 'clip-a.json', '#a78bfa');
    const onDockTab = vi.fn();

    const pane: EditorPaneState = {
      id: 'pane-target',
      tabs: [makeGraphTab(['ds-a'], { id: 'tab-1', title: 'Clip A' })],
      activeTabId: 'tab-1',
    };

    const container = render(
      EditorPane,
      makeEditorPaneProps({
        pane,
        paneCount: 2,
        otherPanes: [{ id: 'pane-source', label: 'Pane 2' }],
        datasets: [dataset],
        onDockTab,
      }),
    );

    const body = container.querySelector<HTMLDivElement>('[data-editor-pane-body="pane-target"]')!;
    vi.spyOn(body, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 400,
      bottom: 200,
      width: 400,
      height: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const externalPayload = { paneId: 'pane-source', tabId: 'tab-ext', index: 0 };
    const cases: Array<{ direction: string; clientX: number; clientY: number }> = [
      { direction: 'left', clientX: 20, clientY: 100 },
      { direction: 'right', clientX: 380, clientY: 100 },
      { direction: 'top', clientX: 200, clientY: 15 },
      { direction: 'bottom', clientX: 200, clientY: 185 },
      { direction: 'center', clientX: 200, clientY: 100 },
    ];

    for (const testCase of cases) {
      tabDrag.begin({ paneId: 'pane-source', tabId: 'tab-ext', index: 0, sourceTabCount: 2 });
      body.dispatchEvent(
        createDragEvent('dragover', externalPayload, { clientX: testCase.clientX, clientY: testCase.clientY }),
      );
      flushSync();

      const overlay = container.querySelector(`[data-drop-zone-overlay="${testCase.direction}"]`);
      expect(overlay).not.toBeNull();

      body.dispatchEvent(
        createDragEvent('drop', externalPayload, { clientX: testCase.clientX, clientY: testCase.clientY }),
      );
      flushSync();

      expect(onDockTab).toHaveBeenLastCalledWith('pane-source', 'tab-ext', testCase.direction);
      expect(container.querySelector('[data-drop-zone-overlay]')).toBeNull();
    }
  });

  it('suppresses self-split overlay on a single-tab pane', () => {
    const dataset = makeSsimu2Dataset('ds-a', 'clip-a.json', '#a78bfa');
    const onDockTab = vi.fn();

    const pane: EditorPaneState = {
      id: 'pane-single',
      tabs: [makeGraphTab(['ds-a'], { id: 'tab-only', title: 'Clip A' })],
      activeTabId: 'tab-only',
    };

    const container = render(
      EditorPane,
      makeEditorPaneProps({
        pane,
        datasets: [dataset],
        onDockTab,
      }),
    );

    const body = container.querySelector<HTMLDivElement>('[data-editor-pane-body="pane-single"]')!;
    vi.spyOn(body, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 400,
      bottom: 200,
      width: 400,
      height: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const selfPayload = { paneId: 'pane-single', tabId: 'tab-only', index: 0 };
    tabDrag.begin({ paneId: 'pane-single', tabId: 'tab-only', index: 0, sourceTabCount: 1 });
    body.dispatchEvent(createDragEvent('dragover', selfPayload, { clientX: 20, clientY: 100 }));
    flushSync();

    expect(container.querySelector('[data-drop-zone-overlay]')).toBeNull();

    body.dispatchEvent(createDragEvent('drop', selfPayload, { clientX: 20, clientY: 100 }));
    flushSync();
    expect(onDockTab).not.toHaveBeenCalled();
  });

  it('displays tab-bar insertion indicator and handles forward, backward, and cross-pane drops when rect.width is 0', () => {
    const dataset = makeSsimu2Dataset('ds-a', 'clip-a.json', '#a78bfa');
    const onReorderTabs = vi.fn();
    const onReceiveExternalTab = vi.fn();

    const tabs: EditorTab[] = [
      makeGraphTab(['ds-a'], { id: 't1', title: 'Clip A' }),
      { id: 't2', kind: 'analytics', title: 'Clip A Analytics', datasetId: 'ds-a' },
    ];

    const container = render(PaneTabBar, {
      paneId: 'pane-1',
      paneIndex: 0,
      tabs,
      activeTabId: 't1',
      datasets: [dataset],
      otherPanes: [{ id: 'pane-2', label: 'Pane 2' }],
      onSelectTab: vi.fn(),
      onOpenGraphTab: vi.fn(),
      onOpenAnalyticsTab: vi.fn(),
      onRenameTab: vi.fn(),
      onDuplicateTab: vi.fn(),
      onCloseTab: vi.fn(),
      onReorderTabs,
      onMoveTabToPane: vi.fn(),
      onReceiveExternalTab,
    });

    const tab1El = container.querySelector<HTMLDivElement>('[data-editor-tab="t1"]')!;
    const tab2El = container.querySelector<HTMLDivElement>('[data-editor-tab="t2"]')!;

    // Forward reorder 0 -> 1 in jsdom (rect.width === 0).
    const drag0 = { paneId: 'pane-1', tabId: 't1', index: 0 };
    tabDrag.begin({ ...drag0, sourceTabCount: 2 });
    tab2El.dispatchEvent(createDragEvent('dragover', drag0));
    flushSync();
    expect(tab2El.querySelector('[data-tab-drop-indicator="after"]')).not.toBeNull();

    tab2El.dispatchEvent(createDragEvent('drop', drag0));
    flushSync();
    expect(onReorderTabs).toHaveBeenNthCalledWith(1, 0, 1);

    // Backward reorder 1 -> 0 in jsdom (rect.width === 0).
    const drag1 = { paneId: 'pane-1', tabId: 't2', index: 1 };
    tabDrag.begin({ ...drag1, sourceTabCount: 2 });
    tab1El.dispatchEvent(createDragEvent('dragover', drag1));
    flushSync();
    expect(tab1El.querySelector('[data-tab-drop-indicator="before"]')).not.toBeNull();

    tab1El.dispatchEvent(createDragEvent('drop', drag1));
    flushSync();
    expect(onReorderTabs).toHaveBeenNthCalledWith(2, 1, 0);

    // Cross-pane drop onto tab2 inserts before index 1.
    const external = { paneId: 'pane-2', tabId: 't-ext', index: 0 };
    tabDrag.begin({ ...external, sourceTabCount: 1 });
    tab2El.dispatchEvent(createDragEvent('dragover', external));
    flushSync();
    expect(tab2El.querySelector('[data-tab-drop-indicator="before"]')).not.toBeNull();

    tab2El.dispatchEvent(createDragEvent('drop', external));
    flushSync();
    expect(onReceiveExternalTab).toHaveBeenCalledWith('pane-2', 't-ext', 1);
  });

  it('places Overlay, Analytics, Save dropdown, and icon-only Settings in exact order on PaneTabBar for active Graph tabs', async () => {
    const butteraugli = makeButteraugliDataset('ds-b', 'butter.json', '#a78bfa');
    const ssimu2 = makeSsimu2Dataset('ds-s', 'ssimu2.json', '#60a5fa');
    const onUpdateGraphTab = vi.fn();
    const onSetOutlierSigma = vi.fn();
    const onToggleOverlay = vi.fn();
    const onOpenAnalyticsTab = vi.fn();

    const pane: EditorPaneState = {
      id: 'pane-graph',
      tabs: [makeGraphTab(['ds-b'], { id: 'tab-g', title: 'Butteraugli', showQnorm: false, showInfNorm: false })],
      activeTabId: 'tab-g',
    };

    const container = render(
      EditorPane,
      makeEditorPaneProps({
        pane,
        datasets: [butteraugli, ssimu2],
        onOpenAnalyticsTab,
        onUpdateGraphTab,
        onSetOutlierSigma,
        onToggleOverlay,
      }),
    );

    const tabBar = container.querySelector('[data-pane-tab-bar="pane-graph"]')!;
    const actionsSlot = tabBar.querySelector('[data-pane-tab-actions]')!;
    expect(actionsSlot).not.toBeNull();

    const overlaysBtn = actionsSlot.querySelector<HTMLButtonElement>('[data-dataset-overlays-trigger]')!;
    const analyticsBtn = actionsSlot.querySelector<HTMLButtonElement>('[data-open-analytics]')!;
    const saveBtn = actionsSlot.querySelector<HTMLButtonElement>('[data-save-chart-trigger]')!;
    const settingsBtn = actionsSlot.querySelector<HTMLButtonElement>('[data-chart-settings-trigger]')!;

    expect(overlaysBtn).not.toBeNull();
    expect(analyticsBtn).not.toBeNull();
    expect(saveBtn).not.toBeNull();
    expect(settingsBtn).not.toBeNull();

    // Verify exact order: Overlay -> Analytics -> Save -> Settings (icon-only).
    expect(overlaysBtn.textContent?.trim()).toBe('Overlay');
    expect(analyticsBtn.textContent?.trim()).toBe('Analytics');
    expect(saveBtn.textContent?.trim()).toBe('Save');
    expect(settingsBtn.textContent?.trim()).toBe('');
    expect(settingsBtn.getAttribute('aria-label')).toBe('Chart settings');

    expect(Boolean(overlaysBtn.compareDocumentPosition(analyticsBtn) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(analyticsBtn.compareDocumentPosition(saveBtn) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(saveBtn.compareDocumentPosition(settingsBtn) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    // Overlay checklist popover toggles secondary dataset and closes on Escape.
    overlaysBtn.click();
    flushSync();
    expect(tabBar.querySelector('[data-dataset-overlays-popover]')).not.toBeNull();
    const secondaryCheckbox = tabBar.querySelector<HTMLInputElement>('[data-overlay-checkbox="ds-s"]')!;
    secondaryCheckbox.click();
    flushSync();
    expect(onToggleOverlay).toHaveBeenCalledWith('tab-g', 'ds-s');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(tabBar.querySelector('[data-dataset-overlays-popover]')).toBeNull();

    // Analytics button opens Analytics tab for primary dataset.
    analyticsBtn.click();
    expect(onOpenAnalyticsTab).toHaveBeenCalledWith('ds-b', false);

    // Save dropdown exposes Save PNG and Copy PNG actions.
    saveBtn.click();
    flushSync();
    expect(tabBar.querySelector('[data-save-chart-popover]')).not.toBeNull();
    tabBar.querySelector<HTMLButtonElement>('[data-save-png-action]')?.click();
    await Promise.resolve();
    expect(exportMocks.downloadChartCardPng).toHaveBeenCalledTimes(1);
    expect(tabBar.querySelector('[data-save-chart-popover]')).toBeNull();

    saveBtn.click();
    flushSync();
    tabBar.querySelector<HTMLButtonElement>('[data-copy-png-action]')?.click();
    await Promise.resolve();
    expect(exportMocks.copyChartCardToClipboard).toHaveBeenCalledTimes(1);

    // Direct Butteraugli norm toggle pills on the GraphTabView bar toggle 3-norm / Q-norm / inf-norm.
    const threePill = container.querySelector<HTMLButtonElement>('[data-norm-pill="three"]')!;
    const qnormPill = container.querySelector<HTMLButtonElement>('[data-norm-pill="qnorm"]')!;
    const infPill = container.querySelector<HTMLButtonElement>('[data-norm-pill="inf"]')!;
    expect(threePill.getAttribute('aria-pressed')).toBe('true');
    expect(qnormPill.getAttribute('aria-pressed')).toBe('false');
    expect(infPill.getAttribute('aria-pressed')).toBe('false');
    qnormPill.click();
    expect(onUpdateGraphTab).toHaveBeenCalledWith('tab-g', { showQnorm: true });
    infPill.click();
    expect(onUpdateGraphTab).toHaveBeenCalledWith('tab-g', { showInfNorm: true });

    // Settings popover toggles outlierMode, Low..Extreme sensitivity slider, and Butteraugli extra norms, and closes on outside click.
    settingsBtn.click();
    flushSync();
    const settingsPopover = tabBar.querySelector('[data-chart-settings-popover]')!;
    expect(settingsPopover).not.toBeNull();
    settingsPopover.querySelector<HTMLButtonElement>('[data-outlier-mode="prune"]')?.click();
    expect(onUpdateGraphTab).toHaveBeenCalledWith('tab-g', { outlierMode: 'prune' });

    const sensitivitySlider = settingsPopover.querySelector<HTMLInputElement>('[data-outlier-sensitivity-slider]')!;
    const sensitivityTicks = Array.from(settingsPopover.querySelectorAll<HTMLElement>('[data-sensitivity-tick]')).map(
      (tick) => tick.getAttribute('data-sensitivity-tick'),
    );
    expect(sensitivitySlider).not.toBeNull();
    expect(sensitivitySlider.min).toBe('0');
    expect(sensitivitySlider.max).toBe('100');
    expect(sensitivitySlider.value).toBe('50');
    expect(sensitivityTicks).toEqual(['0', '50', '75', '100']);
    expect(settingsPopover.querySelector('[data-outlier-sensitivity-label]')?.textContent?.trim()).toBe('Medium');
    expect(settingsPopover.querySelector('[data-outlier-sensitivity-help]')?.getAttribute('title')).toBeNull();
    expect(settingsPopover.textContent).not.toContain('3.5σ');
    sensitivitySlider.value = '60';
    sensitivitySlider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(sensitivitySlider.value).toBe('60');
    sensitivitySlider.value = '98';
    sensitivitySlider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(sensitivitySlider.value).toBe('100');
    flushSync();
    expect(onSetOutlierSigma).toHaveBeenNthCalledWith(1, 'tab-g', 3.2);
    expect(onSetOutlierSigma).toHaveBeenNthCalledWith(2, 'tab-g', 2.0);

    const qnormCheckbox = settingsPopover.querySelector<HTMLInputElement>('[data-norm-toggle="qnorm"]')!;
    const infCheckbox = settingsPopover.querySelector<HTMLInputElement>('[data-norm-toggle="inf"]')!;
    expect(qnormCheckbox.checked).toBe(false);
    expect(infCheckbox.checked).toBe(false);
    qnormCheckbox.click();
    expect(onUpdateGraphTab).toHaveBeenCalledWith('tab-g', { showQnorm: true });
    infCheckbox.click();
    expect(onUpdateGraphTab).toHaveBeenCalledWith('tab-g', { showInfNorm: true });

    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    flushSync();
    expect(tabBar.querySelector('[data-chart-settings-popover]')).toBeNull();
  });

  it('renders top-left pane-group drag handle, invokes onDockPane on pane drops, suppresses self-drop, and applies flash ring + scrollIntoView', () => {
    const dataset = makeSsimu2Dataset('ds-a', 'clip-a.json', '#a78bfa');
    const onDockPane = vi.fn();
    const scrollIntoView = vi.fn();
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;

    try {
      const pane: EditorPaneState = {
        id: 'pane-target',
        tabs: [makeGraphTab(['ds-a'], { id: 'tab-1', title: 'Clip A' })],
        activeTabId: 'tab-1',
      };

      const container = render(
        EditorPane,
        makeEditorPaneProps({
          pane,
          paneCount: 2,
          flashed: true,
          otherPanes: [{ id: 'pane-source', label: 'Pane 2' }],
          datasets: [dataset],
          onDockPane,
        }),
      );

      const section = container.querySelector<HTMLElement>('[data-editor-pane="pane-target"]')!;
      expect(section.getAttribute('data-pane-flashed')).toBe('true');
      expect(section.className).toContain('ring-2');
      expect(section.className).toContain('ring-accent/80');
      expect(section.className).toContain('transition-shadow');
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'nearest' });

      const dragHandle = container.querySelector<HTMLButtonElement>('[data-pane-drag-handle="pane-target"]')!;
      expect(dragHandle).not.toBeNull();
      expect(dragHandle.getAttribute('aria-label')).toBe('Drag pane group');
      expect(dragHandle.getAttribute('draggable')).toBe('true');

      const setData = vi.fn();
      const dragStart = new Event('dragstart', { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(dragStart, 'dataTransfer', {
        value: { effectAllowed: '', setData },
      });
      dragHandle.dispatchEvent(dragStart);
      expect(tabDrag.current).toEqual({ kind: 'pane', paneId: 'pane-target' });
      expect(setData).toHaveBeenCalledWith(EDITOR_PANE_DRAG_MIME, JSON.stringify({ paneId: 'pane-target' }));

      const body = container.querySelector<HTMLDivElement>('[data-editor-pane-body="pane-target"]')!;
      vi.spyOn(body, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 400,
        bottom: 200,
        width: 400,
        height: 200,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      const makePaneDragEvent = (type: string, sourcePaneId: string, clientX: number, clientY: number): DragEvent => {
        const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
        const serialized = JSON.stringify({ paneId: sourcePaneId });
        Object.defineProperty(event, 'clientX', { value: clientX });
        Object.defineProperty(event, 'clientY', { value: clientY });
        Object.defineProperty(event, 'dataTransfer', {
          value: {
            types: [EDITOR_PANE_DRAG_MIME],
            getData: (mime: string) => (mime === EDITOR_PANE_DRAG_MIME ? serialized : ''),
          },
        });
        return event;
      };

      // Self-drop shows no overlay and does not call onDockPane.
      body.dispatchEvent(makePaneDragEvent('dragover', 'pane-target', 20, 100));
      flushSync();
      expect(container.querySelector('[data-drop-zone-overlay]')).toBeNull();

      // External pane drag shows drop overlay and calls onDockPane on drop.
      tabDrag.startPaneDrag('pane-source');
      body.dispatchEvent(makePaneDragEvent('dragover', 'pane-source', 200, 100));
      flushSync();
      expect(container.querySelector('[data-drop-zone-overlay="center"]')?.textContent?.trim()).toBe('Merge into pane');

      body.dispatchEvent(makePaneDragEvent('drop', 'pane-source', 200, 100));
      flushSync();
      expect(onDockPane).toHaveBeenCalledWith('pane-source', 'center');
      expect(tabDrag.current).toBeNull();
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  it('shows active focus indicator, focuses on pointerdown inside chart, and gates wheel zoom by active pane state', () => {
    const dataset = makeSsimu2Dataset('ds-a', 'clip-a.json', '#a78bfa');
    const onFocusInactive = vi.fn();
    const onWindowChangeInactive = vi.fn();
    const onWindowChangeActive = vi.fn();

    const inactivePane: EditorPaneState = {
      id: 'pane-inactive',
      tabs: [makeGraphTab(['ds-a'], { id: 'tab-inactive', title: 'Clip A' })],
      activeTabId: 'tab-inactive',
    };

    const inactiveContainer = render(
      EditorPane,
      makeEditorPaneProps({
        pane: inactivePane,
        paneCount: 2,
        isActivePane: false,
        otherPanes: [{ id: 'pane-active', label: 'Pane 2' }],
        datasets: [dataset],
        onFocusPane: onFocusInactive,
        onWindowChange: onWindowChangeInactive,
      }),
    );

    const inactiveSection = inactiveContainer.querySelector<HTMLElement>('[data-editor-pane="pane-inactive"]')!;
    expect(inactiveSection.getAttribute('data-pane-active')).toBe('false');
    expect(inactiveSection.className).toContain('border-rule');
    expect(inactiveSection.className).not.toContain('border-accent/60');
    expect(inactiveSection.className).not.toContain('ring-1');

    // Wheel over an inactive pane's chart passes through without zooming or preventDefault.
    const inactiveChartCanvasHost = inactiveContainer.querySelector('[data-chart-bg]')!
      .firstElementChild as HTMLElement;
    const inactiveWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, clientX: 200 });
    inactiveChartCanvasHost.dispatchEvent(inactiveWheel);
    expect(inactiveWheel.defaultPrevented).toBe(false);
    expect(onWindowChangeInactive).not.toHaveBeenCalled();

    // Pointerdown inside the chart (including on the tool pill) immediately focuses the pane.
    const toolPillButton = inactiveContainer.querySelector<HTMLButtonElement>('[data-chart-tool="zoom"]')!;
    toolPillButton.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    expect(onFocusInactive).toHaveBeenCalledTimes(1);

    const activePane: EditorPaneState = {
      id: 'pane-active',
      tabs: [makeGraphTab(['ds-a'], { id: 'tab-active', title: 'Clip A' })],
      activeTabId: 'tab-active',
    };

    const activeContainer = render(
      EditorPane,
      makeEditorPaneProps({
        pane: activePane,
        paneIndex: 1,
        paneCount: 2,
        otherPanes: [{ id: 'pane-inactive', label: 'Pane 1' }],
        datasets: [dataset],
        onWindowChange: onWindowChangeActive,
      }),
    );

    const activeSection = activeContainer.querySelector<HTMLElement>('[data-editor-pane="pane-active"]')!;
    expect(activeSection.getAttribute('data-pane-active')).toBe('true');
    expect(activeSection.className).toContain('border-accent/60');
    expect(activeSection.className).toContain('ring-1');
    expect(activeSection.className).toContain('ring-accent/25');
    expect(activeSection.className).not.toContain('ring-2');

    const activeChartCanvasHost = activeContainer.querySelector('[data-chart-bg]')!.firstElementChild as HTMLElement;
    const activeWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, clientX: 200 });
    activeChartCanvasHost.dispatchEvent(activeWheel);
    expect(activeWheel.defaultPrevented).toBe(true);
    expect(onWindowChangeActive).toHaveBeenCalledTimes(1);
  });

  it('auto-focuses an unfocused pane after 600ms hover dwell and cancels on pointerleave or scroll', () => {
    vi.useFakeTimers();
    try {
      const dataset = makeSsimu2Dataset('ds-a', 'clip-a.json', '#a78bfa');
      const onFocusPane = vi.fn();

      const pane: EditorPaneState = {
        id: 'pane-hover',
        tabs: [makeGraphTab(['ds-a'], { id: 'tab-hover', title: 'Clip A' })],
        activeTabId: 'tab-hover',
      };

      const container = render(
        EditorPane,
        makeEditorPaneProps({
          pane,
          paneCount: 2,
          isActivePane: false,
          otherPanes: [{ id: 'pane-other', label: 'Pane 2' }],
          datasets: [dataset],
          onFocusPane,
        }),
      );

      const section = container.querySelector<HTMLElement>('[data-editor-pane="pane-hover"]')!;

      // Hovering for 600ms auto-focuses the pane.
      section.dispatchEvent(new MouseEvent('pointerenter', { bubbles: false }));
      vi.advanceTimersByTime(599);
      expect(onFocusPane).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(onFocusPane).toHaveBeenCalledTimes(1);

      // Leaving before 600ms cancels pending auto-focus.
      onFocusPane.mockClear();
      section.dispatchEvent(new MouseEvent('pointerleave', { bubbles: false }));
      section.dispatchEvent(new MouseEvent('pointerenter', { bubbles: false }));
      vi.advanceTimersByTime(300);
      section.dispatchEvent(new MouseEvent('pointerleave', { bubbles: false }));
      vi.advanceTimersByTime(1000);
      expect(onFocusPane).not.toHaveBeenCalled();

      // Any scroll event on the page cancels pending hover auto-focus and enforces cooldown.
      const scrollHost = document.createElement('main');
      document.body.appendChild(scrollHost);
      section.dispatchEvent(new MouseEvent('pointerenter', { bubbles: false }));
      vi.advanceTimersByTime(300);
      scrollHost.dispatchEvent(new Event('scroll', { bubbles: false }));
      vi.advanceTimersByTime(1000);
      expect(onFocusPane).not.toHaveBeenCalled();

      // Entering within the 350ms scroll cooldown does not arm; moving after cooldown arms and focuses at 600ms.
      section.dispatchEvent(new MouseEvent('pointerleave', { bubbles: false }));
      scrollHost.dispatchEvent(new Event('scroll', { bubbles: false }));
      vi.advanceTimersByTime(100);
      section.dispatchEvent(new MouseEvent('pointerenter', { bubbles: false }));
      vi.advanceTimersByTime(1000);
      expect(onFocusPane).not.toHaveBeenCalled();

      section.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
      vi.advanceTimersByTime(599);
      expect(onFocusPane).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onFocusPane).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps Chart Settings and Overlay popovers open during reactive tab updates, slider drags, and unfocused pane clicks, and closes on outside click or tab switch', () => {
    const store = new WorkspaceStore();
    store.loadDemoDatasets();

    const butteraugliDataset = store.datasets.find((entry) => entry.metric === 'butteraugli') ?? store.datasets[0];
    const secondaryDataset = store.datasets.find((entry) => entry.id !== butteraugliDataset.id)!;
    const paneId = store.panes[0].id;
    store.openGraphTab(butteraugliDataset.id, paneId);
    store.unfocusPane();

    const reactiveProps = makeEditorPaneProps({
      pane: store.panes[0],
      datasets: store.datasets,
      frameCount: store.frameCount,
      windowEnd: Math.max(store.frameCount - 1, 0),
      isActivePane: false,
      onFocusPane: () => store.focusPane(paneId),
      onSelectTab: (tabId) => store.selectTab(paneId, tabId),
      onUpdateGraphTab: (tabId, patch) => store.updateGraphTab(paneId, tabId, patch),
      onSetOutlierSigma: (tabId, sigma) => store.setGraphTabOutlierSigma(paneId, tabId, sigma),
      onToggleOverlay: (tabId, datasetId) => store.toggleOverlayOnGraphTab(paneId, tabId, datasetId),
    });

    Object.defineProperties(reactiveProps, {
      pane: { enumerable: true, get: () => store.panes.find((entry) => entry.id === paneId)! },
      datasets: { enumerable: true, get: () => store.datasets },
      isActivePane: { enumerable: true, get: () => store.activePaneId === paneId },
    });

    const container = render(EditorPane, reactiveProps);
    const tabBar = container.querySelector(`[data-pane-tab-bar="${paneId}"]`)!;
    const settingsBtn = tabBar.querySelector<HTMLButtonElement>('[data-chart-settings-trigger]')!;
    const overlaysBtn = tabBar.querySelector<HTMLButtonElement>('[data-dataset-overlays-trigger]')!;

    // 1. Opening Chart Settings on an initially unfocused pane focuses it and stays open.
    expect(store.activePaneId).toBeNull();
    settingsBtn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    settingsBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    settingsBtn.click();
    flushSync();
    expect(store.activePaneId).toBe(paneId);
    expect(tabBar.querySelector('[data-chart-settings-popover]')).not.toBeNull();

    // 2. Clicking toggles, outlier mode, norms, popover background, and dragging sensitivity slider keeps Chart Settings open.
    const clickCheckbox = (selector: string): void => {
      const input = tabBar.querySelector<HTMLInputElement>(selector)!;
      expect(input).not.toBeNull();
      input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      input.click();
      flushSync();
      expect(tabBar.querySelector('[data-chart-settings-popover]')).not.toBeNull();
    };

    clickCheckbox('[data-setting-shifts]');
    clickCheckbox('[data-setting-rolling]');
    clickCheckbox('[data-norm-toggle="three"]');
    clickCheckbox('[data-norm-toggle="qnorm"]');

    const pruneBtn = tabBar.querySelector<HTMLButtonElement>('[data-outlier-mode="prune"]')!;
    pruneBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    pruneBtn.click();
    flushSync();
    expect(tabBar.querySelector('[data-chart-settings-popover]')).not.toBeNull();

    // Dragging the sensitivity slider and releasing outside the popover keeps Chart Settings open.
    const slider = tabBar.querySelector<HTMLInputElement>('[data-outlier-sensitivity-slider]')!;
    slider.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    slider.value = '75';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    flushSync();
    expect(tabBar.querySelector('[data-chart-settings-popover]')).not.toBeNull();

    // Clicking inside the popover background keeps it open.
    const settingsPopover = tabBar.querySelector<HTMLElement>('[data-chart-settings-popover]')!;
    settingsPopover.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    settingsPopover.click();
    flushSync();
    expect(tabBar.querySelector('[data-chart-settings-popover]')).not.toBeNull();

    // Clicking outside closes Chart Settings cleanly.
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    flushSync();
    expect(tabBar.querySelector('[data-chart-settings-popover]')).toBeNull();

    // 3. Clicking overlay checkboxes keeps Overlay popover open even as pane.tabs updates reactively.
    overlaysBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    overlaysBtn.click();
    flushSync();
    expect(tabBar.querySelector('[data-dataset-overlays-popover]')).not.toBeNull();

    const overlayCheckbox = tabBar.querySelector<HTMLInputElement>(`[data-overlay-checkbox="${secondaryDataset.id}"]`)!;
    overlayCheckbox.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    overlayCheckbox.click();
    flushSync();
    expect(tabBar.querySelector('[data-dataset-overlays-popover]')).not.toBeNull();

    // Switching to another tab closes open popovers cleanly.
    const otherTab = store.panes[0].tabs.find((entry) => entry.id !== store.panes[0].activeTabId)!;
    store.selectTab(paneId, otherTab.id);
    flushSync();
    expect(tabBar.querySelector('[data-dataset-overlays-popover]')).toBeNull();

    // Re-open Overlay on the active graph tab and verify outside click closes it.
    overlaysBtn.click();
    flushSync();
    expect(tabBar.querySelector('[data-dataset-overlays-popover]')).not.toBeNull();
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    flushSync();
    expect(tabBar.querySelector('[data-dataset-overlays-popover]')).toBeNull();
  });

  it('opens Formula Graph tabs from the + menu and empty pane launcher, and renders FormulaTabView with Save PNG actions', async () => {
    const butteraugli = makeButteraugliDataset('ds-b', 'butter.json', '#a78bfa');
    const onOpenFormulaTab = vi.fn();

    const emptyPane: EditorPaneState = {
      id: 'pane-empty-formula',
      tabs: [],
      activeTabId: null,
    };

    const emptyContainer = render(
      EditorPane,
      makeEditorPaneProps({
        pane: emptyPane,
        datasets: [butteraugli],
        onOpenFormulaTab,
      }),
    );

    emptyContainer.querySelector<HTMLButtonElement>('[data-empty-open-formula]')?.click();
    expect(onOpenFormulaTab).toHaveBeenCalledTimes(1);

    emptyContainer.querySelector<HTMLButtonElement>('[data-add-tab-trigger]')?.click();
    flushSync();
    emptyContainer.querySelector<HTMLButtonElement>('[data-add-formula-tab]')?.click();
    flushSync();
    expect(onOpenFormulaTab).toHaveBeenCalledTimes(2);
    expect(emptyContainer.querySelector('[data-add-tab-popover]')).toBeNull();

    const formulaPane: EditorPaneState = {
      id: 'pane-formula',
      tabs: [
        {
          id: 'tab-formula-1',
          kind: 'formula',
          title: 'Score Formula',
          invertY: false,
          expressions: [
            {
              id: 'expr-1',
              expression: 'max(norm3, qnorm * 0.85)',
              label: 'av1ate',
              color: '#a78bfa',
              visible: true,
            },
          ],
        },
      ],
      activeTabId: 'tab-formula-1',
    };

    const container = render(
      EditorPane,
      makeEditorPaneProps({
        pane: formulaPane,
        datasets: [butteraugli],
        onOpenFormulaTab,
        onUpdateFormulaTab: vi.fn(),
        onAddFormulaExpression: vi.fn(() => null),
        onUpdateFormulaExpression: vi.fn(),
        onRemoveFormulaExpression: vi.fn(),
      }),
    );

    expect(container.querySelector('[data-tab-icon="formula"]')).not.toBeNull();
    expect(container.querySelector('[data-formula-tab-view="tab-formula-1"]')).not.toBeNull();

    const tabBar = container.querySelector('[data-pane-tab-bar="pane-formula"]')!;
    const saveBtn = tabBar.querySelector<HTMLButtonElement>('[data-save-chart-trigger]')!;
    expect(saveBtn).not.toBeNull();

    saveBtn.click();
    flushSync();
    expect(tabBar.querySelector('[data-save-chart-popover]')).not.toBeNull();
    tabBar.querySelector<HTMLButtonElement>('[data-save-png-action]')?.click();
    await Promise.resolve();
    expect(exportMocks.downloadChartCardPng).toHaveBeenCalledTimes(1);

    saveBtn.click();
    flushSync();
    tabBar.querySelector<HTMLButtonElement>('[data-copy-png-action]')?.click();
    await Promise.resolve();
    expect(exportMocks.copyChartCardToClipboard).toHaveBeenCalledTimes(1);
  });
});
