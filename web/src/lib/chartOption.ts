import type { EChartsCoreOption } from './echarts';
import { DATA_FONT, type ChartTokens } from './echarts';
import {
  BUTTERAUGLI_NORM_COLORS,
  formatDelta,
  formatFrameLabel,
  formatValue,
  metricDecimals,
  metricMeta,
} from './metricScale';
import type { ChartSeriesInput, MetricKind, OutlierPoint, SceneShift } from './types';

export const DECIMATE_THRESHOLD = 4000;

export type DecimateFn = (
  values: Float64Array,
  startFrame: number,
  endFrame: number,
  maxPoints: number,
) => Float64Array;

export interface TimelineOptionInput {
  metric: MetricKind;
  series: ChartSeriesInput[];
  frameCount: number;
  invertY: boolean;
  fps: number | null;
  tokens: ChartTokens;
  visibleStart?: number;
  visibleEnd?: number;
  decimate?: DecimateFn;
  outliers?: OutlierPoint[];
  sceneShifts?: SceneShift[];
  showOutliers?: boolean;
  showShifts?: boolean;
  showReferenceBands?: boolean;
  hiddenSeriesIds?: ReadonlySet<string>;
}

export interface PhaseOptionInput {
  phaseProfile: number[];
  worstPhase: number | null;
  bestPhase: number | null;
  metric: MetricKind;
  tokens: ChartTokens;
}

export interface ButteraugliVisibility {
  threeNorm?: boolean;
  qnorm?: boolean;
  infNorm?: boolean;
}

export interface ButteraugliSeriesSource {
  idPrefix: string;
  labelPrefix?: string;
  primary: Float64Array;
  qnorm: Float64Array | null;
  infNorm: Float64Array | null;
  qnormExp: number;
}

