import init, {
  analyze_series,
  decimate_viewport,
  decode_bundle_payload,
  decode_share_payload,
  deflate_bytes,
  encode_bundle_payload,
  encode_share_payload,
  evaluate_formula,
  inflate_bytes,
  initSync,
  parse_ffvship_json,
  type SyncInitInput,
} from './pkg/metrics_wasm.js';
import wasmUrl from './pkg/metrics_wasm_bg.wasm?url';

export interface WasmBindings {
  parse_ffvship_json: typeof parse_ffvship_json;
  analyze_series: typeof analyze_series;
  decimate_viewport: typeof decimate_viewport;
  encode_share_payload: typeof encode_share_payload;
  decode_share_payload: typeof decode_share_payload;
  encode_bundle_payload: typeof encode_bundle_payload;
  decode_bundle_payload: typeof decode_bundle_payload;
  deflate_bytes: typeof deflate_bytes;
  inflate_bytes: typeof inflate_bytes;
  evaluate_formula: typeof evaluate_formula;
}

const BINDINGS: WasmBindings = {
  parse_ffvship_json,
  analyze_series,
  decimate_viewport,
  encode_share_payload,
  decode_share_payload,
  encode_bundle_payload,
  decode_bundle_payload,
  deflate_bytes,
  inflate_bytes,
  evaluate_formula,
};

let ready = false;
let initPromise: Promise<WasmBindings> | null = null;

export function isWasmReady(): boolean {
  return ready;
}

export function initWasm(): Promise<WasmBindings> {
  if (ready) {
    return Promise.resolve(BINDINGS);
  }

  if (initPromise === null) {
    initPromise = init({ module_or_path: wasmUrl })
      .then(() => {
        ready = true;
        return BINDINGS;
      })
      .catch((error: unknown) => {
        initPromise = null;
        throw error;
      });
  }

  return initPromise;
}

export function initWasmFromBytes(bytes: SyncInitInput): WasmBindings {
  if (!ready) {
    initSync({ module: bytes });
    ready = true;
    initPromise = Promise.resolve(BINDINGS);
  }

  return BINDINGS;
}

export function getWasm(): WasmBindings {
  if (!ready) {
    throw new Error('WASM engine is not initialized. Call initWasm() first.');
  }

  return BINDINGS;
}
