import { removeLeafFromTree } from './layoutTree';
import { cloneLayoutTree, clonePanes } from './storage/sessionsDb';
import { buildShareEncodeRequest } from './store/workspaceShare';
import type {
  EditorPaneState,
  EditorTab,
  HighlightRange,
  LayoutNode,
  MetricErrorBounds,
  MetricKind,
  PaneOrientation,
  ShareBundleQuality,
  SharePrecision,
  ShareWorkspaceLayout,
  WorkspaceDataset,
} from './types';
import { decodeBundlePayload, deflateBytes, encodeBundlePayload, inflateBytes } from './wasm/client';

export const SHARE_BUNDLE_FORMAT = 'video-metrics-bundle';
export const SHARE_BUNDLE_VERSION = 1;
export const DEFAULT_SHARE_BUNDLE_FILENAME = 'video-metrics-dashboard.json';

export type SaveShareBundleOutcome = 'saved' | 'cancelled';

interface SaveFilePickerAcceptType {
  description?: string;
  accept: Record<string, string[]>;
}

interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: SaveFilePickerAcceptType[];
}

interface FileSystemWritableFileStreamLike {
  write: (data: Blob) => Promise<void>;
  close: () => Promise<void>;
  abort?: () => Promise<void>;
}

interface FileSystemFileHandleLike {
  createWritable: () => Promise<FileSystemWritableFileStreamLike>;
}

interface WindowWithSaveFilePicker extends Window {
  showSaveFilePicker?: (options?: SaveFilePickerOptions) => Promise<FileSystemFileHandleLike>;
}

const BASE64_CHUNK_SIZE = 0x8000;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;
const VALID_METRICS = new Set<MetricKind>(['ssimu2', 'cvvdp', 'butteraugli']);
const VALID_QUALITIES = new Set<ShareBundleQuality>(['lossless', 'high', 'balanced', 'compact']);
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([0x00ff]).buffer)[0] === 0xff;

export interface BuildShareBundleOptions {
  quality: ShareBundleQuality;
  datasetIds?: string[];
  includeLayout?: boolean;
  windowOnly?: boolean;
}

export interface BuildShareBundleInput {
  datasets: WorkspaceDataset[];
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  activePaneId: string | null;
  paneOrientation: PaneOrientation;
  frameCount: number;
  startFrameOffset: number;
  windowStart: number;
  windowEnd: number;
  fps: number | null;
  highlightRanges: HighlightRange[];
  options: BuildShareBundleOptions;
  now?: number;
}

export interface ShareBundleDatasetMeta {
  id: string;
  outlierSigma: number;
  metricInferred: boolean;
}

export interface ShareBundleLosslessDataset {
  id: string;
  name: string;
  metric: MetricKind;
  metricInferred: boolean;
  qnormExp: number;
  frameCount: number;
  outlierSigma: number;
  primaryData: string;
  qnormData: string | null;
  infNormData: string | null;
}

interface ShareBundleCommon {
  format: typeof SHARE_BUNDLE_FORMAT;
  version: typeof SHARE_BUNDLE_VERSION;
  exportedAt: number;
  startFrameOffset: number;
  windowStart: number;
  windowEnd: number;
  fps: number | null;
  highlightRanges: HighlightRange[];
  paneOrientation: PaneOrientation;
  activePaneId: string | null;
  layoutTree: LayoutNode | null;
  panes: EditorPaneState[];
}

export interface LosslessShareBundle extends ShareBundleCommon {
  quality: 'lossless';
  datasets: ShareBundleLosslessDataset[];
}

export interface CompressedShareBundle extends ShareBundleCommon {
  quality: SharePrecision;
  compressedCodecPayload: string;
  datasetMeta?: ShareBundleDatasetMeta[];
}

export type ShareBundleDocument = LosslessShareBundle | CompressedShareBundle;

export interface ShareBundleBuildResult {
  quality: ShareBundleQuality;
  json: string;
  byteLength: number;
  suggestedFilename: string;
  datasetCount: number;
  frameCount: number;
  maxErrorByMetric: MetricErrorBounds | null;
}

