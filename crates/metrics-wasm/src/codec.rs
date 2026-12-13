use std::io::{Read, Write};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use flate2::Compression;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;

use crate::bitpack::{
    pack_pfor128_deltas,
    read_varint_u32,
    unpack_pfor128_deltas,
    write_varint_u32,
    zigzag_decode,
    zigzag_encode,
};
use crate::types::{
    CodecDataset,
    DecodedShareData,
    MetricErrorBounds,
    MetricKind,
    ParsedDatasetData,
    ShareEncodeResult,
    ShareLayoutTab,
    SharePrecision,
};

pub const MAX_SHARE_FRAGMENT_BYTES: usize = 4096;
pub const MAX_SHARE_ENCODED_BYTES: usize = 4092;

const FORMAT_VERSION: u8 = 1;
const FRAGMENT_PREFIX_BYTES: usize = 3;
const MAX_DECODE_INPUT_CHARS: usize = 8192;
const MAX_DECOMPRESSED_BYTES: usize = 2 * 1024 * 1024;
const MAX_DATASETS: usize = 16;
const MAX_FRAMES: usize = 500_000;
const MAX_TOTAL_SAMPLES: usize = 500_000;
const MAX_NAME_BYTES: usize = 48;
const MAX_TABS: usize = 16;
const MAX_TITLE_BYTES: usize = 32;
const MAX_TILES_PER_TAB: usize = 16;
const MAX_TILE_DATASETS: usize = 8;
const MAX_QUANTIZED_ABS: f64 = 1_000_000_000.0;

/// Encodes datasets and optional layout into a Base64URL payload under 4,096 fragment bytes.
pub fn encode_share(
    datasets: &[CodecDataset],
    layout: Option<&[ShareLayoutTab]>,
    preferred: Option<SharePrecision>,
) -> Result<ShareEncodeResult, String> {
    let tabs = layout.filter(|list| !list.is_empty());
    if let Some(precision) = preferred {
        return encode_profile(datasets, tabs, precision);
    }

    let profiles = [
        SharePrecision::High,
        SharePrecision::Balanced,
        SharePrecision::Compact,
    ];
    let mut last = None;
    for precision in profiles {
        let attempt = encode_profile(datasets, tabs, precision)?;
        if attempt.allowed {
            return Ok(attempt);
        }
        last = Some(attempt);
    }
    last.ok_or_else(|| String::from("no precision profiles available"))
}

/// Decodes a Base64URL share payload back into datasets and optional layout.
pub fn decode_share(encoded: &str) -> Result<DecodedShareData, String> {
    if encoded.is_empty() || encoded.len() > MAX_DECODE_INPUT_CHARS {
        return Err(format!(
            "share payload length must be 1..={MAX_DECODE_INPUT_CHARS}"
        ));
    }

    let compressed = URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|err| format!("invalid base64url payload: {err}"))?;
    let mut raw = Vec::new();
    DeflateDecoder::new(compressed.as_slice())
        .take((MAX_DECOMPRESSED_BYTES + 1) as u64)
        .read_to_end(&mut raw)
        .map_err(|err| format!("deflate decode failed: {err}"))?;
    if raw.len() > MAX_DECOMPRESSED_BYTES {
        return Err(format!(
            "decompressed payload exceeds {MAX_DECOMPRESSED_BYTES} bytes"
        ));
    }

    decode_binary_v1(&raw)
}

fn encode_profile(
    datasets: &[CodecDataset],
    layout: Option<&[ShareLayoutTab]>,
    precision: SharePrecision,
) -> Result<ShareEncodeResult, String> {
    let raw = encode_binary_v1(datasets, layout, precision)?;
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::best());
    encoder
        .write_all(&raw)
        .map_err(|err| format!("deflate write failed: {err}"))?;
    let compressed = encoder
        .finish()
        .map_err(|err| format!("deflate finish failed: {err}"))?;
    let encoded = URL_SAFE_NO_PAD.encode(&compressed);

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
        compressed_bytes: compressed.len(),
        limit_bytes: MAX_SHARE_FRAGMENT_BYTES,
        max_error_by_metric: error_bounds(precision),
        reason,
    })
}

