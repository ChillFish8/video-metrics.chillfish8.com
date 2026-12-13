<script lang="ts">
  import type {
    DropZoneDirection,
    EditorPaneState,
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
    panesById: ReadonlyMap<string, PaneLookupEntry>;
    paneCount: number;
    activePaneId: string | null;
    otherPanesFor: (paneId: string) => { id: string; label: string }[];
    datasets: WorkspaceDataset[];
    frameCount: number;
    frameOffset: number;
    windowStart: number;
    windowEnd: number;
    fps: number | null;
    canSplit: boolean;
    onResizeSplit: (splitId: string, ratio: number) => void;
    onFocusPane: (paneId: string) => void;
    onSelectTab: (paneId: string, tabId: string) => void;
    onOpenGraphTab: (paneId: string, datasetId: string, split?: boolean) => void;
    onOpenAnalyticsTab: (paneId: string, datasetId: string, split?: boolean) => void;
    onRenameTab: (paneId: string, tabId: string, title: string) => void;
    onDuplicateTab: (paneId: string, tabId: string) => void;
    onCloseTab: (paneId: string, tabId: string) => void;
    onReorderTabs: (paneId: string, fromIndex: number, toIndex: number) => void;
    onMoveTabToPane: (fromPaneId: string, tabId: string, toPaneId: string) => void;
    onReceiveExternalTab: (fromPaneId: string, tabId: string, toPaneId: string, targetIndex?: number) => void;
    onDockTab: (fromPaneId: string, tabId: string, targetPaneId: string, direction: DropZoneDirection) => void;
    onSplitPane: (paneId: string, orientation: PaneOrientation) => void;
    onClosePane: (paneId: string) => void;
    onUpdateGraphTab: (paneId: string, tabId: string, patch: Partial<Omit<GraphTab, 'id' | 'kind'>>) => void;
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
    panesById,
    paneCount,
    activePaneId,
    otherPanesFor,
    datasets,
    frameCount,
    frameOffset,
    windowStart,
    windowEnd,
    fps,
    canSplit,
    onResizeSplit,
    onFocusPane,
    onSelectTab,
    onOpenGraphTab,
    onOpenAnalyticsTab,
    onRenameTab,
    onDuplicateTab,
    onCloseTab,
    onReorderTabs,
    onMoveTabToPane,
    onReceiveExternalTab,
    onDockTab,
    onSplitPane,
    onClosePane,
    onUpdateGraphTab,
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
  let dragPointerId = $state<number | null>(null);

  const leafEntry = $derived(node.kind === 'leaf' ? (panesById.get(node.paneId) ?? null) : null);

  function handleGutterPointerDown(event: PointerEvent): void {
    if (node.kind !== 'split' || event.button !== 0) {
      return;
    }

    event.preventDefault();
    dragging = true;
    dragPointerId = event.pointerId;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }

  function handleGutterPointerMove(event: PointerEvent): void {
    if (node.kind !== 'split' || !dragging || dragPointerId !== event.pointerId || !containerEl) {
      return;
    }

    const rect = containerEl.getBoundingClientRect();
    if (node.orientation === 'horizontal') {
      if (rect.width <= 0) return;
      onResizeSplit(node.id, (event.clientX - rect.left) / rect.width);
    } else {
      if (rect.height <= 0) return;
      onResizeSplit(node.id, (event.clientY - rect.top) / rect.height);
    }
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
    dragPointerId = null;
  }

  function handleGutterDoubleClick(): void {
    if (node.kind !== 'split') {
      return;
    }

    onResizeSplit(node.id, 0.5);
  }

  function handleGutterKeydown(event: KeyboardEvent): void {
    if (node.kind !== 'split') {
      return;
    }

    const step = 0.05;
    if (node.orientation === 'horizontal') {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        onResizeSplit(node.id, node.ratio - step);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        onResizeSplit(node.id, node.ratio + step);
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      onResizeSplit(node.id, node.ratio - step);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      onResizeSplit(node.id, node.ratio + step);
    }
  }
</script>

{#if node.kind === 'leaf'}
  {#if leafEntry !== null}
    {@const pane = leafEntry.pane}
    <EditorPane
      {pane}
      paneIndex={leafEntry.paneIndex}
      {paneCount}
      isActivePane={activePaneId === pane.id}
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
      onOpenAnalyticsTab={(datasetId, split) => onOpenAnalyticsTab(pane.id, datasetId, split)}
      onRenameTab={(tabId, title) => onRenameTab(pane.id, tabId, title)}
      onDuplicateTab={(tabId) => onDuplicateTab(pane.id, tabId)}
      onCloseTab={(tabId) => onCloseTab(pane.id, tabId)}
      onReorderTabs={(fromIndex, toIndex) => onReorderTabs(pane.id, fromIndex, toIndex)}
      onMoveTabToPane={(tabId, toPaneId) => onMoveTabToPane(pane.id, tabId, toPaneId)}
      onReceiveExternalTab={(fromPaneId, tabId, targetIndex) =>
        onReceiveExternalTab(fromPaneId, tabId, pane.id, targetIndex)}
      onDockTab={(fromPaneId, tabId, direction) => onDockTab(fromPaneId, tabId, pane.id, direction)}
      onSplitPane={(orientation) => onSplitPane(pane.id, orientation)}
      onClosePane={() => onClosePane(pane.id)}
      onUpdateGraphTab={(tabId, patch) => onUpdateGraphTab(pane.id, tabId, patch)}
      {onSetMetric}
      {onSetQnormExp}
      onSetOutlierSigma={(tabId, sigma) => onSetOutlierSigma(pane.id, tabId, sigma)}
      {onSetDatasetOutlierSigma}
      onToggleOverlay={(tabId, datasetId) => onToggleOverlay(pane.id, tabId, datasetId)}
      {onWindowChange}
      {onZoomToFrame}
    />
  {/if}
{:else}
  <div
    bind:this={containerEl}
    data-split-node={node.id}
    data-split-orientation={node.orientation}
    class="flex min-h-0 min-w-0 flex-1 {node.orientation === 'horizontal' ? 'flex-row' : 'flex-col'}"
  >
    <div class="flex min-h-0 min-w-0 flex-col" style:flex="{node.ratio} 1 0px">
      <SplitPaneTree
        node={node.first}
        {panesById}
        {paneCount}
        {activePaneId}
        {otherPanesFor}
        {datasets}
        {frameCount}
        {frameOffset}
        {windowStart}
        {windowEnd}
        {fps}
        {canSplit}
        {onResizeSplit}
        {onFocusPane}
        {onSelectTab}
        {onOpenGraphTab}
        {onOpenAnalyticsTab}
        {onRenameTab}
        {onDuplicateTab}
        {onCloseTab}
        {onReorderTabs}
        {onMoveTabToPane}
        {onReceiveExternalTab}
        {onDockTab}
        {onSplitPane}
        {onClosePane}
        {onUpdateGraphTab}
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
      aria-orientation={node.orientation === 'horizontal' ? 'vertical' : 'horizontal'}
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
      class="group flex shrink-0 items-center justify-center select-none focus-visible:outline-2 focus-visible:outline-accent {node.orientation ===
      'horizontal'
        ? 'w-2.5 cursor-col-resize'
        : 'h-2.5 cursor-row-resize'}"
    >
      <span
        aria-hidden="true"
        class="rounded-full transition-colors {node.orientation === 'horizontal'
          ? 'h-full w-0.5'
          : 'h-0.5 w-full'} {dragging ? 'bg-accent' : 'bg-transparent group-hover:bg-accent/60'}"
      ></span>
    </div>

    <div class="flex min-h-0 min-w-0 flex-col" style:flex="{1 - node.ratio} 1 0px">
      <SplitPaneTree
        node={node.second}
        {panesById}
        {paneCount}
        {activePaneId}
        {otherPanesFor}
        {datasets}
        {frameCount}
        {frameOffset}
        {windowStart}
        {windowEnd}
        {fps}
        {canSplit}
        {onResizeSplit}
        {onFocusPane}
        {onSelectTab}
        {onOpenGraphTab}
        {onOpenAnalyticsTab}
        {onRenameTab}
        {onDuplicateTab}
        {onCloseTab}
        {onReorderTabs}
        {onMoveTabToPane}
        {onReceiveExternalTab}
        {onDockTab}
        {onSplitPane}
        {onClosePane}
        {onUpdateGraphTab}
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
{/if}
