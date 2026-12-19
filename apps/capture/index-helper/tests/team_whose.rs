//! The list and the search narrowed to whose meetings they hold: `filters.whose` is `mine` (the person's own), `team`
//! (the team area's) or `all`; a list or a search without it is `mine`, which is what Arvid's Meetings screen asks,
//! so the screen shows nothing new. A wrong value is refused. The close spellings keep to it too. Every row says
//! whose it is.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/team.rs"]
mod team;

use process::Helper;
use serde_json::{json, Value};
use team::{serve_args, team_id, team_tree, KARI, KARI_MEETING, OLA, OLA_MEETING, OWN};

/// A helper over the team tree that has scanned once.
fn scanned() -> (team::Team, Helper) {
    let t = team_tree();
    let mut h = Helper::start_with(&serve_args(&t, true));
    h.result(1, "scan", json!({}));
    (t, h)
}

fn list_ids(v: &Value) -> Vec<String> {
    v["meetings"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap().to_string()).collect()
}

fn hit_ids(v: &Value) -> Vec<String> {
    v["hits"].as_array().unwrap().iter().map(|g| g["meeting"]["id"].as_str().unwrap().to_string()).collect()
}

fn near_ids(v: &Value) -> Vec<String> {
    v["near"].as_array().unwrap().iter().map(|n| n["meeting"]["id"].as_str().unwrap().to_string()).collect()
}

#[test]
fn whose_picks_mine_team_or_all_and_mine_is_the_default() {
    let (_t, mut h) = scanned();
    let (kari, ola, own) = (team_id(KARI, KARI_MEETING), team_id(OLA, OLA_MEETING), OWN.to_string());
    assert_eq!(list_ids(&h.result(2, "list_meetings", json!({}))), [own.clone()], "no whose: the person's own");
    assert_eq!(list_ids(&h.result(3, "list_meetings", Value::Null)), [own.clone()], "no params: the person's own");
    assert_eq!(list_ids(&h.result(4, "list_meetings", json!({"filters": {"kind": "live"}}))), [own.clone()]);
    assert_eq!(list_ids(&h.result(5, "list_meetings", json!({"filters": {"whose": "mine"}}))), [own.clone()]);
    let team = h.result(6, "list_meetings", json!({"filters": {"whose": "team"}}));
    assert_eq!((list_ids(&team), team["total"].clone()), (vec![ola.clone(), kari.clone()], json!(2)));
    assert_eq!(list_ids(&h.result(7, "list_meetings", json!({"filters": {"whose": "all"}}))), [ola, kari, own]);
    assert_eq!(h.finish(), Some(0));
}

#[test]
fn a_wrong_whose_is_refused() {
    let (_t, mut h) = scanned();
    let mut id = 2;
    for bad in [json!("ours"), json!(""), json!("Mine"), json!(" all"), json!(1), json!(true), Value::Null, json!(["mine"])] {
        let (code, _) = h.error(id, "list_meetings", json!({"filters": {"whose": bad.clone()}}));
        assert_eq!(code, -32602, "list_meetings with whose {bad}");
        let (code, _) = h.error(id + 1, "search", json!({"q": "lisensavtalen", "filters": {"whose": bad.clone()}}));
        assert_eq!(code, -32602, "search with whose {bad}");
        id += 2;
    }
    assert_eq!(h.finish(), Some(0));
}

#[test]
fn search_and_its_close_spellings_keep_to_whose() {
    let (_t, mut h) = scanned();
    let (kari, ola, own) = (team_id(KARI, KARI_MEETING), team_id(OLA, OLA_MEETING), OWN.to_string());
    let words = |whose: Option<&str>, q: &str| {
        let mut p = json!({"q": q, "sort": "date"});
        if let Some(w) = whose {
            p["filters"] = json!({"whose": w});
        }
        p
    };
    assert_eq!(hit_ids(&h.result(2, "search", words(None, "lisensavtalen"))), [own.clone()]);
    assert_eq!(hit_ids(&h.result(3, "search", words(Some("all"), "lisensavtalen"))), [ola.clone(), kari.clone(), own.clone()]);
    assert_eq!(hit_ids(&h.result(4, "search", words(Some("team"), "lisensavtalen"))), [ola, kari.clone()]);
    let mine = h.result(5, "search", words(None, "fjellbudsjettet"));
    assert!(hit_ids(&mine).is_empty() && near_ids(&mine).is_empty(), "the person's own meetings never say it: {mine}");
    assert_eq!(hit_ids(&h.result(6, "search", words(Some("team"), "fjellbudsjettet"))), [kari.clone()]);
    let close = h.result(7, "search", words(Some("mine"), "fjellbudsjetet"));
    assert!(hit_ids(&close).is_empty() && near_ids(&close).iter().all(|id| !id.contains('/')), "a close spelling found a team meeting: {close}");
    let close = h.result(8, "search", words(Some("all"), "fjellbudsjetet"));
    assert!(near_ids(&close).contains(&kari) || hit_ids(&close).contains(&kari), "with all, the close spelling finds Kari's: {close}");
    assert_eq!(h.finish(), Some(0));
}

#[test]
fn a_meeting_row_says_whose_it_is() {
    let (_t, mut h) = scanned();
    let v = h.result(2, "list_meetings", json!({"filters": {"whose": "all"}}));
    let row = |id: &str| v["meetings"].as_array().unwrap().iter().find(|m| m["id"] == id).unwrap_or_else(|| panic!("{id} in {v}")).clone();
    let whose = |r: Value| (r["mine"].clone(), r["recorded_by"].clone(), r["recorded_by_name"].clone());
    assert_eq!(whose(row(OWN)), (json!(true), Value::Null, Value::Null));
    assert_eq!(whose(row(&team_id(KARI, KARI_MEETING))), (json!(false), json!(KARI), json!("Kari Nordmann")));
    assert_eq!(whose(row(&team_id(OLA, OLA_MEETING))), (json!(false), json!(OLA), Value::Null));
    let page = h.result(3, "get_meeting", json!({"id": team_id(KARI, KARI_MEETING)}));
    assert_eq!(whose(page["meeting"].clone()), (json!(false), json!(KARI), json!("Kari Nordmann")));
    assert_eq!(h.finish(), Some(0));
}