interface TooltipParam {
  seriesName?: string;
  seriesType?: string;
  color?: string;
  value?: [number, number | null] | number;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function clampFrameWindow(length: number, startFrame?: number, endFrame?: number): [number, number] {
  const maxIndex = Math.max(length - 1, 0);
  const rawStart = startFrame ?? 0;
  const rawEnd = endFrame ?? maxIndex;
  const clampedStart = Math.max(0, Math.min(maxIndex, Math.floor(rawStart)));
  const clampedEnd = Math.max(clampedStart, Math.min(maxIndex, Math.ceil(rawEnd)));

  return [clampedStart, clampedEnd];
}

export function buildSeriesPoints(
  values: Float64Array,
  startFrame?: number,
  endFrame?: number,
  decimate?: DecimateFn,
  maxPoints: number = DECIMATE_THRESHOLD,
): [number, number | null][] {
  if (values.length === 0) return [];

  const [start, end] = clampFrameWindow(values.length, startFrame, endFrame);
  const visibleCount = end - start + 1;

  if (visibleCount > maxPoints && decimate != null) {
    const interleaved = decimate(values, start, end, maxPoints);
    const pointCount = Math.floor(interleaved.length / 2);
    const points: [number, number | null][] = new Array(pointCount);

    for (let i = 0; i < pointCount; i++) {
      const x = interleaved[i * 2];
      const y = interleaved[i * 2 + 1];
      points[i] = [x, Number.isFinite(y) ? y : null];
    }

    return points;
  }

  const points: [number, number | null][] = new Array(visibleCount);
  for (let i = 0; i < visibleCount; i++) {
    const frame = start + i;
    const val = values[frame];
    points[i] = [frame, Number.isFinite(val) ? val : null];
  }

  return points;
}

export function buildButteraugliNormSeries(
  source: ButteraugliSeriesSource,
  tokens: ChartTokens,
  visibility: ButteraugliVisibility = {},
): ChartSeriesInput[] {
  const showThree = visibility.threeNorm ?? true;
  const showQnorm = visibility.qnorm ?? true;
  const showInf = visibility.infNorm ?? true;
  const prefix = source.labelPrefix ? `${source.labelPrefix} ` : '';
  const result: ChartSeriesInput[] = [];

  if (showThree) {
    result.push({
      id: `${source.idPrefix}-3norm`,
      label: `${prefix}3-norm`,
      color: tokens[BUTTERAUGLI_NORM_COLORS.threeNorm],
      values: source.primary,
    });
  }

  if (showQnorm && source.qnorm != null && source.qnorm.length > 0) {
    result.push({
      id: `${source.idPrefix}-qnorm`,
      label: `${prefix}${source.qnormExp}-norm`,
      color: tokens[BUTTERAUGLI_NORM_COLORS.qnorm],
      values: source.qnorm,
    });
  }

  if (showInf && source.infNorm != null && source.infNorm.length > 0) {
    result.push({
      id: `${source.idPrefix}-inf`,
      label: `${prefix}inf-norm`,
      color: tokens[BUTTERAUGLI_NORM_COLORS.infNorm],
      values: source.infNorm,
    });
  }

  return result;
}

export function formatTimelineTooltip(
  frame: number,
  rows: { label: string; color: string; value: number | null }[],
  metric: MetricKind,
  fps: number | null,
): string {
  const decimals = metricDecimals(metric);
  const header = escapeHtml(formatFrameLabel(Math.round(frame), fps));
  const lines = rows.map((row) => {
    const dot = `<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${escapeHtml(row.color)};margin-right:6px;"></span>`;
    const label = escapeHtml(row.label);
    const score = formatValue(row.value, decimals);
    return `${dot}${label}: ${score}`;
  });

  return [header, ...lines].join('<br/>');
}

function buildReferenceBandMarkArea(metric: MetricKind, tokens: ChartTokens): Record<string, unknown> {
  const bands = metricMeta(metric).referenceBands;
  const alphaByTone = {
    ok: 'rgba(74, 222, 128, 0.06)',
    warn: 'rgba(251, 191, 36, 0.05)',
    danger: 'rgba(248, 113, 113, 0.05)',
  } as const;

  return {
    silent: true,
    emphasis: { disabled: true },
    label: {
      show: true,
      position: 'insideTopRight',
      color: tokens.hint,
      fontFamily: DATA_FONT,
      fontSize: 9,
    },
    data: bands.map((band) => [
      {
        name: band.label,
        yAxis: band.from,
        itemStyle: { color: alphaByTone[band.tone] },
      },
      {
        yAxis: band.to,
      },
    ]),
  };
}

function buildSceneShiftMarkLine(shifts: SceneShift[], tokens: ChartTokens): Record<string, unknown> {
  return {
    silent: true,
    symbol: ['none', 'none'],
    lineStyle: {
      color: tokens.warn,
      type: 'dashed',
      width: 1,
      opacity: 0.8,
    },
    label: {
      show: true,
      position: 'insideEndTop',
      color: tokens.warn,
      fontFamily: DATA_FONT,
      fontSize: 9,
      formatter: (item: { value?: number }) => (item.value != null ? `f${item.value}` : ''),
    },
    data: shifts.map((shift) => ({
      xAxis: shift.frame,
      name: `shift ${shift.frame}`,
    })),
  };
}

export function buildTimelineZoomOption(tokens: ChartTokens): EChartsCoreOption {
  return {
    dataZoom: [
      {
        type: 'inside',
        xAxisIndex: 0,
        filterMode: 'none',
      },
      {
        type: 'slider',
        xAxisIndex: 0,
        filterMode: 'none',
        height: 18,
        bottom: 8,
        left: 56,
        right: 16,
        showDetail: false,
        borderColor: tokens.ruleStrong,
        fillerColor: 'rgba(167, 139, 250, 0.14)',
        handleStyle: {
          color: tokens.accent,
          borderColor: tokens.accent,
        },
        dataBackground: {
          lineStyle: { color: tokens.hint, opacity: 0.4 },
          areaStyle: { color: tokens.hint, opacity: 0.12 },
        },
        selectedDataBackground: {
          lineStyle: { color: tokens.accent, opacity: 0.7 },
          areaStyle: { color: tokens.accent, opacity: 0.2 },
        },
      },
    ],
  };
}

export function buildTimelineOption(input: TimelineOptionInput): EChartsCoreOption {
  const {
    metric,
    series,
    frameCount,
    invertY,
    fps,
    tokens,
    visibleStart,
    visibleEnd,
    decimate,
    outliers = [],
    sceneShifts = [],
    showOutliers = false,
    showShifts = false,
    showReferenceBands = false,
    hiddenSeriesIds,
  } = input;

  const decimals = metricDecimals(metric);
  const axisMax = Math.max(frameCount - 1, 1);
  const axisText = { color: tokens.muted, fontFamily: DATA_FONT, fontSize: 10 };
  const visibleSeries = series.filter((entry) => !hiddenSeriesIds?.has(entry.id));

  const markLine = showShifts && sceneShifts.length > 0 ? buildSceneShiftMarkLine(sceneShifts, tokens) : undefined;
  const markArea = showReferenceBands ? buildReferenceBandMarkArea(metric, tokens) : undefined;

  const builtSeries: Record<string, unknown>[] = [];

  if (visibleSeries.length === 0) {
    builtSeries.push({
      type: 'line',
      id: '__empty_anchor',
      data: [],
      silent: true,
      ...(markLine != null ? { markLine } : {}),
      ...(markArea != null ? { markArea } : {}),
    });
  } else {
    visibleSeries.forEach((entry, index) => {
      const points = buildSeriesPoints(entry.values, visibleStart, visibleEnd, decimate, DECIMATE_THRESHOLD);

      builtSeries.push({
        type: 'line',
        id: entry.id,
        name: entry.label,
        data: points,
        symbol: 'none',
        sampling: undefined,
        connectNulls: false,
        lineStyle: {
          color: entry.color,
          width: 1.25,
          type: entry.dashed ? 'dashed' : 'solid',
        },
        itemStyle: { color: entry.color },
        emphasis: { focus: 'none' },
        ...(index === 0 && markLine != null ? { markLine } : {}),
        ...(index === 0 && markArea != null ? { markArea } : {}),
      });
    });
  }

  if (showOutliers && outliers.length > 0) {
    const badOutliers = outliers.filter((point) => point.kind === 'bad');
    const goodOutliers = outliers.filter((point) => point.kind === 'good');

    if (badOutliers.length > 0) {
      builtSeries.push({
        type: 'scatter',
        id: '__outliers_bad',
        name: 'Bad outliers',
        z: 6,
        symbolSize: 6,
        itemStyle: {
          color: tokens.danger,
          borderColor: tokens.well,
          borderWidth: 1,
        },
        data: badOutliers.map((point) => ({
          value: [point.frame, point.value],
          outlier: point,
        })),
      });
    }

    if (goodOutliers.length > 0) {
      builtSeries.push({
        type: 'scatter',
        id: '__outliers_good',
        name: 'Good spikes',
        z: 5,
        symbolSize: 5,
        itemStyle: {
          color: tokens.ok,
          borderColor: tokens.well,
          borderWidth: 1,
        },
        data: goodOutliers.map((point) => ({
          value: [point.frame, point.value],
          outlier: point,
        })),
      });
    }
  }

  return {
    animation: false,
    grid: {
      left: 56,
      right: 16,
      top: 14,
      bottom: 52,
    },
    axisPointer: {
      lineStyle: {
        color: tokens.ruleStrong,
        width: 1,
      },
    },
    tooltip: {
      trigger: 'axis',
      confine: true,
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.ruleStrong,
      textStyle: {
        color: tokens.fg,
        fontFamily: DATA_FONT,
        fontSize: 11,
      },
      formatter: (rawParams: TooltipParam | TooltipParam[]) => {
        const list = Array.isArray(rawParams) ? rawParams : [rawParams];
        const lineParams = list.filter((item) => item.seriesType === 'line' && Array.isArray(item.value));
        const activeParams = lineParams.length > 0 ? lineParams : list.filter((item) => Array.isArray(item.value));
        if (activeParams.length === 0) return '';

        const firstValue = activeParams[0].value as [number, number | null];
        const frame = firstValue[0];
        const rows = activeParams.map((item) => {
          const tuple = item.value as [number, number | null];
          return {
            label: item.seriesName ?? '',
            color: item.color ?? tokens.accent,
            value: tuple[1],
          };
        });

        return formatTimelineTooltip(frame, rows, metric, fps);
      },
    },
    xAxis: {
      type: 'value',
      min: 0,
      max: axisMax,
      axisLabel: axisText,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      scale: true,
      inverse: invertY,
      axisLabel: {
        ...axisText,
        formatter: (value: number) => value.toFixed(decimals),
      },
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: {
        lineStyle: {
          color: tokens.hint,
          opacity: 0.35,
        },
      },
    },
    series: builtSeries,
  };
}

export function buildPhaseOption(input: PhaseOptionInput): EChartsCoreOption {
  const { phaseProfile, worstPhase, bestPhase, metric, tokens } = input;
  const decimals = metricDecimals(metric);
  const axisText = { color: tokens.muted, fontFamily: DATA_FONT, fontSize: 10 };

  const bars = phaseProfile.map((value, phase) => {
    let color = tokens.accent;
    let opacity = 0.72;

    if (worstPhase != null && phase === worstPhase) {
      color = tokens.danger;
      opacity = 1;
    } else if (bestPhase != null && phase === bestPhase) {
      color = tokens.ok;
      opacity = 1;
    }

    return {
      value: Number.isFinite(value) ? value : 0,
      itemStyle: {
        color,
        opacity,
        borderRadius: [2, 2, 0, 0],
      },
    };
  });

  return {
    animation: false,
    grid: {
      left: 48,
      right: 12,
      top: 10,
      bottom: 24,
    },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      confine: true,
      backgroundColor: tokens.surface,
      borderWidth: 1,
      borderColor: tokens.ruleStrong,
      textStyle: {
        color: tokens.fg,
        fontFamily: DATA_FONT,
        fontSize: 11,
      },
      formatter: (rawParams: { dataIndex?: number; value?: number } | { dataIndex?: number; value?: number }[]) => {
        const item = Array.isArray(rawParams) ? rawParams[0] : rawParams;
        if (item == null || item.dataIndex == null) return '';

        const phase = item.dataIndex;
        const deltaText = formatDelta(item.value ?? null, metric);
        const tag = phase === worstPhase ? ' (worst)' : phase === bestPhase ? ' (best)' : '';
        return `phase ${phase}${tag}<br/>delta: ${deltaText}`;
      },
    },
    xAxis: {
      type: 'category',
      data: phaseProfile.map((_, index) => String(index)),
      axisLabel: axisText,
      axisLine: { show: false },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      inverse: metric === 'butteraugli',
      axisLabel: {
        ...axisText,
        formatter: (value: number) => value.toFixed(decimals),
      },
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: {
        lineStyle: {
          color: tokens.hint,
          opacity: 0.35,
        },
      },
    },
    series: [
      {
        type: 'bar',
        id: 'phase-profile',
        barMaxWidth: 18,
        data: bars,
      },
    ],
  };
}
