import type { FormulaContext } from './formulaVars';

export type AutocompleteKind = 'var' | 'fn' | 'const';

export interface AutocompleteCandidate {
  name: string;
  kind: AutocompleteKind;
  detail: string;
  color?: string;
}

export interface AutocompleteToken {
  text: string;
  start: number;
  end: number;
}

export interface AutocompleteResult {
  token: AutocompleteToken;
  candidates: AutocompleteCandidate[];
}

export interface AppliedCompletion {
  value: string;
  cursor: number;
}

const IDENT_CHAR_RE = /[a-zA-Z0-9_.]/;
const IDENT_PREFIX_RE = /^[a-zA-Z_][a-zA-Z0-9_.]*$/;

const KIND_ORDER: Record<AutocompleteKind, number> = {
  var: 0,
  fn: 1,
  const: 2,
};

const BUILTIN_FUNCTIONS: readonly AutocompleteCandidate[] = [
  { name: 'min', kind: 'fn', detail: 'min(a, b)' },
  { name: 'max', kind: 'fn', detail: 'max(a, b)' },
  { name: 'clamp', kind: 'fn', detail: 'clamp(x, lo, hi)' },
  { name: 'rescale', kind: 'fn', detail: 'rescale(x) or rescale(x, lo, hi)' },
  { name: 'abs', kind: 'fn', detail: 'abs(x)' },
  { name: 'sqrt', kind: 'fn', detail: 'sqrt(x)' },
  { name: 'ln', kind: 'fn', detail: 'ln(x)' },
  { name: 'log', kind: 'fn', detail: 'log(x)' },
  { name: 'log10', kind: 'fn', detail: 'log10(x)' },
  { name: 'log2', kind: 'fn', detail: 'log2(x)' },
  { name: 'exp', kind: 'fn', detail: 'exp(x)' },
  { name: 'pow', kind: 'fn', detail: 'pow(x, y)' },
  { name: 'floor', kind: 'fn', detail: 'floor(x)' },
  { name: 'ceil', kind: 'fn', detail: 'ceil(x)' },
  { name: 'round', kind: 'fn', detail: 'round(x)' },
  { name: 'trunc', kind: 'fn', detail: 'trunc(x)' },
  { name: 'sin', kind: 'fn', detail: 'sin(x)' },
  { name: 'cos', kind: 'fn', detail: 'cos(x)' },
  { name: 'tan', kind: 'fn', detail: 'tan(x)' },
  { name: 'sign', kind: 'fn', detail: 'sign(x)' },
  { name: 'if', kind: 'fn', detail: 'if(cond, then, else)' },
  { name: 'mean', kind: 'fn', detail: 'mean(x)' },
  { name: 'median', kind: 'fn', detail: 'median(x)' },
  { name: 'std', kind: 'fn', detail: 'std(x)' },
  { name: 'p1', kind: 'fn', detail: 'p1(x)' },
  { name: 'p5', kind: 'fn', detail: 'p5(x)' },
  { name: 'p95', kind: 'fn', detail: 'p95(x)' },
  { name: 'p99', kind: 'fn', detail: 'p99(x)' },
  { name: 'min_all', kind: 'fn', detail: 'min_all(x)' },
  { name: 'max_all', kind: 'fn', detail: 'max_all(x)' },
];

const BUILTIN_CONSTANTS: readonly AutocompleteCandidate[] = [
  { name: 'pi', kind: 'const', detail: '3.14159...' },
  { name: 'e', kind: 'const', detail: '2.71828...' },
  { name: 'tau', kind: 'const', detail: '6.28318...' },
];

export function findIdentifierTokenAtCursor(input: string, cursor: number): AutocompleteToken | null {
  const clampedCursor = Math.max(0, Math.min(cursor, input.length));
  let start = clampedCursor;
  while (start > 0 && IDENT_CHAR_RE.test(input[start - 1])) {
    start -= 1;
  }

  let end = clampedCursor;
  while (end < input.length && IDENT_CHAR_RE.test(input[end])) {
    end += 1;
  }

  const prefix = input.slice(start, clampedCursor);
  if (prefix.length === 0 || !IDENT_PREFIX_RE.test(prefix)) {
    return null;
  }

  return { text: prefix, start, end };
}

