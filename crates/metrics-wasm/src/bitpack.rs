pub const PFOR_BLOCK_LEN: usize = 128;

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
