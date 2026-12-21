//! Settings' "Use your meetings in Claude and Codex" part: Arvid hands the main window two lines to copy,
//! one for Claude Code and one for Codex, that add this Arvid's own helper as the server `arvid-meetings` with
//! `mcp --index <this Arvid's index>`, every argument quoted for the shell of this computer (POSIX on macOS and
//! Linux, PowerShell on Windows), so a path with a space or a quote pastes as one argument. Arvid only hands them
//! over to be copied; it runs neither program. The view also says whether a copy is needed: whether this Arvid's helper
//! is not the program of its build's plugin. Wired from `lib.rs` as `#[cfg(test)] mod index_assistants_tests;`.

use std::path::{Path, PathBuf};

use serde_json::json;

use crate::index::{
    assistants_get, claude_line, codex_line, copy_needed, plugin_old, plugin_program, quote, record_path, record_says_old, server_name,
    CopyShell, SupState, READ_CAP, RECORD_FILE, SERVER_NAME,
};
use crate::index_fake::{eventually, rig, rig_at, Behaviour, INDEX, PROGRAM};

const MAC_HELPER: &str = "/Applications/Arvid.app/Contents/MacOS/arvid-index";
const MAC_INDEX: &str = "/Users/kari/Library/Application Support/com.meenorah.arvid.open/index/meetings.sqlite";
const WIN_HELPER: &str = r"C:\Users\Kari Nordmann\AppData\Local\Arvid\arvid-index.exe";
const WIN_INDEX: &str = r"C:\Users\Kari Nordmann\AppData\Local\com.meenorah.arvid.open\index\meetings.sqlite";

#[test]
fn posix_quoting_leaves_plain_words_bare_and_wraps_everything_else_in_single_quotes() {
    let cases = [
        ("mcp", "mcp"),
        ("--index", "--index"),
        ("--", "--"),
        ("/Applications/Arvid.app/Contents/MacOS/arvid-index", "/Applications/Arvid.app/Contents/MacOS/arvid-index"),
        ("a_b.c:d@e%f+g=h,i-j", "a_b.c:d@e%f+g=h,i-j"),
        ("", "''"),
        ("/Users/kari/My Meetings/x", "'/Users/kari/My Meetings/x'"),
        ("/Users/o'neil/x", r"'/Users/o'\''neil/x'"),
        ("''", r"''\'''\'''"),
        ("~/x", "'~/x'"),
        ("$HOME/x", "'$HOME/x'"),
        ("a\"b", "'a\"b'"),
        ("x;rm -rf y", "'x;rm -rf y'"),
        ("a*b", "'a*b'"),
        ("a`b`", "'a`b`'"),
        ("a\nb", "'a\nb'"),
        ("/Users/kåre/x", "'/Users/kåre/x'"),
    ];
    for (arg, want) in cases {
        assert_eq!(quote(arg, CopyShell::Posix), want, "{arg:?}");
    }
}

#[test]
fn powershell_quoting_doubles_every_single_quote_kind_and_quotes_a_bare_double_dash() {
    let cases = [
        ("mcp", "mcp"),
        ("--index", "--index"),
        ("--", "'--'"),
        (r"C:\Users\Kari\AppData\Local\Arvid\arvid-index.exe", r"C:\Users\Kari\AppData\Local\Arvid\arvid-index.exe"),
        ("", "''"),
        (r"C:\Users\Kari Nordmann\x", r"'C:\Users\Kari Nordmann\x'"),
        (r"C:\Users\O'Neil\x", r"'C:\Users\O''Neil\x'"),
        ("C:\\Users\\O\u{2019}Neil\\x", "'C:\\Users\\O\u{2019}\u{2019}Neil\\x'"),
        ("a\u{2018}b\u{201A}c\u{201B}d", "'a\u{2018}\u{2018}b\u{201A}\u{201A}c\u{201B}\u{201B}d'"),
        ("$env:USERPROFILE", "'$env:USERPROFILE'"),
        ("a`b", "'a`b'"),
        ("a;b", "'a;b'"),
        ("@x", "'@x'"),
        ("a\"b", "'a\"b'"),
        ("(x)", "'(x)'"),
        (r"C:\Users\Kåre\x", r"'C:\Users\Kåre\x'"),
    ];
    for (arg, want) in cases {
        assert_eq!(quote(arg, CopyShell::PowerShell), want, "{arg:?}");
    }
}

