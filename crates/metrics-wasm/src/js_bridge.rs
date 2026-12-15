use js_sys::{Array, Float64Array, Object, Reflect};
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;

use crate::codec_layout::MAX_TREE_DEPTH;
use crate::types::{
    AnalyticsReportData,
    CadenceResult,
    DecodedShareData,
    HighlightRange,
    MetricErrorBounds,
    MetricKind,
    OutlierDisplayMode,
    OutlierPoint,
    ParsedDatasetData,
    SceneShift,
    SecondaryCadence,
    ShareEditorTab,
    ShareEncodeResult,
    ShareFormulaExpression,
    ShareGraphSettings,
    ShareLayoutNode,
    ShareLayoutPane,
    SharePaneOrientation,
    SharePrecision,
    ShareViewState,
    ShareWorkspaceLayout,
    SummaryStats,
    WorstSpan,
};

pub struct ShareEncodeDatasetMeta {
    pub name: String,
    pub metric: MetricKind,
    pub qnorm_exp: u8,
    pub primary_index: usize,
    pub qnorm_index: Option<usize>,
    pub inf_norm_index: Option<usize>,
}

pub struct ShareEncodeMeta {
    pub precision: Option<SharePrecision>,
    pub view: ShareViewState,
    pub datasets: Vec<ShareEncodeDatasetMeta>,
    pub layout: Option<ShareWorkspaceLayout>,
}

fn new_object() -> JsValue {
    Object::new().into()
}

fn set_prop(target: &JsValue, key: &str, value: &JsValue) -> Result<(), JsValue> {
    let key_js = JsValue::from_str(key);
    Reflect::set(target, &key_js, value)?;
    Ok(())
}

fn set_str(target: &JsValue, key: &str, value: &str) -> Result<(), JsValue> {
    let value_js = JsValue::from_str(value);
    set_prop(target, key, &value_js)
}

fn set_bool(target: &JsValue, key: &str, value: bool) -> Result<(), JsValue> {
    let value_js = JsValue::from_bool(value);
    set_prop(target, key, &value_js)
}

fn set_f64(target: &JsValue, key: &str, value: f64) -> Result<(), JsValue> {
    let value_js = JsValue::from_f64(value);
    set_prop(target, key, &value_js)
}

fn set_usize(target: &JsValue, key: &str, value: usize) -> Result<(), JsValue> {
    set_f64(target, key, value as f64)
}

fn set_opt_f64(target: &JsValue, key: &str, value: Option<f64>) -> Result<(), JsValue> {
    let value_js = match value {
        Some(number) => JsValue::from_f64(number),
        None => JsValue::NULL,
    };
    set_prop(target, key, &value_js)
}

fn set_opt_usize(target: &JsValue, key: &str, value: Option<usize>) -> Result<(), JsValue> {
    let value_js = match value {
        Some(number) => JsValue::from_f64(number as f64),
        None => JsValue::NULL,
    };
    set_prop(target, key, &value_js)
}

fn set_opt_str(target: &JsValue, key: &str, value: Option<&str>) -> Result<(), JsValue> {
    let value_js = match value {
        Some(text) => JsValue::from_str(text),
        None => JsValue::NULL,
    };
    set_prop(target, key, &value_js)
}

fn optional_float64_array(values: Option<&[f64]>) -> JsValue {
    match values {
        Some(slice) => Float64Array::from(slice).into(),
        None => JsValue::NULL,
    }
}

fn get_prop(target: &JsValue, key: &str) -> Result<JsValue, JsValue> {
    let key_js = JsValue::from_str(key);
    Reflect::get(target, &key_js)
}

fn is_missing(value: &JsValue) -> bool {
    value.is_null() || value.is_undefined()
}

fn as_usize(value: &JsValue, field: &str) -> Result<usize, JsValue> {
    let Some(number) = value.as_f64() else {
        let message = format!("field '{field}' must be a non-negative integer");
        return Err(JsValue::from_str(&message));
    };

    if !number.is_finite() || number < 0.0 || number.fract() != 0.0 {
        let message = format!("field '{field}' must be a non-negative integer");
        return Err(JsValue::from_str(&message));
    }

    Ok(number as usize)
}

