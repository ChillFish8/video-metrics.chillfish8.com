<script lang="ts">
  import { BarChart3, LineChart } from '@lucide/svelte';

  import type { EditorPaneState, GraphTab, MetricKind, PaneOrientation, WorkspaceDataset } from '../types';
  import AnalyticsTabView from './AnalyticsTabView.svelte';
  import GraphTabView from './GraphTabView.svelte';
  import PaneTabBar from './PaneTabBar.svelte';

  const DRAG_MIME_TYPE = 'application/x-editor-tab';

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

  let bodyDropActive = $state(false);

  const activeTab = $derived(pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0] ?? null);

  const analyticsDataset = $derived(
    activeTab?.kind === 'analytics' ? (datasets.find((dataset) => dataset.id === activeTab.datasetId) ?? null) : null,
  );

  function handleBodyDragOver(event: DragEvent): void {
    const types = event.dataTransfer?.types;
    if (!types || !Array.from(types).includes(DRAG_MIME_TYPE)) {
      return;
    }

    event.preventDefault();
    bodyDropActive = true;
  }

  function handleBodyDrop(event: DragEvent): void {
    event.preventDefault();
    bodyDropActive = false;

    const raw = event.dataTransfer?.getData(DRAG_MIME_TYPE);
    if (!raw) {
      return;
    }

    try {
      const parsed = JSON.parse(raw) as { paneId?: unknown; tabId?: unknown };
      if (typeof parsed.paneId === 'string' && typeof parsed.tabId === 'string' && parsed.paneId !== pane.id) {
        onReceiveExternalTab(parsed.paneId, parsed.tabId);
      }
    } catch {
      // Ignore malformed drag payloads.
    }
  }

  function handleBodyDragLeave(): void {
    bodyDropActive = false;
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
  data-editor-pane={pane.id}
  data-active-pane={isActivePane ? 'true' : 'false'}
  aria-label="Editor pane {paneIndex + 1}"
  onmousedown={onFocusPane}
  class="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-panel transition-colors {isActivePane
    ? 'border-rule-strong'
    : 'border-rule'} {bodyDropActive ? 'ring-2 ring-rule-strong' : ''}"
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
    role="presentation"
    ondragover={handleBodyDragOver}
    ondrop={handleBodyDrop}
    ondragleave={handleBodyDragLeave}
    class="flex min-h-0 flex-1 flex-col"
  >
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
</section>
