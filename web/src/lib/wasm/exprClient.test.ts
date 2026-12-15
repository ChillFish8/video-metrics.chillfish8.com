import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { buildFormulaContext } from '../formulaVars';
import type { AnalyticsReport, WorkspaceDataset } from '../types';
import { evaluateFormula } from './exprClient';
import { initWasmFromBytes } from './loader';

const currentDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(currentDir, 'pkg/metrics_wasm_bg.wasm');

beforeAll(() => {
  const bytes = readFileSync(wasmPath);
  initWasmFromBytes(bytes);
});

function makeButterDataset(primary: number[], qnorm: number[], infNorm: number[]): WorkspaceDataset {
  return {
    id: 'ds-1',
    name: 'butter.json',
    metric: 'butteraugli',
    metricInferred: false,
    frameCount: primary.length,
    columnCount: 3,
    primary: new Float64Array(primary),
    qnorm: new Float64Array(qnorm),
    infNorm: new Float64Array(infNorm),
    qnormExp: 5,
    color: '#3b82f6',
    report: {} as AnalyticsReport,
    outlierSigma: 3.5,
  };
}

describe('WASM exprClient end-to-end', () => {
  it('evaluates normalized dataset-name formulas into genuine Float64Array and FormulaStats', () => {
    const ds = makeButterDataset([1.0, 1.2, 0.8], [1.4, 1.0, 1.6], [1.2, 3.5, 2.5]);
    const ctx = buildFormulaContext([ds], 24);

    const limiterRes = evaluateFormula({
      source: 'butter.3norm + 0.25 * max(0, butter.inf - 2.5)',
      frameCount: ctx.frameCount,
      frameOffset: 0,
      fps: 24,
      variables: ctx.variables,
      seriesArrays: ctx.seriesArrays,
    });

    expect(limiterRes.ok).toBe(true);
    if (!limiterRes.ok) return;

    expect(limiterRes.values).toBeInstanceOf(Float64Array);
    expect(limiterRes.values.length).toBe(3);
    expect(limiterRes.values[0]).toBeCloseTo(1.0, 10);
    expect(limiterRes.values[1]).toBeCloseTo(1.45, 10);
    expect(limiterRes.values[2]).toBeCloseTo(0.8, 10);
    expect(limiterRes.stats.frameCount).toBe(3);
    expect(limiterRes.stats.finiteCount).toBe(3);
    expect(limiterRes.stats.missingCount).toBe(0);
    expect(limiterRes.stats.min).toBeCloseTo(0.8, 10);
    expect(limiterRes.stats.max).toBeCloseTo(1.45, 10);
    expect(limiterRes.warning).toBeNull();

    const scoreRes = evaluateFormula({
      source: 'max(butter.3norm, butter.qnorm * 0.85)',
      frameCount: ctx.frameCount,
      frameOffset: 0,
      fps: 24,
      variables: ctx.variables,
      seriesArrays: ctx.seriesArrays,
    });

    expect(scoreRes.ok).toBe(true);
    if (!scoreRes.ok) return;

    expect(scoreRes.values[0]).toBeCloseTo(1.19, 10);
    expect(scoreRes.values[1]).toBeCloseTo(1.2, 10);
    expect(scoreRes.values[2]).toBeCloseTo(1.36, 10);

    const spikeRes = evaluateFormula({
      source: 'if(butter.inf > 2.5, butter.inf * 0.6, butter)',
      frameCount: ctx.frameCount,
      frameOffset: 0,
      fps: 24,
      variables: ctx.variables,
      seriesArrays: ctx.seriesArrays,
    });
    expect(spikeRes.ok).toBe(true);
    if (!spikeRes.ok) return;
    expect(spikeRes.values[0]).toBeCloseTo(1.0, 10);
    expect(spikeRes.values[1]).toBeCloseTo(2.1, 10);
    expect(spikeRes.values[2]).toBeCloseTo(0.8, 10);

    for (const preset of ctx.presets) {
      const presetRes = evaluateFormula({
        source: preset.expression,
        frameCount: ctx.frameCount,
        frameOffset: 0,
        fps: 24,
        variables: ctx.variables,
        seriesArrays: ctx.seriesArrays,
      });
      expect(presetRes.ok, `preset ${preset.id}: ${preset.expression}`).toBe(true);
    }
  });

  it('returns UTF-16 error spans for Unicode input and rejects t without valid FPS', () => {
    const unicodeRes = evaluateFormula({
      source: '1 + 😀 + foo',
      frameCount: 2,
      variables: [],
      seriesArrays: [],
    });

    expect(unicodeRes.ok).toBe(false);
    if (unicodeRes.ok) return;
    expect(unicodeRes.error.start).toBe(4);
    expect(unicodeRes.error.end).toBe(6);

    const timeRes = evaluateFormula({
      source: '1 + t',
      frameCount: 2,
      fps: null,
      variables: [],
      seriesArrays: [],
    });

    expect(timeRes.ok).toBe(false);
    if (timeRes.ok) return;
    expect(timeRes.error.message).toContain("variable 't' requires FPS");
    expect(timeRes.error.start).toBe(4);
    expect(timeRes.error.end).toBe(5);
  });

  it('handles zero frames, mathematical sign, NaN clamp propagation, and runtime warnings', () => {
    const zeroOk = evaluateFormula({
      source: '1 + 2',
      frameCount: 0,
      variables: [],
      seriesArrays: [],
    });
    expect(zeroOk.ok).toBe(true);
    if (zeroOk.ok) {
      expect(zeroOk.values).toBeInstanceOf(Float64Array);
      expect(zeroOk.values.length).toBe(0);
      expect(zeroOk.stats.frameCount).toBe(0);
      expect(zeroOk.warning).toBeNull();
    }

    const zeroErr = evaluateFormula({
      source: 'missing_var + 1',
      frameCount: 0,
      variables: [],
      seriesArrays: [],
    });
    expect(zeroErr.ok).toBe(false);

    const xArr = new Float64Array([0.0, -0.0, 3.0, -3.0, Number.NaN]);
    const vars = [{ name: 'x', seriesIndex: 0, error: null }];

    const signRes = evaluateFormula({
      source: 'sign(x)',
      frameCount: 5,
      variables: vars,
      seriesArrays: [xArr],
    });
    expect(signRes.ok).toBe(true);
    if (signRes.ok) {
      expect(signRes.values[0]).toBe(0);
      expect(signRes.values[1]).toBe(0);
      expect(signRes.values[2]).toBe(1);
      expect(signRes.values[3]).toBe(-1);
      expect(Number.isNaN(signRes.values[4])).toBe(true);
      expect(signRes.warning).toBeNull();
    }

    const clampNanRes = evaluateFormula({
      source: 'clamp(x, 0, 1)',
      frameCount: 5,
      variables: vars,
      seriesArrays: [xArr],
    });
    expect(clampNanRes.ok).toBe(true);
    if (clampNanRes.ok) {
      expect(Number.isNaN(clampNanRes.values[4])).toBe(true);
      expect(clampNanRes.warning).toBeNull();
    }

    const divRes = evaluateFormula({
      source: '1 / x',
      frameCount: 5,
      variables: vars,
      seriesArrays: [xArr],
    });
    expect(divRes.ok).toBe(true);
    if (divRes.ok) {
      expect(Number.isNaN(divRes.values[0])).toBe(true);
      expect(divRes.warning).toBe('division by zero');
    }
  });

  it('rejects mismatched Float64Array length and > 128 variables cleanly', () => {
    expect(() =>
      evaluateFormula({
        source: 'x + 1',
        frameCount: 5,
        variables: [{ name: 'x', seriesIndex: 0, error: null }],
        seriesArrays: [new Float64Array([1, 2, 3])],
      }),
    ).toThrow(/does not match frameCount/);

    const tooManyVars = Array.from({ length: 129 }, (_, idx) => ({
      name: `v${idx}`,
      seriesIndex: null,
      error: null,
    }));
    expect(() =>
      evaluateFormula({
        source: '1',
        frameCount: 1,
        variables: tooManyVars,
        seriesArrays: [],
      }),
    ).toThrow(/exceeds maximum/);
  });

  it('evaluates 34,526 frames accurately in WASM', () => {
    const frameCount = 34_526;
    const norm3 = new Float64Array(frameCount);
    const qnorm = new Float64Array(frameCount);
    for (let idx = 0; idx < frameCount; idx += 1) {
      norm3[idx] = 0.5 + (idx % 100) * 0.01;
      qnorm[idx] = 0.6 + (idx % 50) * 0.02;
    }

    const res = evaluateFormula({
      source: 'max(norm3, qnorm * 0.85)',
      frameCount,
      frameOffset: 0,
      fps: null,
      variables: [
        { name: 'norm3', seriesIndex: 0, error: null },
        { name: 'qnorm', seriesIndex: 1, error: null },
      ],
      seriesArrays: [norm3, qnorm],
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.values).toBeInstanceOf(Float64Array);
    expect(res.values.length).toBe(frameCount);
    expect(res.stats.frameCount).toBe(frameCount);
    expect(res.stats.finiteCount).toBe(frameCount);
    expect(res.stats.missingCount).toBe(0);
    expect(res.warning).toBeNull();

    for (const idx of [0, 17, 1024, 15_000, frameCount - 1]) {
      expect(res.values[idx]).toBeCloseTo(Math.max(norm3[idx], qnorm[idx] * 0.85), 10);
    }
  });

  it('evaluates rescale(x) and rescale(x, lo, hi) including inverted polarity and cross-metric presets in WASM', () => {
    const xArr = new Float64Array([10, 20, Number.NaN, 50]);
    const constArr = new Float64Array([7, 7, 7, 7]);
    const vars = [
      { name: 'x', seriesIndex: 0, error: null },
      { name: 'c', seriesIndex: 1, error: null },
    ];

    const autoRes = evaluateFormula({
      source: 'rescale(x)',
      frameCount: 4,
      variables: vars,
      seriesArrays: [xArr, constArr],
    });
    expect(autoRes.ok).toBe(true);
    if (autoRes.ok) {
      expect(autoRes.values[0]).toBeCloseTo(0.0, 10);
      expect(autoRes.values[1]).toBeCloseTo(0.25, 10);
      expect(Number.isNaN(autoRes.values[2])).toBe(true);
      expect(autoRes.values[3]).toBeCloseTo(1.0, 10);
      expect(autoRes.warning).toBeNull();
    }

    const constRes = evaluateFormula({
      source: 'rescale(c)',
      frameCount: 4,
      variables: vars,
      seriesArrays: [xArr, constArr],
    });
    expect(constRes.ok).toBe(true);
    if (constRes.ok) {
      for (let idx = 0; idx < 4; idx += 1) {
        expect(constRes.values[idx]).toBeCloseTo(0.5, 10);
      }
      expect(constRes.warning).toBeNull();
    }

    const invRes = evaluateFormula({
      source: 'rescale(x, 50, 0)',
      frameCount: 4,
      variables: vars,
      seriesArrays: [xArr, constArr],
    });
    expect(invRes.ok).toBe(true);
    if (invRes.ok) {
      expect(invRes.values[0]).toBeCloseTo(0.8, 10);
      expect(invRes.values[1]).toBeCloseTo(0.6, 10);
      expect(Number.isNaN(invRes.values[2])).toBe(true);
      expect(invRes.values[3]).toBeCloseTo(0.0, 10);
      expect(invRes.warning).toBeNull();
    }

    const eqRes = evaluateFormula({
      source: 'rescale(x, 5, 5)',
      frameCount: 4,
      variables: vars,
      seriesArrays: [xArr, constArr],
    });
    expect(eqRes.ok).toBe(true);
    if (eqRes.ok) {
      expect(Array.from(eqRes.values).every((val) => Number.isNaN(val))).toBe(true);
      expect(eqRes.warning).toBe('rescale() bounds must not be equal');
    }

    const arityErr = evaluateFormula({
      source: 'rescale(x, 0)',
      frameCount: 4,
      variables: vars,
      seriesArrays: [xArr, constArr],
    });
    expect(arityErr.ok).toBe(false);
    if (!arityErr.ok) {
      expect(arityErr.error.message).toContain('expects 1 or 3 arguments');
    }

    const butter = makeButterDataset([1.0, 1.5, 2.0], [1.2, 1.8, 2.4], [2.0, 3.0, 4.0]);
    const ssimu2: WorkspaceDataset = {
      id: 'ds-2',
      name: 'ssimu2.json',
      metric: 'ssimu2',
      metricInferred: false,
      frameCount: 3,
      columnCount: 1,
      primary: new Float64Array([80, 85, 90]),
      qnorm: null,
      infNorm: null,
      qnormExp: 0,
      color: '#10b981',
      report: {} as AnalyticsReport,
      outlierSigma: 3.5,
    };
    const cvvdp: WorkspaceDataset = {
      id: 'ds-3',
      name: 'cvvdp.json',
      metric: 'cvvdp',
      metricInferred: false,
      frameCount: 3,
      columnCount: 1,
      primary: new Float64Array([8.5, 9.0, 9.5]),
      qnorm: null,
      infNorm: null,
      qnormExp: 0,
      color: '#f59e0b',
      report: {} as AnalyticsReport,
      outlierSigma: 3.5,
    };
    const crossCtx = buildFormulaContext([butter, ssimu2, cvvdp], 24);
    for (const preset of crossCtx.presets) {
      const presetRes = evaluateFormula({
        source: preset.expression,
        frameCount: crossCtx.frameCount,
        frameOffset: 0,
        fps: 24,
        variables: crossCtx.variables,
        seriesArrays: crossCtx.seriesArrays,
      });
      expect(presetRes.ok, `preset ${preset.id}: ${preset.expression}`).toBe(true);
    }
  });
});
