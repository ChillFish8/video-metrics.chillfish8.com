<script lang="ts">
  import { Bookmark, FolderOpen, RefreshCw, Save, Trash2, X } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';
  import { formatSessionBytes, formatSessionTimestamp, type SavedSessionMetadata } from '../storage/sessionsDb';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';

  let {
    sessions = [],
    defaultSessionName = '',
    busy = false,
    onSave,
    onLoad,
    onDelete,
  }: {
    sessions?: SavedSessionMetadata[];
    defaultSessionName?: string;
    busy?: boolean;
    onSave?: (name: string, overwriteId?: string) => void | Promise<void>;
    onLoad?: (sessionId: string) => void | Promise<void>;
    onDelete?: (sessionId: string) => void | Promise<void>;
  } = $props();

  let open = $state(false);
  let sessionName = $state('');
  let pendingAction = $state(false);

  const isDisabled = $derived(busy || pendingAction);

  function toggleOpen(): void {
    const nextOpen = !open;
    open = nextOpen;
    if (nextOpen && sessionName.trim().length === 0 && defaultSessionName.trim().length > 0) {
      sessionName = defaultSessionName.trim();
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
    });
  }

  async function handleOverwrite(session: SavedSessionMetadata): Promise<void> {
    if (!onSave || isDisabled) {
      return;
    }

    await runAction(async () => {
      await onSave(session.name, session.id);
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
      class="absolute top-full right-0 z-40 mt-2 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-3.5 rounded-lg border border-rule-strong bg-raised p-4 text-xs shadow-2xl"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <h3 class="m-0 text-sm font-semibold text-fg">Saved Sessions</h3>
          <Badge tone="neutral" mono>{sessions.length}</Badge>
        </div>
        <IconButton label="Close sessions popover" icon={X} size="sm" onclick={() => (open = false)} />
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
        <div class="flex max-h-64 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {#each sessions as session (session.id)}
            <div
              data-saved-session-item={session.id}
              class="flex flex-col gap-1.5 rounded-md border border-rule bg-panel p-2.5"
            >
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0 flex-1">
                  <div class="truncate text-xs font-medium text-fg" title={session.name}>{session.name}</div>
                  <div class="mt-0.5 font-data text-[10px] text-hint">
                    {session.datasetCount}
                    {session.datasetCount === 1 ? 'dataset' : 'datasets'} · {session.frameCount}f · {formatSessionBytes(
                      session.approxBytes,
                    )} · {formatSessionTimestamp(session.savedAt)}
                  </div>
                </div>
                <IconButton
                  label={`Delete session ${session.name}`}
                  icon={Trash2}
                  size="sm"
                  data-session-delete={session.id}
                  disabled={isDisabled || !onDelete}
                  onclick={() => handleDelete(session.id)}
                />
              </div>

              <div class="flex items-center justify-end gap-1.5">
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
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>
