use std::io::Write;

use flate2::Compression;
use flate2::write::DeflateEncoder;

use crate::base64url;
use crate::bitpack::{
    PFOR_BLOCK_LEN,
    RICE_BLOCK_LEN,
    pack_pfor128_deltas,
    pack_rice64_deltas,
    predict_avg12,
    read_varint_u32,
    unpack_pfor128_deltas,
    unpack_rice64_deltas,
    write_varint_u32,
    zigzag_decode,
    zigzag_encode,
};
use crate::bundle::{decode_bundle, encode_bundle};
use crate::codec::{
    MAX_PANES,
    MAX_SHARE_ENCODED_BYTES,
    MAX_SHARE_FRAGMENT_BYTES,
    MAX_START_FRAME_OFFSET,
    MAX_TABS_PER_PANE,
    MAX_TOTAL_TABS,
    decode_share,
    encode_share,
};
use crate::codec_layout::{MAX_FORMULA_EXPRESSIONS_PER_TAB, MAX_TOTAL_FORMULA_EXPRESSIONS};
use crate::types::{
    CodecDataset,
    MetricKind,
    OutlierDisplayMode,
    ShareEditorTab,
    ShareFormulaExpression,
    ShareGraphSettings,
    ShareLayoutNode,
    ShareLayoutPane,
    SharePaneOrientation,
    SharePrecision,
    ShareViewState,
    ShareWorkspaceLayout,
};

fn deflate_and_b64(raw: &[u8]) -> String {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(raw).expect("deflate write");
    let compressed = encoder.finish().expect("deflate finish");
    base64url::encode(&compressed)
}

fn encode_v2_raw_b64(body: &[u8]) -> String {
    let mut wire = Vec::with_capacity(1 + body.len());
    wire.push(0x06);
    wire.extend_from_slice(body);
    base64url::encode(&wire)
}

fn encode_v2_deflated_b64(body: &[u8]) -> String {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(body).expect("deflate write");
    let compressed = encoder.finish().expect("deflate finish");
    let mut wire = Vec::with_capacity(1 + compressed.len());
    wire.push(0x07);
    wire.extend_from_slice(&compressed);
    base64url::encode(&wire)
}

fn minimal_v1_dataset_bytes(frame_count: u32) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.push(1);
    bytes.push(b'a');
    bytes.extend_from_slice(&[0, 0b001, 0]);
    write_varint_u32(&mut bytes, frame_count);
    bytes.extend_from_slice(&20u16.to_le_bytes());
    bytes.push(0);
    write_varint_u32(&mut bytes, 0);
    if frame_count > 1 {
        let deltas = vec![0i32; frame_count as usize - 1];
        pack_pfor128_deltas(&deltas, &mut bytes);
    }
    bytes
}

fn minimal_v2_dataset_bytes(frame_count: u32) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.push(1);
    bytes.push(b'a');
    bytes.extend_from_slice(&[0, 0b001, 0]);
    write_varint_u32(&mut bytes, frame_count);
    bytes.extend_from_slice(&20u16.to_le_bytes());
    bytes.push(0);
    write_varint_u32(&mut bytes, 0);
    if frame_count > 1 {
        let deltas = vec![0i32; frame_count as usize - 1];
        pack_rice64_deltas(&deltas, &mut bytes);
    }
    bytes
}

fn butteraugli_log_scale(precision: SharePrecision) -> f64 {
    match precision {
        SharePrecision::High => 200.0,
        SharePrecision::Balanced => 100.0,
        SharePrecision::Compact => 50.0,
    }
}

fn assert_butteraugli_log_bound(original: f64, decoded: f64, precision: SharePrecision, nominal_bound: f64) {
    let log_scale = butteraugli_log_scale(precision);
    let clamped = original.max(0.0);
    let max_err = (1.0 + clamped) * (0.5 / log_scale).exp_m1() + 1e-9;
    let abs_err = (clamped - decoded).abs();
    assert!(
        abs_err <= max_err,
        "butteraugli log error {abs_err} exceeded {max_err} for original={original}, decoded={decoded}"
    );
    if clamped <= 1.0 {
        assert!(
            abs_err <= nominal_bound + 1e-9,
            "butteraugli error {abs_err} exceeded nominal bound {nominal_bound} at x={clamped}"
        );
    }
}

fn simple_dataset(name: &str, metric: MetricKind, frames: usize) -> CodecDataset {
    let primary: Vec<f64> = (0..frames).map(|idx| 80.0 + (idx as f64) * 0.05).collect();
    CodecDataset {
        name: String::from(name),
        metric,
        qnorm_exp: 0,
        primary,
        qnorm: None,
        inf_norm: None,
    }
}

#[test]
fn zigzag_and_varint_round_trip() {
    let signed_cases = [0, 1, -1, 2, -2, 127, -128, 100_000, -100_000, i32::MAX, i32::MIN];
    for value in signed_cases {
        let encoded = zigzag_encode(value);
        assert_eq!(zigzag_decode(encoded), value);
    }

    let unsigned_cases = [0u32, 1, 127, 128, 16_383, 16_384, 1_000_000, u32::MAX];
    let mut buf = Vec::new();
    for value in unsigned_cases {
        write_varint_u32(&mut buf, value);
    }

    let mut cursor = 0usize;
    for expected in unsigned_cases {
        let actual = read_varint_u32(&buf, &mut cursor).expect("varint decode");
        assert_eq!(actual, expected);
    }
    assert_eq!(cursor, buf.len());

    let mut truncated_cursor = 0;
    assert!(read_varint_u32(&[0x80], &mut truncated_cursor).is_err());

    let mut overflow_cursor = 0;
    assert!(read_varint_u32(&[0xFF, 0xFF, 0xFF, 0xFF, 0x10], &mut overflow_cursor).is_err());
}

#[test]
fn pfor128_edge_cases_and_partial_blocks() {
    let cases: Vec<Vec<i32>> = vec![
        vec![0; PFOR_BLOCK_LEN],
        {
            let mut v = vec![0; PFOR_BLOCK_LEN];
            v[64] = 50_000;
            v
        },
        (0..PFOR_BLOCK_LEN)
            .map(|i| if i % 2 == 0 { 0 } else { -1 })
            .collect(),
        vec![1_000_000_000, -1_000_000_000, 500_000_000, -500_000_000],
        vec![i32::MIN, i32::MAX, 0, -1, 1],
        (0..129).map(|i| (i % 7) - 3).collect(),
        (0..255)
            .map(|i| if i == 200 { 4096 } else { (i % 5) - 2 })
            .collect(),
    ];

    for deltas in cases {
        let mut packed = Vec::new();
        pack_pfor128_deltas(&deltas, &mut packed);

        let mut cursor = 0;
        let unpacked = unpack_pfor128_deltas(&packed, &mut cursor, deltas.len()).expect("pfor unpack");
        assert_eq!(unpacked, deltas);
        assert_eq!(cursor, packed.len());
    }
}

#[test]
fn pfor128_outlier_spike_saves_space() {
    let mut deltas = Vec::with_capacity(PFOR_BLOCK_LEN);
    for idx in 0..PFOR_BLOCK_LEN {
        deltas.push(((idx as i32) % 7) - 3);
    }
    deltas[17] = 2000;
    deltas[93] = -2000;

    let mut packed = Vec::new();
    pack_pfor128_deltas(&deltas, &mut packed);

    let base_bw = packed[0];
    let exc_count = packed[1];
    assert!(base_bw <= 4, "expected base_bw <= 4, got {base_bw}");
    assert_eq!(exc_count, 2);

    let fixed_width_bytes = 2 + (PFOR_BLOCK_LEN * 12).div_ceil(8);
    assert!(packed.len() < fixed_width_bytes);

    let mut cursor = 0;
    let decoded = unpack_pfor128_deltas(&packed, &mut cursor, PFOR_BLOCK_LEN).expect("unpack spikes");
    assert_eq!(decoded, deltas);
}

