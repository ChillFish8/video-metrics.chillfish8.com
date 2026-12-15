<script lang="ts">
  import { Columns2, Plus, SquareFunction } from '@lucide/svelte';
  import { tick } from 'svelte';
  import { flip } from 'svelte/animate';
  import { cubicOut } from 'svelte/easing';

  import type { FormulaContext, FormulaPreset } from '../formulaVars';
  import { MAX_FORMULA_EXPRESSIONS } from '../store/formulaTab';
  import type { FormulaExpression, FormulaTab } from '../types';
  import Tooltip from '../ui/Tooltip.svelte';
  import type { FormulaEvalResult } from '../wasm/exprClient';
  import FormulaExprRow from './FormulaExprRow.svelte';

  const FORMULA_EXPR_DRAG_MIME = 'application/x-video-metrics-formula-expr';
  const DRAG_FLIP_DURATION_MS = 180;
  const DRAG_SWAP_COOLDOWN_MS = 200;

  interface Props {
    tab: FormulaTab;
    formulaContext: FormulaContext;
    evalResults: ReadonlyMap<string, FormulaEvalResult | null>;
    onAddExpression: (initial?: { expression?: string; label?: string }) => FormulaExpression | null;
    onUpdateExpression: (
      exprId: string,
      patch: Partial<Omit<FormulaExpression, 'id'>>,
      recordHistory?: boolean,
    ) => void;
    onRemoveExpression: (exprId: string) => void;
    onReorderExpressions?: (fromIndex: number, toIndex: number) => void;
    onDetachEditor?: () => void;
  }

  let {
    tab,
    formulaContext,
    evalResults,
    onAddExpression,
    onUpdateExpression,
    onRemoveExpression,
    onReorderExpressions,
    onDetachEditor,
  }: Props = $props();

  let focusedExprId = $state<string | null>(null);
  let focusedInputEl: HTMLInputElement | null = null;
  let rowRefs = $state<Record<string, FormulaExprRow | undefined>>({});
  let draggedExprId = $state<string | null>(null);
  let dragOriginIndex = $state<number | null>(null);
  let previewTargetIndex = $state<number | null>(null);
  let lastDisplacedExprId: string | null = null;
  let lastSwapAt = 0;

  const atMaxExpressions = $derived(tab.expressions.length >= MAX_FORMULA_EXPRESSIONS);
  const canReorder = $derived(onReorderExpressions !== undefined && tab.expressions.length > 1);

  const displayedExpressions = $derived.by(() => {
    if (draggedExprId === null || previewTargetIndex === null) {
      return tab.expressions;
    }

    const fromIndex = tab.expressions.findIndex((entry) => entry.id === draggedExprId);
    if (fromIndex === -1) {
      return tab.expressions;
    }

    const clampedTarget = Math.max(0, Math.min(previewTargetIndex, tab.expressions.length - 1));
    if (fromIndex === clampedTarget) {
      return tab.expressions;
    }

    const next = [...tab.expressions];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(clampedTarget, 0, moved);
    return next;
  });

  export async function focusExpression(exprId: string): Promise<void> {
    focusedExprId = exprId;
    await tick();
    rowRefs[exprId]?.focusInput();
  }

  async function handleAddEmptyExpression(): Promise<void> {
    const added = onAddExpression();
    if (!added) {
      return;
    }

    await focusExpression(added.id);
  }

  async function handleApplyPreset(preset: FormulaPreset): Promise<void> {
    const added = onAddExpression({ expression: preset.expression, label: preset.label });
    if (!added) {
      return;
    }

    await focusExpression(added.id);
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

      await focusExpression(added.id);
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

  function clearDragState(): void {
    draggedExprId = null;
    dragOriginIndex = null;
    previewTargetIndex = null;
    lastDisplacedExprId = null;
    lastSwapAt = 0;
  }

  function handleRowDragStart(event: DragEvent, exprId: string, index: number): void {
    draggedExprId = exprId;
    dragOriginIndex = index;
    previewTargetIndex = index;
    lastDisplacedExprId = null;
    lastSwapAt = 0;

    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(FORMULA_EXPR_DRAG_MIME, String(index));
    }
  }

  function handleRowDragOver(event: DragEvent, targetExprId: string, targetIndex: number): void {
    if (draggedExprId === null) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (targetExprId === draggedExprId || previewTargetIndex === targetIndex) {
      return;
    }

    const now = performance.now();
    if (lastDisplacedExprId === targetExprId && now - lastSwapAt < DRAG_SWAP_COOLDOWN_MS) {
      return;
    }

    previewTargetIndex = targetIndex;
    lastDisplacedExprId = targetExprId;
    lastSwapAt = now;
  }

  function commitDragReorder(event: DragEvent, fallbackTargetIndex: number | null): void {
    const rawIndex = event.dataTransfer?.getData(FORMULA_EXPR_DRAG_MIME);
    const parsedFrom = rawIndex ? Number.parseInt(rawIndex, 10) : Number.NaN;
    const fromIndex = Number.isInteger(parsedFrom) ? parsedFrom : dragOriginIndex;

    if (fromIndex !== null && onReorderExpressions) {
      const toIndex =
        previewTargetIndex !== null && previewTargetIndex !== fromIndex
          ? previewTargetIndex
          : (fallbackTargetIndex ?? fromIndex);
      if (toIndex !== fromIndex) {
        onReorderExpressions(fromIndex, toIndex);
      }
    }

    clearDragState();
  }

  function handleRowDrop(event: DragEvent, targetIndex: number): void {
    event.preventDefault();
    event.stopPropagation();
    commitDragReorder(event, targetIndex);
  }

  function handleListDragOver(event: DragEvent): void {
    if (draggedExprId === null) {
      return;
    }

    event.preventDefault();
  }

  function handleListDrop(event: DragEvent): void {
    if (draggedExprId === null) {
      return;
    }

    event.preventDefault();
    commitDragReorder(event, null);
  }
