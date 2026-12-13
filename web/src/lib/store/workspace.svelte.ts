import { defaultInvertY, overlayColor } from '../metricScale';
import { generateSampleDatasets } from '../sampleData';
import type {
  AnalyticsReport,
  AnalyticsTab,
  EditorPaneState,
  EditorTab,
  EditorTabKind,
  GraphTab,
  MetricKind,
  OutlierDisplayMode,
  PaneOrientation,
  ParsedDataset,
  ShareDecodeResult,
  ShareEditorTab,
  ShareEncodeDatasetInput,
  ShareEncodeResult,
  ShareGraphSettings,
  ShareLayoutPane,
  SharePrecision,
  ShareWorkspaceLayout,
  WorkspaceDataset,
} from '../types';
import { extractSharePayloadFromUrl } from '../urlShare';
import { analyzeSeries, decodeSharePayload, encodeSharePayload, parseFfvshipJson } from '../wasm/client';

export type {
  AnalyticsTab,
  EditorPaneState,
  EditorTab,
  EditorTabKind,
  GraphTab,
  OutlierDisplayMode,
  PaneOrientation,
  WorkspaceDataset,
} from '../types';

export interface ShareBannerInfo {
  precision: SharePrecision;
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

export interface BuildShareOptions {
  precision?: SharePrecision;
  datasetIds?: string[];
  includeLayout?: boolean;
  windowOnly?: boolean;
}

export const MAX_EDITOR_PANES = 4;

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

function offsetReportFrames(report: AnalyticsReport, frameOffset: number): AnalyticsReport {
  if (frameOffset === 0) {
    return report;
  }

  return {
    ...report,
    outliers: report.outliers.map((point) => ({
      ...point,
      frame: point.frame + frameOffset,
    })),
    worstSpans: report.worstSpans.map((span) => ({
      ...span,
      startFrame: span.startFrame + frameOffset,
      endFrame: span.endFrame + frameOffset,
      peakFrame: span.peakFrame + frameOffset,
    })),
    sceneShifts: report.sceneShifts.map((shift) => ({
      ...shift,
      frame: shift.frame + frameOffset,
    })),
  };
}

function buildShareGraphSettings(tab: GraphTab): ShareGraphSettings {
  return {
    invertY: tab.invertY,
    showRollingBaseline: tab.showRollingBaseline,
    showShifts: tab.showShifts,
    showReferenceBands: tab.showReferenceBands,
    outlierMode: tab.outlierMode,
    outlierSigma: tab.outlierSigma,
    showThreeNorm: tab.showThreeNorm,
    showQnorm: tab.showQnorm,
    showInfNorm: tab.showInfNorm,
  };
}

export class WorkspaceStore {
  datasets: WorkspaceDataset[] = $state([]);
  panes: EditorPaneState[] = $state([]);
  activePaneId: string | null = $state(null);
  paneOrientation: PaneOrientation = $state('horizontal');
  startFrameOffset = $state(0);
  windowStart = $state(0);
  windowEnd = $state(0);
  fps: number | null = $state(null);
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
    if (this.panes.length === 0) {
      return null;
    }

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

  private buildDataset(
    parsed: ParsedDataset,
    outlierSigma = DEFAULT_OUTLIER_SIGMA,
    frameOffset = this.startFrameOffset,
    colorIndex?: number,
  ): WorkspaceDataset {
    const rawReport = analyzeSeries(parsed.primary, {
      metric: parsed.metric,
      qnorm: parsed.qnorm,
      infNorm: parsed.infNorm,
      qnormExp: parsed.qnormExp,
      outlierSigma,
    });
    const report = offsetReportFrames(rawReport, frameOffset);

    const assignedCursor = colorIndex ?? this.colorCursor;
    const color = overlayColor(assignedCursor);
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
      showQnorm: settings?.showQnorm ?? dataset.qnorm !== null,
      showInfNorm: settings?.showInfNorm ?? dataset.infNorm !== null,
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
      return existing;
    }

    const pane: EditorPaneState = {
      id: this.createId('pane'),
      tabs: [],
      activeTabId: null,
    };
    this.panes = [pane];
    this.activePaneId = pane.id;
    return pane;
  }

