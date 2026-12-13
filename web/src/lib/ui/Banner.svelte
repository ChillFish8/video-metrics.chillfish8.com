<script lang="ts">
  import { CircleAlert, Info, TriangleAlert } from '@lucide/svelte';
  import type { Component, Snippet } from 'svelte';

  type BannerTone = 'info' | 'warning' | 'error';

  let { tone = 'info', actions, children }: { tone?: BannerTone; actions?: Snippet; children: Snippet } = $props();

  const STYLES: Record<BannerTone, string> = {
    info: 'border-info/30 bg-info/5 text-fg',
    warning: 'border-warn/30 bg-warn/5 text-warn',
    error: 'border-danger/30 bg-danger/5 text-danger',
  };

  const ICONS: Record<BannerTone, Component> = {
    info: Info,
    warning: TriangleAlert,
    error: CircleAlert,
  };

  const Icon = $derived(ICONS[tone]);
</script>

<div
  data-banner={tone}
  role={tone === 'error' ? 'alert' : 'status'}
  class="flex items-start gap-3 rounded-md border px-4 py-3 text-sm {STYLES[tone]}"
>
  <Icon size={16} class="mt-0.5 shrink-0" aria-hidden="true" />
  <div class="min-w-0 flex-1">{@render children()}</div>

  {#if actions}
    <div class="flex shrink-0 items-center gap-2">{@render actions()}</div>
  {/if}
</div>