#[test]
fn the_mac_lines_add_the_helper_as_arvid_meetings_with_its_own_index() {
    let index = "'/Users/kari/Library/Application Support/com.meenorah.arvid.open/index/meetings.sqlite'";
    assert_eq!(
        claude_line(MAC_HELPER, MAC_INDEX, CopyShell::Posix),
        format!("claude mcp add --scope user arvid-meetings -- {MAC_HELPER} mcp --index {index}")
    );
    assert_eq!(
        codex_line(MAC_HELPER, MAC_INDEX, CopyShell::Posix),
        format!("codex mcp add arvid-meetings -- {MAC_HELPER} mcp --index {index}")
    );
}

#[test]
fn the_windows_lines_quote_for_powershell() {
    let helper = r"'C:\Users\Kari Nordmann\AppData\Local\Arvid\arvid-index.exe'";
    let index = r"'C:\Users\Kari Nordmann\AppData\Local\com.meenorah.arvid.open\index\meetings.sqlite'";
    assert_eq!(
        claude_line(WIN_HELPER, WIN_INDEX, CopyShell::PowerShell),
        format!("claude mcp add --scope user arvid-meetings '--' {helper} mcp --index {index}")
    );
    assert_eq!(
        codex_line(WIN_HELPER, WIN_INDEX, CopyShell::PowerShell),
        format!("codex mcp add arvid-meetings '--' {helper} mcp --index {index}")
    );
}

#[test]
fn a_path_with_a_quote_stays_one_argument_in_both_shells() {
    let posix = claude_line("/Users/o'neil/Arvid.app/Contents/MacOS/arvid-index", "/Users/o'neil/i/meetings.sqlite", CopyShell::Posix);
    assert!(posix.ends_with(r"-- '/Users/o'\''neil/Arvid.app/Contents/MacOS/arvid-index' mcp --index '/Users/o'\''neil/i/meetings.sqlite'"), "{posix}");
    let ps = codex_line(r"C:\Users\O'Neil\arvid-index.exe", r"C:\Users\O'Neil\i\meetings.sqlite", CopyShell::PowerShell);
    assert!(ps.ends_with(r"'--' 'C:\Users\O''Neil\arvid-index.exe' mcp --index 'C:\Users\O''Neil\i\meetings.sqlite'"), "{ps}");
}

#[test]
fn the_server_is_named_once_in_each_line_by_this_build_s_name() {
    assert_eq!(SERVER_NAME, server_name(crate::identity::BUILD));
    for shell in [CopyShell::Posix, CopyShell::PowerShell] {
        for line in [claude_line(MAC_HELPER, MAC_INDEX, shell), codex_line(MAC_HELPER, MAC_INDEX, shell)] {
            assert_eq!(line.matches(SERVER_NAME).count(), 1, "{line}");
            assert_eq!(line.matches(" mcp --index ").count(), 1, "{line}");
        }
    }
}

/// Arvid and Arvid Staging run on one computer, and each adds its own entry to Claude Code and Codex: Staging's server
/// has its own name (the Staging plugin's), so its Copy lines never replace production's.
#[test]
fn each_edition_has_its_own_server_name_so_both_lines_can_be_added_on_one_computer() {
    use crate::identity::Build;
    assert_eq!(server_name(Build::Closed), "arvid-meetings");
    assert_eq!(server_name(Build::Open), "arvid-meetings");
    assert_eq!(server_name(Build::Staging), "arvid-staging-meetings");
}

#[test]
fn the_server_name_is_written_only_in_server_name() {
    let src = include_str!("index/assistants.rs");
    for word in ["\"arvid-meetings\"", "\"arvid-staging-meetings\""] {
        assert_eq!(src.matches(word).count(), 1, "{word}");
    }
    assert_eq!(src.matches("pub(crate) const SERVER_NAME: &str = server_name(crate::identity::BUILD);").count(), 1);
}

