use std::io::{Read, Write};

use flate2::Compression;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;

use crate::base64url;
use crate::bitpack::{
    Predictor,
    QuantDomain,
    decode_cross_series_v2,
    decode_series_v1,
    decode_series_v2,
    encode_cross_series_v2,
    encode_series_v2,
    read_varint_u32,
    write_varint_u32,
};
use crate::codec_layout::{
    ByteReader,
    FormulaCodecLimits,
    decode_layout_v1_as_v2,
    decode_layout_v2,
    encode_layout_v2,
    truncate_utf8,
};
pub use crate::codec_layout::{MAX_PANES, MAX_TABS_PER_PANE, MAX_TOTAL_TABS};
use crate::types::{
    CodecDataset,
    DecodedShareData,
    HighlightRange,
    MetricErrorBounds,
    MetricKind,
    ParsedDatasetData,
    ShareEncodeResult,
    SharePrecision,
    ShareViewState,
    ShareWorkspaceLayout,
};

pub const MAX_SHARE_FRAGMENT_BYTES: usize = 4096;
pub const MAX_SHARE_ENCODED_BYTES: usize = 4092;
pub const MAX_START_FRAME_OFFSET: usize = 100_000_000;
pub const MAX_HIGHLIGHT_RANGES: usize = 32;

const FORMAT_VERSION_V1: u8 = 1;
const WIRE_V2_PREFIX_MASK: u8 = 0xFE;
const WIRE_V2_PREFIX: u8 = 0x06;
const WIRE_FLAG_DEFLATED: u8 = 0x01;
const FRAGMENT_PREFIX_BYTES: usize = 3;
const MAX_DECODE_INPUT_CHARS: usize = 8192;
const MAX_DECOMPRESSED_BYTES: usize = 2 * 1024 * 1024;
const MAX_DATASETS: usize = 16;
const MAX_FRAMES: usize = 500_000;
const MAX_TOTAL_SAMPLES: usize = 500_000;
const MAX_HIGHLIGHT_FRAME: usize = MAX_START_FRAME_OFFSET + MAX_FRAMES;
const MAX_NAME_BYTES: usize = 48;
const MAX_FPS_X1000: u32 = 1_000_000;
const MAX_URL_FORMULA_EXPR_BYTES: usize = 512;
const MAX_URL_TOTAL_FORMULA_BYTES: usize = 4096;

const FLAG_HAS_LAYOUT: u8 = 0x01;
const FLAG_HAS_OFFSET: u8 = 0x08;
const FLAG_HAS_FPS: u8 = 0x10;
const FLAG_HAS_WINDOW: u8 = 0x20;
const FLAG_HAS_HIGHLIGHTS: u8 = 0x40;
const V1_ALLOWED_FLAGS_MASK: u8 = 0b0000_0111;
const V2_ALLOWED_FLAGS_MASK: u8 = 0b0111_1111;

#[derive(Debug, Copy, Clone)]
pub(crate) struct CodecLimits {
    pub max_encoded_chars: usize,
    pub max_decompressed_bytes: usize,
    pub max_frames: usize,
    pub max_total_samples: usize,
    pub fragment_limit_bytes: Option<usize>,
    pub encoded_limit_bytes: usize,
    pub max_formula_expr_bytes: usize,
    pub max_total_formula_bytes: usize,
}

const URL_LIMITS: CodecLimits = CodecLimits {
    max_encoded_chars: MAX_DECODE_INPUT_CHARS,
    max_decompressed_bytes: MAX_DECOMPRESSED_BYTES,
    max_frames: MAX_FRAMES,
    max_total_samples: MAX_TOTAL_SAMPLES,
    fragment_limit_bytes: Some(MAX_SHARE_FRAGMENT_BYTES),
    encoded_limit_bytes: MAX_SHARE_ENCODED_BYTES,
    max_formula_expr_bytes: MAX_URL_FORMULA_EXPR_BYTES,
    max_total_formula_bytes: MAX_URL_TOTAL_FORMULA_BYTES,
};

