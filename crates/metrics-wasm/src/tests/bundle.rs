use crate::bundle::{
    MAX_BUNDLE_ENCODED_BYTES,
    MAX_RAW_INFLATE_OUTPUT_BYTES,
    decode_bundle,
    deflate_raw,
    encode_bundle,
    inflate_raw,
};
use crate::codec::{MAX_HIGHLIGHT_RANGES, decode_share, encode_share, encode_share_with_view};
use crate::types::{CodecDataset, HighlightRange, MetricKind, SharePrecision, ShareViewState};

fn make_noisy_series(len: usize) -> Vec<f64> {
    let mut seed = 0x5EED_CAFEu32;
    let mut out = Vec::with_capacity(len);
    for _ in 0..len {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let unit = f64::from(seed) / f64::from(u32::MAX);
        out.push(20.0 + unit * 75.0);
    }
    out
}

#[test]
fn bundle_codec_encodes_and_decodes_large_uncapped_series() {
    let primary = make_noisy_series(12_000);
    let dataset = CodecDataset {
        name: String::from("noisy_12k_ssimu2"),
        metric: MetricKind::Ssimu2,
        qnorm_exp: 0,
        primary: primary.clone(),
        qnorm: None,
        inf_norm: None,
    };

    let url_attempt = encode_share(
        std::slice::from_ref(&dataset),
        0,
        Some(24.0),
        None,
        Some(SharePrecision::High),
    )
    .expect("url encode attempt");
    assert!(!url_attempt.allowed);

    let view = ShareViewState {
        start_frame_offset: 500,
        fps: Some(23.976),
        window_start: Some(1200),
        window_end: Some(4800),
        highlight_ranges: vec![
            HighlightRange {
                start: 1800,
                end: 2100,
            },
            HighlightRange {
                start: 3000,
                end: 3250,
            },
        ],
    };

    let bundle = encode_bundle(&[dataset], &view, None, Some(SharePrecision::High)).expect("bundle encode");
    assert!(bundle.allowed);
    assert_eq!(bundle.limit_bytes, MAX_BUNDLE_ENCODED_BYTES);
    assert!(bundle.encoded_bytes > 4096);

    let encoded = bundle.encoded.expect("encoded bundle string");
    assert!(decode_share(&encoded).is_err());

    let decoded = decode_bundle(&encoded).expect("bundle decode");
    assert_eq!(decoded.precision, SharePrecision::High);
    assert_eq!(decoded.start_frame_offset, 500);
    assert_eq!(decoded.fps, Some(23.976));
    assert_eq!(decoded.window_start, Some(1200));
    assert_eq!(decoded.window_end, Some(4800));
    assert_eq!(decoded.highlight_ranges, view.highlight_ranges);
    assert_eq!(decoded.datasets.len(), 1);
    assert_eq!(decoded.datasets[0].frame_count, 12_000);

    let bound = bundle.max_error_by_metric.ssimu2 + 1e-9;
    for (orig, rec) in primary.iter().zip(decoded.datasets[0].primary.iter()) {
        assert!((orig - rec).abs() <= bound);
    }
}

#[test]
fn codec_v2_view_state_round_trips_and_adds_zero_bytes_when_default() {
    let primary: Vec<f64> = (0..256).map(|idx| 82.0 + (idx as f64 * 0.05).sin()).collect();
    let dataset = CodecDataset {
        name: String::from("clip"),
        metric: MetricKind::Ssimu2,
        qnorm_exp: 0,
        primary,
        qnorm: None,
        inf_norm: None,
    };

    let datasets = [dataset];
    let default_encode =
        encode_share(&datasets, 0, None, None, Some(SharePrecision::High)).expect("default encode");
    let full_window_view = ShareViewState {
        start_frame_offset: 0,
        fps: None,
        window_start: Some(0),
        window_end: Some(255),
        highlight_ranges: Vec::new(),
    };
    let full_window_encode =
        encode_share_with_view(&datasets, &full_window_view, None, Some(SharePrecision::High))
            .expect("full window encode");

    assert_eq!(default_encode.encoded, full_window_encode.encoded);
    let decoded_default =
        decode_share(full_window_encode.encoded.as_deref().expect("encoded")).expect("decode default");
    assert_eq!(decoded_default.window_start, None);
    assert_eq!(decoded_default.window_end, None);
    assert!(decoded_default.highlight_ranges.is_empty());

    let rich_view = ShareViewState {
        start_frame_offset: 1000,
        fps: Some(60.0),
        window_start: Some(20),
        window_end: Some(180),
        highlight_ranges: vec![
            HighlightRange {
                start: 1040,
                end: 1090,
            },
            HighlightRange {
                start: 1120,
                end: 1120,
            },
        ],
    };
    let rich_encode =
        encode_share_with_view(&datasets, &rich_view, None, Some(SharePrecision::High)).expect("rich encode");
    assert!(rich_encode.allowed);

    let decoded_rich = decode_share(rich_encode.encoded.as_deref().expect("encoded")).expect("decode rich");
    assert_eq!(decoded_rich.start_frame_offset, 1000);
    assert_eq!(decoded_rich.fps, Some(60.0));
    assert_eq!(decoded_rich.window_start, Some(20));
    assert_eq!(decoded_rich.window_end, Some(180));
    assert_eq!(decoded_rich.highlight_ranges, rich_view.highlight_ranges);

    let bad_window = ShareViewState {
        window_start: Some(100),
        window_end: Some(50),
        ..ShareViewState::default()
    };
    assert!(encode_share_with_view(&datasets, &bad_window, None, Some(SharePrecision::High)).is_err());

    let half_window = ShareViewState {
        window_start: Some(10),
        window_end: None,
        ..ShareViewState::default()
    };
    assert!(encode_share_with_view(&datasets, &half_window, None, Some(SharePrecision::High)).is_err());

    let too_many_highlights = ShareViewState {
        highlight_ranges: vec![HighlightRange { start: 0, end: 1 }; MAX_HIGHLIGHT_RANGES + 1],
        ..ShareViewState::default()
    };
    assert!(
        encode_share_with_view(&datasets, &too_many_highlights, None, Some(SharePrecision::High),).is_err()
    );
}

#[test]
fn deflate_and_inflate_raw_preserve_exact_ieee754_f64_bits_and_enforce_bounds() {
    let values = [
        0.0_f64,
        -0.0_f64,
        1.0,
        f64::MIN_POSITIVE,
        f64::from_bits(1),
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        84.123_456_789_012_34,
        -12.987_654_321_098_76,
    ];
    let mut raw_bytes = Vec::with_capacity(values.len() * 8);
    for value in values {
        raw_bytes.extend_from_slice(&value.to_le_bytes());
    }

    let compressed = deflate_raw(&raw_bytes).expect("deflate f64 bytes");
    let restored = inflate_raw(&compressed).expect("inflate f64 bytes");
    assert_eq!(restored, raw_bytes);

    let empty_compressed = deflate_raw(&[]).expect("deflate empty");
    let empty_restored = inflate_raw(&empty_compressed).expect("inflate empty");
    assert!(empty_restored.is_empty());

    assert!(inflate_raw(&[0xFF, 0xFF, 0xFF]).is_err());

    let zeros = vec![0u8; MAX_RAW_INFLATE_OUTPUT_BYTES + 1024];
    let mut bomb_encoder = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::fast());
    std::io::Write::write_all(&mut bomb_encoder, &zeros).expect("bomb write");
    let bomb = bomb_encoder.finish().expect("bomb finish");
    assert!(inflate_raw(&bomb).is_err());
}
