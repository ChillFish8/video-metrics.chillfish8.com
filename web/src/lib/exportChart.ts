import { CHART_TOKEN_FALLBACKS, DATA_FONT, readChartTokens, type ChartTokens, type EChartsType } from './echarts';
import { metricLabel } from './metricScale';
import type { MetricKind } from './types';

export interface ExportLegendItem {
  label: string;
  color: string;
}

export interface ExportStatItem {
  label: string;
  value: string;
}

export interface ExportChartCardOptions {
  chart: Pick<EChartsType, 'getWidth' | 'getHeight' | 'getDataURL'>;
  title: string;
  metric: MetricKind;
  stats?: ExportStatItem[];
  legend?: ExportLegendItem[];
  subtitle?: string;
  tokens?: ChartTokens;
  watermark?: string;
}

export type CopyChartResult = { ok: true } | { ok: false; unsupported: boolean; reason: string };

const PIXEL_RATIO = 2;
const DEFAULT_WATERMARK = 'video-metrics.chillfish8.com';
const SANS_FONT = "'Inter Variable', ui-sans-serif, system-ui, sans-serif";

export function sanitizeExportFilename(title: string): string {
  const withoutExt = title.trim().replace(/\.png$/i, '');
  const cleaned = withoutExt
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');

  const stem = cleaned.length > 0 ? cleaned.slice(0, 96) : 'video-metrics-chart';
  return `${stem}.png`;
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode rendered chart image'));
    img.src = dataUrl;
  });
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob == null) {
        reject(new Error('Failed to encode PNG image'));
        return;
      }

      resolve(blob);
    }, 'image/png');
  });
}