/// Encodes datasets, frame offset, optional FPS, and editor layout into a Base64URL payload under 4,096 fragment bytes.
pub fn encode_share(
    datasets: &[CodecDataset],
    start_frame_offset: usize,
    fps: Option<f64>,
    layout: Option<&ShareWorkspaceLayout>,
    preferred: Option<SharePrecision>,
) -> Result<ShareEncodeResult, String> {
    let view = ShareViewState {
        start_frame_offset,
        fps,
        window_start: None,
        window_end: None,
        highlight_ranges: Vec::new(),
    };
    encode_share_with_view(datasets, &view, layout, preferred)
}

/// Encodes datasets, view state, and editor layout into a Base64URL payload under 4,096 fragment bytes.
pub fn encode_share_with_view(
    datasets: &[CodecDataset],
    view: &ShareViewState,
    layout: Option<&ShareWorkspaceLayout>,
    preferred: Option<SharePrecision>,
) -> Result<ShareEncodeResult, String> {
    let normalized_layout = layout.filter(|entry| !entry.panes.is_empty());

    if let Some(precision) = preferred {
        return encode_profile_with_limits(datasets, view, normalized_layout, precision, URL_LIMITS);
    }

    let profiles = [
        SharePrecision::High,
        SharePrecision::Balanced,
        SharePrecision::Compact,
    ];

    let mut last_attempt = None;
    for precision in profiles {
        let attempt = encode_profile_with_limits(datasets, view, normalized_layout, precision, URL_LIMITS)?;
        if attempt.allowed {
            return Ok(attempt);
        }
        last_attempt = Some(attempt);
    }

    last_attempt.ok_or_else(|| String::from("no precision profiles available"))
}

/// Decodes a v1 or v2 Base64URL share payload back into datasets, view state, and layout.
pub fn decode_share(encoded: &str) -> Result<DecodedShareData, String> {
    decode_share_with_limits(encoded, URL_LIMITS)
}

pub(crate) fn decode_share_with_limits(
    encoded: &str,
    limits: CodecLimits,
) -> Result<DecodedShareData, String> {
    if encoded.is_empty() || encoded.len() > limits.max_encoded_chars {
        return Err(format!(
            "share payload length must be 1..={}",
            limits.max_encoded_chars
        ));
    }

    let wire = base64url::decode(encoded).map_err(|err| format!("invalid base64url payload: {err}"))?;

    let first_byte = *wire.first().ok_or("unexpected end of share payload")?;
    if (first_byte & WIRE_V2_PREFIX_MASK) == WIRE_V2_PREFIX {
        let is_deflated = (first_byte & WIRE_FLAG_DEFLATED) != 0;
        let payload = &wire[1..];
        if is_deflated {
            let raw = inflate_bounded(payload, limits.max_decompressed_bytes)?;
            return decode_binary_v2(&raw, limits);
        }

        return decode_binary_v2(payload, limits);
    }

    let raw = inflate_bounded(&wire, limits.max_decompressed_bytes)?;
    let version = *raw.first().ok_or("unexpected end of share payload")?;
    match version {
        FORMAT_VERSION_V1 => decode_binary_v1(&raw, limits),
        other => Err(format!("unsupported share version: {other}")),
    }
}

pub(crate) fn inflate_bounded(input: &[u8], max_bytes: usize) -> Result<Vec<u8>, String> {
    let mut raw = Vec::new();
    DeflateDecoder::new(input)
        .take((max_bytes + 1) as u64)
        .read_to_end(&mut raw)
        .map_err(|err| format!("deflate decode failed: {err}"))?;

    if raw.len() > max_bytes {
        return Err(format!("decompressed payload exceeds {max_bytes} bytes"));
    }

    Ok(raw)
}

pub(crate) fn deflate_with_level(raw: &[u8], compression: Compression) -> Result<Vec<u8>, String> {
    let mut encoder = DeflateEncoder::new(Vec::new(), compression);
    encoder
        .write_all(raw)
        .map_err(|err| format!("deflate write failed: {err}"))?;
    encoder
        .finish()
        .map_err(|err| format!("deflate finish failed: {err}"))
}

