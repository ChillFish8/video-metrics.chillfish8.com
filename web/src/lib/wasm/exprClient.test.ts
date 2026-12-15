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
});
