<script lang="ts">
  import { buildTimelineOption, type DecimateFn, type DecimatePrunedFn } from '../chartOption';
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
    windowStart = 0,
    windowEnd,
    invertY,
    fps,
    outliers = [],
    sceneShifts = [],
    outlierMode = 'raw',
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

  const resolvedWindowEnd = $derived(windowEnd ?? Math.max(frameCount - 1, 0));

  export function zoomToRange(startFrame: number, endFrame: number): void {
    if (onWindowChange == null) return;

    const maxLocalFrame = Math.max(frameCount - 1, 0);
    const clampedStart = Math.max(0, Math.min(maxLocalFrame, Math.floor(startFrame - frameOffset)));
    const clampedEnd = Math.max(clampedStart, Math.min(maxLocalFrame, Math.ceil(endFrame - frameOffset)));
    onWindowChange(clampedStart, clampedEnd);
  }

  export function resetZoom(): void {
    if (onWindowChange == null) return;
    onWindowChange(0, Math.max(frameCount - 1, 0));
  }

  export function getChartInstance(): EChartsType | undefined {
    return chart;
  }

  $effect(() => {
    const el = container;
    if (el == null) return;

    const theme = registerChartTheme();
    const instance = echarts.init(el, theme, { renderer: 'canvas' });
    chart = instance;

    const handleWheel = (event: WheelEvent) => {
      if (onWindowChange == null || frameCount <= 1) return;
      if (event.deltaY === 0) return;

      event.preventDefault();

      const maxLocalFrame = Math.max(frameCount - 1, 0);
      const curStart = Math.max(0, Math.min(maxLocalFrame, Math.floor(windowStart)));
      const curEnd = Math.max(curStart, Math.min(maxLocalFrame, Math.ceil(resolvedWindowEnd)));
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

    instance.on('click', handleClick as (params: unknown) => void);
    el.addEventListener('wheel', handleWheel, { passive: false });

    const observer = new ResizeObserver(() => {
      instance.resize();
    });
    observer.observe(el);

    return () => {
      el.removeEventListener('wheel', handleWheel);
      observer.disconnect();
      instance.off('click', handleClick as (params: unknown) => void);
      instance.dispose();
      chart = undefined;
    };
  });

  $effect(() => {
    if (chart == null) return;

    const effectiveGroup = syncGroup ?? GLOBAL_CHART_SYNC_GROUP;
    chart.group = effectiveGroup;
    echarts.connect(effectiveGroup);
  });

  $effect(() => {
    if (chart == null) return;

    const tokens = readChartTokens();
    const option = buildTimelineOption({
      metric,
      series,
      frameCount,
      frameOffset,
      invertY,
      fps,
      tokens,
      visibleStart: windowStart,
      visibleEnd: resolvedWindowEnd,
      decimate,
      decimatePruned,
      outliers,
      sceneShifts,
      outlierMode,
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
