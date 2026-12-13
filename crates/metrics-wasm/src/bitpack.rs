pub const PFOR_BLOCK_LEN: usize = 128;
pub const RICE_BLOCK_LEN: usize = 64;

const RICE_ALL_ZERO_K: u32 = 15;
const RICE_MAX_K: u32 = 14;
const RICE_ESCAPE_Q: u32 = 31;
const MAX_QUANTIZED_ABS: f64 = 1_000_000_000.0;

#[derive(Copy, Clone, Eq, PartialEq)]
pub enum Predictor {
    D1,
    Avg12,
}

#[derive(Copy, Clone, Eq, PartialEq)]
pub enum QuantDomain {
    Linear,
    Log1p,
}

/// Predicts the next quantized sample from the two preceding quantized samples.
pub fn predict_avg12(prev1: i32, prev2: i32) -> i32 {
    let sum = i64::from(prev1) + i64::from(prev2);
    (sum >> 1) as i32
}

pub fn zigzag_encode(value: i32) -> u32 {
    ((value << 1) ^ (value >> 31)) as u32
}

pub fn zigzag_decode(value: u32) -> i32 {
    ((value >> 1) as i32) ^ -((value & 1) as i32)
}

pub fn write_varint_u32(out: &mut Vec<u8>, mut value: u32) {
    while value >= 0x80 {
        out.push(((value as u8) & 0x7F) | 0x80);
        value >>= 7;
    }

    out.push(value as u8);
}

pub fn read_varint_u32(input: &[u8], cursor: &mut usize) -> Result<u32, String> {
    let mut result = 0u32;
    let mut shift = 0u32;

    loop {
        if *cursor >= input.len() {
            return Err(String::from("unexpected end of input while reading varint"));
        }

        let byte = input[*cursor];
        *cursor += 1;

        if shift == 28 && (byte & 0xF0) != 0 {
            return Err(String::from("varint u32 overflow"));
        }

        result |= u32::from(byte & 0x7F) << shift;

        if (byte & 0x80) == 0 {
            return Ok(result);
        }

        shift += 7;
        if shift > 28 {
            return Err(String::from("varint u32 exceeds maximum length"));
        }
    }
}

/// Encodes signed integer deltas into scalar PFOR128 blocks.
pub fn pack_pfor128_deltas(deltas: &[i32], out: &mut Vec<u8>) {
    let mut encoded = [0u32; PFOR_BLOCK_LEN];

    for chunk in deltas.chunks(PFOR_BLOCK_LEN) {
        let block_len = chunk.len();
        for (slot, &delta) in encoded.iter_mut().zip(chunk.iter()) {
            *slot = zigzag_encode(delta);
        }

        pack_pfor128_block(&encoded[..block_len], out);
    }
}

/// Decodes `count` signed integer deltas from scalar PFOR128 blocks.
pub fn unpack_pfor128_deltas(input: &[u8], cursor: &mut usize, count: usize) -> Result<Vec<i32>, String> {
    let mut out = Vec::with_capacity(count);
    let mut remaining = count;

    while remaining > 0 {
        let block_len = remaining.min(PFOR_BLOCK_LEN);
        let decoded = unpack_pfor128_block(input, cursor, block_len)?;

        for value in decoded {
            out.push(zigzag_decode(value));
        }

        remaining -= block_len;
    }

    Ok(out)
}

fn pack_pfor128_block(values: &[u32], out: &mut Vec<u8>) {
    let block_len = values.len();
    let max_value = values.iter().copied().max().unwrap_or(0);
    let max_bw = (32 - max_value.leading_zeros()) as usize;

    let (base_bw, exc_count) = select_best_bit_width(values, max_bw);

    out.push(base_bw as u8);
    out.push(exc_count as u8);
    pack_bits(values, base_bw, out);

    if exc_count == 0 {
        return;
    }

    let threshold = 1u64 << base_bw;
    let mut positions = Vec::with_capacity(exc_count);
    let mut highs = Vec::with_capacity(exc_count);

    for (index, &value) in values.iter().enumerate() {
        if u64::from(value) >= threshold {
            positions.push(index as u8);
            highs.push(value >> base_bw);
        }
    }

    let exc_high_bw = max_bw - base_bw;
    out.extend_from_slice(&positions);
    out.push(exc_high_bw as u8);
    pack_bits(&highs, exc_high_bw, out);

    debug_assert_eq!(positions.len(), exc_count);
    debug_assert!(block_len <= PFOR_BLOCK_LEN);
}

