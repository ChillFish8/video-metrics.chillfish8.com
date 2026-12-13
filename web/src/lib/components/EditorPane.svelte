<script lang="ts">
  import { BarChart3, LineChart } from '@lucide/svelte';

  import { resolveDropZone } from '../layoutTree';
  import { EDITOR_TAB_DRAG_MIME, tabDrag } from '../tabDrag.svelte';
  import type {
    DropZoneDirection,
    EditorPaneState,
    GraphTab,
    MetricKind,
    PaneOrientation,
    WorkspaceDataset,
  } from '../types';
  import AnalyticsTabView from './AnalyticsTabView.svelte';
  import GraphTabView from './GraphTabView.svelte';
  import PaneTabBar from './PaneTabBar.svelte';

  const DROP_ZONE_LABELS: Record<DropZoneDirection, string> = {
    left: 'Split left',
    right: 'Split right',
    top: 'Split top',
    bottom: 'Split bottom',
    center: 'Move to pane',
  };

  const DROP_ZONE_POSITION_CLASS: Record<DropZoneDirection, string> = {
    left: 'inset-y-1 left-1 w-1/2',
    right: 'inset-y-1 right-1 w-1/2',
    top: 'inset-x-1 top-1 h-1/2',
    bottom: 'inset-x-1 bottom-1 h-1/2',
    center: 'inset-1',
  };

  interface Props {
    pane: EditorPaneState;
    paneIndex: number;
    paneCount: number;
    isActivePane: boolean;
    otherPanes: { id: string; label: string }[];
    datasets: WorkspaceDataset[];
    frameCount: number;
    frameOffset: number;
    windowStart: number;
    windowEnd: number;
    fps: number | null;
    canSplit: boolean;
    onFocusPane: () => void;
    onSelectTab: (tabId: string) => void;
    onOpenGraphTab: (datasetId: string, split?: boolean) => void;
    onOpenAnalyticsTab: (datasetId: string, split?: boolean) => void;
    onRenameTab: (tabId: string, title: string) => void;
    onDuplicateTab: (tabId: string) => void;
    onCloseTab: (tabId: string) => void;
    onReorderTabs: (fromIndex: number, toIndex: number) => void;
    onMoveTabToPane: (tabId: string, toPaneId: string) => void;
    onReceiveExternalTab: (fromPaneId: string, tabId: string, targetIndex?: number) => void;
    onDockTab: (fromPaneId: string, tabId: string, direction: DropZoneDirection) => void;
    onSplitPane: (orientation: PaneOrientation) => void;
    onClosePane: () => void;
    onUpdateGraphTab: (tabId: string, patch: Partial<Omit<GraphTab, 'id' | 'kind'>>) => void;
    onSetMetric: (datasetId: string, metric: MetricKind) => void;
    onSetQnormExp: (datasetId: string, qnormExp: number) => void;
    onSetOutlierSigma: (tabId: string, sigma: number) => void;
    onSetDatasetOutlierSigma: (datasetId: string, sigma: number) => void;
    onToggleOverlay: (tabId: string, datasetId: string) => void;
    onWindowChange: (startLocal: number, endLocal: number) => void;
    onZoomToFrame: (displayFrame: number, radius?: number) => void;
  }

  let {
    pane,
    paneIndex,
    paneCount,
    isActivePane,
    otherPanes,
    datasets,
    frameCount,
    frameOffset,
    windowStart,
    windowEnd,
    fps,
    canSplit,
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

  let bodyEl: HTMLDivElement | undefined = $state();
  let dropZone = $state<DropZoneDirection | null>(null);

  const activeTab = $derived(pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0] ?? null);

  const analyticsDataset = $derived(
    activeTab?.kind === 'analytics' ? (datasets.find((dataset) => dataset.id === activeTab.datasetId) ?? null) : null,
  );

  function hasTabDrag(event: DragEvent): boolean {
    if (tabDrag.current !== null) {
      return true;
    }

    const types = event.dataTransfer?.types;
    if (!types) {
      return false;
    }

    return Array.from(types).includes(EDITOR_TAB_DRAG_MIME);
  }

  function isSplitAllowed(): boolean {
    if (canSplit) {
      return true;
    }

    return tabDrag.current !== null && tabDrag.current.paneId !== pane.id && tabDrag.current.sourceTabCount === 1;
  }

  function parseDropPayload(event: DragEvent): { paneId: string; tabId: string } | null {
    const raw = event.dataTransfer?.getData(EDITOR_TAB_DRAG_MIME);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { paneId?: unknown; tabId?: unknown };
        if (typeof parsed.paneId === 'string' && typeof parsed.tabId === 'string') {
          return { paneId: parsed.paneId, tabId: parsed.tabId };
        }
      } catch {
        // Fall through to shared drag state.
      }
    }

    if (tabDrag.current !== null) {
      return {
        paneId: tabDrag.current.paneId,
        tabId: tabDrag.current.tabId,
      };
    }

    return null;
  }

  function handleBodyDragOver(event: DragEvent): void {
    if (!hasTabDrag(event)) {
      return;
    }

    if (tabDrag.current !== null && tabDrag.current.paneId === pane.id && pane.tabs.length <= 1) {
      dropZone = null;
      return;
    }

    event.preventDefault();
    const rect = (bodyEl ?? (event.currentTarget as HTMLElement)).getBoundingClientRect();
    const candidate = resolveDropZone(event.clientX, event.clientY, rect, isSplitAllowed());

    if (tabDrag.current !== null && tabDrag.current.paneId === pane.id && candidate === 'center') {
      dropZone = null;
      return;
    }

    dropZone = candidate;
  }

  function handleBodyDrop(event: DragEvent): void {
    if (!hasTabDrag(event)) {
      return;
    }

    event.preventDefault();
    const activeDropZone = dropZone;
    dropZone = null;

    const payload = parseDropPayload(event);
    if (!payload) {
      tabDrag.end();
      return;
    }

    if (payload.paneId === pane.id && pane.tabs.length <= 1) {
      tabDrag.end();
      return;
    }

    const rect = (bodyEl ?? (event.currentTarget as HTMLElement)).getBoundingClientRect();
    const resolvedDirection = activeDropZone ?? resolveDropZone(event.clientX, event.clientY, rect, isSplitAllowed());

    if (payload.paneId === pane.id && resolvedDirection === 'center') {
      tabDrag.end();
      return;
    }

    onDockTab(payload.paneId, payload.tabId, resolvedDirection);
    tabDrag.end();
  }

  function handleBodyDragLeave(event: DragEvent): void {
    const current = event.currentTarget as HTMLElement;
    if (current.contains(event.relatedTarget as Node | null)) {
      return;
    }

    dropZone = null;
  }
