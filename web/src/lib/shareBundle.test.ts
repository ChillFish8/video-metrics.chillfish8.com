import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_SHARE_BUNDLE_FILENAME,
  downloadShareBundle,
  isShareBundleJson,
  parseShareBundle,
  SHARE_BUNDLE_FORMAT,
  SHARE_BUNDLE_VERSION,
} from './shareBundle';
import { WorkspaceStore } from './store/workspace.svelte';
import type { GraphTab, LayoutSplitNode } from './types';
import { initWasmFromBytes } from './wasm/client';

const currentDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(currentDir, 'wasm/pkg/metrics_wasm_bg.wasm');

function makeNoisyRows(length: number): number[][] {
  let seed = 0x12345678;
  const nextRand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  return Array.from({ length }, () => [Number((20 + nextRand() * 75).toFixed(4))]);
}

function assertBitExactFloat64(actual: Float64Array, expected: Float64Array): void {
  expect(actual.length).toBe(expected.length);
  const actualBits = new BigUint64Array(actual.buffer, actual.byteOffset, actual.length);
  const expectedBits = new BigUint64Array(expected.buffer, expected.byteOffset, expected.length);
  for (let i = 0; i < actual.length; i += 1) {
    expect(actualBits[i]).toBe(expectedBits[i]);
  }
}

beforeAll(() => {
  const bytes = readFileSync(wasmPath);
  initWasmFromBytes(bytes);
});

