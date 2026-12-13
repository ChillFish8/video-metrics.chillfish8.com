use crate::fft::{harmonic_power_share, unbiased_acf};
use crate::outliers::{mad_of_residuals, rolling_median};
use crate::types::{CadenceDetector, CadenceResult, MetricKind, SecondaryCadence, SecondaryDetector};

const DENSE_CANONICAL: &[usize] = &[4, 6, 8, 12, 16, 24, 32, 48, 64];
const SPARSE_CANONICAL: &[usize] = &[
    48, 60, 64, 72, 96, 100, 120, 125, 128, 150, 180, 200, 240, 250, 300,
];
const DENSE_MAX_PERIOD: usize = 64;
const SPARSE_MIN_PERIOD: usize = 48;
const SPARSE_MAX_PERIOD: usize = 300;

struct PhaseFold {
    profile: Vec<f64>,
    mean: f64,
    r2_adj: f64,
    f_stat: f64,
    amplitude: f64,
    peak_z: f64,
    peak_phase: usize,
    peak_mean: f64,
}

struct CadenceCandidate {
    period: usize,
    acf: f64,
    consistency: f64,
    fold: PhaseFold,
}

/// Detects dense mini-GOP / alt-ref cadences and sparse long-GOP keyframe pulses.
pub fn detect_cadence(signal: &[f64], metric: MetricKind) -> CadenceResult {
    let frame_count = signal.len();
    let finite_count = signal.iter().filter(|val| val.is_finite()).count();
    if frame_count < 32 || finite_count * 4 < frame_count * 3 {
        return no_cadence();
    }

    let epsilon = metric.noise_floor();
    let quality_sign = metric.quality_sign();
    let base_short = rolling_median(signal, 15);
    let base_med = rolling_median(signal, 31);
    let r_short = winsorized_residuals(signal, &base_short, epsilon, 5.0);
    let r_med = winsorized_residuals(signal, &base_med, epsilon, 5.0);

    let dense_winner = detect_dense(&r_short, &r_med, epsilon);
    let mut sparse_res = winsorized_residuals(signal, &base_short, epsilon, 12.0);
    let excluded = dense_winner.as_ref().map(|winner| winner.period);

    if let Some(winner) = &dense_winner {
        let period = winner.fold.profile.len();
        for (frame, value) in sparse_res.iter_mut().enumerate() {
            if value.is_finite() && period > 0 {
                *value -= winner.fold.profile[frame % period];
            }
        }
    }

    let sparse_winner = detect_sparse(&sparse_res, epsilon, excluded);

    if let Some(dense) = dense_winner {
        let residual = if dense.period <= 32 { &r_short } else { &r_med };
        let gop_share = harmonic_power_share(residual, dense.period);
        let r2_term = 0.5 * dense.fold.r2_adj.max(0.0).sqrt();
        let confidence = (r2_term + 0.3 * dense.consistency + 0.2 * dense.acf.max(0.0)).clamp(0.0, 1.0);
        let secondary = sparse_winner.map(|sparse| {
            let (worst_phase, best_phase) = extreme_phases(&sparse.fold.profile, quality_sign);
            SecondaryCadence {
                period: sparse.period,
                detector: SecondaryDetector::Sparse,
                r2_adj: sparse.fold.r2_adj,
                peak_z: sparse.fold.peak_z,
                amplitude: sparse.fold.amplitude,
                worst_phase,
                best_phase,
            }
        });
        let share_pct = gop_share * 100.0;
        let summary = match &secondary {
            Some(sec) => format!(
                "Detected {}-frame mini-GOP cadence (R2={:.2}, GOP share {share_pct:.0}%) with {}-frame keyframe pulse.",
                dense.period, dense.fold.r2_adj, sec.period
            ),
            None => format!(
                "Detected {}-frame mini-GOP cadence (R2={:.2}, GOP share {share_pct:.0}%).",
                dense.period, dense.fold.r2_adj
            ),
        };
        return build_result(
            CadenceDetector::Dense,
            dense,
            gop_share,
            confidence,
            quality_sign,
            secondary,
            summary,
        );
    }

    if let Some(sparse) = sparse_winner {
        let gop_share = harmonic_power_share(&sparse_res, sparse.period);
        let confidence = ((sparse.fold.peak_z / 10.0).min(1.0) * sparse.consistency).clamp(0.0, 1.0);
        let summary = format!(
            "Detected {}-frame sparse keyframe pulse (Z={:.1}, hit rate {:.0}%).",
            sparse.period,
            sparse.fold.peak_z,
            sparse.consistency * 100.0
        );
        return build_result(
            CadenceDetector::Sparse,
            sparse,
            gop_share,
            confidence,
            quality_sign,
            None,
            summary,
        );
    }

    no_cadence()
}

