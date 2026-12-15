import type { WorkspaceDataset } from './types';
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

const VALID_IDENT_RE = /^[a-z_][a-z0-9_]*$/;
const POSITIONAL_RE = /^d[1-9][0-9]*$/;

export function sanitizeDatasetAlias(name: string): string | null {
  const withoutExt = name.replace(/\.json$/i, '');
  const normalized = withoutExt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!VALID_IDENT_RE.test(normalized)) {
    return null;
  }

  if (RESERVED_NAMES.has(normalized) || POSITIONAL_RE.test(normalized)) {
    return null;
  }

  return normalized;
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

  const ssimu2Entries: Array<{ pos: string; ds: WorkspaceDataset }> = [];
  const cvvdpEntries: Array<{ pos: string; ds: WorkspaceDataset }> = [];
  const butterEntries: Array<{ pos: string; ds: WorkspaceDataset }> = [];

  for (let idx = 0; idx < datasets.length; idx += 1) {
    const ds = datasets[idx];
    const pos = `d${idx + 1}`;

    if (ds.metric === 'ssimu2') {
      ssimu2Entries.push({ pos, ds });
    } else if (ds.metric === 'cvvdp') {
      cvvdpEntries.push({ pos, ds });
    } else if (ds.metric === 'butteraugli') {
      butterEntries.push({ pos, ds });
    }

    addSeriesVar(pos, ds.primary);

    if (ds.metric === 'butteraugli') {
      addSeriesVar(`${pos}.3norm`, ds.primary);
      addSeriesVar(`${pos}.norm3`, ds.primary);
    }

    if (ds.qnorm !== null) {
      addSeriesVar(`${pos}.qnorm`, ds.qnorm);
    } else {
      addVar(`${pos}.qnorm`, null, `dataset ${pos} does not have a qnorm column`);
    }

    if (ds.infNorm !== null) {
      addSeriesVar(`${pos}.inf`, ds.infNorm);
      addSeriesVar(`${pos}.max`, ds.infNorm);
    } else {
      const infErr = `dataset ${pos} does not have an inf-norm column`;
      addVar(`${pos}.inf`, null, infErr);
      addVar(`${pos}.max`, null, infErr);
    }
  }

  if (ssimu2Entries.length === 1) {
    addSeriesVar('ssimu2', ssimu2Entries[0].ds.primary);
  } else if (ssimu2Entries.length > 1) {
    const posList = ssimu2Entries.map((entry) => entry.pos).join(', ');
    addVar(
      'ssimu2',
      null,
      `variable 'ssimu2' is ambiguous (${ssimu2Entries.length} SSIMU2 datasets loaded) - use ${posList}`,
    );
  }

  if (cvvdpEntries.length === 1) {
    addSeriesVar('cvvdp', cvvdpEntries[0].ds.primary);
  } else if (cvvdpEntries.length > 1) {
    const posList = cvvdpEntries.map((entry) => entry.pos).join(', ');
    addVar(
      'cvvdp',
      null,
      `variable 'cvvdp' is ambiguous (${cvvdpEntries.length} CVVDP datasets loaded) - use ${posList}`,
    );
  }

  if (butterEntries.length === 1) {
    const ds = butterEntries[0].ds;
    addSeriesVar('butter', ds.primary);
    addSeriesVar('butter3', ds.primary);
    addSeriesVar('norm3', ds.primary);
    addSeriesVar('butter.norm3', ds.primary);

    if (ds.qnorm !== null) {
      addSeriesVar('butter_q', ds.qnorm);
      addSeriesVar('qnorm', ds.qnorm);
      addSeriesVar('butter.qnorm', ds.qnorm);
    } else {
      const qErr = `dataset ${butterEntries[0].pos} does not have a qnorm column`;
      addVar('butter_q', null, qErr);
      addVar('qnorm', null, qErr);
      addVar('butter.qnorm', null, qErr);
    }

    if (ds.infNorm !== null) {
      addSeriesVar('butter_inf', ds.infNorm);
      addSeriesVar('max', ds.infNorm);
      addSeriesVar('butter.inf', ds.infNorm);
      addSeriesVar('butter.max', ds.infNorm);
    } else {
      const infErr = `dataset ${butterEntries[0].pos} does not have an inf-norm column`;
      addVar('butter_inf', null, infErr);
      addVar('max', null, infErr);
      addVar('butter.inf', null, infErr);
      addVar('butter.max', null, infErr);
    }
  } else if (butterEntries.length > 1) {
    const posList = butterEntries.map((entry) => entry.pos).join(', ');
    const butterAliases = [
      'butter',
      'butter3',
      'norm3',
      'butter.norm3',
      'butter_q',
      'qnorm',
      'butter.qnorm',
      'butter_inf',
      'max',
      'butter.inf',
      'butter.max',
    ];
    for (const alias of butterAliases) {
      addVar(
        alias,
        null,
        `variable '${alias}' is ambiguous (${butterEntries.length} Butteraugli datasets loaded) - use ${posList}`,
      );
    }
  }

  const aliasCounts = new Map<string, number>();
  const sanitizedAliases = datasets.map((ds) => sanitizeDatasetAlias(ds.name));
  for (const alias of sanitizedAliases) {
    if (alias !== null) {
      aliasCounts.set(alias, (aliasCounts.get(alias) ?? 0) + 1);
    }
  }

  for (let idx = 0; idx < datasets.length; idx += 1) {
    if (variables.length >= MAX_FORMULA_VARIABLES) {
      break;
    }

    const alias = sanitizedAliases[idx];
    if (alias === null || aliasCounts.get(alias) !== 1 || registeredNames.has(alias)) {
      continue;
    }

    const ds = datasets[idx];
    addSeriesVar(alias, ds.primary);
    if (ds.qnorm !== null) {
      addSeriesVar(`${alias}.qnorm`, ds.qnorm);
    }
    if (ds.infNorm !== null) {
      addSeriesVar(`${alias}.inf`, ds.infNorm);
      addSeriesVar(`${alias}.max`, ds.infNorm);
    }
  }

  const chips = buildVariableChips(datasets, ssimu2Entries, cvvdpEntries, butterEntries, fps);
  const presets = buildFormulaPresets(datasets, ssimu2Entries, butterEntries);

  return {
    frameCount,
    seriesArrays,
    variables,
    chips,
    presets,
  };
}

