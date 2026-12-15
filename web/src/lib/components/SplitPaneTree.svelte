<script lang="ts">
  import {
    collectVerticalChildren,
    computeVerticalChildHeight,
    getLayoutNodeRowKey,
    MAX_ROW_HEIGHT_PX,
    MIN_ROW_HEIGHT_PX,
  } from '../layoutTree';
  import type {
    DropZoneDirection,
    EditorPaneState,
    FormulaExpression,
    FormulaTab,
    GraphTab,
    LayoutNode,
    MetricKind,
    PaneOrientation,
    WorkspaceDataset,
  } from '../types';
  import EditorPane from './EditorPane.svelte';
  import SplitPaneTree from './SplitPaneTree.svelte';

  interface PaneLookupEntry {
    pane: EditorPaneState;
    paneIndex: number;
  }

  interface Props {
    node: LayoutNode;
    insideHorizontal?: boolean;
    panesById: ReadonlyMap<string, PaneLookupEntry>;
    paneCount: number;
    activePaneId: string | null;
    flashedPaneId?: string | null;
    otherPanesFor: (paneId: string) => { id: string; label: string }[];
    datasets: WorkspaceDataset[];
    frameCount: number;
    frameOffset: number;
    windowStart: number;
    windowEnd: number;
    fps: number | null;
    canSplit: boolean;
    rowHeights: Record<string, number>;
    onResizeSplit: (splitId: string, ratio: number, recordHistory?: boolean) => void;
    onResizeRow: (rowKey: string, heightPx: number, recordHistory?: boolean) => void;
    onResetRowHeight: (rowKey: string) => void;
    onFocusPane: (paneId: string) => void;
    onSelectTab: (paneId: string, tabId: string) => void;
    onOpenGraphTab: (paneId: string, datasetId: string, split?: boolean) => void;
    onFocusOrOpenGraphTab?: (paneId: string, datasetId: string, duplicate?: boolean) => void;
    onOpenAnalyticsTab: (paneId: string, datasetId: string, split?: boolean) => void;
    onOpenFormulaTab?: (paneId: string, split?: boolean) => void;
    onRenameTab: (paneId: string, tabId: string, title: string) => void;
    onDuplicateTab: (paneId: string, tabId: string) => void;
    onCloseTab: (paneId: string, tabId: string) => void;
    onReorderTabs: (paneId: string, fromIndex: number, toIndex: number) => void;
    onMoveTabToPane: (fromPaneId: string, tabId: string, toPaneId: string) => void;
    onReceiveExternalTab: (fromPaneId: string, tabId: string, toPaneId: string, targetIndex?: number) => void;
    onDockTab: (fromPaneId: string, tabId: string, targetPaneId: string, direction: DropZoneDirection) => void;
    onDockPane?: (sourcePaneId: string, targetPaneId: string, direction: DropZoneDirection) => void;
    onSplitPane: (paneId: string, orientation: PaneOrientation) => void;
    onClosePane: (paneId: string) => void;
    onUpdateGraphTab: (paneId: string, tabId: string, patch: Partial<Omit<GraphTab, 'id' | 'kind'>>) => void;
    onUpdateFormulaTab?: (paneId: string, tabId: string, patch: Partial<Omit<FormulaTab, 'id' | 'kind'>>) => void;
    onAddFormulaExpression?: (
      paneId: string,
      tabId: string,
      initial?: { expression?: string; label?: string },
    ) => FormulaExpression | null;
    onUpdateFormulaExpression?: (
      paneId: string,
      tabId: string,
      exprId: string,
      patch: Partial<Omit<FormulaExpression, 'id'>>,
      recordHistory?: boolean,
    ) => void;
    onRemoveFormulaExpression?: (paneId: string, tabId: string, exprId: string) => void;
    onReorderFormulaExpressions?: (paneId: string, tabId: string, fromIndex: number, toIndex: number) => void;
    detachedFormulaTabIds?: ReadonlySet<string>;
    resolveFormulaTab?: (formulaTabId: string) => { paneId: string; tab: FormulaTab } | null;
    onDetachFormulaEditor?: (paneId: string, formulaTabId: string) => void;
    onSetMetric: (datasetId: string, metric: MetricKind) => void;
    onSetQnormExp: (datasetId: string, qnormExp: number) => void;
    onSetOutlierSigma: (paneId: string, tabId: string, sigma: number) => void;
    onSetDatasetOutlierSigma: (datasetId: string, sigma: number) => void;
    onToggleOverlay: (paneId: string, tabId: string, datasetId: string) => void;
    onWindowChange: (startLocal: number, endLocal: number) => void;
    onZoomToFrame: (displayFrame: number, radius?: number) => void;
  }

  let {
    node,
    insideHorizontal = false,
    panesById,
    paneCount,
    activePaneId,
    flashedPaneId = null,
    otherPanesFor,
    datasets,
    frameCount,
    frameOffset,
    windowStart,
    windowEnd,
    fps,
    canSplit,
    rowHeights,
    onResizeSplit,
    onResizeRow,
    onResetRowHeight,
    onFocusPane,
    onSelectTab,
    onOpenGraphTab,
    onFocusOrOpenGraphTab,
    onOpenAnalyticsTab,
    onOpenFormulaTab,
    onRenameTab,
    onDuplicateTab,
    onCloseTab,
    onReorderTabs,
    onMoveTabToPane,
    onReceiveExternalTab,
    onDockTab,
    onDockPane,
    onSplitPane,
    onClosePane,
    onUpdateGraphTab,
    onUpdateFormulaTab,
    onAddFormulaExpression,
    onUpdateFormulaExpression,
    onRemoveFormulaExpression,
    onReorderFormulaExpressions,
    detachedFormulaTabIds,
    resolveFormulaTab,
    onDetachFormulaEditor,
    onSetMetric,
    onSetQnormExp,
    onSetOutlierSigma,
    onSetDatasetOutlierSigma,
    onToggleOverlay,
    onWindowChange,
    onZoomToFrame,
  }: Props = $props();

  let containerEl: HTMLDivElement | undefined = $state();
  let dragging = $state(false);
  let draggingRowKey = $state<string | null>(null);
  let dragPointerId = $state<number | null>(null);
  let rowDragStartY = 0;
  let rowDragStartHeight = 0;
  let dragRecorded = false;

  const leafEntry = $derived(node.kind === 'leaf' ? (panesById.get(node.paneId) ?? null) : null);
  const verticalChildren = $derived(
    node.kind === 'split' && node.orientation === 'vertical' ? collectVerticalChildren(node) : [],
  );

  function handleGutterPointerDown(event: PointerEvent): void {
    if (node.kind !== 'split' || node.orientation !== 'horizontal' || event.button !== 0) {
      return;
    }

    event.preventDefault();
    dragging = true;
    dragRecorded = false;
    dragPointerId = event.pointerId;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }

  function handleGutterPointerMove(event: PointerEvent): void {
    if (node.kind !== 'split' || !dragging || dragPointerId !== event.pointerId || !containerEl) {
      return;
    }

    const rect = containerEl.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }

    onResizeSplit(node.id, (event.clientX - rect.left) / rect.width, !dragRecorded);
    dragRecorded = true;
  }

  function endGutterDrag(event: PointerEvent): void {
    if (!dragging || dragPointerId !== event.pointerId) {
      return;
    }

    const target = event.currentTarget as HTMLElement;
    if (target.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture?.(event.pointerId);
    }

    dragging = false;
    dragRecorded = false;
    dragPointerId = null;
  }

  function handleGutterDoubleClick(): void {
    if (node.kind !== 'split' || node.orientation !== 'horizontal') {
      return;
    }

    onResizeSplit(node.id, 0.5, true);
  }

  function handleGutterKeydown(event: KeyboardEvent): void {
    if (node.kind !== 'split' || node.orientation !== 'horizontal') {
      return;
    }

    const step = 0.05;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onResizeSplit(node.id, node.ratio - step, true);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onResizeSplit(node.id, node.ratio + step, true);
    }
  }

  function handleRowGutterPointerDown(event: PointerEvent, rowKey: string, currentHeight: number): void {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    draggingRowKey = rowKey;
    dragPointerId = event.pointerId;
    rowDragStartY = event.clientY;
    rowDragStartHeight = currentHeight;
    dragRecorded = false;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }

  function handleRowGutterPointerMove(event: PointerEvent): void {
    if (draggingRowKey === null || dragPointerId !== event.pointerId) {
      return;
    }

    const nextHeight = rowDragStartHeight + (event.clientY - rowDragStartY);
    onResizeRow(draggingRowKey, nextHeight, !dragRecorded);
    dragRecorded = true;
  }

  function endRowGutterDrag(event: PointerEvent): void {
    if (draggingRowKey === null || dragPointerId !== event.pointerId) {
      return;
    }

    const target = event.currentTarget as HTMLElement;
    if (target.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture?.(event.pointerId);
    }

    draggingRowKey = null;
    dragRecorded = false;
    dragPointerId = null;
  }

  function handleRowGutterKeydown(event: KeyboardEvent, rowKey: string, currentHeight: number): void {
    const step = 32;
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      onResizeRow(rowKey, currentHeight - step, true);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      onResizeRow(rowKey, currentHeight + step, true);
    }
  }
