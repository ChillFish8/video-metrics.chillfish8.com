use std::io::{Read, Write};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use flate2::Compression;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;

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
use crate::types::{
    CodecDataset,
    DecodedShareData,
    MetricErrorBounds,
    MetricKind,
    OutlierDisplayMode,
    ParsedDatasetData,
    ShareEditorTab,
    ShareEncodeResult,
    ShareGraphSettings,
    ShareLayoutPane,
    SharePaneOrientation,
    SharePrecision,
    ShareWorkspaceLayout,
};

pub const MAX_SHARE_FRAGMENT_BYTES: usize = 4096;
pub const MAX_SHARE_ENCODED_BYTES: usize = 4092;
pub const MAX_START_FRAME_OFFSET: usize = 100_000_000;
pub const MAX_PANES: usize = 8;
pub const MAX_TABS_PER_PANE: usize = 16;
pub const MAX_TOTAL_TABS: usize = 32;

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
const MAX_NAME_BYTES: usize = 48;
const MAX_TITLE_BYTES: usize = 32;
const MAX_TILE_DATASETS: usize = 8;
const MAX_V1_TABS: usize = 16;
const MAX_V1_TILES_PER_TAB: usize = 16;
const MAX_FPS_X1000: u32 = 1_000_000;
const MIN_OUTLIER_SIGMA_TENTHS: u8 = 10;
const MAX_OUTLIER_SIGMA_TENTHS: u8 = 100;

const FLAG_HAS_LAYOUT: u8 = 0x01;
const FLAG_HAS_OFFSET: u8 = 0x08;
const FLAG_HAS_FPS: u8 = 0x10;
const V1_ALLOWED_FLAGS_MASK: u8 = 0b0000_0111;
const V2_ALLOWED_FLAGS_MASK: u8 = 0b0001_1111;

const TAB_KIND_GRAPH: u8 = 0;
const TAB_KIND_ANALYTICS: u8 = 1;
const TAB_KIND_GRAPH_WITH_SETTINGS: u8 = 2;

const SETTINGS_INVERT_Y: u16 = 0x0001;
const SETTINGS_ROLLING_BASELINE: u16 = 0x0002;
const SETTINGS_SHIFTS: u16 = 0x0004;
const SETTINGS_REFERENCE_BANDS: u16 = 0x0008;
const SETTINGS_THREE_NORM: u16 = 0x0040;
const SETTINGS_QNORM: u16 = 0x0080;
const SETTINGS_INF_NORM: u16 = 0x0100;
const SETTINGS_RESERVED_MASK: u16 = 0xFE00;

/// Encodes datasets, frame offset, optional FPS, and editor layout into a Base64URL payload under 4,096 fragment bytes.
pub fn encode_share(
    datasets: &[CodecDataset],
    start_frame_offset: usize,
    fps: Option<f64>,
    layout: Option<&ShareWorkspaceLayout>,
    preferred: Option<SharePrecision>,
) -> Result<ShareEncodeResult, String> {
    let normalized_layout = layout.filter(|entry| !entry.panes.is_empty());

    if let Some(precision) = preferred {
        return encode_profile(datasets, start_frame_offset, fps, normalized_layout, precision);
    }

    let profiles = [
        SharePrecision::High,
        SharePrecision::Balanced,
        SharePrecision::Compact,
    ];

    let mut last_attempt = None;
    for precision in profiles {
        let attempt = encode_profile(datasets, start_frame_offset, fps, normalized_layout, precision)?;
        if attempt.allowed {
            return Ok(attempt);
        }
        last_attempt = Some(attempt);
    }

    last_attempt.ok_or_else(|| String::from("no precision profiles available"))
}

