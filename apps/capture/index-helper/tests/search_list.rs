//! The list, the search and the meeting page's reads,over the fixture tree scanned into a fresh index, at
//! the default settings unless a test says otherwise. The word query alone decides what a hit is; Near matches are a
//! second tier below it; Norwegian is matched letter for letter.

#[path = "support/fixtures.rs"]
mod fixtures;

use std::collections::BTreeSet;
use std::fs;

use arvid_index::list::{self, ListQuery, ReadError};
use arvid_index::scan;
use arvid_index::search::{
    self, SearchQuery, COMMON_SHARE, DEFAULT_COMMON_FLOOR, DEFAULT_NEAR_SHARE, HITS_PER_MEETING, MARK_END, MARK_START,
    MAX_COMMON_FLOOR, NEAR_MAX, NEAR_MIN_PIECES,
};
use arvid_index::store::{Reader, Store};
use fixtures::*;
use serde_json::{json, Value};

type Key = (String, String, i64, i64);

struct Index {
    f: Fixture,
    store: Store,
    conn: Reader,
}

fn index_of(f: Fixture) -> Index {
    let (mut s, _) = Store::open(&f.index).unwrap();
    scan::scan(&mut s, &f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
    let conn = s.reader().unwrap();
    Index { f, store: s, conn }
}

fn rescan(ix: &mut Index) {
    scan::scan(&mut ix.store, &ix.f.events, scan::MAX_TEXT_BYTES, &mut ()).unwrap();
}

fn index() -> Index {
    index_of(tree())
}

fn find(ix: &Index, params: Value) -> Value {
    search::search(&ix.conn, &SearchQuery::from_params(&params).unwrap()).unwrap()
}

fn q(ix: &Index, text: &str) -> Value {
    find(ix, json!({ "q": text }))
}

fn key(meeting: &Value, p: &Value) -> Key {
    (
        meeting["id"].as_str().unwrap().to_string(),
        p["file"].as_str().unwrap().to_string(),
        p["line_start"].as_i64().unwrap(),
        p["line_end"].as_i64().unwrap(),
    )
}

fn hits(v: &Value) -> Vec<Key> {
    let mut out = Vec::new();
    for g in v["hits"].as_array().unwrap() {
        for p in g["passages"].as_array().unwrap() {
            out.push(key(&g["meeting"], p));
        }
    }
    out
}

fn near(v: &Value) -> Vec<Key> {
    v["near"].as_array().unwrap().iter().map(|n| key(&n["meeting"], &n["passage"])).collect()
}

fn k(id: &str, file: &str, a: i64, b: i64) -> Key {
    (id.to_string(), file.to_string(), a, b)
}

fn set(v: Vec<Key>) -> BTreeSet<Key> {
    v.into_iter().collect()
}

fn ids(v: &Value) -> Vec<String> {
    v["meetings"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap().to_string()).collect()
}

fn listed(ix: &Index, params: Value) -> Value {
    list::list_meetings(&ix.conn, &ListQuery::from_params(&params).unwrap()).unwrap()
}

fn group_ids(v: &Value) -> Vec<String> {
    v["hits"].as_array().unwrap().iter().map(|g| g["meeting"]["id"].as_str().unwrap().to_string()).collect()
}

// ---- the list ----

#[test]
fn the_list_is_newest_first_by_default_and_carries_every_field() {
    let ix = index();
    let v = listed(&ix, json!({}));
    assert_eq!(ids(&v), MEETINGS);
    assert_eq!(v["total"], 7);
    assert_eq!(
        v["meetings"][0],
        json!({
            "id": NORWEGIAN, "title": "Kundemøte Fjordlys", "date": NORWEGIAN_STARTED_MS, "date_source": "meta",
            "length_s": 2880, "ended": true, "kind": "live", "account": false,
            "people": ["Kari Nordmann", "Per Sørensen", "Line Jacobsen", "Ola Nordmann", "anne@example.com"],
            "photos": 1, "screenshots": 0, "meta_ok": true, "topic": "Pris for neste år",
            "mine": true, "recorded_by": null, "recorded_by_name": null
        })
    );
    assert_eq!(v["meetings"][1]["topic"], Value::Null, "a meeting without a topic has null");
    let broken = &v["meetings"][5];
    assert_eq!((broken["id"].as_str(), broken["date_source"].as_str()), (Some(BROKEN), Some("folder")));
    assert_eq!((broken["meta_ok"].clone(), broken["length_s"].clone(), broken["ended"].clone()), (json!(false), Value::Null, json!(false)));
    assert_eq!(v["meetings"][4]["account"], true);
    assert_eq!(v["meetings"][2]["kind"], "upload");
    assert_eq!(v["meetings"][3]["kind"], "link");
    assert_eq!(listed(&ix, Value::Null)["total"], 7, "no params are the defaults");
}

#[test]
fn a_search_group_and_a_near_match_carry_the_meetings_topic() {
    let ix = index();
    let v = q(&ix, "Fjordlys");
    let group = v["hits"].as_array().unwrap().iter().find(|g| g["meeting"]["id"] == NORWEGIAN).expect("a group for the meeting");
    assert_eq!(group["meeting"]["topic"], "Pris for neste år");
    let v = q(&ix, "Jakobsen");
    assert_eq!(v["near"][0]["meeting"]["id"], NORWEGIAN);
    assert_eq!(v["near"][0]["meeting"]["topic"], "Pris for neste år");
    let v = q(&ix, "trial");
    assert_eq!(v["hits"][0]["meeting"]["topic"], Value::Null);
}

#[test]
fn the_list_sorts_by_date_length_and_images_either_way() {
    let ix = index();
    let mut asc = MEETINGS.to_vec();
    asc.reverse();
    assert_eq!(ids(&listed(&ix, json!({"order": "asc"}))), asc);
    assert_eq!(ids(&listed(&ix, json!({"sort": "length"}))), [NORWEGIAN, DUAL, ACCOUNT, UPLOAD, LINK, BROKEN, NO_META]);
    assert_eq!(
        ids(&listed(&ix, json!({"sort": "length", "order": "asc"}))),
        [ACCOUNT, DUAL, NORWEGIAN, UPLOAD, LINK, BROKEN, NO_META],
        "a meeting without a length comes last either way"
    );
    assert_eq!(ids(&listed(&ix, json!({"sort": "images"}))), [DUAL, UPLOAD, NORWEGIAN, LINK, ACCOUNT, BROKEN, NO_META]);
}

#[test]
fn the_list_filters() {
    let ix = index();
    let f = |filters: Value| ids(&listed(&ix, json!({ "filters": filters })));
    assert_eq!(f(json!({"person": "kari"})), [NORWEGIAN]);
    assert_eq!(f(json!({"person": "ANNE"})), [NORWEGIAN, UPLOAD]);
    assert_eq!(f(json!({"person": "nordmann"})), Vec::<String>::new(), "the start of a name, not a word inside it");
    assert_eq!(f(json!({"person": "jane"})), [DUAL]);
    assert_eq!(f(json!({"has_photos": true})), [NORWEGIAN, DUAL, UPLOAD]);
    assert_eq!(f(json!({"has_photos": false})), [LINK, ACCOUNT, BROKEN, NO_META]);
    assert_eq!(f(json!({"has_screenshots": true})), [DUAL]);
    assert_eq!(f(json!({"kind": "upload"})), [UPLOAD]);
    assert_eq!(f(json!({"kind": "link"})), [LINK]);
    assert_eq!(f(json!({"kind": "live"})), [NORWEGIAN, DUAL, ACCOUNT, BROKEN, NO_META]);
    assert_eq!(f(json!({"from": DUAL_STARTED_MS})), [NORWEGIAN, DUAL]);
    assert_eq!(f(json!({"to": DUAL_STARTED_MS})), [UPLOAD, LINK, ACCOUNT, BROKEN, NO_META], "to is not included");
    assert_eq!(f(json!({"min_length": 1500})), [NORWEGIAN, DUAL]);
    assert_eq!(f(json!({"max_length": 1500})), [ACCOUNT], "no length, no match for a length filter");
    assert_eq!(f(json!({"kind": "live", "has_photos": true})), [NORWEGIAN, DUAL]);
}

#[test]
fn the_list_pages_and_caps_its_limit() {
    let ix = index();
    let v = listed(&ix, json!({"limit": 2, "offset": 1}));
    assert_eq!(ids(&v), [DUAL, UPLOAD]);
    assert_eq!(v["total"], 7);
    assert_eq!(ids(&listed(&ix, json!({"limit": 100000}))).len(), 7);
    assert_eq!((list::LIST_LIMIT_DEFAULT, list::LIST_LIMIT_MAX), (100, 500));
}

#[test]
fn bad_list_params_are_refused() {
    for p in [
        json!({"sort": "bogus"}),
        json!({"order": "up"}),
        json!({"limit": 0}),
        json!({"limit": -1}),
        json!({"limit": "5"}),
        json!({"limit": 2.5}),
        json!({"offset": -1}),
        json!({"filters": {"colour": "red"}}),
        json!({"filters": {"kind": "video"}}),
        json!({"filters": {"person": 5}}),
        json!({"filters": {"from": "yesterday"}}),
        json!({"surprise": 1}),
        json!([1, 2]),
    ] {
        assert!(ListQuery::from_params(&p).is_err(), "{p}");
    }
}

// ---- the meeting page's reads ----

fn fp(path: &std::path::Path) -> String {
    let m = fs::metadata(path).unwrap();
    let ns = m.modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    format!("{}-{}", m.len(), ns)
}

#[test]
fn get_meeting_lists_its_files_and_people() {
    let ix = index();
    let v = list::get_meeting(&ix.conn, DUAL).unwrap().unwrap();
    assert_eq!(v["meeting"]["id"], DUAL);
    assert_eq!(v["dual"], true);
    assert_eq!(v["topic"], Value::Null);
    assert_eq!(v["people"], json!([{"name": "Jane Roe", "role": "participant"}, {"name": "John Doe", "role": "participant"}]));
    let d = ix.f.folder(DUAL);
    assert_eq!(
        v["files"],
        json!([
            {"name": "notes.txt", "source": "notes", "lang": null, "fp": fp(&d.join("notes.txt"))},
            {"name": "summary_en.txt", "source": "summary", "lang": "en", "fp": fp(&d.join("summary_en.txt"))},
            {"name": "transcript.txt", "source": "transcript", "lang": null, "fp": fp(&d.join("transcript.txt"))},
            {"name": "translated_nb.txt", "source": "translation", "lang": "nb", "fp": fp(&d.join("translated_nb.txt"))},
            {"name": "visual.txt", "source": "visual", "lang": null, "fp": fp(&d.join("visual.txt"))}
        ])
    );
    let n = list::get_meeting(&ix.conn, NORWEGIAN).unwrap().unwrap();
    assert_eq!(n["topic"], "Pris for neste år");
    assert_eq!(n["references"], "Tilbud fra oktober");
    assert_eq!(n["people"][2], json!({"name": "Line Jacobsen", "role": "organizer"}));
    assert!(list::get_meeting(&ix.conn, "nope").unwrap().is_none());
    assert!(list::get_meeting(&ix.conn, ASK).unwrap().is_none());
}

fn lines(ix: &Index, p: Value) -> Result<Value, ReadError> {
    list::read_lines(&ix.conn, &p, 1 << 24)
}

#[test]
fn read_lines_reads_the_file_s_own_lines_as_they_were_indexed() {
    let ix = index();
    let v = lines(&ix, json!({"id": NORWEGIAN, "file": "transcript.txt", "from": 5, "to": 6})).unwrap();
    assert_eq!(v["lines"], json!(["[09:14:05] Hei og velkommen til møtet.", "[09:14:20] Prisen for andre år må vi se på."]));
    assert_eq!((v["from"].clone(), v["to"].clone(), v["total"].clone(), v["truncated"].clone()), (json!(5), json!(6), json!(8), json!(false)));
    assert_eq!(v["file"], "transcript.txt");
    let all = lines(&ix, json!({"id": NORWEGIAN, "file": "transcript.txt"})).unwrap();
    assert_eq!(all["lines"].as_array().unwrap().len(), 8);
    assert_eq!(all["lines"][0], "# Meeting: Kundemøte Fjordlys");
    let page = list::get_meeting(&ix.conn, NORWEGIAN).unwrap().unwrap();
    let listed_fp = page["files"].as_array().unwrap().iter().find(|f| f["name"] == "transcript.txt").unwrap()["fp"].clone();
    assert_eq!(all["fp"], listed_fp);
    let crlf = lines(&ix, json!({"id": DUAL, "file": "notes.txt"})).unwrap();
    assert_eq!(crlf["lines"][0], "[14:10:00] The price of the thing went up.");
    let half = lines(&ix, json!({"id": DUAL, "file": "transcript.txt", "from": 1, "to": 99})).unwrap();
    assert_eq!((half["total"].clone(), half["to"].clone()), (json!(6), json!(6)), "the half-written line is not a line");
}

#[test]
fn read_lines_answers_the_indexed_lines_until_the_next_scan() {
    let mut ix = index();
    let notes = ix.f.folder(NORWEGIAN).join("notes.txt");
    let hit = q(&ix, "Lyst")["hits"][0]["passages"][0].clone();
    assert_eq!((hit["file"].as_str(), hit["line_start"].as_i64()), (Some("notes.txt"), Some(6)));
    let before = lines(&ix, json!({"id": NORWEGIAN, "file": "notes.txt"})).unwrap();
    assert_eq!(before["fp"], hit["fp"]);
    let mut text = fs::read_to_string(&notes).unwrap();
    text.push_str("[09:40:00] Etterpå.\n");
    fs::write(&notes, text).unwrap();
    let now = lines(&ix, json!({"id": NORWEGIAN, "file": "notes.txt"})).unwrap();
    assert_eq!(now, before, "no scan since: the indexed lines and the hit's fp, never the file as it is now");
    rescan(&mut ix);
    let after = lines(&ix, json!({"id": NORWEGIAN, "file": "notes.txt"})).unwrap();
    assert_ne!(after["fp"], hit["fp"], "after a scan read the file again, the page can say it changed since the search");
    assert_eq!(after["fp"], fp(&notes));
    assert_eq!(after["total"], 7);
    assert_eq!(after["lines"][6], "[09:40:00] Etterpå.");
}

#[test]
fn read_lines_takes_only_a_file_the_index_lists_never_a_path() {
    let mut ix = index();
    for (id, file) in [
        ("nope", "transcript.txt"),
        (NORWEGIAN, "meeting.json"),
        (DUAL, "assist.txt"),
        (DUAL, "sync.json"),
        (NORWEGIAN, "../weekly-with-acme_2026-11-03_140000/notes.txt"),
        (NORWEGIAN, "/etc/hosts"),
        (NORWEGIAN, "transcript.txt/../notes.txt"),
        (NORWEGIAN, ""),
        ("../kundemote-fjordlys_2026-11-12_091405", "transcript.txt"),
        (HIDDEN, "transcript.txt"),
        (ASK, "assist.txt"),
    ] {
        assert_eq!(lines(&ix, json!({"id": id, "file": file})), Err(ReadError::NotFound), "{id} {file}");
    }
    fs::remove_file(ix.f.folder(UPLOAD).join("transcript.txt")).unwrap();
    let kept = lines(&ix, json!({"id": UPLOAD, "file": "transcript.txt"})).unwrap();
    assert_eq!(
        kept["lines"],
        json!(["[00:00:01] Velkommen til styremøtet.", "[00:00:09] Pris og kunde er tema."]),
        "a file gone since the scan still answers its indexed lines until a scan"
    );
    rescan(&mut ix);
    assert_eq!(lines(&ix, json!({"id": UPLOAD, "file": "transcript.txt"})), Err(ReadError::NotFound), "the scan removed its row and its text");
}

#[test]
fn no_file_is_read_after_the_scan() {
    let ix = index();
    let mut want = Vec::new();
    for id in MEETINGS {
        let page = list::get_meeting(&ix.conn, id).unwrap().unwrap();
        for file in page["files"].as_array().unwrap() {
            let name = file["name"].as_str().unwrap().to_string();
            let text = fs::read_to_string(ix.f.folder(id).join(&name)).unwrap();
            let complete = &text[..text.rfind('\n').map_or(0, |i| i + 1)];
            let expected: Vec<String> = complete.lines().map(str::to_string).collect();
            want.push((id, name, file["fp"].clone(), expected));
        }
    }
    assert_eq!(want.len(), 14, "every read file of the seven meetings");
    let away = ix.f.events.with_file_name("events-away");
    fs::rename(&ix.f.events, &away).unwrap();
    for (id, name, fp, expected) in &want {
        let v = lines(&ix, json!({"id": id, "file": name})).unwrap_or_else(|e| panic!("{id} {name}: {e:?} with the events folder gone"));
        assert_eq!(v["lines"], json!(expected), "{id} {name}");
        assert_eq!((v["total"].clone(), v["fp"].clone(), v["truncated"].clone()), (json!(expected.len()), fp.clone(), json!(false)), "{id} {name}");
    }
    assert!(list::get_meeting(&ix.conn, DUAL).unwrap().is_some());
    fs::rename(&away, &ix.f.events).unwrap();
}

#[test]
fn bad_read_lines_params_are_refused() {
    let ix = index();
    for p in [
        json!({"id": NORWEGIAN, "file": "notes.txt", "from": 0}),
        json!({"id": NORWEGIAN, "file": "notes.txt", "from": -1}),
        json!({"id": NORWEGIAN, "file": "notes.txt", "from": 3, "to": 2}),
        json!({"id": NORWEGIAN, "file": "notes.txt", "from": "1"}),
        json!({"id": NORWEGIAN}),
        json!({"file": "notes.txt"}),
        json!({"id": 5, "file": "notes.txt"}),
    ] {
        assert!(matches!(lines(&ix, p.clone()), Err(ReadError::InvalidParams(_))), "{p}");
    }
}

#[test]
fn read_lines_cuts_an_answer_over_its_budget() {
    let ix = index();
    let v = list::read_lines(&ix.conn, &json!({"id": DUAL, "file": "summary_en.txt"}), 600).unwrap();
    assert_eq!(v["truncated"], true);
    let got: Vec<String> = v["lines"].as_array().unwrap().iter().map(|l| l.as_str().unwrap().to_string()).collect();
    assert!(!got.is_empty() && got.len() < 8, "{} lines", got.len());
    let used: usize = v["lines"].as_array().unwrap().iter().map(|l| l.to_string().len()).sum();
    assert!(used <= 600, "{used} bytes over a 600 budget");
    let whole = lines(&ix, json!({"id": DUAL, "file": "summary_en.txt"})).unwrap();
    assert_eq!(whole["truncated"], false);
    assert_eq!(&whole["lines"].as_array().unwrap()[..got.len()], v["lines"].as_array().unwrap().as_slice());
    assert_eq!(v["to"], got.len() as i64, "to names the last line sent");
}

#[test]
fn read_lines_counts_the_whole_lines_array_against_its_budget() {
    let ix = index_of(notes_tree(&["a"; 50]));
    let v = list::read_lines(&ix.conn, &json!({"id": "notater_2026-01-02_100000", "file": "notes.txt"}), 100).unwrap();
    assert_eq!(v["truncated"], true);
    let sent = v["lines"].as_array().unwrap().len();
    assert!(sent > 0, "at least one line fits");
    let array = v["lines"].to_string().len();
    assert!(array <= 100, "{array} bytes of lines, brackets and commas, over a 100 budget ({sent} lines)");
}

// ---- the search: Norwegian letter for letter ----

#[test]
fn norwegian_letters_are_never_folded_in_the_word_table() {
    let ix = index();
    let n = |a, b| k(NORWEGIAN, "notes.txt", a, b);
    let has = |text: &str, yes: Key, no: Key| {
        let h = hits(&q(&ix, text));
        assert!(h.contains(&yes), "{text} must find {yes:?}: {h:?}");
        assert!(!h.contains(&no), "{text} must not find {no:?}");
    };
    has("så", n(1, 1), n(2, 2));
    has("sa", n(2, 2), n(1, 1));
    has("får", n(3, 3), n(4, 4));
    has("far", n(4, 4), n(3, 3));
    has("møte", k(NORWEGIAN, "transcript.txt", 5, 8), n(5, 5));
    let mote = q(&ix, "mote");
    assert_eq!(hits(&mote), vec![n(5, 5)]);
    let nr = near(&mote);
    assert!(!nr.contains(&k(NORWEGIAN, "transcript.txt", 5, 8)) && !nr.contains(&k(NORWEGIAN, "summary_nb.txt", 1, 1)), "mote never reaches møte: {nr:?}");
}

#[test]
fn cafe_finds_cafe_with_its_accent_as_a_near_match_only() {
    let ix = index();
    let v = q(&ix, "cafe");
    assert!(hits(&v).is_empty());
    assert_eq!(near(&v), vec![k(NORWEGIAN, "notes.txt", 6, 6)]);
    let snippet = v["near"][0]["passage"]["snippet"].as_str().unwrap();
    assert!(snippet.contains(&format!("{MARK_START}café{MARK_END}")), "{snippet:?}");
}

#[test]
fn a_misspelt_name_is_a_near_match_and_never_a_hit() {
    let ix = index();
    let v = q(&ix, "Jakobsen");
    assert!(hits(&v).is_empty());
    assert_eq!(near(&v), vec![k(NORWEGIAN, "transcript.txt", 5, 8)]);
    let snippet = v["near"][0]["passage"]["snippet"].as_str().unwrap();
    assert!(snippet.contains(&format!("{MARK_START}Jacobsen{MARK_END}")), "{snippet:?}");
    assert!(v["near"][0]["share"].as_f64().unwrap() >= 0.5);
    let v = q(&ix, "Sorensen");
    assert!(hits(&v).is_empty(), "Sorensen is not Sørensen in the word table");
    assert_eq!(set(near(&v)), set(vec![k(NORWEGIAN, "", 0, 0), k(NORWEGIAN, "transcript.txt", 5, 8)]));
}

#[test]
fn a_nonsense_word_gives_no_hits_and_no_near_matches() {
    let ix = index();
    let v = q(&ix, "xqzvwk");
    assert_eq!((v["hits"].clone(), v["near"].clone(), v["hit_count"].clone(), v["meeting_count"].clone()), (json!([]), json!([]), json!(0), json!(0)));
}

#[test]
fn pieces_from_two_words_never_add_up_and_one_shared_piece_is_never_enough() {
    let ix = index();
    let v = q(&ix, "pricing");
    assert!(!near(&v).contains(&k(DUAL, "notes.txt", 1, 1)), "price + thing is not pricing");
    let v = q(&ix, "pris");
    assert!(!near(&v).contains(&k(DUAL, "notes.txt", 3, 3)), "prime shares one piece with pris");
    assert_eq!(near(&v), Vec::<Key>::new());
}

#[test]
fn a_plain_word_gives_exactly_its_passages_and_words_starting_with_it() {
    let ix = index();
    let v = q(&ix, "pris");
    assert_eq!(
        set(hits(&v)),
        set(vec![
            k(NORWEGIAN, "", 0, 0),
            k(NORWEGIAN, "transcript.txt", 5, 8),
            k(NORWEGIAN, "summary_nb.txt", 1, 1),
            k(DUAL, "translated_nb.txt", 1, 2),
            k(UPLOAD, "transcript.txt", 1, 2),
            k(LINK, "", 0, 0),
        ])
    );
    assert_eq!(v["hit_count"], 6);
    assert_eq!(v["meeting_count"], 4);
    let v = q(&ix, "pricing");
    assert_eq!(
        set(hits(&v)).len() + v["hits"][0]["more"].as_u64().unwrap() as usize,
        4,
        "four passages say pricing: three shown, one more"
    );
    assert_eq!(v["hit_count"], 4);
    assert_eq!(v["hits"].as_array().unwrap().len(), 1);
    assert_eq!(v["hits"][0]["passages"].as_array().unwrap().len(), HITS_PER_MEETING);
    assert_eq!(v["hits"][0]["more"], 1);
    let shown = set(hits(&v));
    let all = set(vec![k(DUAL, "visual.txt", 1, 1), k(DUAL, "summary_en.txt", 3, 4), k(DUAL, "transcript.txt", 4, 5), k(DUAL, "transcript.txt", 1, 2)]);
    assert!(shown.is_subset(&all));
}

#[test]
fn a_word_hit_is_never_repeated_as_a_near_match() {
    let ix = index();
    let v = q(&ix, "Jacobsen Jakobsen");
    assert!(hits(&v).contains(&k(NORWEGIAN, "transcript.txt", 5, 8)));
    assert!(!near(&v).contains(&k(NORWEGIAN, "transcript.txt", 5, 8)));
}

#[test]
fn near_matches_are_at_most_ten() {
    let lines: Vec<String> = (1..=14).map(|i| format!("Jacobsen nr {i}.")).collect();
    let ix = index_of(notes_tree(&lines.iter().map(String::as_str).collect::<Vec<_>>()));
    let v = q(&ix, "Jakobsen");
    assert_eq!(v["near"].as_array().unwrap().len(), NEAR_MAX);
    assert_eq!(NEAR_MAX, 10);
}

#[test]
fn near_matches_rank_by_their_share_before_bm25() {
    let ix = index_of(notes_tree(&["Jakobsson ringte.", "Jacobsen."]));
    let v = q(&ix, "Jakobsen");
    let order: Vec<i64> = near(&v).iter().map(|k| k.2).collect();
    assert_eq!(order, vec![1, 2], "4 of 6 pieces before 3 of 6, although bm25 prefers the shorter line");
}

#[test]
fn the_near_check_sees_every_passage_the_fuzzy_table_returns() {
    let mut lines = vec!["obs bse sen kob ako".to_string(); 40];
    lines.push(format!("Jacobsen {}", words("filler", 120)));
    let ix = index_of(notes_tree(&lines.iter().map(String::as_str).collect::<Vec<_>>()));
    let v = q(&ix, "Jakobsen");
    assert_eq!(near(&v).iter().map(|k| k.2).collect::<Vec<_>>(), vec![41], "the long line ranks last on pieces and still counts");
}

// ---- the common-word rule ----

#[test]
fn on_a_small_index_no_word_is_dropped() {
    let ix = index();
    let v = q(&ix, "pricing Fjordlys");
    assert_eq!(v["dropped"], json!([]));
    assert_eq!(v["common_rule"], false);
    assert_eq!(set(group_ids(&v).into_iter().map(|i| k(&i, "", 0, 0)).collect()), set(vec![k(NORWEGIAN, "", 0, 0), k(DUAL, "", 0, 0)]));
    let v = find(&ix, json!({"q": "pricing Fjordlys", "common_floor": 0}));
    assert_eq!(v["dropped"], json!(["pricing"]), "above the floor a word in more than 5% of passages goes");
    assert_eq!(v["common_rule"], true);
    assert_eq!(group_ids(&v), [NORWEGIAN]);
    let at_floor = find(&ix, json!({"q": "pricing Fjordlys", "common_floor": PASSAGES}));
    assert_eq!((at_floor["common_rule"].clone(), at_floor["dropped"].clone()), (json!(false), json!([])), "an index of exactly the floor is not above it");
    let above = find(&ix, json!({"q": "pricing Fjordlys", "common_floor": PASSAGES - 1}));
    assert_eq!((above["common_rule"].clone(), above["dropped"].clone()), (json!(true), json!(["pricing"])), "one passage above the floor");
}

#[test]
fn the_rule_never_drops_inside_a_phrase_from_a_one_word_query_or_every_word() {
    let ix = index();
    let at = |text: &str| find(&ix, json!({"q": text, "common_floor": 0}));
    let v = at("the trial");
    assert_eq!(v["dropped"], json!(["the"]));
    assert_eq!(hits(&v), vec![k(DUAL, "transcript.txt", 4, 5)]);
    let v = at("\"the trial\"");
    assert_eq!(v["dropped"], json!([]));
    assert_eq!(hits(&v), vec![k(DUAL, "transcript.txt", 4, 5)]);
    assert_eq!(at("the")["dropped"], json!([]));
    assert!(at("the")["hit_count"].as_u64().unwrap() > 0);
    assert_eq!(at("the pricing")["dropped"], json!([]), "dropping every word drops none");
    assert_eq!(COMMON_SHARE, 0.05);
}

// ---- what the typed text can and cannot do ----

#[test]
fn no_typed_text_is_fts_syntax() {
    let ix = index();
    let plain = set(hits(&q(&ix, "pricing")));
    for x in ["\"", "*", "-", ":", "^", "(", ")", "+", "{", "}", "'", "pricing\"", "\"pricing", "body:pricing", "pri*ng"] {
        let v = search::search(&ix.conn, &SearchQuery::from_params(&json!({"q": format!("{x} pricing")})).unwrap());
        let v = v.unwrap_or_else(|e| panic!("{x:?} made the query fail: {e}"));
        if !x.chars().any(char::is_alphanumeric) {
            assert_eq!(set(hits(&v)), plain, "{x:?}");
        }
    }
    for op in ["NEAR", "AND", "OR", "NOT", "NEAR(pricing", "NEAR/2"] {
        let typed = q(&ix, &format!("{op} pricing"));
        let quoted = q(&ix, &format!("\"{op}\" pricing"));
        assert_eq!(hits(&typed), hits(&quoted), "{op}");
    }
    for blank in ["", "   ", "\t", "\"\"", "\" \""] {
        let v = q(&ix, blank);
        assert_eq!((v["hits"].clone(), v["near"].clone(), v["hit_count"].clone()), (json!([]), json!([]), json!(0)), "{blank:?}");
    }
    assert!(SearchQuery::from_params(&json!({})).is_err());
    assert!(SearchQuery::from_params(&json!({"q": 5})).is_err());
    assert!(SearchQuery::from_params(&json!({"q": "x", "sort": "bogus"})).is_err());
    assert!(SearchQuery::from_params(&json!({"q": "x", "filters": {"colour": 1}})).is_err());
    assert!(SearchQuery::from_params(&json!({"q": "x", "limit": 0})).is_err());
}

#[test]
fn half_a_word_finds_the_word_while_typing() {
    let ix = index();
    assert!(hits(&q(&ix, "pric")).contains(&k(DUAL, "notes.txt", 1, 1)));
    assert!(hits(&q(&ix, "pricing tri")).contains(&k(DUAL, "transcript.txt", 4, 5)));
    assert!(hits(&q(&ix, "\"pric\"")).is_empty(), "a quoted word is a whole word");
}

// ---- the answer's shape, the order, the filters ----

#[test]
fn a_hit_carries_its_place_and_a_snippet_with_markers_never_markup() {
    let ix = index();
    let v = q(&ix, "tiers");
    let g = &v["hits"][0];
    assert_eq!(g["meeting"]["id"], DUAL);
    let p = &g["passages"][0];
    assert_eq!((p["source"].as_str(), p["file"].as_str(), p["photo"].as_str(), p["visual_kind"].as_str()), (Some("visual"), Some("visual.txt"), Some("photo_01.png"), Some("screenshot")));
    assert_eq!((p["at"].as_str(), p["speaker"].clone()), (Some("14:05:00"), Value::Null));
    assert_eq!(p["fp"], fp(&ix.f.folder(DUAL).join("visual.txt")));
    assert!(p["passage"].as_i64().unwrap() > 0);
    let s = p["snippet"].as_str().unwrap();
    assert!(s.contains(&format!("{MARK_START}tiers{MARK_END}")), "{s:?}");
    assert!(!s.contains('<') && !s.contains('>'));
    let v = q(&ix, "acme");
    assert_eq!(v["hits"][0]["passages"][0]["source"], "title", "a title passage weighs more than a body");
    assert_eq!(v["hits"][0]["passages"][0]["file"], "");
    assert_eq!(v["hits"][0]["passages"][0]["fp"], Value::Null);
    let v = q(&ix, "trial");
    assert_eq!(v["hits"][0]["passages"][0]["speaker"], "them");
    assert_eq!(v["hits"][0]["meeting"], listed(&ix, json!({"filters": {"kind": "live", "has_screenshots": true}}))["meetings"][0]);
}

#[test]
fn search_orders_by_relevance_or_date_and_limits_the_meetings() {
    let ix = index();
    assert_eq!(group_ids(&find(&ix, json!({"q": "pricing Fjordlys", "sort": "date"}))), [NORWEGIAN, DUAL]);
    let v = find(&ix, json!({"q": "pris", "limit": 2}));
    assert_eq!(v["hits"].as_array().unwrap().len(), 2);
    assert_eq!(v["meeting_count"], 4);
    assert_eq!(group_ids(&find(&ix, json!({"q": "pris", "sort": "date"}))), [NORWEGIAN, DUAL, UPLOAD, LINK]);
}

#[test]
fn the_filters_apply_to_both_tiers() {
    let ix = index();
    assert!(hits(&find(&ix, json!({"q": "pricing", "filters": {"to": DUAL_STARTED_MS}}))).is_empty());
    assert!(near(&find(&ix, json!({"q": "Sorensen", "filters": {"kind": "upload"}}))).is_empty());
    assert!(near(&find(&ix, json!({"q": "cafe", "filters": {"has_screenshots": true}}))).is_empty());
    assert_eq!(group_ids(&find(&ix, json!({"q": "pris", "filters": {"person": "anne h"}}))), [UPLOAD]);
}

// ---- the two settings ----

#[test]
fn the_settings_have_cheap_defaults_and_a_bad_value_falls_back() {
    assert_eq!((DEFAULT_NEAR_SHARE, NEAR_MIN_PIECES, DEFAULT_COMMON_FLOOR, MAX_COMMON_FLOOR), (0.5, 2, 2000, 1_000_000_000));
    let share = |v: Value| SearchQuery::from_params(&json!({"q": "x", "near_share": v})).unwrap().near_share();
    let floor = |v: Value| SearchQuery::from_params(&json!({"q": "x", "common_floor": v})).unwrap().common_floor();
    assert_eq!(SearchQuery::from_params(&json!({"q": "x"})).unwrap().near_share(), 0.5);
    assert_eq!(SearchQuery::from_params(&json!({"q": "x"})).unwrap().common_floor(), 2000);
    assert_eq!(share(json!(0.75)), 0.75);
    assert_eq!(share(json!(1)), 1.0);
    for bad in [json!(0), json!(-0.5), json!(1.5), json!("0.5"), Value::Null, json!(true), json!([0.5]), json!("high")] {
        assert_eq!(share(bad.clone()), 0.5, "{bad}");
    }
    assert_eq!(floor(json!(0)), 0);
    assert_eq!(floor(json!(5000)), 5000);
    assert_eq!(floor(json!(1_000_000_000)), 1_000_000_000);
    for bad in [json!(-1), json!(2.5), json!("2000"), Value::Null, json!(2_000_000_000u64), json!(false), json!("off")] {
        assert_eq!(floor(bad.clone()), 2000, "{bad}");
    }
}

#[test]
fn the_share_setting_is_the_one_the_near_check_uses() {
    let ix = index();
    assert!(near(&find(&ix, json!({"q": "Jakobsen", "near_share": 0.75}))).is_empty(), "3 of 6 is below 0.75");
    assert!(near(&find(&ix, json!({"q": "Sorensen", "near_share": 0.75}))).is_empty(), "4 of 6 is below 0.75");
    assert_eq!(near(&find(&ix, json!({"q": "Sorensen", "near_share": 0.6}))).len(), 2);
    let v = find(&ix, json!({"q": "Sorensen", "near_share": 0.6, "common_floor": 0}));
    assert_eq!(v["settings"], json!({"near_share": 0.6, "common_floor": 0}));
    assert_eq!(q(&ix, "x")["settings"], json!({"near_share": 0.5, "common_floor": 2000}));
}

#[test]
fn fold_and_pieces_follow_the_fuzzy_table() {
    assert_eq!(search::fold("Café"), "cafe");
    assert_eq!(search::fold("Åse"), "ase");
    assert_eq!(search::fold("Sørensen"), "sørensen");
    assert_eq!(search::fold("ÆRLIG"), "ærlig");
    assert_eq!(search::pieces("Jakobsen"), ["jak", "ako", "kob", "obs", "bse", "sen"]);
    assert_eq!(search::pieces("anna"), ["ann", "nna"]);
    assert_eq!(search::pieces("aaaa"), ["aaa"]);
    assert!(search::pieces("abc").len() == 1 && search::pieces("ab").is_empty());
}
