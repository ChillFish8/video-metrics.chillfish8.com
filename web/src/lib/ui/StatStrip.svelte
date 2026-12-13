<script lang="ts">
  import type { Snippet } from 'svelte';

  let { minTileWidth = '11rem', children }: { minTileWidth?: string; children: Snippet } = $props();
</script>

<div
  data-stat-strip
  class="grid gap-px overflow-hidden rounded-lg border border-rule bg-rule"
  style:grid-template-columns={`repeat(auto-fit, minmax(${minTileWidth}, 1fr))`}
>
  {@render children()}
</div>
