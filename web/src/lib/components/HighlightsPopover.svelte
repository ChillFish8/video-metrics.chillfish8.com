<script lang="ts">
  import { Highlighter, Trash2, X, ZoomIn } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';
  import { graphInteraction } from '../graphInteraction.svelte';
  import { defaultHighlightColor, formatTimecode, HIGHLIGHT_PALETTE } from '../metricScale';
  import { buildOklchHueGradient, hexToOklchHue, highlightColorFromHue } from '../oklchColor';
  import type { HighlightRange, WorkspaceDataset } from '../types';
  import Tooltip from '../ui/Tooltip.svelte';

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
  let colorPickerKey = $state<string | null>(null);
  let confirmDeleteKey = $state<string | null>(null);
  let confirmClearAll = $state(false);
  let editingKey = $state<string | null>(null);
  let editingDraft = $state('');
  let editingInputEl: HTMLInputElement | null = null;

  const hasFps = $derived(fps != null && Number.isFinite(fps) && fps > 0);
  const count = $derived(highlightRanges.length);
  const oklchHueGradient = buildOklchHueGradient();

  function rowKeyFor(range: HighlightRange, index: number): string {
    return range.id ?? `${index}-${range.start}-${range.end}`;
  }

  function cancelConfirmations(): void {
    confirmDeleteKey = null;
    confirmClearAll = false;
  }

  function clearTransientState(): void {
    colorPickerKey = null;
    cancelConfirmations();
    editingKey = null;
    editingDraft = '';
    editingInputEl = null;
  }

  function closePopover(): void {
    open = false;
    clearTransientState();
  }

  function togglePopover(): void {
    if (open) {
      closePopover();
      return;
    }

    open = true;
  }

  function handleWindowKeydownCapture(event: KeyboardEvent): void {
    if (!open || event.key !== 'Escape' || editingKey === null) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    const inputEl = editingInputEl;
    editingKey = null;
    editingDraft = '';
    editingInputEl = null;
    inputEl?.blur();
  }

  function handlePopoverClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-highlights-clear-all], [data-highlight-delete]')) {
      return;
    }

    cancelConfirmations();
  }

  function formatRangeTimecodes(range: HighlightRange): string | null {
    if (!hasFps || fps == null) return null;
    const startTc = formatTimecode(range.start / fps);
    const endTc = formatTimecode(range.end / fps);
    return `${startTc}–${endTc}`;
  }

  function handleLabelFocus(rowKey: string, range: HighlightRange, event: FocusEvent): void {
    cancelConfirmations();
    editingKey = rowKey;
    editingDraft = range.label ?? '';
    editingInputEl = event.currentTarget as HTMLInputElement;
  }

  function handleLabelInput(rowKey: string, event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    editingKey = rowKey;
    editingDraft = input.value;
    editingInputEl = input;
  }

  function commitLabelEdit(index: number, rowKey: string, range: HighlightRange): void {
    if (editingKey !== rowKey) {
      return;
    }

    const trimmed = editingDraft.trim();
    const nextLabel = trimmed.length > 0 ? trimmed : undefined;
    const prevLabel = range.label?.trim() || undefined;
    editingKey = null;
    editingDraft = '';
    editingInputEl = null;

    if (nextLabel !== prevLabel) {
      onUpdateRange(index, { label: nextLabel });
    }
  }

  function handleLabelKeydown(index: number, rowKey: string, range: HighlightRange, event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      const input = event.currentTarget as HTMLInputElement;
      commitLabelEdit(index, rowKey, range);
      input.blur();
    }
  }

  function toggleColorPicker(rowKey: string, event: MouseEvent): void {
    event.stopPropagation();
    cancelConfirmations();
    colorPickerKey = colorPickerKey === rowKey ? null : rowKey;
  }

  function handleHueInput(index: number, event: Event): void {
    const hue = Number((event.currentTarget as HTMLInputElement).value);
    if (!Number.isFinite(hue)) {
      return;
    }

    onUpdateRange(index, { color: highlightColorFromHue(hue) });
  }

  function setScope(index: number, range: HighlightRange, local: boolean): void {
    cancelConfirmations();

    if (!local) {
      onUpdateRange(index, { datasetIds: null });
      return;
    }

    if (Array.isArray(range.datasetIds) && range.datasetIds.length > 0) {
      return;
    }

    const originId = range.originDatasetId?.trim();
    const hasOrigin = originId ? datasets.some((dataset) => dataset.id === originId) : false;
    const defaultIds = hasOrigin && originId ? [originId] : datasets.length > 0 ? [datasets[0].id] : [];
    onUpdateRange(index, { datasetIds: defaultIds });
  }

  function toggleDatasetScope(index: number, range: HighlightRange, datasetId: string): void {
    cancelConfirmations();
    const current = Array.isArray(range.datasetIds) ? range.datasetIds : [];
    const exists = current.includes(datasetId);
    const next = exists ? current.filter((id) => id !== datasetId) : [...current, datasetId];
    onUpdateRange(index, { datasetIds: next });
  }

  function handleDeleteClick(index: number, rowKey: string, range: HighlightRange, event: MouseEvent): void {
    event.stopPropagation();
    confirmClearAll = false;

    if (confirmDeleteKey !== rowKey) {
      confirmDeleteKey = rowKey;
      return;
    }

    confirmDeleteKey = null;
    if (colorPickerKey === rowKey) {
      colorPickerKey = null;
    }
    if (editingKey === rowKey) {
      editingKey = null;
      editingDraft = '';
      editingInputEl = null;
    }
    if (range.id && graphInteraction.selectedHighlightId === range.id) {
      graphInteraction.clearSelectedHighlight();
    }
    onRemoveRange(index);
  }

  function handleClearAllClick(event: MouseEvent): void {
    event.stopPropagation();
    confirmDeleteKey = null;

    if (!confirmClearAll) {
      confirmClearAll = true;
      return;
    }

    clearTransientState();
    onClearAll();
    graphInteraction.clearHighlightRanges();
    graphInteraction.clearSelectedHighlight();
  }
