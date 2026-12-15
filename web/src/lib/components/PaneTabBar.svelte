<script lang="ts">
  import {
    BarChart3,
    Check,
    Copy,
    GripVertical,
    LineChart,
    Pencil,
    Plus,
    Sigma,
    SquareFunction,
    X,
  } from '@lucide/svelte';
  import type { Snippet } from 'svelte';

  import { clickOutside } from '../clickOutside';
  import { EDITOR_PANE_DRAG_MIME, EDITOR_TAB_DRAG_MIME, tabDrag } from '../tabDrag.svelte';
  import type { EditorTab, WorkspaceDataset } from '../types';
  import IconButton from '../ui/IconButton.svelte';

  interface TabDragPayload {
    paneId: string;
    tabId: string;
    index: number;
  }

  interface Props {
    paneId: string;
    paneIndex: number;
    tabs: EditorTab[];
    activeTabId: string | null;
    datasets: WorkspaceDataset[];
    otherPanes?: { id: string; label: string }[];
    rightActions?: Snippet;
    onSelectTab: (tabId: string) => void;
    onOpenGraphTab: (datasetId: string) => void;
    onOpenAnalyticsTab: (datasetId: string) => void;
    onOpenFormulaTab?: () => void;
    onRenameTab: (tabId: string, title: string) => void;
    onDuplicateTab: (tabId: string) => void;
    onCloseTab: (tabId: string) => void;
    onReorderTabs: (fromIndex: number, toIndex: number) => void;
    onMoveTabToPane?: (tabId: string, toPaneId: string) => void;
    onReceiveExternalTab: (fromPaneId: string, tabId: string, targetIndex?: number) => void;
  }

  let {
    paneId,
    paneIndex,
    tabs,
    activeTabId,
    datasets,
    rightActions,
    onSelectTab,
    onOpenGraphTab,
    onOpenAnalyticsTab,
    onOpenFormulaTab,
    onRenameTab,
    onDuplicateTab,
    onCloseTab,
    onReorderTabs,
    onReceiveExternalTab,
  }: Props = $props();

  let editingTabId = $state<string | null>(null);
  let draftTitle = $state('');
  let addMenuOpen = $state(false);
  let draggedIndex = $state<number | null>(null);
  let dropTarget = $state<{ index: number; edge: 'before' | 'after' } | null>(null);
  let barDropActive = $state(false);

  function parseDragPayload(event: DragEvent): TabDragPayload | null {
    const raw = event.dataTransfer?.getData(EDITOR_TAB_DRAG_MIME);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<TabDragPayload>;
        if (
          typeof parsed.paneId === 'string' &&
          typeof parsed.tabId === 'string' &&
          typeof parsed.index === 'number' &&
          Number.isInteger(parsed.index)
        ) {
          return {
            paneId: parsed.paneId,
            tabId: parsed.tabId,
            index: parsed.index,
          };
        }
      } catch {
        // Fall through to shared tabDrag state.
      }
    }

    if (tabDrag.current !== null && tabDrag.current.kind === 'tab') {
      return {
        paneId: tabDrag.current.paneId,
        tabId: tabDrag.current.tabId,
        index: tabDrag.current.index,
      };
    }

    return null;
  }

  function hasEditorTabDrag(event: DragEvent): boolean {
    if (tabDrag.current !== null) {
      return tabDrag.current.kind === 'tab';
    }

    if (draggedIndex !== null) {
      return true;
    }

    const types = event.dataTransfer?.types;
    if (!types) {
      return false;
    }

    return Array.from(types).includes(EDITOR_TAB_DRAG_MIME);
  }

  function resolveTabDropEdge(
    event: DragEvent,
    targetEl: HTMLElement,
    index: number,
    sourcePaneId: string | null,
    sourceIndex: number | null,
  ): 'before' | 'after' {
    const rect = targetEl.getBoundingClientRect();
    if (rect.width > 0) {
      return event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
    }

    if (sourcePaneId === paneId && sourceIndex !== null) {
      return sourceIndex < index ? 'after' : 'before';
    }

    return 'before';
  }

  function clearDragIndicators(): void {
    draggedIndex = null;
    dropTarget = null;
    barDropActive = false;
  }

  function startRename(tab: EditorTab): void {
    editingTabId = tab.id;
    draftTitle = tab.title;
  }

  function commitRename(): void {
    if (editingTabId === null) {
      return;
    }

    const trimmed = draftTitle.trim();
    if (trimmed.length > 0) {
      onRenameTab(editingTabId, trimmed);
    }

    editingTabId = null;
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

  function handlePaneDragStart(event: DragEvent): void {
    tabDrag.startPaneDrag(paneId);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(EDITOR_PANE_DRAG_MIME, JSON.stringify({ paneId }));
      event.dataTransfer.setData('text/plain', `Pane ${paneIndex + 1}`);
    }
  }

  function handleDragStart(event: DragEvent, tab: EditorTab, index: number): void {
    draggedIndex = index;
    tabDrag.begin({
      paneId,
      tabId: tab.id,
      index,
      sourceTabCount: tabs.length,
    });

    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      const payload: TabDragPayload = { paneId, tabId: tab.id, index };
      event.dataTransfer.setData(EDITOR_TAB_DRAG_MIME, JSON.stringify(payload));
      event.dataTransfer.setData('text/plain', tab.title);
    }
  }

  function handleTabDragOver(event: DragEvent, index: number): void {
    if (!hasEditorTabDrag(event)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    const activeTabDrag = tabDrag.current?.kind === 'tab' ? tabDrag.current : null;
    const sourcePaneId = activeTabDrag?.paneId ?? (draggedIndex !== null ? paneId : null);
    const sourceIndex = activeTabDrag?.index ?? draggedIndex;
    const edge = resolveTabDropEdge(event, event.currentTarget as HTMLElement, index, sourcePaneId, sourceIndex);

    dropTarget = { index, edge };
    barDropActive = false;
  }

  function handleTabDrop(event: DragEvent, targetIndex: number): void {
    event.preventDefault();
    event.stopPropagation();

    const payload = parseDragPayload(event);
    const sourcePaneId = payload?.paneId ?? (draggedIndex !== null ? paneId : null);
    const sourceIndex = payload?.index ?? draggedIndex;
    const edge =
      dropTarget?.index === targetIndex
        ? dropTarget.edge
        : resolveTabDropEdge(event, event.currentTarget as HTMLElement, targetIndex, sourcePaneId, sourceIndex);

    const rawInsertIndex = edge === 'after' ? targetIndex + 1 : targetIndex;

    if (payload) {
      if (payload.paneId === paneId) {
        const adjustedTarget = payload.index < rawInsertIndex ? rawInsertIndex - 1 : rawInsertIndex;
        if (adjustedTarget !== payload.index) {
          onReorderTabs(payload.index, adjustedTarget);
        }
      } else {
        onReceiveExternalTab(payload.paneId, payload.tabId, rawInsertIndex);
      }
    } else if (draggedIndex !== null) {
      const adjustedTarget = draggedIndex < rawInsertIndex ? rawInsertIndex - 1 : rawInsertIndex;
      if (adjustedTarget !== draggedIndex) {
        onReorderTabs(draggedIndex, adjustedTarget);
      }
    }

    clearDragIndicators();
    tabDrag.end();
  }

  function handleBarDragOver(event: DragEvent): void {
    if (!hasEditorTabDrag(event)) {
      return;
    }

    event.preventDefault();
    barDropActive = true;
    dropTarget = null;
  }

  function handleBarDrop(event: DragEvent): void {
    event.preventDefault();

    const payload = parseDragPayload(event);
    if (payload && payload.paneId !== paneId) {
      onReceiveExternalTab(payload.paneId, payload.tabId);
    }

    clearDragIndicators();
    tabDrag.end();
  }

  function handleBarDragLeave(event: DragEvent): void {
    const current = event.currentTarget as HTMLElement;
    if (current.contains(event.relatedTarget as Node | null)) {
      return;
    }

    barDropActive = false;
    dropTarget = null;
  }

  function handleDragEnd(): void {
    clearDragIndicators();
    tabDrag.end();
  }

  function handleOpenGraph(datasetId: string): void {
    onOpenGraphTab(datasetId);
    addMenuOpen = false;
  }

  function handleOpenAnalytics(datasetId: string): void {
    onOpenAnalyticsTab(datasetId);
    addMenuOpen = false;
  }

  function handleOpenFormula(): void {
    onOpenFormulaTab?.();
    addMenuOpen = false;
  }
</script>

<div
  role="presentation"
  data-pane-tab-bar={paneId}
  ondragover={handleBarDragOver}
  ondrop={handleBarDrop}
  ondragleave={handleBarDragLeave}
  class="flex flex-wrap items-center gap-1.5 rounded-t-lg border-b border-rule bg-page px-2 py-1.5 {barDropActive
    ? 'ring-2 ring-accent/60 ring-inset'
    : ''}"
