<script lang="ts">
  import { Highlighter, Trash2, X, ZoomIn } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';
  import { defaultHighlightColor, formatTimecode, HIGHLIGHT_PALETTE } from '../metricScale';
  import type { HighlightRange, WorkspaceDataset } from '../types';

  interface Props {
    highlightRanges: readonly HighlightRange[];
    datasets: readonly WorkspaceDataset[];
    fps: number | null;
    onZoomToRange: (range: HighlightRange) => void;
    onUpdateRange: (index: number, patch: Partial<Omit<HighlightRange, 'id'>>) => void;
    onRemoveRange: (index: number) => void;
    onClearAll: () => void;
  }

  let { highlightRanges, datasets, fps, onZoomToRange, onUpdateRange, onRemoveRange, onClearAll }: Props = $props();

  let open = $state(false);

  const hasFps = $derived(fps != null && Number.isFinite(fps) && fps > 0);
  const count = $derived(highlightRanges.length);

  function formatRangeTimecodes(range: HighlightRange): string | null {
    if (!hasFps || fps == null) return null;
    const startTc = formatTimecode(range.start / fps);
    const endTc = formatTimecode(range.end / fps);
    return `${startTc} – ${endTc}`;
  }

  function setScope(index: number, range: HighlightRange, local: boolean): void {
    if (!local) {
      onUpdateRange(index, { datasetIds: null });
      return;
    }

    if (Array.isArray(range.datasetIds) && range.datasetIds.length > 0) {
      return;
    }

    const defaultIds = datasets.length > 0 ? [datasets[0].id] : [];
    onUpdateRange(index, { datasetIds: defaultIds });
  }

  function toggleDatasetScope(index: number, range: HighlightRange, datasetId: string): void {
    const current = Array.isArray(range.datasetIds) ? range.datasetIds : [];
    const exists = current.includes(datasetId);
    const next = exists ? current.filter((id) => id !== datasetId) : [...current, datasetId];
    onUpdateRange(index, { datasetIds: next });
  }
</script>

