import { getDatasetColorFamily } from '../echarts';
import {
  appendLeafToBottom,
  buildBalancedSplitTree,
  collectLeafPaneIds,
  createLeafNode,
  equalizeSplitRatios,
  getRootOrientation,
  removeLeafFromTree,
  splitLeafInTree,
  updateSplitRatio,
} from '../layoutTree';
import { defaultInvertY } from '../metricScale';
import { generateSampleDatasets } from '../sampleData';
import {
  buildShareBundle,
  isShareBundleJson,
  parseShareBundle,
  type BuildShareBundleOptions,
  type ParsedShareBundle,
  type ShareBundleBuildResult,
} from '../shareBundle';
import type {
  AnalyticsReport,
  AnalyticsTab,
  DropZoneDirection,
  EditorPaneState,
  EditorTab,
  GraphTab,
  HighlightRange,
  LayoutNode,
  MetricKind,
  PaneOrientation,
  ParsedDataset,
  ShareBundleQuality,
  ShareDecodeResult,
  ShareEncodeResult,
  ShareGraphSettings,
  WorkspaceDataset,
} from '../types';
import { serializeWorkspaceSnapshot, type SavedSessionSnapshot } from '../storage/sessionsDb';
import { clearShareHashFromHistory, extractSharePayloadFromUrl } from '../urlShare';
import { analyzeSeries, decodeSharePayload, encodeSharePayload, parseFfvshipJson } from '../wasm/client';
import {
  buildShareEncodeRequest,
  hydrateRestoredWorkspace,
  hydrateSharePanes,
  normalizeHighlightRanges,
  offsetReportFrames,
  type BuildShareOptions,
  type RestorableDatasetEntry,
} from './workspaceShare';

export type { BuildShareBundleOptions, ShareBundleBuildResult } from '../shareBundle';
export type { BuildShareOptions } from './workspaceShare';
export type {
  AnalyticsTab,
  DropZoneDirection,
  EditorPaneState,
  EditorTab,
  EditorTabKind,
  GraphTab,
  HighlightRange,
  LayoutNode,
  OutlierDisplayMode,
  PaneOrientation,
  ShareBundleQuality,
  WorkspaceDataset,
} from '../types';

export interface ShareBannerInfo {
  precision: ShareBundleQuality;
  datasetCount: number;
  startFrameOffset: number;
  frameCount: number;
}

export interface IngestError {
  filename: string;
  message: string;
}

export interface IngestResult {
  added: WorkspaceDataset[];
  errors: IngestError[];
}

export const MAX_EDITOR_PANES = 8;

const DEFAULT_OUTLIER_SIGMA = 3.5;

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(length - 1, Math.trunc(index)));
}

function reorderList<T>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (items.length <= 1) return items;
  const from = clampIndex(fromIndex, items.length);
  const to = clampIndex(toIndex, items.length);
  if (from === to) return items;

  const copy = items.slice();
  const [moved] = copy.splice(from, 1);
  copy.splice(to, 0, moved);
  return copy;
}

export class WorkspaceStore {
  datasets: WorkspaceDataset[] = $state([]);
  panes: EditorPaneState[] = $state([]);
  layoutTree: LayoutNode | null = $state(null);
  activePaneId: string | null = $state(null);
  paneOrientation: PaneOrientation = $state('horizontal');
  startFrameOffset = $state(0);
  windowStart = $state(0);
  windowEnd = $state(0);
  fps: number | null = $state(null);
  highlightRanges: HighlightRange[] = $state([]);
  drawerOpen = $state(false);
  sharedBanner: ShareBannerInfo | null = $state(null);
  bootError: string | null = $state(null);

  private nextId = 1;
  private colorCursor = 0;

  get hasDatasets(): boolean {
    return this.datasets.length > 0;
  }

  get frameCount(): number {
    return this.datasets[0]?.frameCount ?? 0;
  }

  get maxLocalFrame(): number {
    return Math.max(this.frameCount - 1, 0);
  }

  get displayWindowStart(): number {
    return this.startFrameOffset + this.windowStart;
  }

  get displayWindowEnd(): number {
    return this.startFrameOffset + this.windowEnd;
  }

  get isWindowZoomed(): boolean {
    return this.frameCount > 0 && (this.windowStart > 0 || this.windowEnd < this.maxLocalFrame);
  }

  get activePane(): EditorPaneState | null {
    if (this.panes.length === 0) return null;
    return this.panes.find((pane) => pane.id === this.activePaneId) ?? this.panes[0];
  }

  getDatasetById(datasetId: string): WorkspaceDataset | undefined {
    return this.datasets.find((dataset) => dataset.id === datasetId);
  }

  private createId(prefix: string): string {
    const id = `${prefix}-${this.nextId}`;
    this.nextId += 1;
    return id;
  }

  private syncTreeAndPanes(nextTree: LayoutNode | null, paneMap: Map<string, EditorPaneState>): void {
    this.layoutTree = nextTree;
    this.panes = collectLeafPaneIds(nextTree)
      .map((id) => paneMap.get(id))
      .filter((pane): pane is EditorPaneState => pane !== undefined);
  }

  private analyzeForDataset(
    target: Pick<WorkspaceDataset, 'primary' | 'qnorm' | 'infNorm'>,
    metric: MetricKind,
    qnormExp: number,
    outlierSigma: number,
    frameOffset = this.startFrameOffset,
  ): AnalyticsReport {
    const rawReport = analyzeSeries(target.primary, {
      metric,
      qnorm: target.qnorm,
      infNorm: target.infNorm,
      qnormExp,
      outlierSigma,
    });
    return offsetReportFrames(rawReport, frameOffset);
  }

