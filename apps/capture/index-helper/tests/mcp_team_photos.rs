//! A colleague's photo through the door, with a stand-in for the running Arvid where Arvid listens beside the index:
//! the door asks it for exactly the meeting's id and the picture's name and sends the photo it answers, with the
//! description, after reading its header again; a photo over 1 MiB comes as a smaller JPEG copy; one over the limits
//! or of another form never comes; with Arvid closed the door says to open Arvid, with any other failure (a connection
//! the system refuses among them) one other plain line; it asks at most ten times a minute; it reaches only its own edition's Arvid and opens a connection in
//! one file only; the answer is read only in its one form; a peer that never answers is left after the wait. Nothing
//! of the meeting reaches the door's log. Made-up names only.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;
#[path = "support/team.rs"]
mod team;
#[cfg(unix)]
#[path = "support/arvid.rs"]
mod arvid;

use std::ffi::OsStr;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};

use arvid_index::mcp::{default_index, APP_ID};
use arvid_index::mcp_arvid::{channel_dir, pipe_name, read_answer, Asked, Window, MAX_HEAD_BYTES, MAX_PICTURE_BYTES, PER_MINUTE, PIPE_FILE, SOCKET, WAIT};
use image::{GenericImageView, ImageFormat, Rgb, RgbImage};
use serde_json::{json, Value};

use door::{assert_fields, b64decode, not_found_meeting, set_meta, team_on, Answer, Door, UPDATED_MS};
use fixtures::write;
use team::{build_team, fetched, team_id, team_tree, Team, KARI, KARI_MEETING};

const TEAM_PICTURE: &str = "This picture is from a colleague's meeting and could not be fetched from the company's storage right now. Use its description.";
const OPEN_ARVID: &str = "This picture is from a colleague's meeting and is kept in the company's storage. Arvid fetches it only while Arvid is open on this computer: ask the person to open Arvid, then try again. Until then, use its description.";

/// The team tree with Kari's two pictures described, scanned with `--team`.
fn ready() -> Team {
    let t = team_tree();
    write(&t.folder(KARI, KARI_MEETING), "visual.txt", "[10:10:00] photo_01.jpg: En tavle med budsjettet for fjellet.\n[10:20:00] photo_02.png: Et lysbilde med prisene.\n");
    build_team(&t, true);
    set_meta(&t.f.index, "last_read_at", &UPDATED_MS.to_string());
    fetched(&t, UPDATED_MS);
    t
}

/// Where Arvid listens for this fixture's index: `<tmp>/door`.
fn door_dir(t: &Team) -> PathBuf {
    channel_dir(&t.f.index).expect("the fixture's index folder is named index")
}

fn gradient(w: u32, h: u32) -> RgbImage {
    RgbImage::from_fn(w, h, |x, y| Rgb([(x % 251) as u8, (y % 241) as u8, 128]))
}

fn jpeg_of(w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90).encode_image(&gradient(w, h)).unwrap();
    out
}

fn png_of(w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::new();
    gradient(w, h).write_to(&mut Cursor::new(&mut out), ImageFormat::Png).unwrap();
    out
}

/// A JPEG over 1 MiB whose pixels are few: 17 empty comment segments after its start.
fn padded_jpeg(w: u32, h: u32) -> Vec<u8> {
    let plain = jpeg_of(w, h);
    let mut out = plain[..2].to_vec();
    for _ in 0..17 {
        out.extend_from_slice(&[0xFF, 0xFE, 0xFF, 0xFF]);
        out.extend(std::iter::repeat(0u8).take(0xFFFF - 2));
    }
    out.extend_from_slice(&plain[2..]);
    out
}

fn ask_photo(d: &mut Door, n: i64, file: &str) -> Answer {
    d.tool(n, "get_picture", json!({"meeting_id": team_id(KARI, KARI_MEETING), "file": file}))
}

