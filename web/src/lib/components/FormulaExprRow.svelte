<script lang="ts">
  import { AlertTriangle, ChevronDown, ChevronUp, Eye, EyeOff, GripVertical, Trash2, X } from '@lucide/svelte';
  import { tick } from 'svelte';

  import { clickOutside } from '../clickOutside';
  import {
    applyAutocompleteCompletion,
    getAutocompleteSuggestions,
    type AutocompleteCandidate,
  } from '../formulaAutocomplete';
  import type { FormulaContext } from '../formulaVars';
  import { formatScore, HIGHLIGHT_PALETTE } from '../metricScale';
  import { buildOklchHueGradient, hexToOklchHue, highlightColorFromHue } from '../oklchColor';
  import type { FormulaExpression } from '../types';
  import Tooltip from '../ui/Tooltip.svelte';
  import type { FormulaEvalResult } from '../wasm/exprClient';

  interface Props {
    expr: FormulaExpression;
    index: number;
    totalCount?: number;
    isLast: boolean;
    isFocused: boolean;
    evalResult: FormulaEvalResult | null;
    formulaContext?: FormulaContext | null;
    canReorder?: boolean;
    isDragging?: boolean;
    dropEdge?: 'before' | 'after' | null;
    onChangeExpression: (expression: string) => void;
    onChangeLabel: (label: string) => void;
    onChangeColor: (color: string, recordHistory?: boolean) => void;
    onToggleVisible: () => void;
    onRemove: () => void;
    onAddAfter: () => void;
    onFocusInput: (inputEl: HTMLInputElement) => void;
    onMoveUp?: () => void;
    onMoveDown?: () => void;
    onDragStartRow?: (event: DragEvent) => void;
    onDragOverRow?: (event: DragEvent) => void;
    onDropRow?: (event: DragEvent) => void;
    onDragEndRow?: () => void;
  }

  let {
    expr,
    index,
    totalCount = 1,
    isLast,
    isFocused,
    evalResult,
    formulaContext = null,
    canReorder = false,
    isDragging = false,
    dropEdge = null,
    onChangeExpression,
    onChangeLabel,
    onChangeColor,
    onToggleVisible,
    onRemove,
    onAddAfter,
    onFocusInput,
    onMoveUp,
    onMoveDown,
    onDragStartRow,
    onDragOverRow,
    onDropRow,
    onDragEndRow,
  }: Props = $props();

  const oklchHueGradient = buildOklchHueGradient();

  let colorPickerOpen = $state(false);
  let exprInputEl: HTMLInputElement | undefined = $state();
  let inputFocused = $state(false);
  let cursorPos = $state(0);
  let inputScrollLeft = $state(0);
  let highlightedIndex = $state(0);
  let dismissedKey = $state<string | null>(null);

  const currentHue = $derived(Math.round(hexToOklchHue(expr.color)));
  const hasError = $derived(evalResult !== null && !evalResult.ok);
  const evalSuccess = $derived(evalResult !== null && evalResult.ok ? evalResult : null);
  const evalError = $derived(evalResult !== null && !evalResult.ok ? evalResult.error : null);

  const autocomplete = $derived.by(() => {
    if (!inputFocused || formulaContext === null) {
      return null;
    }

    const currentKey = `${expr.expression}:${cursorPos}`;
    if (dismissedKey === currentKey) {
      return null;
    }

    return getAutocompleteSuggestions(expr.expression, cursorPos, formulaContext);
  });

  const activeAutocompleteIndex = $derived(
    autocomplete !== null && autocomplete.candidates.length > 0
      ? Math.min(highlightedIndex, autocomplete.candidates.length - 1)
      : 0,
  );

  const errorHighlight = $derived.by(() => {
    if (evalError === null || expr.expression.length === 0) {
      return null;
    }

    const length = expr.expression.length;
    const start = Math.max(0, Math.min(evalError.start, length));
    const end = Math.max(start, Math.min(evalError.end, length));

    if (end > start) {
      return {
        before: expr.expression.slice(0, start),
        invalid: expr.expression.slice(start, end),
        after: expr.expression.slice(end),
      };
    }

    if (start < length) {
      return {
        before: expr.expression.slice(0, start),
        invalid: expr.expression.slice(start, start + 1),
        after: expr.expression.slice(start + 1),
      };
    }

    return {
      before: expr.expression,
      invalid: '\u00A0',
      after: '',
    };
  });

  export function focusInput(): void {
    exprInputEl?.focus();
  }

  function syncCursorFromInput(inputEl: HTMLInputElement): void {
    cursorPos = inputEl.selectionStart ?? inputEl.value.length;
    inputScrollLeft = inputEl.scrollLeft;
  }

  async function acceptAutocompleteCandidate(candidate: AutocompleteCandidate): Promise<void> {
    if (autocomplete === null) {
      return;
    }

    const applied = applyAutocompleteCompletion(expr.expression, autocomplete.token, candidate);
    dismissedKey = null;
    highlightedIndex = 0;
    cursorPos = applied.cursor;
    onChangeExpression(applied.value);

    await tick();
    if (exprInputEl && exprInputEl.isConnected) {
      exprInputEl.focus();
      exprInputEl.setSelectionRange?.(applied.cursor, applied.cursor);
      inputScrollLeft = exprInputEl.scrollLeft;
    }
  }

  function handleHueInput(event: Event): void {
    const hue = Number((event.currentTarget as HTMLInputElement).value);
    if (!Number.isFinite(hue)) {
      return;
    }

    onChangeColor(highlightColorFromHue(hue), false);
  }

  function handleHueChange(event: Event): void {
    const hue = Number((event.currentTarget as HTMLInputElement).value);
    if (!Number.isFinite(hue)) {
      return;
    }

    onChangeColor(highlightColorFromHue(hue), true);
  }

  function handleExprFocus(event: FocusEvent): void {
    const inputEl = event.currentTarget as HTMLInputElement;
    inputFocused = true;
    dismissedKey = null;
    highlightedIndex = 0;
    syncCursorFromInput(inputEl);
    onFocusInput(inputEl);
  }

  function handleExprBlur(): void {
    inputFocused = false;
  }

  function handleExprInput(event: Event): void {
    const inputEl = event.currentTarget as HTMLInputElement;
    dismissedKey = null;
    highlightedIndex = 0;
    syncCursorFromInput(inputEl);
    onChangeExpression(inputEl.value);
  }

  function handleExprKeyup(event: KeyboardEvent): void {
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Escape' ||
      event.key === 'Tab' ||
      event.key === 'Enter'
    ) {
      return;
    }

    syncCursorFromInput(event.currentTarget as HTMLInputElement);
  }

  function handleExprKeydown(event: KeyboardEvent): void {
    if (autocomplete !== null && autocomplete.candidates.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        highlightedIndex = (activeAutocompleteIndex + 1) % autocomplete.candidates.length;
        return;
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault();
        highlightedIndex =
          (activeAutocompleteIndex - 1 + autocomplete.candidates.length) % autocomplete.candidates.length;
        return;
      }

      if (event.key === 'Tab' || event.key === 'Enter') {
        event.preventDefault();
        void acceptAutocompleteCandidate(autocomplete.candidates[activeAutocompleteIndex]);
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        dismissedKey = `${expr.expression}:${cursorPos}`;
        return;
      }
    }

    if (event.altKey && event.key === 'ArrowUp' && canReorder && index > 0 && onMoveUp) {
      event.preventDefault();
      onMoveUp();
      return;
    }

    if (event.altKey && event.key === 'ArrowDown' && canReorder && index < totalCount - 1 && onMoveDown) {
      event.preventDefault();
      onMoveDown();
      return;
    }

    if (event.key === 'Enter' && isLast) {
      event.preventDefault();
      onAddAfter();
    }
  }
