//! The meeting page's line about who sees a meeting, decided in Rust from the team connection, the meeting's own
//! choice, where its marker says it was sent and whether it is all there; and take back wired into the passes, the
//! status and Disconnect. Made-up names.

use std::cell::Cell;
use std::path::Path;

use crate::meeting_storage::page_line::{meeting_line, Facts, Vis};
use crate::meeting_storage::plan::{By, Marker, Place, Sent, Uploaded, MARKER};
use crate::meeting_storage::sharing::{shared_ids, SHARED_IDS_MAX};
use crate::meeting_storage::take_back::taken_back_note;
use crate::team::connection::{Conn, Here};

fn here() -> Here {
    Here { account: "acmearvidmeetings".into(), container: "meetings".into(), name: Some("Kari Nordmann".into()), email: Some("kari@example.com".into()) }
}
fn at(account: &str) -> Sent {
    Sent::To(Place { account: account.into(), container: "meetings".into(), sent_under: "kari@example.com".into() })
}
/// The facts of one meeting: its choice, where it went, whether its marker blob is up, whether the sweep takes it,
/// whether its names pass the rule.
fn of(vis: Vis, sent: Sent, complete: bool, swept: bool, name_ok: bool) -> Facts {
    Facts { vis, sent, complete, swept, name_ok }
}
type Want = (Option<&'static str>, Option<&'static str>);

#[test]
fn the_page_line_follows_the_four_states() {
    let c = || Conn::Connected(here());
    let l = || Conn::Lost(here());
    let same = || at("acmearvidmeetings");
    let other = || at("otherarvidmeetings");
    use Vis::{Private, Team, Unknown};
    let rows: Vec<(Conn, Facts, Want)> = vec![
        (Conn::Off, of(Team, same(), true, true, true), (None, None)),
        (Conn::Off, of(Private, Sent::Nothing, false, true, true), (None, None)),
        (Conn::NotConnected, of(Team, same(), true, true, true), (None, None)),
        (Conn::NotConnected, of(Private, Sent::Nothing, false, true, true), (None, None)),
        (c(), of(Team, same(), true, true, true), (Some("shared"), Some("makePrivate"))),
        (c(), of(Team, same(), false, true, true), (Some("notYet"), Some("makePrivate"))),
        (c(), of(Team, Sent::Nothing, false, true, true), (Some("notYet"), Some("makePrivate"))),
        (c(), of(Team, Sent::Nothing, false, false, true), (Some("private"), Some("share"))),
        (c(), of(Team, Sent::Nothing, false, true, false), (Some("cannotShare"), Some("makePrivate"))),
        (c(), of(Team, other(), true, true, true), (Some("elsewhere"), None)),
        (c(), of(Team, Sent::Unknown, false, true, true), (Some("elsewhere"), None)),
        (c(), of(Private, Sent::Nothing, false, true, true), (Some("private"), Some("share"))),
        (c(), of(Private, Sent::Nothing, false, false, true), (Some("private"), Some("share"))),
        (c(), of(Private, Sent::Nothing, false, true, false), (Some("cannotShare"), None)),
        (c(), of(Private, same(), true, true, true), (Some("waiting"), None)),
        (c(), of(Private, other(), true, true, true), (Some("elsewhere"), None)),
        (c(), of(Private, Sent::Unknown, false, true, true), (Some("elsewhere"), None)),
        (c(), of(Unknown, same(), true, true, true), (None, None)),
        (l(), of(Team, same(), true, true, true), (Some("shared"), Some("makePrivate"))),
        (l(), of(Team, same(), false, true, true), (Some("notYet"), Some("makePrivate"))),
        (l(), of(Team, Sent::Nothing, false, false, true), (Some("private"), None)),
        (l(), of(Team, other(), true, true, true), (None, None)),
        (l(), of(Private, same(), true, true, true), (Some("waiting"), None)),
        (l(), of(Private, Sent::Nothing, false, true, true), (None, None)),
        (l(), of(Private, other(), true, true, true), (None, None)),
    ];
    for (i, (conn, facts, want)) in rows.into_iter().enumerate() {
        let got = meeting_line(&conn, &facts);
        assert_eq!((got.line, got.action), want, "row {i}");
    }
}

