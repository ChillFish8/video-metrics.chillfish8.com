<script lang="ts">
  import { Tooltip as BitsTooltip } from 'bits-ui';
  import type { Snippet } from 'svelte';

  type Side = 'top' | 'bottom' | 'left' | 'right';

  type TriggerProps =
    { children: Snippet; child?: never } | { child: Snippet<[{ props: Record<string, unknown> }]>; children?: never };

  let { text, side = 'top', children, child: trigger }: { text: string; side?: Side } & TriggerProps = $props();
</script>

<BitsTooltip.Provider delayDuration={300}>
  <BitsTooltip.Root>
    <BitsTooltip.Trigger>
      {#snippet child({ props })}
        {#if trigger}
          {@render trigger({ props })}
        {:else}
          <span {...props} class="inline-flex">{@render children?.()}</span>
        {/if}
      {/snippet}
    </BitsTooltip.Trigger>

    <BitsTooltip.Portal>
      <BitsTooltip.Content
        {side}
        sideOffset={6}
        class="z-50 max-w-xs rounded-md border border-rule-strong bg-raised px-2.5 py-1.5 text-xs text-fg shadow-lg"
      >
        {text}
      </BitsTooltip.Content>
    </BitsTooltip.Portal>
  </BitsTooltip.Root>
</BitsTooltip.Provider>
