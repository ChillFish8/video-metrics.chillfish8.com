import { describe, expect, it, vi } from 'vitest';

import {
  buildButteraugliNormSeries,
  buildDatasetChartSeries,
  buildPhaseOption,
  buildSeriesPoints,
  buildTimelineOption,
  DECIMATE_THRESHOLD,
  formatTimelineTooltip,
  type DecimatePrunedFn,
} from './chartOption';
import { CHART_TOKEN_FALLBACKS, DATASET_COLOR_FAMILIES, getDatasetColorFamily } from './echarts';
import type { ChartSeriesInput, OutlierPoint, SceneShift } from './types';

function makeSeries(id: string, label: string, color: string, data: number[]): ChartSeriesInput {
  return {
    id,
    label,
    color,
    values: Float64Array.from(data),
  };
}

describe('buildTimelineOption', () => {
  it('keeps fixed X-axis bounds [0, max(frameCount - 1, 1)] across frame counts', () => {
    const option = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('s1', 'encode', CHART_TOKEN_FALLBACKS.accent, [80, 81, 82, 83])],
      frameCount: 4,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
    });

    const xAxis = option.xAxis as { type: string; min: number; max: number };
    expect(xAxis.type).toBe('value');
    expect(xAxis.min).toBe(0);
    expect(xAxis.max).toBe(3);

    const singleFrame = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('s1', 'encode', CHART_TOKEN_FALLBACKS.accent, [80])],
      frameCount: 1,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
    });
    const singleXAxis = singleFrame.xAxis as { min: number; max: number };
    expect(singleXAxis.min).toBe(0);
    expect(singleXAxis.max).toBe(1);
  });

  it('supports inverted Y-axis for Butteraugli and toggleable non-inverted mode', () => {
    const inverted = buildTimelineOption({
      metric: 'butteraugli',
      series: [makeSeries('ba', '3-norm', CHART_TOKEN_FALLBACKS.accent, [0.8, 1.1, 0.9])],
      frameCount: 3,
      invertY: true,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
    });
    const normal = buildTimelineOption({
      metric: 'butteraugli',
      series: [makeSeries('ba', '3-norm', CHART_TOKEN_FALLBACKS.accent, [0.8, 1.1, 0.9])],
      frameCount: 3,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
    });

    expect((inverted.yAxis as { inverse: boolean }).inverse).toBe(true);
    expect((normal.yAxis as { inverse: boolean }).inverse).toBe(false);
  });

  it('maps Butteraugli 3-norm, Q-norm, and inf-norm to coordinated family shades with visibility filtering', () => {
    const family0 = getDatasetColorFamily(0);
    const allNorms = buildButteraugliNormSeries(
      {
        idPrefix: 'clip',
        primary: Float64Array.from([1.0, 1.2]),
        qnorm: Float64Array.from([1.4, 1.5]),
        infNorm: Float64Array.from([2.1, 2.5]),
        qnormExp: 5,
      },
      CHART_TOKEN_FALLBACKS,
    );

    expect(allNorms.map((s) => s.label)).toEqual(['3-norm', '5-norm', 'inf-norm']);
    expect(allNorms.map((s) => s.color)).toEqual([family0.primary, family0.secondary, family0.tertiary]);
    expect(new Set(allNorms.map((s) => s.color)).size).toBe(3);

    const filteredNorms = buildButteraugliNormSeries(
      {
        idPrefix: 'clip',
        primary: Float64Array.from([1.0, 1.2]),
        qnorm: Float64Array.from([1.4, 1.5]),
        infNorm: Float64Array.from([2.1, 2.5]),
        qnormExp: 5,
      },
      CHART_TOKEN_FALLBACKS,
      { threeNorm: true, qnorm: false, infNorm: true },
    );
    expect(filteredNorms.map((s) => s.label)).toEqual(['3-norm', 'inf-norm']);

    const option = buildTimelineOption({
      metric: 'butteraugli',
      series: allNorms,
      frameCount: 2,
      invertY: true,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      hiddenSeriesIds: new Set(['clip-qnorm']),
    });
    const seriesList = option.series as { id: string }[];
    expect(seriesList.map((s) => s.id)).toEqual(['clip-3norm', 'clip-inf']);
  });

  it('assigns distinct color families across overlaid datasets and groups norms within each dataset family', () => {
    expect(DATASET_COLOR_FAMILIES.length).toBeGreaterThanOrEqual(8);
    expect(new Set(DATASET_COLOR_FAMILIES.map((family) => family.name)).size).toBe(DATASET_COLOR_FAMILIES.length);
    expect(new Set(DATASET_COLOR_FAMILIES.map((family) => family.primary)).size).toBe(DATASET_COLOR_FAMILIES.length);
    for (const family of DATASET_COLOR_FAMILIES) {
      expect(new Set([family.primary, family.secondary, family.tertiary]).size).toBe(3);
    }

    const dsA = {
      id: 'ds-a',
      name: 'encode-a',
      metric: 'butteraugli' as const,
      primary: Float64Array.from([0.8, 0.9]),
      qnorm: Float64Array.from([1.2, 1.3]),
      infNorm: Float64Array.from([2.0, 2.2]),
      qnormExp: 5,
    };
    const dsB = {
      id: 'ds-b',
      name: 'encode-b',
      metric: 'butteraugli' as const,
      primary: Float64Array.from([0.7, 0.85]),
      qnorm: Float64Array.from([1.1, 1.25]),
      infNorm: Float64Array.from([1.9, 2.1]),
      qnormExp: 5,
    };
    const dsC = {
      id: 'ds-c',
      name: 'encode-c',
      metric: 'ssimu2' as const,
      primary: Float64Array.from([84, 85]),
      qnorm: null,
      infNorm: null,
      qnormExp: 0,
    };

    // Default visibility shows only 3-norm for Butteraugli datasets.
    const defaultSeries = buildDatasetChartSeries([dsA, dsB, dsC]);
    expect(defaultSeries.map((s) => s.id)).toEqual(['ds-a-3norm', 'ds-b-3norm', 'ds-c']);
    expect(defaultSeries.map((s) => s.color)).toEqual([
      getDatasetColorFamily(0).primary,
      getDatasetColorFamily(1).primary,
      getDatasetColorFamily(2).primary,
    ]);

    // When all norms are enabled, each dataset uses coordinated shades from its own family.
    const expandedSeries = buildDatasetChartSeries([dsA, dsB, dsC], {
      threeNorm: true,
      qnorm: true,
      infNorm: true,
    });
    expect(expandedSeries.map((s) => s.id)).toEqual([
      'ds-a-3norm',
      'ds-a-qnorm',
      'ds-a-inf',
      'ds-b-3norm',
      'ds-b-qnorm',
      'ds-b-inf',
      'ds-c',
    ]);

    const family0 = getDatasetColorFamily(0);
    const family1 = getDatasetColorFamily(1);
    const family2 = getDatasetColorFamily(2);
    expect(expandedSeries.slice(0, 3).map((s) => s.color)).toEqual([
      family0.primary,
      family0.secondary,
      family0.tertiary,
    ]);
    expect(expandedSeries.slice(3, 6).map((s) => s.color)).toEqual([
      family1.primary,
      family1.secondary,
      family1.tertiary,
    ]);
    expect(expandedSeries[6].color).toBe(family2.primary);
    expect(new Set(expandedSeries.map((s) => s.color)).size).toBe(7);

    // Family assignment wraps cleanly modulo palette length.
    expect(getDatasetColorFamily(DATASET_COLOR_FAMILIES.length)).toEqual(family0);
  });

  it('formats CVVDP axis ticks and tooltips to 3 decimals', () => {
    const option = buildTimelineOption({
      metric: 'cvvdp',
      series: [makeSeries('cv', 'CVVDP', CHART_TOKEN_FALLBACKS.accent, [9.1234, 9.05])],
      frameCount: 2,
      invertY: false,
      fps: 24,
      tokens: CHART_TOKEN_FALLBACKS,
    });

    const yAxis = option.yAxis as { axisLabel: { formatter: (v: number) => string } };
    expect(yAxis.axisLabel.formatter(9.1)).toBe('9.100');

    const tooltipHtml = formatTimelineTooltip(
      24,
      [{ label: 'CVVDP', color: CHART_TOKEN_FALLBACKS.accent, value: 9.1234 }],
      'cvvdp',
      24,
    );
    expect(tooltipHtml).toContain('frame 24 · 00:01.000');
    expect(tooltipHtml).toContain('9.123');
  });

  it('omits timecode in tooltip when fps is null', () => {
    const tooltipHtml = formatTimelineTooltip(
      12,
      [{ label: 'SSIMU2', color: CHART_TOKEN_FALLBACKS.accent, value: 84.5 }],
      'ssimu2',
      null,
    );
    expect(tooltipHtml).toContain('frame 12');
    expect(tooltipHtml).not.toContain('00:');
    expect(tooltipHtml).toContain('84.50');
  });

  it('adds outlier scatter series and scene shift markLines when enabled', () => {
    const outliers: OutlierPoint[] = [
      { frame: 10, value: 62.1, localBaseline: 82.0, localDelta: -19.9, robustZ: -6.2, kind: 'bad' },
      { frame: 20, value: 94.5, localBaseline: 82.0, localDelta: 12.5, robustZ: 4.8, kind: 'good' },
    ];
    const sceneShifts: SceneShift[] = [
      { frame: 15, beforeMedian: 82.0, afterMedian: 74.0, delta: -8.0, strength: 6.1, unit: 'score' },
    ];

    const option = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('s1', 'encode', CHART_TOKEN_FALLBACKS.accent, new Array(30).fill(82))],
      frameCount: 30,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      outliers,
      sceneShifts,
      outlierMode: 'markers',
      showShifts: true,
    });

    const seriesList = option.series as {
      id: string;
      type: string;
      data: unknown[];
      markLine?: { data: { xAxis: number }[] };
    }[];
    expect(seriesList[0].markLine?.data).toEqual([{ xAxis: 15, name: 'shift 15' }]);

    const badScatter = seriesList.find((s) => s.id === '__outliers_bad');
    const goodScatter = seriesList.find((s) => s.id === '__outliers_good');
    expect(badScatter?.type).toBe('scatter');
    expect(badScatter?.data).toHaveLength(1);
    expect(goodScatter?.type).toBe('scatter');
    expect(goodScatter?.data).toHaveLength(1);
  });

  it('uses Rust decimate hook only when visible frames exceed DECIMATE_THRESHOLD', () => {
    const small = Float64Array.from([80, Number.NaN, 82]);
    const mockDecimate = vi.fn(() => Float64Array.from([0, 80, 5000, Number.NaN, 9999, 85]));

    const smallPoints = buildSeriesPoints(small, 0, 2, mockDecimate, DECIMATE_THRESHOLD);
    expect(mockDecimate).not.toHaveBeenCalled();
    expect(smallPoints).toEqual([
      [0, 80],
      [1, null],
      [2, 82],
    ]);

    const large = new Float64Array(DECIMATE_THRESHOLD + 500).fill(80);
    const largePoints = buildSeriesPoints(large, 0, large.length - 1, mockDecimate, DECIMATE_THRESHOLD);
    expect(mockDecimate).toHaveBeenCalledTimes(1);
    expect(mockDecimate).toHaveBeenCalledWith(large, 0, large.length - 1, DECIMATE_THRESHOLD);
    expect(largePoints).toEqual([
      [0, 80],
      [5000, null],
      [9999, 85],
    ]);
  });

  it('omits per-chart dataZoom and always configures compact global window with dashed crosshair', () => {
    const mainOption = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('s1', 'encode', CHART_TOKEN_FALLBACKS.accent, [80, 81])],
      frameCount: 2,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
    });
    expect(mainOption.dataZoom).toBeUndefined();
    expect((mainOption.grid as { bottom: number }).bottom).toBe(26);
    expect((mainOption.axisPointer as { lineStyle: { type: string } }).lineStyle.type).toBe('dashed');
  });

  it('shows all visible series values at the hovered frame even when decimated to different X coordinates', () => {
    const baNorms = buildButteraugliNormSeries(
      {
        idPrefix: 'clip',
        primary: Float64Array.from([0.85, 0.92, 1.04, 0.99]),
        qnorm: Float64Array.from([1.21, 1.35, 1.48, 1.31]),
        infNorm: Float64Array.from([2.1, 2.45, 2.75, 2.3]),
        qnormExp: 5,
      },
      CHART_TOKEN_FALLBACKS,
    );
    const rollingBaseline: ChartSeriesInput = {
      id: 'clip-baseline',
      label: 'Rolling median',
      color: CHART_TOKEN_FALLBACKS.muted,
      values: Float64Array.from([0.9, 0.95, 1.0, 0.97]),
      dashed: true,
    };

    const option = buildTimelineOption({
      metric: 'butteraugli',
      series: [...baNorms, rollingBaseline],
      frameCount: 4,
      frameOffset: 500,
      invertY: true,
      fps: 25,
      tokens: CHART_TOKEN_FALLBACKS,
    });

    const tooltip = option.tooltip as {
      formatter: (
        params: { seriesName: string; seriesType: string; color: string; value: [number, number] }[],
      ) => string;
    };

    // Simulate ECharts passing only one decimated series at frame 502 (localFrame = 2).
    const html = tooltip.formatter([
      { seriesName: '3-norm', seriesType: 'line', color: CHART_TOKEN_FALLBACKS.accent, value: [502, 1.04] },
    ]);

    expect(html).toContain('frame 502 · 00:20.080');
    expect(html).toContain('3-norm: 1.040');
    expect(html).toContain('5-norm: 1.480');
    expect(html).toContain('inf-norm: 2.750');
    expect(html).toContain('Rolling median: 1.000');
  });

  it('shifts X-axis bounds, series points, and tooltip labels by frameOffset without re-zeroing', () => {
    const option = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('s1', 'encode', CHART_TOKEN_FALLBACKS.accent, [80, 81, 82, 83])],
      frameCount: 4,
      frameOffset: 500,
      invertY: false,
      fps: 25,
      tokens: CHART_TOKEN_FALLBACKS,
    });

    const xAxis = option.xAxis as { min: number; max: number; minInterval: number };
    expect(xAxis.min).toBe(500);
    expect(xAxis.max).toBe(503);
    expect(xAxis.minInterval).toBe(1);

    const seriesList = option.series as { data: [number, number | null][] }[];
    expect(seriesList[0].data).toEqual([
      [500, 80],
      [501, 81],
      [502, 82],
      [503, 83],
    ]);

    const tooltip = option.tooltip as {
      formatter: (
        params: { seriesName: string; seriesType: string; color: string; value: [number, number] }[],
      ) => string;
    };
    const html = tooltip.formatter([
      { seriesName: 'encode', seriesType: 'line', color: CHART_TOKEN_FALLBACKS.accent, value: [500, 80] },
    ]);
    expect(html).toContain('frame 500 · 00:20.000');
  });

  it('uses global window domain, compact bottom grid, and filters out-of-window outliers and shifts', () => {
    const outliers: OutlierPoint[] = [
      { frame: 505, value: 60, localBaseline: 80, localDelta: -20, robustZ: -6, kind: 'bad' },
      { frame: 520, value: 62, localBaseline: 80, localDelta: -18, robustZ: -5, kind: 'bad' },
      { frame: 550, value: 95, localBaseline: 80, localDelta: 15, robustZ: 5, kind: 'good' },
    ];
    const sceneShifts: SceneShift[] = [
      { frame: 508, beforeMedian: 80, afterMedian: 75, delta: -5, strength: 5, unit: 'score' },
      { frame: 525, beforeMedian: 75, afterMedian: 82, delta: 7, strength: 6, unit: 'score' },
      { frame: 560, beforeMedian: 82, afterMedian: 78, delta: -4, strength: 4, unit: 'score' },
    ];

    const option = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('s1', 'encode', CHART_TOKEN_FALLBACKS.accent, new Array(80).fill(80))],
      frameCount: 80,
      frameOffset: 500,
      visibleStart: 10,
      visibleEnd: 40,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      outliers,
      sceneShifts,
      outlierMode: 'markers',
      showShifts: true,
    });

    const xAxis = option.xAxis as { min: number; max: number; minInterval: number };
    expect(xAxis.min).toBe(510);
    expect(xAxis.max).toBe(540);
    expect(xAxis.minInterval).toBe(1);
    expect((option.grid as { bottom: number }).bottom).toBe(26);

    const seriesList = option.series as {
      id: string;
      data: { value: [number, number] }[];
      markLine?: { data: { xAxis: number }[] };
    }[];
    expect(seriesList[0].markLine?.data).toEqual([{ xAxis: 525, name: 'shift 525' }]);

    const badScatter = seriesList.find((s) => s.id === '__outliers_bad');
    const goodScatter = seriesList.find((s) => s.id === '__outliers_good');
    expect(badScatter?.data.map((item) => item.value[0])).toEqual([520]);
    expect(goodScatter).toBeUndefined();
  });

  it('configures dashed vertical axisPointer on top-level, tooltip, and xAxis without xAxis label', () => {
    const option = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('s1', 'encode', CHART_TOKEN_FALLBACKS.accent, [80, 81, 82])],
      frameCount: 3,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
    });

    const topPointer = option.axisPointer as { type: string; lineStyle: { type: string } };
    const tooltipPointer = (option.tooltip as { axisPointer: { type: string; lineStyle: { type: string } } })
      .axisPointer;
    const xAxisPointer = (
      option.xAxis as {
        axisPointer: { show: boolean; type: string; label: { show: boolean }; lineStyle: { type: string } };
      }
    ).axisPointer;

    expect(topPointer.type).toBe('line');
    expect(topPointer.lineStyle.type).toBe('dashed');
    expect(tooltipPointer.type).toBe('line');
    expect(tooltipPointer.lineStyle.type).toBe('dashed');
    expect(xAxisPointer.show).toBe(true);
    expect(xAxisPointer.type).toBe('line');
    expect(xAxisPointer.label.show).toBe(false);
    expect(xAxisPointer.lineStyle.type).toBe('dashed');
  });

  it('prunes outlier frames in non-decimated, decimatePruned, fallback, and multi-norm Butteraugli paths', () => {
    const values = Float64Array.from([80, 30, Number.NaN, 82, 99, 81]);
    const pruned = new Set([1, 4]);

    const smallPoints = buildSeriesPoints(values, 0, 5, undefined, DECIMATE_THRESHOLD, 500, pruned);
    expect(smallPoints).toEqual([
      [500, 80],
      [502, null],
      [503, 82],
      [505, 81],
    ]);

    const large = new Float64Array(DECIMATE_THRESHOLD + 200);
    for (let i = 0; i < large.length; i++) {
      large[i] = 80 + Math.sin(i * 0.01);
    }
    large[1000] = 20;
    large[2000] = 99.5;
    for (let i = 3000; i < 3050; i++) {
      large[i] = Number.NaN;
    }

    const mockDecimate = vi.fn(() => Float64Array.from([0, 80]));
    const mockDecimatePruned = vi.fn<DecimatePrunedFn>(() => Float64Array.from([0, 80, 3010, Number.NaN, 4199, 80.5]));
    const largePruned = new Set([2000, 1000]);

    const decimatedWithWasm = buildSeriesPoints(
      large,
      0,
      large.length - 1,
      mockDecimate,
      DECIMATE_THRESHOLD,
      500,
      largePruned,
      mockDecimatePruned,
    );
    expect(mockDecimate).not.toHaveBeenCalled();
    expect(mockDecimatePruned).toHaveBeenCalledTimes(1);
    expect(mockDecimatePruned.mock.calls[0]?.[4]).toEqual(Uint32Array.from([1000, 2000]));
    expect(decimatedWithWasm).toEqual([
      [500, 80],
      [3510, null],
      [4699, 80.5],
    ]);

    const fallbackPoints = buildSeriesPoints(
      large,
      0,
      large.length - 1,
      mockDecimate,
      DECIMATE_THRESHOLD,
      500,
      largePruned,
      undefined,
    );
    expect(mockDecimate).not.toHaveBeenCalled();
    expect(fallbackPoints.length).toBeGreaterThan(0);
    let sawNullGap = false;
    for (const [x, y] of fallbackPoints) {
      expect(x).toBeGreaterThanOrEqual(500);
      if (y === null) {
        expect(x).toBeGreaterThanOrEqual(3500);
        expect(x).toBeLessThan(3550);
        sawNullGap = true;
      } else {
        expect(y).toBeGreaterThanOrEqual(78.9);
        expect(y).toBeLessThanOrEqual(81.1);
      }
    }
    expect(sawNullGap).toBe(true);

    const baNorms = buildButteraugliNormSeries(
      {
        idPrefix: 'ba',
        primary: Float64Array.from([1.0, 9.5, 1.1]),
        qnorm: Float64Array.from([1.2, 11.0, 1.3]),
        infNorm: Float64Array.from([2.0, 25.0, 2.1]),
        qnormExp: 5,
        prunedLocalFrames: new Set([1]),
      },
      CHART_TOKEN_FALLBACKS,
    );
    const baOption = buildTimelineOption({
      metric: 'butteraugli',
      series: baNorms,
      frameCount: 3,
      invertY: true,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      outlierMode: 'prune',
      outliers: [{ frame: 1, value: 9.5, localBaseline: 1.05, localDelta: 8.45, robustZ: 9.0, kind: 'bad' }],
    });

    const baSeries = baOption.series as { id: string; connectNulls: boolean; data: [number, number | null][] }[];
    expect(baSeries.map((s) => s.id)).toEqual(['ba-3norm', 'ba-qnorm', 'ba-inf']);
    for (const entry of baSeries) {
      expect(entry.connectNulls).toBe(false);
      expect(entry.data.map(([x]) => x)).toEqual([0, 2]);
    }
  });

  it('renders highlightRange as a shaded dashed markArea, clamps to domain, and ignores non-overlapping ranges', () => {
    const option = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('s1', 'encode', CHART_TOKEN_FALLBACKS.accent, new Array(300).fill(82))],
      frameCount: 300,
      frameOffset: 100,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      highlightRange: { start: 120, end: 240 },
    });

    const seriesList = option.series as {
      markArea?: {
        data: [
          { name?: string; xAxis?: number; yAxis?: number; itemStyle?: { borderType?: string } },
          { xAxis?: number; yAxis?: number },
        ][];
      };
    }[];
    const markAreaData = seriesList[0].markArea?.data;
    expect(markAreaData).toHaveLength(1);
    expect(markAreaData?.[0]?.[0]?.xAxis).toBe(120);
    expect(markAreaData?.[0]?.[1]?.xAxis).toBe(240);
    expect(markAreaData?.[0]?.[0]?.name).toBe('F120–F240');
    expect(markAreaData?.[0]?.[0]?.itemStyle?.borderType).toBe('dashed');

    // Partially overlapping highlight clamps cleanly to the dataset domain [100..399]
    const clampedOption = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('s1', 'encode', CHART_TOKEN_FALLBACKS.accent, new Array(300).fill(82))],
      frameCount: 300,
      frameOffset: 100,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      showReferenceBands: true,
      highlightRange: { start: 50, end: 180 },
    });
    const clampedSeries = clampedOption.series as {
      markArea?: { data: [{ xAxis?: number; yAxis?: number }, { xAxis?: number; yAxis?: number }][] };
    }[];
    const clampedEntries = clampedSeries[0].markArea?.data ?? [];
    const highlightEntry = clampedEntries.find((pair) => pair[0].xAxis != null);
    const refBandEntries = clampedEntries.filter((pair) => pair[0].yAxis != null);
    expect(highlightEntry?.[0]?.xAxis).toBe(100);
    expect(highlightEntry?.[1]?.xAxis).toBe(180);
    expect(refBandEntries.length).toBeGreaterThan(0);

    // Non-overlapping highlight is ignored cleanly
    const outsideOption = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('s1', 'encode', CHART_TOKEN_FALLBACKS.accent, new Array(100).fill(82))],
      frameCount: 100,
      frameOffset: 500,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      highlightRange: { start: 10, end: 80 },
    });
    const outsideSeries = outsideOption.series as { markArea?: { data: unknown[] } }[];
    expect(outsideSeries[0].markArea).toEqual({ silent: true, data: [] });
  });

  it('renders multiple highlightRanges in their assigned colors, filters local datasetIds, and sets tooltip transitionDuration to 0', () => {
    const option = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('ds-1', 'Encode A', CHART_TOKEN_FALLBACKS.accent, new Array(200).fill(82))],
      frameCount: 200,
      frameOffset: 0,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      highlightRanges: [
        { id: 'hl-1', start: 10, end: 30, color: '#fbbf24', datasetIds: null },
        { id: 'hl-2', start: 50, end: 70, color: '#60a5fa', datasetIds: ['ds-1'] },
        { id: 'hl-3', start: 90, end: 110, color: '#34d399', datasetIds: ['ds-2'] },
      ],
    });

    expect((option.tooltip as { transitionDuration?: number }).transitionDuration).toBe(0);

    const seriesList = option.series as {
      markArea?: {
        data: [
          { xAxis?: number; name?: string; itemStyle?: { borderColor?: string; color?: string } },
          { xAxis?: number },
        ][];
      };
    }[];
    const pairs = seriesList[0].markArea?.data ?? [];
    expect(pairs).toHaveLength(2);
    expect(pairs[0][0].xAxis).toBe(10);
    expect(pairs[0][1].xAxis).toBe(30);
    expect(pairs[0][0].itemStyle?.borderColor).toBe('#fbbf24');
    expect(pairs[1][0].xAxis).toBe(50);
    expect(pairs[1][1].xAxis).toBe(70);
    expect(pairs[1][0].itemStyle?.borderColor).toBe('#60a5fa');
  });

  it('emphasizes the selectedHighlightId markArea with a solid border, thicker width, and higher fill opacity', () => {
    const option = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('ds-1', 'Encode A', CHART_TOKEN_FALLBACKS.accent, new Array(200).fill(82))],
      frameCount: 200,
      frameOffset: 0,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      highlightRanges: [
        { id: 'hl-1', start: 10, end: 40, color: '#fbbf24' },
        { id: 'hl-2', start: 80, end: 120, color: '#60a5fa' },
      ],
      selectedHighlightId: 'hl-2',
    });

    const seriesList = option.series as {
      markArea?: {
        data: [
          {
            xAxis?: number;
            itemStyle?: { borderType?: string; borderWidth?: number; borderColor?: string; color?: string };
            label?: { fontWeight?: string };
          },
          { xAxis?: number },
        ][];
      };
    }[];
    const pairs = seriesList[0].markArea?.data ?? [];
    expect(pairs).toHaveLength(2);

    // Unselected highlight keeps dashed 1px border and subtle fill
    expect(pairs[0][0].itemStyle?.borderType).toBe('dashed');
    expect(pairs[0][0].itemStyle?.borderWidth).toBe(1);
    expect(pairs[0][0].itemStyle?.color).toContain('0.14');

    // Selected highlight uses solid 2px border and stronger fill opacity
    expect(pairs[1][0].itemStyle?.borderType).toBe('solid');
    expect(pairs[1][0].itemStyle?.borderWidth).toBe(2);
    expect(pairs[1][0].itemStyle?.borderColor).toBe('#60a5fa');
    expect(pairs[1][0].itemStyle?.color).toContain('0.26');
    expect(pairs[1][0].label?.fontWeight).toBe('bold');
  });

  it('displays custom highlight labels alongside the frame range on markArea', () => {
    const option = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('ds-1', 'Encode A', CHART_TOKEN_FALLBACKS.accent, new Array(300).fill(82))],
      frameCount: 300,
      frameOffset: 100,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      highlightRanges: [
        { id: 'hl-named', start: 120, end: 240, label: 'Dark scene', color: '#fbbf24' },
        { id: 'hl-blank', start: 260, end: 260, label: '   ', color: '#60a5fa' },
      ],
    });

    const seriesList = option.series as {
      markArea?: { data: [{ name?: string }, { xAxis?: number }][] };
    }[];
    const pairs = seriesList[0].markArea?.data ?? [];
    expect(pairs).toHaveLength(2);
    expect(pairs[0][0].name).toBe('Dark scene · F120–F240');
    expect(pairs[1][0].name).toBe('F260');
  });

  it('renders focusedFrame as a vertical dashed marker line and glowing target ring scatter point', () => {
    const values = new Array(100).fill(82);
    values[25] = 61.5;

    const option = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('ds-1', 'Encode A', CHART_TOKEN_FALLBACKS.accent, values)],
      frameCount: 100,
      frameOffset: 500,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      focusedFrame: 525,
    });

    const seriesList = option.series as {
      id: string;
      type: string;
      data?: unknown[];
      markLine?: { data: { xAxis: number; name?: string }[] };
    }[];
    expect(seriesList[0].markLine?.data).toContainEqual(expect.objectContaining({ xAxis: 525, name: 'focus 525' }));

    const focusScatter = seriesList.find((entry) => entry.id === '__focused_frame');
    expect(focusScatter?.type).toBe('scatter');
    expect(focusScatter?.data).toEqual([[525, 61.5]]);

    const outOfRange = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('ds-1', 'Encode A', CHART_TOKEN_FALLBACKS.accent, values)],
      frameCount: 100,
      frameOffset: 500,
      visibleStart: 0,
      visibleEnd: 20,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      focusedFrame: 525,
    });
    const outOfRangeSeries = outOfRange.series as { id: string; markLine?: { data: unknown[] } }[];
    expect(outOfRangeSeries[0].markLine).toEqual({ silent: true, symbol: ['none', 'none'], data: [] });
    expect(outOfRangeSeries.find((entry) => entry.id === '__focused_frame')).toBeUndefined();
  });

  it('renders colored dashed vertical markLines for matching phase overlays and caps dense windows cleanly', () => {
    const values = new Array<number>(4000).fill(80);
    const zoomedIn = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('ds-1', 'Encode A', CHART_TOKEN_FALLBACKS.accent, values)],
      frameCount: 4000,
      frameOffset: 100,
      visibleStart: 0,
      visibleEnd: 31,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      phaseOverlays: [
        { datasetId: 'ds-1', period: 8, phase: 3, color: '#38bdf8' },
        { datasetId: 'ds-other', period: 8, phase: 1, color: '#f472b6' },
      ],
    });

    const zoomedSeries = zoomedIn.series as {
      markLine?: { data: { xAxis: number; lineStyle?: { color?: string; type?: string } }[] };
    }[];
    const phaseLines = zoomedSeries[0].markLine?.data ?? [];
    expect(phaseLines.map((line) => line.xAxis)).toEqual([103, 111, 119, 127]);
    expect(phaseLines[0]?.lineStyle?.color).toBe('#38bdf8');
    expect(phaseLines[0]?.lineStyle?.type).toBe('dashed');

    const zoomedOut = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('ds-1', 'Encode A', CHART_TOKEN_FALLBACKS.accent, values)],
      frameCount: 4000,
      frameOffset: 0,
      visibleStart: 0,
      visibleEnd: 3999,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      phaseOverlays: [{ datasetId: 'ds-1', period: 4, phase: 2, color: '#34d399' }],
    });

    const denseSeries = zoomedOut.series as { markLine?: { data: { xAxis: number }[] } }[];
    const denseLines = denseSeries[0].markLine?.data ?? [];
    expect(denseLines.length).toBeGreaterThan(0);
    expect(denseLines.length).toBeLessThanOrEqual(150);
    for (const line of denseLines) {
      expect(line.xAxis % 4).toBe(2);
    }
  });

  it('explicitly emits empty markArea and markLine on primary and placeholder series when overlays are cleared', () => {
    const option = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('ds-1', 'Encode A', CHART_TOKEN_FALLBACKS.accent, [80, 81, 82])],
      frameCount: 3,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      highlightRanges: [],
      phaseOverlays: [],
      sceneShifts: [],
      showShifts: true,
      focusedFrame: null,
    });

    const seriesList = option.series as {
      id: string;
      markArea?: { silent: boolean; data: unknown[] };
      markLine?: { silent: boolean; symbol: string[]; data: unknown[] };
    }[];
    expect(seriesList[0].markArea).toEqual({ silent: true, data: [] });
    expect(seriesList[0].markLine).toEqual({ silent: true, symbol: ['none', 'none'], data: [] });

    const emptyOption = buildTimelineOption({
      metric: 'ssimu2',
      series: [],
      frameCount: 3,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
      highlightRanges: [],
      phaseOverlays: [],
      sceneShifts: [],
      showShifts: true,
      focusedFrame: null,
    });

    const emptySeriesList = emptyOption.series as {
      id: string;
      markArea?: { silent: boolean; data: unknown[] };
      markLine?: { silent: boolean; symbol: string[]; data: unknown[] };
    }[];
    expect(emptySeriesList[0].id).toBe('__empty_anchor');
    expect(emptySeriesList[0].markArea).toEqual({ silent: true, data: [] });
    expect(emptySeriesList[0].markLine).toEqual({ silent: true, symbol: ['none', 'none'], data: [] });
  });
});

