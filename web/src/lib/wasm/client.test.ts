import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { generateSampleDatasets } from '../sampleData';
import { buildShareFragment, buildShareUrl, extractSharePayloadFromUrl } from '../urlShare';
import {
  analyzeSeries,
  decimateViewport,
  decimateViewportPruned,
  decodeBundlePayload,
  decodeSharePayload,
  deflateBytes,
  encodeBundlePayload,
  encodeSharePayload,
  inflateBytes,
  initWasmFromBytes,
  isWasmReady,
  parseFfvshipJson,
} from './client';

const currentDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(currentDir, 'pkg/metrics_wasm_bg.wasm');

beforeAll(() => {
  const bytes = readFileSync(wasmPath);
  initWasmFromBytes(bytes);
});

describe('WASM client end-to-end', () => {
  it('initializes from bytes and reports ready', () => {
    expect(isWasmReady()).toBe(true);
  });

  it('parses FFVship JSON with NaN and inf tokens into genuine Float64Arrays', () => {
    const raw = '[[84.5],[NaN],[inf],[-Infinity],[86.25]]';
    const parsed = parseFfvshipJson(raw, 'clip_ssimu2.json');

    expect(parsed.name).toBe('clip_ssimu2');
    expect(parsed.metric).toBe('ssimu2');
    expect(parsed.metricInferred).toBe(false);
    expect(parsed.frameCount).toBe(5);
    expect(parsed.columnCount).toBe(1);
    expect(parsed.primary).toBeInstanceOf(Float64Array);
    expect(parsed.primary[0]).toBeCloseTo(84.5, 6);
    expect(Number.isNaN(parsed.primary[1])).toBe(true);
    expect(Number.isNaN(parsed.primary[2])).toBe(true);
    expect(Number.isNaN(parsed.primary[3])).toBe(true);
    expect(parsed.primary[4]).toBeCloseTo(86.25, 6);
    expect(parsed.qnorm).toBeNull();
    expect(parsed.infNorm).toBeNull();
  });

  it('parses 3-column Butteraugli payloads with genuine Float64Arrays for all norms', () => {
    const raw = JSON.stringify([
      [1.1, 0.9, 2.2],
      [1.3, 1.05, 2.8],
      [1.0, 0.85, 2.0],
    ]);
    const parsed = parseFfvshipJson(raw, 'test-encode.json');

    expect(parsed.metric).toBe('butteraugli');
    expect(parsed.metricInferred).toBe(false);
    expect(parsed.columnCount).toBe(3);
    expect(parsed.primary).toBeInstanceOf(Float64Array);
    expect(parsed.qnorm).toBeInstanceOf(Float64Array);
    expect(parsed.infNorm).toBeInstanceOf(Float64Array);
    expect(parsed.qnormExp).toBe(5);
    expect(parsed.qnorm?.[1]).toBeCloseTo(1.3, 6);
    expect(parsed.primary[1]).toBeCloseTo(1.05, 6);
    expect(parsed.infNorm?.[1]).toBeCloseTo(2.8, 6);
  });

  it('runs analyzeSeries on demo data detecting 16-frame cadence, outliers, and scene shift', () => {
    const [ssimu2Sample, butteraugliSample] = generateSampleDatasets();
    const ssimu2 = parseFfvshipJson(ssimu2Sample.raw, ssimu2Sample.filename);
    const report = analyzeSeries(ssimu2.primary, {
      metric: ssimu2.metric,
      qnorm: ssimu2.qnorm,
      infNorm: ssimu2.infNorm,
      qnormExp: ssimu2.qnormExp,
      outlierSigma: 3.5,
    });

    expect(report.metric).toBe('ssimu2');
    expect(report.anomalySignal).toBe('frame');
    expect(report.rollingBaseline).toBeInstanceOf(Float64Array);
    expect(report.rollingBaseline.length).toBe(ssimu2.frameCount);
    expect(report.cadence.detected).toBe(true);
    expect(report.cadence.period).toBe(16);
    expect(report.badOutlierCount).toBeGreaterThanOrEqual(3);
    expect(report.goodOutlierCount).toBeGreaterThanOrEqual(1);
    expect(report.sceneShifts.some((shift) => Math.abs(shift.frame - 240) <= 2)).toBe(true);

    const butteraugli = parseFfvshipJson(butteraugliSample.raw, butteraugliSample.filename);
    const baReport = analyzeSeries(butteraugli.primary, {
      metric: butteraugli.metric,
      qnorm: butteraugli.qnorm,
      infNorm: butteraugli.infNorm,
      qnormExp: butteraugli.qnormExp,
      outlierSigma: 3.5,
    });

    expect(baReport.rollingBaseline).toBeInstanceOf(Float64Array);
    expect(baReport.summary.qnormPooled).not.toBeNull();
    expect(baReport.summary.infMax).not.toBeNull();
  });

  it('decimates large viewports into Float64Array preserving extrema and NaN gaps', () => {
    const length = 12_000;
    const values = new Float64Array(length);
    for (let i = 0; i < length; i += 1) {
      values[i] = 80 + Math.sin(i * 0.01);
    }
    values[3000] = 35.0;
    values[6000] = 99.5;
    for (let i = 9000; i < 9200; i += 1) {
      values[i] = Number.NaN;
    }

    const decimated = decimateViewport(values, 0, length - 1, 1000);
    expect(decimated).toBeInstanceOf(Float64Array);
    expect(decimated.length % 2).toBe(0);
    expect(decimated.length / 2).toBeLessThanOrEqual(1200);

    let sawMinSpike = false;
    let sawMaxSpike = false;
    let sawGap = false;
    for (let i = 0; i < decimated.length; i += 2) {
      const y = decimated[i + 1];
      if (y === 35.0) sawMinSpike = true;
      if (y === 99.5) sawMaxSpike = true;
      if (Number.isNaN(y)) sawGap = true;
    }

    expect(sawMinSpike).toBe(true);
    expect(sawMaxSpike).toBe(true);
    expect(sawGap).toBe(true);
  });

  it('prunes skipped outlier frames while keeping genuine NaN gaps in decimateViewportPruned', () => {
    const length = 12_000;
    const values = new Float64Array(length);
    for (let i = 0; i < length; i += 1) {
      values[i] = 80 + Math.sin(i * 0.01);
    }
    values[3000] = 35.0;
    values[6000] = 99.5;
    for (let i = 9000; i < 9200; i += 1) {
      values[i] = Number.NaN;
    }

    const pruned = decimateViewportPruned(values, 0, length - 1, 1000, Uint32Array.from([3000, 6000]));
    expect(pruned).toBeInstanceOf(Float64Array);
    expect(pruned.length % 2).toBe(0);
    expect(pruned.length).toBeGreaterThan(0);

    let sawGap = false;
    for (let i = 0; i < pruned.length; i += 2) {
      const x = pruned[i];
      const y = pruned[i + 1];
      if (Number.isNaN(y)) {
        expect(x).toBeGreaterThanOrEqual(9000);
        expect(x).toBeLessThan(9200);
        sawGap = true;
      } else {
        expect(y).toBeGreaterThanOrEqual(78.9);
        expect(y).toBeLessThanOrEqual(81.1);
      }
    }

    expect(sawGap).toBe(true);
  });

  it('round-trips encodeSharePayload and decodeSharePayload v2 with offset, fps, settings, and editor layout', () => {
    const [ssimu2Sample, butteraugliSample] = generateSampleDatasets();
    const ssimu2 = parseFfvshipJson(ssimu2Sample.raw, ssimu2Sample.filename);
    const butteraugli = parseFfvshipJson(butteraugliSample.raw, butteraugliSample.filename);

    const graphSettings = {
      invertY: true,
      showRollingBaseline: true,
      showShifts: false,
      showReferenceBands: true,
      outlierMode: 'prune' as const,
      outlierSigma: 4.5,
      showThreeNorm: true,
      showQnorm: false,
      showInfNorm: true,
    };

    const layout = {
      orientation: 'vertical' as const,
      panes: [
        {
          activeTabIndex: 1,
          tabs: [
            { kind: 'graph' as const, title: 'Compare', datasetIndices: [0, 1], settings: graphSettings },
            { kind: 'graph' as const, title: 'Plain', datasetIndices: [0], settings: null },
          ],
        },
        {
          activeTabIndex: 0,
          tabs: [{ kind: 'analytics' as const, title: 'Stats', datasetIndex: 1 }],
        },
      ],
      tree: null,
    };

    const encoded = encodeSharePayload({
      startFrameOffset: 1500,
      fps: 23.976,
      datasets: [
        {
          name: ssimu2.name,
          metric: ssimu2.metric,
          qnormExp: ssimu2.qnormExp,
          primary: ssimu2.primary,
          qnorm: ssimu2.qnorm,
          infNorm: ssimu2.infNorm,
        },
        {
          name: butteraugli.name,
          metric: butteraugli.metric,
          qnormExp: butteraugli.qnormExp,
          primary: butteraugli.primary,
          qnorm: butteraugli.qnorm,
          infNorm: butteraugli.infNorm,
        },
      ],
      layout,
    });

    expect(encoded.allowed).toBe(true);
    expect(encoded.encoded).not.toBeNull();
    expect(encoded.fragmentBytes).toBeLessThan(4096);
    expect(encoded.fragmentBytes).toBe(3 + encoded.encodedBytes);
    expect(encoded.reason).toBeNull();

    const decoded = decodeSharePayload(encoded.encoded!);
    expect(decoded.precision).toBe(encoded.precision);
    expect(decoded.startFrameOffset).toBe(1500);
    expect(decoded.fps).toBe(23.976);
    expect(decoded.datasets).toHaveLength(2);
    expect(decoded.datasets[0].primary).toBeInstanceOf(Float64Array);
    expect(decoded.datasets[0].frameCount).toBe(ssimu2.frameCount);
    expect(decoded.datasets[1].primary).toBeInstanceOf(Float64Array);
    expect(decoded.datasets[1].qnorm).toBeInstanceOf(Float64Array);
    expect(decoded.datasets[1].infNorm).toBeInstanceOf(Float64Array);
    expect(decoded.layout).not.toBeNull();
    expect(decoded.layout).toEqual(layout);

    for (const pane of decoded.layout!.panes) {
      for (const tab of pane.tabs) {
        expect(tab instanceof Map).toBe(false);
        expect(tab.kind === 'graph' || tab.kind === 'analytics').toBe(true);
        if (tab.kind === 'graph') {
          expect(Array.isArray(tab.datasetIndices)).toBe(true);
          if (tab.settings !== null && tab.settings !== undefined) {
            expect(tab.settings instanceof Map).toBe(false);
          }
        } else if (tab.kind === 'analytics') {
          expect(typeof tab.datasetIndex).toBe('number');
        }
      }
    }

    const firstTab = decoded.layout!.panes[0].tabs[0];
    expect(firstTab.kind).toBe('graph');
    if (firstTab.kind === 'graph') {
      expect(firstTab.settings).toEqual(graphSettings);
    }

    const maxErr = encoded.maxErrorByMetric.ssimu2 + 1e-6;
    for (let i = 0; i < ssimu2.frameCount; i += 1) {
      expect(Math.abs(decoded.datasets[0].primary[i] - ssimu2.primary[i])).toBeLessThanOrEqual(maxErr);
    }
  });

  it('preserves metric overrides and custom qnormExp across share codec v2', () => {
    const frames = 64;
    const seriesA = new Float64Array(frames);
    const seriesB = new Float64Array(frames);
    const seriesC = new Float64Array(frames);
    const qnorm = new Float64Array(frames);
    const infNorm = new Float64Array(frames);
    for (let i = 0; i < frames; i += 1) {
      seriesA[i] = 9.1 - i * 0.01;
      seriesB[i] = 0.8 + i * 0.01;
      seriesC[i] = 0.85 + i * 0.01;
      qnorm[i] = 0.55 + i * 0.005;
      infNorm[i] = 1.9 + i * 0.02;
    }

    const encoded = encodeSharePayload({
      precision: 'high',
      startFrameOffset: 250,
      fps: 60,
      datasets: [
        { name: 'as_cvvdp', metric: 'cvvdp', qnormExp: 0, primary: seriesA, qnorm: null, infNorm: null },
        { name: 'as_ba_1col', metric: 'butteraugli', qnormExp: 0, primary: seriesB, qnorm: null, infNorm: null },
        { name: 'as_ba_q8', metric: 'butteraugli', qnormExp: 8, primary: seriesC, qnorm, infNorm },
      ],
    });

    expect(encoded.allowed).toBe(true);
    const decoded = decodeSharePayload(encoded.encoded!);
    expect(decoded.startFrameOffset).toBe(250);
    expect(decoded.fps).toBe(60);
    expect(decoded.datasets[0].metric).toBe('cvvdp');
    expect(decoded.datasets[0].metricInferred).toBe(false);
    expect(decoded.datasets[1].metric).toBe('butteraugli');
    expect(decoded.datasets[1].metricInferred).toBe(false);
    expect(decoded.datasets[1].qnormExp).toBe(0);
    expect(decoded.datasets[2].metric).toBe('butteraugli');
    expect(decoded.datasets[2].metricInferred).toBe(false);
    expect(decoded.datasets[2].qnormExp).toBe(8);
  });

  it('refuses share payloads that reach or exceed 4096 fragment bytes', () => {
    const length = 8000;
    const noisy = new Float64Array(length);
    let state = 0x12345678;
    for (let i = 0; i < length; i += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      noisy[i] = (state / 0x100000000) * 100;
    }

    const result = encodeSharePayload({
      datasets: [
        {
          name: 'huge-noisy',
          metric: 'ssimu2',
          qnormExp: 0,
          primary: noisy,
          qnorm: null,
          infNorm: null,
        },
      ],
    });

    expect(result.allowed).toBe(false);
    expect(result.encoded).toBeNull();
    expect(result.fragmentBytes).toBeGreaterThanOrEqual(4096);
    expect(result.limitBytes).toBe(4096);
    expect(result.reason).toBeTruthy();
  });

  it('parses and builds #d= and ?d= share URLs', () => {
    expect(extractSharePayloadFromUrl('#d=abc123-_', '')).toBe('abc123-_');
    expect(extractSharePayloadFromUrl('', '?d=fallbackPayload')).toBe('fallbackPayload');
    expect(extractSharePayloadFromUrl('#d=hashWins', '?d=queryLoses')).toBe('hashWins');
    expect(extractSharePayloadFromUrl('', '')).toBeNull();
    expect(buildShareFragment('xyz')).toBe('#d=xyz');
    expect(buildShareUrl('xyz', 'https://video-metrics.chillfish8.com/?d=old#other')).toBe(
      'https://video-metrics.chillfish8.com/#d=xyz',
    );
  });

  it('round-trips zoom window and multi-section highlightRanges in URL codec v2 and uncapped bundle codec', () => {
    const [ssimu2Sample] = generateSampleDatasets();
    const ssimu2 = parseFfvshipJson(ssimu2Sample.raw, ssimu2Sample.filename);

    const highlights = [
      { start: 1040, end: 1120 },
      { start: 1250, end: 1310 },
    ];

    const urlEncoded = encodeSharePayload({
      precision: 'high',
      startFrameOffset: 1000,
      fps: 24,
      windowStart: 30,
      windowEnd: 320,
      highlightRanges: highlights,
      datasets: [
        {
          name: ssimu2.name,
          metric: ssimu2.metric,
          qnormExp: ssimu2.qnormExp,
          primary: ssimu2.primary,
          qnorm: ssimu2.qnorm,
          infNorm: ssimu2.infNorm,
        },
      ],
    });

    expect(urlEncoded.allowed).toBe(true);
    const urlDecoded = decodeSharePayload(urlEncoded.encoded!);
    expect(urlDecoded.windowStart).toBe(30);
    expect(urlDecoded.windowEnd).toBe(320);
    expect(urlDecoded.highlightRanges).toEqual(highlights);

    // Uncapped bundle codec succeeds on 8,000 noisy frames and raw deflate/inflate is bit-exact.
    const length = 8000;
    const noisy = new Float64Array(length);
    let state = 0x12345678;
    for (let i = 0; i < length; i += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      noisy[i] = (state / 0x100000000) * 100;
    }

    const bundleEncoded = encodeBundlePayload({
      precision: 'high',
      windowStart: 500,
      windowEnd: 2500,
      highlightRanges: [{ start: 600, end: 900 }],
      datasets: [{ name: 'noisy-8k', metric: 'ssimu2', qnormExp: 0, primary: noisy, qnorm: null, infNorm: null }],
    });
    expect(bundleEncoded.allowed).toBe(true);
    expect(bundleEncoded.encodedBytes).toBeGreaterThan(4096);

    const bundleDecoded = decodeBundlePayload(bundleEncoded.encoded!);
    expect(bundleDecoded.datasets[0].frameCount).toBe(8000);
    expect(bundleDecoded.windowStart).toBe(500);
    expect(bundleDecoded.windowEnd).toBe(2500);
    expect(bundleDecoded.highlightRanges).toEqual([{ start: 600, end: 900 }]);

    const rawBytes = new Uint8Array(noisy.buffer, noisy.byteOffset, noisy.byteLength);
    const deflated = deflateBytes(rawBytes);
    const inflated = inflateBytes(deflated);
    expect(inflated).toEqual(rawBytes);
  });

  it('round-trips recursive 2D nested layout tree with custom split ratios in codec v2', () => {
    const [ssimu2Sample, butteraugliSample] = generateSampleDatasets();
    const ssimu2 = parseFfvshipJson(ssimu2Sample.raw, ssimu2Sample.filename);
    const butteraugli = parseFfvshipJson(butteraugliSample.raw, butteraugliSample.filename);

    const layout = {
      orientation: 'horizontal' as const,
      panes: [
        {
          activeTabIndex: 0,
          tabs: [{ kind: 'graph' as const, title: 'TopLeft', datasetIndices: [0], settings: null }],
        },
        {
          activeTabIndex: 0,
          tabs: [{ kind: 'graph' as const, title: 'BottomLeft', datasetIndices: [1], settings: null }],
        },
        { activeTabIndex: 0, tabs: [{ kind: 'analytics' as const, title: 'RightTall', datasetIndex: 0 }] },
      ],
      tree: {
        kind: 'split' as const,
        orientation: 'horizontal' as const,
        ratio: 0.35,
        first: {
          kind: 'split' as const,
          orientation: 'vertical' as const,
          ratio: 0.62,
          first: { kind: 'leaf' as const, paneIndex: 0 },
          second: { kind: 'leaf' as const, paneIndex: 1 },
        },
        second: { kind: 'leaf' as const, paneIndex: 2 },
      },
    };

    const encoded = encodeSharePayload({
      precision: 'high',
      datasets: [
        {
          name: ssimu2.name,
          metric: ssimu2.metric,
          qnormExp: ssimu2.qnormExp,
          primary: ssimu2.primary,
          qnorm: ssimu2.qnorm,
          infNorm: ssimu2.infNorm,
        },
        {
          name: butteraugli.name,
          metric: butteraugli.metric,
          qnormExp: butteraugli.qnormExp,
          primary: butteraugli.primary,
          qnorm: butteraugli.qnorm,
          infNorm: butteraugli.infNorm,
        },
      ],
      layout,
    });

    expect(encoded.allowed).toBe(true);
    const decoded = decodeSharePayload(encoded.encoded!);
    expect(decoded.layout).not.toBeNull();
    expect(decoded.layout?.orientation).toBe('horizontal');
    expect(decoded.layout?.panes).toHaveLength(3);

    const root = decoded.layout?.tree;
    expect(root).not.toBeNull();
    expect(root?.kind).toBe('split');
    if (root && root.kind === 'split') {
      expect(root.orientation).toBe('horizontal');
      expect(Math.abs(root.ratio - 0.35)).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
      expect(root.second).toEqual({ kind: 'leaf', paneIndex: 2 });
      expect(root.first.kind).toBe('split');
      if (root.first.kind === 'split') {
        expect(root.first.orientation).toBe('vertical');
        expect(Math.abs(root.first.ratio - 0.62)).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
        expect(root.first.first).toEqual({ kind: 'leaf', paneIndex: 0 });
        expect(root.first.second).toEqual({ kind: 'leaf', paneIndex: 1 });
      }
    }
  });

  it('round-trips formula tabs in URL share codec and uncapped bundle codec with #rgb/#rrggbb colors', () => {
    const [ssimu2Sample] = generateSampleDatasets();
    const ssimu2 = parseFfvshipJson(ssimu2Sample.raw, ssimu2Sample.filename);

    const layout = {
      orientation: 'horizontal' as const,
      panes: [
        {
          activeTabIndex: 1,
          tabs: [
            { kind: 'graph' as const, title: 'Main', datasetIndices: [0], settings: null },
            {
              kind: 'formula' as const,
              title: 'av1ate score',
              invertY: true,
              expressions: [
                { expression: 'max(norm3, qnorm * 0.85)', label: 'Score', color: '#38bdf8', visible: true },
                { expression: '', label: '   ', color: '#f50', visible: false },
                { expression: 'd1 - mean(d1)', label: null, color: 'not-a-color', visible: true },
              ],
            },
          ],
        },
      ],
      tree: null,
    };

    const encoded = encodeSharePayload({
      precision: 'high',
      datasets: [
        {
          name: ssimu2.name,
          metric: ssimu2.metric,
          qnormExp: ssimu2.qnormExp,
          primary: ssimu2.primary,
          qnorm: ssimu2.qnorm,
          infNorm: ssimu2.infNorm,
        },
      ],
      layout,
    });

    expect(encoded.allowed).toBe(true);
    const decoded = decodeSharePayload(encoded.encoded!);
    const formulaTab = decoded.layout?.panes[0].tabs[1];
    expect(formulaTab?.kind).toBe('formula');
    if (formulaTab?.kind === 'formula') {
      expect(formulaTab.title).toBe('av1ate score');
      expect(formulaTab.invertY).toBe(true);
      expect(formulaTab.expressions).toEqual([
        { expression: 'max(norm3, qnorm * 0.85)', label: 'Score', color: '#38bdf8', visible: true },
        { expression: '', label: null, color: '#ff5500', visible: false },
        { expression: 'd1 - mean(d1)', label: null, color: null, visible: true },
      ]);
    }

    const longFormula = `${'d1 + '.repeat(204)}d1`;
    expect(longFormula.length).toBeGreaterThan(512);
    const bundleEncoded = encodeBundlePayload({
      precision: 'high',
      datasets: [
        {
          name: ssimu2.name,
          metric: ssimu2.metric,
          qnormExp: ssimu2.qnormExp,
          primary: ssimu2.primary,
          qnorm: ssimu2.qnorm,
          infNorm: ssimu2.infNorm,
        },
      ],
      layout: {
        orientation: 'horizontal',
        panes: [
          {
            activeTabIndex: 0,
            tabs: [
              {
                kind: 'formula',
                title: 'Long Formula',
                invertY: false,
                expressions: [{ expression: longFormula, label: 'Long', color: '#123456', visible: true }],
              },
            ],
          },
        ],
        tree: null,
      },
    });
    expect(bundleEncoded.allowed).toBe(true);
    const bundleDecoded = decodeBundlePayload(bundleEncoded.encoded!);
    const decodedLongTab = bundleDecoded.layout?.panes[0].tabs[0];
    expect(decodedLongTab?.kind).toBe('formula');
    if (decodedLongTab?.kind === 'formula') {
      expect(decodedLongTab.expressions[0].expression).toBe(longFormula);
    }
  });
});
