<script lang="ts">
  import { Highlighter, X, ZoomIn } from '@lucide/svelte';

  import { buildTimelineOption, TIMELINE_GRID, type DecimateFn, type DecimatePrunedFn } from '../chartOption';
  import { echarts, GLOBAL_CHART_SYNC_GROUP, readChartTokens, registerChartTheme, type EChartsType } from '../echarts';
  import { graphInteraction, type GraphDragMode } from '../graphInteraction.svelte';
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
    mode: GraphDragMode;
    additiveHighlight: boolean;
    startDisplayFrame: number;
    startX: number;
    currentX: number;
    plotLeft: number;
    plotRight: number;
    curStart: number;
    curEnd: number;
    active: boolean;
  }

  interface BrushOverlayState {
    mode: GraphDragMode;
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

  function buildBrushLabel(
    startDisplayFrame: number,
    endDisplayFrame: number,
    frameSpan: number,
    mode: GraphDragMode,
  ): string {
    const framePart =
      mode === 'highlight'
        ? `Highlight F${startDisplayFrame}–F${endDisplayFrame} (${frameSpan}f)`
        : `f${startDisplayFrame} – f${endDisplayFrame} (${frameSpan}f)`;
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

    if (event.button !== 0 || event.altKey) return;
    if (frameCount <= 1) return;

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
    const clickedDisplayFrame = pixelToDisplayFrame(offsetX, plotLeft, plotRight, curStart, curEnd);

    if (event.shiftKey) {
      event.preventDefault();
      graphInteraction.applyShiftClick(clickedDisplayFrame, event.ctrlKey || event.metaKey);
      suppressNextClick = true;
      return;
    }

    const additiveHighlight = event.ctrlKey || event.metaKey;
    const mode: GraphDragMode = additiveHighlight || graphInteraction.dragMode === 'highlight' ? 'highlight' : 'zoom';
    if (mode === 'zoom' && onWindowChange == null) return;

    brushDrag = {
      pointerId: event.pointerId ?? 0,
      mode,
      additiveHighlight,
      startDisplayFrame: clickedDisplayFrame,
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
      mode: brushDrag.mode,
      leftPx,
      widthPx,
      startDisplayFrame,
      endDisplayFrame,
      frameSpan,
      labelText: buildBrushLabel(startDisplayFrame, endDisplayFrame, frameSpan, brushDrag.mode),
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

    if (session.active && overlay != null) {
      if (session.mode === 'highlight') {
        const range = {
          start: overlay.startDisplayFrame,
          end: overlay.endDisplayFrame,
        };
        if (session.additiveHighlight) {
          graphInteraction.addHighlightRange(range);
        } else {
          graphInteraction.setHighlightRange(range);
        }
      } else if (onWindowChange != null) {
        const maxLocal = Math.max(frameCount - 1, 0);
        const nextStartLocal = Math.max(0, Math.min(maxLocal, overlay.startDisplayFrame - frameOffset));
        const nextEndLocal = Math.max(nextStartLocal, Math.min(maxLocal, overlay.endDisplayFrame - frameOffset));

        if (nextStartLocal !== session.curStart || nextEndLocal !== session.curEnd) {
          onWindowChange(nextStartLocal, nextEndLocal);
        }
      }
    } else {
      graphInteraction.setAnchorFrame(session.startDisplayFrame);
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
      highlightRanges: graphInteraction.highlightRanges,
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
    : ''} {(onWindowChange || graphInteraction.dragMode === 'highlight') && frameCount > 1 ? 'cursor-crosshair' : ''}"
  style:height={heightPx !== undefined ? `${heightPx}px` : undefined}
  onpointerdown={handlePointerDown}
  onpointermove={handlePointerMove}
  onpointerup={handlePointerUp}
  onpointercancel={cancelBrushDrag}
  ondblclick={handleDoubleClick}
>
  <div bind:this={container} class="h-full w-full"></div>

  <div
    data-chart-tool-pill
    role="toolbar"
    tabindex="-1"
    aria-label="Chart interaction mode"
    class="absolute top-2 right-2 z-20 flex items-center gap-0.5 rounded-md border border-rule-strong bg-panel/90 p-0.5 shadow-sm backdrop-blur-sm"
    onpointerdown={(event) => event.stopPropagation()}
    ondblclick={(event) => event.stopPropagation()}
  >
    <button
      type="button"
      data-chart-tool="zoom"
      aria-pressed={graphInteraction.dragMode === 'zoom'}
      title="Drag to zoom (Ctrl+drag to add highlight, Shift+click from anchor)"
      onclick={() => graphInteraction.setDragMode('zoom')}
      class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors {graphInteraction.dragMode ===
      'zoom'
        ? 'bg-accent-soft text-accent-strong'
        : 'text-muted hover:bg-raised/80 hover:text-fg'}"
    >
      <ZoomIn size={11} aria-hidden="true" />
      <span>Zoom</span>
    </button>
    <button
      type="button"
      data-chart-tool="highlight"
      aria-pressed={graphInteraction.dragMode === 'highlight'}
      title="Drag to highlight (Ctrl+drag to add section, Shift+click from anchor)"
      onclick={() => graphInteraction.setDragMode('highlight')}
      class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors {graphInteraction.dragMode ===
      'highlight'
        ? 'bg-warn/18 text-warn'
        : 'text-muted hover:bg-raised/80 hover:text-fg'}"
    >
      <Highlighter size={11} aria-hidden="true" />
      <span>Highlight</span>
    </button>
    {#if graphInteraction.highlightRanges.length > 0}
      {@const highlightCount = graphInteraction.highlightRanges.length}
      {@const firstHighlight = graphInteraction.highlightRanges[0]}
      <button
        type="button"
        data-chart-tool="clear-highlight"
        aria-label={highlightCount === 1 ? 'Clear highlight' : `Clear all ${highlightCount} highlights`}
        title={highlightCount === 1
          ? `Clear highlight F${firstHighlight.start}–F${firstHighlight.end}`
          : `Clear all ${highlightCount} highlights`}
        onclick={() => graphInteraction.clearHighlightRanges()}
        class="ml-0.5 flex items-center gap-1 border-l border-rule pl-1.5 pr-1 py-0.5 font-data text-[10px] text-warn transition-colors hover:text-fg"
      >
        <span>
          {highlightCount === 1 ? `F${firstHighlight.start}–F${firstHighlight.end}` : `${highlightCount} highlights`}
        </span>
        <X size={11} aria-hidden="true" />
      </button>
    {/if}
  </div>

  {#if brushOverlay !== null}
    <div
      data-chart-brush-overlay
      data-brush-mode={brushOverlay.mode}
      class="pointer-events-none absolute z-10 border-x {brushOverlay.mode === 'highlight'
        ? 'border-dashed border-warn bg-warn/16'
        : 'border-accent bg-accent/18'}"
      style:top="{TIMELINE_GRID.top}px"
      style:bottom="{TIMELINE_GRID.bottom}px"
      style:left="{brushOverlay.leftPx}px"
      style:width="{brushOverlay.widthPx}px"
    >
      <div
        data-chart-brush-label
        class="absolute top-1.5 rounded border bg-raised/95 px-2 py-0.5 font-data text-[10px] whitespace-nowrap shadow-md {brushOverlay.mode ===
        'highlight'
          ? 'border-warn/50 text-warn'
          : 'border-accent/50 text-fg'} {brushOverlay.alignRight ? 'right-1.5' : 'left-1.5'}"
      >
        {brushOverlay.labelText}
      </div>
    </div>
  {/if}
</div>
