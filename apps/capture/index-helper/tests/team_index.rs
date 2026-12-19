//! The team area as the index's second root: the folder Arvid names with `--team` is read beside `--events`, two
//! levels deep, `<email>/<folder>`, each name by the segment rule Arvid's fetch keeps (one table holds the two rules
//! equal), never a hidden entry, a link or a third level. A team meeting's id is `<email>/<folder>`, so it never meets
//! one of the person's own; its row says it is not the person's own (`mine`), under which email it was found
//! (`recorded_by`) and the colleague's name from `team-copy.json` (`recorded_by_name`), cleaned again and cut to 80
//! characters. Without the team folder, or with it missing, the team's rows leave. A damaged team folder is kept as a
//! damaged own one is, and no team folder is named in the kept log, on stderr or in `status`. The helper writes
//! nothing in the team area. The index's format number is raised once for the new columns.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/team.rs"]
mod team;

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::fs;
use std::path::Path;

use arvid_index::log_lines::line_for;
use arvid_index::outcomes::{Change, Code};
use arvid_index::scan::{rebuild_with, scan, scan_with, MAX_TEXT_BYTES};
use arvid_index::store::{Opened, RebuildReason, Store};
use arvid_index::team_root::{list_team, segment_ok, MAX_SEGMENT_BYTES};
use arvid_index::INDEX_VERSION;
use fixtures::write;
use process::Helper;
use serde_json::{json, Value};
use team::{hash_tree, kept, serve_args, team_id, team_tree, Team, KARI, KARI_MEETING, KEPT, OLA, OLA_MEETING, OWN};

type Row = (String, i64, Option<String>, Option<String>);

fn opened(t: &Team) -> Store {
    Store::open(&t.f.index).unwrap().0
}

fn scanned(t: &Team) -> Store {
    let mut s = opened(t);
    scan_with(&mut s, &t.f.events, Some(t.root.as_path()), MAX_TEXT_BYTES, &mut ()).unwrap();
    s
}

/// Every row's id, `mine`, `recorded_by` and `recorded_by_name`, by id.
fn rows(s: &Store) -> Vec<Row> {
    let mut q = s.conn().prepare("SELECT id, mine, recorded_by, recorded_by_name FROM meetings ORDER BY id").unwrap();
    let all: Vec<Row> = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap().map(Result::unwrap).collect();
    all
}

fn ids(s: &Store) -> Vec<String> {
    rows(s).into_iter().map(|r| r.0).collect()
}

fn title(s: &Store, id: &str) -> String {
    s.conn().query_row("SELECT title FROM meetings WHERE id = ?1", [id], |r| r.get(0)).unwrap()
}

fn name_of(s: &Store, id: &str) -> Option<String> {
    s.conn().query_row("SELECT recorded_by_name FROM meetings WHERE id = ?1", [id], |r| r.get(0)).unwrap()
}

fn count(s: &Store, sql: &str) -> i64 {
    s.conn().query_row(sql, [], |r| r.get(0)).unwrap()
}

fn meta(s: &Store, key: &str) -> Option<String> {
    s.conn().query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0)).ok()
}