/// A refused photo's answer: its reason and message, after checking it carries no image, no rule and no path.
fn refused(a: &Answer, description: &str) -> (String, String) {
    let b = a.ok().clone();
    assert!(a.images().is_empty() && a.rule().is_none(), "{b}");
    assert_eq!(b["description"], description);
    for key in ["path", "bytes", "mime_type", "preview", "preview_bytes"] {
        assert!(b.get(key).is_none(), "{key}: {b}");
    }
    (b["reason"].as_str().unwrap().to_string(), b["message"].as_str().unwrap().to_string())
}

#[cfg(unix)]
#[test]
fn with_arvid_open_a_colleague_s_photo_comes_through_arvid_with_its_description() {
    let t = ready();
    let kari = team_id(KARI, KARI_MEETING);
    let photo = jpeg_of(40, 30);
    let a = arvid::Arvid::listen(&door_dir(&t), vec![arvid::Say::Photo("image/jpeg", photo.clone())]);
    let proxy = OsStr::new("http://127.0.0.1:9");
    let mut d = Door::spawn(
        &[OsStr::new("mcp"), OsStr::new("--index"), t.f.index.as_os_str()],
        &[("HTTPS_PROXY", Some(proxy)), ("https_proxy", Some(proxy)), ("ALL_PROXY", Some(proxy))],
    );
    let got = ask_photo(&mut d, 1, "photo_01.jpg");
    if !team_on() {
        got.failed("not_found", &not_found_meeting(&kari));
        assert_eq!(d.finish(), Some(0));
        assert!(a.end().is_empty(), "outside team mode Arvid is never asked");
        return;
    }
    let b = got.ok().clone();
    assert_eq!(got.images().len(), 1);
    assert_eq!(got.images()[0]["mimeType"], "image/jpeg");
    assert_eq!(b64decode(got.images()[0]["data"].as_str().unwrap()), photo, "the photo as Arvid answered it");
    assert_eq!((b["file"].clone(), b["kind"].clone(), b["description"].clone()), (json!("photo_01.jpg"), json!("photo"), json!("En tavle med budsjettet for fjellet.")));
    assert_eq!((b["mime_type"].clone(), b["bytes"].clone()), (json!("image/jpeg"), json!(photo.len())));
    assert_eq!(b["recorded_by"], "Kari Nordmann <kari@example.com>");
    for key in ["path", "reason", "message", "preview", "preview_bytes"] {
        assert!(b.get(key).is_none(), "{key}: {b}");
    }
    assert!(got.rule().is_some(), "the photo rule follows the picture");
    assert_fields("get_picture", &b);
    assert_eq!(d.finish(), Some(0));
    let log = d.stderr().to_lowercase();
    let asked = a.end();
    assert_eq!(asked.len(), 1);
    assert_eq!(serde_json::from_str::<Value>(&asked[0]).unwrap(), json!({"id": kari, "name": "photo_01.jpg"}), "the meeting's id and the picture's name, nothing else");
    for w in ["budsjett", "kari", "photo_01", "fjellet"] {
        assert!(!log.contains(w), "the door's log names {w}: {log}");
    }
}

#[cfg(unix)]
#[test]
fn a_photo_over_1_mib_comes_as_a_smaller_copy_and_one_over_the_limits_or_of_another_form_never_comes() {
    if !team_on() {
        return;
    }
    let t = ready();
    let big = padded_jpeg(1700, 100);
    assert!(big.len() > 1_048_576, "the fixture is over 1 MiB: {}", big.len());
    let a = arvid::Arvid::listen(
        &door_dir(&t),
        vec![
            arvid::Say::Photo("image/jpeg", big.clone()),
            arvid::Say::Photo("image/png", png_of(12_001, 1)),
            arvid::Say::Photo("image/png", jpeg_of(4, 3)),
        ],
    );
    let mut d = Door::start(&t.f.index);
    let copy = ask_photo(&mut d, 1, "photo_01.jpg");
    let b = copy.ok().clone();
    assert_eq!(copy.images().len(), 1);
    assert_eq!(copy.images()[0]["mimeType"], "image/jpeg");
    let sent = b64decode(copy.images()[0]["data"].as_str().unwrap());
    assert!(sent.len() <= 1_048_576, "{}", sent.len());
    assert_eq!(image::load_from_memory(&sent).expect("a JPEG").dimensions(), (1600, 94), "at most 1600 pixels on its long side");
    assert_eq!((b["preview"].clone(), b["preview_bytes"].clone(), b["bytes"].clone(), b["mime_type"].clone()), (json!(true), json!(sent.len()), json!(big.len()), json!("image/jpeg")));
    assert!(b.get("path").is_none(), "a colleague's photo has no path on this computer");
    for (n, why) in [(2, "a side over 12000 pixels, read from the header again at the door"), (3, "JPEG bytes Arvid said were a PNG")] {
        assert_eq!(refused(&ask_photo(&mut d, n, "photo_02.png"), "Et lysbilde med prisene."), ("team_storage".to_string(), TEAM_PICTURE.to_string()), "{why}");
    }
    assert_eq!(d.finish(), Some(0));
    assert_eq!(a.end().len(), 3);
}

