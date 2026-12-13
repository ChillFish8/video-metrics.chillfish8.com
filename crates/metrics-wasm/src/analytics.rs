use crate::changepoints::detect_scene_shifts;
use crate::outliers::{detect_outliers, median_in_place, rolling_median};
use crate::periodicity::detect_cadence;
use crate::types::{AnalyticsReportData, AnomalySignalKind, MetricKind, SummaryStats};

const MAD_SCALE: f64 = 1.4826;
const ROLLING_HALF_WINDOW: usize = 15;
const WINDOW_STD_CHUNK: usize = 32;

/// Computes the generalized power mean `(sum(v^power) / n)^(1 / power)` over finite values.
///
/// Returns `None` when no finite values exist, `power` is non-positive or non-finite,
/// or any finite input is negative.
pub fn power_mean(values: &[f64], power: f64) -> Option<f64> {
    if !power.is_finite() || power <= 0.0 {
        return None;
    }

    let mut sum = 0.0;
    let mut count = 0usize;

    for &value in values {
        if !value.is_finite() {
            continue;
        }
        if value < 0.0 {
            return None;
        }
        sum += value.powf(power);
        count += 1;
    }

    if count == 0 {
        return None;
    }

    let result = (sum / count as f64).powf(1.0 / power);
    result.is_finite().then_some(result)
}

/// Computes descriptive statistics, metric-aware pooled headline score, and temporal jitter.
pub fn compute_summary(
    primary: &[f64],
    qnorm: Option<&[f64]>,
    inf_norm: Option<&[f64]>,
    metric: MetricKind,
    qnorm_exp: u8,
) -> SummaryStats {
    let frame_count = primary.len();
    let mut finite_values: Vec<f64> = primary.iter().copied().filter(|val| val.is_finite()).collect();
    let finite_count = finite_values.len();
    let missing_count = frame_count - finite_count;

    if finite_count == 0 {
        return empty_summary(frame_count, missing_count);
    }

    finite_values.sort_unstable_by(f64::total_cmp);

    let mean = finite_values.iter().sum::<f64>() / finite_count as f64;
    let std = population_std(&finite_values, mean);
    let min = finite_values[0];
    let max = finite_values[finite_count - 1];
    let p1 = nearest_rank_percentile(&finite_values, 0.01);
    let p5 = nearest_rank_percentile(&finite_values, 0.05);
    let p25 = nearest_rank_percentile(&finite_values, 0.25);
    let median = nearest_rank_percentile(&finite_values, 0.50);
    let p75 = nearest_rank_percentile(&finite_values, 0.75);
    let p95 = nearest_rank_percentile(&finite_values, 0.95);
    let p99 = nearest_rank_percentile(&finite_values, 0.99);

    let iqr = p75 - p25;
    let mut abs_devs: Vec<f64> = finite_values.iter().map(|&val| (val - median).abs()).collect();
    let mad = MAD_SCALE * median_in_place(&mut abs_devs);

    let tail_spread = match metric {
        MetricKind::Butteraugli => p99 - mean,
        MetricKind::Ssimu2 | MetricKind::Cvvdp => mean - p1,
    };

    let pooled_score = match metric {
        MetricKind::Ssimu2 => mean,
        MetricKind::Cvvdp => primary
            .iter()
            .rev()
            .copied()
            .find(|val| val.is_finite())
            .unwrap_or(mean),
        MetricKind::Butteraugli => power_mean(primary, 3.0).unwrap_or(mean),
    };

    let (diff_std, mean_abs_diff, max_abs_diff) = compute_temporal_jitter(primary);
    let window_std = compute_window_std(primary, std);

    let qnorm_pooled = if metric == MetricKind::Butteraugli && qnorm_exp > 0 {
        qnorm.and_then(|slice| power_mean(slice, f64::from(qnorm_exp)))
    } else {
        None
    };

    let inf_max = if metric == MetricKind::Butteraugli {
        inf_norm.and_then(|slice| {
            slice
                .iter()
                .copied()
                .filter(|val| val.is_finite())
                .reduce(f64::max)
        })
    } else {
        None
    };

    SummaryStats {
        frame_count,
        finite_count,
        missing_count,
        pooled_score,
        mean,
        std,
        min,
        max,
        p1,
        p5,
        p25,
        median,
        p75,
        p95,
        p99,
        iqr,
        mad,
        tail_spread,
        diff_std,
        mean_abs_diff,
        max_abs_diff,
        window_std,
        qnorm_pooled,
        inf_max,
    }
}

