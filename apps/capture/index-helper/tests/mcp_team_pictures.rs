//! A colleague's meeting through the door. Its pictures stay in the company's storage: `get_meeting` lists each
//! picture the meeting's descriptions name, with its description and no size, and no folder; `get_picture` opens no
//! file and answers the description and one plain line, even when a file of that name sits in the team area;
//! `read_meeting` reads the meeting's indexed files. No note is ever saved in a colleague's meeting, and the latest
//! meeting `get_running_meeting` names is the person's own. Every id that is not exactly one indexed meeting answers
//! the same sentence. Nothing in the team area changes. An own meeting's picture is sent as before.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;
#[path = "support/team.rs"]
mod team;

use door::{assert_fields, b64decode, not_found_file, not_found_meeting, not_found_picture, notes_on, set_meta, team_on, Door, UPDATED_MS};
use fixtures::write;
use serde_json::{json, Value};
use team::{build_team, fetched, hash_tree, team_id, team_tree, Team, KARI, KARI_MEETING, OWN};

const OPEN_ARVID: &str = "This picture is from a colleague's meeting and is kept in the company's storage. Arvid fetches it only while Arvid is open on this computer: ask the person to open Arvid, then try again. Until then, use its description.";
const NOT_SAVED: &str = "Arvid could not save the note in the meeting's folder. Nothing was saved.";
/// Bytes no answer may carry: a picture planted in a colleague's folder.
const PLANTED: &[u8] = b"\xFF\xD8\xFF\xE0planted-zebrafinke-picture";

/// The team tree with a picture planted in Kari's folder and a picture of the person's own, scanned with `--team`.
fn ready() -> Team {
    let t = team_tree();
    write(&t.folder(KARI, KARI_MEETING), "photo_01.jpg", PLANTED);
    write(&t.folder(KARI, KARI_MEETING), "photo_02.png", PLANTED);
    let own = t.f.folder(OWN);
    write(&own, "visual.txt", "[09:05:00] photo_01.jpg: En tavle med lisensene.\n");
    write(&own, "photo_01.jpg", [0xFFu8, 0xD8, 0xFF, 0xE0, 0x00, 0x10]);
    build_team(&t, true);
    set_meta(&t.f.index, "last_read_at", &UPDATED_MS.to_string());
    fetched(&t, UPDATED_MS);
    t
}

#[test]
fn get_picture_on_a_colleague_s_meeting_with_arvid_closed_sends_no_bytes_and_says_to_open_arvid() {
    let t = ready();
    let kari = team_id(KARI, KARI_MEETING);
    let before = hash_tree(&t.root);
    let mut d = Door::start(&t.f.index);
    let a = d.tool(1, "get_picture", json!({"meeting_id": kari, "file": "photo_01.jpg"}));
    if !team_on() {
        a.failed("not_found", &not_found_meeting(&kari));
        assert_eq!(d.finish(), Some(0));
        return;
    }
    let b = a.ok().clone();
    assert!(a.images().is_empty(), "no picture is sent");
    assert_eq!(a.rule(), None, "no picture, so no rule block");
    assert_eq!(b["reason"], "arvid_closed", "no Arvid listens beside this index");
    assert_eq!(b["message"], OPEN_ARVID);
    assert_eq!((b["file"].clone(), b["kind"].clone()), (json!("photo_01.jpg"), json!("photo")));
    assert_eq!(b["description"], "En tavle med budsjettet for fjellet.");
    assert_eq!(b["recorded_by"], "Kari Nordmann <kari@example.com>");
    assert_eq!(b["team_fetched_at"], "2026-11-21 00:30");
    for key in ["path", "bytes", "mime_type", "preview", "preview_bytes"] {
        assert!(b.get(key).is_none(), "{key}: {b}");
    }
    assert_fields("get_picture", &b);
    d.tool(2, "get_picture", json!({"meeting_id": kari, "file": "photo_02.png"})).failed("not_found", &not_found_picture("photo_02.png"));
    assert_eq!(d.finish(), Some(0));
    assert_eq!(hash_tree(&t.root), before);
}

#[test]
fn a_planted_picture_in_the_team_area_is_never_read() {
    let t = ready();
    let kari = team_id(KARI, KARI_MEETING);
    let mut d = Door::start(&t.f.index);
    let mut said = String::new();
    for (i, (tool, args)) in [
        ("get_meeting", json!({"meeting_id": kari})),
        ("get_picture", json!({"meeting_id": kari, "file": "photo_01.jpg"})),
        ("get_picture", json!({"meeting_id": kari, "file": "photo_02.png"})),
        ("read_meeting", json!({"meeting_id": kari, "file": "photo_01.jpg"})),
    ]
    .into_iter()
    .enumerate()
    {
        let a = d.tool(i as i64 + 1, tool, args);
        for img in a.images() {
            assert_ne!(b64decode(img["data"].as_str().unwrap()), PLANTED, "{tool} sent the planted picture");
        }
        said.push_str(&a.result.to_string());
    }
    assert_eq!(d.finish(), Some(0));
    assert!(!said.contains("planted-zebrafinke"), "an answer holds the planted bytes");
    assert!(!said.contains(&t.root.to_string_lossy().into_owned()), "an answer names the team area's folder");
}

