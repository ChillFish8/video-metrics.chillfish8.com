// @vitest-environment jsdom
import { flushSync, mount, tick, unmount, type Component } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

const wasmMocks = vi.hoisted(() => ({
  initWasm: vi.fn<() => Promise<void>>(),
  analyzeSeries: vi.fn(),
  decodeSharePayload: vi.fn(),
  encodeSharePayload: vi.fn(),
  parseFfvshipJson: vi.fn(),
}));

const sessionMocks = vi.hoisted(() => ({
  clearActiveDraftSession: vi.fn<() => Promise<void>>(),
  deleteSavedSession: vi.fn<(id: string) => Promise<void>>(),
  isSessionsStorageAvailable: vi.fn<() => boolean>(),
  listSavedSessions: vi.fn(),
  loadActiveDraftSession: vi.fn(),
  loadSavedSession: vi.fn(),
  saveActiveDraftSession: vi.fn(),
  saveWorkspaceSession: vi.fn(),
}));

const urlShareMocks = vi.hoisted(() => ({
  extractSharePayloadFromUrl: vi.fn<() => string | null>(),
  clearShareHashFromHistory: vi.fn(),
}));

vi.mock('./lib/wasm/client', () => ({
  initWasm: wasmMocks.initWasm,
  analyzeSeries: wasmMocks.analyzeSeries,
  decodeSharePayload: wasmMocks.decodeSharePayload,
  encodeSharePayload: wasmMocks.encodeSharePayload,
  parseFfvshipJson: wasmMocks.parseFfvshipJson,
}));

vi.mock('./lib/storage/sessionsDb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/storage/sessionsDb')>();
  return {
    ...actual,
    clearActiveDraftSession: sessionMocks.clearActiveDraftSession,
    deleteSavedSession: sessionMocks.deleteSavedSession,
    isSessionsStorageAvailable: sessionMocks.isSessionsStorageAvailable,
    listSavedSessions: sessionMocks.listSavedSessions,
    loadActiveDraftSession: sessionMocks.loadActiveDraftSession,
    loadSavedSession: sessionMocks.loadSavedSession,
    saveActiveDraftSession: sessionMocks.saveActiveDraftSession,
    saveWorkspaceSession: sessionMocks.saveWorkspaceSession,
  };
});

vi.mock('./lib/urlShare', () => ({
  extractSharePayloadFromUrl: urlShareMocks.extractSharePayloadFromUrl,
  clearShareHashFromHistory: urlShareMocks.clearShareHashFromHistory,
}));

vi.mock('./lib/echarts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/echarts')>();
  return {
    ...actual,
    registerChartTheme: vi.fn(() => 'av1ate-dark'),
    echarts: {
      ...actual.echarts,
      init: vi.fn(() => ({
        group: '',
        setOption: vi.fn(),
        getOption: vi.fn(() => ({})),
        convertFromPixel: vi.fn((_finder: unknown, px: number) => px),
        dispatchAction: vi.fn(),
        getWidth: vi.fn(() => 640),
        getHeight: vi.fn(() => 340),
        getDataURL: vi.fn(() => 'data:image/png;base64,iVBORw0KGgo='),
        on: vi.fn(),
        off: vi.fn(),
        resize: vi.fn(),
        dispose: vi.fn(),
      })),
      connect: vi.fn(),
    },
  };
});

import App from './App.svelte';
import type { SavedSessionMetadata, SavedSessionRecord, SavedSessionSnapshot } from './lib/storage/sessionsDb';
import { WorkspaceStore } from './lib/store/workspace.svelte';
import type { AnalyticsReport, WorkspaceDataset } from './lib/types';