#[test]
fn the_answer_carries_only_its_line_and_action() {
    let shared = serde_json::to_value(meeting_line(&Conn::Connected(here()), &of(Vis::Team, at("acmearvidmeetings"), true, true, true))).unwrap();
    assert_eq!(shared, serde_json::json!({ "line": "shared", "action": "makePrivate" }));
    let none = serde_json::to_value(meeting_line(&Conn::Off, &of(Vis::Team, Sent::Nothing, false, true, true))).unwrap();
    assert_eq!(none, serde_json::json!({ "line": null, "action": null }));
}

#[test]
fn a_meeting_reads_team_private_or_unknown_as_the_gates_do() {
    for (json, want) in [
        (r#"{"visibility":"team"}"#, "team"),
        (r#"{"visibility":"private"}"#, "private"),
        (r#"{"recordedBy":"arvid-open"}"#, "private"),
        (r#"{"visibility":"Team"}"#, "unknown"),
        (r#"{"visibility":"team","visibility":"private"}"#, "unknown"),
        (r#"{"visibility":true}"#, "unknown"),
        ("{", "unknown"),
        ("", "unknown"),
    ] {
        let got = match Vis::of(json) {
            Vis::Team => "team",
            Vis::Private => "private",
            Vis::Unknown => "unknown",
        };
        assert_eq!(got, want, "{json}");
    }
}

/// The commands about one meeting live beside the uploader but answer the same windows as the team part's: each
/// asks `team::connection::allowed` (off in server mode, the main window only) before anything else.
#[test]
fn every_sharing_command_is_admitted_first() {
    let src = include_str!("meeting_storage/sharing.rs");
    let lines: Vec<&str> = src.lines().collect();
    let mut seen = 0;
    for (i, l) in lines.iter().enumerate() {
        if !l.trim_start().starts_with(concat!("#[tauri::", "command")) {
            continue;
        }
        let open = (i..lines.len()).find(|&j| lines[j].trim_end().ends_with('{')).expect("a command has a body");
        let first = lines.get(open + 1).copied().unwrap_or("");
        assert!(first.contains("connection::allowed("), "sharing.rs:{}: the command's first line is {first:?}", i + 1);
        seen += 1;
    }
    assert_eq!(seen, 4, "team_meeting_get, team_meetings_shared_get, meeting_visibility_set and team_take_back");
}

#[test]
fn take_back_runs_in_the_one_pass_lock_from_the_sweep_the_page_and_disconnect() {
    let cut = |src: &'static str| src.split_once(concat!("#[cfg(test)]\n", "mod tests {")).map_or(src, |(p, _)| p);
    let body = |src: &'static str, f: &str| -> &'static str {
        let from = src.split_once(f).unwrap_or_else(|| panic!("{f}")).1;
        from.split_once("\n}\n").expect("its body ends at its closing brace").0
    };
    let storage = cut(include_str!("meeting_storage/mod.rs"));
    let sweep = body(storage, "fn storage_sync_sweep(");
    let lock = sweep.find(".pass.lock()").expect("the sweep takes the pass lock");
    for call in ["take_back::finish_waiting(", "take_back::delete_again("] {
        let at = sweep.find(call).unwrap_or_else(|| panic!("{call} in the sweep"));
        assert!(at > lock, "{call} runs under the pass lock");
    }
    let status = body(storage, "fn storage_sync_status(");
    assert!(status.contains("waiting_now(") && status.contains("refused_before("), "retry also while a take back waits");
    let sharing = cut(include_str!("meeting_storage/sharing.rs"));
    let page = body(sharing, "fn team_take_back(");
    let (private_at, lock_at, back_at) = (page.find("set_visibility(").unwrap(), page.find(".pass.lock()").unwrap(), page.find("take_back::take_back(").unwrap());
    assert!(private_at < lock_at && lock_at < back_at, "Private first, then the lock, then take back");
    let finish = body(sharing, "fn finish_waiting_take_backs(");
    assert!(finish.find(".pass.lock()").unwrap() < finish.find("take_back::finish_waiting(").unwrap(), "Disconnect's finish runs under the lock");
    let hook = body(cut(include_str!("team/disconnect.rs")), "fn finish_take_backs(");
    assert!(hook.contains("meeting_storage::sharing::finish_waiting_take_backs("), "Disconnect asks the uploader's side, in its one named place");
    let lib = include_str!("lib.rs");
    for cmd in [
        "meeting_storage::sharing::meeting_visibility_set",
        "meeting_storage::sharing::team_meeting_get",
        "meeting_storage::sharing::team_meetings_shared_get",
        "meeting_storage::sharing::team_take_back",
    ] {
        assert!(lib.contains(cmd), "{cmd} is registered");
    }
}

/// The commands hold the rule in one named place each: Disconnect's finish asks `tries_take_backs` (Connected and
/// Lost), and Team is written only while connected.
#[test]
fn the_commands_ask_the_connection_by_the_named_rules() {
    let src = include_str!("meeting_storage/sharing.rs");
    let body = |f: &str| src.split_once(f).unwrap_or_else(|| panic!("{f}")).1.split_once("\n}\n").expect("its body ends").0;
    let finish = body("fn finish_waiting_take_backs(");
    assert!(finish.contains("tries_take_backs(&connection::now(app))"), "Disconnect's finish asks the named rule");
    assert!(!finish.contains("Conn::"), "and no rule of its own");
    let set = body("fn meeting_visibility_set(");
    assert!(set.contains("let team_ok = matches!(connection::now(&app), Conn::Connected(_));"), "Team only while connected");
}

/// Disconnect asks its question while the connection is lost too: meetings made private still wait then, and the
/// finish counts them (a folder with no token or a refusing storage still waits). Only with no connection is there
/// nothing to try.
#[test]
fn disconnect_tries_the_take_backs_while_connected_and_while_lost() {
    use crate::meeting_storage::sharing::tries_take_backs;
    for (conn, want) in [(Conn::Off, false), (Conn::NotConnected, false), (Conn::Connected(here()), true), (Conn::Lost(here()), true)] {
        assert_eq!(tries_take_backs(&conn), want, "{conn:?}");
    }
}

const KARI_TEAM: &str = r#"{"recordedBy":"arvid-open","startedAt":"2026-12-18T14:00:00Z","visibility":"team"}"#;
const KARI_PRIVATE: &str = r#"{"recordedBy":"arvid-open","startedAt":"2026-12-18T14:00:00Z","visibility":"private"}"#;
/// When this computer first sent anything: before every meeting here.
const SINCE: i64 = 1_765_000_000;
const SHARED: &str = "a-shared_2026-12-18_150000";

fn here_place() -> Place {
    Place { account: "acmearvidmeetings".into(), container: "meetings".into(), sent_under: "kari@example.com".into() }
}
/// The local note of a meeting sent to `place`: `meeting.json` up, and the note's own blob up when `complete`.
fn note(place: Place, complete: bool) -> Marker {
    let mut m = Marker { place: Some(place), by: Some(By { email: "kari@example.com".into(), name: Some("Kari Nordmann".into()) }), ..Marker::default() };
    m.files.insert("meeting.json".into(), Uploaded { md5_b64: "M".into(), uploaded_at: "2026-12-18T15:20:00Z".into() });
    if complete {
        m.sent = Some(m.digest());
    }
    m
}
/// One meeting folder in a temporary events folder: its `meeting.json` (or none) and its note (or none).
fn folder(events: &Path, name: &str, meeting: Option<&str>, note: Option<&Marker>) {
    let dir = events.join(name);
    std::fs::create_dir_all(&dir).unwrap();
    if let Some(m) = meeting {
        std::fs::write(dir.join("meeting.json"), m).unwrap();
    }
    if let Some(n) = note {
        std::fs::write(dir.join(MARKER), serde_json::to_string_pretty(n).unwrap()).unwrap();
    }
}
fn ids(names: &[&str]) -> Vec<String> {
    names.iter().map(|n| n.to_string()).collect()
}

/// The rows ask once for the person's own meetings they show; Rust answers the ids whose page word is `shared` and no
/// other: not a Team meeting not all there yet or still running, not a Private one (waiting to be taken back, or with
/// a name the storage cannot take), not one shared in another storage, not a folder without `meeting.json`, not a
/// colleague's id, not a name that leaves the events folder. A meeting that reached the team stays shared while the
/// connection is lost.
#[test]
fn the_rows_answer_is_the_own_meetings_whose_page_word_is_shared_and_nothing_else() {
    let tmp = tempfile::tempdir().unwrap();
    let ev = tmp.path();
    folder(ev, SHARED, Some(KARI_TEAM), Some(&note(here_place(), true)));
    folder(ev, "b-not-all-there_2026-12-18_150000", Some(KARI_TEAM), Some(&note(here_place(), false)));
    folder(ev, "c-running_2026-12-18_150000", Some(KARI_TEAM), None);
    folder(ev, "d-waiting_2026-12-18_150000", Some(KARI_PRIVATE), Some(&note(here_place(), true)));
    folder(ev, "e-other-storage_2026-12-18_150000", Some(KARI_TEAM), Some(&note(Place { account: "otherarvidmeetings".into(), ..here_place() }, true)));
    folder(ev, "f-R&D_2026-12-18_150000", Some(KARI_PRIVATE), None);
    folder(ev, "g-no-record_2026-12-18_150000", None, Some(&note(here_place(), true)));
    let asked = ids(&[
        "b-not-all-there_2026-12-18_150000",
        "c-running_2026-12-18_150000",
        "d-waiting_2026-12-18_150000",
        SHARED,
        "e-other-storage_2026-12-18_150000",
        "f-R&D_2026-12-18_150000",
        "g-no-record_2026-12-18_150000",
        "kari@example.com/a-shared_2026-12-18_150000",
        "..",
        "../a-shared_2026-12-18_150000",
        "x-not-here_2026-12-18_150000",
    ]);
    for conn in [Conn::Connected(here()), Conn::Lost(here())] {
        assert_eq!(shared_ids(&conn, ev, &asked, || SINCE), [SHARED], "{conn:?}");
    }
}

/// Off and Not connected answer nothing without reading anything, not even when this computer first sent; in a team
/// state `since` is read once per ask, however many meetings it reads.
#[test]
fn off_and_not_connected_answer_nothing_without_reading_and_a_team_state_reads_since_once() {
    let tmp = tempfile::tempdir().unwrap();
    folder(tmp.path(), SHARED, Some(KARI_TEAM), Some(&note(here_place(), true)));
    folder(tmp.path(), "b-not-all-there_2026-12-18_150000", Some(KARI_TEAM), Some(&note(here_place(), false)));
    let asked = ids(&[SHARED, "b-not-all-there_2026-12-18_150000", "c-gone_2026-12-18_150000"]);
    for (conn, reads, want) in [
        (Conn::Off, 0, vec![]),
        (Conn::NotConnected, 0, vec![]),
        (Conn::Connected(here()), 1, vec![SHARED]),
        (Conn::Lost(here()), 1, vec![SHARED]),
    ] {
        let read = Cell::new(0);
        let got = shared_ids(&conn, tmp.path(), &asked, || {
            read.set(read.get() + 1);
            SINCE
        });
        assert_eq!(read.get(), reads, "{conn:?}");
        assert_eq!(got, want, "{conn:?}");
    }
    assert!(shared_ids(&Conn::Off, &tmp.path().join("no-such-folder"), &asked, || panic!("since is not read while off")).is_empty());
}

/// A list shows at most 500 meetings, so one ask reads at most 500 ids: the 500th is read, the 501st never is.
#[test]
fn the_rows_answer_reads_at_most_500_ids() {
    assert_eq!(SHARED_IDS_MAX, 500);
    let tmp = tempfile::tempdir().unwrap();
    folder(tmp.path(), SHARED, Some(KARI_TEAM), Some(&note(here_place(), true)));
    let mut asked: Vec<String> = (0..499).map(|i| format!("x-not-here-{i:03}_2026-12-18_150000")).collect();
    asked.push(SHARED.into());
    let c = Conn::Connected(here());
    assert_eq!(shared_ids(&c, tmp.path(), &asked, || SINCE), [SHARED], "the 500th id");
    asked.insert(0, "x-not-here_2026-12-18_150000".into());
    assert!(shared_ids(&c, tmp.path(), &asked, || SINCE).is_empty(), "the 501st id is not read");
}

/// A take back cut off after its first delete leaves the note as `take_back::taken_back_note` writes it; made Team
/// again, the meeting is not answered as shared until the next pass has sent all of it again. The same meeting with
/// its note as it was before the take back is.
#[test]
fn a_meeting_whose_take_back_was_cut_off_is_not_shared_after_team_again() {
    let tmp = tempfile::tempdir().unwrap();
    let complete = note(here_place(), true);
    let c = Conn::Connected(here());
    folder(tmp.path(), SHARED, Some(KARI_TEAM), Some(&complete));
    assert_eq!(shared_ids(&c, tmp.path(), &ids(&[SHARED]), || SINCE), [SHARED]);
    folder(tmp.path(), SHARED, Some(KARI_TEAM), Some(&taken_back_note(&complete)));
    assert!(shared_ids(&c, tmp.path(), &ids(&[SHARED]), || SINCE).is_empty());
    assert!(shared_ids(&Conn::Lost(here()), tmp.path(), &ids(&[SHARED]), || SINCE).is_empty());
}

/// The rows' command: nothing is read outside the team states (the answer comes before the events folder, the
/// blocking thread and `since`), `since` is read once, never per meeting, and nothing is logged.
#[test]
fn the_rows_command_reads_nothing_outside_the_team_states_and_logs_nothing() {
    let src = include_str!("meeting_storage/sharing.rs");
    let prod = src.split_once(concat!("#[cfg(test)]\n", "mod tests {")).map_or(src, |(p, _)| p);
    let body = |f: &str| prod.split_once(f).unwrap_or_else(|| panic!("{f}")).1.split_once("\n}\n").expect("its body ends").0;
    let cmd = body("pub async fn team_meetings_shared_get(");
    let off = cmd.find("Conn::Off | Conn::NotConnected => return Ok(Vec::new())").expect("Off and Not connected answer at once");
    for later in ["events_of(", "spawn_blocking(", "since_of("] {
        assert!(cmd.find(later).is_some_and(|at| at > off), "{later} only after Off and Not connected answered");
    }
    assert_eq!(cmd.matches("since_of(").count(), 1, "since is read once per ask");
    let pure = body("pub(crate) fn shared_ids(");
    assert!(pure.contains("SHARED_IDS_MAX"), "the cap is applied where the ids are read");
    let facts = body("fn facts_of(");
    assert!(!facts.contains("since_of("), "since comes in; it is never read per meeting");
    for (name, part) in [("the command", cmd), ("shared_ids", pure), ("facts_of", facts)] {
        for bad in ["eprintln!", "println!", "trace(", "log::"] {
            assert!(!part.contains(bad), "{name} logs: {bad}");
        }
    }
}
