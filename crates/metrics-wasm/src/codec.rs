use crate::types::{CodecDataset, DecodedShareData, ShareEncodeResult, ShareLayoutTab, SharePrecision};

pub const MAX_SHARE_FRAGMENT_BYTES: usize = 4096;
pub const MAX_SHARE_ENCODED_BYTES: usize = 4092;

pub fn encode_share(
    datasets: &[CodecDataset],
    layout: Option<&[ShareLayoutTab]>,
    preferred: Option<SharePrecision>,
) -> Result<ShareEncodeResult, String> {
    let _ = (datasets, layout, preferred);
    Err(String::from("not implemented"))
}

pub fn decode_share(encoded: &str) -> Result<DecodedShareData, String> {
    let _ = encoded;
    Err(String::from("not implemented"))
}