pub(crate) fn encode_profile_with_limits(
    datasets: &[CodecDataset],
    view: &ShareViewState,
    layout: Option<&ShareWorkspaceLayout>,
    precision: SharePrecision,
    limits: CodecLimits,
) -> Result<ShareEncodeResult, String> {
    let raw = encode_binary_v2(datasets, view, layout, precision, limits)?;
    let deflated = deflate_with_level(&raw, Compression::best())?;

    let wire = if deflated.len() < raw.len() {
        let mut buf = Vec::with_capacity(1 + deflated.len());
        buf.push(WIRE_V2_PREFIX | WIRE_FLAG_DEFLATED);
        buf.extend_from_slice(&deflated);
        buf
    } else {
        let mut buf = Vec::with_capacity(1 + raw.len());
        buf.push(WIRE_V2_PREFIX);
        buf.extend_from_slice(&raw);
        buf
    };

    let encoded = base64url::encode(&wire);
    let encoded_bytes = encoded.len();
    let fragment_bytes = FRAGMENT_PREFIX_BYTES + encoded_bytes;
    let (allowed, limit_bytes, reason) = match limits.fragment_limit_bytes {
        Some(frag_limit) => {
            let ok = fragment_bytes < frag_limit && encoded_bytes <= limits.encoded_limit_bytes;
            let msg = (!ok).then(|| {
                format!("Share link is {fragment_bytes} bytes, exceeding the {frag_limit}-byte limit.")
            });
            (ok, frag_limit, msg)
        },
        None => {
            let ok = encoded_bytes <= limits.encoded_limit_bytes;
            let msg = (!ok).then(|| {
                format!(
                    "Bundle payload is {encoded_bytes} bytes, exceeding the {}-byte limit.",
                    limits.encoded_limit_bytes
                )
            });
            (ok, limits.encoded_limit_bytes, msg)
        },
    };

    Ok(ShareEncodeResult {
        allowed,
        precision,
        encoded: allowed.then_some(encoded),
        fragment_bytes,
        encoded_bytes,
        compressed_bytes: wire.len(),
        limit_bytes,
        max_error_by_metric: error_bounds(precision),
        reason,
    })
}

fn encode_fps_x1000(fps: f64) -> Result<u32, String> {
    if !fps.is_finite() || fps <= 0.0 {
        return Err(String::from("fps must be a positive finite number"));
    }

    let scaled = (fps * 1000.0).round();
    if scaled < 1.0 || scaled > f64::from(MAX_FPS_X1000) {
        return Err(format!("fps*1000 must be 1..={MAX_FPS_X1000}"));
    }

    Ok(scaled as u32)
}

fn resolve_window_bounds(
    window_start: Option<usize>,
    window_end: Option<usize>,
    frame_count: usize,
) -> Result<Option<(usize, usize)>, String> {
    match (window_start, window_end) {
        (None, None) => Ok(None),
        (Some(start), Some(end)) => {
            if frame_count == 0 || start > end || end >= frame_count {
                return Err(format!(
                    "invalid window range {start}..={end} for {frame_count} frames"
                ));
            }
            if start == 0 && end + 1 == frame_count {
                return Ok(None);
            }
            Ok(Some((start, end)))
        },
        _ => Err(String::from(
            "window_start and window_end must both be set or both be omitted",
        )),
    }
}

