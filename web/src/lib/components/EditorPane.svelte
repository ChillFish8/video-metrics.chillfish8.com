<script lang="ts">
  import {
    BarChart3,
    Copy,
    Download,
    Info,
    Layers,
    LineChart,
    SlidersHorizontal,
    SquareFunction,
    X,
  } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';
  import { getDatasetColorFamily } from '../echarts';
  import { graphInteraction } from '../graphInteraction.svelte';
  import { resolveDropZone } from '../layoutTree';
  import {
    SENSITIVITY_DETENTS,
    SENSITIVITY_MAX_POS,
    SENSITIVITY_MIN_POS,
    sensitivityLabelForSigma,
    sigmaToSliderPos,
    sliderPosToSigma,
    snapSliderPos,
  } from '../sensitivityScale';
  import { EDITOR_PANE_DRAG_MIME, EDITOR_TAB_DRAG_MIME, tabDrag } from '../tabDrag.svelte';
  import type {
    DropZoneDirection,
    EditorPaneState,
    FormulaExpression,
    FormulaTab,
    GraphTab,
    MetricKind,
    OutlierDisplayMode,
    PaneOrientation,
    WorkspaceDataset,
  } from '../types';
  import Badge from '../ui/Badge.svelte';
  import Tooltip from '../ui/Tooltip.svelte';
  import AnalyticsTabView from './AnalyticsTabView.svelte';
  import FormulaEditorTabView from './FormulaEditorTabView.svelte';
  import FormulaTabView from './FormulaTabView.svelte';
  import GraphTabView from './GraphTabView.svelte';
  import PaneTabBar from './PaneTabBar.svelte';

  const DROP_ZONE_LABELS: Record<DropZoneDirection, string> = {
    left: 'Split left',
    right: 'Split right',
    top: 'Split top',
    bottom: 'Split bottom',
    center: 'Move to pane',
  };

  const DROP_ZONE_POSITION_CLASS: Record<DropZoneDirection, string> = {
    left: 'inset-y-1 left-1 w-1/2',
    right: 'inset-y-1 right-1 w-1/2',
    top: 'inset-x-1 top-1 h-1/2',
    bottom: 'inset-x-1 bottom-1 h-1/2',
    center: 'inset-1',
  };

  const OUTLIER_SENSITIVITY_TOOLTIP =
    "Controls how aggressively dips and spikes are flagged relative to nearby frames' local median (MAD). Low flags only severe spikes; Extreme catches subtle anomalies.";

  function handleSensitivityInput(tabId: string, event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    const rawPos = Number(input.value);
    const snappedPos = snapSliderPos(rawPos);
    if (input.value !== String(snappedPos)) {
      input.value = String(snappedPos);
    }

    const sigma = sliderPosToSigma(snappedPos);
    onSetOutlierSigma(tabId, sigma);
  }

  const OUTLIER_MODE_OPTIONS: readonly { mode: OutlierDisplayMode; label: string }[] = [
    { mode: 'markers', label: 'Markers' },
    { mode: 'raw', label: 'All Data' },
    { mode: 'prune', label: 'Prune' },
  ];

  interface Props {
    pane: EditorPaneState;
    paneIndex: number;
    paneCount?: number;
    isActivePane: boolean;
    flashed?: boolean;
    otherPanes: { id: string; label: string }[];
    datasets: WorkspaceDataset[];
    frameCount: number;
    frameOffset: number;
    windowStart: number;
    windowEnd: number;
    fps: number | null;
    canSplit: boolean;
    onFocusPane: () => void;
    onSelectTab: (tabId: string) => void;
    onOpenGraphTab: (datasetId: string, split?: boolean) => void;
    onFocusOrOpenGraphTab?: (datasetId: string, duplicate?: boolean) => void;
    onOpenAnalyticsTab: (datasetId: string, split?: boolean) => void;
    onOpenFormulaTab?: (split?: boolean) => void;
    onRenameTab: (tabId: string, title: string) => void;
    onDuplicateTab: (tabId: string) => void;
    onCloseTab: (tabId: string) => void;
    onReorderTabs: (fromIndex: number, toIndex: number) => void;
    onMoveTabToPane: (tabId: string, toPaneId: string) => void;
    onReceiveExternalTab: (fromPaneId: string, tabId: string, targetIndex?: number) => void;
    onDockTab: (fromPaneId: string, tabId: string, direction: DropZoneDirection) => void;
    onDockPane?: (sourcePaneId: string, direction: DropZoneDirection) => void;
    onSplitPane?: (orientation: PaneOrientation) => void;
    onClosePane?: () => void;
    onUpdateGraphTab: (tabId: string, patch: Partial<Omit<GraphTab, 'id' | 'kind'>>) => void;
    onUpdateFormulaTab?: (tabId: string, patch: Partial<Omit<FormulaTab, 'id' | 'kind'>>) => void;
    onAddFormulaExpression?: (
      tabId: string,
      initial?: { expression?: string; label?: string },
    ) => FormulaExpression | null;
    onUpdateFormulaExpression?: (
      tabId: string,
      exprId: string,
      patch: Partial<Omit<FormulaExpression, 'id'>>,
      recordHistory?: boolean,
    ) => void;
    onRemoveFormulaExpression?: (tabId: string, exprId: string) => void;
    onReorderFormulaExpressions?: (tabId: string, fromIndex: number, toIndex: number) => void;
    detachedFormulaTabIds?: ReadonlySet<string>;
    resolveFormulaTab?: (formulaTabId: string) => { paneId: string; tab: FormulaTab } | null;
    onDetachFormulaEditor?: (formulaTabId: string) => void;
    onFocusTab?: (paneId: string, tabId: string) => void;
    onSetMetric: (datasetId: string, metric: MetricKind) => void;
    onSetQnormExp?: (datasetId: string, qnormExp: number) => void;
    onSetOutlierSigma: (tabId: string, sigma: number) => void;
    onSetDatasetOutlierSigma: (datasetId: string, sigma: number) => void;
    onToggleOverlay: (tabId: string, datasetId: string) => void;
    onWindowChange: (startLocal: number, endLocal: number) => void;
    onZoomToFrame: (displayFrame: number, radius?: number) => void;
  }

  let {
    pane,
    paneIndex,
    isActivePane,
    flashed = false,
    otherPanes,
    datasets,
    frameCount,
    frameOffset,
    windowStart,
    windowEnd,
    fps,
    canSplit,
    onFocusPane,
    onSelectTab,
    onOpenGraphTab,
    onFocusOrOpenGraphTab,
    onOpenAnalyticsTab,
    onOpenFormulaTab,
    onRenameTab,
    onDuplicateTab,
    onCloseTab,
    onReorderTabs,
    onMoveTabToPane,
    onReceiveExternalTab,
    onDockTab,
    onDockPane,
    onUpdateGraphTab,
    onUpdateFormulaTab,
    onAddFormulaExpression,
    onUpdateFormulaExpression,
    onRemoveFormulaExpression,
    onReorderFormulaExpressions,
    detachedFormulaTabIds,
    resolveFormulaTab,
    onDetachFormulaEditor,
    onFocusTab,
    onSetMetric,
    onSetOutlierSigma,
    onSetDatasetOutlierSigma,
    onToggleOverlay,
    onWindowChange,
    onZoomToFrame,
  }: Props = $props();

  const HOVER_FOCUS_DELAY_MS = 600;
  const SCROLL_FOCUS_COOLDOWN_MS = 350;

  let sectionEl: HTMLElement | undefined = $state();
  let bodyEl: HTMLDivElement | undefined = $state();
  let graphTabViewRef: GraphTabView | undefined = $state();
  let formulaTabViewRef: FormulaTabView | undefined = $state();
  let dropZone = $state<DropZoneDirection | null>(null);
  let overlaysOpen = $state(false);
  let saveMenuOpen = $state(false);
  let settingsOpen = $state(false);
  let savingPng = $state(false);
  let copyingPng = $state(false);
  let isHovered = false;
  let lastScrollAt = Number.NEGATIVE_INFINITY;
  let hoverFocusTimer: ReturnType<typeof setTimeout> | null = null;

  const activeTab = $derived(pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0] ?? null);
  const activeGraphTab = $derived(activeTab?.kind === 'graph' ? activeTab : null);
  const activeFormulaTab = $derived(activeTab?.kind === 'formula' ? activeTab : null);

  const activeGraphDatasets = $derived(
    activeGraphTab
      ? activeGraphTab.datasetIds
          .map((datasetId) => datasets.find((dataset) => dataset.id === datasetId))
          .filter((dataset): dataset is WorkspaceDataset => dataset !== undefined)
      : [],
  );

  const activeGraphPrimaryDataset = $derived(activeGraphDatasets[0] ?? null);
  const activeGraphOverlayDatasets = $derived(activeGraphDatasets.slice(1));
  const primaryColorFamily = getDatasetColorFamily(0);

  const analyticsDataset = $derived(
    activeTab?.kind === 'analytics' ? (datasets.find((dataset) => dataset.id === activeTab.datasetId) ?? null) : null,
  );

  let lastActiveTabId: string | null = null;

  $effect(() => {
    const nextTabId = activeTab?.id ?? null;
    if (nextTabId !== lastActiveTabId) {
      lastActiveTabId = nextTabId;
      overlaysOpen = false;
      saveMenuOpen = false;
      settingsOpen = false;
    }
  });

  $effect(() => {
    if (flashed) {
      sectionEl?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
  });

  function clearHoverFocusTimer(): void {
    if (hoverFocusTimer !== null) {
      clearTimeout(hoverFocusTimer);
      hoverFocusTimer = null;
    }
  }

  function scheduleHoverFocus(): void {
    if (isActivePane || !isHovered || hoverFocusTimer !== null) {
      return;
    }

    if (Date.now() - lastScrollAt < SCROLL_FOCUS_COOLDOWN_MS) {
      return;
    }

    hoverFocusTimer = setTimeout(() => {
      hoverFocusTimer = null;
      if (!isActivePane && isHovered && Date.now() - lastScrollAt >= SCROLL_FOCUS_COOLDOWN_MS) {
        onFocusPane();
      }
    }, HOVER_FOCUS_DELAY_MS);
  }

  function handleAnyScroll(): void {
    lastScrollAt = Date.now();
    clearHoverFocusTimer();
  }

  function handlePaneFocus(): void {
    clearHoverFocusTimer();
    onFocusPane();
  }

  function handlePanePointerEnter(): void {
    isHovered = true;
    scheduleHoverFocus();
  }

  function handlePanePointerMove(): void {
    if (!isHovered) {
      isHovered = true;
    }
    scheduleHoverFocus();
  }

  function handlePanePointerLeave(): void {
    isHovered = false;
    clearHoverFocusTimer();
  }

  $effect(() => {
    if (isActivePane) {
      clearHoverFocusTimer();
    }
    return () => {
      clearHoverFocusTimer();
    };
  });

  function resolveOverlayMenuColor(dataset: WorkspaceDataset): string {
    const activeIndex = activeGraphDatasets.findIndex((entry) => entry.id === dataset.id);
    if (activeIndex >= 0) {
      return getDatasetColorFamily(activeIndex).primary;
    }

    return dataset.color;
  }

  function toggleOverlaysMenu(): void {
    const next = !overlaysOpen;
    overlaysOpen = next;
    if (next) {
      saveMenuOpen = false;
      settingsOpen = false;
    }
  }

  function toggleSaveMenu(): void {
    const next = !saveMenuOpen;
    saveMenuOpen = next;
    if (next) {
      overlaysOpen = false;
      settingsOpen = false;
    }
  }

  function toggleSettingsMenu(): void {
    const next = !settingsOpen;
    settingsOpen = next;
    if (next) {
      overlaysOpen = false;
      saveMenuOpen = false;
    }
  }

  async function handleSavePng(): Promise<void> {
    saveMenuOpen = false;
    const exporter = activeFormulaTab !== null ? formulaTabViewRef : graphTabViewRef;
    if (!exporter) {
      return;
    }

    savingPng = true;
    try {
      await exporter.savePng();
    } finally {
      savingPng = false;
    }
  }

  async function handleCopyPng(): Promise<void> {
    saveMenuOpen = false;
    const exporter = activeFormulaTab !== null ? formulaTabViewRef : graphTabViewRef;
    if (!exporter) {
      return;
    }

    copyingPng = true;
    try {
      await exporter.copyPng();
    } finally {
      copyingPng = false;
    }
  }

  function hasTabDrag(event: DragEvent): boolean {
    if (tabDrag.current !== null) {
      return true;
    }

    const types = event.dataTransfer?.types;
    if (!types) {
      return false;
    }

    const typeList = Array.from(types);
    return typeList.includes(EDITOR_TAB_DRAG_MIME) || typeList.includes(EDITOR_PANE_DRAG_MIME);
  }

  function isSplitAllowed(): boolean {
    if (tabDrag.current?.kind === 'pane') {
      return true;
    }

    if (canSplit) {
      return true;
    }

    return (
      tabDrag.current !== null &&
      tabDrag.current.kind === 'tab' &&
      tabDrag.current.paneId !== pane.id &&
      tabDrag.current.sourceTabCount === 1
    );
  }

  function parseDropPayload(
    event: DragEvent,
  ): { kind: 'pane'; paneId: string } | { kind: 'tab'; paneId: string; tabId: string } | null {
    const rawPane = event.dataTransfer?.getData(EDITOR_PANE_DRAG_MIME);
    if (rawPane) {
      try {
        const parsed = JSON.parse(rawPane) as { paneId?: unknown };
        if (typeof parsed.paneId === 'string') {
          return { kind: 'pane', paneId: parsed.paneId };
        }
      } catch {
        // Fall through to tab payload or shared drag state.
      }
    }

    const raw = event.dataTransfer?.getData(EDITOR_TAB_DRAG_MIME);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { paneId?: unknown; tabId?: unknown };
        if (typeof parsed.paneId === 'string' && typeof parsed.tabId === 'string') {
          return { kind: 'tab', paneId: parsed.paneId, tabId: parsed.tabId };
        }
      } catch {
        // Fall through to shared drag state.
      }
    }

    if (tabDrag.current !== null) {
      if (tabDrag.current.kind === 'pane') {
        return { kind: 'pane', paneId: tabDrag.current.paneId };
      }

      return {
        kind: 'tab',
        paneId: tabDrag.current.paneId,
        tabId: tabDrag.current.tabId,
      };
    }

    return null;
  }

  function handleBodyDragOver(event: DragEvent): void {
    if (!hasTabDrag(event)) {
      return;
    }

    if (tabDrag.current?.kind === 'pane') {
      if (tabDrag.current.paneId === pane.id) {
        dropZone = null;
        return;
      }

      event.preventDefault();
      const rect = (bodyEl ?? (event.currentTarget as HTMLElement)).getBoundingClientRect();
      dropZone = resolveDropZone(event.clientX, event.clientY, rect, true);
      return;
    }

    if (tabDrag.current !== null && tabDrag.current.paneId === pane.id && pane.tabs.length <= 1) {
      dropZone = null;
      return;
    }

    event.preventDefault();
    const rect = (bodyEl ?? (event.currentTarget as HTMLElement)).getBoundingClientRect();
    const candidate = resolveDropZone(event.clientX, event.clientY, rect, isSplitAllowed());

    if (tabDrag.current !== null && tabDrag.current.paneId === pane.id && candidate === 'center') {
      dropZone = null;
      return;
    }

    dropZone = candidate;
  }

  function handleBodyDrop(event: DragEvent): void {
    if (!hasTabDrag(event)) {
      return;
    }

    event.preventDefault();
    const activeDropZone = dropZone;
    dropZone = null;

    const payload = parseDropPayload(event);
    if (!payload) {
      tabDrag.end();
      return;
    }

    const rect = (bodyEl ?? (event.currentTarget as HTMLElement)).getBoundingClientRect();
    if (payload.kind === 'pane') {
      if (payload.paneId !== pane.id) {
        const resolvedDirection = activeDropZone ?? resolveDropZone(event.clientX, event.clientY, rect, true);
        onDockPane?.(payload.paneId, resolvedDirection);
      }
      tabDrag.end();
      return;
    }

    if (payload.paneId === pane.id && pane.tabs.length <= 1) {
      tabDrag.end();
      return;
    }

    const resolvedDirection = activeDropZone ?? resolveDropZone(event.clientX, event.clientY, rect, isSplitAllowed());

    if (payload.paneId === pane.id && resolvedDirection === 'center') {
      tabDrag.end();
      return;
    }

    onDockTab(payload.paneId, payload.tabId, resolvedDirection);
    tabDrag.end();
  }

  function handleBodyDragLeave(event: DragEvent): void {
    const current = event.currentTarget as HTMLElement;
    if (current.contains(event.relatedTarget as Node | null)) {
      return;
    }

    dropZone = null;
  }
  function handleGraphZoomToFrame(displayFrame: number, radius?: number): void {
    graphInteraction.pulseFrame(displayFrame);
    onZoomToFrame(displayFrame, radius);
  }
