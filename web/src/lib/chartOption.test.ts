import { describe, expect, it, vi } from 'vitest';

import {
  buildButteraugliNormSeries,
  buildPhaseOption,
  buildSeriesPoints,
  buildTimelineOption,
  buildTimelineZoomOption,
  DECIMATE_THRESHOLD,
  formatTimelineTooltip,
} from './chartOption';
import { CHART_TOKEN_FALLBACKS } from './echarts';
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

  it('maps Butteraugli 3-norm, Q-norm, and inf-norm to accent, info, and warn with visibility filtering', () => {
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
    expect(allNorms.map((s) => s.color)).toEqual([
      CHART_TOKEN_FALLBACKS.accent,
      CHART_TOKEN_FALLBACKS.info,
      CHART_TOKEN_FALLBACKS.warn,
    ]);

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
      showOutliers: true,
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

  it('keeps dataZoom in a separate option from buildTimelineOption', () => {
    const mainOption = buildTimelineOption({
      metric: 'ssimu2',
      series: [makeSeries('s1', 'encode', CHART_TOKEN_FALLBACKS.accent, [80, 81])],
      frameCount: 2,
      invertY: false,
      fps: null,
      tokens: CHART_TOKEN_FALLBACKS,
    });
    expect(mainOption.dataZoom).toBeUndefined();

    const zoomOption = buildTimelineZoomOption(CHART_TOKEN_FALLBACKS);
    const zooms = zoomOption.dataZoom as { type: string; filterMode: string; showDetail?: boolean }[];
    expect(zooms).toHaveLength(2);
    expect(zooms[0].type).toBe('inside');
    expect(zooms[0].filterMode).toBe('none');
    expect(zooms[1].type).toBe('slider');
    expect(zooms[1].filterMode).toBe('none');
    expect(zooms[1].showDetail).toBe(false);
  });
});

describe('buildPhaseOption', () => {
  it('highlights worstPhase in danger and bestPhase in ok', () => {
    const option = buildPhaseOption({
      phaseProfile: [-1.2, 0.1, 0.9, 0.2],
      worstPhase: 0,
      bestPhase: 2,
      metric: 'ssimu2',
      tokens: CHART_TOKEN_FALLBACKS,
    });

    const series = option.series as { data: { itemStyle: { color: string } }[] }[];
    expect(series[0].data[0].itemStyle.color).toBe(CHART_TOKEN_FALLBACKS.danger);
    expect(series[0].data[1].itemStyle.color).toBe(CHART_TOKEN_FALLBACKS.accent);
    expect(series[0].data[2].itemStyle.color).toBe(CHART_TOKEN_FALLBACKS.ok);
    expect((option.yAxis as { inverse: boolean }).inverse).toBe(false);
  });
});
