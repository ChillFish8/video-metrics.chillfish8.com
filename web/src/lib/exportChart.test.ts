// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CHART_TOKEN_FALLBACKS } from './echarts';
import {
  copyChartCardToClipboard,
  downloadChartCardPng,
  exportChartCardBlob,
  renderChartCardCanvas,
  sanitizeExportFilename,
  type ExportChartCardOptions,
} from './exportChart';

function makeMockChart(width = 640, height = 320) {
  return {
    getWidth: vi.fn(() => width),
    getHeight: vi.fn(() => height),
    getDataURL: vi.fn(() => 'data:image/png;base64,iVBORw0KGgo='),
  };
}

function makeMockContext() {
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textBaseline: 'alphabetic',
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
    drawImage: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
  };
}

describe('sanitizeExportFilename', () => {
  it('sanitizes unsafe characters, trims edges, and appends .png', () => {
    expect(sanitizeExportFilename('Clip A / Butteraugli (3-norm)')).toBe('clip-a-butteraugli-3-norm.png');
    expect(sanitizeExportFilename('already.png')).toBe('already.png');
    expect(sanitizeExportFilename('   ...///   ')).toBe('video-metrics-chart.png');
  });
});

describe('exportChart', () => {
  const originalImage = globalThis.Image;
  const originalClipboardItem = globalThis.ClipboardItem;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  let toBlobResult: Blob | null = new Blob(['png-bytes'], { type: 'image/png' });

  beforeEach(() => {
    vi.useFakeTimers();
    toBlobResult = new Blob(['png-bytes'], { type: 'image/png' });

    class MockImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => {
          this.onload?.();
        });
      }
    }
    vi.stubGlobal('Image', MockImage);

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => makeMockContext() as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
      callback(toBlobResult);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.stubGlobal('Image', originalImage);
    if (originalClipboardItem === undefined) {
      Reflect.deleteProperty(globalThis, 'ClipboardItem');
    } else {
      vi.stubGlobal('ClipboardItem', originalClipboardItem);
    }
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it('passes dark well background and 2x pixelRatio to getDataURL', async () => {
    const chart = makeMockChart(500, 240);
    const blob = await exportChartCardBlob({
      chart,
      title: 'Test Clip',
      metric: 'ssimu2',
      stats: [{ label: 'mean', value: '86.40' }],
      legend: [{ label: 'encode', color: CHART_TOKEN_FALLBACKS.accent }],
      tokens: CHART_TOKEN_FALLBACKS,
    });

    expect(blob).toBeInstanceOf(Blob);
    expect(chart.getDataURL).toHaveBeenCalledWith({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: CHART_TOKEN_FALLBACKS.well,
    });
  });

  it('draws Video Metrics watermark and neutral muted metric badge text', async () => {
    const recordedTextDraws: Array<{ text: string; fillStyle: string }> = [];
    const mockCtx = makeMockContext();
    mockCtx.fillText = vi.fn((text: string) => {
      recordedTextDraws.push({ text, fillStyle: mockCtx.fillStyle });
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => mockCtx as unknown as CanvasRenderingContext2D,
    );

    await renderChartCardCanvas({
      chart: makeMockChart(500, 240),
      title: 'Clip A',
      metric: 'ssimu2',
      tokens: CHART_TOKEN_FALLBACKS,
    });

    const drawnTexts = recordedTextDraws.map((entry) => entry.text);
    expect(drawnTexts).toContain('Video Metrics');
    expect(drawnTexts).not.toContain('video-metrics.chillfish8.com');

    const metricBadgeDraw = recordedTextDraws.find((entry) => entry.text === 'SSIMULACRA2');
    expect(metricBadgeDraw).toBeDefined();
    expect(metricBadgeDraw?.fillStyle).toBe(CHART_TOKEN_FALLBACKS.muted);
  });

  it('rejects cleanly when chart has zero dimensions', async () => {
    const chart = makeMockChart(0, 200);
    await expect(
      exportChartCardBlob({
        chart,
        title: 'Zero Chart',
        metric: 'ssimu2',
        tokens: CHART_TOKEN_FALLBACKS,
      }),
    ).rejects.toThrow(/zero dimensions/i);
  });

  it('rejects cleanly when canvas.toBlob returns null', async () => {
    toBlobResult = null;
    const chart = makeMockChart(400, 200);
    await expect(
      exportChartCardBlob({
        chart,
        title: 'Null Blob',
        metric: 'cvvdp',
        tokens: CHART_TOKEN_FALLBACKS,
      }),
    ).rejects.toThrow(/encode PNG/i);
  });

  it('constructs ClipboardItem synchronously with a Promise<Blob> for Safari compatibility', async () => {
    const capturedItems: Record<string, unknown>[] = [];
    class MockClipboardItem {
      data: Record<string, unknown>;
      constructor(data: Record<string, unknown>) {
        this.data = data;
        capturedItems.push(data);
      }
    }
    vi.stubGlobal('ClipboardItem', MockClipboardItem);

    const write = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write },
    });

    const options: ExportChartCardOptions = {
      chart: makeMockChart(400, 200),
      title: 'Safari Safe',
      metric: 'butteraugli',
      tokens: CHART_TOKEN_FALLBACKS,
    };

    const resultPromise = copyChartCardToClipboard(options);
    // Synchronously available before awaiting the returned promise.
    expect(capturedItems).toHaveLength(1);
    expect(capturedItems[0]['image/png']).toBeInstanceOf(Promise);
    expect(write).toHaveBeenCalledTimes(1);

    const result = await resultPromise;
    expect(result).toEqual({ ok: true });
  });

  it('returns unsupported result when ClipboardItem or clipboard.write is unavailable', async () => {
    Reflect.deleteProperty(globalThis, 'ClipboardItem');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });

    const result = await copyChartCardToClipboard({
      chart: makeMockChart(400, 200),
      title: 'Unsupported',
      metric: 'ssimu2',
      tokens: CHART_TOKEN_FALLBACKS,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.unsupported).toBe(true);
      expect(result.reason).toMatch(/Save PNG/i);
    }
  });

  it('creates and revokes an object URL when downloading PNG', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock-chart-url');
    const revokeObjectURL = vi.fn();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    const filename = await downloadChartCardPng({
      chart: makeMockChart(400, 200),
      title: 'My Clip 01',
      metric: 'ssimu2',
      tokens: CHART_TOKEN_FALLBACKS,
    });

    expect(filename).toBe('my-clip-01.png');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-chart-url');
  });
});