describe('shareBundle export and import', () => {
  it('round-trips a lossless bundle with bit-exact Float64Array values, recursive layout, window, and highlights', () => {
    const source = new WorkspaceStore();
    source.loadDemoDatasets();

    // Inject special IEEE-754 edge values into primary series to verify bit-exactness.
    source.datasets[0].primary[0] = -0;
    source.datasets[0].primary[1] = Number.NaN;
    source.datasets[0].primary[2] = 84.12345678901234;
    source.datasets[0].primary[3] = Number.MIN_VALUE;

    source.setFps(23.976);
    source.setGlobalWindow(60, 240);
    source.setHighlightRanges([
      { start: 80, end: 110 },
      { start: 190, end: 225 },
    ]);

    const firstPaneId = source.panes[0].id;
    const firstTab = source.panes[0].tabs[0] as GraphTab;
    source.updateGraphTab(firstPaneId, firstTab.id, {
      invertY: true,
      showRollingBaseline: true,
      outlierMode: 'prune',
      showReferenceBands: true,
    });
    const splitPane = source.splitPane(firstPaneId, 'horizontal')!;
    const analyticsTab = source.openAnalyticsTab(source.datasets[1].id, splitPane.id)!;
    source.dockTabToPane(splitPane.id, analyticsTab.id, splitPane.id, 'bottom');
    const rootSplitId = (source.layoutTree as LayoutSplitNode).id;
    source.resizeSplit(rootSplitId, 0.65);

    const built = source.buildShareBundle({ quality: 'lossless' });
    expect(built.quality).toBe('lossless');
    expect(built.datasetCount).toBe(2);
    expect(built.frameCount).toBe(480);
    expect(built.maxErrorByMetric).toBeNull();
    expect(built.suggestedFilename).toContain('lossless');
    expect(isShareBundleJson(built.json)).toBe(true);

    const target = new WorkspaceStore();
    const ingestResult = target.ingestRawFiles([{ filename: built.suggestedFilename, raw: built.json }]);

    expect(ingestResult.errors).toHaveLength(0);
    expect(ingestResult.added).toHaveLength(2);
    expect(target.fps).toBe(23.976);
    expect(target.windowStart).toBe(60);
    expect(target.windowEnd).toBe(240);
    expect(target.highlightRanges).toEqual([
      { start: 80, end: 110 },
      { start: 190, end: 225 },
    ]);
    expect(target.panes).toHaveLength(source.panes.length);
    expect((target.layoutTree as LayoutSplitNode).ratio).toBeCloseTo(0.65, 5);
    expect(target.sharedBanner?.precision).toBe('lossless');

    assertBitExactFloat64(target.datasets[0].primary, source.datasets[0].primary);
    assertBitExactFloat64(target.datasets[1].primary, source.datasets[1].primary);
    expect(target.datasets[1].qnorm).not.toBeNull();
    expect(target.datasets[1].infNorm).not.toBeNull();
    assertBitExactFloat64(target.datasets[1].qnorm!, source.datasets[1].qnorm!);
    assertBitExactFloat64(target.datasets[1].infNorm!, source.datasets[1].infNorm!);

    const restoredTab = target.panes
      .flatMap((pane) => pane.tabs)
      .find((tab): tab is GraphTab => tab.kind === 'graph' && tab.id === firstTab.id);
    expect(restoredTab).toBeDefined();
    expect(restoredTab!.invertY).toBe(true);
    expect(restoredTab!.showRollingBaseline).toBe(true);
    expect(restoredTab!.outlierMode).toBe('prune');
    expect(restoredTab!.showReferenceBands).toBe(true);
  });

  it('round-trips high, balanced, and compact compressed bundles without a 4 KB cap', () => {
    const source = new WorkspaceStore();
    source.ingestRawFiles([{ filename: 'huge-noisy-ssimu2.json', raw: JSON.stringify(makeNoisyRows(8000)) }]);
    source.setFps(60);
    source.setGlobalWindow(1000, 3500);
    source.setHighlightRanges([
      { start: 1200, end: 1400 },
      { start: 2800, end: 3100 },
    ]);

    // Confirm URL share is blocked at 4 KB, while compressed bundles succeed cleanly.
    const urlShare = source.buildSharePayload();
    expect(urlShare.allowed).toBe(false);

    for (const quality of ['high', 'balanced', 'compact'] as const) {
      const built = source.buildShareBundle({ quality });
      expect(built.quality).toBe(quality);
      expect(built.byteLength).toBeGreaterThan(4096);
      expect(built.maxErrorByMetric).not.toBeNull();

      const target = new WorkspaceStore();
      const result = target.ingestRawFiles([{ filename: built.suggestedFilename, raw: built.json }]);
      expect(result.errors).toHaveLength(0);
      expect(target.datasets).toHaveLength(1);
      expect(target.datasets[0].frameCount).toBe(8000);
      expect(target.fps).toBe(60);
      expect(target.windowStart).toBe(1000);
      expect(target.windowEnd).toBe(3500);
      expect(target.highlightRanges).toEqual([
        { start: 1200, end: 1400 },
        { start: 2800, end: 3100 },
      ]);
      expect(target.sharedBanner?.precision).toBe(quality);

      const maxErr = built.maxErrorByMetric!.ssimu2 + 1e-6;
      for (let i = 0; i < 8000; i += 100) {
        expect(Math.abs(target.datasets[0].primary[i] - source.datasets[0].primary[i])).toBeLessThanOrEqual(maxErr);
      }
    }
  });

  it('slices frames, shifts startFrameOffset, and clips highlightRanges when windowOnly is enabled', () => {
    const source = new WorkspaceStore();
    source.loadDemoDatasets();
    source.setGlobalWindow(100, 199);
    source.setHighlightRanges([
      { start: 20, end: 50 }, // before window -> dropped
      { start: 90, end: 120 }, // overlaps start -> clipped to 100..120
      { start: 150, end: 170 }, // inside -> kept
      { start: 185, end: 240 }, // overlaps end -> clipped to 185..199
    ]);

    const losslessBuilt = source.buildShareBundle({ quality: 'lossless', windowOnly: true });
    const parsedLossless = parseShareBundle(losslessBuilt.json);
    expect(parsedLossless.startFrameOffset).toBe(100);
    expect(parsedLossless.windowStart).toBe(0);
    expect(parsedLossless.windowEnd).toBe(99);
    expect(parsedLossless.datasets[0].frameCount).toBe(100);
    expect(parsedLossless.highlightRanges).toEqual([
      { start: 100, end: 120 },
      { start: 150, end: 170 },
      { start: 185, end: 199 },
    ]);

    const compressedBuilt = source.buildShareBundle({ quality: 'balanced', windowOnly: true });
    const parsedCompressed = parseShareBundle(compressedBuilt.json);
    expect(parsedCompressed.startFrameOffset).toBe(100);
    expect(parsedCompressed.datasets[0].frameCount).toBe(100);
    expect(parsedCompressed.highlightRanges).toEqual([
      { start: 100, end: 120 },
      { start: 150, end: 170 },
      { start: 185, end: 199 },
    ]);
  });

  it('rejects malformed and invalid bundles without corrupting existing workspace state', () => {
    expect(isShareBundleJson('[[80.1],[81.2]]')).toBe(false);
    expect(() => parseShareBundle('not json')).toThrow(/Invalid JSON/);
    expect(() => parseShareBundle(JSON.stringify({ format: 'other', version: 1 }))).toThrow(/Unrecognized/);
    expect(() =>
      parseShareBundle(JSON.stringify({ format: SHARE_BUNDLE_FORMAT, version: 99, quality: 'lossless' })),
    ).toThrow(/Unsupported/);
    expect(() =>
      parseShareBundle(
        JSON.stringify({ format: SHARE_BUNDLE_FORMAT, version: SHARE_BUNDLE_VERSION, quality: 'ultra' }),
      ),
    ).toThrow(/Invalid workspace bundle quality/);
    expect(() =>
      parseShareBundle(
        JSON.stringify({
          format: SHARE_BUNDLE_FORMAT,
          version: SHARE_BUNDLE_VERSION,
          quality: 'lossless',
          datasets: [
            {
              id: 'ds-1',
              name: 'corrupt',
              metric: 'ssimu2',
              frameCount: 4,
              primaryData: '!!!invalid-base64!!!',
            },
          ],
        }),
      ),
    ).toThrow(/Invalid base64url/);

    const store = new WorkspaceStore();
    store.loadDemoDatasets();
    const badBundle = JSON.stringify({
      format: SHARE_BUNDLE_FORMAT,
      version: SHARE_BUNDLE_VERSION,
      quality: 'high',
      compressedCodecPayload: 'not-a-valid-codec-payload',
    });

    const result = store.ingestRawFiles([{ filename: 'broken.metrics-bundle.json', raw: badBundle }]);
    expect(result.added).toHaveLength(0);
    expect(result.errors).toHaveLength(1);
    expect(store.datasets).toHaveLength(2);
  });
});