#[cfg(unix)]
#[test]
fn with_arvid_closed_the_door_says_to_open_it_and_any_other_failure_gives_one_other_plain_line() {
    if !team_on() {
        return;
    }
    let t = ready();
    let closed = ("arvid_closed".to_string(), OPEN_ARVID.to_string());
    let other = ("team_storage".to_string(), TEAM_PICTURE.to_string());
    let whiteboard = "En tavle med budsjettet for fjellet.";
    let elsewhere = arvid::Arvid::listen(&t.f.dir.path().join("door-dev"), vec![arvid::Say::Photo("image/jpeg", jpeg_of(4, 3))]);
    let mut d = Door::start(&t.f.index);
    assert_eq!(refused(&ask_photo(&mut d, 1, "photo_01.jpg"), whiteboard), closed, "no Arvid beside this index");
    assert!(elsewhere.end().is_empty(), "another build's Arvid, in another folder, was never asked");
    fs::create_dir_all(door_dir(&t)).unwrap();
    drop(std::os::unix::net::UnixListener::bind(door_dir(&t).join(SOCKET)).unwrap());
    assert_eq!(refused(&ask_photo(&mut d, 2, "photo_01.jpg"), whiteboard), closed, "a socket left by an Arvid that quit");
    let a = arvid::Arvid::listen(&door_dir(&t), vec![arvid::Say::Error("off"), arvid::Say::Cut("image/jpeg", jpeg_of(4, 3), 100_000)]);
    assert_eq!(refused(&ask_photo(&mut d, 3, "photo_01.jpg"), whiteboard), other, "Arvid open, the photo not to be had");
    assert_eq!(refused(&ask_photo(&mut d, 4, "photo_01.jpg"), whiteboard), other, "Arvid gone mid-answer: never a cut image");
    assert_eq!(d.finish(), Some(0));
    assert_eq!(a.end().len(), 2);
}

#[cfg(unix)]
#[test]
fn one_door_asks_arvid_at_most_ten_times_a_minute() {
    if !team_on() {
        return;
    }
    assert_eq!(PER_MINUTE, 10);
    let t = ready();
    let photo = jpeg_of(4, 3);
    let a = arvid::Arvid::listen(&door_dir(&t), (0..11).map(|_| arvid::Say::Photo("image/jpeg", photo.clone())).collect());
    let mut d = Door::start(&t.f.index);
    for n in 1..=10 {
        assert_eq!(ask_photo(&mut d, n, "photo_01.jpg").images().len(), 1, "ask {n}");
    }
    let eleventh = ask_photo(&mut d, 11, "photo_01.jpg");
    assert_eq!(refused(&eleventh, "En tavle med budsjettet for fjellet."), ("team_storage".to_string(), TEAM_PICTURE.to_string()));
    assert_eq!(d.finish(), Some(0));
    assert_eq!(a.end().len(), 10, "the eleventh ask in the minute made no connection");
}

