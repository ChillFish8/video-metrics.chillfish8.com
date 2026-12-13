<script lang="ts">
  import { Bookmark, FolderOpen, Trash2, X } from '@lucide/svelte';

  import { formatSmartTimestamp, type SavedSessionMetadata } from '../storage/sessionsDb';
  import Badge from '../ui/Badge.svelte';
  import Banner from '../ui/Banner.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import Tooltip from '../ui/Tooltip.svelte';
  import DropZone from './DropZone.svelte';
  import UsageExamples from './UsageExamples.svelte';

  let {
    error = null,
    onDismissError,
    onFiles,
    onLoadDemo,
    loading = false,
    savedSessions = [],
    onLoadSession,
    onDeleteSession,
  }: {
    error?: string | null;
    onDismissError?: () => void;
    onFiles: (files: FileList | File[]) => void;
    onLoadDemo?: () => void;
    loading?: boolean;
    savedSessions?: SavedSessionMetadata[];
    onLoadSession?: (sessionId: string) => void | Promise<void>;
    onDeleteSession?: (sessionId: string) => void | Promise<void>;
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

  <section data-landing-hero class="mx-auto flex flex-col items-center gap-3 text-center">
    <h1 class="m-0 font-mono text-2xl font-semibold tracking-tight text-fg sm:text-3xl">Video Metrics</h1>
    <p data-landing-description class="m-0 text-sm leading-relaxed text-muted">
      Easily inspect and share SSIMULACRA2, Butteraugli, and CVVDP metrics comparing two clips using
      <a
        href="https://codeberg.org/Line-fr/Vship/src/branch/main"
        target="_blank"
        rel="noopener noreferrer"
        class="font-medium text-accent underline decoration-accent/40 underline-offset-4 transition-colors hover:text-accent-strong hover:decoration-accent-strong"
      >
        FFVship
      </a>.
    </p>
  </section>

  <DropZone {onFiles} {onLoadDemo} {loading} />

  {#if savedSessions.length > 0}
    <section
      data-saved-sessions
      aria-label="Saved sessions"
      class="flex flex-col gap-3 rounded-lg border border-rule bg-panel p-4"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <Bookmark size={14} class="text-accent" aria-hidden="true" />
          <h2 class="m-0 text-xs font-semibold tracking-wide text-fg uppercase">Saved Sessions</h2>
          <Badge tone="neutral" mono>{savedSessions.length}</Badge>
        </div>
        <span class="text-[11px] text-hint">Stored locally in this browser</span>
      </div>

      <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {#each savedSessions as session (session.id)}
          {@const created = formatSmartTimestamp(session.createdAt ?? session.savedAt)}
          {@const lastUsed = formatSmartTimestamp(session.lastUsedAt ?? session.savedAt)}
          <div
            data-landing-session-item={session.id}
            class="flex items-center justify-between gap-3 rounded-md border border-rule bg-raised px-3 py-2.5"
          >
            <div class="min-w-0 flex-1">
              <div class="truncate text-xs font-medium text-fg" title={session.name}>{session.name}</div>
              <div class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-data text-[10px] text-hint">
                <Tooltip text={`Created ${created.full}`} side="top">
                  <span data-session-created={session.id} aria-label={created.full}>Created {created.label}</span>
                </Tooltip>
                <span aria-hidden="true">·</span>
                <Tooltip text={`Last used ${lastUsed.full}`} side="top">
                  <span data-session-last-used={session.id} aria-label={lastUsed.full}>Last used {lastUsed.label}</span>
                </Tooltip>
              </div>
            </div>

            <div class="flex shrink-0 items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                icon={FolderOpen}
                data-resume-session={session.id}
                disabled={loading || !onLoadSession}
                onclick={() => onLoadSession?.(session.id)}
              >
                Resume
              </Button>
              <IconButton
                label={`Delete session ${session.name}`}
                icon={Trash2}
                size="sm"
                data-delete-session={session.id}
                disabled={loading || !onDeleteSession}
                onclick={() => onDeleteSession?.(session.id)}
              />
            </div>
          </div>
        {/each}
      </div>
    </section>
  {/if}

  <UsageExamples />
</main>
