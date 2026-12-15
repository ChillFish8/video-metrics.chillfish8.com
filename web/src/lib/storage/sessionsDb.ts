import { pickNonConflictingOklchColor } from '../oklchColor';
import type {
  EditorPaneState,
  EditorTab,
  FormulaExpression,
  FormulaTab,
  GraphTab,
  LayoutNode,
  MetricKind,
  PaneOrientation,
  WorkspaceDataset,
} from '../types';

const MAX_FORMULA_EXPRESSIONS = 16;
const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export const SESSIONS_DB_NAME = 'video-metrics-sessions';
export const SESSIONS_DB_VERSION = 1;
export const SESSIONS_META_STORE = 'sessions_meta';
export const SESSIONS_DATA_STORE = 'sessions_data';
export const AUTOSAVE_SESSION_ID = '__autosave_active__';

export interface SavedSessionDataset {
  id: string;
  name: string;
  filename: string;
  metric: MetricKind;
  metricInferred: boolean;
  qnormExp: number;
  frameCount: number;
  nonFiniteCount: number;
  outlierSigma: number;
  primary: Float32Array;
  qnorm: Float32Array | null;
  infNorm: Float32Array | null;
}

export interface SavedSessionSnapshot {
  version: 1;
  datasets: SavedSessionDataset[];
  layoutTree: LayoutNode | null;
  panes: EditorPaneState[];
  activePaneId: string | null;
  paneOrientation: PaneOrientation;
  startFrameOffset: number;
  windowStart: number;
  windowEnd: number;
  fps: number | null;
}

export interface SavedSessionMetadata {
  id: string;
  name: string;
  savedAt: number;
  createdAt: number;
  lastUsedAt: number;
  datasetCount: number;
  frameCount: number;
  approxBytes: number;
}

export interface SavedSessionRecord extends SavedSessionMetadata {
  snapshot: SavedSessionSnapshot;
}

export interface WorkspaceSnapshotSource {
  datasets: WorkspaceDataset[];
  layoutTree: LayoutNode | null;
  panes: EditorPaneState[];
  activePaneId: string | null;
  paneOrientation: PaneOrientation;
  startFrameOffset: number;
  windowStart: number;
  windowEnd: number;
  fps: number | null;
}

export interface SessionsStorageAdapter {
  isAvailable(): boolean;
  listSessions(): Promise<SavedSessionMetadata[]>;
  getSession(id: string): Promise<SavedSessionRecord | null>;
  putSession(record: SavedSessionRecord): Promise<SavedSessionMetadata>;
  deleteSession(id: string): Promise<void>;
}

interface StoredSnapshotEntry {
  id: string;
  snapshot: SavedSessionSnapshot;
}

function countNonFinite(values: Float64Array | Float32Array): number {
  let count = 0;
  for (let i = 0; i < values.length; i += 1) {
    if (!Number.isFinite(values[i])) {
      count += 1;
    }
  }
  return count;
}

export function toFloat32Array(values: Float64Array | Float32Array): Float32Array {
  return new Float32Array(values);
}

export function toFloat64Array(values: Float32Array | Float64Array): Float64Array {
  return new Float64Array(values);
}

export function cloneLayoutTree(node: LayoutNode | null): LayoutNode | null {
  if (node === null) {
    return null;
  }

  if (node.kind === 'leaf') {
    return {
      kind: 'leaf',
      paneId: node.paneId,
    };
  }

  return {
    kind: 'split',
    id: node.id,
    orientation: node.orientation,
    ratio: node.ratio,
    first: cloneLayoutTree(node.first) as LayoutNode,
    second: cloneLayoutTree(node.second) as LayoutNode,
  };
}

function cloneGraphTab(tab: GraphTab): GraphTab {
  return {
    id: tab.id,
    kind: 'graph',
    title: tab.title,
    datasetIds: [...tab.datasetIds],
    invertY: tab.invertY,
    showThreeNorm: tab.showThreeNorm,
    showQnorm: tab.showQnorm,
    showInfNorm: tab.showInfNorm,
    outlierMode: tab.outlierMode,
    showShifts: tab.showShifts,
    showRollingBaseline: tab.showRollingBaseline,
    showReferenceBands: tab.showReferenceBands,
    outlierSigma: tab.outlierSigma,
  };
}

