pub mod analytics;
pub mod bitpack;
pub mod changepoints;
pub mod codec;
pub mod decimate;
pub mod fft;
pub mod outliers;
pub mod parser;
pub mod periodicity;
pub mod types;

#[cfg(test)]
mod tests;

use js_sys::Array;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn parse_ffvship_json(raw: &str, filename: &str) -> Result<JsValue, JsValue> {
    let _ = (raw, filename);
    Err(JsValue::from_str("not implemented"))
}

#[wasm_bindgen]
pub fn analyze_series(
    primary: &[f64],
    qnorm: &[f64],
    inf_norm: &[f64],
    metric: &str,
    qnorm_exp: u8,
    outlier_sigma: f64,
) -> Result<JsValue, JsValue> {
    let _ = (primary, qnorm, inf_norm, metric, qnorm_exp, outlier_sigma);
    Err(JsValue::from_str("not implemented"))
}

#[wasm_bindgen]
pub fn decimate_viewport(
    values: &[f64],
    start_frame: usize,
    end_frame: usize,
    max_points: usize,
) -> Vec<f64> {
    self::decimate::decimate_series(values, start_frame, end_frame, max_points)
}

#[wasm_bindgen]
pub fn encode_share_payload(meta: JsValue, series_arrays: Array) -> Result<JsValue, JsValue> {
    let _ = (meta, series_arrays);
    Err(JsValue::from_str("not implemented"))
}

#[wasm_bindgen]
pub fn decode_share_payload(encoded: &str) -> Result<JsValue, JsValue> {
    let _ = encoded;
    Err(JsValue::from_str("not implemented"))
}
