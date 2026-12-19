//! The door's two forms: `arvid-index mcp`, and `arvid-index mcp --index <absolute
//! …/meetings.sqlite>`. Anything else with `mcp` ends the program at once with exit code 2 and the one usage line,
//! which names both forms and echoes nothing that was passed. Either form runs until stdin closes and makes nothing.
//! Without `--index` the door looks for the one Arvid's index in the app data folder of the app id `identity.rs`
//! names.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;

use std::ffi::{OsStr, OsString};
use std::fs;

use door::run_closed_env;

fn refused(args: &[&str]) {
    let home = tempfile::tempdir().unwrap();
    let h = home.path().as_os_str();
    let run = run_closed_env(args, &[("HOME", Some(h)), ("LOCALAPPDATA", Some(h))]);
    assert_eq!(run.code, Some(2), "args {args:?} must exit 2 (stderr: {})", run.stderr);
    assert_eq!(run.stdout, "", "args {args:?} wrote on stdout");
    assert_eq!(run.stderr.lines().count(), 1, "one usage line for {args:?}: {}", run.stderr);
    for a in args {
        if a.len() > 3 && !a.starts_with("--") {
            assert!(!run.stderr.contains(a), "the usage line echoes {a:?}: {}", run.stderr);
        }
    }
    assert!(fs::read_dir(home.path()).unwrap().next().is_none(), "a refused start made something under HOME");
}

#[test]
fn a_bad_mcp_call_exits_2_and_echoes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("kvasir-index");
    let index = folder.join("meetings.sqlite");
    let index = index.to_str().unwrap();
    let other = folder.join("vectors.sqlite");
    let events = dir.path().join("kvasir-events");
    let events = events.to_str().unwrap();
    refused(&["mcp", "--events", events]);
    refused(&["mcp", "--index", "kvasir-index/meetings.sqlite"]);
    refused(&["mcp", "--index", other.to_str().unwrap()]);
    refused(&["mcp", "--index"]);
    refused(&["mcp", "--index", index, "--index", index]);
    refused(&["mcp", "--index", index, "--verbose"]);
    refused(&["mcp", "kvasir-extra"]);
    refused(&["--index", index, "mcp"]);
    refused(&["--events", events, "--index", index, "mcp"]);
    refused(&["MCP"]);
    assert!(!folder.exists(), "a refused start made the index folder");
}

#[test]
fn the_usage_line_names_all_three_forms() {
    let run = run_closed_env::<&str>(&[], &[]);
    assert_eq!(run.code, Some(2));
    assert_eq!(
        run.stderr,
        "arvid-index: usage: arvid-index --events <folder> --index <folder>/<index file> [--logs <folder> --arvid-version <version>] [--team <folder>], or arvid-index mcp [--index <folder>/<index file>], or arvid-index check <folder>\n"
    );
}

#[test]
fn mcp_with_an_index_runs_until_stdin_closes_and_makes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let index = dir.path().join("index").join("meetings.sqlite");
    let run = run_closed_env(&[OsStr::new("mcp"), OsStr::new("--index"), index.as_os_str()], &[]);
    assert_eq!(run.code, Some(0), "stderr: {}", run.stderr);
    assert_eq!(run.stdout, "", "the door wrote on stdout before a request");
    assert_eq!(run.stderr, "", "the door logged before a request");
    assert!(!dir.path().join("index").exists(), "the door made the index folder at start");
}

#[test]
fn mcp_without_an_index_runs_until_stdin_closes_and_makes_nothing() {
    let home = tempfile::tempdir().unwrap();
    let h = home.path().as_os_str();
    let run = run_closed_env(&["mcp"], &[("HOME", Some(h)), ("LOCALAPPDATA", Some(h))]);
    assert_eq!(run.code, Some(0), "stderr: {}", run.stderr);
    assert_eq!(run.stdout, "");
    assert_eq!(run.stderr, "");
    assert!(fs::read_dir(home.path()).unwrap().next().is_none(), "the door made something under HOME at start");
}

/// The text between the first pair of quotes on the line of `identity.rs` that names `name`.
fn identity_id(name: &str) -> String {
    let identity = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src-tauri/src/identity.rs")).unwrap();
    let line = identity.lines().find(|l| l.contains(&format!("const {name}: &str = "))).unwrap_or_else(|| panic!("identity.rs names {name}"));
    line.split('"').nth(1).unwrap_or_else(|| panic!("{name}'s text")).to_string()
}

fn conf_id(file: &str) -> serde_json::Value {
    let conf = fs::read_to_string(format!("{}/../{file}", env!("CARGO_MANIFEST_DIR"))).unwrap();
    serde_json::from_str::<serde_json::Value>(&conf).unwrap()["identifier"].clone()
}

#[test]
fn the_app_id_is_the_one_arvid_uses() {
    use arvid_index::mcp::app_id_for;
    let id = identity_id("OPEN_APP_ID");
    assert_eq!(app_id_for(None), id, "unset: the door's app id differs from identity.rs");
    assert_eq!(app_id_for(Some("")), id, "empty: the door's app id differs from identity.rs");
    assert_eq!(conf_id("tauri.open.conf.json"), app_id_for(None), "the door's app id differs from tauri.open.conf.json");
}

#[test]
fn the_staging_app_id_is_the_one_arvid_staging_uses() {
    let id = identity_id("STAGING_APP_ID");
    assert_eq!(arvid_index::mcp::app_id_for(Some("staging")), id, "the Staging door's app id differs from identity.rs");
    assert_eq!(conf_id("tauri.staging.conf.json"), id, "the Staging door's app id differs from tauri.staging.conf.json");
}