fn encode_binary_v2(
    datasets: &[CodecDataset],
    view: &ShareViewState,
    layout: Option<&ShareWorkspaceLayout>,
    precision: SharePrecision,
    limits: CodecLimits,
) -> Result<Vec<u8>, String> {
    if datasets.is_empty() || datasets.len() > MAX_DATASETS {
        return Err(format!("dataset count must be 1..={MAX_DATASETS}"));
    }

    if view.start_frame_offset > MAX_START_FRAME_OFFSET {
        return Err(format!("start_frame_offset must be 0..={MAX_START_FRAME_OFFSET}"));
    }

    let fps_x1000 = match view.fps {
        Some(value) => Some(encode_fps_x1000(value)?),
        None => None,
    };

    let expected_frames = datasets[0].primary.len();
    let window_bounds = resolve_window_bounds(view.window_start, view.window_end, expected_frames)?;

    if view.highlight_ranges.len() > MAX_HIGHLIGHT_RANGES {
        return Err(format!(
            "highlight_ranges count must be 0..={MAX_HIGHLIGHT_RANGES}"
        ));
    }
    for range in &view.highlight_ranges {
        if range.start > range.end || range.end > MAX_HIGHLIGHT_FRAME {
            return Err(format!("invalid highlight range {}..={}", range.start, range.end));
        }
    }

    let precision_id = match precision {
        SharePrecision::High => 0u8,
        SharePrecision::Balanced => 1u8,
        SharePrecision::Compact => 2u8,
    };

    let mut flags = (precision_id << 1) | u8::from(layout.is_some());
    if view.start_frame_offset > 0 {
        flags |= FLAG_HAS_OFFSET;
    }
    if fps_x1000.is_some() {
        flags |= FLAG_HAS_FPS;
    }
    if window_bounds.is_some() {
        flags |= FLAG_HAS_WINDOW;
    }
    if !view.highlight_ranges.is_empty() {
        flags |= FLAG_HAS_HIGHLIGHTS;
    }

    let mut out = Vec::new();
    out.push(flags);

    if view.start_frame_offset > 0 {
        write_varint_u32(&mut out, view.start_frame_offset as u32);
    }

    if let Some(encoded_fps) = fps_x1000 {
        write_varint_u32(&mut out, encoded_fps);
    }

    out.push(datasets.len() as u8);
    encode_datasets(datasets, precision, limits, &mut out)?;

    if let Some(workspace_layout) = layout {
        let formula_limits = FormulaCodecLimits {
            max_expr_bytes: limits.max_formula_expr_bytes,
            max_total_bytes: limits.max_total_formula_bytes,
        };
        encode_layout_v2(workspace_layout, datasets.len(), formula_limits, &mut out)?;
    }

    if let Some((win_start, win_end)) = window_bounds {
        write_varint_u32(&mut out, win_start as u32);
        write_varint_u32(&mut out, (win_end - win_start) as u32);
    }

    if !view.highlight_ranges.is_empty() {
        out.push(view.highlight_ranges.len() as u8);
        for range in &view.highlight_ranges {
            write_varint_u32(&mut out, range.start as u32);
            write_varint_u32(&mut out, (range.end - range.start) as u32);
        }
    }

    Ok(out)
}