function buildWorkspaceDataset(name: string): WorkspaceDataset {
  const report: AnalyticsReport = {
    metric: 'ssimu2',
    anomalySignal: 'frame',
    summary: {
      frameCount: 4,
      finiteCount: 4,
      missingCount: 0,
      pooledScore: 81.5,
      mean: 81.5,
      std: 1.1,
      min: 80,
      max: 83,
      p1: 80,
      p5: 80,
      p25: 80.75,
      median: 81.5,
      p75: 82.25,
      p95: 83,
      p99: 83,
      iqr: 1.5,
      mad: 0.75,
      tailSpread: 3,
      diffStd: 0,
      meanAbsDiff: 1,
      maxAbsDiff: 1,
      windowStd: 1.1,
      qnormPooled: null,
      infMax: null,
    },
    rollingBaseline: new Float64Array([80, 81, 82, 83]),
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
      summary: 'No cadence detected',
    },
    sceneShifts: [],
  };

  return {
    id: 'ds-1',
    name,
    metric: 'ssimu2',
    metricInferred: false,
    frameCount: 4,
    columnCount: 1,
    primary: new Float64Array([80, 81, 82, 83]),
    qnorm: null,
    infNorm: null,
    qnormExp: 3,
    color: '#a78bfa',
    report,
    outlierSigma: 2.5,
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function buildSnapshot(): SavedSessionSnapshot {
  return {
    version: 1,
    datasets: [
      {
        id: 'ds-1',
        name: 'encode-a.json',
        filename: 'encode-a.json',
        metric: 'ssimu2',
        metricInferred: false,
        qnormExp: 3,
        frameCount: 4,
        nonFiniteCount: 0,
        outlierSigma: 2.5,
        primary: new Float32Array([80, 81, 82, 83]),
        qnorm: null,
        infNorm: null,
      },
    ],
    layoutTree: { kind: 'leaf', paneId: 'pane-1' },
    panes: [
      {
        id: 'pane-1',
        activeTabId: 'tab-1',
        tabs: [
          {
            id: 'tab-1',
            kind: 'graph',
            title: 'SSIMULACRA2',
            datasetIds: ['ds-1'],
            invertY: false,
            showThreeNorm: false,
            showQnorm: false,
            showInfNorm: false,
            outlierMode: 'markers',
            showShifts: false,
            showRollingBaseline: false,
            showReferenceBands: false,
            outlierSigma: 2.5,
          },
        ],
      },
    ],
    activePaneId: 'pane-1',
    paneOrientation: 'horizontal',
    startFrameOffset: 0,
    windowStart: 0,
    windowEnd: 3,
    fps: 24,
  };
}

const mounted: Array<Record<string, unknown>> = [];

function render<Props extends Record<string, unknown>>(ComponentType: Component<Props>, props: Props): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = mount(ComponentType, { target, props });
  mounted.push(instance);
  flushSync();
  return target;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await tick();
  flushSync();
}

