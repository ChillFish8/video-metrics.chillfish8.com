<script lang="ts">
  import { X } from '@lucide/svelte';

  import { graphInteraction } from '../graphInteraction.svelte';
  import {
    collectVerticalChildren,
    computeMinLayoutHeight,
    countVerticalRows,
    getLayoutNodeRowKey,
    isUniformOrientation,
    MIN_ROW_HEIGHT_PX,
    resolveRowHeight,
    SPLIT_GUTTER_PX,
  } from '../layoutTree';
  import type { SavedSessionMetadata } from '../storage/sessionsDb';
  import { MAX_EDITOR_PANES, workspace, type FormulaTab, type WorkspaceStore } from '../store/workspace.svelte';
  import { EDITOR_PANE_DRAG_MIME, EDITOR_TAB_DRAG_MIME, tabDrag } from '../tabDrag.svelte';
  import Banner from '../ui/Banner.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import DatasetDrawer from './DatasetDrawer.svelte';
  import GlobalTimelineBar from './GlobalTimelineBar.svelte';
  import HeaderBar from './HeaderBar.svelte';
  import HelpPopover from './HelpPopover.svelte';
  import HighlightsPopover from './HighlightsPopover.svelte';
  import SessionsPopover from './SessionsPopover.svelte';
  import SharePopover from './SharePopover.svelte';
  import SplitPaneTree from './SplitPaneTree.svelte';

  let {
    store = workspace,
    onAddFiles,
    savedSessions = [],
    onSaveSession,
    onLoadSession,
    onDeleteSession,
    loading = false,
  }: {
    store?: WorkspaceStore;
    onAddFiles: (files: FileList | File[]) => void;
    savedSessions?: SavedSessionMetadata[];
    onSaveSession?: (name: string, overwriteId?: string) => void | Promise<void>;
    onLoadSession?: (sessionId: string) => void | Promise<void>;
    onDeleteSession?: (sessionId: string) => void | Promise<void>;
    loading?: boolean;
  } = $props();

  const MAX_MANUAL_GRID_HEIGHT = 4800;

  let bottomDropActive = $state(false);
  let leftDropActive = $state(false);
  let rightDropActive = $state(false);
  let gridContainerEl: HTMLDivElement | undefined = $state();
  let manualGridHeight = $state<number | null>(null);
  let resizingGridHeight = $state(false);
  let gridResizePointerId = $state<number | null>(null);
  let gridResizeStartY = 0;
  let gridResizeStartHeight = 0;
  let gridResizeRecorded = false;
  let previousVerticalRowCount: number | null = null;

  const canSplit = $derived(store.panes.length < MAX_EDITOR_PANES);
  const isUniformHorizontal = $derived(isUniformOrientation(store.layoutTree, 'horizontal'));
  const isUniformVertical = $derived(isUniformOrientation(store.layoutTree, 'vertical'));
  const verticalRowCount = $derived(countVerticalRows(store.layoutTree));
  const minGridHeight = $derived(computeMinLayoutHeight(store.layoutTree, store.rowHeights));
  const lastVerticalRowKey = $derived.by((): string | null => {
    const root = store.layoutTree;
    if (root === null || root.kind !== 'split' || root.orientation !== 'vertical') {
      return null;
    }

    const children = collectVerticalChildren(root);
    return children.length > 0 ? getLayoutNodeRowKey(children[children.length - 1]) : null;
  });
  const hugGridHeight = $derived(manualGridHeight !== null || lastVerticalRowKey !== null);
  const minManualGridHeight = $derived(
    verticalRowCount > 0
      ? verticalRowCount * MIN_ROW_HEIGHT_PX + (verticalRowCount - 1) * SPLIT_GUTTER_PX
      : MIN_ROW_HEIGHT_PX,
  );

  $effect(() => {
    return graphInteraction.bindStore(store);
  });

  $effect(() => {
    const currentRows = verticalRowCount;
    if (previousVerticalRowCount !== null && previousVerticalRowCount !== currentRows) {
      manualGridHeight = null;
    }
    previousVerticalRowCount = currentRows;
  });

  const panesById = $derived(new Map(store.panes.map((pane, paneIndex) => [pane.id, { pane, paneIndex }])));

  const detachedFormulaTabIds = $derived.by((): ReadonlySet<string> => {
    const ids = new Set<string>();
    for (const pane of store.panes) {
      for (const tab of pane.tabs) {
        if (tab.kind === 'formula-editor') {
          ids.add(tab.formulaTabId);
        }
      }
    }
    return ids;
  });

  function resolveFormulaTab(formulaTabId: string): { paneId: string; tab: FormulaTab } | null {
    for (const pane of store.panes) {
      for (const tab of pane.tabs) {
        if (tab.kind === 'formula' && tab.id === formulaTabId) {
          return { paneId: pane.id, tab };
        }
      }
    }
    return null;
  }

  const timelinePreview = $derived.by((): { values: Float64Array | null; invertY: boolean } => {
    const focusedPane = store.activePane ?? store.panes[0] ?? null;
    const activeTab = focusedPane
      ? (focusedPane.tabs.find((tab) => tab.id === focusedPane.activeTabId) ?? focusedPane.tabs[0] ?? null)
      : null;

    if (activeTab?.kind === 'graph') {
      const dataset = store.getDatasetById(activeTab.datasetIds[0]);
      if (dataset) {
        return { values: dataset.primary, invertY: activeTab.invertY };
      }
    } else if (activeTab?.kind === 'analytics') {
      const dataset = store.getDatasetById(activeTab.datasetId);
      if (dataset) {
        return { values: dataset.primary, invertY: dataset.metric === 'butteraugli' };
      }
    }

    const fallback = store.datasets[0] ?? null;
    return {
      values: fallback?.primary ?? null,
      invertY: fallback?.metric === 'butteraugli',
    };
  });

  const canDockActiveDragToEdge = $derived.by((): boolean => {
    const activeDrag = tabDrag.current;
    if (activeDrag === null) {
      return false;
    }

    if (activeDrag.kind === 'pane') {
      return store.panes.length > 1;
    }

    const willPruneSource = activeDrag.sourceTabCount <= 1;
    if (willPruneSource && store.panes.length <= 1) {
      return false;
    }

    return willPruneSource || canSplit;
  });

  const showBottomDropHint = $derived(canDockActiveDragToEdge || bottomDropActive);
  const showSideDropZones = $derived(canDockActiveDragToEdge || leftDropActive || rightDropActive);

  const sharedBannerRange = $derived.by((): string => {
    const banner = store.sharedBanner;
    if (!banner || banner.frameCount <= 0) return '';
    const start = banner.startFrameOffset;
    const end = banner.startFrameOffset + Math.max(banner.frameCount - 1, 0);
    return start > 0 ? `, frames ${start}..${end}` : '';
  });

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) {
      return false;
    }

    const tagName = target.tagName;
    if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
      return true;
    }

    if (target.isContentEditable) {
      return true;
    }

    const editableAncestor = target.closest('[contenteditable]');
    if (editableAncestor !== null) {
      return editableAncestor.getAttribute('contenteditable') !== 'false';
    }

    return false;
  }

  function handleGlobalKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.altKey) {
      return;
    }

    const hasModifier = event.ctrlKey || event.metaKey;
    if (!hasModifier) {
      return;
    }

    if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) {
      return;
    }

    const key = event.key.toLowerCase();
    if (key === 'z') {
      if (event.shiftKey) {
        if (store.redo()) {
          event.preventDefault();
        }
      } else if (store.undo()) {
        event.preventDefault();
      }
      return;
    }

    if (key === 'y' && event.ctrlKey && !event.metaKey && !event.shiftKey) {
      if (store.redo()) {
        event.preventDefault();
      }
    }
  }

  function clearEdgeDropHighlights(): void {
    bottomDropActive = false;
    leftDropActive = false;
    rightDropActive = false;
  }

  function otherPanesFor(paneId: string): { id: string; label: string }[] {
    return store.panes
      .map((candidate, candidateIndex) => ({
        id: candidate.id,
        label: `Pane ${candidateIndex + 1}`,
      }))
      .filter((candidate) => candidate.id !== paneId);
  }

  function hasTabDrag(event: DragEvent): boolean {
    if (tabDrag.current !== null) {
      return true;
    }

    const types = event.dataTransfer?.types;
    if (!types) {
      return false;
    }

    const typeList = Array.from(types);
    return typeList.includes(EDITOR_TAB_DRAG_MIME) || typeList.includes(EDITOR_PANE_DRAG_MIME);
  }

  function parseDropPayload(
    event: DragEvent,
  ): { kind: 'pane'; paneId: string } | { kind: 'tab'; paneId: string; tabId: string } | null {
    const rawPane = event.dataTransfer?.getData(EDITOR_PANE_DRAG_MIME);
    if (rawPane) {
      try {
        const parsed = JSON.parse(rawPane) as { paneId?: unknown };
        if (typeof parsed.paneId === 'string') {
          return { kind: 'pane', paneId: parsed.paneId };
        }
      } catch {
        // Fall through to tab payload or shared drag state.
      }
    }

    const raw = event.dataTransfer?.getData(EDITOR_TAB_DRAG_MIME);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { paneId?: unknown; tabId?: unknown };
        if (typeof parsed.paneId === 'string' && typeof parsed.tabId === 'string') {
          return { kind: 'tab', paneId: parsed.paneId, tabId: parsed.tabId };
        }
      } catch {
        // Fall through to shared drag state.
      }
    }

    if (tabDrag.current !== null) {
      if (tabDrag.current.kind === 'pane') {
        return { kind: 'pane', paneId: tabDrag.current.paneId };
      }

      return {
        kind: 'tab',
        paneId: tabDrag.current.paneId,
        tabId: tabDrag.current.tabId,
      };
    }

    return null;
  }

  function handleBottomDragOver(event: DragEvent): void {
    if (!hasTabDrag(event)) {
      return;
    }

    if (tabDrag.current !== null && !canDockActiveDragToEdge) {
      bottomDropActive = false;
      return;
    }

    event.preventDefault();
    bottomDropActive = true;
  }

  function handleBottomDragLeave(event: DragEvent): void {
    const current = event.currentTarget as HTMLElement;
    if (current.contains(event.relatedTarget as Node | null)) {
      return;
    }

    bottomDropActive = false;
  }

  function handleBottomDrop(event: DragEvent): void {
    if (!hasTabDrag(event)) {
      return;
    }

    event.preventDefault();
    bottomDropActive = false;

    const payload = parseDropPayload(event);
    if (payload !== null) {
      if (payload.kind === 'pane') {
        store.dockPaneToBottom(payload.paneId);
      } else {
        store.dockTabToBottom(payload.paneId, payload.tabId);
      }
    }

    tabDrag.end();
  }

  function handleSideDragOver(event: DragEvent, side: 'left' | 'right'): void {
    if (!hasTabDrag(event)) {
      return;
    }

    if (tabDrag.current !== null && !canDockActiveDragToEdge) {
      if (side === 'left') leftDropActive = false;
      else rightDropActive = false;
      return;
    }

    event.preventDefault();
    if (side === 'left') {
      leftDropActive = true;
      rightDropActive = false;
    } else {
      rightDropActive = true;
      leftDropActive = false;
    }
  }

  function handleSideDragLeave(event: DragEvent, side: 'left' | 'right'): void {
    const current = event.currentTarget as HTMLElement;
    if (current.contains(event.relatedTarget as Node | null)) {
      return;
    }

    if (side === 'left') leftDropActive = false;
    else rightDropActive = false;
  }

  function handleSideDrop(event: DragEvent, side: 'left' | 'right'): void {
    if (!hasTabDrag(event)) {
      return;
    }

    event.preventDefault();
    clearEdgeDropHighlights();

    const payload = parseDropPayload(event);
    if (payload !== null) {
      if (payload.kind === 'pane') {
        store.dockPaneToSide(payload.paneId, side);
      } else {
        store.dockTabToSide(payload.paneId, payload.tabId, side);
      }
    }

    tabDrag.end();
  }

  function clampManualGridHeight(height: number): number {
    const rounded = Math.round(height);
    return Math.max(minManualGridHeight, Math.min(MAX_MANUAL_GRID_HEIGHT, rounded));
  }

  function handleGridResizePointerDown(event: PointerEvent): void {
    if (event.button !== 0 || !gridContainerEl) {
      return;
    }

    event.preventDefault();
    gridResizeStartY = event.clientY;
    gridResizeRecorded = false;
    if (lastVerticalRowKey !== null) {
      gridResizeStartHeight = resolveRowHeight(lastVerticalRowKey, store.rowHeights);
    } else {
      const currentHeight = gridContainerEl.getBoundingClientRect().height;
      gridResizeStartHeight = currentHeight > 0 ? currentHeight : (manualGridHeight ?? minGridHeight);
    }
    resizingGridHeight = true;
    gridResizePointerId = event.pointerId;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }

  function handleGridResizePointerMove(event: PointerEvent): void {
    if (!resizingGridHeight || gridResizePointerId !== event.pointerId) {
      return;
    }

    const deltaY = event.clientY - gridResizeStartY;
    if (lastVerticalRowKey !== null) {
      store.setRowHeight(lastVerticalRowKey, gridResizeStartHeight + deltaY, !gridResizeRecorded);
      gridResizeRecorded = true;
    } else {
      manualGridHeight = clampManualGridHeight(gridResizeStartHeight + deltaY);
    }
  }

  function endGridResize(event: PointerEvent): void {
    if (!resizingGridHeight || gridResizePointerId !== event.pointerId) {
      return;
    }

    const target = event.currentTarget as HTMLElement;
    if (target.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture?.(event.pointerId);
    }

    resizingGridHeight = false;
    gridResizeRecorded = false;
    gridResizePointerId = null;
  }

  function handleGridResizeDoubleClick(): void {
    if (lastVerticalRowKey !== null) {
      store.resetRowHeight(lastVerticalRowKey);
    } else {
      manualGridHeight = null;
    }
  }

  function handleGridResizeKeydown(event: KeyboardEvent): void {
    const step = 40;
    if (lastVerticalRowKey !== null) {
      const current = resolveRowHeight(lastVerticalRowKey, store.rowHeights);
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        store.setRowHeight(lastVerticalRowKey, current - step, true);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        store.setRowHeight(lastVerticalRowKey, current + step, true);
      }
      return;
    }

    const baseHeight = manualGridHeight ?? (gridContainerEl?.getBoundingClientRect().height || minGridHeight);
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      manualGridHeight = clampManualGridHeight(baseHeight - step);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      manualGridHeight = clampManualGridHeight(baseHeight + step);
    }
  }
  const KEEP_FOCUS_SELECTOR =
    'header, [data-global-timeline], [data-share-popover], [data-highlights-popover], [data-sessions-popover], [data-datasets-popover], [data-help-popover], [data-editor-pane]';

  function handleDashboardPointerDown(event: PointerEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    if (target && !target.closest(KEEP_FOCUS_SELECTOR)) {
      store.unfocusPane();
    }
  }
