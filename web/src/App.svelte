<script lang="ts">
  import { Loader2, Upload } from '@lucide/svelte';
  import { onMount } from 'svelte';

  import DashboardView from './lib/components/DashboardView.svelte';
  import HeaderBar from './lib/components/HeaderBar.svelte';
  import LandingView from './lib/components/LandingView.svelte';
  import Toaster from './lib/components/Toaster.svelte';
  import {
    clearActiveDraftSession,
    deleteSavedSession,
    isSessionsStorageAvailable,
    listSavedSessions,
    loadActiveDraftSession,
    loadSavedSession,
    saveActiveDraftSession,
    saveWorkspaceSession,
    type SavedSessionMetadata,
  } from './lib/storage/sessionsDb';
  import { importSessionsFromZip, type ImportedZipSession } from './lib/storage/zipArchive';
  import { workspace, type WorkspaceStore } from './lib/store/workspace.svelte';
  import { toast } from './lib/toast.svelte';
  import { extractSharePayloadFromUrl } from './lib/urlShare';
  import { initWasm } from './lib/wasm/client';

  const AUTOSAVE_DEBOUNCE_MS = 800;

  let {
    store = workspace,
  }: {
    store?: WorkspaceStore;
  } = $props();

  const hasInitialSharePayload = extractSharePayloadFromUrl() !== null;
  const canRestoreDraft = isSessionsStorageAvailable();

  let loading = $state(false);
  let fileDragDepth = $state(0);
  let savedSessions = $state<SavedSessionMetadata[]>([]);
  let bootChecking = $state(hasInitialSharePayload || canRestoreDraft);
  let loadingOverlayLabel = $state<string | null>(hasInitialSharePayload ? 'Loading shared snapshot...' : null);
  let bootFinished = $state(false);
  let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  let hasPendingAutosave = false;

  const showDropOverlay = $derived(store.hasDatasets && fileDragDepth > 0);

  function cancelPendingAutosave(): void {
    if (autosaveTimer !== null) {
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }

    hasPendingAutosave = false;
  }

  function flushPendingAutosave(): void {
    if (!hasPendingAutosave) return;
    cancelPendingAutosave();
    if (!bootFinished || !store.hasDatasets) return;

    const snapshot = store.exportSessionSnapshot();
    void saveActiveDraftSession(snapshot);
  }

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

  $effect(() => {
    if (!bootFinished) return;

    void store.datasets;
    void store.panes;
    void store.layoutTree;
    void store.windowStart;
    void store.windowEnd;
    void store.fps;
    void store.highlightRanges;
    void store.startFrameOffset;
    void store.activePaneId;
    void store.paneOrientation;
    void store.rowHeights;

    if (!store.hasDatasets) {
      cancelPendingAutosave();
      void clearActiveDraftSession();
      return;
    }

    cancelPendingAutosave();
    hasPendingAutosave = true;
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      hasPendingAutosave = false;
      if (!store.hasDatasets) return;

      const snapshot = store.exportSessionSnapshot();
      void saveActiveDraftSession(snapshot);
    }, AUTOSAVE_DEBOUNCE_MS);
  });

  onMount(() => {
    let cancelled = false;

    const bootWorkspace = async (): Promise<void> => {
      let ownsLoadingOverlay = false;

      try {
        const urlPayload = extractSharePayloadFromUrl();
        if (urlPayload !== null) {
          ownsLoadingOverlay = true;
          loadingOverlayLabel = 'Loading shared snapshot...';
          await initWasm();
          if (cancelled) return;

          store.hydrateFromUrl();
          bootFinished = true;
          return;
        }

        const wasmPromise = initWasm();
        wasmPromise.catch(() => undefined);
        const draftPromise = loadActiveDraftSession();

        const draft = await draftPromise;
        if (cancelled) return;

        const hasRestorableDraft =
          draft !== null && Array.isArray(draft.datasets) && draft.datasets.length > 0 && !store.hasDatasets;

        if (hasRestorableDraft) {
          ownsLoadingOverlay = true;
          loadingOverlayLabel = 'Picking up where you left off...';
          await wasmPromise;
          if (cancelled) return;

          try {
            store.hydrateFromSessionSnapshot(draft);
          } catch {
            void clearActiveDraftSession();
          }

          bootFinished = true;
          return;
        }

        bootChecking = false;
        await wasmPromise;
        if (cancelled) return;

        bootFinished = true;
      } catch (error: unknown) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        store.bootError = `Failed to initialize WASM engine: ${message}`;
      } finally {
        if (!cancelled) {
          if (ownsLoadingOverlay) {
            loadingOverlayLabel = null;
          }
          bootChecking = false;
        }
      }
    };

    const hydrateCurrentLocation = () => {
      if (extractSharePayloadFromUrl() === null) return;
      loadingOverlayLabel = 'Loading shared snapshot...';
      void initWasm()
        .then(() => {
          if (cancelled) return;
          store.hydrateFromUrl();
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          const message = error instanceof Error ? error.message : String(error);
          store.bootError = `Failed to initialize WASM engine: ${message}`;
        })
        .finally(() => {
          if (cancelled) return;
          loadingOverlayLabel = null;
        });
    };

    void bootWorkspace();
    void refreshSavedSessions();
    window.addEventListener('hashchange', hydrateCurrentLocation);
    window.addEventListener('beforeunload', flushPendingAutosave);
    window.addEventListener('pagehide', flushPendingAutosave);

    return () => {
      cancelled = true;
      cancelPendingAutosave();
      window.removeEventListener('hashchange', hydrateCurrentLocation);
      window.removeEventListener('beforeunload', flushPendingAutosave);
      window.removeEventListener('pagehide', flushPendingAutosave);
    };
  });

  function isZipFile(file: File): boolean {
    const lowerName = file.name.toLowerCase();
    return (
      lowerName.endsWith('.zip') || file.type === 'application/zip' || file.type === 'application/x-zip-compressed'
    );
  }

  async function handleFiles(files: FileList | File[]): Promise<void> {
    loading = true;
    try {
      await initWasm();

      const allFiles = Array.from(files);
      const zipFiles = allFiles.filter((file) => isZipFile(file));
      const regularFiles = allFiles.filter((file) => !isZipFile(file));
      const wasWorkspaceEmpty = !store.hasDatasets;

      if (zipFiles.length > 0) {
        const importedSessions: ImportedZipSession[] = [];
        const zipErrors: Array<{ filename: string; message: string }> = [];

        for (const zipFile of zipFiles) {
          try {
            const buffer = await zipFile.arrayBuffer();
            const zipBytes = new Uint8Array(buffer);
            const zipResult = await importSessionsFromZip(zipBytes);
            importedSessions.push(...zipResult.importedSessions);

            for (const entryError of zipResult.errors) {
              zipErrors.push({
                filename: `${zipFile.name}/${entryError.entryName}`,
                message: entryError.message,
              });
            }

            if (zipResult.importedSessions.length === 0 && zipResult.errors.length === 0) {
              zipErrors.push({
                filename: zipFile.name,
                message: 'No valid saved session bundles found in archive.',
              });
            }
          } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            zipErrors.push({ filename: zipFile.name, message });
          }
        }

        if (importedSessions.length > 0) {
          await refreshSavedSessions();
          const sessionLabel =
            importedSessions.length === 1 ? '1 saved session' : `${importedSessions.length} saved sessions`;
          toast.ok(`Imported ${sessionLabel} from backup.`);

          if (wasWorkspaceEmpty && regularFiles.length === 0 && importedSessions.length === 1) {
            store.hydrateFromShareBundle(importedSessions[0].bundle);
          }
        }

        if (zipErrors.length > 0) {
          const first = zipErrors[0];
          const extra = zipErrors.length > 1 ? ` (+${zipErrors.length - 1} more)` : '';
          const summary = `${first.filename}: ${first.message}${extra}`;
          toast.error(summary);
          if (!store.hasDatasets) {
            store.bootError = summary;
          }
        }
      }

      if (regularFiles.length > 0) {
        const result = await store.ingestBrowserFiles(regularFiles);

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
    loadingOverlayLabel = 'Loading session...';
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
      loadingOverlayLabel = null;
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
{:else if bootChecking}
  <div data-boot-checking class="min-h-screen bg-page text-fg"></div>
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

{#if loadingOverlayLabel !== null}
  <div
    data-loading-screen
    role="status"
    aria-live="polite"
    class="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-page text-center text-fg"
  >
    <h1 class="m-0 font-mono text-2xl font-semibold tracking-tight text-fg sm:text-3xl">Video Metrics</h1>
    <p class="m-0 text-sm font-medium text-muted">{loadingOverlayLabel}</p>
    <Loader2 size={20} class="animate-spin text-accent" aria-hidden="true" />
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
      <p class="m-0 text-base font-semibold text-fg">Drop FFVship JSON or session backup files</p>
      <p class="m-0 text-xs text-muted">
        JSON metric files are added to the active pane; session .zip backups are imported into Saved Sessions.
      </p>
    </div>
  </div>
{/if}

<Toaster />
