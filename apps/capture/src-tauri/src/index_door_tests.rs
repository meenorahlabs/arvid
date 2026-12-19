//! Arvid's side of the door's local connection, for the photos an assistant asks for: a request is one line with
//! exactly a meeting id and a picture name; each connection gets one answer in its fixed form and nothing more; a
//! request that does not come in time and an answer that takes too long end the connection; the folder is the
//! edition's own, beside its index and team area. On a Mac the folder is closed to its owner, a stale socket is
//! replaced and a fetch that panics closes only its own connection; on Windows the pipe has a random name kept in that
//! folder. Its name holds `index_`, the filter of CI's Windows job, so the pipe's test runs there. Wired from `lib.rs`
//! as `#[cfg(test)] mod index_door_tests;`.

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::team_pictures::door::{dir, head_of, request_of, serve_one, ANSWER_MS, MAX_REQUEST_BYTES, PIPE_FILE, REQUEST_MS, SOCKET, WRITE_MS};
use crate::team_pictures::{Code, Picture};

const ID: &str = "kari@example.com/budget-review_2026-12-18_150000";

fn photo() -> Picture {
    Picture { bytes: b"\xFF\xD8\xFF-the-photo".to_vec(), mime: "image/jpeg" }
}

fn request() -> String {
    format!("{{\"id\":\"{ID}\",\"name\":\"photo_01.jpg\"}}\n")
}