</script>

<svelte:window ondragend={clearEdgeDropHighlights} onkeydown={handleGlobalKeydown} />

{#snippet highlightsTrigger()}
  <HighlightsPopover
    highlightRanges={store.highlightRanges}
    datasets={store.datasets}
    fps={store.fps}
    onZoomToRange={(range) => store.zoomToHighlightRange(range)}
    onUpdateRange={(index, patch) => store.updateHighlightRange(index, patch)}
    onRemoveRange={(index) => store.removeHighlightRange(index)}
    onClearAll={() => store.clearHighlightRanges()}
  />
{/snippet}

{#snippet datasetsTrigger()}
  <DatasetDrawer
    datasets={store.datasets}
    {onAddFiles}
    onRenameDataset={(datasetId, name) => store.renameDataset(datasetId, name)}
    onSetMetric={(datasetId, metric) => store.setDatasetMetric(datasetId, metric)}
    onOpenGraphTab={(datasetId) => store.openGraphTab(datasetId)}
    onOpenAnalyticsTab={(datasetId) => store.openAnalyticsTab(datasetId)}
    onRemoveDataset={(datasetId) => store.removeDataset(datasetId)}
    onClearAll={() => store.clearAll()}
  />
{/snippet}

{#snippet helpTrigger()}
  <HelpPopover />
{/snippet}

{#snippet sessionsTrigger()}
  <SessionsPopover
    sessions={savedSessions}
    defaultSessionName={store.datasets[0]?.name.replace(/\.json$/i, '') ?? ''}
    busy={loading}
    onSave={onSaveSession}
    onLoad={onLoadSession}
    onDelete={onDeleteSession}
  />
{/snippet}

{#snippet shareTrigger()}
  <SharePopover
    datasets={store.datasets}
    frameCount={store.frameCount}
    frameOffset={store.startFrameOffset}
    windowStart={store.windowStart}
    windowEnd={store.windowEnd}
    isWindowZoomed={store.isWindowZoomed}
    buildShare={(options) => store.buildSharePayload(options)}
    buildBundle={(options) => store.buildShareBundle(options)}
  />
{/snippet}

{#snippet dismissSharedBanner()}
  <IconButton label="Dismiss shared snapshot banner" icon={X} size="sm" onclick={() => store.dismissSharedBanner()} />
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  data-dashboard-view
  onpointerdown={handleDashboardPointerDown}
  class="flex h-dvh flex-col overflow-hidden bg-page text-fg"
>
  <HeaderBar
    mode="dashboard"
    datasetCount={store.datasets.length}
    fps={store.fps}
    paneCount={store.panes.length}
    paneOrientation={store.paneOrientation}
    {isUniformHorizontal}
    {isUniformVertical}
    {onAddFiles}
    onOpenFormulaTab={() => store.openFormulaTab()}
    onFpsChange={(fps) => store.setFps(fps)}
    onLayoutSingle={() => store.setSinglePaneLayout()}
    onLayoutHorizontal={() => store.applyLayoutOrientation('horizontal')}
    onLayoutVertical={() => store.applyLayoutOrientation('vertical')}
    onLayoutEqualize={() => store.equalizeLayout()}
    onReset={() => store.clearAll()}
    highlightsSlot={highlightsTrigger}
    datasetsSlot={datasetsTrigger}
    sessionsSlot={sessionsTrigger}
    shareSlot={shareTrigger}
    helpSlot={helpTrigger}
  />

  <GlobalTimelineBar
    frameCount={store.frameCount}
    frameOffset={store.startFrameOffset}
    windowStart={store.windowStart}
    windowEnd={store.windowEnd}
    fps={store.fps}
    highlightRanges={store.highlightRanges}
    previewValues={timelinePreview.values}
    previewInvertY={timelinePreview.invertY}
    onWindowChange={(startLocal, endLocal) => store.setGlobalWindow(startLocal, endLocal)}
    onResetWindow={() => store.resetGlobalWindow()}
  />

  <main class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
    {#if store.sharedBanner}
      <div class="shrink-0">
        <Banner tone="info" actions={dismissSharedBanner}>
          Loaded shared snapshot ({store.sharedBanner.datasetCount}
          {store.sharedBanner.datasetCount === 1 ? 'dataset' : 'datasets'},
          {store.sharedBanner.precision} precision{sharedBannerRange}).
        </Banner>
      </div>
    {/if}

    <div class="relative flex min-w-0 flex-col {hugGridHeight ? 'shrink-0' : 'flex-1'}">
      {#if showSideDropZones}
        <div
          role="presentation"
          data-left-drop-zone
          data-drop-active={leftDropActive ? 'true' : 'false'}
          ondragover={(event) => handleSideDragOver(event, 'left')}
          ondragleave={(event) => handleSideDragLeave(event, 'left')}
          ondrop={(event) => handleSideDrop(event, 'left')}
          class="absolute inset-y-0 left-0 z-30 flex w-14 items-center justify-center rounded-lg border-2 border-dashed backdrop-blur-[1px] transition-colors {leftDropActive
            ? 'border-accent bg-accent/25 text-fg shadow-lg'
            : 'border-accent/55 bg-accent/10 text-muted'}"
        >
          <span
            class="pointer-events-none rotate-180 text-[11px] font-semibold tracking-wider uppercase select-none"
            style="writing-mode: vertical-rl;"
          >
            New column
          </span>
        </div>

        <div
          role="presentation"
          data-right-drop-zone
          data-drop-active={rightDropActive ? 'true' : 'false'}
          ondragover={(event) => handleSideDragOver(event, 'right')}
          ondragleave={(event) => handleSideDragLeave(event, 'right')}
          ondrop={(event) => handleSideDrop(event, 'right')}
          class="absolute inset-y-0 right-0 z-30 flex w-14 items-center justify-center rounded-lg border-2 border-dashed backdrop-blur-[1px] transition-colors {rightDropActive
            ? 'border-accent bg-accent/25 text-fg shadow-lg'
            : 'border-accent/55 bg-accent/10 text-muted'}"
        >
          <span
            class="pointer-events-none text-[11px] font-semibold tracking-wider uppercase select-none"
            style="writing-mode: vertical-rl;"
          >
            New column
          </span>
        </div>
      {/if}

      <div
        bind:this={gridContainerEl}
        data-pane-grid
        data-orientation={store.paneOrientation}
        style:height={lastVerticalRowKey === null && manualGridHeight !== null ? `${manualGridHeight}px` : undefined}
        style:min-height={lastVerticalRowKey === null && manualGridHeight !== null
          ? `${manualGridHeight}px`
          : minGridHeight > 0
            ? `${minGridHeight}px`
            : undefined}
        class="flex min-w-0 flex-col {hugGridHeight ? 'shrink-0' : 'flex-1'}"
      >
        {#if store.layoutTree !== null}
          <SplitPaneTree
            node={store.layoutTree}
            {panesById}
            paneCount={store.panes.length}
            activePaneId={store.activePaneId}
            flashedPaneId={store.flashedPaneId}
            {otherPanesFor}
            datasets={store.datasets}
            frameCount={store.frameCount}
            frameOffset={store.startFrameOffset}
            windowStart={store.windowStart}
            windowEnd={store.windowEnd}
            fps={store.fps}
            {canSplit}
            rowHeights={store.rowHeights}
            onResizeSplit={(splitId, ratio, recordHistory) => store.resizeSplit(splitId, ratio, recordHistory)}
            onResizeRow={(rowKey, heightPx, recordHistory) => store.setRowHeight(rowKey, heightPx, recordHistory)}
            onResetRowHeight={(rowKey) => store.resetRowHeight(rowKey)}
            onFocusPane={(paneId) => store.focusPane(paneId)}
            onSelectTab={(paneId, tabId) => store.selectTab(paneId, tabId)}
            onOpenGraphTab={(paneId, datasetId, split) =>
              store.openGraphTab(datasetId, paneId, [], split ? store.paneOrientation : undefined)}
            onFocusOrOpenGraphTab={(paneId, datasetId, duplicate) =>
              store.focusOrOpenGraphTab(datasetId, paneId, duplicate)}
            onOpenAnalyticsTab={(paneId, datasetId, split) =>
              store.openAnalyticsTab(datasetId, paneId, split ? store.paneOrientation : undefined)}
            onOpenFormulaTab={(paneId, split) =>
              store.openFormulaTab(paneId, split ? store.paneOrientation : undefined)}
            onRenameTab={(paneId, tabId, title) => store.renameTab(paneId, tabId, title)}
            onDuplicateTab={(paneId, tabId) => store.duplicateTab(paneId, tabId)}
            onCloseTab={(paneId, tabId) => store.closeTab(paneId, tabId)}
            onReorderTabs={(paneId, fromIndex, toIndex) => store.reorderTabsInPane(paneId, fromIndex, toIndex)}
            onMoveTabToPane={(fromPaneId, tabId, toPaneId) => store.moveTabToPane(fromPaneId, tabId, toPaneId)}
            onReceiveExternalTab={(fromPaneId, tabId, toPaneId, targetIndex) =>
              store.moveTabToPane(fromPaneId, tabId, toPaneId, targetIndex)}
            onDockTab={(fromPaneId, tabId, targetPaneId, direction) =>
              store.dockTabToPane(fromPaneId, tabId, targetPaneId, direction)}
            onDockPane={(sourcePaneId, targetPaneId, direction) =>
              store.dockPaneToPane(sourcePaneId, targetPaneId, direction)}
            onSplitPane={(paneId, orientation) => store.splitPane(paneId, orientation)}
            onClosePane={(paneId) => store.closePane(paneId)}
            onUpdateGraphTab={(paneId, tabId, patch) => store.updateGraphTab(paneId, tabId, patch)}
            onUpdateFormulaTab={(paneId, tabId, patch) => store.updateFormulaTab(paneId, tabId, patch)}
            onAddFormulaExpression={(paneId, tabId, initial) => store.addFormulaExpression(paneId, tabId, initial)}
            onUpdateFormulaExpression={(paneId, tabId, exprId, patch, recordHistory) =>
              store.updateFormulaExpression(paneId, tabId, exprId, patch, recordHistory)}
            onRemoveFormulaExpression={(paneId, tabId, exprId) => store.removeFormulaExpression(paneId, tabId, exprId)}
            onReorderFormulaExpressions={(paneId, tabId, fromIndex, toIndex) =>
              store.reorderFormulaExpressions(paneId, tabId, fromIndex, toIndex)}
            {detachedFormulaTabIds}
            {resolveFormulaTab}
            onDetachFormulaEditor={(paneId, formulaTabId) => store.detachFormulaEditorToTab(formulaTabId, paneId)}
            onSetMetric={(datasetId, metric) => store.setDatasetMetric(datasetId, metric)}
            onSetQnormExp={(datasetId, qnormExp) => store.setDatasetQnormExp(datasetId, qnormExp)}
            onSetOutlierSigma={(paneId, tabId, sigma) => store.setGraphTabOutlierSigma(paneId, tabId, sigma)}
            onSetDatasetOutlierSigma={(datasetId, sigma) => store.setDatasetOutlierSigma(datasetId, sigma)}
            onToggleOverlay={(paneId, tabId, datasetId) => store.toggleOverlayOnGraphTab(paneId, tabId, datasetId)}
            onWindowChange={(startLocal, endLocal) => store.setGlobalWindow(startLocal, endLocal)}
            onZoomToFrame={(displayFrame, radius) => store.zoomGlobalWindowToFrame(displayFrame, radius)}
          />
        {/if}
      </div>
    </div>

    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      role="separator"
      tabindex="0"
      aria-label="Resize workspace height"
      aria-orientation="horizontal"
      data-workspace-height-handle
      title="Drag to resize row height (double-click to reset)"
      onpointerdown={handleGridResizePointerDown}
      onpointermove={handleGridResizePointerMove}
      onpointerup={endGridResize}
      onpointercancel={endGridResize}
      ondblclick={handleGridResizeDoubleClick}
      onkeydown={handleGridResizeKeydown}
      class="group -my-1.5 flex h-3 shrink-0 cursor-row-resize items-center justify-center select-none focus-visible:outline-2 focus-visible:outline-accent"
    >
      <span
        aria-hidden="true"
        class="h-0.5 w-16 rounded-full transition-colors {resizingGridHeight
          ? 'bg-accent'
          : 'bg-rule group-hover:bg-accent/70'}"
      ></span>
    </div>

    <div
      role="presentation"
      data-bottom-drop-zone
      data-drop-active={bottomDropActive ? 'true' : 'false'}
      ondragover={handleBottomDragOver}
      ondragleave={handleBottomDragLeave}
      ondrop={handleBottomDrop}
      class="flex min-h-28 shrink-0 items-center justify-center rounded-lg transition-colors {bottomDropActive
        ? 'border-2 border-dashed border-accent bg-accent/15'
        : showBottomDropHint
          ? 'border-2 border-dashed border-accent/45 bg-accent/5'
          : 'border border-transparent bg-transparent'}"
    >
      {#if showBottomDropHint}
        <span
          class="pointer-events-none rounded-full border px-3 py-1 text-xs font-medium transition-colors {bottomDropActive
            ? 'border-accent/70 bg-raised/95 text-fg shadow-md'
            : 'border-accent/40 bg-panel/80 text-muted'}"
        >
          {tabDrag.current?.kind === 'pane' ? 'Drop pane group here to stack below' : 'Drop tab here to stack below'}
        </span>
      {/if}
    </div>
  </main>
</div>