export async function renderChartCardCanvas(options: ExportChartCardOptions): Promise<HTMLCanvasElement> {
  const chartWidth = options.chart.getWidth();
  const chartHeight = options.chart.getHeight();
  if (chartWidth <= 0 || chartHeight <= 0) {
    throw new Error('Chart has zero dimensions and cannot be exported');
  }

  const tokens = options.tokens ?? (typeof document !== 'undefined' ? readChartTokens() : CHART_TOKEN_FALLBACKS);
  const dataUrl = options.chart.getDataURL({
    type: 'png',
    pixelRatio: PIXEL_RATIO,
    backgroundColor: tokens.well,
  });
  const chartImage = await loadImage(dataUrl);

  const stats = options.stats ?? [];
  const legend = options.legend ?? [];
  const watermark = options.watermark ?? DEFAULT_WATERMARK;

  const pad = 20 * PIXEL_RATIO;
  const titleRowH = 26 * PIXEL_RATIO;
  const statsRowH = stats.length > 0 ? 22 * PIXEL_RATIO : 0;
  const legendRowH = legend.length > 0 ? 22 * PIXEL_RATIO : 0;
  const headerGap = 12 * PIXEL_RATIO;
  const headerH = pad + titleRowH + statsRowH + legendRowH + headerGap;
  const footerH = 30 * PIXEL_RATIO;

  const plotW = chartWidth * PIXEL_RATIO;
  const plotH = chartHeight * PIXEL_RATIO;
  const totalW = plotW + pad * 2;
  const totalH = headerH + plotH + footerH;

  const canvas = document.createElement('canvas');
  canvas.width = totalW;
  canvas.height = totalH;

  const ctx = canvas.getContext('2d');
  if (ctx == null) {
    throw new Error('Canvas 2D context is unavailable');
  }

  // Card background and subtle border.
  ctx.fillStyle = tokens.surface;
  ctx.fillRect(0, 0, totalW, totalH);
  ctx.strokeStyle = tokens.ruleStrong;
  ctx.lineWidth = PIXEL_RATIO;
  ctx.strokeRect(0.5 * PIXEL_RATIO, 0.5 * PIXEL_RATIO, totalW - PIXEL_RATIO, totalH - PIXEL_RATIO);

  // Header title and metric badge.
  let cursorY = pad + 16 * PIXEL_RATIO;
  ctx.fillStyle = tokens.fg;
  ctx.font = `600 ${15 * PIXEL_RATIO}px ${SANS_FONT}`;
  ctx.textBaseline = 'alphabetic';
  const titleText = options.title.trim() || metricLabel(options.metric);
  ctx.fillText(titleText, pad, cursorY);

  const badgeText = options.subtitle
    ? `${metricLabel(options.metric)} · ${options.subtitle}`
    : metricLabel(options.metric);
  ctx.fillStyle = tokens.accent;
  ctx.font = `500 ${11 * PIXEL_RATIO}px ${DATA_FONT}`;
  const badgeWidth = ctx.measureText(badgeText).width;
  ctx.fillText(badgeText, totalW - pad - badgeWidth, cursorY);

  // Optional stats row.
  if (stats.length > 0) {
    cursorY += statsRowH;
    let statX = pad;
    ctx.font = `400 ${11 * PIXEL_RATIO}px ${DATA_FONT}`;
    for (const stat of stats) {
      const labelPart = `${stat.label} `;
      ctx.fillStyle = tokens.muted;
      ctx.fillText(labelPart, statX, cursorY);
      statX += ctx.measureText(labelPart).width;

      ctx.fillStyle = tokens.fg;
      ctx.fillText(stat.value, statX, cursorY);
      statX += ctx.measureText(stat.value).width + 16 * PIXEL_RATIO;
    }
  }

  // Optional legend row.
  if (legend.length > 0) {
    cursorY += legendRowH;
    let legendX = pad;
    const swatchSize = 8 * PIXEL_RATIO;
    ctx.font = `400 ${11 * PIXEL_RATIO}px ${DATA_FONT}`;
    for (const item of legend) {
      ctx.fillStyle = item.color;
      ctx.fillRect(legendX, cursorY - swatchSize, swatchSize, swatchSize);
      legendX += swatchSize + 6 * PIXEL_RATIO;

      ctx.fillStyle = tokens.muted;
      ctx.fillText(item.label, legendX, cursorY);
      legendX += ctx.measureText(item.label).width + 16 * PIXEL_RATIO;
    }
  }

  // Recessed plot well and rendered chart image.
  const plotY = headerH;
  ctx.fillStyle = tokens.well;
  ctx.fillRect(pad, plotY, plotW, plotH);
  ctx.drawImage(chartImage, pad, plotY, plotW, plotH);
  ctx.strokeStyle = tokens.ruleStrong;
  ctx.lineWidth = PIXEL_RATIO;
  ctx.strokeRect(pad, plotY, plotW, plotH);

  // Footer watermark.
  ctx.fillStyle = tokens.hint;
  ctx.font = `400 ${10 * PIXEL_RATIO}px ${DATA_FONT}`;
  const watermarkWidth = ctx.measureText(watermark).width;
  ctx.fillText(watermark, totalW - pad - watermarkWidth, totalH - 10 * PIXEL_RATIO);

  return canvas;
}

export async function exportChartCardBlob(options: ExportChartCardOptions): Promise<Blob> {
  const canvas = await renderChartCardCanvas(options);
  return canvasToPngBlob(canvas);
}

export async function copyChartCardToClipboard(options: ExportChartCardOptions): Promise<CopyChartResult> {
  const hasClipboardWrite =
    typeof navigator !== 'undefined' &&
    navigator.clipboard != null &&
    typeof navigator.clipboard.write === 'function' &&
    typeof ClipboardItem !== 'undefined';

  if (!hasClipboardWrite) {
    return {
      ok: false,
      unsupported: true,
      reason: 'Clipboard image copy is not supported in this browser. Use Save PNG instead.',
    };
  }

  try {
    // Instantiate ClipboardItem synchronously with a Promise<Blob> so Safari preserves the user gesture.
    const blobPromise = exportChartCardBlob(options);
    const clipboardItem = new ClipboardItem({ 'image/png': blobPromise });
    await navigator.clipboard.write([clipboardItem]);
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Clipboard write failed';
    return {
      ok: false,
      unsupported: false,
      reason: `${message}. Use Save PNG instead.`,
    };
  }
}

export async function downloadChartCardPng(options: ExportChartCardOptions): Promise<string> {
  const blob = await exportChartCardBlob(options);
  const filename = sanitizeExportFilename(options.title);
  const url = URL.createObjectURL(blob);

  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();

  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);

  return filename;
}
