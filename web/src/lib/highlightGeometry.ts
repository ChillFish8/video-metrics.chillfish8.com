export interface VisibleHighlightEntry {
  id: string;
  start: number;
  end: number;
  startPx: number;
  endPx: number;
  color: string;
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
