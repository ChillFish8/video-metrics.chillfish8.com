import { afterEach, describe, expect, it, vi } from 'vitest';

import type { EditorPaneState, GraphTab, LayoutNode, WorkspaceDataset } from '../types';
import {
  AUTOSAVE_SESSION_ID,
  clearActiveDraftSession,
  clonePanes,
  createIndexedDbSessionsAdapter,
  createMemorySessionsAdapter,
  deleteSavedSession,
  estimateSnapshotBytes,
  formatSessionBytes,
  formatSmartTimestamp,
  getStoragePersistenceStatus,
  isSessionsStorageAvailable,
  listSavedSessions,
  loadActiveDraftSession,
  loadSavedSession,
  maxSnapshotIdSuffix,
  resetPersistentStorageRequest,
  saveActiveDraftSession,
  saveWorkspaceSession,
  serializeWorkspaceSnapshot,
  toFloat64Array,
  type SavedSessionSnapshot,
} from './sessionsDb';

function makeMockDataset(overrides: Partial<WorkspaceDataset> = {}): WorkspaceDataset {
  const primary = new Float64Array([82.5, 84.125, Number.NaN, 86.75]);
  const qnorm = new Float64Array([1.25, 1.5, 1.75, 2.0]);
  const infNorm = new Float64Array([2.5, 3.0, 3.25, 3.5]);

  return {
    id: 'ds-1',
    name: 'clip-butteraugli.json',
    metric: 'butteraugli',
    metricInferred: false,
    frameCount: primary.length,
    columnCount: 3,
    primary,
    qnorm,
    infNorm,
    qnormExp: 5,
    color: '#38bdf8',
    outlierSigma: 4.2,
    report: {
      metric: 'butteraugli',
      anomalySignal: 'frame',
      summary: {
        frameCount: 4,
        finiteCount: 3,
        missingCount: 1,
        pooledScore: 84.4,
        mean: 84.4,
        std: 1.7,
        min: 82.5,
        max: 86.75,
        p1: 82.5,
        p5: 82.5,
        p25: 82.5,
        median: 84.125,
        p75: 86.75,
        p95: 86.75,
        p99: 86.75,
        iqr: 4.25,
        mad: 1.625,
        tailSpread: 4.25,
        diffStd: 1.0,
        meanAbsDiff: 1.0,
        maxAbsDiff: 2.0,
        windowStd: 1.0,
        qnormPooled: 1.6,
        infMax: 3.5,
      },
      rollingBaseline: new Float64Array([82.5, 84.125, Number.NaN, 86.75]),
      badOutlierCount: 0,
      goodOutlierCount: 0,
      outliers: [],
      worstSpans: [],
      cadence: {
        detected: false,
        detector: 'none',
        period: null,
        confidence: 0,
        r2Adj: 0,
        acf: 0,
        peakZ: 0,
        amplitude: 0,
        gopShare: 0,
        consistency: 0,
        worstPhase: null,
        bestPhase: null,
        phaseProfile: [],
        secondary: null,
        summary: 'none',
      },
      sceneShifts: [],
    },
    ...overrides,
  };
}

function makeRichSnapshot(): SavedSessionSnapshot {
  const datasetA = makeMockDataset({
    id: 'ds-1',
    name: 'encode-a.json',
    metric: 'ssimu2',
    metricInferred: true,
    qnorm: null,
    infNorm: null,
    qnormExp: 0,
    columnCount: 1,
    outlierSigma: 3.5,
  });
  const datasetB = makeMockDataset({
    id: 'ds-2',
    name: 'encode-b.json',
    metric: 'butteraugli',
    metricInferred: false,
    qnormExp: 6,
    outlierSigma: 2.8,
  });

  const graphTab: GraphTab = {
    id: 'tab-1',
    kind: 'graph',
    title: 'Custom Overlay Chart',
    datasetIds: ['ds-1', 'ds-2'],
    invertY: true,
    showThreeNorm: false,
    showQnorm: true,
    showInfNorm: false,
    outlierMode: 'prune',
    showShifts: false,
    showRollingBaseline: true,
    showReferenceBands: true,
    outlierSigma: 2.8,
  };

  const panes: EditorPaneState[] = [
    {
      id: 'pane-1',
      activeTabId: 'tab-1',
      tabs: [graphTab],
    },
    {
      id: 'pane-2',
      activeTabId: 'tab-2',
      tabs: [
        {
          id: 'tab-2',
          kind: 'analytics',
          title: 'Butteraugli Summary',
          datasetId: 'ds-2',
        },
      ],
    },
  ];

  const layoutTree: LayoutNode = {
    kind: 'split',
    id: 'split-1',
    orientation: 'vertical',
    ratio: 0.62,
    first: { kind: 'leaf', paneId: 'pane-1' },
    second: { kind: 'leaf', paneId: 'pane-2' },
  };

  return serializeWorkspaceSnapshot({
    datasets: [datasetA, datasetB],
    layoutTree,
    panes,
    activePaneId: 'pane-2',
    paneOrientation: 'vertical',
    startFrameOffset: 120,
    windowStart: 1,
    windowEnd: 3,
    fps: 23.976,
  });
}

