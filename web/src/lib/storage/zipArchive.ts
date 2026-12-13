import { buildShareBundle, isShareBundleJson, parseShareBundle, type ParsedShareBundle } from '../shareBundle';
import type { WorkspaceDataset } from '../types';
import { deflateBytes, inflateBytes } from '../wasm/client';
import {
  cloneLayoutTree,
  clonePanes,
  createIndexedDbSessionsAdapter,
  saveWorkspaceSession,
  toFloat32Array,
  toFloat64Array,
  type SavedSessionDataset,
  type SavedSessionMetadata,
  type SavedSessionRecord,
  type SavedSessionSnapshot,
  type SessionsStorageAdapter,
} from './sessionsDb';

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;

const ZIP_VERSION_NEEDED = 20;
const ZIP_UTF8_FLAG = 0x0800;
const ZIP_ENCRYPTED_FLAG = 0x0001;
const ZIP_METHOD_STORE = 0;
const ZIP_METHOD_DEFLATE = 8;

const LOCAL_HEADER_FIXED_BYTES = 30;
const CENTRAL_HEADER_FIXED_BYTES = 46;
const EOCD_FIXED_BYTES = 22;
const MAX_ZIP_COMMENT_BYTES = 65535;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

export const DEFAULT_MAX_ZIP_ENTRIES = 256;
export const DEFAULT_MAX_ZIP_ENTRY_BYTES = 32 * 1024 * 1024;
export const DEFAULT_MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

export interface ExtractZipOptions {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalUncompressedBytes?: number;
}

export interface SessionsBackupZipResult {
  zipBytes: Uint8Array;
  filename: string;
  sessionCount: number;
  entryNames: string[];
}

export interface ImportedZipSession {
  metadata: SavedSessionMetadata;
  bundle: ParsedShareBundle;
  entryName: string;
}

export interface ImportSessionsFromZipError {
  entryName: string;
  message: string;
}

export interface ImportSessionsFromZipResult {
  importedSessions: ImportedZipSession[];
  errors: ImportSessionsFromZipError[];
}

const CRC32_TABLE = buildCrc32Table();

function buildCrc32Table(): Uint32Array {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
}