function cloneFormulaTab(tab: FormulaTab): FormulaTab {
  const raw = tab as unknown as Record<string, unknown>;
  const tabId = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : 'tab-formula';
  const title = typeof raw.title === 'string' && raw.title.trim().length > 0 ? raw.title : 'Formula';
  const invertY = Boolean(raw.invertY);
  const rawExpressions = Array.isArray(raw.expressions) ? raw.expressions : [];
  const usedColors: string[] = [];
  const expressions: FormulaExpression[] = [];

  for (const item of rawExpressions) {
    if (expressions.length >= MAX_FORMULA_EXPRESSIONS) {
      break;
    }
    if (item === null || typeof item !== 'object') {
      continue;
    }

    const entry = item as Record<string, unknown>;
    const exprId =
      typeof entry.id === 'string' && entry.id.length > 0 ? entry.id : `${tabId}-expr-${expressions.length + 1}`;
    const expression = typeof entry.expression === 'string' ? entry.expression : '';
    const label = typeof entry.label === 'string' ? entry.label : '';
    const rawColor = typeof entry.color === 'string' ? entry.color.trim() : '';
    const color = HEX_COLOR_PATTERN.test(rawColor) ? rawColor : pickNonConflictingOklchColor(usedColors);
    usedColors.push(color);

    expressions.push({
      id: exprId,
      expression,
      label,
      color,
      visible: entry.visible !== false,
    });
  }

  return {
    id: tabId,
    kind: 'formula',
    title,
    expressions,
    invertY,
  };
}

function cloneEditorTab(tab: EditorTab): EditorTab | null {
  if (!tab || typeof tab !== 'object') {
    return null;
  }

  if (tab.kind === 'graph') {
    return cloneGraphTab(tab);
  }

  if (tab.kind === 'analytics') {
    return {
      id: tab.id,
      kind: 'analytics',
      title: tab.title,
      datasetId: tab.datasetId,
    };
  }

  if (tab.kind === 'formula') {
    return cloneFormulaTab(tab);
  }

  if (tab.kind === 'formula-editor') {
    const raw = tab as unknown as Record<string, unknown>;
    const formulaTabId = typeof raw.formulaTabId === 'string' ? raw.formulaTabId : '';
    if (formulaTabId.length === 0) {
      return null;
    }

    return {
      id: tab.id,
      kind: 'formula-editor',
      title: typeof raw.title === 'string' && raw.title.trim().length > 0 ? raw.title : 'Formula Expressions',
      formulaTabId,
    };
  }

  return null;
}

export function clonePanes(panes: EditorPaneState[]): EditorPaneState[] {
  return panes.map((pane) => {
    const tabs = pane.tabs.map((tab) => cloneEditorTab(tab)).filter((tab): tab is EditorTab => tab !== null);
    const activeStillExists = pane.activeTabId !== null && tabs.some((tab) => tab.id === pane.activeTabId);
    return {
      id: pane.id,
      activeTabId: activeStillExists ? pane.activeTabId : (tabs[0]?.id ?? null),
      tabs,
    };
  });
}

export function cloneSavedDataset(dataset: SavedSessionDataset): SavedSessionDataset {
  return {
    id: dataset.id,
    name: dataset.name,
    filename: dataset.filename,
    metric: dataset.metric,
    metricInferred: dataset.metricInferred,
    qnormExp: dataset.qnormExp,
    frameCount: dataset.frameCount,
    nonFiniteCount: dataset.nonFiniteCount,
    outlierSigma: dataset.outlierSigma,
    primary: new Float32Array(dataset.primary),
    qnorm: dataset.qnorm !== null ? new Float32Array(dataset.qnorm) : null,
    infNorm: dataset.infNorm !== null ? new Float32Array(dataset.infNorm) : null,
  };
}

