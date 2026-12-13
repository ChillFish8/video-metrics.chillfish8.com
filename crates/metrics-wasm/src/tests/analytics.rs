use crate::analytics::{analyze, compute_summary, power_mean};
use crate::changepoints::detect_scene_shifts;
use crate::decimate::{decimate_series, decimate_series_with_skips};
use crate::types::{AnomalySignalKind, MetricKind, ShiftUnit};

#[test]
fn power_mean_handles_valid_and_invalid_inputs() {
    let values = [1.0, 2.0, 3.0];
    let mean_p3 = power_mean(&values, 3.0).expect("positive values should yield power mean");
    let expected = ((1.0_f64 + 8.0 + 27.0) / 3.0).powf(1.0 / 3.0);
    assert!((mean_p3 - expected).abs() < 1e-12);

    assert!(power_mean(&[1.0, -0.5, 2.0], 3.0).is_none());
    assert!(power_mean(&[1.0, 2.0], 0.0).is_none());
    assert!(power_mean(&[1.0, 2.0], -2.0).is_none());
    assert!(power_mean(&[1.0, 2.0], f64::NAN).is_none());
    assert!(power_mean(&[f64::NAN, f64::INFINITY], 3.0).is_none());
}

#[test]
fn ssimu2_summary_computes_quantiles_jitter_and_window_std() {
    let mut series = Vec::with_capacity(64);
    for frame in 0..64 {
        let base = if frame < 32 { 80.0 } else { 84.0 };
        let offset = if frame % 2 == 0 { -1.0 } else { 1.0 };
        series.push(base + offset);
    }

    let summary = compute_summary(&series, None, None, MetricKind::Ssimu2, 0);
    assert_eq!(summary.frame_count, 64);
    assert_eq!(summary.finite_count, 64);
    assert_eq!(summary.missing_count, 0);
    assert!((summary.mean - 82.0).abs() < 1e-12);
    assert!((summary.pooled_score - 82.0).abs() < 1e-12);
    assert!((summary.min - 79.0).abs() < 1e-12);
    assert!((summary.max - 85.0).abs() < 1e-12);
    assert!((summary.p1 - 79.0).abs() < 1e-12);
    assert!((summary.p99 - 85.0).abs() < 1e-12);
    assert!((summary.tail_spread - (summary.mean - summary.p1)).abs() < 1e-12);
    assert!((summary.window_std - 1.0).abs() < 1e-12);
    assert!(summary.mean_abs_diff > 1.9);
    assert!(summary.max_abs_diff >= 2.0);
    assert!(summary.qnorm_pooled.is_none());
    assert!(summary.inf_max.is_none());
}

#[test]
fn cvvdp_pooled_score_uses_last_finite_frame() {
    let primary = [9.5, 9.2, 8.9, 8.75, f64::NAN, f64::NAN];
    let summary = compute_summary(&primary, None, None, MetricKind::Cvvdp, 0);

    assert_eq!(summary.finite_count, 4);
    assert_eq!(summary.missing_count, 2);
    assert!((summary.pooled_score - 8.75).abs() < 1e-12);
}

#[test]
fn butteraugli_summary_pools_three_norm_qnorm_and_inf_max() {
    let three_norm = [0.5, 1.0, 2.0, f64::NAN];
    let qnorm = [0.4, 0.8, 1.6, 0.2];
    let inf_norm = [1.0, 3.5, 2.2, f64::NAN];

    let summary = compute_summary(
        &three_norm,
        Some(&qnorm),
        Some(&inf_norm),
        MetricKind::Butteraugli,
        5,
    );

    let expected_three = power_mean(&three_norm, 3.0).expect("valid 3-norm");
    let expected_q = power_mean(&qnorm, 5.0).expect("valid q-norm");
    assert!((summary.pooled_score - expected_three).abs() < 1e-12);
    assert!((summary.qnorm_pooled.expect("qnorm pooled") - expected_q).abs() < 1e-12);
    assert!((summary.inf_max.expect("inf max") - 3.5).abs() < 1e-12);

    let zero_exp = compute_summary(
        &three_norm,
        Some(&qnorm),
        Some(&inf_norm),
        MetricKind::Butteraugli,
        0,
    );
    assert!(zero_exp.qnorm_pooled.is_none());

    let negative_override = [-5.0, 10.0, 25.0];
    let fallback = compute_summary(&negative_override, None, None, MetricKind::Butteraugli, 5);
    assert!((fallback.pooled_score - 10.0).abs() < 1e-12);
}