</script>

<div class="flex min-h-0 min-w-0 flex-1 flex-col">
  <div class="flex items-center justify-between gap-2 border-b border-rule px-2.5 py-2">
    <span class="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">
      <SquareFunction size={12} aria-hidden="true" class="text-accent" />
      <span>Expressions</span>
    </span>

    <div class="flex items-center gap-1.5">
      {#if onDetachEditor}
        <Tooltip text="Split expressions into separate tab" side="bottom">
          <button
            type="button"
            data-formula-detach-btn
            aria-label="Split expressions into separate tab"
            onclick={onDetachEditor}
            class="inline-flex size-6 items-center justify-center rounded border border-rule bg-panel text-muted transition-colors hover:border-accent/60 hover:text-accent"
          >
            <Columns2 size={12} aria-hidden="true" />
          </button>
        </Tooltip>
      {/if}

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
  </div>

  <div
    role="presentation"
    ondragover={handleListDragOver}
    ondrop={handleListDrop}
    class="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2"
  >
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
      {#each displayedExpressions as expr, index (expr.id)}
        <div animate:flip={{ duration: DRAG_FLIP_DURATION_MS, easing: cubicOut }}>
          <FormulaExprRow
            bind:this={rowRefs[expr.id]}
            {expr}
            {index}
            totalCount={displayedExpressions.length}
            isLast={index === displayedExpressions.length - 1}
            isFocused={focusedExprId === expr.id}
            evalResult={evalResults.get(expr.id) ?? null}
            {formulaContext}
            {canReorder}
            isDragging={draggedExprId === expr.id}
            onChangeExpression={(expression) => onUpdateExpression(expr.id, { expression }, false)}
            onChangeLabel={(label) => onUpdateExpression(expr.id, { label }, false)}
            onChangeColor={(color, recordHistory) => onUpdateExpression(expr.id, { color }, recordHistory)}
            onToggleVisible={() => onUpdateExpression(expr.id, { visible: !expr.visible }, true)}
            onRemove={() => handleRemoveRow(expr.id)}
            onAddAfter={handleAddEmptyExpression}
            onFocusInput={(inputEl) => handleFocusRowInput(expr.id, inputEl)}
            onMoveUp={onReorderExpressions ? () => onReorderExpressions(index, index - 1) : undefined}
            onMoveDown={onReorderExpressions ? () => onReorderExpressions(index, index + 1) : undefined}
            onDragStartRow={(event) => handleRowDragStart(event, expr.id, index)}
            onDragOverRow={(event) => handleRowDragOver(event, expr.id, index)}
            onDropRow={(event) => handleRowDrop(event, index)}
            onDragEndRow={clearDragState}
          />
        </div>
      {/each}
    {/if}
  </div>

  <div data-formula-var-bar class="shrink-0 border-t border-rule bg-page/70 p-2">
    <div class="mb-1.5 flex items-center justify-between">
      <span class="text-[10px] font-medium tracking-wide text-hint uppercase">Variables</span>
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
</div>
