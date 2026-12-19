//! The storage's list answer, read by hand: one page of the List Blobs XML in, the names it holds out. A pure function
//! over bytes, no crate, no recursion. It knows exactly the shape the storage sends and stops with a code on anything
//! else, so a misread answer can never lead to a name being taken for another.

use super::list_lex::{decode, err, is_ws, lex_tag, Tok, BAD_TAG, CUT, R, UNKNOWN};

/// A body of this many bytes is read; one byte more is refused before anything is looked at.
pub(crate) const MAX_PAGE_BYTES: usize = 16 * 1024 * 1024;
/// How deep elements may nest, the root being level 1.
pub(crate) const MAX_DEPTH: usize = 16;

/// One listed blob.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Listed {
    pub name: String,
    pub md5: Option<String>,
    pub len: Option<u64>,
}

/// One page of the listing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Page {
    pub blobs: Vec<Listed>,
    pub next: Option<String>,
    /// Names the storage sent percent-encoded: they are not read.
    pub encoded_skipped: u32,
}

/// Why a page was not read: a fixed word, never any of the answer's text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ReadError {
    pub code: &'static str,
}

/// What an open element is for, by where it sits.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Root,
    Blobs,
    Blob,
    Name,
    Props,
    Md5,
    Len,
    Next,
    /// A child of the root that holds text only and is not read.
    Ignored,
    /// Not read, with everything inside it.
    Skip,
}

impl Role {
    fn captures(self) -> bool {
        matches!(self, Role::Name | Role::Md5 | Role::Len | Role::Next)
    }
}

/// The role of a child, from its parent's role and its own name.
fn child_role(parent: Role, name: &str) -> R<Role> {
    match (parent, name) {
        (Role::Root, "Prefix" | "Marker" | "MaxResults" | "Delimiter") => Ok(Role::Ignored),
        (Role::Root, "Blobs") => Ok(Role::Blobs),
        (Role::Root, "NextMarker") => Ok(Role::Next),
        (Role::Blobs, "Blob") => Ok(Role::Blob),
        (Role::Blobs, "BlobPrefix") => Ok(Role::Skip),
        (Role::Blob, "Name") => Ok(Role::Name),
        (Role::Blob, "Properties") => Ok(Role::Props),
        (Role::Blob, _) => Ok(Role::Skip),
        (Role::Props, "Content-MD5") => Ok(Role::Md5),
        (Role::Props, "Content-Length") => Ok(Role::Len),
        (Role::Props, _) => Ok(Role::Skip),
        (Role::Skip, _) => Ok(Role::Skip),
        _ => Err(UNKNOWN),
    }
}

#[derive(Default)]
struct Cur {
    name: Option<String>,
    name_seen: bool,
    encoded: bool,
    props_seen: bool,
    md5: Option<String>,
    md5_seen: bool,
    len: Option<u64>,
    len_seen: bool,
}

struct Reader<'a> {
    stack: Vec<(&'a str, Role)>,
    text: String,
    cur: Cur,
    blobs: Vec<Listed>,
    next: Option<String>,
    next_seen: bool,
    blobs_seen: bool,
    skipped: u32,
    root_closed: bool,
}

impl<'a> Reader<'a> {
    fn open(&mut self, name: &'a str, attrs: &[(&str, String)]) -> R<()> {
        let role = match self.stack.last() {
            None => {
                if name != "EnumerationResults" {
                    return Err(err("not_list"));
                }
                Role::Root
            }
            Some((_, parent)) => child_role(*parent, name)?,
        };
        if self.stack.len() + 1 > MAX_DEPTH {
            return Err(err("too_deep"));
        }
        match role {
            Role::Blobs => {
                if std::mem::replace(&mut self.blobs_seen, true) {
                    return Err(UNKNOWN);
                }
            }
            Role::Next => {
                if std::mem::replace(&mut self.next_seen, true) {
                    return Err(UNKNOWN);
                }
            }
            Role::Blob => self.cur = Cur::default(),
            Role::Props => {
                if std::mem::replace(&mut self.cur.props_seen, true) {
                    return Err(UNKNOWN);
                }
            }
            Role::Name => {
                if std::mem::replace(&mut self.cur.name_seen, true) {
                    return Err(UNKNOWN);
                }
                for (n, v) in attrs {
                    match (*n, v.as_str()) {
                        ("Encoded", "true") => self.cur.encoded = true,
                        ("Encoded", "false") => {}
                        _ => return Err(UNKNOWN),
                    }
                }
            }
            Role::Md5 => {
                if std::mem::replace(&mut self.cur.md5_seen, true) {
                    return Err(UNKNOWN);
                }
            }
            Role::Len => {
                if std::mem::replace(&mut self.cur.len_seen, true) {
                    return Err(UNKNOWN);
                }
            }
            _ => {}
        }
        if role.captures() {
            self.text.clear();
        }
        self.stack.push((name, role));
        Ok(())
    }