export function cloneSessionSnapshot(snapshot: SavedSessionSnapshot): SavedSessionSnapshot {
  return {
    version: 1,
    datasets: snapshot.datasets.map((dataset) => cloneSavedDataset(dataset)),
    layoutTree: cloneLayoutTree(snapshot.layoutTree),
    panes: clonePanes(snapshot.panes),
    activePaneId: snapshot.activePaneId,
    paneOrientation: snapshot.paneOrientation,
    startFrameOffset: snapshot.startFrameOffset,
    windowStart: snapshot.windowStart,
    windowEnd: snapshot.windowEnd,
    fps: snapshot.fps,
  };
}

function parseNumericSuffix(id: string): number {
  const dashIndex = id.lastIndexOf('-');
  if (dashIndex === -1) {
    return 0;
  }

  const parsed = Number.parseInt(id.slice(dashIndex + 1), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function maxTreeSplitSuffix(node: LayoutNode | null): number {
  if (node === null || node.kind === 'leaf') {
    return 0;
  }

  return Math.max(parseNumericSuffix(node.id), maxTreeSplitSuffix(node.first), maxTreeSplitSuffix(node.second));
}

export function maxSnapshotIdSuffix(snapshot: SavedSessionSnapshot): number {
  let maxSuffix = maxTreeSplitSuffix(snapshot.layoutTree);

  for (const dataset of snapshot.datasets) {
    maxSuffix = Math.max(maxSuffix, parseNumericSuffix(dataset.id));
  }

  for (const pane of snapshot.panes) {
    maxSuffix = Math.max(maxSuffix, parseNumericSuffix(pane.id));
    for (const tab of pane.tabs) {
      maxSuffix = Math.max(maxSuffix, parseNumericSuffix(tab.id));
      if (tab.kind === 'formula' && Array.isArray(tab.expressions)) {
        for (const expr of tab.expressions) {
          if (typeof expr?.id === 'string') {
            maxSuffix = Math.max(maxSuffix, parseNumericSuffix(expr.id));
          }
        }
      }
    }
  }

  return maxSuffix;
}

export function serializeWorkspaceSnapshot(source: WorkspaceSnapshotSource): SavedSessionSnapshot {
  const datasets: SavedSessionDataset[] = source.datasets.map((dataset) => ({
    id: dataset.id,
    name: dataset.name,
    filename: dataset.name,
    metric: dataset.metric,
    metricInferred: dataset.metricInferred,
    qnormExp: dataset.qnormExp,
    frameCount: dataset.frameCount,
    nonFiniteCount: dataset.report?.summary?.missingCount ?? countNonFinite(dataset.primary),
    outlierSigma: dataset.outlierSigma,
    primary: toFloat32Array(dataset.primary),
    qnorm: dataset.qnorm !== null ? toFloat32Array(dataset.qnorm) : null,
    infNorm: dataset.infNorm !== null ? toFloat32Array(dataset.infNorm) : null,
  }));

  return {
    version: 1,
    datasets,
    layoutTree: cloneLayoutTree(source.layoutTree),
    panes: clonePanes(source.panes),
    activePaneId: source.activePaneId,
    paneOrientation: source.paneOrientation,
    startFrameOffset: source.startFrameOffset,
    windowStart: source.windowStart,
    windowEnd: source.windowEnd,
    fps: source.fps,
  };
}

export function estimateSnapshotBytes(snapshot: SavedSessionSnapshot): number {
  let seriesBytes = 0;
  for (const dataset of snapshot.datasets) {
    seriesBytes += dataset.primary.byteLength;
    if (dataset.qnorm !== null) {
      seriesBytes += dataset.qnorm.byteLength;
    }
    if (dataset.infNorm !== null) {
      seriesBytes += dataset.infNorm.byteLength;
    }
  }

  const metadataShell = {
    version: snapshot.version,
    datasets: snapshot.datasets.map((dataset) => ({
      id: dataset.id,
      name: dataset.name,
      filename: dataset.filename,
      metric: dataset.metric,
      metricInferred: dataset.metricInferred,
      qnormExp: dataset.qnormExp,
      frameCount: dataset.frameCount,
      nonFiniteCount: dataset.nonFiniteCount,
      outlierSigma: dataset.outlierSigma,
    })),
    layoutTree: snapshot.layoutTree,
    panes: snapshot.panes,
    activePaneId: snapshot.activePaneId,
    paneOrientation: snapshot.paneOrientation,
    startFrameOffset: snapshot.startFrameOffset,
    windowStart: snapshot.windowStart,
    windowEnd: snapshot.windowEnd,
    fps: snapshot.fps,
  };

  const jsonBytes = JSON.stringify(metadataShell).length;
  return seriesBytes + jsonBytes;
}

export function formatSessionBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }

  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }

  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) {
    return `${kilobytes.toFixed(1)} KB`;
  }

  const megabytes = kilobytes / 1024;
  return `${megabytes.toFixed(2)} MB`;
}