#[test]
fn pfor128_rejects_adversarial_blocks() {
    let bad_blocks: Vec<(&str, Vec<u8>, usize)> = vec![
        ("base_bw > 32", vec![33, 0], 4),
        ("base_bw == 32 with exc", vec![32, 1, 0, 0, 0, 0], 1),
        ("exc_count > block_len", vec![0, 5], 4),
        ("exc_pos >= block_len", vec![0, 1, 4, 1, 1], 4),
        ("duplicate exc_pos", vec![0, 2, 1, 1, 1, 0b11], 4),
        ("non-ascending exc_pos", vec![0, 2, 2, 1, 1, 0b11], 4),
        ("exc_high_bw == 0", vec![0, 1, 0, 0], 4),
        ("base_bw + exc_high_bw > 32", vec![30, 1, 0, 0, 0, 0, 0, 3, 1], 1),
        ("non-canonical high == 0", vec![0, 1, 0, 1, 0], 4),
        ("truncated header", vec![0], 4),
        ("truncated low bits", vec![8, 0, 1, 2], 4),
        ("truncated exc table", vec![0, 2, 0], 4),
    ];

    for (label, bytes, count) in bad_blocks {
        let mut cursor = 0;
        let res = unpack_pfor128_deltas(&bytes, &mut cursor, count);
        assert!(res.is_err(), "expected error for {label}");
    }
}

#[test]
fn codec_v2_round_trips_profiles_offset_fps_and_editor_layout() {
    let frames = 200usize;
    let ssimu2: Vec<f64> = (0..frames)
        .map(|i| 82.0 + (i as f64 * 0.13).sin() * 4.5)
        .collect();
    let cvvdp: Vec<f64> = (0..frames).map(|i| 8.8 - i as f64 * 0.004).collect();
    let qnorm: Vec<f64> = (0..frames)
        .map(|i| 0.45 + (i as f64 * 0.2).cos() * 0.12)
        .collect();
    let three_norm: Vec<f64> = (0..frames)
        .map(|i| 0.85 + (i as f64 * 0.2).sin() * 0.22)
        .collect();
    let inf_norm: Vec<f64> = (0..frames)
        .map(|i| 1.90 + (i as f64 * 0.1).cos() * 0.45)
        .collect();

    let datasets = vec![
        CodecDataset {
            name: String::from("clip_ssimu2"),
            metric: MetricKind::Ssimu2,
            qnorm_exp: 0,
            primary: ssimu2.clone(),
            qnorm: None,
            inf_norm: None,
        },
        CodecDataset {
            name: String::from("clip_cvvdp"),
            metric: MetricKind::Cvvdp,
            qnorm_exp: 0,
            primary: cvvdp.clone(),
            qnorm: None,
            inf_norm: None,
        },
        CodecDataset {
            name: String::from("clip_butteraugli"),
            metric: MetricKind::Butteraugli,
            qnorm_exp: 5,
            primary: three_norm.clone(),
            qnorm: Some(qnorm.clone()),
            inf_norm: Some(inf_norm.clone()),
        },
    ];

    let pruned_settings = ShareGraphSettings {
        invert_y: true,
        show_rolling_baseline: true,
        show_shifts: false,
        show_reference_bands: true,
        outlier_mode: OutlierDisplayMode::Prune,
        outlier_sigma: 4.5,
        show_three_norm: true,
        show_qnorm: false,
        show_inf_norm: true,
    };

    let raw_settings = ShareGraphSettings {
        invert_y: false,
        show_rolling_baseline: false,
        show_shifts: true,
        show_reference_bands: false,
        outlier_mode: OutlierDisplayMode::Raw,
        outlier_sigma: 3.0,
        show_three_norm: true,
        show_qnorm: true,
        show_inf_norm: false,
    };

    for orientation in [SharePaneOrientation::Horizontal, SharePaneOrientation::Vertical] {
        let layout = ShareWorkspaceLayout {
            orientation,
            panes: vec![
                ShareLayoutPane {
                    active_tab_index: 1,
                    tabs: vec![
                        ShareEditorTab::Graph {
                            title: String::from("Compare"),
                            dataset_indices: vec![0, 1],
                            settings: Some(pruned_settings),
                        },
                        ShareEditorTab::Graph {
                            title: String::from("Butteraugli"),
                            dataset_indices: vec![2],
                            settings: Some(raw_settings),
                        },
                    ],
                },
                ShareLayoutPane {
                    active_tab_index: 0,
                    tabs: vec![
                        ShareEditorTab::Analytics {
                            title: String::from("SSIMU2 Stats"),
                            dataset_index: 0,
                        },
                        ShareEditorTab::Graph {
                            title: String::from("Plain"),
                            dataset_indices: vec![0],
                            settings: None,
                        },
                    ],
                },
            ],
            tree: None,
        };

        for precision in [
            SharePrecision::High,
            SharePrecision::Balanced,
            SharePrecision::Compact,
        ] {
            let encoded_res = encode_share(&datasets, 12_345, Some(23.976), Some(&layout), Some(precision))
                .expect("encode");
            assert!(encoded_res.allowed);
            assert_eq!(encoded_res.precision, precision);
            assert_eq!(encoded_res.fragment_bytes, 3 + encoded_res.encoded_bytes);
            assert!(encoded_res.fragment_bytes < MAX_SHARE_FRAGMENT_BYTES);

            let token = encoded_res.encoded.expect("encoded string");
            let decoded = decode_share(&token).expect("decode");
            assert_eq!(decoded.precision, precision);
            assert_eq!(decoded.start_frame_offset, 12_345);
            assert_eq!(decoded.fps, Some(23.976));
            assert_eq!(decoded.layout, Some(layout.clone()));
            assert_eq!(decoded.datasets.len(), 3);

            let bounds = encoded_res.max_error_by_metric;
            for (a, b) in ssimu2.iter().zip(&decoded.datasets[0].primary) {
                assert!((a - b).abs() <= bounds.ssimu2 + 1e-9);
            }
            for (a, b) in cvvdp.iter().zip(&decoded.datasets[1].primary) {
                assert!((a - b).abs() <= bounds.cvvdp + 1e-9);
            }
            let dec_ba = &decoded.datasets[2];
            assert_eq!(dec_ba.qnorm_exp, 5);
            for (&a, &b) in three_norm.iter().zip(&dec_ba.primary) {
                assert_butteraugli_log_bound(a, b, precision, bounds.butteraugli);
            }
            for (&a, &b) in qnorm.iter().zip(dec_ba.qnorm.as_ref().expect("qnorm")) {
                assert_butteraugli_log_bound(a, b, precision, bounds.butteraugli);
            }
            for (&a, &b) in inf_norm.iter().zip(dec_ba.inf_norm.as_ref().expect("inf_norm")) {
                assert_butteraugli_log_bound(a, b, precision, bounds.butteraugli);
            }
        }
    }

    let zero_offset_res =
        encode_share(&datasets, 0, None, None, Some(SharePrecision::High)).expect("zero offset");
    let zero_token = zero_offset_res.encoded.expect("zero token");
    let zero_decoded = decode_share(&zero_token).expect("decode zero offset");
    assert_eq!(zero_decoded.start_frame_offset, 0);
    assert_eq!(zero_decoded.fps, None);
    assert_eq!(zero_decoded.layout, None);
}

#[test]
fn codec_v2_preserves_metric_overrides_and_qnorm_exp() {
    let frames = 64usize;
    let datasets = vec![
        CodecDataset {
            name: String::from("override_cvvdp"),
            metric: MetricKind::Cvvdp,
            qnorm_exp: 0,
            primary: (0..frames).map(|i| 9.2 - i as f64 * 0.01).collect(),
            qnorm: None,
            inf_norm: None,
        },
        CodecDataset {
            name: String::from("override_ba_1col"),
            metric: MetricKind::Butteraugli,
            qnorm_exp: 0,
            primary: (0..frames).map(|i| 0.75 + i as f64 * 0.01).collect(),
            qnorm: None,
            inf_norm: None,
        },
        CodecDataset {
            name: String::from("ba_q8"),
            metric: MetricKind::Butteraugli,
            qnorm_exp: 8,
            primary: (0..frames).map(|i| 0.8 + i as f64 * 0.01).collect(),
            qnorm: Some((0..frames).map(|i| 0.5 + i as f64 * 0.005).collect()),
            inf_norm: Some((0..frames).map(|i| 1.8 + i as f64 * 0.02).collect()),
        },
    ];

    let encoded = encode_share(&datasets, 500, Some(60.0), None, Some(SharePrecision::High)).expect("encode");
    let decoded = decode_share(encoded.encoded.as_deref().expect("token")).expect("decode");

    assert_eq!(decoded.start_frame_offset, 500);
    assert_eq!(decoded.fps, Some(60.0));
    assert_eq!(decoded.datasets[0].metric, MetricKind::Cvvdp);
    assert!(!decoded.datasets[0].metric_inferred);
    assert_eq!(decoded.datasets[0].qnorm_exp, 0);

    assert_eq!(decoded.datasets[1].metric, MetricKind::Butteraugli);
    assert!(!decoded.datasets[1].metric_inferred);
    assert_eq!(decoded.datasets[1].qnorm_exp, 0);
    assert!(decoded.datasets[1].qnorm.is_none());
    assert!(decoded.datasets[1].inf_norm.is_none());

    assert_eq!(decoded.datasets[2].metric, MetricKind::Butteraugli);
    assert!(!decoded.datasets[2].metric_inferred);
    assert_eq!(decoded.datasets[2].qnorm_exp, 8);
    assert!(decoded.datasets[2].qnorm.is_some());
    assert!(decoded.datasets[2].inf_norm.is_some());
}

