use crate::types::{AnalyticsReportData, MetricKind, SummaryStats};

pub fn power_mean(values: &[f64], power: f64) -> Option<f64> {
    let _ = (values, power);
    None
}

pub fn compute_summary(
    primary: &[f64],
    qnorm: Option<&[f64]>,
    inf_norm: Option<&[f64]>,
    metric: MetricKind,
    qnorm_exp: u8,
) -> SummaryStats {
    let _ = (qnorm, inf_norm, metric, qnorm_exp);

    SummaryStats {
        frame_count: primary.len(),
        finite_count: 0,
        missing_count: primary.len(),
        pooled_score: f64::NAN,
        mean: f64::NAN,
        std: 0.0,
        min: f64::NAN,
        max: f64::NAN,
        p1: f64::NAN,
        p5: f64::NAN,
        p25: f64::NAN,
        median: f64::NAN,
        p75: f64::NAN,
        p95: f64::NAN,
        p99: f64::NAN,
        iqr: 0.0,
        mad: 0.0,
        tail_spread: 0.0,
        diff_std: 0.0,
        mean_abs_diff: 0.0,
        max_abs_diff: 0.0,
        window_std: 0.0,
        qnorm_pooled: None,
        inf_max: None,
    }
}

pub fn analyze(
    primary: &[f64],
    qnorm: Option<&[f64]>,
    inf_norm: Option<&[f64]>,
    metric: MetricKind,
    qnorm_exp: u8,
    outlier_sigma: f64,
) -> Result<AnalyticsReportData, String> {
    let _ = (primary, qnorm, inf_norm, metric, qnorm_exp, outlier_sigma);
    Err(String::from("not implemented"))
}