#[test]
fn each_build_has_its_own_plugin_program_and_the_team_build_has_none() {
    use crate::identity::Build;
    assert_eq!(plugin_program(Build::Closed), None);
    assert_eq!(plugin_program(Build::Open), Some("/Applications/Arvid.app/Contents/MacOS/arvid-index"));
    assert_eq!(plugin_program(Build::Staging), Some("/Applications/Arvid Staging.app/Contents/MacOS/arvid-index"));
}

/// The plugin of the open copy starts exactly this program (the closed Staging plugin is not in the open copy).
#[test]
fn the_open_build_s_program_is_the_command_in_the_plugin_s_mcp_json() {
    use crate::identity::Build;
    let mcp: serde_json::Value = serde_json::from_str(include_str!("../../plugin/.mcp.json")).unwrap();
    let command = mcp["mcpServers"][server_name(Build::Open)]["command"].as_str().unwrap();
    assert_eq!(plugin_program(Build::Open), Some(command));
}

#[test]
fn a_copy_is_needed_unless_this_arvid_s_helper_is_exactly_the_build_s_plugin_program() {
    use crate::identity::Build;
    let staging = "/Applications/Arvid Staging.app/Contents/MacOS/arvid-index";
    let cases = [
        (Build::Closed, MAC_HELPER, true),
        (Build::Closed, staging, true),
        (Build::Open, MAC_HELPER, false),
        (Build::Open, staging, true),
        (Build::Open, "/Users/kari/Applications/Arvid.app/Contents/MacOS/arvid-index", true),
        (Build::Open, WIN_HELPER, true),
        (Build::Open, "", true),
        (Build::Staging, staging, false),
        (Build::Staging, MAC_HELPER, true),
        (Build::Staging, "/Users/kari/Applications/Arvid Staging.app/Contents/MacOS/arvid-index", true),
        (Build::Staging, WIN_HELPER, true),
    ];
    for (build, program, want) in cases {
        assert_eq!(copy_needed(build, program), want, "{build:?} {program:?}");
    }
}

#[test]
fn the_view_gives_both_lines_for_this_arvid_s_helper_and_index_and_whether_a_copy_is_needed() {
    let r = rig(Some(Behaviour::default()));
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    let view = assistants_get(Some(&r.sup), "main", CopyShell::Posix).unwrap();
    assert_eq!(view.claude, format!("claude mcp add --scope user arvid-meetings -- {PROGRAM} mcp --index {INDEX}"));
    assert_eq!(view.codex, format!("codex mcp add arvid-meetings -- {PROGRAM} mcp --index {INDEX}"));
    assert_eq!(view.copy_needed, copy_needed(crate::identity::BUILD, PROGRAM));
    assert!(r.spawner.last().methods().is_empty(), "the view asked the helper something");
    let json = serde_json::to_value(&view).unwrap();
    assert_eq!(json.as_object().unwrap().len(), 4, "{json}");
    assert_eq!(json["copy_needed"], json!(view.copy_needed));
    assert_eq!(json["plugin_old"], json!(view.plugin_old));
}

#[test]
fn the_view_does_not_depend_on_the_helper_running_or_indexing_being_on() {
    let down = rig(None);
    down.sup.start();
    eventually("the helper is unavailable", || down.sup.state() == SupState::Unavailable);
    let view = assistants_get(Some(&down.sup), "main", CopyShell::Posix).unwrap();
    assert!(view.claude.contains(INDEX), "{}", view.claude);
    let off = rig(Some(Behaviour::default()));
    off.sup.start_with(false);
    assistants_get(Some(&off.sup), "main", CopyShell::Posix).unwrap();
    assert_eq!(off.spawner.spawn_count(), 0, "the view started a helper while indexing is off");
}

