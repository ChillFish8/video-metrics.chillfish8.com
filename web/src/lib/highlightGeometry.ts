import { isHighlightVisibleOnChart, resolveHighlightId } from './chartOption';
import type { GraphDragMode } from './graphInteraction.svelte';
import { defaultHighlightColor } from './metricScale';
import type { ChartSeriesInput, HighlightRange } from './types';

export interface VisibleHighlightEntry {
  id: string;
  start: number;
  end: number;
  startPx: number;
  endPx: number;
  color: string;
}

export interface BrushDragSession {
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

export interface ResizeDragSession {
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

export interface MoveDragSession {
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

export interface PanDragSession {
  pointerId: number;
  startClientX: number;
  plotWidth: number;
  initialStart: number;
  initialEnd: number;
  lastStart: number;
  lastEnd: number;
  active: boolean;
  shiftClickFrame: number | null;
  additiveShiftClick: boolean;
}

export interface SelectedHighlightOverlay {
  id: string;
  start: number;
  end: number;
  leftPx: number;
  rightPx: number;
  widthPx: number;
  centerPx: number;
  color: string;
}

export interface BrushOverlayState {
  mode: GraphDragMode;
  leftPx: number;
  widthPx: number;
  startDisplayFrame: number;
  endDisplayFrame: number;
  frameSpan: number;
  labelText: string;
  alignRight: boolean;
}

export interface VisibleHighlightProjectionInput {
  highlightRanges: readonly HighlightRange[];
  series: readonly ChartSeriesInput[];
  frameCount: number;
  frameOffset: number;
  curStart: number;
  curEnd: number;
  projectFrameToPixel: (displayFrame: number) => number;
}

export function buildVisibleHighlights(input: VisibleHighlightProjectionInput): VisibleHighlightEntry[] {
  const { highlightRanges, series, frameCount, frameOffset, curStart, curEnd, projectFrameToPixel } = input;
  if (frameCount <= 0) {
    return [];
  }

  const domainMin = frameOffset;
  const domainMax = frameOffset + Math.max(frameCount - 1, 0);
  const axisMin = frameOffset + curStart;
  const axisMax = Math.max(frameOffset + curEnd, axisMin + 1);
  const entries: VisibleHighlightEntry[] = [];

  for (let index = 0; index < highlightRanges.length; index++) {
    const range = highlightRanges[index];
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

    entries.push({
      id: resolveHighlightId(range, index),
      start: clampedStart,
      end: clampedEnd,
      startPx: projectFrameToPixel(visibleStart),
      endPx: projectFrameToPixel(visibleEnd),
      color: range.color?.trim() || defaultHighlightColor(index),
    });
  }

  return entries;
}

export const EDGE_HIT_TOLERANCE_PX = 8;

export function findHighlightEdgeHit(
  offsetX: number,
  visibleHighlights: readonly VisibleHighlightEntry[],
  selectedHighlightId: string | null,
  tolerancePx = EDGE_HIT_TOLERANCE_PX,
): { entry: VisibleHighlightEntry; edge: 'start' | 'end' } | null {
  let best: { entry: VisibleHighlightEntry; edge: 'start' | 'end'; distance: number; selected: boolean } | null = null;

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

    if (distance > tolerancePx) {
      continue;
    }

    const selected = selectedHighlightId === entry.id;
    if (best === null || (selected && !best.selected) || (selected === best.selected && distance < best.distance)) {
      best = { entry, edge, distance, selected };
    }
  }

  return best !== null ? { entry: best.entry, edge: best.edge } : null;
}

export function findHighlightBodyHit(
  offsetX: number,
  visibleHighlights: readonly VisibleHighlightEntry[],
  selectedHighlightId: string | null = null,
): VisibleHighlightEntry | null {
  let topmostHit: VisibleHighlightEntry | null = null;

  for (let index = visibleHighlights.length - 1; index >= 0; index--) {
    const entry = visibleHighlights[index];
    const leftPx = Math.min(entry.startPx, entry.endPx);
    const rightPx = Math.max(entry.startPx, entry.endPx);
    if (offsetX >= leftPx && offsetX <= rightPx) {
      if (selectedHighlightId !== null && entry.id === selectedHighlightId) {
        return entry;
      }

      if (topmostHit === null) {
        topmostHit = entry;
      }
    }
  }

  return topmostHit;
}

export function findOverlappingHighlightsAtFrame(
  displayFrame: number,
  visibleHighlights: readonly VisibleHighlightEntry[],
): VisibleHighlightEntry[] {
  const matches: VisibleHighlightEntry[] = [];

  for (const entry of visibleHighlights) {
    if (displayFrame >= entry.start && displayFrame <= entry.end) {
      matches.push(entry);
    }
  }

  return matches;
}

export function pickNextOverlappingHighlightId(
  overlappingHighlights: readonly VisibleHighlightEntry[],
  currentSelectedId: string | null,
): string | null {
  if (overlappingHighlights.length < 2) {
    return null;
  }

  const stackOrder = [...overlappingHighlights].reverse();
  const currentIndex =
    currentSelectedId !== null ? stackOrder.findIndex((entry) => entry.id === currentSelectedId) : -1;
  const nextIndex = currentIndex >= 0 ? (currentIndex + 1) % stackOrder.length : 0;
  return stackOrder[nextIndex].id;
}

export function computePannedWindow(
  initialStart: number,
  initialEnd: number,
  deltaPx: number,
  plotWidth: number,
  maxLocalFrame: number,
): { start: number; end: number } {
  const safeMax = Math.max(0, Math.floor(maxLocalFrame));
  const clampedStart = Math.max(0, Math.min(safeMax, Math.floor(initialStart)));
  const clampedEnd = Math.max(clampedStart, Math.min(safeMax, Math.ceil(initialEnd)));
  const span = clampedEnd - clampedStart;

  if (span <= 0 || span >= safeMax || plotWidth <= 0) {
    return { start: clampedStart, end: clampedEnd };
  }

  const deltaFrames = Math.round((-deltaPx / plotWidth) * span);
  const maxStart = Math.max(0, safeMax - span);
  const nextStart = Math.max(0, Math.min(maxStart, clampedStart + deltaFrames));
  return { start: nextStart, end: nextStart + span };
}

export function computeWheelZoomWindow(
  curStart: number,
  curEnd: number,
  maxLocalFrame: number,
  localAnchor: number,
  deltaY: number,
): { start: number; end: number } {
  const curSpan = Math.max(curEnd - curStart, 1);
  const clampedAnchor = Math.max(curStart, Math.min(curEnd, localAnchor));
  const anchorRatio = (clampedAnchor - curStart) / curSpan;
  const factor = deltaY < 0 ? 0.8 : 1.25;
  const nextSpan = Math.max(1, Math.min(maxLocalFrame, Math.round(curSpan * factor)));
  let nextStart = Math.round(clampedAnchor - anchorRatio * nextSpan);
  let nextEnd = nextStart + nextSpan;

  if (nextStart < 0) {
    nextStart = 0;
    nextEnd = Math.min(maxLocalFrame, nextSpan);
  } else if (nextEnd > maxLocalFrame) {
    nextEnd = maxLocalFrame;
    nextStart = Math.max(0, maxLocalFrame - nextSpan);
  }

  return { start: nextStart, end: nextEnd };
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }

  return target.isContentEditable;
}

export function isSpacePanBlockedTarget(target: EventTarget | null): boolean {
  if (isEditableTarget(target)) {
    return true;
  }

  if (!(target instanceof HTMLElement)) {
    return false;
  }

  return target.tagName === 'BUTTON' || target.tagName === 'A' || target.closest('button, a') !== null;
}
