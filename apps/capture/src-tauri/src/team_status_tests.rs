//! What the team part shows, and the rules behind its quiet lines. A storage that refuses a person who was never let
//! in says "not given access yet". Once access has worked, a refusal says "cannot reach right now"; only a second
//! refusal with a fresh token, at least an hour after the first, says access has ended, because a role given or taken
//! takes time to reach the storage. A success clears all of it. The count survives a restart. Disconnect asks first
//! while take backs wait and then removes the sign-in, the team file and the state file, in that order, under the one
//! secrets gate. Nothing under `src/team/` prints. Wired from `lib.rs` as `#[cfg(test)] mod team_status_tests;`.

use std::path::Path;
use std::sync::Mutex;

use crate::login::access::StorageDenied;
use crate::login::{Status, StoredLogin};
use crate::team::connection::{conn_of, Conn, Here};
use crate::team::disconnect::{remove_all, step, Step};
use crate::team::file::{parse, TeamFile, FILE, STATE_FILE};
use crate::team::record;
use crate::team::refusal::{after, Answer, Case, Record};
use crate::team::sign_in::TeamStore;
use crate::team::status::view_for;

const HOUR: i64 = 3_600_000;
const ZERO: &str = "00000000-0000-0000-0000-000000000000";
const KARI: &str = "kari@example.com";

fn worked() -> Record {
    after(Record { signed_in: true, ..Record::default() }, Answer::Worked, 0)
}

