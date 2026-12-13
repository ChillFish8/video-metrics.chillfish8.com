use crate::outliers::median_in_place;
use crate::types::{MetricKind, SceneShift, ShiftUnit};

const HALF_WINDOW: usize = 24;
const MIN_SIDE_FINITE: usize = 12;
const MAD_SCALE: f64 = 1.4826;
const MIN_STRENGTH: f64 = 4.0;
const MAX_SHIFTS: usize = 25;

struct CandidateShift {
    frame: usize,
    before_median: f64,
    after_median: f64,
    delta: f64,
    strength: f64,
}

/// Detects sustained step and scene transitions using two-sided sliding medians.
pub fn detect_scene_shifts(signal: &[f64], metric: MetricKind) -> Vec<SceneShift> {
    let len = signal.len();
    if len < 2 * HALF_WINDOW + 8 {
        return Vec::new();
    }

    let epsilon = metric.noise_floor();
    let min_step = min_step_for_metric(metric);
    let unit = unit_for_metric(metric);

    let mut strengths = vec![0.0; len];
    let mut candidates = Vec::new();
    let mut left_buf = Vec::with_capacity(HALF_WINDOW);
    let mut right_buf = Vec::with_capacity(HALF_WINDOW);
    let mut dev_buf = Vec::with_capacity(HALF_WINDOW);

    for frame in HALF_WINDOW..(len - HALF_WINDOW) {
        left_buf.clear();
        for &value in &signal[(frame - HALF_WINDOW)..frame] {
            if value.is_finite() {
                left_buf.push(value);
            }
        }

        right_buf.clear();
        for &value in &signal[frame..(frame + HALF_WINDOW)] {
            if value.is_finite() {
                right_buf.push(value);
            }
        }

        if left_buf.len() < MIN_SIDE_FINITE || right_buf.len() < MIN_SIDE_FINITE {
            continue;
        }

        let before_median = median_in_place(&mut left_buf);
        let after_median = median_in_place(&mut right_buf);

        let mad_left = slice_mad(&left_buf, before_median, &mut dev_buf);
        let mad_right = slice_mad(&right_buf, after_median, &mut dev_buf);
        let local_scale = mad_left.max(mad_right).max(epsilon);

        let delta = after_median - before_median;
        let strength = delta.abs() / local_scale;
        strengths[frame] = strength;

        if strength >= MIN_STRENGTH && delta.abs() >= min_step {
            candidates.push(CandidateShift {
                frame,
                before_median,
                after_median,
                delta,
                strength,
            });
        }
    }

    let mut shifts = Vec::new();

    for candidate in candidates {
        if is_local_maximum(&strengths, candidate.frame, candidate.strength) {
            shifts.push(SceneShift {
                frame: candidate.frame,
                before_median: candidate.before_median,
                after_median: candidate.after_median,
                delta: candidate.delta,
                strength: candidate.strength,
                unit,
            });
        }
    }

    if shifts.len() > MAX_SHIFTS {
        shifts.sort_by(|left, right| right.strength.total_cmp(&left.strength));
        shifts.truncate(MAX_SHIFTS);
        shifts.sort_by_key(|shift| shift.frame);
    }

    shifts
}

fn slice_mad(values: &[f64], median: f64, scratch: &mut Vec<f64>) -> f64 {
    scratch.clear();

    for &value in values {
        scratch.push((value - median).abs());
    }

    MAD_SCALE * median_in_place(scratch)
}

fn is_local_maximum(strengths: &[f64], frame: usize, strength: f64) -> bool {
    let start = frame.saturating_sub(HALF_WINDOW);
    let end = (frame + HALF_WINDOW + 1).min(strengths.len());

    for (index, &other) in strengths[start..end].iter().enumerate() {
        let other_frame = start + index;
        if other_frame != frame && other > strength + 1e-9 {
            return false;
        }
    }

    let mut left = frame;
    while left > start && (strengths[left - 1] - strength).abs() <= 1e-9 {
        left -= 1;
    }

    let mut right = frame;
    while right + 1 < end && (strengths[right + 1] - strength).abs() <= 1e-9 {
        right += 1;
    }

    frame == (left + right) / 2
}

fn min_step_for_metric(metric: MetricKind) -> f64 {
    match metric {
        MetricKind::Ssimu2 => 1.5,
        MetricKind::Butteraugli => 0.08,
        MetricKind::Cvvdp => 0.008,
    }
}

fn unit_for_metric(metric: MetricKind) -> ShiftUnit {
    match metric {
        MetricKind::Cvvdp => ShiftUnit::JodPerFrame,
        MetricKind::Ssimu2 | MetricKind::Butteraugli => ShiftUnit::Score,
    }
}