fn get_req_str(target: &JsValue, key: &str) -> Result<String, JsValue> {
    let value = get_prop(target, key)?;
    match value.as_string() {
        Some(text) => Ok(text),
        None => {
            let message = format!("field '{key}' must be a string");
            Err(JsValue::from_str(&message))
        },
    }
}

fn get_opt_str(target: &JsValue, key: &str) -> Result<Option<String>, JsValue> {
    let value = get_prop(target, key)?;
    if is_missing(&value) {
        return Ok(None);
    }

    match value.as_string() {
        Some(text) => Ok(Some(text)),
        None => {
            let message = format!("field '{key}' must be a string");
            Err(JsValue::from_str(&message))
        },
    }
}

fn get_req_bool(target: &JsValue, key: &str) -> Result<bool, JsValue> {
    let value = get_prop(target, key)?;
    match value.as_bool() {
        Some(flag) => Ok(flag),
        None => {
            let message = format!("field '{key}' must be a boolean");
            Err(JsValue::from_str(&message))
        },
    }
}

fn get_opt_bool(target: &JsValue, key: &str) -> Result<Option<bool>, JsValue> {
    let value = get_prop(target, key)?;
    if is_missing(&value) {
        return Ok(None);
    }

    match value.as_bool() {
        Some(flag) => Ok(Some(flag)),
        None => {
            let message = format!("field '{key}' must be a boolean");
            Err(JsValue::from_str(&message))
        },
    }
}

fn parse_hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn parse_hex_color(raw: &str) -> Option<[u8; 3]> {
    let hex = raw.trim().strip_prefix('#')?;
    let bytes = hex.as_bytes();
    match bytes.len() {
        3 => {
            let red = parse_hex_nibble(bytes[0])?;
            let green = parse_hex_nibble(bytes[1])?;
            let blue = parse_hex_nibble(bytes[2])?;
            Some([red * 17, green * 17, blue * 17])
        },
        6 => {
            let red = (parse_hex_nibble(bytes[0])? << 4) | parse_hex_nibble(bytes[1])?;
            let green = (parse_hex_nibble(bytes[2])? << 4) | parse_hex_nibble(bytes[3])?;
            let blue = (parse_hex_nibble(bytes[4])? << 4) | parse_hex_nibble(bytes[5])?;
            Some([red, green, blue])
        },
        _ => None,
    }
}

fn format_hex_color(rgb: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2])
}

fn get_req_f64(target: &JsValue, key: &str) -> Result<f64, JsValue> {
    let value = get_prop(target, key)?;
    match value.as_f64() {
        Some(number) => Ok(number),
        None => {
            let message = format!("field '{key}' must be a number");
            Err(JsValue::from_str(&message))
        },
    }
}

fn get_opt_f64(target: &JsValue, key: &str) -> Result<Option<f64>, JsValue> {
    let value = get_prop(target, key)?;
    if is_missing(&value) {
        return Ok(None);
    }

    match value.as_f64() {
        Some(number) => Ok(Some(number)),
        None => {
            let message = format!("field '{key}' must be a number");
            Err(JsValue::from_str(&message))
        },
    }
}

fn get_req_usize(target: &JsValue, key: &str) -> Result<usize, JsValue> {
    let value = get_prop(target, key)?;
    as_usize(&value, key)
}

fn get_opt_usize(target: &JsValue, key: &str) -> Result<Option<usize>, JsValue> {
    let value = get_prop(target, key)?;
    if is_missing(&value) {
        return Ok(None);
    }

    let parsed = as_usize(&value, key)?;
    Ok(Some(parsed))
}

fn get_req_u8(target: &JsValue, key: &str) -> Result<u8, JsValue> {
    let parsed = get_req_usize(target, key)?;
    u8::try_from(parsed).map_err(|_| {
        let message = format!("field '{key}' out of u8 range");
        JsValue::from_str(&message)
    })
}