afterEach(() => {
  while (mounted.length > 0) {
    const instance = mounted.pop();
    if (instance) {
      unmount(instance);
    }
  }
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('App boot and session loading screen', () => {
  it('avoids LandingView flash and shows "Picking up where you left off..." while restoring an autosaved draft', async () => {
    const wasmDeferred = createDeferred<void>();
    const draftDeferred = createDeferred<SavedSessionSnapshot | null>();
    const snapshot = buildSnapshot();

    urlShareMocks.extractSharePayloadFromUrl.mockReturnValue(null);
    wasmMocks.initWasm.mockReturnValue(wasmDeferred.promise);
    sessionMocks.isSessionsStorageAvailable.mockReturnValue(true);
    sessionMocks.loadActiveDraftSession.mockReturnValue(draftDeferred.promise);
    sessionMocks.listSavedSessions.mockResolvedValue([]);
    sessionMocks.clearActiveDraftSession.mockResolvedValue(undefined);
    sessionMocks.saveActiveDraftSession.mockResolvedValue(true);

    const store = new WorkspaceStore();
    const hydrateSpy = vi.spyOn(store, 'hydrateFromSessionSnapshot').mockImplementation(() => {
      store.datasets = [buildWorkspaceDataset('encode-a.json')];
    });

    const container = render(App, { store });

    expect(container.querySelector('[data-landing-view]')).toBeNull();
    expect(container.querySelector('[data-boot-checking]')).not.toBeNull();

    draftDeferred.resolve(snapshot);
    await flushMicrotasks();

    expect(container.querySelector('[data-landing-view]')).toBeNull();
    const loadingScreen = container.querySelector('[data-loading-screen]');
    expect(loadingScreen).not.toBeNull();
    expect(loadingScreen?.querySelector('h1')?.textContent).toBe('Video Metrics');
    expect(loadingScreen?.textContent).toContain('Picking up where you left off...');
    expect(loadingScreen?.querySelector('svg.animate-spin')).not.toBeNull();

    wasmDeferred.resolve();
    await flushMicrotasks();

    expect(hydrateSpy).toHaveBeenCalledWith(snapshot);
    expect(container.querySelector('[data-loading-screen]')).toBeNull();
    expect(container.querySelector('[data-landing-view]')).toBeNull();
  });

  it('shows "Loading shared snapshot..." without LandingView flash when a #d= payload is present', async () => {
    const wasmDeferred = createDeferred<void>();

    urlShareMocks.extractSharePayloadFromUrl.mockReturnValue('encoded-share-payload');
    wasmMocks.initWasm.mockReturnValue(wasmDeferred.promise);
    sessionMocks.isSessionsStorageAvailable.mockReturnValue(true);
    sessionMocks.listSavedSessions.mockResolvedValue([]);

    const store = new WorkspaceStore();
    const hydrateUrlSpy = vi.spyOn(store, 'hydrateFromUrl').mockImplementation(() => {
      store.datasets = [buildWorkspaceDataset('shared.json')];
      return true;
    });

    const container = render(App, { store });
    await flushMicrotasks();

    expect(container.querySelector('[data-landing-view]')).toBeNull();
    const loadingScreen = container.querySelector('[data-loading-screen]');
    expect(loadingScreen).not.toBeNull();
    expect(loadingScreen?.querySelector('h1')?.textContent).toBe('Video Metrics');
    expect(loadingScreen?.textContent).toContain('Loading shared snapshot...');
    expect(loadingScreen?.querySelector('svg.animate-spin')).not.toBeNull();

    wasmDeferred.resolve();
    await flushMicrotasks();

    expect(hydrateUrlSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-loading-screen]')).toBeNull();
    expect(container.querySelector('[data-landing-view]')).toBeNull();
  });

  it('reveals LandingView cleanly when no draft exists and shows "Loading session..." when opening a saved session', async () => {
    const draftDeferred = createDeferred<SavedSessionSnapshot | null>();
    const loadSessionDeferred = createDeferred<SavedSessionRecord | null>();
    const snapshot = buildSnapshot();
    const savedSession: SavedSessionMetadata = {
      id: 'session-1',
      name: 'Saved comparison',
      savedAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      lastUsedAt: 1_700_000_000_000,
      datasetCount: 1,
      frameCount: 4,
      approxBytes: 1024,
    };

    urlShareMocks.extractSharePayloadFromUrl.mockReturnValue(null);
    wasmMocks.initWasm.mockResolvedValue(undefined);
    sessionMocks.isSessionsStorageAvailable.mockReturnValue(true);
    sessionMocks.loadActiveDraftSession.mockReturnValue(draftDeferred.promise);
    sessionMocks.listSavedSessions.mockResolvedValue([savedSession]);
    sessionMocks.loadSavedSession.mockReturnValue(loadSessionDeferred.promise);
    sessionMocks.clearActiveDraftSession.mockResolvedValue(undefined);
    sessionMocks.saveActiveDraftSession.mockResolvedValue(true);

    const store = new WorkspaceStore();
    const hydrateSpy = vi.spyOn(store, 'hydrateFromSessionSnapshot').mockImplementation(() => {
      store.datasets = [buildWorkspaceDataset('encode-a.json')];
    });

    const container = render(App, { store });

    expect(container.querySelector('[data-landing-view]')).toBeNull();

    draftDeferred.resolve(null);
    await flushMicrotasks();

    expect(container.querySelector('[data-loading-screen]')).toBeNull();
    expect(container.querySelector('[data-landing-view]')).not.toBeNull();

    const resumeButton = container.querySelector('button[data-resume-session="session-1"]') as HTMLButtonElement | null;
    expect(resumeButton).not.toBeNull();
    resumeButton?.click();
    await flushMicrotasks();

    const loadingScreen = container.querySelector('[data-loading-screen]');
    expect(loadingScreen).not.toBeNull();
    expect(loadingScreen?.querySelector('h1')?.textContent).toBe('Video Metrics');
    expect(loadingScreen?.textContent).toContain('Loading session...');
    expect(loadingScreen?.querySelector('svg.animate-spin')).not.toBeNull();

    loadSessionDeferred.resolve({
      ...savedSession,
      snapshot,
    });
    await flushMicrotasks();

    expect(hydrateSpy).toHaveBeenCalledWith(snapshot);
    expect(container.querySelector('[data-loading-screen]')).toBeNull();
  });
});
