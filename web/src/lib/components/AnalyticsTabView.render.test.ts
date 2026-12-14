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
  graphInteraction.clearPhaseOverlays();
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

  it('shows Low-to-Extreme outlier sensitivity slider without raw sigma numbers, removes duplicate native title tooltips, and supports Shift+click Open Graph', () => {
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
    const onOpenGraph = vi.fn();
    const container = render(AnalyticsTabView, {
      dataset,
      fps: 24,
      onSetMetric: vi.fn(),
      onSetQnormExp: vi.fn(),
      onSetOutlierSigma,
      onZoomToFrame: vi.fn(),
      onOpenGraph,
    });

    const sensitivityGroup = container.querySelector<HTMLElement>('[data-outlier-sensitivity-group]');
    expect(sensitivityGroup).not.toBeNull();
    expect(sensitivityGroup?.className).toContain('border-l');
    expect(sensitivityGroup?.textContent).toContain('Outlier sensitivity');
    expect(sensitivityGroup?.textContent).toContain('Low');
    expect(sensitivityGroup?.textContent).toContain('Extreme');
    expect(sensitivityGroup?.textContent).not.toContain('σ');

    const sensitivityHelp = container.querySelector<HTMLElement>('[data-outlier-sensitivity-help]');
    expect(sensitivityHelp).not.toBeNull();
    expect(sensitivityHelp?.getAttribute('aria-label')).toContain('nearby frames');
    expect(sensitivityHelp?.getAttribute('aria-label')).toContain('MAD');
    expect(sensitivityHelp?.hasAttribute('title')).toBe(false);

    const slider = container.querySelector<HTMLInputElement>('[data-outlier-sensitivity-slider]');
    const levelLabel = container.querySelector<HTMLElement>('[data-outlier-sensitivity-label]');
    const ticks = Array.from(sensitivityGroup?.querySelectorAll<HTMLElement>('[data-sensitivity-tick]') ?? []).map(
      (tick) => tick.getAttribute('data-sensitivity-tick'),
    );
    expect(slider).not.toBeNull();
    expect(slider?.min).toBe('0');
    expect(slider?.max).toBe('100');
    expect(slider?.step).toBe('1');
    expect(slider?.value).toBe('50');
    expect(ticks).toEqual(['0', '50', '75', '100']);
    expect(levelLabel?.textContent?.trim()).toBe('Medium');

    if (slider) {
      slider.value = '3';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      expect(slider.value).toBe('0');

      slider.value = '60';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      expect(slider.value).toBe('60');

      slider.value = '73';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      expect(slider.value).toBe('75');

      slider.value = '98';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      expect(slider.value).toBe('100');
    }
    expect(onSetOutlierSigma).toHaveBeenNthCalledWith(1, 5.0);
    expect(onSetOutlierSigma).toHaveBeenNthCalledWith(2, 3.2);
    expect(onSetOutlierSigma).toHaveBeenNthCalledWith(3, 2.75);
    expect(onSetOutlierSigma).toHaveBeenNthCalledWith(4, 2.0);

    const openGraphBtn = container.querySelector<HTMLButtonElement>('[data-open-graph]');
    expect(openGraphBtn).not.toBeNull();
    expect(openGraphBtn?.hasAttribute('title')).toBe(false);
    openGraphBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: false }));
    openGraphBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    expect(onOpenGraph).toHaveBeenNthCalledWith(1, dataset.id, false);
    expect(onOpenGraph).toHaveBeenNthCalledWith(2, dataset.id, true);

    const worstHelp = container.querySelector<HTMLElement>('[data-worst-frames-help]');
    expect(worstHelp).not.toBeNull();
    expect(worstHelp?.getAttribute('aria-label')).toContain('local median');
    expect(worstHelp?.hasAttribute('title')).toBe(false);

    const frameHelp = container.querySelector<HTMLElement>('[data-col-help="frame"]');
    const peakHelp = container.querySelector<HTMLElement>('[data-col-help="peak"]');
    const localDeltaHelp = container.querySelector<HTMLElement>('[data-col-help="local-delta"]');
    const severityHelp = container.querySelector<HTMLElement>('[data-col-help="severity"]');

    expect(frameHelp?.hasAttribute('title')).toBe(false);
    expect(peakHelp?.getAttribute('aria-label')).toContain('peak frame');
    expect(peakHelp?.hasAttribute('title')).toBe(false);
    expect(localDeltaHelp?.getAttribute('aria-label')).toContain('local median');
    expect(localDeltaHelp?.hasAttribute('title')).toBe(false);
    expect(severityHelp?.getAttribute('aria-label')).toContain('Robust z-score');
    expect(severityHelp?.hasAttribute('title')).toBe(false);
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

  it('shows active phase overlay chips and removes them on click', () => {
    const base = makeDataset();
    const detected = makeDataset({
      cadence: {
        ...base.report.cadence,
        detected: true,
        period: 8,
        phaseProfile: [-1.2, 0.2, 0.4, 0.3, 0.9, 0.2, -0.3, -0.5],
        worstPhase: 0,
        bestPhase: 4,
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

    expect(container.querySelector('[data-active-phase-chips]')).toBeNull();
    expect(container.querySelector('[data-phase-chart]')?.className).toContain('cursor-pointer');

    graphInteraction.togglePhaseOverlay(detected.id, 8, 2, [detected.color]);
    graphInteraction.togglePhaseOverlay(detected.id, 8, 5, [detected.color]);
    flushSync();

    const chipRow = container.querySelector('[data-active-phase-chips]');
    expect(chipRow).not.toBeNull();
    const chip2 = chipRow?.querySelector<HTMLButtonElement>('[data-phase-chip="2"]');
    const chip5 = chipRow?.querySelector<HTMLButtonElement>('[data-phase-chip="5"]');
    expect(chip2).not.toBeNull();
    expect(chip5).not.toBeNull();

    chip2?.click();
    flushSync();
    expect(graphInteraction.phaseOverlays).toHaveLength(1);
    expect(container.querySelector('[data-phase-chip="2"]')).toBeNull();

    chip5?.click();
    flushSync();
    expect(graphInteraction.phaseOverlays).toHaveLength(0);
    expect(container.querySelector('[data-active-phase-chips]')).toBeNull();
  });

  it('omits the Q-pool exponent selector for Butteraugli datasets with qnorm values', () => {
    const frameCount = 240;
    const primary = new Float64Array(frameCount);
    const qnorm = new Float64Array(frameCount);
    const infNorm = new Float64Array(frameCount);
    for (let i = 0; i < frameCount; i += 1) {
      primary[i] = 0.8 + Math.sin(i / 6) * 0.1;
      qnorm[i] = 1.2 + Math.sin(i / 6) * 0.15;
      infNorm[i] = 2.1 + Math.sin(i / 6) * 0.2;
    }

    const report = analyzeSeries(primary, {
      metric: 'butteraugli',
      qnorm,
      infNorm,
      qnormExp: 5,
      outlierSigma: 3.5,
    });
    const butteraugliDataset: WorkspaceDataset = {
      id: 'ds-butteraugli',
      name: 'butter.json',
      metric: 'butteraugli',
      metricInferred: false,
      frameCount,
      columnCount: 3,
      primary,
      qnorm,
      infNorm,
      qnormExp: 5,
      color: '#a78bfa',
      report,
      outlierSigma: 3.5,
    };

    const container = render(AnalyticsTabView, {
      dataset: butteraugliDataset,
      fps: 24,
      onSetMetric: vi.fn(),
      onSetOutlierSigma: vi.fn(),
      onZoomToFrame: vi.fn(),
      onOpenGraph: vi.fn(),
    });

    expect(container.querySelector('[data-qnorm-pool-control]')).toBeNull();
    expect(container.querySelector('select[aria-label="Butteraugli Q-norm pooling exponent"]')).toBeNull();
    expect(container.textContent).not.toContain('Q-pool');
  });
});

describe('GraphTabView outlier sensitivity controls', () => {
  it('renders Low-to-Extreme sensitivity slider without raw sigma numbers or duplicate native title tooltips in Chart Settings', () => {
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
    expect(popover?.textContent).toContain('Low');
    expect(popover?.textContent).toContain('Medium');
    expect(popover?.textContent).toContain('High');
    expect(popover?.textContent).toContain('Extreme');
    expect(popover?.textContent).not.toContain('σ');

    const sensitivityHelp = popover?.querySelector<HTMLElement>('[data-outlier-sensitivity-help]');
    expect(sensitivityHelp).not.toBeNull();
    expect(sensitivityHelp?.getAttribute('aria-label')).toContain('nearby frames');
    expect(sensitivityHelp?.getAttribute('aria-label')).toContain('MAD');
    expect(sensitivityHelp?.hasAttribute('title')).toBe(false);

    const slider = popover?.querySelector<HTMLInputElement>('[data-outlier-sensitivity-slider]');
    const label = popover?.querySelector<HTMLElement>('[data-outlier-sensitivity-label]');
    const ticks = Array.from(popover?.querySelectorAll<HTMLElement>('[data-sensitivity-tick]') ?? []).map((tick) =>
      tick.getAttribute('data-sensitivity-tick'),
    );
    expect(slider).not.toBeNull();
    expect(slider?.min).toBe('0');
    expect(slider?.max).toBe('100');
    expect(slider?.value).toBe('50');
    expect(ticks).toEqual(['0', '50', '75', '100']);
    expect(label?.textContent?.trim()).toBe('Medium');

    if (slider) {
      slider.value = '2';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      expect(slider.value).toBe('0');

      slider.value = '60';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      expect(slider.value).toBe('60');

      slider.value = '97';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      expect(slider.value).toBe('100');
    }
    expect(onSetOutlierSigma).toHaveBeenNthCalledWith(1, 5.0);
    expect(onSetOutlierSigma).toHaveBeenNthCalledWith(2, 3.2);
    expect(onSetOutlierSigma).toHaveBeenNthCalledWith(3, 2.0);
  });
});
