<script lang="ts">
  import { buildTimelineOption, TIMELINE_GRID, type DecimateFn, type DecimatePrunedFn } from '../chartOption';
  import { echarts, GLOBAL_CHART_SYNC_GROUP, readChartTokens, registerChartTheme, type EChartsType } from '../echarts';
  import { formatTimecode } from '../metricScale';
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

  interface BrushDragSession {
    pointerId: number;
    startX: number;
    currentX: number;
    plotLeft: number;
    plotRight: number;
    curStart: number;
    curEnd: number;
    active: boolean;
  }

  interface BrushOverlayState {
    leftPx: number;
    widthPx: number;
    startDisplayFrame: number;
    endDisplayFrame: number;
    frameSpan: number;
    labelText: string;
    alignRight: boolean;
  }

  const BRUSH_DRAG_THRESHOLD_PX = 4;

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
    heightPx,
    syncGroup = null,
    decimate,
    decimatePruned,
    onOutlierClick,
    onWindowChange,
  }: Props = $props();

  let wrapper: HTMLDivElement | undefined = $state();
  let container: HTMLDivElement | undefined = $state();
  let chart: EChartsType | undefined = $state();
  let brushOverlay = $state<BrushOverlayState | null>(null);

  let brushDrag: BrushDragSession | null = null;
  let suppressNextClick = false;

  const resolvedWindowEnd = $derived(windowEnd ?? Math.max(frameCount - 1, 0));

  function getPlotRect(): DOMRect | null {
    const target = container ?? wrapper;
    return target != null ? target.getBoundingClientRect() : null;
  }

  function getPlotBounds(rect: DOMRect) {
    return {
      plotLeft: TIMELINE_GRID.left,
      plotRight: rect.width - TIMELINE_GRID.right,
      plotTop: TIMELINE_GRID.top,
      plotBottom: rect.height - TIMELINE_GRID.bottom,
    };
  }

  function pixelToDisplayFrame(
    offsetX: number,
    plotLeft: number,
    plotRight: number,
    curStart: number,
    curEnd: number,
  ): number {
    const axisMin = frameOffset + curStart;
    const axisMax = Math.max(frameOffset + curEnd, axisMin);
    const clampedX = Math.max(plotLeft, Math.min(plotRight, offsetX));

    const converted = chart?.convertFromPixel({ xAxisIndex: 0 }, clampedX);
    if (typeof converted === 'number' && Number.isFinite(converted)) {
      const clampedValue = Math.max(axisMin, Math.min(axisMax, converted));
      return Math.round(clampedValue);
    }

    const ratio = (clampedX - plotLeft) / Math.max(plotRight - plotLeft, 1);
    return Math.round(axisMin + ratio * (axisMax - axisMin));
  }

  function buildBrushLabel(startDisplayFrame: number, endDisplayFrame: number, frameSpan: number): string {
    const framePart = `f${startDisplayFrame} – f${endDisplayFrame} (${frameSpan}f)`;
    if (fps != null && Number.isFinite(fps) && fps > 0) {
      const startTc = formatTimecode(startDisplayFrame / fps);
      const endTc = formatTimecode(endDisplayFrame / fps);
      return `${framePart} · ${startTc} – ${endTc}`;
    }

    return framePart;
  }

  function cancelBrushDrag(): void {
    if (
      brushDrag != null &&
      wrapper != null &&
      typeof wrapper.releasePointerCapture === 'function' &&
      wrapper.hasPointerCapture?.(brushDrag.pointerId)
    ) {
      wrapper.releasePointerCapture(brushDrag.pointerId);
    }

    brushDrag = null;
    brushOverlay = null;
    suppressNextClick = false;
  }

  function handlePointerDown(event: PointerEvent): void {
    suppressNextClick = false;

    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) return;
    if (onWindowChange == null || frameCount <= 1) return;

    const rect = getPlotRect();
    if (rect == null) return;

    const { plotLeft, plotRight, plotTop, plotBottom } = getPlotBounds(rect);
    const offsetX = event.clientX - rect.left;
    const offsetY = event.clientY - rect.top;

    if (
      plotRight <= plotLeft ||
      plotBottom <= plotTop ||
      offsetX < plotLeft ||
      offsetX > plotRight ||
      offsetY < plotTop ||
      offsetY > plotBottom
    ) {
      return;
    }

    const maxLocalFrame = Math.max(frameCount - 1, 0);
    const curStart = Math.max(0, Math.min(maxLocalFrame, Math.floor(windowStart)));
    const curEnd = Math.max(curStart, Math.min(maxLocalFrame, Math.ceil(resolvedWindowEnd)));

    brushDrag = {
      pointerId: event.pointerId ?? 0,
      startX: offsetX,
      currentX: offsetX,
      plotLeft,
      plotRight,
      curStart,
      curEnd,
      active: false,
    };
  }

  function handlePointerMove(event: PointerEvent): void {
    if (brushDrag == null || (event.pointerId ?? 0) !== brushDrag.pointerId) return;

    const rect = getPlotRect();
    if (rect == null) return;

    const rawOffsetX = event.clientX - rect.left;
    const offsetX = Math.max(brushDrag.plotLeft, Math.min(brushDrag.plotRight, rawOffsetX));

    if (!brushDrag.active) {
      if (Math.abs(offsetX - brushDrag.startX) < BRUSH_DRAG_THRESHOLD_PX) return;

      brushDrag.active = true;
      suppressNextClick = true;
      wrapper?.setPointerCapture?.(brushDrag.pointerId);
    }

    brushDrag.currentX = offsetX;

    const leftPx = Math.min(brushDrag.startX, offsetX);
    const widthPx = Math.abs(offsetX - brushDrag.startX);
    const frameA = pixelToDisplayFrame(
      brushDrag.startX,
      brushDrag.plotLeft,
      brushDrag.plotRight,
      brushDrag.curStart,
      brushDrag.curEnd,
    );
    const frameB = pixelToDisplayFrame(
      offsetX,
      brushDrag.plotLeft,
      brushDrag.plotRight,
      brushDrag.curStart,
      brushDrag.curEnd,
    );
    const startDisplayFrame = Math.min(frameA, frameB);
    const endDisplayFrame = Math.max(frameA, frameB);
    const frameSpan = endDisplayFrame - startDisplayFrame + 1;
    const alignRight = leftPx > (brushDrag.plotLeft + brushDrag.plotRight) / 2;

    brushOverlay = {
      leftPx,
      widthPx,
      startDisplayFrame,
      endDisplayFrame,
      frameSpan,
      labelText: buildBrushLabel(startDisplayFrame, endDisplayFrame, frameSpan),
      alignRight,
    };
  }

  function handlePointerUp(event: PointerEvent): void {
    if (brushDrag == null || (event.pointerId ?? 0) !== brushDrag.pointerId) return;

    const session = brushDrag;
    const overlay = brushOverlay;

    if (
      wrapper != null &&
      typeof wrapper.releasePointerCapture === 'function' &&
      wrapper.hasPointerCapture?.(session.pointerId)
    ) {
      wrapper.releasePointerCapture(session.pointerId);
    }

    if (session.active && overlay != null && onWindowChange != null) {
      const maxLocal = Math.max(frameCount - 1, 0);
      const nextStartLocal = Math.max(0, Math.min(maxLocal, overlay.startDisplayFrame - frameOffset));
      const nextEndLocal = Math.max(nextStartLocal, Math.min(maxLocal, overlay.endDisplayFrame - frameOffset));

      if (nextStartLocal !== session.curStart || nextEndLocal !== session.curEnd) {
        onWindowChange(nextStartLocal, nextEndLocal);
      }
    }

    brushDrag = null;
    brushOverlay = null;
  }

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && brushDrag !== null) {
      event.preventDefault();
      cancelBrushDrag();
    }
  }

  function handleDoubleClick(event: MouseEvent): void {
    if (onWindowChange == null || frameCount <= 1) return;

    const rect = getPlotRect();
    if (rect == null) return;

    const { plotLeft, plotRight, plotTop, plotBottom } = getPlotBounds(rect);
    const offsetX = event.clientX - rect.left;
    const offsetY = event.clientY - rect.top;

    if (offsetX < plotLeft || offsetX > plotRight || offsetY < plotTop || offsetY > plotBottom) {
      return;
    }

    const maxLocalFrame = Math.max(frameCount - 1, 0);
    const clampedStart = Math.max(0, Math.min(maxLocalFrame, Math.floor(windowStart)));
    const clampedEnd = Math.max(clampedStart, Math.min(maxLocalFrame, Math.ceil(resolvedWindowEnd)));

    if (clampedStart > 0 || clampedEnd < maxLocalFrame) {
      onWindowChange(0, maxLocalFrame);
    }
  }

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
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }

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
      cancelBrushDrag();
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

