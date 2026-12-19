//! The helper's `--team <absolute folder>`: the team area Arvid fetched, read beside `--events` as a second root of
//! meeting folders. It is optional, taken in any place among the other arguments and at most once, absolute, and
//! neither the meetings folder, inside it, nor holding it; the door and the check take none. A refusal ends the
//! program at once with exit code 2, names no path on stderr, and makes no folder; a start makes no team folder.

#[path = "support/process.rs"]
mod process;

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use arvid_index::args::{parse, parse_mode, Args, Mode};
use process::run_closed;

struct Paths {
    _dir: tempfile::TempDir,
    events: String,
    index: String,
    team: String,
    logs: String,
}

/// Made-up paths of the shape Arvid passes; the team folder's name carries a word no log may hold.
fn paths() -> Paths {
    let dir = tempfile::tempdir().unwrap();
    let at = |parts: &[&str]| {
        let mut p = dir.path().to_path_buf();
        for part in parts {
            p.push(part);
        }
        p.to_str().unwrap().to_string()
    };
    let events = at(&["Documents", "Arvid", "events"]);
    let index = at(&["app-data", "index", "meetings.sqlite"]);
    let team = at(&["app-data", "zebrafinke-team"]);
    let logs = at(&["Documents", "Arvid", "logs"]);
    Paths { _dir: dir, events, index, team, logs }
}

fn quiet(stderr: &str) {
    assert!(!stderr.to_lowercase().contains("zebrafinke"), "stderr names the team folder: {stderr}");
}

fn refused(args: &[&str], p: &Paths) {
    let run = run_closed(args);
    assert_eq!(run.code, Some(2), "args {args:?} must exit 2 (stderr: {})", run.stderr);
    assert_eq!(run.stdout, "", "args {args:?} wrote on stdout");
    quiet(&run.stderr);
    assert!(!Path::new(&p.team).exists(), "a refused start made the team folder");
}

fn runs(args: &[&str], p: &Paths) {
    let run = run_closed(args);
    assert_eq!(run.code, Some(0), "args {args:?} (stderr: {})", run.stderr);
    assert_eq!(run.stdout, "", "nothing is written on stdout before a request");
    quiet(&run.stderr);
    assert!(!Path::new(&p.team).exists(), "a start made the team folder before any scan");
}

fn os(args: &[&str]) -> Vec<OsString> {
    args.iter().map(OsString::from).collect()
}

#[test]
fn the_team_folder_is_taken_in_any_place_and_at_most_once() {
    let p = paths();
    let (e, i, t, l) = (p.events.as_str(), p.index.as_str(), p.team.as_str(), p.logs.as_str());
    for args in [
        vec!["--events", e, "--index", i, "--team", t],
        vec!["--team", t, "--events", e, "--index", i],
        vec!["--index", i, "--team", t, "--events", e],
        vec!["--events", e, "--index", i, "--logs", l, "--arvid-version", "0.1.22", "--team", t],
        vec!["--team", t, "--logs", l, "--events", e, "--arvid-version", "0.1.22", "--index", i],
    ] {
        runs(&args, &p);
    }
    refused(&["--events", e, "--index", i, "--team", t, "--team", t], &p);
    refused(&["--team", t, "--events", e, "--team", t, "--index", i], &p);
    refused(&["--team", t, "--index", i], &p);
}

#[test]
fn the_team_folder_must_be_absolute_and_apart_from_the_meetings_folder() {
    let p = paths();
    let (e, i, t) = (p.events.as_str(), p.index.as_str(), p.team.as_str());
    let inside = Path::new(e).join("zebrafinke-team").to_str().unwrap().to_string();
    let holding = Path::new(e).parent().unwrap().to_str().unwrap().to_string();
    refused(&["--events", e, "--index", i, "--team", "zebrafinke-team"], &p);
    refused(&["--events", e, "--index", i, "--team"], &p);
    refused(&["--events", e, "--index", i, &format!("--team={t}")], &p);
    refused(&["--events", e, "--index", i, "--team", e], &p);
    refused(&["--events", e, "--index", i, "--team", &inside], &p);
    refused(&["--events", e, "--index", i, "--team", &holding], &p);
    assert_eq!(parse(os(&["--events", e, "--index", i, "--team", &inside])), None);
    assert_eq!(parse(os(&["--events", e, "--index", i, "--team", &holding])), None);
}

#[test]
fn the_door_and_the_check_take_no_team_folder() {
    let p = paths();
    let (i, t) = (p.index.as_str(), p.team.as_str());
    refused(&["mcp", "--team", t], &p);
    refused(&["mcp", "--index", i, "--team", t], &p);
    refused(&["check", "--team", t], &p);
    refused(&["check", t, "--team", t], &p);
    assert_eq!(parse_mode(os(&["mcp", "--team", t])), None);
}

#[test]
fn the_parsed_arguments_carry_the_team_folder() {
    let p = paths();
    let (e, i, t) = (p.events.as_str(), p.index.as_str(), p.team.as_str());
    let got = parse(os(&["--events", e, "--index", i, "--team", t])).expect("the three are taken");
    assert_eq!(got, Args { events: PathBuf::from(e), index: PathBuf::from(i), log: None, team: Some(PathBuf::from(t)) });
    assert_eq!(parse(os(&["--events", e, "--index", i])).expect("the two are taken").team, None, "without it, no team folder");
    match parse_mode(os(&["--team", t, "--index", i, "--events", e])) {
        Some(Mode::Serve(Args { team, .. })) => assert_eq!(team, Some(PathBuf::from(t))),
        other => panic!("serve mode with the team folder, not {other:?}"),
    }
}
