use std::io::Write;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use flate2::Compression;
use flate2::write::DeflateEncoder;

use crate::bitpack::{
    PFOR_BLOCK_LEN,
    pack_pfor128_deltas,
    read_varint_u32,
    unpack_pfor128_deltas,
    write_varint_u32,
    zigzag_decode,
    zigzag_encode,
};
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
use crate::types::{
    CodecDataset,
    MetricKind,
    OutlierDisplayMode,
    ShareEditorTab,
    ShareGraphSettings,
    ShareLayoutPane,
    SharePaneOrientation,
    SharePrecision,
    ShareWorkspaceLayout,
};

fn deflate_and_b64(raw: &[u8]) -> String {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(raw).expect("deflate write");
    let compressed = encoder.finish().expect("deflate finish");
    URL_SAFE_NO_PAD.encode(&compressed)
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
        pack_pfor128_deltas(&deltas, &mut bytes);
    }
    bytes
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
            for (a, b) in three_norm.iter().zip(&dec_ba.primary) {
                assert!((a - b).abs() <= bounds.butteraugli + 1e-9);
            }
            for (a, b) in qnorm.iter().zip(dec_ba.qnorm.as_ref().expect("qnorm")) {
                assert!((a - b).abs() <= bounds.butteraugli + 1e-9);
            }
            for (a, b) in inf_norm.iter().zip(dec_ba.inf_norm.as_ref().expect("inf_norm")) {
                assert!((a - b).abs() <= bounds.butteraugli + 1e-9);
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
    let mut raw_v2 = vec![2u8, 0, 2];
    raw_v2.extend_from_slice(&minimal_v2_dataset_bytes(10));
    raw_v2.extend_from_slice(&minimal_v2_dataset_bytes(12));
    assert!(decode_share(&deflate_and_b64(&raw_v2)).is_err());

    // Crafted v1 with mismatched frame counts (10 vs 12)
    let mut raw_v1 = vec![1u8, 0, 2];
    raw_v1.extend_from_slice(&minimal_v2_dataset_bytes(10));
    raw_v1.extend_from_slice(&minimal_v2_dataset_bytes(12));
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

    // Sample budget bomb: 2 datasets x 300,000 all-zero frames = 600,000 > 500,000
    let mut sample_bomb = vec![2u8, 0, 2];
    for _ in 0..2 {
        sample_bomb.push(1);
        sample_bomb.push(b'a');
        sample_bomb.extend_from_slice(&[0, 0b001, 0]);
        write_varint_u32(&mut sample_bomb, 300_000);
        sample_bomb.extend_from_slice(&20u16.to_le_bytes());
        sample_bomb.push(0);
        write_varint_u32(&mut sample_bomb, 0);
        let blocks = (300_000usize - 1).div_ceil(PFOR_BLOCK_LEN);
        for _ in 0..blocks {
            sample_bomb.extend_from_slice(&[0, 0]);
        }
    }
    assert!(decode_share(&deflate_and_b64(&sample_bomb)).is_err());

    // quant_scale_recip == 0
    let mut zero_scale = vec![2u8, 0, 1, 1, b'a', 0, 0b001, 0];
    write_varint_u32(&mut zero_scale, 1);
    zero_scale.extend_from_slice(&0u16.to_le_bytes());
    zero_scale.extend_from_slice(&[0, 0]);
    assert!(decode_share(&deflate_and_b64(&zero_scale)).is_err());

    // Delta accumulator i32 overflow on decode
    let mut overflow_raw = vec![2u8, 0, 1, 1, b'a', 0, 0b001, 0];
    write_varint_u32(&mut overflow_raw, 2);
    overflow_raw.extend_from_slice(&20u16.to_le_bytes());
    overflow_raw.push(0);
    write_varint_u32(&mut overflow_raw, zigzag_encode(i32::MAX));
    pack_pfor128_deltas(&[1], &mut overflow_raw);
    assert!(decode_share(&deflate_and_b64(&overflow_raw)).is_err());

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
    };
    assert!(encode_share(&valid_ds, 0, None, Some(&bad_analytics_idx), None).is_err());

    // Decode validation: reserved flag bit 0x20
    let mut reserved_flags = vec![2u8, 0x20, 1];
    reserved_flags.extend_from_slice(&minimal_v2_dataset_bytes(1));
    assert!(decode_share(&deflate_and_b64(&reserved_flags)).is_err());

    // Decode validation: non-canonical has_start_frame_offset=1 with offset=0
    let mut non_canon_offset = vec![2u8, 0x08];
    write_varint_u32(&mut non_canon_offset, 0);
    non_canon_offset.push(1);
    non_canon_offset.extend_from_slice(&minimal_v2_dataset_bytes(1));
    assert!(decode_share(&deflate_and_b64(&non_canon_offset)).is_err());

    // Decode validation: start_frame_offset > MAX_START_FRAME_OFFSET
    let mut huge_offset = vec![2u8, 0x08];
    write_varint_u32(&mut huge_offset, (MAX_START_FRAME_OFFSET + 1) as u32);
    huge_offset.push(1);
    huge_offset.extend_from_slice(&minimal_v2_dataset_bytes(1));
    assert!(decode_share(&deflate_and_b64(&huge_offset)).is_err());

    // Decode validation: non-canonical has_fps=1 with fps_x1000=0
    let mut zero_fps = vec![2u8, 0x10];
    write_varint_u32(&mut zero_fps, 0);
    zero_fps.push(1);
    zero_fps.extend_from_slice(&minimal_v2_dataset_bytes(1));
    assert!(decode_share(&deflate_and_b64(&zero_fps)).is_err());

    // Decode validation: fps_x1000 > 1_000_000
    let mut huge_fps = vec![2u8, 0x10];
    write_varint_u32(&mut huge_fps, 1_000_001);
    huge_fps.push(1);
    huge_fps.extend_from_slice(&minimal_v2_dataset_bytes(1));
    assert!(decode_share(&deflate_and_b64(&huge_fps)).is_err());

    // Decode validation: invalid layout payloads
    let ds1 = minimal_v2_dataset_bytes(1);
    let make_v2_with_layout = |layout_bytes: &[u8]| {
        let mut raw = vec![2u8, 0x01, 1];
        raw.extend_from_slice(&ds1);
        raw.extend_from_slice(layout_bytes);
        deflate_and_b64(&raw)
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
    // tab_kind = 3 (invalid)
    assert!(decode_share(&make_v2_with_layout(&[0, 1, 1, 0, 3, 1, b'a', 0])).is_err());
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
    raw_v1.extend_from_slice(&minimal_v2_dataset_bytes(4));
    raw_v1.extend_from_slice(&minimal_v2_dataset_bytes(4));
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
        })
    );

    // Hand-constructed v1 payload with a layout tab that has 0 tiles -> layout: None
    let mut raw_v1_empty = vec![1u8, 0b0000_0001, 1];
    raw_v1_empty.extend_from_slice(&minimal_v2_dataset_bytes(2));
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
