//! The loopback half of RFC 8252: a listener on 127.0.0.1:<any port>, the
//! grammar of the one request the browser brings back (`GET /?state=…&code=…`),
//! and the rule that ONLY a code (or a denial) under our own `state` is
//! accepted. Any other request — a favicon request, a stale tab, a probe, a
//! reply under a wrong state — is answered 404 and ignored; a socket that sends
//! no request line (a browser's preconnect) is dropped without an answer; the
//! wait goes on until the real redirect, a denial, `cancel`, or the deadline.
//! Provider-neutral: the two pages it serves are the caller's (`Pages`).

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// `wait_for_code`'s error when the person cancelled — not a failure to show.
pub const CANCELLED: &str = "cancelled";
/// How long one accepted socket may take to send its request line.
const READ_TIMEOUT: Duration = Duration::from_secs(2);
/// A redirect's request line is a few hundred bytes; anything past this is not one.
const MAX_REQUEST_LINE: usize = 8 * 1024;

/// The two pages the listener serves, each a complete HTML document in the caller's words: a calendar is "connected", a login is "signed in".
#[derive(Debug, Clone, Copy)]
pub struct Pages {
    pub done: &'static str,
    pub denied: &'static str,
}

/// What the browser brought to the loopback port.
#[derive(Debug, PartialEq, Eq)]
pub enum Redirect {
    Code { code: String, state: String },
    Denied { error: String, state: String },
    Other,
}

