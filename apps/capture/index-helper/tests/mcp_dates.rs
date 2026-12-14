//! The door's list and search, aware of dates: every meeting with its local date and time, every hit
//! with its file, its lines and its transcript time, `from` and `to` as local days with both days included, newest
//! first, the limits and the cut at 20,000 bytes. A price decided in an older meeting and changed in a newer one comes
//! back from both, each with its date. The door runs with `TZ=XXX-1` (UTC+1 all year) unless a test sets another.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;

use std::collections::BTreeSet;
use std::ffi::OsStr;

use serde_json::{json, Value};

use door::{assert_fields, built, dated, ids, long_titles, meeting, set_meta, Door, MAX_TEXT_BYTES, MIDNIGHT, NEW, OLD, UPDATED_MS};
use fixtures::{many, tree, ACCOUNT, DUAL, MEETINGS, NORWEGIAN, UPLOAD};

#[test]
fn the_list_carries_local_dates_newest_first_and_when_the_index_was_read() {
    let f = tree();
    built(&f);
    set_meta(&f.index, "last_read_at", &UPDATED_MS.to_string());
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "list_meetings", json!({}));
    let b = a.ok();
    assert_fields("list_meetings", b);
    assert_eq!(ids(b), MEETINGS, "newest first by default");
    assert_eq!(b["total"], 7);
    assert_eq!(b["index_updated"], "2026-11-21 00:30");
    assert_eq!(b["events_folder"], f.events.to_str().unwrap());
    assert!(b.get("next_cursor").is_none() && b.get("cut").is_none(), "{b}");
    let m = &b["meetings"][0];
    let keys: BTreeSet<&str> = m.as_object().unwrap().keys().map(|k| k.as_str()).collect();
    assert_eq!(keys, BTreeSet::from(["date", "kind", "length_min", "meeting_id", "people", "photos", "screenshots", "title", "topic"]));
    assert_eq!(m["title"], "Kundemøte Fjordlys");
    assert_eq!(m["date"], "2026-11-12 09:14");
    assert_eq!(m["length_min"], 48);
    assert_eq!(m["kind"], "live");
    assert_eq!(m["photos"], 1);
    assert!(m["people"].as_array().unwrap().contains(&json!("Line Jacobsen")), "{m}");
    let dual = &b["meetings"][1];
    assert_eq!(dual["date"], "2026-11-03 15:00");
    assert_eq!(dual["length_min"], 31);
    assert_eq!(dual["screenshots"], 1);
    for m in b["meetings"].as_array().unwrap() {
        let date = m["date"].as_str().unwrap_or_else(|| panic!("a meeting without its date: {m}"));
        assert_eq!(date.len(), 16, "YYYY-MM-DD HH:MM: {date}");
    }
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn the_list_orders_oldest_and_longest() {
    let f = tree();
    built(&f);
    let mut d = Door::start(&f.index);
    let oldest = d.tool(1, "list_meetings", json!({"order": "oldest"}));
    let mut want: Vec<&str> = MEETINGS.to_vec();
    want.reverse();
    assert_eq!(ids(oldest.ok()), want);
    let longest = d.tool(2, "list_meetings", json!({"order": "longest"}));
    let got = ids(longest.ok());
    assert_eq!(got[..3], [NORWEGIAN, DUAL, ACCOUNT], "48, 31 and 20 minutes, then the meetings without a length");
    assert_eq!(longest.ok()["meetings"][6]["length_min"], Value::Null);
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn the_same_topic_in_an_older_and_a_newer_meeting_comes_back_with_both_dates() {
    let f = dated();
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "search_meetings", json!({"query": "lisensprisen"}));
    let b = a.ok();
    assert_fields("search_meetings", b);
    let got = ids(b);
    for id in [OLD, NEW, MIDNIGHT] {
        assert!(got.contains(&id.to_string()), "{id} is missing: {got:?}");
    }
    assert_eq!(b["meetings_with_hits"], 3);
    let old = meeting(b, OLD);
    assert_eq!(old["date"], "2026-10-06 10:00");
    assert_eq!(old["title"], "Prismøte Nordlys");
    assert_eq!(old["length_min"], 40);
    let hit = &old["hits"][0];
    assert_eq!(hit["source"], "transcript");
    assert_eq!(hit["file"], "transcript.txt");
    assert_eq!(hit["lines"], "1");
    assert_eq!(hit["at"], "10:05:12");
    assert_eq!(hit["speaker"], "you");
    let text = hit["text"].as_str().unwrap();
    assert!(text.contains("**lisensprisen**") && text.contains("99"), "{text}");
    let new = meeting(b, NEW);
    assert_eq!(new["date"], "2026-11-24 10:00");
    let said = new["hits"].as_array().unwrap().iter().find(|h| h["file"] == "transcript.txt").expect("the newer transcript's hit");
    assert_eq!(said["lines"], "2");
    assert_eq!(said["at"], "10:07:40");
    assert_eq!(said["speaker"], "them");
    assert!(said["text"].as_str().unwrap().contains("**Lisensprisen**") && said["text"].as_str().unwrap().contains("120"), "{said}");
    let noted = new["hits"].as_array().unwrap().iter().find(|h| h["file"] == "notes.txt").expect("the newer notes' hit");
    assert_eq!(noted["lines"], "1");
    assert!(noted["text"].as_str().unwrap().contains("120") && noted["text"].as_str().unwrap().contains("99"), "{noted}");
    let list = d.tool(2, "list_meetings", json!({}));
    assert_eq!(meeting(list.ok(), OLD)["date"], "2026-10-06 10:00");
    assert_eq!(meeting(list.ok(), NEW)["date"], "2026-11-24 10:00");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn search_newest_first_holds_and_relevance_is_the_default() {
    let f = dated();
    // The oldest meeting is the best match: one short line that says the word three times. A door whose default
    // order is newest puts it last, not first.
    fixtures::write(&f.folder(OLD), "transcript.txt", "[10:05:12] YOU: Lisensprisen lisensprisen lisensprisen.\n");
    built(&f);
    let mut d = Door::start(&f.index);
    let newest = d.tool(1, "search_meetings", json!({"query": "lisensprisen", "order": "newest"}));
    assert_eq!(ids(newest.ok()), [NEW, MIDNIGHT, OLD]);
    for (id, args) in [(2, json!({"query": "lisensprisen"})), (3, json!({"query": "lisensprisen", "order": "relevance"}))] {
        let got = ids(d.tool(id, "search_meetings", args).ok());
        assert_eq!(got[0], OLD, "the best match comes first when no order is given or relevance is: {got:?}");
        let got: BTreeSet<String> = got.into_iter().collect();
        assert_eq!(got, BTreeSet::from([NEW.to_string(), MIDNIGHT.to_string(), OLD.to_string()]));
    }
    d.tool(4, "search_meetings", json!({"query": "lisensprisen", "order": "date"})).invalid("order");
    d.tool(5, "search_meetings", json!({"query": "lisensprisen", "order": "longest"})).invalid("order");
    d.tool(6, "list_meetings", json!({"order": "relevance"})).invalid("order");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn date_bounds_hold_at_both_edges() {
    let f = dated();
    built(&f);
    let mut d = Door::start(&f.index);
    let cases: [(Option<&str>, Option<&str>, &[&str]); 9] = [
        (Some("2026-10-06"), None, &[NEW, MIDNIGHT, OLD]),
        (Some("2026-10-07"), None, &[NEW, MIDNIGHT]),
        (None, Some("2026-11-24"), &[NEW, MIDNIGHT, OLD]),
        (None, Some("2026-11-23"), &[MIDNIGHT, OLD]),
        (Some("2026-11-24"), Some("2026-11-24"), &[NEW]),
        (Some("2026-11-21"), Some("2026-11-21"), &[MIDNIGHT]),
        (Some("2026-11-20"), Some("2026-11-20"), &[]),
        (Some("2026-11-21"), None, &[NEW, MIDNIGHT]),
        (None, Some("2026-11-20"), &[OLD]),
    ];
    let mut id = 0;
    for (from, to, want) in cases {
        let mut bounds = json!({});
        if let Some(x) = from {
            bounds["from"] = json!(x);
        }
        if let Some(x) = to {
            bounds["to"] = json!(x);
        }
        id += 1;
        let list = d.tool(id, "list_meetings", bounds.clone());
        assert_eq!(ids(list.ok()), want, "list_meetings {bounds}");
        assert_eq!(list.ok()["total"], want.len(), "list_meetings {bounds}");
        let mut search = bounds.clone();
        search["query"] = json!("lisensprisen");
        search["order"] = json!("newest");
        id += 1;
        let found = d.tool(id, "search_meetings", search.clone());
        assert_eq!(ids(found.ok()), want, "search_meetings {search}");
    }
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn a_meeting_just_after_local_midnight_is_on_its_local_day() {
    let f = dated();
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "list_meetings", json!({"from": "2026-11-21", "to": "2026-11-21"}));
    assert_eq!(ids(a.ok()), [MIDNIGHT]);
    assert_eq!(a.ok()["meetings"][0]["date"], "2026-11-21 00:30");
    assert_eq!(ids(d.tool(2, "list_meetings", json!({"to": "2026-11-20"})).ok()), [OLD]);
    assert_eq!(d.finish(), Some(0));
    let args = [OsStr::new("mcp"), OsStr::new("--index"), f.index.as_os_str()];
    let mut west = Door::spawn(&args, &[("TZ", Some(OsStr::new("XXX+5")))]);
    let a = west.tool(1, "list_meetings", json!({"from": "2026-11-20", "to": "2026-11-20"}));
    assert_eq!(ids(a.ok()), [MIDNIGHT], "five hours west of UTC the meeting is on the evening of the 20th");
    assert_eq!(a.ok()["meetings"][0]["date"], "2026-11-20 18:30");
    assert_eq!(west.finish(), Some(0));
}

#[test]
fn bad_dates_and_bounds_are_tool_errors() {
    let f = dated();
    built(&f);
    let mut d = Door::start(&f.index);
    let cases = [
        ("list_meetings", json!({"from": "2026-02-30"}), "from"),
        ("list_meetings", json!({"from": "2026-1-5"}), "from"),
        ("list_meetings", json!({"to": "yesterday"}), "to"),
        ("list_meetings", json!({"from": 20261124}), "from"),
        ("list_meetings", json!({"from": "2026-11-24T10:00"}), "from"),
        ("list_meetings", json!({"from": "2026-11-24", "to": "2026-11-23"}), "to"),
        ("search_meetings", json!({"query": "pris", "from": "2026-13-01"}), "from"),
        ("search_meetings", json!({"query": "pris", "from": "2026-11-24", "to": "2026-11-20"}), "to"),
    ];
    for (i, (tool, args, field)) in cases.into_iter().enumerate() {
        d.tool(i as i64 + 1, tool, args).invalid(field);
    }
    assert_eq!(d.result(20, "ping", json!({})), json!({}), "the door goes on");
    assert_eq!(d.finish(), Some(0));
    let dir = tempfile::tempdir().unwrap();
    let mut nothing = Door::start(&dir.path().join("index").join("meetings.sqlite"));
    nothing.tool(1, "list_meetings", json!({"from": "2026-02-30"})).invalid("from");
    nothing.tool(2, "search_meetings", json!({"query": ""})).invalid("query");
    assert_eq!(nothing.finish(), Some(0), "the arguments are checked before the index is looked for");
}

#[test]
fn list_limits_and_cursor() {
    let f = many(30);
    built(&f);
    let mut d = Door::start(&f.index);
    let first = d.tool(1, "list_meetings", json!({}));
    let b = first.ok();
    assert_eq!(b["meetings"].as_array().unwrap().len(), 25, "25 by default");
    assert_eq!(b["total"], 30);
    let cursor = b["next_cursor"].as_str().expect("a cursor when more meetings follow").to_string();
    let second = d.tool(2, "list_meetings", json!({"cursor": cursor}));
    assert_eq!(second.ok()["meetings"].as_array().unwrap().len(), 5);
    assert_eq!(second.ok()["total"], 30);
    assert!(second.ok().get("next_cursor").is_none(), "no cursor after the last meeting");
    let all: BTreeSet<String> = ids(first.ok()).into_iter().chain(ids(second.ok())).collect();
    assert_eq!(all.len(), 30, "the two pages hold every meeting once");
    assert_eq!(d.tool(3, "list_meetings", json!({"limit": 100})).ok()["meetings"].as_array().unwrap().len(), 30);
    let one = d.tool(4, "list_meetings", json!({"limit": 1}));
    assert_eq!(one.ok()["meetings"].as_array().unwrap().len(), 1);
    assert!(one.ok()["next_cursor"].is_string());
    for (i, bad) in [json!(101), json!(0), json!(-1), json!("5"), json!(2.5)].into_iter().enumerate() {
        d.tool(10 + i as i64, "list_meetings", json!({"limit": bad})).invalid("limit");
    }
    d.tool(20, "list_meetings", json!({"cursor": "abc"})).invalid("cursor");
    d.tool(21, "list_meetings", json!({"colour": "red"})).invalid("colour");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn search_limits_and_query_bounds() {
    let f = many(30);
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "search_meetings", json!({"query": "linje"}));
    assert_eq!(a.ok()["meetings"].as_array().unwrap().len(), 8, "8 meetings by default");
    assert_eq!(a.ok()["meetings_with_hits"], 30);
    let a = d.tool(2, "search_meetings", json!({"query": "linje", "limit": 20}));
    assert_eq!(a.ok()["meetings"].as_array().unwrap().len(), 20);
    for (i, bad) in [json!(21), json!(0), json!("8")].into_iter().enumerate() {
        d.tool(10 + i as i64, "search_meetings", json!({"query": "linje", "limit": bad})).invalid("limit");
    }
    let longest = format!("linje {}", "a".repeat(494));
    assert_eq!(longest.chars().count(), 500);
    assert!(!d.tool(20, "search_meetings", json!({"query": longest})).is_error, "500 characters are allowed");
    d.tool(21, "search_meetings", json!({"query": format!("linje {}", "a".repeat(495))})).invalid("query");
    d.tool(22, "search_meetings", json!({"query": ""})).invalid("query");
    d.tool(23, "search_meetings", json!({})).invalid("query");
    d.tool(24, "search_meetings", json!({"query": 7})).invalid("query");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn answers_over_20000_bytes_are_cut() {
    let f = long_titles(100, 960);
    built(&f);
    let mut d = Door::start(&f.index);
    let first = d.tool(1, "list_meetings", json!({"limit": 100}));
    assert!(first.text_bytes <= MAX_TEXT_BYTES, "{} bytes", first.text_bytes);
    let shown = first.ok()["meetings"].as_array().unwrap().len();
    assert!(shown > 0 && shown < 100, "{shown} meetings shown");
    assert_eq!(first.ok()["cut"], true);
    let mut seen: Vec<String> = ids(first.ok());
    let mut cursor = first.ok()["next_cursor"].as_str().expect("a cursor after a cut").to_string();
    for id in 2..=100 {
        let page = d.tool(id, "list_meetings", json!({"limit": 100, "cursor": cursor}));
        assert!(page.text_bytes <= MAX_TEXT_BYTES, "{} bytes", page.text_bytes);
        seen.extend(ids(page.ok()));
        match page.ok()["next_cursor"].as_str() {
            Some(c) => cursor = c.to_string(),
            None => break,
        }
    }
    let distinct: BTreeSet<&String> = seen.iter().collect();
    assert_eq!((seen.len(), distinct.len()), (100, 100), "following the cursors gives every meeting once");
    let found = d.tool(200, "search_meetings", json!({"query": "langtittel", "limit": 20}));
    assert!(found.text_bytes <= MAX_TEXT_BYTES, "{} bytes", found.text_bytes);
    let shown = found.ok()["meetings"].as_array().unwrap().len();
    assert!(shown > 0 && shown < 20, "{shown} meetings shown");
    assert_eq!(found.ok()["cut"], true);
    assert_eq!(found.ok()["meetings_with_hits"], 100);
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn hits_point_at_lines_and_mark_words() {
    let f = tree();
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "search_meetings", json!({"query": "trial"}));
    let b = a.ok();
    assert_eq!(ids(b), [DUAL]);
    assert_eq!(b["meetings_with_hits"], 1);
    let m = meeting(b, DUAL);
    assert_eq!(m["date"], "2026-11-03 15:00");
    let hit = &m["hits"][0];
    assert_eq!(hit["source"], "transcript");
    assert_eq!(hit["file"], "transcript.txt");
    assert_eq!(hit["lines"], "4-5");
    assert_eq!(hit["at"], "14:00:41");
    assert_eq!(hit["speaker"], "them");
    let text = hit["text"].as_str().unwrap();
    assert!(text.contains("**trial**"), "{text}");
    assert!(!text.contains('\u{2}') && !text.contains('\u{3}'), "AIDX's marks are left in: {text:?}");
    assert!(text.chars().count() <= 300);
    let a = d.tool(2, "search_meetings", json!({"query": "Sørensen"}));
    let m = meeting(a.ok(), NORWEGIAN);
    assert_eq!(m["date"], "2026-11-12 09:14");
    let title = m["hits"].as_array().unwrap().iter().find(|h| h["source"] == "title").expect("the title hit");
    assert_eq!((title["file"].as_str(), title["lines"].as_str()), (Some(""), Some("")));
    let said = m["hits"].as_array().unwrap().iter().find(|h| h["source"] == "transcript").expect("the transcript hit");
    assert_eq!(said["lines"], "5-8");
    assert_eq!(said["at"], "09:14:05");
    assert_eq!(said["speaker"], Value::Null);
    assert!(said["text"].as_str().unwrap().contains("**Sørensen**"), "{said}");
    let a = d.tool(3, "search_meetings", json!({"query": "Sorensen"}));
    let b = a.ok();
    assert_eq!(b["meetings_with_hits"], 0, "a close spelling is never a hit");
    assert!(ids(b).is_empty());
    let close = b["close_spellings"].as_array().unwrap();
    let norwegian = close.iter().find(|c| c["meeting_id"] == NORWEGIAN).expect("Sørensen as a close spelling");
    assert_eq!(norwegian["date"], "2026-11-12 09:14");
    assert!(norwegian["hit"]["text"].as_str().unwrap().contains("**"), "{norwegian}");
    assert_fields("search_meetings", b);
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn filters_pass_through() {
    let f = tree();
    built(&f);
    let mut d = Door::start(&f.index);
    assert_eq!(ids(d.tool(1, "list_meetings", json!({"person": "ola"})).ok()), [NORWEGIAN]);
    assert_eq!(ids(d.tool(2, "list_meetings", json!({"kind": "upload"})).ok()), [UPLOAD]);
    assert_eq!(ids(d.tool(3, "list_meetings", json!({"has_screenshots": true})).ok()), [DUAL]);
    assert_eq!(ids(d.tool(4, "search_meetings", json!({"query": "pris", "kind": "upload"})).ok()), [UPLOAD]);
    d.tool(5, "list_meetings", json!({"person": ""})).invalid("person");
    d.tool(6, "list_meetings", json!({"kind": "video"})).invalid("kind");
    d.tool(7, "list_meetings", json!({"has_photos": "yes"})).invalid("has_photos");
    d.tool(8, "search_meetings", json!({"query": "pris", "colour": "red"})).invalid("colour");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn list_and_search_answers_hold_exactly_their_fields() {
    let f = tree();
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "list_meetings", json!({"limit": 1}));
    let b = a.ok();
    assert_eq!(
        door::key_set(b),
        BTreeSet::from(["index_updated", "events_folder", "unreadable_meetings", "total", "meetings", "next_cursor"])
    );
    assert_eq!(
        door::key_set(&b["meetings"][0]),
        BTreeSet::from(["meeting_id", "title", "date", "length_min", "kind", "people", "photos", "screenshots", "topic"])
    );
    let top = BTreeSet::from([
        "index_updated", "events_folder", "unreadable_meetings", "meetings", "close_spellings", "meetings_with_hits", "dropped_words",
    ]);
    let hit = BTreeSet::from(["source", "file", "lines", "at", "speaker", "text"]);
    let a = d.tool(2, "search_meetings", json!({"query": "trial"}));
    let b = a.ok();
    assert_eq!(door::key_set(b), top);
    assert_eq!(
        door::key_set(&b["meetings"][0]),
        BTreeSet::from(["meeting_id", "title", "date", "length_min", "people", "hits", "more_hits"])
    );
    assert_eq!(door::key_set(&b["meetings"][0]["hits"][0]), hit);
    let a = d.tool(3, "search_meetings", json!({"query": "Sorensen"}));
    let b = a.ok();
    assert_eq!(door::key_set(b), top);
    let close = &b["close_spellings"][0];
    assert_eq!(door::key_set(close), BTreeSet::from(["meeting_id", "title", "date", "hit", "topic"]));
    assert_eq!(door::key_set(&close["hit"]), hit);
    assert_eq!(d.finish(), Some(0));
}

/// Five scratch meetings, none with a transcript header: a written name "capture" and a topic; no name (folder
/// `capture_…`) and a topic; no name and no topic; a real name and a topic; no name and a blank topic.
fn topic_tree() -> fixtures::Fixture {
    let f = fixtures::empty();
    let make = |id: &str, json: &str| {
        let folder = f.folder(id);
        fixtures::write(&folder, "meeting.json", json);
        fixtures::write(&folder, "notes.txt", "Nothing of note.\n");
    };
    make("old-default_2026-01-10_100000", r#"{"schemaVersion":2,"name":"capture","topic":"Ravnfjell plan","startedAt":"2026-01-10T09:00:00.000Z"}"#);
    make("capture_2026-01-11_100000", r#"{"schemaVersion":2,"topic":"Bjørnsund budget","startedAt":"2026-01-11T09:00:00.000Z"}"#);
    make("capture_2026-01-12_100000", r#"{"schemaVersion":2,"startedAt":"2026-01-12T09:00:00.000Z"}"#);
    make("board_2026-01-13_100000", r#"{"schemaVersion":2,"name":"Board meeting","topic":"Tindra farm","startedAt":"2026-01-13T09:00:00.000Z"}"#);
    make("capture_2026-01-14_100000", r#"{"schemaVersion":2,"topic":"   ","startedAt":"2026-01-14T09:00:00.000Z"}"#);
    f
}

#[test]
fn a_list_row_carries_the_topic_only_when_the_meeting_has_one() {
    let f = topic_tree();
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "list_meetings", json!({}));
    let b = a.ok();
    assert_fields("list_meetings", b);
    let (a_, b_, c_, d_) = (
        meeting(b, "old-default_2026-01-10_100000"),
        meeting(b, "capture_2026-01-11_100000"),
        meeting(b, "capture_2026-01-12_100000"),
        meeting(b, "board_2026-01-13_100000"),
    );
    assert_eq!((a_["title"].as_str(), a_["topic"].as_str()), (Some("capture"), Some("Ravnfjell plan")));
    assert_eq!((b_["title"].as_str(), b_["topic"].as_str()), (Some("capture"), Some("Bjørnsund budget")));
    assert_eq!(c_["title"], "capture");
    assert!(c_.get("topic").is_none(), "no topic, no key: {c_}");
    assert_eq!((d_["title"].as_str(), d_["topic"].as_str()), (Some("Board meeting"), Some("Tindra farm")));
    let blank = meeting(b, "capture_2026-01-14_100000");
    assert_eq!(blank["title"], "capture");
    assert!(blank.get("topic").is_none(), "a blank topic is no topic: {blank}");
    assert_eq!(d.finish(), Some(0));
}

/// A topic of `bytes` bytes of letters outside ASCII (2 bytes each, 8 characters per 10 bytes), so a cut by bytes fails.
fn long_topic(bytes: usize) -> String {
    "Ærlig ø ".repeat(bytes / 10)
}

fn write_topic_meeting(f: &fixtures::Fixture, id: &str, day: &str, topic: &str, notes: &str) {
    let folder = f.folder(id);
    let meta = json!({"schemaVersion": 2, "name": id, "topic": topic, "startedAt": format!("{day}T09:00:00.000Z")});
    fixtures::write(&folder, "meeting.json", meta.to_string());
    fixtures::write(&folder, "notes.txt", notes);
}

fn first_300(topic: &str) -> String {
    topic.chars().take(300).collect()
}

#[test]
fn a_21000_byte_topic_does_not_empty_a_search_answer() {
    let topic = long_topic(21_000);
    assert_eq!(topic.len(), 21_000);
    let f = fixtures::empty();
    let long = "lang-topic_2026-02-05_100000";
    write_topic_meeting(&f, long, "2026-02-05", &topic, "Vi snakket om kjerneord i dag.\n");
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "search_meetings", json!({"query": "kjerneord"}));
    let b = a.ok();
    assert_eq!(ids(b), [long], "{}", b["meetings_with_hits"]);
    assert!(b.get("cut").is_none(), "{b}");
    assert_eq!(meeting(b, long)["topic"].as_str(), Some(first_300(&topic).as_str()), "exactly the first 300 characters");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn a_21000_byte_topic_first_in_newest_order_leaves_the_other_hits_in() {
    let topic = long_topic(21_000);
    let f = fixtures::empty();
    let long = "lang-topic_2026-02-09_100000";
    write_topic_meeting(&f, long, "2026-02-09", &topic, "Felleord her.\n");
    let others: Vec<String> = (1..=4).map(|i| format!("kort_2026-02-0{i}_100000")).collect();
    for (i, id) in others.iter().enumerate() {
        write_topic_meeting(&f, id, &format!("2026-02-0{}", i + 1), "Kort", "Felleord her.\n");
    }
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "search_meetings", json!({"query": "felleord", "order": "newest"}));
    let b = a.ok();
    let got = ids(b);
    assert_eq!(got.len(), 5, "{got:?} of {}", b["meetings_with_hits"]);
    assert_eq!(got[0], long, "the long topic's meeting is newest");
    assert_eq!(b["meetings_with_hits"], 5);
    assert_eq!(meeting(b, long)["topic"].as_str(), Some(first_300(&topic).as_str()));
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn a_21000_byte_topic_on_a_close_spelling_leaves_the_real_hits_in() {
    let topic = long_topic(21_000);
    let f = fixtures::empty();
    let close = "lang-topic_2026-03-09_100000";
    write_topic_meeting(&f, close, "2026-03-09", &topic, "Bjørnsund er navnet.\n");
    let real: Vec<String> = (1..=4).map(|i| format!("ekte_2026-03-0{i}_100000")).collect();
    for (i, id) in real.iter().enumerate() {
        write_topic_meeting(&f, id, &format!("2026-03-0{}", i + 1), "Kort", "Bjornsund er navnet.\n");
    }
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "search_meetings", json!({"query": "Bjornsund"}));
    let b = a.ok();
    let got: BTreeSet<String> = ids(b).into_iter().collect();
    assert_eq!(got, real.iter().cloned().collect::<BTreeSet<String>>(), "the real hits are all there: {}", b["meetings_with_hits"]);
    let c = b["close_spellings"].as_array().unwrap().iter().find(|c| c["meeting_id"] == close).expect("the close spelling is there too");
    assert_eq!(c["topic"].as_str(), Some(first_300(&topic).as_str()));
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn list_rows_cut_the_topic_to_300_characters_and_get_meeting_gives_it_whole() {
    let topic = long_topic(21_000);
    let f = fixtures::empty();
    let longs: Vec<String> = (1..=4).map(|i| format!("lang-topic_2026-04-0{i}_100000")).collect();
    for (i, id) in longs.iter().enumerate() {
        write_topic_meeting(&f, id, &format!("2026-04-0{}", i + 1), &topic, "Notat.\n");
    }
    let mid = "middels_2026-04-09_100000";
    let medium = long_topic(1_000).trim_end().to_string();
    write_topic_meeting(&f, mid, "2026-04-09", &medium, "Notat.\n");
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "list_meetings", json!({}));
    let b = a.ok();
    assert!(b.get("cut").is_none() && b.get("next_cursor").is_none(), "{}", b["total"]);
    assert_eq!(b["meetings"].as_array().unwrap().len(), 5);
    for id in &longs {
        let t = meeting(b, id)["topic"].as_str().unwrap().to_string();
        assert_eq!(t.chars().count(), 300, "{id}");
        assert_eq!(t, first_300(&topic));
    }
    assert_eq!(meeting(b, mid)["topic"].as_str().unwrap().chars().count(), 300);
    let g = d.tool(2, "get_meeting", json!({"meeting_id": mid}));
    assert_eq!(g.ok()["topic"].as_str(), Some(medium.as_str()), "get_meeting has the whole topic");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn a_search_row_and_a_close_spelling_row_carry_the_topic() {
    let f = topic_tree();
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "search_meetings", json!({"query": "Ravnfjell"}));
    let b = a.ok();
    assert_fields("search_meetings", b);
    assert_eq!(ids(b), ["old-default_2026-01-10_100000"], "the topic is searched");
    let m = meeting(b, "old-default_2026-01-10_100000");
    assert_eq!((m["title"].as_str(), m["topic"].as_str()), (Some("capture"), Some("Ravnfjell plan")));
    assert_eq!(m["hits"][0]["source"], "title");
    let a = d.tool(2, "search_meetings", json!({"query": "Bjornsund"}));
    let b = a.ok();
    assert_fields("search_meetings", b);
    let close = b["close_spellings"].as_array().unwrap();
    let c = close.iter().find(|c| c["meeting_id"] == "capture_2026-01-11_100000").expect("Bjørnsund as a close spelling");
    assert_eq!((c["title"].as_str(), c["topic"].as_str()), (Some("capture"), Some("Bjørnsund budget")));
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn a_hit_of_long_words_is_cut_to_300_characters() {
    let f = fixtures::empty();
    let id = "lange-ord_2026-01-08_100000";
    let folder = f.folder(id);
    fixtures::write(&folder, "meeting.json", r#"{"schemaVersion":2,"name":"Lange ord","startedAt":"2026-01-08T09:00:00.000Z"}"#);
    let words: Vec<String> = (0..30).map(|i| format!("langord{i:02}{}", "x".repeat(20))).collect();
    fixtures::write(&folder, "transcript.txt", format!("[10:00:01] YOU: kjerneord {}\n", words.join(" ")));
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "search_meetings", json!({"query": "kjerneord"}));
    let text = a.ok()["meetings"][0]["hits"][0]["text"].as_str().unwrap().to_string();
    assert!(text.contains("**kjerneord**"), "{text}");
    assert_eq!(text.chars().count(), 300, "a snippet of 24 long words is cut to 300 characters: {text}");
    assert_eq!(d.finish(), Some(0));
}