</script>

{#if node.kind === 'leaf'}
  {#if leafEntry !== null}
    {@const pane = leafEntry.pane}
    {#snippet paneContent()}
      <EditorPane
        {pane}
        paneIndex={leafEntry.paneIndex}
        {paneCount}
        isActivePane={activePaneId === pane.id}
        flashed={flashedPaneId === pane.id}
        otherPanes={otherPanesFor(pane.id)}
        {datasets}
        {frameCount}
        {frameOffset}
        {windowStart}
        {windowEnd}
        {fps}
        {canSplit}
        onFocusPane={() => onFocusPane(pane.id)}
        onSelectTab={(tabId) => onSelectTab(pane.id, tabId)}
        onOpenGraphTab={(datasetId, split) => onOpenGraphTab(pane.id, datasetId, split)}
        onFocusOrOpenGraphTab={onFocusOrOpenGraphTab
          ? (datasetId, duplicate) => onFocusOrOpenGraphTab(pane.id, datasetId, duplicate)
          : undefined}
        onOpenAnalyticsTab={(datasetId, split) => onOpenAnalyticsTab(pane.id, datasetId, split)}
        onOpenFormulaTab={onOpenFormulaTab ? (split) => onOpenFormulaTab(pane.id, split) : undefined}
        onRenameTab={(tabId, title) => onRenameTab(pane.id, tabId, title)}
        onDuplicateTab={(tabId) => onDuplicateTab(pane.id, tabId)}
        onCloseTab={(tabId) => onCloseTab(pane.id, tabId)}
        onReorderTabs={(fromIndex, toIndex) => onReorderTabs(pane.id, fromIndex, toIndex)}
        onMoveTabToPane={(tabId, toPaneId) => onMoveTabToPane(pane.id, tabId, toPaneId)}
        onReceiveExternalTab={(fromPaneId, tabId, targetIndex) =>
          onReceiveExternalTab(fromPaneId, tabId, pane.id, targetIndex)}
        onDockTab={(fromPaneId, tabId, direction) => onDockTab(fromPaneId, tabId, pane.id, direction)}
        onDockPane={onDockPane ? (sourcePaneId, direction) => onDockPane(sourcePaneId, pane.id, direction) : undefined}
        onSplitPane={(orientation) => onSplitPane(pane.id, orientation)}
        onClosePane={() => onClosePane(pane.id)}
        onUpdateGraphTab={(tabId, patch) => onUpdateGraphTab(pane.id, tabId, patch)}
        onUpdateFormulaTab={onUpdateFormulaTab
          ? (tabId, patch) => onUpdateFormulaTab(pane.id, tabId, patch)
          : undefined}
        onAddFormulaExpression={onAddFormulaExpression
          ? (tabId, initial) => onAddFormulaExpression(pane.id, tabId, initial)
          : undefined}
        onUpdateFormulaExpression={onUpdateFormulaExpression
          ? (tabId, exprId, patch, recordHistory) =>
              onUpdateFormulaExpression(pane.id, tabId, exprId, patch, recordHistory)
          : undefined}
        onRemoveFormulaExpression={onRemoveFormulaExpression
          ? (tabId, exprId) => onRemoveFormulaExpression(pane.id, tabId, exprId)
          : undefined}
        onReorderFormulaExpressions={onReorderFormulaExpressions
          ? (tabId, fromIndex, toIndex) => onReorderFormulaExpressions(pane.id, tabId, fromIndex, toIndex)
          : undefined}
        {detachedFormulaTabIds}
        {resolveFormulaTab}
        onDetachFormulaEditor={onDetachFormulaEditor
          ? (formulaTabId) => onDetachFormulaEditor(pane.id, formulaTabId)
          : undefined}
        onFocusTab={onSelectTab}
        {onSetMetric}
        {onSetQnormExp}
        onSetOutlierSigma={(tabId, sigma) => onSetOutlierSigma(pane.id, tabId, sigma)}
        {onSetDatasetOutlierSigma}
        onToggleOverlay={(tabId, datasetId) => onToggleOverlay(pane.id, tabId, datasetId)}
        {onWindowChange}
        {onZoomToFrame}
      />
    {/snippet}

    {#if insideHorizontal}
      <div class="flex min-h-[320px] min-w-0 flex-1 flex-col">
        {@render paneContent()}
      </div>
    {:else}
      {@render paneContent()}
    {/if}
  {/if}
{:else if node.orientation === 'horizontal'}
  <div
    bind:this={containerEl}
    data-split-node={node.id}
    data-split-orientation="horizontal"
    class="flex min-h-0 min-w-0 flex-1 flex-row items-stretch"
  >
    <div class="flex min-h-0 min-w-0 flex-col" style:flex="{node.ratio} 1 0px">
      <SplitPaneTree
        node={node.first}
        insideHorizontal={true}
        {panesById}
        {paneCount}
        {activePaneId}
        {flashedPaneId}
        {otherPanesFor}
        {datasets}
        {frameCount}
        {frameOffset}
        {windowStart}
        {windowEnd}
        {fps}
        {canSplit}
        {rowHeights}
        {onResizeSplit}
        {onResizeRow}
        {onResetRowHeight}
        {onFocusPane}
        {onSelectTab}
        {onOpenGraphTab}
        {onFocusOrOpenGraphTab}
        {onOpenAnalyticsTab}
        {onOpenFormulaTab}
        {onRenameTab}
        {onDuplicateTab}
        {onCloseTab}
        {onReorderTabs}
        {onMoveTabToPane}
        {onReceiveExternalTab}
        {onDockTab}
        {onDockPane}
        {onSplitPane}
        {onClosePane}
        {onUpdateGraphTab}
        {onUpdateFormulaTab}
        {onAddFormulaExpression}
        {onUpdateFormulaExpression}
        {onRemoveFormulaExpression}
        {onReorderFormulaExpressions}
        {detachedFormulaTabIds}
        {resolveFormulaTab}
        {onDetachFormulaEditor}
        {onSetMetric}
        {onSetQnormExp}
        {onSetOutlierSigma}
        {onSetDatasetOutlierSigma}
        {onToggleOverlay}
        {onWindowChange}
        {onZoomToFrame}
      />
    </div>

    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      role="separator"
      tabindex="0"
      aria-label="Resize panes"
      aria-orientation="vertical"
      aria-valuenow={Math.round(node.ratio * 100)}
      aria-valuemin={15}
      aria-valuemax={85}
      data-split-gutter={node.id}
      onpointerdown={handleGutterPointerDown}
      onpointermove={handleGutterPointerMove}
      onpointerup={endGutterDrag}
      onpointercancel={endGutterDrag}
      ondblclick={handleGutterDoubleClick}
      onkeydown={handleGutterKeydown}
      class="group flex w-2.5 shrink-0 cursor-col-resize items-center justify-center select-none focus-visible:outline-2 focus-visible:outline-accent"
    >
      <span
        aria-hidden="true"
        class="h-full w-0.5 rounded-full transition-colors {dragging
          ? 'bg-accent'
          : 'bg-transparent group-hover:bg-accent/60'}"
      ></span>
    </div>

    <div class="flex min-h-0 min-w-0 flex-col" style:flex="{1 - node.ratio} 1 0px">
      <SplitPaneTree
        node={node.second}
        insideHorizontal={true}
        {panesById}
        {paneCount}
        {activePaneId}
        {flashedPaneId}
        {otherPanesFor}
        {datasets}
        {frameCount}
        {frameOffset}
        {windowStart}
        {windowEnd}
        {fps}
        {canSplit}
        {rowHeights}
        {onResizeSplit}
        {onResizeRow}
        {onResetRowHeight}
        {onFocusPane}
        {onSelectTab}
        {onOpenGraphTab}
        {onFocusOrOpenGraphTab}
        {onOpenAnalyticsTab}
        {onOpenFormulaTab}
        {onRenameTab}
        {onDuplicateTab}
        {onCloseTab}
        {onReorderTabs}
        {onMoveTabToPane}
        {onReceiveExternalTab}
        {onDockTab}
        {onDockPane}
        {onSplitPane}
        {onClosePane}
        {onUpdateGraphTab}
        {onUpdateFormulaTab}
        {onAddFormulaExpression}
        {onUpdateFormulaExpression}
        {onRemoveFormulaExpression}
        {onReorderFormulaExpressions}
        {detachedFormulaTabIds}
        {resolveFormulaTab}
        {onDetachFormulaEditor}
        {onSetMetric}
        {onSetQnormExp}
        {onSetOutlierSigma}
        {onSetDatasetOutlierSigma}
        {onToggleOverlay}
        {onWindowChange}
        {onZoomToFrame}
      />
    </div>
  </div>
{:else}
  <div
    bind:this={containerEl}
    data-split-node={node.id}
    data-split-orientation="vertical"
    class="flex min-h-0 min-w-0 flex-col {insideHorizontal ? 'flex-1' : ''}"
  >
    {#each verticalChildren as child, childIndex (getLayoutNodeRowKey(child))}
      {@const rowKey = getLayoutNodeRowKey(child)}
      {@const rowHeight = computeVerticalChildHeight(child, rowHeights)}
      <div
        data-vertical-row={rowKey}
        class="flex min-w-0 flex-col {insideHorizontal ? 'min-h-[260px]' : 'min-h-0 shrink-0'}"
        style:flex={insideHorizontal ? `${rowHeight} 1 0px` : undefined}
        style:height={insideHorizontal ? undefined : `${rowHeight}px`}
      >
        <SplitPaneTree
          node={child}
          {panesById}
          {paneCount}
          {activePaneId}
          {flashedPaneId}
          {otherPanesFor}
          {datasets}
          {frameCount}
          {frameOffset}
          {windowStart}
          {windowEnd}
          {fps}
          {canSplit}
          {rowHeights}
          {onResizeSplit}
          {onResizeRow}
          {onResetRowHeight}
          {onFocusPane}
          {onSelectTab}
          {onOpenGraphTab}
          {onFocusOrOpenGraphTab}
          {onOpenAnalyticsTab}
          {onOpenFormulaTab}
          {onRenameTab}
          {onDuplicateTab}
          {onCloseTab}
          {onReorderTabs}
          {onMoveTabToPane}
          {onReceiveExternalTab}
          {onDockTab}
          {onDockPane}
          {onSplitPane}
          {onClosePane}
          {onUpdateGraphTab}
          {onUpdateFormulaTab}
          {onAddFormulaExpression}
          {onUpdateFormulaExpression}
          {onRemoveFormulaExpression}
          {onReorderFormulaExpressions}
          {detachedFormulaTabIds}
          {resolveFormulaTab}
          {onDetachFormulaEditor}
          {onSetMetric}
          {onSetQnormExp}
          {onSetOutlierSigma}
          {onSetDatasetOutlierSigma}
          {onToggleOverlay}
          {onWindowChange}
          {onZoomToFrame}
        />
      </div>

      {#if childIndex < verticalChildren.length - 1}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <div
          role="separator"
          tabindex="0"
          aria-label="Resize row height"
          aria-orientation="horizontal"
          aria-valuenow={rowHeight}
          aria-valuemin={MIN_ROW_HEIGHT_PX}
          aria-valuemax={MAX_ROW_HEIGHT_PX}
          data-row-resize-gutter={rowKey}
          title="Drag to resize row height (double-click to reset)"
          onpointerdown={(event) => handleRowGutterPointerDown(event, rowKey, rowHeight)}
          onpointermove={handleRowGutterPointerMove}
          onpointerup={endRowGutterDrag}
          onpointercancel={endRowGutterDrag}
          ondblclick={() => onResetRowHeight(rowKey)}
          onkeydown={(event) => handleRowGutterKeydown(event, rowKey, rowHeight)}
          class="group flex h-2.5 shrink-0 cursor-row-resize items-center justify-center select-none focus-visible:outline-2 focus-visible:outline-accent"
        >
          <span
            aria-hidden="true"
            class="h-0.5 w-full rounded-full transition-colors {draggingRowKey === rowKey
              ? 'bg-accent'
              : 'bg-transparent group-hover:bg-accent/60'}"
          ></span>
        </div>
      {/if}
    {/each}
  </div>
{/if}
