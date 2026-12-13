import * as echarts from 'echarts/core';
import type { EChartsCoreOption, EChartsType } from 'echarts/core';
import { BarChart, LineChart, ScatterChart } from 'echarts/charts';
import {
  AxisPointerComponent,
  DataZoomInsideComponent,
  DataZoomSliderComponent,
  GridComponent,
  MarkAreaComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([
  CanvasRenderer,
  LineChart,
  ScatterChart,
  BarChart,
  GridComponent,
  AxisPointerComponent,
  DataZoomInsideComponent,
  DataZoomSliderComponent,
  MarkAreaComponent,
  MarkLineComponent,
  TooltipComponent,
]);

export { echarts };
export type { EChartsCoreOption, EChartsType };

export const CHART_THEME_NAME = 'av1ate-dark';
export const GLOBAL_CHART_SYNC_GROUP = 'video-metrics-global-sync';

export interface ChartTokens {
  fg: string;
  muted: string;
  hint: string;
  accent: string;
  info: string;
  warn: string;
  danger: string;
  ok: string;
  well: string;
  surface: string;
  ruleStrong: string;
}

export const CHART_TOKEN_VARS: Record<keyof ChartTokens, string> = {
  fg: '--color-fg',
  muted: '--color-muted',
  hint: '--color-hint',
  accent: '--color-accent',
  info: '--color-info',
  warn: '--color-warn',
  danger: '--color-danger',
  ok: '--color-ok',
  well: '--color-well',
  surface: '--color-panel',
  ruleStrong: '--color-rule-strong',
};

export const CHART_TOKEN_FALLBACKS: ChartTokens = {
  fg: '#ededef',
  muted: '#a1a1aa',
  hint: '#71717a',
  accent: '#a78bfa',
  info: '#60a5fa',
  warn: '#fbbf24',
  danger: '#f87171',
  ok: '#4ade80',
  well: '#08080a',
  surface: '#141417',
  ruleStrong: 'rgb(255 255 255 / 0.14)',
};

export const DATA_FONT = "'JetBrains Mono Variable', ui-monospace, SFMono-Regular, monospace";

function readToken(styles: CSSStyleDeclaration, key: keyof ChartTokens): string {
  const variable = CHART_TOKEN_VARS[key];
  const value = styles.getPropertyValue(variable).trim();
  return value || CHART_TOKEN_FALLBACKS[key];
}

export function readChartTokens(): ChartTokens {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
    return { ...CHART_TOKEN_FALLBACKS };
  }

  const styles = getComputedStyle(document.documentElement);

  return {
    fg: readToken(styles, 'fg'),
    muted: readToken(styles, 'muted'),
    hint: readToken(styles, 'hint'),
    accent: readToken(styles, 'accent'),
    info: readToken(styles, 'info'),
    warn: readToken(styles, 'warn'),
    danger: readToken(styles, 'danger'),
    ok: readToken(styles, 'ok'),
    well: readToken(styles, 'well'),
    surface: readToken(styles, 'surface'),
    ruleStrong: readToken(styles, 'ruleStrong'),
  };
}

let themeRegistered = false;

export function registerChartTheme(): string {
  if (themeRegistered) return CHART_THEME_NAME;

  const tokens = readChartTokens();
  echarts.registerTheme(CHART_THEME_NAME, {
    backgroundColor: 'transparent',
    textStyle: {
      color: tokens.muted,
      fontFamily: DATA_FONT,
      fontSize: 11,
    },
  });

  themeRegistered = true;
  return CHART_THEME_NAME;
}