#[test]
fn get_meeting_on_a_colleague_s_meeting_gives_descriptions_and_no_folder() {
    let t = ready();
    let kari = team_id(KARI, KARI_MEETING);
    let mut d = Door::start(&t.f.index);
    if !team_on() {
        d.tool(1, "get_meeting", json!({"meeting_id": kari})).failed("not_found", &not_found_meeting(&kari));
        assert_eq!(d.finish(), Some(0));
        return;
    }
    let g = d.tool(1, "get_meeting", json!({"meeting_id": kari})).ok().clone();
    assert_eq!(g["folder"], Value::Null);
    assert_eq!(
        g["pictures"],
        json!([{"file": "photo_01.jpg", "kind": "photo", "description": "En tavle med budsjettet for fjellet.", "bytes": null}])
    );
    let files: Vec<&str> = g["files"].as_array().unwrap().iter().map(|f| f["file"].as_str().unwrap()).collect();
    assert_eq!(files, ["summary_en.txt", "transcript.txt", "visual.txt"]);
    assert_eq!(g["summaries"], json!([{"file": "summary_en.txt", "lang": "en", "text": "The mountain budget goes up.\n"}]));
    assert_fields("get_meeting", &g);
    let v = d.tool(2, "read_meeting", json!({"meeting_id": kari, "file": "visual.txt"})).ok().clone();
    assert_eq!(v["lines"], json!(["1\t[10:10:00] photo_01.jpg: En tavle med budsjettet for fjellet."]));
    for name in ["team-copy.json", ".fetched.json", "meeting.json", "../transcript.txt"] {
        d.tool(3, "read_meeting", json!({"meeting_id": kari, "file": name})).failed("not_found", &not_found_file(name));
    }
    let own = d.tool(4, "get_meeting", json!({"meeting_id": OWN})).ok().clone();
    assert_eq!(own["folder"], json!(t.f.folder(OWN).to_string_lossy()));
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn a_note_is_never_saved_in_a_colleague_s_meeting() {
    let t = ready();
    let kari = team_id(KARI, KARI_MEETING);
    let before = hash_tree(&t.root);
    let mut d = Door::start(&t.f.index);
    if notes_on() {
        d.tool(1, "add_assistant_note", json!({"heading": "Merk", "text": "Et notat.", "meeting_id": kari})).failed("not_saved", NOT_SAVED);
        let latest = d.tool(2, "get_running_meeting", json!({})).ok().clone();
        assert_eq!(latest["latest"]["meeting_id"], OWN, "the latest meeting a note may go to is the person's own: {latest}");
        assert!(latest.get("recorded_by").is_none() && latest["latest"].get("recorded_by").is_none(), "{latest}");
    }
    assert_eq!(d.finish(), Some(0));
    assert_eq!(hash_tree(&t.root), before, "nothing in the team area changed");
}

#[test]
fn ids_that_are_not_one_indexed_meeting_are_refused_the_same_way() {
    let t = ready();
    let mut d = Door::start(&t.f.index);
    let bad = [
        "..".to_string(),
        "/x".to_string(),
        "x/".to_string(),
        "/".to_string(),
        format!("{KARI}/"),
        format!("/{KARI_MEETING}"),
        format!("{KARI}/{KARI_MEETING}/transcript.txt"),
        format!("{KARI}/../{OWN}"),
        format!("KARI@example.com/{KARI_MEETING}"),
        format!("{KARI}\\{KARI_MEETING}"),
        format!("{KARI}/finnes-ikke_2026-11-20_100000"),
        "a/b/c".to_string(),
        format!("{KARI}/{KARI_MEETING}\u{0}"),
    ];
    let mut n = 0;
    for id in &bad {
        for (tool, args) in [
            ("get_meeting", json!({"meeting_id": id})),
            ("read_meeting", json!({"meeting_id": id, "file": "transcript.txt"})),
            ("get_picture", json!({"meeting_id": id, "file": "photo_01.jpg"})),
        ] {
            n += 1;
            d.tool(n, tool, args).failed("not_found", &not_found_meeting(id));
        }
    }
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn an_own_meeting_s_picture_is_sent_as_before() {
    let t = ready();
    let mut d = Door::start(&t.f.index);
    let a = d.tool(1, "get_picture", json!({"meeting_id": OWN, "file": "photo_01.jpg"}));
    let b = a.ok().clone();
    assert_eq!(a.images().len(), 1);
    assert_eq!(b64decode(a.images()[0]["data"].as_str().unwrap()), [0xFFu8, 0xD8, 0xFF, 0xE0, 0x00, 0x10]);
    assert_eq!((b["mime_type"].clone(), b["description"].clone()), (json!("image/jpeg"), json!("En tavle med lisensene.")));
    assert!(a.rule().is_some(), "the photo rule follows the picture");
    assert_eq!(b.get("recorded_by").cloned(), if team_on() { Some(json!("you")) } else { None });
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn ids_in_another_spelling_never_reach_a_colleague_s_meeting() {
    let t = ready();
    let mut d = Door::start(&t.f.index);
    let bad = [
        format!("{KARI}%2F{KARI_MEETING}"),
        format!("\u{212A}ari@example.com/{KARI_MEETING}"),
        format!(" {KARI}/{KARI_MEETING}"),
        format!("{KARI}/{KARI_MEETING}/"),
        format!("{KARI}/{}", "a".repeat(255 - KARI.len() - 1)),
    ];
    let mut n = 0;
    let mut said = String::new();
    for id in &bad {
        for (tool, args) in [
            ("get_meeting", json!({"meeting_id": id})),
            ("read_meeting", json!({"meeting_id": id, "file": "transcript.txt"})),
            ("get_picture", json!({"meeting_id": id, "file": "photo_01.jpg"})),
        ] {
            n += 1;
            let a = d.tool(n, tool, args);
            said.push_str(&a.result.to_string());
            a.failed("not_found", &not_found_meeting(id));
        }
    }
    assert_eq!(d.finish(), Some(0));
    assert!(!said.contains("Fjellbudsjettet") && !said.contains("fjellet"), "a colleague's words through another spelling");
}
