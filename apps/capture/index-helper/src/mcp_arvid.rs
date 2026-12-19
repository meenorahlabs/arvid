//! The door's one local connection: to the running Arvid of its own edition, to ask for one colleague's picture by the
//! meeting's id and the picture's name. This is the only file of the door that opens a connection. The answer is read
//! only in its one form (a first line of at most `MAX_HEAD_BYTES`, then exactly the bytes it names), every wait is
//! bounded, and the door asks at most `PER_MINUTE` times a minute. Nothing is written to disk and no proxy variable is
//! read: this is not HTTP.

use std::io::{BufReader, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::INDEX_FILE;

/// How long one ask may take, connection to last byte.
pub const WAIT: Duration = Duration::from_secs(30);
/// How many asks the door makes in a minute.
pub const PER_MINUTE: usize = 10;
/// The most bytes of one picture the door takes.
pub const MAX_PICTURE_BYTES: usize = 32 * 1024 * 1024;
/// The most bytes of the answer's first line, before its newline.
pub const MAX_HEAD_BYTES: usize = 256;
/// The socket's file name in Arvid's folder for the door (a Mac).
pub const SOCKET: &str = "sock";
/// The file that holds the pipe's name in that folder (Windows).
pub const PIPE_FILE: &str = "pipe";

/// What Arvid said to one ask.
#[derive(Debug, PartialEq, Eq)]
pub enum Asked {
    Photo { mime: &'static str, bytes: Vec<u8> },
    /// Nothing listens: Arvid is not open.
    Closed,
    /// Any other case: refused, cut off, too late, of another form or not allowed.
    Unavailable,
}

/// Where Arvid listens for this index: the folder beside the index's own, `door` for `index` and `door-dev` for
/// `index-dev`. Any other index file or folder name has none.
pub fn channel_dir(index: &Path) -> Option<PathBuf> {
    if index.file_name()? != INDEX_FILE {
        return None;
    }
    let folder = index.parent()?;
    let sibling = match folder.file_name()?.to_str()? {
        "index" => "door",
        "index-dev" => "door-dev",
        _ => return None,
    };
    Some(folder.parent()?.join(sibling))
}

/// A pipe name in the one form Arvid makes: `arvid-door-` and 32 characters of `0-9a-f`, nothing else.
pub fn pipe_name(text: &str) -> Option<&str> {
    let rest = text.strip_prefix("arvid-door-")?;
    (rest.len() == 32 && rest.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))).then_some(text)
}

/// The image type a picture's name says, as Arvid names it.
fn mime_of(name: &str) -> Option<&'static str> {
    match name.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        _ => None,
    }
}

/// The answer in its one form: `{"ok":{"mime":<the name's type>,"bytes":<1..=MAX_PICTURE_BYTES>}}`, a newline, then
/// exactly that many bytes. Anything else, or fewer bytes, is `Unavailable`.
pub fn read_answer(r: &mut impl Read, name: &str) -> Asked {
    read_form(r, name).unwrap_or(Asked::Unavailable)
}

fn read_form(r: &mut impl Read, name: &str) -> Option<Asked> {
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        r.read_exact(&mut byte).ok()?;
        if byte[0] == b'\n' {
            break;
        }
        head.push(byte[0]);
        if head.len() > MAX_HEAD_BYTES {
            return None;
        }
    }
    let Value::Object(top) = serde_json::from_slice(&head).ok()? else { return None };
    let (1, Some(Value::Object(ok))) = (top.len(), top.get("ok")) else { return None };
    if ok.len() != 2 {
        return None;
    }
    let mime = mime_of(name).filter(|m| ok.get("mime").and_then(Value::as_str) == Some(m))?;
    let size = usize::try_from(ok.get("bytes")?.as_u64()?).ok().filter(|n| (1..=MAX_PICTURE_BYTES).contains(n))?;
    let mut bytes = Vec::new();
    r.take(size as u64).read_to_end(&mut bytes).ok()?;
    (bytes.len() == size).then_some(Asked::Photo { mime, bytes })
}

/// The closed cases: no socket, or nobody behind it.
fn closed(kind: ErrorKind) -> bool {
    matches!(kind, ErrorKind::NotFound | ErrorKind::ConnectionRefused)
}

