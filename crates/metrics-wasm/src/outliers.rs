use crate::types::{MetricKind, OutlierAnalysis};

pub fn rolling_median(values: &[f64], half_window: usize) -> Vec<f64> {
    let _ = half_window;
    vec![f64::NAN; values.len()]
}

pub fn detect_outliers(
    primary: &[f64],
    signal: &[f64],
    rolling_baseline: &[f64],
    metric: MetricKind,
    outlier_sigma: f64,
) -> OutlierAnalysis {
    let _ = (primary, signal, rolling_baseline, metric, outlier_sigma);

    OutlierAnalysis {
        bad_outlier_count: 0,
        good_outlier_count: 0,
        outliers: Vec::new(),
        worst_spans: Vec::new(),
    }
}