#[test]
fn the_connection_is_beside_the_index_in_this_edition_s_own_folder_and_arvid_names_the_same() {
    let app = PathBuf::from("a").join("app");
    assert_eq!(channel_dir(&app.join("index").join("meetings.sqlite")), Some(app.join("door")));
    assert_eq!(channel_dir(&app.join("index-dev").join("meetings.sqlite")), Some(app.join("door-dev")));
    for odd in [app.join("elsewhere").join("meetings.sqlite"), app.join("index").join("other.sqlite"), app.join("Index").join("meetings.sqlite"), PathBuf::from("meetings.sqlite")] {
        assert_eq!(channel_dir(&odd), None, "{odd:?}");
    }
    assert_eq!((SOCKET, PIPE_FILE), ("sock", "pipe"));
    let staging = option_env!("ARVID_EDITION") == Some("staging");
    assert_eq!(APP_ID, if staging { "com.meenorah.arvid.staging" } else { "com.meenorah.arvid.open" });
    let other = if staging { "com.meenorah.arvid.open" } else { "com.meenorah.arvid.staging" };
    let home = std::env::temp_dir();
    let var = |k: &str| (k == "HOME" || k == "LOCALAPPDATA").then(|| home.clone().into_os_string());
    if let Some(index) = default_index(APP_ID, &var) {
        let ch = channel_dir(&index).expect("the default index's folder is named index");
        assert!(ch.ends_with(Path::new(APP_ID).join("door")), "{ch:?}");
        assert!(!ch.to_string_lossy().contains(other), "never the other edition's Arvid: {ch:?}");
    }
    let arvid_side = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src-tauri/src/team_pictures/door.rs")).expect("Arvid's side of the connection");
    for w in ["\"door\"", "\"door-dev\"", "\"sock\"", "\"pipe\""] {
        assert!(arvid_side.contains(w), "Arvid names {w} too");
    }
    let good = "arvid-door-0123456789abcdef0123456789abcdef";
    assert_eq!(pipe_name(good), Some(good));
    for bad in [
        "",
        "arvid-door-",
        "arvid-door-0123456789ABCDEF0123456789ABCDEF",
        "arvid-door-0123456789abcdef0123456789abcde",
        "arvid-door-0123456789abcdef0123456789abcdef0",
        "arvid-door-0123456789abcdef0123456789abcdef\n",
        "arvid-door-0123456789abcdef0123456789abcdeg",
        "..\\arvid-door-0123456789abcdef0123456789abcdef",
        "other-door-0123456789abcdef0123456789abcdef",
    ] {
        assert_eq!(pipe_name(bad), None, "{bad:?}");
    }
}

#[cfg(unix)]
#[test]
fn a_peer_that_never_answers_is_left_after_the_wait() {
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::time::{Duration, Instant};

    assert_eq!(WAIT, Duration::from_secs(30));
    let t = tempfile::tempdir().unwrap();
    let dir = t.path().join("door");
    fs::create_dir_all(&dir).unwrap();
    let listener = UnixListener::bind(dir.join(SOCKET)).unwrap();
    let (hold, held) = std::sync::mpsc::channel::<()>();
    let peer = std::thread::spawn(move || {
        if let Ok((s, _)) = listener.accept() {
            let _ = held.recv_timeout(Duration::from_secs(10));
            drop(s);
        }
    });
    let started = Instant::now();
    assert_eq!(arvid_index::mcp_arvid::ask_at(&dir, "kari@example.com/x_2026-01-01_000000", "photo_01.jpg", Duration::from_millis(300)), Asked::Unavailable);
    assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
    drop(hold);
    let _ = UnixStream::connect(dir.join(SOCKET));
    peer.join().unwrap();
}

#[cfg(unix)]
#[test]
fn a_connection_the_system_refuses_is_not_told_as_arvid_closed() {
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::UnixListener;
    use std::time::Duration;

    let t = tempfile::tempdir().unwrap();
    let dir = t.path().join("door");
    fs::create_dir_all(&dir).unwrap();
    let ask = |dir: &Path| arvid_index::mcp_arvid::ask_at(dir, "kari@example.com/x_2026-01-01_000000", "photo_01.jpg", Duration::from_millis(300));
    assert_eq!(ask(&dir), Asked::Closed, "no socket: Arvid is not open");
    let _listening = UnixListener::bind(dir.join(SOCKET)).unwrap();
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o000)).unwrap();
    let refused = ask(&dir);
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(refused, Asked::Unavailable, "the system refused the connection, as a sandbox or a folder of another owner would: Arvid may be open, so not the line asking to open it");
}

