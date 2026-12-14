//! The helper's two arguments:`--events <absolute folder>` and `--index <absolute
//! …/meetings.sqlite>`, each exactly once, in either order. Anything else, or nothing, ends the program at once with
//! exit code 2, before it reads stdin or touches either path, and says nothing of the arguments on stderr (no path in
//! a log). With the two, the program runs until its stdin closes, then ends with exit code 0.

#[path = "support/process.rs"]
mod process;

use std::path::Path;

use process::run_closed;

fn paths() -> (tempfile::TempDir, String, String) {
    let dir = tempfile::tempdir().unwrap();
    let events = dir.path().join("Documents").join("Arvid").join("events");
    let index = dir.path().join("index").join("meetings.sqlite");
    (dir, events.to_str().unwrap().to_string(), index.to_str().unwrap().to_string())
}

fn assert_refused(args: &[&str]) {
    let run = run_closed(args);
    assert_eq!(run.code, Some(2), "args {args:?} must exit 2 (stderr: {})", run.stderr);
    assert_eq!(run.stdout, "", "args {args:?} must write nothing on stdout");
    for a in args {
        if a.len() > 2 && !a.starts_with("--") {
            assert!(!run.stderr.contains(a), "stderr names the argument {a:?}: {}", run.stderr);
        }
    }
}

#[test]
fn no_arguments_exit_2() {
    assert_refused(&[]);
}

#[test]
fn one_of_the_two_alone_exits_2() {
    let (_d, events, index) = paths();
    assert_refused(&["--events", &events]);
    assert_refused(&["--index", &index]);
    assert_refused(&["--events"]);
    assert_refused(&["--events", &events, "--index"]);
}

#[test]
fn any_other_argument_exits_2() {
    let (_d, events, index) = paths();
    assert_refused(&["--events", &events, "--index", &index, "extra"]);
    assert_refused(&["--events", &events, "--index", &index, "--port", "9000"]);
    assert_refused(&["--events", &events, "--index", &index, "--verbose"]);
    assert_refused(&[&format!("--events={events}"), &format!("--index={index}")]);
    assert_refused(&["-e", &events, "-i", &index]);
}

#[test]
fn a_repeated_argument_exits_2() {
    let (_d, events, index) = paths();
    assert_refused(&["--events", &events, "--events", &events, "--index", &index]);
    assert_refused(&["--events", &events, "--index", &index, "--index", &index]);
}

#[test]
fn a_relative_path_exits_2() {
    let (_d, events, index) = paths();
    assert_refused(&["--events", "Documents/Arvid/events", "--index", &index]);
    assert_refused(&["--events", &events, "--index", "index/meetings.sqlite"]);
    assert_refused(&["--events", &events, "--index", "meetings.sqlite"]);
}

#[test]
fn an_index_not_named_meetings_sqlite_exits_2_and_touches_nothing() {
    let (d, events, index) = paths();
    let folder = Path::new(&index).parent().unwrap().to_path_buf();
    std::fs::create_dir_all(&folder).unwrap();
    let names = ["vectors.sqlite", "meetings.sqlite.bak", "Meetings.sqlite", "meetings.db", "notes.txt"];
    for name in names {
        let other = folder.join(name);
        std::fs::write(&other, b"not an index").unwrap();
        assert_refused(&["--events", &events, "--index", other.to_str().unwrap()]);
        assert_eq!(std::fs::read(&other).unwrap(), b"not an index", "{name} was changed");
    }
    assert_refused(&["--events", &events, "--index", folder.to_str().unwrap()]);
    let mut left: Vec<String> =
        std::fs::read_dir(&folder).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    left.sort();
    let mut want: Vec<String> = names.iter().map(|n| n.to_string()).collect();
    want.sort();
    assert_eq!(left, want, "a refused start made or removed a file (a case-insensitive disk shows Meetings.sqlite once)");
    assert!(!d.path().join("Documents").exists(), "a refused start made the events folder");
}

#[test]
fn the_two_arguments_in_either_order_run_until_stdin_closes() {
    let (d, events, index) = paths();
    for args in [["--events", &events, "--index", &index], ["--index", &index, "--events", &events]] {
        let run = run_closed(&args);
        assert_eq!(run.code, Some(0), "args {args:?} (stderr: {})", run.stderr);
        assert_eq!(run.stdout, "", "nothing is written on stdout before a request");
        assert!(!run.stderr.contains(&events) && !run.stderr.contains(&index), "a path in the log: {}", run.stderr);
    }
    assert!(!d.path().join("Documents").exists(), "the helper made or touched the events folder before any scan");
}