/// Decodes a v1 or v2 Base64URL share payload back into datasets, frame offset, FPS, and layout.
pub fn decode_share(encoded: &str) -> Result<DecodedShareData, String> {
    if encoded.is_empty() || encoded.len() > MAX_DECODE_INPUT_CHARS {
        return Err(format!(
            "share payload length must be 1..={MAX_DECODE_INPUT_CHARS}"
        ));
    }

    let wire = URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|err| format!("invalid base64url payload: {err}"))?;

    let first_byte = *wire.first().ok_or("unexpected end of share payload")?;
    if (first_byte & WIRE_V2_PREFIX_MASK) == WIRE_V2_PREFIX {
        let is_deflated = (first_byte & WIRE_FLAG_DEFLATED) != 0;
        let payload = &wire[1..];
        if is_deflated {
            let raw = inflate_bounded(payload)?;
            return decode_binary_v2(&raw);
        }

        return decode_binary_v2(payload);
    }

    let raw = inflate_bounded(&wire)?;
    let version = *raw.first().ok_or("unexpected end of share payload")?;
    match version {
        FORMAT_VERSION_V1 => decode_binary_v1(&raw),
        other => Err(format!("unsupported share version: {other}")),
    }
}

fn inflate_bounded(input: &[u8]) -> Result<Vec<u8>, String> {
    let mut raw = Vec::new();
    DeflateDecoder::new(input)
        .take((MAX_DECOMPRESSED_BYTES + 1) as u64)
        .read_to_end(&mut raw)
        .map_err(|err| format!("deflate decode failed: {err}"))?;

    if raw.len() > MAX_DECOMPRESSED_BYTES {
        return Err(format!(
            "decompressed payload exceeds {MAX_DECOMPRESSED_BYTES} bytes"
        ));
    }

    Ok(raw)
}

fn deflate_bytes(raw: &[u8]) -> Result<Vec<u8>, String> {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::best());
    encoder
        .write_all(raw)
        .map_err(|err| format!("deflate write failed: {err}"))?;
    encoder
        .finish()
        .map_err(|err| format!("deflate finish failed: {err}"))
}

