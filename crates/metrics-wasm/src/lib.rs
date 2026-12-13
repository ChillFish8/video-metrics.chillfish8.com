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

use js_sys::{Array, Float64Array, Reflect};
use serde::{Deserialize, Serialize};
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;

use self::types::{
    AnomalySignalKind,
    CadenceResult,
    CodecDataset,
    MetricKind,
    OutlierPoint,
    ParsedDatasetData,
    SceneShift,
    SharePrecision,
    ShareWorkspaceLayout,
    SummaryStats,
    WorstSpan,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ParsedDatasetMeta<'a> {
    name: &'a str,
    metric: MetricKind,
    metric_inferred: bool,
    frame_count: usize,
    column_count: usize,
    qnorm_exp: u8,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AnalyticsReportMeta<'a> {
    metric: MetricKind,
    anomaly_signal: AnomalySignalKind,
    summary: &'a SummaryStats,
    bad_outlier_count: usize,
    good_outlier_count: usize,
    outliers: &'a [OutlierPoint],
    worst_spans: &'a [WorstSpan],
    cadence: &'a CadenceResult,
    scene_shifts: &'a [SceneShift],
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShareEncodeDatasetMeta {
    name: String,
    metric: MetricKind,
    qnorm_exp: u8,
    primary_index: usize,
    qnorm_index: Option<usize>,
    inf_norm_index: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShareEncodeMeta {
    precision: Option<SharePrecision>,
    #[serde(default)]
    start_frame_offset: usize,
    #[serde(default)]
    fps: Option<f64>,
    datasets: Vec<ShareEncodeDatasetMeta>,
    layout: Option<ShareWorkspaceLayout>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShareDecodeMeta<'a> {
    precision: SharePrecision,
    start_frame_offset: usize,
    fps: Option<f64>,
    layout: Option<&'a ShareWorkspaceLayout>,
}

fn to_js_value<T: Serialize>(value: &T) -> Result<JsValue, JsValue> {
    let serializer = serde_wasm_bindgen::Serializer::new()
        .serialize_missing_as_null(true)
        .serialize_maps_as_objects(true);
    value
        .serialize(&serializer)
        .map_err(|err| JsValue::from_str(&err.to_string()))
}

fn set_prop(target: &JsValue, key: &str, value: &JsValue) -> Result<(), JsValue> {
    let key_js = JsValue::from_str(key);
    Reflect::set(target, &key_js, value)?;
    Ok(())
}

fn optional_float64_array(values: Option<&[f64]>) -> JsValue {
    match values {
        Some(slice) => Float64Array::from(slice).into(),
        None => JsValue::NULL,
    }
}

fn parsed_dataset_to_js(dataset: &ParsedDatasetData) -> Result<JsValue, JsValue> {
    let meta = ParsedDatasetMeta {
        name: &dataset.name,
        metric: dataset.metric,
        metric_inferred: dataset.metric_inferred,
        frame_count: dataset.frame_count,
        column_count: dataset.column_count,
        qnorm_exp: dataset.qnorm_exp,
    };

    let object = to_js_value(&meta)?;
    let primary_array: JsValue = Float64Array::from(dataset.primary.as_slice()).into();
    let qnorm_array = optional_float64_array(dataset.qnorm.as_deref());
    let inf_norm_array = optional_float64_array(dataset.inf_norm.as_deref());

    set_prop(&object, "primary", &primary_array)?;
    set_prop(&object, "qnorm", &qnorm_array)?;
    set_prop(&object, "infNorm", &inf_norm_array)?;

    Ok(object)
}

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

    let meta = AnalyticsReportMeta {
        metric: report.metric,
        anomaly_signal: report.anomaly_signal,
        summary: &report.summary,
        bad_outlier_count: report.bad_outlier_count,
        good_outlier_count: report.good_outlier_count,
        outliers: &report.outliers,
        worst_spans: &report.worst_spans,
        cadence: &report.cadence,
        scene_shifts: &report.scene_shifts,
    };

    let object = to_js_value(&meta)?;
    let baseline_array: JsValue = Float64Array::from(report.rolling_baseline.as_slice()).into();
    set_prop(&object, "rollingBaseline", &baseline_array)?;

    Ok(object)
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
    let request: ShareEncodeMeta =
        serde_wasm_bindgen::from_value(meta).map_err(|err| JsValue::from_str(&err.to_string()))?;

    let mut datasets = Vec::with_capacity(request.datasets.len());
    for entry in request.datasets {
        let primary = extract_series_vec(&series_arrays, entry.primary_index)?;
        let qnorm = match entry.qnorm_index {
            Some(index) => Some(extract_series_vec(&series_arrays, index)?),
            None => None,
        };
        let inf_norm = match entry.inf_norm_index {
            Some(index) => Some(extract_series_vec(&series_arrays, index)?),
            None => None,
        };

        datasets.push(CodecDataset {
            name: entry.name,
            metric: entry.metric,
            qnorm_exp: entry.qnorm_exp,
            primary,
            qnorm,
            inf_norm,
        });
    }

    let result = self::codec::encode_share(
        &datasets,
        request.start_frame_offset,
        request.fps,
        request.layout.as_ref(),
        request.precision,
    )
    .map_err(|err| JsValue::from_str(&err))?;

    to_js_value(&result)
}

#[wasm_bindgen]
pub fn decode_share_payload(encoded: &str) -> Result<JsValue, JsValue> {
    let decoded = self::codec::decode_share(encoded).map_err(|err| JsValue::from_str(&err))?;

    let meta = ShareDecodeMeta {
        precision: decoded.precision,
        start_frame_offset: decoded.start_frame_offset,
        fps: decoded.fps,
        layout: decoded.layout.as_ref(),
    };

    let object = to_js_value(&meta)?;
    let js_datasets = Array::new();
    for dataset in &decoded.datasets {
        let js_dataset = parsed_dataset_to_js(dataset)?;
        js_datasets.push(&js_dataset);
    }

    set_prop(&object, "datasets", &js_datasets.into())?;

    Ok(object)
}
