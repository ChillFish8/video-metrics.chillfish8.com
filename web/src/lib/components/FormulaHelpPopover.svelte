<script lang="ts">
  import { HelpCircle, X } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';
  import type { FormulaPreset } from '../formulaVars';

  interface Props {
    presets?: readonly FormulaPreset[];
    atMaxExpressions?: boolean;
    onApplyPreset?: (preset: FormulaPreset) => void;
  }

  let { presets = [], atMaxExpressions = false, onApplyPreset }: Props = $props();

  let open = $state(false);

  function handleApplyPreset(preset: FormulaPreset): void {
    onApplyPreset?.(preset);
    open = false;
  }
</script>

<div class="relative" use:clickOutside={{ enabled: open, onClose: () => (open = false) }}>
  <button
    type="button"
    data-formula-fn-help-trigger
    aria-expanded={open}
    onclick={() => (open = !open)}
    class="inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors {open
      ? 'border-accent/60 bg-accent-soft text-accent'
      : 'border-rule bg-panel text-muted hover:border-rule-strong hover:text-fg'}"
  >
    <HelpCircle size={12} aria-hidden="true" />
    <span>Formula Help</span>
  </button>

  {#if open}
    <div
      data-formula-fn-help-popover
      class="absolute top-full left-0 z-40 mt-1.5 max-h-[82vh] w-[38rem] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border border-rule-strong bg-raised p-3 text-[11px] shadow-xl"
    >
      <div class="mb-2 flex items-center justify-between font-medium text-fg">
        <span>Formula Reference</span>
        <button
          type="button"
          aria-label="Close formula reference"
          onclick={() => (open = false)}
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
            min, max, clamp, rescale, pow, sqrt, abs, ln, log10, log2, exp, floor, ceil, round, trunc, sin, cos, tan,
            sign
          </code>
        </div>
        <div>
          <span class="font-medium text-fg">Normalize:</span>
          <code class="ml-1 font-mono text-accent">rescale(x), rescale(x, lo, hi)</code>
        </div>
        <div>
          <span class="font-medium text-fg">Aggregates:</span>
          <code class="ml-1 font-mono text-accent">mean, median, std, min_all, max_all, p1, p5, p95, p99</code>
        </div>
      </div>

      {#if presets.length > 0 && onApplyPreset}
        <div class="mt-2.5 flex flex-col gap-1 border-t border-rule pt-2">
          <span class="text-[10px] font-medium tracking-wide text-hint uppercase">Starter Formulas</span>
          <div class="flex flex-col gap-1">
            {#each presets as preset (preset.id)}
              <button
                type="button"
                data-formula-help-preset={preset.id}
                disabled={atMaxExpressions}
                onclick={() => handleApplyPreset(preset)}
                class="flex flex-col items-start gap-0.5 rounded border border-rule bg-page/80 px-2 py-1 text-left transition-colors hover:border-accent/60 hover:bg-panel disabled:opacity-45"
              >
                <span class="text-[11px] font-medium text-fg">{preset.label}</span>
                <code class="font-mono text-[10px] text-accent">{preset.expression}</code>
              </button>
            {/each}
          </div>
        </div>
      {/if}
    </div>
  {/if}
</div>
