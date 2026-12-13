<script lang="ts">
  import { Plus, X } from '@lucide/svelte';

  import { workspace, type WorkspaceStore } from '../store/workspace.svelte';
  import Banner from '../ui/Banner.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import Panel from '../ui/Panel.svelte';
  import DatasetDrawer from './DatasetDrawer.svelte';
  import HeaderBar from './HeaderBar.svelte';
  import MetricTile from './MetricTile.svelte';
  import SharePopover from './SharePopover.svelte';
  import TabBar from './TabBar.svelte';

  let {
    store = workspace,
    onAddFiles,
  }: {
    store?: WorkspaceStore;
    onAddFiles: (files: FileList | File[]) => void;
  } = $props();

  const activeTab = $derived(store.activeTab);
  const syncGroup = $derived(store.syncZoom ? `sync-${activeTab?.id ?? 'default'}` : null);

  const gridClass = $derived.by((): string => {
    if (!activeTab) return 'grid-cols-1';
    if (activeTab.gridMode === 'single') return 'grid-cols-1';
    if (activeTab.gridMode === 'double') return 'grid-cols-1 xl:grid-cols-2';
    return activeTab.tiles.length <= 1 ? 'grid-cols-1' : 'grid-cols-1 xl:grid-cols-2';
  });
</script>

{#snippet shareTrigger()}
  <SharePopover datasets={store.datasets} buildShare={(options) => store.buildSharePayload(options)} />
{/snippet}

{#snippet dismissSharedBanner()}
  <IconButton label="Dismiss shared snapshot banner" icon={X} size="sm" onclick={() => store.dismissSharedBanner()} />
{/snippet}

<div data-dashboard-view class="flex min-h-screen flex-col bg-page text-fg">
  <HeaderBar
    mode="dashboard"
    datasetCount={store.datasets.length}
    fps={store.fps}
    syncZoom={store.syncZoom}
    drawerOpen={store.drawerOpen}
    {onAddFiles}
    onFpsChange={(fps) => store.setFps(fps)}
    onToggleSyncZoom={() => store.toggleSyncZoom()}
    onToggleDrawer={() => store.toggleDrawer()}
    shareSlot={shareTrigger}
  />

  {#if activeTab}
    <TabBar
      tabs={store.tabs}
      activeTabId={store.activeTabId}
      activeGridMode={activeTab.gridMode}
      onSelectTab={(tabId) => store.selectTab(tabId)}
      onAddTab={() => store.addTab()}
      onRenameTab={(tabId, title) => store.renameTab(tabId, title)}
      onReorderTabs={(fromIndex, toIndex) => store.reorderTabs(fromIndex, toIndex)}
      onDuplicateTab={(tabId) => store.duplicateTab(tabId)}
      onCloseTab={(tabId) => store.closeTab(tabId)}
      onGridModeChange={(mode) => store.setTabGridMode(activeTab.id, mode)}
    />
  {/if}

  <main class="flex flex-1 flex-col gap-4 p-5">
    {#if store.sharedBanner}
      <Banner tone="info" actions={dismissSharedBanner}>
        Loaded shared snapshot ({store.sharedBanner.datasetCount}
        {store.sharedBanner.datasetCount === 1 ? 'dataset' : 'datasets'},
        {store.sharedBanner.precision} precision). All analytics were computed locally in your browser.
      </Banner>
    {/if}

    {#if activeTab && activeTab.tiles.length > 0}
      <div data-tile-grid class="grid gap-4 {gridClass}">
        {#each activeTab.tiles as tile, tileIndex (tile.id)}
          <MetricTile
            tabId={activeTab.id}
            {tile}
            {tileIndex}
            tileCount={activeTab.tiles.length}
            datasets={store.datasets}
            tabs={store.tabs}
            fps={store.fps}
            {syncGroup}
            onUpdateTile={(patch) => store.updateTile(activeTab.id, tile.id, patch)}
            onSetMetric={(datasetId, metric) => store.setDatasetMetric(datasetId, metric)}
            onSetQnormExp={(datasetId, qnormExp) => store.setDatasetQnormExp(datasetId, qnormExp)}
            onSetOutlierSigma={(sigma) => store.setTileOutlierSigma(activeTab.id, tile.id, sigma)}
            onAddOverlay={(datasetId) => store.addOverlayToTile(activeTab.id, tile.id, datasetId)}
            onRemoveOverlay={(datasetId) => store.removeOverlayFromTile(activeTab.id, tile.id, datasetId)}
            onReorderTile={(fromIndex, toIndex) => store.reorderTiles(activeTab.id, fromIndex, toIndex)}
            onMoveToTab={(toTabId) => store.moveTileToTab(activeTab.id, tile.id, toTabId)}
            onCloseTile={() => store.closeTile(activeTab.id, tile.id)}
          />
        {/each}
      </div>
    {:else}
      <Panel title="Empty tab" meta={activeTab?.title}>
        <div class="flex flex-col items-start gap-3 text-sm text-muted">
          <p class="m-0">No tiles are open in this tab. Add a dataset tile below or drop new FFVship JSON files.</p>
          <div class="flex flex-wrap gap-2">
            {#each store.datasets as dataset (dataset.id)}
              <Button variant="outline" size="sm" icon={Plus} onclick={() => store.addTile(dataset.id, activeTab?.id)}>
                {dataset.name}
              </Button>
            {/each}
          </div>
        </div>
      </Panel>
    {/if}
  </main>

  <DatasetDrawer
    open={store.drawerOpen}
    datasets={store.datasets}
    onClose={() => store.setDrawerOpen(false)}
    onRenameDataset={(datasetId, name) => store.renameDataset(datasetId, name)}
    onSetMetric={(datasetId, metric) => store.setDatasetMetric(datasetId, metric)}
    onAddTile={(datasetId) => store.addTile(datasetId, activeTab?.id)}
    onRemoveDataset={(datasetId) => store.removeDataset(datasetId)}
    onClearAll={() => store.clearAll()}
  />
</div>