#[test]
fn codec_handles_single_frame_nan_bitmap_and_extreme_clamping() {
    let single = vec![CodecDataset {
        name: String::from("single"),
        metric: MetricKind::Ssimu2,
        qnorm_exp: 0,
        primary: vec![91.25],
        qnorm: None,
        inf_norm: None,
    }];
    let single_enc = encode_share(&single, 0, None, None, Some(SharePrecision::High)).expect("single frame");
    let single_dec = decode_share(single_enc.encoded.as_deref().expect("token")).expect("decode single");
    assert_eq!(single_dec.datasets[0].primary, vec![91.25]);

    let with_nans = vec![CodecDataset {
        name: String::from("nans"),
        metric: MetricKind::Ssimu2,
        qnorm_exp: 0,
        primary: vec![f64::NAN, 80.0, f64::NAN, f64::NAN, 82.5, f64::NAN],
        qnorm: None,
        inf_norm: None,
    }];
    let nan_enc = encode_share(&with_nans, 0, None, None, Some(SharePrecision::High)).expect("nan encode");
    let nan_dec = decode_share(nan_enc.encoded.as_deref().expect("token")).expect("nan decode");
    let vals = &nan_dec.datasets[0].primary;
    assert!(vals[0].is_nan());
    assert_eq!(vals[1], 80.0);
    assert!(vals[2].is_nan());
    assert!(vals[3].is_nan());
    assert_eq!(vals[4], 82.5);
    assert!(vals[5].is_nan());

    let extreme = vec![CodecDataset {
        name: String::from("extreme"),
        metric: MetricKind::Ssimu2,
        qnorm_exp: 0,
        primary: vec![-1e12, 1e12, -1e12, 0.0],
        qnorm: None,
        inf_norm: None,
    }];
    let ext_enc =
        encode_share(&extreme, 0, None, None, Some(SharePrecision::Compact)).expect("extreme encode");
    let ext_dec = decode_share(ext_enc.encoded.as_deref().expect("token")).expect("extreme decode");
    assert_eq!(ext_dec.datasets[0].frame_count, 4);
    assert!(ext_dec.datasets[0].primary.iter().all(|v| v.is_finite()));
}

#[test]
fn codec_enforces_exact_4096_fragment_limit() {
    let mut state = 0x1234_5678_9ABC_DEF0u64;
    let mut next_val = || {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        let bits = (state >> 32) as u32;
        (bits % 10_000) as f64 * 0.01
    };

    let huge_series: Vec<f64> = (0..12_000).map(|_| next_val()).collect();
    let ds = vec![CodecDataset {
        name: String::from("noisy"),
        metric: MetricKind::Ssimu2,
        qnorm_exp: 0,
        primary: huge_series,
        qnorm: None,
        inf_norm: None,
    }];

    let res = encode_share(&ds, 0, None, None, None).expect("encode returns Ok with allowed=false");
    assert!(!res.allowed);
    assert_eq!(res.precision, SharePrecision::Compact);
    assert!(res.encoded.is_none());
    assert!(res.fragment_bytes >= MAX_SHARE_FRAGMENT_BYTES);
    assert!(res.reason.is_some());

    assert_eq!(3 + MAX_SHARE_ENCODED_BYTES, MAX_SHARE_FRAGMENT_BYTES - 1);
}

#[test]
fn codec_rejects_mismatched_frame_counts_on_encode_v2_and_v1() {
    let mismatched = vec![
        simple_dataset("ds_a", MetricKind::Ssimu2, 10),
        simple_dataset("ds_b", MetricKind::Ssimu2, 12),
    ];
    assert!(encode_share(&mismatched, 0, None, None, Some(SharePrecision::High)).is_err());

    // Crafted v2 with mismatched frame counts (10 vs 12)
    let mut raw_v2 = vec![0u8, 2];
    raw_v2.extend_from_slice(&minimal_v2_dataset_bytes(10));
    raw_v2.extend_from_slice(&minimal_v2_dataset_bytes(12));
    assert!(decode_share(&encode_v2_raw_b64(&raw_v2)).is_err());
    assert!(decode_share(&encode_v2_deflated_b64(&raw_v2)).is_err());

    // Crafted v1 with mismatched frame counts (10 vs 12)
    let mut raw_v1 = vec![1u8, 0, 2];
    raw_v1.extend_from_slice(&minimal_v1_dataset_bytes(10));
    raw_v1.extend_from_slice(&minimal_v1_dataset_bytes(12));
    assert!(decode_share(&deflate_and_b64(&raw_v1)).is_err());
}