  ingestRawFiles(files: { filename: string; raw: string }[]): IngestResult {
    const added: WorkspaceDataset[] = [];
    const errors: IngestError[] = [];
    let expectedFrameCount: number | null = this.datasets[0]?.frameCount ?? null;

    for (const file of files) {
      try {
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
        const dataset = this.buildDataset(parsed, DEFAULT_OUTLIER_SIGMA, frameOffset);
        added.push(dataset);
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
      const nextActiveTabId = wasEmpty || targetPane.activeTabId === null ? newTabs[0].id : newTabs[0].id;

      this.panes = this.panes.map((pane) =>
        pane.id === targetPane.id
          ? {
              ...pane,
              tabs: [...pane.tabs, ...newTabs],
              activeTabId: nextActiveTabId,
            }
          : pane,
      );
      this.bootError = null;
    }

    return { added, errors };
  }

  async ingestBrowserFiles(files: FileList | File[]): Promise<IngestResult> {
    const fileArray = Array.from(files);
    const payloads = await Promise.all(
      fileArray.map(async (file) => ({
        filename: file.name,
        raw: await file.text(),
      })),
    );
    return this.ingestRawFiles(payloads);
  }

  loadDemoDatasets(): IngestResult {
    const samples = generateSampleDatasets();
    return this.ingestRawFiles(samples);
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
    const rawReport = analyzeSeries(target.primary, {
      metric,
      qnorm: target.qnorm,
      infNorm: target.infNorm,
      qnormExp,
      outlierSigma: target.outlierSigma,
    });
    const report = offsetReportFrames(rawReport, this.startFrameOffset);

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

    const rawReport = analyzeSeries(target.primary, {
      metric: target.metric,
      qnorm: target.qnorm,
      infNorm: target.infNorm,
      qnormExp: clamped,
      outlierSigma: target.outlierSigma,
    });
    const report = offsetReportFrames(rawReport, this.startFrameOffset);

    this.datasets = this.datasets.map((dataset) =>
      dataset.id === datasetId ? { ...dataset, qnormExp: clamped, report } : dataset,
    );
  }

  setDatasetOutlierSigma(datasetId: string, outlierSigma: number): void {
    const target = this.getDatasetById(datasetId);
    if (!target || !Number.isFinite(outlierSigma) || outlierSigma <= 0) return;

    const rawReport = analyzeSeries(target.primary, {
      metric: target.metric,
      qnorm: target.qnorm,
      infNorm: target.infNorm,
      qnormExp: target.qnormExp,
      outlierSigma,
    });
    const report = offsetReportFrames(rawReport, this.startFrameOffset);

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
          if (tab.datasetId !== datasetId) {
            nextTabs.push(tab);
          }
          continue;
        }

        const nextDatasetIds = tab.datasetIds.filter((id) => id !== datasetId);
        if (nextDatasetIds.length > 0) {
          nextTabs.push({ ...tab, datasetIds: nextDatasetIds });
        }
      }