export interface SmartTimestamp {
  label: string;
  full: string;
}

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

export function formatSmartTimestamp(timestampMs: number, nowMs: number = Date.now()): SmartTimestamp {
  const date = new Date(timestampMs);
  if (!Number.isFinite(timestampMs) || Number.isNaN(date.getTime())) {
    return { label: '', full: '' };
  }

  const full = date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const resolvedNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const diffMs = resolvedNow - timestampMs;

  if (diffMs > -MS_PER_MINUTE && diffMs < MS_PER_MINUTE) {
    return { label: 'just now', full };
  }

  if (diffMs >= MS_PER_MINUTE && diffMs < MS_PER_HOUR) {
    const minutes = Math.floor(diffMs / MS_PER_MINUTE);
    return { label: `${minutes} min ago`, full };
  }

  if (diffMs >= MS_PER_HOUR && diffMs < MS_PER_DAY) {
    const hours = Math.floor(diffMs / MS_PER_HOUR);
    const label = hours === 1 ? '1 hr ago' : `${hours} hrs ago`;
    return { label, full };
  }

  if (diffMs >= MS_PER_DAY && diffMs < 7 * MS_PER_DAY) {
    const label = date.toLocaleString(undefined, {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
    return { label, full };
  }

  if (diffMs >= 7 * MS_PER_DAY && diffMs < 30 * MS_PER_DAY) {
    const label = date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    return { label, full };
  }

  const nowDate = new Date(resolvedNow);
  const sameYear = date.getFullYear() === nowDate.getFullYear();
  const label = sameYear
    ? date.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
      })
    : date.toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });

  return { label, full };
}

export function formatSessionTimestamp(timestampMs: number): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

type StoredSessionMetadata = Omit<SavedSessionMetadata, 'createdAt' | 'lastUsedAt'> & {
  createdAt?: number;
  lastUsedAt?: number;
};

function normalizeSessionMetadata(meta: StoredSessionMetadata): SavedSessionMetadata {
  const fallback = meta.savedAt;
  const createdAt = typeof meta.createdAt === 'number' && Number.isFinite(meta.createdAt) ? meta.createdAt : fallback;
  const lastUsedAt =
    typeof meta.lastUsedAt === 'number' && Number.isFinite(meta.lastUsedAt) ? meta.lastUsedAt : fallback;

  return {
    id: meta.id,
    name: meta.name,
    savedAt: meta.savedAt,
    createdAt,
    lastUsedAt,
    datasetCount: meta.datasetCount,
    frameCount: meta.frameCount,
    approxBytes: meta.approxBytes,
  };
}

function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  const randomPart = Math.random().toString(36).slice(2, 10);
  return `session-${Date.now()}-${randomPart}`;
}

function sortMetadataNewestFirst(items: SavedSessionMetadata[]): SavedSessionMetadata[] {
  return items.slice().sort((left, right) => {
    if (right.lastUsedAt !== left.lastUsedAt) {
      return right.lastUsedAt - left.lastUsedAt;
    }

    return right.savedAt - left.savedAt;
  });
}

