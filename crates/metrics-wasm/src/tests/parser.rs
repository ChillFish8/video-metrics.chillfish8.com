use crate::parser::{parse_ffvship, sanitize_non_finite};
use crate::types::MetricKind;

#[test]
fn parses_2d_ssimu2_payload() {
    let raw = "[[86.75], [88.82], [85.10], [87.40]]";
    let parsed = parse_ffvship(raw, "clip_ssimu2.json").expect("should parse 2D SSIMU2");

    assert_eq!(parsed.name, "clip_ssimu2");
    assert_eq!(parsed.metric, MetricKind::Ssimu2);
    assert!(!parsed.metric_inferred);
    assert_eq!(parsed.frame_count, 4);
    assert_eq!(parsed.column_count, 1);
    assert_eq!(parsed.primary, vec![86.75, 88.82, 85.10, 87.40]);
    assert!(parsed.qnorm.is_none());
    assert!(parsed.inf_norm.is_none());
    assert_eq!(parsed.qnorm_exp, 0);
}

#[test]
fn parses_2d_cvvdp_payload() {
    let raw = "[[8.421], [8.415], [8.409], [8.395]]";
    let parsed = parse_ffvship(raw, "encode_cvvdp.json").expect("should parse 2D CVVDP");

    assert_eq!(parsed.metric, MetricKind::Cvvdp);
    assert!(!parsed.metric_inferred);
    assert_eq!(parsed.frame_count, 4);
    assert_eq!(parsed.column_count, 1);
    assert_eq!(parsed.primary, vec![8.421, 8.415, 8.409, 8.395]);
}

#[test]
fn parses_3col_butteraugli_payload() {
    let raw = "[[0.51, 0.82, 1.94], [0.49, 0.79, 1.88], [0.55, 0.91, 2.15]]";
    let parsed = parse_ffvship(raw, "unknown_name.json").expect("should parse 3-col Butteraugli");

    assert_eq!(parsed.metric, MetricKind::Butteraugli);
    assert!(!parsed.metric_inferred);
    assert_eq!(parsed.frame_count, 3);
    assert_eq!(parsed.column_count, 3);
    assert_eq!(parsed.qnorm, Some(vec![0.51, 0.49, 0.55]));
    assert_eq!(parsed.primary, vec![0.82, 0.79, 0.91]);
    assert_eq!(parsed.inf_norm, Some(vec![1.94, 1.88, 2.15]));
    assert_eq!(parsed.qnorm_exp, 5);
}