/** Computes the standard IEEE 802.3 CRC32 checksum of a byte buffer. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    const tableIndex = (crc ^ bytes[index]) & 0xff;
    crc = CRC32_TABLE[tableIndex] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimestamp(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

interface PreparedZipEntry {
  nameBytes: Uint8Array;
  payload: Uint8Array;
  method: number;
  checksum: number;
  uncompressedSize: number;
  compressedSize: number;
  localHeaderOffset: number;
}

/** Packs entries into a standard PKZIP archive using raw DEFLATE with automatic STORE fallback. */
export function createZipArchive(entries: ZipEntry[], now: Date = new Date()): Uint8Array {
  if (entries.length > MAX_UINT16) {
    throw new Error(`ZIP archive cannot exceed ${MAX_UINT16} entries.`);
  }

  const { dosTime, dosDate } = toDosTimestamp(now);
  const prepared: PreparedZipEntry[] = [];
  let localSectionBytes = 0;
  let centralSectionBytes = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(entry.name);
    if (nameBytes.byteLength === 0 || nameBytes.byteLength > MAX_UINT16) {
      throw new Error(`Invalid ZIP entry name "${entry.name}".`);
    }

    const uncompressedSize = entry.data.byteLength;
    const checksum = crc32(entry.data);

    let method = ZIP_METHOD_STORE;
    let payload = entry.data;
    if (uncompressedSize > 0) {
      const deflated = deflateBytes(entry.data);
      if (deflated.byteLength < uncompressedSize) {
        method = ZIP_METHOD_DEFLATE;
        payload = deflated;
      }
    }

    const compressedSize = payload.byteLength;
    const localHeaderOffset = localSectionBytes;
    prepared.push({
      nameBytes,
      payload,
      method,
      checksum,
      uncompressedSize,
      compressedSize,
      localHeaderOffset,
    });

    localSectionBytes += LOCAL_HEADER_FIXED_BYTES + nameBytes.byteLength + compressedSize;
    centralSectionBytes += CENTRAL_HEADER_FIXED_BYTES + nameBytes.byteLength;
  }

  const totalBytes = localSectionBytes + centralSectionBytes + EOCD_FIXED_BYTES;
  const output = new Uint8Array(totalBytes);
  const view = new DataView(output.buffer);

  let cursor = 0;
  for (const item of prepared) {
    view.setUint32(cursor, LOCAL_FILE_HEADER_SIG, true);
    view.setUint16(cursor + 4, ZIP_VERSION_NEEDED, true);
    view.setUint16(cursor + 6, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 8, item.method, true);
    view.setUint16(cursor + 10, dosTime, true);
    view.setUint16(cursor + 12, dosDate, true);
    view.setUint32(cursor + 14, item.checksum, true);
    view.setUint32(cursor + 18, item.compressedSize, true);
    view.setUint32(cursor + 22, item.uncompressedSize, true);
    view.setUint16(cursor + 26, item.nameBytes.byteLength, true);
    view.setUint16(cursor + 28, 0, true);
    cursor += LOCAL_HEADER_FIXED_BYTES;

    output.set(item.nameBytes, cursor);
    cursor += item.nameBytes.byteLength;

    output.set(item.payload, cursor);
    cursor += item.compressedSize;
  }

  const centralDirOffset = cursor;
  for (const item of prepared) {
    view.setUint32(cursor, CENTRAL_DIR_HEADER_SIG, true);
    view.setUint16(cursor + 4, ZIP_VERSION_NEEDED, true);
    view.setUint16(cursor + 6, ZIP_VERSION_NEEDED, true);
    view.setUint16(cursor + 8, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 10, item.method, true);
    view.setUint16(cursor + 12, dosTime, true);
    view.setUint16(cursor + 14, dosDate, true);
    view.setUint32(cursor + 16, item.checksum, true);
    view.setUint32(cursor + 20, item.compressedSize, true);
    view.setUint32(cursor + 24, item.uncompressedSize, true);
    view.setUint16(cursor + 28, item.nameBytes.byteLength, true);
    view.setUint16(cursor + 30, 0, true);
    view.setUint16(cursor + 32, 0, true);
    view.setUint16(cursor + 34, 0, true);
    view.setUint16(cursor + 36, 0, true);
    view.setUint32(cursor + 38, 0, true);
    view.setUint32(cursor + 42, item.localHeaderOffset, true);
    cursor += CENTRAL_HEADER_FIXED_BYTES;

    output.set(item.nameBytes, cursor);
    cursor += item.nameBytes.byteLength;
  }

  view.setUint32(cursor, EOCD_SIG, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, centralSectionBytes, true);
  view.setUint32(cursor + 16, centralDirOffset, true);
  view.setUint16(cursor + 20, 0, true);

  return output;
}

function findEndOfCentralDirectory(zipBytes: Uint8Array, view: DataView): number {
  if (zipBytes.byteLength < EOCD_FIXED_BYTES) {
    throw new Error('Invalid ZIP archive: file is too small.');
  }

  const maxStart = zipBytes.byteLength - EOCD_FIXED_BYTES;
  const minStart = Math.max(0, maxStart - MAX_ZIP_COMMENT_BYTES);

  for (let offset = maxStart; offset >= minStart; offset -= 1) {
    if (view.getUint32(offset, true) !== EOCD_SIG) {
      continue;
    }

    const commentLength = view.getUint16(offset + 20, true);
    if (offset + EOCD_FIXED_BYTES + commentLength === zipBytes.byteLength) {
      return offset;
    }
  }

  throw new Error('Invalid ZIP archive: end of central directory record not found.');
}

