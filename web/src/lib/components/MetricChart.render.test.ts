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
    series?: Array<{ markArea?: { data?: Array<Array<{ xAxis?: number; name?: string }>> } }>;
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
          series?: Array<{ markArea?: { data?: Array<Array<{ xAxis?: number; name?: string }>> } }>;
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

  it('switches drag mode via the floating Highlight tool button, syncs across graphs, and clears via Clear button', () => {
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

    // Clearing on chart B clears the global highlight on both charts
    const clearButtonB = wrapperB.querySelector('[data-chart-tool="clear-highlight"]') as HTMLButtonElement;
    expect(clearButtonB).not.toBeNull();
    clearButtonB.click();
    flushSync();

    expect(graphInteraction.highlightRange).toBeNull();
    expect(mockState.lastOptions[0]?.series?.[0]?.markArea).toBeUndefined();
    expect(mockState.lastOptions[1]?.series?.[0]?.markArea).toBeUndefined();
    expect(wrapperA.querySelector('[data-chart-tool="clear-highlight"]')).toBeNull();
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

    // Floating tool pill buttons render Lucide SVG icons
    expect(wrapper.querySelector('[data-chart-tool="zoom"] svg')).not.toBeNull();
    expect(wrapper.querySelector('[data-chart-tool="highlight"] svg')).not.toBeNull();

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
    const clearBtn = wrapper.querySelector('[data-chart-tool="clear-highlight"]') as HTMLButtonElement;
    expect(clearBtn?.textContent).toContain('2 highlights');
    expect(clearBtn?.querySelector('svg')).not.toBeNull();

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
});