fn file() -> TeamFile {
    parse(&format!(r#"{{"team":{{"account":"acmearvidmeetings","clientId":"{ZERO}","container":"meetings","newMeetings":"team","tenantId":"{ZERO}","vendor":"azure"}}}}"#)).unwrap()
}

#[test]
fn not_let_in_until_access_has_worked_once() {
    let r = after(Record::default(), Answer::Mismatch { fresh: true }, 10);
    assert_eq!((r.case, r.first_refused_at), (Some(Case::NotLetIn), None), "never let in: nothing is counted");
    let r = after(r, Answer::Mismatch { fresh: true }, 10 + 5 * HOUR);
    assert_eq!(r.case, Some(Case::NotLetIn), "however long it takes");
    let r = after(r, Answer::Worked, 20 + 5 * HOUR);
    assert_eq!((r.case, r.let_in, r.first_refused_at), (None, true, None), "let in: the line goes by itself");
}

#[test]
fn access_ends_only_on_a_second_fresh_refusal_an_hour_after_the_first() {
    let cached = after(worked(), Answer::Mismatch { fresh: false }, 1_000);
    assert_eq!((cached.case, cached.first_refused_at), (Some(Case::CannotReach), None), "a cached token's refusal is not counted");
    let first = after(cached, Answer::Mismatch { fresh: true }, 2_000);
    assert_eq!((first.case, first.first_refused_at), (Some(Case::CannotReach), Some(2_000)));
    let early = after(first.clone(), Answer::Mismatch { fresh: true }, 2_000 + HOUR - 1_000);
    assert_eq!((early.case, early.first_refused_at), (Some(Case::CannotReach), Some(2_000)), "59:59 after the first: not yet, and the first time is kept");
    let late_cached = after(first.clone(), Answer::Mismatch { fresh: false }, 2_000 + 2 * HOUR);
    assert_eq!(late_cached.case, Some(Case::CannotReach), "a cached token never ends access");
    let ended = after(first, Answer::Mismatch { fresh: true }, 2_000 + HOUR);
    assert_eq!(ended.case, Some(Case::AccessEnded), "60:00 after the first, with a fresh token");
    assert_eq!(after(ended.clone(), Answer::Unreachable, 9 * HOUR).case, Some(Case::AccessEnded), "a later blip of another kind does not soften it");
    assert_eq!(after(ended.clone(), Answer::Mismatch { fresh: false }, 9 * HOUR).case, Some(Case::AccessEnded));
    let back = after(ended, Answer::Worked, 10 * HOUR);
    assert_eq!((back.case, back.first_refused_at, back.let_in), (None, None, true), "let in again: it works without a new import");
}

#[test]
fn a_refusal_right_after_access_first_worked_only_says_cannot_reach() {
    let r = after(worked(), Answer::Mismatch { fresh: true }, 5);
    assert_eq!(r.case, Some(Case::CannotReach), "a role still reaching the storage is not the end of access");
    let r = after(r, Answer::Mismatch { fresh: true }, 5 + 10 * 60_000);
    assert_eq!(r.case, Some(Case::CannotReach), "ten minutes later: still only cannot reach");
}

#[test]
fn other_refusals_say_cannot_reach_and_are_never_counted() {
    for start in [Record::default(), worked()] {
        let r = after(start, Answer::Unreachable, 7);
        assert_eq!((r.case, r.first_refused_at), (Some(Case::CannotReach), None), "a 404, another 403 or a refused token is never counted");
        let r = after(r, Answer::Unreachable, 7 + 2 * HOUR);
        assert_eq!(r.case, Some(Case::CannotReach), "however long it lasts");
    }
}

#[test]
fn the_first_refusal_is_kept_across_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    assert_eq!(record::load(d), Record::default(), "no file: an empty record");
    let r = after(worked(), Answer::Mismatch { fresh: true }, 2_000);
    record::save(d, &r).unwrap();
    let back = record::load(d);
    assert_eq!(back, r);
    assert_eq!(after(back, Answer::Mismatch { fresh: true }, 2_000 + HOUR).case, Some(Case::AccessEnded), "the hour runs across a restart");
    let text = std::fs::read_to_string(d.join(STATE_FILE)).unwrap();
    assert!(text.contains("firstRefusedAt") && !text.contains('@'), "{text}");
    std::fs::write(d.join(STATE_FILE), "not json").unwrap();
    assert_eq!(record::load(d), Record::default(), "a damaged file reads as empty");
    record::update(d, |r| r.signed_in = true);
    assert!(record::load(d).signed_in);
}

#[test]
fn the_team_part_has_four_states_and_shows_nothing_when_off() {
    let me = || Status::SignedIn { name: "Kari Nordmann".into(), email: KARI.into() };
    let view = |direct: bool, on: bool, f: Option<Result<TeamFile, String>>, rec: &Record, s: &Status| serde_json::to_value(view_for(direct, on, f, rec, s, None)).unwrap();
    let off = serde_json::json!({ "state": "off", "action": null, "account": null, "storage": null, "line": null, "problem": null, "newMeetings": null, "canDisconnect": false });
    assert_eq!(view(false, true, Some(Ok(file())), &worked(), &me()), off, "server mode");
    assert_eq!(view(true, false, Some(Ok(file())), &worked(), &me()), off, "team meetings off: nothing anywhere");
    let v = view(true, true, None, &Record::default(), &Status::SignedOut);
    assert_eq!((v["state"].as_str(), v["action"].as_str(), v["problem"].as_str()), (Some("notConnected"), Some("connect"), None));
    let v = view(true, true, Some(Err("team.json: no account".into())), &Record::default(), &Status::SignedOut);
    assert_eq!((v["state"].as_str(), v["action"].as_str(), v["problem"].as_str()), (Some("notConnected"), Some("connect"), Some("team.json: no account")));
    let v = view(true, true, Some(Ok(file())), &Record::default(), &Status::SignedOut);
    assert_eq!((v["state"].as_str(), v["action"].as_str(), v["storage"].as_str()), (Some("notConnected"), Some("signIn"), Some("acmearvidmeetings")), "after Continue: Sign in only");
    let v = view(true, true, Some(Ok(file())), &Record::default(), &Status::SigningIn);
    assert_eq!(v["action"].as_str(), Some("signingIn"));
    let v = view(true, true, Some(Ok(file())), &worked(), &me());
    assert_eq!(v, serde_json::json!({ "state": "connected", "action": null, "account": KARI, "storage": "acmearvidmeetings", "line": null, "problem": null, "newMeetings": "team", "canDisconnect": true }));
    let v = view(true, true, Some(Ok(file())), &worked(), &Status::SignedOut);
    assert_eq!((v["state"].as_str(), v["action"].as_str(), v["line"].as_str()), (Some("lost"), Some("signIn"), Some("signInAgain")), "a sign-in that ran out before this start of Arvid");
    let v = view(true, true, Some(Ok(file())), &worked(), &Status::NeedsSignIn { email: KARI.into(), reason: "AADSTS70043".into() });
    assert_eq!((v["state"].as_str(), v["action"].as_str(), v["line"].as_str()), (Some("lost"), Some("signIn"), Some("signInAgain")));
    assert!(!v.to_string().contains("AADSTS"), "no code on screen");
    for (case, line) in [(Case::NotLetIn, "notLetIn"), (Case::CannotReach, "cannotReach"), (Case::AccessEnded, "accessEnded")] {
        let rec = Record { case: Some(case), ..worked() };
        let v = view(true, true, Some(Ok(file())), &rec, &me());
        assert_eq!((v["state"].as_str(), v["action"].clone(), v["line"].as_str()), (Some("lost"), serde_json::Value::Null, Some(line)), "{line}: no button, it comes back by itself");
        assert_eq!(v["newMeetings"], serde_json::Value::Null);
    }
    let all = view(true, true, Some(Ok(file())), &worked(), &me()).to_string();
    assert!(!all.contains(ZERO), "no directory or app id in the answer");
}

/// A team sign-in that ended without signing in shows its one line where the part offers Sign in, and nowhere else.
#[test]
fn a_refused_sign_in_shows_its_line_where_sign_in_is_offered() {
    const WHY: &str = "This account does not belong to your company's storage";
    let me = Status::SignedIn { name: "Kari Nordmann".into(), email: KARI.into() };
    let view = |f: Option<Result<TeamFile, String>>, rec: &Record, s: &Status| serde_json::to_value(view_for(true, true, f, rec, s, Some(WHY))).unwrap();
    let after_continue = view(Some(Ok(file())), &Record::default(), &Status::SignedOut);
    assert_eq!((after_continue["action"].as_str(), after_continue["problem"].as_str()), (Some("signIn"), Some(WHY)), "after Continue");
    let signed_out = view(Some(Ok(file())), &worked(), &Status::SignedOut);
    assert_eq!((signed_out["line"].as_str(), signed_out["problem"].as_str()), (Some("signInAgain"), Some(WHY)), "signed out after a sign-in");
    let again = view(Some(Ok(file())), &worked(), &Status::NeedsSignIn { email: KARI.into(), reason: "invalid_grant".into() });
    assert_eq!(again["problem"].as_str(), Some(WHY), "sign in again");
    for (s, why) in [(me.clone(), "connected"), (Status::SigningIn, "signing in")] {
        assert_eq!(view(Some(Ok(file())), &worked(), &s)["problem"], serde_json::Value::Null, "{why}: no old line");
    }
    let broken = view(Some(Err("team.json: no account".into())), &Record::default(), &Status::SignedOut);
    assert_eq!(broken["problem"].as_str(), Some("team.json: no account"), "the file's own refusal comes first");
    let off = serde_json::to_value(view_for(true, false, None, &Record::default(), &Status::SignedOut, Some(WHY))).unwrap();
    assert_eq!(off["problem"], serde_json::Value::Null, "off shows nothing");
}

/// Disconnect… is the way out wherever a team file is in place, so a wrong file or an account that is never let in
/// can always be left: after Continue, beside Connect when the file is broken, connected, and in every lost state.
/// Not while the browser is open or Arvid is still reading the sign-in, and never without a file or when off.
#[test]
fn disconnect_is_offered_wherever_a_team_file_is_in_place() {
    let me = Status::SignedIn { name: "Kari Nordmann".into(), email: KARI.into() };
    let can = |direct: bool, on: bool, f: Option<Result<TeamFile, String>>, rec: &Record, s: &Status| serde_json::to_value(view_for(direct, on, f, rec, s, None)).unwrap()["canDisconnect"].clone();
    let broken = || Some(Err("team.json: no account".to_string()));
    let case = |c: Case| Record { case: Some(c), ..worked() };
    let yes: Vec<(Option<Result<TeamFile, String>>, Record, Status, &str)> = vec![
        (Some(Ok(file())), Record::default(), Status::SignedOut, "after Continue"),
        (broken(), Record::default(), Status::SignedOut, "a broken file"),
        (Some(Ok(file())), worked(), me.clone(), "connected"),
        (Some(Ok(file())), worked(), Status::NeedsSignIn { email: KARI.into(), reason: "invalid_grant".into() }, "sign in again"),
        (Some(Ok(file())), worked(), Status::SignedOut, "a sign-in that ran out before this start"),
        (Some(Ok(file())), case(Case::NotLetIn), me.clone(), "not let in"),
        (Some(Ok(file())), case(Case::CannotReach), me.clone(), "cannot reach"),
        (Some(Ok(file())), case(Case::AccessEnded), me.clone(), "access ended"),
    ];
    for (f, rec, s, why) in yes {
        assert_eq!(can(true, true, f, &rec, &s), true, "{why}");
    }
    let no: Vec<(bool, bool, Option<Result<TeamFile, String>>, Record, Status, &str)> = vec![
        (false, true, Some(Ok(file())), worked(), me.clone(), "server mode"),
        (true, false, Some(Ok(file())), worked(), me.clone(), "team meetings off"),
        (true, true, None, Record::default(), Status::SignedOut, "no team file"),
        (true, true, Some(Ok(file())), worked(), Status::SigningIn, "the browser is open: Cancel only"),
        (true, true, Some(Ok(file())), worked(), Status::Loading, "still reading the sign-in"),
    ];
    for (direct, on, f, rec, s, why) in no {
        assert_eq!(can(direct, on, f, &rec, &s), false, "{why}");
    }
}

/// What the rest of Arvid is told about the team connection is the state the Settings part shows, worked out once:
/// off, not connected, connected with where and as whom, or lost with where (and as whom while still signed in).
#[test]
fn the_connection_is_the_state_the_part_shows() {
    let me = Status::SignedIn { name: "Kari Nordmann".into(), email: KARI.into() };
    let here = |signed: bool| Here { account: "acmearvidmeetings".into(), container: "meetings".into(), name: signed.then(|| "Kari Nordmann".to_string()), email: signed.then(|| KARI.to_string()) };
    let broken = || Some(Err("team.json: no account".to_string()));
    let case = |c: Case| Record { case: Some(c), ..worked() };
    let rows: Vec<(bool, bool, Option<Result<TeamFile, String>>, Record, Status, Conn)> = vec![
        (false, true, Some(Ok(file())), worked(), me.clone(), Conn::Off),
        (true, false, Some(Ok(file())), worked(), me.clone(), Conn::Off),
        (true, true, None, Record::default(), Status::SignedOut, Conn::NotConnected),
        (true, true, broken(), worked(), me.clone(), Conn::NotConnected),
        (true, true, Some(Ok(file())), Record::default(), Status::SignedOut, Conn::NotConnected),
        (true, true, Some(Ok(file())), Record::default(), Status::SigningIn, Conn::NotConnected),
        (true, true, Some(Ok(file())), worked(), me.clone(), Conn::Connected(here(true))),
        (true, true, Some(Ok(file())), case(Case::NotLetIn), me.clone(), Conn::Lost(here(true))),
        (true, true, Some(Ok(file())), case(Case::CannotReach), me.clone(), Conn::Lost(here(true))),
        (true, true, Some(Ok(file())), case(Case::AccessEnded), me.clone(), Conn::Lost(here(true))),
        (true, true, Some(Ok(file())), worked(), Status::NeedsSignIn { email: KARI.into(), reason: "invalid_grant".into() }, Conn::Lost(here(false))),
        (true, true, Some(Ok(file())), worked(), Status::SignedOut, Conn::Lost(here(false))),
        (true, true, Some(Ok(file())), worked(), Status::Loading, Conn::Lost(here(false))),
    ];
    for (direct, on, f, rec, s, want) in rows {
        let shown = serde_json::to_value(view_for(direct, on, f.clone(), &rec, &s, None)).unwrap()["state"].clone();
        let got = conn_of(direct, on, f, &rec, &s);
        let named = match &got {
            Conn::Off => "off",
            Conn::NotConnected => "notConnected",
            Conn::Connected(_) => "connected",
            Conn::Lost(_) => "lost",
        };
        assert_eq!(shown, named, "{got:?}: the same state as the part shows");
        assert_eq!(got, want);
    }
}

/// Which storage or token answer is which refusal is decided in one place: only the exact
/// `AuthorizationPermissionMismatch` can count towards the end of access; every other refusal says "cannot reach";
/// a refused token cannot reach either, and a blip, an ended session or no sign-in is no answer of the storage.
#[test]
fn each_storage_and_token_answer_is_one_refusal_case() {
    for fresh in [true, false] {
        assert_eq!(Answer::of_storage("AuthorizationPermissionMismatch", fresh), Answer::Mismatch { fresh });
    }
    for code in ["AuthorizationFailure", "authorizationpermissionmismatch", "AuthorizationPermissionMismatch ", "ContainerNotFound", "InvalidAuthenticationInfo", "HTTP 403", "HTTP 404", "refused", ""] {
        assert_eq!(Answer::of_storage(code, true), Answer::Unreachable, "{code:?}");
    }
    assert_eq!(Answer::of_token(&StorageDenied::Refused("AADSTS65001".into())), Some(Answer::Unreachable));
    for d in [StorageDenied::Ended("invalid_grant".into()), StorageDenied::Offline("token: error sending request".into()), StorageDenied::NotSignedIn, StorageDenied::NotMicrosoft, StorageDenied::DirectOff] {
        assert_eq!(Answer::of_token(&d), None, "{d:?}");
    }
    let run = include_str!("meeting_storage/run.rs");
    let prod = run.split_once(concat!("#[cfg(test)]\n", "mod tests {")).expect("run.rs has its tests").0;
    assert!(!prod.contains(concat!("\"Authorization", "PermissionMismatch\"")), "the uploader leaves the refusal rule to the team connection");
}

/// Code outside the team folder asks the team only through `team::connection`: it never reads or writes the team's
/// state file, sends the team's event, reads the team file, asks the team token or applies the refusal rule itself.
#[test]
fn outside_the_team_folder_only_the_connection_is_used() {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let mut seen = 0;
    let mut dirs = vec![std::path::PathBuf::from(root)];
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            let rel = p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
            if p.is_dir() {
                if rel != "team" {
                    dirs.push(p);
                }
                continue;
            }
            if !rel.ends_with(".rs") || rel.ends_with("_tests.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&p).unwrap();
            let prod = text.split_once(concat!("#[cfg(test)]\n", "mod tests {")).map_or(text.as_str(), |(p, _)| p);
            for inside in ["team::record", "STATE_FILE", "team::status::EVENT", "team::file::read", "team::token::", "refusal::after"] {
                assert!(!prod.contains(inside), "{rel} reaches inside the team folder: {inside}");
            }
            seen += 1;
        }
    }
    assert!(seen > 100, "the walk found {seen} files");
}

