// @vitest-environment jsdom
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TIMELINE_GRID } from '../chartOption';
import { graphInteraction } from '../graphInteraction.svelte';
import { formatTimecode } from '../metricScale';

const CHART_WIDTH = 640;
const CHART_HEIGHT = 340;

type ClickListener = (params: unknown) => void;

const mockState = vi.hoisted(() => ({
  axisMin: 0,
  axisMax: 100,
  clickListener: null as ClickListener | null,
  lastOptions: [] as Array<{
    xAxis?: { min?: number; max?: number };
    series?: Array<{
      markArea?: {
        data?: Array<
          Array<{
            xAxis?: number;
            name?: string;
            itemStyle?: { borderType?: string; borderWidth?: number; borderColor?: string; color?: string };
          }>
        >;
      };
    }>;
  }>,
}));

vi.mock('../echarts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../echarts')>();

  const init = vi.fn(() => {
    const instanceIndex = mockState.lastOptions.length;
    mockState.lastOptions.push({});

    return {
      group: '',
      setOption: vi.fn(
        (option: {
          xAxis?: { min?: number; max?: number };
          series?: Array<{
            markArea?: {
              data?: Array<
                Array<{
                  xAxis?: number;
                  name?: string;
                  itemStyle?: { borderType?: string; borderWidth?: number; borderColor?: string; color?: string };
                }>
              >;
            };
          }>;
        }) => {
          mockState.lastOptions[instanceIndex] = option;
          if (typeof option.xAxis?.min === 'number') {
            mockState.axisMin = option.xAxis.min;
          }
          if (typeof option.xAxis?.max === 'number') {
            mockState.axisMax = option.xAxis.max;
          }
        },
      ),
      convertFromPixel: vi.fn((_finder: unknown, pixelX: number) => {
        const plotLeft = 56;
        const plotRight = 640 - 16;
        const ratio = (pixelX - plotLeft) / (plotRight - plotLeft);
        return mockState.axisMin + ratio * (mockState.axisMax - mockState.axisMin);
      }),
      convertToPixel: vi.fn((_finder: unknown, displayFrame: number) => {
        const plotLeft = 56;
        const plotRight = 640 - 16;
        const span = Math.max(mockState.axisMax - mockState.axisMin, 1);
        const ratio = (displayFrame - mockState.axisMin) / span;
        return plotLeft + ratio * (plotRight - plotLeft);
      }),
      on: vi.fn((event: string, listener: ClickListener) => {
        if (event === 'click') {
          mockState.clickListener = listener;
        }
      }),
      off: vi.fn((event: string, listener: ClickListener) => {
        if (event === 'click' && mockState.clickListener === listener) {
          mockState.clickListener = null;
        }
      }),
      resize: vi.fn(),
      dispose: vi.fn(),
    };
  });

  return {
    ...actual,
    echarts: {
      ...actual.echarts,
      init,
      connect: vi.fn(),
      registerTheme: vi.fn(),
    },
    registerChartTheme: vi.fn(() => actual.CHART_THEME_NAME),
  };
});

import MetricChart from './MetricChart.svelte';

const mounted: Array<Record<string, unknown>> = [];

const MOCK_RECT: DOMRect = {
  left: 0,
  top: 0,
  width: CHART_WIDTH,
  height: CHART_HEIGHT,
  right: CHART_WIDTH,
  bottom: CHART_HEIGHT,
  x: 0,
  y: 0,
  toJSON: () => ({}),
};

function createPointerEvent(
  type: string,
  init: {
    clientX: number;
    clientY: number;
    button?: number;
    pointerId?: number;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
  },
): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: init.clientY,
    button: init.button ?? 0,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    shiftKey: init.shiftKey ?? false,
  });
  Object.defineProperty(event, 'pointerId', {
    value: init.pointerId ?? 1,
    configurable: true,
  });
  return event;
}

function renderChart(props: ComponentProps<typeof MetricChart>): {
  target: HTMLElement;
  wrapper: HTMLDivElement;
  container: HTMLDivElement;
} {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = mount(MetricChart, { target, props });
  mounted.push(instance);
  flushSync();

  const wrapper = target.querySelector('[data-chart-bg]') as HTMLDivElement;
  const container = wrapper.firstElementChild as HTMLDivElement;
  vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue(MOCK_RECT);
  vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(MOCK_RECT);

  return { target, wrapper, container };
}

function makeSeries(length = 200) {
  const values = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    values[i] = 80 + Math.sin(i / 10) * 5;
  }
  return [{ id: 's1', label: 'Encode A', color: '#a78bfa', values }];
}

beforeEach(() => {
  mockState.axisMin = 0;
  mockState.axisMax = 100;
  mockState.clickListener = null;
  mockState.lastOptions = [];
  graphInteraction.setDragMode('zoom');
  graphInteraction.clearHighlightRange();

  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  }
});