/// A folder that would be a meeting if it were read.
fn meeting_in(d: &Path) {
    write(d, "meeting.json", r#"{"schemaVersion":2,"name":"Skal ikke leses","startedAt":"2026-11-20T09:00:00.000Z"}"#);
    write(d, "transcript.txt", "[10:00:00] YOU: Skal ikke leses.\n");
}

#[cfg(unix)]
fn closed(d: &Path, shut: bool) {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(d, fs::Permissions::from_mode(if shut { 0o000 } else { 0o700 })).unwrap();
}

#[test]
fn team_folders_are_indexed_with_their_own_ids_and_who_recorded_them() {
    let t = team_tree();
    let mut s = opened(&t);
    let r = scan_with(&mut s, &t.f.events, Some(t.root.as_path()), MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!((r.seen, r.added, r.failed), (3, 3, 0));
    let (kari, ola) = (team_id(KARI, KARI_MEETING), team_id(OLA, OLA_MEETING));
    assert_eq!(
        rows(&s),
        vec![
            (kari.clone(), 0, Some(KARI.to_string()), Some("Kari Nordmann".to_string())),
            (OWN.to_string(), 1, None, None),
            (ola.clone(), 0, Some(OLA.to_string()), None),
        ]
    );
    assert_eq!(title(&s, &kari), "Budsjettmøte Acme");
    for source in ["transcript", "visual", "summary"] {
        let sql = format!("SELECT count(*) FROM passages WHERE meeting_id = '{kari}' AND source = '{source}'");
        assert!(count(&s, &sql) > 0, "Kari's {source} is searchable");
    }
    assert_eq!(count(&s, "SELECT count(*) FROM files WHERE name = 'team-copy.json'"), 0, "the copy's own record is not a meeting file");
    assert_eq!(meta(&s, "team"), Some(t.root.to_string_lossy().into_owned()));
    assert_eq!(meta(&s, "events"), Some(t.f.events.to_string_lossy().into_owned()));
}

#[test]
fn a_team_folder_named_like_an_own_one_never_collides() {
    let t = team_tree();
    let d = t.folder(KARI, OWN);
    write(&d, "meeting.json", r#"{"schemaVersion":2,"name":"Karis lisensmøte","startedAt":"2026-11-17T08:00:00.000Z"}"#);
    write(&d, "transcript.txt", "[09:02:00] YOU: Karis kopi.\n");
    kept(&d, Some("Kari Nordmann"));
    let s = scanned(&t);
    let all = rows(&s);
    assert_eq!(all.len(), 4);
    assert_eq!(title(&s, OWN), "Lisensmøte");
    assert_eq!(title(&s, &team_id(KARI, OWN)), "Karis lisensmøte");
    for (id, mine, by, _) in all {
        assert_eq!(id.matches('/').count(), usize::from(mine == 0), "{id}: a team id has exactly one /, an own id none");
        assert_eq!(by.is_some(), mine == 0, "{id}");
    }
}

#[test]
fn only_two_levels_of_plain_names_are_read_and_nothing_hidden_or_linked() {
    let t = team_tree();
    meeting_in(&t.root.join(KARI).join(".budsjett_2026-11-20_100000.part"));
    meeting_in(&t.root.join(".skjult@example.com").join("mote_2026-11-20_100000"));
    meeting_in(&t.folder(KARI, KARI_MEETING).join("inne_2026-11-20_100000"));
    meeting_in(&t.root.join(KARI).join("a".repeat(MAX_SEGMENT_BYTES + 1)));
    let longest = "a".repeat(MAX_SEGMENT_BYTES);
    meeting_in(&t.root.join(KARI).join(&longest));
    write(&t.root.join(KARI), "loes-fil.txt", "not a folder");
    write(&t.root, ".fetched.json", r#"{"at":1795217400000,"full":true}"#);
    #[cfg(unix)]
    {
        for bad in ["CON", "con.txt", "lpt1", " foran", "bak ", "bak."] {
            meeting_in(&t.root.join(KARI).join(bad));
        }
        meeting_in(&t.root.join("nul.example.com").join("mote_2026-11-20_100000"));
        let outside = t.f.dir.path().join("utenfor");
        meeting_in(&outside.join("mote_2026-11-20_100000"));
        std::os::unix::fs::symlink(&outside, t.root.join("lenke@example.com")).unwrap();
        std::os::unix::fs::symlink(outside.join("mote_2026-11-20_100000"), t.root.join(KARI).join("lenke_2026-11-20_100000")).unwrap();
    }
    let s = scanned(&t);
    let mut want = vec![team_id(KARI, &longest), team_id(KARI, KARI_MEETING), OWN.to_string(), team_id(OLA, OLA_MEETING)];
    want.sort();
    assert_eq!(ids(&s), want);
    assert_eq!(list_team(&t.root).unwrap(), vec![team_id(KARI, &longest), team_id(KARI, KARI_MEETING), team_id(OLA, OLA_MEETING)]);
}

#[test]
fn the_recorded_by_name_is_cleaned_cut_and_read_again_when_it_changes() {
    let t = team_tree();
    let named = |name: Value| json!({"marker": "1B2M2Y8AsgTpgAmY7PhCfg==", "name": name, "files": {}}).to_string();
    let cases: Vec<(&str, String, Option<String>)> = vec![
        ("control characters and direction marks", named(json!("K\u{7}ari\u{202E} Nord\u{200F}mann\u{2066}")), Some("Kari Nordmann".into())),
        ("an email in the name", named(json!("Ola <ola@example.com>")), Some("Ola ola@example.com".into())),
        ("80 characters", named(json!("é".repeat(80))), Some("é".repeat(80))),
        ("81 characters", named(json!("é".repeat(81))), Some("é".repeat(80))),
        ("white space around it", named(json!("  Per Sørensen \t")), Some("Per Sørensen".into())),
        ("only marks", named(json!("\u{202E}\u{200E}")), None),
        ("a number", named(json!(7)), None),
        ("not JSON", "{\"name\": \"Kari".to_string(), None),
        ("over 64 KiB", format!("{{\"name\": \"Kari\", \"pad\": \"{}\"}}", "x".repeat(64 * 1024)), None),
    ];
    let folder = |i: usize| format!("navn-{i:02}_2026-11-20_10{i:02}00");
    for (i, (_, text, _)) in cases.iter().enumerate() {
        let d = t.root.join(KARI).join(folder(i));
        write(&d, "transcript.txt", "[10:00:00] YOU: Hei.\n");
        write(&d, KEPT, text);
    }
    let without = "uten-kopi_2026-11-20_120000";
    write(&t.root.join(KARI).join(without), "transcript.txt", "[12:00:00] YOU: Hei.\n");
    #[cfg(unix)]
    let linked = {
        let d = t.root.join(KARI).join("lenket-kopi_2026-11-20_130000");
        write(&d, "transcript.txt", "[13:00:00] YOU: Hei.\n");
        let real = t.f.dir.path().join("ekte-kopi.json");
        fs::write(&real, named(json!("Kari Nordmann"))).unwrap();
        std::os::unix::fs::symlink(&real, d.join(KEPT)).unwrap();
        team_id(KARI, "lenket-kopi_2026-11-20_130000")
    };
    let mut s = scanned(&t);
    for (i, (what, _, want)) in cases.iter().enumerate() {
        assert_eq!(name_of(&s, &team_id(KARI, &folder(i))), *want, "{what}");
    }
    assert_eq!(name_of(&s, &team_id(KARI, without)), None, "no record");
    #[cfg(unix)]
    {
        assert_eq!(name_of(&s, &linked), None, "a record that is a link is not read");
    }
    kept(&t.folder(KARI, KARI_MEETING), Some("Kari N."));
    scan_with(&mut s, &t.f.events, Some(t.root.as_path()), MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!(name_of(&s, &team_id(KARI, KARI_MEETING)), Some("Kari N.".to_string()), "a changed record alone is read again");
}

#[test]
fn without_a_team_folder_the_team_rows_leave_and_a_missing_one_is_empty() {
    let t = team_tree();
    let mut s = scanned(&t);
    assert_eq!(rows(&s).len(), 3);
    let r = scan_with(&mut s, &t.f.events, None, MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!((r.removed, r.failed), (2, 0));
    assert_eq!(rows(&s), vec![(OWN.to_string(), 1, None, None)]);
    assert_eq!(meta(&s, "team"), None, "without a team folder the index names none");
    assert_eq!(count(&s, "SELECT count(*) FROM passages WHERE instr(meeting_id, '/') > 0"), 0);
    assert_eq!(count(&s, "SELECT count(*) FROM files WHERE instr(meeting_id, '/') > 0"), 0);
    rebuild_with(&mut s, &t.f.events, Some(t.root.as_path()), MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!(rows(&s).len(), 3, "a rebuild reads the team folder too");
    scan(&mut s, &t.f.events, MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!(ids(&s), vec![OWN.to_string()], "the scan without a team folder holds the person's own meetings alone");
    scan_with(&mut s, &t.f.events, Some(t.root.as_path()), MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!(rows(&s).len(), 3);
    fs::remove_dir_all(&t.root).unwrap();
    let r = scan_with(&mut s, &t.f.events, Some(t.root.as_path()), MAX_TEXT_BYTES, &mut ()).unwrap();
    assert_eq!((r.removed, r.failed), (2, 0), "a missing team folder is an empty one, not an error");
    assert_eq!(ids(&s), vec![OWN.to_string()]);
    assert_eq!(meta(&s, "team"), Some(t.root.to_string_lossy().into_owned()), "still named; the door sees the folder is gone");
}

#[test]
fn a_damaged_team_folder_is_kept_like_an_own_one_and_never_named_in_a_log() {
    let changes = |folder: &str| {
        vec![
            Change::Unreadable { folder: folder.to_string(), code: Code::Denied, error_kind: "PermissionDenied".into(), os_error: Some(13) },
            Change::NotAMeeting { folder: folder.to_string(), code: Code::NoMeetingFiles },
            Change::ReadInPart { folder: folder.to_string(), code: Code::DetailsUnreadable, files: vec![] },
            Change::Resolved { folder: folder.to_string(), was: Code::TextCut, gone: true },
        ]
    };
    for c in changes(&team_id(KARI, "x_2026-11-20_100000")) {
        assert!(line_for(&c).is_none(), "a team folder in the kept log: {c:?}");
    }
    for c in changes(OWN) {
        assert!(line_for(&c).is_some(), "the person's own folder is still logged: {c:?}");
    }
    let t = team_tree();
    let z = "zebrafinke@example.com";
    let broken = t.folder(z, "zebrafinke-mote_2026-11-20_100000");
    write(&broken, "meeting.json", r#"{"schemaVersion":2,"name":"Zebrafinke"#);
    write(&broken, "transcript.txt", "[10:00:00] YOU: Zebrafinke sa noe.\n");
    kept(&broken, Some("Zebrafinke Nordmann"));
    write(&t.folder(z, "zebrafinke-lyd_2026-11-20_110000"), "audio_source.mp3", [0u8; 16]);
    #[cfg(unix)]
    let shut = {
        let d = t.folder(z, "zebrafinke-lukket_2026-11-20_120000");
        write(&d, "transcript.txt", "[12:00:00] YOU: Hei.\n");
        closed(&d, true);
        d
    };
    let logs = t.f.events.parent().unwrap().join("logs");
    let mut args = serve_args(&t, true);
    args.extend([OsStr::new("--logs"), logs.as_os_str(), OsStr::new("--arvid-version"), OsStr::new("0.1.22")]);
    let mut h = Helper::start_with(&args);
    h.result(1, "scan", json!({}));
    h.result(2, "scan", json!({}));
    assert_eq!(h.finish(), Some(0));
    #[cfg(unix)]
    closed(&shut, false);
    let s = opened(&t);
    let broken_id = team_id(z, "zebrafinke-mote_2026-11-20_100000");
    let meta_ok: bool = s.conn().query_row("SELECT meta_ok FROM meetings WHERE id = ?1", [&broken_id], |r| r.get(0)).unwrap();
    assert!(!meta_ok, "listed by its folder name, as a damaged own folder is");
    let code: String = s
        .conn()
        .query_row("SELECT code FROM skipped WHERE id = ?1", [team_id(z, "zebrafinke-lyd_2026-11-20_110000")], |r| r.get(0))
        .unwrap();
    assert_eq!(code, "no_meeting_files");
    #[cfg(unix)]
    {
        let code: String = s
            .conn()
            .query_row("SELECT code FROM unreadable WHERE id = ?1", [team_id(z, "zebrafinke-lukket_2026-11-20_120000")], |r| r.get(0))
            .unwrap();
        assert_eq!(code, "denied");
    }
    let mut kept_log = String::new();
    for e in fs::read_dir(&logs).unwrap() {
        kept_log.push_str(&fs::read_to_string(e.unwrap().path()).unwrap());
    }
    assert!(kept_log.contains("meetings_changed"), "the kept log was written: {kept_log}");
    assert!(!kept_log.to_lowercase().contains("zebrafinke"), "the kept log names a team folder: {kept_log}");
    assert!(!h.stderr().to_lowercase().contains("zebrafinke"), "stderr names a team folder: {}", h.stderr());
}

#[test]
fn the_index_format_is_raised_once_for_the_team_columns() {
    assert_eq!(INDEX_VERSION, 4, "the team columns raised the index's format once");
    let t = team_tree();
    {
        let (s, o) = Store::open(&t.f.index).unwrap();
        assert_eq!(o, Opened::Created);
        let mut q = s.conn().prepare("SELECT name FROM pragma_table_info('meetings')").unwrap();
        let columns: BTreeSet<String> = q.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        for c in ["mine", "recorded_by", "recorded_by_name"] {
            assert!(columns.contains(c), "{c}: {columns:?}");
        }
    }
    {
        let c = rusqlite::Connection::open(&t.f.index).unwrap();
        c.execute_batch("PRAGMA user_version = 3").unwrap();
    }
    assert_eq!(Store::open(&t.f.index).unwrap().1, Opened::Rebuilt(RebuildReason::WrongVersion), "an index of the format before is made again");
    assert_eq!(Store::open(&t.f.index).unwrap().1, Opened::Kept, "once");
}

#[test]
fn the_team_area_is_only_read() {
    let t = team_tree();
    let mut seed = 1u32;
    let img = image::RgbImage::from_fn(800, 800, |_, _| {
        let mut px = [0u8; 3];
        for b in &mut px {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            *b = (seed >> 24) as u8;
        }
        image::Rgb(px)
    });
    let mut big = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(img).write_to(&mut big, image::ImageFormat::Png).unwrap();
    let big = big.into_inner();
    assert!(big.len() > 1_048_576, "a picture the pictures pass would copy: {} bytes", big.len());
    write(&t.folder(KARI, KARI_MEETING), "photo_02.png", &big);
    let before = hash_tree(&t.root);
    let mut h = Helper::start_with(&serve_args(&t, true));
    h.result(1, "scan", json!({}));
    h.previews_lines(1);
    h.result(2, "rebuild", json!({}));
    h.previews_lines(2);
    assert_eq!(h.finish(), Some(0));
    assert_eq!(hash_tree(&t.root), before, "the helper wrote, changed or removed something in the team area");
    assert!(!t.folder(KARI, KARI_MEETING).join(".thumbnails").exists());
}

#[test]
fn status_counts_and_names_only_the_person_s_own_meetings() {
    let t = team_tree();
    #[cfg(unix)]
    let shut = {
        let own = t.f.folder("lukket_2026-11-16_090000");
        write(&own, "transcript.txt", "[09:00:00] YOU: Hei.\n");
        let theirs = t.folder(KARI, "lukket-team_2026-11-16_100000");
        write(&theirs, "transcript.txt", "[10:00:00] YOU: Hei.\n");
        closed(&own, true);
        closed(&theirs, true);
        [own, theirs]
    };
    let mut h = Helper::start_with(&serve_args(&t, true));
    h.result(1, "scan", json!({}));
    let st = h.result(2, "status", json!({}));
    assert_eq!(h.finish(), Some(0));
    assert_eq!(st["meetings"], 1, "{st}");
    #[cfg(unix)]
    {
        for d in &shut {
            closed(d, false);
        }
        assert_eq!(st["unreadable_meetings"], 1, "{st}");
        let folders: Vec<&str> = st["unreadable"].as_array().unwrap().iter().map(|r| r["folder"].as_str().unwrap()).collect();
        assert_eq!(folders, ["lukket_2026-11-16_090000"]);
    }
    #[cfg(not(unix))]
    {
        assert_eq!(st["unreadable_meetings"], 0, "{st}");
    }
    assert!(!st.to_string().contains('@'), "status names a colleague: {st}");
}

/// Part of a word only Kari's meeting says ("Kvitregaukeplanen"), as the index's files would hold it in any case.
const SECRET: &[u8] = b"regaukeplan";

fn secret_in_kari_s(t: &Team) {
    write(&t.folder(KARI, KARI_MEETING), "transcript.txt", "[10:02:00] YOU: Kvitregaukeplanen er klar. Fjellbudsjettet går opp.\n");
}

/// The files of the index's folder (the index, its write-ahead file, its shared memory, the vectors file) whose bytes
/// hold `SECRET`, by name.
fn holding_secret(t: &Team) -> Vec<String> {
    holding(t, SECRET)
}

/// The files of the index's folder whose bytes hold `word` (lower case), by name.
fn holding(t: &Team, word: &[u8]) -> Vec<String> {
    let mut out = vec![];
    for e in fs::read_dir(t.f.index.parent().unwrap()).unwrap() {
        let p = e.unwrap().path();
        let bytes = fs::read(&p).unwrap_or_default().to_ascii_lowercase();
        if bytes.windows(word.len()).any(|w| w == word) {
            out.push(p.file_name().unwrap().to_string_lossy().into_owned());
        }
    }
    out.sort();
    out
}

/// One start of the helper and one scan: which files held `SECRET` right after the scan, while the helper still ran,
/// and the helper's stderr.
fn start_and_scan(t: &Team, with_team: bool) -> (Vec<String>, String) {
    let mut h = Helper::start_with(&serve_args(t, with_team));
    h.result(1, "scan", json!({}));
    let held = holding_secret(t);
    assert_eq!(h.finish(), Some(0));
    (held, h.stderr())
}

#[test]
fn when_the_team_leaves_the_index_is_made_again_from_the_person_s_own_meetings() {
    let t = team_tree();
    secret_in_kari_s(&t);
    let (held, err) = start_and_scan(&t, true);
    assert!(!held.is_empty() && err.contains("arvid-index: start opened=created"), "the index held Kari's word: {held:?} {err}");
    let built = meta(&opened(&t), "built_at");
    let (_, err) = start_and_scan(&t, true);
    assert!(err.contains("arvid-index: start opened=kept"), "the same team folder keeps the index: {err}");
    assert_eq!(meta(&opened(&t), "built_at"), built);
    let (held, err) = start_and_scan(&t, false);
    assert!(err.contains("arvid-index: start opened=team_left"), "started without the team folder over an index that names one: {err}");
    assert_eq!(held, Vec::<String>::new(), "a colleague's word in the index's files while the helper ran");
    assert_eq!(holding_secret(&t), Vec::<String>::new(), "a colleague's word in the index's files after the helper ended");
    let s = opened(&t);
    assert_eq!(ids(&s), vec![OWN.to_string()], "made again from the person's own meetings");
    assert_eq!(meta(&s, "team"), None);
    assert_ne!(meta(&s, "built_at"), built, "a new file, not the old one emptied");
    drop(s);
    let (_, err) = start_and_scan(&t, false);
    assert!(err.contains("arvid-index: start opened=kept"), "an index that names no team folder is kept at a plain start: {err}");
}

#[test]
fn a_colleague_s_meeting_that_leaves_leaves_none_of_its_words_in_the_index_files() {
    let t = team_tree();
    secret_in_kari_s(&t);
    let mut h = Helper::start_with(&serve_args(&t, true));
    h.result(1, "scan", json!({}));
    assert!(!holding_secret(&t).is_empty(), "the index held Kari's word");
    fs::remove_dir_all(t.folder(KARI, KARI_MEETING)).unwrap();
    let r = h.result(2, "scan", json!({}));
    assert_eq!(r["removed"], 1, "{r}");
    let live = holding_secret(&t);
    assert_eq!(h.finish(), Some(0));
    assert_eq!((live, holding_secret(&t)), (Vec::<String>::new(), Vec::<String>::new()), "while the helper ran, and after it ended");
}

#[test]
fn the_segment_rule_agrees_with_the_table() {
    let table: Value = serde_json::from_str(include_str!("golden/segment_rule.json")).unwrap();
    let cases = table.as_array().unwrap();
    assert!(cases.len() >= 40, "the table holds {} cases", cases.len());
    for c in cases {
        let times = c.get("times").and_then(Value::as_u64).unwrap_or(1) as usize;
        let name = c["name"].as_str().unwrap().repeat(times);
        assert_eq!(segment_ok(&name), c["ok"].as_bool().unwrap(), "{name:?}");
    }
    assert_eq!(MAX_SEGMENT_BYTES, 120);
}

#[test]
fn a_colleague_s_meeting_that_leaves_while_a_reader_holds_the_index_leaves_none_of_its_words() {
    let t = team_tree();
    secret_in_kari_s(&t);
    let mut h = Helper::start_with(&serve_args(&t, true));
    h.result(1, "scan", json!({}));
    let reader = rusqlite::Connection::open_with_flags(&t.f.index, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    reader.execute_batch("BEGIN").unwrap();
    let n: i64 = reader.query_row("SELECT count(*) FROM meetings", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 3);
    fs::remove_dir_all(t.folder(KARI, KARI_MEETING)).unwrap();
    assert_eq!(h.result(2, "scan", json!({}))["removed"], 1);
    drop(reader);
    assert_eq!(h.result(3, "scan", json!({}))["removed"], 0, "a later scan that changes nothing");
    let live = holding_secret(&t);
    assert_eq!(h.finish(), Some(0));
    assert_eq!(live, Vec::<String>::new(), "a reader held the index while the meeting left; a later scan ran");
}

#[test]
fn a_rebuild_after_a_colleague_s_meeting_left_leaves_none_of_its_words() {
    let t = team_tree();
    secret_in_kari_s(&t);
    let mut h = Helper::start_with(&serve_args(&t, true));
    h.result(1, "scan", json!({}));
    h.previews_lines(1);
    assert!(!holding_secret(&t).is_empty(), "the index held Kari's word");
    fs::remove_dir_all(t.folder(KARI, KARI_MEETING)).unwrap();
    assert_eq!(h.result(2, "rebuild", json!({})), json!({"started": true}));
    h.previews_lines(2);
    let live = holding_secret(&t);
    assert_eq!(h.finish(), Some(0));
    assert_eq!(live, Vec::<String>::new(), "a rebuild asked after the meeting left");
}

/// A word only one colleague's meeting id holds, in the colleague's email and in the folder's name, never in what the
/// meeting says: the index's statistics keep whole index keys, so the id is what could stay behind.
const MARK: &[u8] = b"tornfink";
const MARKED: &str = "tornfink@example.com";
const MARKED_MEETING: &str = "tornfinkmote-acme_2026-11-20_100000";

fn marked_colleague_s(t: &Team) {
    let d = t.folder(MARKED, MARKED_MEETING);
    write(&d, "meeting.json", r#"{"schemaVersion":2,"name":"Prismøte","startedAt":"2026-11-20T09:00:00.000Z","endedAt":"2026-11-20T09:30:00.000Z"}"#);
    write(&d, "transcript.txt", "[10:01:00] YOU: Prisene står.\n");
    kept(&d, None);
}

#[test]
fn a_colleague_s_meeting_that_leaves_leaves_no_trace_of_its_id_in_the_index_files() {
    let t = team_tree();
    marked_colleague_s(&t);
    let mut h = Helper::start_with(&serve_args(&t, true));
    h.result(1, "scan", json!({}));
    assert!(!holding(&t, MARK).is_empty(), "the index held the id");
    fs::remove_dir_all(t.folder(MARKED, MARKED_MEETING)).unwrap();
    assert_eq!(h.result(2, "scan", json!({}))["removed"], 1);
    let live = holding(&t, MARK);
    assert_eq!(h.finish(), Some(0));
    assert_eq!(
        (live, holding(&t, MARK)),
        (Vec::<String>::new(), Vec::<String>::new()),
        "the id, the statistics' sample keys included, while the helper ran and after it ended"
    );
}

#[test]
fn a_colleague_s_meeting_that_leaves_while_a_reader_holds_the_index_leaves_no_trace_of_its_id() {
    let t = team_tree();
    marked_colleague_s(&t);
    let mut h = Helper::start_with(&serve_args(&t, true));
    h.result(1, "scan", json!({}));
    let reader = rusqlite::Connection::open_with_flags(&t.f.index, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    reader.execute_batch("BEGIN").unwrap();
    let n: i64 = reader.query_row("SELECT count(*) FROM meetings", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 4);
    fs::remove_dir_all(t.folder(MARKED, MARKED_MEETING)).unwrap();
    assert_eq!(h.result(2, "scan", json!({}))["removed"], 1);
    drop(reader);
    assert_eq!(h.result(3, "scan", json!({}))["removed"], 0, "a later scan that changes nothing");
    let live = holding(&t, MARK);
    assert_eq!(h.finish(), Some(0));
    assert_eq!(live, Vec::<String>::new(), "a reader held the index while the meeting left; a later scan ran");
}

#[test]
fn a_rebuild_after_a_colleague_s_meeting_left_leaves_no_trace_of_its_id() {
    let t = team_tree();
    marked_colleague_s(&t);
    let mut h = Helper::start_with(&serve_args(&t, true));
    h.result(1, "scan", json!({}));
    h.previews_lines(1);
    assert!(!holding(&t, MARK).is_empty(), "the index held the id");
    fs::remove_dir_all(t.folder(MARKED, MARKED_MEETING)).unwrap();
    assert_eq!(h.result(2, "rebuild", json!({})), json!({"started": true}));
    h.previews_lines(2);
    let live = holding(&t, MARK);
    assert_eq!(h.finish(), Some(0));
    assert_eq!(live, Vec::<String>::new(), "a rebuild asked after the meeting left");
}

#[test]
fn a_colleague_s_folder_the_index_held_only_as_not_a_meeting_leaves_no_trace_of_its_id_when_it_goes() {
    let t = team_tree();
    let d = t.folder(MARKED, MARKED_MEETING);
    write(&d, "audio_source.mp3", [0u8; 16]);
    kept(&d, None);
    let mut h = Helper::start_with(&serve_args(&t, true));
    h.result(1, "scan", json!({}));
    assert!(!holding(&t, MARK).is_empty(), "the index held the id");
    fs::remove_dir_all(t.folder(MARKED, MARKED_MEETING)).unwrap();
    assert_eq!(h.result(2, "scan", json!({}))["removed"], 0, "no meeting left: only a folder that was not one");
    let live = holding(&t, MARK);
    assert_eq!(h.finish(), Some(0));
    assert_eq!(
        (live, holding(&t, MARK)),
        (Vec::<String>::new(), Vec::<String>::new()),
        "the id of a folder that was never a meeting, while the helper ran and after it ended"
    );
}