#[test]
fn disconnect_asks_first_while_take_backs_wait() {
    assert_eq!(step(0, false), Step::Go);
    assert_eq!(step(2, false), Step::Ask(2));
    assert_eq!(step(2, true), Step::Go, "Disconnect anyway");
}

/// Disconnect first lets the waiting take backs finish (or counts them), then decides whether to ask, and only then
/// removes anything.
#[test]
fn disconnect_asks_the_take_backs_before_it_removes_anything() {
    let src = include_str!("team/commands.rs");
    let body = src.split_once("fn team_disconnect(").expect("team_disconnect lives in team/commands.rs").1;
    let body = body.split_once("\n}\n").expect("the command's body ends at its closing brace").0;
    let at = |what: &str| body.find(what).unwrap_or_else(|| panic!("team_disconnect does not call {what}"));
    assert!(at("finish_take_backs(") < at("step(") && at("step(") < at("remove_all("), "the take backs, then the question, then the removal");
    assert!(at("remove_all(") < at("sign_out("), "then the team sign-in ends: Disconnect… is the one way out of team storage");
    assert!(include_str!("team/disconnect.rs").contains("pub(crate) async fn finish_take_backs("), "the hook may wait on the network");
}

/// The team item and the team file go only by Disconnect or a session that ended; switching team meetings off removes
/// nothing, so switching them on again needs no new import. The team part has no Sign out of its own: Disconnect… is
/// the one way out, and it ends the team sign-in itself.
#[test]
fn only_disconnect_and_an_ended_session_remove_the_team_item_and_file() {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
    let mut files = vec![];
    let mut dirs = vec![std::path::PathBuf::from(root)];
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                dirs.push(p);
            } else if p.extension().map_or(false, |x| x == "rs") && !p.to_string_lossy().ends_with("_tests.rs") {
                files.push(p);
            }
        }
    }
    assert!(files.len() > 100, "the walk found {} files", files.len());
    for p in &files {
        let rel = p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
        let text = std::fs::read_to_string(p).unwrap();
        if text.contains("delete_team(") {
            assert!(["login/secrets.rs", "team/sign_in.rs"].contains(&rel.as_str()), "{rel} deletes the team item");
        }
        if rel.starts_with("team/") && text.contains(".delete()") {
            assert!(["team/sign_in.rs", "team/disconnect.rs"].contains(&rel.as_str()), "{rel} deletes the team item");
        }
        for line in text.lines().filter(|l| l.contains("remove_file") && (l.contains("join(FILE)") || l.contains("file::FILE)"))) {
            assert_eq!(rel, "team/disconnect.rs", "{rel} removes the team file: {line}");
        }
        if rel.starts_with("team/") && text.contains("sign_out(") {
            assert!(["team/sign_in.rs", "team/commands.rs"].contains(&rel.as_str()), "{rel} signs out of team storage");
        }
        assert!(!text.contains(concat!("team_sign", "_out")), "{rel}: no command signs out of team storage on its own");
    }
}

