<script lang="ts">
  import { Columns2, Rows2, X } from '@lucide/svelte';

  import { MAX_EDITOR_PANES, workspace, type WorkspaceStore } from '../store/workspace.svelte';
  import Banner from '../ui/Banner.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import DatasetDrawer from './DatasetDrawer.svelte';
  import EditorPane from './EditorPane.svelte';
  import GlobalTimelineBar from './GlobalTimelineBar.svelte';
  import HeaderBar from './HeaderBar.svelte';
  import SharePopover from './SharePopover.svelte';

  let {
    store = workspace,
    onAddFiles,
  }: {
    store?: WorkspaceStore;
    onAddFiles: (files: FileList | File[]) => void;
  } = $props();

  const canSplit = $derived(store.panes.length < MAX_EDITOR_PANES);

  const paneGridClass = $derived.by((): string => {
    if (store.paneOrientation === 'vertical' || store.panes.length <= 1) {
      return 'grid-cols-1';
    }
    if (store.panes.length === 2) {
      return 'grid-cols-1 lg:grid-cols-2';
    }
    if (store.panes.length === 3) {
      return 'grid-cols-1 lg:grid-cols-2 xl:grid-cols-3';
    }
    return 'grid-cols-1 lg:grid-cols-2 xl:grid-cols-4';
  });

  const sharedBannerRange = $derived.by((): string => {
    const banner = store.sharedBanner;
    if (!banner || banner.frameCount <= 0) return '';
    const start = banner.startFrameOffset;
    const end = banner.startFrameOffset + Math.max(banner.frameCount - 1, 0);
    return start > 0 ? `, frames ${start}..${end}` : '';
  });
</script>

