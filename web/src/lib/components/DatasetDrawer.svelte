<script lang="ts">
  import { BarChart3, Check, Database, LineChart, Pencil, Plus, Trash2, X } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';
  import { formatScore, metricShortLabel } from '../metricScale';
  import type { WorkspaceDataset } from '../store/workspace.svelte';
  import type { MetricKind } from '../types';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';

  const METRIC_KINDS: readonly MetricKind[] = ['ssimu2', 'cvvdp', 'butteraugli'];

  let {
    datasets,
    onAddFiles,
    onRenameDataset,
    onSetMetric,
    onOpenGraphTab,
    onOpenAnalyticsTab,
    onRemoveDataset,
    onClearAll,
  }: {
    datasets: WorkspaceDataset[];
    onAddFiles?: (files: FileList | File[]) => void;
    onRenameDataset: (datasetId: string, name: string) => void;
    onSetMetric: (datasetId: string, metric: MetricKind) => void;
    onOpenGraphTab: (datasetId: string) => void;
    onOpenAnalyticsTab: (datasetId: string) => void;
    onRemoveDataset: (datasetId: string) => void;
    onClearAll: () => void;
  } = $props();

  let open = $state(false);
  let editingId = $state<string | null>(null);
  let draftName = $state('');
  let fileInput: HTMLInputElement | undefined = $state();

  function toggleOpen(): void {
    open = !open;
    if (!open) {
      editingId = null;
    }
  }

  function closePopover(): void {
    editingId = null;
    open = false;
  }

  function openFilePicker(): void {
    fileInput?.click();
  }

  function handleFileChange(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      onAddFiles?.(input.files);
    }
    input.value = '';
  }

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

  function handleRenameKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitRename();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      editingId = null;
    }
  }

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (open && editingId !== null && event.key === 'Escape') {
      event.preventDefault();
      editingId = null;
    }
  }

  function handleClearAll(): void {
    closePopover();
    onClearAll();
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<div class="relative" use:clickOutside={{ enabled: open && editingId === null, onClose: closePopover }}>
  <Button
    variant="outline"
    size="sm"
    icon={Database}
    data-datasets-trigger
    aria-expanded={open}
    class={open ? 'border-accent/60 bg-accent-soft text-accent' : ''}
    onclick={toggleOpen}
  >
    Datasets{#if datasets.length > 0}
      <span data-datasets-count class="font-data text-[11px] text-hint">({datasets.length})</span>
    {/if}
  </Button>

  {#if open}
    <div
      data-dataset-drawer
      data-datasets-popover
      role="dialog"
      aria-label="Loaded datasets"
      class="absolute top-full right-0 z-40 mt-2 flex w-[32rem] max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-lg border border-rule-strong bg-raised p-3.5 text-xs shadow-2xl"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <h3 class="m-0 text-sm font-semibold text-fg">Datasets</h3>
          <Badge tone="neutral" mono>{datasets.length}</Badge>
        </div>

        <div class="flex items-center gap-1.5">
          {#if onAddFiles}
            <input
              bind:this={fileInput}
              type="file"
              multiple
              accept=".json,application/json"
              class="sr-only"
              aria-label="Add FFVship JSON files"
              onchange={handleFileChange}
            />
            <Button variant="outline" size="sm" icon={Plus} data-datasets-add onclick={openFilePicker}>Add JSON</Button>
          {/if}
          <IconButton label="Close datasets popover" icon={X} size="sm" onclick={closePopover} />
        </div>
      </div>

      {#if datasets.length === 0}
        <p class="m-0 rounded-md border border-rule bg-panel px-3 py-3 text-center text-muted">No datasets loaded.</p>
      {:else}
        <div class="flex max-h-80 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {#each datasets as dataset (dataset.id)}
            <div
              data-drawer-dataset={dataset.id}
              class="flex flex-col gap-2 rounded-md border border-rule bg-panel px-2.5 py-2"
            >
              <div class="flex items-center gap-2">
                <span class="size-2.5 shrink-0 rounded-full" style:background-color={dataset.color}></span>

                {#if editingId === dataset.id}
                  <input
                    type="text"
                    aria-label="Dataset name"
                    bind:value={draftName}
                    onkeydown={handleRenameKeydown}
                    onblur={commitRename}
                    class="h-6 min-w-0 flex-1 rounded border border-accent/60 bg-well px-2 font-mono text-xs text-fg focus:outline-none"
                  />
                  <IconButton label="Save dataset name" icon={Check} size="sm" onclick={commitRename} />
                {:else}
                  <div class="min-w-0 flex-1">
                    <div class="truncate font-mono text-xs leading-4 font-medium text-fg" title={dataset.name}>
                      {dataset.name}
                    </div>
                    <div class="mt-0.5 truncate font-data text-[10px] leading-3.5 text-hint">
                      {dataset.frameCount.toLocaleString()} frames · score {formatScore(
                        dataset.report.summary.pooledScore,
                        dataset.metric,
                      )}{#if dataset.report.badOutlierCount > 0}
                        · <span class="text-danger">{dataset.report.badOutlierCount} outliers</span>
                      {/if}
                    </div>
                  </div>
                  <IconButton
                    label="Rename {dataset.name}"
                    icon={Pencil}
                    size="sm"
                    onclick={() => startRename(dataset)}
                  />
                {/if}
              </div>

              <div class="flex flex-wrap items-center justify-between gap-1.5">
                <div class="inline-flex items-center rounded border border-rule bg-page p-0.5">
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

                <div class="flex shrink-0 items-center gap-1">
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
      {/if}

      <div class="flex items-center justify-between gap-2 border-t border-rule pt-2.5">
        <span class="text-[11px] text-hint">Removing all returns to landing</span>
        <Button
          variant="danger"
          size="sm"
          icon={Trash2}
          data-datasets-clear-all
          disabled={datasets.length === 0}
          onclick={handleClearAll}
        >
          Clear all
        </Button>
      </div>
    </div>
  {/if}
</div>
