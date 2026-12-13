<script lang="ts">
  import { untrack } from 'svelte';

  import {
    buildTimelineOption,
    buildTimelineZoomOption,
    DECIMATE_THRESHOLD,
    type DecimateFn,
    type DecimatePrunedFn,
  } from '../chartOption';
  import { echarts, GLOBAL_CHART_SYNC_GROUP, readChartTokens, registerChartTheme, type EChartsType } from '../echarts';
  import type { ChartSeriesInput, MetricKind, OutlierDisplayMode, OutlierPoint, SceneShift } from '../types';

  interface Props {
    metric: MetricKind;
    series: ChartSeriesInput[];
    frameCount: number;
    frameOffset?: number;
    windowStart?: number;
    windowEnd?: number;
    invertY: boolean;
    fps: number | null;
    outliers?: OutlierPoint[];
    sceneShifts?: SceneShift[];
    outlierMode?: OutlierDisplayMode;
    showOutliers?: boolean;
    showShifts?: boolean;
    showReferenceBands?: boolean;
    heightPx?: number;
    syncGroup?: string | null;
    decimate?: DecimateFn;
    decimatePruned?: DecimatePrunedFn;
    onOutlierClick?: (frame: number) => void;
    onWindowChange?: (startLocal: number, endLocal: number) => void;
  }

  let {
    metric,
    series,
    frameCount,
    frameOffset = 0,
    windowStart,
    windowEnd,
    invertY,
    fps,
    outliers = [],
    sceneShifts = [],
    outlierMode,
    showOutliers = false,
    showShifts = false,
    showReferenceBands = false,
    heightPx = 280,
    syncGroup = null,
    decimate,
    decimatePruned,
    onOutlierClick,
    onWindowChange,
  }: Props = $props();

  let container: HTMLDivElement | undefined = $state();
  let chart: EChartsType | undefined = $state();
  let visibleStart = $state<number | undefined>(undefined);
  let visibleEnd = $state<number | undefined>(undefined);

  const isGlobalWindowMode = $derived(windowStart !== undefined && windowEnd !== undefined);

  function extractZoomRange(instance: EChartsType, totalFrames: number): [number, number] {
    const maxFrame = Math.max(totalFrames - 1, 1);
    const currentOption = instance.getOption() as {
      dataZoom?: { start?: number; end?: number; startValue?: number; endValue?: number }[];
    };
    const zoom = currentOption.dataZoom?.[0];
    if (zoom == null) return [0, maxFrame];

    if (typeof zoom.startValue === 'number' && typeof zoom.endValue === 'number') {
      const start = Math.max(0, Math.min(maxFrame, Math.floor(zoom.startValue)));
      const end = Math.max(start, Math.min(maxFrame, Math.ceil(zoom.endValue)));
      return [start, end];
    }

    const startPct = typeof zoom.start === 'number' ? zoom.start : 0;
    const endPct = typeof zoom.end === 'number' ? zoom.end : 100;
    const start = Math.max(0, Math.floor((startPct / 100) * maxFrame));
    const end = Math.max(start, Math.min(maxFrame, Math.ceil((endPct / 100) * maxFrame)));
    return [start, end];
  }

  export function zoomToRange(startFrame: number, endFrame: number): void {
    const maxLocalFrame = Math.max(frameCount - 1, 0);

    if (isGlobalWindowMode && onWindowChange != null) {
      const clampedStart = Math.max(0, Math.min(maxLocalFrame, Math.floor(startFrame - frameOffset)));
      const clampedEnd = Math.max(clampedStart, Math.min(maxLocalFrame, Math.ceil(endFrame - frameOffset)));
      onWindowChange(clampedStart, clampedEnd);
      return;
    }

    if (chart == null) return;

    const maxFrame = Math.max(frameCount - 1, 1);
    const clampedStart = Math.max(0, Math.min(maxFrame, Math.floor(startFrame)));
    const clampedEnd = Math.max(clampedStart, Math.min(maxFrame, Math.ceil(endFrame)));

    chart.dispatchAction({
      type: 'dataZoom',
      dataZoomIndex: 0,
      startValue: clampedStart,
      endValue: clampedEnd,
    });

    if (frameCount > DECIMATE_THRESHOLD) {
      visibleStart = clampedStart;
      visibleEnd = clampedEnd;
    }
  }

  export function resetZoom(): void {
    if (isGlobalWindowMode && onWindowChange != null) {
      onWindowChange(0, Math.max(frameCount - 1, 0));
      return;
    }

    if (chart == null) return;

    chart.dispatchAction({
      type: 'dataZoom',
      dataZoomIndex: 0,
      start: 0,
      end: 100,
    });

    visibleStart = undefined;
    visibleEnd = undefined;
  }

  export function getChartInstance(): EChartsType | undefined {
    return chart;
  }

  $effect(() => {
    const el = container;
    if (el == null) return;

    const theme = registerChartTheme();
    const tokens = readChartTokens();
    const instance = echarts.init(el, theme, { renderer: 'canvas' });
    const initGlobalWindowMode = untrack(() => windowStart !== undefined && windowEnd !== undefined);
    if (!initGlobalWindowMode) {
      instance.setOption(buildTimelineZoomOption(tokens));
    }
    chart = instance;

    let rafId: number | null = null;
    const handleDataZoom = () => {
      if (isGlobalWindowMode || frameCount <= DECIMATE_THRESHOLD) return;
      if (rafId != null) cancelAnimationFrame(rafId);

      rafId = requestAnimationFrame(() => {
        rafId = null;
        const [start, end] = extractZoomRange(instance, frameCount);
        visibleStart = start;
        visibleEnd = end;
      });
    };

    const handleWheel = (event: WheelEvent) => {
      if (!isGlobalWindowMode || onWindowChange == null || frameCount <= 1) return;
      if (event.deltaY === 0) return;

      event.preventDefault();

      const maxLocalFrame = Math.max(frameCount - 1, 0);
      const curStart = Math.max(0, Math.min(maxLocalFrame, Math.floor(windowStart ?? 0)));
      const curEnd = Math.max(curStart, Math.min(maxLocalFrame, Math.ceil(windowEnd ?? maxLocalFrame)));
      const curSpan = Math.max(curEnd - curStart, 1);

      const offsetX = event.clientX - el.getBoundingClientRect().left;
      const converted = instance.convertFromPixel({ xAxisIndex: 0 }, offsetX);
      const displayAnchor =
        typeof converted === 'number' && Number.isFinite(converted) ? converted : frameOffset + (curStart + curEnd) / 2;
      const localAnchor = Math.max(curStart, Math.min(curEnd, displayAnchor - frameOffset));
      const anchorRatio = (localAnchor - curStart) / curSpan;

      const factor = event.deltaY < 0 ? 0.8 : 1.25;
      const nextSpan = Math.max(1, Math.min(maxLocalFrame, Math.round(curSpan * factor)));
      let nextStart = Math.round(localAnchor - anchorRatio * nextSpan);
      let nextEnd = nextStart + nextSpan;

      if (nextStart < 0) {
        nextStart = 0;
        nextEnd = Math.min(maxLocalFrame, nextSpan);
      } else if (nextEnd > maxLocalFrame) {
        nextEnd = maxLocalFrame;
        nextStart = Math.max(0, maxLocalFrame - nextSpan);
      }

      if (nextStart !== curStart || nextEnd !== curEnd) {
        onWindowChange(nextStart, nextEnd);
      }
    };

    const handleClick = (params: {
      seriesType?: string;
      data?: { outlier?: OutlierPoint };
      value?: [number, number];
    }) => {
      if (params.seriesType !== 'scatter' || onOutlierClick == null) return;

      const frame = params.data?.outlier?.frame ?? (Array.isArray(params.value) ? params.value[0] : undefined);
      if (typeof frame === 'number' && Number.isFinite(frame)) {
        onOutlierClick(Math.round(frame));
      }
    };

    instance.on('datazoom', handleDataZoom);
    instance.on('click', handleClick as (params: unknown) => void);
    el.addEventListener('wheel', handleWheel, { passive: false });

    const observer = new ResizeObserver(() => {
      instance.resize();
    });
    observer.observe(el);

    return () => {
      if (rafId != null) cancelAnimationFrame(rafId);
      el.removeEventListener('wheel', handleWheel);
      observer.disconnect();
      instance.off('datazoom', handleDataZoom);
      instance.off('click', handleClick as (params: unknown) => void);
      instance.dispose();
      chart = undefined;
    };
  });

  $effect(() => {
    if (chart == null) return;

    const effectiveGroup = isGlobalWindowMode ? (syncGroup ?? GLOBAL_CHART_SYNC_GROUP) : syncGroup;
    if (effectiveGroup != null && effectiveGroup.length > 0) {
      chart.group = effectiveGroup;
      echarts.connect(effectiveGroup);
    } else {
      chart.group = '';
    }
  });

  $effect(() => {
    if (chart == null) return;

    const tokens = readChartTokens();
    const option = buildTimelineOption({
      metric,
      series,
      frameCount,
      frameOffset,
      useGlobalWindow: isGlobalWindowMode,
      invertY,
      fps,
      tokens,
      visibleStart: isGlobalWindowMode ? windowStart : visibleStart,
      visibleEnd: isGlobalWindowMode ? windowEnd : visibleEnd,
      decimate,
      decimatePruned,
      outliers,
      sceneShifts,
      outlierMode,
      showOutliers,
      showShifts,
      showReferenceBands,
    });

    chart.setOption(option, { replaceMerge: ['series'] });
  });
</script>

<div
  bind:this={container}
  data-chart-bg
  class="w-full overflow-hidden rounded-md border border-rule bg-well"
  style:height="{heightPx}px"
></div>
