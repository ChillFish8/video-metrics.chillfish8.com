/// Min-max-preserving viewport decimator returning interleaved `[frame, value]` pairs.
///
/// Preserves exact local extrema per bucket in chronological order and retains
/// `NaN` gap markers so charts with `connectNulls: false` keep visual breaks.
pub fn decimate_series(values: &[f64], start_frame: usize, end_frame: usize, max_points: usize) -> Vec<f64> {
    if values.is_empty() {
        return Vec::new();
    }

    let last_valid = values.len() - 1;
    let start = start_frame.min(last_valid);
    let end = end_frame.min(last_valid);

    if start > end {
        return Vec::new();
    }

    let point_limit = max_points.max(4);
    let visible_count = end - start + 1;

    if visible_count <= point_limit {
        let mut output = Vec::with_capacity(visible_count * 2);

        for (offset, &value) in values[start..=end].iter().enumerate() {
            output.push((start + offset) as f64);
            output.push(value);
        }

        return output;
    }

    let bucket_count = point_limit / 2;
    let mut output = Vec::with_capacity(point_limit * 2 + 16);
    let mut last_was_nan = false;

    for bucket in 0..bucket_count {
        let bucket_start = start + (bucket * visible_count) / bucket_count;
        let bucket_end = start + ((bucket + 1) * visible_count) / bucket_count;

        if bucket_start >= bucket_end {
            continue;
        }

        let summary = summarize_bucket(values, bucket_start, bucket_end);

        let Some((min_frame, min_val, max_frame, max_val)) = summary.extrema else {
            if !last_was_nan {
                let mid_frame = bucket_start + (bucket_end - bucket_start) / 2;
                output.push(mid_frame as f64);
                output.push(f64::NAN);
                last_was_nan = true;
            }
            continue;
        };

        let (first_frame, first_val, second_frame, second_val) = if min_frame <= max_frame {
            (min_frame, min_val, max_frame, max_val)
        } else {
            (max_frame, max_val, min_frame, min_val)
        };

        if let Some(nan_frame) = summary.first_nan
            && nan_frame < first_frame
            && !last_was_nan
        {
            output.push(nan_frame as f64);
            output.push(f64::NAN);
        }

        output.push(first_frame as f64);
        output.push(first_val);
        last_was_nan = false;

        if first_frame != second_frame {
            if let Some(mid_nan) = find_nan_between(values, first_frame, second_frame) {
                output.push(mid_nan as f64);
                output.push(f64::NAN);
            }

            output.push(second_frame as f64);
            output.push(second_val);
        }

        if let Some(nan_frame) = summary.last_nan
            && nan_frame > second_frame
        {
            output.push(nan_frame as f64);
            output.push(f64::NAN);
            last_was_nan = true;
        }
    }

    output
}

struct BucketSummary {
    extrema: Option<(usize, f64, usize, f64)>,
    first_nan: Option<usize>,
    last_nan: Option<usize>,
}

fn summarize_bucket(values: &[f64], bucket_start: usize, bucket_end: usize) -> BucketSummary {
    let mut min_frame = 0usize;
    let mut min_val = f64::INFINITY;
    let mut max_frame = 0usize;
    let mut max_val = f64::NEG_INFINITY;
    let mut has_finite = false;
    let mut first_nan = None;
    let mut last_nan = None;

    for (offset, &value) in values[bucket_start..bucket_end].iter().enumerate() {
        let frame = bucket_start + offset;

        if !value.is_finite() {
            if first_nan.is_none() {
                first_nan = Some(frame);
            }
            last_nan = Some(frame);
            continue;
        }

        if !has_finite {
            min_frame = frame;
            min_val = value;
            max_frame = frame;
            max_val = value;
            has_finite = true;
        } else {
            if value < min_val {
                min_frame = frame;
                min_val = value;
            }
            if value > max_val {
                max_frame = frame;
                max_val = value;
            }
        }
    }

    let extrema = if has_finite {
        Some((min_frame, min_val, max_frame, max_val))
    } else {
        None
    };

    BucketSummary {
        extrema,
        first_nan,
        last_nan,
    }
}

fn find_nan_between(values: &[f64], first_frame: usize, second_frame: usize) -> Option<usize> {
    if second_frame <= first_frame + 1 {
        return None;
    }

    for (offset, &value) in values[(first_frame + 1)..second_frame].iter().enumerate() {
        if !value.is_finite() {
            return Some(first_frame + 1 + offset);
        }
    }

    None
}