</script>

<svelte:window onkeydowncapture={handleWindowKeydownCapture} />

<div class="relative" use:clickOutside={{ enabled: open, onClose: closePopover }}>
  <button
    type="button"
    data-highlights-trigger
    aria-expanded={open}
    onclick={togglePopover}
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
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
      data-highlights-popover
      onclick={handlePopoverClick}
      class="absolute top-full right-0 z-40 mt-1.5 w-[36rem] max-w-[calc(100vw-2rem)] rounded-lg border border-rule-strong bg-raised p-3 text-xs shadow-xl"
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
              aria-label={confirmClearAll ? 'Confirm clear all highlights' : 'Clear all highlights'}
              onclick={handleClearAllClick}
              class="rounded px-1.5 py-0.5 text-[11px] transition-colors {confirmClearAll
                ? 'border border-danger/60 bg-danger/15 font-medium text-danger hover:bg-danger/25'
                : 'text-muted hover:text-danger'}"
            >
              {confirmClearAll ? 'Confirm clear?' : 'Clear all'}
            </button>
          {/if}
          <button
            type="button"
            aria-label="Close highlights menu"
            onclick={closePopover}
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
        <div class="flex max-h-96 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {#each highlightRanges as range, index (rowKeyFor(range, index))}
            {@const rowKey = rowKeyFor(range, index)}
            {@const activeColor = range.color?.trim() || defaultHighlightColor(index)}
            {@const currentHue = Math.round(hexToOklchHue(activeColor))}
            {@const isLocal = Array.isArray(range.datasetIds)}
            {@const isColorOpen = colorPickerKey === rowKey}
            {@const isConfirmingDelete = confirmDeleteKey === rowKey}
            {@const timecodes = formatRangeTimecodes(range)}
            {@const frameSpan = Math.max(range.end - range.start + 1, 1)}

            <div data-highlight-item={index} class="rounded-md border border-rule bg-page/80 px-2 py-1.5">
              <div data-highlight-row={index} class="flex items-center gap-1.5">
                <Tooltip text="Choose highlight color" side="top">
                  <button
                    type="button"
                    data-highlight-color-swatch={index}
                    aria-label="Choose color for highlight F{range.start}–F{range.end}"
                    aria-expanded={isColorOpen}
                    onclick={(event) => toggleColorPicker(rowKey, event)}
                    class="size-4 shrink-0 rounded-full border transition-transform hover:scale-110 {isColorOpen
                      ? 'border-white ring-2 ring-accent/70'
                      : 'border-white/30'}"
                    style:background-color={activeColor}
                  ></button>
                </Tooltip>

                <input
                  type="text"
                  data-highlight-label-input={index}
                  aria-label="Highlight label for F{range.start}–F{range.end}"
                  placeholder="Highlight {index + 1}"
                  value={editingKey === rowKey ? editingDraft : (range.label ?? '')}
                  onfocus={(event) => handleLabelFocus(rowKey, range, event)}
                  oninput={(event) => handleLabelInput(rowKey, event)}
                  onblur={() => commitLabelEdit(index, rowKey, range)}
                  onkeydown={(event) => handleLabelKeydown(index, rowKey, range, event)}
                  class="h-6 min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 text-[11px] font-medium text-fg placeholder:text-hint/80 hover:border-rule focus:border-accent focus:bg-well focus:outline-none"
                />

                <Tooltip text="Jump to F{range.start}–F{range.end} ({frameSpan}f)" side="top">
                  <button
                    type="button"
                    data-highlight-zoom={index}
                    onclick={() => {
                      cancelConfirmations();
                      onZoomToRange(range);
                    }}
                    class="group inline-flex shrink-0 items-center gap-1 rounded border border-rule bg-panel/80 px-1.5 py-0.5 font-data text-[10px] text-fg transition-colors hover:border-accent/60 hover:text-accent"
                  >
                    <span>F{range.start}–F{range.end}</span>
                    {#if timecodes !== null}
                      <span class="text-muted">· {timecodes}</span>
                    {/if}
                    <ZoomIn size={10} aria-hidden="true" class="text-hint transition-colors group-hover:text-accent" />
                  </button>
                </Tooltip>

                <div
                  data-highlight-scope={index}
                  role="group"
                  aria-label="Highlight scope"
                  class="inline-flex shrink-0 rounded border border-rule bg-panel p-0.5 text-[10px]"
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

                <Tooltip text={isConfirmingDelete ? 'Click again to delete' : 'Delete highlight'} side="top">
                  <button
                    type="button"
                    data-highlight-delete={index}
                    aria-label={isConfirmingDelete
                      ? 'Confirm delete highlight'
                      : `Delete highlight F${range.start}–F${range.end}`}
                    onclick={(event) => handleDeleteClick(index, rowKey, range, event)}
                    class="inline-flex h-6 shrink-0 items-center justify-center rounded transition-colors {isConfirmingDelete
                      ? 'border border-danger/60 bg-danger/15 px-1.5 text-[10px] font-medium text-danger hover:bg-danger/25'
                      : 'w-6 text-hint hover:bg-white/[0.06] hover:text-danger'}"
                  >
                    {#if isConfirmingDelete}
                      <span>Confirm</span>
                    {:else}
                      <Trash2 size={12} aria-hidden="true" />
                    {/if}
                  </button>
                </Tooltip>
              </div>

              {#if isColorOpen}
                <div
                  data-highlight-color-picker={index}
                  class="mt-1.5 flex items-center gap-2 border-t border-rule/70 pt-1.5"
                >
                  <input
                    type="range"
                    data-highlight-hue-slider={index}
                    aria-label="Highlight OKLCH hue"
                    min={0}
                    max={360}
                    step={1}
                    value={currentHue}
                    oninput={(event) => handleHueInput(index, event)}
                    class="oklch-hue-slider h-2.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full border border-white/15"
                    style:background={oklchHueGradient}
                    style:--thumb-color={activeColor}
                  />

                  <span class="w-8 shrink-0 text-right font-mono text-[10px] text-muted">{currentHue}°</span>

                  <div
                    data-highlight-colors={index}
                    role="group"
                    aria-label="Highlight color presets"
                    class="flex shrink-0 items-center gap-1"
                  >
                    {#each HIGHLIGHT_PALETTE as preset (preset.hex)}
                      {@const selected = activeColor.toLowerCase() === preset.hex.toLowerCase()}
                      <Tooltip text={preset.name} side="top">
                        <button
                          type="button"
                          data-highlight-color={preset.name.toLowerCase()}
                          aria-label="Set highlight color {preset.name}"
                          aria-pressed={selected}
                          onclick={() => onUpdateRange(index, { color: preset.hex })}
                          class="size-3.5 rounded-full border transition-transform hover:scale-110 {selected
                            ? 'border-white ring-1 ring-white/70'
                            : 'border-black/40 opacity-80 hover:opacity-100'}"
                          style:background-color={preset.hex}
                        ></button>
                      </Tooltip>
                    {/each}
                  </div>
                </div>
              {/if}

              {#if isLocal && datasets.length > 0}
                <div
                  data-highlight-local-datasets={index}
                  class="mt-1.5 flex flex-wrap gap-1.5 border-t border-rule/70 pt-1.5"
                >
                  {#each datasets as dataset (dataset.id)}
                    {@const checked = range.datasetIds?.includes(dataset.id) ?? false}
                    <label
                      class="inline-flex cursor-pointer items-center gap-1.5 rounded border border-rule/70 bg-panel/70 px-1.5 py-0.5 hover:bg-white/[0.04]"
                    >
                      <span class="size-1.5 shrink-0 rounded-full" style:background-color={dataset.color}></span>
                      <span class="max-w-36 truncate font-mono text-[10px] text-fg">{dataset.name}</span>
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

<style>
  .oklch-hue-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 12px;
    height: 12px;
    border-radius: 9999px;
    background: var(--thumb-color, #fbbf24);
    border: 2px solid #ffffff;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
    cursor: pointer;
  }

  .oklch-hue-slider::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border-radius: 9999px;
    background: var(--thumb-color, #fbbf24);
    border: 2px solid #ffffff;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
    cursor: pointer;
  }
</style>
