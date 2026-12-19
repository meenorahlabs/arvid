//! A stand-in for the running Arvid on the door's local connection (Unix only): it listens where Arvid listens beside
//! the index (`<folder>/sock`, the folder made 0700, a socket left there replaced), answers the connections in order
//! from a script, keeps every request line it was sent, and ends when told to. Every read on a connection is bounded,
//! and `end` wakes it with a connection of its own, so it never holds a test. Included with
//! `#[cfg(unix)] #[path = "support/arvid.rs"] mod arvid;`.
#![allow(dead_code)]

use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::thread::JoinHandle;
use std::time::Duration;

/// What the stand-in says to one connection.
pub enum Say {
    /// The answer's first line naming this type and the bytes' length, then the bytes.
    Photo(&'static str, Vec<u8>),
    /// `{"error":"<word>"}`.
    Error(&'static str),
    /// A first line naming this type and `n` bytes, then only these bytes, then the connection ends.
    Cut(&'static str, Vec<u8>, usize),
}

const END: &str = "end of the test";

pub struct Arvid {
    path: PathBuf,
    thread: Option<JoinHandle<Vec<String>>>,
}

impl Arvid {
    pub fn listen(dir: &Path, says: Vec<Say>) -> Arvid {
        fs::create_dir_all(dir).unwrap();
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).unwrap();
        let path = dir.join("sock");
        let _ = fs::remove_file(&path);
        let listener = UnixListener::bind(&path).unwrap();
        let thread = std::thread::spawn(move || {
            let mut seen = Vec::new();
            let mut says = says.into_iter();
            for conn in listener.incoming() {
                let Ok(mut s) = conn else { break };
                let _ = s.set_read_timeout(Some(Duration::from_secs(10)));
                let mut line = Vec::new();
                let mut byte = [0u8; 1];
                while line.len() < 4096 {
                    match s.read(&mut byte) {
                        Ok(1) if byte[0] != b'\n' => line.push(byte[0]),
                        _ => break,
                    }
                }
                let text = String::from_utf8_lossy(&line).into_owned();
                if text == END {
                    break;
                }
                seen.push(text);
                let _ = match says.next() {
                    Some(Say::Photo(mime, bytes)) => s
                        .write_all(format!("{{\"ok\":{{\"mime\":\"{mime}\",\"bytes\":{}}}}}\n", bytes.len()).as_bytes())
                        .and_then(|()| s.write_all(&bytes)),
                    Some(Say::Error(word)) => s.write_all(format!("{{\"error\":\"{word}\"}}\n").as_bytes()),
                    Some(Say::Cut(mime, bytes, n)) => s
                        .write_all(format!("{{\"ok\":{{\"mime\":\"{mime}\",\"bytes\":{n}}}}}\n").as_bytes())
                        .and_then(|()| s.write_all(&bytes)),
                    None => s.write_all(b"{\"error\":\"busy\"}\n"),
                };
            }
            seen
        });
        Arvid { path, thread: Some(thread) }
    }

    /// Ends the stand-in and gives the request lines it was sent, in order.
    pub fn end(mut self) -> Vec<String> {
        if let Ok(mut s) = UnixStream::connect(&self.path) {
            let _ = s.write_all(format!("{END}\n").as_bytes());
        }
        self.thread.take().unwrap().join().unwrap()
    }
}