#[test]
fn a_request_is_one_line_holding_exactly_a_meeting_id_and_a_picture_name() {
    let line = request();
    assert_eq!(request_of(line.trim_end().as_bytes()), Some((ID.to_string(), "photo_01.jpg".to_string())));
    for bad in [
        "",
        "{}",
        r#"{"id":"a/b"}"#,
        r#"{"name":"photo_01.jpg"}"#,
        r#"{"id":"a/b","name":"photo_01.jpg","path":"/Users/kari"}"#,
        r#"{"id":"a/b","name":"photo_01.jpg","token":"t"}"#,
        r#"{"id":"a/b","url":"https://acme.example.com/x"}"#,
        r#"{"id":1,"name":"photo_01.jpg"}"#,
        r#"{"id":"a/b","name":null}"#,
        r#"["a/b","photo_01.jpg"]"#,
        "id=a/b name=photo_01.jpg",
        r#"{"id":"a/b","name":"photo_01.jpg"} and more"#,
    ] {
        assert_eq!(request_of(bad.as_bytes()), None, "{bad:?}");
    }
    let padded = |n: usize| format!(r#"{{"id":"{}","name":"photo_01.jpg"}}"#, "a".repeat(n));
    let bare = padded(0).len();
    assert_eq!(MAX_REQUEST_BYTES, 1024);
    assert!(request_of(padded(MAX_REQUEST_BYTES - bare).as_bytes()).is_some(), "exactly 1,024 bytes");
    assert_eq!(request_of(padded(MAX_REQUEST_BYTES - bare + 1).as_bytes()), None, "1,025 bytes");
    assert_eq!(request_of(b"{\"id\":\"a/b\",\"name\":\"photo_01.jpg\xFF\"}"), None, "not UTF-8");
}

#[test]
fn one_connection_gets_one_answer_in_its_fixed_form_and_a_second_request_is_never_read() {
    assert_eq!(head_of(&Ok(photo())), format!("{{\"ok\":{{\"mime\":\"image/jpeg\",\"bytes\":{}}}}}\n", photo().bytes.len()).into_bytes());
    assert_eq!(head_of(&Err(Code::Md5)), b"{\"error\":\"md5\"}\n".to_vec());
    assert_eq!(head_of(&Err(Code::Storage("AuthorizationFailure".into()))), b"{\"error\":\"storage\"}\n".to_vec(), "no storage code leaves Arvid");
    tauri::async_runtime::block_on(async {
        let asked = std::cell::RefCell::new(Vec::new());
        let two = format!("{}{}", request(), request().replace("photo_01.jpg", "photo_02.png"));
        let (mut client, server) = tokio::io::duplex(64 * 1024);
        let (_, got) = tokio::join!(
            serve_one(server, |id, name| {
                asked.borrow_mut().push((id, name));
                async { Ok(photo()) }
            }),
            async {
                client.write_all(two.as_bytes()).await.unwrap();
                let mut v = Vec::new();
                tokio::time::timeout(Duration::from_secs(10), client.read_to_end(&mut v)).await.expect("Arvid closes after its answer").unwrap();
                v
            }
        );
        assert_eq!(got, [head_of(&Ok(photo())), photo().bytes].concat());
        assert_eq!(*asked.borrow(), [(ID.to_string(), "photo_01.jpg".to_string())], "one photo per connection");
        let (mut client, server) = tokio::io::duplex(1024);
        let (_, got) = tokio::join!(serve_one(server, |_, _| async { Err(Code::NotFound) }), async {
            client.write_all(two.as_bytes()).await.unwrap();
            let mut v = Vec::new();
            let _ = tokio::time::timeout(Duration::from_secs(10), client.read_to_end(&mut v)).await.expect("bounded");
            v
        });
        assert_eq!(got, b"{\"error\":\"not_found\"}\n");
    });
}

#[tokio::test(start_paused = true)]
async fn a_request_that_does_not_come_in_time_and_an_answer_or_a_write_that_takes_too_long_end_the_connection() {
    assert_eq!((REQUEST_MS, ANSWER_MS, WRITE_MS), (2_000, 25_000, 10_000));
    let started = tokio::time::Instant::now();
    let (mut client, server) = tokio::io::duplex(1024);
    let (_, got) = tokio::join!(serve_one(server, |_, _| async { Ok(photo()) }), async {
        let mut v = Vec::new();
        let _ = client.read_to_end(&mut v).await;
        v
    });
    assert!(got.is_empty(), "nothing is answered to a peer that sends nothing");
    let waited = started.elapsed();
    assert!(waited >= Duration::from_millis(REQUEST_MS) && waited < Duration::from_millis(REQUEST_MS + 1_000), "{waited:?}");

    let (mut client, server) = tokio::io::duplex(1024);
    client.write_all(b"{\"id\":\"kari@example.com/x_2026-01-01_000000\",").await.unwrap();
    let (_, got) = tokio::join!(serve_one(server, |_, _| async { Ok(photo()) }), async {
        let mut v = Vec::new();
        let _ = client.read_to_end(&mut v).await;
        v
    });
    assert!(got.is_empty(), "a request that never ends is closed with nothing");

    let started = tokio::time::Instant::now();
    let (mut client, server) = tokio::io::duplex(1024);
    let (_, got) = tokio::join!(serve_one(server, |_, _| std::future::pending::<Result<Picture, Code>>()), async {
        client.write_all(request().as_bytes()).await.unwrap();
        let mut v = Vec::new();
        let _ = client.read_to_end(&mut v).await;
        v
    });
    assert_eq!(got, b"{\"error\":\"timeout\"}\n");
    assert!(started.elapsed() >= Duration::from_millis(ANSWER_MS));

    let big = Picture { bytes: vec![7u8; 64 * 1024], mime: "image/jpeg" };
    let whole = head_of(&Ok(big.clone())).len() + big.bytes.len();
    let (mut client, server) = tokio::io::duplex(1024);
    let (_, got) = tokio::join!(serve_one(server, move |_, _| async move { Ok(big) }), async {
        client.write_all(request().as_bytes()).await.unwrap();
        tokio::time::sleep(Duration::from_millis(WRITE_MS + 1_000)).await;
        let mut v = Vec::new();
        let _ = client.read_to_end(&mut v).await;
        v
    });
    assert!(got.len() < whole, "a peer that does not read is left after the write's bound ({} of {whole} bytes)", got.len());
}

#[cfg(unix)]
#[test]
fn on_a_mac_arvid_listens_in_a_folder_only_its_owner_opens_replaces_a_stale_socket_and_outlives_a_fetch_that_panics() {
    use std::os::unix::fs::{FileTypeExt, PermissionsExt};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use crate::team_pictures::listen::{bind, serve};

    let t = tempfile::tempdir().unwrap();
    let d = dir(t.path(), false);
    std::fs::create_dir_all(&d).unwrap();
    std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(d.join(SOCKET), b"left by a crash").unwrap();
    tauri::async_runtime::block_on(async {
        let listener = bind(&d).expect("binds over the stale file");
        assert_eq!(std::fs::metadata(&d).unwrap().permissions().mode() & 0o777, 0o700);
        assert!(std::fs::symlink_metadata(d.join(SOCKET)).unwrap().file_type().is_socket());
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = calls.clone();
        let server = tokio::spawn(serve(listener, move |_id, _name| {
            let n = seen.fetch_add(1, Ordering::SeqCst);
            async move {
                assert!(n > 0, "the first fetch panics");
                Ok(photo())
            }
        }));
        let ask = || async {
            let mut s = tokio::net::UnixStream::connect(d.join(SOCKET)).await.unwrap();
            s.write_all(request().as_bytes()).await.unwrap();
            let mut v = Vec::new();
            let _ = tokio::time::timeout(Duration::from_secs(10), s.read_to_end(&mut v)).await.expect("bounded");
            v
        };
        assert!(ask().await.is_empty(), "a fetch that panics closes its own connection with no answer");
        assert_eq!(ask().await, [head_of(&Ok(photo())), photo().bytes].concat(), "and the next connection is served");
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        server.abort();
    });
}

#[test]
fn the_door_folder_is_the_edition_s_own_beside_its_index_and_its_team_area() {
    let app = std::path::Path::new("/Users/kari/Library/Application Support/com.meenorah.arvid.staging");
    assert_eq!(dir(app, false), app.join("door"));
    assert_eq!(dir(app, true), app.join("door-dev"));
    assert_eq!((SOCKET, PIPE_FILE), ("sock", "pipe"));
    assert_eq!(crate::team_area::area::dir(app, false).parent(), Some(app), "beside the team area");
    assert!(dir(app, false).join(SOCKET).as_os_str().len() <= 103, "the socket's path fits the Mac's limit for an ordinary account name");
}

#[cfg(windows)]
#[test]
fn on_windows_the_pipe_has_a_random_name_kept_in_the_door_folder_and_answers_one_request() {
    use std::io::{Read, Write};

    use crate::team_pictures::listen::{open_pipe, serve_pipe};

    let (one, two) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (d1, d2) = (dir(one.path(), false), dir(two.path(), false));
    tauri::async_runtime::block_on(async {
        let (server, name) = open_pipe(&d1).expect("the first instance");
        let (_other, name2) = open_pipe(&d2).expect("another");
        assert_ne!(name, name2, "a new random name each time");
        assert_eq!(std::fs::read_to_string(d1.join(PIPE_FILE)).unwrap(), name);
        let hex = name.strip_prefix("arvid-door-").expect("the name's form");
        assert!(hex.len() == 32 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)), "{name}");
        let squat = tokio::net::windows::named_pipe::ServerOptions::new().first_pipe_instance(true).create(format!(r"\\.\pipe\{name}"));
        assert!(squat.is_err(), "a second first instance of the name is refused");
        let task = tokio::spawn(serve_pipe(server, name.clone(), |_, _| async { Ok(photo()) }));
        let path = format!(r"\\.\pipe\{name}");
        let got = tokio::task::spawn_blocking(move || {
            let mut f = std::fs::OpenOptions::new().read(true).write(true).open(&path).unwrap();
            f.write_all(request().as_bytes()).unwrap();
            let mut v = Vec::new();
            let _ = f.read_to_end(&mut v);
            v
        });
        let got = tokio::time::timeout(Duration::from_secs(10), got).await.expect("bounded").unwrap();
        assert_eq!(got, [head_of(&Ok(photo())), photo().bytes].concat());
        task.abort();
    });
}

