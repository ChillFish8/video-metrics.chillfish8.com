export const EDITOR_TAB_DRAG_MIME = 'application/x-editor-tab';
export const EDITOR_PANE_DRAG_MIME = 'application/x-editor-pane';

export interface ActiveTabDrag {
  kind: 'tab';
  paneId: string;
  tabId: string;
  index: number;
  sourceTabCount: number;
}

export interface ActivePaneDrag {
  kind: 'pane';
  paneId: string;
}

export type ActiveWorkspaceDrag = ActiveTabDrag | ActivePaneDrag;

class TabDragState {
  current: ActiveWorkspaceDrag | null = $state(null);

  begin(drag: Omit<ActiveTabDrag, 'kind'>): void {
    this.current = { kind: 'tab', ...drag };
  }

  startPaneDrag(paneId: string): void {
    this.current = { kind: 'pane', paneId };
  }

  end(): void {
    this.current = null;
  }
}

export const tabDrag = new TabDragState();