#[test]
fn any_other_edition_value_stops_the_build() {
    for value in ["Staging", "STAGING", " staging", "staging ", "astg", "open", "prod"] {
        let why = std::panic::catch_unwind(|| arvid_index::mcp::app_id_for(Some(value))).expect_err(value);
        let text = why.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| why.downcast_ref::<String>().cloned()).unwrap_or_default();
        assert!(text.contains("ARVID_EDITION must be unset, empty or staging"), "{value:?}: {text}");
    }
}

#[test]
fn the_door_s_app_id_comes_from_its_build_s_edition() {
    assert_eq!(arvid_index::mcp::APP_ID, arvid_index::mcp::app_id_for(option_env!("ARVID_EDITION")));
    assert_eq!(arvid_index::mcp::EDITION, option_env!("ARVID_EDITION"));
    let src = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/mcp.rs")).unwrap();
    assert_eq!(src.matches("pub const EDITION: Option<&str> = option_env!(\"ARVID_EDITION\");").count(), 1, "the edition is read once");
    assert_eq!(src.matches("pub const APP_ID: &str = app_id_for(EDITION);").count(), 1, "APP_ID is not the edition's");
    assert_eq!(src.matches("pub const SETTINGS: &str = settings_for(EDITION);").count(), 1, "the settings are not the edition's");
    assert_eq!(src.matches("option_env!").count(), 1, "the door reads the edition in one place");
    for e in fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/src")).unwrap() {
        let p = e.unwrap().path();
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        if name.ends_with(".rs") && name != "mcp.rs" {
            assert!(!fs::read_to_string(&p).unwrap().contains("option_env!"), "{name} reads the edition: mcp.rs is the one place");
        }
    }
}

fn lookup(pairs: &[(&str, &str)], key: &str) -> Option<OsString> {
    pairs.iter().find(|(k, _)| *k == key).map(|(_, v)| OsString::from(v))
}

#[test]
fn the_default_index_is_in_the_app_data_folder() {
    use arvid_index::mcp::{default_index, APP_ID};
    #[cfg(target_os = "macos")]
    {
        use std::path::PathBuf;
        let got = default_index(APP_ID, &|k| lookup(&[("HOME", "/Users/kari"), ("LOCALAPPDATA", "/elsewhere")], k));
        let want = PathBuf::from("/Users/kari/Library/Application Support").join(APP_ID).join("index").join("meetings.sqlite");
        assert_eq!(got, Some(want));
        assert_eq!(default_index(APP_ID, &|k| lookup(&[("LOCALAPPDATA", "/elsewhere")], k)), None, "no HOME");
        assert_eq!(default_index(APP_ID, &|k| lookup(&[("HOME", "")], k)), None, "an empty HOME");
        assert_eq!(default_index(APP_ID, &|k| lookup(&[("HOME", "kari")], k)), None, "a relative HOME");
    }
    #[cfg(windows)]
    {
        use std::path::PathBuf;
        let got = default_index(APP_ID, &|k| lookup(&[("LOCALAPPDATA", r"C:\Users\kari\AppData\Local"), ("HOME", r"C:\elsewhere")], k));
        let want = PathBuf::from(r"C:\Users\kari\AppData\Local").join(APP_ID).join("index").join("meetings.sqlite");
        assert_eq!(got, Some(want));
        assert_eq!(default_index(APP_ID, &|k| lookup(&[("HOME", r"C:\elsewhere")], k)), None, "no LOCALAPPDATA");
        assert_eq!(default_index(APP_ID, &|k| lookup(&[("LOCALAPPDATA", "")], k)), None, "an empty LOCALAPPDATA");
        assert_eq!(default_index(APP_ID, &|k| lookup(&[("LOCALAPPDATA", "Local")], k)), None, "a relative LOCALAPPDATA");
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        assert_eq!(default_index(APP_ID, &|k| lookup(&[("HOME", "/home/kari"), ("LOCALAPPDATA", "/home/kari")], k)), None);
    }
}

/// Arvid Staging's door, started with no `--index` (the Staging plugin cannot pass one), finds Arvid Staging's own
/// index, in the app data folder of its own app id, never production's.
#[test]
fn the_default_index_follows_the_app_id() {
    use arvid_index::mcp::{app_id_for, default_index};
    let staging = app_id_for(Some("staging"));
    #[cfg(target_os = "macos")]
    {
        use std::path::PathBuf;
        let home = |k: &str| lookup(&[("HOME", "/Users/kari")], k);
        let got = default_index(staging, &home);
        assert_eq!(got, Some(PathBuf::from("/Users/kari/Library/Application Support/com.meenorah.arvid.staging/index/meetings.sqlite")));
        assert_ne!(got, default_index(app_id_for(None), &home));
    }
    #[cfg(windows)]
    {
        use std::path::PathBuf;
        let local = |k: &str| lookup(&[("LOCALAPPDATA", r"C:\Users\kari\AppData\Local")], k);
        let got = default_index(staging, &local);
        assert_eq!(got, Some(PathBuf::from(r"C:\Users\kari\AppData\Local\com.meenorah.arvid.staging\index\meetings.sqlite")));
        assert_ne!(got, default_index(app_id_for(None), &local));
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        assert_eq!(default_index(staging, &|k| lookup(&[("HOME", "/home/kari")], k)), None);
    }
}