fn encode_datasets(
    datasets: &[CodecDataset],
    precision: SharePrecision,
    limits: CodecLimits,
    out: &mut Vec<u8>,
) -> Result<(), String> {
    let expected_frames = datasets[0].primary.len();
    let mut total_samples = 0usize;

    for dataset in datasets {
        let frames = dataset.primary.len();
        if frames == 0 || frames > limits.max_frames {
            return Err(format!("frame count must be 1..={}", limits.max_frames));
        }

        if frames != expected_frames {
            return Err(format!(
                "dataset frame count mismatch: expected {expected_frames}, got {frames}"
            ));
        }

        if dataset.qnorm.as_ref().is_some_and(|col| col.len() != frames)
            || dataset.inf_norm.as_ref().is_some_and(|col| col.len() != frames)
        {
            return Err(String::from("auxiliary column length mismatch"));
        }

        let (metric_id, mask) = match dataset.metric {
            MetricKind::Ssimu2 => (0u8, 0b001u8),
            MetricKind::Cvvdp => (1u8, 0b001u8),
            MetricKind::Butteraugli => (
                2u8,
                0b010 | u8::from(dataset.qnorm.is_some()) | (u8::from(dataset.inf_norm.is_some()) << 2),
            ),
        };

        let ds_samples = (mask.count_ones() as usize)
            .checked_mul(frames)
            .ok_or("sample overflow")?;
        total_samples = total_samples.checked_add(ds_samples).ok_or("sample overflow")?;
        if total_samples > limits.max_total_samples {
            return Err(format!("total samples exceed {}", limits.max_total_samples));
        }

        let name_bytes = truncate_utf8(&dataset.name, MAX_NAME_BYTES);
        out.push(name_bytes.len() as u8);
        out.extend_from_slice(name_bytes);

        let qnorm_exp = if dataset.metric == MetricKind::Butteraugli && (mask & 0b001) != 0 {
            if dataset.qnorm_exp == 0 {
                5
            } else {
                dataset.qnorm_exp.min(32)
            }
        } else {
            0
        };
        out.extend_from_slice(&[metric_id, mask, qnorm_exp]);
        write_varint_u32(out, frames as u32);

        let scale = quant_scale(dataset.metric, precision);
        out.extend_from_slice(&scale.to_le_bytes());

        if dataset.metric == MetricKind::Butteraugli {
            let capture_ref = dataset.qnorm.is_some();
            let three_norm_ref = encode_series_v2(
                &dataset.primary,
                scale,
                Predictor::Avg12,
                QuantDomain::Log1p,
                capture_ref,
                out,
            );
            if let Some(qnorm) = &dataset.qnorm {
                encode_cross_series_v2(qnorm, scale, QuantDomain::Log1p, &three_norm_ref, out);
            }
            if let Some(inf_norm) = &dataset.inf_norm {
                encode_series_v2(inf_norm, scale, Predictor::Avg12, QuantDomain::Log1p, false, out);
            }
        } else {
            let predictor = match dataset.metric {
                MetricKind::Ssimu2 => Predictor::Avg12,
                MetricKind::Cvvdp => Predictor::D1,
                MetricKind::Butteraugli => unreachable!(),
            };
            encode_series_v2(
                &dataset.primary,
                scale,
                predictor,
                QuantDomain::Linear,
                false,
                out,
            );
        }
    }

    Ok(())
}

fn decode_precision(flags: u8) -> Result<SharePrecision, String> {
    match (flags >> 1) & 0x03 {
        0 => Ok(SharePrecision::High),
        1 => Ok(SharePrecision::Balanced),
        2 => Ok(SharePrecision::Compact),
        other => Err(format!("unknown precision id: {other}")),
    }
}

fn decode_datasets(
    reader: &mut ByteReader<'_>,
    dataset_count: usize,
    is_v2: bool,
    limits: CodecLimits,
) -> Result<Vec<ParsedDatasetData>, String> {
    let mut datasets = Vec::with_capacity(dataset_count);
    let mut total_samples = 0usize;
    let mut expected_frames: Option<usize> = None;

    for _ in 0..dataset_count {
        let name = reader.read_utf8(MAX_NAME_BYTES)?;
        let metric = match reader.read_u8()? {
            0 => MetricKind::Ssimu2,
            1 => MetricKind::Cvvdp,
            2 => MetricKind::Butteraugli,
            other => return Err(format!("unknown metric id: {other}")),
        };
        let mask = reader.read_u8()?;
        let qnorm_exp = reader.read_u8()?;
        validate_column_mask(metric, mask, qnorm_exp)?;

        let frame_count = read_varint_u32(reader.bytes, &mut reader.cursor)? as usize;
        if frame_count == 0 || frame_count > limits.max_frames {
            return Err(format!("invalid frame count: {frame_count}"));
        }

        if let Some(expected) = expected_frames {
            if frame_count != expected {
                return Err(format!(
                    "decoded frame count mismatch: expected {expected}, got {frame_count}"
                ));
            }
        } else {
            expected_frames = Some(frame_count);
        }

        let scale_bytes = reader.read_slice(2)?;
        let scale = u16::from_le_bytes([scale_bytes[0], scale_bytes[1]]);
        if scale == 0 {
            return Err(String::from("quant_scale_recip must be non-zero"));
        }

        let active_cols = mask.count_ones() as usize;
        let ds_samples = active_cols.checked_mul(frame_count).ok_or("sample overflow")?;
        total_samples = total_samples.checked_add(ds_samples).ok_or("sample overflow")?;
        if total_samples > limits.max_total_samples {
            return Err(format!("decoded samples exceed {}", limits.max_total_samples));
        }

        let (primary, qnorm, inf_norm) = if is_v2 {
            decode_columns_v2(reader, metric, mask, frame_count, scale)?
        } else {
            decode_columns_v1(reader, metric, mask, frame_count, scale)?
        };
        datasets.push(ParsedDatasetData {
            name,
            metric,
            metric_inferred: false,
            frame_count,
            column_count: active_cols,
            primary,
            qnorm,
            inf_norm,
            qnorm_exp,
        });
    }

    Ok(datasets)
}

