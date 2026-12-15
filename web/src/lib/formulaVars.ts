import type { MetricKind, WorkspaceDataset } from './types';
import type { FormulaVariableInput } from './wasm/exprClient';

export const MAX_FORMULA_VARIABLES = 128;

export interface FormulaVariableChip {
  name: string;
  description: string;
  color?: string;
  group: 'semantic' | 'dataset' | 'timeline';
}

export interface FormulaPreset {
  id: string;
  label: string;
  expression: string;
  description: string;
}

export interface FormulaContext {
  frameCount: number;
  seriesArrays: Float64Array[];
  variables: FormulaVariableInput[];
  chips: FormulaVariableChip[];
  presets: FormulaPreset[];
}

interface ResolvedDatasetEntry {
  varName: string;
  primaryExpr: string;
  isMultiColumn: boolean;
  ds: WorkspaceDataset;
}

const RESERVED_NAMES = new Set([
  'pi',
  'e',
  'tau',
  'frame',
  'i',
  't',
  'if',
  'min',
  'max',
  'clamp',
  'rescale',
  'pow',
  'sqrt',
  'abs',
  'ln',
  'log',
  'log10',
  'log2',
  'exp',
  'floor',
  'ceil',
  'round',
  'trunc',
  'sin',
  'cos',
  'tan',
  'sign',
  'mean',
  'median',
  'std',
  'min_all',
  'max_all',
  'p1',
  'p5',
  'p95',
  'p99',
]);

export function normalizeDatasetName(name: string): string {
  const withoutExt = name.replace(/\.json$/i, '');
  let normalized = withoutExt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (normalized.length === 0) {
    normalized = 'dataset';
  }

  if (/^[0-9]/.test(normalized)) {
    normalized = `_${normalized}`;
  }

  if (RESERVED_NAMES.has(normalized)) {
    normalized = `${normalized}_data`;
  }

  return normalized;
}

function resolveDatasetEntries(datasets: readonly WorkspaceDataset[]): ResolvedDatasetEntry[] {
  const usedNames = new Set<string>();
  const entries: ResolvedDatasetEntry[] = [];

  for (const ds of datasets) {
    const baseName = normalizeDatasetName(ds.name);
    let candidate = baseName;
    let suffix = 2;

    while (usedNames.has(candidate)) {
      candidate = `${baseName}_${suffix}`;
      suffix += 1;
    }

    usedNames.add(candidate);
    const isMultiColumn = ds.qnorm !== null || ds.infNorm !== null;
    const primaryExpr = isMultiColumn ? `${candidate}.3norm` : candidate;

    entries.push({
      varName: candidate,
      primaryExpr,
      isMultiColumn,
      ds,
    });
  }

  return entries;
}

export function buildFormulaContext(datasets: readonly WorkspaceDataset[], fps: number | null): FormulaContext {
  const frameCount = datasets.length > 0 ? datasets[0].frameCount : 0;
  const seriesArrays: Float64Array[] = [];
  const seriesMap = new Map<Float64Array, number>();
  const variables: FormulaVariableInput[] = [];
  const registeredNames = new Set<string>();

  const registerSeries = (arr: Float64Array): number => {
    const existing = seriesMap.get(arr);
    if (existing !== undefined) {
      return existing;
    }

    const index = seriesArrays.length;
    seriesArrays.push(arr);
    seriesMap.set(arr, index);
    return index;
  };

  const addVar = (name: string, seriesIndex: number | null, error: string | null): void => {
    if (variables.length >= MAX_FORMULA_VARIABLES || registeredNames.has(name)) {
      return;
    }

    registeredNames.add(name);
    variables.push({ name, seriesIndex, error });
  };

  const addSeriesVar = (name: string, arr: Float64Array): void => {
    if (variables.length >= MAX_FORMULA_VARIABLES || registeredNames.has(name)) {
      return;
    }

    const index = registerSeries(arr);
    addVar(name, index, null);
  };

  const entries = resolveDatasetEntries(datasets);

  for (const entry of entries) {
    const { varName, isMultiColumn, ds } = entry;

    if (isMultiColumn) {
      addSeriesVar(`${varName}.3norm`, ds.primary);

      if (ds.qnorm !== null) {
        addSeriesVar(`${varName}.qnorm`, ds.qnorm);
      } else {
        addVar(`${varName}.qnorm`, null, `dataset '${varName}' does not have a qnorm column`);
      }

      if (ds.infNorm !== null) {
        addSeriesVar(`${varName}.inf`, ds.infNorm);
      } else {
        addVar(`${varName}.inf`, null, `dataset '${varName}' does not have an inf-norm column`);
      }

      addSeriesVar(varName, ds.primary);
    } else {
      addSeriesVar(varName, ds.primary);
    }
  }

  const chips = buildVariableChips(entries, fps);
  const presets = buildFormulaPresets(entries);

  return {
    frameCount,
    seriesArrays,
    variables,
    chips,
    presets,
  };
}

