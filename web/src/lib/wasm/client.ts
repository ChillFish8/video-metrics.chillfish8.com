import type {
  AnalyticsReport,
  MetricKind,
  ParsedDataset,
  ShareDecodeResult,
  ShareEncodeRequest,
  ShareEncodeResult,
} from '../types';
import { getWasm, initWasm, initWasmFromBytes, isWasmReady } from './loader';
import { decimate_viewport_pruned } from './pkg/metrics_wasm.js';

export { initWasm, initWasmFromBytes, isWasmReady };

const EMPTY_SERIES = new Float64Array(0);
const DEFAULT_OUTLIER_SIGMA = 3.5;

export interface AnalyzeSeriesOptions {
  metric: MetricKind;
  qnorm?: Float64Array | null;
  infNorm?: Float64Array | null;
  qnormExp?: number;
  outlierSigma?: number;
}

function normalizeError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }

  if (typeof error === 'string') {
    return new Error(error);
  }

  return new Error(String(error));
}

export function parseFfvshipJson(raw: string, filename: string): ParsedDataset {
  try {
    return getWasm().parse_ffvship_json(raw, filename) as ParsedDataset;
  } catch (error: unknown) {
    throw normalizeError(error);
  }
}

export function analyzeSeries(primary: Float64Array, options: AnalyzeSeriesOptions): AnalyticsReport {
  const qnorm = options.qnorm ?? EMPTY_SERIES;
  const infNorm = options.infNorm ?? EMPTY_SERIES;
  const qnormExp = options.qnormExp ?? 0;
  const outlierSigma = options.outlierSigma ?? DEFAULT_OUTLIER_SIGMA;

  try {
    return getWasm().analyze_series(primary, qnorm, infNorm, options.metric, qnormExp, outlierSigma) as AnalyticsReport;
  } catch (error: unknown) {
    throw normalizeError(error);
  }
}

export function decimateViewport(
  values: Float64Array,
  startFrame: number,
  endFrame: number,
  maxPoints: number,
): Float64Array {
  try {
    return getWasm().decimate_viewport(values, startFrame, endFrame, maxPoints);
  } catch (error: unknown) {
    throw normalizeError(error);
  }
}

export function decimateViewportPruned(
  values: Float64Array,
  startFrame: number,
  endFrame: number,
  maxPoints: number,
  skipFrames: Uint32Array,
): Float64Array {
  try {
    getWasm();
    return decimate_viewport_pruned(values, startFrame, endFrame, maxPoints, skipFrames);
  } catch (error: unknown) {
    throw normalizeError(error);
  }
}

function buildShareMetaPayload(request: ShareEncodeRequest): {
  meta: Record<string, unknown>;
  seriesArrays: Float64Array[];
} {
  const seriesArrays: Float64Array[] = [];

  const datasets = request.datasets.map((dataset) => {
    const primaryIndex = seriesArrays.length;
    seriesArrays.push(dataset.primary);

    let qnormIndex: number | null = null;
    if (dataset.qnorm !== null) {
      qnormIndex = seriesArrays.length;
      seriesArrays.push(dataset.qnorm);
    }

    let infNormIndex: number | null = null;
    if (dataset.infNorm !== null) {
      infNormIndex = seriesArrays.length;
      seriesArrays.push(dataset.infNorm);
    }

    return {
      name: dataset.name,
      metric: dataset.metric,
      qnormExp: dataset.qnormExp,
      primaryIndex,
      qnormIndex,
      infNormIndex,
    };
  });

  const meta = {
    precision: request.precision ?? null,
    startFrameOffset: request.startFrameOffset ?? 0,
    fps: request.fps ?? null,
    windowStart: request.windowStart ?? null,
    windowEnd: request.windowEnd ?? null,
    highlightRanges: request.highlightRanges ?? [],
    datasets,
    layout: request.layout ?? null,
  };

  return { meta, seriesArrays };
}

export function encodeSharePayload(request: ShareEncodeRequest): ShareEncodeResult {
  const { meta, seriesArrays } = buildShareMetaPayload(request);

  try {
    return getWasm().encode_share_payload(meta, seriesArrays) as ShareEncodeResult;
  } catch (error: unknown) {
    throw normalizeError(error);
  }
}

export function decodeSharePayload(encoded: string): ShareDecodeResult {
  try {
    return getWasm().decode_share_payload(encoded) as ShareDecodeResult;
  } catch (error: unknown) {
    throw normalizeError(error);
  }
}

export function encodeBundlePayload(request: ShareEncodeRequest): ShareEncodeResult {
  const { meta, seriesArrays } = buildShareMetaPayload(request);

  try {
    return getWasm().encode_bundle_payload(meta, seriesArrays) as ShareEncodeResult;
  } catch (error: unknown) {
    throw normalizeError(error);
  }
}

export function decodeBundlePayload(encoded: string): ShareDecodeResult {
  try {
    return getWasm().decode_bundle_payload(encoded) as ShareDecodeResult;
  } catch (error: unknown) {
    throw normalizeError(error);
  }
}

export function deflateBytes(bytes: Uint8Array): Uint8Array {
  try {
    return getWasm().deflate_bytes(bytes);
  } catch (error: unknown) {
    throw normalizeError(error);
  }
}

export function inflateBytes(bytes: Uint8Array): Uint8Array {
  try {
    return getWasm().inflate_bytes(bytes);
  } catch (error: unknown) {
    throw normalizeError(error);
  }
}
