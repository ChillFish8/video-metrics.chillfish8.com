// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../echarts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../echarts')>();
  return {
    ...actual,
    registerChartTheme: vi.fn(() => 'av1ate-dark'),
    echarts: {
      ...actual.echarts,
      init: vi.fn(() => ({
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
      })),
      connect: vi.fn(),
    },
  };
});

import { graphInteraction } from '../graphInteraction.svelte';
import type { AnalyticsReport, GraphTab, WorkspaceDataset } from '../types';
import { analyzeSeries, initWasmFromBytes } from '../wasm/client';
import AnalyticsTabView from './AnalyticsTabView.svelte';
import GraphTabView from './GraphTabView.svelte';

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

function makeDataset(reportOverrides: Partial<AnalyticsReport> = {}, outlierSigma = 3.5): WorkspaceDataset {
  const frameCount = 240;
  const primary = new Float64Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    primary[i] = 84 + Math.sin(i / 8) * 1.5;
  }
  primary[73] = 52;

  const baseReport = analyzeSeries(primary, { metric: 'ssimu2', outlierSigma });
  const report: AnalyticsReport = {
    ...baseReport,
    ...reportOverrides,
  };

  return {
    id: 'ds-analytics',
    name: 'clip.json',
    metric: 'ssimu2',
    metricInferred: false,
    frameCount,
    columnCount: 1,
    primary,
    qnorm: null,
    infNorm: null,
    qnormExp: 0,
    color: '#a78bfa',
    report,
    outlierSigma,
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
  graphInteraction.clearFocusedFrame();
  document.body.innerHTML = '';
});