#[test]
fn parses_1d_flat_array_and_wrapper_objects() {
    let flat = parse_ffvship("[86.75, 88.82, 85.1]", "ss2.json").expect("1D array");
    assert_eq!(flat.frame_count, 3);
    assert_eq!(flat.column_count, 1);
    assert_eq!(flat.primary, vec![86.75, 88.82, 85.1]);

    let frames_obj =
        parse_ffvship(r#"{"frames": [[86.0], [87.5]]}"#, "a_ssimu2.json").expect("frames wrapper");
    assert_eq!(frames_obj.primary, vec![86.0, 87.5]);

    let scores_obj = parse_ffvship(r#"{"scores": [8.5, 8.4]}"#, "a_jod.json").expect("scores wrapper");
    assert_eq!(scores_obj.metric, MetricKind::Cvvdp);
    assert_eq!(scores_obj.primary, vec![8.5, 8.4]);
}

#[test]
fn strips_utf8_bom_and_pads_ragged_rows() {
    let raw = "\u{FEFF}[[0.5, 0.8, 1.9], [0.6, 0.9], [0.7]]";
    let parsed = parse_ffvship(raw, "dir/clip.json").expect("should parse BOM and ragged rows");

    assert_eq!(parsed.name, "clip");
    assert_eq!(parsed.metric, MetricKind::Butteraugli);
    assert_eq!(parsed.column_count, 3);
    let qnorm = parsed.qnorm.expect("qnorm present");
    let inf_norm = parsed.inf_norm.expect("inf_norm present");

    assert_eq!(qnorm, vec![0.5, 0.6, 0.7]);
    assert_eq!(parsed.primary[0], 0.8);
    assert_eq!(parsed.primary[1], 0.9);
    assert!(parsed.primary[2].is_nan());
    assert_eq!(inf_norm[0], 1.9);
    assert!(inf_norm[1].is_nan());
    assert!(inf_norm[2].is_nan());
}

#[test]
fn sanitizer_replaces_only_bare_non_finite_tokens() {
    let input = br#"{"note": "Infinity -inf NaN \"inf\"", "scores": [inf, -inf, +Inf, Infinity, -INFINITY, NaN, -nan, 1.5e-7, 2E+3]}"#;
    let sanitized = sanitize_non_finite(input);
    let sanitized_str = std::str::from_utf8(&sanitized).expect("valid utf8");

    assert!(sanitized_str.contains(r#""note": "Infinity -inf NaN \"inf\"""#));
    assert!(sanitized_str.contains("[null, null, null, null, null, null, null, 1.5e-7, 2E+3]"));

    let parsed = parse_ffvship(sanitized_str, "test_ssimu2.json").expect("sanitized JSON parses");
    assert_eq!(parsed.frame_count, 9);
    for value in &parsed.primary[..7] {
        assert!(value.is_nan());
    }
    assert!((parsed.primary[7] - 1.5e-7).abs() < 1e-15);
    assert!((parsed.primary[8] - 2000.0).abs() < 1e-9);
}

#[test]
fn rejects_malformed_bare_identifiers_and_empty_inputs() {
    assert!(parse_ffvship("[hello]", "a.json").is_err());
    assert!(parse_ffvship("[1.0, inf_extra]", "a.json").is_err());
    assert!(parse_ffvship("[1.0, foo_nan]", "a.json").is_err());
    assert!(parse_ffvship("[]", "a.json").is_err());
    assert!(parse_ffvship("[[]]", "a.json").is_err());
    assert!(parse_ffvship("[NaN, inf, null]", "a.json").is_err());
    assert!(parse_ffvship(r#"{"other": [1.0]}"#, "a.json").is_err());
    assert!(parse_ffvship(r#"[["abc"]]"#, "a.json").is_err());
    assert!(parse_ffvship("[[1.0], 2.0]", "a.json").is_err());
}

#[test]
fn detects_metric_by_filename_and_value_distribution() {
    let ba_name = parse_ffvship("[1.2, 1.3, 1.1]", "clip.ba.json").expect("ba hint");
    assert_eq!(ba_name.metric, MetricKind::Butteraugli);
    assert!(!ba_name.metric_inferred);

    let ssimu_neg = parse_ffvship("[-2.5, 4.0, 6.0]", "metric.json").expect("negative -> ssimu2");
    assert_eq!(ssimu_neg.metric, MetricKind::Ssimu2);
    assert!(ssimu_neg.metric_inferred);

    let ssimu_high = parse_ffvship("[75.0, 76.0, 74.5]", "metric.json").expect(">10.5 -> ssimu2");
    assert_eq!(ssimu_high.metric, MetricKind::Ssimu2);
    assert!(ssimu_high.metric_inferred);

    let smooth_cvvdp: Vec<String> = (0..40).map(|i| format!("{:.4}", 8.5 - i as f64 * 0.01)).collect();
    let cvvdp_raw = format!("[{}]", smooth_cvvdp.join(","));
    let cvvdp_inferred = parse_ffvship(&cvvdp_raw, "metric.json").expect("smooth high -> cvvdp");
    assert_eq!(cvvdp_inferred.metric, MetricKind::Cvvdp);
    assert!(cvvdp_inferred.metric_inferred);

    let rough_ba = parse_ffvship("[1.1, 2.4, 0.9, 2.7, 1.0, 2.9, 0.8, 2.5]", "metric.json")
        .expect("low rough -> butteraugli");
    assert_eq!(rough_ba.metric, MetricKind::Butteraugli);
    assert!(rough_ba.metric_inferred);
}
