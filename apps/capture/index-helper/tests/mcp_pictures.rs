//! The door's pictures: `get_meeting` lists the picture files in the meeting's folder now, with Arvid's kind and
//! description from the index, and `get_picture` sends one of them as an MCP image block, or its path when it is
//! larger than 1 MiB or in another format. Only a name from that listing is opened, never a link (a picture or the
//! meeting folder itself), never a joined path; a refused read is a tool error with the path, and a folder that cannot
//! be listed falls back to the index's names. Nothing in the index or the folders changes, and the log names no
//! picture.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;

use std::fs;

use serde_json::{json, Value};

use door::{
    assert_fields, b64decode, built, not_found_file, not_found_meeting, not_found_picture, other_format, sha256,
    too_large, tree_hash, Door, MAX_TEXT_BYTES, PICTURE_MAX_BYTES,
};
use fixtures::{empty, tree, write, Fixture, ASK, DUAL, LINK, NORWEGIAN, UPLOAD};

/// The fixture tree with more files in `DUAL`: a GIF of 6 bytes and a WebP of 5 (base64 with no `=` and with one),
/// a PNG of exactly the cap and one of a byte more, a HEIC, an upper-case `.JPG`, a folder with a picture's name, and
/// files whose names are not pictures.
fn pictures() -> Fixture {
    let f = tree();
    let d = f.folder(DUAL);
    write(&d, "photo_03.gif", b"GIF89a");
    write(&d, "photo_04.webp", b"RIFF\x00");
    write(&d, "photo_05.png", vec![0x89u8; PICTURE_MAX_BYTES]);
    write(&d, "photo_06.png", vec![0x89u8; PICTURE_MAX_BYTES + 1]);
    write(&d, "photo_07.heic", b"hei");
    write(&d, "photo_08.JPG", [0xFFu8, 0xD8, 0xFF, 0xE0]);
    for name in ["photo_.jpg", "photo_9.jpeg.txt", "photo_10", "picture_01.jpg"] {
        write(&d, name, [0xFFu8, 0xD8]);
    }
    fs::create_dir(d.join("photo_11.jpg")).unwrap();
    f
}

/// Arvid's rule for a photo and for a screenshot as the door sends it with a picture: the lead, then the file's text.
fn photo_line() -> String {
    format!("Arvid's rule for meeting photos, which you keep to whenever you describe or discuss one: {}", include_str!("../src/picture_rules/photo.txt"))
}

fn screenshot_line() -> String {
    format!(
        "Arvid's rule for meeting screenshots, which you keep to whenever you describe or discuss one: {}",
        include_str!("../src/picture_rules/screenshot.txt")
    )
}

/// Asserts the answer's content ends with the JSON text and then exactly this rule text.
fn assert_rule(a: &door::Answer, want: &str, what: &str) {
    let content = a.result["content"].as_array().unwrap();
    let last = content.last().unwrap();
    assert_eq!((last["type"].as_str(), last["text"].as_str()), (Some("text"), Some(want)), "{what}: the rule is the last item");
    assert_eq!(a.rule().as_deref(), Some(want), "{what}");
    let texts = content.iter().filter(|b| b["type"] == "text").count();
    assert_eq!(texts, 2, "{what}: the JSON text and the rule text");
    let json_at = content.len() - 2;
    assert_eq!(content[json_at]["text"].as_str().map(|t| serde_json::from_str::<Value>(t).is_ok()), Some(true), "{what}: the JSON text comes before the rule");
}

fn get_picture(d: &mut Door, id: i64, meeting: &str, file: &str) -> door::Answer {
    d.tool(id, "get_picture", json!({"meeting_id": meeting, "file": file}))
}

/// The `file` names of `get_meeting`'s pictures.
fn picture_names(body: &Value) -> Vec<String> {
    body["pictures"].as_array().unwrap().iter().map(|p| p["file"].as_str().unwrap().to_string()).collect()
}

fn path_of(f: &Fixture, meeting: &str, file: &str) -> String {
    f.folder(meeting).join(file).to_str().unwrap().to_string()
}