</script>

<svelte:window ondragend={() => (dropZone = null)} onscrollcapture={handleAnyScroll} />

{#snippet graphTabActions()}
  {#if activeGraphTab !== null && activeGraphPrimaryDataset !== null}
    {@const graphTab = activeGraphTab}
    {@const primaryDataset = activeGraphPrimaryDataset}

    <div class="relative" use:clickOutside={{ enabled: overlaysOpen, onClose: () => (overlaysOpen = false) }}>
      <button
        type="button"
        data-dataset-overlays-trigger
        aria-expanded={overlaysOpen}
        onclick={toggleOverlaysMenu}
        class="inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors {overlaysOpen
          ? 'border-rule-strong bg-raised text-fg'
          : 'border-rule bg-panel text-muted hover:border-rule-strong hover:text-fg'}"
      >
        <Layers size={12} aria-hidden="true" />
        <span>Overlay</span>
        {#if activeGraphOverlayDatasets.length > 0}
          <Badge tone="neutral" mono>+{activeGraphOverlayDatasets.length}</Badge>
        {/if}
      </button>

      {#if overlaysOpen}
        <div
          data-dataset-overlays-popover
          class="absolute top-full right-0 z-30 mt-1.5 w-64 rounded-lg border border-rule-strong bg-raised p-3 text-xs shadow-xl"
        >
          <div class="mb-2 flex items-center justify-between text-[11px] font-medium text-muted">
            <span class="inline-flex items-center gap-1">
              <Layers size={12} aria-hidden="true" />
              Overlays
            </span>
            <button
              type="button"
              aria-label="Close overlays menu"
              onclick={() => (overlaysOpen = false)}
              class="text-hint hover:text-fg"
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>

          <div class="flex max-h-56 flex-col gap-1.5 overflow-y-auto">
            {#each datasets as dataset (dataset.id)}
              {@const isPrimary = dataset.id === primaryDataset.id}
              {@const isChecked = graphTab.datasetIds.includes(dataset.id)}
              <label
                class="flex items-center justify-between gap-2 rounded px-1.5 py-1 text-fg {isPrimary
                  ? 'cursor-default opacity-80'
                  : 'cursor-pointer hover:bg-white/[0.05]'}"
              >
                <span class="flex min-w-0 items-center gap-1.5">
                  <span class="size-1.5 shrink-0 rounded-full" style:background-color={resolveOverlayMenuColor(dataset)}
                  ></span>
                  <span class="truncate font-mono text-[11px]">{dataset.name}</span>
                  {#if isPrimary}
                    <span class="shrink-0 text-[10px] text-hint">(primary)</span>
                  {/if}
                </span>
                <input
                  type="checkbox"
                  data-overlay-checkbox={dataset.id}
                  checked={isChecked}
                  disabled={isPrimary}
                  onchange={() => onToggleOverlay(graphTab.id, dataset.id)}
                  class="accent-accent"
                />
              </label>
            {/each}
          </div>
        </div>
      {/if}
    </div>

    <button
      type="button"
      data-open-analytics
      onclick={() => onOpenAnalyticsTab(primaryDataset.id, false)}
      class="inline-flex h-7 items-center gap-1.5 rounded-md border border-rule bg-panel px-2 text-xs font-medium text-muted transition-colors hover:border-rule-strong hover:text-fg"
    >
      <BarChart3 size={12} aria-hidden="true" />
      <span>Analytics</span>
    </button>

    <div class="relative" use:clickOutside={{ enabled: saveMenuOpen, onClose: () => (saveMenuOpen = false) }}>
      <button
        type="button"
        data-save-chart-trigger
        aria-expanded={saveMenuOpen}
        aria-haspopup="menu"
        onclick={toggleSaveMenu}
        class="inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors {saveMenuOpen
          ? 'border-rule-strong bg-raised text-fg'
          : 'border-rule bg-panel text-muted hover:border-rule-strong hover:text-fg'}"
      >
        <Download size={12} aria-hidden="true" />
        <span>Save</span>
      </button>

      {#if saveMenuOpen}
        <div
          role="menu"
          data-save-chart-popover
          class="absolute top-full right-0 z-30 mt-1.5 w-40 rounded-lg border border-rule-strong bg-raised p-1 text-xs shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            data-save-png-action
            aria-label="Save PNG"
            disabled={savingPng}
            onclick={handleSavePng}
            class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-fg transition-colors hover:bg-white/[0.06] disabled:opacity-50"
          >
            <Download size={12} aria-hidden="true" />
            <span>Save PNG</span>
          </button>

          <button
            type="button"
            role="menuitem"
            data-copy-png-action
            aria-label="Copy PNG"
            disabled={copyingPng}
            onclick={handleCopyPng}
            class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-fg transition-colors hover:bg-white/[0.06] disabled:opacity-50"
          >
            <Copy size={12} aria-hidden="true" />
            <span>Copy PNG</span>
          </button>
        </div>
      {/if}
    </div>

    <div class="relative" use:clickOutside={{ enabled: settingsOpen, onClose: () => (settingsOpen = false) }}>
      <Tooltip text="Chart settings" side="bottom">
        <button
          type="button"
          data-chart-settings-trigger
          aria-label="Chart settings"
          aria-expanded={settingsOpen}
          onclick={toggleSettingsMenu}
          class="inline-flex size-7 items-center justify-center rounded-md border transition-colors {settingsOpen
            ? 'border-rule-strong bg-raised text-fg'
            : 'border-rule bg-panel text-muted hover:border-rule-strong hover:text-fg'}"
        >
          <SlidersHorizontal size={13} aria-hidden="true" />
        </button>
      </Tooltip>

      {#if settingsOpen}
        {@const sensitivityPos = sigmaToSliderPos(graphTab.outlierSigma)}
        {@const sensitivityLabel = sensitivityLabelForSigma(graphTab.outlierSigma)}
        <div
          data-chart-settings-popover
          class="absolute top-full right-0 z-30 mt-1.5 w-72 rounded-lg border border-rule-strong bg-raised p-3 text-xs shadow-xl"
        >
          <div class="mb-2.5 flex items-center justify-between text-[11px] font-medium text-muted">
            <span class="inline-flex items-center gap-1">
              <SlidersHorizontal size={12} aria-hidden="true" />
              Chart Settings
            </span>
            <button
              type="button"
              aria-label="Close chart settings menu"
              onclick={() => (settingsOpen = false)}
              class="text-hint hover:text-fg"
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>

          <div class="mb-3">
            <span class="mb-1.5 block text-[11px] text-muted">Outliers</span>
            <div role="group" aria-label="Outlier display mode" class="grid grid-cols-3 gap-1">
              {#each OUTLIER_MODE_OPTIONS as option (option.mode)}
                {@const selected = graphTab.outlierMode === option.mode}
                <button
                  type="button"
                  data-outlier-mode={option.mode}
                  aria-pressed={selected}
                  onclick={() => onUpdateGraphTab(graphTab.id, { outlierMode: option.mode })}
                  class="rounded border px-1.5 py-1 text-[11px] font-medium transition-colors {selected
                    ? 'border-rule-strong bg-panel text-fg'
                    : 'border-rule bg-page text-muted hover:text-fg'}"
                >
                  {option.label}
                </button>
              {/each}
            </div>
          </div>

          <div class="mb-3 border-t border-rule pt-2.5">
            <div class="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-muted">
              <span class="inline-flex items-center gap-1">
                <span>Outlier sensitivity</span>
                <Tooltip text={OUTLIER_SENSITIVITY_TOOLTIP} side="top">
                  <span
                    data-outlier-sensitivity-help
                    aria-label={OUTLIER_SENSITIVITY_TOOLTIP}
                    class="inline-flex cursor-help items-center text-hint transition-colors hover:text-fg"
                  >
                    <Info size={12} aria-hidden="true" />
                  </span>
                </Tooltip>
              </span>
              <span data-outlier-sensitivity-label class="font-medium text-fg">{sensitivityLabel}</span>
            </div>
            <input
              type="range"
              min={SENSITIVITY_MIN_POS}
              max={SENSITIVITY_MAX_POS}
              step="1"
              value={sensitivityPos}
              data-outlier-sensitivity-slider
              aria-label="Outlier sensitivity"
              aria-valuetext={sensitivityLabel}
              oninput={(event) => handleSensitivityInput(graphTab.id, event)}
              class="h-1.5 w-full cursor-pointer accent-accent"
            />
            <div aria-hidden="true" class="pointer-events-none relative mx-1.5 mt-0.5 h-1.5">
              {#each SENSITIVITY_DETENTS as detent (detent.pos)}
                <span
                  data-sensitivity-tick={detent.pos}
                  style:left="{detent.pos}%"
                  class="absolute top-0 h-1.5 w-px -translate-x-1/2 rounded-full bg-hint/60"
                ></span>
              {/each}
            </div>
            <div class="relative mt-0.5 h-3.5 text-[10px] text-hint">
              {#each SENSITIVITY_DETENTS as detent (detent.pos)}
                <span
                  style:left="{detent.pos}%"
                  class="absolute top-0 {detent.pos === 0
                    ? ''
                    : detent.pos === 100
                      ? '-translate-x-full'
                      : '-translate-x-1/2'}"
                >
                  {detent.label}
                </span>
              {/each}
            </div>
          </div>

          {#if primaryDataset.metric === 'butteraugli'}
            <div class="mb-3 flex flex-col gap-1.5 border-t border-rule pt-2.5">
              <span class="text-[11px] text-muted">Butteraugli norms</span>

              <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
                <span class="inline-flex items-center gap-1.5">
                  <span class="size-1.5 shrink-0 rounded-full" style:background-color={primaryColorFamily.primary}
                  ></span>
                  <span>3-norm</span>
                </span>
                <input
                  type="checkbox"
                  data-norm-toggle="three"
                  checked={graphTab.showThreeNorm}
                  onchange={(event) =>
                    onUpdateGraphTab(graphTab.id, { showThreeNorm: (event.currentTarget as HTMLInputElement).checked })}
                  class="accent-accent"
                />
              </label>

              {#if primaryDataset.qnorm !== null}
                <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
                  <span class="inline-flex items-center gap-1.5">
                    <span class="size-1.5 shrink-0 rounded-full" style:background-color={primaryColorFamily.secondary}
                    ></span>
                    <span>Q-norm</span>
                  </span>
                  <input
                    type="checkbox"
                    data-norm-toggle="qnorm"
                    checked={graphTab.showQnorm}
                    onchange={(event) =>
                      onUpdateGraphTab(graphTab.id, { showQnorm: (event.currentTarget as HTMLInputElement).checked })}
                    class="accent-accent"
                  />
                </label>
              {/if}

              {#if primaryDataset.infNorm !== null}
                <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
                  <span class="inline-flex items-center gap-1.5">
                    <span class="size-1.5 shrink-0 rounded-full" style:background-color={primaryColorFamily.tertiary}
                    ></span>
                    <span>inf-norm</span>
                  </span>
                  <input
                    type="checkbox"
                    data-norm-toggle="inf"
                    checked={graphTab.showInfNorm}
                    onchange={(event) =>
                      onUpdateGraphTab(graphTab.id, { showInfNorm: (event.currentTarget as HTMLInputElement).checked })}
                    class="accent-accent"
                  />
                </label>
              {/if}
            </div>
          {/if}

          <div class="flex flex-col gap-1.5 border-t border-rule pt-2.5">
            <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
              <span>Scene Shifts</span>
              <input
                type="checkbox"
                data-setting-shifts
                checked={graphTab.showShifts}
                onchange={(event) =>
                  onUpdateGraphTab(graphTab.id, { showShifts: (event.currentTarget as HTMLInputElement).checked })}
                class="accent-accent"
              />
            </label>

            <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
              <span>Rolling Median</span>
              <input
                type="checkbox"
                data-setting-rolling
                checked={graphTab.showRollingBaseline}
                onchange={(event) =>
                  onUpdateGraphTab(graphTab.id, {
                    showRollingBaseline: (event.currentTarget as HTMLInputElement).checked,
                  })}
                class="accent-accent"
              />
            </label>

            <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
              <span>Reference Bands</span>
              <input
                type="checkbox"
                data-setting-bands
                checked={graphTab.showReferenceBands}
                onchange={(event) =>
                  onUpdateGraphTab(graphTab.id, {
                    showReferenceBands: (event.currentTarget as HTMLInputElement).checked,
                  })}
                class="accent-accent"
              />
            </label>

            <label class="flex cursor-pointer items-center justify-between gap-2 text-fg">
              <span>Invert Y</span>
              <input
                type="checkbox"
                data-setting-invert-y
                checked={graphTab.invertY}
                onchange={(event) =>
                  onUpdateGraphTab(graphTab.id, { invertY: (event.currentTarget as HTMLInputElement).checked })}
                class="accent-accent"
              />
            </label>
          </div>
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet formulaTabActions()}
  {#if activeFormulaTab !== null}
    <div class="relative" use:clickOutside={{ enabled: saveMenuOpen, onClose: () => (saveMenuOpen = false) }}>
      <button
        type="button"
        data-save-chart-trigger
        aria-expanded={saveMenuOpen}
        aria-haspopup="menu"
        onclick={toggleSaveMenu}
        class="inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors {saveMenuOpen
          ? 'border-rule-strong bg-raised text-fg'
          : 'border-rule bg-panel text-muted hover:border-rule-strong hover:text-fg'}"
      >
        <Download size={12} aria-hidden="true" />
        <span>Save</span>
      </button>

      {#if saveMenuOpen}
        <div
          role="menu"
          data-save-chart-popover
          class="absolute top-full right-0 z-30 mt-1.5 w-40 rounded-lg border border-rule-strong bg-raised p-1 text-xs shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            data-save-png-action
            aria-label="Save PNG"
            disabled={savingPng}
            onclick={handleSavePng}
            class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-fg transition-colors hover:bg-white/[0.06] disabled:opacity-50"
          >
            <Download size={12} aria-hidden="true" />
            <span>Save PNG</span>
          </button>

          <button
            type="button"
            role="menuitem"
            data-copy-png-action
            aria-label="Copy PNG"
            disabled={copyingPng}
            onclick={handleCopyPng}
            class="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-fg transition-colors hover:bg-white/[0.06] disabled:opacity-50"
          >
            <Copy size={12} aria-hidden="true" />
            <span>Copy PNG</span>
          </button>
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
  bind:this={sectionEl}
  data-editor-pane={pane.id}
  data-active-pane={isActivePane ? 'true' : 'false'}
  data-pane-active={isActivePane ? 'true' : 'false'}
  data-pane-flashed={flashed ? 'true' : 'false'}
  aria-label="Editor pane {paneIndex + 1}"
  onpointerdowncapture={handlePaneFocus}
  onmousedown={handlePaneFocus}
  onpointerenter={handlePanePointerEnter}
  onpointermove={handlePanePointerMove}
  onpointerleave={handlePanePointerLeave}
  class="flex min-h-0 min-w-0 flex-1 flex-col rounded-lg border bg-panel transition-shadow {isActivePane
    ? 'border-accent/60'
    : 'border-rule'} {flashed ? 'ring-2 ring-accent/80' : isActivePane ? 'ring-1 ring-accent/25' : ''}"
>
  <PaneTabBar
    paneId={pane.id}
    {paneIndex}
    tabs={pane.tabs}
    activeTabId={activeTab?.id ?? null}
    {datasets}
    {otherPanes}
    rightActions={activeGraphTab !== null && activeGraphPrimaryDataset !== null
      ? graphTabActions
      : activeFormulaTab !== null
        ? formulaTabActions
        : undefined}
    {onSelectTab}
    onOpenGraphTab={(datasetId) => onOpenGraphTab(datasetId, false)}
    onOpenAnalyticsTab={(datasetId) => onOpenAnalyticsTab(datasetId, false)}
    onOpenFormulaTab={onOpenFormulaTab ? () => onOpenFormulaTab(false) : undefined}
    {onRenameTab}
    {onDuplicateTab}
    {onCloseTab}
    {onReorderTabs}
    {onMoveTabToPane}
    {onReceiveExternalTab}
  />

  <div
    bind:this={bodyEl}
    role="presentation"
    data-editor-pane-body={pane.id}
    ondragover={handleBodyDragOver}
    ondrop={handleBodyDrop}
    ondragleave={handleBodyDragLeave}
    class="relative flex min-h-0 flex-1 flex-col"
  >
    <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {#if activeTab?.kind === 'graph'}
        <GraphTabView
          bind:this={graphTabViewRef}
          tab={activeTab}
          {datasets}
          {frameCount}
          {frameOffset}
          {windowStart}
          {windowEnd}
          {fps}
          hideInlineActions
          wheelZoomEnabled={isActivePane}
          onRequestFocus={handlePaneFocus}
          onUpdateTab={(patch) => onUpdateGraphTab(activeTab.id, patch)}
          {onSetMetric}
          onToggleOverlay={(datasetId) => onToggleOverlay(activeTab.id, datasetId)}
          {onWindowChange}
          onZoomToFrame={handleGraphZoomToFrame}
        />
      {:else if activeTab?.kind === 'analytics' && analyticsDataset !== null}
        <AnalyticsTabView
          dataset={analyticsDataset}
          {fps}
          {onSetMetric}
          onSetOutlierSigma={(sigma) => onSetDatasetOutlierSigma(analyticsDataset.id, sigma)}
          {onZoomToFrame}
          onOpenGraph={(datasetId, duplicate) => {
            if (onFocusOrOpenGraphTab) {
              onFocusOrOpenGraphTab(datasetId, Boolean(duplicate));
            } else {
              onOpenGraphTab(datasetId, Boolean(duplicate));
            }
          }}
        />
      {:else if activeTab?.kind === 'formula'}
        <FormulaTabView
          bind:this={formulaTabViewRef}
          tab={activeTab}
          {datasets}
          {frameCount}
          {frameOffset}
          {windowStart}
          {windowEnd}
          {fps}
          wheelZoomEnabled={isActivePane}
          editorDetached={detachedFormulaTabIds?.has(activeTab.id) ?? false}
          onRequestFocus={handlePaneFocus}
          onUpdateTab={(patch) => onUpdateFormulaTab?.(activeTab.id, patch)}
          onAddExpression={(initial) => onAddFormulaExpression?.(activeTab.id, initial) ?? null}
          onUpdateExpression={(exprId, patch, recordHistory) =>
            onUpdateFormulaExpression?.(activeTab.id, exprId, patch, recordHistory)}
          onRemoveExpression={(exprId) => onRemoveFormulaExpression?.(activeTab.id, exprId)}
          onReorderExpressions={onReorderFormulaExpressions
            ? (fromIndex, toIndex) => onReorderFormulaExpressions(activeTab.id, fromIndex, toIndex)
            : undefined}
          onDetachEditor={onDetachFormulaEditor ? () => onDetachFormulaEditor(activeTab.id) : undefined}
          {onWindowChange}
        />
      {:else if activeTab?.kind === 'formula-editor'}
        {@const linkedFormula = resolveFormulaTab?.(activeTab.formulaTabId) ?? null}
        {#if linkedFormula !== null}
          <FormulaEditorTabView
            formulaTab={linkedFormula.tab}
            {datasets}
            {frameCount}
            {frameOffset}
            {fps}
            onAddExpression={(initial) => onAddFormulaExpression?.(linkedFormula.tab.id, initial) ?? null}
            onUpdateExpression={(exprId, patch, recordHistory) =>
              onUpdateFormulaExpression?.(linkedFormula.tab.id, exprId, patch, recordHistory)}
            onRemoveExpression={(exprId) => onRemoveFormulaExpression?.(linkedFormula.tab.id, exprId)}
            onReorderExpressions={onReorderFormulaExpressions
              ? (fromIndex, toIndex) => onReorderFormulaExpressions(linkedFormula.tab.id, fromIndex, toIndex)
              : undefined}
            onFocusGraphTab={onFocusTab ? () => onFocusTab(linkedFormula.paneId, linkedFormula.tab.id) : undefined}
          />
        {/if}
      {:else}
        <div
          data-empty-pane-launcher
          class="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center"
        >
          <p class="m-0 text-sm font-medium text-fg">No tabs open in this pane</p>
          <p class="m-0 max-w-sm text-xs text-muted">Open a graph, formula, or analytics tab for any loaded dataset.</p>

          {#if onOpenFormulaTab}
            <button
              type="button"
              data-empty-open-formula
              onclick={() => onOpenFormulaTab(false)}
              class="inline-flex h-7 items-center gap-1.5 rounded-md border border-accent/50 bg-accent-soft px-3 text-xs font-medium text-accent transition-colors hover:border-accent/80 hover:bg-accent/20"
            >
              <SquareFunction size={13} aria-hidden="true" />
              <span>New Formula Graph</span>
            </button>
          {/if}

          {#if datasets.length > 0}
            <div class="mt-2 flex w-full max-w-md flex-col gap-1.5">
              {#each datasets as dataset (dataset.id)}
                <div
                  class="flex items-center justify-between gap-2 rounded-md border border-rule bg-page px-3 py-2 text-xs"
                >
                  <span class="flex min-w-0 items-center gap-2">
                    <span class="size-2 shrink-0 rounded-full" style:background-color={dataset.color}></span>
                    <span class="truncate font-mono text-fg">{dataset.name}</span>
                  </span>

                  <div class="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      data-empty-open-graph={dataset.id}
                      onclick={() => onOpenGraphTab(dataset.id, false)}
                      class="inline-flex h-6 items-center gap-1 rounded border border-rule bg-panel px-2 text-[11px] text-muted transition-colors hover:border-rule-strong hover:text-fg"
                    >
                      <LineChart size={11} aria-hidden="true" />
                      Graph
                    </button>
                    <button
                      type="button"
                      data-empty-open-analytics={dataset.id}
                      onclick={() => onOpenAnalyticsTab(dataset.id, false)}
                      class="inline-flex h-6 items-center gap-1 rounded border border-rule bg-panel px-2 text-[11px] text-muted transition-colors hover:border-rule-strong hover:text-fg"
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

    {#if dropZone !== null}
      <div class="pointer-events-none absolute inset-0 z-20">
        <div
          class="absolute flex items-center justify-center rounded-md border-2 border-accent/70 bg-accent/15 backdrop-blur-[1px] transition-all duration-100 {DROP_ZONE_POSITION_CLASS[
            dropZone
          ]}"
        >
          <span
            data-drop-zone-overlay={dropZone}
            class="rounded-full border border-accent/60 bg-raised/95 px-2.5 py-1 text-[11px] font-medium text-fg shadow-md"
          >
            {dropZone === 'center' && tabDrag.current?.kind === 'pane' ? 'Merge into pane' : DROP_ZONE_LABELS[dropZone]}
          </span>
        </div>
      </div>
    {/if}
  </div>
</section>
