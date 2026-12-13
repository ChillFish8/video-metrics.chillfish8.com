const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Encodes bytes using unpadded URL-safe base64.
pub fn encode(input: &[u8]) -> String {
    let mut out = Vec::with_capacity((input.len() * 4).div_ceil(3));
    let (chunks, remainder) = input.as_chunks::<3>();

    for chunk in chunks {
        let bits = (u32::from(chunk[0]) << 16) | (u32::from(chunk[1]) << 8) | u32::from(chunk[2]);
        out.push(ALPHABET[((bits >> 18) & 0x3F) as usize]);
        out.push(ALPHABET[((bits >> 12) & 0x3F) as usize]);
        out.push(ALPHABET[((bits >> 6) & 0x3F) as usize]);
        out.push(ALPHABET[(bits & 0x3F) as usize]);
    }

    match remainder {
        [first] => {
            let bits = u32::from(*first);
            out.push(ALPHABET[(bits >> 2) as usize]);
            out.push(ALPHABET[((bits & 0x03) << 4) as usize]);
        },
        [first, second] => {
            let bits = (u32::from(*first) << 8) | u32::from(*second);
            out.push(ALPHABET[(bits >> 10) as usize]);
            out.push(ALPHABET[((bits >> 4) & 0x3F) as usize]);
            out.push(ALPHABET[((bits & 0x0F) << 2) as usize]);
        },
        _ => {},
    }

    String::from_utf8(out).unwrap_or_default()
}

/// Decodes an unpadded URL-safe base64 string into bytes.
pub fn decode(input: &str) -> Result<Vec<u8>, &'static str> {
    let bytes = input.as_bytes();
    if bytes.len() % 4 == 1 {
        return Err("invalid base64url length");
    }

    let mut out = Vec::with_capacity((bytes.len() * 3) / 4);
    let (chunks, remainder) = bytes.as_chunks::<4>();

    for chunk in chunks {
        let a = decode_sextet(chunk[0])?;
        let b = decode_sextet(chunk[1])?;
        let c = decode_sextet(chunk[2])?;
        let d = decode_sextet(chunk[3])?;
        out.push((a << 2) | (b >> 4));
        out.push((b << 4) | (c >> 2));
        out.push((c << 6) | d);
    }

    match remainder {
        [] => {},
        [first, second] => {
            let a = decode_sextet(*first)?;
            let b = decode_sextet(*second)?;
            if (b & 0x0F) != 0 {
                return Err("non-zero trailing base64url bits");
            }
            out.push((a << 2) | (b >> 4));
        },
        [first, second, third] => {
            let a = decode_sextet(*first)?;
            let b = decode_sextet(*second)?;
            let c = decode_sextet(*third)?;
            if (c & 0x03) != 0 {
                return Err("non-zero trailing base64url bits");
            }
            out.push((a << 2) | (b >> 4));
            out.push((b << 4) | (c >> 2));
        },
        _ => return Err("invalid base64url length"),
    }

    Ok(out)
}

fn decode_sextet(byte: u8) -> Result<u8, &'static str> {
    match byte {
        b'A'..=b'Z' => Ok(byte - b'A'),
        b'a'..=b'z' => Ok(byte - b'a' + 26),
        b'0'..=b'9' => Ok(byte - b'0' + 52),
        b'-' => Ok(62),
        b'_' => Ok(63),
        _ => Err("invalid base64url character"),
    }
}

#[cfg(test)]
mod tests {
    use super::{decode, encode};

    #[test]
    fn round_trips_lengths_and_all_byte_values() {
        assert_eq!(encode(b""), "");
        assert_eq!(decode("").expect("empty"), b"");
        assert_eq!(encode(b"f"), "Zg");
        assert_eq!(encode(b"fo"), "Zm8");
        assert_eq!(encode(b"foo"), "Zm9v");
        assert_eq!(encode(b"foobar"), "Zm9vYmFy");

        let all_bytes: Vec<u8> = (0..=255).collect();
        let encoded = encode(&all_bytes);
        assert!(!encoded.contains('+') && !encoded.contains('/') && !encoded.contains('='));
        assert_eq!(decode(&encoded).expect("all bytes"), all_bytes);
    }

    #[test]
    fn rejects_invalid_base64url_inputs() {
        assert!(decode("A").is_err());
        assert!(decode("Zg==").is_err());
        assert!(decode("Zh").is_err());
        assert!(decode("Zm9").is_err());
        assert!(decode("abc+").is_err());
    }
}
