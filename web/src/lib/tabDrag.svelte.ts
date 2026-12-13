export const EDITOR_TAB_DRAG_MIME = 'application/x-editor-tab';

export interface ActiveTabDrag {
  paneId: string;
  tabId: string;
  index: number;
  sourceTabCount: number;
}

class TabDragState {
  current: ActiveTabDrag | null = $state(null);

  begin(drag: ActiveTabDrag): void {
    this.current = drag;
  }

  end(): void {
    this.current = null;
  }
}

export const tabDrag = new TabDragState();