fn build_result(
    detector: CadenceDetector,
    winner: CadenceCandidate,
    gop_share: f64,
    confidence: f64,
    quality_sign: f64,
    secondary: Option<SecondaryCadence>,
    summary: String,
) -> CadenceResult {
    let (worst, best) = extreme_phases(&winner.fold.profile, quality_sign);
    CadenceResult {
        detected: true,
        detector,
        period: Some(winner.period),
        confidence,
        r2_adj: winner.fold.r2_adj,
        acf: winner.acf,
        peak_z: winner.fold.peak_z,
        amplitude: winner.fold.amplitude,
        gop_share,
        consistency: winner.consistency,
        worst_phase: Some(worst),
        best_phase: Some(best),
        phase_profile: winner.fold.profile,
        secondary,
        summary,
    }
}

fn no_cadence() -> CadenceResult {
    CadenceResult {
        detected: false,
        detector: CadenceDetector::None,
        period: None,
        confidence: 0.0,
        r2_adj: 0.0,
        acf: 0.0,
        peak_z: 0.0,
        amplitude: 0.0,
        gop_share: 0.0,
        consistency: 0.0,
        worst_phase: None,
        best_phase: None,
        phase_profile: Vec::new(),
        secondary: None,
        summary: String::from("No periodic cadence detected."),
    }
}

fn detect_dense(r_short: &[f64], r_med: &[f64], epsilon: f64) -> Option<CadenceCandidate> {
    let frame_count = r_short.len();
    let acf_short = unbiased_acf(r_short, 32usize.min(frame_count / 4));
    let acf_med = unbiased_acf(r_med, DENSE_MAX_PERIOD.min(frame_count / 4));
    if acf_short.is_empty() && acf_med.is_empty() {
        return None;
    }

    let sigma_short = mad_of_residuals(r_short).max(epsilon);
    let sigma_med = mad_of_residuals(r_med).max(epsilon);
    let mut periods: Vec<usize> = DENSE_CANONICAL
        .iter()
        .copied()
        .filter(|&period| frame_count >= 32.max(4 * period))
        .collect();
    periods.extend(top_acf_peaks(&acf_short, 2, 32, 16));
    periods.extend(top_acf_peaks(&acf_med, 33, DENSE_MAX_PERIOD, 12));
    periods.sort_unstable();
    periods.dedup();

    let eval_at = |period: usize| -> Option<CadenceCandidate> {
        let (res, acf_slice, sigma) = if period <= 32 {
            (r_short, &acf_short, sigma_short)
        } else {
            (r_med, &acf_med, sigma_med)
        };
        if frame_count < 32.max(4 * period) {
            return None;
        }
        let fold = fold_phase_stats(res, period, sigma, true)?;
        let acf = acf_slice.get(period).copied().unwrap_or(0.0);
        let consistency = compute_consistency(res, period, fold.mean);
        Some(CadenceCandidate {
            period,
            acf,
            consistency,
            fold,
        })
    };

    let mut kept = Vec::new();
    for period in periods {
        let Some(cand) = eval_at(period) else { continue };
        let significant = cand.fold.r2_adj >= 0.08
            && cand.fold.f_stat >= 4.0
            && cand.acf >= 0.15
            && cand.fold.amplitude >= 2.0 * epsilon
            && cand.consistency >= 0.30;
        if !significant {
            continue;
        }
        let sub_beats = [2usize, 3, 4].iter().any(|&div| {
            period % div == 0
                && period / div >= 2
                && eval_at(period / div).is_some_and(|sub| sub.fold.r2_adj >= 0.90 * cand.fold.r2_adj)
        });
        let half_repeats = period % 2 == 0
            && pearson_corr(&cand.fold.profile[..period / 2], &cand.fold.profile[period / 2..]) > 0.85;
        if !sub_beats && !half_repeats {
            kept.push(cand);
        }
    }

    let best_r2 = kept
        .iter()
        .map(|cand| cand.fold.r2_adj)
        .fold(f64::NEG_INFINITY, f64::max);
    kept.into_iter()
        .filter(|cand| cand.fold.r2_adj >= 0.90 * best_r2)
        .min_by_key(|cand| cand.period)
}

