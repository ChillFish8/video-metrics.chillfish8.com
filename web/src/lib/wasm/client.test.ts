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
  decodeSharePayload,
  encodeSharePayload,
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

  it('round-trips encodeSharePayload and decodeSharePayload with Float64Arrays and layout', () => {
    const [ssimu2Sample, butteraugliSample] = generateSampleDatasets();
    const ssimu2 = parseFfvshipJson(ssimu2Sample.raw, ssimu2Sample.filename);
    const butteraugli = parseFfvshipJson(butteraugliSample.raw, butteraugliSample.filename);

    const encoded = encodeSharePayload({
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
      layout: [{ title: 'Compare', tiles: [[0], [1, 0]] }],
    });

    expect(encoded.allowed).toBe(true);
    expect(encoded.encoded).not.toBeNull();
    expect(encoded.fragmentBytes).toBeLessThan(4096);
    expect(encoded.fragmentBytes).toBe(3 + encoded.encodedBytes);
    expect(encoded.reason).toBeNull();

    const decoded = decodeSharePayload(encoded.encoded!);
    expect(decoded.precision).toBe(encoded.precision);
    expect(decoded.datasets).toHaveLength(2);
    expect(decoded.datasets[0].primary).toBeInstanceOf(Float64Array);
    expect(decoded.datasets[0].frameCount).toBe(ssimu2.frameCount);
    expect(decoded.datasets[1].primary).toBeInstanceOf(Float64Array);
    expect(decoded.datasets[1].qnorm).toBeInstanceOf(Float64Array);
    expect(decoded.datasets[1].infNorm).toBeInstanceOf(Float64Array);
    expect(decoded.layout).toEqual([{ title: 'Compare', tiles: [[0], [1, 0]] }]);

    const maxErr = encoded.maxErrorByMetric.ssimu2 + 1e-6;
    for (let i = 0; i < ssimu2.frameCount; i += 1) {
      expect(Math.abs(decoded.datasets[0].primary[i] - ssimu2.primary[i])).toBeLessThanOrEqual(maxErr);
    }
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
});
