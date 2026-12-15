import type { EditorPaneState, EditorTab, HighlightRange, LayoutNode, PaneOrientation } from '../types';

export const MAX_HISTORY_ENTRIES = 50;

export interface WorkspaceHistorySnapshot {
  layoutTree: LayoutNode | null;
  panes: EditorPaneState[];
  activePaneId: string | null;
  paneOrientation: PaneOrientation;
  windowStart: number;
  windowEnd: number;
  highlightRanges: HighlightRange[];
  rowHeights: Record<string, number>;
}

function cloneLayoutNode(node: LayoutNode | null): LayoutNode | null {
  if (node === null) {
    return null;
  }

  if (node.kind === 'leaf') {
    return { kind: 'leaf', paneId: node.paneId };
  }

  return {
    kind: 'split',
    id: node.id,
    orientation: node.orientation,
    ratio: node.ratio,
    first: cloneLayoutNode(node.first)!,
    second: cloneLayoutNode(node.second)!,
  };
}

function cloneTab(tab: EditorTab): EditorTab {
  if (tab.kind === 'graph') {
    return {
      ...tab,
      datasetIds: [...tab.datasetIds],
    };
  }

  if (tab.kind === 'formula') {
    return {
      ...tab,
      expressions: tab.expressions.map((expr) => ({ ...expr })),
    };
  }

  return { ...tab };
}

function clonePane(pane: EditorPaneState): EditorPaneState {
  return {
    id: pane.id,
    activeTabId: pane.activeTabId,
    tabs: pane.tabs.map(cloneTab),
  };
}

function cloneHighlightRange(range: HighlightRange): HighlightRange {
  return {
    ...range,
    datasetIds: Array.isArray(range.datasetIds) ? [...range.datasetIds] : range.datasetIds,
  };
}

export function cloneHistorySnapshot(snapshot: WorkspaceHistorySnapshot): WorkspaceHistorySnapshot {
  return {
    layoutTree: cloneLayoutNode(snapshot.layoutTree),
    panes: snapshot.panes.map(clonePane),
    activePaneId: snapshot.activePaneId,
    paneOrientation: snapshot.paneOrientation,
    windowStart: snapshot.windowStart,
    windowEnd: snapshot.windowEnd,
    highlightRanges: snapshot.highlightRanges.map(cloneHighlightRange),
    rowHeights: { ...snapshot.rowHeights },
  };
}

export function applyHistorySnapshot(target: WorkspaceHistorySnapshot, snapshot: WorkspaceHistorySnapshot): void {
  target.layoutTree = snapshot.layoutTree;
  target.panes = snapshot.panes;
  target.activePaneId = snapshot.activePaneId;
  target.paneOrientation = snapshot.paneOrientation;
  target.windowStart = snapshot.windowStart;
  target.windowEnd = snapshot.windowEnd;
  target.highlightRanges = snapshot.highlightRanges;
  target.rowHeights = snapshot.rowHeights;
}

export class WorkspaceHistory {
  private undoStack: WorkspaceHistorySnapshot[] = [];
  private redoStack: WorkspaceHistorySnapshot[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = MAX_HISTORY_ENTRIES) {
    this.maxEntries = Math.max(1, Math.trunc(maxEntries));
  }

  get undoDepth(): number {
    return this.undoStack.length;
  }

  get redoDepth(): number {
    return this.redoStack.length;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  record(snapshot: WorkspaceHistorySnapshot): void {
    this.undoStack.push(cloneHistorySnapshot(snapshot));
    if (this.undoStack.length > this.maxEntries) {
      this.undoStack.splice(0, this.undoStack.length - this.maxEntries);
    }

    this.redoStack = [];
  }

  undo(current: WorkspaceHistorySnapshot): WorkspaceHistorySnapshot | null {
    const previous = this.undoStack.pop();
    if (!previous) {
      return null;
    }

    this.redoStack.push(cloneHistorySnapshot(current));
    if (this.redoStack.length > this.maxEntries) {
      this.redoStack.splice(0, this.redoStack.length - this.maxEntries);
    }

    return cloneHistorySnapshot(previous);
  }

  redo(current: WorkspaceHistorySnapshot): WorkspaceHistorySnapshot | null {
    const next = this.redoStack.pop();
    if (!next) {
      return null;
    }

    this.undoStack.push(cloneHistorySnapshot(current));
    if (this.undoStack.length > this.maxEntries) {
      this.undoStack.splice(0, this.undoStack.length - this.maxEntries);
    }

    return cloneHistorySnapshot(next);
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}
