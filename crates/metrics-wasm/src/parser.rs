use crate::types::ParsedDatasetData;

pub fn sanitize_non_finite(bytes: &[u8]) -> Vec<u8> {
    bytes.to_vec()
}

pub fn parse_ffvship(raw: &str, filename: &str) -> Result<ParsedDatasetData, String> {
    let _ = (raw, filename);
    Err(String::from("not implemented"))
}