    fn close(&mut self, name: &str) -> R<()> {
        let Some((open, role)) = self.stack.pop() else { return Err(BAD_TAG) };
        if open != name {
            return Err(BAD_TAG);
        }
        match role {
            Role::Name => {
                if self.cur.encoded {
                    self.skipped += 1;
                } else if self.text.is_empty() {
                    return Err(UNKNOWN);
                } else {
                    self.cur.name = Some(std::mem::take(&mut self.text));
                }
            }
            Role::Md5 => {
                if !self.text.trim().is_empty() {
                    self.cur.md5 = Some(std::mem::take(&mut self.text));
                }
            }
            Role::Len => self.cur.len = Some(self.text.trim().parse::<u64>().map_err(|_| UNKNOWN)?),
            Role::Next => {
                if !self.text.trim().is_empty() {
                    self.next = Some(std::mem::take(&mut self.text));
                }
            }
            Role::Blob => {
                if !self.cur.name_seen {
                    return Err(UNKNOWN);
                }
                let cur = std::mem::take(&mut self.cur);
                if let Some(name) = cur.name {
                    self.blobs.push(Listed { name, md5: cur.md5, len: cur.len });
                }
            }
            Role::Root => self.root_closed = true,
            _ => {}
        }
        Ok(())
    }

    fn text(&mut self, raw: &str) -> R<()> {
        let role = self.stack.last().map(|(_, r)| *r);
        match role {
            Some(r) if r.captures() => {
                let t = decode(raw)?;
                self.text.push_str(&t);
            }
            _ => {
                if raw.contains('&') {
                    decode(raw)?;
                }
            }
        }
        Ok(())
    }
}

/// Reads one page of a List Blobs answer.
pub(crate) fn read_page(body: &[u8]) -> Result<Page, ReadError> {
    if body.len() > MAX_PAGE_BYTES {
        return Err(err("too_large"));
    }
    let s = std::str::from_utf8(body).map_err(|_| err("not_utf8"))?;
    let s = s.strip_prefix('\u{feff}').unwrap_or(s);
    let b = s.as_bytes();
    let mut i = 0;
    if s.starts_with("<?xml") && b.get(5).is_some_and(|c| is_ws(*c)) {
        i = s.find("?>").ok_or(CUT)? + 2;
    }
    let mut r = Reader { stack: Vec::new(), text: String::new(), cur: Cur::default(), blobs: Vec::new(), next: None, next_seen: false, blobs_seen: false, skipped: 0, root_closed: false };
    while i < b.len() {
        if b[i] == b'<' {
            if r.root_closed {
                return Err(UNKNOWN);
            }
            let (tok, end) = lex_tag(s, i)?;
            match tok {
                Tok::Start { name, attrs, empty } => {
                    r.open(name, &attrs)?;
                    if empty {
                        r.close(name)?;
                    }
                }
                Tok::End(name) => r.close(name)?,
            }
            i = end;
        } else {
            let end = s[i..].find('<').map_or(b.len(), |n| i + n);
            let raw = &s[i..end];
            let blank = raw.bytes().all(is_ws);
            if r.root_closed {
                if !blank {
                    return Err(UNKNOWN);
                }
            } else if r.stack.is_empty() {
                if !blank {
                    return Err(BAD_TAG);
                }
            } else if !blank || r.stack.last().is_some_and(|(_, role)| role.captures()) {
                r.text(raw)?;
            }
            i = end;
        }
    }
    if !r.root_closed {
        return Err(CUT);
    }
    Ok(Page { blobs: r.blobs, next: r.next, encoded_skipped: r.skipped })
}