fn decode_binary_v2(raw: &[u8], limits: CodecLimits) -> Result<DecodedShareData, String> {
    let mut reader = ByteReader {
        bytes: raw,
        cursor: 0,
    };

    let flags = reader.read_u8()?;
    if (flags & !V2_ALLOWED_FLAGS_MASK) != 0 {
        return Err(format!("invalid share flags: {flags:#04x}"));
    }

    let has_layout = (flags & FLAG_HAS_LAYOUT) != 0;
    let has_offset = (flags & FLAG_HAS_OFFSET) != 0;
    let has_fps = (flags & FLAG_HAS_FPS) != 0;
    let has_window = (flags & FLAG_HAS_WINDOW) != 0;
    let has_highlights = (flags & FLAG_HAS_HIGHLIGHTS) != 0;
    let precision = decode_precision(flags)?;

    let start_frame_offset = if has_offset {
        let offset = read_varint_u32(reader.bytes, &mut reader.cursor)? as usize;
        if offset == 0 || offset > MAX_START_FRAME_OFFSET {
            return Err(format!(
                "invalid start_frame_offset: {offset} (must be 1..={MAX_START_FRAME_OFFSET})"
            ));
        }
        offset
    } else {
        0
    };

    let fps = if has_fps {
        let fps_x1000 = read_varint_u32(reader.bytes, &mut reader.cursor)?;
        if fps_x1000 == 0 || fps_x1000 > MAX_FPS_X1000 {
            return Err(format!(
                "invalid fps_x1000: {fps_x1000} (must be 1..={MAX_FPS_X1000})"
            ));
        }
        Some(f64::from(fps_x1000) / 1000.0)
    } else {
        None
    };

    let dataset_count = usize::from(reader.read_u8()?);
    if dataset_count == 0 || dataset_count > MAX_DATASETS {
        return Err(format!("invalid dataset count: {dataset_count}"));
    }

    let datasets = decode_datasets(&mut reader, dataset_count, true, limits)?;
    let frame_count = datasets[0].frame_count;

    let layout = if has_layout {
        let formula_limits = FormulaCodecLimits {
            max_expr_bytes: limits.max_formula_expr_bytes,
            max_total_bytes: limits.max_total_formula_bytes,
        };
        Some(decode_layout_v2(&mut reader, dataset_count, formula_limits)?)
    } else {
        None
    };

    let (window_start, window_end) = if has_window {
        let start = read_varint_u32(reader.bytes, &mut reader.cursor)? as usize;
        let span = read_varint_u32(reader.bytes, &mut reader.cursor)? as usize;
        let end = start.checked_add(span).ok_or("window range overflow")?;
        if end >= frame_count {
            return Err(format!(
                "invalid window range {start}..={end} for {frame_count} frames"
            ));
        }
        (Some(start), Some(end))
    } else {
        (None, None)
    };

    let highlight_ranges = if has_highlights {
        let count = usize::from(reader.read_u8()?);
        if count == 0 || count > MAX_HIGHLIGHT_RANGES {
            return Err(format!("invalid highlight_ranges count: {count}"));
        }
        let mut ranges = Vec::with_capacity(count);
        for _ in 0..count {
            let start = read_varint_u32(reader.bytes, &mut reader.cursor)? as usize;
            let span = read_varint_u32(reader.bytes, &mut reader.cursor)? as usize;
            let end = start.checked_add(span).ok_or("highlight range overflow")?;
            if end > MAX_HIGHLIGHT_FRAME {
                return Err(format!("invalid highlight range {start}..={end}"));
            }
            ranges.push(HighlightRange { start, end });
        }
        ranges
    } else {
        Vec::new()
    };

    if reader.cursor != raw.len() {
        return Err(String::from("trailing bytes in share payload"));
    }

    Ok(DecodedShareData {
        precision,
        start_frame_offset,
        fps,
        window_start,
        window_end,
        highlight_ranges,
        datasets,
        layout,
    })
}

