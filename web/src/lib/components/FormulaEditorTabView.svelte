<script lang="ts">
  import { SquareFunction } from '@lucide/svelte';

  import { buildFormulaContext, type FormulaPreset } from '../formulaVars';
  import { MAX_FORMULA_EXPRESSIONS } from '../store/formulaTab';
  import type { FormulaExpression, FormulaTab, WorkspaceDataset } from '../types';
  import Badge from '../ui/Badge.svelte';
  import { evaluateFormulaExpressions } from '../wasm/exprClient';
  import FormulaExprSidebar from './FormulaExprSidebar.svelte';
  import FormulaHelpPopover from './FormulaHelpPopover.svelte';

  interface Props {
    formulaTab: FormulaTab;
    datasets: WorkspaceDataset[];
    frameCount: number;
    frameOffset: number;
    fps: number | null;
    onAddExpression: (initial?: { expression?: string; label?: string }) => FormulaExpression | null;
    onUpdateExpression: (
      exprId: string,
      patch: Partial<Omit<FormulaExpression, 'id'>>,
      recordHistory?: boolean,
    ) => void;
    onRemoveExpression: (exprId: string) => void;
    onReorderExpressions?: (fromIndex: number, toIndex: number) => void;
    onFocusGraphTab?: () => void;
  }

  let {
    formulaTab,
    datasets,
    frameCount,
    frameOffset,
    fps,
    onAddExpression,
    onUpdateExpression,
    onRemoveExpression,
    onReorderExpressions,
    onFocusGraphTab,
  }: Props = $props();

  let sidebarRef: FormulaExprSidebar | undefined = $state();

  const formulaContext = $derived(buildFormulaContext(datasets, fps));
  const atMaxExpressions = $derived(formulaTab.expressions.length >= MAX_FORMULA_EXPRESSIONS);

  const evalResults = $derived(
    evaluateFormulaExpressions({
      expressions: formulaTab.expressions,
      frameCount,
      frameOffset,
      fps,
      variables: formulaContext.variables,
      seriesArrays: formulaContext.seriesArrays,
    }),
  );

  const validCount = $derived.by((): number => {
    let count = 0;
    for (const expr of formulaTab.expressions) {
      const result = evalResults.get(expr.id);
      if (result && result.ok && result.stats.finiteCount > 0) {
        count += 1;
      }
    }
    return count;
  });

  async function handleApplyHelpPreset(preset: FormulaPreset): Promise<void> {
    const added = onAddExpression({ expression: preset.expression, label: preset.label });
    if (!added) {
      return;
    }

    await sidebarRef?.focusExpression(added.id);
  }
</script>

<div data-formula-editor-tab-view={formulaTab.id} class="flex min-h-0 min-w-0 flex-1 flex-col bg-page/30">
  <div
    data-formula-editor-toolbar
    class="flex shrink-0 flex-wrap items-center gap-2 border-b border-rule bg-page/50 px-3 py-1.5 text-xs"
  >
    <FormulaHelpPopover presets={formulaContext.presets} {atMaxExpressions} onApplyPreset={handleApplyHelpPreset} />

    <span data-formula-editor-count-badge class="inline-flex items-center gap-1.5">
      <Badge tone="neutral" mono>
        {#if formulaTab.expressions.length === 0}
          0 expr
        {:else}
          {validCount}/{formulaTab.expressions.length} active
        {/if}
      </Badge>
    </span>

    {#if onFocusGraphTab}
      <button
        type="button"
        data-formula-editor-focus-graph
        onclick={onFocusGraphTab}
        class="ml-auto inline-flex h-6 items-center gap-1 rounded-md border border-rule bg-panel px-2 text-[11px] font-medium text-muted transition-colors hover:border-accent/60 hover:text-accent"
      >
        <SquareFunction size={11} aria-hidden="true" />
        <span>Focus {formulaTab.title}</span>
      </button>
    {/if}
  </div>

  <FormulaExprSidebar
    bind:this={sidebarRef}
    tab={formulaTab}
    {formulaContext}
    {evalResults}
    {onAddExpression}
    {onUpdateExpression}
    {onRemoveExpression}
    {onReorderExpressions}
  />
</div>