afterEach(() => {
  while (mounted.length > 0) {
    const instance = mounted.pop();
    if (instance) {
      unmount(instance);
    }
  }
  graphInteraction.setDragMode('zoom');
  graphInteraction.clearHighlightRange();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('MetricChart Netdata brush zoom', () => {
  it('highlights forward and reverse drag regions with true frame numbers and timecodes, then zooms on release', () => {
    const onWindowChange = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: 24,
      heightPx: CHART_HEIGHT,
      onWindowChange,
    });

    const plotLeft = TIMELINE_GRID.left;
    const plotWidth = CHART_WIDTH - TIMELINE_GRID.left - TIMELINE_GRID.right;
    const startX = plotLeft + plotWidth * 0.25;
    const endX = plotLeft + plotWidth * 0.75;

    // Forward (left-to-right) drag
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: startX, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointermove', { clientX: endX, clientY: 120 }));
    flushSync();

    const overlay = wrapper.querySelector('[data-chart-brush-overlay]') as HTMLElement;
    const label = wrapper.querySelector('[data-chart-brush-label]') as HTMLElement;
    expect(overlay).not.toBeNull();
    expect(label).not.toBeNull();
    expect(label.textContent).toContain('f550 – f649 (100f)');
    expect(label.textContent).toContain(formatTimecode(550 / 24));
    expect(label.textContent).toContain(formatTimecode(649 / 24));

    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: endX, clientY: 120 }));
    flushSync();

    expect(onWindowChange).toHaveBeenLastCalledWith(50, 149);
    expect(wrapper.querySelector('[data-chart-brush-overlay]')).toBeNull();

    // Reverse (right-to-left) drag
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: endX, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointermove', { clientX: startX, clientY: 120 }));
    flushSync();

    const reverseLabel = wrapper.querySelector('[data-chart-brush-label]') as HTMLElement;
    expect(reverseLabel).not.toBeNull();
    expect(reverseLabel.textContent).toContain('f550 – f649 (100f)');

    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: startX, clientY: 120 }));
    flushSync();

    expect(onWindowChange).toHaveBeenLastCalledWith(50, 149);
    expect(wrapper.querySelector('[data-chart-brush-overlay]')).toBeNull();
  });

  it('suppresses post-brush outlier clicks while preserving normal sub-threshold outlier clicks', () => {
    const onWindowChange = vi.fn();
    const onOutlierClick = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
      onWindowChange,
      onOutlierClick,
    });

    // Complete a brush drag (> 4px)
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: 150, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointermove', { clientX: 300, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: 300, clientY: 120 }));
    flushSync();

    expect(onWindowChange).toHaveBeenCalledTimes(1);

    // Immediate synthetic click on an outlier point right after brush release must be suppressed
    mockState.clickListener?.({ seriesType: 'scatter', value: [540, 72] });
    expect(onOutlierClick).not.toHaveBeenCalled();

    // Subsequent sub-threshold click (< 4px move) must not zoom and MUST trigger onOutlierClick
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: 200, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointermove', { clientX: 202, clientY: 120 }));
    flushSync();
    expect(wrapper.querySelector('[data-chart-brush-overlay]')).toBeNull();

    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: 202, clientY: 120 }));
    flushSync();
    expect(onWindowChange).toHaveBeenCalledTimes(1);

    mockState.clickListener?.({ seriesType: 'scatter', value: [540, 72] });
    expect(onOutlierClick).toHaveBeenCalledWith(540);
  });

  it('cancels an active brush drag on Escape without calling onWindowChange', () => {
    const onWindowChange = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
      onWindowChange,
    });

    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: 150, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointermove', { clientX: 320, clientY: 120 }));
    flushSync();
    expect(wrapper.querySelector('[data-chart-brush-overlay]')).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(wrapper.querySelector('[data-chart-brush-overlay]')).toBeNull();

    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: 320, clientY: 120 }));
    flushSync();
    expect(onWindowChange).not.toHaveBeenCalled();
  });

  it('resets zoom on double-click inside plot when zoomed and is a no-op at full range', () => {
    const onWindowChangeZoomed = vi.fn();
    const { wrapper: zoomedWrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 30,
      windowEnd: 120,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
      onWindowChange: onWindowChangeZoomed,
    });

    zoomedWrapper.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 220, clientY: 120 }));
    expect(onWindowChangeZoomed).toHaveBeenCalledWith(0, 199);

    const onWindowChangeFull = vi.fn();
    const { wrapper: fullWrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
      onWindowChange: onWindowChangeFull,
    });

    fullWrapper.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 220, clientY: 120 }));
    expect(onWindowChangeFull).not.toHaveBeenCalled();
  });

  it('continues to support wheel zoom', () => {
    const onWindowChange = vi.fn();
    const { container } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: 24,
      heightPx: CHART_HEIGHT,
      onWindowChange,
    });

    container.dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: -100,
        clientX: 300,
        clientY: 120,
      }),
    );

    expect(onWindowChange).toHaveBeenCalledTimes(1);
    const [nextStart, nextEnd] = onWindowChange.mock.calls[0] as [number, number];
    expect(nextStart).toBeGreaterThanOrEqual(0);
    expect(nextEnd).toBeLessThanOrEqual(199);
    expect(nextEnd - nextStart).toBeLessThan(199);
  });

  it('ignores wheel events without calling preventDefault when wheelZoomEnabled is false, and zooms when true', () => {
    const onWindowChangeDisabled = vi.fn();
    const { container: disabledContainer } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: 24,
      heightPx: CHART_HEIGHT,
      wheelZoomEnabled: false,
      onWindowChange: onWindowChangeDisabled,
    });

    const disabledWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -100,
      clientX: 300,
      clientY: 120,
    });
    disabledContainer.dispatchEvent(disabledWheel);

    expect(disabledWheel.defaultPrevented).toBe(false);
    expect(onWindowChangeDisabled).not.toHaveBeenCalled();

    const onWindowChangeEnabled = vi.fn();
    const { container: enabledContainer } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: 24,
      heightPx: CHART_HEIGHT,
      wheelZoomEnabled: true,
      onWindowChange: onWindowChangeEnabled,
    });

    const enabledWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -100,
      clientX: 300,
      clientY: 120,
    });
    enabledContainer.dispatchEvent(enabledWheel);

    expect(enabledWheel.defaultPrevented).toBe(true);
    expect(onWindowChangeEnabled).toHaveBeenCalledTimes(1);
    const [nextStart, nextEnd] = onWindowChangeEnabled.mock.calls[0] as [number, number];
    expect(nextEnd - nextStart).toBeLessThan(199);
  });

  it('prevents default browser page zoom and zooms graph on Ctrl+wheel and Cmd+wheel when focused', () => {
    const onWindowChange = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: 24,
      heightPx: CHART_HEIGHT,
      wheelZoomEnabled: true,
      onWindowChange,
    });

    const ctrlWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -100,
      clientX: 300,
      clientY: 120,
    });
    wrapper.dispatchEvent(ctrlWheel);

    expect(ctrlWheel.defaultPrevented).toBe(true);
    expect(onWindowChange).toHaveBeenCalledTimes(1);
    const [ctrlStart, ctrlEnd] = onWindowChange.mock.calls[0] as [number, number];
    expect(ctrlEnd - ctrlStart).toBeLessThan(199);

    const metaWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      metaKey: true,
      deltaY: -100,
      clientX: 300,
      clientY: 120,
    });
    wrapper.dispatchEvent(metaWheel);

    expect(metaWheel.defaultPrevented).toBe(true);
    expect(onWindowChange).toHaveBeenCalledTimes(2);

    const zeroDeltaCtrlWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: 0,
      clientX: 300,
      clientY: 120,
    });
    wrapper.dispatchEvent(zeroDeltaCtrlWheel);

    expect(zeroDeltaCtrlWheel.defaultPrevented).toBe(true);
    expect(onWindowChange).toHaveBeenCalledTimes(2);
  });

  it('prevents default, zooms graph, and calls onRequestFocus on Ctrl/Cmd+wheel even when wheelZoomEnabled is false', () => {
    const onWindowChange = vi.fn();
    const onRequestFocus = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: 24,
      heightPx: CHART_HEIGHT,
      wheelZoomEnabled: false,
      onWindowChange,
      onRequestFocus,
    });

    const plainWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -100,
      clientX: 300,
      clientY: 120,
    });
    wrapper.dispatchEvent(plainWheel);
    expect(plainWheel.defaultPrevented).toBe(false);
    expect(onWindowChange).not.toHaveBeenCalled();
    expect(onRequestFocus).not.toHaveBeenCalled();

    const ctrlWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -100,
      clientX: 300,
      clientY: 120,
    });
    wrapper.dispatchEvent(ctrlWheel);

    expect(ctrlWheel.defaultPrevented).toBe(true);
    expect(onRequestFocus).toHaveBeenCalledTimes(1);
    expect(onWindowChange).toHaveBeenCalledTimes(1);
    const [nextStart, nextEnd] = onWindowChange.mock.calls[0] as [number, number];
    expect(nextEnd - nextStart).toBeLessThan(199);
  });
});