fn detect_sparse(residual: &[f64], epsilon: f64, excluded: Option<usize>) -> Option<CadenceCandidate> {
    let frame_count = residual.len();
    let max_lag = SPARSE_MAX_PERIOD.min(frame_count / 4);
    if max_lag < SPARSE_MIN_PERIOD {
        return None;
    }

    let acf = unbiased_acf(residual, max_lag);
    let sigma = mad_of_residuals(residual).max(epsilon);
    let mut periods: Vec<usize> = SPARSE_CANONICAL
        .iter()
        .copied()
        .filter(|&period| period <= max_lag && excluded != Some(period))
        .collect();
    for lag in top_acf_peaks(&acf, SPARSE_MIN_PERIOD, max_lag, 16) {
        if excluded != Some(lag) {
            periods.push(lag);
        }
    }
    periods.sort_unstable();
    periods.dedup();

    let eval_at = |period: usize| -> Option<CadenceCandidate> {
        if period < 24 || frame_count < 4 * period {
            return None;
        }
        let fold = fold_phase_stats(residual, period, sigma, false)?;
        let hit_rate = compute_hit_rate(residual, period, fold.peak_phase, fold.peak_mean, sigma);
        let acf_val = acf.get(period).copied().unwrap_or(0.0);
        Some(CadenceCandidate {
            period,
            acf: acf_val,
            consistency: hit_rate,
            fold,
        })
    };

    let mut best: Option<CadenceCandidate> = None;
    for period in periods {
        let Some(cand) = eval_at(period) else { continue };
        if cand.fold.peak_z < 4.0 || cand.fold.peak_mean.abs() < 2.0 * epsilon || cand.consistency < 0.70 {
            continue;
        }
        let sub_beats = [2usize, 3, 4].iter().any(|&div| {
            period % div == 0
                && period / div >= 24
                && eval_at(period / div)
                    .is_some_and(|sub| sub.consistency >= 0.70 && sub.fold.peak_z >= 0.85 * cand.fold.peak_z)
        });
        if sub_beats {
            continue;
        }
        let better = best.as_ref().is_none_or(|prev| {
            cand.fold.peak_z > prev.fold.peak_z
                || ((cand.fold.peak_z - prev.fold.peak_z).abs() <= 1e-12 && cand.period < prev.period)
        });
        if better {
            best = Some(cand);
        }
    }
    best
}

