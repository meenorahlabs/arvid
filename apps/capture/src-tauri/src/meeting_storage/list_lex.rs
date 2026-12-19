//! The few XML forms the list answer uses, lexed by hand.

use super::list::ReadError;

pub(super) const fn err(code: &'static str) -> ReadError {
    ReadError { code }
}
pub(super) const CUT: ReadError = err("cut");
pub(super) const UNKNOWN: ReadError = err("unknown");
pub(super) const BAD_TAG: ReadError = err("bad_tag");
pub(super) const BAD_REF: ReadError = err("bad_reference");

pub(super) type R<T> = Result<T, ReadError>;

pub(super) fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n')
}

pub(super) fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && is_ws(b[i]) {
        i += 1;
    }
    i
}

/// Whether XML allows this character in a document.
fn xml_char(c: char) -> bool {
    matches!(c, '\u{9}' | '\u{A}' | '\u{D}' | '\u{20}'..='\u{D7FF}' | '\u{E000}'..='\u{FFFD}' | '\u{10000}'..='\u{10FFFF}')
}

/// Text with its five entities and numeric references decoded; any other `&` is refused.
pub(super) fn decode(raw: &str) -> R<String> {
    if !raw.contains('&') {
        return Ok(raw.to_string());
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        let end = after.find(';').filter(|e| *e <= 10).ok_or(BAD_REF)?;
        let body = &after[..end];
        let c = match body {
            "lt" => '<',
            "gt" => '>',
            "amp" => '&',
            "quot" => '"',
            "apos" => '\'',
            _ => {
                let (digits, radix) = match body.strip_prefix("#x") {
                    Some(h) => (h, 16),
                    None => (body.strip_prefix('#').ok_or(BAD_REF)?, 10),
                };
                if digits.is_empty() || !digits.chars().all(|d| d.is_digit(radix)) {
                    return Err(BAD_REF);
                }
                let n = u32::from_str_radix(digits, radix).map_err(|_| BAD_REF)?;
                char::from_u32(n).filter(|c| xml_char(*c)).ok_or(BAD_REF)?
            }
        };
        out.push(c);
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

pub(super) enum Tok<'a> {
    Start { name: &'a str, attrs: Vec<(&'a str, String)>, empty: bool },
    End(&'a str),
}

fn lex_name(s: &str, i: usize) -> R<(&str, usize)> {
    let b = s.as_bytes();
    if i >= b.len() {
        return Err(CUT);
    }
    if !(b[i].is_ascii_alphabetic() || b[i] == b'_') {
        return Err(BAD_TAG);
    }
    let mut j = i;
    while j < b.len() && (b[j].is_ascii_alphanumeric() || matches!(b[j], b'-' | b'_' | b'.' | b':')) {
        j += 1;
    }
    if j >= b.len() {
        return Err(CUT);
    }
    Ok((&s[i..j], j))
}

/// The tag whose `<` is at `i`, and where it ends.
pub(super) fn lex_tag(s: &str, i: usize) -> R<(Tok<'_>, usize)> {
    let b = s.as_bytes();
    let mut i = i + 1;
    if i >= b.len() {
        return Err(CUT);
    }
    match b[i] {
        b'!' | b'?' => Err(UNKNOWN),
        b'/' => {
            let (name, j) = lex_name(s, i + 1)?;
            i = skip_ws(b, j);
            if i >= b.len() {
                return Err(CUT);
            }
            if b[i] != b'>' {
                return Err(BAD_TAG);
            }
            Ok((Tok::End(name), i + 1))
        }
        _ => {
            let (name, j) = lex_name(s, i)?;
            i = j;
            let mut attrs: Vec<(&str, String)> = Vec::new();
            loop {
                let before = i;
                i = skip_ws(b, i);
                if i >= b.len() {
                    return Err(CUT);
                }
                match b[i] {
                    b'>' => return Ok((Tok::Start { name, attrs, empty: false }, i + 1)),
                    b'/' => {
                        if i + 1 >= b.len() {
                            return Err(CUT);
                        }
                        return if b[i + 1] == b'>' { Ok((Tok::Start { name, attrs, empty: true }, i + 2)) } else { Err(BAD_TAG) };
                    }
                    _ => {
                        if i == before {
                            return Err(BAD_TAG);
                        }
                        let (aname, j) = lex_name(s, i)?;
                        i = skip_ws(b, j);
                        if i >= b.len() {
                            return Err(CUT);
                        }
                        if b[i] != b'=' {
                            return Err(BAD_TAG);
                        }
                        i = skip_ws(b, i + 1);
                        if i >= b.len() {
                            return Err(CUT);
                        }
                        let q = b[i];
                        if q != b'"' && q != b'\'' {
                            return Err(BAD_TAG);
                        }
                        let close = s[i + 1..].find(q as char).ok_or(CUT)?;
                        let raw = &s[i + 1..i + 1 + close];
                        if raw.contains('<') || attrs.iter().any(|(n, _)| *n == aname) {
                            return Err(BAD_TAG);
                        }
                        attrs.push((aname, decode(raw)?));
                        i += close + 2;
                    }
                }
            }
        }
    }
}