fn decode_binary_v1(raw: &[u8], limits: CodecLimits) -> Result<DecodedShareData, String> {
    let mut reader = ByteReader {
        bytes: raw,
        cursor: 0,
    };

    let version = reader.read_u8()?;
    if version != FORMAT_VERSION_V1 {
        return Err(format!("unsupported share version: {version}"));
    }

    let flags = reader.read_u8()?;
    if (flags & !V1_ALLOWED_FLAGS_MASK) != 0 {
        return Err(format!("invalid share flags: {flags:#04x}"));
    }

    let has_layout = (flags & FLAG_HAS_LAYOUT) != 0;
    let precision = decode_precision(flags)?;

    let dataset_count = usize::from(reader.read_u8()?);
    if dataset_count == 0 || dataset_count > MAX_DATASETS {
        return Err(format!("invalid dataset count: {dataset_count}"));
    }

    let datasets = decode_datasets(&mut reader, dataset_count, false, limits)?;

    let layout = if has_layout {
        decode_layout_v1_as_v2(&mut reader, dataset_count)?
    } else {
        None
    };

    if reader.cursor != raw.len() {
        return Err(String::from("trailing bytes in share payload"));
    }

    Ok(DecodedShareData {
        precision,
        start_frame_offset: 0,
        fps: None,
        window_start: None,
        window_end: None,
        highlight_ranges: Vec::new(),
        datasets,
        layout,
    })
}

type DecodedColumns = (Vec<f64>, Option<Vec<f64>>, Option<Vec<f64>>);

fn decode_columns_v1(
    reader: &mut ByteReader<'_>,
    metric: MetricKind,
    mask: u8,
    frame_count: usize,
    scale: u16,
) -> Result<DecodedColumns, String> {
    if metric != MetricKind::Butteraugli {
        let primary = decode_series_v1(reader.bytes, &mut reader.cursor, frame_count, scale)?;
        return Ok((primary, None, None));
    }

    let col0 = ((mask & 0b001) != 0)
        .then(|| decode_series_v1(reader.bytes, &mut reader.cursor, frame_count, scale))
        .transpose()?;
    let col1 = ((mask & 0b010) != 0)
        .then(|| decode_series_v1(reader.bytes, &mut reader.cursor, frame_count, scale))
        .transpose()?;
    let col2 = ((mask & 0b100) != 0)
        .then(|| decode_series_v1(reader.bytes, &mut reader.cursor, frame_count, scale))
        .transpose()?;

    assemble_butteraugli_columns(col1, col0, col2)
}