/** Extracts entries from a PKZIP archive (STORE and raw DEFLATE) with CRC32 and size-bound checks. */
export function extractZipArchive(zipBytes: Uint8Array, options: ExtractZipOptions = {}): ZipEntry[] {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ZIP_ENTRIES;
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ZIP_ENTRY_BYTES;
  const maxTotalUncompressedBytes = options.maxTotalUncompressedBytes ?? DEFAULT_MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES;

  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const eocdOffset = findEndOfCentralDirectory(zipBytes, view);

  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const centralDirDisk = view.getUint16(eocdOffset + 6, true);
  const diskEntries = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirSize = view.getUint32(eocdOffset + 12, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);

  if (diskNumber !== 0 || centralDirDisk !== 0 || diskEntries !== totalEntries) {
    throw new Error('Unsupported multi-disk ZIP archive.');
  }

  if (totalEntries === MAX_UINT16 || centralDirSize === MAX_UINT32 || centralDirOffset === MAX_UINT32) {
    throw new Error('Unsupported ZIP64 archive.');
  }

  if (totalEntries > maxEntries) {
    throw new Error(`ZIP archive exceeds maximum entry limit of ${maxEntries}.`);
  }

  if (centralDirOffset + centralDirSize > eocdOffset) {
    throw new Error('Invalid ZIP archive: central directory extends past end of file.');
  }

  const entries: ZipEntry[] = [];
  let cursor = centralDirOffset;
  let totalUncompressedBytes = 0;

  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + CENTRAL_HEADER_FIXED_BYTES > centralDirOffset + centralDirSize) {
      throw new Error('Invalid ZIP archive: truncated central directory entry.');
    }

    if (view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIG) {
      throw new Error('Invalid ZIP archive: corrupt central directory signature.');
    }

    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameStart = cursor + CENTRAL_HEADER_FIXED_BYTES;
    const nextCursor = nameStart + nameLength + extraLength + commentLength;
    if (nextCursor > centralDirOffset + centralDirSize) {
      throw new Error('Invalid ZIP archive: central directory entry exceeds bounds.');
    }

    const name = textDecoder.decode(zipBytes.subarray(nameStart, nameStart + nameLength));
    cursor = nextCursor;

    if ((flags & ZIP_ENCRYPTED_FLAG) !== 0) {
      throw new Error(`Unsupported encrypted ZIP entry "${name}".`);
    }

    if (name.endsWith('/')) {
      continue;
    }

    if (uncompressedSize > maxEntryBytes) {
      throw new Error(`ZIP entry "${name}" exceeds maximum uncompressed size limit.`);
    }

    if (totalUncompressedBytes + uncompressedSize > maxTotalUncompressedBytes) {
      throw new Error('ZIP archive exceeds maximum total uncompressed size limit.');
    }

    if (localHeaderOffset + LOCAL_HEADER_FIXED_BYTES > centralDirOffset) {
      throw new Error(`Invalid ZIP archive: local header for "${name}" is out of bounds.`);
    }

    if (view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_HEADER_SIG) {
      throw new Error(`Invalid ZIP archive: corrupt local file header for "${name}".`);
    }

    const localNameLength = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLength = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + LOCAL_HEADER_FIXED_BYTES + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;

    if (dataEnd > centralDirOffset || dataEnd > zipBytes.byteLength) {
      throw new Error(`Invalid ZIP archive: compressed data for "${name}" is out of bounds.`);
    }

    const rawPayload = zipBytes.subarray(dataStart, dataEnd);
    let data: Uint8Array;

    if (method === ZIP_METHOD_STORE) {
      if (compressedSize !== uncompressedSize) {
        throw new Error(`Invalid ZIP archive: stored size mismatch for "${name}".`);
      }
      data = rawPayload.slice();
    } else if (method === ZIP_METHOD_DEFLATE) {
      data = inflateBytes(rawPayload);
      if (data.byteLength !== uncompressedSize) {
        throw new Error(`Invalid ZIP archive: uncompressed size mismatch for "${name}".`);
      }
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for "${name}".`);
    }

    totalUncompressedBytes += data.byteLength;
    if (totalUncompressedBytes > maxTotalUncompressedBytes) {
      throw new Error('ZIP archive exceeds maximum total uncompressed size limit.');
    }

    const actualCrc = crc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(`Corrupt ZIP entry "${name}": CRC32 checksum mismatch.`);
    }

    entries.push({ name, data });
  }

  return entries;
}

export function sanitizeSessionFilename(rawName: string): string {
  const withoutExtension = rawName.trim().replace(/\.json$/i, '');
  const sanitized = withoutExtension
    .replace(/[/\\:*?"<>|\x00-\x1f]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.-]+|[\s.-]+$/g, '')
    .slice(0, 96);

  return sanitized.length > 0 ? sanitized : 'session';
}

export function formatBackupZipFilename(now: Date = new Date()): string {
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `video-metrics-sessions-${year}-${month}-${day}.zip`;
}

function savedDatasetToLosslessInput(dataset: SavedSessionDataset): WorkspaceDataset {
  const primary = toFloat64Array(dataset.primary);
  const qnorm = dataset.qnorm !== null ? toFloat64Array(dataset.qnorm) : null;
  const infNorm = dataset.infNorm !== null ? toFloat64Array(dataset.infNorm) : null;
  const columnCount = 1 + (qnorm !== null ? 1 : 0) + (infNorm !== null ? 1 : 0);

  return {
    id: dataset.id,
    name: dataset.name,
    metric: dataset.metric,
    metricInferred: dataset.metricInferred,
    frameCount: dataset.frameCount,
    columnCount,
    primary,
    qnorm,
    infNorm,
    qnormExp: dataset.qnormExp,
    color: '',
    report: null as unknown as WorkspaceDataset['report'],
    outlierSigma: dataset.outlierSigma,
  };
}

/** Serializes a saved session record as a standalone lossless video-metrics-bundle JSON string. */
export function serializeSavedSessionToLosslessBundle(record: SavedSessionRecord): string {
  const { snapshot } = record;
  const datasets = snapshot.datasets.map((dataset) => savedDatasetToLosslessInput(dataset));
  const frameCount = datasets[0]?.frameCount ?? 0;

  const built = buildShareBundle({
    datasets,
    panes: snapshot.panes,
    layoutTree: snapshot.layoutTree,
    activePaneId: snapshot.activePaneId,
    paneOrientation: snapshot.paneOrientation,
    frameCount,
    startFrameOffset: snapshot.startFrameOffset,
    windowStart: snapshot.windowStart,
    windowEnd: snapshot.windowEnd,
    fps: snapshot.fps,
    highlightRanges: [],
    options: {
      quality: 'lossless',
      includeLayout: true,
      windowOnly: false,
    },
    now: record.savedAt,
  });

  return built.json;
}

function deduplicateJsonFilename(stem: string, usedLowerNames: Set<string>): string {
  let candidate = `${stem}.json`;
  let suffix = 2;
  while (usedLowerNames.has(candidate.toLowerCase())) {
    candidate = `${stem}-${suffix}.json`;
    suffix += 1;
  }
  usedLowerNames.add(candidate.toLowerCase());
  return candidate;
}

/** Reads all saved sessions without mutating lastUsedAt and packs them into a lossless backup ZIP. */
export async function buildSessionsBackupZip(
  adapter: SessionsStorageAdapter = createIndexedDbSessionsAdapter(),
  now: Date = new Date(),
): Promise<SessionsBackupZipResult> {
  const sessionsMeta = await adapter.listSessions();
  const entries: ZipEntry[] = [];
  const usedLowerNames = new Set<string>();

  for (const meta of sessionsMeta) {
    const record = await adapter.getSession(meta.id);
    if (record === null || record.snapshot.datasets.length === 0) {
      continue;
    }

    const json = serializeSavedSessionToLosslessBundle(record);
    const stem = sanitizeSessionFilename(record.name);
    const entryName = deduplicateJsonFilename(stem, usedLowerNames);
    const data = textEncoder.encode(json);
    entries.push({ name: entryName, data });
  }

  if (entries.length === 0) {
    throw new Error('No saved sessions available to export.');
  }

  const zipBytes = createZipArchive(entries, now);
  const filename = formatBackupZipFilename(now);
  const entryNames = entries.map((entry) => entry.name);

  return {
    zipBytes,
    filename,
    sessionCount: entries.length,
    entryNames,
  };
}

export function downloadZipArchive(zipBytes: Uint8Array, filename: string): string {
  const copy = new Uint8Array(zipBytes.byteLength);
  copy.set(zipBytes);
  const blob = new Blob([copy], { type: 'application/zip' });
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

  return filename;
}

function countNonFinite(values: Float64Array | Float32Array): number {
  let count = 0;
  for (let index = 0; index < values.length; index += 1) {
    if (!Number.isFinite(values[index])) {
      count += 1;
    }
  }
  return count;
}

function bundleToSavedSnapshot(bundle: ParsedShareBundle): SavedSessionSnapshot {
  const datasets: SavedSessionDataset[] = bundle.datasets.map((dataset) => ({
    id: dataset.id,
    name: dataset.name,
    filename: dataset.name,
    metric: dataset.metric,
    metricInferred: dataset.metricInferred,
    qnormExp: dataset.qnormExp,
    frameCount: dataset.frameCount,
    nonFiniteCount: countNonFinite(dataset.primary),
    outlierSigma: dataset.outlierSigma,
    primary: toFloat32Array(dataset.primary),
    qnorm: dataset.qnorm !== null ? toFloat32Array(dataset.qnorm) : null,
    infNorm: dataset.infNorm !== null ? toFloat32Array(dataset.infNorm) : null,
  }));

  return {
    version: 1,
    datasets,
    layoutTree: cloneLayoutTree(bundle.layoutTree),
    panes: clonePanes(bundle.panes),
    activePaneId: bundle.activePaneId,
    paneOrientation: bundle.paneOrientation,
    startFrameOffset: bundle.startFrameOffset,
    windowStart: bundle.windowStart,
    windowEnd: bundle.windowEnd,
    fps: bundle.fps,
  };
}

function deriveSessionNameFromEntry(entryName: string, bundle: ParsedShareBundle): string {
  const baseName = entryName.split('/').pop() ?? entryName;
  const cleaned = baseName
    .replace(/\.metrics-bundle\.json$/i, '')
    .replace(/\.json$/i, '')
    .trim();

  if (cleaned.length > 0) {
    return cleaned;
  }

  return bundle.datasets[0]?.name ?? 'Imported session';
}

function isIgnoredZipEntry(entryName: string): boolean {
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.startsWith('__MACOSX/') || normalized.includes('/__MACOSX/')) {
    return true;
  }

  const baseName = normalized.split('/').pop() ?? '';
  if (baseName.startsWith('._') || !baseName.toLowerCase().endsWith('.json')) {
    return true;
  }

  return false;
}

/** Extracts all valid video-metrics-bundle JSON files from a ZIP backup and saves them as sessions. */
export async function importSessionsFromZip(
  zipBytes: Uint8Array,
  adapter: SessionsStorageAdapter = createIndexedDbSessionsAdapter(),
): Promise<ImportSessionsFromZipResult> {
  const entries = extractZipArchive(zipBytes);
  const importedSessions: ImportedZipSession[] = [];
  const errors: ImportSessionsFromZipError[] = [];

  for (const entry of entries) {
    if (isIgnoredZipEntry(entry.name)) {
      continue;
    }

    const rawText = textDecoder.decode(entry.data);
    if (!isShareBundleJson(rawText)) {
      continue;
    }

    try {
      const bundle = parseShareBundle(rawText);
      const snapshot = bundleToSavedSnapshot(bundle);
      const sessionName = deriveSessionNameFromEntry(entry.name, bundle);
      const metadata = await saveWorkspaceSession({ name: sessionName, snapshot }, adapter);
      importedSessions.push({ metadata, bundle, entryName: entry.name });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push({ entryName: entry.name, message });
    }
  }

  return { importedSessions, errors };
}