#[test]
fn an_answer_is_taken_only_in_its_one_form() {
    assert_eq!(MAX_PICTURE_BYTES, 32 * 1024 * 1024);
    let head = |mime: &str, n: usize| format!("{{\"ok\":{{\"mime\":\"{mime}\",\"bytes\":{n}}}}}\n");
    let with = |h: &str, body: &[u8]| [h.as_bytes(), body].concat();
    let photo = b"\xFF\xD8\xFF-photo".to_vec();
    assert_eq!(read_answer(&mut Cursor::new(with(&head("image/jpeg", photo.len()), &photo)), "photo_01.jpg"), Asked::Photo { mime: "image/jpeg", bytes: photo.clone() });
    let full = vec![0xFFu8; MAX_PICTURE_BYTES];
    assert_eq!(read_answer(&mut Cursor::new(with(&head("image/png", full.len()), &full)), "photo_02.png"), Asked::Photo { mime: "image/png", bytes: full }, "exactly 32 MiB");
    let rows: Vec<(Vec<u8>, &str)> = vec![
        (with(&head("image/jpeg", photo.len() + 1), &photo), "fewer bytes than said: the peer died"),
        (with(&head("image/jpeg", MAX_PICTURE_BYTES + 1), &photo), "one byte over 32 MiB"),
        (with(&head("image/jpeg", 0), b""), "no bytes"),
        (with(&head("image/png", photo.len()), &photo), "not the name's type"),
        (with(&format!("{{\"ok\":{{\"mime\":\"image/jpeg\",\"bytes\":{},\"path\":\"/x\"}}}}\n", photo.len()), &photo), "a key more"),
        (with("{\"ok\":{\"mime\":\"image/jpeg\",\"bytes\":\"9\"}}\n", &photo), "a size that is not a number"),
        (with("{\"error\":\"off\"}\n", b""), "an error"),
        (with(&format!("{}\n", " ".repeat(300)), &photo), "a first line over 256 bytes"),
        (with("not json\n", &photo), "not JSON"),
        (Vec::new(), "nothing"),
    ];
    for (bytes, why) in rows {
        assert_eq!(read_answer(&mut Cursor::new(bytes), "photo_01.jpg"), Asked::Unavailable, "{why}");
    }
}

#[test]
fn the_window_of_ten_a_minute_holds_at_and_over_its_bound() {
    let mut w = Window::default();
    for i in 0..10 {
        assert!(w.admit(1_000 + i), "ask {i}");
    }
    assert!(!w.admit(1_010), "the eleventh in the minute");
    assert!(!w.admit(60_999), "still within a minute of the first");
    assert!(w.admit(61_000), "a minute after the first: its place is free");
    assert!(!w.admit(61_000), "and taken again");
    assert!(w.admit(121_001), "much later");
}