#[test]
fn get_meeting_lists_the_pictures_with_their_kind_and_description() {
    let f = pictures();
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "get_meeting", json!({"meeting_id": DUAL}));
    let b = a.ok();
    assert_fields("get_meeting", b);
    assert_eq!(
        b["pictures"],
        json!([
            {"file": "photo_01.png", "kind": "screenshot", "description": "Slide: Pricing tiers\nBasic 49\nPro 99", "bytes": 4},
            {"file": "photo_02.jpg", "kind": "photo", "description": "A whiteboard with a timeline.", "bytes": 4},
            {"file": "photo_03.gif", "kind": "photo", "description": null, "bytes": 6},
            {"file": "photo_04.webp", "kind": "photo", "description": null, "bytes": 5},
            {"file": "photo_05.png", "kind": "photo", "description": null, "bytes": PICTURE_MAX_BYTES},
            {"file": "photo_06.png", "kind": "photo", "description": null, "bytes": PICTURE_MAX_BYTES + 1},
            {"file": "photo_07.heic", "kind": "photo", "description": null, "bytes": 3},
            {"file": "photo_08.JPG", "kind": "photo", "description": null, "bytes": 4}
        ]),
        "the folder's picture files now, in name order; no other name, no folder"
    );
    assert_eq!((b["photos"].clone(), b["screenshots"].clone()), (json!(1), json!(1)), "the counts stay the index's");
    assert!(b.get("cut").is_none(), "{b}");
    let n = d.tool(2, "get_meeting", json!({"meeting_id": NORWEGIAN}));
    assert_eq!(n.ok()["pictures"], json!([{"file": "photo_01.jpg", "kind": "photo", "description": "En tavle med tall.", "bytes": 4}]));
    let u = d.tool(3, "get_meeting", json!({"meeting_id": UPLOAD}));
    assert_eq!(
        u.ok()["pictures"],
        json!([
            {"file": "photo_01.jpg", "kind": "photo", "description": null, "bytes": 2},
            {"file": "photo_02.jpg", "kind": "photo", "description": null, "bytes": 2}
        ])
    );
    assert_eq!(d.tool(4, "get_meeting", json!({"meeting_id": LINK})).ok()["pictures"], json!([]));
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn get_picture_sends_the_picture_as_an_image_block_in_both_eras() {
    let f = pictures();
    built(&f);
    let mut d = Door::start(&f.index);
    let cases = [
        (DUAL, "photo_02.jpg", "image/jpeg"),
        (DUAL, "photo_01.png", "image/png"),
        (DUAL, "photo_03.gif", "image/gif"),
        (DUAL, "photo_04.webp", "image/webp"),
        (DUAL, "photo_08.JPG", "image/jpeg"),
        (UPLOAD, "photo_01.jpg", "image/jpeg"),
        (NORWEGIAN, "photo_01.jpg", "image/jpeg"),
    ];
    let mut id = 0;
    for (meeting, file, mime) in cases {
        let bytes = fs::read(f.folder(meeting).join(file)).unwrap();
        for modern in [false, true] {
            id += 1;
            let args = json!({"meeting_id": meeting, "file": file});
            let a = if modern { d.tool_modern(id, "get_picture", args) } else { d.tool(id, "get_picture", args) };
            let b = a.ok();
            assert_fields("get_picture", b);
            let content = a.result["content"].as_array().unwrap();
            assert_eq!((content.len(), content[0]["type"].as_str()), (3, Some("image")), "the picture first, then the text, then the rule");
            let want = if b["kind"] == "screenshot" { screenshot_line() } else { photo_line() };
            assert_rule(&a, &want, file);
            let images = a.images();
            assert_eq!(images[0]["mimeType"], mime, "{file}");
            assert_eq!(b64decode(images[0]["data"].as_str().unwrap()), bytes, "{file}");
            assert_eq!((b["meeting_id"].as_str(), b["file"].as_str(), b["mime_type"].as_str()), (Some(meeting), Some(file), Some(mime)));
            assert_eq!(b["bytes"], bytes.len());
            assert_eq!(b["date"].as_str().map(str::len), Some(16), "{b}");
            assert!(b.get("path").is_none() && b.get("reason").is_none(), "{b}");
            assert_eq!(a.result.get("resultType").is_some(), modern, "resultType on the modern answer only");
        }
    }
    let shot = get_picture(&mut d, 100, DUAL, "photo_01.png");
    assert_eq!((shot.ok()["kind"].as_str(), shot.ok()["description"].as_str()), (Some("screenshot"), Some("Slide: Pricing tiers\nBasic 49\nPro 99")));
    assert_rule(&shot, &screenshot_line(), "the screenshot");
    assert_ne!(screenshot_line(), photo_line());
    let board = get_picture(&mut d, 101, DUAL, "photo_02.jpg");
    assert_rule(&board, &photo_line(), "the photo");
    assert_eq!((board.ok()["kind"].as_str(), board.ok()["description"].as_str()), (Some("photo"), Some("A whiteboard with a timeline.")));
    let upload = get_picture(&mut d, 102, UPLOAD, "photo_01.jpg");
    assert_eq!(upload.ok()["description"], Value::Null);
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn a_large_or_other_picture_comes_back_as_its_path() {
    let f = pictures();
    built(&f);
    let mut d = Door::start(&f.index);
    let at_cap = get_picture(&mut d, 1, DUAL, "photo_05.png");
    let images = at_cap.images();
    assert_eq!(images.len(), 1, "exactly 1 MiB is sent");
    assert_eq!(b64decode(images[0]["data"].as_str().unwrap()).len(), PICTURE_MAX_BYTES);
    for (id, file, reason, bytes) in [(2, "photo_06.png", "too_large", PICTURE_MAX_BYTES + 1), (3, "photo_07.heic", "format", 3)] {
        let a = get_picture(&mut d, id, DUAL, file);
        let b = a.ok();
        assert_fields("get_picture", b);
        assert!(a.images().is_empty(), "{file} was sent as an image");
        let path = path_of(&f, DUAL, file);
        assert_eq!((b["file"].as_str(), b["reason"].as_str(), b["path"].as_str()), (Some(file), Some(reason), Some(path.as_str())));
        let message = if reason == "too_large" { too_large(&path) } else { other_format(&path) };
        assert_eq!(b["message"], message);
        assert_eq!(b["bytes"], bytes);
        assert!(b.get("mime_type").is_none(), "{b}");
        assert!(a.text_bytes <= MAX_TEXT_BYTES);
        let want = if b["kind"] == "screenshot" { screenshot_line() } else { photo_line() };
        assert_rule(&a, &want, file);
        assert_eq!(a.result["content"].as_array().unwrap().len(), 2, "{file}: no image, the JSON text and the rule");
    }
    let at_cap_rule = if at_cap.ok()["kind"] == "screenshot" { screenshot_line() } else { photo_line() };
    assert_rule(&at_cap, &at_cap_rule, "photo_05.png");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn only_a_listed_picture_is_sent() {
    let f = pictures();
    built(&f);
    let mut d = Door::start(&f.index);
    let absolute = path_of(&f, DUAL, "photo_02.jpg");
    let other = format!("../{NORWEGIAN}/photo_01.jpg");
    let mut id = 0;
    for bad in [
        "photo_.jpg",
        "photo_9.jpeg.txt",
        "photo_10",
        "photo_11.jpg",
        "picture_01.jpg",
        "notes.txt",
        "meeting.json",
        "audio_them.mp3",
        "photo_01.jpg",
        "PHOTO_02.JPG",
        "photo_02.jpg/../photo_01.png",
        "./photo_02.jpg",
        "/etc/hosts",
        other.as_str(),
        absolute.as_str(),
    ] {
        id += 1;
        get_picture(&mut d, id, DUAL, bad).failed("not_found", &not_found_picture(bad));
    }
    let up = format!("../{DUAL}");
    for bad in ["nope", ASK, "..", up.as_str()] {
        id += 1;
        get_picture(&mut d, id, bad, "photo_01.png").failed("not_found", &not_found_meeting(bad));
    }
    for (args, field) in [
        (json!({"meeting_id": DUAL}), "file"),
        (json!({"meeting_id": DUAL, "file": ""}), "file"),
        (json!({"file": "photo_01.png"}), "meeting_id"),
        (json!({"meeting_id": DUAL, "file": "photo_01.png", "size": "small"}), "size"),
    ] {
        id += 1;
        d.tool(id, "get_picture", args).invalid(field);
    }
    d.tool(90, "read_meeting", json!({"meeting_id": DUAL, "file": "photo_02.jpg"})).failed("not_found", &not_found_file("photo_02.jpg"));
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn a_picture_gone_since_the_listing_is_not_found() {
    let f = pictures();
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "get_meeting", json!({"meeting_id": DUAL}));
    assert!(picture_names(a.ok()).contains(&"photo_02.jpg".to_string()));
    fs::remove_file(f.folder(DUAL).join("photo_02.jpg")).unwrap();
    get_picture(&mut d, 2, DUAL, "photo_02.jpg").failed("not_found", &not_found_picture("photo_02.jpg"));
    let a = d.tool(3, "get_meeting", json!({"meeting_id": DUAL}));
    assert!(!picture_names(a.ok()).contains(&"photo_02.jpg".to_string()), "the listing is made anew");
    write(&f.folder(DUAL), "photo_12.png", [0x89u8, 0x50]);
    let a = get_picture(&mut d, 4, DUAL, "photo_12.png");
    assert_eq!(b64decode(a.images()[0]["data"].as_str().unwrap()), [0x89u8, 0x50], "a picture added since the scan is sent");
    fs::remove_dir_all(f.folder(UPLOAD)).unwrap();
    get_picture(&mut d, 5, UPLOAD, "photo_01.jpg").failed("not_found", &not_found_picture("photo_01.jpg"));
    let a = d.tool(6, "get_meeting", json!({"meeting_id": UPLOAD}));
    assert_eq!(a.ok()["pictures"], json!([]), "a folder gone: the index names no picture of this meeting");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn only_a_picture_that_is_answered_carries_the_rule() {
    let f = pictures();
    built(&f);
    let mut d = Door::start(&f.index);
    let answers = [
        get_picture(&mut d, 1, DUAL, "photo_99.jpg"),
        get_picture(&mut d, 2, "no-such-meeting", "photo_01.jpg"),
        d.tool(3, "get_picture", json!({"meeting_id": DUAL})),
        d.tool(4, "list_meetings", json!({})),
        d.tool(5, "search_meetings", json!({"query": "pricing"})),
        d.tool(6, "get_meeting", json!({"meeting_id": DUAL})),
        d.tool(7, "read_meeting", json!({"meeting_id": DUAL, "file": "transcript.txt"})),
    ];
    for (i, a) in answers.iter().enumerate() {
        assert_eq!(a.rule(), None, "answer {i} carries a rule");
        let texts = a.result["content"].as_array().unwrap().iter().filter(|b| b["type"] == "text").count();
        assert_eq!(texts, 1, "answer {i}: exactly one text block");
    }
    assert!(answers[0].is_error && answers[1].is_error && answers[2].is_error);
    assert_eq!(d.finish(), Some(0));
}

#[cfg(unix)]
#[test]
fn a_link_is_never_listed_or_sent() {
    use std::os::unix::fs::symlink;
    let f = pictures();
    built(&f);
    let outside = f.dir.path().join("utenfor.jpg");
    fs::write(&outside, [0xFFu8, 0xD8, 0xFF, 0xDB]).unwrap();
    let d_dir = f.folder(DUAL);
    symlink(f.folder(NORWEGIAN).join("photo_01.jpg"), d_dir.join("photo_13.jpg")).unwrap();
    symlink(&outside, d_dir.join("photo_14.jpg")).unwrap();
    symlink(d_dir.join("photo_02.jpg"), d_dir.join("photo_15.jpg")).unwrap();
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "get_meeting", json!({"meeting_id": DUAL}));
    for link in ["photo_13.jpg", "photo_14.jpg", "photo_15.jpg"] {
        assert!(!picture_names(a.ok()).contains(&link.to_string()), "{link} is listed");
    }
    for (i, link) in ["photo_13.jpg", "photo_14.jpg", "photo_15.jpg"].into_iter().enumerate() {
        get_picture(&mut d, i as i64 + 2, DUAL, link).failed("not_found", &not_found_picture(link));
    }
    assert_eq!(d.finish(), Some(0));
}

#[cfg(unix)]
#[test]
fn a_refused_read_answers_picture_unreadable_with_its_path() {
    use std::os::unix::fs::PermissionsExt;
    let f = pictures();
    built(&f);
    let dir = f.folder(DUAL);
    let file = dir.join("photo_02.jpg");
    let mut d = Door::start(&f.index);
    fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
    let path = path_of(&f, DUAL, "photo_02.jpg");
    get_picture(&mut d, 1, DUAL, "photo_02.jpg").failed("picture_unreadable", &format!("{}{path}", door::PICTURE_UNREADABLE));
    let a = d.tool(2, "get_meeting", json!({"meeting_id": DUAL}));
    let listed = a.ok()["pictures"].as_array().unwrap().iter().find(|p| p["file"] == "photo_02.jpg").cloned();
    assert_eq!(listed.map(|p| p["bytes"].clone()), Some(json!(4)), "a picture that cannot be opened is still listed");
    fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o000)).unwrap();
    let shot = path_of(&f, DUAL, "photo_01.png");
    get_picture(&mut d, 3, DUAL, "photo_01.png").failed("picture_unreadable", &format!("{}{shot}", door::PICTURE_UNREADABLE));
    let a = d.tool(4, "get_meeting", json!({"meeting_id": DUAL}));
    let b = a.ok().clone();
    let read = d.tool(5, "read_meeting", json!({"meeting_id": DUAL, "file": "transcript.txt"}));
    let read_ok = !read.is_error;
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(
        b["pictures"],
        json!([
            {"file": "photo_01.png", "kind": "screenshot", "description": "Slide: Pricing tiers\nBasic 49\nPro 99", "bytes": null},
            {"file": "photo_02.jpg", "kind": "photo", "description": "A whiteboard with a timeline.", "bytes": null}
        ]),
        "a folder that cannot be listed: the index's pictures, without sizes"
    );
    assert_eq!(b["title"], "Weekly with Acme");
    assert!(read_ok, "the meeting's text comes from the index and never needs the folder");
    assert_eq!(get_picture(&mut d, 6, DUAL, "photo_01.png").images().len(), 1, "sent again once the folder can be read");
    assert_eq!(d.finish(), Some(0));
}

