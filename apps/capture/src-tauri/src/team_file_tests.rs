//! The team file (`team.json`): where the team's meetings are kept and which sign-in app reaches them. It holds no
//! secret. The import reads it as text from the window, refuses one line at a time without echoing what the file
//! holds, shows the storage name and how new meetings start, and saves only on Continue. A file for another storage
//! is a new connection: `since` starts again, so meetings from before it are not sent to the new storage. Wired from
//! `lib.rs` as `#[cfg(test)] mod team_file_tests;`.

use crate::meeting_storage::read_since;
use crate::team::connection::allowed;
use crate::team::file::{admitted, check, parse, preview, save_in, NewMeetings, TeamFile, FILE, MAX_BYTES, STATE_FILE};

const ZERO: &str = "00000000-0000-0000-0000-000000000000";
const MIXED: &str = "ABCDEF01-2222-3333-4444-555555555555";
const HIDDEN: &str = "zz-never-shown-zz";

/// A good file with `extra` added inside `team`, written as Terraform prints it.
fn good(extra: &str) -> String {
    format!(r#"{{"team":{{"account":"acmearvidmeetings","clientId":"{ZERO}","container":"meetings","tenantId":"{ZERO}","vendor":"azure"{extra}}}}}"#)
}

#[test]
fn a_good_file_parses_and_new_meetings_is_private_when_left_out() {
    let f = parse(&good(r#","newMeetings":"team""#)).unwrap();
    assert_eq!(f, TeamFile { account: "acmearvidmeetings".into(), container: "meetings".into(), tenant_id: ZERO.into(), client_id: ZERO.into(), new_meetings: NewMeetings::Team });
    assert_eq!(parse(&good("")).unwrap().new_meetings, NewMeetings::Private, "a hand-written file without it starts meetings as Private");
    assert_eq!(parse(&good(r#","newMeetings":"private""#)).unwrap().new_meetings, NewMeetings::Private);
    let upper = parse(&good("").replace(ZERO, MIXED)).unwrap();
    assert_eq!((upper.tenant_id.as_str(), upper.client_id.as_str()), (MIXED, MIXED), "ids in either case");
    let pretty = format!("{{\n  \"team\": {{\n    \"account\": \"acmearvidmeetings\",\n    \"clientId\": \"{ZERO}\",\n    \"container\": \"meetings\",\n    \"newMeetings\": \"team\",\n    \"tenantId\": \"{ZERO}\",\n    \"vendor\": \"azure\"\n  }}\n}}\n");
    assert_eq!(parse(&pretty).unwrap(), f, "the guide's pretty file and Terraform's one line are the same file");
    let padded = format!("{}{}", good(""), " ".repeat(MAX_BYTES - good("").len()));
    assert_eq!(padded.len(), MAX_BYTES);
    assert!(parse(&padded).is_ok(), "64 KiB exactly is read");
}

#[test]
fn each_refusal_is_one_line_that_never_echoes_a_value() {
    let refused = [
        "not json".to_string(),
        "[]".into(),
        "{}".into(),
        r#"{"team":{}}"#.into(),
        format!(r#"{{"team":7,"{HIDDEN}":1}}"#),
        format!(r#"{{"team":{{"account":"acmearvidmeetings"}},"{HIDDEN}":1}}"#),
        good(&format!(r#","{HIDDEN}":"x""#)),
        good("").replace(r#""vendor":"azure""#, &format!(r#""vendor":"{HIDDEN}""#)),
        good("").replace(r#""vendor":"azure""#, r#""vendor":"Azure""#),
        good("").replace(r#","vendor":"azure""#, ""),
        good("").replace("acmearvidmeetings", &format!("acme.{HIDDEN}")),
        good("").replace("acmearvidmeetings", "Acmearvidmeetings"),
        good("").replace(r#""account":"acmearvidmeetings","#, ""),
        good("").replace(r#""account":"acmearvidmeetings""#, r#""account":7"#),
        good("").replace(r#""container":"meetings""#, &format!(r#""container":"{HIDDEN}.x""#)),
        good("").replace(r#""container":"meetings""#, r#""container":"meetings/x""#),
        good("").replace(&format!(r#""clientId":"{ZERO}""#), &format!(r#""clientId":"{HIDDEN}""#)),
        good("").replace(&format!(r#""tenantId":"{ZERO}""#), &format!(r#""tenantId":"{ZERO}/{HIDDEN}""#)),
        good("").replace(&format!(r#""tenantId":"{ZERO}","#), ""),
        good(&format!(r#","newMeetings":"{HIDDEN}""#)),
        good(r#","newMeetings":"Team""#),
        good(r#","newMeetings":true"#),
        format!("{}{}", good(""), " ".repeat(MAX_BYTES + 1 - good("").len())),
    ];
    for text in &refused {
        let why = parse(text).expect_err(text);
        assert!(why.starts_with("team.json: "), "{why}");
        assert!(!why.contains('\n') && why.len() < 200, "one short line: {why}");
        assert!(!why.contains(HIDDEN) && !why.contains("acme.") && !why.contains(ZERO), "the refusal echoes the file: {why}");
    }
}

#[test]
fn the_confirm_screen_gets_the_storage_name_and_never_the_directory_id() {
    let f = parse(&good(r#","newMeetings":"team""#).replace(ZERO, "abcdef01-2222-3333-4444-555555555555")).unwrap();
    let same = serde_json::to_value(preview(&f, Some(MIXED))).unwrap();
    assert_eq!(same, serde_json::json!({ "storage": "acmearvidmeetings", "newMeetings": "team", "otherDirectory": false }), "the same directory, compared without case");
    let other = serde_json::to_value(preview(&f, Some(ZERO))).unwrap();
    assert_eq!(other["otherDirectory"], true, "a Microsoft AI sign-in in another directory gets the plain line");
    let none = serde_json::to_value(preview(&f, None)).unwrap();
    assert_eq!(none["otherDirectory"], false, "no Microsoft AI sign-in: nothing to compare");
    for v in [&same, &other, &none] {
        let text = v.to_string();
        assert!(!text.to_lowercase().contains("abcdef01") && !text.contains(ZERO), "no directory or app id on screen: {text}");
    }
    let private = parse(&good("")).unwrap();
    assert_eq!(serde_json::to_value(preview(&private, None)).unwrap()["newMeetings"], "private");
}

/// The check takes text and the AI sign-in's directory, and no folder: what the confirm screen shows can never have
/// saved anything. A pasted or clicked link reaches it through `team_link_check`, which holds no write.
#[test]
fn the_check_answers_the_confirm_screen_and_the_link_check_writes_nothing() {
    let text = good(r#","newMeetings":"team""#);
    let shown = serde_json::to_value(check(&text, Some(ZERO)).ok().expect("a good file passes the check")).unwrap();
    assert_eq!(shown, serde_json::to_value(preview(&parse(&text).unwrap(), Some(ZERO))).unwrap());
    let why = check("not json", None).err().expect("a refused file");
    assert!(why.starts_with("team.json: "), "{why}");
    let src = include_str!("team/commands.rs");
    let body = src.split_once("fn team_link_check(").expect("team_link_check lives in team/commands.rs").1;
    let body = body.split_once("\n}\n").expect("the command's body ends at its closing brace").0;
    for write in ["save_in(", "write_one(", "fs::write", "File::create", "OpenOptions"] {
        assert!(!body.contains(write), "team_link_check writes with {write}");
    }
}

/// The window's team commands, in the handler list and in `team/commands.rs`: a link is the one way to connect, so no
/// command reads a team file's text from the window; every other team command stays.
#[test]
fn the_team_commands_are_the_link_s_and_the_connection_s_and_none_reads_a_file_from_the_window() {
    let want = ["team_cancel", "team_disconnect", "team_link_check", "team_link_get", "team_link_take", "team_save", "team_sign_in", "team_status_get"];
    let mut listed: Vec<&str> = include_str!("lib.rs")
        .lines()
        .filter_map(|l| l.trim().strip_prefix("team::commands::"))
        .map(|l| l.trim_end_matches(','))
        .collect();
    listed.sort_unstable();
    assert_eq!(listed, want, "the handler list in lib.rs");
    let mut made: Vec<&str> = include_str!("team/commands.rs")
        .split(concat!("#[tauri::", "command]"))
        .skip(1)
        .map(|c| {
            let f = &c[c.find("fn ").expect("a command is a fn") + 3..];
            &f[..f.find('(').expect("its arguments")]
        })
        .collect();
    made.sort_unstable();
    assert_eq!(made, want, "the commands in team/commands.rs");
}

#[test]
fn the_import_is_refused_in_order_before_anything_is_read() {
    assert_eq!(allowed(false, "main"), Err("off"), "server mode: no team command does anything");
    assert_eq!(allowed(false, "panel"), Err("off"));
    assert_eq!(allowed(true, "panel"), Err("wrong_window"));
    assert_eq!(allowed(true, "detect"), Err("wrong_window"));
    assert_eq!(allowed(true, "Main"), Err("wrong_window"), "the label exactly");
    assert_eq!(allowed(true, "main"), Ok(()));
    let no = |r: Result<(), String>| r.unwrap_err();
    assert_eq!(no(admitted(false, true, true)), "Team meetings are off");
    assert_eq!(no(admitted(true, true, true)), "Stop the meeting first, then connect team storage");
    assert_eq!(no(admitted(true, false, true)), "Disconnect team storage first");
    assert_eq!(admitted(true, false, false), Ok(()));
}

/// Arvid's commands are open to every window. Every command of the team part asks the one admission rule on the
/// first line of its body, so the panel and the card reach none of them and server mode does nothing.
#[test]
fn every_team_command_is_admitted_first() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/src/team");
    let mut seen = 0;
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        let text = std::fs::read_to_string(&p).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        for (i, l) in lines.iter().enumerate() {
            if !l.trim_start().starts_with(concat!("#[tauri::", "command")) {
                continue;
            }
            let open = (i..lines.len()).find(|&j| lines[j].trim_end().ends_with('{')).expect("a command has a body");
            let first = lines.get(open + 1).copied().unwrap_or("");
            assert!(first.contains("allowed("), "{}:{}: the command's first line is {first:?}, not connection::allowed", p.display(), i + 1);
            seen += 1;
        }
    }
    assert!(seen >= 2, "the walk found {seen} commands");
}

#[test]
fn a_new_connection_restarts_since_and_the_same_one_keeps_it() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    std::fs::write(d.join("meeting-storage.json"), "{ \"since\": 100 }\n").unwrap();
    std::fs::write(d.join(STATE_FILE), "{}").unwrap();
    save_in(d, &good(""), 500).unwrap();
    assert_eq!(read_since(d), Some(500), "the first connection starts now, whatever an older setup wrote");
    assert!(!d.join(STATE_FILE).exists(), "a new connection starts with no state");
    assert_eq!(std::fs::read_to_string(d.join(FILE)).unwrap(), good(""), "the text as it was checked");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(d.join(FILE)).unwrap().permissions().mode() & 0o777, 0o600);
    }
    std::fs::write(d.join(STATE_FILE), "{}").unwrap();
    save_in(d, &good(r#","newMeetings":"team""#), 900).unwrap();
    assert_eq!(read_since(d), Some(500), "the same storage: the same connection");
    assert!(d.join(STATE_FILE).exists(), "and its state stays");
    save_in(d, &good("").replace(r#""container":"meetings""#, r#""container":"other-meetings""#), 1200).unwrap();
    assert_eq!(read_since(d), Some(1200), "another container is a new connection");
    save_in(d, &good("").replace("acmearvidmeetings", "acmeothermeetings"), 1500).unwrap();
    assert_eq!(read_since(d), Some(1500), "another account is a new connection");
    assert!(save_in(d, "not json", 2000).is_err());
    assert_eq!(read_since(d), Some(1500), "a refused file changes nothing");
    assert!(std::fs::read_to_string(d.join(FILE)).unwrap().contains("acmeothermeetings"));
    let names: Vec<String> = std::fs::read_dir(d).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(names.iter().all(|n| !n.ends_with(".tmp")), "no temporary file is left: {names:?}");
}

/// A new team file waits while a team sign-in is being read, runs or is signed in, so the saved item never belongs to
/// another storage than the file.
#[test]
fn the_import_waits_for_a_live_team_sign_in() {
    let src = include_str!("team/commands.rs");
    let live = src.split_once("fn team_live(").expect("team_live lives in team/commands.rs").1.split_once("\n}\n").expect("its body ends").0;
    for s in ["Status::Loading", "Status::SigningIn", "Status::SignedIn"] {
        assert!(live.contains(s), "team_live counts {s}");
    }
    let admit = src.split_once("fn admit(").expect("admit lives in team/commands.rs").1.split_once("\n}\n").expect("its body ends").0;
    assert!(admit.contains("team_live(app)"), "the import asks it");
}
