use crate::types::{MetricKind, ParsedDatasetData};

const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];
const MAX_SKIP_DEPTH: usize = 64;

type ExtractedColumns = (usize, Vec<f64>, Option<Vec<f64>>, Option<Vec<f64>>);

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
    let mut cursor = JsonCursor::new(&sanitized);
    let (column_count, primary, qnorm, inf_norm) = cursor.parse_root()?;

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

struct JsonCursor<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonCursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }

    fn skip_ws(&mut self) {
        while let Some(&byte) = self.bytes.get(self.pos) {
            if matches!(byte, b' ' | b'\t' | b'\r' | b'\n') {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_root(&mut self) -> Result<ExtractedColumns, String> {
        self.skip_ws();
        let extracted = match self.peek() {
            Some(b'[') => self.parse_root_array()?,
            Some(b'{') => self.parse_wrapper_object()?,
            Some(_) => return Err(String::from("expected a JSON array or wrapper object")),
            None => return Err(String::from("failed to parse FFVship JSON: empty input")),
        };

        self.skip_ws();
        if self.pos != self.bytes.len() {
            return Err(String::from("failed to parse FFVship JSON: trailing characters"));
        }

        Ok(extracted)
    }

    fn parse_wrapper_object(&mut self) -> Result<ExtractedColumns, String> {
        self.pos += 1;
        self.skip_ws();

        let mut frames_col: Option<ExtractedColumns> = None;
        let mut scores_col: Option<ExtractedColumns> = None;
        let mut non_array_frames = false;
        let mut non_array_scores = false;

        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Err(String::from(
                "JSON object must contain a 'frames' or 'scores' array",
            ));
        }

        loop {
            self.skip_ws();
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(String::from("failed to parse FFVship JSON: expected ':'"));
            }
            self.pos += 1;
            self.skip_ws();

            if key == "frames" {
                if self.peek() == Some(b'[') {
                    frames_col = Some(self.parse_root_array()?);
                    non_array_frames = false;
                } else {
                    self.skip_value(0)?;
                    frames_col = None;
                    non_array_frames = true;
                }
            } else if key == "scores" && frames_col.is_none() && !non_array_frames {
                if self.peek() == Some(b'[') {
                    scores_col = Some(self.parse_root_array()?);
                    non_array_scores = false;
                } else {
                    self.skip_value(0)?;
                    scores_col = None;
                    non_array_scores = true;
                }
            } else {
                self.skip_value(0)?;
            }

            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    break;
                },
                _ => return Err(String::from("failed to parse FFVship JSON: expected ',' or '}'")),
            }
        }

        if let Some(extracted) = frames_col {
            return Ok(extracted);
        }

        if non_array_frames {
            return Err(String::from("wrapper field must be a JSON array"));
        }

        if let Some(extracted) = scores_col {
            return Ok(extracted);
        }

        if non_array_scores {
            return Err(String::from("wrapper field must be a JSON array"));
        }

        Err(String::from(
            "JSON object must contain a 'frames' or 'scores' array",
        ))
    }

    fn parse_root_array(&mut self) -> Result<ExtractedColumns, String> {
        self.pos += 1;
        self.skip_ws();

        match self.peek() {
            Some(b']') => {
                self.pos += 1;
                Err(String::from("metric JSON contains no frames"))
            },
            Some(b'[') => self.parse_2d_array_body(),
            Some(_) => self.parse_1d_array_body(),
            None => Err(String::from("failed to parse FFVship JSON: unexpected EOF")),
        }
    }

    fn parse_1d_array_body(&mut self) -> Result<ExtractedColumns, String> {
        let mut primary = Vec::new();
        let mut frame_idx = 0usize;

        loop {
            self.skip_ws();
            let value = self.parse_numeric_cell(frame_idx)?;
            primary.push(value);
            frame_idx += 1;

            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    break;
                },
                _ => return Err(String::from("failed to parse FFVship JSON: expected ',' or ']'")),
            }
        }

        Ok((1, primary, None, None))
    }

    fn parse_2d_array_body(&mut self) -> Result<ExtractedColumns, String> {
        let mut rows: Vec<Vec<f64>> = Vec::new();
        let mut max_cols = 0usize;
        let mut frame_idx = 0usize;

        loop {
            self.skip_ws();
            if self.peek() != Some(b'[') {
                return Err(format!("frame {frame_idx} is not an array"));
            }
            self.pos += 1;
            self.skip_ws();

            let mut row = Vec::new();
            if self.peek() == Some(b']') {
                self.pos += 1;
            } else {
                loop {
                    self.skip_ws();
                    let value = self.parse_numeric_cell(frame_idx)?;
                    row.push(value);

                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => self.pos += 1,
                        Some(b']') => {
                            self.pos += 1;
                            break;
                        },
                        _ => return Err(String::from("failed to parse FFVship JSON: expected ',' or ']'")),
                    }
                }
            }

            if row.len() > max_cols {
                max_cols = row.len();
            }
            rows.push(row);
            frame_idx += 1;

            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    break;
                },
                _ => return Err(String::from("failed to parse FFVship JSON: expected ',' or ']'")),
            }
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

    fn parse_numeric_cell(&mut self, frame_idx: usize) -> Result<f64, String> {
        if self.bytes[self.pos..].starts_with(b"null") {
            let after = self.bytes.get(self.pos + 4).copied();
            if !matches!(after, Some(byte) if byte.is_ascii_alphanumeric() || byte == b'_') {
                self.pos += 4;
                return Ok(f64::NAN);
            }
        }

        match self.peek() {
            Some(b'-' | b'0'..=b'9') => self.parse_number(),
            _ => Err(format!("non-numeric value at frame {frame_idx}")),
        }
    }

    fn parse_number(&mut self) -> Result<f64, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }

        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => {
                self.pos += 1;
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            },
            _ => return Err(String::from("failed to parse FFVship JSON: invalid number")),
        }

        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(String::from("failed to parse FFVship JSON: invalid fraction"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }

        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(String::from("failed to parse FFVship JSON: invalid exponent"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }

        let token = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| String::from("failed to parse FFVship JSON: invalid UTF-8"))?;
        let parsed = token
            .parse::<f64>()
            .map_err(|_| String::from("failed to parse FFVship JSON: invalid number"))?;

        if parsed.is_finite() {
            Ok(parsed)
        } else {
            Ok(f64::NAN)
        }
    }

    fn parse_string(&mut self) -> Result<String, String> {
        if self.peek() != Some(b'"') {
            return Err(String::from("failed to parse FFVship JSON: expected string"));
        }
        self.pos += 1;

        let mut out = String::new();
        while let Some(&byte) = self.bytes.get(self.pos) {
            self.pos += 1;
            if byte == b'"' {
                return Ok(out);
            }

            if byte < 0x20 {
                return Err(String::from(
                    "failed to parse FFVship JSON: control char in string",
                ));
            }

            if byte == b'\\' {
                let escaped = *self
                    .bytes
                    .get(self.pos)
                    .ok_or_else(|| String::from("failed to parse FFVship JSON: truncated escape"))?;
                self.pos += 1;
                match escaped {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\u{0008}'),
                    b'f' => out.push('\u{000C}'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let code = self.parse_hex4()?;
                        if let Some(ch) = char::from_u32(u32::from(code)) {
                            out.push(ch);
                        } else {
                            out.push('\u{FFFD}');
                        }
                    },
                    _ => return Err(String::from("failed to parse FFVship JSON: invalid escape")),
                }
                continue;
            }

            if byte < 0x80 {
                out.push(byte as char);
            } else {
                let rest = &self.bytes[self.pos - 1..];
                let ch = std::str::from_utf8(rest)
                    .ok()
                    .and_then(|text| text.chars().next())
                    .ok_or_else(|| String::from("failed to parse FFVship JSON: invalid UTF-8"))?;
                out.push(ch);
                self.pos += ch.len_utf8() - 1;
            }
        }

        Err(String::from("failed to parse FFVship JSON: unterminated string"))
    }

    fn parse_hex4(&mut self) -> Result<u16, String> {
        let slice = self
            .bytes
            .get(self.pos..self.pos + 4)
            .ok_or_else(|| String::from("failed to parse FFVship JSON: truncated unicode escape"))?;
        self.pos += 4;

        let mut value = 0u16;
        for &byte in slice {
            let digit = match byte {
                b'0'..=b'9' => byte - b'0',
                b'a'..=b'f' => byte - b'a' + 10,
                b'A'..=b'F' => byte - b'A' + 10,
                _ => return Err(String::from("failed to parse FFVship JSON: invalid hex escape")),
            };
            value = (value << 4) | u16::from(digit);
        }

        Ok(value)
    }

    fn skip_value(&mut self, depth: usize) -> Result<(), String> {
        if depth > MAX_SKIP_DEPTH {
            return Err(String::from("failed to parse FFVship JSON: nesting too deep"));
        }

        self.skip_ws();
        match self.peek() {
            Some(b'"') => {
                let _ = self.parse_string()?;
                Ok(())
            },
            Some(b'-' | b'0'..=b'9') => {
                let _ = self.parse_number()?;
                Ok(())
            },
            Some(b't') if self.bytes[self.pos..].starts_with(b"true") => {
                self.pos += 4;
                Ok(())
            },
            Some(b'f') if self.bytes[self.pos..].starts_with(b"false") => {
                self.pos += 5;
                Ok(())
            },
            Some(b'n') if self.bytes[self.pos..].starts_with(b"null") => {
                self.pos += 4;
                Ok(())
            },
            Some(b'[') => {
                self.pos += 1;
                self.skip_ws();
                if self.peek() == Some(b']') {
                    self.pos += 1;
                    return Ok(());
                }
                loop {
                    self.skip_value(depth + 1)?;
                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => self.pos += 1,
                        Some(b']') => {
                            self.pos += 1;
                            return Ok(());
                        },
                        _ => return Err(String::from("failed to parse FFVship JSON: expected ',' or ']'")),
                    }
                }
            },
            Some(b'{') => {
                self.pos += 1;
                self.skip_ws();
                if self.peek() == Some(b'}') {
                    self.pos += 1;
                    return Ok(());
                }
                loop {
                    self.skip_ws();
                    let _ = self.parse_string()?;
                    self.skip_ws();
                    if self.peek() != Some(b':') {
                        return Err(String::from("failed to parse FFVship JSON: expected ':'"));
                    }
                    self.pos += 1;
                    self.skip_value(depth + 1)?;
                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => self.pos += 1,
                        Some(b'}') => {
                            self.pos += 1;
                            return Ok(());
                        },
                        _ => return Err(String::from("failed to parse FFVship JSON: expected ',' or '}'")),
                    }
                }
            },
            _ => Err(String::from("failed to parse FFVship JSON: invalid value")),
        }
    }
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
