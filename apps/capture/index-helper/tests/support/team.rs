//! The team area as Arvid's fetch leaves it, for the tests: `<team>/<email>/<folder>/` with the text files and
//! `team-copy.json` (the colleague's name, by their own record), and `.fetched.json` at the root; an index built by
//! the helper itself over the person's own folder and the team area; a hash of a whole folder, to show nothing in it
//! changed. The people and companies are made up. Included by the test files with
//! `#[path = "support/team.rs"] mod team;`, beside `process` and `fixtures`.
#![allow(dead_code)]

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::json;
use sha2::{Digest, Sha256};

use crate::fixtures::{empty, write, Fixture};
use crate::process::Helper;

pub const KARI: &str = "kari@example.com";
pub const OLA: &str = "ola@example.com";
/// The person's own meeting: 2026-11-17 08:00 UTC, 40 minutes.
pub const OWN: &str = "lisensmote_2026-11-17_090000";
/// Kari's meeting: 2026-11-18 09:00 UTC, 30 minutes, her name in its record, one described picture and a summary.
pub const KARI_MEETING: &str = "budsjettmote-acme_2026-11-18_100000";
/// Ola's meeting: 2026-11-19 13:00 UTC, 20 minutes, no name in its record.
pub const OLA_MEETING: &str = "kundemote-acme_2026-11-19_140000";
pub const KEPT: &str = "team-copy.json";
pub const FETCHED: &str = ".fetched.json";

/// The id the index and the door give a colleague's meeting.
pub fn team_id(email: &str, folder: &str) -> String {
    format!("{email}/{folder}")
}

/// A fixture and its team area, `<tmp>/app-data/team`.
pub struct Team {
    pub f: Fixture,
    pub root: PathBuf,
}

impl Team {
    pub fn folder(&self, email: &str, folder: &str) -> PathBuf {
        self.root.join(email).join(folder)
    }
}

/// An empty fixture; the team area is named and not made.
pub fn team_area() -> Team {
    let f = empty();
    let root = f.dir.path().join("app-data").join("team");
    Team { f, root }
}

/// `team-copy.json` as the fetch writes it, with `name` only when one is given.
pub fn kept(dir: &Path, name: Option<&str>) {
    let mut v = json!({"marker": "1B2M2Y8AsgTpgAmY7PhCfg==", "files": {"transcript.txt": "1B2M2Y8AsgTpgAmY7PhCfg=="}});
    if let Some(n) = name {
        v["name"] = json!(n);
    }
    write(dir, KEPT, v.to_string());
}

/// The person's own meeting and two colleagues' (Kari's with her name, Ola's without one). All three say
/// "lisensavtalen"; only Kari's says "fjellbudsjettet".
pub fn team_tree() -> Team {
    let t = team_area();
    let d = t.f.folder(OWN);
    write(&d, "meeting.json", r#"{"schemaVersion":2,"name":"Lisensmøte","startedAt":"2026-11-17T08:00:00.000Z","endedAt":"2026-11-17T08:40:00.000Z"}"#);
    write(&d, "transcript.txt", "[09:01:00] YOU: Vi ser på lisensavtalen i dag.\n");
    let d = t.folder(KARI, KARI_MEETING);
    write(
        &d,
        "meeting.json",
        r#"{"schemaVersion":2,"name":"Budsjettmøte Acme","participants":"Kari Nordmann; Per Sørensen","startedAt":"2026-11-18T09:00:00.000Z","endedAt":"2026-11-18T09:30:00.000Z","visuals":[{"file":"photo_01.jpg","takenAt":"2026-11-18T09:10:00.000Z","source":"camera","status":"described"}]}"#,
    );
    write(&d, "transcript.txt", "[10:02:00] YOU: Fjellbudsjettet går opp. Lisensavtalen er klar.\n");
    write(&d, "visual.txt", "[10:10:00] photo_01.jpg: En tavle med budsjettet for fjellet.\n");
    write(&d, "summary_en.txt", "The mountain budget goes up.\n");
    kept(&d, Some("Kari Nordmann"));
    let d = t.folder(OLA, OLA_MEETING);
    write(&d, "meeting.json", r#"{"schemaVersion":2,"name":"Kundemøte Acme","startedAt":"2026-11-19T13:00:00.000Z","endedAt":"2026-11-19T13:20:00.000Z"}"#);
    write(&d, "transcript.txt", "[14:01:00] YOU: Kunden vil ha lisensavtalen nå.\n");
    kept(&d, None);
    t
}

/// The helper's serve arguments over the fixture; `--team <root>` last when `with_team`.
pub fn serve_args(t: &Team, with_team: bool) -> Vec<&OsStr> {
    let mut a = vec![OsStr::new("--events"), t.f.events.as_os_str(), OsStr::new("--index"), t.f.index.as_os_str()];
    if with_team {
        a.push(OsStr::new("--team"));
        a.push(t.root.as_os_str());
    }
    a
}

/// One scan by the helper itself, with or without the team area, then the index folded into one file.
pub fn build_team(t: &Team, with_team: bool) {
    let mut h = Helper::start_with(&serve_args(t, with_team));
    h.result(1, "scan", json!({}));
    assert_eq!(h.finish(), Some(0), "the helper's scan ended badly: {}", h.stderr());
    let c = rusqlite::Connection::open(&t.f.index).unwrap();
    c.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
}

/// `.fetched.json` at the team area's root, as the fetch writes it after a listing that ended.
pub fn fetched(t: &Team, at: i64) {
    write(&t.root, FETCHED, json!({"at": at, "full": true}).to_string());
}

/// A hash of everything under `dir`: each entry's path, kind and modified time, and each file's bytes. Links are
/// hashed as links, never followed.
pub fn hash_tree(dir: &Path) -> String {
    let mut all = Vec::new();
    let mut todo = vec![dir.to_path_buf()];
    while let Some(d) = todo.pop() {
        for e in fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if fs::symlink_metadata(&p).unwrap().is_dir() {
                todo.push(p.clone());
            }
            all.push(p);
        }
    }
    all.sort();
    let mut h = Sha256::new();
    for p in all {
        let m = fs::symlink_metadata(&p).unwrap();
        h.update(p.to_string_lossy().as_bytes());
        h.update(format!("{:?} {:?}", m.file_type(), m.modified().ok()).as_bytes());
        if m.is_file() {
            h.update(fs::read(&p).unwrap());
        }
    }
    format!("{:x}", h.finalize())
}