#[test]
fn the_door_opens_one_local_connection_to_its_own_arvid_and_only_in_one_file() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = vec![];
    let mut todo = vec![src.clone()];
    while let Some(d) = todo.pop() {
        for e in fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                todo.push(p);
            } else if p.extension().is_some_and(|x| x == "rs") {
                files.push(p);
            }
        }
    }
    assert!(files.len() > 20, "the walk found {} files", files.len());
    for p in &files {
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        let text = fs::read_to_string(p).unwrap();
        for w in ["std::net", "TcpStream", "TcpListener", "UdpSocket", "libc::socket", "WSASocket", "connect(", "UnixListener", "UnixDatagram", ".bind("] {
            assert!(!text.contains(w), "{name}: {w}");
        }
        if name != "mcp_arvid.rs" {
            for w in ["UnixStream", "connect_addr", r"\\.\pipe\"] {
                assert!(!text.contains(w), "{name} opens a connection: {w}");
            }
        }
    }
    let arvid_rs = fs::read_to_string(src.join("mcp_arvid.rs")).unwrap();
    assert_eq!(arvid_rs.matches("UnixStream::connect_addr(").count(), 1, "one connection on a Mac");
    assert_eq!(arvid_rs.matches(r"\\.\pipe\").count(), 1, "one pipe on Windows");
    let flat: String = arvid_rs.split_whitespace().collect();
    let calls: Vec<&str> = flat.match_indices("ask_at(").filter(|&(i, _)| !flat[..i].ends_with("fn")).map(|(i, _)| flat[i..].split_once(')').map_or("", |(c, _)| c)).collect();
    assert_eq!(calls.len(), 1, "the door asks Arvid in one place: {calls:?}");
    assert!(calls[0].ends_with(",WAIT"), "and with its one wait bound: {calls:?}");
    for w in ["constSECURITY_IDENTIFICATION:u32=0x0001_0000;", ".read(true).write(true).security_qos_flags(SECURITY_IDENTIFICATION)"] {
        assert!(flat.contains(w), "the pipe is opened so that the server at its name can learn who asks but never act as the person: {w}");
    }
    let md = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/TOOLS.md")).unwrap();
    let flat = md.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(
        flat.contains("asks the running Arvid of the same edition for a colleague's picture over a local connection that only this person's Arvid answers, opens no network connection"),
        "TOOLS.md says what the door's one connection is"
    );
}

#[cfg(unix)]
#[test]
fn a_peer_that_trickles_its_answer_is_left_when_the_whole_wait_is_over() {
    use std::io::Write;
    use std::os::unix::net::UnixListener;
    use std::time::{Duration, Instant};

    let t = tempfile::tempdir().unwrap();
    let dir = t.path().join("door");
    fs::create_dir_all(&dir).unwrap();
    let listener = UnixListener::bind(dir.join(SOCKET)).unwrap();
    let (stop, stopped) = std::sync::mpsc::channel::<()>();
    let peer = std::thread::spawn(move || {
        if let Ok((mut s, _)) = listener.accept() {
            // One space of a first line every 50 ms, for at most 3 seconds: every read comes well within the wait.
            for _ in 0..60 {
                if s.write_all(b" ").is_err() || stopped.recv_timeout(Duration::from_millis(50)) != Err(std::sync::mpsc::RecvTimeoutError::Timeout) {
                    break;
                }
            }
        }
    });
    let started = Instant::now();
    assert_eq!(arvid_index::mcp_arvid::ask_at(&dir, "kari@example.com/x_2026-01-01_000000", "photo_01.jpg", Duration::from_millis(300)), Asked::Unavailable);
    assert!(started.elapsed() < Duration::from_secs(2), "the wait is for the whole answer, not for each read: {:?}", started.elapsed());
    drop(stop);
    peer.join().unwrap();
}

#[test]
fn an_answer_s_first_line_is_taken_up_to_256_bytes_and_its_size_only_as_a_whole_number() {
    assert_eq!(MAX_HEAD_BYTES, 256);
    let photo = b"\xFF\xD8\xFF-photo".to_vec();
    let line = |n: usize| {
        let open = format!("{{\"ok\":{{\"mime\":\"image/jpeg\",\"bytes\":{}}}", photo.len());
        format!("{open}{}}}\n", " ".repeat(n - open.len() - 1))
    };
    assert_eq!(line(256).len(), 257);
    let at = [line(256).as_bytes(), &photo].concat();
    assert_eq!(read_answer(&mut Cursor::new(at), "photo_01.jpg"), Asked::Photo { mime: "image/jpeg", bytes: photo.clone() }, "256 bytes");
    let over = [line(257).as_bytes(), &photo].concat();
    assert_eq!(read_answer(&mut Cursor::new(over), "photo_01.jpg"), Asked::Unavailable, "257 bytes");
    for size in ["-9", "9.0", "9e0", "null", "18446744073709551616"] {
        let head = format!("{{\"ok\":{{\"mime\":\"image/jpeg\",\"bytes\":{size}}}}}\n");
        assert_eq!(read_answer(&mut Cursor::new([head.as_bytes(), &photo].concat()), "photo_01.jpg"), Asked::Unavailable, "{size}");
    }
}