#[test]
fn the_view_answers_the_main_window_only_and_needs_the_launch_s_paths() {
    let r = rig(Some(Behaviour::default()));
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    for label in ["panel", "detect", "Main", ""] {
        let err = assistants_get(Some(&r.sup), label, CopyShell::Posix).unwrap_err();
        assert_eq!((err.code, err.message.as_str()), (-32009, "wrong_window"), "{label:?}");
    }
    assert!(r.spawner.last().methods().is_empty(), "a refused window reached the helper");
    let early = assistants_get(None, "main", CopyShell::Posix).unwrap_err();
    assert_eq!((early.code, early.message.as_str()), (-32006, "restarting"));
    let nameless = rig_at(Some(Behaviour::default()), PathBuf::new());
    let err = assistants_get(Some(&nameless.sup), "main", CopyShell::Posix).unwrap_err();
    assert_eq!((err.code, err.message.as_str()), (-32005, "unavailable"));
}

#[test]
fn the_command_is_registered_once_and_arvid_runs_no_program_for_the_lines() {
    let lib = include_str!("lib.rs");
    assert_eq!(lib.matches("            index::index_assistants_get,\n").count(), 1, "generate_handler! lists index_assistants_get once");
    let src = include_str!("index/assistants.rs");
    assert_eq!(src.matches("pub async fn index_assistants_get(").count(), 1, "index_assistants_get is an async command");
    assert_eq!(src.matches("#[tauri::command]").count(), 1);
    assert!(src.contains("tauri::async_runtime::spawn_blocking"), "the view is built on the blocking pool");
    assert!(src.contains("cfg!(windows)"), "the shell follows the computer Arvid runs on");
    for word in ["std::process", "Command::new", "std::fs", "open_path", "open_url", "println!", "dbg!", "log("] {
        assert!(!src.contains(word), "index/assistants.rs holds {word}");
    }
}

/// The helper's start record as Arvid reads it: `plugin-start.json` in the folder above the index's folder, under the
/// name the helper writes and found by the helper's own expression, from the index path Arvid already has. The helper
/// looks for its index where Arvid writes it, so both name the same folder.
#[test]
fn the_start_record_is_beside_the_index_folder_under_the_helper_s_own_name() {
    assert_eq!(RECORD_FILE, "plugin-start.json");
    assert_eq!(READ_CAP, 64);
    let helper = include_str!("../../index-helper/src/plugin_seen.rs");
    assert_eq!(helper.matches("pub const RECORD_FILE: &str = \"plugin-start.json\";").count(), 1, "the helper writes the file Arvid reads");
    assert!(helper.contains("index.parent()?.parent()?.join(RECORD_FILE)"), "the helper's record is two folders above its index file, as Arvid's");
    let helper_index = include_str!("../../index-helper/src/mcp.rs");
    assert_eq!(
        helper_index.matches(".join(app_id).join(\"index\").join(\"meetings.sqlite\")").count(),
        2,
        "the helper looks for its index in <app data>/index, on the Mac and on Windows"
    );
    assert!(
        include_str!("index/paths.rs").contains("app_local_data.join(if debug { \"index-dev\" } else { \"index\" }).join(\"meetings.sqlite\")"),
        "Arvid writes its index there"
    );
    let app = "/Users/kari/Library/Application Support/com.meenorah.arvid.open";
    assert_eq!(record_path(Path::new(MAC_INDEX)), Some(PathBuf::from(format!("{app}/plugin-start.json"))));
    assert_eq!(
        record_path(Path::new(&format!("{app}/index-dev/meetings.sqlite"))),
        Some(PathBuf::from(format!("{app}/plugin-start.json"))),
        "a debug build's index folder is in the same app folder"
    );
    assert_eq!(record_path(Path::new("meetings.sqlite")), None, "no folder above the index's folder: no record");
}

