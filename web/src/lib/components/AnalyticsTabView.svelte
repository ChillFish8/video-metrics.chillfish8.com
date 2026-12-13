<script lang="ts">
  import { Activity, Crosshair, Info, LineChart, TriangleAlert, X } from '@lucide/svelte';

  import { graphInteraction } from '../graphInteraction.svelte';
  import { formatDelta, formatFrameLabel, formatScore, formatTimecode, metricMeta } from '../metricScale';
  import type { MetricKind, WorkspaceDataset } from '../types';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import Tooltip from '../ui/Tooltip.svelte';
  import PhaseChart from './PhaseChart.svelte';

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
  const WORST_FRAMES_TOOLTIP =
    'Frames or contiguous spans that deviated most severely from their surrounding local median at the active outlier sensitivity threshold.';
  const COL_FRAME_TOOLTIP =
    'Frame index (or contiguous frame range) and timestamp of the detected outlier span. Click a row to zoom the graph to it.';
  const COL_PEAK_TOOLTIP = 'Worst metric score recorded at the peak frame of this outlier span.';
  const COL_LOCAL_DELTA_TOOLTIP = 'Score difference between the peak frame and the surrounding rolling local median.';
  const COL_SEVERITY_TOOLTIP =
    'Robust z-score (in MAD / σ units) measuring how extreme this dip or spike is relative to nearby frames. Higher σ means a more severe outlier.';

  interface Props {
    dataset: WorkspaceDataset;
    fps: number | null;
    onSetMetric: (datasetId: string, metric: MetricKind) => void;
    onSetQnormExp: (datasetId: string, qnormExp: number) => void;
    onSetOutlierSigma: (sigma: number) => void;
    onZoomToFrame: (displayFrame: number, radius?: number) => void;
    onOpenGraph: (datasetId: string, duplicate?: boolean) => void;
  }

  let { dataset, fps, onSetMetric, onSetQnormExp, onSetOutlierSigma, onZoomToFrame, onOpenGraph }: Props = $props();

  const report = $derived(dataset.report);
  const cadence = $derived(report.cadence);
  const hasCadenceProfile = $derived(cadence.detected && cadence.phaseProfile.length > 0);
  const summary = $derived(report.summary);
  const meta = $derived(metricMeta(dataset.metric));
  const visibleWorstSpans = $derived(report.worstSpans.slice(0, 10));
  const hasValidFps = $derived(fps !== null && Number.isFinite(fps) && fps > 0);
  const sensitivityIndex = $derived(sigmaToSensitivityIndex(dataset.outlierSigma));
  const sensitivityLevel = $derived(OUTLIER_SENSITIVITY_LEVELS[sensitivityIndex] ?? OUTLIER_SENSITIVITY_LEVELS[1]);
  const activePhaseOverlays = $derived(
    cadence.period !== null
      ? graphInteraction.phaseOverlays.filter(
          (overlay) => overlay.datasetId === dataset.id && overlay.period === cadence.period,
        )
      : [],
  );
  const activePhasesMap = $derived(new Map(activePhaseOverlays.map((overlay) => [overlay.phase, overlay.color])));

  function handlePhaseClick(phase: number): void {
    if (cadence.period === null || cadence.period <= 0) {
      return;
    }

    graphInteraction.togglePhaseOverlay(dataset.id, cadence.period, phase, [dataset.color]);
  }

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
      onSetOutlierSigma(level.sigma);
    }
  }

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

  function handleFocusFrame(displayFrame: number, radius: number): void {
    graphInteraction.pulseFrame(displayFrame);
    onZoomToFrame(displayFrame, radius);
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
      <Tooltip text="Power-mean exponent used to pool the Q-norm summary score across frames" side="bottom">
        <label
          data-qnorm-pool-control
          class="inline-flex h-7 items-center gap-1 rounded-md border border-rule-strong bg-page px-1.5 text-[11px] text-muted"
        >
          <span>Q-pool</span>
          <select
            aria-label="Butteraugli Q-norm pooling exponent"
            value={String(dataset.qnormExp || 5)}
            onchange={handleQnormChange}
            class="bg-transparent font-mono text-xs text-fg focus-visible:outline-none"
          >
            {#each QNORM_EXPONENTS as exp (exp)}
              <option value={String(exp)} class="bg-panel text-fg">Q{exp}</option>
            {/each}
          </select>
        </label>
      </Tooltip>
    {/if}

    <div data-outlier-sensitivity-group class="inline-flex items-center gap-2 border-l border-rule pl-3">
      <span class="inline-flex items-center gap-1 text-[11px] text-muted">
        <span>Outlier sensitivity</span>
        <Tooltip text={OUTLIER_SENSITIVITY_TOOLTIP} side="bottom">
          <span
            data-outlier-sensitivity-help
            aria-label={OUTLIER_SENSITIVITY_TOOLTIP}
            class="inline-flex cursor-help items-center text-hint transition-colors hover:text-fg"
          >
            <Info size={12} aria-hidden="true" />
          </span>
        </Tooltip>
      </span>

      <div class="inline-flex items-center gap-1.5">
        <span class="text-[10px] text-hint">Low</span>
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
          class="h-1.5 w-20 cursor-pointer accent-accent"
        />
        <span class="text-[10px] text-hint">Extreme</span>
        <span
          data-outlier-sensitivity-label
          class="min-w-12 rounded border border-rule bg-page px-1.5 py-0.5 text-center text-[10px] font-medium text-fg"
        >
          {sensitivityLevel.label}
        </span>
      </div>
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
      <Tooltip text="Focus open graph (Shift+click to open a duplicate tab)" side="bottom">
        <Button
          variant="outline"
          size="sm"
          icon={LineChart}
          data-open-graph
          onclick={(event) => onOpenGraph(dataset.id, event.shiftKey)}
        >
          Open Graph
        </Button>
      </Tooltip>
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

  <div data-analytics-sections class="flex flex-col gap-5 p-4">
    {#if hasCadenceProfile}
      <section data-cadence-section class="flex w-full flex-col gap-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="m-0 text-xs font-semibold text-fg">Mini-GOP &amp; Keyframe Cadence</h3>
          {#if cadence.period !== null}
            <span class="font-data text-[11px] text-muted">
              {cadence.detector} · R² {cadence.r2Adj.toFixed(2)} · GOP share {formatPercent(cadence.gopShare)}
            </span>
          {/if}
        </div>

        <p class="m-0 text-xs leading-relaxed text-muted">{cadence.summary}</p>

        <PhaseChart
          phaseProfile={cadence.phaseProfile}
          worstPhase={cadence.worstPhase}
          bestPhase={cadence.bestPhase}
          metric={dataset.metric}
          heightPx={156}
          activePhases={activePhasesMap}
          onPhaseClick={handlePhaseClick}
        />

        {#if activePhaseOverlays.length > 0}
          <div data-active-phase-chips class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] text-hint">Graph markers:</span>
            {#each activePhaseOverlays as overlay (`${overlay.period}-${overlay.phase}`)}
              <button
                type="button"
                data-phase-chip={overlay.phase}
                aria-label="Remove phase {overlay.phase} marker"
                onclick={() => graphInteraction.togglePhaseOverlay(overlay.datasetId, overlay.period, overlay.phase)}
                class="inline-flex items-center gap-1.5 rounded-md border border-rule-strong bg-panel px-2 py-0.5 font-data text-[11px] text-fg transition-colors hover:border-danger/60 hover:bg-raised"
              >
                <span class="size-2 shrink-0 rounded-full" style:background-color={overlay.color}></span>
                <span>Phase {overlay.phase}</span>
                <span class="text-hint">/{overlay.period}f</span>
                <X size={10} aria-hidden="true" class="text-hint" />
              </button>
            {/each}
            {#if activePhaseOverlays.length > 1}
              <button
                type="button"
                data-clear-phase-chips
                onclick={() => graphInteraction.clearPhaseOverlays(dataset.id)}
                class="rounded px-1.5 py-0.5 text-[11px] text-muted transition-colors hover:text-danger"
              >
                Clear
              </button>
            {/if}
          </div>
        {/if}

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
      </section>
    {/if}

    <section data-worst-frames-section class="flex w-full flex-col gap-2">
      <div class="flex items-center justify-between gap-2">
        <div class="inline-flex items-center gap-1.5">
          <h3 class="m-0 text-xs font-semibold text-fg">Worst Frames</h3>
          <Tooltip text={WORST_FRAMES_TOOLTIP} side="top">
            <span
              data-worst-frames-help
              aria-label={WORST_FRAMES_TOOLTIP}
              class="inline-flex cursor-help items-center text-hint transition-colors hover:text-fg"
            >
              <Info size={12} aria-hidden="true" />
            </span>
          </Tooltip>
        </div>
        <span class="font-data text-[11px] text-hint">Click row to zoom</span>
      </div>

      {#if visibleWorstSpans.length === 0}
        <p class="m-0 rounded-md border border-rule bg-well px-3 py-4 text-xs text-hint">
          No severe dips or spikes detected at {sensitivityLevel.label.toLowerCase()} sensitivity.
        </p>
      {:else}
        <div class="overflow-x-auto rounded-md border border-rule bg-well">
          <table class="w-full table-fixed border-collapse text-left font-data text-xs">
            <thead>
              <tr class="border-b border-rule text-[11px] text-hint">
                <th class="px-2.5 py-1.5 text-left font-medium">
                  <Tooltip text={COL_FRAME_TOOLTIP} side="top">
                    <span
                      data-col-help="frame"
                      aria-label={COL_FRAME_TOOLTIP}
                      class="inline-flex cursor-help items-center gap-1"
                    >
                      <span>Frame</span>
                      <Info size={11} aria-hidden="true" />
                    </span>
                  </Tooltip>
                </th>
                <th class="px-2.5 py-1.5 text-right font-medium">
                  <Tooltip text={COL_PEAK_TOOLTIP} side="top">
                    <span
                      data-col-help="peak"
                      aria-label={COL_PEAK_TOOLTIP}
                      class="inline-flex cursor-help items-center justify-end gap-1"
                    >
                      <span>Peak</span>
                      <Info size={11} aria-hidden="true" />
                    </span>
                  </Tooltip>
                </th>
                <th class="px-2.5 py-1.5 text-right font-medium">
                  <Tooltip text={COL_LOCAL_DELTA_TOOLTIP} side="top">
                    <span
                      data-col-help="local-delta"
                      aria-label={COL_LOCAL_DELTA_TOOLTIP}
                      class="inline-flex cursor-help items-center justify-end gap-1"
                    >
                      <span>Δ Local</span>
                      <Info size={11} aria-hidden="true" />
                    </span>
                  </Tooltip>
                </th>
                <th class="px-2.5 py-1.5 text-right font-medium">
                  <Tooltip text={COL_SEVERITY_TOOLTIP} side="top">
                    <span
                      data-col-help="severity"
                      aria-label={COL_SEVERITY_TOOLTIP}
                      class="inline-flex cursor-help items-center justify-end gap-1"
                    >
                      <span>Severity</span>
                      <Info size={11} aria-hidden="true" />
                    </span>
                  </Tooltip>
                </th>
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
                      onclick={() => handleFocusFrame(span.peakFrame, spanRadius)}
                      class="grid w-full grid-cols-4 items-center px-2.5 py-1.5 text-left transition-colors hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
                    >
                      <span class="flex items-center gap-1 text-fg">
                        <Crosshair size={11} class="shrink-0 text-muted" aria-hidden="true" />
                        {formatSpanLabel(span.startFrame, span.endFrame, span.peakFrame)}
                      </span>
                      <span class="text-right tabular-nums text-fg">{formatScore(span.peakValue, dataset.metric)}</span>
                      <span class="text-right tabular-nums text-danger">
                        {formatDelta(span.localDelta, dataset.metric)}
                      </span>
                      <span class="text-right tabular-nums text-muted">{span.robustZ.toFixed(1)}σ</span>
                    </button>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </section>

    {#if report.sceneShifts.length > 0}
      <section class="flex w-full flex-col gap-1.5">
        <h3 class="m-0 text-xs font-semibold text-fg">Scene Shifts</h3>
        <div class="flex flex-wrap gap-1.5">
          {#each report.sceneShifts as shift (shift.frame)}
            <button
              type="button"
              data-scene-shift-chip={shift.frame}
              onclick={() => handleFocusFrame(shift.frame, 48)}
              class="inline-flex items-center gap-1.5 rounded-md border border-rule-strong bg-panel px-2 py-1 font-data text-xs text-fg transition-colors hover:bg-raised"
            >
              <span class="text-fg">{formatShiftFrameLabel(shift.frame)}</span>
              <span class="text-muted">{formatShiftDelta(shift.delta, shift.unit)}</span>
            </button>
          {/each}
        </div>
      </section>
    {/if}
  </div>
</div>