function createMockIdbFactory(): IDBFactory {
  const stores = new Map<string, Map<string, unknown>>();

  const makeRequest = <T>(executor: () => T): IDBRequest<T> => {
    const request = {
      result: undefined as unknown as T,
      error: null as DOMException | null,
      onsuccess: null as ((event: Event) => void) | null,
      onerror: null as ((event: Event) => void) | null,
    };

    queueMicrotask(() => {
      try {
        request.result = executor();
        request.onsuccess?.(new Event('success'));
      } catch (error: unknown) {
        request.error = error as DOMException;
        request.onerror?.(new Event('error'));
      }
    });

    return request as unknown as IDBRequest<T>;
  };

  const factory = {
    open(): IDBOpenDBRequest {
      const database = {
        objectStoreNames: {
          contains: (name: string) => stores.has(name),
        },
        createObjectStore: (name: string) => {
          if (!stores.has(name)) {
            stores.set(name, new Map());
          }
          return {};
        },
        transaction: (_names: string | string[]) => {
          const transaction = {
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            error: null as DOMException | null,
            objectStore: (storeName: string) => {
              const bucket = stores.get(storeName) ?? new Map<string, unknown>();
              stores.set(storeName, bucket);
              return {
                getAll: () => makeRequest(() => Array.from(bucket.values())),
                get: (key: string) => makeRequest(() => bucket.get(key)),
                put: (value: { id: string }) => {
                  bucket.set(value.id, value);
                  return makeRequest(() => value.id);
                },
                delete: (key: string) => {
                  bucket.delete(key);
                  return makeRequest(() => undefined);
                },
              };
            },
          };

          queueMicrotask(() => {
            queueMicrotask(() => {
              transaction.oncomplete?.();
            });
          });

          return transaction;
        },
        close: () => undefined,
      };

      const openRequest = {
        result: database,
        error: null as DOMException | null,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      };

      queueMicrotask(() => {
        openRequest.onupgradeneeded?.();
        openRequest.onsuccess?.();
      });

      return openRequest as unknown as IDBOpenDBRequest;
    },
  };

  return factory as unknown as IDBFactory;
}

