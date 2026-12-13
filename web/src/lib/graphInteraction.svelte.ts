import { defaultHighlightColor } from './metricScale';
import { workspace, type WorkspaceStore } from './store/workspace.svelte';
import type { HighlightRange } from './types';

export type GraphDragMode = 'zoom' | 'highlight';
export type { HighlightRange } from './types';

class GraphInteractionState {
  dragMode: GraphDragMode = $state('zoom');
  anchorFrame: number | null = $state(null);
  private boundStore: WorkspaceStore = $state(workspace);

  get store(): WorkspaceStore {
    return this.boundStore;
  }

  get highlightRanges(): HighlightRange[] {
    return this.boundStore.highlightRanges;
  }

  get highlightRange(): HighlightRange | null {
    return this.boundStore.highlightRanges[0] ?? null;
  }

  bindStore(store: WorkspaceStore): () => void {
    const previous = this.boundStore;
    this.boundStore = store;
    return () => {
      if (this.boundStore === store) {
        this.boundStore = previous;
      }
    };
  }

  setDragMode(mode: GraphDragMode): void {
    this.dragMode = mode;
  }

  setAnchorFrame(frame: number | null): void {
    if (frame === null || !Number.isFinite(frame)) {
      this.anchorFrame = null;
      return;
    }

    this.anchorFrame = Math.max(0, Math.round(frame));
  }

  setHighlightRange(range: HighlightRange | null): void {
    if (range == null) {
      this.clearHighlightRange();
      return;
    }

    if (!Number.isFinite(range.start) || !Number.isFinite(range.end)) {
      return;
    }

    const start = Math.max(0, Math.round(Math.min(range.start, range.end)));
    const end = Math.max(start, Math.round(Math.max(range.start, range.end)));
    const color = range.color ?? defaultHighlightColor(0);

    this.boundStore.setHighlightRanges([
      {
        ...range,
        start,
        end,
        color,
      },
    ]);
    this.anchorFrame = end;
  }

  addHighlightRange(range: HighlightRange): void {
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end)) {
      return;
    }

    const start = Math.max(0, Math.round(Math.min(range.start, range.end)));
    const end = Math.max(start, Math.round(Math.max(range.start, range.end)));
    const added = this.boundStore.addHighlightRange({
      ...range,
      start,
      end,
    });

    if (added !== null) {
      this.anchorFrame = end;
    }
  }

  applyShiftClick(clickedFrame: number, additive: boolean): void {
    if (!Number.isFinite(clickedFrame)) {
      return;
    }

    const safeClicked = Math.max(0, Math.round(clickedFrame));
    const anchor = this.anchorFrame ?? safeClicked;
    if (this.anchorFrame === null) {
      this.anchorFrame = safeClicked;
    }

    const start = Math.min(anchor, safeClicked);
    const end = Math.max(anchor, safeClicked);

    if (additive) {
      this.boundStore.addHighlightRange({ start, end });
    } else {
      const existingColor = this.boundStore.highlightRanges[0]?.color ?? defaultHighlightColor(0);
      this.boundStore.setHighlightRanges([{ start, end, color: existingColor }]);
    }
  }

  clearHighlightRange(): void {
    this.boundStore.clearHighlightRanges();
    this.anchorFrame = null;
  }

  clearHighlightRanges(): void {
    this.clearHighlightRange();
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