#[test]
fn codec_rejects_dos_and_malformed_payloads() {
    let oversized = "A".repeat(8193);
    assert!(decode_share(&oversized).is_err());

    let bomb_raw = vec![0u8; 2 * 1024 * 1024 + 4096];
    let bomb_b64 = deflate_and_b64(&bomb_raw);
    assert!(
        bomb_b64.len() < 8192,
        "deflate bomb should be small before inflation"
    );
    assert!(decode_share(&bomb_b64).is_err());

    let bomb_v2_b64 = encode_v2_deflated_b64(&bomb_raw);
    assert!(bomb_v2_b64.len() < 8192);
    assert!(decode_share(&bomb_v2_b64).is_err());

    // Sample budget bomb: 2 datasets x 300,000 all-zero frames = 600,000 > 500,000
    let mut sample_bomb = vec![0u8, 2];
    for _ in 0..2 {
        sample_bomb.push(1);
        sample_bomb.push(b'a');
        sample_bomb.extend_from_slice(&[0, 0b001, 0]);
        write_varint_u32(&mut sample_bomb, 300_000);
        sample_bomb.extend_from_slice(&20u16.to_le_bytes());
        sample_bomb.push(0);
        write_varint_u32(&mut sample_bomb, 0);
        let deltas = vec![0i32; 300_000 - 1];
        pack_rice64_deltas(&deltas, &mut sample_bomb);
    }
    assert!(decode_share(&encode_v2_deflated_b64(&sample_bomb)).is_err());

    // quant_scale_recip == 0
    let mut zero_scale = vec![0u8, 1, 1, b'a', 0, 0b001, 0];
    write_varint_u32(&mut zero_scale, 1);
    zero_scale.extend_from_slice(&0u16.to_le_bytes());
    zero_scale.extend_from_slice(&[0, 0]);
    assert!(decode_share(&encode_v2_raw_b64(&zero_scale)).is_err());

    // Delta accumulator i32 overflow on decode
    let mut overflow_raw = vec![0u8, 1, 1, b'a', 0, 0b001, 0];
    write_varint_u32(&mut overflow_raw, 2);
    overflow_raw.extend_from_slice(&20u16.to_le_bytes());
    overflow_raw.push(0);
    write_varint_u32(&mut overflow_raw, zigzag_encode(i32::MAX));
    pack_rice64_deltas(&[1], &mut overflow_raw);
    assert!(decode_share(&encode_v2_raw_b64(&overflow_raw)).is_err());

    let valid_ds = vec![simple_dataset("clip", MetricKind::Ssimu2, 8)];

    // Encode validation: start_frame_offset > MAX_START_FRAME_OFFSET
    assert!(encode_share(&valid_ds, MAX_START_FRAME_OFFSET + 1, None, None, None).is_err());

    // Encode validation: invalid fps
    for bad_fps in [0.0, -24.0, f64::NAN, f64::INFINITY, 1000.5] {
        assert!(
            encode_share(&valid_ds, 0, Some(bad_fps), None, None).is_err(),
            "expected error for fps {bad_fps}"
        );
    }

    // Encode validation: invalid ShareGraphSettings outlier_sigma
    for bad_sigma in [0.5, 10.5, f64::NAN, -1.0] {
        let bad_layout = ShareWorkspaceLayout {
            orientation: SharePaneOrientation::Horizontal,
            panes: vec![ShareLayoutPane {
                active_tab_index: 0,
                tabs: vec![ShareEditorTab::Graph {
                    title: String::from("Bad"),
                    dataset_indices: vec![0],
                    settings: Some(ShareGraphSettings {
                        invert_y: false,
                        show_rolling_baseline: false,
                        show_shifts: true,
                        show_reference_bands: false,
                        outlier_mode: OutlierDisplayMode::Markers,
                        outlier_sigma: bad_sigma,
                        show_three_norm: true,
                        show_qnorm: false,
                        show_inf_norm: false,
                    }),
                }],
            }],
            tree: None,
        };
        assert!(encode_share(&valid_ds, 0, None, Some(&bad_layout), None).is_err());
    }

    // Encode validation: pane/tab bounds
    let too_many_panes = ShareWorkspaceLayout {
        orientation: SharePaneOrientation::Horizontal,
        panes: (0..=MAX_PANES)
            .map(|_| ShareLayoutPane {
                active_tab_index: 0,
                tabs: vec![ShareEditorTab::Analytics {
                    title: String::from("A"),
                    dataset_index: 0,
                }],
            })
            .collect(),
        tree: None,
    };
    assert!(encode_share(&valid_ds, 0, None, Some(&too_many_panes), None).is_err());

    let bad_active = ShareWorkspaceLayout {
        orientation: SharePaneOrientation::Horizontal,
        panes: vec![ShareLayoutPane {
            active_tab_index: 1,
            tabs: vec![ShareEditorTab::Analytics {
                title: String::from("A"),
                dataset_index: 0,
            }],
        }],
        tree: None,
    };
    assert!(encode_share(&valid_ds, 0, None, Some(&bad_active), None).is_err());

    let bad_analytics_idx = ShareWorkspaceLayout {
        orientation: SharePaneOrientation::Horizontal,
        panes: vec![ShareLayoutPane {
            active_tab_index: 0,
            tabs: vec![ShareEditorTab::Analytics {
                title: String::from("A"),
                dataset_index: 1,
            }],
        }],
        tree: None,
    };
    assert!(encode_share(&valid_ds, 0, None, Some(&bad_analytics_idx), None).is_err());

    // Decode validation: reserved flag bit 0x20
    let mut reserved_flags = vec![0x20u8, 1];
    reserved_flags.extend_from_slice(&minimal_v2_dataset_bytes(1));
    assert!(decode_share(&encode_v2_raw_b64(&reserved_flags)).is_err());

    // Decode validation: non-canonical has_start_frame_offset=1 with offset=0
    let mut non_canon_offset = vec![0x08u8];
    write_varint_u32(&mut non_canon_offset, 0);
    non_canon_offset.push(1);
    non_canon_offset.extend_from_slice(&minimal_v2_dataset_bytes(1));
    assert!(decode_share(&encode_v2_raw_b64(&non_canon_offset)).is_err());

    // Decode validation: start_frame_offset > MAX_START_FRAME_OFFSET
    let mut huge_offset = vec![0x08u8];
    write_varint_u32(&mut huge_offset, (MAX_START_FRAME_OFFSET + 1) as u32);
    huge_offset.push(1);
    huge_offset.extend_from_slice(&minimal_v2_dataset_bytes(1));
    assert!(decode_share(&encode_v2_raw_b64(&huge_offset)).is_err());

    // Decode validation: non-canonical has_fps=1 with fps_x1000=0
    let mut zero_fps = vec![0x10u8];
    write_varint_u32(&mut zero_fps, 0);
    zero_fps.push(1);
    zero_fps.extend_from_slice(&minimal_v2_dataset_bytes(1));
    assert!(decode_share(&encode_v2_raw_b64(&zero_fps)).is_err());

    // Decode validation: fps_x1000 > 1_000_000
    let mut huge_fps = vec![0x10u8];
    write_varint_u32(&mut huge_fps, 1_000_001);
    huge_fps.push(1);
    huge_fps.extend_from_slice(&minimal_v2_dataset_bytes(1));
    assert!(decode_share(&encode_v2_raw_b64(&huge_fps)).is_err());

    // Decode validation: invalid layout payloads
    let ds1 = minimal_v2_dataset_bytes(1);
    let make_v2_with_layout = |layout_bytes: &[u8]| {
        let mut raw = vec![0x01u8, 1];
        raw.extend_from_slice(&ds1);
        raw.extend_from_slice(layout_bytes);
        encode_v2_raw_b64(&raw)
    };

    // orientation = 2 (invalid)
    assert!(decode_share(&make_v2_with_layout(&[2, 1, 1, 0, 1, 1, b'a', 0])).is_err());
    // pane_count = 0
    assert!(decode_share(&make_v2_with_layout(&[0, 0])).is_err());
    // pane_count > MAX_PANES
    assert!(decode_share(&make_v2_with_layout(&[0, (MAX_PANES + 1) as u8])).is_err());
    // tab_count = 0
    assert!(decode_share(&make_v2_with_layout(&[0, 1, 0, 0])).is_err());
    // tab_count > MAX_TABS_PER_PANE
    assert!(decode_share(&make_v2_with_layout(&[0, 1, (MAX_TABS_PER_PANE + 1) as u8, 0])).is_err());
    // active_tab_index >= tab_count
    assert!(decode_share(&make_v2_with_layout(&[0, 1, 1, 1, 1, 1, b'a', 0])).is_err());
    // tab_kind = 3 (truncated formula tab) and tab_kind = 4 (invalid)
    assert!(decode_share(&make_v2_with_layout(&[0, 1, 1, 0, 3, 1, b'a', 0])).is_err());
    assert!(decode_share(&make_v2_with_layout(&[0, 1, 1, 0, 4, 1, b'a', 0])).is_err());
    // Analytics dataset_index out of range
    assert!(decode_share(&make_v2_with_layout(&[0, 1, 1, 0, 1, 1, b'a', 1])).is_err());
    // Graph settings reserved bit 0x0200
    assert!(
        decode_share(&make_v2_with_layout(&[
            0, 1, 1, 0, 2, 1, b'g', 1, 0, 0x00, 0x02, 35
        ]))
        .is_err()
    );
    // Graph settings invalid outlier_mode == 3 (bits 4..=5 = 0b11 -> 0x30)
    assert!(
        decode_share(&make_v2_with_layout(&[
            0, 1, 1, 0, 2, 1, b'g', 1, 0, 0x30, 0x00, 35
        ]))
        .is_err()
    );
    // Graph settings outlier_sigma_tenths out of range (9 and 101)
    assert!(
        decode_share(&make_v2_with_layout(&[
            0, 1, 1, 0, 2, 1, b'g', 1, 0, 0x00, 0x00, 9
        ]))
        .is_err()
    );
    assert!(
        decode_share(&make_v2_with_layout(&[
            0, 1, 1, 0, 2, 1, b'g', 1, 0, 0x00, 0x00, 101
        ]))
        .is_err()
    );
    // Trailing bytes
    assert!(decode_share(&make_v2_with_layout(&[0, 1, 1, 0, 1, 1, b'a', 0, 0xFF])).is_err());

    // Cumulative total tabs > MAX_TOTAL_TABS (3 panes x 11 tabs = 33 > 32)
    let mut too_many_total = vec![0u8, 3];
    for _ in 0..3 {
        too_many_total.push(11);
        too_many_total.push(0);
        for _ in 0..11 {
            too_many_total.extend_from_slice(&[1, 1, b'a', 0]);
        }
    }
    const { assert!(3 * 11 > MAX_TOTAL_TABS) };
    assert!(decode_share(&make_v2_with_layout(&too_many_total)).is_err());
}