#[test]
fn a_request_line_of_exactly_1024_bytes_sent_in_many_pieces_is_answered_and_one_byte_more_is_closed_with_nothing() {
    let line = |n: usize| {
        let bare = r#"{"id":"","name":"photo_01.jpg"}"#.len();
        format!("{{\"id\":\"{}\",\"name\":\"photo_01.jpg\"}}\n", "a".repeat(n - bare))
    };
    tauri::async_runtime::block_on(async {
        for (n, answered) in [(MAX_REQUEST_BYTES, true), (MAX_REQUEST_BYTES + 1, false)] {
            let request = line(n);
            assert_eq!(request.len(), n + 1);
            let (mut client, server) = tokio::io::duplex(64);
            let (_, got) = tokio::join!(serve_one(server, |_, _| async { Ok(photo()) }), async {
                for piece in request.as_bytes().chunks(7) {
                    if client.write_all(piece).await.is_err() {
                        break;
                    }
                }
                let mut v = Vec::new();
                let _ = tokio::time::timeout(Duration::from_secs(10), client.read_to_end(&mut v)).await.expect("bounded");
                v
            });
            let want = if answered { [head_of(&Ok(photo())), photo().bytes].concat() } else { Vec::new() };
            assert_eq!(got, want, "{n} bytes");
        }
    });
}