function buildVariableChips(entries: readonly ResolvedDatasetEntry[], fps: number | null): FormulaVariableChip[] {
  const chips: FormulaVariableChip[] = [];

  for (const entry of entries) {
    const { varName, isMultiColumn, ds } = entry;

    if (isMultiColumn) {
      chips.push({
        name: `${varName}.3norm`,
        description: `${ds.name} (3-norm)`,
        color: ds.color,
        group: 'dataset',
      });

      if (ds.qnorm !== null) {
        chips.push({
          name: `${varName}.qnorm`,
          description: `${ds.name} (Q-norm)`,
          color: ds.color,
          group: 'dataset',
        });
      }

      if (ds.infNorm !== null) {
        chips.push({
          name: `${varName}.inf`,
          description: `${ds.name} (Inf-norm)`,
          color: ds.color,
          group: 'dataset',
        });
      }
    } else {
      chips.push({
        name: varName,
        description: ds.name,
        color: ds.color,
        group: 'dataset',
      });
    }
  }

  chips.push({
    name: 'frame',
    description: 'Frame index (with offset)',
    group: 'timeline',
  });

  if (fps !== null && Number.isFinite(fps) && fps > 0) {
    chips.push({
      name: 't',
      description: 'Timestamp in seconds',
      group: 'timeline',
    });
  }

  return chips;
}

function findSameMetricPair(
  entries: readonly ResolvedDatasetEntry[],
): [ResolvedDatasetEntry, ResolvedDatasetEntry] | null {
  const firstByMetric = new Map<MetricKind, ResolvedDatasetEntry>();
  for (const entry of entries) {
    const previous = firstByMetric.get(entry.ds.metric);
    if (previous !== undefined) {
      return [previous, entry];
    }

    firstByMetric.set(entry.ds.metric, entry);
  }

  return null;
}