/// Settings shows the update line only when the build's line is on, the build has a plugin of its own, and the
/// helper's record says old.
#[test]
fn plugin_old_needs_the_line_on_a_plugin_build_and_a_record_that_says_old() {
    use crate::identity::Build;
    let tmp = tempfile::tempdir().unwrap();
    let index = tmp.path().join("index").join("meetings.sqlite");
    let at = record_path(&index).unwrap();
    assert!(!plugin_old(Build::Staging, true, &index), "no record: not old");
    std::fs::write(&at, br#"{"old": true}"#).unwrap();
    assert!(plugin_old(Build::Staging, true, &index));
    assert!(plugin_old(Build::Open, true, &index));
    assert!(!plugin_old(Build::Staging, false, &index), "the line off");
    assert!(!plugin_old(Build::Open, false, &index), "the line off");
    assert!(!plugin_old(Build::Closed, true, &index), "the team build has no plugin of its own");
    std::fs::write(&at, br#"{"old": false}"#).unwrap();
    assert!(!plugin_old(Build::Staging, true, &index), "a record that says new");
}

#[test]
fn only_the_exact_old_text_counts_and_more_than_64_bytes_is_never_old() {
    let tmp = tempfile::tempdir().unwrap();
    let at = tmp.path().join(RECORD_FILE);
    assert!(!record_says_old(&at), "no file");
    let says = |bytes: &[u8]| {
        std::fs::write(&at, bytes).unwrap();
        record_says_old(&at)
    };
    assert!(says(br#"{"old": true}"#));
    assert!(says(b"  {\"old\": true}\n"), "white space around it is trimmed");
    let others: [&[u8]; 8] = [
        br#"{"old": false}"#,
        br#"{"old":true}"#,
        br#"{"old": true, "version": "1.4.1"}"#,
        br#"{"OLD": true}"#,
        b"true",
        b"",
        b"{\"old\": true}\0",
        b"\xff\xfe",
    ];
    for other in others {
        assert!(!says(other), "{:?}", String::from_utf8_lossy(other));
    }
    let padded = |n: usize| {
        let mut v = vec![b' '; n - 13];
        v.extend_from_slice(br#"{"old": true}"#);
        v
    };
    assert_eq!(padded(64).len(), 64);
    assert!(says(&padded(64)), "64 bytes are read");
    assert!(!says(&padded(65)), "65 bytes are more than Arvid reads: never old");
    assert!(!says(&vec![b' '; 1 << 20]), "a large file is never read whole");
}

#[cfg(unix)]
#[test]
fn a_link_or_a_folder_at_the_record_s_place_reads_as_not_old() {
    let tmp = tempfile::tempdir().unwrap();
    let real = tmp.path().join("elsewhere.json");
    std::fs::write(&real, br#"{"old": true}"#).unwrap();
    assert!(record_says_old(&real), "the file itself says old");
    let at = tmp.path().join(RECORD_FILE);
    std::os::unix::fs::symlink(&real, &at).unwrap();
    assert!(!record_says_old(&at), "a link is never followed");
    std::fs::remove_file(&at).unwrap();
    std::fs::create_dir(&at).unwrap();
    assert!(!record_says_old(&at), "a folder");
}

#[test]
fn the_view_says_whether_the_plugin_is_old_from_this_build_s_line_and_record() {
    let tmp = tempfile::tempdir().unwrap();
    let index = tmp.path().join("index").join("meetings.sqlite");
    std::fs::write(record_path(&index).unwrap(), br#"{"old": true}"#).unwrap();
    let r = rig_at(Some(Behaviour::default()), index.clone());
    r.sup.start();
    eventually("the helper runs", || r.sup.state() == SupState::Running);
    let view = assistants_get(Some(&r.sup), "main", CopyShell::Posix).unwrap();
    let want = plugin_old(crate::identity::BUILD, crate::edition_settings::plugin_update_notice(crate::identity::BUILD), &index);
    assert_eq!(view.plugin_old, want);
    assert_eq!(serde_json::to_value(&view).unwrap()["plugin_old"], json!(want));
    let src = include_str!("index/assistants.rs");
    assert_eq!(
        src.matches("plugin_old(crate::identity::BUILD, crate::edition_settings::plugin_update_notice(crate::identity::BUILD), &index)").count(),
        1,
        "the view asks the build's own line and the record beside this Arvid's index"
    );
    let reader = include_str!("index/plugin_start.rs");
    for word in ["std::process", "Command::new", "println!", "eprintln!", "log(", ".write(", "fs::write", "create_dir", "remove_file"] {
        assert!(!reader.contains(word), "index/plugin_start.rs holds {word}: Arvid only reads the record");
    }
}