export interface ParsedShareBundleDataset {
  id: string;
  name: string;
  metric: MetricKind;
  metricInferred: boolean;
  frameCount: number;
  columnCount: number;
  qnormExp: number;
  outlierSigma: number;
  primary: Float64Array;
  qnorm: Float64Array | null;
  infNorm: Float64Array | null;
}

export interface ParsedShareBundle {
  quality: ShareBundleQuality;
  datasets: ParsedShareBundleDataset[];
  layoutTree: LayoutNode | null;
  panes: EditorPaneState[];
  fallbackLayout: ShareWorkspaceLayout | null;
  activePaneId: string | null;
  paneOrientation: PaneOrientation;
  startFrameOffset: number;
  windowStart: number;
  windowEnd: number;
  fps: number | null;
  highlightRanges: HighlightRange[];
}

function bytesToBase64Url(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, offset + BASE64_CHUNK_SIZE);
    parts.push(String.fromCharCode(...chunk));
  }

  return btoa(parts.join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(encoded: string): Uint8Array {
  if (!BASE64URL_PATTERN.test(encoded)) {
    throw new Error('Invalid base64url series payload.');
  }

  const remainder = encoded.length % 4;
  if (remainder === 1) {
    throw new Error('Invalid base64url payload length.');
  }

  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + (remainder === 0 ? '' : '='.repeat(4 - remainder));
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function float64ToLittleEndianBytes(values: Float64Array): Uint8Array {
  if (IS_LITTLE_ENDIAN) {
    return new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  }

  const bytes = new Uint8Array(values.length * 8);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i += 1) {
    view.setFloat64(i * 8, values[i], true);
  }
  return bytes;
}

function littleEndianBytesToFloat64(bytes: Uint8Array, expectedFrames: number): Float64Array {
  const expectedBytes = expectedFrames * 8;
  if (bytes.byteLength !== expectedBytes) {
    throw new Error(`Decoded lossless series byte length ${bytes.byteLength} does not match ${expectedFrames} frames.`);
  }

  if (IS_LITTLE_ENDIAN) {
    if (bytes.byteOffset % 8 === 0) {
      return new Float64Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    }
    const aligned = new Uint8Array(bytes.byteLength);
    aligned.set(bytes);
    return new Float64Array(aligned.buffer);
  }

  const out = new Float64Array(expectedFrames);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < expectedFrames; i += 1) {
    out[i] = view.getFloat64(i * 8, true);
  }
  return out;
}

function encodeLosslessSeries(values: Float64Array): string {
  const raw = float64ToLittleEndianBytes(values);
  const compressed = deflateBytes(raw);
  return bytesToBase64Url(compressed);
}

function decodeLosslessSeries(encoded: string, expectedFrames: number): Float64Array {
  const compressed = base64UrlToBytes(encoded);
  const raw = inflateBytes(compressed);
  return littleEndianBytesToFloat64(raw, expectedFrames);
}

function filterLayoutForDatasets(
  panes: EditorPaneState[],
  layoutTree: LayoutNode | null,
  activePaneId: string | null,
  includedIds: ReadonlySet<string>,
): { panes: EditorPaneState[]; layoutTree: LayoutNode | null; activePaneId: string | null } {
  const survivingPanes: EditorPaneState[] = [];
  let nextTree = cloneLayoutTree(layoutTree);

  for (const pane of clonePanes(panes)) {
    const tabs: EditorTab[] = [];
    for (const tab of pane.tabs) {
      if (tab.kind === 'graph') {
        const filteredIds = tab.datasetIds.filter((id) => includedIds.has(id));
        if (filteredIds.length > 0) {
          tabs.push({ ...tab, datasetIds: filteredIds });
        }
      } else if (tab.kind === 'formula' || tab.kind === 'formula-editor') {
        tabs.push(tab);
      } else if (includedIds.has(tab.datasetId)) {
        tabs.push(tab);
      }
    }

    if (tabs.length > 0) {
      const activeStillExists = tabs.some((tab) => tab.id === pane.activeTabId);
      survivingPanes.push({
        id: pane.id,
        tabs,
        activeTabId: activeStillExists ? pane.activeTabId : tabs[0].id,
      });
    } else if (nextTree !== null) {
      nextTree = removeLeafFromTree(nextTree, pane.id);
    }
  }

  const nextActivePaneId =
    activePaneId !== null && survivingPanes.some((pane) => pane.id === activePaneId)
      ? activePaneId
      : (survivingPanes[0]?.id ?? null);

  return {
    panes: survivingPanes,
    layoutTree: survivingPanes.length > 0 ? nextTree : null,
    activePaneId: nextActivePaneId,
  };
}

