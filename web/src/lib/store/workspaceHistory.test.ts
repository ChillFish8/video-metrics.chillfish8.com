import { describe, expect, it } from 'vitest';

import { MAX_HISTORY_ENTRIES, WorkspaceHistory, type WorkspaceHistorySnapshot } from './workspaceHistory';

function makeSnapshot(windowEnd: number, rowHeight = 460): WorkspaceHistorySnapshot {
  return {
    layoutTree: { kind: 'leaf', paneId: 'pane-1' },
    panes: [
      {
        id: 'pane-1',
        activeTabId: 'tab-1',
        tabs: [
          {
            id: 'tab-1',
            kind: 'graph',
            title: `View ${windowEnd}`,
            datasetIds: ['ds-1'],
            invertY: false,
            showThreeNorm: true,
            showQnorm: false,
            showInfNorm: false,
            outlierMode: 'markers',
            showShifts: true,
            showRollingBaseline: false,
            showReferenceBands: false,
            outlierSigma: 3.5,
          },
        ],
      },
    ],
    activePaneId: 'pane-1',
    paneOrientation: 'vertical',
    windowStart: 0,
    windowEnd,
    highlightRanges: [{ id: 'hl-1', start: 10, end: windowEnd, datasetIds: ['ds-1'] }],
    rowHeights: { 'pane-1': rowHeight },
  };
}

describe('WorkspaceHistory', () => {
  it('supports undo, redo, deep-cloned isolation, and clears redo stack on new edits', () => {
    const history = new WorkspaceHistory();
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
    expect(history.undo(makeSnapshot(100))).toBeNull();
    expect(history.redo(makeSnapshot(100))).toBeNull();

    const state0 = makeSnapshot(100, 460);
    history.record(state0);

    // Mutating the original snapshot after recording must not corrupt history.
    state0.windowEnd = 999;
    state0.rowHeights['pane-1'] = 999;
    state0.highlightRanges[0].datasetIds = ['mutated'];

    const state1 = makeSnapshot(200, 520);
    history.record(state1);

    const state2 = makeSnapshot(300, 640);
    expect(history.undoDepth).toBe(2);
    expect(history.redoDepth).toBe(0);

    const undoneTo1 = history.undo(state2);
    expect(undoneTo1?.windowEnd).toBe(200);
    expect(undoneTo1?.rowHeights['pane-1']).toBe(520);
    expect(history.canRedo).toBe(true);
    expect(history.redoDepth).toBe(1);

    const undoneTo0 = history.undo(undoneTo1!);
    expect(undoneTo0?.windowEnd).toBe(100);
    expect(undoneTo0?.rowHeights['pane-1']).toBe(460);
    expect(undoneTo0?.highlightRanges[0].datasetIds).toEqual(['ds-1']);
    expect(history.canUndo).toBe(false);
    expect(history.redoDepth).toBe(2);

    const redoneTo1 = history.redo(undoneTo0!);
    expect(redoneTo1?.windowEnd).toBe(200);
    expect(redoneTo1?.rowHeights['pane-1']).toBe(520);

    // Recording a new edit clears the redo stack.
    history.record(redoneTo1!);
    expect(history.canRedo).toBe(false);
    expect(history.redoDepth).toBe(0);
    expect(history.undoDepth).toBe(2);
  });

  it('caps history depth at MAX_HISTORY_ENTRIES (50) and clears cleanly', () => {
    const history = new WorkspaceHistory();
    expect(MAX_HISTORY_ENTRIES).toBe(50);

    for (let i = 0; i < 65; i += 1) {
      history.record(makeSnapshot(i));
    }

    expect(history.undoDepth).toBe(50);

    let current = makeSnapshot(65);
    let poppedCount = 0;
    let oldestWindowEnd = -1;
    while (history.canUndo) {
      const prev = history.undo(current)!;
      oldestWindowEnd = prev.windowEnd;
      current = prev;
      poppedCount += 1;
    }

    expect(poppedCount).toBe(50);
    expect(oldestWindowEnd).toBe(15);
    expect(history.redoDepth).toBe(50);

    history.clear();
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
    expect(history.undoDepth).toBe(0);
    expect(history.redoDepth).toBe(0);
  });
});
