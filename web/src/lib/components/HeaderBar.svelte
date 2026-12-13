<script lang="ts">
  import { Columns2, LayoutGrid, PanelRight, Plus, RotateCcw, Rows2, Square } from '@lucide/svelte';
  import type { Snippet } from 'svelte';

  import type { PaneOrientation } from '../types';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';

  const FPS_OPTIONS: readonly { label: string; value: string }[] = [
    { label: 'FPS: Off', value: '' },
    { label: '23.976 fps', value: '23.976' },
    { label: '24 fps', value: '24' },
    { label: '25 fps', value: '25' },
    { label: '30 fps', value: '30' },
    { label: '60 fps', value: '60' },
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
    sessionsSlot,
    shareSlot,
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
    sessionsSlot?: Snippet;
    shareSlot?: Snippet;
  } = $props();

  let fileInput: HTMLInputElement | undefined = $state();

  const selectedFpsValue = $derived(fps === null ? '' : String(fps));
  const datasetLabel = $derived(datasetCount === 1 ? '1 dataset' : `${datasetCount} datasets`);
  const singlePressed = $derived(paneCount === 1);
  const horizontalPressed = $derived(paneCount > 1 && isUniformHorizontal);
  const verticalPressed = $derived(paneCount > 1 && isUniformVertical);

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

  function handleFpsSelect(event: Event): void {
    const select = event.currentTarget as HTMLSelectElement;
    if (select.value === '') {
      onFpsChange?.(null);
      return;
    }

    const parsed = Number(select.value);
    onFpsChange?.(Number.isFinite(parsed) ? parsed : null);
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

      <select
        aria-label="Timecode FPS"
        value={selectedFpsValue}
        onchange={handleFpsSelect}
        class="h-7 rounded-md border border-rule-strong bg-panel px-2 font-mono text-xs text-fg transition-colors hover:border-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {#each FPS_OPTIONS as option (option.value)}
          <option value={option.value} class="bg-panel text-fg">{option.label}</option>
        {/each}
      </select>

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
    {/if}
  </div>
</header>