function buildSuggestedFilename(datasets: WorkspaceDataset[], quality: ShareBundleQuality): string {
  const rawStem = datasets[0]?.name ?? 'workspace';
  const cleaned = rawStem
    .replace(/\.json$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const stem = cleaned.length > 0 ? cleaned : 'workspace';
  return `${stem}-${quality}.metrics-bundle.json`;
}

export function formatBundleBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }

  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }

  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) {
    return `${kilobytes.toFixed(1)} KB`;
  }

  return `${(kilobytes / 1024).toFixed(2)} MB`;
}

export function buildShareBundle(input: BuildShareBundleInput): ShareBundleBuildResult {
  const { options } = input;
  const selectedDatasets =
    options.datasetIds && options.datasetIds.length > 0
      ? input.datasets.filter((dataset) => options.datasetIds!.includes(dataset.id))
      : input.datasets;

  if (selectedDatasets.length === 0) {
    throw new Error('Select at least one dataset to export a workspace bundle.');
  }

  const windowOnly = options.windowOnly === true;
  const sliceStart = windowOnly ? input.windowStart : 0;
  const sliceEndExclusive = windowOnly ? input.windowEnd + 1 : input.frameCount;
  const exportedFrames = Math.max(0, sliceEndExclusive - sliceStart);
  if (exportedFrames === 0) {
    throw new Error('Cannot export a workspace bundle with zero frames.');
  }

  const nextStartFrameOffset = windowOnly ? input.startFrameOffset + input.windowStart : input.startFrameOffset;
  const nextWindowStart = windowOnly ? 0 : input.windowStart;
  const nextWindowEnd = windowOnly ? Math.max(exportedFrames - 1, 0) : input.windowEnd;
  const clipStart = windowOnly ? nextStartFrameOffset : undefined;
  const clipEnd = windowOnly ? input.startFrameOffset + input.windowEnd : undefined;
  const resolvedHighlights = normalizeBundleHighlights(input.highlightRanges, clipStart, clipEnd);

  const includeLayout = options.includeLayout !== false;
  const includedIds = new Set(selectedDatasets.map((dataset) => dataset.id));
  const layoutState = includeLayout
    ? filterLayoutForDatasets(input.panes, input.layoutTree, input.activePaneId, includedIds)
    : { panes: [], layoutTree: null, activePaneId: null };

  const exportedAt = input.now ?? Date.now();
  const baseFields: ShareBundleCommon = {
    format: SHARE_BUNDLE_FORMAT,
    version: SHARE_BUNDLE_VERSION,
    exportedAt,
    startFrameOffset: nextStartFrameOffset,
    windowStart: nextWindowStart,
    windowEnd: nextWindowEnd,
    fps: input.fps,
    highlightRanges: resolvedHighlights,
    paneOrientation: input.paneOrientation,
    activePaneId: layoutState.activePaneId,
    layoutTree: layoutState.layoutTree,
    panes: layoutState.panes,
  };

  let document: ShareBundleDocument;
  let maxErrorByMetric: MetricErrorBounds | null = null;

  if (options.quality === 'lossless') {
    const datasets: ShareBundleLosslessDataset[] = selectedDatasets.map((dataset) => {
      const primary = windowOnly ? dataset.primary.subarray(sliceStart, sliceEndExclusive) : dataset.primary;
      const qnorm =
        dataset.qnorm !== null
          ? windowOnly
            ? dataset.qnorm.subarray(sliceStart, sliceEndExclusive)
            : dataset.qnorm
          : null;
      const infNorm =
        dataset.infNorm !== null
          ? windowOnly
            ? dataset.infNorm.subarray(sliceStart, sliceEndExclusive)
            : dataset.infNorm
          : null;

      return {
        id: dataset.id,
        name: dataset.name,
        metric: dataset.metric,
        metricInferred: dataset.metricInferred,
        qnormExp: dataset.qnormExp,
        frameCount: primary.length,
        outlierSigma: dataset.outlierSigma,
        primaryData: encodeLosslessSeries(primary),
        qnormData: qnorm !== null ? encodeLosslessSeries(qnorm) : null,
        infNormData: infNorm !== null ? encodeLosslessSeries(infNorm) : null,
      };
    });

    document = {
      ...baseFields,
      quality: 'lossless',
      datasets,
    };
  } else {
    const request = buildShareEncodeRequest({
      datasets: input.datasets,
      panes: input.panes,
      layoutTree: input.layoutTree,
      paneOrientation: input.paneOrientation,
      frameCount: input.frameCount,
      startFrameOffset: input.startFrameOffset,
      windowStart: input.windowStart,
      windowEnd: input.windowEnd,
      fps: input.fps,
      highlightRanges: input.highlightRanges,
      options: {
        precision: options.quality,
        datasetIds: options.datasetIds,
        includeLayout,
        windowOnly,
      },
    });
    const encoded = encodeBundlePayload(request);
    if (!encoded.allowed || encoded.encoded === null) {
      throw new Error(encoded.reason ?? 'Bundle payload exceeds the maximum allowed bundle size.');
    }

    maxErrorByMetric = encoded.maxErrorByMetric;
    document = {
      ...baseFields,
      quality: options.quality,
      compressedCodecPayload: encoded.encoded,
      datasetMeta: selectedDatasets.map((dataset) => ({
        id: dataset.id,
        outlierSigma: dataset.outlierSigma,
        metricInferred: dataset.metricInferred,
      })),
    };
  }

  const json = JSON.stringify(document);
  const byteLength = new TextEncoder().encode(json).byteLength;

  return {
    quality: options.quality,
    json,
    byteLength,
    suggestedFilename: buildSuggestedFilename(selectedDatasets, options.quality),
    datasetCount: selectedDatasets.length,
    frameCount: exportedFrames,
    maxErrorByMetric,
  };
}

