<script lang="ts">
  import { FileJson, Upload } from '@lucide/svelte';

  import { generateSampleFiles } from '../sampleData';
  import Button from '../ui/Button.svelte';

  let {
    onFiles,
    onLoadDemo,
    loading = false,
  }: {
    onFiles: (files: FileList | File[]) => void;
    onLoadDemo?: () => void;
    loading?: boolean;
  } = $props();

  let fileInput: HTMLInputElement | undefined = $state();
  let dragDepth = $state(0);

  const isDragging = $derived(dragDepth > 0);

  function openPicker(): void {
    if (loading) return;
    fileInput?.click();
  }

  function handleFileChange(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      onFiles(input.files);
    }
    input.value = '';
  }

  function handleDragEnter(event: DragEvent): void {
    event.preventDefault();
    dragDepth += 1;
  }

  function handleDragOver(event: DragEvent): void {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
  }

  function handleDragLeave(event: DragEvent): void {
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
  }

  function handleDrop(event: DragEvent): void {
    event.preventDefault();
    dragDepth = 0;

    if (loading) return;

    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      onFiles(files);
    }
  }

  function handleDemoClick(event: MouseEvent): void {
    event.stopPropagation();
    if (loading) return;

    if (onLoadDemo) {
      onLoadDemo();
      return;
    }

    const demoFiles = generateSampleFiles();
    onFiles(demoFiles);
  }

  function handleChooseClick(event: MouseEvent): void {
    event.stopPropagation();
    openPicker();
  }

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
  }

  function handleWindowPaste(event: ClipboardEvent): void {
    if (loading || isEditableTarget(event.target)) return;

    const clipboardFiles = event.clipboardData?.files;
    if (clipboardFiles && clipboardFiles.length > 0) {
      event.preventDefault();
      onFiles(clipboardFiles);
      return;
    }

    const text = event.clipboardData?.getData('text/plain')?.trim();
    if (!text) return;

    if (text.startsWith('[') || text.startsWith('{')) {
      event.preventDefault();
      const pastedFile = new File([text], 'pasted-metrics.json', { type: 'application/json' });
      onFiles([pastedFile]);
    }
  }
</script>

<svelte:window onpaste={handleWindowPaste} />

<div
  data-dropzone
  data-dragging={isDragging ? 'true' : undefined}
  role="region"
  aria-label="Drop FFVship JSON metric files or session backups"
  class="flex min-h-56 flex-col items-center justify-center gap-4 rounded-lg border-2 border-dashed px-6 py-10 text-center transition-colors {isDragging
    ? 'border-accent bg-accent-soft'
    : 'border-rule-strong bg-well hover:border-white/25'}"
  ondragenter={handleDragEnter}
  ondragover={handleDragOver}
  ondragleave={handleDragLeave}
  ondrop={handleDrop}
>
  <input
    bind:this={fileInput}
    type="file"
    multiple
    accept=".json,.zip,application/json,application/zip"
    class="sr-only"
    aria-label="Select FFVship JSON or session backup ZIP files"
    onchange={handleFileChange}
  />

  <div
    class="flex size-12 items-center justify-center rounded-lg border border-rule bg-panel text-accent"
    aria-hidden="true"
  >
    <Upload size={22} />
  </div>

  <div class="flex max-w-md flex-col gap-1.5">
    <p class="m-0 text-base font-medium text-fg">
      {isDragging ? 'Release to load JSON or session backup files' : 'Drop FFVship JSON or session backup files here'}
    </p>
    <p class="m-0 text-xs text-muted">
      Supports multi-file SSIMULACRA2, CVVDP, and Butteraugli JSON outputs, saved session .zip/.json backups, or paste
      raw JSON with
      <kbd class="rounded border border-rule-strong bg-panel px-1.5 py-0.5 font-mono text-[11px] text-fg">Ctrl+V</kbd>.
    </p>
  </div>

  <div class="flex flex-wrap items-center justify-center gap-2.5 pt-1">
    <Button variant="primary" icon={FileJson} busy={loading} onclick={handleChooseClick}>Choose JSON / ZIP</Button>
    <Button variant="outline" disabled={loading} onclick={handleDemoClick}>Load demo clip</Button>
  </div>
</div>
