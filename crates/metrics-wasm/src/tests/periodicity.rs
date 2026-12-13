use crate::fft::unbiased_acf;
use crate::periodicity::detect_cadence;
use crate::types::{CadenceDetector, MetricKind, SecondaryDetector};

fn pseudo_noise(seed: u64, count: usize, amplitude: f64) -> Vec<f64> {
    let mut state = seed;
    let mut out = Vec::with_capacity(count);

    for _ in 0..count {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        let bits = (state >> 11) as f64 / ((1u64 << 53) as f64);
        out.push((bits * 2.0 - 1.0) * amplitude);
    }

    out
}

fn build_mini_gop_series(
    frame_count: usize,
    period: usize,
    worst_phase: usize,
    best_phase: usize,
) -> Vec<f64> {
    let noise = pseudo_noise(42 + period as u64, frame_count, 0.25);
    let mut series = Vec::with_capacity(frame_count);

    for (frame, &noise_val) in noise.iter().enumerate() {
        let drift = 80.0 + 3.0 * (frame as f64 / frame_count as f64) + 1.5 * ((frame as f64) / 90.0).sin();
        let phase = frame % period;
        let pulse = if phase == best_phase {
            2.4
        } else if phase == worst_phase {
            -2.2
        } else {
            let ramp = ((phase as f64) / (period as f64) - 0.5) * 0.9;
            -ramp
        };
        series.push(drift + pulse + noise_val);
    }

    series[frame_count / 3] -= 12.0;
    series[(2 * frame_count) / 3] -= 10.0;
    series
}

#[test]
fn unbiased_acf_handles_periodic_signal_and_guards() {
    let mut cosine = Vec::with_capacity(256);
    for frame in 0..256 {
        let angle = 2.0 * std::f64::consts::PI * (frame as f64) / 16.0;
        cosine.push(angle.cos());
    }

    let acf = unbiased_acf(&cosine, 32);
    assert_eq!(acf.len(), 33);
    assert!((acf[0] - 1.0).abs() < 1e-12);
    assert!(acf[16] > 0.95);
    assert!(acf[8] < -0.95);

    let constant = vec![5.0; 64];
    assert!(unbiased_acf(&constant, 16).is_empty());

    let mut mostly_nan = vec![1.0; 64];
    for item in &mut mostly_nan[..20] {
        *item = f64::NAN;
    }
    assert!(unbiased_acf(&mostly_nan, 16).is_empty());
}

#[test]
fn detects_exact_fundamental_mini_gop_periods() {
    for &period in &[8usize, 16, 24, 32, 64] {
        let frame_count = (period * 16).max(320);
        let best_phase = 0;
        let worst_phase = period / 2;
        let series = build_mini_gop_series(frame_count, period, worst_phase, best_phase);

        let result = detect_cadence(&series, MetricKind::Ssimu2);
        assert!(result.detected, "expected detection for period {period}");
        assert_eq!(result.detector, CadenceDetector::Dense);
        assert_eq!(result.period, Some(period), "wrong period for true {period}");
        assert_eq!(result.best_phase, Some(best_phase));
        assert_eq!(result.worst_phase, Some(worst_phase));
        assert!(
            result.gop_share > 0.35,
            "expected non-zero gop_share for {period}"
        );
    }
}

#[test]
fn detects_secondary_sparse_keyframe_pulse_alongside_mini_gop() {
    let frame_count = 1_200usize;
    let mut series = build_mini_gop_series(frame_count, 16, 8, 0);

    for frame in (12..frame_count).step_by(240) {
        series[frame] += 7.5;
    }

    let result = detect_cadence(&series, MetricKind::Ssimu2);
    assert!(result.detected);
    assert_eq!(result.detector, CadenceDetector::Dense);
    assert_eq!(result.period, Some(16));

    let secondary = result
        .secondary
        .expect("expected 240-frame sparse secondary cadence");
    assert_eq!(secondary.detector, SecondaryDetector::Sparse);
    assert_eq!(secondary.period, 240);
    assert_eq!(secondary.best_phase, 12);
}

#[test]
fn detects_standalone_sparse_keyframe_pulse() {
    let frame_count = 1_200usize;
    let noise = pseudo_noise(999, frame_count, 0.35);
    let mut series = Vec::with_capacity(frame_count);

    for (frame, &noise_val) in noise.iter().enumerate() {
        let keyframe_boost = if frame % 240 == 5 { 6.0 } else { 0.0 };
        series.push(84.0 + noise_val + keyframe_boost);
    }

    let result = detect_cadence(&series, MetricKind::Ssimu2);
    assert!(result.detected);
    assert_eq!(result.detector, CadenceDetector::Sparse);
    assert_eq!(result.period, Some(240));
    assert_eq!(result.best_phase, Some(5));
}

#[test]
fn rejects_white_noise_ramp_scene_cuts_and_localized_burst() {
    let noise_series: Vec<f64> = pseudo_noise(12345, 512, 1.5)
        .into_iter()
        .map(|val| 80.0 + val)
        .collect();
    assert!(!detect_cadence(&noise_series, MetricKind::Ssimu2).detected);

    let ramp: Vec<f64> = (0..512).map(|frame| 70.0 + 0.05 * frame as f64).collect();
    assert!(!detect_cadence(&ramp, MetricKind::Ssimu2).detected);

    let mut cuts = vec![80.0; 512];
    for (frame, value) in cuts.iter_mut().enumerate() {
        *value = match frame {
            0..=73 => 75.0,
            74..=211 => 86.0,
            212..=347 => 78.0,
            _ => 89.0,
        };
    }
    assert!(!detect_cadence(&cuts, MetricKind::Ssimu2).detected);

    let mut localized = pseudo_noise(777, 512, 0.4)
        .into_iter()
        .map(|val| 82.0 + val)
        .collect::<Vec<f64>>();
    for (frame, value) in localized.iter_mut().enumerate().take(128) {
        if frame % 16 == 0 {
            *value += 4.0;
        }
    }
    assert!(!detect_cadence(&localized, MetricKind::Ssimu2).detected);
}