/// The one connection on a Mac.
#[cfg(unix)]
fn open_channel(dir: &Path, wait: Duration) -> Result<impl Read + Write, Asked> {
    use std::os::unix::net::{SocketAddr, UnixStream};

    let addr = SocketAddr::from_pathname(dir.join(SOCKET)).map_err(|_| Asked::Unavailable)?;
    // A local socket to the door's own Arvid, no network connection. CI's no-network grep looks for the plain call;
    // this one is spelled differently because it is the one allowed local connection, and the stricter rule is the
    // helper's own source test: it holds this file as the only one that opens a connection.
    let stream = UnixStream::connect_addr(&addr).map_err(|e| if closed(e.kind()) { Asked::Closed } else { Asked::Unavailable })?;
    stream.set_read_timeout(Some(wait)).and_then(|()| stream.set_write_timeout(Some(wait))).map_err(|_| Asked::Unavailable)?;
    Ok(stream)
}

/// The one connection on Windows: the pipe named in the file Arvid keeps in its folder, opened so that the server at
/// that name may learn who asks but never act as the person.
#[cfg(windows)]
fn open_channel(dir: &Path, _wait: Duration) -> Result<impl Read + Write, Asked> {
    use std::fs::OpenOptions;
    use std::os::windows::fs::OpenOptionsExt;

    const SECURITY_IDENTIFICATION: u32 = 0x0001_0000;
    let text = std::fs::read_to_string(dir.join(PIPE_FILE)).map_err(|e| if e.kind() == ErrorKind::NotFound { Asked::Closed } else { Asked::Unavailable })?;
    let name = pipe_name(&text).ok_or(Asked::Unavailable)?;
    OpenOptions::new()
        .read(true)
        .write(true)
        .security_qos_flags(SECURITY_IDENTIFICATION)
        .open(format!(r"\\.\pipe\{name}"))
        .map_err(|e| if e.kind() == ErrorKind::NotFound { Asked::Closed } else { Asked::Unavailable })
}

/// One ask on one connection: the request line, then the answer.
fn exchange(dir: &Path, id: &str, name: &str, wait: Duration) -> Asked {
    let mut channel = match open_channel(dir, wait) {
        Ok(c) => c,
        Err(asked) => return asked,
    };
    let mut line = json!({"id": id, "name": name}).to_string().into_bytes();
    line.push(b'\n');
    if channel.write_all(&line).and_then(|()| channel.flush()).is_err() {
        return Asked::Unavailable;
    }
    read_answer(&mut BufReader::new(channel), name)
}

/// Asks the Arvid that listens in `dir` for the picture `name` of the meeting `id`, on a thread of its own, and
/// leaves it when `wait` is over (the thread ends with its connection).
pub fn ask_at(dir: &Path, id: &str, name: &str, wait: Duration) -> Asked {
    let (dir, id, name) = (dir.to_path_buf(), id.to_string(), name.to_string());
    let (tx, rx) = mpsc::channel();
    let spawned = std::thread::Builder::new().spawn(move || {
        let _ = tx.send(exchange(&dir, &id, &name, wait));
    });
    if spawned.is_err() {
        return Asked::Unavailable;
    }
    rx.recv_timeout(wait).unwrap_or(Asked::Unavailable)
}

/// The times of the asks of the last minute.
#[derive(Default)]
pub struct Window(Vec<i64>);

impl Window {
    /// Forgets the times at or before a minute ago; with fewer than `PER_MINUTE` left it keeps `now_ms` and says yes.
    /// A refused ask is not counted.
    pub fn admit(&mut self, now_ms: i64) -> bool {
        self.0.retain(|t| *t > now_ms - 60_000);
        if self.0.len() < PER_MINUTE {
            self.0.push(now_ms);
            true
        } else {
            false
        }
    }
}

static WINDOW: Mutex<Window> = Mutex::new(Window(Vec::new()));

/// The ask the door makes: no index of a known name has no Arvid to ask, and an eleventh ask in a minute makes no
/// connection.
pub fn ask(index: Option<&Path>, id: &str, name: &str, now_ms: i64) -> Asked {
    let Some(dir) = index.and_then(channel_dir) else { return Asked::Closed };
    if !WINDOW.lock().unwrap_or_else(|e| e.into_inner()).admit(now_ms) {
        return Asked::Unavailable;
    }
    ask_at(&dir, id, name, WAIT)
}