#[cfg(unix)]
#[test]
fn a_meeting_folder_that_is_a_link_is_never_read() {
    use std::os::unix::fs::symlink;
    let f = pictures();
    built(&f);
    let aside = f.dir.path().join("utenfor").join(DUAL);
    fs::create_dir_all(aside.parent().unwrap()).unwrap();
    fs::rename(f.folder(DUAL), &aside).unwrap();
    symlink(&aside, f.events.join(DUAL)).unwrap();
    assert_eq!(fs::read(aside.join("photo_02.jpg")).unwrap().len(), 4, "the folder the link points at holds the picture");
    let mut d = Door::start(&f.index);
    let path = path_of(&f, DUAL, "photo_02.jpg");
    let a = get_picture(&mut d, 1, DUAL, "photo_02.jpg");
    assert!(a.images().is_empty(), "a picture was sent from the folder a link points at");
    a.failed("picture_unreadable", &format!("{}{path}", door::PICTURE_UNREADABLE));
    let b = d.tool(2, "get_meeting", json!({"meeting_id": DUAL}));
    assert_eq!(
        b.ok()["pictures"],
        json!([
            {"file": "photo_01.png", "kind": "screenshot", "description": "Slide: Pricing tiers\nBasic 49\nPro 99", "bytes": null},
            {"file": "photo_02.jpg", "kind": "photo", "description": "A whiteboard with a timeline.", "bytes": null}
        ]),
        "a meeting folder that is a link is not listed: the index's pictures, without sizes"
    );
    assert_eq!(d.finish(), Some(0));
    assert!(!d.stderr().contains("utenfor"), "the log names the folder: {}", d.stderr());
}

