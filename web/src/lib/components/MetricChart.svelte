<script lang="ts">
  import { buildTimelineOption, buildTimelineZoomOption, DECIMATE_THRESHOLD, type DecimateFn } from '../chartOption';
  import { echarts, readChartTokens, registerChartTheme, type EChartsType } from '../echarts';
  import type { ChartSeriesInput, MetricKind, OutlierPoint, SceneShift } from '../types';

  interface Props {
    metric: MetricKind;
    series: ChartSeriesInput[];
    frameCount: number;
    invertY: boolean;
    fps: number | null;
    outliers?: OutlierPoint[];
    sceneShifts?: SceneShift[];
    showOutliers?: boolean;
    showShifts?: boolean;
    showReferenceBands?: boolean;
    heightPx?: number;
    syncGroup?: string | null;
    decimate?: DecimateFn;
    onOutlierClick?: (frame: number) => void;
  }

  let {
    metric,
    series,
    frameCount,
    invertY,
    fps,
    outliers = [],
    sceneShifts = [],
    showOutliers = false,
    showShifts = false,
    showReferenceBands = false,
    heightPx = 280,
    syncGroup = null,
    decimate,
    onOutlierClick,
  }: Props = $props();

  let container: HTMLDivElement | undefined = $state();
  let chart: EChartsType | undefined = $state();
  let visibleStart = $state<number | undefined>(undefined);
  let visibleEnd = $state<number | undefined>(undefined);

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
    instance.setOption(buildTimelineZoomOption(tokens));
    chart = instance;

    let rafId: number | null = null;
    const handleDataZoom = () => {
      if (frameCount <= DECIMATE_THRESHOLD) return;
      if (rafId != null) cancelAnimationFrame(rafId);

      rafId = requestAnimationFrame(() => {
        rafId = null;
        const [start, end] = extractZoomRange(instance, frameCount);
        visibleStart = start;
        visibleEnd = end;
      });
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

    const observer = new ResizeObserver(() => {
      instance.resize();
    });
    observer.observe(el);

    return () => {
      if (rafId != null) cancelAnimationFrame(rafId);
      observer.disconnect();
      instance.off('datazoom', handleDataZoom);
      instance.off('click', handleClick as (params: unknown) => void);
      instance.dispose();
      chart = undefined;
    };
  });

  $effect(() => {
    if (chart == null) return;

    if (syncGroup != null && syncGroup.length > 0) {
      chart.group = syncGroup;
      echarts.connect(syncGroup);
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
      invertY,
      fps,
      tokens,
      visibleStart,
      visibleEnd,
      decimate,
      outliers,
      sceneShifts,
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
