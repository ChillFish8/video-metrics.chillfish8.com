use crate::types::{MetricKind, OutlierAnalysis, OutlierKind, OutlierPoint, WorstSpan};

const MAD_SCALE: f64 = 1.4826;
const ROLLING_HALF_WINDOW: usize = 15;
const GOOD_OUTLIER_SIGMA: f64 = 4.0;
const MIN_SPLIT_SIDE_SAMPLES: usize = 8;
const MAX_RETURNED_OUTLIERS: usize = 500;
const MAX_WORST_SPANS: usize = 20;

pub(crate) fn median_in_place(values: &mut [f64]) -> f64 {
    let len = values.len();
    if len == 0 {
        return f64::NAN;
    }

    values.sort_unstable_by(f64::total_cmp);
    let mid = len / 2;

    if len % 2 == 1 {
        values[mid]
    } else {
        0.5 * (values[mid - 1] + values[mid])
    }
}

pub(crate) fn mad_of_residuals(residuals: &[f64]) -> f64 {
    let mut abs_values: Vec<f64> = residuals
        .iter()
        .copied()
        .filter(|value| value.is_finite())
        .map(f64::abs)
        .collect();

    if abs_values.is_empty() {
        return 0.0;
    }

    MAD_SCALE * median_in_place(&mut abs_values)
}

/// Computes an edge-clamped rolling median over `2 * half_window + 1` frames.
pub fn rolling_median(values: &[f64], half_window: usize) -> Vec<f64> {
    let len = values.len();
    if len == 0 {
        return Vec::new();
    }

    let mut output = vec![f64::NAN; len];
    let mut window = Vec::with_capacity(2 * half_window + 1);

    for (frame, &value) in values.iter().enumerate() {
        if !value.is_finite() {
            continue;
        }

        let start = frame.saturating_sub(half_window);
        let end = (frame + half_window + 1).min(len);
        window.clear();
        window.extend(values[start..end].iter().copied().filter(|val| val.is_finite()));
        output[frame] = median_in_place(&mut window);
    }

    output
}

/// Detects bad and good frame anomalies using asymmetric Split-MAD residuals.
pub fn detect_outliers(
    primary: &[f64],
    signal: &[f64],
    rolling_baseline: &[f64],
    metric: MetricKind,
    outlier_sigma: f64,
) -> OutlierAnalysis {
    let len = primary.len().min(signal.len()).min(rolling_baseline.len());
    if len == 0 {
        return empty_analysis();
    }

    let bad_threshold = if outlier_sigma.is_finite() && outlier_sigma > 0.0 {
        outlier_sigma
    } else {
        3.5
    };

    let signal_baseline = rolling_median(&signal[..len], ROLLING_HALF_WINDOW);
    let mut residuals = vec![f64::NAN; len];
    let mut abs_all = Vec::with_capacity(len);
    let mut abs_neg = Vec::new();
    let mut abs_pos = Vec::new();

    for frame in 0..len {
        if signal[frame].is_finite() && signal_baseline[frame].is_finite() {
            let residual = signal[frame] - signal_baseline[frame];
            residuals[frame] = residual;
            let abs_res = residual.abs();
            abs_all.push(abs_res);

            if residual < 0.0 {
                abs_neg.push(abs_res);
            } else if residual > 0.0 {
                abs_pos.push(abs_res);
            }
        }
    }

    if abs_all.is_empty() {
        return empty_analysis();
    }

    let mad_all = MAD_SCALE * median_in_place(&mut abs_all);
    let mad_neg = split_mad(&mut abs_neg, mad_all);
    let mad_pos = split_mad(&mut abs_pos, mad_all);

    let epsilon = metric.noise_floor();
    let scale_neg = mad_neg.max(epsilon);
    let scale_pos = mad_pos.max(epsilon);
    let quality_sign = metric.quality_sign();

    let mut bad_outlier_count = 0usize;
    let mut good_outlier_count = 0usize;
    let mut outliers = Vec::new();
    let mut z_scores = vec![0.0; len];
    let mut is_bad_outlier = vec![false; len];

    for frame in 0..len {
        let residual = residuals[frame];
        let plotted_value = primary[frame];

        if !residual.is_finite() || !plotted_value.is_finite() {
            continue;
        }

        let robust_z = if residual < 0.0 {
            residual / scale_neg
        } else if residual > 0.0 {
            residual / scale_pos
        } else {
            0.0
        };

        z_scores[frame] = robust_z;
        let signed_z = quality_sign * robust_z;

        let kind = if signed_z <= -bad_threshold {
            bad_outlier_count += 1;
            is_bad_outlier[frame] = true;
            Some(OutlierKind::Bad)
        } else if signed_z >= GOOD_OUTLIER_SIGMA {
            good_outlier_count += 1;
            Some(OutlierKind::Good)
        } else {
            None
        };

        if let Some(kind) = kind {
            outliers.push(OutlierPoint {
                frame,
                value: plotted_value,
                local_baseline: rolling_baseline[frame],
                local_delta: residual,
                robust_z,
                kind,
            });
        }
    }

    if outliers.len() > MAX_RETURNED_OUTLIERS {
        outliers.sort_by(|left, right| right.robust_z.abs().total_cmp(&left.robust_z.abs()));
        outliers.truncate(MAX_RETURNED_OUTLIERS);
        outliers.sort_by_key(|point| point.frame);
    }

    let worst_spans = collect_worst_spans(&primary[..len], &residuals, &z_scores, &is_bad_outlier, metric);

    OutlierAnalysis {
        bad_outlier_count,
        good_outlier_count,
        outliers,
        worst_spans,
    }
}

