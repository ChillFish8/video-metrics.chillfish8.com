<script lang="ts">
  import {
    ArrowUpDown,
    Check,
    Copy,
    Download,
    GripVertical,
    Layers,
    RotateCcw,
    SlidersHorizontal,
    X,
  } from '@lucide/svelte';

  import { readChartTokens } from '../echarts';
  import {
    copyChartCardToClipboard,
    downloadChartCardPng,
    type ExportChartCardOptions,
    type ExportLegendItem,
    type ExportStatItem,
  } from '../exportChart';
  import { formatScore, metricMeta } from '../metricScale';
  import type { MetricTileState, WorkspaceDataset, WorkspaceTab } from '../store/workspace.svelte';
  import { toast } from '../toast.svelte';
  import type { ChartSeriesInput, MetricKind } from '../types';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import Panel from '../ui/Panel.svelte';
  import StatStrip from '../ui/StatStrip.svelte';
  import StatTile from '../ui/StatTile.svelte';
  import { decimateViewport, isWasmReady } from '../wasm/client';
  import AnalyticsPanel from './AnalyticsPanel.svelte';
  import MetricChart from './MetricChart.svelte';

  const METRIC_OPTIONS: readonly { kind: MetricKind; label: string }[] = [
    { kind: 'ssimu2', label: 'SSIMU2' },
    { kind: 'cvvdp', label: 'CVVDP' },
    { kind: 'butteraugli', label: 'Butteraugli' },
  ];

  const QNORM_EXPONENTS: readonly number[] = [2, 3, 4, 5, 6, 8];
  const SIGMA_OPTIONS: readonly number[] = [3.0, 3.5, 4.5];

  let {
    tabId,
    tile,
    tileIndex,
    tileCount,
    datasets,
    tabs,
    fps = null,
    syncGroup = null,
    onUpdateTile,
    onSetMetric,
    onSetQnormExp,
    onSetOutlierSigma,
    onAddOverlay,
    onRemoveOverlay,
    onReorderTile,
    onMoveToTab,
    onCloseTile,
  }: {
    tabId: string;
    tile: MetricTileState;
    tileIndex: number;
    tileCount: number;
    datasets: WorkspaceDataset[];
    tabs: WorkspaceTab[];
    fps?: number | null;
    syncGroup?: string | null;
    onUpdateTile: (patch: Partial<Omit<MetricTileState, 'id'>>) => void;
    onSetMetric: (datasetId: string, metric: MetricKind) => void;
    onSetQnormExp: (datasetId: string, qnormExp: number) => void;
    onSetOutlierSigma: (sigma: number) => void;
    onAddOverlay: (datasetId: string) => void;
    onRemoveOverlay: (datasetId: string) => void;
    onReorderTile: (fromIndex: number, toIndex: number) => void;
    onMoveToTab: (toTabId: string) => void;
    onCloseTile: () => void;
  } = $props();

  let chartRef: MetricChart | undefined = $state();
  let editingTitle = $state(false);
  let draftTitle = $state('');
  let overlaysOpen = $state(false);
  let copyingPng = $state(false);
  let savingPng = $state(false);
  let isDropTarget = $state(false);

  const tileDatasets = $derived(
    tile.datasetIds
      .map((id) => datasets.find((dataset) => dataset.id === id))
      .filter((dataset): dataset is WorkspaceDataset => dataset !== undefined),
  );

  const primaryDataset = $derived(tileDatasets[0]);
  const overlayDatasets = $derived(tileDatasets.slice(1));
  const availableOverlays = $derived(datasets.filter((dataset) => !tile.datasetIds.includes(dataset.id)));
  const otherTabs = $derived(tabs.filter((tab) => tab.id !== tabId));

  const meta = $derived(primaryDataset ? metricMeta(primaryDataset.metric) : metricMeta('ssimu2'));
  const frameCount = $derived(tileDatasets.reduce((maxFrames, dataset) => Math.max(maxFrames, dataset.frameCount), 0));

  const chartSeries = $derived.by((): ChartSeriesInput[] => {
    if (!primaryDataset) return [];

    const tokens = typeof document !== 'undefined' ? readChartTokens() : null;
    const accentColor = tokens?.accent ?? '#a78bfa';
    const infoColor = tokens?.info ?? '#60a5fa';
    const warnColor = tokens?.warn ?? '#fbbf24';
    const mutedColor = tokens?.muted ?? '#a1a1aa';

    const items: ChartSeriesInput[] = [];

    if (primaryDataset.metric === 'butteraugli') {
      if (tile.showThreeNorm) {
        items.push({
          id: `${primaryDataset.id}-3norm`,
          label: `${primaryDataset.name} (3-norm)`,
          color: accentColor,
          values: primaryDataset.primary,
        });
      }

      if (tile.showQnorm && primaryDataset.qnorm !== null) {
        const qLabel = primaryDataset.qnormExp > 0 ? `Q${primaryDataset.qnormExp}-norm` : 'Q-norm';
        items.push({
          id: `${primaryDataset.id}-qnorm`,
          label: `${primaryDataset.name} (${qLabel})`,
          color: infoColor,
          values: primaryDataset.qnorm,
        });
      }

      if (tile.showInfNorm && primaryDataset.infNorm !== null) {
        items.push({
          id: `${primaryDataset.id}-inf`,
          label: `${primaryDataset.name} (inf)`,
          color: warnColor,
          values: primaryDataset.infNorm,
        });
      }
    } else {
      items.push({
        id: primaryDataset.id,
        label: primaryDataset.name,
        color: primaryDataset.color,
        values: primaryDataset.primary,
      });
    }

    if (tile.showRollingBaseline) {
      items.push({
        id: `${primaryDataset.id}-baseline`,
        label: 'Rolling median',
        color: mutedColor,
        values: primaryDataset.report.rollingBaseline,
        dashed: true,
      });
    }

    for (const overlay of overlayDatasets) {
      items.push({
        id: overlay.id,
        label: overlay.name,
        color: overlay.color,
        values: overlay.primary,
      });
    }

    return items;
  });

  const exportStats = $derived.by((): ExportStatItem[] => {
    if (!primaryDataset) return [];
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
    chartSeries.map((item) => ({ label: item.label, color: item.color })),
  );

  function buildExportOptions(): ExportChartCardOptions | null {
    const instance = chartRef?.getChartInstance();
    if (!instance || !primaryDataset) {
      return null;
    }

    return {
      chart: instance,
      title: tile.title,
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

  function zoomToFrame(frame: number, radius = 32): void {
    const maxFrame = Math.max(frameCount - 1, 1);
    const start = Math.max(0, frame - radius);
    const end = Math.min(maxFrame, frame + radius);
    chartRef?.zoomToRange(start, end);
  }

  function startTitleEdit(): void {
    editingTitle = true;
    draftTitle = tile.title;
  }

  function commitTitleEdit(): void {
    const trimmed = draftTitle.trim();
    if (trimmed.length > 0 && trimmed !== tile.title) {
      onUpdateTile({ title: trimmed });
    }
    editingTitle = false;
  }

  function handleTitleKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitTitleEdit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      editingTitle = false;
    }
  }

  function handleOverlaySelect(event: Event): void {
    const select = event.currentTarget as HTMLSelectElement;
    if (select.value) {
      onAddOverlay(select.value);
      select.value = '';
    }
  }

  function handleMoveTabSelect(event: Event): void {
    const select = event.currentTarget as HTMLSelectElement;
    if (select.value) {
      onMoveToTab(select.value);
      select.value = '';
    }
  }

  function handleQnormChange(event: Event): void {
    if (!primaryDataset) return;
    const select = event.currentTarget as HTMLSelectElement;
    const parsed = Number(select.value);
    if (Number.isFinite(parsed) && parsed > 0) {
      onSetQnormExp(primaryDataset.id, parsed);
    }
  }

  function handleDragStart(event: DragEvent): void {
    if (!event.dataTransfer) return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-tile-index', String(tileIndex));
  }

  function handleDragOver(event: DragEvent): void {
    if (tileCount <= 1) return;
    event.preventDefault();
    isDropTarget = true;
  }

  function handleDrop(event: DragEvent): void {
    event.preventDefault();
    isDropTarget = false;
    const raw = event.dataTransfer?.getData('application/x-tile-index');
    if (raw) {
      const fromIndex = Number(raw);
      if (Number.isInteger(fromIndex) && fromIndex !== tileIndex) {
        onReorderTile(fromIndex, tileIndex);
      }
    }
  }

  function handleDragLeave(): void {
    isDropTarget = false;
  }
</script>

{#if primaryDataset}
  <div
    role="region"
    aria-label={tile.title}
    data-metric-tile={tile.id}
    ondragover={handleDragOver}
    ondrop={handleDrop}
    ondragleave={handleDragLeave}
    class="min-w-0 rounded-lg transition-shadow {isDropTarget ? 'ring-2 ring-accent/70' : ''}"
  >
    <Panel flush>
      {#snippet header()}
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <button
            type="button"
            draggable={tileCount > 1}
            ondragstart={handleDragStart}
            aria-label="Drag to reorder tile"
            title="Drag to reorder tile"
            class="inline-flex size-6 shrink-0 cursor-grab items-center justify-center rounded text-hint hover:bg-white/[0.06] hover:text-fg active:cursor-grabbing"
          >
            <GripVertical size={14} aria-hidden="true" />
          </button>

          {#if editingTitle}
            <div class="flex items-center gap-1">
              <input
                type="text"
                aria-label="Tile title"
                bind:value={draftTitle}
                onkeydown={handleTitleKeydown}
                onblur={commitTitleEdit}
                class="w-44 rounded border border-accent/60 bg-well px-2 py-0.5 text-sm text-fg focus:outline-none"
              />
              <IconButton label="Save title" icon={Check} size="sm" onclick={commitTitleEdit} />
            </div>
          {:else}
            <button
              type="button"
              onclick={startTitleEdit}
              title="Click to rename tile"
              class="max-w-52 truncate rounded px-1 py-0.5 text-left text-sm font-semibold text-fg hover:bg-white/[0.06]"
            >
              {tile.title}
            </button>
          {/if}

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
                class="h-6 rounded px-2 font-mono text-[11px] font-medium transition-colors {active
                  ? 'bg-raised text-accent'
                  : 'text-muted hover:text-fg'}"
              >
                {option.label}
              </button>
            {/each}
          </div>

          {#if primaryDataset.metricInferred}
            <Badge tone="warn" title="Metric was inferred from value distribution">auto</Badge>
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
        </div>
      {/snippet}

      {#snippet actions()}
        {#if otherTabs.length > 0}
          <select
            aria-label="Move tile to tab"
            value=""
            onchange={handleMoveTabSelect}
            class="h-7 rounded-md border border-rule-strong bg-page px-2 text-xs text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
          >
            <option value="" disabled class="bg-panel text-hint">Move to…</option>
            {#each otherTabs as targetTab (targetTab.id)}
              <option value={targetTab.id} class="bg-panel text-fg">{targetTab.title}</option>
            {/each}
          </select>
        {/if}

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

        <IconButton label="Reset zoom" icon={RotateCcw} size="sm" onclick={() => chartRef?.resetZoom()} />
        <IconButton label="Close tile" icon={X} size="sm" onclick={onCloseTile} />
      {/snippet}

      <div class="flex flex-wrap items-center gap-2 border-b border-rule px-4 py-2 text-xs">
        <div class="flex flex-wrap items-center gap-1.5">
          {#each tileDatasets as dataset, index (dataset.id)}
            <span
              data-overlay-chip={dataset.id}
              class="inline-flex items-center gap-1.5 rounded border border-rule bg-page px-2 py-0.5 text-xs text-fg"
            >
              <span class="size-2 shrink-0 rounded-full" style:background-color={dataset.color}></span>
              <span class="max-w-36 truncate font-mono text-[11px]">{dataset.name}</span>
              {#if index > 0}
                <button
                  type="button"
                  aria-label="Remove overlay {dataset.name}"
                  onclick={() => onRemoveOverlay(dataset.id)}
                  class="text-hint hover:text-danger"
                >
                  <X size={11} aria-hidden="true" />
                </button>
              {/if}
            </span>
          {/each}

          {#if availableOverlays.length > 0}
            <select
              aria-label="Add overlay dataset"
              value=""
              onchange={handleOverlaySelect}
              class="h-6 rounded border border-dashed border-rule-strong bg-page px-2 text-xs text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
            >
              <option value="" disabled class="bg-panel text-hint">+ Overlay</option>
              {#each availableOverlays as candidate (candidate.id)}
                <option value={candidate.id} class="bg-panel text-fg">{candidate.name}</option>
              {/each}
            </select>
          {/if}
        </div>

        <div class="ml-auto flex flex-wrap items-center gap-1.5">
          {#if primaryDataset.metric === 'butteraugli'}
            <button
              type="button"
              data-norm-toggle="three"
              aria-pressed={tile.showThreeNorm}
              onclick={() => onUpdateTile({ showThreeNorm: !tile.showThreeNorm })}
              class="h-6 rounded border px-2 font-mono text-[11px] transition-colors {tile.showThreeNorm
                ? 'border-accent/60 bg-accent-soft text-accent'
                : 'border-rule bg-page text-muted hover:text-fg'}"
            >
              3-norm
            </button>

            {#if primaryDataset.qnorm !== null}
              <button
                type="button"
                data-norm-toggle="qnorm"
                aria-pressed={tile.showQnorm}
                onclick={() => onUpdateTile({ showQnorm: !tile.showQnorm })}
                class="h-6 rounded border px-2 font-mono text-[11px] transition-colors {tile.showQnorm
                  ? 'border-info/60 bg-info/10 text-info'
                  : 'border-rule bg-page text-muted hover:text-fg'}"
              >
                Q-norm
              </button>
            {/if}

            {#if primaryDataset.infNorm !== null}
              <button
                type="button"
                data-norm-toggle="inf"
                aria-pressed={tile.showInfNorm}
                onclick={() => onUpdateTile({ showInfNorm: !tile.showInfNorm })}
                class="h-6 rounded border px-2 font-mono text-[11px] transition-colors {tile.showInfNorm
                  ? 'border-warn/60 bg-warn/10 text-warn'
                  : 'border-rule bg-page text-muted hover:text-fg'}"
              >
                inf
              </button>
            {/if}
          {/if}

          <button
            type="button"
            data-invert-y-toggle
            aria-pressed={tile.invertY}
            onclick={() => onUpdateTile({ invertY: !tile.invertY })}
            class="inline-flex h-6 items-center gap-1 rounded border px-2 text-[11px] transition-colors {tile.invertY
              ? 'border-accent/60 bg-accent-soft text-accent'
              : 'border-rule bg-page text-muted hover:text-fg'}"
          >
            <ArrowUpDown size={11} aria-hidden="true" />
            Invert Y
          </button>

          <div class="relative">
            <button
              type="button"
              data-overlays-trigger
              aria-expanded={overlaysOpen}
              onclick={() => (overlaysOpen = !overlaysOpen)}
              class="inline-flex h-6 items-center gap-1 rounded border px-2 text-[11px] transition-colors {overlaysOpen
                ? 'border-accent/60 bg-accent-soft text-accent'
                : 'border-rule bg-page text-muted hover:text-fg'}"
            >
              <SlidersHorizontal size={11} aria-hidden="true" />
              Overlays
            </button>

            {#if overlaysOpen}
              <div
                data-overlays-popover
                class="absolute top-full right-0 z-30 mt-1.5 w-56 rounded-lg border border-rule-strong bg-raised p-3 text-xs shadow-xl"
              >
                <div class="mb-2 flex items-center justify-between text-[11px] font-medium text-muted">
                  <span class="inline-flex items-center gap-1">
                    <Layers size={12} aria-hidden="true" />
                    Chart Overlays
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

                <div class="flex flex-col gap-1.5">
                  <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
                    <span>Outliers</span>
                    <input
                      type="checkbox"
                      checked={tile.showOutliers}
                      onchange={(event) =>
                        onUpdateTile({ showOutliers: (event.currentTarget as HTMLInputElement).checked })}
                      class="accent-accent"
                    />
                  </label>
                  <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
                    <span>Scene Shifts</span>
                    <input
                      type="checkbox"
                      checked={tile.showShifts}
                      onchange={(event) =>
                        onUpdateTile({ showShifts: (event.currentTarget as HTMLInputElement).checked })}
                      class="accent-accent"
                    />
                  </label>
                  <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
                    <span>Rolling Median</span>
                    <input
                      type="checkbox"
                      checked={tile.showRollingBaseline}
                      onchange={(event) =>
                        onUpdateTile({ showRollingBaseline: (event.currentTarget as HTMLInputElement).checked })}
                      class="accent-accent"
                    />
                  </label>
                  <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
                    <span>Reference Bands</span>
                    <input
                      type="checkbox"
                      checked={tile.showReferenceBands}
                      onchange={(event) =>
                        onUpdateTile({ showReferenceBands: (event.currentTarget as HTMLInputElement).checked })}
                      class="accent-accent"
                    />
                  </label>
                </div>

                <div class="mt-3 border-t border-rule pt-2.5">
                  <span class="mb-1.5 block text-[11px] text-muted">Outlier sensitivity</span>
                  <div class="grid grid-cols-3 gap-1">
                    {#each SIGMA_OPTIONS as sigma (sigma)}
                      {@const selected = Math.abs(tile.outlierSigma - sigma) < 0.01}
                      <button
                        type="button"
                        aria-pressed={selected}
                        onclick={() => onSetOutlierSigma(sigma)}
                        class="rounded border py-1 font-mono text-[11px] transition-colors {selected
                          ? 'border-accent/60 bg-accent-soft text-accent'
                          : 'border-rule bg-panel text-muted hover:text-fg'}"
                      >
                        {sigma.toFixed(1)}σ
                      </button>
                    {/each}
                  </div>
                </div>
              </div>
            {/if}
          </div>
        </div>
      </div>

      <div class="flex flex-col gap-3 p-4">
        <StatStrip minTileWidth="7.5rem">
          <StatTile
            compact
            label={meta.pooledLabel}
            value={formatScore(primaryDataset.report.summary.pooledScore, primaryDataset.metric)}
            unit={meta.unit || undefined}
          />

          {#if primaryDataset.metric === 'butteraugli' && primaryDataset.report.summary.qnormPooled !== null}
            <StatTile
              compact
              label="Q{primaryDataset.qnormExp || 5}-norm"
              value={formatScore(primaryDataset.report.summary.qnormPooled, primaryDataset.metric)}
            />
          {/if}

          {#if primaryDataset.metric === 'butteraugli' && primaryDataset.report.summary.infMax !== null}
            <StatTile
              compact
              label="inf max"
              value={formatScore(primaryDataset.report.summary.infMax, primaryDataset.metric)}
            />
          {/if}

          <StatTile
            compact
            label={primaryDataset.metric === 'butteraugli' ? 'p95' : 'p1'}
            value={formatScore(
              primaryDataset.metric === 'butteraugli'
                ? primaryDataset.report.summary.p95
                : primaryDataset.report.summary.p1,
              primaryDataset.metric,
            )}
          />

          <StatTile
            compact
            label="median"
            value={formatScore(primaryDataset.report.summary.median, primaryDataset.metric)}
            note="σ {formatScore(primaryDataset.report.summary.std, primaryDataset.metric)}"
          />

          <StatTile
            compact
            label="frames"
            value={String(primaryDataset.report.summary.frameCount)}
            note={primaryDataset.report.summary.missingCount > 0
              ? `${primaryDataset.report.summary.missingCount} NaN`
              : undefined}
            noteTone={primaryDataset.report.summary.missingCount > 0 ? 'warn' : 'hint'}
          />
        </StatStrip>

        <MetricChart
          bind:this={chartRef}
          metric={primaryDataset.metric}
          series={chartSeries}
          {frameCount}
          invertY={tile.invertY}
          {fps}
          outliers={primaryDataset.report.outliers}
          sceneShifts={primaryDataset.report.sceneShifts}
          showOutliers={tile.showOutliers}
          showShifts={tile.showShifts}
          showReferenceBands={tile.showReferenceBands}
          {syncGroup}
          decimate={isWasmReady() ? decimateViewport : undefined}
          onOutlierClick={(frame) => zoomToFrame(frame, 32)}
        />
      </div>

      <AnalyticsPanel
        dataset={primaryDataset}
        {fps}
        open={tile.analyticsOpen}
        onToggle={() => onUpdateTile({ analyticsOpen: !tile.analyticsOpen })}
        onZoomToFrame={zoomToFrame}
      />
    </Panel>
  </div>
{/if}