fn get_req_array(target: &JsValue, key: &str) -> Result<Array, JsValue> {
    let value = get_prop(target, key)?;
    value.dyn_into::<Array>().map_err(|_| {
        let message = format!("field '{key}' must be an array");
        JsValue::from_str(&message)
    })
}

pub fn parsed_dataset_to_js(dataset: &ParsedDatasetData) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_str(&object, "name", &dataset.name)?;
    set_str(&object, "metric", dataset.metric.as_str())?;
    set_bool(&object, "metricInferred", dataset.metric_inferred)?;
    set_usize(&object, "frameCount", dataset.frame_count)?;
    set_usize(&object, "columnCount", dataset.column_count)?;
    set_usize(&object, "qnormExp", usize::from(dataset.qnorm_exp))?;

    let primary_array: JsValue = Float64Array::from(dataset.primary.as_slice()).into();
    let qnorm_array = optional_float64_array(dataset.qnorm.as_deref());
    let inf_norm_array = optional_float64_array(dataset.inf_norm.as_deref());

    set_prop(&object, "primary", &primary_array)?;
    set_prop(&object, "qnorm", &qnorm_array)?;
    set_prop(&object, "infNorm", &inf_norm_array)?;

    Ok(object)
}

fn summary_stats_to_js(summary: &SummaryStats) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_usize(&object, "frameCount", summary.frame_count)?;
    set_usize(&object, "finiteCount", summary.finite_count)?;
    set_usize(&object, "missingCount", summary.missing_count)?;
    set_f64(&object, "pooledScore", summary.pooled_score)?;
    set_f64(&object, "mean", summary.mean)?;
    set_f64(&object, "std", summary.std)?;
    set_f64(&object, "min", summary.min)?;
    set_f64(&object, "max", summary.max)?;
    set_f64(&object, "p1", summary.p1)?;
    set_f64(&object, "p5", summary.p5)?;
    set_f64(&object, "p25", summary.p25)?;
    set_f64(&object, "median", summary.median)?;
    set_f64(&object, "p75", summary.p75)?;
    set_f64(&object, "p95", summary.p95)?;
    set_f64(&object, "p99", summary.p99)?;
    set_f64(&object, "iqr", summary.iqr)?;
    set_f64(&object, "mad", summary.mad)?;
    set_f64(&object, "tailSpread", summary.tail_spread)?;
    set_f64(&object, "diffStd", summary.diff_std)?;
    set_f64(&object, "meanAbsDiff", summary.mean_abs_diff)?;
    set_f64(&object, "maxAbsDiff", summary.max_abs_diff)?;
    set_f64(&object, "windowStd", summary.window_std)?;
    set_opt_f64(&object, "qnormPooled", summary.qnorm_pooled)?;
    set_opt_f64(&object, "infMax", summary.inf_max)?;
    Ok(object)
}

fn outlier_point_to_js(point: &OutlierPoint) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_usize(&object, "frame", point.frame)?;
    set_f64(&object, "value", point.value)?;
    set_f64(&object, "localBaseline", point.local_baseline)?;
    set_f64(&object, "localDelta", point.local_delta)?;
    set_f64(&object, "robustZ", point.robust_z)?;
    set_str(&object, "kind", point.kind.as_str())?;
    Ok(object)
}

fn worst_span_to_js(span: &WorstSpan) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_usize(&object, "startFrame", span.start_frame)?;
    set_usize(&object, "endFrame", span.end_frame)?;
    set_usize(&object, "peakFrame", span.peak_frame)?;
    set_f64(&object, "peakValue", span.peak_value)?;
    set_f64(&object, "localDelta", span.local_delta)?;
    set_f64(&object, "robustZ", span.robust_z)?;
    Ok(object)
}