</script>

<svelte:window ondragend={() => (dropZone = null)} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
  data-editor-pane={pane.id}
  data-active-pane={isActivePane ? 'true' : 'false'}
  aria-label="Editor pane {paneIndex + 1}"
  onmousedown={onFocusPane}
  class="flex min-h-0 min-w-0 flex-1 flex-col rounded-lg border bg-panel transition-colors {isActivePane
    ? 'border-rule-strong'
    : 'border-rule'}"
>
  <PaneTabBar
    paneId={pane.id}
    {paneIndex}
    {paneCount}
    tabs={pane.tabs}
    activeTabId={activeTab?.id ?? null}
    {datasets}
    {otherPanes}
    {canSplit}
    {onSelectTab}
    onOpenGraphTab={(datasetId) => onOpenGraphTab(datasetId, false)}
    onOpenAnalyticsTab={(datasetId) => onOpenAnalyticsTab(datasetId, false)}
    {onRenameTab}
    {onDuplicateTab}
    {onCloseTab}
    {onReorderTabs}
    {onMoveTabToPane}
    {onReceiveExternalTab}
    {onSplitPane}
    {onClosePane}
  />

  <div
    bind:this={bodyEl}
    role="presentation"
    data-editor-pane-body={pane.id}
    ondragover={handleBodyDragOver}
    ondrop={handleBodyDrop}
    ondragleave={handleBodyDragLeave}
    class="relative flex min-h-0 flex-1 flex-col"
  >
    <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {#if activeTab?.kind === 'graph'}
        <GraphTabView
          tab={activeTab}
          {datasets}
          {frameCount}
          {frameOffset}
          {windowStart}
          {windowEnd}
          {fps}
          onUpdateTab={(patch) => onUpdateGraphTab(activeTab.id, patch)}
          {onSetMetric}
          {onSetQnormExp}
          onSetOutlierSigma={(sigma) => onSetOutlierSigma(activeTab.id, sigma)}
          onToggleOverlay={(datasetId) => onToggleOverlay(activeTab.id, datasetId)}
          {onWindowChange}
          {onZoomToFrame}
          onOpenAnalytics={(datasetId, split) => onOpenAnalyticsTab(datasetId, split)}
        />
      {:else if activeTab?.kind === 'analytics' && analyticsDataset !== null}
        <AnalyticsTabView
          dataset={analyticsDataset}
          {fps}
          {onSetMetric}
          {onSetQnormExp}
          onSetOutlierSigma={(sigma) => onSetDatasetOutlierSigma(analyticsDataset.id, sigma)}
          {onZoomToFrame}
          onOpenGraph={(datasetId, split) => onOpenGraphTab(datasetId, split)}
        />
      {:else}
        <div
          data-empty-pane-launcher
          class="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center"
        >
          <p class="m-0 text-sm font-medium text-fg">No tabs open in this pane</p>
          <p class="m-0 max-w-sm text-xs text-muted">Open a graph or analytics tab for any loaded dataset.</p>

          {#if datasets.length > 0}
            <div class="mt-2 flex w-full max-w-md flex-col gap-1.5">
              {#each datasets as dataset (dataset.id)}
                <div
                  class="flex items-center justify-between gap-2 rounded-md border border-rule bg-page px-3 py-2 text-xs"
                >
                  <span class="flex min-w-0 items-center gap-2">
                    <span class="size-2 shrink-0 rounded-full" style:background-color={dataset.color}></span>
                    <span class="truncate font-mono text-fg">{dataset.name}</span>
                  </span>

                  <div class="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      data-empty-open-graph={dataset.id}
                      onclick={() => onOpenGraphTab(dataset.id, false)}
                      class="inline-flex h-6 items-center gap-1 rounded border border-rule bg-panel px-2 text-[11px] text-muted transition-colors hover:border-rule-strong hover:text-fg"
                    >
                      <LineChart size={11} aria-hidden="true" />
                      Graph
                    </button>
                    <button
                      type="button"
                      data-empty-open-analytics={dataset.id}
                      onclick={() => onOpenAnalyticsTab(dataset.id, false)}
                      class="inline-flex h-6 items-center gap-1 rounded border border-rule bg-panel px-2 text-[11px] text-muted transition-colors hover:border-rule-strong hover:text-fg"
                    >
                      <BarChart3 size={11} aria-hidden="true" />
                      Analytics
                    </button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>

    {#if dropZone !== null}
      <div class="pointer-events-none absolute inset-0 z-20">
        <div
          class="absolute flex items-center justify-center rounded-md border-2 border-accent/70 bg-accent/15 backdrop-blur-[1px] transition-all duration-100 {DROP_ZONE_POSITION_CLASS[
            dropZone
          ]}"
        >
          <span
            data-drop-zone-overlay={dropZone}
            class="rounded-full border border-accent/60 bg-raised/95 px-2.5 py-1 text-[11px] font-medium text-fg shadow-md"
          >
            {DROP_ZONE_LABELS[dropZone]}
          </span>
        </div>
      </div>
    {/if}
  </div>
</section>
