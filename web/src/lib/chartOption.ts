import type { EChartsCoreOption } from './echarts';
import { DATA_FONT, getDatasetColorFamily, type ChartTokens, type DatasetColorFamily } from './echarts';
import {
  defaultHighlightColor,
  formatDelta,
  formatFrameLabel,
  formatValue,
  hexToRgba,
  metricDecimals,
  metricMeta,
} from './metricScale';
import type {
  ChartSeriesInput,
  HighlightRange,
  MetricKind,
  OutlierDisplayMode,
  OutlierPoint,
  PhaseOverlay,
  SceneShift,
} from './types';

export const DECIMATE_THRESHOLD = 4000;
export const MAX_PHASE_MARKER_LINES = 150;

export const TIMELINE_GRID = { left: 56, right: 16, top: 14, bottom: 26 } as const;

export type DecimateFn = (
  values: Float64Array,
  startFrame: number,
  endFrame: number,
  maxPoints: number,
) => Float64Array;

export type DecimatePrunedFn = (
  values: Float64Array,
  startFrame: number,
  endFrame: number,
  maxPoints: number,
  skipFrames: Uint32Array,
) => Float64Array;

export interface TimelineOptionInput {
  metric: MetricKind;
  series: ChartSeriesInput[];
  frameCount: number;
  invertY: boolean;
  fps: number | null;
  tokens: ChartTokens;
  frameOffset?: number;
  visibleStart?: number;
  visibleEnd?: number;
  decimate?: DecimateFn;
  decimatePruned?: DecimatePrunedFn;
  outliers?: OutlierPoint[];
  sceneShifts?: SceneShift[];
  outlierMode?: OutlierDisplayMode;
  showShifts?: boolean;
  showReferenceBands?: boolean;
  hiddenSeriesIds?: ReadonlySet<string>;
  highlightRange?: HighlightRange | null;
  highlightRanges?: readonly HighlightRange[];
  selectedHighlightId?: string | null;
  activeDatasetIds?: readonly string[];
  focusedFrame?: number | null;
  phaseOverlays?: readonly PhaseOverlay[];
}

export interface PhaseOptionInput {
  phaseProfile: number[];
  worstPhase: number | null;
  bestPhase: number | null;
  metric: MetricKind;
  tokens: ChartTokens;
  activePhases?: ReadonlyMap<number, string> | Readonly<Record<number, string>>;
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
  prunedLocalFrames?: ReadonlySet<number>;
}

export interface DatasetSeriesInput {
  id: string;
  name: string;
  metric: MetricKind;
  primary: Float64Array;
  qnorm: Float64Array | null;
  infNorm: Float64Array | null;
  qnormExp: number;
  prunedLocalFrames?: ReadonlySet<number>;
}