#[test]
fn a_meeting_with_many_pictures_is_cut_under_20000_bytes() {
    let f = empty();
    let id = "bilder_2026-01-08_100000";
    let dir = f.folder(id);
    write(&dir, "meeting.json", r#"{"schemaVersion":2,"name":"Bilder","startedAt":"2026-01-08T09:00:00.000Z"}"#);
    let mut visual = String::new();
    for i in 1..=300 {
        write(&dir, &format!("photo_{i:03}.jpg"), [0xFFu8, 0xD8, 0xFF]);
        visual.push_str(&format!("[10:00:00] photo_{i:03}.jpg: Bilde {i:03} {}\n", "beskrivelse ".repeat(8).trim_end()));
    }
    write(&dir, "visual.txt", visual);
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "get_meeting", json!({"meeting_id": id}));
    assert!(a.text_bytes <= MAX_TEXT_BYTES, "{} bytes", a.text_bytes);
    assert!(a.text_bytes > MAX_TEXT_BYTES - 300, "cut {} bytes early: one more picture of about 150 bytes would fit", MAX_TEXT_BYTES - a.text_bytes);
    let b = a.ok();
    assert_eq!(b["cut"], true);
    let names = picture_names(b);
    assert!(names.len() > 50 && names.len() < 300, "{} pictures listed", names.len());
    let want: Vec<String> = (1..=names.len()).map(|i| format!("photo_{i:03}.jpg")).collect();
    assert_eq!(names, want, "the first pictures in name order, none left out between");
    assert_eq!(b["photos"], 300);
    assert_eq!(get_picture(&mut d, 2, id, "photo_300.jpg").images().len(), 1, "a picture past the cut is still sent");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn pictures_leave_the_index_and_the_log_untouched() {
    let f = pictures();
    built(&f);
    let vectors = f.index.with_file_name("vectors.sqlite");
    let (index_before, vectors_before, events_before) = (sha256(&f.index), sha256(&vectors), tree_hash(&f.events));
    let mut d = Door::start(&f.index);
    let mut id = 0;
    for meeting in [DUAL, NORWEGIAN, UPLOAD, LINK] {
        id += 1;
        assert!(!d.tool(id, "get_meeting", json!({"meeting_id": meeting})).is_error);
    }
    for file in ["photo_01.png", "photo_02.jpg", "photo_05.png", "photo_06.png", "photo_07.heic"] {
        id += 1;
        assert!(!get_picture(&mut d, id, DUAL, file).is_error, "{file}");
    }
    get_picture(&mut d, 50, DUAL, "photo_99.jpg").failed("not_found", &not_found_picture("photo_99.jpg"));
    let sent = get_picture(&mut d, 51, NORWEGIAN, "photo_01.jpg");
    let data = sent.images()[0]["data"].as_str().unwrap().to_string();
    assert_eq!(d.finish(), Some(0));
    assert_eq!(sha256(&f.index), index_before, "the index changed");
    assert_eq!(sha256(&vectors), vectors_before, "vectors.sqlite changed");
    assert_eq!(tree_hash(&f.events), events_before, "the meeting folders changed");
    let log = d.stderr();
    let pictures: Vec<&str> = log.lines().filter(|l| l.contains("tool=get_picture")).map(|l| l.rsplit_once(" ms=").unwrap().0).collect();
    assert_eq!(
        pictures,
        [
            "arvid-index: mcp tool=get_picture result=ok items=1",
            "arvid-index: mcp tool=get_picture result=ok items=1",
            "arvid-index: mcp tool=get_picture result=ok items=1",
            "arvid-index: mcp tool=get_picture result=ok items=1",
            "arvid-index: mcp tool=get_picture result=ok items=1",
            "arvid-index: mcp tool=get_picture result=not_found items=0",
            "arvid-index: mcp tool=get_picture result=ok items=1",
        ]
    );
    let events = f.events.to_string_lossy().into_owned();
    for word in ["photo_", "png", "jpg", "heic", "image/", "Slide", "whiteboard", "tavle", DUAL, events.as_str(), data.as_str()] {
        assert!(!log.contains(word), "the log names {word:?}: {log}");
    }
}

#[test]
fn picture_answers_hold_exactly_their_fields() {
    use std::collections::BTreeSet;
    let f = pictures();
    built(&f);
    let mut d = Door::start(&f.index);
    let head = ["meeting_id", "title", "date", "file", "kind", "description", "bytes"];
    let image = get_picture(&mut d, 1, DUAL, "photo_02.jpg");
    let mut want: BTreeSet<&str> = head.into();
    want.insert("mime_type");
    assert_eq!(door::key_set(image.ok()), want);
    for (id, file) in [(2, "photo_06.png"), (3, "photo_07.heic")] {
        let a = get_picture(&mut d, id, DUAL, file);
        let mut want: BTreeSet<&str> = head.into();
        want.extend(["path", "reason", "message"]);
        assert_eq!(door::key_set(a.ok()), want, "{file}");
    }
    assert_eq!(d.finish(), Some(0));
}

/// A file that starts as a JPEG does, `n` bytes long: the door never decodes, it only reads and sends.
fn jpeg_like(fill: u8, n: usize) -> Vec<u8> {
    let mut b = vec![fill; n];
    b[..3].copy_from_slice(&[0xFF, 0xD8, 0xFF]);
    b
}

fn set_time(p: &std::path::Path, t: std::time::SystemTime) {
    fs::File::options().write(true).open(p).unwrap().set_modified(t).unwrap();
}

/// Sets the modified times of `dir/file` and of its copy `dir/.thumbnails/<file>.jpg`: the copy `later` seconds after
/// the picture (before it when negative).
fn times(dir: &std::path::Path, file: &str, later: i64) {
    use std::time::Duration;
    let at = std::time::UNIX_EPOCH + Duration::from_secs(1_790_000_000);
    set_time(&dir.join(file), at);
    let copy = if later >= 0 { at + Duration::from_secs(later as u64) } else { at - Duration::from_secs(later.unsigned_abs()) };
    set_time(&dir.join(".thumbnails").join(format!("{file}.jpg")), copy);
}

#[test]
fn a_large_jpeg_or_png_is_sent_as_its_smaller_copy_in_both_eras() {
    use std::collections::BTreeSet;
    let f = pictures();
    built(&f);
    let dual = f.folder(DUAL);
    let t = dual.join(".thumbnails");
    write(&dual, "photo_20.jpg", jpeg_like(0x20, PICTURE_MAX_BYTES + 1));
    write(&dual, "photo_21.JPEG", jpeg_like(0x21, 2 * PICTURE_MAX_BYTES));
    // The PNG's copy has the picture's own time (current); the last copy is exactly 1 MiB.
    let cases = [("photo_06.png", 300, 0), ("photo_20.jpg", 5_000, 60), ("photo_21.JPEG", PICTURE_MAX_BYTES, 60)];
    for (file, size, later) in cases {
        write(&t, &format!("{file}.jpg"), jpeg_like(0x30, size));
        times(&dual, file, later);
    }
    let before = tree_hash(&f.events);
    let mut d = Door::start(&f.index);
    let mut id = 0;
    for (file, size, _) in cases {
        let original = fs::metadata(dual.join(file)).unwrap().len();
        let copy = fs::read(t.join(format!("{file}.jpg"))).unwrap();
        let path = path_of(&f, DUAL, file);
        for modern in [false, true] {
            id += 1;
            let args = json!({"meeting_id": DUAL, "file": file});
            let a = if modern { d.tool_modern(id, "get_picture", args) } else { d.tool(id, "get_picture", args) };
            let b = a.ok();
            assert_fields("get_picture", b);
            let images = a.images();
            assert_eq!(images.len(), 1, "{file}: the smaller copy is sent");
            assert_eq!(images[0]["mimeType"], "image/jpeg", "{file}");
            assert_eq!(b64decode(images[0]["data"].as_str().unwrap()), copy, "{file}");
            assert_eq!(b["preview"], true, "{b}");
            assert_eq!((b["file"].as_str(), b["path"].as_str(), b["mime_type"].as_str()), (Some(file), Some(path.as_str()), Some("image/jpeg")));
            assert_eq!((b["bytes"].as_u64(), b["preview_bytes"].as_u64()), (Some(original), Some(size as u64)), "{file}");
            let want: BTreeSet<&str> =
                ["meeting_id", "title", "date", "file", "kind", "description", "bytes", "mime_type", "path", "preview", "preview_bytes"].into();
            assert_eq!(door::key_set(b), want, "{file}");
            assert_eq!(a.result.get("resultType").is_some(), modern, "resultType on the modern answer only");
            let want = if b["kind"] == "screenshot" { screenshot_line() } else { photo_line() };
            assert_rule(&a, &want, file);
            assert_eq!(a.result["content"].as_array().unwrap().len(), 3, "{file}: the copy, the JSON text, the rule");
        }
    }
    assert_eq!(d.finish(), Some(0));
    assert_eq!(tree_hash(&f.events), before, "the door changed a meeting folder");
    let log = d.stderr();
    for word in ["thumbnails", "photo_", "preview", ".jpg", ".png"] {
        assert!(!log.contains(word), "the log names {word:?}: {log}");
    }
}

#[test]
fn a_copy_that_does_not_fit_leaves_the_answer_as_it_was() {
    let f = pictures();
    built(&f);
    let dual = f.folder(DUAL);
    let t = dual.join(".thumbnails");
    for name in ["photo_20.jpg", "photo_22.jpg", "photo_23.png", "photo_24.gif"] {
        write(&dual, name, jpeg_like(0x20, PICTURE_MAX_BYTES + 1));
    }
    write(&t, "photo_06.png.jpg", jpeg_like(0x30, 300));
    times(&dual, "photo_06.png", -60);
    write(&t, "photo_20.jpg.jpg", jpeg_like(0x30, PICTURE_MAX_BYTES + 1));
    times(&dual, "photo_20.jpg", 60);
    fs::create_dir(t.join("photo_23.png.jpg")).unwrap();
    write(&t, "photo_24.gif.jpg", jpeg_like(0x30, 300));
    times(&dual, "photo_24.gif", 60);
    write(&t, "photo_02.jpg.jpg", jpeg_like(0x30, 300));
    times(&dual, "photo_02.jpg", 60);
    write(&t, "photo_07.heic.jpg", jpeg_like(0x30, 300));
    times(&dual, "photo_07.heic", 60);
    let norwegian = f.folder(NORWEGIAN);
    write(&norwegian, "photo_30.jpg", jpeg_like(0x20, PICTURE_MAX_BYTES + 1));
    write(&norwegian, ".thumbnails", jpeg_like(0x30, 300));
    let mut d = Door::start(&f.index);
    // Older than its picture; over 1 MiB; none; a folder; a GIF; `.thumbnails` a file.
    let cases = [
        (1, DUAL, "photo_06.png"),
        (2, DUAL, "photo_20.jpg"),
        (3, DUAL, "photo_22.jpg"),
        (4, DUAL, "photo_23.png"),
        (5, DUAL, "photo_24.gif"),
        (6, NORWEGIAN, "photo_30.jpg"),
    ];
    for (id, meeting, file) in cases {
        let a = get_picture(&mut d, id, meeting, file);
        assert!(a.images().is_empty(), "{file} was sent");
        let b = a.ok();
        let path = path_of(&f, meeting, file);
        assert_eq!((b["reason"].as_str(), b["path"].as_str()), (Some("too_large"), Some(path.as_str())), "{file}");
        assert_eq!(b["message"], too_large(&path));
        assert_eq!(b["bytes"], PICTURE_MAX_BYTES + 1);
        assert!(b.get("preview").is_none() && b.get("preview_bytes").is_none(), "{b}");
        assert_rule(&a, &photo_line(), file);
    }
    let small = get_picture(&mut d, 7, DUAL, "photo_02.jpg");
    assert_eq!(b64decode(small.images()[0]["data"].as_str().unwrap()), fs::read(dual.join("photo_02.jpg")).unwrap(), "a picture up to 1 MiB is sent itself");
    assert!(small.ok().get("preview").is_none());
    let heic = get_picture(&mut d, 8, DUAL, "photo_07.heic");
    assert_eq!(heic.ok()["reason"], "format");
    assert!(heic.images().is_empty());
    assert_eq!(d.finish(), Some(0));
}

#[cfg(unix)]
#[test]
fn a_copy_behind_a_link_is_never_sent() {
    use std::os::unix::fs::symlink;
    let f = pictures();
    built(&f);
    let at = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_790_000_000);
    let later = at + std::time::Duration::from_secs(60);
    let dual = f.folder(DUAL);
    let upload = f.folder(UPLOAD);
    write(&dual, "photo_20.jpg", jpeg_like(0x20, PICTURE_MAX_BYTES + 1));
    write(&upload, "photo_31.jpg", jpeg_like(0x20, PICTURE_MAX_BYTES + 1));
    set_time(&dual.join("photo_20.jpg"), at);
    set_time(&upload.join("photo_31.jpg"), at);
    let away = f.dir.path().join("utenfor");
    write(&away, "kopi.jpg", jpeg_like(0x40, 300));
    write(&away, "photo_31.jpg.jpg", jpeg_like(0x41, 300));
    set_time(&away.join("kopi.jpg"), later);
    set_time(&away.join("photo_31.jpg.jpg"), later);
    fs::create_dir(dual.join(".thumbnails")).unwrap();
    symlink(away.join("kopi.jpg"), dual.join(".thumbnails").join("photo_20.jpg.jpg")).unwrap();
    symlink(&away, upload.join(".thumbnails")).unwrap();
    let mut d = Door::start(&f.index);
    for (id, meeting, file) in [(1, DUAL, "photo_20.jpg"), (2, UPLOAD, "photo_31.jpg")] {
        let a = get_picture(&mut d, id, meeting, file);
        assert!(a.images().is_empty(), "{file}: a copy behind a link was sent");
        assert_eq!(a.ok()["reason"], "too_large", "{file}");
    }
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn get_meeting_never_lists_the_smaller_copies() {
    let f = pictures();
    built(&f);
    let t = f.folder(DUAL).join(".thumbnails");
    write(&t, "photo_06.png.jpg", jpeg_like(0x30, 300));
    write(&t, "photo_99.jpg", jpeg_like(0x30, 300));
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "get_meeting", json!({"meeting_id": DUAL}));
    assert_eq!(
        picture_names(a.ok()),
        ["photo_01.png", "photo_02.jpg", "photo_03.gif", "photo_04.webp", "photo_05.png", "photo_06.png", "photo_07.heic", "photo_08.JPG"]
    );
    for (id, bad) in [(2, "photo_99.jpg"), (3, ".thumbnails/photo_06.png.jpg"), (4, "photo_06.png.jpg")] {
        get_picture(&mut d, id, DUAL, bad).failed("not_found", &not_found_picture(bad));
    }
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn the_door_only_reads() {
    let mut checked = 0;
    for e in fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/src")).unwrap() {
        let p = e.unwrap().path();
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        if !(name.starts_with("mcp") && name.ends_with(".rs")) {
            continue;
        }
        let text = fs::read_to_string(&p).unwrap();
        for word in [
            "image::", "previews::pass", "previews::make", "previews::after_job", "fs::write", "File::create", "File::options",
            "OpenOptions", "create_dir", "rename(", "remove_file", "remove_dir", "set_permissions", "set_modified", "set_times",
        ] {
            // Two pairs are allowed: the pipe to Arvid is opened for reading and writing on Windows and is never a file,
            // and a colleague's photo over 1 MiB is made smaller in memory; neither writes anything.
            let allowed = matches!(
                (name.as_str(), word),
                ("mcp_arvid.rs", "OpenOptions") | ("mcp_team_picture.rs", "image::" | "previews::make")
            );
            assert!(allowed || !text.contains(word), "{name} holds {word:?}: the door only reads");
        }
        checked += 1;
    }
    assert!(checked >= 5, "the door's source files: {checked}");
}