<div class="relative" use:clickOutside={{ enabled: open, onClose: () => (open = false) }}>
  <button
    type="button"
    data-highlights-trigger
    aria-expanded={open}
    onclick={() => (open = !open)}
    class="inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors {open
      ? 'border-accent/60 bg-accent-soft text-accent'
      : count > 0
        ? 'border-warn/45 bg-panel text-fg hover:border-warn/70'
        : 'border-rule-strong bg-panel text-muted hover:border-white/25 hover:text-fg'}"
  >
    <Highlighter size={13} aria-hidden="true" class={count > 0 ? 'text-warn' : ''} />
    <span>Highlights</span>
    {#if count > 0}
      <span data-highlights-count class="font-mono text-[11px] text-warn">({count})</span>
    {/if}
  </button>

  {#if open}
    <div
      data-highlights-popover
      class="absolute top-full right-0 z-40 mt-1.5 w-80 rounded-lg border border-rule-strong bg-raised p-3 text-xs shadow-xl"
    >
      <div class="mb-2.5 flex items-center justify-between gap-2">
        <span class="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted">
          <Highlighter size={12} aria-hidden="true" class="text-warn" />
          <span>Highlights {count > 0 ? `(${count})` : ''}</span>
        </span>

        <div class="flex items-center gap-2">
          {#if count > 0}
            <button
              type="button"
              data-highlights-clear-all
              onclick={onClearAll}
              class="text-[11px] text-muted transition-colors hover:text-danger"
            >
              Clear all
            </button>
          {/if}
          <button
            type="button"
            aria-label="Close highlights menu"
            onclick={() => (open = false)}
            class="text-hint hover:text-fg"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      </div>

      {#if count === 0}
        <p class="m-0 rounded border border-rule bg-page/70 px-2.5 py-3 text-center text-[11px] text-muted">
          No highlights yet. Drag in Highlight mode, <kbd class="font-mono text-fg">Ctrl+Drag</kbd> to add sections, or
          <kbd class="font-mono text-fg">Shift+Click</kbd> from anchor.
        </p>
      {:else}
        <div class="flex max-h-96 flex-col gap-2 overflow-y-auto pr-0.5">
          {#each highlightRanges as range, index (range.id ?? `${index}-${range.start}-${range.end}`)}
            {@const activeColor = range.color?.trim() || defaultHighlightColor(index)}
            {@const isLocal = Array.isArray(range.datasetIds)}
            {@const timecodes = formatRangeTimecodes(range)}
            {@const frameSpan = Math.max(range.end - range.start + 1, 1)}

            <div data-highlight-item={index} class="rounded-md border border-rule bg-page/80 p-2">
              <div class="flex items-start justify-between gap-2">
                <button
                  type="button"
                  data-highlight-zoom={index}
                  title="Zoom timeline to F{range.start}–F{range.end}"
                  onclick={() => onZoomToRange(range)}
                  class="group flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left"
                >
                  <span
                    class="inline-flex items-center gap-1.5 font-data text-[11px] font-medium text-fg group-hover:text-accent"
                  >
                    <span class="size-2 shrink-0 rounded-full" style:background-color={activeColor}></span>
                    <span>F{range.start}–F{range.end}</span>
                    <span class="text-[10px] font-normal text-hint">({frameSpan}f)</span>
                    <ZoomIn
                      size={11}
                      aria-hidden="true"
                      class="text-hint opacity-0 transition-opacity group-hover:opacity-100"
                    />
                  </span>
                  {#if timecodes !== null}
                    <span class="pl-3.5 font-data text-[10px] text-muted">{timecodes}</span>
                  {/if}
                </button>

                <button
                  type="button"
                  data-highlight-delete={index}
                  aria-label="Delete highlight F{range.start}–F{range.end}"
                  title="Delete highlight"
                  onclick={() => onRemoveRange(index)}
                  class="inline-flex size-6 shrink-0 items-center justify-center rounded text-hint transition-colors hover:bg-white/[0.06] hover:text-danger"
                >
                  <Trash2 size={12} aria-hidden="true" />
                </button>
              </div>

              <div class="mt-2 flex items-center justify-between gap-2 border-t border-rule/70 pt-2">
                <div
                  data-highlight-colors={index}
                  role="group"
                  aria-label="Highlight color"
                  class="flex items-center gap-1"
                >
                  {#each HIGHLIGHT_PALETTE as preset (preset.hex)}
                    {@const selected = activeColor.toLowerCase() === preset.hex.toLowerCase()}
                    <button
                      type="button"
                      data-highlight-color={preset.name.toLowerCase()}
                      aria-label="Set highlight color {preset.name}"
                      aria-pressed={selected}
                      title={preset.name}
                      onclick={() => onUpdateRange(index, { color: preset.hex })}
                      class="size-4 rounded-full border transition-transform hover:scale-110 {selected
                        ? 'border-white ring-1 ring-white/70'
                        : 'border-black/40 opacity-80 hover:opacity-100'}"
                      style:background-color={preset.hex}
                    ></button>
                  {/each}
                </div>

                <div
                  data-highlight-scope={index}
                  role="group"
                  aria-label="Highlight scope"
                  class="inline-flex rounded border border-rule bg-panel p-0.5 text-[10px]"
                >
                  <button
                    type="button"
                    data-scope-option="global"
                    aria-pressed={!isLocal}
                    onclick={() => setScope(index, range, false)}
                    class="rounded-sm px-1.5 py-0.5 leading-none transition-colors {!isLocal
                      ? 'bg-raised text-fg'
                      : 'text-muted hover:text-fg'}"
                  >
                    Global
                  </button>
                  <button
                    type="button"
                    data-scope-option="local"
                    aria-pressed={isLocal}
                    onclick={() => setScope(index, range, true)}
                    class="rounded-sm px-1.5 py-0.5 leading-none transition-colors {isLocal
                      ? 'bg-raised text-fg'
                      : 'text-muted hover:text-fg'}"
                  >
                    Local
                  </button>
                </div>
              </div>

              {#if isLocal && datasets.length > 0}
                <div
                  data-highlight-local-datasets={index}
                  class="mt-2 flex flex-col gap-1 border-t border-rule/70 pt-1.5"
                >
                  {#each datasets as dataset (dataset.id)}
                    {@const checked = range.datasetIds?.includes(dataset.id) ?? false}
                    <label
                      class="flex cursor-pointer items-center justify-between gap-2 rounded px-1 py-0.5 hover:bg-white/[0.04]"
                    >
                      <span class="flex min-w-0 items-center gap-1.5">
                        <span class="size-1.5 shrink-0 rounded-full" style:background-color={dataset.color}></span>
                        <span class="truncate font-mono text-[10px] text-fg">{dataset.name}</span>
                      </span>
                      <input
                        type="checkbox"
                        data-highlight-dataset-checkbox={dataset.id}
                        {checked}
                        onchange={() => toggleDatasetScope(index, range, dataset.id)}
                        class="accent-accent"
                      />
                    </label>
                  {/each}
                </div>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>
