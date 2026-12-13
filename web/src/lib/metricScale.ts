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

export interface HighlightColorPreset {
  name: string;
  hex: string;
}

export const HIGHLIGHT_PALETTE: readonly HighlightColorPreset[] = [
  { name: 'Amber', hex: '#fbbf24' },
  { name: 'Violet', hex: '#a78bfa' },
  { name: 'Blue', hex: '#60a5fa' },
  { name: 'Emerald', hex: '#34d399' },
  { name: 'Rose', hex: '#fb7185' },
  { name: 'Cyan', hex: '#22d3ee' },
] as const;

export function defaultHighlightColor(index: number): string {
  const safeIndex = Math.abs(Math.trunc(index)) % HIGHLIGHT_PALETTE.length;
  return HIGHLIGHT_PALETTE[safeIndex].hex;
}

export function hexToRgba(hex: string, alpha: number): string {
  const cleaned = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `rgba(251, 191, 36, ${alpha})`;
  }

  const red = Number.parseInt(cleaned.slice(0, 2), 16);
  const green = Number.parseInt(cleaned.slice(2, 4), 16);
  const blue = Number.parseInt(cleaned.slice(4, 6), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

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

export type TimelineInputMode = 'frame' | 'time';

export interface WindowInputParseOptions {
  mode: TimelineInputMode;
  fps: number | null;
}

const HMS_PATTERN = /^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/;
const MS_PATTERN = /^(\d+):(\d{1,2}(?:\.\d+)?)$/;
const SUFFIXED_SECONDS_PATTERN = /^(\d+(?:\.\d+)?)(?:s|sec)$/i;
const PLAIN_NUMBER_PATTERN = /^\d+(?:\.\d+)?$/;
const PLAIN_INTEGER_PATTERN = /^\d+$/;
const EXPLICIT_FRAME_PATTERN = /^(?:[f#](\d+)|(\d+)f)$/i;

/** Parses `HH:MM:SS(.mmm)`, `MM:SS(.mmm)`, `<num>s`, or plain non-negative seconds. */
export function parseTimecodeToSeconds(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  const hmsMatch = HMS_PATTERN.exec(trimmed);
  if (hmsMatch !== null) {
    const hours = Number.parseInt(hmsMatch[1], 10);
    const minutes = Number.parseInt(hmsMatch[2], 10);
    const seconds = Number.parseFloat(hmsMatch[3]);
    if (minutes >= 60 || seconds >= 60 || !Number.isFinite(seconds)) {
      return null;
    }

    const total = hours * 3600 + minutes * 60 + seconds;
    return Number.isFinite(total) ? total : null;
  }

  const msMatch = MS_PATTERN.exec(trimmed);
  if (msMatch !== null) {
    const minutes = Number.parseInt(msMatch[1], 10);
    const seconds = Number.parseFloat(msMatch[2]);
    if (seconds >= 60 || !Number.isFinite(seconds)) {
      return null;
    }

    const total = minutes * 60 + seconds;
    return Number.isFinite(total) ? total : null;
  }

  const suffixedMatch = SUFFIXED_SECONDS_PATTERN.exec(trimmed);
  if (suffixedMatch !== null) {
    const seconds = Number.parseFloat(suffixedMatch[1]);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  }

  if (PLAIN_NUMBER_PATTERN.test(trimmed)) {
    const seconds = Number.parseFloat(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  }

  return null;
}

/**
 * Parses a timeline start/end input into a display frame number.
 *
 * Explicit timestamps (`HH:MM:SS(.mmm)`, `MM:SS(.mmm)`, `<num>s`) work in both modes when `fps` is valid.
 * Explicit frame syntax (`f<int>`, `#<int>`, `<int>f`) works in both modes regardless of `fps`.
 */
export function parseWindowInput(raw: string, options: WindowInputParseOptions): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  const frameMatch = EXPLICIT_FRAME_PATTERN.exec(trimmed);
  if (frameMatch !== null) {
    const digits = frameMatch[1] ?? frameMatch[2];
    const parsedFrame = Number.parseInt(digits, 10);
    return Number.isFinite(parsedFrame) ? parsedFrame : null;
  }

  const hasFps = options.fps != null && Number.isFinite(options.fps) && options.fps > 0;
  const isExplicitTimestamp = trimmed.includes(':') || /(?:s|sec)$/i.test(trimmed);

  if (isExplicitTimestamp) {
    if (!hasFps) return null;

    const seconds = parseTimecodeToSeconds(trimmed);
    if (seconds === null) return null;

    return Math.round(seconds * options.fps!);
  }

  if (options.mode === 'time') {
    if (!hasFps) return null;

    const seconds = parseTimecodeToSeconds(trimmed);
    if (seconds === null) return null;

    return Math.round(seconds * options.fps!);
  }

  if (!PLAIN_INTEGER_PATTERN.test(trimmed)) return null;

  const parsedFrame = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsedFrame) ? parsedFrame : null;
}

/** Formats a compact duration label like `2.08s` or `1m 23.5s`. */
export function formatDurationShort(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0.00s';

  if (seconds < 60) {
    return `${seconds.toFixed(2)}s`;
  }

  if (seconds < 3600) {
    const totalTenths = Math.round(seconds * 10);
    const minutes = Math.floor(totalTenths / 600);
    if (minutes < 60) {
      const remSeconds = (totalTenths % 600) / 10;
      return `${minutes}m ${remSeconds.toFixed(1)}s`;
    }
  }

  const totalSec = Math.round(seconds);
  const hours = Math.floor(totalSec / 3600);
  const remMin = Math.floor((totalSec % 3600) / 60);
  const remSec = totalSec % 60;
  const minText = String(remMin).padStart(2, '0');
  const secText = String(remSec).padStart(2, '0');
  return `${hours}h ${minText}m ${secText}s`;
}

const FPS_FLOAT_PATTERN = /^(\d+(?:\.\d+)?)\s*(?:fps)?$/i;
const FPS_FRACTION_PATTERN = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*(?:fps)?$/i;

/** Parses a positive frame rate from a float (`23.976`, `60`) or rational fraction (`24000/1001`). */
export function parseFpsInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  const fractionMatch = FPS_FRACTION_PATTERN.exec(trimmed);
  if (fractionMatch !== null) {
    const numerator = Number.parseFloat(fractionMatch[1]);
    const denominator = Number.parseFloat(fractionMatch[2]);
    if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || numerator <= 0 || denominator <= 0) {
      return null;
    }

    const value = numerator / denominator;
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  const floatMatch = FPS_FLOAT_PATTERN.exec(trimmed);
  if (floatMatch !== null) {
    const value = Number.parseFloat(floatMatch[1]);
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  return null;
}

/** Formats an FPS number compactly for UI labels (e.g. `23.976 fps`, `60 fps`). */
export function formatFpsLabel(fps: number | null): string {
  if (fps === null || !Number.isFinite(fps) || fps <= 0) {
    return 'FPS: Off';
  }

  const rounded = Number(fps.toFixed(3));
  return `${rounded} fps`;
}