fn split_mad(side: &mut [f64], fallback: f64) -> f64 {
    if side.len() >= MIN_SPLIT_SIDE_SAMPLES {
        MAD_SCALE * median_in_place(side)
    } else {
        fallback
    }
}

fn empty_analysis() -> OutlierAnalysis {
    OutlierAnalysis {
        bad_outlier_count: 0,
        good_outlier_count: 0,
        outliers: Vec::new(),
        worst_spans: Vec::new(),
    }
}

fn collect_worst_spans(
    primary: &[f64],
    residuals: &[f64],
    z_scores: &[f64],
    is_bad_outlier: &[bool],
    metric: MetricKind,
) -> Vec<WorstSpan> {
    let mut finite_primary: Vec<f64> = primary.iter().copied().filter(|val| val.is_finite()).collect();
    if finite_primary.is_empty() {
        return Vec::new();
    }

    finite_primary.sort_unstable_by(f64::total_cmp);
    let last_idx = finite_primary.len() - 1;
    let p1 = finite_primary[((last_idx as f64) * 0.01).round() as usize];
    let p99 = finite_primary[((last_idx as f64) * 0.99).round() as usize];
    let lower_is_better = metric == MetricKind::Butteraugli;

    let mut spans = Vec::new();
    let mut frame = 0usize;

    while frame < primary.len() {
        if !is_span_member(primary[frame], is_bad_outlier[frame], p1, p99, lower_is_better) {
            frame += 1;
            continue;
        }

        let start_frame = frame;
        let mut peak_frame = frame;
        let mut peak_value = primary[frame];
        frame += 1;

        while frame < primary.len()
            && is_span_member(primary[frame], is_bad_outlier[frame], p1, p99, lower_is_better)
        {
            let value = primary[frame];
            let is_worse = if lower_is_better {
                value > peak_value
            } else {
                value < peak_value
            };

            if is_worse {
                peak_frame = frame;
                peak_value = value;
            }
            frame += 1;
        }

        let local_delta = if residuals[peak_frame].is_finite() {
            residuals[peak_frame]
        } else {
            0.0
        };

        spans.push(WorstSpan {
            start_frame,
            end_frame: frame - 1,
            peak_frame,
            peak_value,
            local_delta,
            robust_z: z_scores[peak_frame],
        });
    }

    spans.sort_by(|left, right| {
        if lower_is_better {
            right.peak_value.total_cmp(&left.peak_value)
        } else {
            left.peak_value.total_cmp(&right.peak_value)
        }
    });
    spans.truncate(MAX_WORST_SPANS);
    spans
}

fn is_span_member(value: f64, flagged_bad: bool, p1: f64, p99: f64, lower_is_better: bool) -> bool {
    value.is_finite() && (flagged_bad || if lower_is_better { value > p99 } else { value < p1 })
}