describe('AnalyticsTabView', () => {
  it('omits the GOP Cadence section when cadence is not detected or has an empty phase profile', () => {
    const base = makeDataset();
    const undetected = makeDataset({
      cadence: {
        ...base.report.cadence,
        detected: false,
        period: null,
        phaseProfile: [],
      },
    });

    const container = render(AnalyticsTabView, {
      dataset: undetected,
      fps: 24,
      onSetMetric: vi.fn(),
      onSetQnormExp: vi.fn(),
      onSetOutlierSigma: vi.fn(),
      onZoomToFrame: vi.fn(),
      onOpenGraph: vi.fn(),
    });

    expect(container.querySelector('[data-cadence-section]')).toBeNull();
    expect(container.textContent).not.toContain('Mini-GOP & Keyframe Cadence');
    expect(container.querySelector('[data-cadence-badge]')?.textContent).toContain('No cadence');
    expect(container.querySelector('[data-worst-frames-section]')).not.toBeNull();

    const emptyProfile = makeDataset({
      cadence: {
        ...base.report.cadence,
        detected: true,
        period: 8,
        phaseProfile: [],
      },
    });

    const containerEmpty = render(AnalyticsTabView, {
      dataset: emptyProfile,
      fps: 24,
      onSetMetric: vi.fn(),
      onSetQnormExp: vi.fn(),
      onSetOutlierSigma: vi.fn(),
      onZoomToFrame: vi.fn(),
      onOpenGraph: vi.fn(),
    });

    expect(containerEmpty.querySelector('[data-cadence-section]')).toBeNull();
  });

  it('renders GOP Cadence and Worst Frames on separate stacked full-width rows when cadence is detected', () => {
    const base = makeDataset();
    const detected = makeDataset({
      cadence: {
        ...base.report.cadence,
        detected: true,
        period: 8,
        detector: 'dense',
        r2Adj: 0.72,
        gopShare: 0.58,
        acf: 0.65,
        consistency: 0.85,
        amplitude: 2.4,
        worstPhase: 0,
        bestPhase: 4,
        phaseProfile: [-1.2, 0.2, 0.4, 0.3, 0.9, 0.2, -0.3, -0.5],
        summary: 'Detected 8-frame mini-GOP cadence.',
      },
    });

    const container = render(AnalyticsTabView, {
      dataset: detected,
      fps: 24,
      onSetMetric: vi.fn(),
      onSetQnormExp: vi.fn(),
      onSetOutlierSigma: vi.fn(),
      onZoomToFrame: vi.fn(),
      onOpenGraph: vi.fn(),
    });

    const sectionsContainer = container.querySelector('[data-analytics-sections]');
    const cadenceSection = container.querySelector('[data-cadence-section]');
    const worstSection = container.querySelector('[data-worst-frames-section]');

    expect(sectionsContainer).not.toBeNull();
    expect(cadenceSection).not.toBeNull();
    expect(worstSection).not.toBeNull();
    expect(cadenceSection?.parentElement).toBe(sectionsContainer);
    expect(worstSection?.parentElement).toBe(sectionsContainer);
    expect(sectionsContainer?.className).toContain('flex-col');
    expect(sectionsContainer?.className).not.toContain('lg:grid-cols-2');
    expect(container.querySelector('.lg\\:grid-cols-2')).toBeNull();
  });

  it('shows human-readable Outlier sensitivity controls and plain-language tooltips on sensitivity and Worst Frames', () => {
    const base = makeDataset();
    const dataset = makeDataset({
      worstSpans: [
        {
          startFrame: 73,
          endFrame: 73,
          peakFrame: 73,
          peakValue: 52.0,
          localDelta: -31.5,
          robustZ: 9.2,
        },
      ],
      cadence: {
        ...base.report.cadence,
        detected: false,
        period: null,
        phaseProfile: [],
      },
    });

    const onSetOutlierSigma = vi.fn();
    const container = render(AnalyticsTabView, {
      dataset,
      fps: 24,
      onSetMetric: vi.fn(),
      onSetQnormExp: vi.fn(),
      onSetOutlierSigma,
      onZoomToFrame: vi.fn(),
      onOpenGraph: vi.fn(),
    });

    expect(container.textContent).toContain('Outlier sensitivity');

    const sensitivityHelp = container.querySelector<HTMLElement>('[data-outlier-sensitivity-help]');
    expect(sensitivityHelp).not.toBeNull();
    expect(sensitivityHelp?.getAttribute('title')).toContain('nearby frames');
    expect(sensitivityHelp?.getAttribute('title')).toContain('MAD');

    const strictBtn = container.querySelector<HTMLButtonElement>('[data-outlier-sigma="2.5"]');
    const defaultBtn = container.querySelector<HTMLButtonElement>('[data-outlier-sigma="3.5"]');
    const extremeBtn = container.querySelector<HTMLButtonElement>('[data-outlier-sigma="5.0"]');

    expect(strictBtn?.textContent).toContain('Strict');
    expect(strictBtn?.textContent).toContain('2.5σ');
    expect(defaultBtn?.textContent).toContain('Default');
    expect(defaultBtn?.textContent).toContain('3.5σ');
    expect(defaultBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(extremeBtn?.textContent).toContain('Extreme');
    expect(extremeBtn?.textContent).toContain('5.0σ');

    strictBtn?.click();
    extremeBtn?.click();
    expect(onSetOutlierSigma).toHaveBeenNthCalledWith(1, 2.5);
    expect(onSetOutlierSigma).toHaveBeenNthCalledWith(2, 5.0);

    const worstHelp = container.querySelector<HTMLElement>('[data-worst-frames-help]');
    expect(worstHelp).not.toBeNull();
    expect(worstHelp?.getAttribute('title')).toContain('local median');

    const peakHelp = container.querySelector<HTMLElement>('[data-col-help="peak"]');
    const localDeltaHelp = container.querySelector<HTMLElement>('[data-col-help="local-delta"]');
    const severityHelp = container.querySelector<HTMLElement>('[data-col-help="severity"]');

    expect(peakHelp?.getAttribute('title')).toContain('peak frame');
    expect(localDeltaHelp?.getAttribute('title')).toContain('local median');
    expect(severityHelp?.getAttribute('title')).toContain('Robust z-score');
    expect(container.textContent).toContain('Δ Local');
    expect(container.textContent).toContain('Severity');
  });

  it('right-aligns numeric headers and cells in Worst Frames and pulses focusedFrame on row and scene shift click', () => {
    const dataset = makeDataset({
      worstSpans: [
        {
          startFrame: 73,
          endFrame: 73,
          peakFrame: 73,
          peakValue: 52.0,
          localDelta: -31.5,
          robustZ: 9.2,
        },
      ],
      sceneShifts: [
        {
          frame: 140,
          beforeMedian: 84.0,
          afterMedian: 76.0,
          delta: -8.0,
          strength: 6.4,
          unit: 'score',
        },
      ],
    });

    const onZoomToFrame = vi.fn();
    const container = render(AnalyticsTabView, {
      dataset,
      fps: 24,
      onSetMetric: vi.fn(),
      onSetQnormExp: vi.fn(),
      onSetOutlierSigma: vi.fn(),
      onZoomToFrame,
      onOpenGraph: vi.fn(),
    });

    const headers = Array.from(container.querySelectorAll('table thead th'));
    expect(headers).toHaveLength(4);
    expect(headers[1]?.className).toContain('text-right');
    expect(headers[2]?.className).toContain('text-right');
    expect(headers[3]?.className).toContain('text-right');
    expect(container.querySelector('[data-col-help="peak"]')?.className).toContain('justify-end');
    expect(container.querySelector('[data-col-help="local-delta"]')?.className).toContain('justify-end');
    expect(container.querySelector('[data-col-help="severity"]')?.className).toContain('justify-end');

    const worstRow = container.querySelector<HTMLButtonElement>('[data-worst-span-row="73"]');
    expect(worstRow).not.toBeNull();
    const rowCells = Array.from(worstRow?.children ?? []);
    expect(rowCells[1]?.className).toContain('text-right');
    expect(rowCells[2]?.className).toContain('text-right');
    expect(rowCells[3]?.className).toContain('text-right');

    worstRow?.click();
    expect(onZoomToFrame).toHaveBeenCalledWith(73, 24);
    expect(graphInteraction.focusedFrame?.frame).toBe(73);

    const shiftChip = container.querySelector<HTMLButtonElement>('[data-scene-shift-chip="140"]');
    expect(shiftChip).not.toBeNull();
    shiftChip?.click();
    expect(onZoomToFrame).toHaveBeenCalledWith(140, 48);
    expect(graphInteraction.focusedFrame?.frame).toBe(140);
  });
});

describe('GraphTabView outlier sensitivity controls', () => {
  it('renders plain-English sensitivity presets and explanatory tooltip in Chart Settings', () => {
    const dataset = makeDataset();
    const onSetOutlierSigma = vi.fn();

    const container = render(GraphTabView, {
      tab: makeGraphTab([dataset.id]),
      datasets: [dataset],
      frameCount: dataset.frameCount,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: dataset.frameCount - 1,
      fps: 24,
      onUpdateTab: vi.fn(),
      onSetMetric: vi.fn(),
      onSetQnormExp: vi.fn(),
      onSetOutlierSigma,
      onToggleOverlay: vi.fn(),
      onWindowChange: vi.fn(),
      onZoomToFrame: vi.fn(),
      onOpenAnalytics: vi.fn(),
    });

    container.querySelector<HTMLButtonElement>('[data-chart-settings-trigger]')?.click();
    flushSync();

    const popover = container.querySelector('[data-chart-settings-popover]');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain('Outlier sensitivity');

    const sensitivityHelp = popover?.querySelector<HTMLElement>('[data-outlier-sensitivity-help]');
    expect(sensitivityHelp).not.toBeNull();
    expect(sensitivityHelp?.getAttribute('title')).toContain('nearby frames');
    expect(sensitivityHelp?.getAttribute('title')).toContain('MAD');

    const strictBtn = popover?.querySelector<HTMLButtonElement>('[data-outlier-sigma="2.5"]');
    const defaultBtn = popover?.querySelector<HTMLButtonElement>('[data-outlier-sigma="3.5"]');
    const extremeBtn = popover?.querySelector<HTMLButtonElement>('[data-outlier-sigma="5.0"]');

    expect(strictBtn?.textContent).toContain('Strict');
    expect(defaultBtn?.textContent).toContain('Default');
    expect(extremeBtn?.textContent).toContain('Extreme');

    extremeBtn?.click();
    expect(onSetOutlierSigma).toHaveBeenCalledWith(5.0);
  });
});
