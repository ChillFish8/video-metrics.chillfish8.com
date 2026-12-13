import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  CHART_THEME_NAME,
  CHART_TOKEN_FALLBACKS,
  CHART_TOKEN_VARS,
  DATA_FONT,
  readChartTokens,
  registerChartTheme,
} from './echarts';

const APP_CSS = readFileSync(new URL('../app.css', import.meta.url), 'utf8');

function cssToken(variable: string): string | null {
  const pattern = new RegExp(`${variable}:\\s*([^;]+);`);
  const match = pattern.exec(APP_CSS);

  return match ? match[1].trim() : null;
}

describe('chart tokens', () => {
  it('defines all required ChartTokens keys', () => {
    const keys = Object.keys(CHART_TOKEN_VARS).sort();
    expect(keys).toEqual([
      'accent',
      'danger',
      'fg',
      'hint',
      'info',
      'muted',
      'ok',
      'ruleStrong',
      'surface',
      'warn',
      'well',
    ]);
  });

  it('reads only variables that app.css defines', () => {
    for (const variable of Object.values(CHART_TOKEN_VARS)) {
      expect(cssToken(variable), variable).not.toBeNull();
    }
  });

  it('falls back to the exact values app.css defines', () => {
    for (const [key, variable] of Object.entries(CHART_TOKEN_VARS)) {
      const fallback = CHART_TOKEN_FALLBACKS[key as keyof typeof CHART_TOKEN_FALLBACKS];
      expect(fallback, key).toBe(cssToken(variable));
    }
  });

  it('uses the bundled monospace font family', () => {
    expect(DATA_FONT.startsWith("'JetBrains Mono Variable'")).toBe(true);
  });

  it('returns fallback tokens in node environments and registers theme idempotently', () => {
    const tokens = readChartTokens();
    expect(tokens).toEqual(CHART_TOKEN_FALLBACKS);
    expect(registerChartTheme()).toBe(CHART_THEME_NAME);
    expect(registerChartTheme()).toBe(CHART_THEME_NAME);
  });
});
