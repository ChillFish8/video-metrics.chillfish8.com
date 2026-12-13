import { defaultInvertY, overlayColor } from '../metricScale';
import { generateSampleDatasets } from '../sampleData';
import type {
  AnalyticsReport,
  MetricKind,
  ParsedDataset,
  ShareDecodeResult,
  ShareEditorTab,
  ShareEncodeDatasetInput,
  ShareEncodeResult,
  ShareLayoutPane,
  SharePrecision,
  ShareWorkspaceLayout,
} from '../types';
import { extractSharePayloadFromUrl } from '../urlShare';
import { analyzeSeries, decodeSharePayload, encodeSharePayload, parseFfvshipJson } from '../wasm/client';

export type GridLayoutMode = 'auto' | 'single' | 'double';

export interface WorkspaceDataset {
  id: string;
  name: string;
  metric: MetricKind;
  metricInferred: boolean;
  frameCount: number;
  columnCount: number;
  primary: Float64Array;
  qnorm: Float64Array | null;
  infNorm: Float64Array | null;
  qnormExp: number;
  color: string;
  report: AnalyticsReport;
  outlierSigma: number;
}

export interface MetricTileState {
  id: string;
  title: string;
  datasetIds: string[];
  invertY: boolean;
  showThreeNorm: boolean;
  showQnorm: boolean;
  showInfNorm: boolean;
  showOutliers: boolean;
  showShifts: boolean;
  showRollingBaseline: boolean;
  showReferenceBands: boolean;
  outlierSigma: number;
  analyticsOpen: boolean;
}

export interface WorkspaceTab {
  id: string;
  title: string;
  gridMode: GridLayoutMode;
  tiles: MetricTileState[];
}