fn select_best_bit_width(values: &[u32], max_bw: usize) -> (usize, usize) {
    let block_len = values.len();
    let mut best_bw = max_bw;
    let mut best_exc = 0usize;
    let mut best_cost = usize::MAX;

    for base_bw in 0..=max_bw {
        let exc_count = if base_bw == 32 {
            0
        } else {
            let threshold = 1u64 << base_bw;
            values
                .iter()
                .filter(|&&value| u64::from(value) >= threshold)
                .count()
        };

        let low_bytes = (block_len * base_bw).div_ceil(8);
        let cost = if exc_count == 0 {
            2 + low_bytes
        } else {
            let high_bw = max_bw - base_bw;
            let high_bytes = (exc_count * high_bw).div_ceil(8);
            2 + low_bytes + exc_count + 1 + high_bytes
        };

        if cost < best_cost || (cost == best_cost && exc_count < best_exc) {
            best_cost = cost;
            best_bw = base_bw;
            best_exc = exc_count;
        }
    }

    (best_bw, best_exc)
}

fn unpack_pfor128_block(input: &[u8], cursor: &mut usize, block_len: usize) -> Result<Vec<u32>, String> {
    if *cursor + 2 > input.len() {
        return Err(String::from("truncated PFOR128 block header"));
    }

    let base_bw = usize::from(input[*cursor]);
    let exc_count = usize::from(input[*cursor + 1]);
    *cursor += 2;

    if base_bw > 32 {
        return Err(format!("invalid PFOR128 base bit-width: {base_bw}"));
    }

    if base_bw == 32 && exc_count > 0 {
        return Err(String::from(
            "PFOR128 block with base bit-width 32 cannot have exceptions",
        ));
    }

    if exc_count > block_len {
        return Err(format!(
            "PFOR128 exception count {exc_count} exceeds block length {block_len}"
        ));
    }

    let mut values = unpack_bits(input, cursor, block_len, base_bw)?;

    if exc_count == 0 {
        return Ok(values);
    }

    if *cursor + exc_count + 1 > input.len() {
        return Err(String::from("truncated PFOR128 exception table"));
    }

    let positions = &input[*cursor..*cursor + exc_count];
    *cursor += exc_count;

    let mut prev_pos: Option<usize> = None;
    for &pos_byte in positions {
        let pos = usize::from(pos_byte);
        if pos >= block_len {
            return Err(format!(
                "PFOR128 exception position {pos} out of bounds for block length {block_len}"
            ));
        }

        if let Some(prev) = prev_pos
            && pos <= prev
        {
            return Err(String::from(
                "PFOR128 exception positions must be strictly ascending",
            ));
        }

        prev_pos = Some(pos);
    }

    let exc_high_bw = usize::from(input[*cursor]);
    *cursor += 1;

    if exc_high_bw == 0 || base_bw + exc_high_bw > 32 {
        return Err(format!(
            "invalid PFOR128 exception high bit-width {exc_high_bw} for base {base_bw}"
        ));
    }

    let highs = unpack_bits(input, cursor, exc_count, exc_high_bw)?;
    for (&pos_byte, high) in positions.iter().zip(highs) {
        if high == 0 {
            return Err(String::from("non-canonical PFOR128 zero exception value"));
        }

        let pos = usize::from(pos_byte);
        values[pos] |= high << base_bw;
    }

    Ok(values)
}

fn pack_bits(values: &[u32], bit_width: usize, out: &mut Vec<u8>) {
    if bit_width == 0 || values.is_empty() {
        return;
    }

    let mask = bit_mask(bit_width);
    let mut accumulator = 0u64;
    let mut bits_in_acc = 0usize;

    for &value in values {
        accumulator |= (u64::from(value) & mask) << bits_in_acc;
        bits_in_acc += bit_width;

        while bits_in_acc >= 8 {
            out.push((accumulator & 0xFF) as u8);
            accumulator >>= 8;
            bits_in_acc -= 8;
        }
    }

    if bits_in_acc > 0 {
        out.push((accumulator & 0xFF) as u8);
    }
}

