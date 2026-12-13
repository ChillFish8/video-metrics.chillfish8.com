use serde_json::Value;

use crate::types::{MetricKind, ParsedDatasetData};

const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];

/// Replaces bare non-finite JSON tokens with `null` while preserving strings and valid numbers.
pub fn sanitize_non_finite(bytes: &[u8]) -> Vec<u8> {
    let slice = bytes.strip_prefix(&UTF8_BOM).unwrap_or(bytes);
    let mut out = Vec::with_capacity(slice.len());
    let mut index = 0;
    let mut in_string = false;
    let mut escaped = false;

    while index < slice.len() {
        let byte = slice[index];

        if in_string {
            out.push(byte);
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                in_string = false;
            }
            index += 1;
            continue;
        }

        if byte == b'"' {
            in_string = true;
            out.push(byte);
            index += 1;
            continue;
        }

        if let Some(token_end) = match_non_finite_token(slice, index) {
            out.extend_from_slice(b"null");
            index = token_end;
            continue;
        }

        out.push(byte);
        index += 1;
    }

    out
}

/// Parses an FFVship JSON payload and detects its video quality metric.
pub fn parse_ffvship(raw: &str, filename: &str) -> Result<ParsedDatasetData, String> {
    let sanitized = sanitize_non_finite(raw.as_bytes());
    let root: Value =
        serde_json::from_slice(&sanitized).map_err(|err| format!("failed to parse FFVship JSON: {err}"))?;

    let array_value = unwrap_root_array(&root)?;
    let (column_count, primary, qnorm, inf_norm) = extract_columns(array_value)?;

    let has_finite = primary.iter().any(|value| value.is_finite());
    if !has_finite {
        return Err(String::from("metric JSON contains no finite values"));
    }

    let (metric, metric_inferred) = detect_metric(column_count, filename, &primary);
    let qnorm_exp = if qnorm.is_some() { 5 } else { 0 };
    let name = derive_dataset_name(filename);
    let frame_count = primary.len();

    Ok(ParsedDatasetData {
        name,
        metric,
        metric_inferred,
        frame_count,
        column_count,
        primary,
        qnorm,
        inf_norm,
        qnorm_exp,
    })
}

fn match_non_finite_token(slice: &[u8], start: usize) -> Option<usize> {
    if start > 0 && is_invalid_preceding(slice[start - 1]) {
        return None;
    }

    let first = slice[start];
    let word_start = if first == b'+' || first == b'-' {
        start + 1
    } else {
        start
    };

    let remaining = slice.get(word_start..)?;
    let keyword_len = match_keyword_len(remaining)?;
    let token_end = word_start + keyword_len;

    if let Some(&after) = slice.get(token_end)
        && (after.is_ascii_alphanumeric() || after == b'_')
    {
        return None;
    }

    Some(token_end)
}

fn is_invalid_preceding(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'.' || byte == b'"'
}

fn match_keyword_len(remaining: &[u8]) -> Option<usize> {
    if starts_with_ignore_ascii_case(remaining, b"infinity") {
        return Some(8);
    }

    if starts_with_ignore_ascii_case(remaining, b"inf") {
        return Some(3);
    }

    if starts_with_ignore_ascii_case(remaining, b"nan") {
        return Some(3);
    }

    None
}

fn starts_with_ignore_ascii_case(haystack: &[u8], needle: &[u8]) -> bool {
    if haystack.len() < needle.len() {
        return false;
    }

    haystack[..needle.len()].eq_ignore_ascii_case(needle)
}

fn unwrap_root_array(root: &Value) -> Result<&[Value], String> {
    match root {
        Value::Array(items) => Ok(items.as_slice()),
        Value::Object(map) => {
            let inner = map.get("frames").or_else(|| map.get("scores"));
            match inner {
                Some(Value::Array(items)) => Ok(items.as_slice()),
                Some(_) => Err(String::from("wrapper field must be a JSON array")),
                None => Err(String::from(
                    "JSON object must contain a 'frames' or 'scores' array",
                )),
            }
        },
        _ => Err(String::from("expected a JSON array or wrapper object")),
    }
}

type ExtractedColumns = (usize, Vec<f64>, Option<Vec<f64>>, Option<Vec<f64>>);

fn extract_columns(items: &[Value]) -> Result<ExtractedColumns, String> {
    if items.is_empty() {
        return Err(String::from("metric JSON contains no frames"));
    }

    if items[0].is_array() {
        extract_2d_columns(items)
    } else {
        extract_1d_column(items)
    }
}

fn extract_1d_column(items: &[Value]) -> Result<ExtractedColumns, String> {
    let mut primary = Vec::with_capacity(items.len());

    for (frame_idx, item) in items.iter().enumerate() {
        let value = parse_numeric_cell(item, frame_idx)?;
        primary.push(value);
    }

    Ok((1, primary, None, None))
}

