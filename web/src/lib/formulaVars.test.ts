import { describe, expect, it } from 'vitest';

import { buildFormulaContext, MAX_FORMULA_VARIABLES, sanitizeDatasetAlias } from './formulaVars';
import type { AnalyticsReport, MetricKind, WorkspaceDataset } from './types';

function makeDataset(
  id: string,
  name: string,
  metric: MetricKind,
  opts?: {
    primary?: number[];
    qnorm?: number[] | null;
    infNorm?: number[] | null;
    color?: string;
  },
): WorkspaceDataset {
  const primary = new Float64Array(opts?.primary ?? [1.0, 2.0, 3.0]);
  const qnorm = opts?.qnorm ? new Float64Array(opts.qnorm) : null;
  const infNorm = opts?.infNorm ? new Float64Array(opts.infNorm) : null;

  return {
    id,
    name,
    metric,
    metricInferred: false,
    frameCount: primary.length,
    columnCount: 1 + (qnorm ? 1 : 0) + (infNorm ? 1 : 0),
    primary,
    qnorm,
    infNorm,
    qnormExp: qnorm ? 5 : 0,
    color: opts?.color ?? '#3b82f6',
    report: {} as AnalyticsReport,
    outlierSigma: 3.5,
  };
}

describe('formulaVars', () => {
  it('binds single Butteraugli, SSIMU2, and CVVDP semantic and positional variables', () => {
    const butter = makeDataset('ds-1', 'clip_butter.json', 'butteraugli', {
      primary: [1.0, 1.2],
      qnorm: [1.4, 1.1],
      infNorm: [2.0, 1.8],
    });
    const ssimu2 = makeDataset('ds-2', 'clip_ssimu2.json', 'ssimu2', {
      primary: [85.0, 88.0],
    });
    const cvvdp = makeDataset('ds-3', 'clip_cvvdp.json', 'cvvdp', {
      primary: [9.1, 9.4],
    });

    const ctx = buildFormulaContext([butter, ssimu2, cvvdp], 24);
    const byName = new Map(ctx.variables.map((v) => [v.name, v]));

    expect(ctx.frameCount).toBe(2);
    expect(byName.get('d1')?.seriesIndex).toBe(byName.get('norm3')?.seriesIndex);
    expect(byName.get('d1.3norm')?.seriesIndex).toBe(byName.get('norm3')?.seriesIndex);
    expect(byName.get('d1.norm3')?.seriesIndex).toBe(byName.get('norm3')?.seriesIndex);
    expect(byName.get('d1.qnorm')?.seriesIndex).toBe(byName.get('qnorm')?.seriesIndex);
    expect(byName.get('d1.inf')?.seriesIndex).toBe(byName.get('max')?.seriesIndex);
    expect(byName.get('d1.max')?.seriesIndex).toBe(byName.get('butter.max')?.seriesIndex);
    expect(byName.get('ssimu2')?.seriesIndex).toBe(byName.get('d2')?.seriesIndex);
    expect(byName.get('cvvdp')?.seriesIndex).toBe(byName.get('d3')?.seriesIndex);
    expect(byName.get('clip_butter')?.seriesIndex).toBe(byName.get('d1')?.seriesIndex);
    expect(byName.get('clip_butter.qnorm')?.seriesIndex).toBe(byName.get('qnorm')?.seriesIndex);
    expect(byName.get('clip_ssimu2')?.seriesIndex).toBe(byName.get('d2')?.seriesIndex);
    expect(byName.get('clip_cvvdp')?.seriesIndex).toBe(byName.get('d3')?.seriesIndex);

    const chipNames = ctx.chips.map((chip) => chip.name);
    expect(chipNames).toContain('ssimu2');
    expect(chipNames).toContain('cvvdp');
    expect(chipNames).toContain('norm3');
    expect(chipNames).toContain('qnorm');
    expect(chipNames).toContain('max');
    expect(chipNames).toContain('d1');
    expect(chipNames).toContain('d1.qnorm');
    expect(chipNames).toContain('d1.inf');
    expect(chipNames).toContain('frame');
    expect(chipNames).toContain('t');

    const presetIds = ctx.presets.map((preset) => preset.id);
    expect(presetIds).toEqual([
      'inf-norm-spike-limiter',
      'butter-spike-overshoot',
      'qnorm-blend',
      'combined-quality',
      'clamped-ssimu2',
      'delta-d1-d2',
      'centered-d1',
      'zscore-d1',
    ]);
    for (const preset of ctx.presets) {
      expect(`${preset.id} ${preset.label} ${preset.description}`).not.toMatch(/av1ate/i);
    }
  });

  it('registers ambiguity errors when multiple datasets share a metric', () => {
    const b1 = makeDataset('ds-1', 'enc_a.json', 'butteraugli', {
      primary: [1.0],
      qnorm: [1.1],
      infNorm: [2.0],
    });
    const b2 = makeDataset('ds-2', 'enc_b.json', 'butteraugli', {
      primary: [1.2],
      qnorm: [1.3],
      infNorm: [2.1],
    });
    const s1 = makeDataset('ds-3', 'ss_a.json', 'ssimu2', { primary: [80] });
    const s2 = makeDataset('ds-4', 'ss_b.json', 'ssimu2', { primary: [82] });

    const ctx = buildFormulaContext([b1, b2, s1, s2], null);
    const byName = new Map(ctx.variables.map((v) => [v.name, v]));

    expect(byName.get('norm3')?.seriesIndex).toBeNull();
    expect(byName.get('norm3')?.error).toContain('ambiguous');
    expect(byName.get('norm3')?.error).toContain('d1, d2');
    expect(byName.get('qnorm')?.error).toContain('d1, d2');
    expect(byName.get('max')?.error).toContain('d1, d2');
    expect(byName.get('ssimu2')?.seriesIndex).toBeNull();
    expect(byName.get('ssimu2')?.error).toContain('d3, d4');

    const chipNames = ctx.chips.map((chip) => chip.name);
    expect(chipNames).not.toContain('norm3');
    expect(chipNames).not.toContain('ssimu2');
    expect(chipNames).not.toContain('t');

    const presetIds = ctx.presets.map((preset) => preset.id);
    expect(presetIds).toEqual(['delta-d1-d2', 'centered-d1', 'zscore-d1']);
  });

  it('registers missing-column errors when qnorm or infNorm is absent', () => {
    const butterOnlyPrimary = makeDataset('ds-1', 'b1.json', 'butteraugli', {
      primary: [1.0, 1.1],
    });

    const ctx = buildFormulaContext([butterOnlyPrimary], 0);
    const byName = new Map(ctx.variables.map((v) => [v.name, v]));

    expect(byName.get('d1.qnorm')?.seriesIndex).toBeNull();
    expect(byName.get('d1.qnorm')?.error).toContain('qnorm');
    expect(byName.get('d1.inf')?.seriesIndex).toBeNull();
    expect(byName.get('d1.inf')?.error).toContain('inf-norm');
    expect(byName.get('qnorm')?.seriesIndex).toBeNull();
    expect(byName.get('max')?.seriesIndex).toBeNull();
    expect(ctx.chips.map((c) => c.name)).not.toContain('t');
    expect(ctx.presets.map((p) => p.id)).toEqual(['centered-d1', 'zscore-d1']);
  });

  it('sanitizes aliases safely and skips reserved words, positional names, and duplicates', () => {
    expect(sanitizeDatasetAlias('My Encode (v2).json')).toBe('my_encode_v2');
    expect(sanitizeDatasetAlias('mean.json')).toBeNull();
    expect(sanitizeDatasetAlias('sin.json')).toBeNull();
    expect(sanitizeDatasetAlias('d1.json')).toBeNull();
    expect(sanitizeDatasetAlias('123clip.json')).toBeNull();

    const dupA = makeDataset('ds-1', 'clip-a.json', 'ssimu2', { primary: [80] });
    const dupB = makeDataset('ds-2', 'clip_a.json', 'cvvdp', { primary: [9] });
    const unique = makeDataset('ds-3', 'svt_av1.json', 'butteraugli', { primary: [1.0] });

    const ctx = buildFormulaContext([dupA, dupB, unique], null);
    const byName = new Map(ctx.variables.map((v) => [v.name, v]));

    expect(byName.has('clip_a')).toBe(false);
    expect(byName.get('svt_av1')?.seriesIndex).toBe(byName.get('d3')?.seriesIndex);
  });

  it('preserves all positional and semantic aliases within the 128-variable cap for 16 datasets', () => {
    const datasets: WorkspaceDataset[] = [];
    for (let idx = 0; idx < 16; idx += 1) {
      datasets.push(
        makeDataset(`ds-${idx + 1}`, `encode_${idx + 1}.json`, 'butteraugli', {
          primary: [1.0 + idx * 0.1],
          qnorm: [1.2 + idx * 0.1],
          infNorm: [2.0 + idx * 0.1],
        }),
      );
    }

    const ctx = buildFormulaContext(datasets, 23.976);
    const byName = new Map(ctx.variables.map((v) => [v.name, v]));

    expect(ctx.variables.length).toBeLessThanOrEqual(MAX_FORMULA_VARIABLES);
    for (let idx = 1; idx <= 16; idx += 1) {
      expect(byName.get(`d${idx}`)?.seriesIndex).not.toBeNull();
      expect(byName.get(`d${idx}.qnorm`)?.seriesIndex).not.toBeNull();
      expect(byName.get(`d${idx}.inf`)?.seriesIndex).not.toBeNull();
    }
    expect(byName.get('norm3')?.error).toContain('ambiguous');
    expect(byName.get('qnorm')?.error).toContain('ambiguous');
    expect(byName.get('max')?.error).toContain('ambiguous');
  });
});
