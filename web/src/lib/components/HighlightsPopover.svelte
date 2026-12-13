<script lang="ts">
  import { Highlighter, Trash2, X, ZoomIn } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';
  import { defaultHighlightColor, formatTimecode, HIGHLIGHT_PALETTE } from '../metricScale';
  import { buildOklchHueGradient, hexToOklchHue, highlightColorFromHue } from '../oklchColor';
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
  const oklchHueGradient = buildOklchHueGradient();

  function formatRangeTimecodes(range: HighlightRange): string | null {
    if (!hasFps || fps == null) return null;
    const startTc = formatTimecode(range.start / fps);
    const endTc = formatTimecode(range.end / fps);
    return `${startTc}–${endTc}`;
  }

  function handleLabelInput(index: number, event: Event): void {
    const raw = (event.currentTarget as HTMLInputElement).value;
    const trimmed = raw.trim();
    onUpdateRange(index, { label: trimmed.length > 0 ? raw : undefined });
  }

  function handleLabelBlur(index: number, event: Event): void {
    const raw = (event.currentTarget as HTMLInputElement).value;
    const trimmed = raw.trim();
    onUpdateRange(index, { label: trimmed.length > 0 ? trimmed : undefined });
  }

  function handleHueInput(index: number, event: Event): void {
    const hue = Number((event.currentTarget as HTMLInputElement).value);
    if (!Number.isFinite(hue)) {
      return;
    }

    onUpdateRange(index, { color: highlightColorFromHue(hue) });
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
      class="absolute top-full right-0 z-40 mt-1.5 w-[32rem] max-w-[calc(100vw-2rem)] rounded-lg border border-rule-strong bg-raised p-3 text-xs shadow-xl"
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
            {@const currentHue = Math.round(hexToOklchHue(activeColor))}
            {@const isLocal = Array.isArray(range.datasetIds)}
            {@const timecodes = formatRangeTimecodes(range)}
            {@const frameSpan = Math.max(range.end - range.start + 1, 1)}

            <div data-highlight-item={index} class="rounded-md border border-rule bg-page/80 px-2.5 py-2">
              <div class="flex items-center gap-2">
                <span class="size-2.5 shrink-0 rounded-full border border-black/30" style:background-color={activeColor}
                ></span>

                <input
                  type="text"
                  data-highlight-label-input={index}
                  aria-label="Highlight label for F{range.start}–F{range.end}"
                  placeholder="Add label…"
                  value={range.label ?? ''}
                  oninput={(event) => handleLabelInput(index, event)}
                  onblur={(event) => handleLabelBlur(index, event)}
                  onkeydown={(event) => {
                    if (event.key === 'Enter') {
                      (event.currentTarget as HTMLInputElement).blur();
                    }
                  }}
                  class="h-6 min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 text-[11px] font-medium text-fg placeholder:text-hint/70 hover:border-rule focus:border-accent focus:bg-well focus:outline-none"
                />

                <button
                  type="button"
                  data-highlight-zoom={index}
                  title="Zoom timeline to F{range.start}–F{range.end}"
                  onclick={() => onZoomToRange(range)}
                  class="group inline-flex shrink-0 items-center gap-1 rounded border border-rule bg-panel/80 px-1.5 py-0.5 font-data text-[10px] text-fg transition-colors hover:border-accent/60 hover:text-accent"
                >
                  <span>F{range.start}–F{range.end}</span>
                  <span class="text-hint">({frameSpan}f)</span>
                  {#if timecodes !== null}
                    <span class="text-muted">· {timecodes}</span>
                  {/if}
                  <ZoomIn size={10} aria-hidden="true" class="text-hint transition-colors group-hover:text-accent" />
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

              <div class="mt-2 flex items-center gap-2.5 border-t border-rule/70 pt-2">
                <div class="flex min-w-0 flex-1 items-center gap-2">
                  <input
                    type="range"
                    data-highlight-hue-slider={index}
                    aria-label="Highlight OKLCH hue"
                    title="OKLCH hue ({currentHue}°)"
                    min={0}
                    max={360}
                    step={1}
                    value={currentHue}
                    oninput={(event) => handleHueInput(index, event)}
                    class="oklch-hue-slider h-2.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full border border-white/15"
                    style:background={oklchHueGradient}
                    style:--thumb-color={activeColor}
                  />

                  <div
                    data-highlight-colors={index}
                    role="group"
                    aria-label="Highlight color presets"
                    class="flex shrink-0 items-center gap-1"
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
                        class="size-3.5 rounded-full border transition-transform hover:scale-110 {selected
                          ? 'border-white ring-1 ring-white/70'
                          : 'border-black/40 opacity-80 hover:opacity-100'}"
                        style:background-color={preset.hex}
                      ></button>
                    {/each}
                  </div>
                </div>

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
              </div>

              {#if isLocal && datasets.length > 0}
                <div
                  data-highlight-local-datasets={index}
                  class="mt-2 flex flex-wrap gap-1.5 border-t border-rule/70 pt-1.5"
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