export function isShareBundleJson(raw: string): boolean {
  const trimmed = raw.trimStart();
  if (!trimmed.startsWith('{') || !trimmed.includes(SHARE_BUNDLE_FORMAT)) {
    return false;
  }

  try {
    const parsed = JSON.parse(trimmed) as { format?: unknown };
    return parsed !== null && typeof parsed === 'object' && parsed.format === SHARE_BUNDLE_FORMAT;
  } catch {
    return false;
  }
}

function parseOptionalOrientation(value: unknown): PaneOrientation {
  return value === 'vertical' ? 'vertical' : 'horizontal';
}

function parseOptionalFps(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function parseNonNegativeInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : fallback;
}

const MAX_BUNDLE_HIGHLIGHTS = 32;

function normalizeBundleHighlights(
  ranges: readonly HighlightRange[] | undefined,
  clipGlobalStart?: number,
  clipGlobalEnd?: number,
): HighlightRange[] {
  if (!ranges || ranges.length === 0) {
    return [];
  }

  const normalized: HighlightRange[] = [];
  for (const range of ranges) {
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end)) {
      continue;
    }

    let start = Math.max(0, Math.trunc(Math.min(range.start, range.end)));
    let end = Math.max(start, Math.trunc(Math.max(range.start, range.end)));

    if (clipGlobalStart !== undefined && clipGlobalEnd !== undefined) {
      if (end < clipGlobalStart || start > clipGlobalEnd) {
        continue;
      }
      start = Math.max(start, clipGlobalStart);
      end = Math.min(end, clipGlobalEnd);
    }

    const entry: HighlightRange = { start, end };
    if (typeof range.id === 'string' && range.id.trim().length > 0) {
      entry.id = range.id.trim();
    }
    if (typeof range.label === 'string' && range.label.trim().length > 0) {
      entry.label = range.label.trim();
    }
    if (typeof range.color === 'string' && range.color.trim().length > 0) {
      entry.color = range.color.trim();
    }
    if (Array.isArray(range.datasetIds)) {
      entry.datasetIds = range.datasetIds.filter((id): id is string => typeof id === 'string' && id.length > 0);
    } else if (range.datasetIds === null) {
      entry.datasetIds = null;
    }

    normalized.push(entry);
    if (normalized.length >= MAX_BUNDLE_HIGHLIGHTS) {
      break;
    }
  }

  return normalized;
}