fn secondary_cadence_to_js(secondary: &SecondaryCadence) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_usize(&object, "period", secondary.period)?;
    set_str(&object, "detector", secondary.detector.as_str())?;
    set_f64(&object, "r2Adj", secondary.r2_adj)?;
    set_f64(&object, "peakZ", secondary.peak_z)?;
    set_f64(&object, "amplitude", secondary.amplitude)?;
    set_usize(&object, "worstPhase", secondary.worst_phase)?;
    set_usize(&object, "bestPhase", secondary.best_phase)?;
    Ok(object)
}

fn cadence_result_to_js(cadence: &CadenceResult) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_bool(&object, "detected", cadence.detected)?;
    set_str(&object, "detector", cadence.detector.as_str())?;
    set_opt_usize(&object, "period", cadence.period)?;
    set_f64(&object, "confidence", cadence.confidence)?;
    set_f64(&object, "r2Adj", cadence.r2_adj)?;
    set_f64(&object, "acf", cadence.acf)?;
    set_f64(&object, "peakZ", cadence.peak_z)?;
    set_f64(&object, "amplitude", cadence.amplitude)?;
    set_f64(&object, "gopShare", cadence.gop_share)?;
    set_f64(&object, "consistency", cadence.consistency)?;
    set_opt_usize(&object, "worstPhase", cadence.worst_phase)?;
    set_opt_usize(&object, "bestPhase", cadence.best_phase)?;

    let phase_profile = Array::new();
    for &value in &cadence.phase_profile {
        let value_js = JsValue::from_f64(value);
        phase_profile.push(&value_js);
    }
    set_prop(&object, "phaseProfile", &phase_profile.into())?;

    let secondary_js = match &cadence.secondary {
        Some(secondary) => secondary_cadence_to_js(secondary)?,
        None => JsValue::NULL,
    };
    set_prop(&object, "secondary", &secondary_js)?;
    set_str(&object, "summary", &cadence.summary)?;

    Ok(object)
}

fn scene_shift_to_js(shift: &SceneShift) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_usize(&object, "frame", shift.frame)?;
    set_f64(&object, "beforeMedian", shift.before_median)?;
    set_f64(&object, "afterMedian", shift.after_median)?;
    set_f64(&object, "delta", shift.delta)?;
    set_f64(&object, "strength", shift.strength)?;
    set_str(&object, "unit", shift.unit.as_str())?;
    Ok(object)
}

pub fn analytics_report_to_js(report: &AnalyticsReportData) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_str(&object, "metric", report.metric.as_str())?;
    set_str(&object, "anomalySignal", report.anomaly_signal.as_str())?;

    let summary_js = summary_stats_to_js(&report.summary)?;
    set_prop(&object, "summary", &summary_js)?;

    set_usize(&object, "badOutlierCount", report.bad_outlier_count)?;
    set_usize(&object, "goodOutlierCount", report.good_outlier_count)?;

    let outliers = Array::new();
    for point in &report.outliers {
        let point_js = outlier_point_to_js(point)?;
        outliers.push(&point_js);
    }
    set_prop(&object, "outliers", &outliers.into())?;

    let worst_spans = Array::new();
    for span in &report.worst_spans {
        let span_js = worst_span_to_js(span)?;
        worst_spans.push(&span_js);
    }
    set_prop(&object, "worstSpans", &worst_spans.into())?;

    let cadence_js = cadence_result_to_js(&report.cadence)?;
    set_prop(&object, "cadence", &cadence_js)?;

    let scene_shifts = Array::new();
    for shift in &report.scene_shifts {
        let shift_js = scene_shift_to_js(shift)?;
        scene_shifts.push(&shift_js);
    }
    set_prop(&object, "sceneShifts", &scene_shifts.into())?;

    let baseline_array: JsValue = Float64Array::from(report.rolling_baseline.as_slice()).into();
    set_prop(&object, "rollingBaseline", &baseline_array)?;

    Ok(object)
}

fn error_bounds_to_js(bounds: &MetricErrorBounds) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_f64(&object, "ssimu2", bounds.ssimu2)?;
    set_f64(&object, "cvvdp", bounds.cvvdp)?;
    set_f64(&object, "butteraugli", bounds.butteraugli)?;
    Ok(object)
}

