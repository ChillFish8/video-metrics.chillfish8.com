<script lang="ts">
  import { Check, Copy, Link2, TriangleAlert, X } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';
  import type { BuildShareOptions, WorkspaceDataset } from '../store/workspace.svelte';
  import { toast } from '../toast.svelte';
  import type { ShareEncodeResult, SharePrecision } from '../types';
  import { buildShareUrl, MAX_SHARE_FRAGMENT_BYTES, writeShareHashToHistory } from '../urlShare';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';

  type PrecisionChoice = 'auto' | SharePrecision;

  const PRECISION_OPTIONS: readonly { value: PrecisionChoice; label: string }[] = [
    { value: 'auto', label: 'Auto' },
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
  }: {
    datasets: WorkspaceDataset[];
    frameCount: number;
    frameOffset?: number;
    windowStart?: number;
    windowEnd?: number;
    isWindowZoomed?: boolean;
    buildShare: (options: BuildShareOptions) => ShareEncodeResult;
  } = $props();

  let open = $state(false);
  let precisionChoice = $state<PrecisionChoice>('auto');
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
    if (!open || selectedDatasetIds.length === 0) {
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

  const shareResult = $derived(encodePreview.result);
  const canCopy = $derived(
    shareResult !== null &&
      shareResult.allowed &&
      shareResult.encoded !== null &&
      shareResult.fragmentBytes < MAX_SHARE_FRAGMENT_BYTES,
  );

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
    icon={Link2}
    data-share-trigger
    aria-expanded={open}
    onclick={() => (open = !open)}
  >
    Share Link
  </Button>

  {#if open}
    <div
      data-share-popover
      role="dialog"
      aria-label="Share compact link"
      class="absolute top-full right-0 z-40 mt-2 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-3.5 rounded-lg border border-rule-strong bg-raised p-4 text-xs shadow-2xl"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <h3 class="m-0 text-sm font-semibold text-fg">Shareable URL</h3>
          <Badge tone="neutral" mono>&lt; 4 KB</Badge>
        </div>
        <IconButton label="Close share popover" icon={X} size="sm" onclick={() => (open = false)} />
      </div>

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
          Select at least one dataset to encode a shareable link.
        </p>
      {:else if encodePreview.error}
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
              class="h-full transition-all {isOverLimit ? 'bg-danger' : utilizationPct > 85 ? 'bg-warn' : 'bg-accent'}"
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
                Frames are never dropped. Enable 'Only selected window', switch to Compact precision, or deselect
                datasets to stay under 4 KB.
              </span>
            </div>
          </div>
        {/if}
      {/if}

      <div class="flex items-center justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" onclick={() => (open = false)}>Close</Button>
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
      </div>
    </div>
  {/if}
</div>
