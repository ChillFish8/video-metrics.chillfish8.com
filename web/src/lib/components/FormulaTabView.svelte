<script lang="ts">
  import { BookOpen, PanelLeftClose, PanelLeftOpen, Plus, Sparkles, SquareFunction, X } from '@lucide/svelte';
  import { tick } from 'svelte';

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
  import { evaluateFormula, type FormulaEvalResult } from '../wasm/exprClient';
  import FormulaExprRow from './FormulaExprRow.svelte';
  import MetricChart from './MetricChart.svelte';

  interface Props {
    tab: FormulaTab;
    datasets: WorkspaceDataset[];
    frameCount: number;
    frameOffset: number;
    windowStart: number;
    windowEnd: number;
    fps: number | null;
    wheelZoomEnabled?: boolean;
    onUpdateTab: (patch: Partial<Omit<FormulaTab, 'id' | 'kind'>>) => void;
    onAddExpression: (initial?: { expression?: string; label?: string }) => FormulaExpression | null;
    onUpdateExpression: (
      exprId: string,
      patch: Partial<Omit<FormulaExpression, 'id'>>,
      recordHistory?: boolean,
    ) => void;
    onRemoveExpression: (exprId: string) => void;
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
    onUpdateTab,
    onAddExpression,
    onUpdateExpression,
    onRemoveExpression,
    onWindowChange,
    onRequestFocus,
  }: Props = $props();

  let chartRef: MetricChart | undefined = $state();
  let sidebarOpen = $state(true);
  let fnHelpOpen = $state(false);
  let presetsMenuOpen = $state(false);
  let focusedExprId = $state<string | null>(null);
  let focusedInputEl: HTMLInputElement | null = null;
  let rowRefs = $state<Record<string, FormulaExprRow | undefined>>({});

  const formulaContext = $derived(buildFormulaContext(datasets, fps));
  const atMaxExpressions = $derived(tab.expressions.length >= MAX_FORMULA_EXPRESSIONS);

  const evalResults = $derived.by((): ReadonlyMap<string, FormulaEvalResult | null> => {
    const map = new Map<string, FormulaEvalResult | null>();
    const wasmReady = isWasmReady();

    for (const expr of tab.expressions) {
      if (expr.expression.trim().length === 0) {
        map.set(expr.id, null);
        continue;
      }

      if (!wasmReady) {
        map.set(expr.id, {
          ok: false,
          error: {
            message: 'Expression engine is still initializing',
            start: 0,
            end: 0,
          },
        });
        continue;
      }

      try {
        const result = evaluateFormula({
          source: expr.expression,
          frameCount,
          frameOffset,
          fps,
          variables: formulaContext.variables,
          seriesArrays: formulaContext.seriesArrays,
        });
        map.set(expr.id, result);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Formula evaluation failed';
        map.set(expr.id, {
          ok: false,
          error: { message, start: 0, end: 0 },
        });
      }
    }

    return map;
  });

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

  const chartSeries = $derived.by((): ChartSeriesInput[] => {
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

  const exportStats = $derived.by((): ExportStatItem[] => {
    const items: ExportStatItem[] = [{ label: 'series', value: String(chartSeries.length) }];
    if (chartSeries.length === 1) {
      const firstResult = evalResults.get(chartSeries[0].id);
      if (firstResult && firstResult.ok && firstResult.stats.finiteCount > 0) {
        items.push({ label: 'mean', value: formatScore(firstResult.stats.mean, 'butteraugli') });
        items.push({ label: 'p95', value: formatScore(firstResult.stats.p95, 'butteraugli') });
      }
    }
    items.push({ label: 'frames', value: String(frameCount) });
    return items;
  });

  const exportLegend = $derived.by((): ExportLegendItem[] =>
    chartSeries.map((entry) => ({ label: entry.label, color: entry.color })),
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

  async function handleAddEmptyExpression(): Promise<void> {
    const added = onAddExpression();
    if (!added) {
      return;
    }

    focusedExprId = added.id;
    await tick();
    rowRefs[added.id]?.focusInput();
  }

  async function handleApplyPreset(preset: FormulaPreset): Promise<void> {
    const added = onAddExpression({ expression: preset.expression, label: preset.label });
    if (!added) {
      return;
    }

    focusedExprId = added.id;
    await tick();
    rowRefs[added.id]?.focusInput();
  }

  function handleFocusRowInput(exprId: string, inputEl: HTMLInputElement): void {
    focusedExprId = exprId;
    focusedInputEl = inputEl;
  }

  async function handleInsertVariable(varName: string): Promise<void> {
    const activeExpr =
      focusedExprId !== null ? (tab.expressions.find((entry) => entry.id === focusedExprId) ?? null) : null;

    if (activeExpr === null) {
      const added = onAddExpression({ expression: varName });
      if (!added) {
        return;
      }

      focusedExprId = added.id;
      await tick();
      rowRefs[added.id]?.focusInput();
      return;
    }

    const inputEl = focusedInputEl;
    const currentValue = activeExpr.expression;
    const start =
      inputEl && inputEl.isConnected ? (inputEl.selectionStart ?? currentValue.length) : currentValue.length;
    const end = inputEl && inputEl.isConnected ? (inputEl.selectionEnd ?? start) : start;
    const nextValue = `${currentValue.slice(0, start)}${varName}${currentValue.slice(end)}`;
    const nextCursor = start + varName.length;

    onUpdateExpression(activeExpr.id, { expression: nextValue }, false);
    await tick();
    if (inputEl && inputEl.isConnected) {
      inputEl.focus();
      inputEl.setSelectionRange?.(nextCursor, nextCursor);
    }
  }

  function handleRemoveRow(exprId: string): void {
    if (focusedExprId === exprId) {
      focusedExprId = null;
      focusedInputEl = null;
    }
    onRemoveExpression(exprId);
  }
</script>

<div data-formula-tab-view={tab.id} class="flex min-h-0 min-w-0 flex-1 flex-col">
  <div
    data-formula-toolbar
    class="flex shrink-0 flex-wrap items-center gap-2 border-b border-rule bg-page/50 px-3 py-1.5 text-xs"
  >
    <Tooltip text={sidebarOpen ? 'Hide expressions panel' : 'Show expressions panel'} side="bottom">
      <button
        type="button"
        data-formula-sidebar-toggle
        aria-label={sidebarOpen ? 'Hide expressions panel' : 'Show expressions panel'}
        aria-expanded={sidebarOpen}
        onclick={() => (sidebarOpen = !sidebarOpen)}
        class="inline-flex size-7 items-center justify-center rounded-md border border-rule bg-panel text-muted transition-colors hover:border-rule-strong hover:text-fg"
      >
        {#if sidebarOpen}
          <PanelLeftClose size={13} aria-hidden="true" />
        {:else}
          <PanelLeftOpen size={13} aria-hidden="true" />
        {/if}
      </button>
    </Tooltip>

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
      <div
        class="relative ml-auto"
        use:clickOutside={{ enabled: presetsMenuOpen, onClose: () => (presetsMenuOpen = false) }}
      >
        <button
          type="button"
          data-formula-presets-trigger
          aria-expanded={presetsMenuOpen}
          disabled={atMaxExpressions}
          onclick={() => (presetsMenuOpen = !presetsMenuOpen)}
          class="inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors disabled:opacity-45 {presetsMenuOpen
            ? 'border-accent/60 bg-accent-soft text-accent'
            : 'border-rule bg-panel text-muted hover:border-rule-strong hover:text-fg'}"
        >
          <Sparkles size={11} aria-hidden="true" />
          <span>Presets</span>
        </button>

        {#if presetsMenuOpen}
          <div
            data-formula-presets-popover
            class="absolute top-full right-0 z-30 mt-1.5 w-72 rounded-lg border border-rule-strong bg-raised p-2 text-xs shadow-xl"
          >
            <div class="mb-1.5 flex items-center justify-between text-[11px] font-medium text-muted">
              <span>Starter Formulas</span>
              <button
                type="button"
                aria-label="Close starter formulas"
                onclick={() => (presetsMenuOpen = false)}
                class="text-hint hover:text-fg"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>

            <div class="flex flex-col gap-1">
              {#each formulaContext.presets as preset (preset.id)}
                <button
                  type="button"
                  data-formula-preset-menu-item={preset.id}
                  disabled={atMaxExpressions}
                  onclick={() => handleApplyPreset(preset)}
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

  <div class="flex min-h-0 flex-1 flex-col md:flex-row">
    {#if sidebarOpen}
      <aside
        data-formula-sidebar
        class="flex w-full shrink-0 flex-col border-b border-rule bg-page/30 md:w-80 md:border-r md:border-b-0"
      >
        <div class="flex items-center justify-between border-b border-rule px-2.5 py-2">
          <span class="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">
            <SquareFunction size={12} aria-hidden="true" class="text-accent" />
            <span>Expressions</span>
          </span>

          <button
            type="button"
            data-formula-add-btn
            disabled={atMaxExpressions}
            onclick={handleAddEmptyExpression}
            class="inline-flex h-6 items-center gap-1 rounded border border-rule-strong bg-panel px-2 text-[11px] font-medium text-fg transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Plus size={11} aria-hidden="true" />
            <span>Add</span>
          </button>
        </div>

        <div class="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
          {#if tab.expressions.length === 0}
            <div
              data-formula-empty-state
              class="flex flex-col items-center gap-2.5 rounded-md border border-dashed border-rule-strong bg-page/50 px-3 py-5 text-center"
            >
              <p class="m-0 text-xs font-medium text-fg">Plot custom metric expressions</p>
              <p class="m-0 text-[11px] leading-relaxed text-muted">
                Combine loaded series, Butteraugli sub-norms, aggregates, and custom composite metrics.
              </p>

              <button
                type="button"
                data-formula-empty-add
                onclick={handleAddEmptyExpression}
                class="inline-flex h-7 items-center gap-1.5 rounded-md border border-accent/60 bg-accent-soft px-3 text-xs font-medium text-accent transition-colors hover:bg-accent/25"
              >
                <Plus size={12} aria-hidden="true" />
                <span>Add expression</span>
              </button>

              {#if formulaContext.presets.length > 0}
                <div class="mt-1 flex w-full flex-col gap-1 border-t border-rule pt-2.5 text-left">
                  <span class="text-[10px] font-medium tracking-wide text-hint uppercase">Starter presets</span>
                  {#each formulaContext.presets as preset (preset.id)}
                    <button
                      type="button"
                      data-formula-preset={preset.id}
                      onclick={() => handleApplyPreset(preset)}
                      class="flex flex-col items-start gap-0.5 rounded border border-rule bg-panel/70 px-2 py-1.5 text-left transition-colors hover:border-accent/60 hover:bg-raised"
                    >
                      <span class="text-[11px] font-medium text-fg">{preset.label}</span>
                      <code class="font-mono text-[10px] text-accent">{preset.expression}</code>
                      <span class="text-[10px] leading-snug text-muted">{preset.description}</span>
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
          {:else}
            {#each tab.expressions as expr, index (expr.id)}
              <FormulaExprRow
                bind:this={rowRefs[expr.id]}
                {expr}
                {index}
                isLast={index === tab.expressions.length - 1}
                isFocused={focusedExprId === expr.id}
                evalResult={evalResults.get(expr.id) ?? null}
                onChangeExpression={(expression) => onUpdateExpression(expr.id, { expression }, false)}
                onChangeLabel={(label) => onUpdateExpression(expr.id, { label }, false)}
                onChangeColor={(color, recordHistory) => onUpdateExpression(expr.id, { color }, recordHistory)}
                onToggleVisible={() => onUpdateExpression(expr.id, { visible: !expr.visible }, true)}
                onRemove={() => handleRemoveRow(expr.id)}
                onAddAfter={handleAddEmptyExpression}
                onFocusInput={(inputEl) => handleFocusRowInput(expr.id, inputEl)}
              />
            {/each}
          {/if}
        </div>

        <div data-formula-var-bar class="shrink-0 border-t border-rule bg-page/70 p-2">
          <div class="mb-1.5 flex items-center justify-between">
            <span class="text-[10px] font-medium tracking-wide text-hint uppercase">Variables</span>

            <div class="relative" use:clickOutside={{ enabled: fnHelpOpen, onClose: () => (fnHelpOpen = false) }}>
              <button
                type="button"
                data-formula-fn-help-trigger
                aria-expanded={fnHelpOpen}
                onclick={() => (fnHelpOpen = !fnHelpOpen)}
                class="inline-flex h-5 items-center gap-1 rounded border px-1.5 font-mono text-[10px] transition-colors {fnHelpOpen
                  ? 'border-accent/60 bg-accent-soft text-accent'
                  : 'border-rule bg-panel text-muted hover:border-rule-strong hover:text-fg'}"
              >
                <BookOpen size={10} aria-hidden="true" />
                <span>f(x)</span>
              </button>

              {#if fnHelpOpen}
                <div
                  data-formula-fn-help-popover
                  class="absolute right-0 bottom-full z-40 mb-1.5 w-72 rounded-lg border border-rule-strong bg-raised p-2.5 text-[11px] shadow-xl"
                >
                  <div class="mb-1.5 flex items-center justify-between font-medium text-fg">
                    <span>Function Reference</span>
                    <button
                      type="button"
                      aria-label="Close function reference"
                      onclick={() => (fnHelpOpen = false)}
                      class="text-hint hover:text-fg"
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>

                  <div class="flex flex-col gap-1.5 text-[10px] leading-relaxed text-muted">
                    <div>
                      <span class="font-medium text-fg">Operators:</span>
                      <code class="ml-1 font-mono text-accent">+ - * / ^ ( )</code>
                    </div>
                    <div>
                      <span class="font-medium text-fg">Conditional:</span>
                      <code class="ml-1 font-mono text-accent">if(a &gt; b, then, else)</code>
                    </div>
                    <div>
                      <span class="font-medium text-fg">Constants:</span>
                      <code class="ml-1 font-mono text-accent">pi, e, tau</code>
                    </div>
                    <div>
                      <span class="font-medium text-fg">Math:</span>
                      <code class="ml-1 font-mono text-accent">
                        min, max, clamp, pow, sqrt, abs, ln, log10, log2, exp, floor, ceil, round, trunc, sin, cos, tan,
                        sign
                      </code>
                    </div>
                    <div>
                      <span class="font-medium text-fg">Aggregates:</span>
                      <code class="ml-1 font-mono text-accent">
                        mean, median, std, min_all, max_all, p1, p5, p95, p99
                      </code>
                    </div>
                  </div>
                </div>
              {/if}
            </div>
          </div>

          <div class="flex flex-wrap gap-1">
            {#each formulaContext.chips as chip (chip.name)}
              <Tooltip text={chip.description} side="top">
                <button
                  type="button"
                  data-formula-var-chip={chip.name}
                  onmousedown={(event) => event.preventDefault()}
                  onclick={() => handleInsertVariable(chip.name)}
                  class="inline-flex h-5 items-center gap-1 rounded border border-rule bg-panel px-1.5 font-mono text-[10px] text-fg transition-colors hover:border-accent/60 hover:text-accent"
                >
                  {#if chip.color}
                    <span class="size-1.5 shrink-0 rounded-full" style:background-color={chip.color}></span>
                  {/if}
                  <span>{chip.name}</span>
                </button>
              </Tooltip>
            {/each}
          </div>
        </div>
      </aside>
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
            {tab.expressions.length === 0
              ? 'Add an expression on the left to plot.'
              : 'Enter a valid visible expression to plot.'}
          </p>
        </div>
      {/if}
    </div>
  </div>
</div>