#[test]
fn analyze_rejects_empty_and_all_nan_series() {
    assert!(analyze(&[], None, None, MetricKind::Ssimu2, 0, 3.5).is_err());
    assert!(analyze(&[f64::NAN, f64::INFINITY], None, None, MetricKind::Ssimu2, 0, 3.5).is_err());
}

#[test]
fn scene_shifts_detect_step_and_ignore_isolated_spike() {
    let mut series = vec![80.0; 240];
    for (frame, value) in series.iter_mut().enumerate() {
        let ripple = ((frame % 5) as f64 - 2.0) * 0.08;
        let level = if frame >= 120 { 85.0 } else { 80.0 };
        *value = level + ripple;
    }

    series[50] = 60.0;
    series[190] = 98.0;

    let shifts = detect_scene_shifts(&series, MetricKind::Ssimu2);
    assert_eq!(shifts.len(), 1);
    assert!(shifts[0].frame.abs_diff(120) <= 2);
    assert!((shifts[0].delta - 5.0).abs() < 0.5);
    assert_eq!(shifts[0].unit, ShiftUnit::Score);
}

#[test]
fn cvvdp_smooth_drift_has_no_shifts_but_slope_break_is_detected() {
    let mut smooth = Vec::with_capacity(240);
    for frame in 0..240 {
        smooth.push(9.5 - 0.002 * frame as f64);
    }

    let smooth_report = analyze(&smooth, None, None, MetricKind::Cvvdp, 0, 3.5).expect("valid cvvdp");
    assert_eq!(smooth_report.anomaly_signal, AnomalySignalKind::JodDelta);
    assert!(smooth_report.scene_shifts.is_empty());

    let mut broken = Vec::with_capacity(240);
    let mut current = 9.5;
    for frame in 0..240 {
        if frame > 0 {
            let slope = if frame < 120 { -0.002 } else { -0.025 };
            current += slope;
        }
        broken.push(current);
    }

    let broken_report = analyze(&broken, None, None, MetricKind::Cvvdp, 0, 3.5).expect("valid cvvdp");
    assert_eq!(broken_report.scene_shifts.len(), 1);
    assert!(broken_report.scene_shifts[0].frame.abs_diff(120) <= 2);
    assert_eq!(broken_report.scene_shifts[0].unit, ShiftUnit::JodPerFrame);
}

#[test]
fn decimator_preserves_extrema_and_nan_gaps_on_100k_frames() {
    let frame_count = 100_000usize;
    let mut values = vec![80.0; frame_count];

    values[12_345] = 42.0;
    values[67_890] = 99.5;
    for item in &mut values[50_000..50_020] {
        *item = f64::NAN;
    }

    let decimated = decimate_series(&values, 0, frame_count - 1, 4_000);
    assert_eq!(decimated.len() % 2, 0);

    let mut found_min = false;
    let mut found_max = false;
    let mut found_nan_in_gap = false;
    let mut prev_x = -1.0;

    let (pairs, _) = decimated.as_chunks::<2>();
    for pair in pairs {
        let x = pair[0];
        let y = pair[1];
        assert!(x >= prev_x);
        prev_x = x;

        if (x - 12_345.0).abs() < 1e-9 && (y - 42.0).abs() < 1e-9 {
            found_min = true;
        }
        if (x - 67_890.0).abs() < 1e-9 && (y - 99.5).abs() < 1e-9 {
            found_max = true;
        }
        if (50_000.0..50_020.0).contains(&x) && y.is_nan() {
            found_nan_in_gap = true;
        }
    }

    assert!(found_min);
    assert!(found_max);
    assert!(found_nan_in_gap);

    let passthrough = decimate_series(&values, 100, 109, 100);
    assert_eq!(passthrough.len(), 20);
    assert_eq!(passthrough[0], 100.0);
    assert_eq!(passthrough[18], 109.0);
}

