use crate::analytics::analyze;
use crate::outliers::{detect_outliers, rolling_median};
use crate::types::{MetricKind, OutlierKind};

#[test]
fn ssimu2_split_mad_detects_one_frame_dips_and_good_spikes() {
    let mut series = Vec::with_capacity(200);
    for frame in 0..200 {
        let ripple = ((frame % 7) as f64 - 3.0) * 0.1;
        series.push(82.0 + ripple);
    }

    series[45] = 72.0;
    series[130] = 92.0;

    let baseline = rolling_median(&series, 15);
    let result = detect_outliers(&series, &series, &baseline, MetricKind::Ssimu2, 3.5);

    assert_eq!(result.bad_outlier_count, 1);
    assert_eq!(result.good_outlier_count, 1);

    let bad = result
        .outliers
        .iter()
        .find(|point| point.frame == 45)
        .expect("bad dip at frame 45");
    assert_eq!(bad.kind, OutlierKind::Bad);
    assert!((bad.value - 72.0).abs() < 1e-12);
    assert!(bad.robust_z <= -3.5);

    let good = result
        .outliers
        .iter()
        .find(|point| point.frame == 130)
        .expect("good spike at frame 130");
    assert_eq!(good.kind, OutlierKind::Good);
    assert!(good.robust_z >= 4.0);
}

#[test]
fn butteraugli_right_skewed_series_detects_bad_high_spikes() {
    let mut series = Vec::with_capacity(200);
    for frame in 0..200 {
        let skew = if frame % 4 == 0 { 0.04 } else { -0.01 };
        series.push(0.85 + skew);
    }

    series[90] = 2.4;
    series[91] = 2.6;

    let baseline = rolling_median(&series, 15);
    let result = detect_outliers(&series, &series, &baseline, MetricKind::Butteraugli, 3.5);

    assert!(result.bad_outlier_count >= 2);
    assert!(
        result
            .outliers
            .iter()
            .any(|point| point.frame == 90 && point.kind == OutlierKind::Bad)
    );
    assert!(
        result
            .outliers
            .iter()
            .any(|point| point.frame == 91 && point.kind == OutlierKind::Bad)
    );

    let top_span = &result.worst_spans[0];
    assert_eq!(top_span.start_frame, 90);
    assert_eq!(top_span.end_frame, 91);
    assert_eq!(top_span.peak_frame, 91);
    assert!((top_span.peak_value - 2.6).abs() < 1e-12);
}

#[test]
fn constant_and_plateau_clips_produce_zero_false_outliers() {
    let constant = vec![90.0; 200];
    let base_const = rolling_median(&constant, 15);
    let res_const = detect_outliers(&constant, &constant, &base_const, MetricKind::Ssimu2, 3.5);
    assert_eq!(res_const.bad_outlier_count, 0);
    assert_eq!(res_const.good_outlier_count, 0);
    assert!(res_const.outliers.is_empty());
    assert!(res_const.worst_spans.is_empty());

    let mut plateau = vec![85.0; 240];
    for frame in (0..240).step_by(30) {
        plateau[frame] = 85.1;
    }

    let base_plat = rolling_median(&plateau, 15);
    let res_plat = detect_outliers(&plateau, &plateau, &base_plat, MetricKind::Ssimu2, 3.5);
    assert_eq!(res_plat.bad_outlier_count, 0);
    assert_eq!(res_plat.good_outlier_count, 0);
}

#[test]
fn cvvdp_cumulative_drift_has_zero_outliers_and_sharp_drop_preserves_chart_space() {
    let mut drift = Vec::with_capacity(200);
    for frame in 0..200 {
        drift.push(9.6 - 0.005 * frame as f64);
    }

    let drift_report = analyze(&drift, None, None, MetricKind::Cvvdp, 0, 3.5).expect("valid cvvdp");
    assert_eq!(drift_report.bad_outlier_count, 0);
    assert_eq!(drift_report.good_outlier_count, 0);

    let mut with_drop = drift.clone();
    for value in &mut with_drop[100..] {
        *value -= 0.12;
    }

    let drop_report = analyze(&with_drop, None, None, MetricKind::Cvvdp, 0, 3.5).expect("valid cvvdp");
    assert_eq!(drop_report.bad_outlier_count, 1);
    let outlier = &drop_report.outliers[0];
    assert_eq!(outlier.frame, 100);
    assert_eq!(outlier.kind, OutlierKind::Bad);
    assert!((outlier.value - with_drop[100]).abs() < 1e-12);
    assert!(drop_report.rolling_baseline[100] > 8.0);
    assert!((outlier.local_baseline - drop_report.rolling_baseline[100]).abs() < 1e-12);
    assert!(outlier.local_delta < -0.10);
}