</script>

<div
  role="presentation"
  data-formula-row={expr.id}
  data-formula-row-focused={isFocused ? 'true' : 'false'}
  ondragover={canReorder ? onDragOverRow : undefined}
  ondrop={canReorder ? onDropRow : undefined}
  class="relative flex rounded-md border transition-colors {isDragging ? 'opacity-50' : ''} {hasError
    ? 'border-danger/60 bg-page/80'
    : isFocused
      ? 'border-white/20 bg-page/90'
      : 'border-rule bg-page/65 hover:border-rule-strong'}"
>
  {#if dropEdge !== null}
    <span
      data-formula-row-drop-indicator={dropEdge}
      aria-hidden="true"
      class="pointer-events-none absolute inset-x-1 z-20 h-0.5 rounded-full bg-accent shadow-[0_0_6px_rgba(167,139,250,0.65)] {dropEdge ===
      'before'
        ? '-top-1'
        : '-bottom-1'}"
    ></span>
  {/if}

  <div class="flex w-9 shrink-0 flex-col items-center justify-between gap-1.5 border-r border-rule bg-page/70 py-2">
    {#if canReorder}
      <Tooltip text="Drag to reorder layer" side="right">
        <button
          type="button"
          draggable="true"
          data-formula-drag-handle={expr.id}
          aria-label="Drag to reorder expression {index + 1}"
          ondragstart={onDragStartRow}
          ondragend={onDragEndRow}
          class="inline-flex h-4 w-6 cursor-grab items-center justify-center gap-0.5 rounded text-hint transition-colors hover:bg-white/[0.06] hover:text-fg active:cursor-grabbing"
        >
          <GripVertical size={10} aria-hidden="true" />
          <span class="font-mono text-[9px] select-none">{index + 1}</span>
        </button>
      </Tooltip>
    {:else}
      <span class="font-mono text-[10px] text-hint select-none">{index + 1}</span>
    {/if}

    <div class="relative" use:clickOutside={{ enabled: colorPickerOpen, onClose: () => (colorPickerOpen = false) }}>
      <Tooltip text="Expression color" side="right">
        <button
          type="button"
          data-formula-color-trigger={expr.id}
          aria-label="Choose color for expression {index + 1}"
          aria-expanded={colorPickerOpen}
          onclick={() => (colorPickerOpen = !colorPickerOpen)}
          class="size-4 rounded-full border transition-transform hover:scale-110 {colorPickerOpen
            ? 'border-white ring-2 ring-accent/70'
            : 'border-white/30'} {expr.visible ? '' : 'opacity-40'}"
          style:background-color={expr.color}
        ></button>
      </Tooltip>

      {#if colorPickerOpen}
        <div
          data-formula-color-picker={expr.id}
          class="absolute top-0 left-full z-40 ml-2 w-60 rounded-lg border border-rule-strong bg-raised p-2.5 text-xs shadow-xl"
        >
          <div class="mb-2 flex items-center justify-between text-[11px] font-medium text-muted">
            <span>Series Color</span>
            <button
              type="button"
              aria-label="Close color picker"
              onclick={() => (colorPickerOpen = false)}
              class="text-hint hover:text-fg"
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>

          <div class="mb-2 flex items-center gap-2">
            <input
              type="range"
              data-formula-hue-slider={expr.id}
              aria-label="Expression OKLCH hue"
              min={0}
              max={360}
              step={1}
              value={currentHue}
              oninput={handleHueInput}
              onchange={handleHueChange}
              class="oklch-hue-slider h-2.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full border border-white/15"
              style:background={oklchHueGradient}
              style:--thumb-color={expr.color}
            />
            <span class="w-8 shrink-0 text-right font-mono text-[10px] text-muted">{currentHue}°</span>
          </div>

          <div role="group" aria-label="Color presets" class="flex flex-wrap items-center gap-1.5">
            {#each HIGHLIGHT_PALETTE as preset (preset.hex)}
              {@const selected = expr.color.toLowerCase() === preset.hex.toLowerCase()}
              <Tooltip text={preset.name} side="top">
                <button
                  type="button"
                  data-formula-color-preset={preset.name.toLowerCase()}
                  aria-label="Set color {preset.name}"
                  aria-pressed={selected}
                  onclick={() => onChangeColor(preset.hex, true)}
                  class="size-4 rounded-full border transition-transform hover:scale-110 {selected
                    ? 'border-white ring-1 ring-white/70'
                    : 'border-black/40 opacity-85 hover:opacity-100'}"
                  style:background-color={preset.hex}
                ></button>
              </Tooltip>
            {/each}
          </div>
        </div>
      {/if}
    </div>

    <Tooltip text={expr.visible ? 'Hide series' : 'Show series'} side="right">
      <button
        type="button"
        data-formula-visibility={expr.id}
        aria-label={expr.visible ? `Hide expression ${index + 1}` : `Show expression ${index + 1}`}
        aria-pressed={expr.visible}
        onclick={onToggleVisible}
        class="inline-flex size-5 items-center justify-center rounded transition-colors {expr.visible
          ? 'text-muted hover:bg-white/[0.06] hover:text-fg'
          : 'text-hint/60 hover:bg-white/[0.06] hover:text-muted'}"
      >
        {#if expr.visible}
          <Eye size={12} aria-hidden="true" />
        {:else}
          <EyeOff size={12} aria-hidden="true" />
        {/if}
      </button>
    </Tooltip>
  </div>

  <div class="flex min-w-0 flex-1 flex-col gap-1.5 p-2">
    <div class="flex items-center gap-1.5">
      <input
        type="text"
        data-formula-label-input={expr.id}
        aria-label="Label for expression {index + 1}"
        placeholder="f{index + 1}"
        value={expr.label}
        oninput={(event) => onChangeLabel((event.currentTarget as HTMLInputElement).value)}
        class="h-5 min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 text-[11px] font-medium text-muted outline-none placeholder:text-hint/70 hover:border-rule focus:border-white/20 focus:bg-well focus:text-fg focus:outline-none"
      />

      {#if canReorder && totalCount > 1}
        <Tooltip text="Move layer up" side="top">
          <button
            type="button"
            data-formula-move-up={expr.id}
            aria-label="Move expression {index + 1} up"
            disabled={index === 0}
            onclick={onMoveUp}
            class="inline-flex size-5 shrink-0 items-center justify-center rounded text-hint transition-colors hover:bg-white/[0.06] hover:text-fg disabled:cursor-not-allowed disabled:opacity-30"
          >
            <ChevronUp size={12} aria-hidden="true" />
          </button>
        </Tooltip>

        <Tooltip text="Move layer down" side="top">
          <button
            type="button"
            data-formula-move-down={expr.id}
            aria-label="Move expression {index + 1} down"
            disabled={isLast}
            onclick={onMoveDown}
            class="inline-flex size-5 shrink-0 items-center justify-center rounded text-hint transition-colors hover:bg-white/[0.06] hover:text-fg disabled:cursor-not-allowed disabled:opacity-30"
          >
            <ChevronDown size={12} aria-hidden="true" />
          </button>
        </Tooltip>
      {/if}

      <Tooltip text="Remove expression" side="top">
        <button
          type="button"
          data-formula-delete={expr.id}
          aria-label="Remove expression {index + 1}"
          onclick={onRemove}
          class="inline-flex size-5 shrink-0 items-center justify-center rounded text-hint transition-colors hover:bg-white/[0.06] hover:text-danger"
        >
          <Trash2 size={12} aria-hidden="true" />
        </button>
      </Tooltip>
    </div>

    <div class="relative">
      <div
        class="relative h-7 w-full overflow-hidden rounded border bg-well transition-colors {hasError
          ? 'border-danger/70 focus-within:border-danger'
          : 'border-rule-strong focus-within:border-white/20'}"
      >
        {#if errorHighlight !== null}
          <div
            aria-hidden="true"
            data-expr-error-backdrop={expr.id}
            class="pointer-events-none absolute inset-0 flex items-center overflow-hidden px-2 font-mono text-xs whitespace-pre select-none"
          >
            <span style:transform="translateX({-inputScrollLeft}px)" class="inline-block">
              <span class="text-transparent">{errorHighlight.before}</span><mark
                data-expr-error-highlight
                class="rounded-[2px] bg-danger/25 text-transparent underline decoration-danger decoration-wavy decoration-1 underline-offset-2"
              >
                {errorHighlight.invalid}
              </mark><span class="text-transparent">{errorHighlight.after}</span>
            </span>
          </div>
        {/if}

        <input
          bind:this={exprInputEl}
          type="text"
          role="combobox"
          spellcheck="false"
          autocomplete="off"
          data-formula-input={expr.id}
          aria-label="Formula expression {index + 1}"
          aria-autocomplete="list"
          aria-expanded={autocomplete !== null}
          aria-controls={autocomplete !== null ? `formula-ac-${expr.id}` : undefined}
          placeholder="e.g. max(butter.3norm, butter.qnorm * 0.85)"
          value={expr.expression}
          onfocus={handleExprFocus}
          onblur={handleExprBlur}
          oninput={handleExprInput}
          onclick={(event) => syncCursorFromInput(event.currentTarget as HTMLInputElement)}
          onkeyup={handleExprKeyup}
          onscroll={(event) => (inputScrollLeft = (event.currentTarget as HTMLInputElement).scrollLeft)}
          onkeydown={handleExprKeydown}
          class="relative z-10 h-full w-full bg-transparent px-2 font-mono text-xs text-fg placeholder:text-hint/70 focus:outline-none"
        />
      </div>

      {#if autocomplete !== null && autocomplete.candidates.length > 0}
        <div
          id="formula-ac-{expr.id}"
          role="listbox"
          data-formula-autocomplete={expr.id}
          aria-label="Formula completions"
          class="absolute top-full right-0 left-0 z-40 mt-1 max-h-48 overflow-y-auto rounded-md border border-rule-strong bg-raised p-1 shadow-xl"
        >
          {#each autocomplete.candidates as candidate, candidateIdx (candidate.name)}
            {@const selected = candidateIdx === activeAutocompleteIndex}
            <button
              type="button"
              role="option"
              aria-selected={selected}
              data-formula-autocomplete-option={candidate.name}
              onmousedown={(event) => event.preventDefault()}
              onmouseenter={() => (highlightedIndex = candidateIdx)}
              onclick={() => acceptAutocompleteCandidate(candidate)}
              class="flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left text-[11px] transition-colors {selected
                ? 'bg-accent-soft text-fg'
                : 'text-muted hover:bg-white/[0.05] hover:text-fg'}"
            >
              <span class="flex min-w-0 items-center gap-1.5">
                {#if candidate.color}
                  <span class="size-1.5 shrink-0 rounded-full" style:background-color={candidate.color}></span>
                {/if}
                <span class="truncate font-mono font-medium {selected ? 'text-accent' : 'text-fg'}">
                  {candidate.name}
                </span>
                <span
                  class="shrink-0 rounded border border-rule bg-page/80 px-1 py-px font-mono text-[9px] text-hint uppercase"
                >
                  {candidate.kind}
                </span>
              </span>
              <span class="max-w-[46%] shrink-0 truncate font-mono text-[10px] text-hint">
                {candidate.detail}
              </span>
            </button>
          {/each}
        </div>
      {/if}
    </div>

    {#if evalError !== null}
      <p data-formula-error={expr.id} class="m-0 font-mono text-[10px] leading-snug text-danger">
        col {evalError.start + 1}: {evalError.message}
      </p>
    {:else if evalSuccess !== null}
      <div class="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-data text-[10px] text-muted">
        {#if evalSuccess.stats.finiteCount > 0}
          <span data-formula-stats={expr.id} class="inline-flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span>
              <span class="text-hint">mean</span>
              <span class="text-fg">{formatScore(evalSuccess.stats.mean, 'butteraugli')}</span>
            </span>
            <span>
              <span class="text-fg">{formatScore(evalSuccess.stats.min, 'butteraugli')}</span>
              <span class="mx-0.5 font-sans text-[9px] text-hint uppercase">to</span>
              <span class="text-fg">{formatScore(evalSuccess.stats.max, 'butteraugli')}</span>
            </span>
            <span>
              <span class="text-hint">p95</span>
              <span class="text-fg">{formatScore(evalSuccess.stats.p95, 'butteraugli')}</span>
            </span>
          </span>
        {:else if evalSuccess.stats.frameCount === 0}
          <span class="text-hint">No frames loaded</span>
        {:else}
          <span class="text-warn">All frames NaN</span>
        {/if}

        {#if evalSuccess.warning !== null || evalSuccess.stats.missingCount > 0}
          <span
            data-formula-warning={expr.id}
            class="inline-flex items-center gap-1 rounded border border-warn/40 bg-warn/10 px-1.5 py-0.5 font-sans text-[10px] text-warn"
          >
            <AlertTriangle size={10} aria-hidden="true" class="shrink-0" />
            {#if evalSuccess.warning !== null}
              <span>{evalSuccess.warning}</span>
            {/if}
            {#if evalSuccess.stats.missingCount > 0}
              <span class="font-mono">{evalSuccess.stats.missingCount} NaN</span>
            {/if}
          </span>
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .oklch-hue-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 12px;
    height: 12px;
    border-radius: 9999px;
    background: var(--thumb-color, #fbbf24);
    border: 2px solid #ffffff;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
    cursor: pointer;
  }

  .oklch-hue-slider::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border-radius: 9999px;
    background: var(--thumb-color, #fbbf24);
    border: 2px solid #ffffff;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
    cursor: pointer;
  }
</style>