<svelte:window onkeydown={handleWindowKeydown} />

<div
  bind:this={wrapper}
  data-chart-bg
  role="presentation"
  class="relative w-full overflow-hidden rounded-md border border-rule bg-well select-none {heightPx === undefined
    ? 'h-full min-h-[240px] flex-1'
    : ''} {onWindowChange ? 'cursor-crosshair' : ''}"
  style:height={heightPx !== undefined ? `${heightPx}px` : undefined}
  onpointerdown={handlePointerDown}
  onpointermove={handlePointerMove}
  onpointerup={handlePointerUp}
  onpointercancel={cancelBrushDrag}
  ondblclick={handleDoubleClick}
>
  <div bind:this={container} class="h-full w-full"></div>

  {#if brushOverlay !== null}
    <div
      data-chart-brush-overlay
      class="pointer-events-none absolute z-10 border-x border-accent bg-accent/18"
      style:top="{TIMELINE_GRID.top}px"
      style:bottom="{TIMELINE_GRID.bottom}px"
      style:left="{brushOverlay.leftPx}px"
      style:width="{brushOverlay.widthPx}px"
    >
      <div
        data-chart-brush-label
        class="absolute top-1.5 rounded border border-accent/50 bg-raised/95 px-2 py-0.5 font-data text-[10px] whitespace-nowrap text-fg shadow-md {brushOverlay.alignRight
          ? 'right-1.5'
          : 'left-1.5'}"
      >
        {brushOverlay.labelText}
      </div>
    </div>
  {/if}
</div>