#[test]
fn codec_decodes_legacy_v1_payloads_backwards_compatibly() {
    // Hand-constructed v1 payload with 2 datasets and 1 layout tab containing 2 tiles
    let mut raw_v1 = vec![1u8, 0b0000_0001, 2];
    raw_v1.extend_from_slice(&minimal_v1_dataset_bytes(4));
    raw_v1.extend_from_slice(&minimal_v1_dataset_bytes(4));
    // Layout: 1 tab titled "Main", 2 tiles: [0, 1] and [1]
    raw_v1.push(1);
    raw_v1.push(4);
    raw_v1.extend_from_slice(b"Main");
    raw_v1.push(2);
    raw_v1.extend_from_slice(&[2, 0, 1]);
    raw_v1.extend_from_slice(&[1, 1]);

    let decoded = decode_share(&deflate_and_b64(&raw_v1)).expect("decode legacy v1");
    assert_eq!(decoded.precision, SharePrecision::High);
    assert_eq!(decoded.start_frame_offset, 0);
    assert_eq!(decoded.fps, None);
    assert_eq!(decoded.datasets.len(), 2);
    assert_eq!(
        decoded.layout,
        Some(ShareWorkspaceLayout {
            orientation: SharePaneOrientation::Horizontal,
            panes: vec![ShareLayoutPane {
                active_tab_index: 0,
                tabs: vec![
                    ShareEditorTab::Graph {
                        title: String::from("Main"),
                        dataset_indices: vec![0, 1],
                        settings: None,
                    },
                    ShareEditorTab::Graph {
                        title: String::from("Main"),
                        dataset_indices: vec![1],
                        settings: None,
                    },
                ],
            }],
            tree: None,
        })
    );

    // Hand-constructed v1 payload with a layout tab that has 0 tiles -> layout: None
    let mut raw_v1_empty = vec![1u8, 0b0000_0001, 1];
    raw_v1_empty.extend_from_slice(&minimal_v1_dataset_bytes(2));
    raw_v1_empty.push(1);
    raw_v1_empty.push(5);
    raw_v1_empty.extend_from_slice(b"Empty");
    raw_v1_empty.push(0);

    let decoded_empty = decode_share(&deflate_and_b64(&raw_v1_empty)).expect("decode empty v1 layout");
    assert_eq!(decoded_empty.start_frame_offset, 0);
    assert_eq!(decoded_empty.fps, None);
    assert_eq!(decoded_empty.layout, None);
}

#[test]
fn codec_auto_downgrades_precision_to_fit_under_4096() {
    let mut state = 0xCAFE_BABE_1234_5678u64;
    let mut next_val = || {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        let bits = (state >> 32) as u32;
        70.0 + (bits % 2500) as f64 * 0.01
    };

    let series: Vec<f64> = (0..3_200).map(|_| next_val()).collect();
    let ds = vec![CodecDataset {
        name: String::from("medium_noisy"),
        metric: MetricKind::Ssimu2,
        qnorm_exp: 0,
        primary: series,
        qnorm: None,
        inf_norm: None,
    }];

    let high = encode_share(&ds, 0, None, None, Some(SharePrecision::High)).expect("high attempt");
    let auto = encode_share(&ds, 0, None, None, None).expect("auto attempt");

    if !high.allowed && auto.allowed {
        assert_ne!(auto.precision, SharePrecision::High);
        assert!(auto.fragment_bytes < MAX_SHARE_FRAGMENT_BYTES);
        let decoded = decode_share(auto.encoded.as_deref().expect("token")).expect("decode auto");
        assert_eq!(decoded.precision, auto.precision);
    } else {
        assert!(auto.fragment_bytes < MAX_SHARE_FRAGMENT_BYTES || !auto.allowed);
    }
}

#[test]
fn rice64_round_trip_edge_cases_and_trailing_bytes() {
    let cases: Vec<Vec<i32>> = vec![
        vec![],
        vec![0],
        vec![0; RICE_BLOCK_LEN],
        vec![0; RICE_BLOCK_LEN * 2 + 17],
        {
            let mut values = vec![0; RICE_BLOCK_LEN];
            values[31] = 50_000;
            values
        },
        (0..RICE_BLOCK_LEN)
            .map(|idx| if idx % 2 == 0 { 0 } else { -1 })
            .collect(),
        vec![1_000_000_000, -1_000_000_000, 500_000_000, -500_000_000],
        vec![i32::MIN, i32::MAX, 0, -1, 1],
        (0..65).map(|idx| (idx % 7) - 3).collect(),
        (0..193)
            .map(|idx| if idx == 120 { 4096 } else { (idx % 11) - 5 })
            .collect(),
    ];

    for residuals in cases {
        let mut packed = Vec::new();
        pack_rice64_deltas(&residuals, &mut packed);

        let expected_end = packed.len();
        packed.extend_from_slice(&[0xAB, 0xCD]);

        let mut cursor = 0;
        let decoded = unpack_rice64_deltas(&packed, &mut cursor, residuals.len()).expect("rice unpack");
        assert_eq!(decoded, residuals);
        assert_eq!(cursor, expected_end);
    }

    // Two all-zero 64-element blocks fit in a single byte (4 + 4 bits = 1 byte)
    let mut zero_packed = Vec::new();
    pack_rice64_deltas(&vec![0i32; RICE_BLOCK_LEN * 2], &mut zero_packed);
    assert_eq!(zero_packed, vec![0xFF]);
}

#[test]
fn rice64_rejects_adversarial_bitstreams() {
    let bad_streams: Vec<(&str, Vec<u8>, usize)> = vec![
        ("empty stream for non-zero count", vec![], 1),
        ("truncated k=0 unary code", vec![0xF0], 1),
        (
            "unary code exceeding 31 ones",
            vec![0xF0, 0xFF, 0xFF, 0xFF, 0xFF],
            1,
        ),
        (
            "truncated 32-bit escape payload",
            vec![0xF0, 0xFF, 0xFF, 0xFF, 0x07, 0x12],
            1,
        ),
        ("truncated remainder bits for k=14", vec![0x0E, 0x00], 1),
        ("non-zero padding bits after k=15", vec![0x1F], 4),
    ];

    for (label, bytes, count) in bad_streams {
        let mut cursor = 0;
        let res = unpack_rice64_deltas(&bytes, &mut cursor, count);
        assert!(res.is_err(), "expected Rice decode error for {label}");
    }

    // Log-domain dequantization overflow (q = 1_000_000_000 at scale=200 -> exp_m1 = inf)
    let mut log_overflow = vec![0u8, 1, 1, b'b', 2, 0b010, 0];
    write_varint_u32(&mut log_overflow, 1);
    log_overflow.extend_from_slice(&200u16.to_le_bytes());
    log_overflow.push(0);
    write_varint_u32(&mut log_overflow, zigzag_encode(1_000_000_000));
    assert!(decode_share(&encode_v2_raw_b64(&log_overflow)).is_err());
}

#[test]
fn predict_avg12_handles_extremes_without_overflow() {
    assert_eq!(predict_avg12(10, 20), 15);
    assert_eq!(predict_avg12(10, 11), 10);
    assert_eq!(predict_avg12(-10, -11), -11);
    assert_eq!(predict_avg12(i32::MAX, i32::MAX), i32::MAX);
    assert_eq!(predict_avg12(i32::MIN, i32::MIN), i32::MIN);
    assert_eq!(predict_avg12(i32::MAX, i32::MIN), -1);
}

#[test]
fn butteraugli_cross_column_nan_fallback_and_log_bounds() {
    let three_norm = vec![
        f64::NAN,
        0.82,
        f64::NAN,
        f64::NAN,
        1.15,
        0.95,
        2.40,
        f64::NAN,
        0.60,
        -0.05,
    ];
    let qnorm = vec![0.55, 0.61, 0.72, f64::NAN, 0.92, f64::NAN, 1.85, 0.48, 0.44, 0.10];
    let inf_norm = vec![
        2.10,
        f64::NAN,
        19.85,
        4.50,
        3.20,
        2.80,
        15.00,
        f64::NAN,
        1.40,
        0.00,
    ];

    let ds = vec![CodecDataset {
        name: String::from("ba_nans"),
        metric: MetricKind::Butteraugli,
        qnorm_exp: 5,
        primary: three_norm.clone(),
        qnorm: Some(qnorm.clone()),
        inf_norm: Some(inf_norm.clone()),
    }];

    for precision in [
        SharePrecision::High,
        SharePrecision::Balanced,
        SharePrecision::Compact,
    ] {
        let encoded = encode_share(&ds, 0, None, None, Some(precision)).expect("encode ba nans");
        assert!(encoded.allowed);
        let decoded = decode_share(encoded.encoded.as_deref().expect("token")).expect("decode ba nans");
        let dec = &decoded.datasets[0];
        let dec_qnorm = dec.qnorm.as_ref().expect("decoded qnorm");
        let dec_inf = dec.inf_norm.as_ref().expect("decoded inf_norm");

        for idx in 0..three_norm.len() {
            if three_norm[idx].is_nan() {
                assert!(dec.primary[idx].is_nan());
            } else {
                assert_butteraugli_log_bound(
                    three_norm[idx],
                    dec.primary[idx],
                    precision,
                    encoded.max_error_by_metric.butteraugli,
                );
            }

            if qnorm[idx].is_nan() {
                assert!(dec_qnorm[idx].is_nan());
            } else {
                assert_butteraugli_log_bound(
                    qnorm[idx],
                    dec_qnorm[idx],
                    precision,
                    encoded.max_error_by_metric.butteraugli,
                );
            }

            if inf_norm[idx].is_nan() {
                assert!(dec_inf[idx].is_nan());
            } else {
                assert_butteraugli_log_bound(
                    inf_norm[idx],
                    dec_inf[idx],
                    precision,
                    encoded.max_error_by_metric.butteraugli,
                );
            }
        }
    }

    // All-NaN 3-norm with finite qnorm falls back cleanly to d1(q_qnorm)
    let all_nan_primary = vec![CodecDataset {
        name: String::from("ba_all_nan_primary"),
        metric: MetricKind::Butteraugli,
        qnorm_exp: 5,
        primary: vec![f64::NAN; 16],
        qnorm: Some((0..16).map(|idx| 0.3 + idx as f64 * 0.04).collect()),
        inf_norm: None,
    }];
    let encoded = encode_share(&all_nan_primary, 0, None, None, Some(SharePrecision::High)).expect("encode");
    let decoded = decode_share(encoded.encoded.as_deref().expect("token")).expect("decode");
    assert!(decoded.datasets[0].primary.iter().all(|v| v.is_nan()));
    let dec_qnorm = decoded.datasets[0].qnorm.as_ref().expect("qnorm");
    for (idx, &val) in dec_qnorm.iter().enumerate() {
        assert_butteraugli_log_bound(
            0.3 + idx as f64 * 0.04,
            val,
            SharePrecision::High,
            encoded.max_error_by_metric.butteraugli,
        );
    }
}

