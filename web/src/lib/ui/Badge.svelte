<script lang="ts">
  import type { Snippet } from 'svelte';

  import type { Tone } from './types';

  let {
    tone = 'neutral',
    mono = false,
    title,
    children,
    ...rest
  }: { tone?: Tone; mono?: boolean; title?: string; children: Snippet } & Record<
    `data-${string}` | `aria-${string}`,
    string | boolean | undefined
  > = $props();

  const TONES: Record<Tone, string> = {
    neutral: 'border border-transparent bg-white/5 text-muted',
    ok: 'border border-transparent bg-ok/10 text-ok',
    warn: 'border border-transparent bg-warn/10 text-warn',
    danger: 'border border-transparent bg-danger/10 text-danger',
    info: 'border border-transparent bg-info/10 text-info',
    accent: 'border border-accent/40 text-accent',
  };
</script>

<span
  {...rest}
  data-badge={tone}
  {title}
  class="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap {TONES[
    tone
  ]} {mono ? 'font-mono' : ''}"
>
  {@render children()}
</span>