pub fn share_encode_result_to_js(result: &ShareEncodeResult) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_bool(&object, "allowed", result.allowed)?;
    set_str(&object, "precision", result.precision.as_str())?;
    set_opt_str(&object, "encoded", result.encoded.as_deref())?;
    set_usize(&object, "fragmentBytes", result.fragment_bytes)?;
    set_usize(&object, "encodedBytes", result.encoded_bytes)?;
    set_usize(&object, "compressedBytes", result.compressed_bytes)?;
    set_usize(&object, "limitBytes", result.limit_bytes)?;

    let bounds_js = error_bounds_to_js(&result.max_error_by_metric)?;
    set_prop(&object, "maxErrorByMetric", &bounds_js)?;
    set_opt_str(&object, "reason", result.reason.as_deref())?;

    Ok(object)
}

fn graph_settings_to_js(settings: &ShareGraphSettings) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_bool(&object, "invertY", settings.invert_y)?;
    set_bool(&object, "showRollingBaseline", settings.show_rolling_baseline)?;
    set_bool(&object, "showShifts", settings.show_shifts)?;
    set_bool(&object, "showReferenceBands", settings.show_reference_bands)?;
    set_str(&object, "outlierMode", settings.outlier_mode.as_str())?;
    set_f64(&object, "outlierSigma", settings.outlier_sigma)?;
    set_bool(&object, "showThreeNorm", settings.show_three_norm)?;
    set_bool(&object, "showQnorm", settings.show_qnorm)?;
    set_bool(&object, "showInfNorm", settings.show_inf_norm)?;
    Ok(object)
}

fn formula_expression_to_js(expr: &ShareFormulaExpression) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_str(&object, "expression", &expr.expression)?;
    set_opt_str(&object, "label", expr.label.as_deref())?;

    let formatted_color = expr.color.map(format_hex_color);
    set_opt_str(&object, "color", formatted_color.as_deref())?;
    set_bool(&object, "visible", expr.visible)?;
    Ok(object)
}

fn editor_tab_to_js(tab: &ShareEditorTab) -> Result<JsValue, JsValue> {
    let object = new_object();
    match tab {
        ShareEditorTab::Graph {
            title,
            dataset_indices,
            settings,
        } => {
            set_str(&object, "kind", "graph")?;
            set_str(&object, "title", title)?;

            let indices = Array::new();
            for &index in dataset_indices {
                let index_js = JsValue::from_f64(index as f64);
                indices.push(&index_js);
            }
            set_prop(&object, "datasetIndices", &indices.into())?;

            let settings_js = match settings {
                Some(graph_settings) => graph_settings_to_js(graph_settings)?,
                None => JsValue::NULL,
            };
            set_prop(&object, "settings", &settings_js)?;
        },
        ShareEditorTab::Analytics { title, dataset_index } => {
            set_str(&object, "kind", "analytics")?;
            set_str(&object, "title", title)?;
            set_usize(&object, "datasetIndex", *dataset_index)?;
        },
        ShareEditorTab::Formula {
            title,
            invert_y,
            expressions,
        } => {
            set_str(&object, "kind", "formula")?;
            set_str(&object, "title", title)?;
            set_bool(&object, "invertY", *invert_y)?;

            let expr_array = Array::new();
            for expr in expressions {
                let expr_js = formula_expression_to_js(expr)?;
                expr_array.push(&expr_js);
            }
            set_prop(&object, "expressions", &expr_array.into())?;
        },
    }

    Ok(object)
}

fn layout_pane_to_js(pane: &ShareLayoutPane) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_usize(&object, "activeTabIndex", pane.active_tab_index)?;

    let tabs = Array::new();
    for tab in &pane.tabs {
        let tab_js = editor_tab_to_js(tab)?;
        tabs.push(&tab_js);
    }
    set_prop(&object, "tabs", &tabs.into())?;

    Ok(object)
}

