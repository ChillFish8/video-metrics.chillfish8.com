<script lang="ts">
  import { Bookmark, Download, FolderOpen, RefreshCw, Save, Trash2, X } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';
  import {
    formatSessionBytes,
    formatSessionTimestamp,
    getStoragePersistenceStatus,
    type SavedSessionMetadata,
    type StoragePersistenceStatus,
  } from '../storage/sessionsDb';
  import { buildSessionsBackupZip, downloadZipArchive } from '../storage/zipArchive';
  import { toast } from '../toast.svelte';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import Tooltip from '../ui/Tooltip.svelte';
  import { initWasm } from '../wasm/client';

  let {
    sessions = [],
    defaultSessionName = '',
    busy = false,
    onSave,
    onLoad,
    onDelete,
    onExport,
  }: {
    sessions?: SavedSessionMetadata[];
    defaultSessionName?: string;
    busy?: boolean;
    onSave?: (name: string, overwriteId?: string) => void | Promise<void>;
    onLoad?: (sessionId: string) => void | Promise<void>;
    onDelete?: (sessionId: string) => void | Promise<void>;
    onExport?: () => void | Promise<void>;
  } = $props();

  let open = $state(false);
  let sessionName = $state('');
  let pendingAction = $state(false);
  let persistenceStatus = $state<StoragePersistenceStatus | null>(null);

  const isDisabled = $derived(busy || pendingAction);

  async function refreshPersistenceStatus(): Promise<void> {
    persistenceStatus = await getStoragePersistenceStatus();
  }

  function toggleOpen(): void {
    const nextOpen = !open;
    open = nextOpen;
    if (nextOpen) {
      if (sessionName.trim().length === 0 && defaultSessionName.trim().length > 0) {
        sessionName = defaultSessionName.trim();
      }
      void refreshPersistenceStatus();
    }
  }

  async function runAction(action: () => void | Promise<void>): Promise<void> {
    pendingAction = true;
    try {
      await action();
    } finally {
      pendingAction = false;
    }
  }

  async function handleSaveNew(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!onSave || isDisabled) {
      return;
    }

    const candidate = sessionName.trim() || defaultSessionName.trim() || 'Untitled session';
    await runAction(async () => {
      await onSave(candidate);
      sessionName = '';
      void refreshPersistenceStatus();
    });
  }

  async function handleOverwrite(session: SavedSessionMetadata): Promise<void> {
    if (!onSave || isDisabled) {
      return;
    }

    await runAction(async () => {
      await onSave(session.name, session.id);
      void refreshPersistenceStatus();
    });
  }

  async function handleLoad(sessionId: string): Promise<void> {
    if (!onLoad || isDisabled) {
      return;
    }

    await runAction(async () => {
      await onLoad(sessionId);
      open = false;
    });
  }

  async function handleDelete(sessionId: string): Promise<void> {
    if (!onDelete || isDisabled) {
      return;
    }

    await runAction(async () => {
      await onDelete(sessionId);
    });
  }

  async function handleExport(): Promise<void> {
    if (isDisabled || sessions.length === 0) {
      return;
    }

    await runAction(async () => {
      if (onExport) {
        await onExport();
        return;
      }

      try {
        await initWasm();
        const backup = await buildSessionsBackupZip();
        downloadZipArchive(backup.zipBytes, backup.filename);
        const label = backup.sessionCount === 1 ? '1 saved session' : `${backup.sessionCount} saved sessions`;
        toast.ok(`Exported ${label} to ${backup.filename}.`);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        toast.error(`Failed to export sessions: ${message}`);
      }
    });
  }
</script>

<div class="relative" use:clickOutside={{ enabled: open, onClose: () => (open = false) }}>
  <Button variant="outline" size="sm" icon={Bookmark} data-sessions-trigger aria-expanded={open} onclick={toggleOpen}>
    Sessions{#if sessions.length > 0}
      <span class="font-data text-[11px] text-hint">({sessions.length})</span>
    {/if}
  </Button>

  {#if open}
    <div
      data-sessions-popover
      role="dialog"
      aria-label="Saved sessions"
      class="absolute top-full right-0 z-40 mt-2 flex w-[32rem] max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-lg border border-rule-strong bg-raised p-3.5 text-xs shadow-2xl"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <h3 class="m-0 text-sm font-semibold text-fg">Saved Sessions</h3>
          <Badge tone="neutral" mono>{sessions.length}</Badge>
          {#if persistenceStatus === 'persistent'}
            <Tooltip
              text="Persistent storage granted: saved sessions are protected from automatic browser eviction."
              side="top"
            >
              <Badge tone="ok" data-storage-persistence="persistent">Persistent</Badge>
            </Tooltip>
          {:else if persistenceStatus === 'best-effort'}
            <Tooltip
              text="Best-effort storage: saved locally in IndexedDB, but the browser may clear it under disk pressure unless persistent storage is granted."
              side="top"
            >
              <Badge tone="neutral" data-storage-persistence="best-effort">Best-effort</Badge>
            </Tooltip>
          {/if}
        </div>
        <div class="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            icon={Download}
            data-session-export-button
            disabled={isDisabled || sessions.length === 0}
            onclick={handleExport}
          >
            Export
          </Button>
          <IconButton label="Close sessions popover" icon={X} size="sm" onclick={() => (open = false)} />
        </div>
      </div>

      <form onsubmit={handleSaveNew} class="flex items-center gap-2">
        <input
          type="text"
          data-session-name-input
          aria-label="Session name"
          placeholder={defaultSessionName || 'Session name...'}
          bind:value={sessionName}
          disabled={isDisabled}
          class="h-7 min-w-0 flex-1 rounded-md border border-rule-strong bg-panel px-2.5 text-xs text-fg placeholder:text-hint focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:opacity-50"
        />
        <Button
          type="submit"
          variant="primary"
          size="sm"
          icon={Save}
          data-session-save-button
          disabled={isDisabled || !onSave}
        >
          Save
        </Button>
      </form>

      {#if sessions.length === 0}
        <p class="m-0 rounded-md border border-rule bg-panel px-3 py-3 text-center text-muted">
          No saved sessions in this browser yet.
        </p>
      {:else}
        <div class="flex max-h-72 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {#each sessions as session (session.id)}
            <div
              data-saved-session-item={session.id}
              class="flex items-center justify-between gap-2.5 rounded-md border border-rule bg-panel px-2.5 py-2"
            >
              <div class="min-w-0 flex-1">
                <div class="truncate text-xs leading-4 font-medium text-fg" title={session.name}>{session.name}</div>
                <div class="mt-0.5 truncate font-data text-[10px] leading-3.5 text-hint">
                  {session.datasetCount}
                  {session.datasetCount === 1 ? 'clip' : 'clips'} · {session.frameCount.toLocaleString()}f · {formatSessionBytes(
                    session.approxBytes,
                  )} · {formatSessionTimestamp(session.savedAt)}
                </div>
              </div>

              <div class="flex shrink-0 items-center gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  icon={FolderOpen}
                  data-session-load={session.id}
                  disabled={isDisabled || !onLoad}
                  onclick={() => handleLoad(session.id)}
                >
                  Load
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={RefreshCw}
                  data-session-overwrite={session.id}
                  disabled={isDisabled || !onSave}
                  onclick={() => handleOverwrite(session)}
                >
                  Overwrite
                </Button>
                <IconButton
                  label={`Delete session ${session.name}`}
                  icon={Trash2}
                  size="sm"
                  data-session-delete={session.id}
                  disabled={isDisabled || !onDelete}
                  onclick={() => handleDelete(session.id)}
                />
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>