function parseOptionalHighlights(value: unknown): HighlightRange[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const rawRanges: HighlightRange[] = [];
  for (const item of value) {
    if (item !== null && typeof item === 'object') {
      const candidate = item as {
        id?: unknown;
        start?: unknown;
        end?: unknown;
        label?: unknown;
        color?: unknown;
        datasetIds?: unknown;
      };
      if (typeof candidate.start === 'number' && typeof candidate.end === 'number') {
        const range: HighlightRange = { start: candidate.start, end: candidate.end };
        if (typeof candidate.id === 'string') {
          range.id = candidate.id;
        }
        if (typeof candidate.label === 'string') {
          range.label = candidate.label;
        }
        if (typeof candidate.color === 'string') {
          range.color = candidate.color;
        }
        if (Array.isArray(candidate.datasetIds)) {
          range.datasetIds = candidate.datasetIds.filter((id): id is string => typeof id === 'string');
        } else if (candidate.datasetIds === null) {
          range.datasetIds = null;
        }
        rawRanges.push(range);
      }
    }
  }

  return normalizeBundleHighlights(rawRanges);
}

function parseOptionalPanes(value: unknown): EditorPaneState[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const panes: EditorPaneState[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') {
      continue;
    }
    const candidate = entry as Partial<EditorPaneState>;
    if (typeof candidate.id !== 'string' || !Array.isArray(candidate.tabs)) {
      continue;
    }
    panes.push({
      id: candidate.id,
      activeTabId: typeof candidate.activeTabId === 'string' ? candidate.activeTabId : null,
      tabs: candidate.tabs as EditorTab[],
    });
  }

  return clonePanes(panes);
}

function parseOptionalLayoutTree(value: unknown): LayoutNode | null {
  if (value === null || typeof value !== 'object') {
    return null;
  }

  const node = value as Partial<LayoutNode>;
  if (node.kind === 'leaf' && typeof node.paneId === 'string') {
    return { kind: 'leaf', paneId: node.paneId };
  }

  if (
    node.kind === 'split' &&
    typeof node.id === 'string' &&
    (node.orientation === 'horizontal' || node.orientation === 'vertical') &&
    typeof node.ratio === 'number' &&
    Number.isFinite(node.ratio)
  ) {
    const first = parseOptionalLayoutTree(node.first);
    const second = parseOptionalLayoutTree(node.second);
    if (first !== null && second !== null) {
      return {
        kind: 'split',
        id: node.id,
        orientation: node.orientation,
        ratio: Math.max(0.15, Math.min(0.85, node.ratio)),
        first,
        second,
      };
    }
  }

  return null;
}

