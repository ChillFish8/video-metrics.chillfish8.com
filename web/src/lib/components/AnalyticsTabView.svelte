<script lang="ts">
  import { Activity, Crosshair, LineChart, TriangleAlert } from '@lucide/svelte';

  import { formatDelta, formatFrameLabel, formatScore, formatTimecode, metricMeta } from '../metricScale';
  import type { MetricKind, WorkspaceDataset } from '../types';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import PhaseChart from './PhaseChart.svelte';

  const METRIC_OPTIONS: readonly { kind: MetricKind; label: string }[] = [
    { kind: 'ssimu2', label: 'SSIMU2' },
    { kind: 'cvvdp', label: 'CVVDP' },
    { kind: 'butteraugli', label: 'Butteraugli' },
  ];

  const QNORM_EXPONENTS: readonly number[] = [2, 3, 4, 5, 6, 8];
  const SIGMA_OPTIONS: readonly number[] = [3.0, 3.5, 4.5];

  interface Props {
    dataset: WorkspaceDataset;
    fps: number | null;
    onSetMetric: (datasetId: string, metric: MetricKind) => void;
    onSetQnormExp: (datasetId: string, qnormExp: number) => void;
    onSetOutlierSigma: (sigma: number) => void;
    onZoomToFrame: (displayFrame: number, radius?: number) => void;
    onOpenGraph: (datasetId: string, split?: boolean) => void;
  }

  let { dataset, fps, onSetMetric, onSetQnormExp, onSetOutlierSigma, onZoomToFrame, onOpenGraph }: Props = $props();

  const report = $derived(dataset.report);
  const cadence = $derived(report.cadence);
  const summary = $derived(report.summary);
  const meta = $derived(metricMeta(dataset.metric));
  const visibleWorstSpans = $derived(report.worstSpans.slice(0, 10));
  const hasValidFps = $derived(fps !== null && Number.isFinite(fps) && fps > 0);

  function formatPercent(ratio: number): string {
    if (!Number.isFinite(ratio)) {
      return '—';
    }

    return `${(ratio * 100).toFixed(1)}%`;
  }

  function formatShiftDelta(delta: number, unit: 'score' | 'jod_per_frame'): string {
    if (unit === 'jod_per_frame') {
      const sign = delta > 0 ? '+' : '';
      return `${sign}${delta.toFixed(4)} JOD/f`;
    }

    return formatDelta(delta, dataset.metric);
  }

  function formatSpanLabel(startFrame: number, endFrame: number, peakFrame: number): string {
    if (startFrame === endFrame) {
      return formatFrameLabel(peakFrame, fps);
    }

    if (hasValidFps && fps !== null) {
      const timecode = formatTimecode(peakFrame / fps);
      return `${startFrame}..${endFrame} · ${timecode}`;
    }

    return `${startFrame}..${endFrame}`;
  }

  function formatShiftFrameLabel(frame: number): string {
    if (hasValidFps && fps !== null) {
      const timecode = formatTimecode(frame / fps);
      return `f${frame} · ${timecode}`;
    }

    return `f${frame}`;
  }

  function handleQnormChange(event: Event): void {
    const select = event.currentTarget as HTMLSelectElement;
    const parsed = Number(select.value);
    if (Number.isFinite(parsed) && parsed > 0) {
      onSetQnormExp(dataset.id, parsed);
    }
  }
</script>

