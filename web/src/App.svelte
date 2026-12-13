<script lang="ts">
  import { Upload } from '@lucide/svelte';
  import { onMount } from 'svelte';

  import DashboardView from './lib/components/DashboardView.svelte';
  import HeaderBar from './lib/components/HeaderBar.svelte';
  import LandingView from './lib/components/LandingView.svelte';
  import Toaster from './lib/components/Toaster.svelte';
  import {
    deleteSavedSession,
    listSavedSessions,
    loadSavedSession,
    saveWorkspaceSession,
    type SavedSessionMetadata,
  } from './lib/storage/sessionsDb';
  import { workspace, type WorkspaceStore } from './lib/store/workspace.svelte';
  import { toast } from './lib/toast.svelte';
  import { initWasm } from './lib/wasm/client';

  let {
    store = workspace,
  }: {
    store?: WorkspaceStore;
  } = $props();

  let loading = $state(false);
  let fileDragDepth = $state(0);
  let savedSessions = $state<SavedSessionMetadata[]>([]);

  const showDropOverlay = $derived(store.hasDatasets && fileDragDepth > 0);

  async function refreshSavedSessions(): Promise<void> {
    try {
      savedSessions = await listSavedSessions();
    } catch {
      savedSessions = [];
    }
  }

  function hasFileTransfer(event: DragEvent): boolean {
    const types = event.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes('Files');
  }

  onMount(() => {
    let cancelled = false;

    const hydrateCurrentLocation = () => {
      void initWasm()
        .then(() => {
          if (cancelled) return;
          store.hydrateFromUrl();
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          const message = error instanceof Error ? error.message : String(error);
          store.bootError = `Failed to initialize WASM engine: ${message}`;
        });
    };

    hydrateCurrentLocation();
    void refreshSavedSessions();
    window.addEventListener('hashchange', hydrateCurrentLocation);

    return () => {
      cancelled = true;
      window.removeEventListener('hashchange', hydrateCurrentLocation);
    };
  });

  async function handleFiles(files: FileList | File[]): Promise<void> {
    loading = true;
    try {
      await initWasm();
      const result = await store.ingestBrowserFiles(files);

      if (result.added.length > 0) {
        const label = result.added.length === 1 ? result.added[0].name : `${result.added.length} datasets`;
        toast.ok(`Loaded ${label}.`);
      }

      if (result.errors.length > 0) {
        const first = result.errors[0];
        const extra = result.errors.length > 1 ? ` (+${result.errors.length - 1} more)` : '';
        const summary = `${first.filename}: ${first.message}${extra}`;
        toast.error(summary);
        if (!store.hasDatasets) {
          store.bootError = summary;
        }
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(`Failed to load files: ${message}`);
    } finally {
      loading = false;
    }
  }

  async function handleLoadDemo(): Promise<void> {
    loading = true;
    try {
      await initWasm();
      const result = store.loadDemoDatasets();
      if (result.added.length > 0) {
        toast.ok(`Loaded ${result.added.length} demo datasets.`);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(`Failed to load demo datasets: ${message}`);
    } finally {
      loading = false;
    }
  }

  async function handleSaveSession(name: string, overwriteId?: string): Promise<void> {
    try {
      const snapshot = store.exportSessionSnapshot();
      const metadata = await saveWorkspaceSession({ name, snapshot, overwriteId });
      await refreshSavedSessions();
      const verb = overwriteId ? 'Updated' : 'Saved';
      toast.ok(`${verb} session "${metadata.name}".`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(`Failed to save session: ${message}`);
    }
  }

  async function handleLoadSession(sessionId: string): Promise<void> {
    loading = true;
    try {
      await initWasm();
      const record = await loadSavedSession(sessionId);
      if (record === null) {
        toast.error('Saved session could not be loaded.');
        await refreshSavedSessions();
        return;
      }

      store.hydrateFromSessionSnapshot(record.snapshot);
      toast.ok(`Loaded session "${record.name}".`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(`Failed to load session: ${message}`);
    } finally {
      loading = false;
    }
  }

  async function handleDeleteSession(sessionId: string): Promise<void> {
    try {
      await deleteSavedSession(sessionId);
      await refreshSavedSessions();
      toast.ok('Deleted saved session.');
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(`Failed to delete session: ${message}`);
    }
  }

  function handleWindowDragEnter(event: DragEvent): void {
    if (!store.hasDatasets || !hasFileTransfer(event)) return;
    event.preventDefault();
    fileDragDepth += 1;
  }

  function handleWindowDragOver(event: DragEvent): void {
    if (!store.hasDatasets || !hasFileTransfer(event)) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
  }

  function handleWindowDragLeave(event: DragEvent): void {
    if (!store.hasDatasets || fileDragDepth === 0) return;
    event.preventDefault();
    fileDragDepth = Math.max(0, fileDragDepth - 1);
  }

  function handleWindowDrop(event: DragEvent): void {
    if (!store.hasDatasets || !hasFileTransfer(event)) return;
    event.preventDefault();
    fileDragDepth = 0;

    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      void handleFiles(files);
    }
  }
</script>

<svelte:window
  ondragenter={handleWindowDragEnter}
  ondragover={handleWindowDragOver}
  ondragleave={handleWindowDragLeave}
  ondrop={handleWindowDrop}
/>

{#if store.hasDatasets}
  <DashboardView
    {store}
    onAddFiles={handleFiles}
    {savedSessions}
    onSaveSession={handleSaveSession}
    onLoadSession={handleLoadSession}
    onDeleteSession={handleDeleteSession}
    {loading}
  />
{:else}
  <div class="flex min-h-screen flex-col bg-page text-fg">
    <HeaderBar mode="landing" />
    <LandingView
      error={store.bootError}
      onDismissError={() => store.dismissBootError()}
      onFiles={handleFiles}
      onLoadDemo={handleLoadDemo}
      {loading}
      {savedSessions}
      onLoadSession={handleLoadSession}
      onDeleteSession={handleDeleteSession}
    />
  </div>
{/if}

{#if showDropOverlay}
  <div
    data-global-drop-overlay
    class="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-page/80 p-6 backdrop-blur-sm"
  >
    <div
      class="flex max-w-md flex-col items-center gap-3 rounded-xl border-2 border-dashed border-accent bg-panel/95 px-10 py-8 text-center shadow-2xl"
    >
      <span class="flex size-12 items-center justify-center rounded-full bg-accent-soft text-accent">
        <Upload size={22} aria-hidden="true" />
      </span>
      <p class="m-0 text-base font-semibold text-fg">Drop FFVship JSON files</p>
      <p class="m-0 text-xs text-muted">Files will be added as new graph tabs in the active pane.</p>
    </div>
  </div>
{/if}

<Toaster />
