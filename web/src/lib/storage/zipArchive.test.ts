import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { isShareBundleJson, parseShareBundle } from '../shareBundle';
import { WorkspaceStore } from '../store/workspace.svelte';
import type { GraphTab } from '../types';
import { initWasmFromBytes } from '../wasm/client';
import { createMemorySessionsAdapter, saveWorkspaceSession } from './sessionsDb';
import {
  buildSessionsBackupZip,
  crc32,
  createZipArchive,
  extractZipArchive,
  importSessionsFromZip,
  sanitizeSessionFilename,
} from './zipArchive';

const currentDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(currentDir, '../wasm/pkg/metrics_wasm_bg.wasm');

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function makeDemoSession(name: string, fps: number | null, windowStart: number, windowEnd: number) {
  const store = new WorkspaceStore();
  store.loadDemoDatasets();
  store.setFps(fps);
  store.setGlobalWindow(windowStart, windowEnd);
  const firstPane = store.panes[0];
  const firstTab = firstPane.tabs[0] as GraphTab;
  store.updateGraphTab(firstPane.id, firstTab.id, {
    invertY: true,
    showRollingBaseline: true,
    outlierMode: 'prune',
  });
  return {
    name,
    snapshot: store.exportSessionSnapshot(),
  };
}

beforeAll(() => {
  const bytes = readFileSync(wasmPath);
  initWasmFromBytes(bytes);
});

