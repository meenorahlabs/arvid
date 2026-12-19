//! The meetings tool's count of the meeting folders Arvid couldn't read: `unreadable_meetings` in every answer that
//! says when the index was read (`list_meetings`, `search_meetings`, `get_meeting`), the same whatever the question,
//! so an AI tool knows an answer may lack a meeting or hold an old copy of one. A meeting read before that now fails
//! stays in the index as it was last read, and is still answered.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;

use serde_json::{json, Value};

use door::{assert_fields, built, ids, settle, Door};
use fixtures::{tree, Fixture, DUAL, UPLOAD};

/// Puts `rows` (folder, code) in the index's table of folders that couldn't be read, as a scan leaves them.
fn unreadable(f: &Fixture, rows: &[(&str, &str)]) {
    let c = rusqlite::Connection::open(&f.index).unwrap();
    for (folder, code) in rows {
        c.execute("INSERT INTO unreadable (id, code, since) VALUES (?1, ?2, ?3)", rusqlite::params![folder, code, 1_796_475_845_006_i64])
            .unwrap();
    }
    drop(c);
    settle(&f.index);
}

/// The count in five answers of the three tools that carry it (a list and a search that find nothing among them),
/// each answer's keys checked; `read_meeting` must not carry it.
fn counts(d: &mut Door) -> Vec<Value> {
    let list = d.tool(1, "list_meetings", json!({}));
    let none = d.tool(2, "list_meetings", json!({"from": "2030-01-01"}));
    let search = d.tool(3, "search_meetings", json!({"query": "trial"}));
    let nothing = d.tool(4, "search_meetings", json!({"query": "zqxwvyk"}));
    let meeting = d.tool(5, "get_meeting", json!({"meeting_id": DUAL}));
    for (tool, a) in [("list_meetings", &list), ("list_meetings", &none), ("search_meetings", &search), ("search_meetings", &nothing), ("get_meeting", &meeting)] {
        assert_fields(tool, a.ok());
    }
    let read = d.tool(6, "read_meeting", json!({"meeting_id": DUAL, "file": "transcript.txt", "to_line": 2}));
    assert!(read.ok().get("unreadable_meetings").is_none(), "{}", read.ok());
    [list, none, search, nothing, meeting].iter().map(|a| a.ok()["unreadable_meetings"].clone()).collect()
}

#[test]
fn the_answers_that_say_when_the_index_was_read_also_say_how_many_meetings_could_not_be_read() {
    let f = tree();
    built(&f);
    let mut d = Door::start(&f.index);
    assert_eq!(counts(&mut d), vec![json!(0); 5]);
    assert_eq!(d.finish(), Some(0));
    unreadable(&f, &[("kopi-a_2026-04-01_100000", "denied"), ("kopi-b_2026-04-02_100000", "missing"), ("kopi-c_2026-04-03_100000", "read_error")]);
    let mut d = Door::start(&f.index);
    assert_eq!(counts(&mut d), vec![json!(3); 5], "the same count whatever the question");
    assert_eq!(d.finish(), Some(0));
    let md = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/TOOLS.md")).unwrap();
    assert!(md.contains("also carry `unreadable_meetings`: how many meeting folders Arvid couldn't read"), "TOOLS.md says what the count is");
    assert!(md.contains("Arvid's Meetings screen names them and says why."), "TOOLS.md says where the person sees why");
}

#[test]
fn a_meeting_that_could_not_be_read_again_is_still_answered_as_last_read_and_is_counted() {
    let f = tree();
    built(&f);
    unreadable(&f, &[(UPLOAD, "denied")]);
    let mut d = Door::start(&f.index);
    let list = d.tool(1, "list_meetings", json!({}));
    assert!(ids(list.ok()).iter().any(|id| id == UPLOAD), "{}", list.ok());
    assert_eq!(list.ok()["unreadable_meetings"], 1);
    let got = d.tool(2, "get_meeting", json!({"meeting_id": UPLOAD}));
    assert_eq!((got.ok()["meeting_id"].clone(), got.ok()["unreadable_meetings"].clone()), (json!(UPLOAD), json!(1)));
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn only_the_person_s_own_folders_are_counted_the_ones_the_meetings_screen_names() {
    let f = tree();
    built(&f);
    unreadable(
        &f,
        &[
            ("kopi-a_2026-04-01_100000", "denied"),
            ("kari@example.com/team-call_2026-04-02_100000", "read_error"),
            ("ola@example.com/team-call_2026-04-03_100000", "missing"),
        ],
    );
    let mut d = Door::start(&f.index);
    assert_eq!(counts(&mut d), vec![json!(1); 5], "a colleague's folder is not one the person can open or fix");
    assert_eq!(d.finish(), Some(0));
}
