import type { MetricKind } from './types';

export interface ReferenceBand {
  label: string;
  from: number;
  to: number;
  tone: 'ok' | 'warn' | 'danger';
}

export interface MetricMeta {
  key: MetricKind;
  label: string;
  shortLabel: string;
  decimals: number;
  lowerIsBetter: boolean;
  unit: string;
  pooledLabel: string;
  subtitle?: string;
  referenceBands: ReferenceBand[];
}

export const OVERLAY_PALETTE = [
  '#a78bfa',
  '#60a5fa',
  '#fbbf24',
  '#4ade80',
  '#f472b6',
  '#26c6da',
  '#f87171',
  '#e8b04b',
] as const;

export const BUTTERAUGLI_NORM_COLORS = {
  threeNorm: 'accent',
  qnorm: 'info',
  infNorm: 'warn',
} as const;

const METRIC_META: Record<MetricKind, MetricMeta> = {
  ssimu2: {
    key: 'ssimu2',
    label: 'SSIMULACRA2',
    shortLabel: 'SSIMU2',
    decimals: 2,
    lowerIsBetter: false,
    unit: '',
    pooledLabel: 'mean',
    referenceBands: [
      { label: 'high', from: 80, to: 100, tone: 'ok' },
      { label: 'medium', from: 60, to: 80, tone: 'warn' },
      { label: 'low', from: 0, to: 60, tone: 'danger' },
    ],
  },
  cvvdp: {
    key: 'cvvdp',
    label: 'CVVDP',
    shortLabel: 'CVVDP',
    decimals: 3,
    lowerIsBetter: false,
    unit: 'JOD',
    pooledLabel: 'final JOD',
    subtitle: 'running JOD',
    referenceBands: [
      { label: 'high', from: 8.5, to: 10, tone: 'ok' },
      { label: 'medium', from: 7.0, to: 8.5, tone: 'warn' },
      { label: 'low', from: 0, to: 7.0, tone: 'danger' },
    ],
  },
  butteraugli: {
    key: 'butteraugli',
    label: 'Butteraugli',
    shortLabel: 'Butteraugli',
    decimals: 3,
    lowerIsBetter: true,
    unit: '',
    pooledLabel: '3-norm',
    referenceBands: [
      { label: 'transparent', from: 0, to: 1.0, tone: 'ok' },
      { label: 'noticeable', from: 1.0, to: 2.0, tone: 'warn' },
      { label: 'high distortion', from: 2.0, to: 10.0, tone: 'danger' },
    ],
  },
};

export function metricMeta(metric: MetricKind): MetricMeta {
  return METRIC_META[metric];
}

export function metricLabel(metric: MetricKind): string {
  return METRIC_META[metric].label;
}

export function metricShortLabel(metric: MetricKind): string {
  return METRIC_META[metric].shortLabel;
}

export function metricDecimals(metric: MetricKind): number {
  return METRIC_META[metric].decimals;
}

export function defaultInvertY(metric: MetricKind): boolean {
  return METRIC_META[metric].lowerIsBetter;
}

export function overlayColor(index: number): string {
  const safeIndex = Math.abs(Math.trunc(index)) % OVERLAY_PALETTE.length;
  return OVERLAY_PALETTE[safeIndex];
}

export function formatValue(value: number | null | undefined, decimals: number): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toFixed(decimals);
}

export function formatScore(value: number | null | undefined, metric: MetricKind, extraDecimals = 0): string {
  const decimals = METRIC_META[metric].decimals + extraDecimals;
  return formatValue(value, decimals);
}

export function formatDelta(value: number | null | undefined, metric: MetricKind): string {
  if (value == null || !Number.isFinite(value)) return '—';

  const decimals = METRIC_META[metric].decimals;
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(decimals)}`;
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.000';

  const totalMs = Math.round(seconds * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hours = Math.floor(totalMin / 60);

  const msText = String(ms).padStart(3, '0');
  const secText = String(sec).padStart(2, '0');
  const minText = String(min).padStart(2, '0');

  if (hours > 0) {
    const hourText = String(hours).padStart(2, '0');
    return `${hourText}:${minText}:${secText}.${msText}`;
  }

  return `${minText}:${secText}.${msText}`;
}

export function formatFrameLabel(frame: number, fps: number | null): string {
  if (fps != null && Number.isFinite(fps) && fps > 0) {
    const timecode = formatTimecode(frame / fps);
    return `frame ${frame} · ${timecode}`;
  }

  return `frame ${frame}`;
}