function buildFormulaPresets(entries: readonly ResolvedDatasetEntry[]): FormulaPreset[] {
  const presets: FormulaPreset[] = [];
  const ssimu2Entries = entries.filter((entry) => entry.ds.metric === 'ssimu2');
  const butterEntries = entries.filter((entry) => entry.ds.metric === 'butteraugli');
  const cvvdpEntries = entries.filter((entry) => entry.ds.metric === 'cvvdp');

  const butterWithInf = butterEntries.find((entry) => entry.isMultiColumn && entry.ds.infNorm !== null);
  if (butterWithInf !== undefined) {
    const primary = butterWithInf.primaryExpr;
    const inf = `${butterWithInf.varName}.inf`;
    presets.push({
      id: 'inf-norm-spike-limiter',
      label: 'Inf-norm spike limiter',
      expression: `${primary} + 0.25 * max(0, ${inf} - 2.5)`,
      description: 'Soft penalty on Butteraugli inf-norm spikes above 2.5',
    });
    presets.push({
      id: 'butter-spike-overshoot',
      label: 'Peak spike overshoot',
      expression: `${inf} - ${primary}`,
      description: 'Gap between worst-pixel inf-norm and frame 3-norm',
    });
  }

  const butterWithQnorm = butterEntries.find((entry) => entry.isMultiColumn && entry.ds.qnorm !== null);
  if (butterWithQnorm !== undefined) {
    const primary = butterWithQnorm.primaryExpr;
    const qnorm = `${butterWithQnorm.varName}.qnorm`;
    presets.push({
      id: 'qnorm-blend',
      label: 'Q-norm blend',
      expression: `max(${primary}, ${qnorm} * 0.85)`,
      description: 'Blends Butteraugli 3-norm with scaled Q-norm',
    });
  }

  if (ssimu2Entries.length >= 1 && butterEntries.length >= 1) {
    const ssimu2 = ssimu2Entries[0].primaryExpr;
    const butter = butterEntries[0].primaryExpr;
    presets.push({
      id: 'normalized-ssimu2-butter',
      label: 'Normalized SSIMU2 vs Butteraugli (0-1)',
      expression: `0.5 * rescale(${ssimu2}) + 0.5 * (1 - rescale(${butter}))`,
      description: 'Auto-normalized 0-1 quality blend of SSIMU2 and inverted Butteraugli',
    });
    presets.push({
      id: 'combined-quality',
      label: 'SSIMU2 + Butteraugli composite',
      expression: `0.5 * clamp(${ssimu2}, 0, 100) + 0.5 * clamp(100 - ${butter} * 20, 0, 100)`,
      description: 'Normalized 0-100 quality blend of SSIMU2 and inverted Butteraugli 3-norm',
    });
  }

  if (cvvdpEntries.length >= 1 && butterEntries.length >= 1) {
    const cvvdp = cvvdpEntries[0].primaryExpr;
    const butter = butterEntries[0].primaryExpr;
    presets.push({
      id: 'normalized-cvvdp-butter-shift',
      label: 'Normalized CVVDP vs Butteraugli shift',
      expression: `rescale(${cvvdp}) - (1 - rescale(${butter}))`,
      description: 'Relative 0-1 shift between CVVDP and inverted Butteraugli',
    });
  }

  if (ssimu2Entries.length >= 1 && cvvdpEntries.length >= 1) {
    const ssimu2 = ssimu2Entries[0].primaryExpr;
    const cvvdp = cvvdpEntries[0].primaryExpr;
    presets.push({
      id: 'normalized-ssimu2-cvvdp-shift',
      label: 'Normalized SSIMU2 vs CVVDP shift',
      expression: `rescale(${ssimu2}) - rescale(${cvvdp})`,
      description: 'Relative 0-1 shift between normalized SSIMU2 and CVVDP',
    });
  }

  if (ssimu2Entries.length >= 1) {
    const ssimu2 = ssimu2Entries[0].primaryExpr;
    presets.push({
      id: 'clamped-ssimu2',
      label: 'Clamped SSIMU2 (0-100)',
      expression: `clamp(${ssimu2}, 0, 100)`,
      description: 'Clamps negative SSIMU2 drops to a 0-100 quality range',
    });
  }

  if (cvvdpEntries.length >= 1) {
    const cvvdp = cvvdpEntries[0].primaryExpr;
    presets.push({
      id: 'cvvdp-jod-drop',
      label: 'CVVDP JOD drop',
      expression: `max(0, 10 - ${cvvdp})`,
      description: 'Visual quality loss below 10 JOD reference',
    });
  }

  const sameMetricPair = findSameMetricPair(entries);
  if (sameMetricPair !== null) {
    const first = sameMetricPair[0].primaryExpr;
    const second = sameMetricPair[1].primaryExpr;
    presets.push({
      id: 'delta-same-metric',
      label: `Difference (${first} - ${second})`,
      expression: `${first} - ${second}`,
      description: `Frame-by-frame difference between ${first} and ${second}`,
    });
  }

  if (entries.length >= 1) {
    const first = entries[0].primaryExpr;
    presets.push({
      id: 'centered-d1',
      label: `Centered (${first} - mean)`,
      expression: `${first} - mean(${first})`,
      description: 'Deviation from series mean',
    });
    presets.push({
      id: 'zscore-d1',
      label: 'Z-score',
      expression: `(${first} - mean(${first})) / max(std(${first}), 1e-6)`,
      description: `Standardized Z-score of ${first}`,
    });
  }

  return presets;
}
