export type GraphDragMode = 'zoom' | 'highlight';

export interface HighlightRange {
  start: number;
  end: number;
}

class GraphInteractionState {
  dragMode: GraphDragMode = $state('zoom');
  highlightRange: HighlightRange | null = $state(null);

  setDragMode(mode: GraphDragMode): void {
    this.dragMode = mode;
  }

  setHighlightRange(range: HighlightRange | null): void {
    if (range == null) {
      this.highlightRange = null;
      return;
    }

    if (!Number.isFinite(range.start) || !Number.isFinite(range.end)) {
      return;
    }

    const start = Math.round(Math.min(range.start, range.end));
    const end = Math.round(Math.max(range.start, range.end));
    this.highlightRange = { start, end };
  }

  clearHighlightRange(): void {
    this.highlightRange = null;
  }
}

export const graphInteraction = new GraphInteractionState();

export function setDragMode(mode: GraphDragMode): void {
  graphInteraction.setDragMode(mode);
}

export function setHighlightRange(range: HighlightRange | null): void {
  graphInteraction.setHighlightRange(range);
}

export function clearHighlightRange(): void {
  graphInteraction.clearHighlightRange();
}