{#snippet shareTrigger()}
  <SharePopover
    datasets={store.datasets}
    frameCount={store.frameCount}
    frameOffset={store.startFrameOffset}
    windowStart={store.windowStart}
    windowEnd={store.windowEnd}
    isWindowZoomed={store.isWindowZoomed}
    buildShare={(options) => store.buildSharePayload(options)}
  />
{/snippet}

{#snippet dismissSharedBanner()}
  <IconButton label="Dismiss shared snapshot banner" icon={X} size="sm" onclick={() => store.dismissSharedBanner()} />
{/snippet}

<div data-dashboard-view class="flex min-h-screen flex-col bg-page text-fg">
  <HeaderBar
    mode="dashboard"
    datasetCount={store.datasets.length}
    fps={store.fps}
    drawerOpen={store.drawerOpen}
    {onAddFiles}
    onFpsChange={(fps) => store.setFps(fps)}
    onToggleDrawer={() => store.toggleDrawer()}
    shareSlot={shareTrigger}
  />

  <GlobalTimelineBar
    frameCount={store.frameCount}
    frameOffset={store.startFrameOffset}
    windowStart={store.windowStart}
    windowEnd={store.windowEnd}
    fps={store.fps}
    onWindowChange={(startLocal, endLocal) => store.setGlobalWindow(startLocal, endLocal)}
    onResetWindow={() => store.resetGlobalWindow()}
  />

  <main class="flex flex-1 flex-col gap-3 p-4">
    {#if store.sharedBanner}
      <Banner tone="info" actions={dismissSharedBanner}>
        Loaded shared snapshot ({store.sharedBanner.datasetCount}
        {store.sharedBanner.datasetCount === 1 ? 'dataset' : 'datasets'},
        {store.sharedBanner.precision} precision{sharedBannerRange}).
      </Banner>
    {/if}

    {#if store.panes.length > 1}
      <div class="flex items-center justify-end gap-2">
        <span class="text-[11px] font-medium text-muted">Pane layout</span>
        <div
          role="group"
          aria-label="Pane layout orientation"
          class="inline-flex rounded border border-rule bg-panel p-0.5"
        >
          <button
            type="button"
            data-pane-orientation="horizontal"
            aria-pressed={store.paneOrientation === 'horizontal'}
            onclick={() => store.setPaneOrientation('horizontal')}
            class="inline-flex h-6 items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors {store.paneOrientation ===
            'horizontal'
              ? 'border-rule-strong bg-raised text-fg'
              : 'border-transparent text-muted hover:text-fg'}"
          >
            <Columns2 size={12} aria-hidden="true" />
            Side-by-side
          </button>
          <button
            type="button"
            data-pane-orientation="vertical"
            aria-pressed={store.paneOrientation === 'vertical'}
            onclick={() => store.setPaneOrientation('vertical')}
            class="inline-flex h-6 items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors {store.paneOrientation ===
            'vertical'
              ? 'border-rule-strong bg-raised text-fg'
              : 'border-transparent text-muted hover:text-fg'}"
          >
            <Rows2 size={12} aria-hidden="true" />
            Stacked
          </button>
        </div>
      </div>
    {/if}

    <div data-pane-grid data-orientation={store.paneOrientation} class="grid flex-1 gap-4 {paneGridClass}">
      {#each store.panes as pane, paneIndex (pane.id)}
        {@const otherPanes = store.panes
          .map((candidate, candidateIndex) => ({
            id: candidate.id,
            label: `Pane ${candidateIndex + 1}`,
          }))
          .filter((candidate) => candidate.id !== pane.id)}
        <EditorPane
          {pane}
          {paneIndex}
          paneCount={store.panes.length}
          isActivePane={store.activePane?.id === pane.id}
          {otherPanes}
          datasets={store.datasets}
          frameCount={store.frameCount}
          frameOffset={store.startFrameOffset}
          windowStart={store.windowStart}
          windowEnd={store.windowEnd}
          fps={store.fps}
          {canSplit}
          onFocusPane={() => store.focusPane(pane.id)}
          onSelectTab={(tabId) => store.selectTab(pane.id, tabId)}
          onOpenGraphTab={(datasetId, split) =>
            store.openGraphTab(datasetId, pane.id, [], split ? store.paneOrientation : undefined)}
          onOpenAnalyticsTab={(datasetId, split) =>
            store.openAnalyticsTab(datasetId, pane.id, split ? store.paneOrientation : undefined)}
          onRenameTab={(tabId, title) => store.renameTab(pane.id, tabId, title)}
          onDuplicateTab={(tabId) => store.duplicateTab(pane.id, tabId)}
          onCloseTab={(tabId) => store.closeTab(pane.id, tabId)}
          onReorderTabs={(fromIndex, toIndex) => store.reorderTabsInPane(pane.id, fromIndex, toIndex)}
          onMoveTabToPane={(tabId, toPaneId) => store.moveTabToPane(pane.id, tabId, toPaneId)}
          onReceiveExternalTab={(fromPaneId, tabId, targetIndex) =>
            store.moveTabToPane(fromPaneId, tabId, pane.id, targetIndex)}
          onSplitPane={(orientation) => store.splitPane(pane.id, orientation)}
          onClosePane={() => store.closePane(pane.id)}
          onUpdateGraphTab={(tabId, patch) => store.updateGraphTab(pane.id, tabId, patch)}
          onSetMetric={(datasetId, metric) => store.setDatasetMetric(datasetId, metric)}
          onSetQnormExp={(datasetId, qnormExp) => store.setDatasetQnormExp(datasetId, qnormExp)}
          onSetOutlierSigma={(tabId, sigma) => store.setGraphTabOutlierSigma(pane.id, tabId, sigma)}
          onSetDatasetOutlierSigma={(datasetId, sigma) => store.setDatasetOutlierSigma(datasetId, sigma)}
          onToggleOverlay={(tabId, datasetId) => store.toggleOverlayOnGraphTab(pane.id, tabId, datasetId)}
          onWindowChange={(startLocal, endLocal) => store.setGlobalWindow(startLocal, endLocal)}
          onZoomToFrame={(displayFrame, radius) => store.zoomGlobalWindowToFrame(displayFrame, radius)}
        />
      {/each}
    </div>
  </main>

  <DatasetDrawer
    open={store.drawerOpen}
    datasets={store.datasets}
    onClose={() => store.setDrawerOpen(false)}
    onRenameDataset={(datasetId, name) => store.renameDataset(datasetId, name)}
    onSetMetric={(datasetId, metric) => store.setDatasetMetric(datasetId, metric)}
    onOpenGraphTab={(datasetId) => store.openGraphTab(datasetId)}
    onOpenAnalyticsTab={(datasetId) => store.openAnalyticsTab(datasetId)}
    onRemoveDataset={(datasetId) => store.removeDataset(datasetId)}
    onClearAll={() => store.clearAll()}
  />
</div>