describe('downloadShareBundle', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses showSaveFilePicker with video-metrics-dashboard.json by default and writes JSON payload', async () => {
    const writtenBlobs: Blob[] = [];
    const close = vi.fn().mockResolvedValue(undefined);
    const write = vi.fn(async (data: Blob) => {
      writtenBlobs.push(data);
    });
    const createWritable = vi.fn().mockResolvedValue({ write, close });
    const showSaveFilePicker = vi.fn().mockResolvedValue({ createWritable });

    vi.stubGlobal('window', { showSaveFilePicker });

    const payload = JSON.stringify({ format: SHARE_BUNDLE_FORMAT, version: SHARE_BUNDLE_VERSION });
    const outcome = await downloadShareBundle(payload);

    expect(outcome).toBe('saved');
    expect(DEFAULT_SHARE_BUNDLE_FILENAME).toBe('video-metrics-dashboard.json');
    expect(showSaveFilePicker).toHaveBeenCalledTimes(1);
    expect(showSaveFilePicker).toHaveBeenCalledWith({
      suggestedName: 'video-metrics-dashboard.json',
      types: [
        {
          description: 'Video Metrics Dashboard',
          accept: { 'application/json': ['.json'] },
        },
      ],
    });
    expect(createWritable).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(writtenBlobs).toHaveLength(1);
    expect(writtenBlobs[0].type).toBe('application/json');
    expect(await writtenBlobs[0].text()).toBe(payload);
  });

  it('returns cancelled without throwing when showSaveFilePicker rejects with AbortError', async () => {
    const abortError = new DOMException('The user aborted a request.', 'AbortError');
    const showSaveFilePicker = vi.fn().mockRejectedValue(abortError);

    vi.stubGlobal('window', { showSaveFilePicker });

    const outcome = await downloadShareBundle('{"ok":true}');

    expect(outcome).toBe('cancelled');
    expect(showSaveFilePicker).toHaveBeenCalledTimes(1);
  });

  it('falls back to anchor download with video-metrics-dashboard.json when showSaveFilePicker is absent', async () => {
    const createdAnchor = {
      href: '',
      download: '',
      click: vi.fn(),
      remove: vi.fn(),
    };
    const appendChild = vi.fn();
    const createElement = vi.fn(() => createdAnchor);
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-share-bundle');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {
      createElement,
      body: { appendChild },
    });

    const payload = JSON.stringify({ format: SHARE_BUNDLE_FORMAT, version: SHARE_BUNDLE_VERSION });
    const outcome = await downloadShareBundle(payload);

    expect(outcome).toBe('saved');
    expect(createElement).toHaveBeenCalledWith('a');
    expect(createdAnchor.href).toBe('blob:mock-share-bundle');
    expect(createdAnchor.download).toBe('video-metrics-dashboard.json');
    expect(appendChild).toHaveBeenCalledWith(createdAnchor);
    expect(createdAnchor.click).toHaveBeenCalledTimes(1);
    expect(createdAnchor.remove).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-share-bundle');
  });

  it('round-trips formula tabs in lossless and compressed bundles (including >512B formulas), subset exports, and sanitizes malformed JSON', () => {
    const source = new WorkspaceStore();
    source.loadDemoDatasets();

    const firstPaneId = source.panes[0].id;
    const formulaTab = source.openFormulaTab(firstPaneId);
    source.updateFormulaTab(firstPaneId, formulaTab.id, { title: 'Custom Formula', invertY: true });
    const longExpr = `${'d1 + '.repeat(204)}d1`;
    expect(longExpr.length).toBeGreaterThan(512);

    source.addFormulaExpression(firstPaneId, formulaTab.id, { expression: longExpr, label: 'Long' });
    const row2 = source.addFormulaExpression(firstPaneId, formulaTab.id, { expression: 'd1 - d2', label: 'Delta' })!;
    source.updateFormulaExpression(firstPaneId, formulaTab.id, row2.id, { visible: false }, true);

    // 1. Lossless bundle round-trip + subset dataset export keeps formula tab intact.
    const lossless = source.buildShareBundle({
      quality: 'lossless',
      datasetIds: [source.datasets[0].id],
      includeLayout: true,
    });
    const parsedLossless = parseShareBundle(lossless.json);
    expect(parsedLossless.datasets).toHaveLength(1);
    const restoredLosslessFormula = parsedLossless.panes
      .flatMap((pane) => pane.tabs)
      .find((tab) => tab.kind === 'formula');
    expect(restoredLosslessFormula?.kind).toBe('formula');
    if (restoredLosslessFormula?.kind === 'formula') {
      expect(restoredLosslessFormula.title).toBe('Custom Formula');
      expect(restoredLosslessFormula.invertY).toBe(true);
      expect(restoredLosslessFormula.expressions[0].expression).toBe(longExpr);
      expect(restoredLosslessFormula.expressions[1].visible).toBe(false);
    }

    // 2. Compressed bundle round-trip preserves >512B formula via BUNDLE_LIMITS (even when JSON panes are stripped -> fallbackLayout).
    const compressed = source.buildShareBundle({ quality: 'high', includeLayout: true });
    const rawDoc = JSON.parse(compressed.json) as Record<string, unknown>;
    rawDoc.panes = [];
    const parsedFromFallback = parseShareBundle(JSON.stringify(rawDoc));
    const fallbackTarget = new WorkspaceStore();
    fallbackTarget.hydrateFromShareBundle(parsedFromFallback);
    const hydratedFallbackFormula = fallbackTarget.panes
      .flatMap((pane) => pane.tabs)
      .find((tab) => tab.kind === 'formula');
    expect(hydratedFallbackFormula?.kind).toBe('formula');
    if (hydratedFallbackFormula?.kind === 'formula') {
      expect(hydratedFallbackFormula.title).toBe('Custom Formula');
      expect(hydratedFallbackFormula.invertY).toBe(true);
      expect(hydratedFallbackFormula.expressions[0].expression).toBe(longExpr);
      expect(hydratedFallbackFormula.expressions[1].visible).toBe(false);
    }

    // 3. Malformed JSON formula tab sanitization on parseShareBundle.
    const malformedDoc = JSON.parse(lossless.json) as Record<string, unknown>;
    malformedDoc.panes = [
      {
        id: 'pane-1',
        activeTabId: 'tab-formula-bad',
        tabs: [
          {
            id: 'tab-formula-bad',
            kind: 'formula',
            title: '',
            invertY: 'yes',
            expressions: [{ id: '', expression: 'd1', label: 42, color: 'invalid', visible: true }],
          },
        ],
      },
    ];
    const sanitized = parseShareBundle(JSON.stringify(malformedDoc));
    const sanitizedTab = sanitized.panes[0].tabs[0];
    expect(sanitizedTab.kind).toBe('formula');
    if (sanitizedTab.kind === 'formula') {
      expect(sanitizedTab.title).toBe('Formula');
      expect(sanitizedTab.expressions[0].color).toMatch(/^#[0-9a-f]{6}$/i);
      expect(sanitizedTab.expressions[0].label).toBe('');
    }
  });
});