  private buildDataset(
    parsed: ParsedDataset,
    outlierSigma = DEFAULT_OUTLIER_SIGMA,
    frameOffset = this.startFrameOffset,
    colorIndex?: number,
  ): WorkspaceDataset {
    const report = this.analyzeForDataset(parsed, parsed.metric, parsed.qnormExp, outlierSigma, frameOffset);
    const assignedCursor = colorIndex ?? this.colorCursor;
    const color = getDatasetColorFamily(assignedCursor).primary;
    if (colorIndex === undefined) {
      this.colorCursor += 1;
    }

    return {
      id: this.createId('ds'),
      name: parsed.name,
      metric: parsed.metric,
      metricInferred: parsed.metricInferred,
      frameCount: parsed.frameCount,
      columnCount: parsed.columnCount,
      primary: parsed.primary,
      qnorm: parsed.qnorm,
      infNorm: parsed.infNorm,
      qnormExp: parsed.qnormExp,
      color,
      report,
      outlierSigma,
    };
  }

  private buildGraphTab(
    dataset: WorkspaceDataset,
    extraDatasetIds: string[] = [],
    title?: string,
    settings?: ShareGraphSettings | null,
  ): GraphTab {
    const datasetIds = [dataset.id, ...extraDatasetIds.filter((id) => id !== dataset.id)];
    return {
      id: this.createId('tab'),
      kind: 'graph',
      title: title?.trim() || dataset.name,
      datasetIds,
      invertY: settings?.invertY ?? defaultInvertY(dataset.metric),
      showThreeNorm: settings?.showThreeNorm ?? true,
      showQnorm: settings?.showQnorm ?? false,
      showInfNorm: settings?.showInfNorm ?? false,
      outlierMode: settings?.outlierMode ?? 'markers',
      showShifts: settings?.showShifts ?? true,
      showRollingBaseline: settings?.showRollingBaseline ?? false,
      showReferenceBands: settings?.showReferenceBands ?? false,
      outlierSigma: settings?.outlierSigma ?? dataset.outlierSigma,
    };
  }

  private buildAnalyticsTab(dataset: WorkspaceDataset, title?: string): AnalyticsTab {
    return {
      id: this.createId('tab'),
      kind: 'analytics',
      title: title?.trim() || `${dataset.name} Analytics`,
      datasetId: dataset.id,
    };
  }

  private ensureActivePane(): EditorPaneState {
    const existing = this.activePane;
    if (existing !== null) {
      this.activePaneId = existing.id;
      if (this.layoutTree === null) {
        this.layoutTree = buildBalancedSplitTree(
          this.panes.map((pane) => pane.id),
          this.paneOrientation,
          () => this.createId('split'),
        );
      }
      return existing;
    }

    const pane: EditorPaneState = { id: this.createId('pane'), tabs: [], activeTabId: null };
    this.layoutTree = createLeafNode(pane.id);
    this.panes = [pane];
    this.activePaneId = pane.id;
    return pane;
  }

  private insertTabIntoWorkspace(tab: EditorTab, paneId?: string, splitOrientation?: PaneOrientation): void {
    if (splitOrientation && this.panes.length < MAX_EDITOR_PANES) {
      const anchorPane = (paneId ? this.panes.find((pane) => pane.id === paneId) : undefined) ?? this.activePane;
      if (anchorPane !== null) {
        const newPane: EditorPaneState = { id: this.createId('pane'), tabs: [tab], activeTabId: tab.id };
        const baseTree = this.layoutTree ?? createLeafNode(anchorPane.id);
        const nextTree = splitLeafInTree(
          baseTree,
          anchorPane.id,
          newPane.id,
          splitOrientation,
          'after',
          this.createId('split'),
        );
        const paneMap = new Map(this.panes.map((pane) => [pane.id, pane]));
        paneMap.set(newPane.id, newPane);
        this.paneOrientation = splitOrientation;
        this.syncTreeAndPanes(nextTree, paneMap);
        this.activePaneId = newPane.id;
        return;
      }
    }

    const targetPane = (paneId ? this.panes.find((pane) => pane.id === paneId) : undefined) ?? this.ensureActivePane();
    this.panes = this.panes.map((pane) =>
      pane.id === targetPane.id ? { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id } : pane,
    );
    this.activePaneId = targetPane.id;
  }

