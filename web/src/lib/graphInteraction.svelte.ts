import { resolveHighlightId } from './chartOption';
import { pickNonConflictingOklchColor } from './oklchColor';
import { workspace, type WorkspaceStore } from './store/workspace.svelte';
import type { HighlightRange, PhaseOverlay } from './types';

export type GraphDragMode = 'zoom' | 'highlight' | 'select';
export type { HighlightRange, PhaseOverlay } from './types';

export interface FocusedFrameState {
  frame: number;
  token: number;
}

const DEFAULT_FOCUS_PULSE_MS = 3000;

class GraphInteractionState {
  dragMode: GraphDragMode = $state('zoom');
  anchorFrame: number | null = $state(null);
  selectedHighlightId: string | null = $state(null);
  focusedFrame: FocusedFrameState | null = $state(null);
  phaseOverlays: PhaseOverlay[] = $state([]);
  private boundStore: WorkspaceStore = $state(workspace);
  private nextHighlightId = 1;
  private nextFocusToken = 1;
  private focusTimer: ReturnType<typeof setTimeout> | null = null;

  private createHighlightId(): string {
    const id = `hl-local-${this.nextHighlightId}`;
    this.nextHighlightId += 1;
    return id;
  }

  private collectUsedColors(includeHighlights: boolean, extraColors: readonly string[] = []): string[] {
    const colors: string[] = [];

    for (const dataset of this.boundStore.datasets) {
      if (dataset.color.trim().length > 0) {
        colors.push(dataset.color);
      }
    }

    if (includeHighlights) {
      for (const range of this.boundStore.highlightRanges) {
        if (typeof range.color === 'string' && range.color.trim().length > 0) {
          colors.push(range.color);
        }
      }
    }

    for (const overlay of this.phaseOverlays) {
      if (overlay.color.trim().length > 0) {
        colors.push(overlay.color);
      }
    }

    for (const color of extraColors) {
      if (color.trim().length > 0) {
        colors.push(color);
      }
    }

    return colors;
  }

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

  selectHighlight(id: string | null): void {
    const trimmed = id?.trim();
    this.selectedHighlightId = trimmed && trimmed.length > 0 ? trimmed : null;
  }

  clearSelectedHighlight(): void {
    this.selectedHighlightId = null;
  }

  findHighlightIndexById(id: string): number {
    const target = id.trim();
    if (target.length === 0) {
      return -1;
    }

    return this.boundStore.highlightRanges.findIndex((range, index) => resolveHighlightId(range, index) === target);
  }

  updateHighlightRangeById(id: string, patch: Partial<Omit<HighlightRange, 'id'>>): void {
    const index = this.findHighlightIndexById(id);
    if (index < 0) {
      return;
    }

    this.boundStore.updateHighlightRange(index, patch);
  }

  removeHighlightById(id: string): boolean {
    const index = this.findHighlightIndexById(id);
    if (index < 0) {
      return false;
    }

    this.boundStore.removeHighlightRange(index);
    if (this.selectedHighlightId === id) {
      this.selectedHighlightId = null;
    }

    return true;
  }

  removeSelectedHighlight(): boolean {
    if (this.selectedHighlightId === null) {
      return false;
    }

    const removed = this.removeHighlightById(this.selectedHighlightId);
    if (!removed) {
      this.selectedHighlightId = null;
    }

    return removed;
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
    const color = range.color?.trim() || pickNonConflictingOklchColor(this.collectUsedColors(false));
    const id = range.id?.trim() || this.createHighlightId();

    this.boundStore.setHighlightRanges([
      {
        ...range,
        id,
        start,
        end,
        color,
      },
    ]);
    this.anchorFrame = end;
    if (this.selectedHighlightId !== null && this.selectedHighlightId !== id) {
      this.selectedHighlightId = null;
    }
  }