#[test]
fn decimate_with_skips_omits_skipped_and_keeps_nan_in_non_decimated_window() {
    let values = [80.0, 35.0, f64::NAN, 81.0, 99.5, 82.0];
    let result = decimate_series_with_skips(&values, 0, 5, 100, &[4, 1, 1]);

    assert_eq!(result.len(), 8);
    assert_eq!(result[0], 0.0);
    assert_eq!(result[1], 80.0);
    assert_eq!(result[2], 2.0);
    assert!(result[3].is_nan());
    assert_eq!(result[4], 3.0);
    assert_eq!(result[5], 81.0);
    assert_eq!(result[6], 5.0);
    assert_eq!(result[7], 82.0);
}

#[test]
fn decimate_with_skips_excludes_outlier_spikes_and_preserves_nan_gaps() {
    let frame_count = 12_000usize;
    let mut values = Vec::with_capacity(frame_count);
    for frame in 0..frame_count {
        values.push(80.0 + (frame as f64 * 0.01).sin());
    }

    values[3000] = 35.0;
    values[6000] = 99.5;
    for item in &mut values[9000..9200] {
        *item = f64::NAN;
    }

    let decimated = decimate_series_with_skips(&values, 0, frame_count - 1, 1000, &[6000, 3000, 6000]);
    assert_eq!(decimated.len() % 2, 0);
    assert!(!decimated.is_empty());

    let mut saw_nan_in_gap = false;
    let mut prev_x = -1.0;

    let (pairs, _) = decimated.as_chunks::<2>();
    for pair in pairs {
        let x = pair[0];
        let y = pair[1];
        assert!(x >= prev_x);
        prev_x = x;

        if y.is_nan() {
            assert!((9000.0..9200.0).contains(&x));
            saw_nan_in_gap = true;
        } else {
            assert!(
                (78.9..=81.1).contains(&y),
                "unexpected finite value {y} at frame {x}"
            );
        }
    }

    assert!(saw_nan_in_gap);
}

#[test]
fn decimate_with_skips_returns_empty_for_all_skipped_windows() {
    let small = [80.0, 81.0, 82.0, 83.0];
    let small_skips = [3, 0, 2, 1];
    assert!(decimate_series_with_skips(&small, 0, 3, 100, &small_skips).is_empty());

    let large = vec![80.0; 5000];
    let large_skips: Vec<u32> = (0..5000).collect();
    assert!(decimate_series_with_skips(&large, 0, 4999, 1000, &large_skips).is_empty());
}

#[test]
fn decimate_with_skips_emits_no_nan_for_contiguous_skipped_buckets() {
    let frame_count = 12_000usize;
    let mut values = Vec::with_capacity(frame_count);
    for frame in 0..frame_count {
        values.push(80.0 + (frame as f64 * 0.01).sin());
    }

    let skip_frames: Vec<u32> = (4000..4200).collect();
    let decimated = decimate_series_with_skips(&values, 0, frame_count - 1, 1000, &skip_frames);
    assert!(!decimated.is_empty());

    let (pairs, _) = decimated.as_chunks::<2>();
    for pair in pairs {
        let frame = pair[0];
        let value = pair[1];
        assert!(!value.is_nan(), "unexpected NaN at frame {frame}");
        assert!(!(4000.0..4200.0).contains(&frame));
    }
}
