import { describe, expect, it } from 'vitest';

import { buildFormulaContext, MAX_FORMULA_VARIABLES, normalizeDatasetName } from './formulaVars';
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
  it('normalizes dataset names cleanly and handles digits, punctuation, empty names, and reserved words', () => {
    expect(normalizeDatasetName('My Encode (v2).json')).toBe('my_encode_v2');
    expect(normalizeDatasetName('  Clip---A  .JSON')).toBe('clip_a');
    expect(normalizeDatasetName('123clip.json')).toBe('_123clip');
    expect(normalizeDatasetName('---.json')).toBe('dataset');
    expect(normalizeDatasetName('')).toBe('dataset');
    expect(normalizeDatasetName('frame.json')).toBe('frame_data');
    expect(normalizeDatasetName('t.json')).toBe('t_data');
    expect(normalizeDatasetName('pi.json')).toBe('pi_data');
    expect(normalizeDatasetName('e.json')).toBe('e_data');
    expect(normalizeDatasetName('mean.json')).toBe('mean_data');
    expect(normalizeDatasetName('sin.json')).toBe('sin_data');
    expect(normalizeDatasetName('max.json')).toBe('max_data');
    expect(normalizeDatasetName('rescale.json')).toBe('rescale_data');
  });

  it('binds single-column and multi-column datasets by normalized name with clean chips and dynamic presets', () => {
    const butter = makeDataset('ds-1', 'clip-butter.json', 'butteraugli', {
      primary: [1.0, 1.2],
      qnorm: [1.4, 1.1],
      infNorm: [2.0, 1.8],
    });
    const ssimu2 = makeDataset('ds-2', 'Clip SSIMU2.json', 'ssimu2', {
      primary: [85.0, 88.0],
    });
    const cvvdp = makeDataset('ds-3', 'clip_cvvdp.json', 'cvvdp', {
      primary: [9.1, 9.4],
    });

    const ctx = buildFormulaContext([butter, ssimu2, cvvdp], 24);
    const byName = new Map(ctx.variables.map((v) => [v.name, v]));

    expect(ctx.frameCount).toBe(2);
    expect(byName.get('clip_butter.3norm')?.seriesIndex).not.toBeNull();
    expect(byName.get('clip_butter')?.seriesIndex).toBe(byName.get('clip_butter.3norm')?.seriesIndex);
    expect(byName.get('clip_butter.qnorm')?.seriesIndex).not.toBeNull();
    expect(byName.get('clip_butter.inf')?.seriesIndex).not.toBeNull();
    expect(byName.get('clip_ssimu2')?.seriesIndex).not.toBeNull();
    expect(byName.get('clip_cvvdp')?.seriesIndex).not.toBeNull();

    // Old synthetic aliases are removed.
    expect(byName.has('d1')).toBe(false);
    expect(byName.has('d2')).toBe(false);
    expect(byName.has('norm3')).toBe(false);
    expect(byName.has('qnorm')).toBe(false);
    expect(byName.has('max')).toBe(false);

    const chipNames = ctx.chips.map((chip) => chip.name);
    expect(chipNames).toEqual([
      'clip_butter.3norm',
      'clip_butter.qnorm',
      'clip_butter.inf',
      'clip_ssimu2',
      'clip_cvvdp',
      'frame',
      't',
    ]);

    const presetById = new Map(ctx.presets.map((preset) => [preset.id, preset]));
    expect(ctx.presets.map((preset) => preset.id)).toEqual([
      'inf-norm-spike-limiter',
      'butter-spike-overshoot',
      'rescaled-ssimu2',
      'rescaled-butter',
      'rescaled-cvvdp',
      'normalized-ssimu2-butter-diff',
      'normalized-cvvdp-butter-shift',
      'normalized-ssimu2-cvvdp-shift',
      'zscore-d1',
    ]);
    expect(presetById.get('inf-norm-spike-limiter')?.expression).toBe(
      'clip_butter.3norm + 0.25 * max(0, clip_butter.inf - 2.5)',
    );
    expect(presetById.get('butter-spike-overshoot')?.expression).toBe('clip_butter.inf - clip_butter.3norm');
    expect(presetById.get('rescaled-ssimu2')?.label).toBe('Rescaled SSIMU2 (0-1)');
    expect(presetById.get('rescaled-ssimu2')?.expression).toBe('rescale(clip_ssimu2)');
    expect(presetById.get('rescaled-butter')?.label).toBe('Rescaled Butteraugli (0-1)');
    expect(presetById.get('rescaled-butter')?.expression).toBe('1 - rescale(clip_butter.3norm)');
    expect(presetById.get('rescaled-cvvdp')?.label).toBe('Rescaled CVVDP (0-1)');
    expect(presetById.get('rescaled-cvvdp')?.expression).toBe('rescale(clip_cvvdp)');
    expect(presetById.has('normalized-ssimu2-butter')).toBe(false);
    expect(presetById.get('normalized-ssimu2-butter-diff')?.expression).toBe(
      'rescale(clip_ssimu2) - (1 - rescale(clip_butter.3norm))',
    );
    expect(presetById.get('normalized-cvvdp-butter-shift')?.expression).toBe(
      'rescale(clip_cvvdp) - (1 - rescale(clip_butter.3norm))',
    );
    expect(presetById.get('normalized-ssimu2-cvvdp-shift')?.expression).toBe(
      'rescale(clip_ssimu2) - rescale(clip_cvvdp)',
    );
    expect(presetById.has('delta-same-metric')).toBe(false);
    expect(presetById.has('combined-quality')).toBe(false);
    expect(presetById.has('qnorm-blend')).toBe(false);
    expect(presetById.has('clamped-ssimu2')).toBe(false);
    expect(presetById.has('cvvdp-jod-drop')).toBe(false);
    expect(presetById.has('centered-d1')).toBe(false);
    expect(presetById.get('zscore-d1')?.label).toBe('Z-score (clip_butter.3norm)');
    expect(presetById.get('zscore-d1')?.expression).toBe(
      '(clip_butter.3norm - mean(clip_butter.3norm)) / max(std(clip_butter.3norm), 1e-6)',
    );

    for (const preset of ctx.presets) {
      expect(`${preset.id} ${preset.label} ${preset.description}`).not.toMatch(/av1ate/i);
    }
  });

  it('deduplicates colliding dataset names with _2, _3 suffixes and avoids existing suffixed names', () => {
    const dupA = makeDataset('ds-1', 'clip-a.json', 'ssimu2', { primary: [80] });
    const dupB = makeDataset('ds-2', 'clip_a.json', 'cvvdp', { primary: [9] });
    const dupC = makeDataset('ds-3', 'clip a.json', 'butteraugli', {
      primary: [1.0],
      qnorm: [1.2],
      infNorm: [2.1],
    });
    const explicitTwo = makeDataset('ds-4', 'enc_2.json', 'ssimu2', { primary: [81] });
    const encOne = makeDataset('ds-5', 'enc.json', 'ssimu2', { primary: [82] });
    const encCollide = makeDataset('ds-6', 'enc.json', 'ssimu2', { primary: [83] });

    const ctx = buildFormulaContext([dupA, dupB, dupC, explicitTwo, encOne, encCollide], null);
    const chipNames = ctx.chips.map((chip) => chip.name);

    expect(chipNames).toEqual([
      'clip_a',
      'clip_a_2',
      'clip_a_3.3norm',
      'clip_a_3.qnorm',
      'clip_a_3.inf',
      'enc_2',
      'enc',
      'enc_3',
      'frame',
    ]);
    expect(chipNames).not.toContain('t');
  });

  it('handles partial multi-column and single-column Butteraugli datasets cleanly', () => {
    const partialButter = makeDataset('ds-1', 'partial.json', 'butteraugli', {
      primary: [1.0, 1.1],
      qnorm: [1.3, 1.4],
    });
    const singleColButter = makeDataset('ds-2', 'primary_only.json', 'butteraugli', {
      primary: [0.9, 1.0],
    });

    const ctx = buildFormulaContext([partialButter, singleColButter], 0);
    const byName = new Map(ctx.variables.map((v) => [v.name, v]));

    expect(byName.get('partial.3norm')?.seriesIndex).not.toBeNull();
    expect(byName.get('partial.qnorm')?.seriesIndex).not.toBeNull();
    expect(byName.get('partial.inf')?.seriesIndex).toBeNull();
    expect(byName.get('partial.inf')?.error).toContain('inf-norm');

    expect(byName.get('primary_only')?.seriesIndex).not.toBeNull();
    expect(byName.has('primary_only.3norm')).toBe(false);

    const chipNames = ctx.chips.map((c) => c.name);
    expect(chipNames).toEqual(['partial.3norm', 'partial.qnorm', 'primary_only', 'frame']);
  });

  it('stays within the 128-variable cap for 16 multi-column datasets', () => {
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
      expect(byName.get(`encode_${idx}.3norm`)?.seriesIndex).not.toBeNull();
      expect(byName.get(`encode_${idx}.qnorm`)?.seriesIndex).not.toBeNull();
      expect(byName.get(`encode_${idx}.inf`)?.seriesIndex).not.toBeNull();
      expect(byName.get(`encode_${idx}`)?.seriesIndex).not.toBeNull();
    }
  });

  it('strictly gates metric presets and only shows direct difference for same-metric dataset pairs', () => {
    const ssimu2A = makeDataset('ds-s1', 'encode_a.json', 'ssimu2', { primary: [84, 86] });
    const ssimu2B = makeDataset('ds-s2', 'encode_b.json', 'ssimu2', { primary: [82, 85] });
    const cvvdpOnly = makeDataset('ds-c1', 'clip_cvvdp.json', 'cvvdp', { primary: [8.8, 9.2] });
    const butterNoCols = makeDataset('ds-b1', 'butter_3norm_only.json', 'butteraugli', { primary: [1.1, 1.3] });

    const ssimu2OnlyCtx = buildFormulaContext([ssimu2A], 24);
    expect(ssimu2OnlyCtx.presets.map((preset) => preset.id)).toEqual(['rescaled-ssimu2', 'zscore-d1']);
    expect(ssimu2OnlyCtx.presets[0].expression).toBe('rescale(encode_a)');

    const cvvdpOnlyCtx = buildFormulaContext([cvvdpOnly], 24);
    expect(cvvdpOnlyCtx.presets.map((preset) => preset.id)).toEqual(['rescaled-cvvdp', 'zscore-d1']);
    expect(cvvdpOnlyCtx.presets[0].expression).toBe('rescale(clip_cvvdp)');

    const singleColButterCtx = buildFormulaContext([butterNoCols], 24);
    expect(singleColButterCtx.presets.map((preset) => preset.id)).toEqual(['rescaled-butter', 'zscore-d1']);
    expect(singleColButterCtx.presets[0].expression).toBe('1 - rescale(butter_3norm_only)');

    const mixedNoSameMetricCtx = buildFormulaContext([ssimu2A, cvvdpOnly], 24);
    expect(mixedNoSameMetricCtx.presets.map((preset) => preset.id)).toEqual([
      'rescaled-ssimu2',
      'rescaled-cvvdp',
      'normalized-ssimu2-cvvdp-shift',
      'zscore-d1',
    ]);

    const cvvdpButterCtx = buildFormulaContext([cvvdpOnly, butterNoCols], 24);
    expect(cvvdpButterCtx.presets.map((preset) => preset.id)).toEqual([
      'rescaled-butter',
      'rescaled-cvvdp',
      'normalized-cvvdp-butter-shift',
      'zscore-d1',
    ]);

    const ssimu2ButterCtx = buildFormulaContext([ssimu2A, butterNoCols], 24);
    expect(ssimu2ButterCtx.presets.map((preset) => preset.id)).toEqual([
      'rescaled-ssimu2',
      'rescaled-butter',
      'normalized-ssimu2-butter-diff',
      'zscore-d1',
    ]);

    const sameMetricPairCtx = buildFormulaContext([cvvdpOnly, ssimu2A, ssimu2B], 24);
    const deltaPreset = sameMetricPairCtx.presets.find((preset) => preset.id === 'delta-same-metric');
    expect(deltaPreset).toBeDefined();
    expect(deltaPreset?.expression).toBe('encode_a - encode_b');
    expect(deltaPreset?.description).toBe('Frame-by-frame delta between two encodes');
  });
});