      const activeStillExists = nextTabs.some((tab) => tab.id === pane.activeTabId);
      const nextActiveTabId = activeStillExists ? pane.activeTabId : (nextTabs[0]?.id ?? null);
      return {
        ...pane,
        tabs: nextTabs,
        activeTabId: nextActiveTabId,
      };
    });

    const nonEmptyPanes = updatedPanes.filter((pane) => pane.tabs.length > 0);
    if (nonEmptyPanes.length > 0) {
      this.panes = nonEmptyPanes;
    } else if (updatedPanes.length > 0) {
      this.panes = [updatedPanes[0]];
    }

    if (!this.panes.some((pane) => pane.id === this.activePaneId)) {
      this.activePaneId = this.panes[0]?.id ?? null;
    }
  }

  clearAll(): void {
    this.datasets = [];
    this.panes = [];
    this.activePaneId = null;
    this.paneOrientation = 'horizontal';
    this.startFrameOffset = 0;
    this.windowStart = 0;
    this.windowEnd = 0;
    this.sharedBanner = null;
    this.bootError = null;
    this.drawerOpen = false;
    this.colorCursor = 0;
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
  }

  splitPane(paneId: string, orientation: PaneOrientation): EditorPaneState | null {
    if (this.panes.length >= MAX_EDITOR_PANES) {
      return null;
    }

    const sourceIndex = this.panes.findIndex((pane) => pane.id === paneId);
    if (sourceIndex === -1) {
      return null;
    }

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

      updatedSourcePane = {
        ...sourcePane,
        tabs: remaining,
        activeTabId: nextSourceActive,
      };
      newPaneTabs.push(movedTab);
    } else if (sourcePane.tabs.length === 1) {
      const onlyTab = sourcePane.tabs[0];
      if (onlyTab.kind === 'graph') {
        const dataset = this.getDatasetById(onlyTab.datasetIds[0]);
        if (dataset) {
          newPaneTabs.push(this.buildAnalyticsTab(dataset));
        }
      } else {
        const dataset = this.getDatasetById(onlyTab.datasetId);
        if (dataset) {
          newPaneTabs.push(this.buildGraphTab(dataset));
        }
      }
    } else if (this.datasets.length > 0) {
      newPaneTabs.push(this.buildGraphTab(this.datasets[0]));
    }

    const newPane: EditorPaneState = {
      id: this.createId('pane'),
      tabs: newPaneTabs,
      activeTabId: newPaneTabs[0]?.id ?? null,
    };

    const nextPanes = this.panes.slice();
    nextPanes[sourceIndex] = updatedSourcePane;
    nextPanes.splice(sourceIndex + 1, 0, newPane);
    this.panes = nextPanes;
    this.activePaneId = newPane.id;

    return newPane;
  }

  closePane(paneId: string): void {
    if (this.panes.length <= 1) {
      return;
    }

    const index = this.panes.findIndex((pane) => pane.id === paneId);
    if (index === -1) {
      return;
    }

    const remaining = this.panes.filter((pane) => pane.id !== paneId);
    this.panes = remaining;

    if (this.activePaneId === paneId) {
      const nextIndex = Math.min(index, remaining.length - 1);
      this.activePaneId = remaining[nextIndex]?.id ?? null;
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

    if (splitOrientation && this.panes.length < MAX_EDITOR_PANES) {
      this.paneOrientation = splitOrientation;
      const sourceIndex = paneId ? this.panes.findIndex((pane) => pane.id === paneId) : this.panes.length - 1;
      const insertAt = sourceIndex >= 0 ? sourceIndex + 1 : this.panes.length;
      const newPane: EditorPaneState = {
        id: this.createId('pane'),
        tabs: [tab],
        activeTabId: tab.id,
      };
      const nextPanes = this.panes.slice();
      nextPanes.splice(insertAt, 0, newPane);
      this.panes = nextPanes;
      this.activePaneId = newPane.id;
      return tab;
    }

    const targetPane = (paneId ? this.panes.find((pane) => pane.id === paneId) : undefined) ?? this.ensureActivePane();
    this.panes = this.panes.map((pane) =>
      pane.id === targetPane.id ? { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id } : pane,
    );
    this.activePaneId = targetPane.id;
    return tab;
  }

  openAnalyticsTab(datasetId: string, paneId?: string, splitOrientation?: PaneOrientation): AnalyticsTab | null {
    const dataset = this.getDatasetById(datasetId);
    if (!dataset) return null;

    const tab = this.buildAnalyticsTab(dataset);

    if (splitOrientation && this.panes.length < MAX_EDITOR_PANES) {
      this.paneOrientation = splitOrientation;
      const sourceIndex = paneId ? this.panes.findIndex((pane) => pane.id === paneId) : this.panes.length - 1;
      const insertAt = sourceIndex >= 0 ? sourceIndex + 1 : this.panes.length;
      const newPane: EditorPaneState = {
        id: this.createId('pane'),
        tabs: [tab],
        activeTabId: tab.id,
      };
      const nextPanes = this.panes.slice();
      nextPanes.splice(insertAt, 0, newPane);
      this.panes = nextPanes;
      this.activePaneId = newPane.id;
      return tab;
    }

    const targetPane = (paneId ? this.panes.find((pane) => pane.id === paneId) : undefined) ?? this.ensureActivePane();
    this.panes = this.panes.map((pane) =>
      pane.id === targetPane.id ? { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id } : pane,
    );
    this.activePaneId = targetPane.id;
    return tab;
  }

  selectTab(paneId: string, tabId: string): void {
    const pane = this.panes.find((entry) => entry.id === paneId);
    if (!pane || !pane.tabs.some((tab) => tab.id === tabId)) {
      return;
    }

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
        ? {
            ...source,
            id: this.createId('tab'),
            title: `${source.title} copy`,
            datasetIds: [...source.datasetIds],
          }
        : {
            ...source,
            id: this.createId('tab'),
            title: `${source.title} copy`,
          };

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
      const remainingPanes = this.panes.filter((entry) => entry.id !== paneId);
      this.panes = remainingPanes;
      if (this.activePaneId === paneId) {
        const nextPaneIdx = Math.min(paneIndex, remainingPanes.length - 1);
        this.activePaneId = remainingPanes[nextPaneIdx]?.id ?? null;
      }
      return;
    }

    let nextActiveTabId = pane.activeTabId;
    if (pane.activeTabId === tabId) {
      if (remainingTabs.length === 0) {
        nextActiveTabId = null;
      } else {
        nextActiveTabId = remainingTabs[Math.min(tabIndex, remainingTabs.length - 1)].id;
      }
    }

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

    const sourceIndex = this.panes.findIndex((pane) => pane.id === fromPaneId);
    const destPane = this.panes.find((pane) => pane.id === toPaneId);
    if (sourceIndex === -1 || !destPane) return;

    const sourcePane = this.panes[sourceIndex];
    const tabIndex = sourcePane.tabs.findIndex((tab) => tab.id === tabId);
    if (tabIndex === -1) return;

    const movedTab = sourcePane.tabs[tabIndex];
    const remainingSourceTabs = sourcePane.tabs.filter((tab) => tab.id !== tabId);

    const destTabs = destPane.tabs.slice();
    const insertAt =
      toIndex !== undefined ? Math.max(0, Math.min(destTabs.length, Math.trunc(toIndex))) : destTabs.length;
    destTabs.splice(insertAt, 0, movedTab);

    let nextPanes = this.panes.map((pane) => {
      if (pane.id === fromPaneId) {
        const nextSourceActive =
          pane.activeTabId === tabId
            ? (remainingSourceTabs[Math.min(tabIndex, remainingSourceTabs.length - 1)]?.id ?? null)
            : pane.activeTabId;
        return { ...pane, tabs: remainingSourceTabs, activeTabId: nextSourceActive };
      }

      if (pane.id === toPaneId) {
        return { ...pane, tabs: destTabs, activeTabId: movedTab.id };
      }

      return pane;
    });

    if (remainingSourceTabs.length === 0 && nextPanes.length > 1) {
      nextPanes = nextPanes.filter((pane) => pane.id !== fromPaneId);
    }

    this.panes = nextPanes;
    this.activePaneId = toPaneId;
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
          if (tab.id !== tabId || tab.kind !== 'graph') return tab;
          if (tab.datasetIds[0] === datasetId) return tab;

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
    const selectedDatasets =
      options.datasetIds && options.datasetIds.length > 0
        ? this.datasets.filter((dataset) => options.datasetIds!.includes(dataset.id))
        : this.datasets;

    const indexById = new Map<string, number>();
    selectedDatasets.forEach((dataset, index) => {
      indexById.set(dataset.id, index);
    });

    const windowOnly = options.windowOnly === true;
    const sliceStart = windowOnly ? this.windowStart : 0;
    const sliceEndExclusive = windowOnly ? this.windowEnd + 1 : this.frameCount;
    const startFrameOffset = windowOnly ? this.startFrameOffset + this.windowStart : this.startFrameOffset;

    const encodeDatasets: ShareEncodeDatasetInput[] = selectedDatasets.map((dataset) => ({
      name: dataset.name,
      metric: dataset.metric,
      qnormExp: dataset.qnormExp,
      primary: windowOnly ? dataset.primary.subarray(sliceStart, sliceEndExclusive) : dataset.primary,
      qnorm:
        dataset.qnorm !== null
          ? windowOnly
            ? dataset.qnorm.subarray(sliceStart, sliceEndExclusive)
            : dataset.qnorm
          : null,
      infNorm:
        dataset.infNorm !== null
          ? windowOnly
            ? dataset.infNorm.subarray(sliceStart, sliceEndExclusive)
            : dataset.infNorm
          : null,
    }));

    let layout: ShareWorkspaceLayout | undefined;
    if (options.includeLayout !== false && this.panes.length > 0) {
      const sharePanes: ShareLayoutPane[] = [];

      for (const pane of this.panes) {
        const survivingTabs: ShareEditorTab[] = [];
        let activeTabIndex = 0;

        for (const tab of pane.tabs) {
          if (tab.kind === 'graph') {
            const indices = tab.datasetIds
              .map((id) => indexById.get(id))
              .filter((idx): idx is number => idx !== undefined);

            if (indices.length > 0) {
              if (tab.id === pane.activeTabId) {
                activeTabIndex = survivingTabs.length;
              }
              survivingTabs.push({
                kind: 'graph',
                title: tab.title,
                datasetIndices: indices,
                settings: buildShareGraphSettings(tab),
              });
            }
          } else {
            const datasetIndex = indexById.get(tab.datasetId);
            if (datasetIndex !== undefined) {
              if (tab.id === pane.activeTabId) {
                activeTabIndex = survivingTabs.length;
              }
              survivingTabs.push({
                kind: 'analytics',
                title: tab.title,
                datasetIndex,
              });
            }
          }
        }

        if (survivingTabs.length > 0) {
          sharePanes.push({
            activeTabIndex,
            tabs: survivingTabs,
          });
        }
      }

      if (sharePanes.length > 0) {
        layout = {
          orientation: this.paneOrientation,
          panes: sharePanes,
        };
      }
    }

    return encodeSharePayload({
      precision: options.precision,
      startFrameOffset,
      fps: this.fps,
      datasets: encodeDatasets,
      layout,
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

    const hydratedPanes: EditorPaneState[] = [];
    let nextOrientation: PaneOrientation = 'horizontal';

    if (decoded.layout && decoded.layout.panes.length > 0) {
      nextOrientation = decoded.layout.orientation;

      for (const sharePane of decoded.layout.panes) {
        const tabs: EditorTab[] = [];

        for (const shareTab of sharePane.tabs) {
          if (shareTab.kind === 'graph') {
            const resolved = shareTab.datasetIndices
              .map((index) => hydratedDatasets[index])
              .filter((entry): entry is WorkspaceDataset => entry !== undefined);

            if (resolved.length > 0) {
              const settings = shareTab.settings ?? null;
              if (settings && Number.isFinite(settings.outlierSigma) && settings.outlierSigma > 0) {
                for (const dataset of resolved) {
                  if (dataset.outlierSigma !== settings.outlierSigma) {
                    const rawReport = analyzeSeries(dataset.primary, {
                      metric: dataset.metric,
                      qnorm: dataset.qnorm,
                      infNorm: dataset.infNorm,
                      qnormExp: dataset.qnormExp,
                      outlierSigma: settings.outlierSigma,
                    });
                    dataset.outlierSigma = settings.outlierSigma;
                    dataset.report = offsetReportFrames(rawReport, decoded.startFrameOffset);
                  }
                }
              }

              const [primary, ...overlays] = resolved;
              const overlayIds = overlays.map((entry) => entry.id);
              tabs.push(this.buildGraphTab(primary, overlayIds, shareTab.title, settings));
            }
          } else {
            const dataset = hydratedDatasets[shareTab.datasetIndex];
            if (dataset) {
              tabs.push(this.buildAnalyticsTab(dataset, shareTab.title));
            }
          }
        }

        if (tabs.length > 0) {
          const activeIndex = clampIndex(sharePane.activeTabIndex, tabs.length);
          hydratedPanes.push({
            id: this.createId('pane'),
            tabs,
            activeTabId: tabs[activeIndex]?.id ?? tabs[0].id,
          });
        }
      }
    }

    if (hydratedPanes.length === 0) {
      const defaultTabs = hydratedDatasets.map((dataset) => this.buildGraphTab(dataset));
      hydratedPanes.push({
        id: this.createId('pane'),
        tabs: defaultTabs,
        activeTabId: defaultTabs[0]?.id ?? null,
      });
    }

    this.colorCursor = hydratedDatasets.length;
    this.startFrameOffset = decoded.startFrameOffset;
    this.fps = decoded.fps ?? null;
    this.datasets = hydratedDatasets;
    this.paneOrientation = nextOrientation;
    this.panes = hydratedPanes;
    this.activePaneId = hydratedPanes[0]?.id ?? null;
    this.windowStart = 0;
    this.windowEnd = Math.max(expectedFrameCount - 1, 0);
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
    if (payload === null) {
      return false;
    }

    try {
      this.hydrateFromEncodedShare(payload);
      return true;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.bootError = `Failed to load shared link: ${message}`;
      return false;
    }
  }
}

export const workspace = new WorkspaceStore();
