//! What a picture's first bytes must say: its form (JPEG or PNG by the name) and a size within the limits. The size is
//! read by hand from the header, so nothing is decoded.

use super::Code;

pub const MAX_SIDE: u32 = 12_000;
pub const MAX_PIXEL_BYTES: u64 = 256 * 1024 * 1024;

const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

pub fn mime_of(name: &str) -> &'static str {
    if name.ends_with(".png") { "image/png" } else { "image/jpeg" }
}

/// The picture's width and height, when its first bytes are the form its name says and the size is within the limits.
pub fn check(bytes: &[u8], name: &str) -> Result<(u32, u32), Code> {
    let (w, h) = if name.ends_with(".png") {
        if !bytes.starts_with(&PNG_SIGNATURE) {
            return Err(Code::Form);
        }
        png_size(bytes)?
    } else {
        if !bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
            return Err(Code::Form);
        }
        jpeg_size(bytes)?
    };
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE || u64::from(w) * u64::from(h) * 4 > MAX_PIXEL_BYTES {
        return Err(Code::Header);
    }
    Ok((w, h))
}

fn be32(b: &[u8]) -> u32 {
    u32::from_be_bytes([b[0], b[1], b[2], b[3]])
}

fn png_size(b: &[u8]) -> Result<(u32, u32), Code> {
    if b.len() < 24 || b[8..12] != [0, 0, 0, 13] || &b[12..16] != b"IHDR" {
        return Err(Code::Header);
    }
    Ok((be32(&b[16..20]), be32(&b[20..24])))
}

fn jpeg_size(b: &[u8]) -> Result<(u32, u32), Code> {
    let mut pos = 2;
    loop {
        if b.get(pos) != Some(&0xFF) {
            return Err(Code::Header);
        }
        let Some(&marker) = b.get(pos + 1) else { return Err(Code::Header) };
        match marker {
            0xFF => pos += 1,
            0x01 | 0xD0..=0xD7 => pos += 2,
            0xD8 | 0xD9 | 0xDA => return Err(Code::Header),
            _ => {
                let Some(len) = b.get(pos + 2..pos + 4) else { return Err(Code::Header) };
                let len = usize::from(u16::from_be_bytes([len[0], len[1]]));
                if len < 2 {
                    return Err(Code::Header);
                }
                if matches!(marker, 0xC0..=0xCF) && !matches!(marker, 0xC4 | 0xC8 | 0xCC) {
                    let Some(f) = b.get(pos + 5..pos + 9) else { return Err(Code::Header) };
                    if len < 8 {
                        return Err(Code::Header);
                    }
                    let height = u32::from(u16::from_be_bytes([f[0], f[1]]));
                    let width = u32::from(u16::from_be_bytes([f[2], f[3]]));
                    return Ok((width, height));
                }
                pos += 2 + len;
            }
        }
    }
}
