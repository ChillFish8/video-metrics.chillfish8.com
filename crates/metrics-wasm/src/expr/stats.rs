use super::{AggregateKind, FormulaStats};

pub(super) fn reduce_aggregate(kind: AggregateKind, values: &[f64]) -> f64 {
    let mut finite: Vec<f64> = values.iter().copied().filter(|val| val.is_finite()).collect();
    if finite.is_empty() {
        return f64::NAN;
    }

    match kind {
        AggregateKind::Mean => finite.iter().sum::<f64>() / finite.len() as f64,
        AggregateKind::Std => {
            let mean = finite.iter().sum::<f64>() / finite.len() as f64;
            population_std(&finite, mean)
        },
        AggregateKind::MinAll => finite.iter().copied().reduce(f64::min).unwrap_or(f64::NAN),
        AggregateKind::MaxAll => finite.iter().copied().reduce(f64::max).unwrap_or(f64::NAN),
        AggregateKind::Median
        | AggregateKind::P1
        | AggregateKind::P5
        | AggregateKind::P95
        | AggregateKind::P99 => {
            finite.sort_unstable_by(f64::total_cmp);
            let q = match kind {
                AggregateKind::P1 => 0.01,
                AggregateKind::P5 => 0.05,
                AggregateKind::Median => 0.50,
                AggregateKind::P95 => 0.95,
                _ => 0.99,
            };
            nearest_rank_percentile(&finite, q)
        },
    }
}

pub(super) fn rescale_series(values: &[f64]) -> Vec<f64> {
    let mut min_val = f64::INFINITY;
    let mut max_val = f64::NEG_INFINITY;
    let mut has_finite = false;

    for &val in values {
        if val.is_finite() {
            has_finite = true;
            if val < min_val {
                min_val = val;
            }
            if val > max_val {
                max_val = val;
            }
        }
    }

    if !has_finite {
        return vec![f64::NAN; values.len()];
    }

    let span = max_val - min_val;
    let is_constant = span <= 1e-12;
    let half_min = min_val * 0.5;
    let half_span = max_val * 0.5 - half_min;

    let mut output = Vec::with_capacity(values.len());
    for &val in values {
        if !val.is_finite() {
            output.push(f64::NAN);
        } else if is_constant {
            output.push(0.5);
        } else if span.is_finite() {
            let scaled = ((val - min_val) / span).clamp(0.0, 1.0);
            let normalized = if scaled == 0.0 { 0.0 } else { scaled };
            output.push(normalized);
        } else {
            let scaled = ((val * 0.5 - half_min) / half_span).clamp(0.0, 1.0);
            let normalized = if scaled == 0.0 { 0.0 } else { scaled };
            output.push(normalized);
        }
    }

    output
}

pub(super) fn compute_formula_stats(values: &[f64]) -> FormulaStats {
    let frame_count = values.len();
    let mut finite: Vec<f64> = values.iter().copied().filter(|val| val.is_finite()).collect();
    let finite_count = finite.len();
    let missing_count = frame_count - finite_count;

    if finite_count == 0 {
        return empty_formula_stats(frame_count);
    }

    finite.sort_unstable_by(f64::total_cmp);

    let mean = finite.iter().sum::<f64>() / finite_count as f64;
    let std = population_std(&finite, mean);
    let min = finite[0];
    let max = finite[finite_count - 1];
    let p1 = nearest_rank_percentile(&finite, 0.01);
    let p5 = nearest_rank_percentile(&finite, 0.05);
    let median = nearest_rank_percentile(&finite, 0.50);
    let p95 = nearest_rank_percentile(&finite, 0.95);

    FormulaStats {
        frame_count,
        finite_count,
        missing_count,
        mean,
        std,
        min,
        max,
        p1,
        p5,
        median,
        p95,
    }
}

pub(super) fn empty_formula_stats(frame_count: usize) -> FormulaStats {
    FormulaStats {
        frame_count,
        finite_count: 0,
        missing_count: frame_count,
        mean: f64::NAN,
        std: 0.0,
        min: f64::NAN,
        max: f64::NAN,
        p1: f64::NAN,
        p5: f64::NAN,
        median: f64::NAN,
        p95: f64::NAN,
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