interface TooltipParam {
  seriesName?: string;
  seriesType?: string;
  color?: string;
  axisValue?: number | string;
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

function buildSortedSkipArray(prunedLocalFrames: ReadonlySet<number>, start: number, end: number): Uint32Array {
  const indices: number[] = [];
  for (const frame of prunedLocalFrames) {
    if (frame >= start && frame <= end) {
      indices.push(frame);
    }
  }

  indices.sort((left, right) => left - right);
  return Uint32Array.from(indices);
}

function decimatePrunedFallback(
  values: Float64Array,
  start: number,
  end: number,
  maxPoints: number,
  frameOffset: number,
  prunedLocalFrames: ReadonlySet<number>,
): [number, number | null][] {
  const pointLimit = Math.max(maxPoints, 4);
  const visibleCount = end - start + 1;
  const bucketCount = Math.floor(pointLimit / 2);
  const points: [number, number | null][] = [];
  let lastWasNan = false;

  for (let bucket = 0; bucket < bucketCount; bucket++) {
    const bucketStart = start + Math.floor((bucket * visibleCount) / bucketCount);
    const bucketEnd = start + Math.floor(((bucket + 1) * visibleCount) / bucketCount);

    if (bucketStart >= bucketEnd) {
      continue;
    }

    let minFrame = 0;
    let minVal = Number.POSITIVE_INFINITY;
    let maxFrame = 0;
    let maxVal = Number.NEGATIVE_INFINITY;
    let hasFinite = false;
    let firstNan: number | null = null;
    let lastNan: number | null = null;

    for (let frame = bucketStart; frame < bucketEnd; frame++) {
      if (prunedLocalFrames.has(frame)) {
        continue;
      }

      const value = values[frame];
      if (!Number.isFinite(value)) {
        if (firstNan === null) {
          firstNan = frame;
        }
        lastNan = frame;
        continue;
      }

      if (!hasFinite) {
        minFrame = frame;
        minVal = value;
        maxFrame = frame;
        maxVal = value;
        hasFinite = true;
      } else {
        if (value < minVal) {
          minFrame = frame;
          minVal = value;
        }
        if (value > maxVal) {
          maxFrame = frame;
          maxVal = value;
        }
      }
    }

    if (!hasFinite) {
      if (firstNan !== null && !lastWasNan) {
        const midFrame = bucketStart + Math.floor((bucketEnd - bucketStart) / 2);
        points.push([midFrame + frameOffset, null]);
        lastWasNan = true;
      }
      continue;
    }

    const firstFrame = minFrame <= maxFrame ? minFrame : maxFrame;
    const firstVal = minFrame <= maxFrame ? minVal : maxVal;
    const secondFrame = minFrame <= maxFrame ? maxFrame : minFrame;
    const secondVal = minFrame <= maxFrame ? maxVal : minVal;

    if (firstNan !== null && firstNan < firstFrame && !lastWasNan) {
      points.push([firstNan + frameOffset, null]);
    }

    points.push([firstFrame + frameOffset, firstVal]);
    lastWasNan = false;

    if (firstFrame !== secondFrame) {
      for (let frame = firstFrame + 1; frame < secondFrame; frame++) {
        if (prunedLocalFrames.has(frame)) {
          continue;
        }
        if (!Number.isFinite(values[frame])) {
          points.push([frame + frameOffset, null]);
          break;
        }
      }

      points.push([secondFrame + frameOffset, secondVal]);
    }

    if (lastNan !== null && lastNan > secondFrame) {
      points.push([lastNan + frameOffset, null]);
      lastWasNan = true;
    }
  }

  return points;
}

export function buildSeriesPoints(
  values: Float64Array,
  startFrame?: number,
  endFrame?: number,
  decimate?: DecimateFn,
  maxPoints: number = DECIMATE_THRESHOLD,
  frameOffset: number = 0,
  prunedLocalFrames?: ReadonlySet<number>,
  decimatePruned?: DecimatePrunedFn,
): [number, number | null][] {
  if (values.length === 0) return [];

  const [start, end] = clampFrameWindow(values.length, startFrame, endFrame);
  const visibleCount = end - start + 1;
  const hasPruned = prunedLocalFrames != null && prunedLocalFrames.size > 0;

  if (visibleCount > maxPoints) {
    if (hasPruned) {
      if (decimatePruned != null) {
        const skipFrames = buildSortedSkipArray(prunedLocalFrames, start, end);
        const interleaved = decimatePruned(values, start, end, maxPoints, skipFrames);
        const pointCount = Math.floor(interleaved.length / 2);
        const points: [number, number | null][] = new Array(pointCount);

        for (let i = 0; i < pointCount; i++) {
          const localX = interleaved[i * 2];
          const y = interleaved[i * 2 + 1];
          points[i] = [localX + frameOffset, Number.isFinite(y) ? y : null];
        }

        return points;
      }

      return decimatePrunedFallback(values, start, end, maxPoints, frameOffset, prunedLocalFrames);
    }

    if (decimate != null) {
      const interleaved = decimate(values, start, end, maxPoints);
      const pointCount = Math.floor(interleaved.length / 2);
      const points: [number, number | null][] = new Array(pointCount);

      for (let i = 0; i < pointCount; i++) {
        const localX = interleaved[i * 2];
        const y = interleaved[i * 2 + 1];
        points[i] = [localX + frameOffset, Number.isFinite(y) ? y : null];
      }

      return points;
    }
  }

  const points: [number, number | null][] = [];
  for (let i = 0; i < visibleCount; i++) {
    const localFrame = start + i;
    if (hasPruned && prunedLocalFrames.has(localFrame)) {
      continue;
    }

    const val = values[localFrame];
    points.push([localFrame + frameOffset, Number.isFinite(val) ? val : null]);
  }

  return points;
}

export function buildButteraugliNormSeries(
  source: ButteraugliSeriesSource,
  _tokens: ChartTokens,
  visibility: ButteraugliVisibility = {},
  family: DatasetColorFamily = getDatasetColorFamily(0),
): ChartSeriesInput[] {
  const showThree = visibility.threeNorm ?? true;
  const showQnorm = visibility.qnorm ?? true;
  const showInf = visibility.infNorm ?? true;
  const prefix = source.labelPrefix ? `${source.labelPrefix} ` : '';
  const prunedProp = source.prunedLocalFrames != null ? { prunedLocalFrames: source.prunedLocalFrames } : {};
  const result: ChartSeriesInput[] = [];

  if (showThree) {
    result.push({
      id: `${source.idPrefix}-3norm`,
      label: `${prefix}3-norm`,
      color: family.primary,
      values: source.primary,
      ...prunedProp,
    });
  }

  if (showQnorm && source.qnorm != null && source.qnorm.length > 0) {
    result.push({
      id: `${source.idPrefix}-qnorm`,
      label: `${prefix}${source.qnormExp}-norm`,
      color: family.secondary,
      values: source.qnorm,
      ...prunedProp,
    });
  }

  if (showInf && source.infNorm != null && source.infNorm.length > 0) {
    result.push({
      id: `${source.idPrefix}-inf`,
      label: `${prefix}inf-norm`,
      color: family.tertiary,
      values: source.infNorm,
      ...prunedProp,
    });
  }

  return result;
}

export function buildDatasetChartSeries(
  datasets: readonly DatasetSeriesInput[],
  visibility: ButteraugliVisibility = {},
): ChartSeriesInput[] {
  const showThree = visibility.threeNorm ?? true;
  const showQnorm = visibility.qnorm ?? false;
  const showInf = visibility.infNorm ?? false;
  const items: ChartSeriesInput[] = [];

  for (let index = 0; index < datasets.length; index += 1) {
    const dataset = datasets[index];
    const family = getDatasetColorFamily(index);
    const prunedProp = dataset.prunedLocalFrames != null ? { prunedLocalFrames: dataset.prunedLocalFrames } : {};

    if (dataset.metric === 'butteraugli') {
      if (showThree) {
        items.push({
          id: `${dataset.id}-3norm`,
          label: `${dataset.name} (3-norm)`,
          color: family.primary,
          values: dataset.primary,
          ...prunedProp,
        });
      }

      if (showQnorm && dataset.qnorm !== null && dataset.qnorm.length > 0) {
        const qLabel = dataset.qnormExp > 0 ? `Q${dataset.qnormExp}-norm` : 'Q-norm';
        items.push({
          id: `${dataset.id}-qnorm`,
          label: `${dataset.name} (${qLabel})`,
          color: family.secondary,
          values: dataset.qnorm,
          ...prunedProp,
        });
      }

      if (showInf && dataset.infNorm !== null && dataset.infNorm.length > 0) {
        items.push({
          id: `${dataset.id}-inf`,
          label: `${dataset.name} (inf)`,
          color: family.tertiary,
          values: dataset.infNorm,
          ...prunedProp,
        });
      }
    } else {
      items.push({
        id: dataset.id,
        label: dataset.name,
        color: family.primary,
        values: dataset.primary,
        ...prunedProp,
      });
    }
  }

  return items;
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

function buildReferenceBandMarkAreaPairs(metric: MetricKind): Record<string, unknown>[][] {
  const bands = metricMeta(metric).referenceBands;
  const alphaByTone = {
    ok: 'rgba(74, 222, 128, 0.06)',
    warn: 'rgba(251, 191, 36, 0.05)',
    danger: 'rgba(248, 113, 113, 0.05)',
  } as const;

  return bands.map((band) => [
    {
      name: band.label,
      yAxis: band.from,
      itemStyle: { color: alphaByTone[band.tone] },
    },
    {
      yAxis: band.to,
    },
  ]);
}

function extractDatasetIdsFromSeries(series: readonly ChartSeriesInput[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of series) {
    ids.add(entry.id);
    const stripped = entry.id.replace(/-(?:3norm|qnorm|inf|baseline)$/, '');
    ids.add(stripped);
  }
  return ids;
}

function highlightAppliesToChart(range: HighlightRange, chartDatasetIds: ReadonlySet<string>): boolean {
  if (range.datasetIds == null || range.datasetIds.length === 0) {
    return true;
  }

  return range.datasetIds.some((id) => chartDatasetIds.has(id));
}

export function resolveHighlightId(range: HighlightRange, index: number): string {
  const trimmed = range.id?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : `hl-index-${index}`;
}

export function isHighlightVisibleOnChart(
  range: HighlightRange,
  series: readonly ChartSeriesInput[],
  activeDatasetIds?: readonly string[],
): boolean {
  const chartDatasetIds = activeDatasetIds != null ? new Set(activeDatasetIds) : extractDatasetIdsFromSeries(series);
  return highlightAppliesToChart(range, chartDatasetIds);
}

function buildHighlightMarkAreaPair(
  highlightRange: HighlightRange,
  colorIndex: number,
  frameOffset: number,
  frameCount: number,
  axisMin: number,
  axisMax: number,
  isSelected: boolean,
): Record<string, unknown>[] | null {
  if (frameCount <= 0) return null;
  if (!Number.isFinite(highlightRange.start) || !Number.isFinite(highlightRange.end)) return null;

  const rawStart = Math.round(Math.min(highlightRange.start, highlightRange.end));
  const rawEnd = Math.round(Math.max(highlightRange.start, highlightRange.end));
  const domainMin = frameOffset;
  const domainMax = frameOffset + Math.max(frameCount - 1, 0);

  if (rawEnd < domainMin || rawStart > domainMax) {
    return null;
  }

  const clampedDomainStart = Math.max(domainMin, rawStart);
  const clampedDomainEnd = Math.min(domainMax, rawEnd);

  if (clampedDomainEnd < axisMin || clampedDomainStart > axisMax) {
    return null;
  }

  const visibleHighlightStart = Math.max(axisMin, clampedDomainStart);
  const visibleHighlightEnd = Math.min(axisMax, clampedDomainEnd);
  const rangeText =
    clampedDomainStart === clampedDomainEnd ? `F${clampedDomainStart}` : `F${clampedDomainStart}–F${clampedDomainEnd}`;
  const customLabel = highlightRange.label?.trim();
  const labelText = customLabel && customLabel.length > 0 ? `${customLabel} · ${rangeText}` : rangeText;
  const strokeColor = highlightRange.color?.trim() || defaultHighlightColor(colorIndex);
  const fillColor = hexToRgba(strokeColor, isSelected ? 0.26 : 0.14);

  return [
    {
      name: labelText,
      xAxis: visibleHighlightStart,
      itemStyle: {
        color: fillColor,
        borderColor: strokeColor,
        borderWidth: isSelected ? 2 : 1,
        borderType: isSelected ? 'solid' : 'dashed',
      },
      label: {
        show: true,
        position: 'insideTop',
        color: strokeColor,
        fontFamily: DATA_FONT,
        fontSize: 9,
        ...(isSelected ? { fontWeight: 'bold' } : {}),
        distance: 4,
      },
    },
    {
      xAxis: visibleHighlightEnd,
    },
  ];
}

function buildTimelineMarkArea(
  metric: MetricKind,
  showReferenceBands: boolean,
  highlightRanges: readonly HighlightRange[],
  selectedHighlightId: string | null,
  chartDatasetIds: ReadonlySet<string>,
  frameOffset: number,
  frameCount: number,
  axisMin: number,
  axisMax: number,
  tokens: ChartTokens,
): Record<string, unknown> | undefined {
  const data: Record<string, unknown>[][] = [];

  if (showReferenceBands) {
    data.push(...buildReferenceBandMarkAreaPairs(metric));
  }

  for (let index = 0; index < highlightRanges.length; index++) {
    const range = highlightRanges[index];
    if (!highlightAppliesToChart(range, chartDatasetIds)) {
      continue;
    }

    const rangeId = resolveHighlightId(range, index);
    const isSelected = selectedHighlightId !== null && selectedHighlightId === rangeId;
    const highlightPair = buildHighlightMarkAreaPair(
      range,
      index,
      frameOffset,
      frameCount,
      axisMin,
      axisMax,
      isSelected,
    );
    if (highlightPair != null) {
      data.push(highlightPair);
    }
  }

  if (data.length === 0) {
    return undefined;
  }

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
    data,
  };
}

function buildPhaseMarkLineEntries(
  phaseOverlays: readonly PhaseOverlay[],
  chartDatasetIds: ReadonlySet<string>,
  frameOffset: number,
  clampedStart: number,
  clampedEnd: number,
): Record<string, unknown>[] {
  const matching = phaseOverlays.filter(
    (overlay) =>
      chartDatasetIds.has(overlay.datasetId) &&
      Number.isFinite(overlay.period) &&
      overlay.period > 0 &&
      Number.isFinite(overlay.phase) &&
      overlay.phase >= 0 &&
      overlay.phase < overlay.period,
  );
  if (matching.length === 0 || clampedEnd < clampedStart) {
    return [];
  }

  const perOverlayCap = Math.max(1, Math.floor(MAX_PHASE_MARKER_LINES / matching.length));
  const entries: Record<string, unknown>[] = [];

  for (const overlay of matching) {
    const period = Math.trunc(overlay.period);
    const phase = Math.trunc(overlay.phase);
    const remainder = clampedStart % period;
    const delta = (phase - remainder + period) % period;
    const firstLocal = clampedStart + delta;
    if (firstLocal > clampedEnd) {
      continue;
    }

    const totalMatches = Math.floor((clampedEnd - firstLocal) / period) + 1;
    const strideMultiplier = totalMatches > perOverlayCap ? Math.ceil(totalMatches / perOverlayCap) : 1;
    const step = period * strideMultiplier;

    for (let localFrame = firstLocal; localFrame <= clampedEnd; localFrame += step) {
      entries.push({
        xAxis: frameOffset + localFrame,
        name: `phase ${phase}/${period}`,
        lineStyle: {
          color: overlay.color,
          type: 'dashed',
          width: 1.25,
          opacity: 0.78,
        },
        label: { show: false },
      });
    }
  }

  return entries;
}

function buildTimelineMarkLine(
  shifts: SceneShift[],
  focusedFrame: number | null,
  phaseOverlays: readonly PhaseOverlay[],
  chartDatasetIds: ReadonlySet<string>,
  frameOffset: number,
  clampedStart: number,
  clampedEnd: number,
  tokens: ChartTokens,
): Record<string, unknown> | undefined {
  const data: Record<string, unknown>[] = shifts.map((shift) => ({
    xAxis: shift.frame,
    name: `shift ${shift.frame}`,
  }));

  if (phaseOverlays.length > 0) {
    data.push(...buildPhaseMarkLineEntries(phaseOverlays, chartDatasetIds, frameOffset, clampedStart, clampedEnd));
  }

  if (focusedFrame !== null) {
    data.push({
      xAxis: focusedFrame,
      name: `focus ${focusedFrame}`,
      lineStyle: {
        color: '#ffffff',
        type: 'dashed',
        width: 1.5,
        opacity: 0.9,
      },
      label: {
        show: true,
        position: 'insideStartTop',
        color: '#ffffff',
        backgroundColor: hexToRgba(tokens.accent, 0.9),
        borderRadius: 3,
        padding: [2, 5],
        fontFamily: DATA_FONT,
        fontSize: 10,
        fontWeight: 'bold',
        formatter: () => `F${focusedFrame}`,
      },
    });
  }

  if (data.length === 0) {
    return undefined;
  }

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
    data,
  };
}

