<script lang="ts">
  import {
    Check,
    ChevronDown,
    Columns2,
    LayoutGrid,
    PanelRight,
    Plus,
    RotateCcw,
    Rows2,
    Square,
    X,
  } from '@lucide/svelte';
  import type { Snippet } from 'svelte';

  import { clickOutside } from '../clickOutside';
  import { formatFpsLabel, parseFpsInput } from '../metricScale';
  import type { PaneOrientation } from '../types';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';

  const FPS_PRESETS: readonly { label: string; value: number | null; detail?: string }[] = [
    { label: 'Off', value: null },
    { label: '23.976 fps', value: 24000 / 1001, detail: '24000/1001' },
    { label: '24 fps', value: 24 },
    { label: '25 fps', value: 25 },
    { label: '29.97 fps', value: 30000 / 1001, detail: '30000/1001' },
    { label: '30 fps', value: 30 },
    { label: '50 fps', value: 50 },
    { label: '59.94 fps', value: 60000 / 1001, detail: '60000/1001' },
    { label: '60 fps', value: 60 },
  ];

  let {
    mode,
    datasetCount = 0,
    fps = null,
    drawerOpen = false,
    paneCount = 1,
    paneOrientation = 'horizontal',
    isUniformHorizontal = false,
    isUniformVertical = false,
    onAddFiles,
    onFpsChange,
    onToggleDrawer,
    onLayoutSingle,
    onLayoutHorizontal,
    onLayoutVertical,
    onLayoutEqualize,
    onReset,
    highlightsSlot,
    sessionsSlot,
    shareSlot,
    helpSlot,
  }: {
    mode: 'landing' | 'dashboard';
    datasetCount?: number;
    fps?: number | null;
    drawerOpen?: boolean;
    paneCount?: number;
    paneOrientation?: PaneOrientation;
    isUniformHorizontal?: boolean;
    isUniformVertical?: boolean;
    onAddFiles?: (files: FileList | File[]) => void;
    onFpsChange?: (fps: number | null) => void;
    onToggleDrawer?: () => void;
    onLayoutSingle?: () => void;
    onLayoutHorizontal?: () => void;
    onLayoutVertical?: () => void;
    onLayoutEqualize?: () => void;
    onReset?: () => void;
    highlightsSlot?: Snippet;
    sessionsSlot?: Snippet;
    shareSlot?: Snippet;
    helpSlot?: Snippet;
  } = $props();

  let fileInput: HTMLInputElement | undefined = $state();
  let fpsMenuOpen = $state(false);
  let customFpsInput = $state('');
  let customFpsError = $state<string | null>(null);

  const fpsTriggerLabel = $derived(formatFpsLabel(fps));
  const selectedFpsSelectValue = $derived(fps === null ? '' : String(fps));
  const datasetLabel = $derived(datasetCount === 1 ? '1 dataset' : `${datasetCount} datasets`);
  const singlePressed = $derived(paneCount === 1);
  const horizontalPressed = $derived(paneCount > 1 && isUniformHorizontal);
  const verticalPressed = $derived(paneCount > 1 && isUniformVertical);

  function isPresetSelected(presetValue: number | null): boolean {
    if (presetValue === null) {
      return fps === null;
    }

    return fps !== null && Math.abs(fps - presetValue) < 0.002;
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

  function selectFpsPreset(value: number | null): void {
    customFpsError = null;
    onFpsChange?.(value);
  }

  function handleHiddenFpsSelect(event: Event): void {
    const select = event.currentTarget as HTMLSelectElement;
    if (select.value === '') {
      onFpsChange?.(null);
      return;
    }

    const parsed = parseFpsInput(select.value);
    onFpsChange?.(parsed);
  }

  function applyCustomFps(event?: Event): void {
    event?.preventDefault();
    const trimmed = customFpsInput.trim();
    if (trimmed.length === 0) {
      customFpsError = null;
      onFpsChange?.(null);
      return;
    }

    const parsed = parseFpsInput(trimmed);
    if (parsed === null) {
      customFpsError = 'Enter a positive float (e.g. 59.94) or fraction (e.g. 24000/1001).';
      return;
    }

    customFpsError = null;
    onFpsChange?.(parsed);
  }
</script>

<header
  data-header-mode={mode}
  class="sticky top-0 z-30 flex h-13 shrink-0 items-center gap-3 border-b border-rule bg-page/95 px-5 backdrop-blur-sm"
>
  <div class="flex min-w-0 items-center gap-2.5">
    {#if mode === 'dashboard' && onReset}
      <button
        type="button"
        title="Clear all files and return home"
        onclick={onReset}
        class="text-sm font-semibold tracking-tight text-fg transition-colors hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
      >
        Video Metrics
      </button>
    {:else}
      <span class="text-sm font-semibold tracking-tight text-fg">Video Metrics</span>
    {/if}

    {#if mode === 'dashboard'}
      <Badge tone="neutral" mono data-dataset-count>{datasetLabel}</Badge>

      {#if onReset}
        <Button
          variant="ghost"
          size="sm"
          icon={RotateCcw}
          data-header-reset
          title="Clear all files and return home"
          onclick={onReset}
        >
          Reset
        </Button>
      {/if}
    {/if}
  </div>

  <div class="ml-auto flex items-center gap-2">
    {#if mode === 'dashboard'}
      <input
        bind:this={fileInput}
        type="file"
        multiple
        accept=".json,application/json"
        class="sr-only"
        aria-label="Add FFVship JSON files"
        onchange={handleFileChange}
      />

      <Button variant="outline" size="sm" icon={Plus} onclick={openFilePicker}>Add JSON</Button>

      <div
        data-header-layout-controls
        data-active-orientation={paneOrientation}
        role="group"
        aria-label="Pane layout"
        class="inline-flex h-7 items-center gap-0.5 rounded-md border border-rule-strong bg-panel p-0.5"
      >
        <button
          type="button"
          data-layout-preset="single"
          aria-label="Single pane layout"
          title="Single pane layout"
          aria-pressed={singlePressed}
          onclick={onLayoutSingle}
          class="inline-flex size-6 items-center justify-center rounded border transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent {singlePressed
            ? 'border-rule-strong bg-raised text-fg'
            : 'border-transparent text-muted hover:text-fg'}"
        >
          <Square size={13} aria-hidden="true" />
        </button>

        <button
          type="button"
          data-layout-preset="horizontal"
          data-pane-orientation="horizontal"
          aria-label="Split panes side-by-side"
          title="Split panes side-by-side"
          aria-pressed={horizontalPressed}
          onclick={onLayoutHorizontal}
          class="inline-flex size-6 items-center justify-center rounded border transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent {horizontalPressed
            ? 'border-rule-strong bg-raised text-fg'
            : 'border-transparent text-muted hover:text-fg'}"
        >
          <Columns2 size={13} aria-hidden="true" />
        </button>

        <button
          type="button"
          data-layout-preset="vertical"
          data-pane-orientation="vertical"
          aria-label="Split panes stacked"
          title="Split panes stacked"
          aria-pressed={verticalPressed}
          onclick={onLayoutVertical}
          class="inline-flex size-6 items-center justify-center rounded border transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent {verticalPressed
            ? 'border-rule-strong bg-raised text-fg'
            : 'border-transparent text-muted hover:text-fg'}"
        >
          <Rows2 size={13} aria-hidden="true" />
        </button>

        <button
          type="button"
          data-layout-equalize
          aria-label="Equalize pane sizes"
          title="Equalize pane sizes"
          disabled={paneCount <= 1}
          onclick={onLayoutEqualize}
          class="inline-flex size-6 items-center justify-center rounded border border-transparent text-muted transition-colors hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40"
        >
          <LayoutGrid size={13} aria-hidden="true" />
        </button>
      </div>

      <div class="relative" use:clickOutside={{ enabled: fpsMenuOpen, onClose: () => (fpsMenuOpen = false) }}>
        <select
          aria-label="Timecode FPS"
          aria-hidden="true"
          tabindex="-1"
          value={selectedFpsSelectValue}
          onchange={handleHiddenFpsSelect}
          class="sr-only"
        >
          <option value="">Off</option>
          <option value="23.976">23.976</option>
          <option value="24">24</option>
          <option value="25">25</option>
          <option value="29.97">29.97</option>
          <option value="30">30</option>
          <option value="50">50</option>
          <option value="59.94">59.94</option>
          <option value="60">60</option>
        </select>

        <button
          type="button"
          data-fps-trigger
          aria-label="Timecode FPS"
          aria-expanded={fpsMenuOpen}
          onclick={() => {
            fpsMenuOpen = !fpsMenuOpen;
            if (fpsMenuOpen) {
              customFpsError = null;
              customFpsInput = fps !== null ? String(Number(fps.toFixed(3))) : '';
            }
          }}
          class="inline-flex h-7 items-center gap-1.5 rounded-md border px-2 font-mono text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent {fpsMenuOpen
            ? 'border-accent/60 bg-accent-soft text-accent'
            : 'border-rule-strong bg-panel text-fg hover:border-white/25'}"
        >
          <span>{fpsTriggerLabel}</span>
          <ChevronDown size={12} aria-hidden="true" class="text-muted" />
        </button>

        {#if fpsMenuOpen}
          <div
            data-fps-popover
            class="absolute top-full right-0 z-40 mt-1.5 w-60 rounded-lg border border-rule-strong bg-raised p-2.5 text-xs shadow-xl"
          >
            <div class="mb-2 flex items-center justify-between text-[11px] font-medium text-muted">
              <span>Timecode FPS</span>
              <button
                type="button"
                aria-label="Close FPS menu"
                onclick={() => (fpsMenuOpen = false)}
                class="text-hint hover:text-fg"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>

            <div class="grid grid-cols-2 gap-1">
              {#each FPS_PRESETS as preset (preset.label)}
                {@const active = isPresetSelected(preset.value)}
                <button
                  type="button"
                  data-fps-preset={preset.value === null ? 'off' : String(preset.value)}
                  aria-pressed={active}
                  onclick={() => selectFpsPreset(preset.value)}
                  class="flex items-center justify-between rounded border px-2 py-1 text-left font-mono text-[11px] transition-colors {active
                    ? 'border-accent/60 bg-accent-soft text-accent'
                    : 'border-rule bg-page text-fg hover:border-rule-strong'}"
                >
                  <span class="truncate">{preset.label}</span>
                  {#if active}
                    <Check size={11} aria-hidden="true" class="shrink-0" />
                  {/if}
                </button>
              {/each}
            </div>

            <form onsubmit={applyCustomFps} class="mt-2.5 border-t border-rule pt-2.5">
              <label for="custom-fps-input" class="mb-1 block text-[10px] font-medium text-muted">
                Custom (float or num/den)
              </label>
              <div class="flex items-center gap-1.5">
                <input
                  id="custom-fps-input"
                  type="text"
                  data-fps-custom-input
                  placeholder="24000/1001"
                  bind:value={customFpsInput}
                  oninput={() => (customFpsError = null)}
                  class="h-7 min-w-0 flex-1 rounded border border-rule-strong bg-well px-2 font-mono text-[11px] text-fg focus:border-accent focus:outline-none"
                />
                <button
                  type="submit"
                  data-fps-custom-apply
                  class="inline-flex h-7 shrink-0 items-center rounded border border-rule-strong bg-panel px-2 text-[11px] font-medium text-fg transition-colors hover:border-accent/60 hover:text-accent"
                >
                  Apply
                </button>
              </div>
              {#if customFpsError !== null}
                <p data-fps-custom-error class="m-0 mt-1 text-[10px] text-danger">{customFpsError}</p>
              {/if}
            </form>
          </div>
        {/if}
      </div>

      {#if highlightsSlot}
        {@render highlightsSlot()}
      {/if}

      <Button
        variant="outline"
        size="sm"
        icon={PanelRight}
        aria-pressed={drawerOpen}
        class={drawerOpen ? 'border-accent/60 bg-accent-soft text-accent' : ''}
        onclick={onToggleDrawer}
      >
        Datasets
      </Button>

      {#if sessionsSlot}
        {@render sessionsSlot()}
      {/if}

      {#if shareSlot}
        {@render shareSlot()}
      {/if}

      {#if helpSlot}
        {@render helpSlot()}
      {/if}
    {/if}
  </div>
</header>