fn layout_node_to_js(node: &ShareLayoutNode) -> Result<JsValue, JsValue> {
    let object = new_object();
    match node {
        ShareLayoutNode::Leaf { pane_index } => {
            set_str(&object, "kind", "leaf")?;
            set_usize(&object, "paneIndex", *pane_index)?;
        },
        ShareLayoutNode::Split {
            orientation,
            ratio,
            first,
            second,
        } => {
            set_str(&object, "kind", "split")?;
            set_str(&object, "orientation", orientation.as_str())?;
            set_f64(&object, "ratio", *ratio)?;

            let first_js = layout_node_to_js(first)?;
            let second_js = layout_node_to_js(second)?;
            set_prop(&object, "first", &first_js)?;
            set_prop(&object, "second", &second_js)?;
        },
    }

    Ok(object)
}

fn workspace_layout_to_js(layout: &ShareWorkspaceLayout) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_str(&object, "orientation", layout.orientation.as_str())?;

    let panes = Array::new();
    for pane in &layout.panes {
        let pane_js = layout_pane_to_js(pane)?;
        panes.push(&pane_js);
    }
    set_prop(&object, "panes", &panes.into())?;

    let tree_js = match &layout.tree {
        Some(tree) => layout_node_to_js(tree)?,
        None => JsValue::NULL,
    };
    set_prop(&object, "tree", &tree_js)?;

    Ok(object)
}

pub fn decoded_share_to_js(decoded: &DecodedShareData) -> Result<JsValue, JsValue> {
    let object = new_object();
    set_str(&object, "precision", decoded.precision.as_str())?;
    set_usize(&object, "startFrameOffset", decoded.start_frame_offset)?;
    set_opt_f64(&object, "fps", decoded.fps)?;
    set_opt_usize(&object, "windowStart", decoded.window_start)?;
    set_opt_usize(&object, "windowEnd", decoded.window_end)?;

    let js_highlights = Array::new();
    for range in &decoded.highlight_ranges {
        let entry = new_object();
        set_usize(&entry, "start", range.start)?;
        set_usize(&entry, "end", range.end)?;
        js_highlights.push(&entry);
    }
    set_prop(&object, "highlightRanges", &js_highlights.into())?;

    let layout_js = match &decoded.layout {
        Some(layout) => workspace_layout_to_js(layout)?,
        None => JsValue::NULL,
    };
    set_prop(&object, "layout", &layout_js)?;

    let js_datasets = Array::new();
    for dataset in &decoded.datasets {
        let js_dataset = parsed_dataset_to_js(dataset)?;
        js_datasets.push(&js_dataset);
    }
    set_prop(&object, "datasets", &js_datasets.into())?;

    Ok(object)
}

fn parse_graph_settings(value: &JsValue) -> Result<ShareGraphSettings, JsValue> {
    let outlier_mode_str = get_req_str(value, "outlierMode")?;
    let outlier_mode =
        OutlierDisplayMode::from_str_name(&outlier_mode_str).map_err(|err| JsValue::from_str(&err))?;

    Ok(ShareGraphSettings {
        invert_y: get_req_bool(value, "invertY")?,
        show_rolling_baseline: get_req_bool(value, "showRollingBaseline")?,
        show_shifts: get_req_bool(value, "showShifts")?,
        show_reference_bands: get_req_bool(value, "showReferenceBands")?,
        outlier_mode,
        outlier_sigma: get_req_f64(value, "outlierSigma")?,
        show_three_norm: get_req_bool(value, "showThreeNorm")?,
        show_qnorm: get_req_bool(value, "showQnorm")?,
        show_inf_norm: get_req_bool(value, "showInfNorm")?,
    })
}

