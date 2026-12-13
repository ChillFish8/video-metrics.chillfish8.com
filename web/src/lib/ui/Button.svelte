<script lang="ts">
  import { ArrowRight, LoaderCircle } from '@lucide/svelte';
  import type { Component, Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';

  type Variant = 'primary' | 'outline' | 'ghost' | 'danger' | 'link';
  type Size = 'sm' | 'md';

  let {
    variant = 'outline',
    size = 'md',
    icon,
    busy = false,
    type = 'button',
    disabled = false,
    class: className = '',
    children,
    ...rest
  }: HTMLButtonAttributes & {
    variant?: Variant;
    size?: Size;
    icon?: Component;
    busy?: boolean;
    children?: Snippet;
  } = $props();

  const VARIANTS: Record<Variant, string> = {
    primary:
      'border-transparent bg-accent text-on-accent hover:not-disabled:bg-accent-strong active:not-disabled:brightness-90',
    outline:
      'border-rule-strong text-fg hover:not-disabled:border-white/25 hover:not-disabled:bg-white/[0.06] active:not-disabled:bg-white/[0.12]',
    ghost:
      'border-transparent text-muted hover:not-disabled:bg-white/[0.06] hover:not-disabled:text-fg active:not-disabled:bg-white/[0.12]',
    danger: 'border-danger/50 text-danger hover:not-disabled:bg-danger/10 active:not-disabled:bg-danger/20',
    link: 'border-transparent text-accent hover:text-accent-strong active:text-accent',
  };

  const SIZES: Record<Size, string> = {
    sm: 'h-7 gap-1.5 text-xs',
    md: 'h-9 gap-2 text-sm',
  };

  const PADDING: Record<Size, string> = {
    sm: 'px-2.5',
    md: 'px-3.5',
  };

  const padding = $derived(variant === 'link' ? 'px-0' : PADDING[size]);
  const cursor = $derived(busy && !disabled ? 'cursor-pointer' : '');
  const iconSize = $derived(size === 'sm' ? 14 : 16);

  const classes = $derived(
    `inline-flex shrink-0 items-center justify-center rounded-md border font-medium whitespace-nowrap transition-[color,background-color,border-color,filter,transform] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:not-disabled:translate-y-px disabled:opacity-50 ${VARIANTS[variant]} ${SIZES[size]} ${padding} ${cursor} ${className}`,
  );
</script>

<button {type} disabled={disabled || busy} aria-busy={busy || undefined} class={classes} {...rest}>
  {#if busy}
    <LoaderCircle size={iconSize} class="animate-spin" aria-hidden="true" />
  {:else if icon}
    {@const Icon = icon}
    <Icon size={iconSize} aria-hidden="true" />
  {/if}

  {@render children?.()}

  {#if variant === 'link'}
    <ArrowRight size={iconSize - 2} aria-hidden="true" />
  {/if}
</button>