#[test]
fn v2_deflated_flag_selects_smaller_framing() {
    // Sparse CVVDP (mostly constant) should benefit from DEFLATE (wire[0] == 0x07)
    let sparse_cvvdp = vec![CodecDataset {
        name: String::from("clip_cvvdp_sparse"),
        metric: MetricKind::Cvvdp,
        qnorm_exp: 0,
        primary: (0..4000).map(|idx| 9.95 - (idx / 500) as f64 * 0.002).collect(),
        qnorm: None,
        inf_norm: None,
    }];
    let sparse_res = encode_share(&sparse_cvvdp, 0, None, None, Some(SharePrecision::High)).expect("sparse");
    let sparse_token = sparse_res.encoded.as_deref().expect("sparse token");
    let sparse_wire = base64url::decode(sparse_token).expect("b64");
    assert_eq!(
        sparse_wire[0], 0x07,
        "expected sparse CVVDP to use deflated framing"
    );
    let sparse_dec = decode_share(sparse_token).expect("decode sparse");
    assert_eq!(sparse_dec.datasets[0].frame_count, 4000);

    // Dense Rice SSIMU2 should skip DEFLATE overhead (wire[0] == 0x06)
    let mut rng = 0x55AA_1234_9876_FEDC_u64;
    let mut next_jitter = || {
        rng = rng.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        let centered = ((rng >> 48) as i32 % 41) - 20;
        f64::from(centered) * 0.05
    };
    let dense_ssimu2 = vec![CodecDataset {
        name: String::from("s"),
        metric: MetricKind::Ssimu2,
        qnorm_exp: 0,
        primary: (0..1200)
            .map(|idx| {
                let b_osc = if idx % 2 == 0 { 0.35 } else { -0.35 };
                85.0 + b_osc + next_jitter()
            })
            .collect(),
        qnorm: None,
        inf_norm: None,
    }];
    let dense_res = encode_share(&dense_ssimu2, 0, None, None, Some(SharePrecision::High)).expect("dense");
    let dense_token = dense_res.encoded.as_deref().expect("dense token");
    let dense_wire = base64url::decode(dense_token).expect("b64");
    assert_eq!(dense_wire[0], 0x06, "expected dense Rice SSIMU2 to skip DEFLATE");
    let dense_dec = decode_share(dense_token).expect("decode dense");
    assert_eq!(dense_dec.datasets[0].frame_count, 1200);
}

#[test]
fn v2_compression_fits_5000f_ssimu2_compact_and_2000f_butteraugli_balanced() {
    // 5,000f oscillatory SSIMU2 (B-frame oscillation + smooth scene drift + noise)
    let mut rng = 0x9E37_79B9_7F4A_7C15_u64;
    let mut next_unit = || {
        rng = rng.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        let bits = (rng >> 33) as f64 / f64::from(u32::MAX >> 1);
        bits * 2.0 - 1.0
    };

    let ssimu2_5k: Vec<f64> = (0..5_000)
        .map(|idx| {
            let drift = 85.0 + (idx as f64 * 0.008).sin() * 4.0;
            let b_frame = if idx % 2 == 0 { 0.45 } else { -0.45 };
            let noise = next_unit() * 0.35;
            drift + b_frame + noise
        })
        .collect();
    let ssimu2_ds = vec![CodecDataset {
        name: String::from("ssimu2_5k"),
        metric: MetricKind::Ssimu2,
        qnorm_exp: 0,
        primary: ssimu2_5k.clone(),
        qnorm: None,
        inf_norm: None,
    }];

    let ssimu2_res =
        encode_share(&ssimu2_ds, 0, None, None, Some(SharePrecision::Compact)).expect("encode 5k ssimu2");
    assert!(
        ssimu2_res.allowed && ssimu2_res.fragment_bytes < MAX_SHARE_FRAGMENT_BYTES,
        "expected 5,000f SSIMU2 Compact < 4096 B, got {} B",
        ssimu2_res.fragment_bytes
    );
    let ssimu2_dec = decode_share(ssimu2_res.encoded.as_deref().expect("token")).expect("decode 5k");
    for (&orig, &dec) in ssimu2_5k.iter().zip(&ssimu2_dec.datasets[0].primary) {
        assert!((orig - dec).abs() <= ssimu2_res.max_error_by_metric.ssimu2 + 1e-9);
    }

    // 2,000f correlated 3-column Butteraugli
    let mut three_norm = Vec::with_capacity(2_000);
    let mut qnorm = Vec::with_capacity(2_000);
    let mut inf_norm = Vec::with_capacity(2_000);
    for idx in 0..2_000 {
        let base = 0.85 + (idx as f64 * 0.015).sin() * 0.35 + next_unit() * 0.015;
        let b_osc = if idx % 2 == 0 { 0.02 } else { -0.02 };
        let t = (base + b_osc).max(0.01);
        let q = (t * 0.82 + next_unit() * 0.004).max(0.01);
        let inf_osc = if idx % 2 == 0 { 0.18 } else { -0.18 };
        let inf = (2.8 + (idx as f64 * 0.015).cos() * 1.1 + inf_osc + next_unit() * 0.08).max(0.02);
        three_norm.push(t);
        qnorm.push(q);
        inf_norm.push(inf);
    }

    let ba_ds = vec![CodecDataset {
        name: String::from("butter_2k"),
        metric: MetricKind::Butteraugli,
        qnorm_exp: 5,
        primary: three_norm.clone(),
        qnorm: Some(qnorm.clone()),
        inf_norm: Some(inf_norm.clone()),
    }];

    for precision in [SharePrecision::Balanced, SharePrecision::Compact] {
        let ba_res = encode_share(&ba_ds, 0, None, None, Some(precision)).expect("encode 2k butter");
        assert!(
            ba_res.allowed && ba_res.fragment_bytes < MAX_SHARE_FRAGMENT_BYTES,
            "expected 2,000f 3-col Butteraugli {precision:?} < 4096 B, got {} B",
            ba_res.fragment_bytes
        );
        let ba_dec = decode_share(ba_res.encoded.as_deref().expect("token")).expect("decode 2k butter");
        let dec = &ba_dec.datasets[0];
        for (&orig, &val) in three_norm.iter().zip(&dec.primary) {
            assert_butteraugli_log_bound(orig, val, precision, ba_res.max_error_by_metric.butteraugli);
        }
        for (&orig, &val) in qnorm.iter().zip(dec.qnorm.as_ref().expect("qnorm")) {
            assert_butteraugli_log_bound(orig, val, precision, ba_res.max_error_by_metric.butteraugli);
        }
        for (&orig, &val) in inf_norm.iter().zip(dec.inf_norm.as_ref().expect("inf_norm")) {
            assert_butteraugli_log_bound(orig, val, precision, ba_res.max_error_by_metric.butteraugli);
        }
    }
}

