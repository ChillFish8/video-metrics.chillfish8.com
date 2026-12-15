pub mod analytics;
pub mod base64url;
pub mod bitpack;
pub mod bundle;
pub mod changepoints;
pub mod codec;
mod codec_layout;
pub mod decimate;
pub mod expr;
mod expr_bridge;
pub mod fft;
mod js_bridge;
pub mod outliers;
pub mod parser;
pub mod periodicity;
pub mod types;

#[cfg(test)]
mod tests;

use js_sys::{Array, Float64Array};
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;

use self::js_bridge::{
    ShareEncodeMeta,
    analytics_report_to_js,
    decoded_share_to_js,
    parse_share_encode_meta,
    parsed_dataset_to_js,
    share_encode_result_to_js,
};
use self::types::{CodecDataset, MetricKind};

fn extract_series_vec(series_arrays: &Array, index: usize) -> Result<Vec<f64>, JsValue> {
    let total = series_arrays.length() as usize;
    if index >= total {
        let message = format!("series_arrays index {index} out of bounds (len {total})");
        return Err(JsValue::from_str(&message));
    }

    let js_index = u32::try_from(index).map_err(|_| JsValue::from_str("series_arrays index overflow"))?;
    let entry = series_arrays.get(js_index);
    let typed_array = entry
        .dyn_into::<Float64Array>()
        .map_err(|_| JsValue::from_str(&format!("series_arrays[{index}] must be a Float64Array")))?;

    Ok(typed_array.to_vec())
}

fn extract_codec_datasets(
    request: &ShareEncodeMeta,
    series_arrays: &Array,
) -> Result<Vec<CodecDataset>, JsValue> {
    let mut datasets = Vec::with_capacity(request.datasets.len());
    for entry in &request.datasets {
        let primary = extract_series_vec(series_arrays, entry.primary_index)?;
        let qnorm = match entry.qnorm_index {
            Some(index) => Some(extract_series_vec(series_arrays, index)?),
            None => None,
        };
        let inf_norm = match entry.inf_norm_index {
            Some(index) => Some(extract_series_vec(series_arrays, index)?),
            None => None,
        };

        datasets.push(CodecDataset {
            name: entry.name.clone(),
            metric: entry.metric,
            qnorm_exp: entry.qnorm_exp,
            primary,
            qnorm,
            inf_norm,
        });
    }

    Ok(datasets)
}

#[wasm_bindgen]
pub fn parse_ffvship_json(raw: &str, filename: &str) -> Result<JsValue, JsValue> {
    let parsed = self::parser::parse_ffvship(raw, filename).map_err(|err| JsValue::from_str(&err))?;
    parsed_dataset_to_js(&parsed)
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
    let metric_kind = MetricKind::from_str_name(metric).map_err(|err| JsValue::from_str(&err))?;
    let qnorm_opt = (!qnorm.is_empty()).then_some(qnorm);
    let inf_norm_opt = (!inf_norm.is_empty()).then_some(inf_norm);

    let report = self::analytics::analyze(
        primary,
        qnorm_opt,
        inf_norm_opt,
        metric_kind,
        qnorm_exp,
        outlier_sigma,
    )
    .map_err(|err| JsValue::from_str(&err))?;

    analytics_report_to_js(&report)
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
pub fn decimate_viewport_pruned(
    values: &[f64],
    start_frame: usize,
    end_frame: usize,
    max_points: usize,
    skip_frames: &[u32],
) -> Vec<f64> {
    self::decimate::decimate_series_with_skips(values, start_frame, end_frame, max_points, skip_frames)
}

#[wasm_bindgen]
pub fn encode_share_payload(meta: JsValue, series_arrays: Array) -> Result<JsValue, JsValue> {
    let request = parse_share_encode_meta(&meta)?;
    let datasets = extract_codec_datasets(&request, &series_arrays)?;

    let result = self::codec::encode_share_with_view(
        &datasets,
        &request.view,
        request.layout.as_ref(),
        request.precision,
    )
    .map_err(|err| JsValue::from_str(&err))?;

    share_encode_result_to_js(&result)
}

#[wasm_bindgen]
pub fn decode_share_payload(encoded: &str) -> Result<JsValue, JsValue> {
    let decoded = self::codec::decode_share(encoded).map_err(|err| JsValue::from_str(&err))?;
    decoded_share_to_js(&decoded)
}

#[wasm_bindgen]
pub fn encode_bundle_payload(meta: JsValue, series_arrays: Array) -> Result<JsValue, JsValue> {
    let request = parse_share_encode_meta(&meta)?;
    let datasets = extract_codec_datasets(&request, &series_arrays)?;

    let result = self::bundle::encode_bundle(
        &datasets,
        &request.view,
        request.layout.as_ref(),
        request.precision,
    )
    .map_err(|err| JsValue::from_str(&err))?;

    share_encode_result_to_js(&result)
}

#[wasm_bindgen]
pub fn decode_bundle_payload(encoded: &str) -> Result<JsValue, JsValue> {
    let decoded = self::bundle::decode_bundle(encoded).map_err(|err| JsValue::from_str(&err))?;
    decoded_share_to_js(&decoded)
}

#[wasm_bindgen]
pub fn deflate_bytes(bytes: &[u8]) -> Result<Vec<u8>, JsValue> {
    self::bundle::deflate_raw(bytes).map_err(|err| JsValue::from_str(&err))
}

#[wasm_bindgen]
pub fn inflate_bytes(bytes: &[u8]) -> Result<Vec<u8>, JsValue> {
    self::bundle::inflate_raw(bytes).map_err(|err| JsValue::from_str(&err))
}

#[wasm_bindgen]
pub fn evaluate_formula(source: &str, meta: JsValue, series_arrays: Array) -> Result<JsValue, JsValue> {
    self::expr_bridge::evaluate_formula_js(source, meta, series_arrays)
}
