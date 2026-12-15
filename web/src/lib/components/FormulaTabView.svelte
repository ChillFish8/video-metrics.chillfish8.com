<script lang="ts">
  import { BookOpen, Columns2, PanelLeftClose, PanelLeftOpen, X } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';
  import {
    copyChartCardToClipboard,
    downloadChartCardPng,
    type ExportChartCardOptions,
    type ExportLegendItem,
    type ExportStatItem,
  } from '../exportChart';
  import { buildFormulaContext, type FormulaPreset } from '../formulaVars';
  import { formatScore } from '../metricScale';
  import { MAX_FORMULA_EXPRESSIONS } from '../store/formulaTab';
  import { toast } from '../toast.svelte';
  import type { ChartSeriesInput, FormulaExpression, FormulaTab, WorkspaceDataset } from '../types';
  import Badge from '../ui/Badge.svelte';
  import Tooltip from '../ui/Tooltip.svelte';
  import { decimateViewport, isWasmReady } from '../wasm/client';
  import { evaluateFormulaExpressions } from '../wasm/exprClient';
  import FormulaExprSidebar from './FormulaExprSidebar.svelte';
  import FormulaHelpPopover from './FormulaHelpPopover.svelte';
  import MetricChart from './MetricChart.svelte';

  const DEFAULT_SIDEBAR_WIDTH_PX = 420;
  const MIN_SIDEBAR_WIDTH_PX = 260;
  const MAX_SIDEBAR_WIDTH_RATIO = 0.68;
  const FALLBACK_MAX_SIDEBAR_WIDTH_PX = 800;

  interface Props {
    tab: FormulaTab;
    datasets: WorkspaceDataset[];
    frameCount: number;
    frameOffset: number;
    windowStart: number;
    windowEnd: number;
    fps: number | null;
    wheelZoomEnabled?: boolean;
    editorDetached?: boolean;
    onUpdateTab: (patch: Partial<Omit<FormulaTab, 'id' | 'kind'>>) => void;
    onAddExpression: (initial?: { expression?: string; label?: string }) => FormulaExpression | null;
    onUpdateExpression: (
      exprId: string,
      patch: Partial<Omit<FormulaExpression, 'id'>>,
      recordHistory?: boolean,
    ) => void;
    onRemoveExpression: (exprId: string) => void;
    onReorderExpressions?: (fromIndex: number, toIndex: number) => void;
    onDetachEditor?: () => void;
    onWindowChange: (startLocal: number, endLocal: number) => void;
    onRequestFocus?: () => void;
  }

  let {
    tab,
    datasets,
    frameCount,
    frameOffset,
    windowStart,
    windowEnd,
    fps,
    wheelZoomEnabled = true,
    editorDetached = false,
    onUpdateTab,
    onAddExpression,
    onUpdateExpression,
    onRemoveExpression,
    onReorderExpressions,
    onDetachEditor,
    onWindowChange,
    onRequestFocus,
  }: Props = $props();

  let chartRef: MetricChart | undefined = $state();
  let sidebarRef: FormulaExprSidebar | undefined = $state();
  let splitBodyEl: HTMLDivElement | undefined = $state();
  let sidebarOpen = $state(true);
  let presetsOpen = $state(false);
  let sidebarWidth = $state(DEFAULT_SIDEBAR_WIDTH_PX);
  let draggingSidebar = $state(false);
  let dragPointerId = $state<number | null>(null);
  let dragStartX = 0;
  let dragStartWidth = DEFAULT_SIDEBAR_WIDTH_PX;

  const formulaContext = $derived(buildFormulaContext(datasets, fps));
  const atMaxExpressions = $derived(tab.expressions.length >= MAX_FORMULA_EXPRESSIONS);
  const showInlineSidebar = $derived(!editorDetached && sidebarOpen);

  const evalResults = $derived(
    evaluateFormulaExpressions({
      expressions: tab.expressions,
      frameCount,
      frameOffset,
      fps,
      variables: formulaContext.variables,
      seriesArrays: formulaContext.seriesArrays,
    }),
  );

  const validCount = $derived.by((): number => {
    let count = 0;
    for (const expr of tab.expressions) {
      const result = evalResults.get(expr.id);
      if (result && result.ok && result.stats.finiteCount > 0) {
        count += 1;
      }
    }
    return count;
  });

  const orderedSeries = $derived.by((): ChartSeriesInput[] => {
    const items: ChartSeriesInput[] = [];
    for (let idx = 0; idx < tab.expressions.length; idx += 1) {
      const expr = tab.expressions[idx];
      if (!expr.visible) {
        continue;
      }

      const result = evalResults.get(expr.id);
      if (!result || !result.ok || result.stats.finiteCount === 0) {
        continue;
      }

      const label = expr.label.trim() || expr.expression.trim() || `f${idx + 1}`;
      items.push({
        id: expr.id,
        label,
        color: expr.color,
        values: result.values,
      });
    }

    return items;
  });

  // Reverse so the top expression in the layer list paints last (highest z-order) on the ECharts canvas.
  const chartSeries = $derived(orderedSeries.slice().reverse());

  const exportStats = $derived.by((): ExportStatItem[] => {
    const items: ExportStatItem[] = [{ label: 'series', value: String(orderedSeries.length) }];
    if (orderedSeries.length === 1) {
      const firstResult = evalResults.get(orderedSeries[0].id);
      if (firstResult && firstResult.ok && firstResult.stats.finiteCount > 0) {
        items.push({ label: 'mean', value: formatScore(firstResult.stats.mean, 'butteraugli') });
        items.push({ label: 'p95', value: formatScore(firstResult.stats.p95, 'butteraugli') });
      }
    }
    items.push({ label: 'frames', value: String(frameCount) });
    return items;
  });

  const exportLegend = $derived.by((): ExportLegendItem[] =>
    orderedSeries.map((entry) => ({ label: entry.label, color: entry.color })),
  );

  function buildExportOptions(): ExportChartCardOptions | null {
    const instance = chartRef?.getChartInstance();
    if (!instance) {
      return null;
    }

    return {
      chart: instance,
      title: tab.title,
      metric: 'butteraugli',
      subtitle: 'Formula',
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

  function clampSidebarWidth(widthPx: number): number {
    const containerWidth = splitBodyEl?.getBoundingClientRect().width ?? 0;
    const maxWidth =
      containerWidth > 0
        ? Math.max(MIN_SIDEBAR_WIDTH_PX, Math.round(containerWidth * MAX_SIDEBAR_WIDTH_RATIO))
        : FALLBACK_MAX_SIDEBAR_WIDTH_PX;
    return Math.max(MIN_SIDEBAR_WIDTH_PX, Math.min(maxWidth, Math.round(widthPx)));
  }

  function handleSidebarGutterPointerDown(event: PointerEvent): void {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    draggingSidebar = true;
    dragPointerId = event.pointerId;
    dragStartX = event.clientX;
    dragStartWidth = sidebarWidth;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }

  function handleSidebarGutterPointerMove(event: PointerEvent): void {
    if (!draggingSidebar || dragPointerId !== event.pointerId) {
      return;
    }

    sidebarWidth = clampSidebarWidth(dragStartWidth + (event.clientX - dragStartX));
  }

  function endSidebarGutterDrag(event: PointerEvent): void {
    if (!draggingSidebar || dragPointerId !== event.pointerId) {
      return;
    }

    const target = event.currentTarget as HTMLElement;
    if (target.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture?.(event.pointerId);
    }

    draggingSidebar = false;
    dragPointerId = null;
  }

  function handleSidebarGutterDoubleClick(): void {
    sidebarWidth = DEFAULT_SIDEBAR_WIDTH_PX;
  }

  function handleSidebarGutterKeydown(event: KeyboardEvent): void {
    const step = 24;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      sidebarWidth = clampSidebarWidth(sidebarWidth - step);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      sidebarWidth = clampSidebarWidth(sidebarWidth + step);
    }
  }

  async function handleApplyHelpPreset(preset: FormulaPreset): Promise<void> {
    const added = onAddExpression({ expression: preset.expression, label: preset.label });
    if (!added) {
      return;
    }

    await sidebarRef?.focusExpression(added.id);
  }
  async function handleApplyToolbarPreset(preset: FormulaPreset): Promise<void> {
    presetsOpen = false;
    await handleApplyHelpPreset(preset);
  }
</script>

<div data-formula-tab-view={tab.id} class="flex min-h-0 min-w-0 flex-1 flex-col">
  <div
    data-formula-toolbar
    class="flex shrink-0 flex-wrap items-center gap-2 border-b border-rule bg-page/50 px-3 py-1.5 text-xs"
  >
    <FormulaHelpPopover presets={formulaContext.presets} {atMaxExpressions} onApplyPreset={handleApplyHelpPreset} />

    {#if editorDetached}
      <button
        type="button"
        data-formula-focus-detached
        onclick={() => onDetachEditor?.()}
        class="inline-flex h-6 items-center gap-1 rounded-md border border-accent/50 bg-accent-soft px-2 text-[11px] font-medium text-accent transition-colors hover:border-accent/80 hover:bg-accent/20"
      >
        <Columns2 size={11} aria-hidden="true" />
        <span>Focus expressions</span>
      </button>
    {:else}
      <Tooltip text={sidebarOpen ? 'Hide expressions panel' : 'Show expressions panel'} side="bottom">
        <button
          type="button"
          data-formula-sidebar-toggle
          aria-label={sidebarOpen ? 'Hide expressions panel' : 'Show expressions panel'}
          aria-expanded={sidebarOpen}
          onclick={() => (sidebarOpen = !sidebarOpen)}
          class="inline-flex size-6 items-center justify-center rounded-md border border-rule bg-panel text-muted transition-colors hover:border-rule-strong hover:text-fg"
        >
          {#if sidebarOpen}
            <PanelLeftClose size={13} aria-hidden="true" />
          {:else}
            <PanelLeftOpen size={13} aria-hidden="true" />
          {/if}
        </button>
      </Tooltip>
    {/if}

    <span data-formula-count-badge class="inline-flex items-center gap-1.5">
      <Badge tone="neutral" mono>
        {#if tab.expressions.length === 0}
          0 expr
        {:else}
          {validCount}/{tab.expressions.length} active
        {/if}
      </Badge>
    </span>

    <button
      type="button"
      data-formula-invert-y
      aria-pressed={tab.invertY}
      onclick={() => onUpdateTab({ invertY: !tab.invertY })}
      class="inline-flex h-6 items-center rounded-md border px-2 text-[11px] font-medium transition-colors {tab.invertY
        ? 'border-accent/60 bg-accent-soft text-accent'
        : 'border-rule bg-panel text-muted hover:border-rule-strong hover:text-fg'}"
    >
      Invert Y
    </button>

    {#if formulaContext.presets.length > 0}
      <div class="relative ml-auto" use:clickOutside={{ enabled: presetsOpen, onClose: () => (presetsOpen = false) }}>
        <button
          type="button"
          data-formula-presets-trigger
          aria-expanded={presetsOpen}
          disabled={atMaxExpressions}
          onclick={() => (presetsOpen = !presetsOpen)}
          class="inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 {presetsOpen
            ? 'border-accent/60 bg-accent-soft text-accent'
            : 'border-rule bg-panel text-muted hover:border-rule-strong hover:text-fg'}"
        >
          <BookOpen size={12} aria-hidden="true" />
          <span>Presets</span>
        </button>

        {#if presetsOpen}
          <div
            data-formula-presets-popover
            class="absolute top-full right-0 z-40 mt-1.5 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-rule-strong bg-raised p-2.5 text-[11px] shadow-xl"
          >
            <div class="mb-2 flex items-center justify-between font-medium text-fg">
              <span>Presets</span>
              <button
                type="button"
                aria-label="Close presets"
                onclick={() => (presetsOpen = false)}
                class="text-hint hover:text-fg"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>

            <div class="flex max-h-64 flex-col gap-1 overflow-y-auto">
              {#each formulaContext.presets as preset (preset.id)}
                <button
                  type="button"
                  data-formula-toolbar-preset={preset.id}
                  disabled={atMaxExpressions}
                  onclick={() => handleApplyToolbarPreset(preset)}
                  class="flex flex-col items-start gap-0.5 rounded border border-rule bg-page/80 px-2 py-1.5 text-left transition-colors hover:border-accent/60 hover:bg-panel disabled:opacity-45"
                >
                  <span class="text-[11px] font-medium text-fg">{preset.label}</span>
                  <code class="font-mono text-[10px] text-accent">{preset.expression}</code>
                  <span class="text-[10px] leading-snug text-muted">{preset.description}</span>
                </button>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    {/if}
  </div>

  <div bind:this={splitBodyEl} class="flex min-h-0 flex-1 flex-col md:flex-row">
    {#if showInlineSidebar}
      <aside
        data-formula-sidebar
        style:width="{sidebarWidth}px"
        class="flex max-w-full shrink-0 flex-col border-b border-rule bg-page/30 max-md:!w-full md:border-b-0"
      >
        <FormulaExprSidebar
          bind:this={sidebarRef}
          {tab}
          {formulaContext}
          {evalResults}
          {onAddExpression}
          {onUpdateExpression}
          {onRemoveExpression}
          {onReorderExpressions}
          {onDetachEditor}
        />
      </aside>

      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div
        role="separator"
        tabindex="0"
        aria-label="Resize expressions panel"
        aria-orientation="vertical"
        aria-valuenow={Math.round(sidebarWidth)}
        aria-valuemin={MIN_SIDEBAR_WIDTH_PX}
        data-formula-sidebar-gutter
        onpointerdown={handleSidebarGutterPointerDown}
        onpointermove={handleSidebarGutterPointerMove}
        onpointerup={endSidebarGutterDrag}
        onpointercancel={endSidebarGutterDrag}
        ondblclick={handleSidebarGutterDoubleClick}
        onkeydown={handleSidebarGutterKeydown}
        class="group hidden w-2 shrink-0 cursor-col-resize items-center justify-center select-none focus-visible:outline-2 focus-visible:outline-accent md:flex"
      >
        <span
          aria-hidden="true"
          class="h-full w-0.5 rounded-full transition-colors {draggingSidebar
            ? 'bg-accent'
            : 'bg-rule group-hover:bg-accent/70'}"
        ></span>
      </div>
    {/if}

    <div class="relative flex min-h-[260px] min-w-0 flex-1 flex-col p-3">
      <MetricChart
        bind:this={chartRef}
        metric="butteraugli"
        series={chartSeries}
        {frameCount}
        {frameOffset}
        {windowStart}
        {windowEnd}
        invertY={tab.invertY}
        {fps}
        outliers={[]}
        sceneShifts={[]}
        outlierMode="raw"
        showShifts={false}
        showReferenceBands={false}
        {wheelZoomEnabled}
        {onRequestFocus}
        decimate={isWasmReady() ? decimateViewport : undefined}
        {onWindowChange}
      />

      {#if chartSeries.length === 0}
        <div
          data-formula-chart-empty
          class="pointer-events-none absolute inset-3 flex items-center justify-center rounded-md bg-well/40 text-center"
        >
          <p class="m-0 rounded border border-rule bg-panel/90 px-3 py-1.5 text-xs text-muted">
            {#if tab.expressions.length === 0}
              {editorDetached
                ? 'Add an expression in the detached editor tab to plot.'
                : 'Add an expression on the left to plot.'}
            {:else}
              Enter a valid visible expression to plot.
            {/if}
          </p>
        </div>
      {/if}
    </div>
  </div>
</div>
