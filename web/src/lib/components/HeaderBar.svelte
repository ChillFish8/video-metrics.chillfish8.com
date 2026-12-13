<script lang="ts">
  import { Link2, PanelRight, Plus, ShieldCheck } from '@lucide/svelte';
  import type { Snippet } from 'svelte';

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
    syncZoom = false,
    drawerOpen = false,
    onAddFiles,
    onFpsChange,
    onToggleSyncZoom,
    onToggleDrawer,
    shareSlot,
  }: {
    mode: 'landing' | 'dashboard';
    datasetCount?: number;
    fps?: number | null;
    syncZoom?: boolean;
    drawerOpen?: boolean;
    onAddFiles?: (files: FileList | File[]) => void;
    onFpsChange?: (fps: number | null) => void;
    onToggleSyncZoom?: () => void;
    onToggleDrawer?: () => void;
    shareSlot?: Snippet;
  } = $props();

  let fileInput: HTMLInputElement | undefined = $state();

  const selectedFpsValue = $derived(fps === null ? '' : String(fps));
  const datasetLabel = $derived(datasetCount === 1 ? '1 dataset' : `${datasetCount} datasets`);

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
  class="sticky top-0 z-30 flex h-13 items-center gap-3 border-b border-rule bg-page/95 px-5 backdrop-blur-sm"
>
  <div class="flex min-w-0 items-center gap-2.5">
    <span class="font-mono text-xs font-semibold tracking-[0.22em] text-fg uppercase">video-metrics</span>
    <span class="hidden font-mono text-xs text-hint sm:inline">chillfish8.com</span>

    {#if mode === 'dashboard'}
      <Badge tone="neutral" mono data-dataset-count>{datasetLabel}</Badge>
    {/if}
  </div>

  <div class="ml-auto flex items-center gap-2">
    {#if mode === 'landing'}
      <Badge tone="neutral">
        <ShieldCheck size={12} aria-hidden="true" />
        100% client-side
      </Badge>
    {:else}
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
        icon={Link2}
        aria-pressed={syncZoom}
        class={syncZoom ? 'border-accent/60 bg-accent-soft text-accent' : ''}
        onclick={onToggleSyncZoom}
      >
        Sync Zoom
      </Button>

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

      {#if shareSlot}
        {@render shareSlot()}
      {/if}
    {/if}
  </div>
</header>
