<script lang="ts">
  import { X } from '@lucide/svelte';

  import { isUniformOrientation } from '../layoutTree';
  import { MAX_EDITOR_PANES, workspace, type WorkspaceStore } from '../store/workspace.svelte';
  import Banner from '../ui/Banner.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import DatasetDrawer from './DatasetDrawer.svelte';
  import GlobalTimelineBar from './GlobalTimelineBar.svelte';
  import HeaderBar from './HeaderBar.svelte';
  import SharePopover from './SharePopover.svelte';
  import SplitPaneTree from './SplitPaneTree.svelte';

  let {
    store = workspace,
    onAddFiles,
  }: {
    store?: WorkspaceStore;
    onAddFiles: (files: FileList | File[]) => void;
  } = $props();

  const canSplit = $derived(store.panes.length < MAX_EDITOR_PANES);
  const isUniformHorizontal = $derived(isUniformOrientation(store.layoutTree, 'horizontal'));
  const isUniformVertical = $derived(isUniformOrientation(store.layoutTree, 'vertical'));

  const panesById = $derived(new Map(store.panes.map((pane, paneIndex) => [pane.id, { pane, paneIndex }])));

  const sharedBannerRange = $derived.by((): string => {
    const banner = store.sharedBanner;
    if (!banner || banner.frameCount <= 0) return '';
    const start = banner.startFrameOffset;
    const end = banner.startFrameOffset + Math.max(banner.frameCount - 1, 0);
    return start > 0 ? `, frames ${start}..${end}` : '';
  });

  function otherPanesFor(paneId: string): { id: string; label: string }[] {
    return store.panes
      .map((candidate, candidateIndex) => ({
        id: candidate.id,
        label: `Pane ${candidateIndex + 1}`,
      }))
      .filter((candidate) => candidate.id !== paneId);
  }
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

<div data-dashboard-view class="flex h-dvh flex-col overflow-hidden bg-page text-fg">
  <HeaderBar
    mode="dashboard"
    datasetCount={store.datasets.length}
    fps={store.fps}
    drawerOpen={store.drawerOpen}
    paneCount={store.panes.length}
    paneOrientation={store.paneOrientation}
    {isUniformHorizontal}
    {isUniformVertical}
    {onAddFiles}
    onFpsChange={(fps) => store.setFps(fps)}
    onToggleDrawer={() => store.toggleDrawer()}
    onLayoutSingle={() => store.setSinglePaneLayout()}
    onLayoutHorizontal={() => store.applyLayoutOrientation('horizontal')}
    onLayoutVertical={() => store.applyLayoutOrientation('vertical')}
    onLayoutEqualize={() => store.equalizeLayout()}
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

  <main class="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4">
    {#if store.sharedBanner}
      <div class="shrink-0">
        <Banner tone="info" actions={dismissSharedBanner}>
          Loaded shared snapshot ({store.sharedBanner.datasetCount}
          {store.sharedBanner.datasetCount === 1 ? 'dataset' : 'datasets'},
          {store.sharedBanner.precision} precision{sharedBannerRange}).
        </Banner>
      </div>
    {/if}

    <div data-pane-grid data-orientation={store.paneOrientation} class="flex min-h-0 flex-1 flex-col">
      {#if store.layoutTree !== null}
        <SplitPaneTree
          node={store.layoutTree}
          {panesById}
          paneCount={store.panes.length}
          activePaneId={store.activePane?.id ?? null}
          {otherPanesFor}
          datasets={store.datasets}
          frameCount={store.frameCount}
          frameOffset={store.startFrameOffset}
          windowStart={store.windowStart}
          windowEnd={store.windowEnd}
          fps={store.fps}
          {canSplit}
          onResizeSplit={(splitId, ratio) => store.resizeSplit(splitId, ratio)}
          onFocusPane={(paneId) => store.focusPane(paneId)}
          onSelectTab={(paneId, tabId) => store.selectTab(paneId, tabId)}
          onOpenGraphTab={(paneId, datasetId, split) =>
            store.openGraphTab(datasetId, paneId, [], split ? store.paneOrientation : undefined)}
          onOpenAnalyticsTab={(paneId, datasetId, split) =>
            store.openAnalyticsTab(datasetId, paneId, split ? store.paneOrientation : undefined)}
          onRenameTab={(paneId, tabId, title) => store.renameTab(paneId, tabId, title)}
          onDuplicateTab={(paneId, tabId) => store.duplicateTab(paneId, tabId)}
          onCloseTab={(paneId, tabId) => store.closeTab(paneId, tabId)}
          onReorderTabs={(paneId, fromIndex, toIndex) => store.reorderTabsInPane(paneId, fromIndex, toIndex)}
          onMoveTabToPane={(fromPaneId, tabId, toPaneId) => store.moveTabToPane(fromPaneId, tabId, toPaneId)}
          onReceiveExternalTab={(fromPaneId, tabId, toPaneId, targetIndex) =>
            store.moveTabToPane(fromPaneId, tabId, toPaneId, targetIndex)}
          onDockTab={(fromPaneId, tabId, targetPaneId, direction) =>
            store.dockTabToPane(fromPaneId, tabId, targetPaneId, direction)}
          onSplitPane={(paneId, orientation) => store.splitPane(paneId, orientation)}
          onClosePane={(paneId) => store.closePane(paneId)}
          onUpdateGraphTab={(paneId, tabId, patch) => store.updateGraphTab(paneId, tabId, patch)}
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
