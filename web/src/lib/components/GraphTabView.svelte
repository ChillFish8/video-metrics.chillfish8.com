<script lang="ts">
  import { Info, SlidersHorizontal, X } from '@lucide/svelte';

  import { buildDatasetChartSeries } from '../chartOption';
  import { clickOutside } from '../clickOutside';
  import { getDatasetColorFamily, readChartTokens } from '../echarts';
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
  import Tooltip from '../ui/Tooltip.svelte';
  import { decimateViewport, decimateViewportPruned, isWasmReady } from '../wasm/client';
  import MetricChart from './MetricChart.svelte';

  const METRIC_OPTIONS: readonly { kind: MetricKind; label: string }[] = [
    { kind: 'ssimu2', label: 'SSIMU2' },
    { kind: 'cvvdp', label: 'CVVDP' },
    { kind: 'butteraugli', label: 'Butteraugli' },
  ];

  const QNORM_EXPONENTS: readonly number[] = [2, 3, 4, 5, 6, 8];

  const OUTLIER_SENSITIVITY_LEVELS: readonly { label: string; sigma: number }[] = [
    { label: 'Low', sigma: 5.0 },
    { label: 'Medium', sigma: 3.5 },
    { label: 'High', sigma: 2.5 },
    { label: 'Extreme', sigma: 2.0 },
  ];

  const OUTLIER_SENSITIVITY_TOOLTIP =
    "Controls how aggressively dips and spikes are flagged relative to nearby frames' local median (MAD). Low flags only severe spikes; Extreme catches subtle anomalies.";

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
    hideInlineActions?: boolean;
    wheelZoomEnabled?: boolean;
    onUpdateTab?: (patch: Partial<Omit<GraphTab, 'id' | 'kind'>>) => void;
    onSetMetric: (datasetId: string, metric: MetricKind) => void;
    onSetQnormExp: (datasetId: string, qnormExp: number) => void;
    onSetOutlierSigma?: (sigma: number) => void;
    onToggleOverlay: (datasetId: string) => void;
    onWindowChange: (startLocal: number, endLocal: number) => void;
    onZoomToFrame: (displayFrame: number, radius?: number) => void;
    onOpenAnalytics?: (datasetId: string, split?: boolean) => void;
  }

  let {
    tab,
    datasets,
    frameCount,
    frameOffset,
    windowStart,
    windowEnd,
    fps,
    hideInlineActions = false,
    wheelZoomEnabled = true,
    onUpdateTab,
    onSetMetric,
    onSetQnormExp,
    onSetOutlierSigma,
    onToggleOverlay,
    onWindowChange,
    onZoomToFrame,
  }: Props = $props();

  let chartRef: MetricChart | undefined = $state();
  let settingsOpen = $state(false);

  const tabDatasets = $derived(
    tab.datasetIds
      .map((datasetId) => datasets.find((dataset) => dataset.id === datasetId))
      .filter((dataset): dataset is WorkspaceDataset => dataset !== undefined),
  );

  const primaryDataset = $derived(tabDatasets[0]);
  const overlayDatasets = $derived(tabDatasets.slice(1));
  const meta = $derived(primaryDataset ? metricMeta(primaryDataset.metric) : metricMeta('ssimu2'));
  const sensitivityIndex = $derived(sigmaToSensitivityIndex(tab.outlierSigma));
  const sensitivityLevel = $derived(OUTLIER_SENSITIVITY_LEVELS[sensitivityIndex] ?? OUTLIER_SENSITIVITY_LEVELS[1]);

  function sigmaToSensitivityIndex(sigma: number): number {
    if (sigma >= 4.25) return 0;
    if (sigma >= 3.0) return 1;
    if (sigma >= 2.25) return 2;
    return 3;
  }

  function handleSensitivityInput(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    const index = Math.max(0, Math.min(OUTLIER_SENSITIVITY_LEVELS.length - 1, Math.round(Number(input.value))));
    const level = OUTLIER_SENSITIVITY_LEVELS[index];
    if (level) {
      onSetOutlierSigma?.(level.sigma);
    }
  }

  const mutedColor = $derived.by(() => {
    const tokens = typeof document !== 'undefined' ? readChartTokens() : null;
    return tokens?.muted ?? '#a1a1aa';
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

    const seriesInputs = tabDatasets.map((dataset) => ({
      id: dataset.id,
      name: dataset.name,
      metric: dataset.metric,
      primary: dataset.primary,
      qnorm: dataset.qnorm,
      infNorm: dataset.infNorm,
      qnormExp: dataset.qnormExp,
      prunedLocalFrames: buildPrunedLocalFrames(dataset),
    }));

    const items = buildDatasetChartSeries(seriesInputs, {
      threeNorm: tab.showThreeNorm,
      qnorm: tab.showQnorm,
      infNorm: tab.showInfNorm,
    });

    if (tab.showRollingBaseline) {
      items.push({
        id: `${primaryDataset.id}-baseline`,
        label: 'Rolling median',
        color: mutedColor,
        values: primaryDataset.report.rollingBaseline,
        dashed: true,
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

  export async function copyPng(): Promise<void> {
    const options = buildExportOptions();
    if (!options) {
      toast.error('Chart is not ready to export yet.');
      return;
    }

    const result = await copyChartCardToClipboard(options);
    if (result.ok) {
      toast.ok('Chart PNG copied to clipboard.');
    } else {
      toast.error(result.reason);
    }
  }

  export async function savePng(): Promise<void> {
    const options = buildExportOptions();
    if (!options) {
      toast.error('Chart is not ready to export yet.');
      return;
    }

    try {
      const filename = await downloadChartCardPng(options);
      toast.ok(`Saved ${filename}`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to save PNG';
      toast.error(message);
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
    <div
      data-compact-stats
      class="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-1.5 border-b border-rule bg-page/50 px-3.5 py-1.5 text-xs"
    >
      <div class="flex shrink-0 items-center gap-2">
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

        {#if primaryDataset.metric === 'butteraugli' && onUpdateTab}
          {@const primaryColorFamily = getDatasetColorFamily(0)}
          <div
            role="group"
            aria-label="Butteraugli norms"
            class="inline-flex items-center gap-0.5 rounded-md border border-rule bg-page p-0.5"
          >
            <button
              type="button"
              data-norm-pill="three"
              aria-pressed={tab.showThreeNorm}
              onclick={() => onUpdateTab({ showThreeNorm: !tab.showThreeNorm })}
              class="inline-flex h-6 items-center gap-1 rounded border px-1.5 font-mono text-[11px] font-medium transition-colors {tab.showThreeNorm
                ? 'border-rule-strong bg-raised text-fg'
                : 'border-transparent text-muted opacity-65 hover:text-fg hover:opacity-100'}"
            >
              <span class="size-1.5 shrink-0 rounded-full" style:background-color={primaryColorFamily.primary}></span>
              <span>3-norm</span>
            </button>

            {#if primaryDataset.qnorm !== null}
              <button
                type="button"
                data-norm-pill="qnorm"
                aria-pressed={tab.showQnorm}
                onclick={() => onUpdateTab({ showQnorm: !tab.showQnorm })}
                class="inline-flex h-6 items-center gap-1 rounded border px-1.5 font-mono text-[11px] font-medium transition-colors {tab.showQnorm
                  ? 'border-rule-strong bg-raised text-fg'
                  : 'border-transparent text-muted opacity-65 hover:text-fg hover:opacity-100'}"
              >
                <span class="size-1.5 shrink-0 rounded-full" style:background-color={primaryColorFamily.secondary}
                ></span>
                <span>Q-norm</span>
              </button>
            {/if}

            {#if primaryDataset.infNorm !== null}
              <button
                type="button"
                data-norm-pill="inf"
                aria-pressed={tab.showInfNorm}
                onclick={() => onUpdateTab({ showInfNorm: !tab.showInfNorm })}
                class="inline-flex h-6 items-center gap-1 rounded border px-1.5 font-mono text-[11px] font-medium transition-colors {tab.showInfNorm
                  ? 'border-rule-strong bg-raised text-fg'
                  : 'border-transparent text-muted opacity-65 hover:text-fg hover:opacity-100'}"
              >
                <span class="size-1.5 shrink-0 rounded-full" style:background-color={primaryColorFamily.tertiary}
                ></span>
                <span>inf-norm</span>
              </button>
            {/if}
          </div>
        {/if}
      </div>

      <span aria-hidden="true" class="hidden h-3.5 w-px bg-rule sm:inline-block"></span>

      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 font-data text-[11px]">
        <span class="inline-flex items-baseline gap-1">
          <span class="text-hint">{meta.pooledLabel}</span>
          <span class="font-medium text-fg">
            {formatScore(summary.pooledScore, primaryDataset.metric)}{meta.unit ? ` ${meta.unit}` : ''}
          </span>
        </span>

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
            {formatScore(summary.min, primaryDataset.metric)}<span
              class="mx-1 font-sans text-[10px] font-medium tracking-wider text-hint uppercase"
            >
              to
            </span>{formatScore(summary.max, primaryDataset.metric)}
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
            {#each overlayDatasets as overlay, index (overlay.id)}
              <span
                data-overlay-chip={overlay.id}
                class="inline-flex items-center gap-1 rounded border border-rule bg-panel px-1.5 py-0.5 text-[11px] text-fg"
              >
                <span
                  class="size-1.5 shrink-0 rounded-full"
                  style:background-color={getDatasetColorFamily(index + 1).primary}
                ></span>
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
        {#if primaryDataset.metric === 'butteraugli' && primaryDataset.qnorm !== null}
          <div data-qnorm-pool-control class="ml-auto inline-flex items-center gap-1.5 border-l border-rule pl-3">
            <Tooltip text="Power-mean exponent used to pool the Q-norm summary score across frames" side="bottom">
              <label
                class="inline-flex h-6 items-center gap-1 rounded border border-rule-strong bg-page px-1.5 font-sans text-[11px] text-muted"
              >
                <span>Pool Q</span>
                <select
                  aria-label="Butteraugli Q-norm pooling exponent"
                  value={String(primaryDataset.qnormExp || 5)}
                  onchange={handleQnormChange}
                  class="bg-transparent font-mono text-[11px] text-fg focus-visible:outline-none"
                >
                  {#each QNORM_EXPONENTS as exp (exp)}
                    <option value={String(exp)} class="bg-panel text-fg">{exp}</option>
                  {/each}
                </select>
              </label>
            </Tooltip>
            {#if summary.qnormPooled !== null}
              <span class="font-medium text-fg">{formatScore(summary.qnormPooled, primaryDataset.metric)}</span>
            {/if}
          </div>
        {/if}
        {#if !hideInlineActions && onUpdateTab && onSetOutlierSigma}
          <div
            class="relative ml-auto"
            use:clickOutside={{ enabled: settingsOpen, onClose: () => (settingsOpen = false) }}
          >
            <Tooltip text="Chart settings" side="bottom">
              <button
                type="button"
                data-chart-settings-trigger
                aria-label="Chart settings"
                aria-expanded={settingsOpen}
                onclick={() => (settingsOpen = !settingsOpen)}
                class="inline-flex size-7 items-center justify-center rounded-md border transition-colors {settingsOpen
                  ? 'border-rule-strong bg-raised text-fg'
                  : 'border-rule bg-panel text-muted hover:border-rule-strong hover:text-fg'}"
              >
                <SlidersHorizontal size={13} aria-hidden="true" />
              </button>
            </Tooltip>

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
                  <div class="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-muted">
                    <span class="inline-flex items-center gap-1">
                      <span>Outlier sensitivity</span>
                      <Tooltip text={OUTLIER_SENSITIVITY_TOOLTIP} side="top">
                        <span
                          data-outlier-sensitivity-help
                          aria-label={OUTLIER_SENSITIVITY_TOOLTIP}
                          class="inline-flex cursor-help items-center text-hint transition-colors hover:text-fg"
                        >
                          <Info size={12} aria-hidden="true" />
                        </span>
                      </Tooltip>
                    </span>
                    <span data-outlier-sensitivity-label class="font-medium text-fg">{sensitivityLevel.label}</span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="3"
                    step="1"
                    value={sensitivityIndex}
                    data-outlier-sensitivity-slider
                    aria-label="Outlier sensitivity"
                    aria-valuetext={sensitivityLevel.label}
                    oninput={handleSensitivityInput}
                    class="h-1.5 w-full cursor-pointer accent-accent"
                  />
                  <div class="mt-1 flex items-center justify-between text-[10px] text-hint">
                    {#each OUTLIER_SENSITIVITY_LEVELS as level (level.label)}
                      <span>{level.label}</span>
                    {/each}
                  </div>
                </div>
              </div>
            {/if}
          </div>
        {/if}
      </div>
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
        {wheelZoomEnabled}
        decimate={isWasmReady() ? decimateViewport : undefined}
        decimatePruned={isWasmReady() ? decimateViewportPruned : undefined}
        {onWindowChange}
        onOutlierClick={(frame) => onZoomToFrame(frame, 32)}
      />
    </div>
  </div>
{/if}
