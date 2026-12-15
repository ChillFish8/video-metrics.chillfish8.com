import type { FormulaExpression } from '../types';
import { getWasm, isWasmReady } from './loader';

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

export function evaluateFormulaExpressions(input: {
  expressions: readonly FormulaExpression[];
  frameCount: number;
  frameOffset: number;
  fps: number | null;
  variables: readonly FormulaVariableInput[];
  seriesArrays: readonly Float64Array[];
}): Map<string, FormulaEvalResult | null> {
  const results = new Map<string, FormulaEvalResult | null>();
  const wasmReady = isWasmReady();

  for (const expr of input.expressions) {
    if (expr.expression.trim().length === 0) {
      results.set(expr.id, null);
      continue;
    }

    if (!wasmReady) {
      results.set(expr.id, {
        ok: false,
        error: {
          message: 'Expression engine is still initializing',
          start: 0,
          end: 0,
        },
      });
      continue;
    }

    try {
      const result = evaluateFormula({
        source: expr.expression,
        frameCount: input.frameCount,
        frameOffset: input.frameOffset,
        fps: input.fps,
        variables: input.variables,
        seriesArrays: input.seriesArrays,
      });
      results.set(expr.id, result);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Formula evaluation failed';
      results.set(expr.id, {
        ok: false,
        error: { message, start: 0, end: 0 },
      });
    }
  }

  return results;
}
