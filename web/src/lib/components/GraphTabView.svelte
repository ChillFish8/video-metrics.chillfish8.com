<script lang="ts">
  import { BarChart3, Copy, Download, Info, Layers, SlidersHorizontal, X } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';
  import { readChartTokens } from '../echarts';
  import {
    copyChartCardToClipboard,
    downloadChartCardPng,
    type ExportChartCardOptions,
    type ExportLegendItem,
    type ExportStatItem,
  } from '../exportChart';
  import { formatScore, metricMeta } from '../metricScale';
  import { toast } from '../toast.svelte';
  import type { ChartSeriesInput, GraphTab, MetricKind, OutlierDisplayMode, WorkspaceDataset } from '../types';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import Tooltip from '../ui/Tooltip.svelte';
  import { decimateViewport, decimateViewportPruned, isWasmReady } from '../wasm/client';
  import MetricChart from './MetricChart.svelte';

  const METRIC_OPTIONS: readonly { kind: MetricKind; label: string }[] = [
    { kind: 'ssimu2', label: 'SSIMU2' },
    { kind: 'cvvdp', label: 'CVVDP' },
    { kind: 'butteraugli', label: 'Butteraugli' },
  ];

  const QNORM_EXPONENTS: readonly number[] = [2, 3, 4, 5, 6, 8];

  const OUTLIER_SENSITIVITY_OPTIONS: readonly { sigma: number; label: string; hint: string }[] = [
    { sigma: 2.5, label: 'Strict', hint: 'Flags subtle dips and spikes (2.5σ)' },
    { sigma: 3.5, label: 'Default', hint: 'Balanced outlier detection (3.5σ)' },
    { sigma: 5.0, label: 'Extreme', hint: 'Flags only severe outliers (5.0σ)' },
  ];

  const OUTLIER_SENSITIVITY_TOOLTIP =
    "How far a frame must deviate from nearby frames' median (in robust MAD / σ units) to be flagged as an outlier. Lower values flag more spikes; higher values flag only extreme outliers.";

  const OUTLIER_MODE_OPTIONS: readonly { mode: OutlierDisplayMode; label: string }[] = [
    { mode: 'markers', label: 'Markers' },
    { mode: 'raw', label: 'All Data' },
    { mode: 'prune', label: 'Prune' },
  ];

  interface Props {
    tab: GraphTab;
    datasets: WorkspaceDataset[];
    frameCount: number;
    frameOffset: number;
    windowStart: number;
    windowEnd: number;
    fps: number | null;
    onUpdateTab: (patch: Partial<Omit<GraphTab, 'id' | 'kind'>>) => void;
    onSetMetric: (datasetId: string, metric: MetricKind) => void;
    onSetQnormExp: (datasetId: string, qnormExp: number) => void;
    onSetOutlierSigma: (sigma: number) => void;
    onToggleOverlay: (datasetId: string) => void;
    onWindowChange: (startLocal: number, endLocal: number) => void;
    onZoomToFrame: (displayFrame: number, radius?: number) => void;
    onOpenAnalytics: (datasetId: string, split?: boolean) => void;
  }

  let {
    tab,
    datasets,
    frameCount,
    frameOffset,
    windowStart,
    windowEnd,
    fps,
    onUpdateTab,
    onSetMetric,
    onSetQnormExp,
    onSetOutlierSigma,
    onToggleOverlay,
    onWindowChange,
    onZoomToFrame,
    onOpenAnalytics,
  }: Props = $props();

  let chartRef: MetricChart | undefined = $state();
  let overlaysOpen = $state(false);
  let settingsOpen = $state(false);
  let copyingPng = $state(false);
  let savingPng = $state(false);

  const tabDatasets = $derived(
    tab.datasetIds
      .map((datasetId) => datasets.find((dataset) => dataset.id === datasetId))
      .filter((dataset): dataset is WorkspaceDataset => dataset !== undefined),
  );

  const primaryDataset = $derived(tabDatasets[0]);
  const overlayDatasets = $derived(tabDatasets.slice(1));
  const meta = $derived(primaryDataset ? metricMeta(primaryDataset.metric) : metricMeta('ssimu2'));

  const chartColors = $derived.by(() => {
    const tokens = typeof document !== 'undefined' ? readChartTokens() : null;
    return {
      threeNorm: tokens?.accent ?? '#a78bfa',
      qnorm: tokens?.info ?? '#60a5fa',
      infNorm: tokens?.warn ?? '#fbbf24',
      muted: tokens?.muted ?? '#a1a1aa',
    };
  });

  function buildPrunedLocalFrames(dataset: WorkspaceDataset): ReadonlySet<number> | undefined {
    if (tab.outlierMode !== 'prune') {
      return undefined;
    }

    const pruned = new Set<number>();
    for (const point of dataset.report.outliers) {
      const localFrame = point.frame - frameOffset;
      if (localFrame >= 0) {
        pruned.add(localFrame);
      }
    }

    return pruned.size > 0 ? pruned : undefined;
  }

  const chartSeries = $derived.by((): ChartSeriesInput[] => {
    if (!primaryDataset) {
      return [];
    }

    const primaryPruned = buildPrunedLocalFrames(primaryDataset);
    const items: ChartSeriesInput[] = [];

    if (primaryDataset.metric === 'butteraugli') {
      if (tab.showThreeNorm) {
        items.push({
          id: `${primaryDataset.id}-3norm`,
          label: `${primaryDataset.name} (3-norm)`,
          color: chartColors.threeNorm,
          values: primaryDataset.primary,
          prunedLocalFrames: primaryPruned,
        });
      }

      if (tab.showQnorm && primaryDataset.qnorm !== null) {
        const qLabel = primaryDataset.qnormExp > 0 ? `Q${primaryDataset.qnormExp}-norm` : 'Q-norm';
        items.push({
          id: `${primaryDataset.id}-qnorm`,
          label: `${primaryDataset.name} (${qLabel})`,
          color: chartColors.qnorm,
          values: primaryDataset.qnorm,
          prunedLocalFrames: primaryPruned,
        });
      }

      if (tab.showInfNorm && primaryDataset.infNorm !== null) {
        items.push({
          id: `${primaryDataset.id}-inf`,
          label: `${primaryDataset.name} (inf)`,
          color: chartColors.infNorm,
          values: primaryDataset.infNorm,
          prunedLocalFrames: primaryPruned,
        });
      }
    } else {
      items.push({
        id: primaryDataset.id,
        label: primaryDataset.name,
        color: primaryDataset.color,
        values: primaryDataset.primary,
        prunedLocalFrames: primaryPruned,
      });
    }

    if (tab.showRollingBaseline) {
      items.push({
        id: `${primaryDataset.id}-baseline`,
        label: 'Rolling median',
        color: chartColors.muted,
        values: primaryDataset.report.rollingBaseline,
        dashed: true,
      });
    }

    for (const overlay of overlayDatasets) {
      const overlayPruned = buildPrunedLocalFrames(overlay);
      items.push({
        id: overlay.id,
        label: overlay.name,
        color: overlay.color,
        values: overlay.primary,
        prunedLocalFrames: overlayPruned,
      });
    }

    return items;
  });

  const exportStats = $derived.by((): ExportStatItem[] => {
    if (!primaryDataset) {
      return [];
    }

    const summary = primaryDataset.report.summary;
    const items: ExportStatItem[] = [
      { label: meta.pooledLabel, value: formatScore(summary.pooledScore, primaryDataset.metric) },
      { label: 'median', value: formatScore(summary.median, primaryDataset.metric) },
    ];

    if (primaryDataset.metric === 'butteraugli') {
      items.push({ label: 'p95', value: formatScore(summary.p95, primaryDataset.metric) });
      if (summary.infMax !== null) {
        items.push({ label: 'inf max', value: formatScore(summary.infMax, primaryDataset.metric) });
      }
    } else {
      items.push({ label: 'p1', value: formatScore(summary.p1, primaryDataset.metric) });
    }

    items.push({ label: 'frames', value: String(summary.frameCount) });
    return items;
  });

  const exportLegend = $derived.by((): ExportLegendItem[] =>
    chartSeries.map((entry) => ({ label: entry.label, color: entry.color })),
  );

  function buildExportOptions(): ExportChartCardOptions | null {
    const instance = chartRef?.getChartInstance();
    if (!instance || !primaryDataset) {
      return null;
    }

    return {
      chart: instance,
      title: tab.title,
      metric: primaryDataset.metric,
      subtitle: meta.subtitle,
      stats: exportStats,
      legend: exportLegend,
    };
  }

  function handleCopyPng(): void {
    const options = buildExportOptions();
    if (!options) {
      toast.error('Chart is not ready to export yet.');
      return;
    }

    copyingPng = true;
    const copyPromise = copyChartCardToClipboard(options);
    void copyPromise
      .then((result) => {
        if (result.ok) {
          toast.ok('Chart PNG copied to clipboard.');
        } else {
          toast.error(result.reason);
        }
      })
      .finally(() => {
        copyingPng = false;
      });
  }

  async function handleSavePng(): Promise<void> {
    const options = buildExportOptions();
    if (!options) {
      toast.error('Chart is not ready to export yet.');
      return;
    }

    savingPng = true;
    try {
      const filename = await downloadChartCardPng(options);
      toast.ok(`Saved ${filename}`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to save PNG';
      toast.error(message);
    } finally {
      savingPng = false;
    }
  }

  function handleQnormChange(event: Event): void {
    if (!primaryDataset) {
      return;
    }

    const select = event.currentTarget as HTMLSelectElement;
    const parsed = Number(select.value);
    if (Number.isFinite(parsed) && parsed > 0) {
      onSetQnormExp(primaryDataset.id, parsed);
    }
  }
</script>

{#if primaryDataset}
  {@const summary = primaryDataset.report.summary}

  <div data-graph-tab-view={tab.id} class="flex min-h-0 min-w-0 flex-1 flex-col">
    <div class="flex shrink-0 flex-wrap items-center gap-2 border-b border-rule px-3.5 py-2 text-xs">
      <div
        role="group"
        aria-label="Metric type"
        class="inline-flex items-center rounded-md border border-rule bg-page p-0.5"
      >
        {#each METRIC_OPTIONS as option (option.kind)}
          {@const active = primaryDataset.metric === option.kind}
          <button
            type="button"
            data-metric-switch={option.kind}
            aria-pressed={active}
            onclick={() => onSetMetric(primaryDataset.id, option.kind)}
            class="h-6 rounded border px-2 font-mono text-[11px] font-medium transition-colors {active
              ? 'border-rule-strong bg-raised text-fg'
              : 'border-transparent text-muted hover:text-fg'}"
          >
            {option.label}
          </button>
        {/each}
      </div>

      {#if primaryDataset.metricInferred}
        <Badge tone="neutral" title="Metric was inferred from value distribution">auto</Badge>
      {/if}

      {#if primaryDataset.metric === 'butteraugli' && primaryDataset.qnorm !== null}
        <select
          aria-label="Butteraugli Q-norm exponent"
          value={String(primaryDataset.qnormExp || 5)}
          onchange={handleQnormChange}
          class="h-7 rounded-md border border-rule-strong bg-page px-1.5 font-mono text-xs text-fg focus-visible:outline-2 focus-visible:outline-accent"
        >
          {#each QNORM_EXPONENTS as exp (exp)}
            <option value={String(exp)} class="bg-panel text-fg">Q{exp}</option>
          {/each}
        </select>
      {/if}

      {#if primaryDataset.metric === 'butteraugli'}
        <div class="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-norm-toggle="three"
            aria-pressed={tab.showThreeNorm}
            onclick={() => onUpdateTab({ showThreeNorm: !tab.showThreeNorm })}
            class="inline-flex h-6 items-center gap-1.5 rounded border px-2 font-mono text-[11px] transition-colors {tab.showThreeNorm
              ? 'border-rule-strong bg-raised text-fg'
              : 'border-rule bg-page text-muted hover:text-fg'}"
          >
            <span class="size-1.5 shrink-0 rounded-full" style:background-color={chartColors.threeNorm}></span>
            3-norm
          </button>

          {#if primaryDataset.qnorm !== null}
            <button
              type="button"
              data-norm-toggle="qnorm"
              aria-pressed={tab.showQnorm}
              onclick={() => onUpdateTab({ showQnorm: !tab.showQnorm })}
              class="inline-flex h-6 items-center gap-1.5 rounded border px-2 font-mono text-[11px] transition-colors {tab.showQnorm
                ? 'border-rule-strong bg-raised text-fg'
                : 'border-rule bg-page text-muted hover:text-fg'}"
            >
              <span class="size-1.5 shrink-0 rounded-full" style:background-color={chartColors.qnorm}></span>
              Q-norm
            </button>
          {/if}

          {#if primaryDataset.infNorm !== null}
            <button
              type="button"
              data-norm-toggle="inf"
              aria-pressed={tab.showInfNorm}
              onclick={() => onUpdateTab({ showInfNorm: !tab.showInfNorm })}
              class="inline-flex h-6 items-center gap-1.5 rounded border px-2 font-mono text-[11px] transition-colors {tab.showInfNorm
                ? 'border-rule-strong bg-raised text-fg'
                : 'border-rule bg-page text-muted hover:text-fg'}"
            >
              <span class="size-1.5 shrink-0 rounded-full" style:background-color={chartColors.infNorm}></span>
              inf
            </button>
          {/if}
        </div>
      {/if}

      <div class="ml-auto flex flex-wrap items-center gap-1.5">
        <div class="relative" use:clickOutside={{ enabled: overlaysOpen, onClose: () => (overlaysOpen = false) }}>
          <button
            type="button"
            data-dataset-overlays-trigger
            aria-expanded={overlaysOpen}
            onclick={() => (overlaysOpen = !overlaysOpen)}
            class="inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors {overlaysOpen
              ? 'border-rule-strong bg-raised text-fg'
              : 'border-rule bg-page text-muted hover:border-rule-strong hover:text-fg'}"
          >
            <Layers size={12} aria-hidden="true" />
            <span>Overlays</span>
            {#if overlayDatasets.length > 0}
              <Badge tone="neutral" mono>+{overlayDatasets.length}</Badge>
            {/if}
          </button>

          {#if overlaysOpen}
            <div
              data-dataset-overlays-popover
              class="absolute top-full right-0 z-30 mt-1.5 w-64 rounded-lg border border-rule-strong bg-raised p-3 text-xs shadow-xl"
            >
              <div class="mb-2 flex items-center justify-between text-[11px] font-medium text-muted">
                <span class="inline-flex items-center gap-1">
                  <Layers size={12} aria-hidden="true" />
                  Overlays
                </span>
                <button
                  type="button"
                  aria-label="Close overlays menu"
                  onclick={() => (overlaysOpen = false)}
                  class="text-hint hover:text-fg"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>

              <div class="flex max-h-56 flex-col gap-1.5 overflow-y-auto">
                {#each datasets as dataset (dataset.id)}
                  {@const isPrimary = dataset.id === primaryDataset.id}
                  {@const isChecked = tab.datasetIds.includes(dataset.id)}
                  <label
                    class="flex items-center justify-between gap-2 rounded px-1.5 py-1 text-fg {isPrimary
                      ? 'cursor-default opacity-80'
                      : 'cursor-pointer hover:bg-white/[0.05]'}"
                  >
                    <span class="flex min-w-0 items-center gap-1.5">
                      <span class="size-1.5 shrink-0 rounded-full" style:background-color={dataset.color}></span>
                      <span class="truncate font-mono text-[11px]">{dataset.name}</span>
                      {#if isPrimary}
                        <span class="shrink-0 text-[10px] text-hint">(primary)</span>
                      {/if}
                    </span>
                    <input
                      type="checkbox"
                      data-overlay-checkbox={dataset.id}
                      checked={isChecked}
                      disabled={isPrimary}
                      onchange={() => onToggleOverlay(dataset.id)}
                      class="accent-accent"
                    />
                  </label>
                {/each}
              </div>
            </div>
          {/if}
        </div>

        <div class="relative" use:clickOutside={{ enabled: settingsOpen, onClose: () => (settingsOpen = false) }}>
          <button
            type="button"
            data-chart-settings-trigger
            aria-expanded={settingsOpen}
            onclick={() => (settingsOpen = !settingsOpen)}
            class="inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors {settingsOpen
              ? 'border-rule-strong bg-raised text-fg'
              : 'border-rule bg-page text-muted hover:border-rule-strong hover:text-fg'}"
          >
            <SlidersHorizontal size={12} aria-hidden="true" />
            <span>Chart Settings</span>
          </button>

          {#if settingsOpen}
            <div
              data-chart-settings-popover
              class="absolute top-full right-0 z-30 mt-1.5 w-72 rounded-lg border border-rule-strong bg-raised p-3 text-xs shadow-xl"
            >
              <div class="mb-2.5 flex items-center justify-between text-[11px] font-medium text-muted">
                <span class="inline-flex items-center gap-1">
                  <SlidersHorizontal size={12} aria-hidden="true" />
                  Chart Settings
                </span>
                <button
                  type="button"
                  aria-label="Close chart settings menu"
                  onclick={() => (settingsOpen = false)}
                  class="text-hint hover:text-fg"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </div>

              <div class="mb-3">
                <span class="mb-1.5 block text-[11px] text-muted">Outliers</span>
                <div role="group" aria-label="Outlier display mode" class="grid grid-cols-3 gap-1">
                  {#each OUTLIER_MODE_OPTIONS as option (option.mode)}
                    {@const selected = tab.outlierMode === option.mode}
                    <button
                      type="button"
                      data-outlier-mode={option.mode}
                      aria-pressed={selected}
                      onclick={() => onUpdateTab({ outlierMode: option.mode })}
                      class="rounded border px-1.5 py-1 text-[11px] font-medium transition-colors {selected
                        ? 'border-rule-strong bg-panel text-fg'
                        : 'border-rule bg-page text-muted hover:text-fg'}"
                    >
                      {option.label}
                    </button>
                  {/each}
                </div>
              </div>

              <div class="mb-3 border-t border-rule pt-2.5">
                <div class="mb-1.5 flex items-center gap-1 text-[11px] text-muted">
                  <span>Outlier sensitivity</span>
                  <Tooltip text={OUTLIER_SENSITIVITY_TOOLTIP} side="top">
                    <span
                      data-outlier-sensitivity-help
                      title={OUTLIER_SENSITIVITY_TOOLTIP}
                      aria-label={OUTLIER_SENSITIVITY_TOOLTIP}
                      class="inline-flex cursor-help items-center text-hint transition-colors hover:text-fg"
                    >
                      <Info size={12} aria-hidden="true" />
                    </span>
                  </Tooltip>
                </div>
                <div role="group" aria-label="Outlier sensitivity" class="grid grid-cols-3 gap-1">
                  {#each OUTLIER_SENSITIVITY_OPTIONS as option (option.sigma)}
                    {@const selected = Math.abs(tab.outlierSigma - option.sigma) < 0.01}
                    <button
                      type="button"
                      data-outlier-sigma={option.sigma.toFixed(1)}
                      aria-pressed={selected}
                      title={option.hint}
                      onclick={() => onSetOutlierSigma(option.sigma)}
                      class="flex flex-col items-center rounded border px-1.5 py-1 text-[11px] leading-tight transition-colors {selected
                        ? 'border-rule-strong bg-panel text-fg'
                        : 'border-rule bg-page text-muted hover:text-fg'}"
                    >
                      <span class="font-medium">{option.label}</span>
                      <span class="font-mono text-[10px] opacity-80">{option.sigma.toFixed(1)}σ</span>
                    </button>
                  {/each}
                </div>
              </div>

              <div class="flex flex-col gap-1.5 border-t border-rule pt-2.5">
                <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
                  <span>Scene Shifts</span>
                  <input
                    type="checkbox"
                    data-setting-shifts
                    checked={tab.showShifts}
                    onchange={(event) => onUpdateTab({ showShifts: (event.currentTarget as HTMLInputElement).checked })}
                    class="accent-accent"
                  />
                </label>

                <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
                  <span>Rolling Median</span>
                  <input
                    type="checkbox"
                    data-setting-rolling
                    checked={tab.showRollingBaseline}
                    onchange={(event) =>
                      onUpdateTab({ showRollingBaseline: (event.currentTarget as HTMLInputElement).checked })}
                    class="accent-accent"
                  />
                </label>

                <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
                  <span>Reference Bands</span>
                  <input
                    type="checkbox"
                    data-setting-bands
                    checked={tab.showReferenceBands}
                    onchange={(event) =>
                      onUpdateTab({ showReferenceBands: (event.currentTarget as HTMLInputElement).checked })}
                    class="accent-accent"
                  />
                </label>

                <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
                  <span>Invert Y</span>
                  <input
                    type="checkbox"
                    data-setting-invert-y
                    checked={tab.invertY}
                    onchange={(event) => onUpdateTab({ invertY: (event.currentTarget as HTMLInputElement).checked })}
                    class="accent-accent"
                  />
                </label>
              </div>
            </div>
          {/if}
        </div>

        <Button
          variant="outline"
          size="sm"
          icon={BarChart3}
          data-open-analytics
          onclick={() => onOpenAnalytics(primaryDataset.id, false)}
        >
          Analytics
        </Button>

        <Button variant="outline" size="sm" icon={Copy} busy={copyingPng} aria-label="Copy PNG" onclick={handleCopyPng}>
          Copy PNG
        </Button>

        <Button
          variant="outline"
          size="sm"
          icon={Download}
          busy={savingPng}
          aria-label="Save PNG"
          onclick={handleSavePng}
        >
          Save PNG
        </Button>
      </div>
    </div>

    <div
      data-compact-stats
      class="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-rule bg-page/50 px-3.5 py-1.5 font-data text-[11px]"
    >
      <span class="inline-flex items-baseline gap-1">
        <span class="text-hint">{meta.pooledLabel}</span>
        <span class="font-medium text-fg">
          {formatScore(summary.pooledScore, primaryDataset.metric)}{meta.unit ? ` ${meta.unit}` : ''}
        </span>
      </span>

      {#if primaryDataset.metric === 'butteraugli' && summary.qnormPooled !== null}
        <span class="inline-flex items-baseline gap-1">
          <span class="text-hint">Q{primaryDataset.qnormExp || 5}-norm</span>
          <span class="text-fg">{formatScore(summary.qnormPooled, primaryDataset.metric)}</span>
        </span>
      {/if}

      {#if primaryDataset.metric === 'butteraugli' && summary.infMax !== null}
        <span class="inline-flex items-baseline gap-1">
          <span class="text-hint">inf max</span>
          <span class="text-fg">{formatScore(summary.infMax, primaryDataset.metric)}</span>
        </span>
      {/if}

      <span class="inline-flex items-baseline gap-1">
        <span class="text-hint">{primaryDataset.metric === 'butteraugli' ? 'p95' : 'p1'}</span>
        <span class="text-fg">
          {formatScore(primaryDataset.metric === 'butteraugli' ? summary.p95 : summary.p1, primaryDataset.metric)}
        </span>
      </span>

      <span class="inline-flex items-baseline gap-1">
        <span class="text-hint">median</span>
        <span class="text-fg">{formatScore(summary.median, primaryDataset.metric)}</span>
        <span class="text-hint">(σ {formatScore(summary.std, primaryDataset.metric)})</span>
      </span>

      <span class="inline-flex items-baseline gap-1">
        <span class="text-hint">range</span>
        <span class="text-fg">
          {formatScore(summary.min, primaryDataset.metric)}..{formatScore(summary.max, primaryDataset.metric)}
        </span>
      </span>

      <span class="inline-flex items-baseline gap-1">
        <span class="text-fg">{summary.frameCount}f</span>
        {#if summary.missingCount > 0}
          <span class="text-warn">{summary.missingCount} NaN</span>
        {/if}
      </span>

      {#if overlayDatasets.length > 0}
        <div class="ml-auto flex flex-wrap items-center gap-1">
          {#each overlayDatasets as overlay (overlay.id)}
            <span
              data-overlay-chip={overlay.id}
              class="inline-flex items-center gap-1 rounded border border-rule bg-panel px-1.5 py-0.5 text-[11px] text-fg"
            >
              <span class="size-1.5 shrink-0 rounded-full" style:background-color={overlay.color}></span>
              <span class="max-w-32 truncate font-mono">{overlay.name}</span>
              <button
                type="button"
                aria-label="Remove overlay {overlay.name}"
                onclick={() => onToggleOverlay(overlay.id)}
                class="text-hint hover:text-danger"
              >
                <X size={10} aria-hidden="true" />
              </button>
            </span>
          {/each}
        </div>
      {/if}
    </div>

    <div class="flex min-h-0 flex-1 flex-col p-3">
      <MetricChart
        bind:this={chartRef}
        metric={primaryDataset.metric}
        series={chartSeries}
        {frameCount}
        {frameOffset}
        {windowStart}
        {windowEnd}
        invertY={tab.invertY}
        {fps}
        outliers={primaryDataset.report.outliers}
        sceneShifts={primaryDataset.report.sceneShifts}
        outlierMode={tab.outlierMode}
        showShifts={tab.showShifts}
        showReferenceBands={tab.showReferenceBands}
        decimate={isWasmReady() ? decimateViewport : undefined}
        decimatePruned={isWasmReady() ? decimateViewportPruned : undefined}
        {onWindowChange}
        onOutlierClick={(frame) => onZoomToFrame(frame, 32)}
      />
    </div>
  </div>
{/if}