<div data-analytics-tab-view={dataset.id} class="flex min-w-0 flex-1 flex-col">
  <div class="flex flex-wrap items-center gap-2 border-b border-rule px-3.5 py-2 text-xs">
    <span class="flex min-w-0 items-center gap-1.5">
      <span class="size-2 shrink-0 rounded-full" style:background-color={dataset.color}></span>
      <span class="max-w-44 truncate font-mono text-xs font-medium text-fg">{dataset.name}</span>
    </span>

    <div
      role="group"
      aria-label="Metric type"
      class="inline-flex items-center rounded-md border border-rule bg-page p-0.5"
    >
      {#each METRIC_OPTIONS as option (option.kind)}
        {@const active = dataset.metric === option.kind}
        <button
          type="button"
          data-metric-switch={option.kind}
          aria-pressed={active}
          onclick={() => onSetMetric(dataset.id, option.kind)}
          class="h-6 rounded border px-2 font-mono text-[11px] font-medium transition-colors {active
            ? 'border-rule-strong bg-raised text-fg'
            : 'border-transparent text-muted hover:text-fg'}"
        >
          {option.label}
        </button>
      {/each}
    </div>

    {#if dataset.metricInferred}
      <Badge tone="neutral" title="Metric was inferred from value distribution">auto</Badge>
    {/if}

    {#if dataset.metric === 'butteraugli' && dataset.qnorm !== null}
      <select
        aria-label="Butteraugli Q-norm exponent"
        value={String(dataset.qnormExp || 5)}
        onchange={handleQnormChange}
        class="h-7 rounded-md border border-rule-strong bg-page px-1.5 font-mono text-xs text-fg focus-visible:outline-2 focus-visible:outline-accent"
      >
        {#each QNORM_EXPONENTS as exp (exp)}
          <option value={String(exp)} class="bg-panel text-fg">Q{exp}</option>
        {/each}
      </select>
    {/if}

    <div
      role="group"
      aria-label="Outlier sensitivity"
      class="inline-flex items-center rounded-md border border-rule bg-page p-0.5"
    >
      {#each SIGMA_OPTIONS as sigma (sigma)}
        {@const selected = Math.abs(dataset.outlierSigma - sigma) < 0.01}
        <button
          type="button"
          data-outlier-sigma={sigma.toFixed(1)}
          aria-pressed={selected}
          onclick={() => onSetOutlierSigma(sigma)}
          class="h-6 rounded border px-1.5 font-mono text-[11px] transition-colors {selected
            ? 'border-rule-strong bg-raised text-fg'
            : 'border-transparent text-muted hover:text-fg'}"
        >
          {sigma.toFixed(1)}σ
        </button>
      {/each}
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      {#if cadence.detected && cadence.period !== null}
        <Badge tone="neutral" mono data-cadence-badge>
          <Activity size={11} aria-hidden="true" />
          {cadence.period}f cadence
          {#if cadence.secondary}
            + {cadence.secondary.period}f
          {/if}
        </Badge>
      {:else}
        <Badge tone="neutral" data-cadence-badge>No cadence</Badge>
      {/if}

      {#if report.badOutlierCount > 0}
        <Badge tone="danger" mono>
          <TriangleAlert size={11} aria-hidden="true" />
          {report.badOutlierCount} bad
        </Badge>
      {:else}
        <Badge tone="ok" mono>0 bad</Badge>
      {/if}

      {#if report.sceneShifts.length > 0}
        <Badge tone="neutral" mono>
          {report.sceneShifts.length}
          {report.sceneShifts.length === 1 ? 'shift' : 'shifts'}
        </Badge>
      {/if}
    </div>

    <div class="ml-auto">
      <Button
        variant="outline"
        size="sm"
        icon={LineChart}
        data-open-graph
        onclick={() => onOpenGraph(dataset.id, false)}
      >
        Open Graph
      </Button>
    </div>
  </div>

  <div
    data-analytics-summary
    class="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-rule bg-page/50 px-3.5 py-1.5 font-data text-[11px]"
  >
    <span class="inline-flex items-baseline gap-1">
      <span class="text-hint">{meta.pooledLabel}</span>
      <span class="font-medium text-fg">
        {formatScore(summary.pooledScore, dataset.metric)}{meta.unit ? ` ${meta.unit}` : ''}
      </span>
    </span>
    <span>
      <span class="text-hint">median</span> <span class="text-fg">{formatScore(summary.median, dataset.metric)}</span>
    </span>
    <span>
      <span class="text-hint">std</span> <span class="text-fg">{formatScore(summary.std, dataset.metric)}</span>
    </span>
    <span>
      <span class="text-hint">p1</span> <span class="text-fg">{formatScore(summary.p1, dataset.metric)}</span>
    </span>
    <span>
      <span class="text-hint">p5</span> <span class="text-fg">{formatScore(summary.p5, dataset.metric)}</span>
    </span>
    <span>
      <span class="text-hint">p95</span> <span class="text-fg">{formatScore(summary.p95, dataset.metric)}</span>
    </span>
    <span>
      <span class="text-hint">p99</span> <span class="text-fg">{formatScore(summary.p99, dataset.metric)}</span>
    </span>
    <span>
      <span class="text-hint">IQR</span> <span class="text-fg">{formatScore(summary.iqr, dataset.metric)}</span>
    </span>
    <span>
      <span class="text-hint">MAD</span> <span class="text-fg">{formatScore(summary.mad, dataset.metric)}</span>
    </span>
    <span>
      <span class="text-hint">win std</span>
      <span class="text-fg">{formatScore(summary.windowStd, dataset.metric)}</span>
    </span>
    <span>
      <span class="text-hint">mean |Δ|</span>
      <span class="text-fg">{formatScore(summary.meanAbsDiff, dataset.metric)}</span>
    </span>
    <span class="text-fg">{summary.frameCount}f</span>
  </div>

  <div class="flex flex-col gap-4 p-4">
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <div class="flex flex-col gap-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="m-0 text-xs font-semibold text-fg">Mini-GOP &amp; Keyframe Cadence</h3>
          {#if cadence.detected && cadence.period !== null}
            <span class="font-data text-[11px] text-muted">
              {cadence.detector} · R² {cadence.r2Adj.toFixed(2)} · GOP share {formatPercent(cadence.gopShare)}
            </span>
          {/if}
        </div>

        <p class="m-0 text-xs leading-relaxed text-muted">{cadence.summary}</p>

        {#if cadence.detected && cadence.phaseProfile.length > 0}
          <PhaseChart
            phaseProfile={cadence.phaseProfile}
            worstPhase={cadence.worstPhase}
            bestPhase={cadence.bestPhase}
            metric={dataset.metric}
            heightPx={156}
          />

          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 font-data text-[11px] text-hint">
            <span>ACF {cadence.acf.toFixed(2)}</span>
            <span>consistency {formatPercent(cadence.consistency)}</span>
            <span>amp {formatScore(cadence.amplitude, dataset.metric)}</span>
            {#if cadence.worstPhase !== null}
              <span class="text-danger">worst phase {cadence.worstPhase}</span>
            {/if}
            {#if cadence.bestPhase !== null}
              <span class="text-ok">best phase {cadence.bestPhase}</span>
            {/if}
            {#if cadence.secondary}
              <span class="text-muted">
                secondary {cadence.secondary.period}f ({cadence.secondary.detector}, z {cadence.secondary.peakZ.toFixed(
                  1,
                )})
              </span>
            {/if}
          </div>
        {/if}
      </div>

      <div class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <h3 class="m-0 text-xs font-semibold text-fg">Worst Frames</h3>
          <span class="font-data text-[11px] text-hint">Click row to zoom</span>
        </div>

        {#if visibleWorstSpans.length === 0}
          <p class="m-0 rounded-md border border-rule bg-well px-3 py-4 text-xs text-hint">
            No severe dips or spikes detected at {dataset.outlierSigma.toFixed(1)}σ.
          </p>
        {:else}
          <div class="overflow-x-auto rounded-md border border-rule bg-well">
            <table class="w-full border-collapse text-left font-data text-xs">
              <thead>
                <tr class="border-b border-rule text-[11px] text-hint">
                  <th class="px-2.5 py-1.5 font-medium">Frame</th>
                  <th class="px-2.5 py-1.5 font-medium">Peak</th>
                  <th class="px-2.5 py-1.5 font-medium">Local Δ</th>
                  <th class="px-2.5 py-1.5 font-medium">Z</th>
                </tr>
              </thead>
              <tbody>
                {#each visibleWorstSpans as span (span.peakFrame)}
                  {@const spanRadius = Math.max(24, (span.endFrame - span.startFrame + 1) * 3)}
                  <tr class="border-b border-rule/60 last:border-b-0">
                    <td class="p-0" colspan="4">
                      <button
                        type="button"
                        data-worst-span-row={span.peakFrame}
                        onclick={() => onZoomToFrame(span.peakFrame, spanRadius)}
                        class="grid w-full grid-cols-4 items-center px-2.5 py-1.5 text-left transition-colors hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
                      >
                        <span class="flex items-center gap-1 text-fg">
                          <Crosshair size={11} class="shrink-0 text-muted" aria-hidden="true" />
                          {formatSpanLabel(span.startFrame, span.endFrame, span.peakFrame)}
                        </span>
                        <span class="text-fg">{formatScore(span.peakValue, dataset.metric)}</span>
                        <span class="text-danger">{formatDelta(span.localDelta, dataset.metric)}</span>
                        <span class="text-muted">{span.robustZ.toFixed(1)}σ</span>
                      </button>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </div>
    </div>

    {#if report.sceneShifts.length > 0}
      <div class="flex flex-col gap-1.5">
        <h3 class="m-0 text-xs font-semibold text-fg">Scene Shifts</h3>
        <div class="flex flex-wrap gap-1.5">
          {#each report.sceneShifts as shift (shift.frame)}
            <button
              type="button"
              data-scene-shift-chip={shift.frame}
              onclick={() => onZoomToFrame(shift.frame, 48)}
              class="inline-flex items-center gap-1.5 rounded-md border border-rule-strong bg-panel px-2 py-1 font-data text-xs text-fg transition-colors hover:bg-raised"
            >
              <span class="text-fg">{formatShiftFrameLabel(shift.frame)}</span>
              <span class="text-muted">{formatShiftDelta(shift.delta, shift.unit)}</span>
            </button>
          {/each}
        </div>
      </div>
    {/if}
  </div>
</div>