describe('buildPhaseOption', () => {
  it('highlights worstPhase in danger and bestPhase in ok and disables tooltip transition lag', () => {
    const option = buildPhaseOption({
      phaseProfile: [-1.2, 0.1, 0.9, 0.2],
      worstPhase: 0,
      bestPhase: 2,
      metric: 'ssimu2',
      tokens: CHART_TOKEN_FALLBACKS,
    });

    expect((option.tooltip as { transitionDuration?: number }).transitionDuration).toBe(0);
    const series = option.series as {
      cursor?: string;
      data: { itemStyle: { color: string; borderColor?: string } }[];
    }[];
    expect(series[0].cursor).toBe('pointer');
    expect(series[0].data[0].itemStyle.color).toBe(CHART_TOKEN_FALLBACKS.danger);
    expect(series[0].data[1].itemStyle.color).toBe(CHART_TOKEN_FALLBACKS.accent);
    expect(series[0].data[2].itemStyle.color).toBe(CHART_TOKEN_FALLBACKS.ok);
    expect((option.yAxis as { inverse: boolean }).inverse).toBe(false);

    const withActive = buildPhaseOption({
      phaseProfile: [-1.2, 0.1, 0.9, 0.2],
      worstPhase: 0,
      bestPhase: 2,
      metric: 'ssimu2',
      tokens: CHART_TOKEN_FALLBACKS,
      activePhases: new Map([[1, '#38bdf8']]),
    });
    const activeSeries = withActive.series as {
      data: { itemStyle: { color: string; borderColor?: string } }[];
    }[];
    expect(activeSeries[0].data[1].itemStyle.color).toBe('#38bdf8');
    expect(activeSeries[0].data[1].itemStyle.borderColor).toBe('#ffffff');
  });
});
