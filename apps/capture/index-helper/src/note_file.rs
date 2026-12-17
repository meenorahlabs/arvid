//! The one write the door makes: the bytes of one entry added to the end of a meeting's notes file. One open for
//! appending (the file is made when it is not there) and one call that writes, so an entry is never two writes another
//! program could come between. The count the call gives is returned as it is; the caller decides what a short count is.

use std::fs::OpenOptions;
use std::io::{self, Write};
use std::path::Path;

pub fn append(path: &Path, bytes: &[u8]) -> io::Result<usize> {
    OpenOptions::new().append(true).create(true).open(path)?.write(bytes)
}