>
  <button
    type="button"
    data-pane-drag-handle={paneId}
    draggable="true"
    aria-label="Drag pane group"
    title="Drag pane group"
    ondragstart={handlePaneDragStart}
    ondragend={handleDragEnd}
    class="inline-flex size-6 shrink-0 cursor-grab items-center justify-center rounded text-hint transition-colors hover:bg-white/[0.06] hover:text-fg active:cursor-grabbing"
  >
    <GripVertical size={13} aria-hidden="true" />
  </button>

  <div role="tablist" aria-label="Pane {paneIndex + 1} tabs" class="flex min-w-0 flex-1 flex-wrap items-center gap-1">
    {#each tabs as tab, index (tab.id)}
      {@const isActive = tab.id === activeTabId}
      {@const isEditing = editingTabId === tab.id}
      {@const isSelfTab =
        (tabDrag.current !== null &&
          tabDrag.current.kind === 'tab' &&
          tabDrag.current.paneId === paneId &&
          tabDrag.current.index === index) ||
        draggedIndex === index}
      {@const showIndicator = dropTarget !== null && dropTarget.index === index && !isSelfTab}

      <div
        role="presentation"
        data-editor-tab={tab.id}
        data-tab-kind={tab.kind}
        data-tab-active={isActive ? 'true' : 'false'}
        draggable={!isEditing}
        ondragstart={(event) => handleDragStart(event, tab, index)}
        ondragover={(event) => handleTabDragOver(event, index)}
        ondrop={(event) => handleTabDrop(event, index)}
        ondragend={handleDragEnd}
        class="group relative flex max-w-72 items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors {isActive
          ? 'border-rule-strong bg-raised text-fg'
          : 'border-transparent bg-panel/60 text-muted hover:border-rule hover:text-fg'}"
      >
        {#if showIndicator && dropTarget !== null}
          <span
            data-tab-drop-indicator={dropTarget.edge}
            aria-hidden="true"
            class="pointer-events-none absolute top-0.5 bottom-0.5 z-20 w-0.5 rounded-full bg-accent shadow-[0_0_6px_rgba(167,139,250,0.65)] {dropTarget.edge ===
            'before'
              ? '-left-1'
              : '-right-1'}"
          ></span>
        {/if}

        {#if isEditing}
          <input
            type="text"
            aria-label="Rename tab"
            bind:value={draftTitle}
            onkeydown={handleRenameKeydown}
            onblur={commitRename}
            class="w-28 rounded border border-rule-strong bg-well px-1.5 py-0.5 text-xs text-fg focus:outline-none"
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
            class="flex min-w-0 items-center gap-1.5 px-0.5 py-0.5 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            {#if tab.kind === 'graph'}
              <LineChart size={12} class="shrink-0 text-muted" aria-hidden="true" data-tab-icon="graph" />
            {:else if tab.kind === 'formula'}
              <SquareFunction size={12} class="shrink-0 text-accent" aria-hidden="true" data-tab-icon="formula" />
            {:else if tab.kind === 'formula-editor'}
              <Sigma size={12} class="shrink-0 text-accent" aria-hidden="true" data-tab-icon="formula-editor" />
            {:else}
              <BarChart3 size={12} class="shrink-0 text-muted" aria-hidden="true" data-tab-icon="analytics" />
            {/if}
            <span class="max-w-56 truncate">{tab.title}</span>
          </button>

          <div class="flex items-center">
            {#if isActive}
              <button
                type="button"
                aria-label="Rename tab {tab.title}"
                title="Rename tab"
                onclick={() => startRename(tab)}
                class="inline-flex size-5 items-center justify-center rounded text-hint hover:bg-white/[0.08] hover:text-fg"
              >
                <Pencil size={11} aria-hidden="true" />
              </button>
              {#if tab.kind !== 'formula-editor'}
                <button
                  type="button"
                  aria-label="Duplicate tab {tab.title}"
                  title="Duplicate tab"
                  onclick={() => onDuplicateTab(tab.id)}
                  class="inline-flex size-5 items-center justify-center rounded text-hint hover:bg-white/[0.08] hover:text-fg"
                >
                  <Copy size={11} aria-hidden="true" />
                </button>
              {/if}
            {/if}

            <button
              type="button"
              aria-label="Close tab {tab.title}"
              title="Close tab"
              onclick={() => onCloseTab(tab.id)}
              class="inline-flex size-5 items-center justify-center rounded text-hint hover:bg-white/[0.08] hover:text-danger"
            >
              <X size={11} aria-hidden="true" />
            </button>
          </div>
        {/if}
      </div>
    {/each}

    <div class="relative" use:clickOutside={{ enabled: addMenuOpen, onClose: () => (addMenuOpen = false) }}>
      <button
        type="button"
        data-add-tab-trigger
        aria-label="Add tab"
        aria-expanded={addMenuOpen}
        title="Add tab"
        onclick={() => (addMenuOpen = !addMenuOpen)}
        class="inline-flex size-7 items-center justify-center rounded-md border text-xs font-medium transition-colors {addMenuOpen
          ? 'border-rule-strong bg-raised text-fg'
          : 'border-transparent text-muted hover:bg-white/[0.06] hover:text-fg'}"
      >
        <Plus size={13} aria-hidden="true" />
      </button>

      {#if addMenuOpen}
        <div
          data-add-tab-popover
          class="absolute top-full left-0 z-30 mt-1.5 w-72 rounded-lg border border-rule-strong bg-raised p-2.5 text-xs shadow-xl"
        >
          <div class="mb-2 flex items-center justify-between text-[11px] font-medium text-muted">
            <span>Open tab</span>
            <button
              type="button"
              aria-label="Close add tab menu"
              onclick={() => (addMenuOpen = false)}
              class="text-hint hover:text-fg"
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>

          {#if onOpenFormulaTab}
            <button
              type="button"
              data-add-formula-tab
              onclick={handleOpenFormula}
              class="mb-2 flex w-full items-center gap-2 rounded-md border border-accent/40 bg-accent-soft px-2.5 py-1.5 text-left text-[11px] font-medium text-accent transition-colors hover:border-accent/70 hover:bg-accent/20"
            >
              <SquareFunction size={13} aria-hidden="true" class="shrink-0" />
              <span>New Formula Graph</span>
            </button>
          {/if}

          {#if datasets.length === 0}
            <p class="m-0 py-2 text-center text-hint">No datasets loaded.</p>
          {:else}
            <div class="flex max-h-64 flex-col gap-1 overflow-y-auto">
              {#each datasets as dataset (dataset.id)}
                <div
                  data-add-tab-dataset={dataset.id}
                  class="flex items-center justify-between gap-2 rounded border border-rule bg-panel/70 px-2 py-1.5"
                >
                  <span class="flex min-w-0 items-center gap-1.5">
                    <span class="size-1.5 shrink-0 rounded-full" style:background-color={dataset.color}></span>
                    <span class="truncate font-mono text-[11px] text-fg">{dataset.name}</span>
                  </span>

                  <div class="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      data-add-graph-for={dataset.id}
                      onclick={() => handleOpenGraph(dataset.id)}
                      class="inline-flex h-6 items-center gap-1 rounded border border-rule bg-page px-1.5 text-[11px] text-muted transition-colors hover:border-rule-strong hover:text-fg"
                    >
                      <LineChart size={11} aria-hidden="true" />
                      Graph
                    </button>
                    <button
                      type="button"
                      data-add-analytics-for={dataset.id}
                      onclick={() => handleOpenAnalytics(dataset.id)}
                      class="inline-flex h-6 items-center gap-1 rounded border border-rule bg-page px-1.5 text-[11px] text-muted transition-colors hover:border-rule-strong hover:text-fg"
                    >
                      <BarChart3 size={11} aria-hidden="true" />
                      Analytics
                    </button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>

  {#if rightActions}
    <div data-pane-tab-actions class="ml-auto flex shrink-0 items-center gap-1.5">
      {@render rightActions()}
    </div>
  {/if}
</div>