function resolveFocusedFrameValues(visibleSeries: readonly ChartSeriesInput[], localFrame: number): number[] {
  if (localFrame < 0) {
    return [];
  }

  const primarySeries = visibleSeries.filter((entry) => !entry.dashed);
  const candidates = primarySeries.length > 0 ? primarySeries : visibleSeries;
  const values: number[] = [];

  for (const entry of candidates) {
    if (localFrame < entry.values.length) {
      const sample = entry.values[localFrame];
      if (Number.isFinite(sample)) {
        values.push(sample);
      }
    }
  }

  return values;
}

export function buildTimelineOption(input: TimelineOptionInput): EChartsCoreOption {
  const {
    metric,
    series,
    frameCount,
    invertY,
    fps,
    tokens,
    frameOffset = 0,
    visibleStart,
    visibleEnd,
    decimate,
    decimatePruned,
    outliers = [],
    sceneShifts = [],
    outlierMode = 'raw',
    showShifts = false,
    showReferenceBands = false,
    hiddenSeriesIds,
    highlightRange,
    highlightRanges,
    selectedHighlightId = null,
    activeDatasetIds,
    focusedFrame = null,
    phaseOverlays = [],
  } = input;

  const decimals = metricDecimals(metric);
  const [clampedStart, clampedEnd] = clampFrameWindow(frameCount, visibleStart, visibleEnd);
  const axisMin = frameOffset + clampedStart;
  const axisMax = Math.max(frameOffset + clampedEnd, axisMin + 1);
  const axisText = { color: tokens.muted, fontFamily: DATA_FONT, fontSize: 10 };
  const dashedPointerLine = { color: tokens.muted, width: 1, type: 'dashed' as const };
  const visibleSeries = series.filter((entry) => !hiddenSeriesIds?.has(entry.id));

  const effectiveHighlights: readonly HighlightRange[] =
    highlightRanges != null && highlightRanges.length > 0
      ? highlightRanges
      : highlightRange != null
        ? [highlightRange]
        : [];
  const chartDatasetIds = activeDatasetIds != null ? new Set(activeDatasetIds) : extractDatasetIdsFromSeries(series);

  const visibleShifts = showShifts
    ? sceneShifts.filter((shift) => shift.frame >= axisMin && shift.frame <= axisMax)
    : [];
  const roundedFocus = focusedFrame != null && Number.isFinite(focusedFrame) ? Math.round(focusedFrame) : null;
  const visibleFocusedFrame =
    roundedFocus !== null && roundedFocus >= axisMin && roundedFocus <= axisMax ? roundedFocus : null;
  const markLine = buildTimelineMarkLine(
    visibleShifts,
    visibleFocusedFrame,
    phaseOverlays,
    chartDatasetIds,
    frameOffset,
    clampedStart,
    clampedEnd,
    tokens,
  );
  const markArea = buildTimelineMarkArea(
    metric,
    showReferenceBands,
    effectiveHighlights,
    selectedHighlightId,
    chartDatasetIds,
    frameOffset,
    frameCount,
    axisMin,
    axisMax,
    tokens,
  );

  const builtSeries: Record<string, unknown>[] = [];

  if (visibleSeries.length === 0) {
    builtSeries.push({
      type: 'line',
      id: '__empty_anchor',
      data: [],
      silent: true,
      markLine: markLine ?? { silent: true, symbol: ['none', 'none'], data: [] },
      markArea: markArea ?? { silent: true, data: [] },
    });
  } else {
    visibleSeries.forEach((entry, index) => {
      const prunedFrames = outlierMode === 'prune' ? entry.prunedLocalFrames : undefined;
      const points = buildSeriesPoints(
        entry.values,
        visibleStart,
        visibleEnd,
        decimate,
        DECIMATE_THRESHOLD,
        frameOffset,
        prunedFrames,
        decimatePruned,
      );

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
        ...(index === 0 ? { markLine: markLine ?? { silent: true, symbol: ['none', 'none'], data: [] } } : {}),
        ...(index === 0 ? { markArea: markArea ?? { silent: true, data: [] } } : {}),
      });
    });
  }

  if (outlierMode === 'markers' && outliers.length > 0) {
    const visibleOutliers = outliers.filter((point) => point.frame >= axisMin && point.frame <= axisMax);
    const badOutliers = visibleOutliers.filter((point) => point.kind === 'bad');
    const goodOutliers = visibleOutliers.filter((point) => point.kind === 'good');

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

  if (visibleFocusedFrame !== null) {
    const focusValues = resolveFocusedFrameValues(visibleSeries, visibleFocusedFrame - frameOffset);
    if (focusValues.length > 0) {
      builtSeries.push({
        type: 'scatter',
        id: '__focused_frame',
        name: 'Focused frame',
        z: 10,
        silent: true,
        symbol: 'circle',
        symbolSize: 14,
        itemStyle: {
          color: hexToRgba(tokens.accent, 0.35),
          borderColor: '#ffffff',
          borderWidth: 2.5,
          shadowBlur: 14,
          shadowColor: tokens.accent,
        },
        data: focusValues.map((value) => [visibleFocusedFrame, value]),
      });
    }
  }

  return {
    animation: false,
    grid: { ...TIMELINE_GRID },
    axisPointer: {
      type: 'line',
      lineStyle: dashedPointerLine,
    },
    tooltip: {
      trigger: 'axis',
      transitionDuration: 0,
      axisPointer: {
        type: 'line',
        lineStyle: dashedPointerLine,
      },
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

        let rawFrame: number | null = null;
        if (activeParams.length > 0) {
          const firstValue = activeParams[0].value as [number, number | null];
          if (Number.isFinite(firstValue[0])) {
            rawFrame = firstValue[0];
          }
        } else {
          for (const item of list) {
            const candidate = typeof item.axisValue === 'number' ? item.axisValue : Number(item.axisValue);
            if (Number.isFinite(candidate)) {
              rawFrame = candidate;
              break;
            }
          }
        }

        if (rawFrame === null) return '';

        const frame = Math.round(rawFrame);
        const localFrame = frame - frameOffset;

        if (visibleSeries.length > 0) {
          const rows = visibleSeries.map((entry) => {
            const sample = localFrame >= 0 && localFrame < entry.values.length ? entry.values[localFrame] : Number.NaN;
            return {
              label: entry.label,
              color: entry.color,
              value: Number.isFinite(sample) ? sample : null,
            };
          });

          return formatTimelineTooltip(frame, rows, metric, fps);
        }

        if (activeParams.length === 0) return '';

        const fallbackRows = activeParams.map((item) => {
          const tuple = item.value as [number, number | null];
          return {
            label: item.seriesName ?? '',
            color: item.color ?? tokens.accent,
            value: tuple[1],
          };
        });

        return formatTimelineTooltip(frame, fallbackRows, metric, fps);
      },
    },
    xAxis: {
      type: 'value',
      min: axisMin,
      max: axisMax,
      minInterval: 1,
      axisLabel: axisText,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { show: false },
      axisPointer: {
        show: true,
        type: 'line',
        label: { show: false },
        lineStyle: dashedPointerLine,
      },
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

function resolveActivePhaseColor(activePhases: PhaseOptionInput['activePhases'], phase: number): string | null {
  if (activePhases == null) {
    return null;
  }

  if (activePhases instanceof Map) {
    return activePhases.get(phase) ?? null;
  }

  const record = activePhases as Readonly<Record<number, string>>;
  const value = record[phase];
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export function buildPhaseOption(input: PhaseOptionInput): EChartsCoreOption {
  const { phaseProfile, worstPhase, bestPhase, metric, tokens, activePhases } = input;
  const decimals = metricDecimals(metric);
  const axisText = { color: tokens.muted, fontFamily: DATA_FONT, fontSize: 10 };

  const bars = phaseProfile.map((value, phase) => {
    const activeColor = resolveActivePhaseColor(activePhases, phase);
    let color = tokens.accent;
    let opacity = 0.72;

    if (activeColor !== null) {
      color = activeColor;
      opacity = 1;
    } else if (worstPhase != null && phase === worstPhase) {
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
        ...(activeColor !== null ? { borderColor: '#ffffff', borderWidth: 1.5 } : {}),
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
      transitionDuration: 0,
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
        cursor: 'pointer',
        data: bars,
      },
    ],
  };
}