/// The team item in memory; each delete notes whether the gate was held, whether the team file was still there and
/// whether the team area was.
struct Store<'a> {
    gate: &'a Mutex<()>,
    dir: &'a Path,
    fail: bool,
    seen: Mutex<Vec<(bool, bool, bool)>>,
}

impl TeamStore for Store<'_> {
    fn read(&self) -> Result<Option<StoredLogin>, String> {
        Ok(None)
    }
    fn write(&self, _: &StoredLogin) -> Result<(), String> {
        panic!("Disconnect never writes the item")
    }
    fn delete(&self) -> Result<(), String> {
        self.seen.lock().unwrap().push((self.gate.try_lock().is_err(), self.dir.join(FILE).exists(), self.dir.join("team").exists()));
        if self.fail { Err("the keychain refused".into()) } else { Ok(()) }
    }
}

#[test]
fn disconnect_removes_the_item_then_the_team_area_then_the_team_file_then_the_record_under_the_secrets_gate() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    for name in [FILE, STATE_FILE, "ai.json", "meeting-storage.json"] {
        std::fs::write(d.join(name), "{}").unwrap();
    }
    let area = d.join("team");
    std::fs::create_dir_all(area.join(KARI).join("hinge-review_2026-11-20_101500")).unwrap();
    std::fs::write(area.join(".fetched.json"), "{}").unwrap();
    let gate = Mutex::new(());
    let failing = Store { gate: &gate, dir: d, fail: true, seen: Mutex::new(vec![]) };
    assert!(remove_all(&gate, &failing, d, Some(area.as_path())).is_err());
    assert!(d.join(FILE).exists() && d.join(STATE_FILE).exists() && area.exists(), "a failed delete of the item leaves the files and the team area, so the person can try again");
    let store = Store { gate: &gate, dir: d, fail: false, seen: Mutex::new(vec![]) };
    remove_all(&gate, &store, d, Some(area.as_path())).unwrap();
    assert_eq!(*store.seen.lock().unwrap(), [(true, true, true)], "the item first, under the gate, while the team file and the team area are still there");
    assert!(area.symlink_metadata().is_err(), "then the team area");
    assert!(!d.join(FILE).exists() && !d.join(STATE_FILE).exists());
    assert!(d.join("ai.json").exists() && d.join("meeting-storage.json").exists(), "nothing else is touched");
    assert!(gate.try_lock().is_ok(), "the gate is let go");
    remove_all(&gate, &store, d, Some(area.as_path())).unwrap();
    remove_all(&gate, &store, d, None).unwrap();
}

