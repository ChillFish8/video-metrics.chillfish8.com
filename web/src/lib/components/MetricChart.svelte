<script lang="ts">
  import { GripHorizontal, Highlighter, MousePointer2, Trash2, ZoomIn } from '@lucide/svelte';

  import {
    buildTimelineOption,
    isHighlightVisibleOnChart,
    resolveHighlightId,
    TIMELINE_GRID,
    type DecimateFn,
    type DecimatePrunedFn,
  } from '../chartOption';
  import { echarts, GLOBAL_CHART_SYNC_GROUP, readChartTokens, registerChartTheme, type EChartsType } from '../echarts';
  import { graphInteraction, type GraphDragMode } from '../graphInteraction.svelte';
  import { defaultHighlightColor, formatTimecode } from '../metricScale';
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
    onUpdateHighlight?: (id: string, start: number, end: number) => void;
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

  interface ResizeDragSession {
    pointerId: number;
    highlightId: string;
    anchorFrame: number;
    initialStart: number;
    initialEnd: number;
    plotLeft: number;
    plotRight: number;
    curStart: number;
    curEnd: number;
  }

  interface MoveDragSession {
    pointerId: number;
    highlightId: string;
    startOffsetX: number;
    initialStart: number;
    initialEnd: number;
    span: number;
    plotLeft: number;
    plotRight: number;
    curStart: number;
    curEnd: number;
  }

  interface VisibleHighlightEntry {
    id: string;
    start: number;
    end: number;
    startPx: number;
    endPx: number;
    color: string;
  }

  interface SelectedHighlightOverlay {
    id: string;
    start: number;
    end: number;
    leftPx: number;
    rightPx: number;
    widthPx: number;
    centerPx: number;
    color: string;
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
  const EDGE_HIT_TOLERANCE_PX = 8;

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
    onUpdateHighlight,
  }: Props = $props();

  let wrapper: HTMLDivElement | undefined = $state();
  let container: HTMLDivElement | undefined = $state();
  let chart: EChartsType | undefined = $state();
  let brushOverlay = $state<BrushOverlayState | null>(null);
  let hoveringResizeEdge = $state(false);
  let activeResizeDrag = $state(false);
  let activeMoveDrag = $state(false);
  let layoutRevision = $state(0);

  let brushDrag: BrushDragSession | null = null;
  let resizeDrag: ResizeDragSession | null = null;
  let moveDrag: MoveDragSession | null = null;
  let suppressNextClick = false;

  const resolvedWindowEnd = $derived(windowEnd ?? Math.max(frameCount - 1, 0));
  const hasSelectedHighlight = $derived(
    graphInteraction.selectedHighlightId !== null &&
      graphInteraction.findHighlightIndexById(graphInteraction.selectedHighlightId) >= 0,
  );
  const selectedHighlightOverlay = $derived.by<SelectedHighlightOverlay | null>(() => {
    void layoutRevision;
    void chart;
    if (graphInteraction.dragMode !== 'select' || graphInteraction.selectedHighlightId === null || frameCount <= 0) {
      return null;
    }

    const rect = getPlotRect();
    const plotLeft = TIMELINE_GRID.left;
    const plotRight =
      rect != null && rect.width > TIMELINE_GRID.left + TIMELINE_GRID.right
        ? rect.width - TIMELINE_GRID.right
        : plotLeft + 1;
    const maxLocalFrame = Math.max(frameCount - 1, 0);
    const curStart = Math.max(0, Math.min(maxLocalFrame, Math.floor(windowStart)));
    const curEnd = Math.max(curStart, Math.min(maxLocalFrame, Math.ceil(resolvedWindowEnd)));
    const visible = getVisibleHighlights(plotLeft, plotRight, curStart, curEnd);
    const match = visible.find((entry) => entry.id === graphInteraction.selectedHighlightId);
    if (match == null) {
      return null;
    }

    const leftPx = Math.min(match.startPx, match.endPx);
    const rightPx = Math.max(match.startPx, match.endPx);
    return {
      id: match.id,
      start: match.start,
      end: match.end,
      leftPx,
      rightPx,
      widthPx: Math.max(rightPx - leftPx, 2),
      centerPx: (leftPx + rightPx) / 2,
      color: match.color,
    };
  });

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

  function displayFrameToPixel(
    displayFrame: number,
    plotLeft: number,
    plotRight: number,
    curStart: number,
    curEnd: number,
  ): number {
    const converted = chart?.convertToPixel({ xAxisIndex: 0 }, displayFrame);
    if (typeof converted === 'number' && Number.isFinite(converted)) {
      return converted;
    }

    const axisMin = frameOffset + curStart;
    const axisMax = Math.max(frameOffset + curEnd, axisMin + 1);
    const ratio = (displayFrame - axisMin) / (axisMax - axisMin);
    return plotLeft + ratio * (plotRight - plotLeft);
  }

  function getVisibleHighlights(
    plotLeft: number,
    plotRight: number,
    curStart: number,
    curEnd: number,
  ): VisibleHighlightEntry[] {
    if (frameCount <= 0) {
      return [];
    }

    const domainMin = frameOffset;
    const domainMax = frameOffset + Math.max(frameCount - 1, 0);
    const axisMin = frameOffset + curStart;
    const axisMax = Math.max(frameOffset + curEnd, axisMin + 1);
    const entries: VisibleHighlightEntry[] = [];

    for (let index = 0; index < graphInteraction.highlightRanges.length; index++) {
      const range = graphInteraction.highlightRanges[index];
      if (!isHighlightVisibleOnChart(range, series)) {
        continue;
      }

      if (!Number.isFinite(range.start) || !Number.isFinite(range.end)) {
        continue;
      }

      const rawStart = Math.round(Math.min(range.start, range.end));
      const rawEnd = Math.round(Math.max(range.start, range.end));
      if (rawEnd < domainMin || rawStart > domainMax) {
        continue;
      }

      const clampedStart = Math.max(domainMin, rawStart);
      const clampedEnd = Math.min(domainMax, rawEnd);
      if (clampedEnd < axisMin || clampedStart > axisMax) {
        continue;
      }

      const visibleStart = Math.max(axisMin, clampedStart);
      const visibleEnd = Math.min(axisMax, clampedEnd);
      const startPx = displayFrameToPixel(visibleStart, plotLeft, plotRight, curStart, curEnd);
      const endPx = displayFrameToPixel(visibleEnd, plotLeft, plotRight, curStart, curEnd);

      entries.push({
        id: resolveHighlightId(range, index),
        start: clampedStart,
        end: clampedEnd,
        startPx,
        endPx,
        color: range.color?.trim() || defaultHighlightColor(index),
      });
    }

    return entries;
  }

  function findHighlightEdgeHit(
    offsetX: number,
    visibleHighlights: readonly VisibleHighlightEntry[],
  ): { entry: VisibleHighlightEntry; edge: 'start' | 'end' } | null {
    let best: { entry: VisibleHighlightEntry; edge: 'start' | 'end'; distance: number; selected: boolean } | null =
      null;

    for (const entry of visibleHighlights) {
      const distStart = Math.abs(offsetX - entry.startPx);
      const distEnd = Math.abs(offsetX - entry.endPx);
      const edge: 'start' | 'end' =
        Math.abs(entry.endPx - entry.startPx) < 2
          ? offsetX >= entry.startPx
            ? 'end'
            : 'start'
          : distStart <= distEnd
            ? 'start'
            : 'end';
      const distance = edge === 'start' ? distStart : distEnd;

      if (distance > EDGE_HIT_TOLERANCE_PX) {
        continue;
      }

      const selected = graphInteraction.selectedHighlightId === entry.id;
      if (best === null || (selected && !best.selected) || (selected === best.selected && distance < best.distance)) {
        best = { entry, edge, distance, selected };
      }
    }

    return best !== null ? { entry: best.entry, edge: best.edge } : null;
  }

  function findHighlightBodyHit(
    offsetX: number,
    visibleHighlights: readonly VisibleHighlightEntry[],
  ): VisibleHighlightEntry | null {
    for (let index = visibleHighlights.length - 1; index >= 0; index--) {
      const entry = visibleHighlights[index];
      const leftPx = Math.min(entry.startPx, entry.endPx);
      const rightPx = Math.max(entry.startPx, entry.endPx);
      if (offsetX >= leftPx && offsetX <= rightPx) {
        return entry;
      }
    }

    return null;
  }

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) {
      return false;
    }

    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true;
    }

    return target.isContentEditable;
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

  function releaseCapture(pointerId: number): void {
    if (
      wrapper != null &&
      typeof wrapper.releasePointerCapture === 'function' &&
      wrapper.hasPointerCapture?.(pointerId)
    ) {
      wrapper.releasePointerCapture(pointerId);
    }
  }

  function cancelBrushDrag(): void {
    if (brushDrag != null) {
      releaseCapture(brushDrag.pointerId);
    }

    brushDrag = null;
    brushOverlay = null;
    suppressNextClick = false;
  }

  function cancelResizeDrag(restoreInitial: boolean): void {
    if (resizeDrag == null) {
      return;
    }

    const session = resizeDrag;
    releaseCapture(session.pointerId);

    if (restoreInitial) {
      graphInteraction.updateHighlightRangeById(session.highlightId, {
        start: session.initialStart,
        end: session.initialEnd,
      });
      onUpdateHighlight?.(session.highlightId, session.initialStart, session.initialEnd);
    }

    resizeDrag = null;
    activeResizeDrag = false;
    hoveringResizeEdge = false;
  }

  function cancelMoveDrag(restoreInitial: boolean): void {
    if (moveDrag == null) {
      return;
    }

    const session = moveDrag;
    releaseCapture(session.pointerId);

    if (restoreInitial) {
      graphInteraction.updateHighlightRangeById(session.highlightId, {
        start: session.initialStart,
        end: session.initialEnd,
      });
      onUpdateHighlight?.(session.highlightId, session.initialStart, session.initialEnd);
    }

    moveDrag = null;
    activeMoveDrag = false;
  }

  function startSelectedHighlightResize(event: PointerEvent, edge: 'start' | 'end'): void {
    if (event.button !== 0 || selectedHighlightOverlay === null || frameCount <= 1) {
      return;
    }

    event.stopPropagation();
    const rect = getPlotRect();
    if (rect == null) return;

    const { plotLeft, plotRight } = getPlotBounds(rect);
    const maxLocalFrame = Math.max(frameCount - 1, 0);
    const curStart = Math.max(0, Math.min(maxLocalFrame, Math.floor(windowStart)));
    const curEnd = Math.max(curStart, Math.min(maxLocalFrame, Math.ceil(resolvedWindowEnd)));
    const pointerId = event.pointerId ?? 0;

    resizeDrag = {
      pointerId,
      highlightId: selectedHighlightOverlay.id,
      anchorFrame: edge === 'start' ? selectedHighlightOverlay.end : selectedHighlightOverlay.start,
      initialStart: selectedHighlightOverlay.start,
      initialEnd: selectedHighlightOverlay.end,
      plotLeft,
      plotRight,
      curStart,
      curEnd,
    };
    activeResizeDrag = true;
    hoveringResizeEdge = true;
    suppressNextClick = true;
    wrapper?.setPointerCapture?.(pointerId);
  }

  function startSelectedHighlightMove(event: PointerEvent): void {
    if (event.button !== 0 || selectedHighlightOverlay === null || frameCount <= 1) {
      return;
    }

    event.stopPropagation();
    const rect = getPlotRect();
    if (rect == null) return;

    const { plotLeft, plotRight } = getPlotBounds(rect);
    const maxLocalFrame = Math.max(frameCount - 1, 0);
    const curStart = Math.max(0, Math.min(maxLocalFrame, Math.floor(windowStart)));
    const curEnd = Math.max(curStart, Math.min(maxLocalFrame, Math.ceil(resolvedWindowEnd)));
    const pointerId = event.pointerId ?? 0;
    const offsetX = Math.max(plotLeft, Math.min(plotRight, event.clientX - rect.left));

    moveDrag = {
      pointerId,
      highlightId: selectedHighlightOverlay.id,
      startOffsetX: offsetX,
      initialStart: selectedHighlightOverlay.start,
      initialEnd: selectedHighlightOverlay.end,
      span: Math.max(0, selectedHighlightOverlay.end - selectedHighlightOverlay.start),
      plotLeft,
      plotRight,
      curStart,
      curEnd,
    };
    activeMoveDrag = true;
    suppressNextClick = true;
    wrapper?.setPointerCapture?.(pointerId);
  }

  function handlePointerCancel(): void {
    cancelBrushDrag();
    cancelResizeDrag(false);
    cancelMoveDrag(false);
  }

  function handlePointerLeave(): void {
    if (!activeResizeDrag) {
      hoveringResizeEdge = false;
    }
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
    if (!additiveHighlight && graphInteraction.dragMode === 'select') {
      const visibleHighlights = getVisibleHighlights(plotLeft, plotRight, curStart, curEnd);
      const edgeHit = findHighlightEdgeHit(offsetX, visibleHighlights);

      if (edgeHit !== null) {
        const pointerId = event.pointerId ?? 0;
        const anchorFrame = edgeHit.edge === 'start' ? edgeHit.entry.end : edgeHit.entry.start;
        graphInteraction.selectHighlight(edgeHit.entry.id);
        resizeDrag = {
          pointerId,
          highlightId: edgeHit.entry.id,
          anchorFrame,
          initialStart: edgeHit.entry.start,
          initialEnd: edgeHit.entry.end,
          plotLeft,
          plotRight,
          curStart,
          curEnd,
        };
        activeResizeDrag = true;
        hoveringResizeEdge = true;
        suppressNextClick = true;
        wrapper?.setPointerCapture?.(pointerId);
        return;
      }

      const bodyHit = findHighlightBodyHit(offsetX, visibleHighlights);
      if (bodyHit !== null) {
        const pointerId = event.pointerId ?? 0;
        graphInteraction.selectHighlight(bodyHit.id);
        moveDrag = {
          pointerId,
          highlightId: bodyHit.id,
          startOffsetX: offsetX,
          initialStart: bodyHit.start,
          initialEnd: bodyHit.end,
          span: Math.max(0, bodyHit.end - bodyHit.start),
          plotLeft,
          plotRight,
          curStart,
          curEnd,
        };
        activeMoveDrag = true;
        suppressNextClick = true;
        wrapper?.setPointerCapture?.(pointerId);
      } else {
        graphInteraction.clearSelectedHighlight();
      }

      return;
    }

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
    if (resizeDrag != null) {
      if ((event.pointerId ?? 0) !== resizeDrag.pointerId) return;

      const rect = getPlotRect();
      if (rect == null) return;

      const rawOffsetX = event.clientX - rect.left;
      const offsetX = Math.max(resizeDrag.plotLeft, Math.min(resizeDrag.plotRight, rawOffsetX));
      const rawFrame = pixelToDisplayFrame(
        offsetX,
        resizeDrag.plotLeft,
        resizeDrag.plotRight,
        resizeDrag.curStart,
        resizeDrag.curEnd,
      );
      const domainMin = frameOffset;
      const domainMax = frameOffset + Math.max(frameCount - 1, 0);
      const clampedFrame = Math.max(domainMin, Math.min(domainMax, rawFrame));
      const nextStart = Math.min(resizeDrag.anchorFrame, clampedFrame);
      const nextEnd = Math.max(resizeDrag.anchorFrame, clampedFrame);

      graphInteraction.updateHighlightRangeById(resizeDrag.highlightId, {
        start: nextStart,
        end: nextEnd,
      });
      onUpdateHighlight?.(resizeDrag.highlightId, nextStart, nextEnd);
      return;
    }

    if (moveDrag != null) {
      if ((event.pointerId ?? 0) !== moveDrag.pointerId) return;

      const rect = getPlotRect();
      if (rect == null) return;

      const rawOffsetX = event.clientX - rect.left;
      const offsetX = Math.max(moveDrag.plotLeft, Math.min(moveDrag.plotRight, rawOffsetX));
      const startFrame = pixelToDisplayFrame(
        moveDrag.startOffsetX,
        moveDrag.plotLeft,
        moveDrag.plotRight,
        moveDrag.curStart,
        moveDrag.curEnd,
      );
      const currentFrame = pixelToDisplayFrame(
        offsetX,
        moveDrag.plotLeft,
        moveDrag.plotRight,
        moveDrag.curStart,
        moveDrag.curEnd,
      );
      const deltaFrames = currentFrame - startFrame;
      const domainMin = frameOffset;
      const domainMax = frameOffset + Math.max(frameCount - 1, 0);
      const maxStart = Math.max(domainMin, domainMax - moveDrag.span);
      const nextStart = Math.max(domainMin, Math.min(maxStart, moveDrag.initialStart + deltaFrames));
      const nextEnd = nextStart + moveDrag.span;

      graphInteraction.updateHighlightRangeById(moveDrag.highlightId, {
        start: nextStart,
        end: nextEnd,
      });
      onUpdateHighlight?.(moveDrag.highlightId, nextStart, nextEnd);
      return;
    }

    if (brushDrag == null) {
      if (graphInteraction.dragMode !== 'select' || frameCount <= 1) {
        if (hoveringResizeEdge) {
          hoveringResizeEdge = false;
        }
        return;
      }

      const rect = getPlotRect();
      if (rect == null) {
        hoveringResizeEdge = false;
        return;
      }

      const { plotLeft, plotRight, plotTop, plotBottom } = getPlotBounds(rect);
      const offsetX = event.clientX - rect.left;
      const offsetY = event.clientY - rect.top;
      if (offsetX < plotLeft || offsetX > plotRight || offsetY < plotTop || offsetY > plotBottom) {
        hoveringResizeEdge = false;
        return;
      }

      const maxLocalFrame = Math.max(frameCount - 1, 0);
      const curStart = Math.max(0, Math.min(maxLocalFrame, Math.floor(windowStart)));
      const curEnd = Math.max(curStart, Math.min(maxLocalFrame, Math.ceil(resolvedWindowEnd)));
      const visibleHighlights = getVisibleHighlights(plotLeft, plotRight, curStart, curEnd);
      hoveringResizeEdge = findHighlightEdgeHit(offsetX, visibleHighlights) !== null;
      return;
    }

    if ((event.pointerId ?? 0) !== brushDrag.pointerId) return;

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
    if (resizeDrag != null && (event.pointerId ?? 0) === resizeDrag.pointerId) {
      releaseCapture(resizeDrag.pointerId);
      resizeDrag = null;
      activeResizeDrag = false;
      return;
    }

    if (moveDrag != null && (event.pointerId ?? 0) === moveDrag.pointerId) {
      releaseCapture(moveDrag.pointerId);
      moveDrag = null;
      activeMoveDrag = false;
      return;
    }

    if (brushDrag == null || (event.pointerId ?? 0) !== brushDrag.pointerId) return;

    const session = brushDrag;
    const overlay = brushOverlay;
    releaseCapture(session.pointerId);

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
    if (event.key === 'Escape') {
      if (brushDrag !== null) {
        event.preventDefault();
        cancelBrushDrag();
      }
      if (resizeDrag !== null) {
        event.preventDefault();
        cancelResizeDrag(true);
      }
      if (moveDrag !== null) {
        event.preventDefault();
        cancelMoveDrag(true);
      }
      return;
    }

    if (
      (event.key === 'Delete' || event.key === 'Backspace') &&
      graphInteraction.dragMode === 'select' &&
      graphInteraction.selectedHighlightId !== null
    ) {
      if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) {
        return;
      }

      event.preventDefault();
      graphInteraction.removeSelectedHighlight();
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
      layoutRevision += 1;
    });
    observer.observe(el);

    return () => {
      cancelBrushDrag();
      cancelResizeDrag(false);
      cancelMoveDrag(false);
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

    const focusedEntry = graphInteraction.focusedFrame;
    void focusedEntry?.token;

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
      selectedHighlightId: graphInteraction.selectedHighlightId,
      focusedFrame: focusedEntry?.frame ?? null,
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
    : ''} {activeResizeDrag || hoveringResizeEdge
    ? 'cursor-ew-resize'
    : graphInteraction.dragMode === 'select'
      ? 'cursor-default'
      : (onWindowChange || graphInteraction.dragMode === 'highlight') && frameCount > 1
        ? 'cursor-crosshair'
        : ''}"
  style:height={heightPx !== undefined ? `${heightPx}px` : undefined}
  style:cursor={activeResizeDrag || hoveringResizeEdge ? 'ew-resize' : activeMoveDrag ? 'grabbing' : undefined}
  onpointerdown={handlePointerDown}
  onpointermove={handlePointerMove}
  onpointerup={handlePointerUp}
  onpointercancel={handlePointerCancel}
  onpointerleave={handlePointerLeave}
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
    <button
      type="button"
      data-chart-tool="select"
      aria-pressed={graphInteraction.dragMode === 'select'}
      title="Select, resize edges, or delete highlighted regions (Delete/Backspace)"
      onclick={() => graphInteraction.setDragMode('select')}
      class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors {graphInteraction.dragMode ===
      'select'
        ? 'bg-accent-soft text-accent-strong'
        : 'text-muted hover:bg-raised/80 hover:text-fg'}"
    >
      <MousePointer2 size={11} aria-hidden="true" />
      <span>Select</span>
    </button>
    {#if graphInteraction.dragMode === 'select' && hasSelectedHighlight}
      <button
        type="button"
        data-chart-tool="delete-selected-highlight"
        aria-label="Delete selected highlight"
        title="Delete selected highlight (Delete / Backspace)"
        onclick={() => graphInteraction.removeSelectedHighlight()}
        class="ml-0.5 inline-flex items-center rounded border-l border-rule pl-1.5 pr-1 py-0.5 text-[10px] text-danger transition-colors hover:bg-danger/15"
      >
        <Trash2 size={11} aria-hidden="true" />
      </button>
    {/if}
  </div>

  {#if selectedHighlightOverlay !== null}
    <div
      data-selected-highlight-handles={selectedHighlightOverlay.id}
      class="pointer-events-none absolute z-15"
      style:top="{TIMELINE_GRID.top}px"
      style:bottom="{TIMELINE_GRID.bottom}px"
      style:left="{selectedHighlightOverlay.leftPx}px"
      style:width="{selectedHighlightOverlay.widthPx}px"
    >
      <button
        type="button"
        data-highlight-resize-handle="start"
        aria-label="Resize highlight start edge"
        title="Drag to resize start frame"
        onpointerdown={(event) => startSelectedHighlightResize(event, 'start')}
        ondblclick={(event) => event.stopPropagation()}
        class="pointer-events-auto absolute top-1/2 -left-1.5 flex h-9 w-3 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-full border border-well/80 shadow-md transition-transform hover:scale-110"
        style:background-color={selectedHighlightOverlay.color}
      >
        <span class="h-4 w-0.5 rounded-full bg-well/80"></span>
      </button>

      <button
        type="button"
        data-highlight-resize-handle="end"
        aria-label="Resize highlight end edge"
        title="Drag to resize end frame"
        onpointerdown={(event) => startSelectedHighlightResize(event, 'end')}
        ondblclick={(event) => event.stopPropagation()}
        class="pointer-events-auto absolute top-1/2 -right-1.5 flex h-9 w-3 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-full border border-well/80 shadow-md transition-transform hover:scale-110"
        style:background-color={selectedHighlightOverlay.color}
      >
        <span class="h-4 w-0.5 rounded-full bg-well/80"></span>
      </button>

      <button
        type="button"
        data-highlight-move-handle
        aria-label="Move selected highlight"
        title="Drag to move highlight region"
        onpointerdown={startSelectedHighlightMove}
        ondblclick={(event) => event.stopPropagation()}
        class="pointer-events-auto absolute -top-2 left-1/2 inline-flex h-4 -translate-x-1/2 items-center justify-center rounded-full border border-well/80 px-1.5 text-well shadow-md transition-transform hover:scale-105 {activeMoveDrag
          ? 'cursor-grabbing'
          : 'cursor-grab'}"
        style:background-color={selectedHighlightOverlay.color}
      >
        <GripHorizontal size={11} aria-hidden="true" />
      </button>
    </div>
  {/if}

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