describe('zipArchive', () => {
  it('computes standard IEEE CRC32', () => {
    const checkVector = encoder.encode('123456789');
    expect(crc32(checkVector)).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0x00000000);
  });

  it('round-trips multiple compressed and stored entries through PKZIP format', () => {
    const compressibleText = JSON.stringify({ repeated: 'video-metrics-lossless-'.repeat(400) });
    const tinyBytes = new Uint8Array([1, 2, 3, 4]);
    const emptyBytes = new Uint8Array(0);

    const zipBytes = createZipArchive([
      { name: 'compressible.json', data: encoder.encode(compressibleText) },
      { name: 'tiny.bin', data: tinyBytes },
      { name: 'empty.txt', data: emptyBytes },
      { name: 'unicode-café-日本.json', data: encoder.encode('{"ok":true}') },
    ]);

    // Local file header signature at byte 0.
    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034b50);

    // Compressible entry should actually shrink vs raw bytes.
    expect(zipBytes.byteLength).toBeLessThan(compressibleText.length);

    const extracted = extractZipArchive(zipBytes);
    expect(extracted).toHaveLength(4);
    expect(extracted[0].name).toBe('compressible.json');
    expect(decoder.decode(extracted[0].data)).toBe(compressibleText);
    expect(extracted[1].name).toBe('tiny.bin');
    expect(Array.from(extracted[1].data)).toEqual([1, 2, 3, 4]);
    expect(extracted[2].name).toBe('empty.txt');
    expect(extracted[2].data.byteLength).toBe(0);
    expect(extracted[3].name).toBe('unicode-café-日本.json');
    expect(decoder.decode(extracted[3].data)).toBe('{"ok":true}');
  });

  it('rejects archives with corrupted CRC32 or truncated structure', () => {
    const zipBytes = createZipArchive([{ name: 'session.json', data: encoder.encode('{"hello":"world"}') }]);

    // Corrupt a byte inside the stored payload (after local header + filename).
    const corrupted = zipBytes.slice();
    corrupted[30 + 'session.json'.length] ^= 0xff;
    expect(() => extractZipArchive(corrupted)).toThrow(/CRC32|checksum|inflate|corrupt/i);

    // Truncated archive without EOCD.
    expect(() => extractZipArchive(zipBytes.subarray(0, 20))).toThrow(/ZIP|central directory/i);

    // Random garbage bytes.
    expect(() => extractZipArchive(encoder.encode('not a zip file at all'))).toThrow(/ZIP|central directory/i);
  });

  it('enforces max entry count and uncompressed size limits against zip bombs', () => {
    const entries = Array.from({ length: 5 }, (_, index) => ({
      name: `file-${index}.json`,
      data: encoder.encode('A'.repeat(1024)),
    }));
    const zipBytes = createZipArchive(entries);

    expect(() => extractZipArchive(zipBytes, { maxEntries: 3 })).toThrow(/entries|limit/i);
    expect(() => extractZipArchive(zipBytes, { maxEntryBytes: 512 })).toThrow(/size|limit/i);
    expect(() => extractZipArchive(zipBytes, { maxTotalUncompressedBytes: 2048 })).toThrow(/size|limit/i);
  });

  it('sanitizes session filenames safely', () => {
    expect(sanitizeSessionFilename('AV1 CRF 28: Sweep / Test*')).toBe('AV1 CRF 28- Sweep - Test');
    expect(sanitizeSessionFilename('   ...   ')).toBe('session');
    expect(sanitizeSessionFilename('clip-a.json')).toBe('clip-a');
  });

  it('round-trips multiple lossless saved sessions through ZIP backup and restore without clobbering lastUsedAt', async () => {
    const sourceAdapter = createMemorySessionsAdapter();
    const sessionA = makeDemoSession('AV1 CRF 28 Sweep', 23.976, 40, 200);
    const sessionB = makeDemoSession('AV1 CRF 28 Sweep', 60, 10, 120);
    const sessionC = makeDemoSession('SVT-AV1 / Preset 4', null, 0, 479);

    const savedA = await saveWorkspaceSession(
      { name: sessionA.name, snapshot: sessionA.snapshot, now: 1_700_000_001_000 },
      sourceAdapter,
    );
    const savedB = await saveWorkspaceSession(
      { name: sessionB.name, snapshot: sessionB.snapshot, now: 1_700_000_002_000 },
      sourceAdapter,
    );
    const savedC = await saveWorkspaceSession(
      { name: sessionC.name, snapshot: sessionC.snapshot, now: 1_700_000_003_000 },
      sourceAdapter,
    );

    const backup = await buildSessionsBackupZip(sourceAdapter, new Date(2026, 3, 15));
    expect(backup.sessionCount).toBe(3);
    expect(backup.filename).toBe('video-metrics-sessions-2026-04-15.zip');
    expect(backup.entryNames).toHaveLength(3);
    // Duplicate session names must be deduplicated cleanly.
    expect(new Set(backup.entryNames.map((entry) => entry.toLowerCase())).size).toBe(3);

    // Reading for export must not clobber lastUsedAt on source sessions.
    const listedAfterExport = await sourceAdapter.listSessions();
    const byId = new Map(listedAfterExport.map((meta) => [meta.id, meta]));
    expect(byId.get(savedA.id)?.lastUsedAt).toBe(1_700_000_001_000);
    expect(byId.get(savedB.id)?.lastUsedAt).toBe(1_700_000_002_000);
    expect(byId.get(savedC.id)?.lastUsedAt).toBe(1_700_000_003_000);

    // Every JSON entry inside the ZIP must be a valid standalone lossless video-metrics-bundle.
    const extracted = extractZipArchive(backup.zipBytes);
    expect(extracted).toHaveLength(3);
    for (const entry of extracted) {
      expect(entry.name.endsWith('.json')).toBe(true);
      const rawJson = decoder.decode(entry.data);
      expect(isShareBundleJson(rawJson)).toBe(true);
      const parsed = parseShareBundle(rawJson);
      expect(parsed.quality).toBe('lossless');
      expect(parsed.datasets).toHaveLength(2);
    }

    // Re-import the ZIP into a fresh adapter and verify lossless Float32Array fidelity.
    const targetAdapter = createMemorySessionsAdapter();
    const importResult = await importSessionsFromZip(backup.zipBytes, targetAdapter);
    expect(importResult.errors).toHaveLength(0);
    expect(importResult.importedSessions).toHaveLength(3);

    const restoredList = await targetAdapter.listSessions();
    expect(restoredList).toHaveLength(3);

    const restoredC = restoredList.find((meta) => meta.name.includes('SVT-AV1'));
    expect(restoredC).toBeDefined();
    const restoredRecord = await targetAdapter.getSession(restoredC!.id);
    expect(restoredRecord).not.toBeNull();
    expect(restoredRecord!.snapshot.datasets).toHaveLength(2);
    expect(Array.from(restoredRecord!.snapshot.datasets[0].primary)).toEqual(
      Array.from(sessionC.snapshot.datasets[0].primary),
    );
  });
});