/// Runs the full video-aware analytics pipeline for a metric series.
pub fn analyze(
    primary: &[f64],
    qnorm: Option<&[f64]>,
    inf_norm: Option<&[f64]>,
    metric: MetricKind,
    qnorm_exp: u8,
    outlier_sigma: f64,
) -> Result<AnalyticsReportData, String> {
    if primary.is_empty() {
        return Err(String::from("series cannot be empty"));
    }

    if !primary.iter().any(|val| val.is_finite()) {
        return Err(String::from("series contains no finite values"));
    }

    let summary = compute_summary(primary, qnorm, inf_norm, metric, qnorm_exp);
    let rolling_baseline = rolling_median(primary, ROLLING_HALF_WINDOW);

    let (anomaly_signal, detection_signal) = match metric {
        MetricKind::Cvvdp => (AnomalySignalKind::JodDelta, first_difference(primary)),
        MetricKind::Ssimu2 | MetricKind::Butteraugli => (AnomalySignalKind::Frame, primary.to_vec()),
    };

    let outlier_analysis = detect_outliers(
        primary,
        &detection_signal,
        &rolling_baseline,
        metric,
        outlier_sigma,
    );
    let cadence = detect_cadence(&detection_signal, metric);
    let scene_shifts = detect_scene_shifts(&detection_signal, metric);

    Ok(AnalyticsReportData {
        metric,
        anomaly_signal,
        summary,
        rolling_baseline,
        bad_outlier_count: outlier_analysis.bad_outlier_count,
        good_outlier_count: outlier_analysis.good_outlier_count,
        outliers: outlier_analysis.outliers,
        worst_spans: outlier_analysis.worst_spans,
        cadence,
        scene_shifts,
    })
}

fn empty_summary(frame_count: usize, missing_count: usize) -> SummaryStats {
    SummaryStats {
        frame_count,
        finite_count: 0,
        missing_count,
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

fn nearest_rank_percentile(sorted: &[f64], percentile: f64) -> f64 {
    let last_idx = sorted.len() - 1;
    let index = ((last_idx as f64) * percentile).round() as usize;
    sorted[index.min(last_idx)]
}

fn population_std(values: &[f64], mean: f64) -> f64 {
    if values.len() < 2 {
        return 0.0;
    }

    let variance_sum: f64 = values
        .iter()
        .map(|&val| {
            let diff = val - mean;
            diff * diff
        })
        .sum();
    (variance_sum / values.len() as f64).sqrt()
}

fn compute_temporal_jitter(primary: &[f64]) -> (f64, f64, f64) {
    let mut diffs = Vec::new();
    let mut abs_sum = 0.0;
    let mut max_abs = 0.0f64;

    for pair in primary.windows(2) {
        if pair[0].is_finite() && pair[1].is_finite() {
            let diff = pair[1] - pair[0];
            let abs_diff = diff.abs();
            diffs.push(diff);
            abs_sum += abs_diff;
            max_abs = max_abs.max(abs_diff);
        }
    }

    if diffs.len() < 2 {
        return (0.0, 0.0, 0.0);
    }

    let count = diffs.len() as f64;
    let diff_mean = diffs.iter().sum::<f64>() / count;
    let diff_std = population_std(&diffs, diff_mean);
    (diff_std, abs_sum / count, max_abs)
}

fn compute_window_std(primary: &[f64], fallback_std: f64) -> f64 {
    if primary.len() < WINDOW_STD_CHUNK {
        return fallback_std;
    }

    let mut chunk_vals = Vec::with_capacity(WINDOW_STD_CHUNK);
    let mut std_sum = 0.0;
    let mut chunk_count = 0usize;

    let (chunks, _) = primary.as_chunks::<WINDOW_STD_CHUNK>();
    for chunk in chunks {
        chunk_vals.clear();
        chunk_vals.extend(chunk.iter().copied().filter(|val| val.is_finite()));

        if chunk_vals.len() >= 2 {
            let mean = chunk_vals.iter().sum::<f64>() / chunk_vals.len() as f64;
            std_sum += population_std(&chunk_vals, mean);
            chunk_count += 1;
        }
    }

    if chunk_count == 0 {
        fallback_std
    } else {
        std_sum / chunk_count as f64
    }
}

fn first_difference(primary: &[f64]) -> Vec<f64> {
    let mut diff = vec![f64::NAN; primary.len()];

    for index in 1..primary.len() {
        if primary[index - 1].is_finite() && primary[index].is_finite() {
            diff[index] = primary[index] - primary[index - 1];
        }
    }

    diff
}