#[test]
fn nothing_under_team_prints() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/src/team");
    let mut seen = 0;
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        let text = std::fs::read_to_string(&p).unwrap();
        for bad in ["println!", "eprintln!", "print!", "dbg!", "log::", "tracing::"] {
            assert!(!text.contains(bad), "{} prints with {bad}", p.display());
        }
        seen += 1;
    }
    assert!(seen >= 8, "the walk found {seen} files");
}

/// The uploader may ask the team connection; the team folder calls the uploader in exactly two places: a new
/// connection restarts `since` (`file.rs`), and Disconnect asks how many take backs still wait (`disconnect.rs`).
#[test]
fn the_team_folder_calls_the_uploader_in_two_named_places() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/src/team");
    let mut restarts = 0;
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        let text = std::fs::read_to_string(&p).unwrap();
        for line in text.lines().filter(|l| !l.trim_start().starts_with("//") && l.contains("meeting_storage")) {
            let named = (name == "file.rs" && line.contains("restart_since")) || name == "disconnect.rs";
            assert!(named, "team/{name} calls the uploader: {line}");
            restarts += usize::from(name == "file.rs");
        }
    }
    assert!(restarts >= 1, "a new connection restarts since through the uploader");
}

/// Off answers off before anything is read: a recorded refusal is looked up only in Direct mode with team meetings on.
#[test]
fn a_recorded_refusal_is_read_only_where_team_meetings_are_on() {
    let src = include_str!("team/connection.rs");
    let body = src.split_once("fn refused_before(").expect("refused_before lives in team/connection.rs").1;
    let body = body.split_once("\n}\n").expect("its body ends at its closing brace").0;
    let at = |w: &str| body.find(w).unwrap_or_else(|| panic!("refused_before does not ask {w}"));
    assert!(at("direct_mode::on()") < at("record::load(") && at("switch::on(") < at("record::load("), "server mode and team meetings off answer false before the state file is read");
}