fn encode_binary_v1(
    datasets: &[CodecDataset],
    layout: Option<&[ShareLayoutTab]>,
    precision: SharePrecision,
) -> Result<Vec<u8>, String> {
    if datasets.is_empty() || datasets.len() > MAX_DATASETS {
        return Err(format!("dataset count must be 1..={MAX_DATASETS}"));
    }

    let mut out = Vec::new();
    let prec_id = match precision {
        SharePrecision::High => 0u8,
        SharePrecision::Balanced => 1u8,
        SharePrecision::Compact => 2u8,
    };
    out.extend_from_slice(&[
        FORMAT_VERSION,
        u8::from(layout.is_some()) | (prec_id << 1),
        datasets.len() as u8,
    ]);

    let mut total_samples = 0usize;
    for dataset in datasets {
        let frames = dataset.primary.len();
        if frames == 0 || frames > MAX_FRAMES {
            return Err(format!("frame count must be 1..={MAX_FRAMES}"));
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
        write_varint_u32(&mut out, frames as u32);

        let scale = quant_scale(dataset.metric, precision);
        out.extend_from_slice(&scale.to_le_bytes());

        if dataset.metric == MetricKind::Butteraugli {
            if let Some(qnorm) = &dataset.qnorm {
                encode_series(qnorm, scale, &mut out);
            }
            encode_series(&dataset.primary, scale, &mut out);
            if let Some(inf_norm) = &dataset.inf_norm {
                encode_series(inf_norm, scale, &mut out);
            }
        } else {
            encode_series(&dataset.primary, scale, &mut out);
        }
    }

    if let Some(tabs) = layout {
        if tabs.len() > MAX_TABS {
            return Err(format!("tab count exceeds {MAX_TABS}"));
        }
        out.push(tabs.len() as u8);
        for tab in tabs {
            if tab.tiles.len() > MAX_TILES_PER_TAB {
                return Err(format!("tile count exceeds {MAX_TILES_PER_TAB}"));
            }
            let title_bytes = truncate_utf8(&tab.title, MAX_TITLE_BYTES);
            out.push(title_bytes.len() as u8);
            out.extend_from_slice(title_bytes);
            out.push(tab.tiles.len() as u8);
            for tile in &tab.tiles {
                if tile.is_empty() || tile.len() > MAX_TILE_DATASETS {
                    return Err(format!("tile dataset count must be 1..={MAX_TILE_DATASETS}"));
                }
                out.push(tile.len() as u8);
                for &ds_idx in tile {
                    if ds_idx >= datasets.len() {
                        return Err(String::from("layout dataset index out of range"));
                    }
                    out.push(ds_idx as u8);
                }
            }
        }
    }

    Ok(out)
}

fn encode_series(series: &[f64], scale_recip: u16, out: &mut Vec<u8>) {
    let has_nulls = series.iter().any(|value| !value.is_finite());
    out.push(u8::from(has_nulls));
    if has_nulls {
        let start = out.len();
        out.resize(start + series.len().div_ceil(8), 0);
        for (index, &value) in series.iter().enumerate() {
            if value.is_finite() {
                out[start + (index >> 3)] |= 1u8 << (index & 7);
            }
        }
    }

    let scale = f64::from(scale_recip);
    let quantize = |v: f64| (v * scale).round().clamp(-MAX_QUANTIZED_ABS, MAX_QUANTIZED_ABS) as i32;
    let first_q = if series[0].is_finite() {
        quantize(series[0])
    } else {
        0
    };
    write_varint_u32(out, zigzag_encode(first_q));
    if series.len() <= 1 {
        return;
    }

    let mut prev = first_q;
    let mut deltas = Vec::with_capacity(series.len() - 1);
    for &value in &series[1..] {
        if value.is_finite() {
            let quantized = quantize(value);
            deltas.push(quantized - prev);
            prev = quantized;
        } else {
            deltas.push(0);
        }
    }
    pack_pfor128_deltas(&deltas, out);
}

fn decode_binary_v1(raw: &[u8]) -> Result<DecodedShareData, String> {
    let mut reader = ByteReader {
        bytes: raw,
        cursor: 0,
    };
    let version = reader.read_u8()?;
    if version != FORMAT_VERSION {
        return Err(format!("unsupported share version: {version}"));
    }

    let flags = reader.read_u8()?;
    if (flags & !0b0000_0111) != 0 {
        return Err(format!("invalid share flags: {flags:#04x}"));
    }
    let has_layout = (flags & 1) != 0;
    let precision = match (flags >> 1) & 0x03 {
        0 => SharePrecision::High,
        1 => SharePrecision::Balanced,
        2 => SharePrecision::Compact,
        other => return Err(format!("unknown precision id: {other}")),
    };

    let dataset_count = usize::from(reader.read_u8()?);
    if dataset_count == 0 || dataset_count > MAX_DATASETS {
        return Err(format!("invalid dataset count: {dataset_count}"));
    }

    let mut datasets = Vec::with_capacity(dataset_count);
    let mut total_samples = 0usize;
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

        let (primary, qnorm, inf_norm) = decode_columns(&mut reader, metric, mask, frame_count, scale)?;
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

    let layout = if has_layout {
        Some(decode_layout(&mut reader, dataset_count)?)
    } else {
        None
    };
    if reader.cursor != raw.len() {
        return Err(String::from("trailing bytes in share payload"));
    }

    Ok(DecodedShareData {
        precision,
        datasets,
        layout,
    })
}

type DecodedColumns = (Vec<f64>, Option<Vec<f64>>, Option<Vec<f64>>);

fn decode_columns(
    reader: &mut ByteReader<'_>,
    metric: MetricKind,
    mask: u8,
    frame_count: usize,
    scale: u16,
) -> Result<DecodedColumns, String> {
    if metric != MetricKind::Butteraugli {
        let primary = decode_series(reader, frame_count, scale)?;
        return Ok((primary, None, None));
    }

    let col0 = ((mask & 0b001) != 0)
        .then(|| decode_series(reader, frame_count, scale))
        .transpose()?;
    let col1 = ((mask & 0b010) != 0)
        .then(|| decode_series(reader, frame_count, scale))
        .transpose()?;
    let col2 = ((mask & 0b100) != 0)
        .then(|| decode_series(reader, frame_count, scale))
        .transpose()?;

    match (col1, col0, col2) {
        (Some(primary), qnorm, inf_norm) => Ok((primary, qnorm, inf_norm)),
        (None, Some(primary), inf_norm) => Ok((primary, None, inf_norm)),
        (None, None, Some(primary)) => Ok((primary, None, None)),
        (None, None, None) => Err(String::from("butteraugli dataset has no active columns")),
    }
}

fn decode_series(
    reader: &mut ByteReader<'_>,
    frame_count: usize,
    scale_recip: u16,
) -> Result<Vec<f64>, String> {
    let has_nulls = reader.read_u8()?;
    if has_nulls > 1 {
        return Err(format!("invalid has_nulls flag: {has_nulls}"));
    }

    let bitmap = if has_nulls == 1 {
        Some(reader.read_slice(frame_count.div_ceil(8))?)
    } else {
        None
    };
    let first_varint = read_varint_u32(reader.bytes, &mut reader.cursor)?;
    let first_q = zigzag_decode(first_varint);
    let deltas = if frame_count > 1 {
        unpack_pfor128_deltas(reader.bytes, &mut reader.cursor, frame_count - 1)?
    } else {
        Vec::new()
    };

    let scale = f64::from(scale_recip);
    let mut values = Vec::with_capacity(frame_count);
    let mut acc = first_q;
    let first_valid = bitmap.is_none_or(|bytes| (bytes[0] & 1) != 0);
    values.push(
        if first_valid {
            f64::from(acc) / scale
        } else {
            f64::NAN
        },
    );

    for (offset, delta) in deltas.into_iter().enumerate() {
        acc = acc
            .checked_add(delta)
            .ok_or("quantized delta overflow during decode")?;
        let idx = offset + 1;
        let valid = bitmap.is_none_or(|bytes| (bytes[idx >> 3] & (1u8 << (idx & 7))) != 0);
        values.push(if valid { f64::from(acc) / scale } else { f64::NAN });
    }
    Ok(values)
}

fn decode_layout(reader: &mut ByteReader<'_>, dataset_count: usize) -> Result<Vec<ShareLayoutTab>, String> {
    let tab_count = usize::from(reader.read_u8()?);
    if tab_count == 0 || tab_count > MAX_TABS {
        return Err(format!("invalid layout tab count: {tab_count}"));
    }

    let mut tabs = Vec::with_capacity(tab_count);
    for _ in 0..tab_count {
        let title = reader.read_utf8(MAX_TITLE_BYTES)?;
        let tile_count = usize::from(reader.read_u8()?);
        if tile_count > MAX_TILES_PER_TAB {
            return Err(format!("invalid tile count: {tile_count}"));
        }

        let mut tiles = Vec::with_capacity(tile_count);
        for _ in 0..tile_count {
            let ds_count = usize::from(reader.read_u8()?);
            if ds_count == 0 || ds_count > MAX_TILE_DATASETS {
                return Err(format!("invalid tile dataset count: {ds_count}"));
            }
            let indices = reader.read_slice(ds_count)?;
            let mut tile = Vec::with_capacity(ds_count);
            for &raw_idx in indices {
                let ds_idx = usize::from(raw_idx);
                if ds_idx >= dataset_count {
                    return Err(format!("layout dataset index {ds_idx} out of bounds"));
                }
                tile.push(ds_idx);
            }
            tiles.push(tile);
        }
        tabs.push(ShareLayoutTab { title, tiles });
    }
    Ok(tabs)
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
            butteraugli: 0.0025,
        },
        SharePrecision::Balanced => MetricErrorBounds {
            ssimu2: 0.050,
            cvvdp: 0.0010,
            butteraugli: 0.0050,
        },
        SharePrecision::Compact => MetricErrorBounds {
            ssimu2: 0.125,
            cvvdp: 0.0025,
            butteraugli: 0.0100,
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
