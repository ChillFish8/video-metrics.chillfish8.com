use std::f64::consts::PI;

fn fft_in_place(real: &mut [f64], imag: &mut [f64], inverse: bool) {
    let len = real.len();
    let mut reversed = 0usize;

    for index in 1..len {
        let mut bit = len >> 1;
        while (reversed & bit) != 0 {
            reversed ^= bit;
            bit >>= 1;
        }
        reversed ^= bit;

        if index < reversed {
            real.swap(index, reversed);
            imag.swap(index, reversed);
        }
    }

    let angle_sign = if inverse { 1.0 } else { -1.0 };
    let mut stage_len = 2usize;

    while stage_len <= len {
        let half_stage = stage_len / 2;
        let base_angle = angle_sign * 2.0 * PI / stage_len as f64;
        let (step_im, step_re) = base_angle.sin_cos();

        for block_start in (0..len).step_by(stage_len) {
            let mut twiddle_re = 1.0;
            let mut twiddle_im = 0.0;

            for offset in 0..half_stage {
                let even = block_start + offset;
                let odd = even + half_stage;
                let odd_re = real[odd] * twiddle_re - imag[odd] * twiddle_im;
                let odd_im = real[odd] * twiddle_im + imag[odd] * twiddle_re;
                let even_re = real[even];
                let even_im = imag[even];

                real[even] = even_re + odd_re;
                imag[even] = even_im + odd_im;
                real[odd] = even_re - odd_re;
                imag[odd] = even_im - odd_im;

                let next_re = twiddle_re * step_re - twiddle_im * step_im;
                twiddle_im = twiddle_re * step_im + twiddle_im * step_re;
                twiddle_re = next_re;
            }
        }
        stage_len <<= 1;
    }

    if inverse {
        let scale = 1.0 / len as f64;
        for (re, im) in real.iter_mut().zip(imag.iter_mut()) {
            *re *= scale;
            *im *= scale;
        }
    }
}

/// Computes the unbiased mean-centered autocorrelation for lags `0..=max_lag`.
pub fn unbiased_acf(signal: &[f64], max_lag: usize) -> Vec<f64> {
    let frame_count = signal.len();
    if frame_count < 2 || max_lag == 0 {
        return Vec::new();
    }

    let (finite_count, sum) = signal
        .iter()
        .filter(|value| value.is_finite())
        .fold((0usize, 0.0), |(count, acc), &val| (count + 1, acc + val));

    if finite_count < 2 || finite_count * 4 < frame_count * 3 {
        return Vec::new();
    }

    let mean = sum / finite_count as f64;
    let fft_len = (2 * frame_count).next_power_of_two();
    let mut real = vec![0.0; fft_len];
    let mut imag = vec![0.0; fft_len];
    let mut zero_lag_sum = 0.0;

    for (index, &value) in signal.iter().enumerate() {
        if value.is_finite() {
            let centered = value - mean;
            real[index] = centered;
            zero_lag_sum += centered * centered;
        }
    }

    if !zero_lag_sum.is_finite() || zero_lag_sum <= 1e-12 {
        return Vec::new();
    }

    fft_in_place(&mut real, &mut imag, false);
    for (re, im) in real.iter_mut().zip(imag.iter_mut()) {
        *re = (*re) * (*re) + (*im) * (*im);
        *im = 0.0;
    }
    fft_in_place(&mut real, &mut imag, true);

    let limit = max_lag.min(frame_count - 1);
    let base_variance = zero_lag_sum / frame_count as f64;
    let mut acf = Vec::with_capacity(limit + 1);
    acf.push(1.0);

    for (lag, &corr) in real.iter().enumerate().take(limit + 1).skip(1) {
        let normalized = (corr / (frame_count - lag) as f64) / base_variance;
        acf.push(
            if normalized.is_finite() {
                normalized.clamp(-1.0, 1.0)
            } else {
                0.0
            },
        );
    }

    acf
}

/// Computes the fraction of non-DC spectral power concentrated at harmonics of `period`.
pub(crate) fn harmonic_power_share(residual: &[f64], period: usize) -> f64 {
    let window_len = 2 * period;
    if period < 2 || residual.len() < window_len {
        return 0.0;
    }

    let total_windows = residual.len() / window_len;
    let step = (total_windows / 128).max(1);
    let trig: Vec<(f64, f64)> = (0..window_len)
        .map(|idx| (2.0 * PI * idx as f64 / window_len as f64).sin_cos())
        .collect();

    let mut centered = vec![0.0; window_len];
    let mut harmonic_power = 0.0;
    let mut total_power = 0.0;

    for win_idx in (0..total_windows).step_by(step) {
        let slice = &residual[(win_idx * window_len)..((win_idx + 1) * window_len)];
        let (finite, sum) = slice
            .iter()
            .filter(|val| val.is_finite())
            .fold((0usize, 0.0), |(cnt, acc), &val| (cnt + 1, acc + val));
        if finite * 2 < window_len {
            continue;
        }

        let mean = sum / finite as f64;
        for (dst, &value) in centered.iter_mut().zip(slice.iter()) {
            *dst = if value.is_finite() { value - mean } else { 0.0 };
        }

        for bin in 1..=period {
            let mut re = 0.0;
            let mut im = 0.0;
            for (sample_idx, &sample) in centered.iter().enumerate() {
                let (sin_v, cos_v) = trig[(bin * sample_idx) % window_len];
                re += sample * cos_v;
                im -= sample * sin_v;
            }

            let weight = if bin == period { 1.0 } else { 2.0 };
            let power = weight * (re * re + im * im);
            total_power += power;
            if bin % 2 == 0 {
                harmonic_power += power;
            }
        }
    }

    if total_power <= 1e-12 {
        0.0
    } else {
        (harmonic_power / total_power).clamp(0.0, 1.0)
    }
}