fn unpack_bits(input: &[u8], cursor: &mut usize, count: usize, bit_width: usize) -> Result<Vec<u32>, String> {
    if bit_width == 0 {
        return Ok(vec![0u32; count]);
    }

    let byte_len = (count * bit_width).div_ceil(8);
    if *cursor + byte_len > input.len() {
        return Err(String::from("truncated bitpacked stream"));
    }

    let bytes = &input[*cursor..*cursor + byte_len];
    *cursor += byte_len;

    let mask = bit_mask(bit_width);
    let mut out = Vec::with_capacity(count);
    let mut accumulator = 0u64;
    let mut bits_in_acc = 0usize;
    let mut byte_idx = 0usize;

    for _ in 0..count {
        while bits_in_acc < bit_width {
            accumulator |= u64::from(bytes[byte_idx]) << bits_in_acc;
            byte_idx += 1;
            bits_in_acc += 8;
        }

        out.push((accumulator & mask) as u32);
        accumulator >>= bit_width;
        bits_in_acc -= bit_width;
    }

    Ok(out)
}

fn bit_mask(bit_width: usize) -> u64 {
    if bit_width == 32 {
        u64::from(u32::MAX)
    } else {
        (1u64 << bit_width) - 1
    }
}

/// Encodes signed integer residuals into Block-64 Golomb-Rice blocks.
pub fn pack_rice64_deltas(residuals: &[i32], out: &mut Vec<u8>) {
    if residuals.is_empty() {
        return;
    }

    let mut writer = BitWriter::new(out);
    let mut encoded = [0u32; RICE_BLOCK_LEN];

    for chunk in residuals.chunks(RICE_BLOCK_LEN) {
        let block_len = chunk.len();
        let mut all_zero = true;

        for (slot, &residual) in encoded.iter_mut().zip(chunk.iter()) {
            let zigzag = zigzag_encode(residual);
            *slot = zigzag;
            if zigzag != 0 {
                all_zero = false;
            }
        }

        if all_zero {
            writer.write_bits(RICE_ALL_ZERO_K, 4);
            continue;
        }

        let values = &encoded[..block_len];
        let rice_k = select_best_rice_k(values);
        let rem_mask = (1u32 << rice_k) - 1;
        writer.write_bits(rice_k, 4);

        for &value in values {
            let quotient = value >> rice_k;
            if quotient >= RICE_ESCAPE_Q {
                writer.write_unary(RICE_ESCAPE_Q);
                writer.write_bits(value, 32);
            } else {
                writer.write_unary(quotient);
                writer.write_bits(value & rem_mask, rice_k);
            }
        }
    }

    writer.finish();
}

/// Decodes `count` signed integer residuals from Block-64 Golomb-Rice blocks.
pub fn unpack_rice64_deltas(input: &[u8], cursor: &mut usize, count: usize) -> Result<Vec<i32>, String> {
    if count == 0 {
        return Ok(Vec::new());
    }

    let mut reader = BitReader::new(input, *cursor);
    let mut out = Vec::with_capacity(count);
    let mut remaining = count;

    while remaining > 0 {
        let block_len = remaining.min(RICE_BLOCK_LEN);
        let rice_k = reader.read_bits(4)?;

        if rice_k == RICE_ALL_ZERO_K {
            out.resize(out.len() + block_len, 0);
            remaining -= block_len;
            continue;
        }

        for _ in 0..block_len {
            let quotient = reader.read_unary_bounded()?;
            let zigzag = if quotient == RICE_ESCAPE_Q {
                reader.read_bits(32)?
            } else {
                let remainder = reader.read_bits(rice_k)?;
                (quotient << rice_k) | remainder
            };
            out.push(zigzag_decode(zigzag));
        }

        remaining -= block_len;
    }

    reader.finish(cursor)?;
    Ok(out)
}

fn select_best_rice_k(values: &[u32]) -> u32 {
    let mut best_k = 0u32;
    let mut best_cost = usize::MAX;

    for rice_k in 0..=RICE_MAX_K {
        let mut cost = 0usize;
        for &value in values {
            let quotient = value >> rice_k;
            if quotient >= RICE_ESCAPE_Q {
                cost += (RICE_ESCAPE_Q as usize) + 1 + 32;
            } else {
                cost += (quotient as usize) + 1 + (rice_k as usize);
            }
        }

        if cost < best_cost {
            best_cost = cost;
            best_k = rice_k;
        }
    }

    best_k
}

struct BitWriter<'a> {
    out: &'a mut Vec<u8>,
    accumulator: u64,
    bits_in_acc: u32,
}

impl<'a> BitWriter<'a> {
    fn new(out: &'a mut Vec<u8>) -> Self {
        Self {
            out,
            accumulator: 0,
            bits_in_acc: 0,
        }
    }