export function parseShareBundle(raw: string): ParsedShareBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON in workspace bundle.');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Workspace bundle must be a JSON object.');
  }

  const record = parsed as Record<string, unknown>;
  if (record.format !== SHARE_BUNDLE_FORMAT) {
    throw new Error('Unrecognized workspace bundle format.');
  }

  if (record.version !== SHARE_BUNDLE_VERSION) {
    throw new Error(`Unsupported workspace bundle version: ${String(record.version)}.`);
  }

  const quality = record.quality;
  if (typeof quality !== 'string' || !VALID_QUALITIES.has(quality as ShareBundleQuality)) {
    throw new Error(`Invalid workspace bundle quality: ${String(quality)}.`);
  }

  const bundleQuality = quality as ShareBundleQuality;
  const panes = parseOptionalPanes(record.panes);
  const layoutTree = parseOptionalLayoutTree(record.layoutTree);
  const activePaneId = typeof record.activePaneId === 'string' ? record.activePaneId : null;
  const paneOrientation = parseOptionalOrientation(record.paneOrientation);

  if (bundleQuality === 'lossless') {
    if (!Array.isArray(record.datasets) || record.datasets.length === 0) {
      throw new Error('Lossless workspace bundle contains no datasets.');
    }

    const datasets: ParsedShareBundleDataset[] = [];
    let expectedFrames: number | null = null;

    for (let index = 0; index < record.datasets.length; index += 1) {
      const entry = record.datasets[index];
      if (entry === null || typeof entry !== 'object') {
        throw new Error(`Dataset entry #${index + 1} is invalid.`);
      }

      const ds = entry as Record<string, unknown>;
      if (typeof ds.name !== 'string' || ds.name.trim().length === 0) {
        throw new Error(`Dataset entry #${index + 1} is missing a valid name.`);
      }
      if (typeof ds.metric !== 'string' || !VALID_METRICS.has(ds.metric as MetricKind)) {
        throw new Error(`Dataset "${ds.name}" has an invalid metric type.`);
      }
      if (typeof ds.frameCount !== 'number' || !Number.isInteger(ds.frameCount) || ds.frameCount <= 0) {
        throw new Error(`Dataset "${ds.name}" has an invalid frameCount.`);
      }
      if (typeof ds.primaryData !== 'string' || ds.primaryData.length === 0) {
        throw new Error(`Dataset "${ds.name}" is missing primaryData.`);
      }

      if (expectedFrames === null) {
        expectedFrames = ds.frameCount;
      } else if (ds.frameCount !== expectedFrames) {
        throw new Error(`Dataset "${ds.name}" frame count mismatch: expected ${expectedFrames}, got ${ds.frameCount}.`);
      }

      const primary = decodeLosslessSeries(ds.primaryData, ds.frameCount);
      const qnorm = typeof ds.qnormData === 'string' ? decodeLosslessSeries(ds.qnormData, ds.frameCount) : null;
      const infNorm = typeof ds.infNormData === 'string' ? decodeLosslessSeries(ds.infNormData, ds.frameCount) : null;
      const columnCount = 1 + (qnorm !== null ? 1 : 0) + (infNorm !== null ? 1 : 0);
      const outlierSigma =
        typeof ds.outlierSigma === 'number' && Number.isFinite(ds.outlierSigma) && ds.outlierSigma > 0
          ? ds.outlierSigma
          : 3.5;

      datasets.push({
        id: typeof ds.id === 'string' && ds.id.length > 0 ? ds.id : `ds-${index + 1}`,
        name: ds.name,
        metric: ds.metric as MetricKind,
        metricInferred: ds.metricInferred === true,
        frameCount: primary.length,
        columnCount,
        qnormExp: parseNonNegativeInt(ds.qnormExp, 0),
        outlierSigma,
        primary,
        qnorm,
        infNorm,
      });
    }

    const maxFrame = Math.max((expectedFrames ?? 1) - 1, 0);
    const startFrameOffset = parseNonNegativeInt(record.startFrameOffset, 0);
    const windowStart = Math.min(maxFrame, parseNonNegativeInt(record.windowStart, 0));
    const windowEnd = Math.max(windowStart, Math.min(maxFrame, parseNonNegativeInt(record.windowEnd, maxFrame)));

    return {
      quality: 'lossless',
      datasets,
      layoutTree,
      panes,
      fallbackLayout: null,
      activePaneId,
      paneOrientation,
      startFrameOffset,
      windowStart,
      windowEnd,
      fps: parseOptionalFps(record.fps),
      highlightRanges: parseOptionalHighlights(record.highlightRanges),
    };
  }

  if (typeof record.compressedCodecPayload !== 'string' || record.compressedCodecPayload.length === 0) {
    throw new Error('Compressed workspace bundle is missing compressedCodecPayload.');
  }

  const decoded = decodeBundlePayload(record.compressedCodecPayload);
  if (decoded.datasets.length === 0) {
    throw new Error('Compressed workspace bundle contains no datasets.');
  }

  const rawMeta = Array.isArray(record.datasetMeta) ? (record.datasetMeta as Partial<ShareBundleDatasetMeta>[]) : [];
  const datasets: ParsedShareBundleDataset[] = decoded.datasets.map((parsedDs, index) => {
    const meta = rawMeta[index];
    const outlierSigma =
      typeof meta?.outlierSigma === 'number' && Number.isFinite(meta.outlierSigma) && meta.outlierSigma > 0
        ? meta.outlierSigma
        : 3.5;

    return {
      id: typeof meta?.id === 'string' && meta.id.length > 0 ? meta.id : `ds-${index + 1}`,
      name: parsedDs.name,
      metric: parsedDs.metric,
      metricInferred: meta?.metricInferred === true ? true : parsedDs.metricInferred,
      frameCount: parsedDs.frameCount,
      columnCount: parsedDs.columnCount,
      qnormExp: parsedDs.qnormExp,
      outlierSigma,
      primary: parsedDs.primary,
      qnorm: parsedDs.qnorm,
      infNorm: parsedDs.infNorm,
    };
  });

  const maxFrame = Math.max(datasets[0].frameCount - 1, 0);
  const startFrameOffset = parseNonNegativeInt(record.startFrameOffset, decoded.startFrameOffset);
  const defaultWinStart = decoded.windowStart ?? 0;
  const defaultWinEnd = decoded.windowEnd ?? maxFrame;
  const windowStart = Math.min(maxFrame, parseNonNegativeInt(record.windowStart, defaultWinStart));
  const windowEnd = Math.max(windowStart, Math.min(maxFrame, parseNonNegativeInt(record.windowEnd, defaultWinEnd)));
  const fps = record.fps !== undefined ? parseOptionalFps(record.fps) : decoded.fps;
  const highlightRanges = Array.isArray(record.highlightRanges)
    ? parseOptionalHighlights(record.highlightRanges)
    : decoded.highlightRanges;

  return {
    quality: bundleQuality,
    datasets,
    layoutTree,
    panes,
    fallbackLayout: decoded.layout,
    activePaneId,
    paneOrientation:
      record.paneOrientation !== undefined ? paneOrientation : (decoded.layout?.orientation ?? 'horizontal'),
    startFrameOffset,
    windowStart,
    windowEnd,
    fps,
    highlightRanges,
  };
}

function isAbortError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('name' in error)) {
    return false;
  }

  return (error as { name?: unknown }).name === 'AbortError';
}

export async function downloadShareBundle(
  json: string,
  filename = DEFAULT_SHARE_BUNDLE_FILENAME,
): Promise<SaveShareBundleOutcome> {
  const blob = new Blob([json], { type: 'application/json' });

  if (typeof window !== 'undefined') {
    const savePicker = (window as WindowWithSaveFilePicker).showSaveFilePicker;
    if (typeof savePicker === 'function') {
      try {
        const handle = await savePicker.call(window, {
          suggestedName: filename,
          types: [
            {
              description: 'Video Metrics Dashboard',
              accept: { 'application/json': ['.json'] },
            },
          ],
        });
        const writable = await handle.createWritable();

        try {
          await writable.write(blob);
          await writable.close();
        } catch (writeError) {
          if (typeof writable.abort === 'function') {
            await writable.abort().catch(() => undefined);
          }
          throw writeError;
        }

        return 'saved';
      } catch (error: unknown) {
        if (isAbortError(error)) {
          return 'cancelled';
        }
        throw error;
      }
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }

  return 'saved';
}