/// A team sign-in whose team file is gone (the app-data folder emptied, the keychain item kept) can still be left:
/// Connect is refused while a team sign-in is live, so Disconnect… is offered beside it.
#[test]
fn a_live_team_sign_in_without_its_team_file_can_still_be_disconnected() {
    let me = Status::SignedIn { name: "Kari Nordmann".into(), email: KARI.into() };
    let v = view_for(true, true, None, &Record::default(), &me, None);
    assert_eq!((v.action, v.can_disconnect), (Some(crate::team::status::Action::Connect), true), "Connect is refused here, so Disconnect… is the way out");
    for s in [Status::SignedOut, Status::NeedsSignIn { email: KARI.into(), reason: "invalid_grant".into() }, Status::SigningIn, Status::Loading] {
        assert!(!view_for(true, true, None, &Record::default(), &s, None).can_disconnect, "{s:?}: Connect works here, there is nothing to leave");
    }
}

/// The uploader names two things of the team folder: the connection, its one door, and the answer type the door takes.
#[test]
fn the_uploader_names_only_the_connection_and_its_answer_type() {
    // Every Rust file under the uploader's folder, sub-folders included; the saved storage answers there are data.
    let mut dirs = vec![std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/src/meeting_storage"))];
    let mut seen = 0;
    while let Some(d) = dirs.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                dirs.push(p);
                continue;
            }
            if p.extension().and_then(|x| x.to_str()) != Some("rs") {
                continue;
            }
            let text = std::fs::read_to_string(&p).unwrap();
            for (at, _) in text.match_indices("team::") {
                let rest = &text[at..];
                assert!(rest.starts_with("team::connection") || rest.starts_with("team::refusal::Answer"), "{}: {}", p.display(), rest.lines().next().unwrap_or(""));
            }
            seen += 1;
        }
    }
    assert!(seen >= 7, "the walk found {seen} files");
}