fn extract_2d_columns(items: &[Value]) -> Result<ExtractedColumns, String> {
    let mut rows = Vec::with_capacity(items.len());
    let mut max_cols = 0usize;

    for (frame_idx, item) in items.iter().enumerate() {
        let Some(row_values) = item.as_array() else {
            return Err(format!("frame {frame_idx} is not an array"));
        };

        let mut parsed_row = Vec::with_capacity(row_values.len());
        for cell in row_values {
            let value = parse_numeric_cell(cell, frame_idx)?;
            parsed_row.push(value);
        }

        if parsed_row.len() > max_cols {
            max_cols = parsed_row.len();
        }
        rows.push(parsed_row);
    }

    if max_cols == 0 {
        return Err(String::from("metric JSON rows contain no columns"));
    }

    let frame_count = rows.len();
    if max_cols >= 3 {
        let mut qnorm = Vec::with_capacity(frame_count);
        let mut primary = Vec::with_capacity(frame_count);
        let mut inf_norm = Vec::with_capacity(frame_count);

        for row in &rows {
            qnorm.push(row.first().copied().unwrap_or(f64::NAN));
            primary.push(row.get(1).copied().unwrap_or(f64::NAN));
            inf_norm.push(row.get(2).copied().unwrap_or(f64::NAN));
        }

        Ok((max_cols, primary, Some(qnorm), Some(inf_norm)))
    } else {
        let mut primary = Vec::with_capacity(frame_count);
        for row in &rows {
            primary.push(row.first().copied().unwrap_or(f64::NAN));
        }

        Ok((max_cols, primary, None, None))
    }
}

fn parse_numeric_cell(value: &Value, frame_idx: usize) -> Result<f64, String> {
    match value {
        Value::Null => Ok(f64::NAN),
        Value::Number(number) => Ok(number.as_f64().unwrap_or(f64::NAN)),
        _ => Err(format!("non-numeric value at frame {frame_idx}")),
    }
}

fn detect_metric(column_count: usize, filename: &str, primary: &[f64]) -> (MetricKind, bool) {
    if column_count >= 3 {
        return (MetricKind::Butteraugli, false);
    }

    let lower = filename.to_ascii_lowercase();
    if lower.contains("butteraugli") || lower.contains("butter") || lower.contains(".ba.") {
        return (MetricKind::Butteraugli, false);
    }

    if lower.contains("cvvdp") || lower.contains("jod") {
        return (MetricKind::Cvvdp, false);
    }

    if lower.contains("ssimu") || lower.contains("ssimulacra") || lower.contains("ss2") {
        return (MetricKind::Ssimu2, false);
    }

    let inferred = infer_metric_from_values(primary);
    (inferred, true)
}

fn infer_metric_from_values(primary: &[f64]) -> MetricKind {
    let mut finite: Vec<f64> = primary
        .iter()
        .copied()
        .filter(|value| value.is_finite())
        .collect();

    if finite.iter().any(|&value| value < 0.0 || value > 10.5) {
        return MetricKind::Ssimu2;
    }

    finite.sort_by(f64::total_cmp);
    let mid = finite.len() / 2;
    let median = if finite.len().is_multiple_of(2) {
        0.5 * (finite[mid - 1] + finite[mid])
    } else {
        finite[mid]
    };

    let count = finite.len() as f64;
    let mean = finite.iter().sum::<f64>() / count;
    let variance = finite.iter().map(|value| (value - mean).powi(2)).sum::<f64>() / count;
    let std_dev = variance.sqrt();

    let mut diff_sum = 0.0;
    let mut diff_count = 0usize;
    for pair in primary.windows(2) {
        if pair[0].is_finite() && pair[1].is_finite() {
            diff_sum += (pair[1] - pair[0]).abs();
            diff_count += 1;
        }
    }

    let mean_abs_diff = if diff_count > 0 {
        diff_sum / diff_count as f64
    } else {
        0.0
    };
    let relative_roughness = mean_abs_diff / std_dev.max(1e-6);

    if median >= 3.5 && relative_roughness < 0.35 {
        MetricKind::Cvvdp
    } else {
        MetricKind::Butteraugli
    }
}

fn derive_dataset_name(filename: &str) -> String {
    let basename = filename.rsplit(['/', '\\']).next().unwrap_or(filename).trim();

    let stripped = if basename.len() >= 5 && basename[basename.len() - 5..].eq_ignore_ascii_case(".json") {
        &basename[..basename.len() - 5]
    } else {
        basename
    };

    let cleaned = stripped.trim();
    if cleaned.is_empty() {
        String::from("dataset")
    } else {
        cleaned.to_string()
    }
}