#[test]
fn the_one_append_is_alone_in_note_file_rs() {
    // The door's one write is `note_file::append`: one append-mode open and one `write` call, so an entry is never
    // two appends another writer could come between. No other source file gains a writing call: the writers are the
    // index's, its log's, `check`'s and `.thumbnails`', this one, and the door's start record (`plugin_seen.rs`, one
    // write of one of two constant texts, held by `mcp_plugin_start.rs`). The tool call reaches the append only through
    // its context (`Ctx::new`), so a test can hand in a recording appender (`mcp_notes.rs`).
    let src = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let writing = [
        "OpenOptions", "File::create", "File::options", "fs::write", "create_dir", "rename(", "remove_file", "remove_dir",
        "set_permissions", "set_len", "set_modified", "set_times",
    ];
    let mut writers = Vec::new();
    let mut callers = Vec::new();
    for e in fs::read_dir(src).unwrap() {
        let p = e.unwrap().path();
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        if !name.ends_with(".rs") {
            continue;
        }
        let text = fs::read_to_string(&p).unwrap();
        // `mcp_arvid.rs` names `OpenOptions` for the pipe to Arvid on Windows, which is no file and is not written to disk.
        if name != "mcp_arvid.rs" && writing.iter().any(|w| text.contains(w)) {
            writers.push(name.clone());
        }
        if name != "note_file.rs" && text.contains("note_file::") {
            callers.push(name);
        }
    }
    writers.sort();
    assert_eq!(writers, ["check.rs", "index_log.rs", "note_file.rs", "plugin_seen.rs", "previews.rs", "store.rs"], "the files that write");
    assert_eq!(callers, ["mcp_tools.rs"], "only the tool call's context names the append (Ctx::new)");
    let note = fs::read_to_string(format!("{src}/note_file.rs")).unwrap();
    assert_eq!(note.matches("OpenOptions::new(").count(), 1, "one open");
    assert!(note.contains(".append(true)"), "opened for appending");
    assert_eq!(note.matches(".write(").count(), 1, "one write call");
    for word in [
        "write_all", "BufWriter", "write!", "writeln!", "File::create", "File::options", "fs::write", "create_dir", "rename(",
        "remove_file", "remove_dir", "set_permissions", "set_len", "truncate", "set_modified", "set_times", ".lock(",
    ] {
        assert!(!note.contains(word), "note_file.rs holds {word:?}");
    }
}