export function buildAutocompleteCandidates(formulaContext: FormulaContext): AutocompleteCandidate[] {
  const candidates: AutocompleteCandidate[] = [];
  const seen = new Set<string>();

  for (const chip of formulaContext.chips) {
    if (seen.has(chip.name)) {
      continue;
    }

    seen.add(chip.name);
    candidates.push({
      name: chip.name,
      kind: 'var',
      detail: chip.description,
      color: chip.color,
    });
  }

  for (const variable of formulaContext.variables) {
    if (variable.seriesIndex === null || variable.error !== null || seen.has(variable.name)) {
      continue;
    }

    seen.add(variable.name);
    candidates.push({
      name: variable.name,
      kind: 'var',
      detail: 'Dataset primary series',
    });
  }

  for (const fnCandidate of BUILTIN_FUNCTIONS) {
    if (!seen.has(fnCandidate.name)) {
      seen.add(fnCandidate.name);
      candidates.push(fnCandidate);
    }
  }

  for (const constCandidate of BUILTIN_CONSTANTS) {
    if (!seen.has(constCandidate.name)) {
      seen.add(constCandidate.name);
      candidates.push(constCandidate);
    }
  }

  return candidates;
}

function scoreMatch(candidateName: string, queryLower: string): number | null {
  const nameLower = candidateName.toLowerCase();
  if (nameLower === queryLower) {
    return 0;
  }

  if (nameLower.startsWith(queryLower)) {
    return 1;
  }

  const segments = nameLower.split(/[._]/);
  for (const segment of segments) {
    if (segment.startsWith(queryLower)) {
      return 2;
    }
  }

  if (nameLower.includes(queryLower)) {
    return 3;
  }

  return null;
}

export function getAutocompleteSuggestions(
  input: string,
  cursor: number,
  formulaContext: FormulaContext,
  limit = 8,
): AutocompleteResult | null {
  const token = findIdentifierTokenAtCursor(input, cursor);
  if (token === null) {
    return null;
  }

  const queryLower = token.text.toLowerCase();
  const scored: Array<{ candidate: AutocompleteCandidate; tier: number }> = [];

  for (const candidate of buildAutocompleteCandidates(formulaContext)) {
    const tier = scoreMatch(candidate.name, queryLower);
    if (tier !== null) {
      scored.push({ candidate, tier });
    }
  }

  if (scored.length === 0) {
    return null;
  }

  scored.sort((left, right) => {
    if (left.tier !== right.tier) {
      return left.tier - right.tier;
    }

    const leftKind = KIND_ORDER[left.candidate.kind];
    const rightKind = KIND_ORDER[right.candidate.kind];
    if (leftKind !== rightKind) {
      return leftKind - rightKind;
    }

    if (left.candidate.name.length !== right.candidate.name.length) {
      return left.candidate.name.length - right.candidate.name.length;
    }

    return left.candidate.name.localeCompare(right.candidate.name);
  });

  const fullToken = input.slice(token.start, token.end);
  if (scored.length === 1 && scored[0].candidate.name === fullToken) {
    return null;
  }

  const candidates = scored.slice(0, limit).map((entry) => entry.candidate);
  return { token, candidates };
}

export function applyAutocompleteCompletion(
  input: string,
  token: AutocompleteToken,
  candidate: AutocompleteCandidate,
): AppliedCompletion {
  const before = input.slice(0, token.start);
  const after = input.slice(token.end);

  if (candidate.kind === 'fn' && !after.startsWith('(')) {
    const inserted = `${candidate.name}()`;
    return {
      value: `${before}${inserted}${after}`,
      cursor: token.start + candidate.name.length + 1,
    };
  }

  return {
    value: `${before}${candidate.name}${after}`,
    cursor: token.start + candidate.name.length,
  };
}