  ingestRawFiles(files: { filename: string; raw: string }[]): IngestResult {
    const added: WorkspaceDataset[] = [];
    const errors: IngestError[] = [];
    let expectedFrameCount: number | null = this.datasets[0]?.frameCount ?? null;

    for (const file of files) {
      try {
        if (isShareBundleJson(file.raw)) {
          const parsedBundle = parseShareBundle(file.raw);
          const restored = this.hydrateFromShareBundle(parsedBundle);
          return { added: restored, errors };
        }

        const parsed = parseFfvshipJson(file.raw, file.filename);
        if (expectedFrameCount === null) {
          expectedFrameCount = parsed.frameCount;
        } else if (parsed.frameCount !== expectedFrameCount) {
          errors.push({
            filename: file.filename,
            message: `Frame count mismatch: expected ${expectedFrameCount} frames to match loaded datasets, got ${parsed.frameCount}.`,
          });
          continue;
        }

        const frameOffset = this.datasets.length === 0 ? 0 : this.startFrameOffset;
        added.push(this.buildDataset(parsed, DEFAULT_OUTLIER_SIGMA, frameOffset));
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ filename: file.filename, message });
      }
    }

    if (added.length > 0) {
      const wasEmpty = this.datasets.length === 0;
      this.datasets = [...this.datasets, ...added];

      if (wasEmpty) {
        this.startFrameOffset = 0;
        this.windowStart = 0;
        this.windowEnd = Math.max(added[0].frameCount - 1, 0);
      }

      const targetPane = this.ensureActivePane();
      const newTabs = added.map((dataset) => this.buildGraphTab(dataset));
      this.panes = this.panes.map((pane) =>
        pane.id === targetPane.id ? { ...pane, tabs: [...pane.tabs, ...newTabs], activeTabId: newTabs[0].id } : pane,
      );
      this.bootError = null;
    }

    return { added, errors };
  }

  async ingestBrowserFiles(files: FileList | File[]): Promise<IngestResult> {
    const payloads = await Promise.all(
      Array.from(files).map(async (file) => ({ filename: file.name, raw: await file.text() })),
    );
    return this.ingestRawFiles(payloads);
  }

  loadDemoDatasets(): IngestResult {
    return this.ingestRawFiles(generateSampleDatasets());
  }

  renameDataset(datasetId: string, nextName: string): void {
    const trimmed = nextName.trim();
    if (trimmed.length === 0) return;

    this.datasets = this.datasets.map((dataset) =>
      dataset.id === datasetId ? { ...dataset, name: trimmed } : dataset,
    );
  }

  setDatasetMetric(datasetId: string, metric: MetricKind): void {
    const target = this.getDatasetById(datasetId);
    if (!target || target.metric === metric) return;

    const qnormExp = metric === 'butteraugli' && target.qnorm !== null && target.qnormExp === 0 ? 5 : target.qnormExp;
    const report = this.analyzeForDataset(target, metric, qnormExp, target.outlierSigma);
    this.datasets = this.datasets.map((dataset) =>
      dataset.id === datasetId ? { ...dataset, metric, metricInferred: false, qnormExp, report } : dataset,
    );

    const nextInvertY = defaultInvertY(metric);
    this.panes = this.panes.map((pane) => ({
      ...pane,
      tabs: pane.tabs.map((tab) =>
        tab.kind === 'graph' && tab.datasetIds[0] === datasetId ? { ...tab, invertY: nextInvertY } : tab,
      ),
    }));
  }

  setDatasetQnormExp(datasetId: string, qnormExp: number): void {
    const target = this.getDatasetById(datasetId);
    if (!target) return;

    const clamped = Math.max(1, Math.min(32, Math.round(qnormExp)));
    if (clamped === target.qnormExp) return;

    const report = this.analyzeForDataset(target, target.metric, clamped, target.outlierSigma);
    this.datasets = this.datasets.map((dataset) =>
      dataset.id === datasetId ? { ...dataset, qnormExp: clamped, report } : dataset,
    );
  }

  setDatasetOutlierSigma(datasetId: string, outlierSigma: number): void {
    const target = this.getDatasetById(datasetId);
    if (!target || !Number.isFinite(outlierSigma) || outlierSigma <= 0) return;

    const report = this.analyzeForDataset(target, target.metric, target.qnormExp, outlierSigma);
    this.datasets = this.datasets.map((dataset) =>
      dataset.id === datasetId ? { ...dataset, outlierSigma, report } : dataset,
    );
  }

  removeDataset(datasetId: string): void {
    this.datasets = this.datasets.filter((dataset) => dataset.id !== datasetId);
    if (this.datasets.length === 0) {
      this.clearAll();
      return;
    }

    const updatedPanes: EditorPaneState[] = this.panes.map((pane) => {
      const nextTabs: EditorTab[] = [];
      for (const tab of pane.tabs) {
        if (tab.kind === 'analytics') {
          if (tab.datasetId !== datasetId) nextTabs.push(tab);
          continue;
        }

        const nextDatasetIds = tab.datasetIds.filter((id) => id !== datasetId);
        if (nextDatasetIds.length > 0) {
          nextTabs.push({ ...tab, datasetIds: nextDatasetIds });
        }
      }

      const activeStillExists = nextTabs.some((tab) => tab.id === pane.activeTabId);
      return {
        ...pane,
        tabs: nextTabs,
        activeTabId: activeStillExists ? pane.activeTabId : (nextTabs[0]?.id ?? null),
      };
    });

    const nonEmptyPanes = updatedPanes.filter((pane) => pane.tabs.length > 0);
    if (nonEmptyPanes.length > 0) {
      const paneMap = new Map(updatedPanes.map((pane) => [pane.id, pane]));
      let nextTree = this.layoutTree;
      for (const pane of updatedPanes) {
        if (pane.tabs.length === 0) {
          nextTree = removeLeafFromTree(nextTree, pane.id);
          paneMap.delete(pane.id);
        }
      }

      if (nextTree === null) {
        nextTree = buildBalancedSplitTree(
          nonEmptyPanes.map((pane) => pane.id),
          this.paneOrientation,
          () => this.createId('split'),
        );
      }

      this.syncTreeAndPanes(nextTree, paneMap);
      this.paneOrientation = getRootOrientation(this.layoutTree, this.paneOrientation);
    } else if (updatedPanes.length > 0) {
      const retained = updatedPanes.find((pane) => pane.id === this.activePaneId) ?? updatedPanes[0];
      this.layoutTree = createLeafNode(retained.id);
      this.panes = [retained];
      this.activePaneId = retained.id;
    }

    if (!this.panes.some((pane) => pane.id === this.activePaneId)) {
      this.activePaneId = this.panes[0]?.id ?? null;
    }
  }

  clearAll(): void {
    this.datasets = [];
    this.panes = [];
    this.layoutTree = null;
    this.activePaneId = null;
    this.paneOrientation = 'horizontal';
    this.startFrameOffset = 0;
    this.windowStart = 0;
    this.windowEnd = 0;
    this.highlightRanges = [];
    this.sharedBanner = null;
    this.bootError = null;
    this.drawerOpen = false;
    this.colorCursor = 0;
    clearShareHashFromHistory();
  }

  setHighlightRanges(ranges: HighlightRange[]): void {
    this.highlightRanges = normalizeHighlightRanges(ranges);
  }

  clearHighlightRanges(): void {
    this.highlightRanges = [];
  }

  setGlobalWindow(startLocal: number, endLocal: number): void {
    const maxFrame = this.maxLocalFrame;
    const clampedStart = Math.max(0, Math.min(maxFrame, Math.trunc(startLocal)));
    const clampedEnd = Math.max(clampedStart, Math.min(maxFrame, Math.trunc(endLocal)));
    this.windowStart = clampedStart;
    this.windowEnd = clampedEnd;
  }

  resetGlobalWindow(): void {
    this.windowStart = 0;
    this.windowEnd = this.maxLocalFrame;
  }

  zoomGlobalWindowToFrame(displayFrame: number, radius = 32): void {
    const localFrame = Math.round(displayFrame) - this.startFrameOffset;
    const safeRadius = Math.max(1, Math.round(radius));
    this.setGlobalWindow(localFrame - safeRadius, localFrame + safeRadius);
  }

  focusPane(paneId: string): void {
    if (this.panes.some((pane) => pane.id === paneId)) {
      this.activePaneId = paneId;
    }
  }

  setPaneOrientation(orientation: PaneOrientation): void {
    this.paneOrientation = orientation;
    if (this.panes.length <= 1) return;

    const leafIds = this.layoutTree !== null ? collectLeafPaneIds(this.layoutTree) : this.panes.map((pane) => pane.id);
    const paneMap = new Map(this.panes.map((pane) => [pane.id, pane]));
    const nextTree = buildBalancedSplitTree(leafIds, orientation, () => this.createId('split'));
    this.syncTreeAndPanes(nextTree, paneMap);
  }

  splitPane(paneId: string, orientation: PaneOrientation): EditorPaneState | null {
    if (this.panes.length >= MAX_EDITOR_PANES) return null;

    const sourceIndex = this.panes.findIndex((pane) => pane.id === paneId);
    if (sourceIndex === -1) return null;

    const sourcePane = this.panes[sourceIndex];
    this.paneOrientation = orientation;

    let updatedSourcePane = sourcePane;
    const newPaneTabs: EditorTab[] = [];

    if (sourcePane.tabs.length > 1) {
      const activeIdx = Math.max(
        0,
        sourcePane.tabs.findIndex((tab) => tab.id === sourcePane.activeTabId),
      );
      const movedTab = sourcePane.tabs[activeIdx];
      const remaining = sourcePane.tabs.filter((tab) => tab.id !== movedTab.id);
      const nextSourceActive = remaining[Math.min(activeIdx, remaining.length - 1)]?.id ?? null;

      updatedSourcePane = { ...sourcePane, tabs: remaining, activeTabId: nextSourceActive };
      newPaneTabs.push(movedTab);
    } else if (sourcePane.tabs.length === 1) {
      const onlyTab = sourcePane.tabs[0];
      if (onlyTab.kind === 'graph') {
        const dataset = this.getDatasetById(onlyTab.datasetIds[0]);
        if (dataset) newPaneTabs.push(this.buildAnalyticsTab(dataset));
      } else {
        const dataset = this.getDatasetById(onlyTab.datasetId);
        if (dataset) newPaneTabs.push(this.buildGraphTab(dataset));
      }
    } else if (this.datasets.length > 0) {
      newPaneTabs.push(this.buildGraphTab(this.datasets[0]));
    }

    const newPane: EditorPaneState = {
      id: this.createId('pane'),
      tabs: newPaneTabs,
      activeTabId: newPaneTabs[0]?.id ?? null,
    };

    const baseTree = this.layoutTree ?? createLeafNode(paneId);
    const nextTree = splitLeafInTree(baseTree, paneId, newPane.id, orientation, 'after', this.createId('split'));
    const paneMap = new Map(this.panes.map((pane) => [pane.id, pane]));
    paneMap.set(sourcePane.id, updatedSourcePane);
    paneMap.set(newPane.id, newPane);

    this.syncTreeAndPanes(nextTree, paneMap);
    this.activePaneId = newPane.id;
    return newPane;
  }

  closePane(paneId: string): void {
    if (this.panes.length <= 1) return;

    const index = this.panes.findIndex((pane) => pane.id === paneId);
    if (index === -1) return;

    const paneMap = new Map(this.panes.filter((pane) => pane.id !== paneId).map((pane) => [pane.id, pane]));
    const nextTree = removeLeafFromTree(this.layoutTree, paneId);
    this.syncTreeAndPanes(nextTree, paneMap);
    this.paneOrientation = getRootOrientation(this.layoutTree, this.paneOrientation);

    if (this.activePaneId === paneId) {
      this.activePaneId = this.panes[Math.min(index, this.panes.length - 1)]?.id ?? null;
    }
  }

  openGraphTab(
    datasetId: string,
    paneId?: string,
    extraDatasetIds: string[] = [],
    splitOrientation?: PaneOrientation,
  ): GraphTab | null {
    const dataset = this.getDatasetById(datasetId);
    if (!dataset) return null;

    const validExtras = extraDatasetIds.filter((id) => id !== datasetId && this.getDatasetById(id) !== undefined);
    const tab = this.buildGraphTab(dataset, validExtras);
    this.insertTabIntoWorkspace(tab, paneId, splitOrientation);
    return tab;
  }

  openAnalyticsTab(datasetId: string, paneId?: string, splitOrientation?: PaneOrientation): AnalyticsTab | null {
    const dataset = this.getDatasetById(datasetId);
    if (!dataset) return null;

    const tab = this.buildAnalyticsTab(dataset);
    this.insertTabIntoWorkspace(tab, paneId, splitOrientation);
    return tab;
  }

  selectTab(paneId: string, tabId: string): void {
    const pane = this.panes.find((entry) => entry.id === paneId);
    if (!pane || !pane.tabs.some((tab) => tab.id === tabId)) return;

    this.panes = this.panes.map((entry) => (entry.id === paneId ? { ...entry, activeTabId: tabId } : entry));
    this.activePaneId = paneId;
  }

  renameTab(paneId: string, tabId: string, title: string): void {
    const trimmed = title.trim();
    if (trimmed.length === 0) return;

    this.panes = this.panes.map((pane) => {
      if (pane.id !== paneId) return pane;
      return {
        ...pane,
        tabs: pane.tabs.map((tab) => (tab.id === tabId ? { ...tab, title: trimmed } : tab)),
      };
    });
  }

  duplicateTab(paneId: string, tabId: string): EditorTab | null {
    const pane = this.panes.find((entry) => entry.id === paneId);
    if (!pane) return null;

    const sourceIndex = pane.tabs.findIndex((tab) => tab.id === tabId);
    if (sourceIndex === -1) return null;

    const source = pane.tabs[sourceIndex];
    const duplicated: EditorTab =
      source.kind === 'graph'
        ? { ...source, id: this.createId('tab'), title: `${source.title} copy`, datasetIds: [...source.datasetIds] }
        : { ...source, id: this.createId('tab'), title: `${source.title} copy` };

    const nextTabs = pane.tabs.slice();
    nextTabs.splice(sourceIndex + 1, 0, duplicated);
    this.panes = this.panes.map((entry) =>
      entry.id === paneId ? { ...entry, tabs: nextTabs, activeTabId: duplicated.id } : entry,
    );
    this.activePaneId = paneId;
    return duplicated;
  }

  closeTab(paneId: string, tabId: string): void {
    const paneIndex = this.panes.findIndex((entry) => entry.id === paneId);
    if (paneIndex === -1) return;

    const pane = this.panes[paneIndex];
    const tabIndex = pane.tabs.findIndex((tab) => tab.id === tabId);
    if (tabIndex === -1) return;

    const remainingTabs = pane.tabs.filter((tab) => tab.id !== tabId);
    if (remainingTabs.length === 0 && this.panes.length > 1) {
      const paneMap = new Map(this.panes.filter((entry) => entry.id !== paneId).map((entry) => [entry.id, entry]));
      const nextTree = removeLeafFromTree(this.layoutTree, paneId);
      this.syncTreeAndPanes(nextTree, paneMap);
      this.paneOrientation = getRootOrientation(this.layoutTree, this.paneOrientation);

      if (this.activePaneId === paneId) {
        this.activePaneId = this.panes[Math.min(paneIndex, this.panes.length - 1)]?.id ?? null;
      }
      return;
    }

    const nextActiveTabId =
      pane.activeTabId === tabId
        ? remainingTabs.length === 0
          ? null
          : remainingTabs[Math.min(tabIndex, remainingTabs.length - 1)].id
        : pane.activeTabId;

    this.panes = this.panes.map((entry) =>
      entry.id === paneId ? { ...entry, tabs: remainingTabs, activeTabId: nextActiveTabId } : entry,
    );
  }

  reorderTabsInPane(paneId: string, fromIndex: number, toIndex: number): void {
    this.panes = this.panes.map((pane) =>
      pane.id === paneId ? { ...pane, tabs: reorderList(pane.tabs, fromIndex, toIndex) } : pane,
    );
  }

  moveTabToPane(fromPaneId: string, tabId: string, toPaneId: string, toIndex?: number): void {
    if (fromPaneId === toPaneId) return;

    const sourcePane = this.panes.find((pane) => pane.id === fromPaneId);
    const destPane = this.panes.find((pane) => pane.id === toPaneId);
    if (!sourcePane || !destPane) return;

    const tabIndex = sourcePane.tabs.findIndex((tab) => tab.id === tabId);
    if (tabIndex === -1) return;

    const movedTab = sourcePane.tabs[tabIndex];
    const remainingSourceTabs = sourcePane.tabs.filter((tab) => tab.id !== tabId);

    const destTabs = destPane.tabs.slice();
    const insertAt =
      toIndex !== undefined ? Math.max(0, Math.min(destTabs.length, Math.trunc(toIndex))) : destTabs.length;
    destTabs.splice(insertAt, 0, movedTab);

    const paneMap = new Map<string, EditorPaneState>();
    for (const pane of this.panes) {
      if (pane.id === fromPaneId) {
        const nextSourceActive =
          pane.activeTabId === tabId
            ? (remainingSourceTabs[Math.min(tabIndex, remainingSourceTabs.length - 1)]?.id ?? null)
            : pane.activeTabId;
        paneMap.set(pane.id, { ...pane, tabs: remainingSourceTabs, activeTabId: nextSourceActive });
      } else if (pane.id === toPaneId) {
        paneMap.set(pane.id, { ...pane, tabs: destTabs, activeTabId: movedTab.id });
      } else {
        paneMap.set(pane.id, pane);
      }
    }

    let nextTree = this.layoutTree;
    if (remainingSourceTabs.length === 0 && this.panes.length > 1) {
      paneMap.delete(fromPaneId);
      nextTree = removeLeafFromTree(nextTree, fromPaneId);
    }

    this.syncTreeAndPanes(nextTree, paneMap);
    this.paneOrientation = getRootOrientation(this.layoutTree, this.paneOrientation);
    this.activePaneId = toPaneId;
  }

  dockTabToPane(fromPaneId: string, tabId: string, targetPaneId: string, direction: DropZoneDirection): void {
    if (direction === 'center') {
      if (fromPaneId === targetPaneId) {
        this.selectTab(fromPaneId, tabId);
      } else {
        this.moveTabToPane(fromPaneId, tabId, targetPaneId);
      }
      return;
    }

    const sourcePane = this.panes.find((pane) => pane.id === fromPaneId);
    const targetPane = this.panes.find((pane) => pane.id === targetPaneId);
    if (!sourcePane || !targetPane) return;

    const tabIndex = sourcePane.tabs.findIndex((tab) => tab.id === tabId);
    if (tabIndex === -1) return;
    if (fromPaneId === targetPaneId && sourcePane.tabs.length <= 1) return;

    const willPruneSource = sourcePane.tabs.length === 1;
    if (!willPruneSource && this.panes.length >= MAX_EDITOR_PANES) {
      if (fromPaneId !== targetPaneId) {
        this.moveTabToPane(fromPaneId, tabId, targetPaneId);
      }
      return;
    }

    const movedTab = sourcePane.tabs[tabIndex];
    const remainingSourceTabs = sourcePane.tabs.filter((tab) => tab.id !== tabId);
    const nextSourceActive =
      sourcePane.activeTabId === tabId
        ? (remainingSourceTabs[Math.min(tabIndex, remainingSourceTabs.length - 1)]?.id ?? null)
        : sourcePane.activeTabId;

    const newPane: EditorPaneState = { id: this.createId('pane'), tabs: [movedTab], activeTabId: movedTab.id };
    const orientation: PaneOrientation = direction === 'left' || direction === 'right' ? 'horizontal' : 'vertical';
    const position: 'before' | 'after' = direction === 'left' || direction === 'top' ? 'before' : 'after';

    const baseTree = this.layoutTree ?? createLeafNode(targetPaneId);
    let nextTree: LayoutNode | null = splitLeafInTree(
      baseTree,
      targetPaneId,
      newPane.id,
      orientation,
      position,
      this.createId('split'),
    );

    const paneMap = new Map(this.panes.map((pane) => [pane.id, pane]));
    paneMap.set(newPane.id, newPane);

    if (willPruneSource) {
      paneMap.delete(fromPaneId);
      nextTree = removeLeafFromTree(nextTree, fromPaneId);
    } else {
      paneMap.set(fromPaneId, { ...sourcePane, tabs: remainingSourceTabs, activeTabId: nextSourceActive });
    }

    this.syncTreeAndPanes(nextTree, paneMap);
    this.paneOrientation = getRootOrientation(this.layoutTree, orientation);
    this.activePaneId = newPane.id;
  }

  dockTabToBottom(sourcePaneId: string, tabId: string): void {
    const sourcePane = this.panes.find((pane) => pane.id === sourcePaneId);
    if (!sourcePane) return;

    const tabIndex = sourcePane.tabs.findIndex((tab) => tab.id === tabId);
    if (tabIndex === -1) return;

    const willPruneSource = sourcePane.tabs.length === 1;
    if (willPruneSource && this.panes.length <= 1) return;
    if (!willPruneSource && this.panes.length >= MAX_EDITOR_PANES) return;

    const movedTab = sourcePane.tabs[tabIndex];
    const remainingSourceTabs = sourcePane.tabs.filter((tab) => tab.id !== tabId);
    const nextSourceActive =
      sourcePane.activeTabId === tabId
        ? (remainingSourceTabs[Math.min(tabIndex, remainingSourceTabs.length - 1)]?.id ?? null)
        : sourcePane.activeTabId;

    const newPane: EditorPaneState = { id: this.createId('pane'), tabs: [movedTab], activeTabId: movedTab.id };
    const paneMap = new Map(this.panes.map((pane) => [pane.id, pane]));
    paneMap.set(newPane.id, newPane);

    let baseTree = this.layoutTree ?? createLeafNode(sourcePaneId);
    if (willPruneSource) {
      paneMap.delete(sourcePaneId);
      const prunedTree = removeLeafFromTree(baseTree, sourcePaneId);
      baseTree = prunedTree ?? createLeafNode(newPane.id);
      if (prunedTree === null) {
        this.syncTreeAndPanes(baseTree, paneMap);
        this.paneOrientation = getRootOrientation(this.layoutTree, 'vertical');
        this.activePaneId = newPane.id;
        return;
      }
    } else {
      paneMap.set(sourcePaneId, { ...sourcePane, tabs: remainingSourceTabs, activeTabId: nextSourceActive });
    }

    const nextTree = appendLeafToBottom(baseTree, newPane.id, this.createId('split'));
    this.syncTreeAndPanes(nextTree, paneMap);
    this.paneOrientation = getRootOrientation(this.layoutTree, 'vertical');
    this.activePaneId = newPane.id;
  }

  resizeSplit(splitId: string, ratio: number): void {
    if (this.layoutTree === null) return;
    const nextTree = updateSplitRatio(this.layoutTree, splitId, ratio);
    if (nextTree !== this.layoutTree) {
      this.layoutTree = nextTree;
    }
  }

  equalizeLayout(): void {
    if (this.layoutTree === null) return;
    this.layoutTree = equalizeSplitRatios(this.layoutTree);
  }

  setSinglePaneLayout(): void {
    if (this.panes.length <= 1) return;

    const anchorPane = this.activePane ?? this.panes[0];
    const allTabs = this.panes.flatMap((pane) => pane.tabs);
    const activeTabStillExists = allTabs.some((tab) => tab.id === anchorPane.activeTabId);
    const mergedPane: EditorPaneState = {
      id: anchorPane.id,
      tabs: allTabs,
      activeTabId: activeTabStillExists ? anchorPane.activeTabId : (allTabs[0]?.id ?? null),
    };

    this.layoutTree = createLeafNode(mergedPane.id);
    this.panes = [mergedPane];
    this.activePaneId = mergedPane.id;
  }

  applyLayoutOrientation(orientation: PaneOrientation): void {
    if (this.panes.length === 1 && this.activePane !== null) {
      this.splitPane(this.activePane.id, orientation);
      return;
    }

    if (this.panes.length > 1) {
      this.setPaneOrientation(orientation);
    }
  }

  updateGraphTab(paneId: string, tabId: string, patch: Partial<Omit<GraphTab, 'id' | 'kind'>>): void {
    this.panes = this.panes.map((pane) => {
      if (pane.id !== paneId) return pane;
      return {
        ...pane,
        tabs: pane.tabs.map((tab) => (tab.id === tabId && tab.kind === 'graph' ? { ...tab, ...patch } : tab)),
      };
    });
  }

  toggleOverlayOnGraphTab(paneId: string, tabId: string, datasetId: string): void {
    if (!this.getDatasetById(datasetId)) return;

    this.panes = this.panes.map((pane) => {
      if (pane.id !== paneId) return pane;
      return {
        ...pane,
        tabs: pane.tabs.map((tab) => {
          if (tab.id !== tabId || tab.kind !== 'graph' || tab.datasetIds[0] === datasetId) return tab;
          const exists = tab.datasetIds.includes(datasetId);
          const nextDatasetIds = exists
            ? tab.datasetIds.filter((id) => id !== datasetId)
            : [...tab.datasetIds, datasetId];
          return { ...tab, datasetIds: nextDatasetIds };
        }),
      };
    });
  }

  setGraphTabOutlierSigma(paneId: string, tabId: string, sigma: number): void {
    if (!Number.isFinite(sigma) || sigma <= 0) return;

    const pane = this.panes.find((entry) => entry.id === paneId);
    const tab = pane?.tabs.find((entry) => entry.id === tabId);
    if (!tab || tab.kind !== 'graph') return;

    this.updateGraphTab(paneId, tabId, { outlierSigma: sigma });
    for (const datasetId of tab.datasetIds) {
      this.setDatasetOutlierSigma(datasetId, sigma);
    }
  }

  setFps(fps: number | null): void {
    this.fps = fps !== null && Number.isFinite(fps) && fps > 0 ? fps : null;
  }

  toggleDrawer(): void {
    this.drawerOpen = !this.drawerOpen;
  }

  setDrawerOpen(open: boolean): void {
    this.drawerOpen = open;
  }

  dismissSharedBanner(): void {
    this.sharedBanner = null;
  }

  dismissBootError(): void {
    this.bootError = null;
  }

  buildSharePayload(options: BuildShareOptions = {}): ShareEncodeResult {
    const request = buildShareEncodeRequest({
      datasets: this.datasets,
      panes: this.panes,
      layoutTree: this.layoutTree,
      paneOrientation: this.paneOrientation,
      frameCount: this.frameCount,
      startFrameOffset: this.startFrameOffset,
      windowStart: this.windowStart,
      windowEnd: this.windowEnd,
      fps: this.fps,
      highlightRanges: this.highlightRanges,
      options,
    });
    return encodeSharePayload(request);
  }

  buildShareBundle(options: BuildShareBundleOptions): ShareBundleBuildResult {
    return buildShareBundle({
      datasets: this.datasets,
      panes: this.panes,
      layoutTree: this.layoutTree,
      activePaneId: this.activePaneId,
      paneOrientation: this.paneOrientation,
      frameCount: this.frameCount,
      startFrameOffset: this.startFrameOffset,
      windowStart: this.windowStart,
      windowEnd: this.windowEnd,
      fps: this.fps,
      highlightRanges: this.highlightRanges,
      options,
    });
  }

  hydrateFromEncodedShare(encoded: string): ShareDecodeResult {
    const decoded = decodeSharePayload(encoded);
    if (decoded.datasets.length === 0) {
      throw new Error('Shared payload contains no datasets.');
    }

    const expectedFrameCount = decoded.datasets[0].frameCount;
    for (const parsed of decoded.datasets) {
      if (parsed.frameCount !== expectedFrameCount) {
        throw new Error(
          `Shared payload has mismatched frame counts: expected ${expectedFrameCount}, got ${parsed.frameCount}.`,
        );
      }
    }

    const hydratedDatasets: WorkspaceDataset[] = decoded.datasets.map((parsed, index) =>
      this.buildDataset(parsed, DEFAULT_OUTLIER_SIGMA, decoded.startFrameOffset, index),
    );

    const { panes: hydratedPanes, orientation: nextOrientation } = hydrateSharePanes({
      decodedLayout: decoded.layout,
      datasets: hydratedDatasets,
      startFrameOffset: decoded.startFrameOffset,
      createPaneId: () => this.createId('pane'),
      buildGraphTab: (dataset, extraIds, title, settings) => this.buildGraphTab(dataset, extraIds, title, settings),
      buildAnalyticsTab: (dataset, title) => this.buildAnalyticsTab(dataset, title),
    });

    this.colorCursor = hydratedDatasets.length;
    this.startFrameOffset = decoded.startFrameOffset;
    this.fps = decoded.fps ?? null;
    this.datasets = hydratedDatasets;
    this.paneOrientation = nextOrientation;
    this.panes = hydratedPanes;
    this.layoutTree = buildBalancedSplitTree(
      hydratedPanes.map((pane) => pane.id),
      nextOrientation,
      () => this.createId('split'),
    );
    this.activePaneId = hydratedPanes[0]?.id ?? null;

    const maxFrame = Math.max(expectedFrameCount - 1, 0);
    if (decoded.windowStart !== null && decoded.windowEnd !== null) {
      this.setGlobalWindow(decoded.windowStart, decoded.windowEnd);
    } else {
      this.windowStart = 0;
      this.windowEnd = maxFrame;
    }

    this.highlightRanges = normalizeHighlightRanges(decoded.highlightRanges);
    this.sharedBanner = {
      precision: decoded.precision,
      datasetCount: hydratedDatasets.length,
      startFrameOffset: decoded.startFrameOffset,
      frameCount: expectedFrameCount,
    };
    this.bootError = null;

    return decoded;
  }

  hydrateFromUrl(hash?: string, search?: string): boolean {
    const payload = extractSharePayloadFromUrl(hash, search);
    if (payload === null) return false;

    try {
      this.hydrateFromEncodedShare(payload);
      return true;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.bootError = `Failed to load shared link: ${message}`;
      return false;
    }
  }

  exportSessionSnapshot(): SavedSessionSnapshot {
    return serializeWorkspaceSnapshot({
      datasets: this.datasets,
      layoutTree: this.layoutTree,
      panes: this.panes,
      activePaneId: this.activePaneId,
      paneOrientation: this.paneOrientation,
      startFrameOffset: this.startFrameOffset,
      windowStart: this.windowStart,
      windowEnd: this.windowEnd,
      fps: this.fps,
    });
  }

  hydrateFromSessionSnapshot(snapshot: SavedSessionSnapshot): void {
    this.applyRestoredSnapshot({
      datasets: snapshot.datasets,
      layoutTree: snapshot.layoutTree,
      panes: snapshot.panes,
      activePaneId: snapshot.activePaneId,
      paneOrientation: snapshot.paneOrientation,
      startFrameOffset: snapshot.startFrameOffset,
      windowStart: snapshot.windowStart,
      windowEnd: snapshot.windowEnd,
      fps: snapshot.fps,
      highlightRanges: [],
      bannerPrecision: null,
      fallbackLayout: null,
      label: 'Saved session',
    });
  }

  hydrateFromShareBundle(bundle: ParsedShareBundle): WorkspaceDataset[] {
    this.applyRestoredSnapshot({
      datasets: bundle.datasets,
      layoutTree: bundle.layoutTree,
      panes: bundle.panes,
      activePaneId: bundle.activePaneId,
      paneOrientation: bundle.paneOrientation,
      startFrameOffset: bundle.startFrameOffset,
      windowStart: bundle.windowStart,
      windowEnd: bundle.windowEnd,
      fps: bundle.fps,
      highlightRanges: bundle.highlightRanges,
      bannerPrecision: bundle.quality,
      fallbackLayout: bundle.fallbackLayout,
      label: 'Workspace bundle',
    });
    return this.datasets;
  }

  private applyRestoredSnapshot(source: {
    datasets: RestorableDatasetEntry[];
    layoutTree: LayoutNode | null;
    panes: EditorPaneState[];
    activePaneId: string | null;
    paneOrientation: PaneOrientation;
    startFrameOffset: number;
    windowStart: number;
    windowEnd: number;
    fps: number | null;
    highlightRanges: HighlightRange[];
    bannerPrecision: ShareBundleQuality | null;
    fallbackLayout: ParsedShareBundle['fallbackLayout'];
    label: string;
  }): void {
    const restored = hydrateRestoredWorkspace({
      ...source,
      defaultOutlierSigma: DEFAULT_OUTLIER_SIGMA,
      createPaneId: () => this.createId('pane'),
      createSplitId: () => this.createId('split'),
      buildGraphTab: (dataset, extraIds, title, settings) => this.buildGraphTab(dataset, extraIds, title, settings),
      buildAnalyticsTab: (dataset, title) => this.buildAnalyticsTab(dataset, title),
    });

    this.nextId = Math.max(this.nextId, restored.maxIdSuffix + 1);
    this.colorCursor = restored.datasets.length;
    this.startFrameOffset = restored.startFrameOffset;
    this.fps = restored.fps;
    this.datasets = restored.datasets;
    this.paneOrientation = restored.paneOrientation;
    this.panes = restored.panes;
    this.layoutTree = restored.layoutTree;
    this.activePaneId = restored.activePaneId;
    this.setGlobalWindow(source.windowStart, source.windowEnd);
    this.highlightRanges = restored.highlightRanges;
    this.sharedBanner =
      source.bannerPrecision !== null
        ? {
            precision: source.bannerPrecision,
            datasetCount: restored.datasets.length,
            startFrameOffset: restored.startFrameOffset,
            frameCount: restored.expectedFrameCount,
          }
        : null;
    this.bootError = null;
    this.drawerOpen = false;
  }
}

export const workspace = new WorkspaceStore();