  addHighlightRange(range: HighlightRange): void {
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end)) {
      return;
    }

    const start = Math.max(0, Math.round(Math.min(range.start, range.end)));
    const end = Math.max(start, Math.round(Math.max(range.start, range.end)));
    const color = range.color?.trim() || pickNonConflictingOklchColor(this.collectUsedColors(true));
    const added = this.boundStore.addHighlightRange({
      ...range,
      start,
      end,
      color,
    });

    if (added !== null) {
      this.anchorFrame = end;
    }
  }

  applyShiftClick(clickedFrame: number, additive: boolean, originDatasetId?: string): void {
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
    const trimmedOrigin = originDatasetId?.trim() || undefined;

    if (additive) {
      const color = pickNonConflictingOklchColor(this.collectUsedColors(true));
      this.boundStore.addHighlightRange({
        start,
        end,
        color,
        ...(trimmedOrigin ? { originDatasetId: trimmedOrigin } : {}),
      });
    } else {
      const existing = this.boundStore.highlightRanges[0];
      const existingColor = existing?.color?.trim() || pickNonConflictingOklchColor(this.collectUsedColors(false));
      const id = existing?.id?.trim() || this.createHighlightId();
      const resolvedOrigin = trimmedOrigin || existing?.originDatasetId?.trim() || undefined;
      this.boundStore.setHighlightRanges([
        {
          id,
          start,
          end,
          color: existingColor,
          ...(resolvedOrigin ? { originDatasetId: resolvedOrigin } : {}),
        },
      ]);
      if (this.selectedHighlightId !== null && this.selectedHighlightId !== id) {
        this.selectedHighlightId = null;
      }
    }
  }

  togglePhaseOverlay(datasetId: string, period: number, phase: number, usedColors: readonly string[] = []): boolean {
    const safePeriod = Math.trunc(period);
    const safePhase = Math.trunc(phase);
    if (!Number.isFinite(safePeriod) || safePeriod <= 0 || !Number.isFinite(safePhase)) {
      return false;
    }
    if (safePhase < 0 || safePhase >= safePeriod) {
      return false;
    }

    const existingIndex = this.phaseOverlays.findIndex(
      (entry) => entry.datasetId === datasetId && entry.period === safePeriod && entry.phase === safePhase,
    );
    if (existingIndex >= 0) {
      this.phaseOverlays = this.phaseOverlays.filter((_, index) => index !== existingIndex);
      return false;
    }

    const color = pickNonConflictingOklchColor(this.collectUsedColors(true, usedColors));
    this.phaseOverlays = [
      ...this.phaseOverlays,
      {
        datasetId,
        period: safePeriod,
        phase: safePhase,
        color,
      },
    ];
    return true;
  }

  clearPhaseOverlays(datasetId?: string): void {
    if (datasetId === undefined) {
      this.phaseOverlays = [];
      return;
    }

    this.phaseOverlays = this.phaseOverlays.filter((entry) => entry.datasetId !== datasetId);
  }

  clearHighlightRange(): void {
    this.boundStore.clearHighlightRanges();
    this.anchorFrame = null;
    this.selectedHighlightId = null;
  }

  clearHighlightRanges(): void {
    this.clearHighlightRange();
  }

  pulseFrame(frame: number, durationMs: number = DEFAULT_FOCUS_PULSE_MS): void {
    if (!Number.isFinite(frame)) {
      return;
    }

    if (this.focusTimer !== null) {
      clearTimeout(this.focusTimer);
      this.focusTimer = null;
    }

    const safeFrame = Math.max(0, Math.round(frame));
    const token = this.nextFocusToken;
    this.nextFocusToken += 1;
    this.focusedFrame = { frame: safeFrame, token };

    const safeDuration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : DEFAULT_FOCUS_PULSE_MS;
    this.focusTimer = setTimeout(() => {
      if (this.focusedFrame?.token === token) {
        this.focusedFrame = null;
      }
      this.focusTimer = null;
    }, safeDuration);
  }

  clearFocusedFrame(): void {
    if (this.focusTimer !== null) {
      clearTimeout(this.focusTimer);
      this.focusTimer = null;
    }
    this.focusedFrame = null;
  }
}

export const graphInteraction = new GraphInteractionState();

export function setDragMode(mode: GraphDragMode): void {
  graphInteraction.setDragMode(mode);
}

export function selectHighlight(id: string | null): void {
  graphInteraction.selectHighlight(id);
}

export function clearSelectedHighlight(): void {
  graphInteraction.clearSelectedHighlight();
}

export function setHighlightRange(range: HighlightRange | null): void {
  graphInteraction.setHighlightRange(range);
}

export function clearHighlightRange(): void {
  graphInteraction.clearHighlightRange();
}

export function pulseFrame(frame: number, durationMs?: number): void {
  graphInteraction.pulseFrame(frame, durationMs);
}

export function clearFocusedFrame(): void {
  graphInteraction.clearFocusedFrame();
}