#[test]
fn codec_v2_round_trips_nested_layout_tree_and_rejects_malformed_trees() {
    let datasets = vec![
        simple_dataset("clip_a", MetricKind::Ssimu2, 16),
        simple_dataset("clip_b", MetricKind::Ssimu2, 16),
        simple_dataset("clip_c", MetricKind::Ssimu2, 16),
    ];

    let make_pane = |title: &str, ds_idx: usize| ShareLayoutPane {
        active_tab_index: 0,
        tabs: vec![ShareEditorTab::Graph {
            title: String::from(title),
            dataset_indices: vec![ds_idx],
            settings: None,
        }],
    };

    let nested_tree = ShareLayoutNode::Split {
        orientation: SharePaneOrientation::Horizontal,
        ratio: 0.35,
        first: Box::new(ShareLayoutNode::Split {
            orientation: SharePaneOrientation::Vertical,
            ratio: 0.62,
            first: Box::new(ShareLayoutNode::Leaf { pane_index: 0 }),
            second: Box::new(ShareLayoutNode::Leaf { pane_index: 1 }),
        }),
        second: Box::new(ShareLayoutNode::Leaf { pane_index: 2 }),
    };

    let nested_layout = ShareWorkspaceLayout {
        orientation: SharePaneOrientation::Horizontal,
        panes: vec![
            make_pane("LeftTop", 0),
            make_pane("LeftBot", 1),
            make_pane("Right", 2),
        ],
        tree: Some(nested_tree),
    };

    let encoded = encode_share(
        &datasets,
        0,
        None,
        Some(&nested_layout),
        Some(SharePrecision::High),
    )
    .expect("encode nested tree");
    assert!(encoded.allowed);

    let decoded = decode_share(encoded.encoded.as_deref().expect("token")).expect("decode nested tree");
    let decoded_layout = decoded.layout.expect("decoded layout");
    assert_eq!(decoded_layout.orientation, SharePaneOrientation::Horizontal);
    assert_eq!(decoded_layout.panes, nested_layout.panes);

    let root = decoded_layout.tree.expect("decoded tree");
    match root {
        ShareLayoutNode::Split {
            orientation,
            ratio,
            first,
            second,
        } => {
            assert_eq!(orientation, SharePaneOrientation::Horizontal);
            assert!((ratio - 0.35).abs() <= 0.5 / 255.0 + 1e-12);
            assert_eq!(*second, ShareLayoutNode::Leaf { pane_index: 2 });

            match *first {
                ShareLayoutNode::Split {
                    orientation: inner_orientation,
                    ratio: inner_ratio,
                    first: inner_first,
                    second: inner_second,
                } => {
                    assert_eq!(inner_orientation, SharePaneOrientation::Vertical);
                    assert!((inner_ratio - 0.62).abs() <= 0.5 / 255.0 + 1e-12);
                    assert_eq!(*inner_first, ShareLayoutNode::Leaf { pane_index: 0 });
                    assert_eq!(*inner_second, ShareLayoutNode::Leaf { pane_index: 1 });
                },
                other => panic!("expected inner vertical split, got {other:?}"),
            }
        },
        other => panic!("expected root horizontal split, got {other:?}"),
    }

    // Backwards-compatible flat v2 layout without has_tree flag decodes with tree = None.
    let ds1 = minimal_v2_dataset_bytes(1);
    let make_v2_with_layout = |layout_bytes: &[u8]| {
        let mut raw = vec![0x01u8, 1];
        raw.extend_from_slice(&ds1);
        raw.extend_from_slice(layout_bytes);
        encode_v2_raw_b64(&raw)
    };

    let flat_v2 = decode_share(&make_v2_with_layout(&[1, 1, 1, 0, 1, 1, b'a', 0])).expect("flat v2");
    let flat_layout = flat_v2.layout.expect("flat layout");
    assert_eq!(flat_layout.orientation, SharePaneOrientation::Vertical);
    assert!(flat_layout.tree.is_none());

    // Malformed decode cases for tree payloads.
    let two_panes_prefix: &[u8] = &[
        0x02, 2, // flags=has_tree, pane_count=2
        1, 0, 1, 1, b'a', 0, // pane 0
        1, 0, 1, 1, b'b', 0, // pane 1
    ];

    let mut bad_cases: Vec<(&str, Vec<u8>)> = vec![
        ("reserved flag bit 0x04", vec![0x04, 1, 1, 0, 1, 1, b'a', 0]),
        ("missing tree bytes", two_panes_prefix.to_vec()),
        ("invalid node tag 3", [two_panes_prefix, &[3, 0]].concat()),
        ("ratio byte 0", [two_panes_prefix, &[1, 0, 0, 0, 0, 1]].concat()),
        (
            "ratio byte 255",
            [two_panes_prefix, &[1, 255, 0, 0, 0, 1]].concat(),
        ),
        (
            "pane_index out of bounds",
            [two_panes_prefix, &[1, 128, 0, 0, 0, 2]].concat(),
        ),
        (
            "duplicate leaf",
            [two_panes_prefix, &[1, 128, 0, 0, 0, 0]].concat(),
        ),
        ("missing leaf", [two_panes_prefix, &[0, 0]].concat()),
        (
            "trailing byte after tree",
            [two_panes_prefix, &[1, 128, 0, 0, 0, 1, 0xFF]].concat(),
        ),
    ];

    // Exceeding MAX_TREE_DEPTH (18 nested splits) must fail cleanly without stack overflow.
    let mut deep_tree = two_panes_prefix.to_vec();
    for _ in 0..18 {
        deep_tree.extend_from_slice(&[1, 128]);
    }
    bad_cases.push(("excessive tree depth", deep_tree));

    for (label, layout_bytes) in bad_cases {
        let token = make_v2_with_layout(&layout_bytes);
        assert!(decode_share(&token).is_err(), "expected decode error for {label}");
    }

    // Encode-side tree validation: out-of-bounds leaf, duplicate leaf, missing leaf, invalid ratio.
    let bad_encode_trees = [
        ShareLayoutNode::Leaf { pane_index: 3 },
        ShareLayoutNode::Split {
            orientation: SharePaneOrientation::Horizontal,
            ratio: 0.5,
            first: Box::new(ShareLayoutNode::Leaf { pane_index: 0 }),
            second: Box::new(ShareLayoutNode::Leaf { pane_index: 0 }),
        },
        ShareLayoutNode::Leaf { pane_index: 0 },
        ShareLayoutNode::Split {
            orientation: SharePaneOrientation::Horizontal,
            ratio: 0.0,
            first: Box::new(ShareLayoutNode::Leaf { pane_index: 0 }),
            second: Box::new(ShareLayoutNode::Leaf { pane_index: 1 }),
        },
        ShareLayoutNode::Split {
            orientation: SharePaneOrientation::Vertical,
            ratio: 1.0,
            first: Box::new(ShareLayoutNode::Leaf { pane_index: 0 }),
            second: Box::new(ShareLayoutNode::Leaf { pane_index: 1 }),
        },
    ];

    for bad_tree in bad_encode_trees {
        let invalid_layout = ShareWorkspaceLayout {
            orientation: SharePaneOrientation::Horizontal,
            panes: vec![make_pane("P0", 0), make_pane("P1", 1)],
            tree: Some(bad_tree),
        };
        assert!(
            encode_share(
                &datasets,
                0,
                None,
                Some(&invalid_layout),
                Some(SharePrecision::High)
            )
            .is_err()
        );
    }
}

