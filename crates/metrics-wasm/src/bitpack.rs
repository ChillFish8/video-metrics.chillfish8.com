pub const PFOR_BLOCK_LEN: usize = 128;

pub fn zigzag_encode(value: i32) -> u32 {
    ((value << 1) ^ (value >> 31)) as u32
}

pub fn zigzag_decode(value: u32) -> i32 {
    ((value >> 1) as i32) ^ -((value & 1) as i32)
}

pub fn write_varint_u32(out: &mut Vec<u8>, value: u32) {
    let _ = (out, value);
}

pub fn read_varint_u32(input: &[u8], cursor: &mut usize) -> Result<u32, String> {
    let _ = (input, cursor);
    Err(String::from("not implemented"))
}

pub fn pack_pfor128_deltas(deltas: &[i32], out: &mut Vec<u8>) {
    let _ = (deltas, out);
}

pub fn unpack_pfor128_deltas(input: &[u8], cursor: &mut usize, count: usize) -> Result<Vec<i32>, String> {
    let _ = (input, cursor, count);
    Err(String::from("not implemented"))
}
