<script lang="ts">
  import { Activity, ChevronDown, ChevronRight, Crosshair, TriangleAlert } from '@lucide/svelte';

  import { formatDelta, formatFrameLabel, formatScore } from '../metricScale';
  import type { WorkspaceDataset } from '../store/workspace.svelte';
  import Badge from '../ui/Badge.svelte';
  import PhaseChart from './PhaseChart.svelte';

  let {
    dataset,
    fps = null,
    open = false,
    onToggle,
    onZoomToFrame,
  }: {
    dataset: WorkspaceDataset;
    fps?: number | null;
    open?: boolean;
    onToggle: () => void;
    onZoomToFrame: (frame: number, radius?: number) => void;
  } = $props();

  const report = $derived(dataset.report);
  const cadence = $derived(report.cadence);
  const summary = $derived(report.summary);
  const visibleWorstSpans = $derived(report.worstSpans.slice(0, 10));

  function formatPercent(ratio: number): string {
    if (!Number.isFinite(ratio)) return '—';
    return `${(ratio * 100).toFixed(1)}%`;
  }

  function formatShiftDelta(delta: number, unit: 'score' | 'jod_per_frame'): string {
    if (unit === 'jod_per_frame') {
      const sign = delta > 0 ? '+' : '';
      return `${sign}${delta.toFixed(4)} JOD/f`;
    }
    return formatDelta(delta, dataset.metric);
  }
</script>

<div data-analytics-panel class="border-t border-rule">
  <button
    type="button"
    data-analytics-toggle
    aria-expanded={open}
    onclick={onToggle}
    class="flex w-full flex-wrap items-center gap-2 px-4 py-2.5 text-left text-xs transition-colors hover:bg-white/[0.03] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
  >
    {#if open}
      <ChevronDown size={14} class="shrink-0 text-muted" aria-hidden="true" />
    {:else}
      <ChevronRight size={14} class="shrink-0 text-muted" aria-hidden="true" />
    {/if}

    <span class="font-medium text-fg">Analytics</span>

    <div class="flex flex-wrap items-center gap-1.5">
      {#if cadence.detected && cadence.period !== null}
        <Badge tone="accent" mono data-cadence-badge>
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
        <Badge tone="info" mono>
          {report.sceneShifts.length}
          {report.sceneShifts.length === 1 ? 'shift' : 'shifts'}
        </Badge>
      {/if}
    </div>

    <span class="ml-auto hidden font-data text-[11px] text-hint sm:inline">
      {open ? 'Hide details' : 'Cadence, worst frames & shifts'}
    </span>
  </button>

  {#if open}
    <div data-analytics-body class="flex flex-col gap-4 border-t border-rule bg-page/40 px-4 py-4">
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
              heightPx={140}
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
                <span class="text-accent">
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
                            <Crosshair size={11} class="shrink-0 text-accent" aria-hidden="true" />
                            {#if span.startFrame === span.endFrame}
                              {formatFrameLabel(span.peakFrame, fps)}
                            {:else}
                              {span.startFrame}..{span.endFrame}
                            {/if}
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
                class="inline-flex items-center gap-1.5 rounded-md border border-rule-strong bg-panel px-2 py-1 font-data text-xs text-fg transition-colors hover:border-accent/60 hover:bg-raised"
              >
                <span class="text-info">f{shift.frame}</span>
                <span class="text-muted">{formatShiftDelta(shift.delta, shift.unit)}</span>
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <div
        class="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-rule pt-2.5 font-data text-[11px] text-hint"
      >
        <span>p1 {formatScore(summary.p1, dataset.metric)}</span>
        <span>p5 {formatScore(summary.p5, dataset.metric)}</span>
        <span>median {formatScore(summary.median, dataset.metric)}</span>
        <span>p95 {formatScore(summary.p95, dataset.metric)}</span>
        <span>p99 {formatScore(summary.p99, dataset.metric)}</span>
        <span>IQR {formatScore(summary.iqr, dataset.metric)}</span>
        <span>MAD {formatScore(summary.mad, dataset.metric)}</span>
        <span>win std {formatScore(summary.windowStd, dataset.metric)}</span>
        <span>mean |Δ| {formatScore(summary.meanAbsDiff, dataset.metric)}</span>
      </div>
    </div>
  {/if}
</div>