fn parse_formula_expression(value: &JsValue) -> Result<ShareFormulaExpression, JsValue> {
    if !value.is_object() || value.is_null() {
        return Err(JsValue::from_str("formula expression entry must be an object"));
    }

    let expression = get_req_str(value, "expression")?;
    let label = get_opt_str(value, "label")?;
    let raw_color = get_opt_str(value, "color")?;
    let color = raw_color.as_deref().and_then(parse_hex_color);
    let visible = get_opt_bool(value, "visible")?.unwrap_or(true);

    Ok(ShareFormulaExpression {
        expression,
        label,
        color,
        visible,
    })
}

fn parse_editor_tab(value: &JsValue) -> Result<ShareEditorTab, JsValue> {
    let kind = get_req_str(value, "kind")?;
    let title = get_req_str(value, "title")?;

    match kind.as_str() {
        "graph" => {
            let indices_array = get_req_array(value, "datasetIndices")?;
            let count = indices_array.length();
            let mut dataset_indices = Vec::with_capacity(count as usize);
            for index in 0..count {
                let entry = indices_array.get(index);
                let parsed = as_usize(&entry, "datasetIndices")?;
                dataset_indices.push(parsed);
            }

            let settings_val = get_prop(value, "settings")?;
            let settings = if is_missing(&settings_val) {
                None
            } else {
                Some(parse_graph_settings(&settings_val)?)
            };

            Ok(ShareEditorTab::Graph {
                title,
                dataset_indices,
                settings,
            })
        },
        "analytics" => {
            let dataset_index = get_req_usize(value, "datasetIndex")?;
            Ok(ShareEditorTab::Analytics { title, dataset_index })
        },
        "formula" => {
            let invert_y = get_opt_bool(value, "invertY")?.unwrap_or(false);
            let expr_array = get_req_array(value, "expressions")?;
            let count = expr_array.length();
            let mut expressions = Vec::with_capacity(count as usize);
            for index in 0..count {
                let entry = expr_array.get(index);
                let parsed = parse_formula_expression(&entry)?;
                expressions.push(parsed);
            }

            Ok(ShareEditorTab::Formula {
                title,
                invert_y,
                expressions,
            })
        },
        other => {
            let message = format!("unknown editor tab kind: {other}");
            Err(JsValue::from_str(&message))
        },
    }
}

fn parse_layout_node(value: &JsValue, depth: usize) -> Result<ShareLayoutNode, JsValue> {
    if depth > MAX_TREE_DEPTH {
        let message = format!("layout tree depth exceeds {MAX_TREE_DEPTH}");
        return Err(JsValue::from_str(&message));
    }

    if !value.is_object() || value.is_null() {
        return Err(JsValue::from_str("layout tree node must be an object"));
    }

    let kind = get_req_str(value, "kind")?;
    match kind.as_str() {
        "leaf" => {
            let pane_index = get_req_usize(value, "paneIndex")?;
            Ok(ShareLayoutNode::Leaf { pane_index })
        },
        "split" => {
            let orientation_str = get_req_str(value, "orientation")?;
            let orientation = SharePaneOrientation::from_str_name(&orientation_str)
                .map_err(|err| JsValue::from_str(&err))?;
            let ratio = get_req_f64(value, "ratio")?;

            let first_val = get_prop(value, "first")?;
            let first = parse_layout_node(&first_val, depth + 1)?;
            let second_val = get_prop(value, "second")?;
            let second = parse_layout_node(&second_val, depth + 1)?;

            Ok(ShareLayoutNode::Split {
                orientation,
                ratio,
                first: Box::new(first),
                second: Box::new(second),
            })
        },
        other => {
            let message = format!("unknown layout tree node kind: {other}");
            Err(JsValue::from_str(&message))
        },
    }
}