export interface ShareBannerInfo {
  precision: SharePrecision;
  datasetCount: number;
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
}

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
  tabs: WorkspaceTab[] = $state([]);
  activeTabId: string | null = $state(null);
  fps: number | null = $state(null);
  syncZoom = $state(false);
  drawerOpen = $state(false);
  sharedBanner: ShareBannerInfo | null = $state(null);
  bootError: string | null = $state(null);

  private nextId = 1;
  private colorCursor = 0;

  get hasDatasets(): boolean {
    return this.datasets.length > 0;
  }

  get activeTab(): WorkspaceTab | null {
    if (this.tabs.length === 0) {
      return null;
    }

    return this.tabs.find((tab) => tab.id === this.activeTabId) ?? this.tabs[0];
  }

  getDatasetById(datasetId: string): WorkspaceDataset | undefined {
    return this.datasets.find((dataset) => dataset.id === datasetId);
  }

  private createId(prefix: string): string {
    const id = `${prefix}-${this.nextId}`;
    this.nextId += 1;
    return id;
  }

  private buildDataset(parsed: ParsedDataset, outlierSigma = DEFAULT_OUTLIER_SIGMA): WorkspaceDataset {
    const report = analyzeSeries(parsed.primary, {
      metric: parsed.metric,
      qnorm: parsed.qnorm,
      infNorm: parsed.infNorm,
      qnormExp: parsed.qnormExp,
      outlierSigma,
    });

    const color = overlayColor(this.colorCursor);
    this.colorCursor += 1;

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

  private buildTile(dataset: WorkspaceDataset, extraDatasetIds: string[] = []): MetricTileState {
    const datasetIds = [dataset.id, ...extraDatasetIds.filter((id) => id !== dataset.id)];

    return {
      id: this.createId('tile'),
      title: dataset.name,
      datasetIds,
      invertY: defaultInvertY(dataset.metric),
      showThreeNorm: true,
      showQnorm: dataset.qnorm !== null,
      showInfNorm: dataset.infNorm !== null,
      showOutliers: true,
      showShifts: true,
      showRollingBaseline: false,
      showReferenceBands: false,
      outlierSigma: dataset.outlierSigma,
      analyticsOpen: false,
    };
  }

  private ensureActiveTab(): WorkspaceTab {
    const existing = this.activeTab;
    if (existing !== null) {
      this.activeTabId = existing.id;
      return existing;
    }

    const tab: WorkspaceTab = {
      id: this.createId('tab'),
      title: 'Overview',
      gridMode: 'auto',
      tiles: [],
    };
    this.tabs = [tab];
    this.activeTabId = tab.id;
    return tab;
  }

  ingestRawFiles(files: { filename: string; raw: string }[]): IngestResult {
    const added: WorkspaceDataset[] = [];
    const errors: IngestError[] = [];

    for (const file of files) {
      try {
        const parsed = parseFfvshipJson(file.raw, file.filename);
        const dataset = this.buildDataset(parsed);
        added.push(dataset);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ filename: file.filename, message });
      }
    }

    if (added.length > 0) {
      this.datasets = [...this.datasets, ...added];
      const targetTab = this.ensureActiveTab();
      const newTiles = added.map((dataset) => this.buildTile(dataset));
      this.tabs = this.tabs.map((tab) =>
        tab.id === targetTab.id ? { ...tab, tiles: [...tab.tiles, ...newTiles] } : tab,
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
    const report = analyzeSeries(target.primary, {
      metric,
      qnorm: target.qnorm,
      infNorm: target.infNorm,
      qnormExp,
      outlierSigma: target.outlierSigma,
    });

    this.datasets = this.datasets.map((dataset) =>
      dataset.id === datasetId ? { ...dataset, metric, metricInferred: false, qnormExp, report } : dataset,
    );

    const nextInvertY = defaultInvertY(metric);
    this.tabs = this.tabs.map((tab) => ({
      ...tab,
      tiles: tab.tiles.map((tile) => (tile.datasetIds[0] === datasetId ? { ...tile, invertY: nextInvertY } : tile)),
    }));
  }

  setDatasetQnormExp(datasetId: string, qnormExp: number): void {
    const target = this.getDatasetById(datasetId);
    if (!target) return;

    const clamped = Math.max(1, Math.min(32, Math.round(qnormExp)));
    if (clamped === target.qnormExp) return;

    const report = analyzeSeries(target.primary, {
      metric: target.metric,
      qnorm: target.qnorm,
      infNorm: target.infNorm,
      qnormExp: clamped,
      outlierSigma: target.outlierSigma,
    });

    this.datasets = this.datasets.map((dataset) =>
      dataset.id === datasetId ? { ...dataset, qnormExp: clamped, report } : dataset,
    );
  }

  setDatasetOutlierSigma(datasetId: string, outlierSigma: number): void {
    const target = this.getDatasetById(datasetId);
    if (!target || !Number.isFinite(outlierSigma) || outlierSigma <= 0) return;

    const report = analyzeSeries(target.primary, {
      metric: target.metric,
      qnorm: target.qnorm,
      infNorm: target.infNorm,
      qnormExp: target.qnormExp,
      outlierSigma,
    });

    this.datasets = this.datasets.map((dataset) =>
      dataset.id === datasetId ? { ...dataset, outlierSigma, report } : dataset,
    );
  }

  removeDataset(datasetId: string): void {
    this.datasets = this.datasets.filter((dataset) => dataset.id !== datasetId);

    if (this.datasets.length === 0) {
      this.tabs = [];
      this.activeTabId = null;
      this.sharedBanner = null;
      return;
    }

    this.tabs = this.tabs.map((tab) => ({
      ...tab,
      tiles: tab.tiles
        .map((tile) => ({
          ...tile,
          datasetIds: tile.datasetIds.filter((id) => id !== datasetId),
        }))
        .filter((tile) => tile.datasetIds.length > 0),
    }));
  }

  clearAll(): void {
    this.datasets = [];
    this.tabs = [];
    this.activeTabId = null;
    this.sharedBanner = null;
    this.bootError = null;
    this.drawerOpen = false;
    this.colorCursor = 0;
  }

  addTab(title?: string): WorkspaceTab {
    const label = title?.trim() || `Tab ${this.tabs.length + 1}`;
    const tab: WorkspaceTab = {
      id: this.createId('tab'),
      title: label,
      gridMode: 'auto',
      tiles: [],
    };
    this.tabs = [...this.tabs, tab];
    this.activeTabId = tab.id;
    return tab;
  }

  selectTab(tabId: string): void {
    if (this.tabs.some((tab) => tab.id === tabId)) {
      this.activeTabId = tabId;
    }
  }

  renameTab(tabId: string, title: string): void {
    const trimmed = title.trim();
    if (trimmed.length === 0) return;

    this.tabs = this.tabs.map((tab) => (tab.id === tabId ? { ...tab, title: trimmed } : tab));
  }

  setTabGridMode(tabId: string, gridMode: GridLayoutMode): void {
    this.tabs = this.tabs.map((tab) => (tab.id === tabId ? { ...tab, gridMode } : tab));
  }

  reorderTabs(fromIndex: number, toIndex: number): void {
    this.tabs = reorderList(this.tabs, fromIndex, toIndex);
  }

  duplicateTab(tabId: string): WorkspaceTab | null {
    const source = this.tabs.find((tab) => tab.id === tabId);
    if (!source) return null;

    const duplicated: WorkspaceTab = {
      id: this.createId('tab'),
      title: `${source.title} copy`,
      gridMode: source.gridMode,
      tiles: source.tiles.map((tile) => ({
        ...tile,
        id: this.createId('tile'),
        datasetIds: [...tile.datasetIds],
      })),
    };

    const sourceIndex = this.tabs.findIndex((tab) => tab.id === tabId);
    const nextTabs = this.tabs.slice();
    nextTabs.splice(sourceIndex + 1, 0, duplicated);
    this.tabs = nextTabs;
    this.activeTabId = duplicated.id;
    return duplicated;
  }

  closeTab(tabId: string): void {
    const index = this.tabs.findIndex((tab) => tab.id === tabId);
    if (index === -1) return;

    const remaining = this.tabs.filter((tab) => tab.id !== tabId);
    this.tabs = remaining;

    if (this.activeTabId === tabId) {
      if (remaining.length === 0) {
        this.activeTabId = null;
      } else {
        const nextIndex = Math.min(index, remaining.length - 1);
        this.activeTabId = remaining[nextIndex].id;
      }
    }
  }

  addTile(datasetId: string, tabId?: string): MetricTileState | null {
    const dataset = this.getDatasetById(datasetId);
    if (!dataset) return null;

    const targetTab = (tabId ? this.tabs.find((tab) => tab.id === tabId) : undefined) ?? this.ensureActiveTab();
    const tile = this.buildTile(dataset);

    this.tabs = this.tabs.map((tab) => (tab.id === targetTab.id ? { ...tab, tiles: [...tab.tiles, tile] } : tab));

    return tile;
  }

  updateTile(tabId: string, tileId: string, patch: Partial<Omit<MetricTileState, 'id'>>): void {
    this.tabs = this.tabs.map((tab) => {
      if (tab.id !== tabId) return tab;
      return {
        ...tab,
        tiles: tab.tiles.map((tile) => (tile.id === tileId ? { ...tile, ...patch } : tile)),
      };
    });
  }

  setTileOutlierSigma(tabId: string, tileId: string, sigma: number): void {
    const tab = this.tabs.find((entry) => entry.id === tabId);
    const tile = tab?.tiles.find((entry) => entry.id === tileId);
    if (!tile) return;

    this.updateTile(tabId, tileId, { outlierSigma: sigma });
    const primaryDatasetId = tile.datasetIds[0];
    if (primaryDatasetId) {
      this.setDatasetOutlierSigma(primaryDatasetId, sigma);
    }
  }

  addOverlayToTile(tabId: string, tileId: string, datasetId: string): void {
    if (!this.getDatasetById(datasetId)) return;

    this.tabs = this.tabs.map((tab) => {
      if (tab.id !== tabId) return tab;
      return {
        ...tab,
        tiles: tab.tiles.map((tile) => {
          if (tile.id !== tileId || tile.datasetIds.includes(datasetId)) {
            return tile;
          }
          return { ...tile, datasetIds: [...tile.datasetIds, datasetId] };
        }),
      };
    });
  }

  removeOverlayFromTile(tabId: string, tileId: string, datasetId: string): void {
    this.tabs = this.tabs.map((tab) => {
      if (tab.id !== tabId) return tab;
      return {
        ...tab,
        tiles: tab.tiles.map((tile) => {
          if (tile.id !== tileId || tile.datasetIds.length <= 1) {
            return tile;
          }
          const filtered = tile.datasetIds.filter((id) => id !== datasetId);
          return filtered.length > 0 ? { ...tile, datasetIds: filtered } : tile;
        }),
      };
    });
  }

  reorderTiles(tabId: string, fromIndex: number, toIndex: number): void {
    this.tabs = this.tabs.map((tab) =>
      tab.id === tabId ? { ...tab, tiles: reorderList(tab.tiles, fromIndex, toIndex) } : tab,
    );
  }

  moveTileToTab(fromTabId: string, tileId: string, toTabId: string): void {
    if (fromTabId === toTabId) return;

    const sourceTab = this.tabs.find((tab) => tab.id === fromTabId);
    const destTab = this.tabs.find((tab) => tab.id === toTabId);
    if (!sourceTab || !destTab) return;

    const tile = sourceTab.tiles.find((entry) => entry.id === tileId);
    if (!tile) return;

    this.tabs = this.tabs.map((tab) => {
      if (tab.id === fromTabId) {
        return { ...tab, tiles: tab.tiles.filter((entry) => entry.id !== tileId) };
      }
      if (tab.id === toTabId) {
        return { ...tab, tiles: [...tab.tiles, tile] };
      }
      return tab;
    });
  }

  closeTile(tabId: string, tileId: string): void {
    this.tabs = this.tabs.map((tab) =>
      tab.id === tabId ? { ...tab, tiles: tab.tiles.filter((tile) => tile.id !== tileId) } : tab,
    );
  }

  setFps(fps: number | null): void {
    this.fps = fps !== null && Number.isFinite(fps) && fps > 0 ? fps : null;
  }

  toggleSyncZoom(): void {
    this.syncZoom = !this.syncZoom;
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

    const encodeDatasets: ShareEncodeDatasetInput[] = selectedDatasets.map((dataset) => ({
      name: dataset.name,
      metric: dataset.metric,
      qnormExp: dataset.qnormExp,
      primary: dataset.primary,
      qnorm: dataset.qnorm,
      infNorm: dataset.infNorm,
    }));

    let layout: ShareWorkspaceLayout | undefined;
    if (options.includeLayout !== false && this.tabs.length > 0) {
      const panes: ShareLayoutPane[] = [];
      for (const tab of this.tabs) {
        const graphTabs: ShareEditorTab[] = [];
        for (const tile of tab.tiles) {
          const indices = tile.datasetIds
            .map((id) => indexById.get(id))
            .filter((idx): idx is number => idx !== undefined);
          if (indices.length > 0) {
            graphTabs.push({
              kind: 'graph',
              title: graphTabs.length === 0 ? tab.title : tile.title,
              datasetIndices: indices,
            });
          }
        }
        if (graphTabs.length > 0) {
          panes.push({ activeTabIndex: 0, tabs: graphTabs });
        }
      }
      if (panes.length > 0) {
        layout = { orientation: 'horizontal', panes };
      }
    }

    return encodeSharePayload({
      precision: options.precision,
      startFrameOffset: 0,
      fps: this.fps,
      datasets: encodeDatasets,
      layout,
    });
  }

  hydrateFromEncodedShare(encoded: string): ShareDecodeResult {
    const decoded = decodeSharePayload(encoded);
    this.colorCursor = 0;

    const hydratedDatasets = decoded.datasets.map((parsed) => this.buildDataset(parsed));
    const hydratedTabs: WorkspaceTab[] = [];

    if (decoded.layout && decoded.layout.panes.length > 0) {
      for (const pane of decoded.layout.panes) {
        const tiles: MetricTileState[] = [];
        let tabTitle = 'Overview';
        for (const editorTab of pane.tabs) {
          if (editorTab.kind !== 'graph') {
            continue;
          }
          if (tiles.length === 0 && editorTab.title.length > 0) {
            tabTitle = editorTab.title;
          }
          const resolved = editorTab.datasetIndices
            .map((index) => hydratedDatasets[index])
            .filter((entry): entry is WorkspaceDataset => entry !== undefined);
          if (resolved.length > 0) {
            const [primary, ...overlays] = resolved;
            const overlayIds = overlays.map((entry) => entry.id);
            tiles.push(this.buildTile(primary, overlayIds));
          }
        }
        if (tiles.length > 0) {
          hydratedTabs.push({
            id: this.createId('tab'),
            title: tabTitle,
            gridMode: 'auto',
            tiles,
          });
        }
      }
    }

    if (hydratedTabs.length === 0) {
      hydratedTabs.push({
        id: this.createId('tab'),
        title: 'Overview',
        gridMode: 'auto',
        tiles: hydratedDatasets.map((dataset) => this.buildTile(dataset)),
      });
    }

    this.datasets = hydratedDatasets;
    this.tabs = hydratedTabs;
    this.activeTabId = hydratedTabs[0]?.id ?? null;
    this.sharedBanner = {
      precision: decoded.precision,
      datasetCount: hydratedDatasets.length,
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
