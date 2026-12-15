use js_sys::{Array, Float64Array, Object, Reflect};
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;

use crate::expr::{
    FormulaError,
    FormulaEvalOutput,
    FormulaStats,
    MAX_EVAL_FRAMES,
    MAX_VARIABLES,
    VariableBinding,
    VariableDef,
    compile_formula,
};

struct FormulaEvalMeta {
    frame_count: usize,
    frame_offset: usize,
    fps: Option<f64>,
    variables: Vec<VariableDef>,
}

/// Converts a UTF-8 byte offset within `source` to a UTF-16 code-unit offset.
pub fn utf8_byte_to_utf16_offset(source: &str, byte_offset: usize) -> usize {
    let mut clamped = byte_offset.min(source.len());
    while clamped > 0 && !source.is_char_boundary(clamped) {
        clamped -= 1;
    }

    source[..clamped].encode_utf16().count()
}

/// Evaluates a formula from JS metadata and lazily extracts only referenced `Float64Array` series.
pub fn evaluate_formula_js(source: &str, meta: JsValue, series_arrays: Array) -> Result<JsValue, JsValue> {
    let parsed_meta = parse_formula_meta(&meta)?;

    let compiled = match compile_formula(source, &parsed_meta.variables, parsed_meta.fps) {
        Ok(formula) => formula,
        Err(error) => return formula_error_to_js(source, &error),
    };

    let extracted = extract_referenced_series(
        &series_arrays,
        compiled.referenced_series(),
        parsed_meta.frame_count,
    )?;

    let slices: Vec<&[f64]> = extracted.iter().map(Vec::as_slice).collect();
    let output = compiled
        .evaluate(
            parsed_meta.frame_count,
            parsed_meta.frame_offset,
            parsed_meta.fps,
            &slices,
        )
        .map_err(|err| JsValue::from_str(&err))?;

    formula_output_to_js(&output)
}

fn parse_formula_meta(meta: &JsValue) -> Result<FormulaEvalMeta, JsValue> {
    if !meta.is_object() || meta.is_null() {
        return Err(JsValue::from_str("formula meta must be an object"));
    }

    let frame_count = get_req_usize(meta, "frameCount")?;
    if frame_count > MAX_EVAL_FRAMES {
        let message = format!("frameCount {frame_count} exceeds maximum supported {MAX_EVAL_FRAMES}");
        return Err(JsValue::from_str(&message));
    }

    let frame_offset = get_opt_usize(meta, "frameOffset")?.unwrap_or(0);
    let fps = get_opt_f64(meta, "fps")?;

    let vars_val = get_prop(meta, "variables")?;
    let vars_arr = vars_val
        .dyn_into::<Array>()
        .map_err(|_| JsValue::from_str("field 'variables' must be an Array"))?;

    let var_count = vars_arr.length() as usize;
    if var_count > MAX_VARIABLES {
        let message = format!("variables count {var_count} exceeds maximum {MAX_VARIABLES}");
        return Err(JsValue::from_str(&message));
    }

    let mut variables = Vec::with_capacity(var_count);
    for idx in 0..vars_arr.length() {
        let entry = vars_arr.get(idx);
        if !entry.is_object() || entry.is_null() {
            return Err(JsValue::from_str("each variable entry must be an object"));
        }

        let name = get_req_str(&entry, "name")?;
        let series_index = get_opt_usize(&entry, "seriesIndex")?;
        let error = get_opt_str(&entry, "error")?;

        let binding = match (series_index, error) {
            (Some(series_idx), _) => VariableBinding::Series(series_idx),
            (None, Some(message)) => VariableBinding::Error(message),
            (None, None) => VariableBinding::Error(format!("variable '{name}' is not available")),
        };

        variables.push(VariableDef { name, binding });
    }

    Ok(FormulaEvalMeta {
        frame_count,
        frame_offset,
        fps,
        variables,
    })
}

fn extract_referenced_series(
    series_arrays: &Array,
    referenced: &[usize],
    frame_count: usize,
) -> Result<Vec<Vec<f64>>, JsValue> {
    let total = series_arrays.length() as usize;
    let mut extracted = Vec::with_capacity(referenced.len());

    for &series_idx in referenced {
        if series_idx >= total {
            let message = format!("series_arrays index {series_idx} out of bounds (len {total})");
            return Err(JsValue::from_str(&message));
        }

        let js_index =
            u32::try_from(series_idx).map_err(|_| JsValue::from_str("series_arrays index overflow"))?;
        let entry = series_arrays.get(js_index);
        let typed_array = entry.dyn_into::<Float64Array>().map_err(|_| {
            let message = format!("series_arrays[{series_idx}] must be a Float64Array");
            JsValue::from_str(&message)
        })?;

        let actual_len = typed_array.length() as usize;
        if actual_len != frame_count {
            let message = format!(
                "series_arrays[{series_idx}] length {actual_len} does not match frameCount {frame_count}"
            );
            return Err(JsValue::from_str(&message));
        }

        extracted.push(typed_array.to_vec());
    }

    Ok(extracted)
}

fn formula_output_to_js(output: &FormulaEvalOutput) -> Result<JsValue, JsValue> {
    let obj = new_object();
    set_bool(&obj, "ok", true)?;

    let values_js: JsValue = Float64Array::from(output.values.as_slice()).into();
    set_prop(&obj, "values", &values_js)?;

    let stats_js = formula_stats_to_js(&output.stats)?;
    set_prop(&obj, "stats", &stats_js)?;

    set_opt_str(&obj, "warning", output.warning.as_deref())?;
    Ok(obj)
}

fn formula_stats_to_js(stats: &FormulaStats) -> Result<JsValue, JsValue> {
    let obj = new_object();
    set_usize(&obj, "frameCount", stats.frame_count)?;
    set_usize(&obj, "finiteCount", stats.finite_count)?;
    set_usize(&obj, "missingCount", stats.missing_count)?;
    set_f64(&obj, "mean", stats.mean)?;
    set_f64(&obj, "std", stats.std)?;
    set_f64(&obj, "min", stats.min)?;
    set_f64(&obj, "max", stats.max)?;
    set_f64(&obj, "p1", stats.p1)?;
    set_f64(&obj, "p5", stats.p5)?;
    set_f64(&obj, "median", stats.median)?;
    set_f64(&obj, "p95", stats.p95)?;
    Ok(obj)
}

fn formula_error_to_js(source: &str, error: &FormulaError) -> Result<JsValue, JsValue> {
    let err_obj = new_object();
    set_str(&err_obj, "message", &error.message)?;

    let start_utf16 = utf8_byte_to_utf16_offset(source, error.start);
    let end_utf16 = utf8_byte_to_utf16_offset(source, error.end);
    set_usize(&err_obj, "start", start_utf16)?;
    set_usize(&err_obj, "end", end_utf16)?;

    let obj = new_object();
    set_bool(&obj, "ok", false)?;
    set_prop(&obj, "error", &err_obj)?;
    Ok(obj)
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

fn set_opt_str(target: &JsValue, key: &str, value: Option<&str>) -> Result<(), JsValue> {
    let value_js = match value {
        Some(text) => JsValue::from_str(text),
        None => JsValue::NULL,
    };
    set_prop(target, key, &value_js)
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

    let number = as_usize(&value, key)?;
    Ok(Some(number))
}