describe('sessionsDb', () => {
  it('stores metric series as Float32Array (halving byte length) and preserves all workspace state on round-trip', async () => {
    const adapter = createMemorySessionsAdapter();
    const snapshot = makeRichSnapshot();

    expect(snapshot.datasets[0].primary).toBeInstanceOf(Float32Array);
    expect(snapshot.datasets[0].primary.BYTES_PER_ELEMENT).toBe(4);
    expect(snapshot.datasets[1].qnorm).toBeInstanceOf(Float32Array);
    expect(snapshot.datasets[1].infNorm).toBeInstanceOf(Float32Array);
    expect(snapshot.datasets[0].nonFiniteCount).toBe(1);

    const saved = await saveWorkspaceSession(
      {
        name: 'Encode Comparison',
        snapshot,
        now: 1_700_000_000_000,
      },
      adapter,
    );

    expect(saved.name).toBe('Encode Comparison');
    expect(saved.createdAt).toBe(1_700_000_000_000);
    expect(saved.lastUsedAt).toBe(1_700_000_000_000);
    expect(saved.datasetCount).toBe(2);
    expect(saved.frameCount).toBe(4);
    expect(saved.approxBytes).toBe(estimateSnapshotBytes(snapshot));

    const loaded = await loadSavedSession(saved.id, adapter, 1_700_000_005_000);
    expect(loaded).not.toBeNull();
    expect(loaded?.createdAt).toBe(1_700_000_000_000);
    expect(loaded?.lastUsedAt).toBe(1_700_000_005_000);
    expect(loaded?.snapshot.startFrameOffset).toBe(120);
    expect(loaded?.snapshot.windowStart).toBe(1);
    expect(loaded?.snapshot.windowEnd).toBe(3);
    expect(loaded?.snapshot.fps).toBe(23.976);
    expect(loaded?.snapshot.activePaneId).toBe('pane-2');
    expect(loaded?.snapshot.paneOrientation).toBe('vertical');
    expect(loaded?.snapshot.layoutTree).toEqual(snapshot.layoutTree);
    expect(loaded?.snapshot.panes).toEqual(snapshot.panes);

    const restoredPrimary = loaded!.snapshot.datasets[0].primary;
    expect(restoredPrimary).toBeInstanceOf(Float32Array);
    const widened = toFloat64Array(restoredPrimary);
    expect(widened).toBeInstanceOf(Float64Array);
    expect(widened[0]).toBeCloseTo(82.5, 5);
    expect(widened[1]).toBeCloseTo(84.125, 5);
    expect(Number.isNaN(widened[2])).toBe(true);
    expect(widened[3]).toBeCloseTo(86.75, 5);
  });

  it('supports list ordering, overwrite by id, and delete', async () => {
    const adapter = createMemorySessionsAdapter();
    const snapshot = makeRichSnapshot();

    const first = await saveWorkspaceSession({ name: 'Older run', snapshot, now: 1_000 }, adapter);
    const second = await saveWorkspaceSession({ name: 'Newer run', snapshot, now: 2_000 }, adapter);

    const listed = await listSavedSessions(adapter);
    expect(listed.map((item) => item.id)).toEqual([second.id, first.id]);

    const overwritten = await saveWorkspaceSession(
      {
        name: 'Older run (updated)',
        snapshot,
        overwriteId: first.id,
        now: 3_000,
      },
      adapter,
    );
    expect(overwritten.id).toBe(first.id);
    expect(overwritten.createdAt).toBe(1_000);
    expect(overwritten.lastUsedAt).toBe(3_000);
    expect(overwritten.savedAt).toBe(3_000);

    const afterOverwrite = await listSavedSessions(adapter);
    expect(afterOverwrite.map((item) => item.id)).toEqual([first.id, second.id]);
    expect(afterOverwrite[0].name).toBe('Older run (updated)');
    expect(afterOverwrite[0].createdAt).toBe(1_000);
    expect(afterOverwrite[0].lastUsedAt).toBe(3_000);

    // Loading the second session updates its lastUsedAt and moves it to the top of the list.
    const loadedSecond = await loadSavedSession(second.id, adapter, 5_000);
    expect(loadedSecond?.createdAt).toBe(2_000);
    expect(loadedSecond?.lastUsedAt).toBe(5_000);
    expect(loadedSecond?.savedAt).toBe(2_000);

    const afterLoad = await listSavedSessions(adapter);
    expect(afterLoad.map((item) => item.id)).toEqual([second.id, first.id]);
    expect(afterLoad[0].lastUsedAt).toBe(5_000);
    expect(afterLoad[0].createdAt).toBe(2_000);

    await deleteSavedSession(second.id, adapter);
    const afterDelete = await listSavedSessions(adapter);
    expect(afterDelete.map((item) => item.id)).toEqual([first.id]);
    expect(await loadSavedSession(second.id, adapter)).toBeNull();
  });

  it('falls back to savedAt for legacy IndexedDB records missing createdAt and lastUsedAt', async () => {
    const idbFactory = createMockIdbFactory();
    const adapter = createIndexedDbSessionsAdapter(idbFactory);
    const snapshot = makeRichSnapshot();

    const meta = await saveWorkspaceSession({ name: 'Legacy Session', snapshot, now: 10_000 }, adapter);

    // Simulate a pre-existing legacy metadata row without createdAt / lastUsedAt.
    const dbReq = idbFactory.open('video-metrics-sessions', 1);
    await new Promise<void>((resolve) => {
      dbReq.onsuccess = () => {
        const db = dbReq.result;
        const tx = db.transaction('sessions_meta', 'readwrite');
        tx.objectStore('sessions_meta').put({
          id: meta.id,
          name: meta.name,
          savedAt: 10_000,
          datasetCount: meta.datasetCount,
          frameCount: meta.frameCount,
          approxBytes: meta.approxBytes,
        });
        tx.oncomplete = () => resolve();
      };
    });

    const listed = await listSavedSessions(adapter);
    expect(listed).toHaveLength(1);
    expect(listed[0].createdAt).toBe(10_000);
    expect(listed[0].lastUsedAt).toBe(10_000);

    const loaded = await loadSavedSession(meta.id, adapter, 25_000);
    expect(loaded?.createdAt).toBe(10_000);
    expect(loaded?.lastUsedAt).toBe(25_000);

    const afterLoad = await listSavedSessions(adapter);
    expect(afterLoad[0].createdAt).toBe(10_000);
    expect(afterLoad[0].lastUsedAt).toBe(25_000);
  });

  it('round-trips through IndexedDB adapter using a mock IDBFactory', async () => {
    const adapter = createIndexedDbSessionsAdapter(createMockIdbFactory());
    expect(isSessionsStorageAvailable(adapter)).toBe(true);

    const snapshot = makeRichSnapshot();
    const meta = await saveWorkspaceSession({ name: 'IDB Session', snapshot, now: 4_000 }, adapter);
    const list = await listSavedSessions(adapter);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(meta.id);

    const record = await loadSavedSession(meta.id, adapter);
    expect(record?.snapshot.datasets[1].qnorm).toBeInstanceOf(Float32Array);
    expect(record?.snapshot.fps).toBe(23.976);

    await deleteSavedSession(meta.id, adapter);
    expect(await listSavedSessions(adapter)).toEqual([]);
  });

  it('degrades gracefully when indexedDB is unavailable or open fails', async () => {
    const unavailableAdapter = createIndexedDbSessionsAdapter(null);
    expect(isSessionsStorageAvailable(unavailableAdapter)).toBe(false);
    expect(await listSavedSessions(unavailableAdapter)).toEqual([]);
    expect(await loadSavedSession('missing', unavailableAdapter)).toBeNull();

    const snapshot = makeRichSnapshot();
    await expect(saveWorkspaceSession({ name: 'Blocked', snapshot }, unavailableAdapter)).rejects.toThrow(/IndexedDB/i);
    await expect(deleteSavedSession('missing', unavailableAdapter)).rejects.toThrow(/IndexedDB/i);

    const failingFactory = {
      open() {
        throw new Error('SecurityError: IndexedDB denied in private mode');
      },
    } as unknown as IDBFactory;

    const failingAdapter = createIndexedDbSessionsAdapter(failingFactory);
    expect(await listSavedSessions(failingAdapter)).toEqual([]);
    expect(await loadSavedSession('any', failingAdapter)).toBeNull();
    await expect(saveWorkspaceSession({ name: 'Fail', snapshot }, failingAdapter)).rejects.toThrow(/SecurityError/);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetPersistentStorageRequest();
  });

  it('formats byte sizes cleanly', () => {
    expect(formatSessionBytes(0)).toBe('0 B');
    expect(formatSessionBytes(512)).toBe('512 B');
    expect(formatSessionBytes(2048)).toBe('2.0 KB');
    expect(formatSessionBytes(1_572_864)).toBe('1.50 MB');
  });

  it('formats smart timestamps across all age buckets with full tooltip strings', () => {
    const now = new Date(2026, 11, 13, 21, 46, 0).getTime();

    const invalid = formatSmartTimestamp(Number.NaN, now);
    expect(invalid).toEqual({ label: '', full: '' });

    const secondsAgo = formatSmartTimestamp(now - 30_000, now);
    expect(secondsAgo.label).toBe('just now');
    expect(secondsAgo.full.length).toBeGreaterThan(0);

    const minutesAgo = formatSmartTimestamp(now - 12 * 60_000, now);
    expect(minutesAgo.label).toBe('12 min ago');
    expect(minutesAgo.full.length).toBeGreaterThan(0);

    const oneHourAgo = formatSmartTimestamp(now - 60 * 60_000, now);
    expect(oneHourAgo.label).toBe('1 hr ago');

    const fiveHoursAgo = formatSmartTimestamp(now - 5 * 3_600_000, now);
    expect(fiveHoursAgo.label).toBe('5 hrs ago');

    const threeDaysAgoTs = now - 3 * 86_400_000;
    const threeDaysAgo = formatSmartTimestamp(threeDaysAgoTs, now);
    const threeDaysExpected = new Date(threeDaysAgoTs).toLocaleString(undefined, {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
    expect(threeDaysAgo.label).toBe(threeDaysExpected);

    const fifteenDaysAgoTs = now - 15 * 86_400_000;
    const fifteenDaysAgo = formatSmartTimestamp(fifteenDaysAgoTs, now);
    const fifteenDaysExpected = new Date(fifteenDaysAgoTs).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    expect(fifteenDaysAgo.label).toBe(fifteenDaysExpected);

    const sameYearOldTs = new Date(2026, 2, 10, 14, 30, 0).getTime();
    const sameYearOld = formatSmartTimestamp(sameYearOldTs, now);
    const sameYearExpected = new Date(sameYearOldTs).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
    expect(sameYearOld.label).toBe(sameYearExpected);
    expect(sameYearOld.label).not.toContain('2026');
    expect(sameYearOld.full).toContain('2026');

    const prevYearOldTs = new Date(2025, 11, 13, 9, 15, 0).getTime();
    const prevYearOld = formatSmartTimestamp(prevYearOldTs, now);
    const prevYearExpected = new Date(prevYearOldTs).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
    expect(prevYearOld.label).toBe(prevYearExpected);
    expect(prevYearOld.label).toContain('2025');
    expect(prevYearOld.full).toContain('2025');
  });

  it('requests persistent storage once per page load when saving sessions', async () => {
    resetPersistentStorageRequest();
    const persistMock = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('navigator', {
      storage: {
        persist: persistMock,
      },
    });

    const adapter = createMemorySessionsAdapter();
    const snapshot = makeRichSnapshot();

    await saveWorkspaceSession({ name: 'First save', snapshot, now: 1_000 }, adapter);
    await saveWorkspaceSession({ name: 'Second save', snapshot, now: 2_000 }, adapter);

    expect(persistMock).toHaveBeenCalledTimes(1);
  });

  it('ignores missing, throwing, or rejecting navigator.storage.persist calls', async () => {
    const adapter = createMemorySessionsAdapter();
    const snapshot = makeRichSnapshot();

    resetPersistentStorageRequest();
    vi.stubGlobal('navigator', {});
    const savedWithoutStorage = await saveWorkspaceSession({ name: 'No storage api', snapshot, now: 1_000 }, adapter);
    expect(savedWithoutStorage.name).toBe('No storage api');

    resetPersistentStorageRequest();
    vi.stubGlobal('navigator', {
      storage: {
        persist: vi.fn(() => {
          throw new Error('SecurityError');
        }),
      },
    });
    const savedAfterThrow = await saveWorkspaceSession({ name: 'Sync throw', snapshot, now: 2_000 }, adapter);
    expect(savedAfterThrow.name).toBe('Sync throw');

    resetPersistentStorageRequest();
    vi.stubGlobal('navigator', {
      storage: {
        persist: vi.fn().mockRejectedValue(new Error('Denied')),
      },
    });
    const savedAfterReject = await saveWorkspaceSession({ name: 'Async reject', snapshot, now: 3_000 }, adapter);
    expect(savedAfterReject.name).toBe('Async reject');
  });

  it('reports storage persistence status across persistent, best-effort, and unsupported environments', async () => {
    vi.stubGlobal('navigator', {
      storage: {
        persisted: vi.fn().mockResolvedValue(true),
      },
    });
    expect(await getStoragePersistenceStatus()).toBe('persistent');

    vi.stubGlobal('navigator', {
      storage: {
        persisted: vi.fn().mockResolvedValue(false),
      },
    });
    expect(await getStoragePersistenceStatus()).toBe('best-effort');

    vi.stubGlobal('navigator', {});
    expect(await getStoragePersistenceStatus()).toBe('unsupported');

    vi.stubGlobal('navigator', {
      storage: {
        persisted: vi.fn().mockRejectedValue(new Error('SecurityError')),
      },
    });
    expect(await getStoragePersistenceStatus()).toBe('unsupported');
  });

  it('round-trips formula tabs, isolates clones, scans expr-N IDs, and normalizes malformed formula tabs', async () => {
    const adapter = createMemorySessionsAdapter();
    const base = makeRichSnapshot();
    const snapshot: SavedSessionSnapshot = {
      ...base,
      panes: [
        {
          id: 'pane-1',
          activeTabId: 'tab-formula-1',
          tabs: [
            ...base.panes[0].tabs,
            {
              id: 'tab-formula-1',
              kind: 'formula',
              title: 'av1ate',
              invertY: true,
              expressions: [
                {
                  id: 'expr-42',
                  expression: 'max(norm3, qnorm * 0.85)',
                  label: 'Score',
                  color: '#38bdf8',
                  visible: true,
                },
                {
                  id: 'expr-99',
                  expression: '',
                  label: '',
                  color: '#f50',
                  visible: false,
                },
              ],
            },
          ],
        },
      ],
    };

    expect(maxSnapshotIdSuffix(snapshot)).toBe(99);

    const meta = await saveWorkspaceSession({ name: 'Formula Session', snapshot, now: 1_000 }, adapter);
    const loaded = await loadSavedSession(meta.id, adapter, 2_000);
    expect(loaded).not.toBeNull();

    const formulaTab = loaded!.snapshot.panes[0].tabs.find((tab) => tab.kind === 'formula');
    expect(formulaTab?.kind).toBe('formula');
    if (formulaTab?.kind === 'formula') {
      expect(formulaTab.invertY).toBe(true);
      expect(formulaTab.expressions).toHaveLength(2);
      expect(formulaTab.expressions[0].expression).toBe('max(norm3, qnorm * 0.85)');
      expect(formulaTab.expressions[1].visible).toBe(false);

      // Mutating loaded clone does not affect stored record.
      formulaTab.expressions[0].expression = 'mutated';
      const reloaded = await loadSavedSession(meta.id, adapter, 3_000);
      const reloadedFormula = reloaded!.snapshot.panes[0].tabs.find((tab) => tab.kind === 'formula');
      expect(reloadedFormula?.kind === 'formula' && reloadedFormula.expressions[0].expression).toBe(
        'max(norm3, qnorm * 0.85)',
      );
    }

    // Defensive normalization of untrusted / malformed formula tabs and unknown tab kinds.
    const malformedPanes = clonePanes([
      {
        id: 'pane-bad',
        activeTabId: 'unknown-tab',
        tabs: [
          { id: 'unknown-tab', kind: 'bogus' } as unknown as SavedSessionSnapshot['panes'][0]['tabs'][0],
          {
            id: 'tab-f',
            kind: 'formula',
            title: '   ',
            invertY: 1,
            expressions: [
              null,
              { id: '', expression: 123, label: null, color: 'bad-color', visible: true },
              ...Array.from({ length: 20 }, (_, idx) => ({
                id: `e-${idx}`,
                expression: `d1 + ${idx}`,
                label: 'ok',
                color: '#112233',
                visible: false,
              })),
            ],
          } as unknown as SavedSessionSnapshot['panes'][0]['tabs'][0],
        ],
      },
    ]);

    expect(malformedPanes[0].tabs).toHaveLength(1);
    expect(malformedPanes[0].activeTabId).toBe('tab-f');
    const normalized = malformedPanes[0].tabs[0];
    expect(normalized.kind).toBe('formula');
    if (normalized.kind === 'formula') {
      expect(normalized.title).toBe('Formula');
      expect(normalized.invertY).toBe(true);
      expect(normalized.expressions).toHaveLength(16);
      expect(normalized.expressions[0].id).toBe('tab-f-expr-1');
      expect(normalized.expressions[0].expression).toBe('');
      expect(normalized.expressions[0].label).toBe('');
      expect(normalized.expressions[0].color).toMatch(/^#[0-9a-f]{6}$/i);
      expect(normalized.expressions[0].visible).toBe(true);
      expect(normalized.expressions[1].visible).toBe(false);
    }
  });

  it('round-trips active draft sessions with Float32Array datasets, layout, formula tabs, window, and fps', async () => {
    const adapter = createIndexedDbSessionsAdapter(createMockIdbFactory());
    const base = makeRichSnapshot();
    const snapshot: SavedSessionSnapshot = {
      ...base,
      panes: [
        {
          ...base.panes[0],
          tabs: [
            ...base.panes[0].tabs,
            {
              id: 'tab-formula-draft',
              kind: 'formula',
              title: 'Draft Formula',
              invertY: true,
              expressions: [
                {
                  id: 'expr-1',
                  expression: 'd1 - d2',
                  label: 'Delta',
                  color: '#38bdf8',
                  visible: true,
                },
              ],
            },
          ],
        },
        base.panes[1],
      ],
    };

    expect(AUTOSAVE_SESSION_ID).toBe('__autosave_active__');
    expect(await loadActiveDraftSession(adapter)).toBeNull();

    const saved = await saveActiveDraftSession(snapshot, adapter);
    expect(saved).toBe(true);

    const loaded = await loadActiveDraftSession(adapter);
    expect(loaded).not.toBeNull();
    expect(loaded?.datasets[0].primary).toBeInstanceOf(Float32Array);
    expect(loaded?.datasets[1].qnorm).toBeInstanceOf(Float32Array);
    expect(loaded?.datasets[1].infNorm).toBeInstanceOf(Float32Array);
    expect(loaded?.layoutTree).toEqual(snapshot.layoutTree);
    expect(loaded?.panes).toEqual(snapshot.panes);
    expect(loaded?.activePaneId).toBe('pane-2');
    expect(loaded?.paneOrientation).toBe('vertical');
    expect(loaded?.startFrameOffset).toBe(120);
    expect(loaded?.windowStart).toBe(1);
    expect(loaded?.windowEnd).toBe(3);
    expect(loaded?.fps).toBe(23.976);

    await clearActiveDraftSession(adapter);
    expect(await loadActiveDraftSession(adapter)).toBeNull();
  });

  it('excludes AUTOSAVE_SESSION_ID from listSavedSessions and adapter.listSessions', async () => {
    const idbAdapter = createIndexedDbSessionsAdapter(createMockIdbFactory());
    const memoryAdapter = createMemorySessionsAdapter();
    const snapshot = makeRichSnapshot();

    for (const adapter of [idbAdapter, memoryAdapter]) {
      const saved = await saveWorkspaceSession({ name: 'User Session', snapshot, now: 1_000 }, adapter);
      const draftSaved = await saveActiveDraftSession(snapshot, adapter);
      expect(draftSaved).toBe(true);

      const listedViaHelper = await listSavedSessions(adapter);
      expect(listedViaHelper.map((item) => item.id)).toEqual([saved.id]);

      const listedViaAdapter = await adapter.listSessions();
      expect(listedViaAdapter.map((item) => item.id)).toEqual([saved.id]);

      const loadedDraft = await loadActiveDraftSession(adapter);
      expect(loadedDraft).not.toBeNull();
    }
  });

  it('degrades gracefully for active draft helpers when IndexedDB is unavailable or fails', async () => {
    const snapshot = makeRichSnapshot();
    const unavailableAdapter = createIndexedDbSessionsAdapter(null);

    expect(await saveActiveDraftSession(snapshot, unavailableAdapter)).toBe(false);
    expect(await loadActiveDraftSession(unavailableAdapter)).toBeNull();
    await expect(clearActiveDraftSession(unavailableAdapter)).resolves.toBeUndefined();

    const failingFactory = {
      open() {
        throw new Error('SecurityError: IndexedDB denied in private mode');
      },
    } as unknown as IDBFactory;
    const failingAdapter = createIndexedDbSessionsAdapter(failingFactory);

    expect(await saveActiveDraftSession(snapshot, failingAdapter)).toBe(false);
    expect(await loadActiveDraftSession(failingAdapter)).toBeNull();
    await expect(clearActiveDraftSession(failingAdapter)).resolves.toBeUndefined();
  });
});
