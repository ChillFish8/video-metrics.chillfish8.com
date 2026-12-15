use flate2::Compression;

use crate::codec::{
    CodecLimits,
    decode_share_with_limits,
    deflate_with_level,
    encode_profile_with_limits,
    inflate_bounded,
};
use crate::types::{
    CodecDataset,
    DecodedShareData,
    ShareEncodeResult,
    SharePrecision,
    ShareViewState,
    ShareWorkspaceLayout,
};

pub const MAX_BUNDLE_ENCODED_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_BUNDLE_DECOMPRESSED_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_BUNDLE_FRAMES: usize = 500_000;
pub const MAX_BUNDLE_TOTAL_SAMPLES: usize = 2_000_000;
pub const MAX_BUNDLE_FORMULA_EXPR_BYTES: usize = 4096;
pub const MAX_BUNDLE_TOTAL_FORMULA_BYTES: usize = 65_536;
pub const MAX_RAW_DEFLATE_INPUT_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_RAW_INFLATE_OUTPUT_BYTES: usize = 32 * 1024 * 1024;

const BUNDLE_LIMITS: CodecLimits = CodecLimits {
    max_encoded_chars: MAX_BUNDLE_ENCODED_BYTES,
    max_decompressed_bytes: MAX_BUNDLE_DECOMPRESSED_BYTES,
    max_frames: MAX_BUNDLE_FRAMES,
    max_total_samples: MAX_BUNDLE_TOTAL_SAMPLES,
    fragment_limit_bytes: None,
    encoded_limit_bytes: MAX_BUNDLE_ENCODED_BYTES,
    max_formula_expr_bytes: MAX_BUNDLE_FORMULA_EXPR_BYTES,
    max_total_formula_bytes: MAX_BUNDLE_TOTAL_FORMULA_BYTES,
};

/// Encodes datasets, view state, and layout into a Base64URL bundle payload without the 4 KB URL cap.
pub fn encode_bundle(
    datasets: &[CodecDataset],
    view: &ShareViewState,
    layout: Option<&ShareWorkspaceLayout>,
    preferred: Option<SharePrecision>,
) -> Result<ShareEncodeResult, String> {
    let normalized_layout = layout.filter(|entry| !entry.panes.is_empty());
    let precision = preferred.unwrap_or(SharePrecision::High);
    encode_profile_with_limits(datasets, view, normalized_layout, precision, BUNDLE_LIMITS)
}

/// Decodes a Base64URL bundle payload with expanded file-bundle size limits.
pub fn decode_bundle(encoded: &str) -> Result<DecodedShareData, String> {
    decode_share_with_limits(encoded, BUNDLE_LIMITS)
}

/// Compresses raw bytes using raw DEFLATE for lossless bundle export.
pub fn deflate_raw(input: &[u8]) -> Result<Vec<u8>, String> {
    if input.len() > MAX_RAW_DEFLATE_INPUT_BYTES {
        return Err(format!(
            "deflate input exceeds {MAX_RAW_DEFLATE_INPUT_BYTES} bytes"
        ));
    }

    deflate_with_level(input, Compression::default())
}

/// Decompresses raw DEFLATE bytes with a strict upper bound to guard against zip bombs.
pub fn inflate_raw(input: &[u8]) -> Result<Vec<u8>, String> {
    if input.len() > MAX_RAW_DEFLATE_INPUT_BYTES {
        return Err(format!(
            "inflate input exceeds {MAX_RAW_DEFLATE_INPUT_BYTES} bytes"
        ));
    }

    inflate_bounded(input, MAX_RAW_INFLATE_OUTPUT_BYTES)
}