fn decode_columns_v2(
    reader: &mut ByteReader<'_>,
    metric: MetricKind,
    mask: u8,
    frame_count: usize,
    scale: u16,
) -> Result<DecodedColumns, String> {
    if metric != MetricKind::Butteraugli {
        let predictor = match metric {
            MetricKind::Ssimu2 => Predictor::Avg12,
            MetricKind::Cvvdp => Predictor::D1,
            MetricKind::Butteraugli => unreachable!(),
        };
        let (primary, _) = decode_series_v2(
            reader.bytes,
            &mut reader.cursor,
            frame_count,
            scale,
            predictor,
            QuantDomain::Linear,
            false,
        )?;
        return Ok((primary, None, None));
    }

    let has_qnorm = (mask & 0b001) != 0;
    let has_three_norm = (mask & 0b010) != 0;
    let has_inf_norm = (mask & 0b100) != 0;

    let (col1, three_norm_ref) = if has_three_norm {
        let (vals, refs) = decode_series_v2(
            reader.bytes,
            &mut reader.cursor,
            frame_count,
            scale,
            Predictor::Avg12,
            QuantDomain::Log1p,
            has_qnorm,
        )?;
        (Some(vals), Some(refs))
    } else {
        (None, None)
    };

    let col0 = if has_qnorm {
        let vals = decode_cross_series_v2(
            reader.bytes,
            &mut reader.cursor,
            frame_count,
            scale,
            QuantDomain::Log1p,
            three_norm_ref.as_deref(),
        )?;
        Some(vals)
    } else {
        None
    };

    let col2 = if has_inf_norm {
        let (vals, _) = decode_series_v2(
            reader.bytes,
            &mut reader.cursor,
            frame_count,
            scale,
            Predictor::Avg12,
            QuantDomain::Log1p,
            false,
        )?;
        Some(vals)
    } else {
        None
    };

    assemble_butteraugli_columns(col1, col0, col2)
}

fn assemble_butteraugli_columns(
    three_norm: Option<Vec<f64>>,
    qnorm: Option<Vec<f64>>,
    inf_norm: Option<Vec<f64>>,
) -> Result<DecodedColumns, String> {
    match (three_norm, qnorm, inf_norm) {
        (Some(primary), qnorm, inf_norm) => Ok((primary, qnorm, inf_norm)),
        (None, Some(primary), inf_norm) => Ok((primary, None, inf_norm)),
        (None, None, Some(primary)) => Ok((primary, None, None)),
        (None, None, None) => Err(String::from("butteraugli dataset has no active columns")),
    }
}

fn validate_column_mask(metric: MetricKind, mask: u8, qnorm_exp: u8) -> Result<(), String> {
    match metric {
        MetricKind::Ssimu2 | MetricKind::Cvvdp if mask == 0b001 && qnorm_exp == 0 => Ok(()),
        MetricKind::Butteraugli if mask != 0 && (mask & !0b111) == 0 => {
            let has_qnorm = (mask & 0b001) != 0;
            if (has_qnorm && (1..=32).contains(&qnorm_exp)) || (!has_qnorm && qnorm_exp == 0) {
                Ok(())
            } else {
                Err(format!("invalid qnorm_exp {qnorm_exp} for mask {mask:#04x}"))
            }
        },
        _ => Err(format!(
            "invalid column mask {mask:#04x} or qnorm_exp {qnorm_exp}"
        )),
    }
}

fn quant_scale(metric: MetricKind, precision: SharePrecision) -> u16 {
    match (metric, precision) {
        (MetricKind::Ssimu2, SharePrecision::High) => 20,
        (MetricKind::Ssimu2, SharePrecision::Balanced) => 10,
        (MetricKind::Ssimu2, SharePrecision::Compact) => 4,
        (MetricKind::Cvvdp, SharePrecision::High) => 1000,
        (MetricKind::Cvvdp, SharePrecision::Balanced) => 500,
        (MetricKind::Cvvdp, SharePrecision::Compact) => 200,
        (MetricKind::Butteraugli, SharePrecision::High) => 200,
        (MetricKind::Butteraugli, SharePrecision::Balanced) => 100,
        (MetricKind::Butteraugli, SharePrecision::Compact) => 50,
    }
}

fn error_bounds(precision: SharePrecision) -> MetricErrorBounds {
    match precision {
        SharePrecision::High => MetricErrorBounds {
            ssimu2: 0.025,
            cvvdp: 0.0005,
            butteraugli: 0.0050,
        },
        SharePrecision::Balanced => MetricErrorBounds {
            ssimu2: 0.050,
            cvvdp: 0.0010,
            butteraugli: 0.0100,
        },
        SharePrecision::Compact => MetricErrorBounds {
            ssimu2: 0.125,
            cvvdp: 0.0025,
            butteraugli: 0.0200,
        },
    }
}
