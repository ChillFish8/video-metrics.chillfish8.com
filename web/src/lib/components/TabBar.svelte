<script lang="ts">
  import { Check, Columns2, Copy, LayoutGrid, Pencil, Plus, Rows2, X } from '@lucide/svelte';

  import type { GridLayoutMode, WorkspaceTab } from '../store/workspace.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';

  let {
    tabs,
    activeTabId,
    activeGridMode,
    onSelectTab,
    onAddTab,
    onRenameTab,
    onReorderTabs,
    onDuplicateTab,
    onCloseTab,
    onGridModeChange,
  }: {
    tabs: WorkspaceTab[];
    activeTabId: string | null;
    activeGridMode: GridLayoutMode;
    onSelectTab: (tabId: string) => void;
    onAddTab: () => void;
    onRenameTab: (tabId: string, title: string) => void;
    onReorderTabs: (fromIndex: number, toIndex: number) => void;
    onDuplicateTab: (tabId: string) => void;
    onCloseTab: (tabId: string) => void;
    onGridModeChange: (mode: GridLayoutMode) => void;
  } = $props();

  let editingTabId = $state<string | null>(null);
  let draftTitle = $state('');
  let draggedIndex = $state<number | null>(null);
  let dropTargetIndex = $state<number | null>(null);

  const GRID_MODES: readonly { mode: GridLayoutMode; label: string; icon: typeof LayoutGrid }[] = [
    { mode: 'auto', label: 'Auto', icon: LayoutGrid },
    { mode: 'single', label: '1 Col', icon: Rows2 },
    { mode: 'double', label: '2 Col', icon: Columns2 },
  ];

  function startRename(tab: WorkspaceTab): void {
    editingTabId = tab.id;
    draftTitle = tab.title;
  }

  function commitRename(): void {
    if (editingTabId !== null) {
      const trimmed = draftTitle.trim();
      if (trimmed.length > 0) {
        onRenameTab(editingTabId, trimmed);
      }
      editingTabId = null;
    }
  }

  function cancelRename(): void {
    editingTabId = null;
    draftTitle = '';
  }

  function handleRenameKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitRename();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelRename();
    }
  }

  function handleTabKeydown(event: KeyboardEvent, index: number): void {
    if (event.altKey && event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      onReorderTabs(index, index - 1);
      return;
    }

    if (event.altKey && event.key === 'ArrowRight' && index < tabs.length - 1) {
      event.preventDefault();
      onReorderTabs(index, index + 1);
      return;
    }

    if (!event.altKey && event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      onSelectTab(tabs[index - 1].id);
      return;
    }

    if (!event.altKey && event.key === 'ArrowRight' && index < tabs.length - 1) {
      event.preventDefault();
      onSelectTab(tabs[index + 1].id);
    }
  }

  function handleDragStart(event: DragEvent, index: number): void {
    draggedIndex = index;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', String(index));
    }
  }

  function handleDragOver(event: DragEvent, index: number): void {
    if (draggedIndex === null) return;
    event.preventDefault();
    dropTargetIndex = index;
  }

  function handleDrop(event: DragEvent, index: number): void {
    event.preventDefault();
    if (draggedIndex !== null && draggedIndex !== index) {
      onReorderTabs(draggedIndex, index);
    }
    draggedIndex = null;
    dropTargetIndex = null;
  }

  function handleDragEnd(): void {
    draggedIndex = null;
    dropTargetIndex = null;
  }
</script>

<div data-tab-bar class="flex flex-wrap items-center gap-2 border-b border-rule bg-page px-5 py-2">
  <div role="tablist" aria-label="Dashboard tabs" class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
    {#each tabs as tab, index (tab.id)}
      {@const isActive = tab.id === activeTabId}
      {@const isEditing = editingTabId === tab.id}
      {@const isDropTarget = dropTargetIndex === index && draggedIndex !== index}

      <div
        role="presentation"
        data-tab-item={tab.id}
        data-tab-active={isActive ? 'true' : 'false'}
        draggable={!isEditing}
        ondragstart={(event) => handleDragStart(event, index)}
        ondragover={(event) => handleDragOver(event, index)}
        ondrop={(event) => handleDrop(event, index)}
        ondragend={handleDragEnd}
        class="group flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors {isActive
          ? 'border-accent/60 bg-raised text-fg'
          : 'border-rule bg-panel text-muted hover:border-rule-strong hover:text-fg'} {isDropTarget
          ? 'ring-2 ring-accent/60'
          : ''}"
      >
        {#if isEditing}
          <input
            type="text"
            aria-label="Rename tab"
            bind:value={draftTitle}
            onkeydown={handleRenameKeydown}
            onblur={commitRename}
            class="w-28 rounded border border-accent/60 bg-well px-1.5 py-0.5 text-xs text-fg focus:outline-none"
          />
          <IconButton label="Save tab name" icon={Check} size="sm" onclick={commitRename} />
        {:else}
          <button
            type="button"
            role="tab"
            aria-selected={isActive}
            onclick={() => onSelectTab(tab.id)}
            ondblclick={() => startRename(tab)}
            onkeydown={(event) => handleTabKeydown(event, index)}
            class="flex items-center gap-1.5 px-1 py-0.5 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <span class="max-w-36 truncate">{tab.title}</span>
            <span class="font-data text-[11px] text-hint">{tab.tiles.length}</span>
          </button>

          {#if isActive}
            <div class="flex items-center">
              <button
                type="button"
                aria-label="Rename tab {tab.title}"
                title="Rename tab"
                onclick={() => startRename(tab)}
                class="inline-flex size-5 items-center justify-center rounded text-hint hover:bg-white/[0.08] hover:text-fg"
              >
                <Pencil size={11} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Duplicate tab {tab.title}"
                title="Duplicate tab"
                onclick={() => onDuplicateTab(tab.id)}
                class="inline-flex size-5 items-center justify-center rounded text-hint hover:bg-white/[0.08] hover:text-fg"
              >
                <Copy size={11} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Close tab {tab.title}"
                title="Close tab"
                disabled={tabs.length <= 1}
                onclick={() => onCloseTab(tab.id)}
                class="inline-flex size-5 items-center justify-center rounded text-hint hover:bg-white/[0.08] hover:text-danger disabled:opacity-35"
              >
                <X size={11} aria-hidden="true" />
              </button>
            </div>
          {/if}
        {/if}
      </div>
    {/each}

    <Button variant="ghost" size="sm" icon={Plus} aria-label="New tab" onclick={onAddTab}>Tab</Button>
  </div>

  <div
    role="group"
    aria-label="Grid layout"
    class="inline-flex items-center rounded-md border border-rule bg-panel p-0.5"
  >
    {#each GRID_MODES as option (option.mode)}
      {@const Icon = option.icon}
      {@const active = activeGridMode === option.mode}
      <button
        type="button"
        aria-pressed={active}
        onclick={() => onGridModeChange(option.mode)}
        class="inline-flex h-6 items-center gap-1 rounded px-2 text-xs font-medium transition-colors {active
          ? 'bg-raised text-fg'
          : 'text-muted hover:text-fg'}"
      >
        <Icon size={12} aria-hidden="true" />
        <span>{option.label}</span>
      </button>
    {/each}
  </div>
</div>