function resolveDefaultIdbFactory(): IDBFactory | null {
  if (typeof indexedDB === 'undefined' || indexedDB === null) {
    return null;
  }

  return indexedDB;
}

function openSessionsDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(SESSIONS_DB_NAME, SESSIONS_DB_VERSION);
    } catch (error: unknown) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(SESSIONS_META_STORE)) {
        database.createObjectStore(SESSIONS_META_STORE, { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains(SESSIONS_DATA_STORE)) {
        database.createObjectStore(SESSIONS_DATA_STORE, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = () => {
      reject(request.error ?? new Error('Failed to open IndexedDB sessions store.'));
    };

    request.onblocked = () => {
      reject(new Error('IndexedDB sessions store upgrade was blocked.'));
    };
  });
}

function runRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

function waitForTransaction(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

function normalizeRestoredSnapshot(snapshot: SavedSessionSnapshot): SavedSessionSnapshot {
  return {
    ...snapshot,
    datasets: snapshot.datasets.map((dataset) => ({
      ...dataset,
      primary: dataset.primary instanceof Float32Array ? dataset.primary : new Float32Array(dataset.primary),
      qnorm:
        dataset.qnorm === null
          ? null
          : dataset.qnorm instanceof Float32Array
            ? dataset.qnorm
            : new Float32Array(dataset.qnorm),
      infNorm:
        dataset.infNorm === null
          ? null
          : dataset.infNorm instanceof Float32Array
            ? dataset.infNorm
            : new Float32Array(dataset.infNorm),
    })),
  };
}

export function createIndexedDbSessionsAdapter(idbFactory?: IDBFactory | null): SessionsStorageAdapter {
  const getFactory = (): IDBFactory | null => {
    if (idbFactory !== undefined) {
      return idbFactory;
    }

    return resolveDefaultIdbFactory();
  };

  return {
    isAvailable(): boolean {
      return getFactory() !== null;
    },

    async listSessions(): Promise<SavedSessionMetadata[]> {
      const factory = getFactory();
      if (factory === null) {
        return [];
      }

      let database: IDBDatabase | null = null;
      try {
        database = await openSessionsDatabase(factory);
        const transaction = database.transaction(SESSIONS_META_STORE, 'readonly');
        const store = transaction.objectStore(SESSIONS_META_STORE);
        const rows = await runRequest<StoredSessionMetadata[]>(store.getAll());
        const visibleRows = rows.filter((row) => row.id !== AUTOSAVE_SESSION_ID);
        const normalized = visibleRows.map((row) => normalizeSessionMetadata(row));
        return sortMetadataNewestFirst(normalized);
      } catch {
        return [];
      } finally {
        database?.close();
      }
    },

    async getSession(id: string): Promise<SavedSessionRecord | null> {
      const factory = getFactory();
      if (factory === null) {
        return null;
      }

      let database: IDBDatabase | null = null;
      try {
        database = await openSessionsDatabase(factory);
        const transaction = database.transaction([SESSIONS_META_STORE, SESSIONS_DATA_STORE], 'readonly');
        const metaStore = transaction.objectStore(SESSIONS_META_STORE);
        const dataStore = transaction.objectStore(SESSIONS_DATA_STORE);
        const [meta, data] = await Promise.all([
          runRequest<StoredSessionMetadata | undefined>(metaStore.get(id)),
          runRequest<StoredSnapshotEntry | undefined>(dataStore.get(id)),
        ]);

        if (!meta || !data) {
          return null;
        }

        const normalizedMeta = normalizeSessionMetadata(meta);
        return {
          ...normalizedMeta,
          snapshot: normalizeRestoredSnapshot(data.snapshot),
        };
      } catch {
        return null;
      } finally {
        database?.close();
      }
    },

    async putSession(record: SavedSessionRecord): Promise<SavedSessionMetadata> {
      const factory = getFactory();
      if (factory === null) {
        throw new Error('Browser storage (IndexedDB) is unavailable in this environment.');
      }

      const cleanSnapshot = cloneSessionSnapshot(record.snapshot);
      const metadata = normalizeSessionMetadata(record);

      const database = await openSessionsDatabase(factory);
      try {
        const transaction = database.transaction([SESSIONS_META_STORE, SESSIONS_DATA_STORE], 'readwrite');
        const metaStore = transaction.objectStore(SESSIONS_META_STORE);
        const dataStore = transaction.objectStore(SESSIONS_DATA_STORE);
        const dataEntry: StoredSnapshotEntry = {
          id: record.id,
          snapshot: cleanSnapshot,
        };

        metaStore.put(metadata);
        dataStore.put(dataEntry);
        await waitForTransaction(transaction);
        return metadata;
      } finally {
        database.close();
      }
    },

    async deleteSession(id: string): Promise<void> {
      const factory = getFactory();
      if (factory === null) {
        throw new Error('Browser storage (IndexedDB) is unavailable in this environment.');
      }

      const database = await openSessionsDatabase(factory);
      try {
        const transaction = database.transaction([SESSIONS_META_STORE, SESSIONS_DATA_STORE], 'readwrite');
        transaction.objectStore(SESSIONS_META_STORE).delete(id);
        transaction.objectStore(SESSIONS_DATA_STORE).delete(id);
        await waitForTransaction(transaction);
      } finally {
        database.close();
      }
    },
  };
}

export function createMemorySessionsAdapter(): SessionsStorageAdapter {
  const records = new Map<string, SavedSessionRecord>();

  return {
    isAvailable(): boolean {
      return true;
    },

    async listSessions(): Promise<SavedSessionMetadata[]> {
      const items: SavedSessionMetadata[] = [];
      for (const record of records.values()) {
        if (record.id === AUTOSAVE_SESSION_ID) {
          continue;
        }

        items.push(normalizeSessionMetadata(record));
      }

      return sortMetadataNewestFirst(items);
    },

    async getSession(id: string): Promise<SavedSessionRecord | null> {
      const stored = records.get(id);
      if (!stored) {
        return null;
      }

      const normalizedMeta = normalizeSessionMetadata(stored);
      return {
        ...normalizedMeta,
        snapshot: cloneSessionSnapshot(stored.snapshot),
      };
    },

    async putSession(record: SavedSessionRecord): Promise<SavedSessionMetadata> {
      const normalizedMeta = normalizeSessionMetadata(record);
      const cloned: SavedSessionRecord = {
        ...normalizedMeta,
        snapshot: cloneSessionSnapshot(record.snapshot),
      };
      records.set(record.id, cloned);

      return { ...normalizedMeta };
    },

    async deleteSession(id: string): Promise<void> {
      records.delete(id);
    },
  };
}

const defaultAdapter = createIndexedDbSessionsAdapter();

export type StoragePersistenceStatus = 'persistent' | 'best-effort' | 'unsupported';

let persistentStorageRequested = false;

export function resetPersistentStorageRequest(): void {
  persistentStorageRequested = false;
}

export async function getStoragePersistenceStatus(): Promise<StoragePersistenceStatus> {
  if (typeof navigator === 'undefined') {
    return 'unsupported';
  }

  const storage = navigator.storage;
  if (!storage || typeof storage.persisted !== 'function') {
    return 'unsupported';
  }

  try {
    const isPersisted = await storage.persisted();
    return isPersisted ? 'persistent' : 'best-effort';
  } catch {
    return 'unsupported';
  }
}

export function requestPersistentStorageOnce(): void {
  if (persistentStorageRequested) {
    return;
  }

  persistentStorageRequested = true;

  if (typeof navigator === 'undefined') {
    return;
  }

  const storage = navigator.storage;
  if (!storage || typeof storage.persist !== 'function') {
    return;
  }

  try {
    const persistPromise = storage.persist();
    if (persistPromise && typeof persistPromise.catch === 'function') {
      void persistPromise.catch(() => undefined);
    }
  } catch {
    return;
  }
}

export function isSessionsStorageAvailable(adapter: SessionsStorageAdapter = defaultAdapter): boolean {
  return adapter.isAvailable();
}

export async function listSavedSessions(
  adapter: SessionsStorageAdapter = defaultAdapter,
): Promise<SavedSessionMetadata[]> {
  const sessions = await adapter.listSessions();
  return sessions.filter((session) => session.id !== AUTOSAVE_SESSION_ID);
}

export async function saveWorkspaceSession(
  input: {
    name: string;
    snapshot: SavedSessionSnapshot;
    overwriteId?: string;
    now?: number;
  },
  adapter: SessionsStorageAdapter = defaultAdapter,
): Promise<SavedSessionMetadata> {
  const trimmedName = input.name.trim();
  const resolvedName = trimmedName.length > 0 ? trimmedName : 'Untitled session';
  const cleanSnapshot = cloneSessionSnapshot(input.snapshot);
  const frameCount = cleanSnapshot.datasets[0]?.frameCount ?? 0;
  const approxBytes = estimateSnapshotBytes(cleanSnapshot);
  const now = input.now ?? Date.now();

  let createdAt = now;
  if (input.overwriteId !== undefined) {
    const existing = await adapter.getSession(input.overwriteId);
    if (existing !== null) {
      createdAt = existing.createdAt;
    }
  }

  const record: SavedSessionRecord = {
    id: input.overwriteId ?? generateSessionId(),
    name: resolvedName,
    savedAt: now,
    createdAt,
    lastUsedAt: now,
    datasetCount: cleanSnapshot.datasets.length,
    frameCount,
    approxBytes,
    snapshot: cleanSnapshot,
  };

  const saved = await adapter.putSession(record);
  requestPersistentStorageOnce();
  return saved;
}

export async function loadSavedSession(
  id: string,
  adapter: SessionsStorageAdapter = defaultAdapter,
  now: number = Date.now(),
): Promise<SavedSessionRecord | null> {
  const record = await adapter.getSession(id);
  if (record === null) {
    return null;
  }

  const updatedRecord: SavedSessionRecord = {
    ...record,
    lastUsedAt: now,
  };

  try {
    await adapter.putSession(updatedRecord);
  } catch {
    // Loading should succeed even if persisting the updated lastUsedAt timestamp fails.
  }

  return updatedRecord;
}

export async function deleteSavedSession(id: string, adapter: SessionsStorageAdapter = defaultAdapter): Promise<void> {
  return adapter.deleteSession(id);
}

export async function saveActiveDraftSession(
  snapshot: SavedSessionSnapshot,
  adapter: SessionsStorageAdapter = defaultAdapter,
  now: number = Date.now(),
): Promise<boolean> {
  if (!adapter.isAvailable()) {
    return false;
  }

  try {
    const cleanSnapshot = cloneSessionSnapshot(snapshot);
    const frameCount = cleanSnapshot.datasets[0]?.frameCount ?? 0;
    const approxBytes = estimateSnapshotBytes(cleanSnapshot);
    const record: SavedSessionRecord = {
      id: AUTOSAVE_SESSION_ID,
      name: AUTOSAVE_SESSION_ID,
      savedAt: now,
      createdAt: now,
      lastUsedAt: now,
      datasetCount: cleanSnapshot.datasets.length,
      frameCount,
      approxBytes,
      snapshot: cleanSnapshot,
    };

    await adapter.putSession(record);
    return true;
  } catch {
    return false;
  }
}

export async function loadActiveDraftSession(
  adapter: SessionsStorageAdapter = defaultAdapter,
): Promise<SavedSessionSnapshot | null> {
  if (!adapter.isAvailable()) {
    return null;
  }

  try {
    const record = await adapter.getSession(AUTOSAVE_SESSION_ID);
    return record !== null ? record.snapshot : null;
  } catch {
    return null;
  }
}

export async function clearActiveDraftSession(adapter: SessionsStorageAdapter = defaultAdapter): Promise<void> {
  if (!adapter.isAvailable()) {
    return;
  }

  try {
    await adapter.deleteSession(AUTOSAVE_SESSION_ID);
  } catch {
    return;
  }
}