fn encode_profile(
    datasets: &[CodecDataset],
    start_frame_offset: usize,
    fps: Option<f64>,
    layout: Option<&ShareWorkspaceLayout>,
    precision: SharePrecision,
) -> Result<ShareEncodeResult, String> {
    let raw = encode_binary_v2(datasets, start_frame_offset, fps, layout, precision)?;
    let deflated = deflate_bytes(&raw)?;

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

    let encoded = URL_SAFE_NO_PAD.encode(&wire);
    let encoded_bytes = encoded.len();
    let fragment_bytes = FRAGMENT_PREFIX_BYTES + encoded_bytes;
    let allowed = fragment_bytes < MAX_SHARE_FRAGMENT_BYTES && encoded_bytes <= MAX_SHARE_ENCODED_BYTES;
    let reason = (!allowed).then(|| {
        format!("Share link is {fragment_bytes} bytes, exceeding the {MAX_SHARE_FRAGMENT_BYTES}-byte limit.")
    });

    Ok(ShareEncodeResult {
        allowed,
        precision,
        encoded: allowed.then_some(encoded),
        fragment_bytes,
        encoded_bytes,
        compressed_bytes: wire.len(),
        limit_bytes: MAX_SHARE_FRAGMENT_BYTES,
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

fn encode_binary_v2(
    datasets: &[CodecDataset],
    start_frame_offset: usize,
    fps: Option<f64>,
    layout: Option<&ShareWorkspaceLayout>,
    precision: SharePrecision,
) -> Result<Vec<u8>, String> {
    if datasets.is_empty() || datasets.len() > MAX_DATASETS {
        return Err(format!("dataset count must be 1..={MAX_DATASETS}"));
    }

    if start_frame_offset > MAX_START_FRAME_OFFSET {
        return Err(format!("start_frame_offset must be 0..={MAX_START_FRAME_OFFSET}"));
    }

    let fps_x1000 = match fps {
        Some(value) => Some(encode_fps_x1000(value)?),
        None => None,
    };

    let precision_id = match precision {
        SharePrecision::High => 0u8,
        SharePrecision::Balanced => 1u8,
        SharePrecision::Compact => 2u8,
    };

    let mut flags = (precision_id << 1) | u8::from(layout.is_some());
    if start_frame_offset > 0 {
        flags |= FLAG_HAS_OFFSET;
    }
    if fps_x1000.is_some() {
        flags |= FLAG_HAS_FPS;
    }

    let mut out = Vec::new();
    out.push(flags);

    if start_frame_offset > 0 {
        write_varint_u32(&mut out, start_frame_offset as u32);
    }

    if let Some(encoded_fps) = fps_x1000 {
        write_varint_u32(&mut out, encoded_fps);
    }

    out.push(datasets.len() as u8);
    encode_datasets(datasets, precision, &mut out)?;

    if let Some(workspace_layout) = layout {
        encode_layout_v2(workspace_layout, datasets.len(), &mut out)?;
    }

    Ok(out)
}

fn encode_datasets(
    datasets: &[CodecDataset],
    precision: SharePrecision,
    out: &mut Vec<u8>,
) -> Result<(), String> {
    let expected_frames = datasets[0].primary.len();
    let mut total_samples = 0usize;

    for dataset in datasets {
        let frames = dataset.primary.len();
        if frames == 0 || frames > MAX_FRAMES {
            return Err(format!("frame count must be 1..={MAX_FRAMES}"));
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
        if total_samples > MAX_TOTAL_SAMPLES {
            return Err(format!("total samples exceed {MAX_TOTAL_SAMPLES}"));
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

fn encode_graph_settings(settings: ShareGraphSettings, out: &mut Vec<u8>) -> Result<(), String> {
    if !settings.outlier_sigma.is_finite() {
        return Err(String::from("outlier_sigma must be finite"));
    }

    let sigma_tenths_f64 = (settings.outlier_sigma * 10.0).round();
    if sigma_tenths_f64 < f64::from(MIN_OUTLIER_SIGMA_TENTHS)
        || sigma_tenths_f64 > f64::from(MAX_OUTLIER_SIGMA_TENTHS)
    {
        return Err(format!(
            "outlier_sigma tenths must be {MIN_OUTLIER_SIGMA_TENTHS}..={MAX_OUTLIER_SIGMA_TENTHS}"
        ));
    }

    let mode_bits = match settings.outlier_mode {
        OutlierDisplayMode::Markers => 0u16,
        OutlierDisplayMode::Raw => 1u16,
        OutlierDisplayMode::Prune => 2u16,
    };

    let mut flags = mode_bits << 4;
    if settings.invert_y {
        flags |= SETTINGS_INVERT_Y;
    }
    if settings.show_rolling_baseline {
        flags |= SETTINGS_ROLLING_BASELINE;
    }
    if settings.show_shifts {
        flags |= SETTINGS_SHIFTS;
    }
    if settings.show_reference_bands {
        flags |= SETTINGS_REFERENCE_BANDS;
    }
    if settings.show_three_norm {
        flags |= SETTINGS_THREE_NORM;
    }
    if settings.show_qnorm {
        flags |= SETTINGS_QNORM;
    }
    if settings.show_inf_norm {
        flags |= SETTINGS_INF_NORM;
    }

    out.extend_from_slice(&flags.to_le_bytes());
    out.push(sigma_tenths_f64 as u8);
    Ok(())
}

fn encode_layout_v2(
    layout: &ShareWorkspaceLayout,
    dataset_count: usize,
    out: &mut Vec<u8>,
) -> Result<(), String> {
    if layout.panes.is_empty() || layout.panes.len() > MAX_PANES {
        return Err(format!("pane count must be 1..={MAX_PANES}"));
    }

    let orientation_byte = match layout.orientation {
        SharePaneOrientation::Horizontal => 0u8,
        SharePaneOrientation::Vertical => 1u8,
    };
    out.push(orientation_byte);
    out.push(layout.panes.len() as u8);

    let mut total_tabs = 0usize;
    for pane in &layout.panes {
        if pane.tabs.is_empty() || pane.tabs.len() > MAX_TABS_PER_PANE {
            return Err(format!("pane tab count must be 1..={MAX_TABS_PER_PANE}"));
        }

        total_tabs += pane.tabs.len();
        if total_tabs > MAX_TOTAL_TABS {
            return Err(format!("total tab count exceeds {MAX_TOTAL_TABS}"));
        }

        if pane.active_tab_index >= pane.tabs.len() {
            return Err(String::from("pane active_tab_index out of range"));
        }

        out.push(pane.tabs.len() as u8);
        out.push(pane.active_tab_index as u8);

        for tab in &pane.tabs {
            match tab {
                ShareEditorTab::Graph {
                    title,
                    dataset_indices,
                    settings,
                } => {
                    if dataset_indices.is_empty() || dataset_indices.len() > MAX_TILE_DATASETS {
                        return Err(format!("graph tab dataset count must be 1..={MAX_TILE_DATASETS}"));
                    }

                    let kind_byte = if settings.is_some() {
                        TAB_KIND_GRAPH_WITH_SETTINGS
                    } else {
                        TAB_KIND_GRAPH
                    };
                    out.push(kind_byte);

                    let title_bytes = truncate_utf8(title, MAX_TITLE_BYTES);
                    out.push(title_bytes.len() as u8);
                    out.extend_from_slice(title_bytes);

                    out.push(dataset_indices.len() as u8);
                    for &ds_idx in dataset_indices {
                        if ds_idx >= dataset_count {
                            return Err(String::from("layout dataset index out of range"));
                        }
                        out.push(ds_idx as u8);
                    }

                    if let Some(graph_settings) = *settings {
                        encode_graph_settings(graph_settings, out)?;
                    }
                },
                ShareEditorTab::Analytics { title, dataset_index } => {
                    if *dataset_index >= dataset_count {
                        return Err(String::from("analytics tab dataset index out of range"));
                    }

                    out.push(TAB_KIND_ANALYTICS);

                    let title_bytes = truncate_utf8(title, MAX_TITLE_BYTES);
                    out.push(title_bytes.len() as u8);
                    out.extend_from_slice(title_bytes);
                    out.push(*dataset_index as u8);
                },
            }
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
        if frame_count == 0 || frame_count > MAX_FRAMES {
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
        if total_samples > MAX_TOTAL_SAMPLES {
            return Err(format!("decoded samples exceed {MAX_TOTAL_SAMPLES}"));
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

fn decode_binary_v2(raw: &[u8]) -> Result<DecodedShareData, String> {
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

    let datasets = decode_datasets(&mut reader, dataset_count, true)?;

    let layout = if has_layout {
        Some(decode_layout_v2(&mut reader, dataset_count)?)
    } else {
        None
    };

    if reader.cursor != raw.len() {
        return Err(String::from("trailing bytes in share payload"));
    }

    Ok(DecodedShareData {
        precision,
        start_frame_offset,
        fps,
        datasets,
        layout,
    })
}

fn decode_binary_v1(raw: &[u8]) -> Result<DecodedShareData, String> {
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

    let datasets = decode_datasets(&mut reader, dataset_count, false)?;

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
        datasets,
        layout,
    })
}

fn decode_graph_settings(reader: &mut ByteReader<'_>) -> Result<ShareGraphSettings, String> {
    let flag_bytes = reader.read_slice(2)?;
    let flags = u16::from_le_bytes([flag_bytes[0], flag_bytes[1]]);
    if (flags & SETTINGS_RESERVED_MASK) != 0 {
        return Err(format!("invalid graph settings flags: {flags:#06x}"));
    }

    let outlier_mode = match (flags >> 4) & 0x03 {
        0 => OutlierDisplayMode::Markers,
        1 => OutlierDisplayMode::Raw,
        2 => OutlierDisplayMode::Prune,
        other => return Err(format!("unknown outlier_mode id: {other}")),
    };

    let sigma_tenths = reader.read_u8()?;
    if !(MIN_OUTLIER_SIGMA_TENTHS..=MAX_OUTLIER_SIGMA_TENTHS).contains(&sigma_tenths) {
        return Err(format!(
            "invalid outlier_sigma tenths: {sigma_tenths} (must be {MIN_OUTLIER_SIGMA_TENTHS}..={MAX_OUTLIER_SIGMA_TENTHS})"
        ));
    }

    Ok(ShareGraphSettings {
        invert_y: (flags & SETTINGS_INVERT_Y) != 0,
        show_rolling_baseline: (flags & SETTINGS_ROLLING_BASELINE) != 0,
        show_shifts: (flags & SETTINGS_SHIFTS) != 0,
        show_reference_bands: (flags & SETTINGS_REFERENCE_BANDS) != 0,
        outlier_mode,
        outlier_sigma: f64::from(sigma_tenths) / 10.0,
        show_three_norm: (flags & SETTINGS_THREE_NORM) != 0,
        show_qnorm: (flags & SETTINGS_QNORM) != 0,
        show_inf_norm: (flags & SETTINGS_INF_NORM) != 0,
    })
}

fn decode_layout_v2(
    reader: &mut ByteReader<'_>,
    dataset_count: usize,
) -> Result<ShareWorkspaceLayout, String> {
    let orientation = match reader.read_u8()? {
        0 => SharePaneOrientation::Horizontal,
        1 => SharePaneOrientation::Vertical,
        other => return Err(format!("invalid pane orientation: {other}")),
    };

    let pane_count = usize::from(reader.read_u8()?);
    if pane_count == 0 || pane_count > MAX_PANES {
        return Err(format!("invalid pane count: {pane_count}"));
    }

    let mut panes = Vec::with_capacity(pane_count);
    let mut total_tabs = 0usize;

    for _ in 0..pane_count {
        let tab_count = usize::from(reader.read_u8()?);
        if tab_count == 0 || tab_count > MAX_TABS_PER_PANE {
            return Err(format!("invalid pane tab count: {tab_count}"));
        }

        total_tabs += tab_count;
        if total_tabs > MAX_TOTAL_TABS {
            return Err(format!("total tab count exceeds {MAX_TOTAL_TABS}"));
        }

        let active_tab_index = usize::from(reader.read_u8()?);
        if active_tab_index >= tab_count {
            return Err(format!(
                "invalid active_tab_index {active_tab_index} for {tab_count} tabs"
            ));
        }

        let mut tabs = Vec::with_capacity(tab_count);
        for _ in 0..tab_count {
            let tab_kind = reader.read_u8()?;
            let title = reader.read_utf8(MAX_TITLE_BYTES)?;

            match tab_kind {
                TAB_KIND_GRAPH | TAB_KIND_GRAPH_WITH_SETTINGS => {
                    let ds_count = usize::from(reader.read_u8()?);
                    if ds_count == 0 || ds_count > MAX_TILE_DATASETS {
                        return Err(format!("invalid graph tab dataset count: {ds_count}"));
                    }

                    let indices = reader.read_slice(ds_count)?;
                    let mut dataset_indices = Vec::with_capacity(ds_count);
                    for &raw_idx in indices {
                        let ds_idx = usize::from(raw_idx);
                        if ds_idx >= dataset_count {
                            return Err(format!("layout dataset index {ds_idx} out of bounds"));
                        }
                        dataset_indices.push(ds_idx);
                    }

                    let settings = if tab_kind == TAB_KIND_GRAPH_WITH_SETTINGS {
                        Some(decode_graph_settings(reader)?)
                    } else {
                        None
                    };

                    tabs.push(ShareEditorTab::Graph {
                        title,
                        dataset_indices,
                        settings,
                    });
                },
                TAB_KIND_ANALYTICS => {
                    let dataset_index = usize::from(reader.read_u8()?);
                    if dataset_index >= dataset_count {
                        return Err(format!("analytics dataset index {dataset_index} out of bounds"));
                    }

                    tabs.push(ShareEditorTab::Analytics { title, dataset_index });
                },
                other => return Err(format!("invalid tab kind: {other}")),
            }
        }

        panes.push(ShareLayoutPane {
            active_tab_index,
            tabs,
        });
    }

    Ok(ShareWorkspaceLayout { orientation, panes })
}

fn decode_layout_v1_as_v2(
    reader: &mut ByteReader<'_>,
    dataset_count: usize,
) -> Result<Option<ShareWorkspaceLayout>, String> {
    let tab_count = usize::from(reader.read_u8()?);
    if tab_count == 0 || tab_count > MAX_V1_TABS {
        return Err(format!("invalid layout tab count: {tab_count}"));
    }

    let mut converted_tabs = Vec::new();
    for _ in 0..tab_count {
        let title = reader.read_utf8(MAX_TITLE_BYTES)?;
        let tile_count = usize::from(reader.read_u8()?);
        if tile_count > MAX_V1_TILES_PER_TAB {
            return Err(format!("invalid tile count: {tile_count}"));
        }

        for _ in 0..tile_count {
            let ds_count = usize::from(reader.read_u8()?);
            if ds_count == 0 || ds_count > MAX_TILE_DATASETS {
                return Err(format!("invalid tile dataset count: {ds_count}"));
            }

            let indices = reader.read_slice(ds_count)?;
            let mut dataset_indices = Vec::with_capacity(ds_count);
            for &raw_idx in indices {
                let ds_idx = usize::from(raw_idx);
                if ds_idx >= dataset_count {
                    return Err(format!("layout dataset index {ds_idx} out of bounds"));
                }
                dataset_indices.push(ds_idx);
            }

            if converted_tabs.len() < MAX_TOTAL_TABS {
                converted_tabs.push(ShareEditorTab::Graph {
                    title: title.clone(),
                    dataset_indices,
                    settings: None,
                });
            }
        }
    }

    if converted_tabs.is_empty() {
        return Ok(None);
    }

    Ok(Some(ShareWorkspaceLayout {
        orientation: SharePaneOrientation::Horizontal,
        panes: vec![ShareLayoutPane {
            active_tab_index: 0,
            tabs: converted_tabs,
        }],
    }))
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

fn truncate_utf8(input: &str, max_bytes: usize) -> &[u8] {
    if input.len() <= max_bytes {
        return input.as_bytes();
    }

    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }

    &input.as_bytes()[..end]
}

struct ByteReader<'a> {
    bytes: &'a [u8],
    cursor: usize,
}

impl<'a> ByteReader<'a> {
    fn read_u8(&mut self) -> Result<u8, String> {
        let byte = *self
            .bytes
            .get(self.cursor)
            .ok_or("unexpected end of share payload")?;
        self.cursor += 1;
        Ok(byte)
    }

    fn read_slice(&mut self, len: usize) -> Result<&'a [u8], String> {
        let end = self.cursor.checked_add(len).ok_or("cursor overflow")?;
        if end > self.bytes.len() {
            return Err(String::from("truncated share payload"));
        }
        let slice = &self.bytes[self.cursor..end];
        self.cursor = end;
        Ok(slice)
    }

    fn read_utf8(&mut self, max_len: usize) -> Result<String, String> {
        let len = usize::from(self.read_u8()?);
        if len > max_len {
            return Err(format!("string length {len} exceeds {max_len}"));
        }
        let bytes = self.read_slice(len)?;
        std::str::from_utf8(bytes)
            .map(str::to_string)
            .map_err(|err| format!("invalid UTF-8 string: {err}"))
    }
}