#[test]
fn codec_v2_round_trips_formula_tabs_and_enforces_limits() {
    let datasets = vec![
        simple_dataset("clip_ssimu2", MetricKind::Ssimu2, 32),
        simple_dataset("clip_butteraugli", MetricKind::Butteraugli, 32),
    ];

    let layout = ShareWorkspaceLayout {
        orientation: SharePaneOrientation::Horizontal,
        panes: vec![
            ShareLayoutPane {
                active_tab_index: 1,
                tabs: vec![
                    ShareEditorTab::Graph {
                        title: String::from("Main"),
                        dataset_indices: vec![0, 1],
                        settings: None,
                    },
                    ShareEditorTab::Formula {
                        title: String::from("av1ate score"),
                        invert_y: true,
                        expressions: vec![
                            ShareFormulaExpression {
                                expression: String::from("max(norm3, qnorm * 0.85)"),
                                label: Some(String::from("Score")),
                                color: Some([0x38, 0xbd, 0xf8]),
                                visible: true,
                            },
                            ShareFormulaExpression {
                                expression: String::new(),
                                label: Some(String::from("   ")),
                                color: None,
                                visible: false,
                            },
                            ShareFormulaExpression {
                                expression: String::from("if(max > 1.5, max * 0.6, norm3)"),
                                label: Some(String::new()),
                                color: Some([0xff, 0x55, 0x00]),
                                visible: true,
                            },
                        ],
                    },
                ],
            },
            ShareLayoutPane {
                active_tab_index: 1,
                tabs: vec![
                    ShareEditorTab::Analytics {
                        title: String::from("Stats"),
                        dataset_index: 0,
                    },
                    ShareEditorTab::Formula {
                        title: String::from("Empty Formula"),
                        invert_y: false,
                        expressions: Vec::new(),
                    },
                ],
            },
        ],
        tree: Some(ShareLayoutNode::Split {
            orientation: SharePaneOrientation::Horizontal,
            ratio: 0.6,
            first: Box::new(ShareLayoutNode::Leaf { pane_index: 0 }),
            second: Box::new(ShareLayoutNode::Leaf { pane_index: 1 }),
        }),
    };

    let encoded = encode_share(
        &datasets,
        0,
        Some(24.0),
        Some(&layout),
        Some(SharePrecision::High),
    )
    .expect("encode formula share");
    assert!(encoded.allowed);
    assert!(encoded.fragment_bytes < MAX_SHARE_FRAGMENT_BYTES);

    let token = encoded.encoded.expect("encoded formula token");
    let decoded = decode_share(&token).expect("decode formula share");
    let decoded_layout = decoded.layout.expect("decoded formula layout");
    assert_eq!(decoded_layout.panes.len(), 2);

    let expected_formula = ShareEditorTab::Formula {
        title: String::from("av1ate score"),
        invert_y: true,
        expressions: vec![
            ShareFormulaExpression {
                expression: String::from("max(norm3, qnorm * 0.85)"),
                label: Some(String::from("Score")),
                color: Some([0x38, 0xbd, 0xf8]),
                visible: true,
            },
            ShareFormulaExpression {
                expression: String::new(),
                label: None,
                color: None,
                visible: false,
            },
            ShareFormulaExpression {
                expression: String::from("if(max > 1.5, max * 0.6, norm3)"),
                label: None,
                color: Some([0xff, 0x55, 0x00]),
                visible: true,
            },
        ],
    };
    assert_eq!(decoded_layout.panes[0].tabs[1], expected_formula);
    assert_eq!(
        decoded_layout.panes[1].tabs[1],
        ShareEditorTab::Formula {
            title: String::from("Empty Formula"),
            invert_y: false,
            expressions: Vec::new(),
        }
    );

    // URL_LIMITS rejects > 512 B formula expression, while BUNDLE_LIMITS round-trips 1,024 B cleanly.
    let long_expr = "d1 + ".repeat(204) + "d2";
    assert!(long_expr.len() > 512 && long_expr.len() <= 1024);
    let long_layout = ShareWorkspaceLayout {
        orientation: SharePaneOrientation::Horizontal,
        panes: vec![ShareLayoutPane {
            active_tab_index: 0,
            tabs: vec![ShareEditorTab::Formula {
                title: String::from("Long"),
                invert_y: false,
                expressions: vec![ShareFormulaExpression {
                    expression: long_expr.clone(),
                    label: Some(String::from("Big")),
                    color: Some([0x11, 0x22, 0x33]),
                    visible: true,
                }],
            }],
        }],
        tree: None,
    };

    assert!(encode_share(&datasets, 0, None, Some(&long_layout), Some(SharePrecision::High)).is_err());

    let bundle_res = encode_bundle(
        &datasets,
        &ShareViewState::default(),
        Some(&long_layout),
        Some(SharePrecision::High),
    )
    .expect("bundle encode >512B formula");
    assert!(bundle_res.allowed);
    let bundle_token = bundle_res.encoded.expect("bundle token");
    let bundle_decoded = decode_bundle(&bundle_token).expect("bundle decode >512B formula");
    assert_eq!(bundle_decoded.layout, Some(long_layout));

    // Encode validation: > 16 expressions in a single tab.
    let too_many_in_tab = ShareWorkspaceLayout {
        orientation: SharePaneOrientation::Horizontal,
        panes: vec![ShareLayoutPane {
            active_tab_index: 0,
            tabs: vec![ShareEditorTab::Formula {
                title: String::from("TooMany"),
                invert_y: false,
                expressions: (0..=MAX_FORMULA_EXPRESSIONS_PER_TAB)
                    .map(|idx| ShareFormulaExpression {
                        expression: format!("d1 + {idx}"),
                        label: None,
                        color: None,
                        visible: true,
                    })
                    .collect(),
            }],
        }],
        tree: None,
    };
    assert!(encode_share(&datasets, 0, None, Some(&too_many_in_tab), None).is_err());

    // Encode validation: > 32 total expressions across tabs.
    let make_formula_tab = |count: usize| ShareEditorTab::Formula {
        title: String::from("F"),
        invert_y: false,
        expressions: (0..count)
            .map(|idx| ShareFormulaExpression {
                expression: format!("d1 + {idx}"),
                label: None,
                color: None,
                visible: true,
            })
            .collect(),
    };
    let too_many_total = ShareWorkspaceLayout {
        orientation: SharePaneOrientation::Horizontal,
        panes: vec![ShareLayoutPane {
            active_tab_index: 0,
            tabs: vec![make_formula_tab(16), make_formula_tab(16), make_formula_tab(1)],
        }],
        tree: None,
    };
    const { assert!(16 + 16 + 1 > MAX_TOTAL_FORMULA_EXPRESSIONS) };
    assert!(encode_share(&datasets, 0, None, Some(&too_many_total), None).is_err());

    // Encode validation: cumulative formula bytes > 4096 under URL_LIMITS (9 x 480 = 4320 > 4096).
    let chunk_480 = "x".repeat(480);
    let too_many_bytes = ShareWorkspaceLayout {
        orientation: SharePaneOrientation::Horizontal,
        panes: vec![ShareLayoutPane {
            active_tab_index: 0,
            tabs: vec![ShareEditorTab::Formula {
                title: String::from("Bytes"),
                invert_y: false,
                expressions: (0..9)
                    .map(|_| ShareFormulaExpression {
                        expression: chunk_480.clone(),
                        label: None,
                        color: None,
                        visible: true,
                    })
                    .collect(),
            }],
        }],
        tree: None,
    };
    assert!(encode_share(&datasets, 0, None, Some(&too_many_bytes), None).is_err());

    // Decode validation: reserved bits, expr_count > 16, total_exprs > 32, expr_len > 512, total_bytes > 4096.
    let ds1 = minimal_v2_dataset_bytes(1);
    let make_v2_with_layout = |layout_bytes: &[u8]| {
        let mut raw = vec![0x01u8, 1];
        raw.extend_from_slice(&ds1);
        raw.extend_from_slice(layout_bytes);
        encode_v2_raw_b64(&raw)
    };

    // Reserved formula_flags bit 0x02
    assert!(decode_share(&make_v2_with_layout(&[0, 1, 1, 0, 3, 1, b'f', 0x02, 0])).is_err());
    // Reserved row_flags bit 0x08
    assert!(
        decode_share(&make_v2_with_layout(&[
            0, 1, 1, 0, 3, 1, b'f', 0x00, 1, 0x08, 0, 0
        ]))
        .is_err()
    );
    // expr_count = 17 > 16
    assert!(decode_share(&make_v2_with_layout(&[0, 1, 1, 0, 3, 1, b'f', 0x00, 17])).is_err());
    // expr_len = 513 > 512 under URL_LIMITS
    let mut over_expr_len = vec![0, 1, 1, 0, 3, 1, b'f', 0x00, 1, 0x01];
    over_expr_len.extend_from_slice(&513u16.to_le_bytes());
    over_expr_len.extend(std::iter::repeat_n(b'a', 513));
    assert!(decode_share(&make_v2_with_layout(&over_expr_len)).is_err());

    // Canonical decode: has_label with empty label_len maps to None cleanly.
    let canon_empty_label = [0, 1, 1, 0, 3, 1, b'f', 0x00, 1, 0x05, 0, 0, 0];
    let decoded_empty_label = decode_share(&make_v2_with_layout(&canon_empty_label)).expect("empty label");
    let decoded_tab = &decoded_empty_label.layout.expect("layout").panes[0].tabs[0];
    assert_eq!(
        decoded_tab,
        &ShareEditorTab::Formula {
            title: String::from("f"),
            invert_y: false,
            expressions: vec![ShareFormulaExpression {
                expression: String::new(),
                label: None,
                color: None,
                visible: true,
            }],
        }
    );
}
