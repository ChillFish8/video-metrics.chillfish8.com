<script lang="ts">
  import { X } from '@lucide/svelte';

  import Banner from '../ui/Banner.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import DropZone from './DropZone.svelte';
  import UsageExamples from './UsageExamples.svelte';

  let {
    error = null,
    onDismissError,
    onFiles,
    onLoadDemo,
    loading = false,
  }: {
    error?: string | null;
    onDismissError?: () => void;
    onFiles: (files: FileList | File[]) => void;
    onLoadDemo?: () => void;
    loading?: boolean;
  } = $props();
</script>

{#snippet dismissError()}
  <IconButton label="Dismiss error" icon={X} size="sm" onclick={onDismissError} />
{/snippet}

<main data-landing-view class="mx-auto flex w-full max-w-6xl flex-col gap-8 px-6 py-12">
  {#if error}
    <Banner tone="error" actions={onDismissError ? dismissError : undefined}>
      {error}
    </Banner>
  {/if}

  <section data-landing-hero class="mx-auto flex max-w-2xl flex-col items-center gap-3 text-center">
    <h1 class="m-0 font-mono text-2xl font-semibold tracking-tight text-fg sm:text-3xl">Video Metrics</h1>
    <p class="m-0 max-w-2xl text-sm leading-relaxed text-muted">
      Inspect FFVship SSIMULACRA2, Butteraugli, and CVVDP JSON metric files with per-frame charts, mini-GOP cadence
      analysis, outlier detection, and compact shareable URLs.
    </p>
  </section>

  <DropZone {onFiles} {onLoadDemo} {loading} />

  <UsageExamples />
</main>