describe('MetricChart highlight mode and floating tool pill', () => {
  it('keeps highlightRange null on default zoom drag', () => {
    const onWindowChange = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: 24,
      heightPx: CHART_HEIGHT,
      onWindowChange,
    });

    const plotLeft = TIMELINE_GRID.left;
    const plotWidth = CHART_WIDTH - TIMELINE_GRID.left - TIMELINE_GRID.right;
    const startX = plotLeft + plotWidth * 0.25;
    const endX = plotLeft + plotWidth * 0.75;

    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: startX, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointermove', { clientX: endX, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: endX, clientY: 120 }));
    flushSync();

    expect(onWindowChange).toHaveBeenCalledWith(50, 149);
    expect(graphInteraction.highlightRange).toBeNull();
  });

  it('highlights instead of zooming on Ctrl + click-drag and formats Highlight label with timecodes', () => {
    const onWindowChange = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: 24,
      heightPx: CHART_HEIGHT,
      onWindowChange,
    });

    const plotLeft = TIMELINE_GRID.left;
    const plotWidth = CHART_WIDTH - TIMELINE_GRID.left - TIMELINE_GRID.right;
    const startX = plotLeft + plotWidth * 0.25;
    const endX = plotLeft + plotWidth * 0.75;

    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: startX, clientY: 120, ctrlKey: true }));
    wrapper.dispatchEvent(createPointerEvent('pointermove', { clientX: endX, clientY: 120, ctrlKey: true }));
    flushSync();

    const overlay = wrapper.querySelector('[data-chart-brush-overlay]') as HTMLElement;
    const label = wrapper.querySelector('[data-chart-brush-label]') as HTMLElement;
    expect(overlay).not.toBeNull();
    expect(overlay.getAttribute('data-brush-mode')).toBe('highlight');
    expect(label.textContent).toContain('Highlight F550–F649 (100f)');
    expect(label.textContent).toContain(formatTimecode(550 / 24));
    expect(label.textContent).toContain(formatTimecode(649 / 24));

    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: endX, clientY: 120, ctrlKey: true }));
    flushSync();

    expect(onWindowChange).not.toHaveBeenCalled();
    expect(graphInteraction.highlightRange).toMatchObject({ start: 550, end: 649 });
  });

  it('switches drag mode via the floating Highlight tool button, syncs across graphs, and omits redundant clear-highlight button', () => {
    const onWindowChangeA = vi.fn();
    const onWindowChangeB = vi.fn();

    const { wrapper: wrapperA } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
      onWindowChange: onWindowChangeA,
    });
    const { wrapper: wrapperB } = renderChart({
      metric: 'cvvdp',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
      onWindowChange: onWindowChangeB,
    });

    const highlightButton = wrapperA.querySelector('[data-chart-tool="highlight"]') as HTMLButtonElement;
    expect(highlightButton).not.toBeNull();
    highlightButton.click();
    flushSync();

    expect(graphInteraction.dragMode).toBe('highlight');

    const plotLeft = TIMELINE_GRID.left;
    const plotWidth = CHART_WIDTH - TIMELINE_GRID.left - TIMELINE_GRID.right;
    const startX = plotLeft + plotWidth * 0.25;
    const endX = plotLeft + plotWidth * 0.75;

    wrapperA.dispatchEvent(createPointerEvent('pointerdown', { clientX: startX, clientY: 120 }));
    wrapperA.dispatchEvent(createPointerEvent('pointermove', { clientX: endX, clientY: 120 }));
    wrapperA.dispatchEvent(createPointerEvent('pointerup', { clientX: endX, clientY: 120 }));
    flushSync();

    expect(onWindowChangeA).not.toHaveBeenCalled();
    expect(onWindowChangeB).not.toHaveBeenCalled();
    expect(graphInteraction.highlightRange).toMatchObject({ start: 550, end: 649 });

    // Both charts receive the synchronized markArea
    expect(mockState.lastOptions[0]?.series?.[0]?.markArea?.data?.[0]?.[0]?.xAxis).toBe(550);
    expect(mockState.lastOptions[0]?.series?.[0]?.markArea?.data?.[0]?.[1]?.xAxis).toBe(649);
    expect(mockState.lastOptions[1]?.series?.[0]?.markArea?.data?.[0]?.[0]?.xAxis).toBe(550);
    expect(mockState.lastOptions[1]?.series?.[0]?.markArea?.data?.[0]?.[1]?.xAxis).toBe(649);

    // Floating tool pill must NOT show a redundant "Highlights <n>" / clear-highlight button
    expect(wrapperA.querySelector('[data-chart-tool="clear-highlight"]')).toBeNull();
    expect(wrapperB.querySelector('[data-chart-tool="clear-highlight"]')).toBeNull();
    const pillA = wrapperA.querySelector('[data-chart-tool-pill]') as HTMLElement;
    expect(pillA.textContent).not.toContain('highlights');
  });

  it('does not start a brush drag when clicking inside the floating tool pill', () => {
    const onWindowChange = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
      onWindowChange,
    });

    const zoomButton = wrapper.querySelector('[data-chart-tool="zoom"]') as HTMLButtonElement;
    expect(zoomButton).not.toBeNull();

    zoomButton.dispatchEvent(createPointerEvent('pointerdown', { clientX: 520, clientY: 20 }));
    wrapper.dispatchEvent(createPointerEvent('pointermove', { clientX: 600, clientY: 20 }));
    flushSync();

    expect(wrapper.querySelector('[data-chart-brush-overlay]')).toBeNull();

    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: 600, clientY: 20 }));
    flushSync();

    expect(onWindowChange).not.toHaveBeenCalled();
    expect(graphInteraction.highlightRange).toBeNull();
  });

  it('supports Ctrl+drag additive multi-highlights, Shift+click file-selection ranges, and icons on tool pill', () => {
    const onWindowChange = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
      onWindowChange,
    });

    // Floating tool pill buttons render Lucide SVG icons for Zoom, Highlight, and Select
    expect(wrapper.querySelector('[data-chart-tool="zoom"] svg')).not.toBeNull();
    expect(wrapper.querySelector('[data-chart-tool="highlight"] svg')).not.toBeNull();
    expect(wrapper.querySelector('[data-chart-tool="select"] svg')).not.toBeNull();

    const plotLeft = TIMELINE_GRID.left;
    const plotWidth = CHART_WIDTH - TIMELINE_GRID.left - TIMELINE_GRID.right;

    // 1. Ctrl+drag creates first highlight [520..560] and sets anchorFrame = 560
    wrapper.dispatchEvent(
      createPointerEvent('pointerdown', { clientX: plotLeft + plotWidth * 0.1, clientY: 120, ctrlKey: true }),
    );
    wrapper.dispatchEvent(
      createPointerEvent('pointermove', { clientX: plotLeft + plotWidth * 0.3, clientY: 120, ctrlKey: true }),
    );
    wrapper.dispatchEvent(
      createPointerEvent('pointerup', { clientX: plotLeft + plotWidth * 0.3, clientY: 120, ctrlKey: true }),
    );
    flushSync();

    expect(graphInteraction.highlightRanges).toHaveLength(1);
    const firstRange = graphInteraction.highlightRanges[0];
    expect(graphInteraction.anchorFrame).toBe(firstRange.end);

    // 2. Second Ctrl+drag adds a separate highlight section without removing the first
    wrapper.dispatchEvent(
      createPointerEvent('pointerdown', { clientX: plotLeft + plotWidth * 0.6, clientY: 120, ctrlKey: true }),
    );
    wrapper.dispatchEvent(
      createPointerEvent('pointermove', { clientX: plotLeft + plotWidth * 0.8, clientY: 120, ctrlKey: true }),
    );
    wrapper.dispatchEvent(
      createPointerEvent('pointerup', { clientX: plotLeft + plotWidth * 0.8, clientY: 120, ctrlKey: true }),
    );
    flushSync();

    expect(graphInteraction.highlightRanges).toHaveLength(2);
    expect(mockState.lastOptions[0]?.series?.[0]?.markArea?.data).toHaveLength(2);
    expect(wrapper.querySelector('[data-chart-tool="clear-highlight"]')).toBeNull();
    const pill = wrapper.querySelector('[data-chart-tool-pill]') as HTMLElement;
    expect(pill.textContent).not.toContain('2 highlights');

    // 3. Ctrl+Shift+click adds a range from last anchorFrame to clicked frame
    wrapper.dispatchEvent(
      createPointerEvent('pointerdown', {
        clientX: plotLeft + plotWidth * 0.9,
        clientY: 120,
        ctrlKey: true,
        shiftKey: true,
      }),
    );
    flushSync();
    expect(graphInteraction.highlightRanges).toHaveLength(3);

    // 4. Plain Shift+click replaces highlights with [anchor, clicked]
    wrapper.dispatchEvent(
      createPointerEvent('pointerdown', { clientX: plotLeft + plotWidth * 0.5, clientY: 120, shiftKey: true }),
    );
    flushSync();
    expect(graphInteraction.highlightRanges).toHaveLength(1);
    expect(onWindowChange).not.toHaveBeenCalled();
  });

  it('selects highlights in Select mode, clears on empty plot click, and deletes via Delete/Backspace or contextual delete button', () => {
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
    });

    graphInteraction.addHighlightRange({ id: 'hl-a', start: 520, end: 560 });
    graphInteraction.addHighlightRange({ id: 'hl-b', start: 620, end: 660 });
    flushSync();

    const selectButton = wrapper.querySelector('[data-chart-tool="select"]') as HTMLButtonElement;
    expect(selectButton).not.toBeNull();
    selectButton.click();
    flushSync();

    expect(graphInteraction.dragMode).toBe('select');
    expect(wrapper.querySelector('[data-chart-tool="delete-selected-highlight"]')).toBeNull();

    const plotLeft = TIMELINE_GRID.left;
    const plotWidth = CHART_WIDTH - TIMELINE_GRID.left - TIMELINE_GRID.right;
    const frameToX = (frame: number) => plotLeft + ((frame - 500) / 199) * plotWidth;

    // Click inside first highlight [520..560]
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: frameToX(540), clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: frameToX(540), clientY: 120 }));
    flushSync();

    expect(graphInteraction.selectedHighlightId).toBe('hl-a');
    expect(mockState.lastOptions[0]?.series?.[0]?.markArea?.data?.[0]?.[0]?.itemStyle?.borderType).toBe('solid');
    expect(mockState.lastOptions[0]?.series?.[0]?.markArea?.data?.[0]?.[0]?.itemStyle?.borderWidth).toBe(2);
    expect(mockState.lastOptions[0]?.series?.[0]?.markArea?.data?.[1]?.[0]?.itemStyle?.borderType).toBe('dashed');
    expect(wrapper.querySelector('[data-chart-tool="delete-selected-highlight"]')).not.toBeNull();

    // Pressing Delete while focused in an <input> does NOT delete the highlight
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    flushSync();
    expect(graphInteraction.highlightRanges).toHaveLength(2);
    input.blur();
    input.remove();

    // Pressing Delete on window deletes the selected highlight
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    flushSync();
    expect(graphInteraction.highlightRanges.map((range) => range.id)).toEqual(['hl-b']);
    expect(graphInteraction.selectedHighlightId).toBeNull();
    expect(wrapper.querySelector('[data-chart-tool="delete-selected-highlight"]')).toBeNull();

    // Click inside second highlight [620..660], then click empty area to clear selection
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: frameToX(640), clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: frameToX(640), clientY: 120 }));
    flushSync();
    expect(graphInteraction.selectedHighlightId).toBe('hl-b');

    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: frameToX(510), clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: frameToX(510), clientY: 120 }));
    flushSync();
    expect(graphInteraction.selectedHighlightId).toBeNull();
    expect(wrapper.querySelector('[data-chart-tool="delete-selected-highlight"]')).toBeNull();

    // Re-select second highlight and delete via the contextual trash icon button
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: frameToX(640), clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: frameToX(640), clientY: 120 }));
    flushSync();

    const deleteButton = wrapper.querySelector('[data-chart-tool="delete-selected-highlight"]') as HTMLButtonElement;
    expect(deleteButton).not.toBeNull();
    deleteButton.click();
    flushSync();

    expect(graphInteraction.highlightRanges).toHaveLength(0);
    expect(graphInteraction.selectedHighlightId).toBeNull();
  });

  it('shows ew-resize cursor near highlight edges and resizes start/end with auto-swap and multi-chart sync', () => {
    const { wrapper: wrapperA } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
    });
    renderChart({
      metric: 'cvvdp',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
    });

    graphInteraction.addHighlightRange({ id: 'hl-resize', start: 540, end: 600 });
    graphInteraction.setDragMode('select');
    flushSync();

    const plotLeft = TIMELINE_GRID.left;
    const plotWidth = CHART_WIDTH - TIMELINE_GRID.left - TIMELINE_GRID.right;
    const frameToX = (frame: number) => plotLeft + ((frame - 500) / 199) * plotWidth;

    // Hovering near the right edge shows ew-resize cursor
    wrapperA.dispatchEvent(createPointerEvent('pointermove', { clientX: frameToX(600) + 3, clientY: 120 }));
    flushSync();
    expect(wrapperA.style.cursor).toBe('ew-resize');

    // Drag right edge from 600 to 650
    wrapperA.dispatchEvent(createPointerEvent('pointerdown', { clientX: frameToX(600) + 2, clientY: 120 }));
    wrapperA.dispatchEvent(createPointerEvent('pointermove', { clientX: frameToX(650), clientY: 120 }));
    wrapperA.dispatchEvent(createPointerEvent('pointerup', { clientX: frameToX(650), clientY: 120 }));
    flushSync();

    expect(graphInteraction.selectedHighlightId).toBe('hl-resize');
    expect(graphInteraction.highlightRanges[0]).toMatchObject({ start: 540, end: 650 });
    // Both charts stay in sync
    expect(mockState.lastOptions[0]?.series?.[0]?.markArea?.data?.[0]?.[0]?.xAxis).toBe(540);
    expect(mockState.lastOptions[0]?.series?.[0]?.markArea?.data?.[0]?.[1]?.xAxis).toBe(650);
    expect(mockState.lastOptions[1]?.series?.[0]?.markArea?.data?.[0]?.[0]?.xAxis).toBe(540);
    expect(mockState.lastOptions[1]?.series?.[0]?.markArea?.data?.[0]?.[1]?.xAxis).toBe(650);

    // Drag left edge (540) past the right edge (650) to 670 -> auto-swaps to [650..670]
    wrapperA.dispatchEvent(createPointerEvent('pointerdown', { clientX: frameToX(540) - 2, clientY: 120 }));
    wrapperA.dispatchEvent(createPointerEvent('pointermove', { clientX: frameToX(670), clientY: 120 }));
    wrapperA.dispatchEvent(createPointerEvent('pointerup', { clientX: frameToX(670), clientY: 120 }));
    flushSync();

    expect(graphInteraction.highlightRanges[0]).toMatchObject({ start: 650, end: 670 });
  });

  it('renders resize and move grab handles for a selected highlight in Select mode and translates [start, end] preserving span', () => {
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
    });

    graphInteraction.addHighlightRange({ id: 'hl-move', start: 540, end: 580 });
    graphInteraction.setDragMode('select');
    graphInteraction.selectHighlight('hl-move');
    flushSync();

    const handles = wrapper.querySelector('[data-selected-highlight-handles="hl-move"]');
    const startHandle = wrapper.querySelector('[data-highlight-resize-handle="start"]') as HTMLButtonElement;
    const endHandle = wrapper.querySelector('[data-highlight-resize-handle="end"]') as HTMLButtonElement;
    const moveHandle = wrapper.querySelector('[data-highlight-move-handle]') as HTMLButtonElement;

    expect(handles).not.toBeNull();
    expect(startHandle).not.toBeNull();
    expect(endHandle).not.toBeNull();
    expect(moveHandle).not.toBeNull();

    const plotLeft = TIMELINE_GRID.left;
    const plotWidth = CHART_WIDTH - TIMELINE_GRID.left - TIMELINE_GRID.right;
    const frameToX = (frame: number) => plotLeft + ((frame - 500) / 199) * plotWidth;

    // Drag move handle +30 frames from center (560 -> 590) -> [570..610], preserving span = 40
    moveHandle.dispatchEvent(createPointerEvent('pointerdown', { clientX: frameToX(560), clientY: 20 }));
    wrapper.dispatchEvent(createPointerEvent('pointermove', { clientX: frameToX(590), clientY: 20 }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: frameToX(590), clientY: 20 }));
    flushSync();

    const moved = graphInteraction.highlightRanges[0];
    expect(moved.end - moved.start).toBe(40);
    expect(moved.start).toBe(570);
    expect(moved.end).toBe(610);

    // Drag move handle far past the right bound -> clamps to [659..699] preserving span = 40
    moveHandle.dispatchEvent(createPointerEvent('pointerdown', { clientX: frameToX(590), clientY: 20 }));
    wrapper.dispatchEvent(createPointerEvent('pointermove', { clientX: frameToX(699) + 100, clientY: 20 }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: frameToX(699) + 100, clientY: 20 }));
    flushSync();

    expect(graphInteraction.highlightRanges[0]).toMatchObject({ start: 659, end: 699 });
  });

  it('renders focused-frame attention marker when pulseFrame is triggered and clears after timeout', () => {
    vi.useFakeTimers();
    try {
      renderChart({
        metric: 'ssimu2',
        series: makeSeries(200),
        frameCount: 200,
        frameOffset: 500,
        windowStart: 0,
        windowEnd: 199,
        invertY: false,
        fps: null,
        heightPx: CHART_HEIGHT,
      });

      graphInteraction.pulseFrame(540, 3000);
      flushSync();

      const pulsedOption = mockState.lastOptions[0] as {
        series?: Array<{ id?: string; markLine?: { data?: Array<{ xAxis?: number; name?: string }> } }>;
      };
      expect(pulsedOption.series?.some((entry) => entry.id === '__focused_frame')).toBe(true);
      expect(pulsedOption.series?.[0]?.markLine?.data).toContainEqual(
        expect.objectContaining({ xAxis: 540, name: 'focus 540' }),
      );

      vi.advanceTimersByTime(3000);
      flushSync();

      const clearedOption = mockState.lastOptions[0] as {
        series?: Array<{ id?: string }>;
      };
      expect(graphInteraction.focusedFrame).toBeNull();
      expect(clearedOption.series?.some((entry) => entry.id === '__focused_frame')).toBe(false);
    } finally {
      graphInteraction.clearFocusedFrame();
      vi.useRealTimers();
    }
  });

  it('cycles through overlapping highlights on double-click in Select mode without resetting zoom', () => {
    const onWindowChange = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(200),
      frameCount: 200,
      frameOffset: 500,
      windowStart: 10,
      windowEnd: 170,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
      onWindowChange,
    });

    graphInteraction.addHighlightRange({ id: 'hl-a', start: 520, end: 620 });
    graphInteraction.addHighlightRange({ id: 'hl-b', start: 540, end: 610 });
    graphInteraction.addHighlightRange({ id: 'hl-c', start: 550, end: 600 });
    graphInteraction.setDragMode('select');
    flushSync();

    const plotLeft = TIMELINE_GRID.left;
    const plotWidth = CHART_WIDTH - TIMELINE_GRID.left - TIMELINE_GRID.right;
    const frameToX = (frame: number) => plotLeft + ((frame - 510) / 160) * plotWidth;
    const overlapX = frameToX(575);

    // Single click selects topmost overlapping highlight (hl-c)
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: overlapX, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: overlapX, clientY: 120 }));
    flushSync();
    expect(graphInteraction.selectedHighlightId).toBe('hl-c');

    // First double-click cycles down to hl-b without resetting zoom
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: overlapX, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: overlapX, clientY: 120 }));
    wrapper.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: overlapX, clientY: 120 }));
    flushSync();
    expect(graphInteraction.selectedHighlightId).toBe('hl-b');
    expect(onWindowChange).not.toHaveBeenCalled();

    // Second double-click cycles down to hl-a without resetting zoom
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: overlapX, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: overlapX, clientY: 120 }));
    wrapper.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: overlapX, clientY: 120 }));
    flushSync();
    expect(graphInteraction.selectedHighlightId).toBe('hl-a');
    expect(onWindowChange).not.toHaveBeenCalled();

    // Third double-click wraps back around to hl-c
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: overlapX, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: overlapX, clientY: 120 }));
    wrapper.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: overlapX, clientY: 120 }));
    flushSync();
    expect(graphInteraction.selectedHighlightId).toBe('hl-c');
    expect(onWindowChange).not.toHaveBeenCalled();

    // Double-clicking empty plot area in Select mode still resets zoom
    const emptyX = frameToX(650);
    wrapper.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: emptyX, clientY: 120 }));
    flushSync();
    expect(onWindowChange).toHaveBeenCalledWith(0, 199);

    // Double-clicking overlapped region outside Select mode resets zoom
    onWindowChange.mockClear();
    graphInteraction.setDragMode('zoom');
    flushSync();
    wrapper.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: overlapX, clientY: 120 }));
    flushSync();
    expect(onWindowChange).toHaveBeenCalledWith(0, 199);
  });
});

