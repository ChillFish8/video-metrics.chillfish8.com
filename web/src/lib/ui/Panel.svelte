<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    title,
    meta,
    header,
    actions,
    selected = false,
    flush = false,
    class: className = '',
    children,
  }: {
    title?: string;
    meta?: string;
    header?: Snippet;
    actions?: Snippet;
    selected?: boolean;
    flush?: boolean;
    class?: string;
    children: Snippet;
  } = $props();

  const hasHeader = $derived(Boolean(title) || Boolean(meta) || header != null || actions != null);
  const border = $derived(selected ? 'border-accent/60' : 'border-rule');
</script>

<section data-panel class="flex min-w-0 flex-col rounded-lg border bg-panel {border} {className}">
  {#if hasHeader}
    <header class="flex min-h-14 flex-wrap items-center gap-3 border-b border-rule px-5 py-3">
      {#if header}
        {@render header()}
      {:else}
        {#if title}
          <h2 data-panel-title class="m-0 text-sm font-semibold text-fg">{title}</h2>
        {/if}

        {#if meta}
          <span class="font-mono text-xs text-hint">{meta}</span>
        {/if}
      {/if}

      {#if actions}
        <div class="ml-auto flex flex-wrap items-center justify-end gap-2">{@render actions()}</div>
      {/if}
    </header>
  {/if}

  <div class="min-h-0 flex-1 {flush ? '' : 'px-5 py-4'}">
    {@render children()}
  </div>
</section>