    fn write_bits(&mut self, value: u32, count: u32) {
        if count == 0 {
            return;
        }

        self.accumulator |= u64::from(value) << self.bits_in_acc;
        self.bits_in_acc += count;

        while self.bits_in_acc >= 8 {
            self.out.push((self.accumulator & 0xFF) as u8);
            self.accumulator >>= 8;
            self.bits_in_acc -= 8;
        }
    }

    fn write_unary(&mut self, ones: u32) {
        let pattern = (1u32 << ones) - 1;
        self.write_bits(pattern, ones + 1);
    }

    fn finish(self) {
        if self.bits_in_acc > 0 {
            self.out.push((self.accumulator & 0xFF) as u8);
        }
    }
}

struct BitReader<'a> {
    input: &'a [u8],
    byte_pos: usize,
    accumulator: u64,
    bits_in_acc: u32,
}

impl<'a> BitReader<'a> {
    fn new(input: &'a [u8], start_cursor: usize) -> Self {
        Self {
            input,
            byte_pos: start_cursor,
            accumulator: 0,
            bits_in_acc: 0,
        }
    }

    fn refill(&mut self) {
        while self.bits_in_acc <= 56 && self.byte_pos < self.input.len() {
            let byte = u64::from(self.input[self.byte_pos]);
            self.accumulator |= byte << self.bits_in_acc;
            self.byte_pos += 1;
            self.bits_in_acc += 8;
        }
    }

    fn read_bits(&mut self, count: u32) -> Result<u32, String> {
        if count == 0 {
            return Ok(0);
        }

        if self.bits_in_acc < count {
            self.refill();
        }

        if self.bits_in_acc < count {
            return Err(String::from("truncated Rice bitstream"));
        }

        let mask = bit_mask(count as usize);
        let value = (self.accumulator & mask) as u32;
        self.accumulator >>= count;
        self.bits_in_acc -= count;
        Ok(value)
    }

    fn read_unary_bounded(&mut self) -> Result<u32, String> {
        if self.bits_in_acc <= RICE_ESCAPE_Q {
            self.refill();
        }

        if self.bits_in_acc == 0 {
            return Err(String::from("truncated Rice unary code"));
        }

        let ones = self.accumulator.trailing_ones();
        if ones >= self.bits_in_acc {
            return Err(String::from("truncated Rice unary code"));
        }

        if ones > RICE_ESCAPE_Q {
            return Err(String::from("Rice unary code exceeds escape bound"));
        }

        let consumed = ones + 1;
        self.accumulator >>= consumed;
        self.bits_in_acc -= consumed;
        Ok(ones)
    }

    fn finish(self, cursor: &mut usize) -> Result<(), String> {
        let pad_bits = self.bits_in_acc % 8;
        if pad_bits > 0 {
            let pad_mask = (1u64 << pad_bits) - 1;
            if (self.accumulator & pad_mask) != 0 {
                return Err(String::from("non-zero padding bits in Rice bitstream"));
            }
        }

        let unused_bytes = (self.bits_in_acc / 8) as usize;
        *cursor = self.byte_pos - unused_bytes;
        Ok(())
    }
}

fn quantize_value(value: f64, scale: f64, domain: QuantDomain) -> i32 {
    match domain {
        QuantDomain::Linear => (value * scale)
            .round()
            .clamp(-MAX_QUANTIZED_ABS, MAX_QUANTIZED_ABS) as i32,
        QuantDomain::Log1p => (value.max(0.0).ln_1p() * scale)
            .round()
            .clamp(0.0, MAX_QUANTIZED_ABS) as i32,
    }
}

fn dequantize_value(quantized: i32, scale: f64, domain: QuantDomain) -> Result<f64, String> {
    match domain {
        QuantDomain::Linear => Ok(f64::from(quantized) / scale),
        QuantDomain::Log1p => {
            let decoded = (f64::from(quantized) / scale).exp_m1();
            if !decoded.is_finite() {
                return Err(String::from("quantized log value out of range"));
            }

            Ok(decoded.max(0.0))
        },
    }
}

fn write_null_bitmap(series: &[f64], out: &mut Vec<u8>) {
    let has_nulls = series.iter().any(|value| !value.is_finite());
    out.push(u8::from(has_nulls));

    if has_nulls {
        let start = out.len();
        out.resize(start + series.len().div_ceil(8), 0);
        for (index, &value) in series.iter().enumerate() {
            if value.is_finite() {
                out[start + (index >> 3)] |= 1u8 << (index & 7);
            }
        }
    }
}