describe('MetricChart Shift / Space drag panning', () => {
  it('pans zoomed window on Shift+drag preserving exact span, clamping at bounds, updating cursor, and restoring on Escape', () => {
    const onWindowChange = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(480),
      frameCount: 480,
      frameOffset: 0,
      windowStart: 100,
      windowEnd: 200,
      invertY: false,
      fps: 24,
      heightPx: CHART_HEIGHT,
      onWindowChange,
    });

    const plotLeft = TIMELINE_GRID.left;
    const plotWidth = CHART_WIDTH - TIMELINE_GRID.left - TIMELINE_GRID.right;

    // Holding Shift over a zoomed chart shows grab cursor
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
    flushSync();
    expect(wrapper.style.cursor).toBe('grab');

    // Drag right by 25% of plotWidth -> shifts backward by 25 frames: [100..200] -> [75..175]
    const startX = plotLeft + plotWidth * 0.5;
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: startX, clientY: 120, shiftKey: true }));
    wrapper.dispatchEvent(
      createPointerEvent('pointermove', { clientX: startX + plotWidth * 0.25, clientY: 120, shiftKey: true }),
    );
    flushSync();

    expect(wrapper.style.cursor).toBe('grabbing');
    expect(onWindowChange).toHaveBeenLastCalledWith(75, 175);

    // Drag left past start -> shifts forward by 25 frames: [100..200] -> [125..225]
    wrapper.dispatchEvent(
      createPointerEvent('pointermove', { clientX: startX - plotWidth * 0.25, clientY: 120, shiftKey: true }),
    );
    flushSync();
    expect(onWindowChange).toHaveBeenLastCalledWith(125, 225);

    // Drag far right -> clamps to [0..100] preserving exact span of 100
    wrapper.dispatchEvent(
      createPointerEvent('pointermove', { clientX: startX + plotWidth * 2, clientY: 120, shiftKey: true }),
    );
    flushSync();
    expect(onWindowChange).toHaveBeenLastCalledWith(0, 100);

    // Drag far left -> clamps to [379..479] preserving exact span of 100
    wrapper.dispatchEvent(
      createPointerEvent('pointermove', { clientX: startX - plotWidth * 4, clientY: 120, shiftKey: true }),
    );
    flushSync();
    expect(onWindowChange).toHaveBeenLastCalledWith(379, 479);

    // Escape cancels active pan drag and restores initial [100..200]
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(onWindowChange).toHaveBeenLastCalledWith(100, 200);
    expect(wrapper.style.cursor).toBe('grab');

    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
    flushSync();
    expect(wrapper.style.cursor).toBe('');
  });

  it('pans identically on Space+drag across drag modes, prevents scroll while hovering, and ignores Space in editable/button targets', () => {
    const onWindowChange = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: makeSeries(480),
      frameCount: 480,
      frameOffset: 0,
      windowStart: 100,
      windowEnd: 200,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
      onWindowChange,
    });

    graphInteraction.setDragMode('select');
    flushSync();

    // Space inside a focused <button> is ignored
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    const buttonSpace = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
    button.dispatchEvent(buttonSpace);
    flushSync();
    expect(buttonSpace.defaultPrevented).toBe(false);
    expect(wrapper.style.cursor).toBe('');
    button.blur();
    button.remove();

    // Hovering chart + pressing Space prevents default page scroll and shows grab cursor
    wrapper.dispatchEvent(createPointerEvent('pointerenter', { clientX: 200, clientY: 120 }));
    const chartSpace = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
    window.dispatchEvent(chartSpace);
    flushSync();
    expect(chartSpace.defaultPrevented).toBe(true);
    expect(wrapper.style.cursor).toBe('grab');

    // Drag left by 50% of plotWidth in Select mode -> shifts forward by 50 frames: [100..200] -> [150..250]
    const plotLeft = TIMELINE_GRID.left;
    const plotWidth = CHART_WIDTH - TIMELINE_GRID.left - TIMELINE_GRID.right;
    const startX = plotLeft + plotWidth * 0.7;

    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: startX, clientY: 120 }));
    wrapper.dispatchEvent(createPointerEvent('pointermove', { clientX: startX - plotWidth * 0.5, clientY: 120 }));
    flushSync();
    expect(wrapper.style.cursor).toBe('grabbing');
    expect(onWindowChange).toHaveBeenLastCalledWith(150, 250);

    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: startX - plotWidth * 0.5, clientY: 120 }));
    flushSync();
    expect(wrapper.style.cursor).toBe('grab');

    // Window blur resets held Space state
    window.dispatchEvent(new Event('blur'));
    flushSync();
    expect(wrapper.style.cursor).toBe('');
  });

  it('preserves sub-4px Shift+click highlight range selection when zoomed and records originDatasetId', () => {
    const onWindowChange = vi.fn();
    const { wrapper } = renderChart({
      metric: 'ssimu2',
      series: [{ id: 'ds-2-3norm', label: 'Encode B', color: '#f472b6', values: makeSeries(480)[0].values }],
      frameCount: 480,
      frameOffset: 0,
      windowStart: 100,
      windowEnd: 200,
      invertY: false,
      fps: null,
      heightPx: CHART_HEIGHT,
      onWindowChange,
    });

    graphInteraction.setAnchorFrame(120);

    const plotLeft = TIMELINE_GRID.left;
    const plotWidth = CHART_WIDTH - TIMELINE_GRID.left - TIMELINE_GRID.right;
    const clickX = plotLeft + plotWidth * 0.5;

    // Sub-4px Shift+click (2px jitter) triggers Shift+click highlight selection, NOT pan
    wrapper.dispatchEvent(createPointerEvent('pointerdown', { clientX: clickX, clientY: 120, shiftKey: true }));
    wrapper.dispatchEvent(createPointerEvent('pointermove', { clientX: clickX + 2, clientY: 120, shiftKey: true }));
    wrapper.dispatchEvent(createPointerEvent('pointerup', { clientX: clickX + 2, clientY: 120, shiftKey: true }));
    flushSync();

    expect(onWindowChange).not.toHaveBeenCalled();
    expect(graphInteraction.highlightRanges).toHaveLength(1);
    expect(graphInteraction.highlightRanges[0]).toMatchObject({
      start: 120,
      end: 150,
      originDatasetId: 'ds-2',
    });
  });
});
