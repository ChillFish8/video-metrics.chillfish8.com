import { describe, expect, it } from 'vitest';

import {
  applyAutocompleteCompletion,
  findIdentifierTokenAtCursor,
  getAutocompleteSuggestions,
} from './formulaAutocomplete';
import { buildFormulaContext } from './formulaVars';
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
  const primary = new Float64Array(opts?.primary ?? [1.0, 2.0]);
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
    color: opts?.color ?? '#a78bfa',
    report: {} as AnalyticsReport,
    outlierSigma: 3.5,
  };
}

describe('formulaAutocomplete', () => {
  it('extracts identifier tokens at cursor including dotted dataset columns and ignores numbers', () => {
    expect(findIdentifierTokenAtCursor('max(butter.3', 12)).toEqual({
      text: 'butter.3',
      start: 4,
      end: 12,
    });
    expect(findIdentifierTokenAtCursor('butter.3norm + 1', 8)).toEqual({
      text: 'butter.3',
      start: 0,
      end: 12,
    });
    expect(findIdentifierTokenAtCursor('1 + ', 4)).toBeNull();
    expect(findIdentifierTokenAtCursor('123.45', 6)).toBeNull();
    expect(findIdentifierTokenAtCursor('0.5', 3)).toBeNull();
  });

  it('ranks variable, function, and constant candidates and excludes error-only variables', () => {
    const butter = makeDataset('ds-1', 'butter.json', 'butteraugli', {
      primary: [1.0, 1.2],
      qnorm: [1.3, 1.4],
    });
    const ssimu2 = makeDataset('ds-2', 'ssimu2.json', 'ssimu2', {
      primary: [85, 86],
    });
    const ctx = buildFormulaContext([butter, ssimu2], 24);

    const butterMatches = getAutocompleteSuggestions('but', 3, ctx);
    expect(butterMatches).not.toBeNull();
    const names = butterMatches!.candidates.map((candidate) => candidate.name);
    expect(names).toContain('butter.3norm');
    expect(names).toContain('butter.qnorm');
    expect(names).not.toContain('butter.inf');
    expect(butterMatches!.candidates[0].kind).toBe('var');

    const fnMatches = getAutocompleteSuggestions('cl', 2, ctx);
    expect(fnMatches).not.toBeNull();
    expect(fnMatches!.candidates[0]).toMatchObject({
      name: 'clamp',
      kind: 'fn',
      detail: 'clamp(x, lo, hi)',
    });

    const rescaleMatches = getAutocompleteSuggestions('res', 3, ctx);
    expect(rescaleMatches).not.toBeNull();
    expect(rescaleMatches!.candidates[0]).toMatchObject({
      name: 'rescale',
      kind: 'fn',
      detail: 'rescale(x) or rescale(x, lo, hi)',
    });
    expect(applyAutocompleteCompletion('res', rescaleMatches!.token, rescaleMatches!.candidates[0])).toEqual({
      value: 'rescale()',
      cursor: 8,
    });

    const constMatches = getAutocompleteSuggestions('pi', 2, ctx);
    expect(constMatches).toBeNull();

    const pMatches = getAutocompleteSuggestions('p', 1, ctx, 12);
    expect(pMatches).not.toBeNull();
    const pNames = pMatches!.candidates.map((candidate) => candidate.name);
    expect(pNames).toContain('p1');
    expect(pNames).toContain('p95');
    expect(pNames).toContain('pow');
    expect(pNames).toContain('pi');
  });

  it('hides suggestions when there is only an exact sole match already complete', () => {
    const ssimu2 = makeDataset('ds-1', 'ssimu2.json', 'ssimu2', { primary: [85, 86] });
    const ctx = buildFormulaContext([ssimu2], 24);

    expect(getAutocompleteSuggestions('ssimu2', 6, ctx)).toBeNull();
    expect(getAutocompleteSuggestions('clamp', 5, ctx)).toBeNull();
    expect(getAutocompleteSuggestions('max', 3, ctx)).not.toBeNull();
  });

  it('inserts variables directly and inserts parentheses with centered caret for functions unless ( already follows', () => {
    const varToken = { text: 'but', start: 4, end: 7 };
    const varApplied = applyAutocompleteCompletion('1 + but + 2', varToken, {
      name: 'butter.3norm',
      kind: 'var',
      detail: 'butter.json (3-norm)',
    });
    expect(varApplied).toEqual({
      value: '1 + butter.3norm + 2',
      cursor: 16,
    });

    const fnToken = { text: 'cla', start: 0, end: 3 };
    const fnApplied = applyAutocompleteCompletion('cla', fnToken, {
      name: 'clamp',
      kind: 'fn',
      detail: 'clamp(x, lo, hi)',
    });
    expect(fnApplied).toEqual({
      value: 'clamp()',
      cursor: 6,
    });

    const existingParenToken = { text: 'ma', start: 0, end: 2 };
    const existingParenApplied = applyAutocompleteCompletion('ma(a, b)', existingParenToken, {
      name: 'max',
      kind: 'fn',
      detail: 'max(a, b)',
    });
    expect(existingParenApplied).toEqual({
      value: 'max(a, b)',
      cursor: 3,
    });
  });
});