fn read_null_bitmap<'a>(
    input: &'a [u8],
    cursor: &mut usize,
    frame_count: usize,
) -> Result<Option<&'a [u8]>, String> {
    let has_nulls = *input.get(*cursor).ok_or("unexpected end of share payload")?;
    *cursor += 1;
    if has_nulls > 1 {
        return Err(format!("invalid has_nulls flag: {has_nulls}"));
    }

    if has_nulls == 1 {
        let len = frame_count.div_ceil(8);
        let end = cursor.checked_add(len).ok_or("cursor overflow")?;
        if end > input.len() {
            return Err(String::from("truncated share payload"));
        }
        let bytes = &input[*cursor..end];
        *cursor = end;
        Ok(Some(bytes))
    } else {
        Ok(None)
    }
}

fn bitmap_is_valid(bitmap: Option<&[u8]>, index: usize) -> bool {
    bitmap.is_none_or(|bytes| (bytes[index >> 3] & (1u8 << (index & 7))) != 0)
}

/// Encodes a metric series using v2 quantization, prediction, and Block-64 Rice coding.
pub fn encode_series_v2(
    series: &[f64],
    scale_recip: u16,
    predictor: Predictor,
    domain: QuantDomain,
    capture_ref: bool,
    out: &mut Vec<u8>,
) -> Vec<Option<i32>> {
    write_null_bitmap(series, out);

    let scale = f64::from(scale_recip);
    let mut ref_values = if capture_ref {
        Vec::with_capacity(series.len())
    } else {
        Vec::new()
    };

    let first_q = if series[0].is_finite() {
        let quantized = quantize_value(series[0], scale, domain);
        if capture_ref {
            ref_values.push(Some(quantized));
        }
        quantized
    } else {
        if capture_ref {
            ref_values.push(None);
        }
        0
    };
    write_varint_u32(out, zigzag_encode(first_q));

    if series.len() <= 1 {
        return ref_values;
    }

    let mut prev1 = first_q;
    let mut prev2 = first_q;
    let mut residuals = Vec::with_capacity(series.len() - 1);

    for &value in &series[1..] {
        let predicted = match predictor {
            Predictor::D1 => prev1,
            Predictor::Avg12 => predict_avg12(prev1, prev2),
        };

        if value.is_finite() {
            let quantized = quantize_value(value, scale, domain);
            residuals.push(quantized - predicted);
            prev2 = prev1;
            prev1 = quantized;
            if capture_ref {
                ref_values.push(Some(quantized));
            }
        } else {
            residuals.push(0);
            prev2 = prev1;
            prev1 = predicted;
            if capture_ref {
                ref_values.push(None);
            }
        }
    }

    pack_rice64_deltas(&residuals, out);
    ref_values
}

/// Encodes a cross-column predicted series as `d1(q - ref_q)` using Block-64 Rice coding.
pub fn encode_cross_series_v2(
    series: &[f64],
    scale_recip: u16,
    domain: QuantDomain,
    cross_ref: &[Option<i32>],
    out: &mut Vec<u8>,
) {
    write_null_bitmap(series, out);

    let scale = f64::from(scale_recip);
    let base0 = cross_ref[0].unwrap_or(0);
    let first_target = if series[0].is_finite() {
        quantize_value(series[0], scale, domain) - base0
    } else {
        0
    };
    write_varint_u32(out, zigzag_encode(first_target));

    if series.len() <= 1 {
        return;
    }

    let mut prev_target = first_target;
    let mut deltas = Vec::with_capacity(series.len() - 1);

    for (offset, &value) in series[1..].iter().enumerate() {
        if value.is_finite() {
            let base = cross_ref[offset + 1].unwrap_or(0);
            let target = quantize_value(value, scale, domain) - base;
            deltas.push(target - prev_target);
            prev_target = target;
        } else {
            deltas.push(0);
        }
    }

    pack_rice64_deltas(&deltas, out);
}

