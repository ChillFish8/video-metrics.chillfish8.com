<script lang="ts">
  import { BarChart3, Check, LineChart, Pencil, Trash2, X } from '@lucide/svelte';

  import { formatScore, metricShortLabel } from '../metricScale';
  import type { WorkspaceDataset } from '../store/workspace.svelte';
  import type { MetricKind } from '../types';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';

  const METRIC_KINDS: readonly MetricKind[] = ['ssimu2', 'cvvdp', 'butteraugli'];

  let {
    open,
    datasets,
    onClose,
    onRenameDataset,
    onSetMetric,
    onOpenGraphTab,
    onOpenAnalyticsTab,
    onRemoveDataset,
    onClearAll,
  }: {
    open: boolean;
    datasets: WorkspaceDataset[];
    onClose: () => void;
    onRenameDataset: (datasetId: string, name: string) => void;
    onSetMetric: (datasetId: string, metric: MetricKind) => void;
    onOpenGraphTab: (datasetId: string) => void;
    onOpenAnalyticsTab: (datasetId: string) => void;
    onRemoveDataset: (datasetId: string) => void;
    onClearAll: () => void;
  } = $props();

  let editingId = $state<string | null>(null);
  let draftName = $state('');

  function startRename(dataset: WorkspaceDataset): void {
    editingId = dataset.id;
    draftName = dataset.name;
  }

  function commitRename(): void {
    if (editingId !== null) {
      const trimmed = draftName.trim();
      if (trimmed.length > 0) {
        onRenameDataset(editingId, trimmed);
      }
      editingId = null;
    }
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitRename();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      editingId = null;
    }
  }

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (open && editingId === null && event.key === 'Escape') {
      onClose();
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#if open}
  <div class="fixed inset-0 z-40 flex justify-end">
    <button
      type="button"
      aria-label="Close datasets drawer"
      onclick={onClose}
      class="flex-1 bg-black/50 backdrop-blur-[1px]"
    ></button>

    <aside
      data-dataset-drawer
      aria-label="Loaded datasets"
      class="flex h-full w-96 max-w-full flex-col border-l border-rule-strong bg-panel shadow-2xl"
    >
      <header class="flex h-13 items-center justify-between border-b border-rule px-4">
        <div class="flex items-center gap-2">
          <h2 class="m-0 text-sm font-semibold text-fg">Datasets</h2>
          <Badge tone="neutral" mono>{datasets.length}</Badge>
        </div>
        <IconButton label="Close drawer" icon={X} size="sm" onclick={onClose} />
      </header>

      <div class="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
        {#each datasets as dataset (dataset.id)}
          <div data-drawer-dataset={dataset.id} class="flex flex-col gap-2.5 rounded-lg border border-rule bg-page p-3">
            <div class="flex items-center gap-2">
              <span class="size-2.5 shrink-0 rounded-full" style:background-color={dataset.color}></span>

              {#if editingId === dataset.id}
                <input
                  type="text"
                  aria-label="Dataset name"
                  bind:value={draftName}
                  onkeydown={handleKeydown}
                  onblur={commitRename}
                  class="min-w-0 flex-1 rounded border border-accent/60 bg-well px-2 py-0.5 font-mono text-xs text-fg focus:outline-none"
                />
                <IconButton label="Save dataset name" icon={Check} size="sm" onclick={commitRename} />
              {:else}
                <span class="min-w-0 flex-1 truncate font-mono text-xs font-medium text-fg">{dataset.name}</span>
                <IconButton
                  label="Rename {dataset.name}"
                  icon={Pencil}
                  size="sm"
                  onclick={() => startRename(dataset)}
                />
              {/if}
            </div>

            <div class="flex flex-wrap items-center gap-2 font-data text-[11px] text-muted">
              <span>{dataset.frameCount} frames</span>
              <span>·</span>
              <span>score {formatScore(dataset.report.summary.pooledScore, dataset.metric)}</span>
              {#if dataset.report.badOutlierCount > 0}
                <span>·</span>
                <span class="text-danger">{dataset.report.badOutlierCount} outliers</span>
              {/if}
            </div>

            <div class="flex flex-wrap items-center gap-1.5">
              <div class="inline-flex items-center rounded border border-rule bg-panel p-0.5">
                {#each METRIC_KINDS as kind (kind)}
                  {@const active = dataset.metric === kind}
                  <button
                    type="button"
                    aria-pressed={active}
                    onclick={() => onSetMetric(dataset.id, kind)}
                    class="h-6 rounded border px-1.5 font-mono text-[10px] font-medium transition-colors {active
                      ? 'border-rule-strong bg-raised text-fg'
                      : 'border-transparent text-muted hover:text-fg'}"
                  >
                    {metricShortLabel(kind)}
                  </button>
                {/each}
              </div>

              <div class="ml-auto flex items-center gap-1">
                <Button variant="outline" size="sm" icon={LineChart} onclick={() => onOpenGraphTab(dataset.id)}>
                  Graph
                </Button>
                <Button variant="outline" size="sm" icon={BarChart3} onclick={() => onOpenAnalyticsTab(dataset.id)}>
                  Analytics
                </Button>
                <IconButton
                  label="Remove {dataset.name}"
                  icon={Trash2}
                  size="sm"
                  class="hover:text-danger"
                  onclick={() => onRemoveDataset(dataset.id)}
                />
              </div>
            </div>
          </div>
        {/each}
      </div>

      <footer class="flex items-center justify-between border-t border-rule px-4 py-3">
        <span class="text-xs text-hint">Removing all returns to landing</span>
        <Button variant="danger" size="sm" icon={Trash2} onclick={onClearAll}>Clear all</Button>
      </footer>
    </aside>
  </div>
{/if}
