<script lang="ts">
  import type { Snippet } from 'svelte';

  type NoteTone = 'hint' | 'ok' | 'warn' | 'danger';

  let {
    label,
    value,
    unit,
    note,
    noteTone = 'hint',
    compact = false,
    children,
  }: {
    label: string;
    value: string;
    unit?: string;
    note?: string | Snippet;
    noteTone?: NoteTone;
    compact?: boolean;
    children?: Snippet;
  } = $props();

  const NOTE_TONES: Record<NoteTone, string> = {
    hint: 'text-hint',
    ok: 'text-ok',
    warn: 'text-warn',
    danger: 'text-danger',
  };
</script>

<div data-stat={label} class="flex min-w-0 flex-col bg-panel {compact ? 'gap-1 px-3.5 py-2.5' : 'gap-2 px-5 py-4'}">
  <span class="{compact ? 'text-xs' : 'text-sm'} text-muted">{label}</span>

  <span class="font-data {compact ? 'text-lg font-medium' : 'text-2xl'} text-fg">
    {value}
    {#if unit}
      <span class="ml-1 {compact ? 'text-xs' : 'text-sm'} text-hint">{unit}</span>
    {/if}
  </span>

  {@render children?.()}

  {#if typeof note === 'string'}
    <span class="font-data text-xs {NOTE_TONES[noteTone]}">{note}</span>
  {:else if note}
    <span class="font-data text-xs {NOTE_TONES[noteTone]}">{@render note()}</span>
  {/if}
</div>