/// Decodes a legacy v1 PFOR128 linear series.
pub fn decode_series_v1(
    input: &[u8],
    cursor: &mut usize,
    frame_count: usize,
    scale_recip: u16,
) -> Result<Vec<f64>, String> {
    let bitmap = read_null_bitmap(input, cursor, frame_count)?;
    let first_varint = read_varint_u32(input, cursor)?;
    let first_q = zigzag_decode(first_varint);
    let deltas = if frame_count > 1 {
        unpack_pfor128_deltas(input, cursor, frame_count - 1)?
    } else {
        Vec::new()
    };

    let scale = f64::from(scale_recip);
    let mut values = Vec::with_capacity(frame_count);
    let mut acc = first_q;
    let first_val = if bitmap_is_valid(bitmap, 0) {
        f64::from(acc) / scale
    } else {
        f64::NAN
    };
    values.push(first_val);

    for (offset, delta) in deltas.into_iter().enumerate() {
        acc = acc
            .checked_add(delta)
            .ok_or("quantized delta overflow during decode")?;
        let val = if bitmap_is_valid(bitmap, offset + 1) {
            f64::from(acc) / scale
        } else {
            f64::NAN
        };
        values.push(val);
    }

    Ok(values)
}

/// Decodes a v2 Block-64 Rice series with the given predictor and quantization domain.
pub fn decode_series_v2(
    input: &[u8],
    cursor: &mut usize,
    frame_count: usize,
    scale_recip: u16,
    predictor: Predictor,
    domain: QuantDomain,
    capture_ref: bool,
) -> Result<(Vec<f64>, Vec<Option<i32>>), String> {
    let bitmap = read_null_bitmap(input, cursor, frame_count)?;
    let first_varint = read_varint_u32(input, cursor)?;
    let first_q = zigzag_decode(first_varint);
    let residuals = if frame_count > 1 {
        unpack_rice64_deltas(input, cursor, frame_count - 1)?
    } else {
        Vec::new()
    };

    let scale = f64::from(scale_recip);
    let mut values = Vec::with_capacity(frame_count);
    let mut ref_values = if capture_ref {
        Vec::with_capacity(frame_count)
    } else {
        Vec::new()
    };

    if bitmap_is_valid(bitmap, 0) {
        values.push(dequantize_value(first_q, scale, domain)?);
        if capture_ref {
            ref_values.push(Some(first_q));
        }
    } else {
        values.push(f64::NAN);
        if capture_ref {
            ref_values.push(None);
        }
    }

    let mut prev1 = first_q;
    let mut prev2 = first_q;
    for (offset, residual) in residuals.into_iter().enumerate() {
        let predicted = match predictor {
            Predictor::D1 => prev1,
            Predictor::Avg12 => predict_avg12(prev1, prev2),
        };
        let quantized = predicted
            .checked_add(residual)
            .ok_or("quantized delta overflow during decode")?;
        prev2 = prev1;
        prev1 = quantized;

        if bitmap_is_valid(bitmap, offset + 1) {
            values.push(dequantize_value(quantized, scale, domain)?);
            if capture_ref {
                ref_values.push(Some(quantized));
            }
        } else {
            values.push(f64::NAN);
            if capture_ref {
                ref_values.push(None);
            }
        }
    }

    Ok((values, ref_values))
}

/// Decodes a v2 cross-column predicted series against an optional reference column.
pub fn decode_cross_series_v2(
    input: &[u8],
    cursor: &mut usize,
    frame_count: usize,
    scale_recip: u16,
    domain: QuantDomain,
    cross_ref: Option<&[Option<i32>]>,
) -> Result<Vec<f64>, String> {
    let bitmap = read_null_bitmap(input, cursor, frame_count)?;
    let first_varint = read_varint_u32(input, cursor)?;
    let first_target = zigzag_decode(first_varint);
    let deltas = if frame_count > 1 {
        unpack_rice64_deltas(input, cursor, frame_count - 1)?
    } else {
        Vec::new()
    };

    let scale = f64::from(scale_recip);
    let mut values = Vec::with_capacity(frame_count);
    let mut acc = first_target;

    if bitmap_is_valid(bitmap, 0) {
        let base = cross_ref.and_then(|refs| refs[0]).unwrap_or(0);
        let quantized = acc
            .checked_add(base)
            .ok_or("quantized cross-column overflow during decode")?;
        values.push(dequantize_value(quantized, scale, domain)?);
    } else {
        values.push(f64::NAN);
    }

    for (offset, delta) in deltas.into_iter().enumerate() {
        acc = acc
            .checked_add(delta)
            .ok_or("quantized delta overflow during decode")?;
        let index = offset + 1;
        if bitmap_is_valid(bitmap, index) {
            let base = cross_ref.and_then(|refs| refs[index]).unwrap_or(0);
            let quantized = acc
                .checked_add(base)
                .ok_or("quantized cross-column overflow during decode")?;
            values.push(dequantize_value(quantized, scale, domain)?);
        } else {
            values.push(f64::NAN);
        }
    }

    Ok(values)
}
