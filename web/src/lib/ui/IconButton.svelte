<script lang="ts">
  import type { Component } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';

  let {
    label,
    icon,
    size = 'md',
    class: className = '',
    ...rest
  }: HTMLButtonAttributes & { label: string; icon: Component; size?: 'sm' | 'md' } = $props();

  const Icon = $derived(icon);
  const box = $derived(size === 'sm' ? 'size-7' : 'size-9');
</script>

<button
  type="button"
  aria-label={label}
  title={label}
  class="inline-flex shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:not-disabled:bg-white/[0.06] hover:not-disabled:text-fg active:not-disabled:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 {box} {className}"
  {...rest}
>
  <Icon size={size === 'sm' ? 14 : 16} aria-hidden="true" />
</button>