fn fold_phase_stats(residual: &[f64], period: usize, sigma: f64, require_full: bool) -> Option<PhaseFold> {
    let (profile, counts, total_sum, valid_count) = fold_profile(residual, 0, period, 0.0);
    if valid_count <= period || (require_full && counts.contains(&0)) {
        return None;
    }

    let mean = total_sum / valid_count as f64;
    let ss_total: f64 = residual
        .iter()
        .filter(|val| val.is_finite())
        .map(|&val| (val - mean).powi(2))
        .sum();
    if require_full && ss_total <= 1e-12 {
        return None;
    }

    let mut filled = profile;
    let (mut ss_between, mut min_phase, mut max_phase) = (0.0, f64::INFINITY, f64::NEG_INFINITY);
    let (mut peak_z, mut peak_phase, mut peak_mean) = (0.0f64, 0usize, 0.0);

    for (phase, &count) in counts.iter().enumerate() {
        if count == 0 {
            filled[phase] = mean;
            continue;
        }
        let phase_mean = filled[phase];
        let count_f = count as f64;
        ss_between += count_f * (phase_mean - mean).powi(2);
        min_phase = min_phase.min(phase_mean);
        max_phase = max_phase.max(phase_mean);
        let phase_z = phase_mean.abs() / (sigma / count_f.sqrt());
        if phase_z > peak_z {
            peak_z = phase_z;
            peak_phase = phase;
            peak_mean = phase_mean;
        }
    }

    let r2 = if ss_total > 1e-12 {
        (ss_between / ss_total).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let df_resid = (valid_count - period) as f64;
    let r2_adj = 1.0 - (1.0 - r2) * ((valid_count - 1) as f64 / df_resid);
    let f_stat = if 1.0 - r2 <= 1e-12 {
        f64::INFINITY
    } else {
        (r2 / (period - 1) as f64) / ((1.0 - r2) / df_resid)
    };
    let amplitude = (max_phase - min_phase).max(0.0);
    Some(PhaseFold {
        profile: filled,
        mean,
        r2_adj,
        f_stat,
        amplitude,
        peak_z,
        peak_phase,
        peak_mean,
    })
}

fn fold_profile(
    slice: &[f64],
    start_offset: usize,
    period: usize,
    fallback: f64,
) -> (Vec<f64>, Vec<usize>, f64, usize) {
    let mut sums = vec![0.0; period];
    let mut counts = vec![0usize; period];
    let (mut total_sum, mut valid_count) = (0.0, 0usize);

    for (offset, &value) in slice.iter().enumerate() {
        if value.is_finite() {
            let phase = (start_offset + offset) % period;
            sums[phase] += value;
            counts[phase] += 1;
            total_sum += value;
            valid_count += 1;
        }
    }
    let profile: Vec<f64> = (0..period)
        .map(|phase| {
            if counts[phase] > 0 {
                sums[phase] / counts[phase] as f64
            } else {
                fallback
            }
        })
        .collect();
    (profile, counts, total_sum, valid_count)
}

fn compute_hit_rate(residual: &[f64], period: usize, peak_phase: usize, peak_mean: f64, sigma: f64) -> f64 {
    let (mut total, mut hits, mut frame) = (0usize, 0usize, peak_phase);
    while frame < residual.len() {
        let value = residual[frame];
        if value.is_finite() {
            total += 1;
            let same_sign = (value > 0.0 && peak_mean > 0.0) || (value < 0.0 && peak_mean < 0.0);
            if same_sign && value.abs() >= 1.5 * sigma {
                hits += 1;
            }
        }
        frame += period;
    }
    if total > 0 {
        hits as f64 / total as f64
    } else {
        0.0
    }
}

fn winsorized_residuals(signal: &[f64], baseline: &[f64], epsilon: f64, multiplier: f64) -> Vec<f64> {
    let mut out: Vec<f64> = signal
        .iter()
        .zip(baseline.iter())
        .map(|(&sig, &base)| {
            if sig.is_finite() && base.is_finite() {
                sig - base
            } else {
                f64::NAN
            }
        })
        .collect();
    let bound = multiplier * mad_of_residuals(&out).max(epsilon);
    for value in &mut out {
        if value.is_finite() {
            *value = value.clamp(-bound, bound);
        }
    }
    out
}

fn top_acf_peaks(acf: &[f64], min_lag: usize, max_lag: usize, limit: usize) -> Vec<usize> {
    let upper = max_lag.min(acf.len().saturating_sub(1));
    let mut peaks = Vec::new();
    for lag in min_lag..=upper {
        let current = acf[lag];
        let next = acf.get(lag + 1).copied().unwrap_or(f64::NEG_INFINITY);
        if current > 0.0 && current >= acf[lag - 1] && current >= next {
            peaks.push((lag, current));
        }
    }
    peaks.sort_by(|left, right| right.1.total_cmp(&left.1));
    peaks.truncate(limit);
    peaks.into_iter().map(|(lag, _)| lag).collect()
}

fn compute_consistency(residual: &[f64], period: usize, global_mean: f64) -> f64 {
    let frame_count = residual.len();
    let segments = if frame_count >= 8 * period { 4 } else { 2 };
    let profiles: Vec<Vec<f64>> = (0..segments)
        .map(|seg| {
            let start = (seg * frame_count) / segments;
            let end = ((seg + 1) * frame_count) / segments;
            fold_profile(&residual[start..end], start, period, global_mean).0
        })
        .collect();
    let pairs = segments - 1;
    let corr_sum: f64 = (0..pairs)
        .map(|idx| pearson_corr(&profiles[idx], &profiles[idx + 1]))
        .sum();
    (corr_sum / pairs as f64).clamp(0.0, 1.0)
}

fn pearson_corr(left: &[f64], right: &[f64]) -> f64 {
    let len = left.len().min(right.len());
    if len < 2 {
        return 0.0;
    }
    let mean_left = left[..len].iter().sum::<f64>() / len as f64;
    let mean_right = right[..len].iter().sum::<f64>() / len as f64;
    let (mut num, mut den_left, mut den_right) = (0.0, 0.0, 0.0);
    for idx in 0..len {
        let dl = left[idx] - mean_left;
        let dr = right[idx] - mean_right;
        num += dl * dr;
        den_left += dl * dl;
        den_right += dr * dr;
    }
    let denom = (den_left * den_right).sqrt();
    if denom <= 1e-12 {
        0.0
    } else {
        (num / denom).clamp(-1.0, 1.0)
    }
}

fn extreme_phases(profile: &[f64], quality_sign: f64) -> (usize, usize) {
    let (mut worst, mut best) = ((0usize, f64::INFINITY), (0usize, f64::NEG_INFINITY));
    for (phase, &value) in profile.iter().enumerate() {
        let signed = quality_sign * value;
        if signed < worst.1 {
            worst = (phase, signed);
        }
        if signed > best.1 {
            best = (phase, signed);
        }
    }
    (worst.0, best.0)
}