fn parse_workspace_layout(value: &JsValue) -> Result<ShareWorkspaceLayout, JsValue> {
    let orientation_str = get_req_str(value, "orientation")?;
    let orientation =
        SharePaneOrientation::from_str_name(&orientation_str).map_err(|err| JsValue::from_str(&err))?;

    let panes_array = get_req_array(value, "panes")?;
    let pane_count = panes_array.length();
    let mut panes = Vec::with_capacity(pane_count as usize);

    for pane_idx in 0..pane_count {
        let pane_val = panes_array.get(pane_idx);
        let active_tab_index = get_req_usize(&pane_val, "activeTabIndex")?;
        let tabs_array = get_req_array(&pane_val, "tabs")?;
        let tab_count = tabs_array.length();
        let mut tabs = Vec::with_capacity(tab_count as usize);

        for tab_idx in 0..tab_count {
            let tab_val = tabs_array.get(tab_idx);
            let parsed_tab = parse_editor_tab(&tab_val)?;
            tabs.push(parsed_tab);
        }

        panes.push(ShareLayoutPane {
            active_tab_index,
            tabs,
        });
    }

    let tree_val = get_prop(value, "tree")?;
    let tree = if is_missing(&tree_val) {
        None
    } else {
        let parsed_tree = parse_layout_node(&tree_val, 0)?;
        Some(parsed_tree)
    };

    Ok(ShareWorkspaceLayout {
        orientation,
        panes,
        tree,
    })
}

fn parse_highlight_ranges(meta: &JsValue) -> Result<Vec<HighlightRange>, JsValue> {
    let value = get_prop(meta, "highlightRanges")?;
    if is_missing(&value) {
        return Ok(Vec::new());
    }

    let array = value
        .dyn_into::<Array>()
        .map_err(|_| JsValue::from_str("field 'highlightRanges' must be an array"))?;
    let count = array.length();
    let mut ranges = Vec::with_capacity(count as usize);

    for index in 0..count {
        let entry = array.get(index);
        let start = get_req_usize(&entry, "start")?;
        let end = get_req_usize(&entry, "end")?;
        ranges.push(HighlightRange { start, end });
    }

    Ok(ranges)
}

pub fn parse_share_encode_meta(meta: &JsValue) -> Result<ShareEncodeMeta, JsValue> {
    if !meta.is_object() || meta.is_null() {
        return Err(JsValue::from_str("share encode metadata must be an object"));
    }

    let precision = match get_opt_str(meta, "precision")? {
        Some(name) => {
            let parsed = SharePrecision::from_str_name(&name).map_err(|err| JsValue::from_str(&err))?;
            Some(parsed)
        },
        None => None,
    };

    let start_frame_offset = get_opt_usize(meta, "startFrameOffset")?.unwrap_or(0);
    let fps = get_opt_f64(meta, "fps")?;
    let window_start = get_opt_usize(meta, "windowStart")?;
    let window_end = get_opt_usize(meta, "windowEnd")?;
    let highlight_ranges = parse_highlight_ranges(meta)?;

    let datasets_array = get_req_array(meta, "datasets")?;
    let dataset_count = datasets_array.length();
    let mut datasets = Vec::with_capacity(dataset_count as usize);

    for index in 0..dataset_count {
        let entry = datasets_array.get(index);
        let name = get_req_str(&entry, "name")?;
        let metric_str = get_req_str(&entry, "metric")?;
        let metric = MetricKind::from_str_name(&metric_str).map_err(|err| JsValue::from_str(&err))?;
        let qnorm_exp = get_req_u8(&entry, "qnormExp")?;
        let primary_index = get_req_usize(&entry, "primaryIndex")?;
        let qnorm_index = get_opt_usize(&entry, "qnormIndex")?;
        let inf_norm_index = get_opt_usize(&entry, "infNormIndex")?;

        datasets.push(ShareEncodeDatasetMeta {
            name,
            metric,
            qnorm_exp,
            primary_index,
            qnorm_index,
            inf_norm_index,
        });
    }

    let layout_val = get_prop(meta, "layout")?;
    let layout = if is_missing(&layout_val) {
        None
    } else {
        Some(parse_workspace_layout(&layout_val)?)
    };

    Ok(ShareEncodeMeta {
        precision,
        view: ShareViewState {
            start_frame_offset,
            fps,
            window_start,
            window_end,
            highlight_ranges,
        },
        datasets,
        layout,
    })
}
