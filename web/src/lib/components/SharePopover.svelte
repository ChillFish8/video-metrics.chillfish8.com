<script lang="ts">
  import { Check, Copy, Download, FileJson, Link2, Share2, TriangleAlert, X } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';
  import {
    DEFAULT_SHARE_BUNDLE_FILENAME,
    downloadShareBundle,
    formatBundleBytes,
    type BuildShareBundleOptions,
    type ShareBundleBuildResult,
  } from '../shareBundle';
  import type { BuildShareOptions, WorkspaceDataset } from '../store/workspace.svelte';
  import { toast } from '../toast.svelte';
  import type { ShareBundleQuality, ShareEncodeResult, SharePrecision } from '../types';
  import { buildShareUrl, MAX_SHARE_FRAGMENT_BYTES, writeShareHashToHistory } from '../urlShare';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';

  type ShareMode = 'link' | 'file';
  type PrecisionChoice = 'auto' | SharePrecision;

  const PRECISION_OPTIONS: readonly { value: PrecisionChoice; label: string }[] = [
    { value: 'auto', label: 'Auto' },
    { value: 'high', label: 'High' },
    { value: 'balanced', label: 'Balanced' },
    { value: 'compact', label: 'Compact' },
  ];

  const BUNDLE_QUALITY_OPTIONS: readonly { value: ShareBundleQuality; label: string }[] = [
    { value: 'lossless', label: 'Lossless' },
    { value: 'high', label: 'High' },
    { value: 'balanced', label: 'Balanced' },
    { value: 'compact', label: 'Compact' },
  ];

  let {
    datasets,
    frameCount,
    frameOffset = 0,
    windowStart = 0,
    windowEnd,
    isWindowZoomed = false,
    buildShare,
    buildBundle,
  }: {
    datasets: WorkspaceDataset[];
    frameCount: number;
    frameOffset?: number;
    windowStart?: number;
    windowEnd?: number;
    isWindowZoomed?: boolean;
    buildShare: (options: BuildShareOptions) => ShareEncodeResult;
    buildBundle?: (options: BuildShareBundleOptions) => ShareBundleBuildResult;
  } = $props();

  let open = $state(false);
  let mode = $state<ShareMode>('link');
  let precisionChoice = $state<PrecisionChoice>('auto');
  let bundleQuality = $state<ShareBundleQuality>('lossless');
  let includeLayout = $state(true);
  let windowOnly = $state(false);
  let excludedIds = $state<string[]>([]);
  let copied = $state(false);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  const resolvedWindowEnd = $derived(windowEnd ?? Math.max(frameCount - 1, 0));
  const selectedWindowFrames = $derived(Math.max(resolvedWindowEnd - windowStart + 1, 0));
  const displayWindowStart = $derived(frameOffset + windowStart);
  const displayWindowEnd = $derived(frameOffset + resolvedWindowEnd);
  const selectedDatasetIds = $derived(datasets.map((dataset) => dataset.id).filter((id) => !excludedIds.includes(id)));

  const encodePreview = $derived.by((): { result: ShareEncodeResult | null; error: string | null } => {
    if (!open || mode !== 'link' || selectedDatasetIds.length === 0) {
      return { result: null, error: null };
    }

    try {
      const result = buildShare({
        precision: precisionChoice === 'auto' ? undefined : precisionChoice,
        datasetIds: selectedDatasetIds,
        includeLayout,
        windowOnly,
      });
      return { result, error: null };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return { result: null, error: message };
    }
  });

  const bundlePreview = $derived.by((): { result: ShareBundleBuildResult | null; error: string | null } => {
    if (!open || mode !== 'file' || !buildBundle || selectedDatasetIds.length === 0) {
      return { result: null, error: null };
    }

    try {
      const result = buildBundle({
        quality: bundleQuality,
        datasetIds: selectedDatasetIds,
        includeLayout,
        windowOnly,
      });
      return { result, error: null };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return { result: null, error: message };
    }
  });

  const shareResult = $derived(encodePreview.result);
  const bundleResult = $derived(bundlePreview.result);

  const canCopy = $derived(
    shareResult !== null &&
      shareResult.allowed &&
      shareResult.encoded !== null &&
      shareResult.fragmentBytes < MAX_SHARE_FRAGMENT_BYTES,
  );

  const canSaveFile = $derived(bundleResult !== null && bundlePreview.error === null);

  const utilizationPct = $derived.by((): number => {
    if (!shareResult || shareResult.limitBytes <= 0) return 0;
    return Math.min(100, Math.round((shareResult.fragmentBytes / shareResult.limitBytes) * 100));
  });

  const isOverLimit = $derived(
    shareResult !== null && (!shareResult.allowed || shareResult.fragmentBytes >= MAX_SHARE_FRAGMENT_BYTES),
  );

  function toggleDataset(datasetId: string): void {
    if (excludedIds.includes(datasetId)) {
      excludedIds = excludedIds.filter((id) => id !== datasetId);
    } else {
      excludedIds = [...excludedIds, datasetId];
    }
  }

  async function handleCopyLink(): Promise<void> {
    if (!canCopy || !shareResult?.encoded) return;

    const url = buildShareUrl(shareResult.encoded);
    writeShareHashToHistory(shareResult.encoded);

    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        copied = true;
        if (copyTimer !== null) clearTimeout(copyTimer);
        copyTimer = setTimeout(() => {
          copied = false;
        }, 2000);
        toast.ok(`Share link copied (${shareResult.fragmentBytes} B fragment).`);
      } else {
        toast.info('Share link written to browser address bar.');
      }
    } catch {
      toast.info('Share link written to browser address bar (clipboard blocked).');
    }
  }

  async function handleSaveFile(): Promise<void> {
    if (!canSaveFile || !bundleResult) return;

    try {
      const outcome = await downloadShareBundle(bundleResult.json, DEFAULT_SHARE_BUNDLE_FILENAME);
      if (outcome === 'cancelled') {
        return;
      }
      toast.ok(`Saved workspace bundle (${formatBundleBytes(bundleResult.byteLength)}).`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(`Failed to save workspace bundle: ${message}`);
    }
  }

  $effect(() => {
    return () => {
      if (copyTimer !== null) {
        clearTimeout(copyTimer);
      }
    };
  });
</script>

<div class="relative" use:clickOutside={{ enabled: open, onClose: () => (open = false) }}>
  <Button
    variant="primary"
    size="sm"
    icon={Share2}
    data-share-trigger
    aria-expanded={open}
    onclick={() => (open = !open)}
  >
    Share
  </Button>

  {#if open}
    <div
      data-share-popover
      role="dialog"
      aria-label="Share workspace"
      class="absolute top-full right-0 z-40 mt-2 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-3.5 rounded-lg border border-rule-strong bg-raised p-4 text-xs shadow-2xl"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <h3 class="m-0 text-sm font-semibold text-fg">
            {mode === 'link' ? 'Shareable URL' : 'Workspace Bundle'}
          </h3>
          {#if mode === 'link'}
            <Badge tone="neutral" mono>&lt; 4 KB</Badge>
          {:else}
            <Badge tone="neutral" mono>JSON</Badge>
          {/if}
        </div>
        <IconButton label="Close share popover" icon={X} size="sm" onclick={() => (open = false)} />
      </div>

      <div
        role="tablist"
        aria-label="Share format"
        class="grid grid-cols-2 gap-1 rounded-md border border-rule bg-panel p-1"
      >
        <button
          type="button"
          role="tab"
          data-share-mode="link"
          aria-selected={mode === 'link'}
          onclick={() => (mode = 'link')}
          class="inline-flex h-7 items-center justify-center gap-1.5 rounded px-2.5 font-medium transition-colors {mode ===
          'link'
            ? 'bg-accent-soft text-accent'
            : 'text-muted hover:text-fg'}"
        >
          <Link2 size={13} aria-hidden="true" />
          <span>Link</span>
        </button>
        <button
          type="button"
          role="tab"
          data-share-mode="file"
          aria-selected={mode === 'file'}
          onclick={() => (mode = 'file')}
          class="inline-flex h-7 items-center justify-center gap-1.5 rounded px-2.5 font-medium transition-colors {mode ===
          'file'
            ? 'bg-accent-soft text-accent'
            : 'text-muted hover:text-fg'}"
        >
          <FileJson size={13} aria-hidden="true" />
          <span>File</span>
        </button>
      </div>

      {#if mode === 'link'}
        <div class="flex flex-col gap-1.5">
          <span class="text-[11px] font-medium text-muted">Quantization precision</span>
          <div role="group" aria-label="Share precision" class="grid grid-cols-4 gap-1">
            {#each PRECISION_OPTIONS as option (option.value)}
              {@const active = precisionChoice === option.value}
              <button
                type="button"
                data-share-precision={option.value}
                aria-pressed={active}
                onclick={() => (precisionChoice = option.value)}
                class="inline-flex h-7 items-center justify-center rounded border px-2.5 text-center font-medium whitespace-nowrap transition-colors {active
                  ? 'border-accent/60 bg-accent-soft text-accent'
                  : 'border-rule bg-panel text-muted hover:text-fg'}"
              >
                {option.label}
              </button>
            {/each}
          </div>
        </div>
      {:else}
        <div class="flex flex-col gap-1.5">
          <span class="text-[11px] font-medium text-muted">Data compression</span>
          <div role="group" aria-label="Bundle quality" class="grid grid-cols-4 gap-1">
            {#each BUNDLE_QUALITY_OPTIONS as option (option.value)}
              {@const active = bundleQuality === option.value}
              <button
                type="button"
                data-bundle-quality={option.value}
                aria-pressed={active}
                onclick={() => (bundleQuality = option.value)}
                class="inline-flex h-7 items-center justify-center rounded border px-2.5 text-center font-medium whitespace-nowrap transition-colors {active
                  ? 'border-accent/60 bg-accent-soft text-accent'
                  : 'border-rule bg-panel text-muted hover:text-fg'}"
              >
                {option.label}
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <div class="flex flex-col gap-1.5">
        <div class="flex items-center justify-between">
          <span class="text-[11px] font-medium text-muted">Included datasets</span>
          <span class="font-data text-[11px] text-hint">{selectedDatasetIds.length}/{datasets.length}</span>
        </div>

        <div class="flex max-h-32 flex-col gap-1 overflow-y-auto rounded-md border border-rule bg-panel p-2">
          {#each datasets as dataset (dataset.id)}
            {@const checked = !excludedIds.includes(dataset.id)}
            {@const encodedFrames = windowOnly ? selectedWindowFrames : dataset.frameCount}
            <label class="flex cursor-pointer items-center justify-between gap-2 py-0.5 text-fg">
              <span class="flex min-w-0 items-center gap-2">
                <input type="checkbox" {checked} onchange={() => toggleDataset(dataset.id)} class="accent-accent" />
                <span class="size-2 shrink-0 rounded-full" style:background-color={dataset.color}></span>
                <span class="truncate font-mono text-[11px]">{dataset.name}</span>
              </span>
              <span class="shrink-0 font-data text-[11px] text-hint">{encodedFrames}f</span>
            </label>
          {/each}
        </div>
      </div>

      <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
        <span class="flex min-w-0 flex-col gap-0.5">
          <span class="text-muted">Only selected window</span>
          <span class="font-data text-[10px] text-hint">
            frames {displayWindowStart}..{displayWindowEnd} ({selectedWindowFrames}f){isWindowZoomed ? '' : ' · full'}
          </span>
        </span>
        <input type="checkbox" data-share-window-only bind:checked={windowOnly} class="accent-accent" />
      </label>

      <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
        <span class="text-muted">Include pane &amp; tab layout</span>
        <input type="checkbox" bind:checked={includeLayout} class="accent-accent" />
      </label>

      {#if selectedDatasetIds.length === 0}
        <p class="m-0 rounded-md border border-rule bg-panel px-3 py-2.5 text-muted">
          Select at least one dataset to {mode === 'link' ? 'encode a shareable link' : 'export a workspace bundle'}.
        </p>
      {:else if mode === 'link'}
        {#if encodePreview.error}
          <div
            data-share-blocked-reason
            role="alert"
            class="flex items-start gap-2 rounded-md border border-danger/40 bg-danger/10 p-2.5 text-danger"
          >
            <TriangleAlert size={14} class="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{encodePreview.error}</span>
          </div>
        {:else if shareResult}
          <div data-share-size-gauge class="flex flex-col gap-1.5 rounded-md border border-rule bg-panel p-3">
            <div class="flex items-center justify-between font-data">
              <span class={isOverLimit ? 'font-medium text-danger' : 'text-fg'}>
                {shareResult.fragmentBytes} / {shareResult.limitBytes} B
              </span>
              <span class="text-[11px] text-hint">
                {shareResult.precision} · {shareResult.compressedBytes} B raw
              </span>
            </div>

            <div class="h-1.5 w-full overflow-hidden rounded-full bg-well">
              <div
                class="h-full transition-all {isOverLimit
                  ? 'bg-danger'
                  : utilizationPct > 85
                    ? 'bg-warn'
                    : 'bg-accent'}"
                style:width="{utilizationPct}%"
              ></div>
            </div>

            <div class="flex flex-wrap gap-x-3 gap-y-0.5 font-data text-[10px] text-hint">
              <span>SSIMU2 ±{shareResult.maxErrorByMetric.ssimu2}</span>
              <span>CVVDP ±{shareResult.maxErrorByMetric.cvvdp}</span>
              <span>Butter ±{shareResult.maxErrorByMetric.butteraugli}</span>
            </div>
          </div>

          {#if isOverLimit}
            <div
              data-share-blocked-reason
              role="alert"
              class="flex items-start gap-2 rounded-md border border-danger/40 bg-danger/10 p-2.5 text-danger"
            >
              <TriangleAlert size={14} class="mt-0.5 shrink-0" aria-hidden="true" />
              <div class="flex flex-col gap-1">
                <span>{shareResult.reason ?? 'Payload exceeds the 4,096-byte URL fragment limit.'}</span>
                <span class="text-[11px] text-muted">
                  Switch to File mode for uncapped JSON export, enable 'Only selected window', or switch to Compact
                  precision.
                </span>
              </div>
            </div>
          {/if}
        {/if}
      {:else if bundlePreview.error}
        <div
          data-share-blocked-reason
          role="alert"
          class="flex items-start gap-2 rounded-md border border-danger/40 bg-danger/10 p-2.5 text-danger"
        >
          <TriangleAlert size={14} class="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{bundlePreview.error}</span>
        </div>
      {:else if bundleResult}
        <div data-bundle-size-readout class="flex flex-col gap-1.5 rounded-md border border-rule bg-panel p-3">
          <div class="flex items-center justify-between font-data">
            <span class="font-medium text-fg">{formatBundleBytes(bundleResult.byteLength)}</span>
            <span class="text-[11px] text-hint">
              {bundleResult.quality} · {bundleResult.frameCount}f
            </span>
          </div>

          {#if bundleResult.quality === 'lossless'}
            <span class="font-data text-[10px] text-hint">Bit-exact IEEE-754 f64 (DEFLATE) · no 4 KB cap</span>
          {:else if bundleResult.maxErrorByMetric}
            <div class="flex flex-wrap gap-x-3 gap-y-0.5 font-data text-[10px] text-hint">
              <span>SSIMU2 ±{bundleResult.maxErrorByMetric.ssimu2}</span>
              <span>CVVDP ±{bundleResult.maxErrorByMetric.cvvdp}</span>
              <span>Butter ±{bundleResult.maxErrorByMetric.butteraugli}</span>
            </div>
          {/if}

          <span class="text-[11px] text-muted">
            Drop the saved .json file back onto the page to restore everything.
          </span>
        </div>
      {/if}

      <div class="flex items-center justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" onclick={() => (open = false)}>Close</Button>
        {#if mode === 'link'}
          <Button
            variant="primary"
            size="sm"
            icon={copied ? Check : Copy}
            data-share-copy-button
            disabled={!canCopy}
            onclick={handleCopyLink}
          >
            {copied ? 'Copied Link' : 'Copy Link'}
          </Button>
        {:else}
          <Button
            variant="primary"
            size="sm"
            icon={Download}
            data-share-save-file-button
            disabled={!canSaveFile}
            onclick={handleSaveFile}
          >
            Save JSON file
          </Button>
        {/if}
      </div>
    </div>
  {/if}
</div>
