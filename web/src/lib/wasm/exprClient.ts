import { getWasm } from './loader';

export interface FormulaVariableInput {
  name: string;
  seriesIndex: number | null;
  error: string | null;
}

export interface FormulaEvalRequest {
  source: string;
  frameCount: number;
  frameOffset?: number;
  fps?: number | null;
  variables: readonly FormulaVariableInput[];
  seriesArrays: readonly Float64Array[];
}

export interface FormulaStats {
  frameCount: number;
  finiteCount: number;
  missingCount: number;
  mean: number;
  std: number;
  min: number;
  max: number;
  p1: number;
  p5: number;
  median: number;
  p95: number;
}

export interface FormulaError {
  message: string;
  start: number;
  end: number;
}

export interface FormulaEvalSuccess {
  ok: true;
  values: Float64Array;
  stats: FormulaStats;
  warning: string | null;
}

export interface FormulaEvalFailure {
  ok: false;
  error: FormulaError;
}

export type FormulaEvalResult = FormulaEvalSuccess | FormulaEvalFailure;

function normalizeError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }

  if (typeof error === 'string') {
    return new Error(error);
  }

  return new Error(String(error));
}

export function evaluateFormula(request: FormulaEvalRequest): FormulaEvalResult {
  const meta = {
    frameCount: request.frameCount,
    frameOffset: request.frameOffset ?? 0,
    fps: request.fps ?? null,
    variables: request.variables.map((entry) => ({
      name: entry.name,
      seriesIndex: entry.seriesIndex,
      error: entry.error,
    })),
  };

  try {
    return getWasm().evaluate_formula(request.source, meta, Array.from(request.seriesArrays)) as FormulaEvalResult;
  } catch (error: unknown) {
    throw normalizeError(error);
  }
}
