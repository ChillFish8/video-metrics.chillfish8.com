<script lang="ts" module>
  export const TOAST_VISIBLE_MS = 5000;
</script>

<script lang="ts">
  import { CheckCircle2, CircleAlert, Info, X } from '@lucide/svelte';
  import type { Component } from 'svelte';

  import { toast, type ToastTone } from '../toast.svelte';
  import IconButton from '../ui/IconButton.svelte';

  let visible = $state(false);
  let seenSeq = toast.seq;

  const BORDERS: Record<ToastTone, string> = {
    info: 'border-rule-strong',
    ok: 'border-ok/40',
    error: 'border-danger/40',
  };

  const ICON_COLORS: Record<ToastTone, string> = {
    info: 'text-info',
    ok: 'text-ok',
    error: 'text-danger',
  };

  const ICONS: Record<ToastTone, Component> = {
    info: Info,
    ok: CheckCircle2,
    error: CircleAlert,
  };

  const Icon = $derived(ICONS[toast.tone]);

  $effect(() => {
    if (toast.seq === seenSeq || toast.message === null) return;

    seenSeq = toast.seq;
    visible = true;
    const timer = setTimeout(() => {
      visible = false;
    }, TOAST_VISIBLE_MS);

    return () => clearTimeout(timer);
  });
</script>

{#if visible && toast.message !== null}
  <div class="pointer-events-none fixed right-4 bottom-4 z-50 flex max-w-[calc(100vw-2rem)] justify-end">
    <div
      data-toast={toast.tone}
      role={toast.tone === 'error' ? 'alert' : 'status'}
      class="pointer-events-auto flex w-96 max-w-full items-start gap-3 rounded-lg border bg-raised py-3 pr-2 pl-4 text-sm text-fg shadow-xl {BORDERS[
        toast.tone
      ]}"
    >
      <Icon size={16} class="mt-0.5 shrink-0 {ICON_COLORS[toast.tone]}" aria-hidden="true" />
      <p class="m-0 min-w-0 flex-1 break-words">{toast.message}</p>
      <IconButton label="Dismiss" icon={X} size="sm" onclick={() => (visible = false)} />
    </div>
  </div>
{/if}