/// The first line of the HTTP request the redirect produces:
/// `GET /?state=…&code=… HTTP/1.1`. Anything else is `Other`.
pub fn parse_redirect(request_line: &str) -> Redirect {
    let mut parts = request_line.split_whitespace();
    if parts.next() != Some("GET") {
        return Redirect::Other;
    }
    let Some(path) = parts.next() else { return Redirect::Other };
    let Ok(u) = tauri::Url::parse(&format!("http://127.0.0.1{path}")) else { return Redirect::Other };
    let get = |k: &str| u.query_pairs().find(|(key, _)| key == k).map(|(_, v)| v.into_owned());
    match (get("code"), get("state"), get("error")) {
        (Some(code), Some(state), _) => Redirect::Code { code, state },
        (None, Some(state), Some(error)) => Redirect::Denied { error, state },
        _ => Redirect::Other,
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Accept {
    Code(String),
    Denied(String),
    Ignore,
}

/// Only the provider's answer to OUR request is accepted: the `state` must
/// match, for a code and for a denial alike (a stale tab's denial must not end
/// this sign-in).
pub fn accept_redirect(r: Redirect, expected_state: &str) -> Accept {
    match r {
        Redirect::Code { code, state } if state == expected_state => Accept::Code(code),
        Redirect::Denied { error, state } if state == expected_state => Accept::Denied(error),
        _ => Accept::Ignore,
    }
}

/// Reads up to the end of the request line (`\r\n`), at most `MAX_REQUEST_LINE`
/// bytes, on a BLOCKING stream with a read timeout, and never past `cutoff`
/// (a client that drips a byte at a time must not hold the wait). `None` =
/// nothing usable: the timeout or `cutoff` passed, the peer closed without a line (a preconnect), or the
/// line is too long.
fn read_request_line(stream: &mut TcpStream, cutoff: Instant) -> Option<String> {
    let mut buf: Vec<u8> = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        if let Some(end) = buf.windows(2).position(|w| w == b"\r\n") {
            return Some(String::from_utf8_lossy(&buf[..end]).into_owned());
        }
        if buf.len() >= MAX_REQUEST_LINE || Instant::now() >= cutoff {
            return None;
        }
        match stream.read(&mut chunk) {
            Ok(0) => return None,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return None, // WouldBlock / TimedOut after READ_TIMEOUT, or a reset
        }
    }
}

fn respond(stream: &mut TcpStream, status: u16, body: &str) {
    let reason = if status == 200 { "OK" } else { "Not Found" };
    let _ = write!(stream, "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    let _ = stream.flush();
}

pub struct Loopback {
    listener: TcpListener,
    pages: Pages,
}

impl Loopback {
    pub fn bind(pages: Pages) -> Result<Self, String> {
        let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("loopback: {e}"))?;
        listener.set_nonblocking(true).map_err(|e| format!("loopback: {e}"))?;
        Ok(Self { listener, pages })
    }

    pub fn redirect_uri(&self) -> String {
        format!("http://127.0.0.1:{}", self.listener.local_addr().map(|a| a.port()).unwrap_or(0))
    }

    /// Blocks on the caller's thread (200 ms polls) until the code arrives
    /// under `expected_state`, a denial under it, `cancel`, or `deadline`. One
    /// silent socket holds the loop for at most `READ_TIMEOUT`; connections
    /// behind it wait in the listen backlog.
    pub fn wait_for_code(&self, expected_state: &str, cancel: &AtomicBool, deadline: Instant) -> Result<String, String> {
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(CANCELLED.into());
            }
            if Instant::now() > deadline {
                return Err("no answer from the browser".into());
            }
            match self.listener.accept() {
                Ok((mut stream, _)) => {
                    let cutoff = deadline.min(Instant::now() + READ_TIMEOUT);
                    // On macOS (BSD) an accepted socket INHERITS O_NONBLOCK from the
                    // listener: without this, `read` answers WouldBlock at once, the
                    // read timeout is never consulted, and a browser that writes a
                    // moment after connecting (Chrome's preconnect sockets) loses the redirect.
                    // A setup error here is this socket's (macOS answers EINVAL to
                    // SO_RCVTIMEO when the peer already reset it): drop it, keep waiting.
                    if stream.set_nonblocking(false).is_err() || stream.set_read_timeout(Some(READ_TIMEOUT)).is_err() {
                        continue;
                    }
                    // No request line (a preconnect that never wrote, a timeout, an oversized
                    // line): drop the socket without an answer and keep waiting.
                    let Some(line) = read_request_line(&mut stream, cutoff) else { continue };
                    match accept_redirect(parse_redirect(&line), expected_state) {
                        Accept::Code(code) => {
                            respond(&mut stream, 200, self.pages.done);
                            return Ok(code);
                        }
                        Accept::Denied(error) => {
                            respond(&mut stream, 200, self.pages.denied);
                            return Err(format!("the provider refused: {error}"));
                        }
                        Accept::Ignore => respond(&mut stream, 404, "Not for Arvid."),
                    }
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(200)),
                // A connection that died in the backlog is not the listener's failure.
                Err(e) if matches!(e.kind(), ErrorKind::ConnectionAborted | ErrorKind::Interrupted | ErrorKind::ConnectionReset) => continue,
                Err(e) => return Err(format!("loopback: {e}")),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::sync::atomic::AtomicBool;
    use std::time::{Duration, Instant};

    #[test]
    fn parse_redirect_table() {
        assert_eq!(parse_redirect("GET /?state=st&code=4%2Fabc&scope=x HTTP/1.1"), Redirect::Code { code: "4/abc".into(), state: "st".into() });
        assert_eq!(parse_redirect("GET /?code=4%2Fabc HTTP/1.1"), Redirect::Other, "a code without a state is not accepted");
        assert_eq!(parse_redirect("GET /?error=access_denied&state=st HTTP/1.1"), Redirect::Denied { error: "access_denied".into(), state: "st".into() });
        assert_eq!(parse_redirect("GET /?error=access_denied HTTP/1.1"), Redirect::Other, "a denial without a state is not ours either");
        assert_eq!(parse_redirect("GET /favicon.ico HTTP/1.1"), Redirect::Other);
        assert_eq!(parse_redirect(""), Redirect::Other);
        assert_eq!(parse_redirect("POST / HTTP/1.1"), Redirect::Other);
    }

    #[test]
    fn only_a_code_under_the_expected_state_is_accepted() {
        let code = |state: &str| Redirect::Code { code: "c".into(), state: state.into() };
        assert_eq!(accept_redirect(code("st"), "st"), Accept::Code("c".into()));
        assert_eq!(accept_redirect(code("other"), "st"), Accept::Ignore, "a code under a wrong state is a stranger's answer");
        let denied = |state: &str| Redirect::Denied { error: "access_denied".into(), state: state.into() };
        assert_eq!(accept_redirect(denied("st"), "st"), Accept::Denied("access_denied".into()));
        assert_eq!(accept_redirect(denied("other"), "st"), Accept::Ignore, "a stale tab's denial must not end OUR sign-in");
        assert_eq!(accept_redirect(Redirect::Other, "st"), Accept::Ignore);
    }

    const TEST_PAGES: Pages = Pages { done: "<p>the caller's done page</p>", denied: "<p>the caller's denied page</p>" };

    fn knock(uri: &str, path: &str) -> String {
        let port: u16 = uri.rsplit(':').next().unwrap().parse().unwrap();
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(s, "GET {path} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
        let mut out = String::new();
        let _ = s.read_to_string(&mut out);
        out
    }

    #[test]
    fn the_listener_answers_a_stranger_and_keeps_waiting_for_the_real_redirect() {
        let lb = Loopback::bind(TEST_PAGES).unwrap();
        let uri = lb.redirect_uri();
        assert!(uri.starts_with("http://127.0.0.1:"));
        let cancel = AtomicBool::new(false);
        let client = std::thread::spawn({
            let uri = uri.clone();
            move || {
                let a = knock(&uri, "/favicon.ico");
                let b = knock(&uri, "/?state=wrong&code=nope");
                let c = knock(&uri, "/?state=st&code=real");
                (a, b, c)
            }
        });
        let code = lb.wait_for_code("st", &cancel, Instant::now() + Duration::from_secs(10)).unwrap();
        assert_eq!(code, "real");
        let (a, b, c) = client.join().unwrap();
        assert!(a.starts_with("HTTP/1.1 404") && b.starts_with("HTTP/1.1 404"), "a stranger and a wrong state get 404 and are ignored");
        assert!(c.starts_with("HTTP/1.1 200") && c.contains("the caller's done page"), "the real redirect gets the caller's done page");
    }

    #[test]
    fn a_denial_gets_the_callers_denied_page_and_ends_the_wait() {
        let lb = Loopback::bind(TEST_PAGES).unwrap();
        let uri = lb.redirect_uri();
        let cancel = AtomicBool::new(false);
        let client = std::thread::spawn(move || knock(&uri, "/?error=access_denied&state=st"));
        assert_eq!(lb.wait_for_code("st", &cancel, Instant::now() + Duration::from_secs(10)), Err("the provider refused: access_denied".to_string()));
        assert!(client.join().unwrap().contains("the caller's denied page"));
    }

    /// macOS: an accepted socket inherits O_NONBLOCK from the non-blocking listener, so
    /// without `set_nonblocking(false)` the read answers WouldBlock at once, the request
    /// line is empty, and the real redirect is answered 404 and lost. (On Linux an
    /// accepted socket does not inherit it — the test is red there only on macOS,
    /// which is where it runs: the Mac and `pr-rust`'s macOS runner.)
    #[test]
    fn a_redirect_written_after_a_pause_is_still_read() {
        let lb = Loopback::bind(TEST_PAGES).unwrap();
        let port: u16 = lb.redirect_uri().rsplit(':').next().unwrap().parse().unwrap();
        let cancel = AtomicBool::new(false);
        let client = std::thread::spawn(move || {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            std::thread::sleep(Duration::from_millis(300));
            write!(s, "GET /?state=st&code=late HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
            let mut out = String::new();
            let _ = s.read_to_string(&mut out);
            out
        });
        assert_eq!(lb.wait_for_code("st", &cancel, Instant::now() + Duration::from_secs(5)), Ok("late".to_string()));
        assert!(client.join().unwrap().starts_with("HTTP/1.1 200"));
    }

    /// Chrome opens preconnect sockets to the redirect host and may never write on
    /// them. Such a socket costs the wait at most the 2 s read timeout, is dropped
    /// WITHOUT an answer, and does not end the wait.
    #[test]
    fn an_idle_preconnect_socket_does_not_end_the_wait() {
        let lb = Loopback::bind(TEST_PAGES).unwrap();
        let port: u16 = lb.redirect_uri().rsplit(':').next().unwrap().parse().unwrap();
        let cancel = AtomicBool::new(false);
        let client = std::thread::spawn(move || {
            let mut idle = TcpStream::connect(("127.0.0.1", port)).unwrap(); // accepted first, never written to
            let real = knock(&format!("http://127.0.0.1:{port}"), "/?state=st&code=real");
            let mut idle_out = String::new();
            let _ = idle.read_to_string(&mut idle_out); // the listener closed it after its read timeout
            (real, idle_out)
        });
        assert_eq!(lb.wait_for_code("st", &cancel, Instant::now() + Duration::from_secs(10)), Ok("real".to_string()));
        let (real, idle_out) = client.join().unwrap();
        assert!(real.starts_with("HTTP/1.1 200"));
        assert_eq!(idle_out, "", "a socket that sent no request line gets no answer, not a 404");
    }

    #[test]
    fn cancel_and_deadline_end_the_wait() {
        let lb = Loopback::bind(TEST_PAGES).unwrap();
        let cancel = AtomicBool::new(true);
        assert_eq!(lb.wait_for_code("st", &cancel, Instant::now() + Duration::from_secs(10)), Err(CANCELLED.to_string()));
        let cancel = AtomicBool::new(false);
        assert_eq!(lb.wait_for_code("st", &cancel, Instant::now() - Duration::from_secs(1)), Err("no answer from the browser".to_string()));
    }
}