function buildVariableChips(
  datasets: readonly WorkspaceDataset[],
  ssimu2Entries: ReadonlyArray<{ pos: string; ds: WorkspaceDataset }>,
  cvvdpEntries: ReadonlyArray<{ pos: string; ds: WorkspaceDataset }>,
  butterEntries: ReadonlyArray<{ pos: string; ds: WorkspaceDataset }>,
  fps: number | null,
): FormulaVariableChip[] {
  const chips: FormulaVariableChip[] = [];

  if (ssimu2Entries.length === 1) {
    chips.push({
      name: 'ssimu2',
      description: ssimu2Entries[0].ds.name,
      color: ssimu2Entries[0].ds.color,
      group: 'semantic',
    });
  }

  if (cvvdpEntries.length === 1) {
    chips.push({
      name: 'cvvdp',
      description: cvvdpEntries[0].ds.name,
      color: cvvdpEntries[0].ds.color,
      group: 'semantic',
    });
  }

  if (butterEntries.length === 1) {
    const ds = butterEntries[0].ds;
    chips.push({
      name: 'norm3',
      description: `${ds.name} (3-norm)`,
      color: ds.color,
      group: 'semantic',
    });
    if (ds.qnorm !== null) {
      chips.push({
        name: 'qnorm',
        description: `${ds.name} (Q-norm)`,
        color: ds.color,
        group: 'semantic',
      });
    }
    if (ds.infNorm !== null) {
      chips.push({
        name: 'max',
        description: `${ds.name} (Inf-norm)`,
        color: ds.color,
        group: 'semantic',
      });
    }
  }

  for (let idx = 0; idx < datasets.length; idx += 1) {
    const ds = datasets[idx];
    const pos = `d${idx + 1}`;
    chips.push({
      name: pos,
      description: ds.name,
      color: ds.color,
      group: 'dataset',
    });
    if (ds.qnorm !== null) {
      chips.push({
        name: `${pos}.qnorm`,
        description: `${ds.name} (Q-norm)`,
        color: ds.color,
        group: 'dataset',
      });
    }
    if (ds.infNorm !== null) {
      chips.push({
        name: `${pos}.inf`,
        description: `${ds.name} (Inf-norm)`,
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

function buildFormulaPresets(
  datasets: readonly WorkspaceDataset[],
  ssimu2Entries: ReadonlyArray<{ pos: string; ds: WorkspaceDataset }>,
  butterEntries: ReadonlyArray<{ pos: string; ds: WorkspaceDataset }>,
): FormulaPreset[] {
  const presets: FormulaPreset[] = [];

  if (butterEntries.length === 1) {
    const ds = butterEntries[0].ds;
    if (ds.infNorm !== null) {
      presets.push({
        id: 'inf-norm-spike-limiter',
        label: 'Inf-norm spike limiter',
        expression: 'norm3 + 0.25 * max(0, max - 2.5)',
        description: 'Soft penalty on Butteraugli inf-norm spikes above 2.5',
      });
      presets.push({
        id: 'butter-spike-overshoot',
        label: 'Peak spike overshoot',
        expression: 'max - norm3',
        description: 'Gap between worst-pixel inf-norm and frame 3-norm',
      });
    }
    if (ds.qnorm !== null) {
      presets.push({
        id: 'qnorm-blend',
        label: 'Q-norm blend',
        expression: 'max(norm3, qnorm * 0.85)',
        description: 'Blends Butteraugli 3-norm with scaled Q-norm',
      });
    }
  }

  if (ssimu2Entries.length === 1 && butterEntries.length === 1) {
    presets.push({
      id: 'combined-quality',
      label: 'SSIMU2 + Butteraugli composite',
      expression: 'ssimu2 - 10 * norm3',
      description: 'SSIMU2 score penalized by Butteraugli 3-norm',
    });
  }

  if (ssimu2Entries.length === 1) {
    presets.push({
      id: 'clamped-ssimu2',
      label: 'Clamped SSIMU2 (0-100)',
      expression: 'clamp(ssimu2, 0, 100)',
      description: 'Clamps negative SSIMU2 drops to a 0-100 quality range',
    });
  }

  if (datasets.length >= 2) {
    presets.push({
      id: 'delta-d1-d2',
      label: 'Delta (d1 - d2)',
      expression: 'd1 - d2',
      description: 'Frame-by-frame difference between d1 and d2',
    });
  }

  if (datasets.length >= 1) {
    presets.push({
      id: 'centered-d1',
      label: 'Centered (d1 - mean)',
      expression: 'd1 - mean(d1)',
      description: 'Deviation from series mean',
    });
    presets.push({
      id: 'zscore-d1',
      label: 'Z-score',
      expression: '(d1 - mean(d1)) / std(d1)',
      description: 'Standardized Z-score of d1',
    });
  }

  return presets;
}
