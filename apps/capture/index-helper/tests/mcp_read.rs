//! The door's reading of one meeting: `get_meeting` and `read_meeting` answered from the index
//! alone, the index opened read only for each call and every state of its file answered as a tool error with its own
//! sentence, ids and file names looked up and never joined into a path, and a log of the era, the tool, counts,
//! milliseconds and codes only. The door runs with `TZ=XXX-1` and no `LANG`, `LC_ALL` or `LC_MESSAGES` unless a test
//! sets them.

#[path = "support/process.rs"]
mod process;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "support/door.rs"]
mod door;

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use door::{
    assert_fields, build, built, every_tool, line_text, lines_file, long_summary, meeting, not_found_file,
    not_found_meeting, replace_index, set_meta, set_pragma, sha256, side_file, summaries, tree_hash, Door, ERROR_CODES,
    INDEX_BUSY, INDEX_DAMAGED, INDEX_NEWER, INDEX_OLDER, LEGACY, LINES, LONG_SUMMARIES, MAX_TEXT_BYTES, MODERN,
    NOT_ARVID_INDEX, NO_INDEX, SUMMARIES, TOOLS, UPDATED_MS,
};
use fixtures::{tree, write, ASK, BROKEN, DUAL, HIDDEN, NORWEGIAN};
use process::Helper;

/// The four tools that read the index alone, with arguments that fit the fixture tree.
fn index_tools() -> Vec<(&'static str, Value)> {
    every_tool().into_iter().filter(|(t, _)| *t != "get_picture").collect()
}

/// The names in `dir`, sorted.
fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    v.sort();
    v
}

/// The index folder holds the index, `vectors.sqlite` and at most the two side files a read-only open leaves: a
/// `-shm` and a `-wal` of 0 bytes, readable by this user only like the index itself.
fn assert_only_read(index: &Path) {
    let dir = index.parent().unwrap();
    let allowed = ["meetings.sqlite", "meetings.sqlite-shm", "meetings.sqlite-wal", "vectors.sqlite"];
    for n in names(dir) {
        assert!(allowed.contains(&n.as_str()), "the door left {n} in the index folder");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.join(&n)).unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0, "{n} has the mode {mode:o}: others can read it");
        }
    }
    let wal = side_file(index, "-wal");
    if wal.exists() {
        assert_eq!(fs::metadata(&wal).unwrap().len(), 0, "something was written to the write-ahead log");
    }
}

/// A copy of a settled index in a folder of its own: (the folder, the copy).
fn copy_of(index: &Path) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let copy = dir.path().join("index").join("meetings.sqlite");
    fs::create_dir_all(copy.parent().unwrap()).unwrap();
    fs::copy(index, &copy).unwrap();
    (dir, copy)
}

/// One line of the door's log during a session: an era line, a protocol error's word, or a tool call's counts.
fn log_line_ok(l: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let Some(rest) = l.strip_prefix("arvid-index: mcp ") else { return false };
    if rest == format!("era=legacy version={LEGACY}") || rest == format!("era=modern version={MODERN}") {
        return true;
    }
    if let Some(word) = rest.strip_prefix("error=") {
        return ["parse_error", "invalid_request", "invalid_params", "unknown_method", "request_too_large", "unsupported_version"].contains(&word);
    }
    let parts: Vec<&str> = rest.split(' ').collect();
    parts.len() == 4
        && parts[0].strip_prefix("tool=").is_some_and(|t| TOOLS.contains(&t))
        && parts[1].strip_prefix("result=").is_some_and(|r| r == "ok" || ERROR_CODES.contains(&r))
        && parts[2].strip_prefix("items=").is_some_and(digits)
        && parts[3].strip_prefix("ms=").is_some_and(digits)
}

#[test]
fn get_meeting_gives_its_date_people_files_folder_and_summaries() {
    let f = tree();
    built(&f);
    set_meta(&f.index, "last_read_at", &UPDATED_MS.to_string());
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "get_meeting", json!({"meeting_id": DUAL}));
    let b = a.ok();
    assert_fields("get_meeting", b);
    assert_eq!(b["meeting_id"], DUAL);
    assert_eq!(b["title"], "Weekly with Acme");
    assert_eq!(b["date"], "2026-11-03 15:00");
    assert_eq!(b["length_min"], 31);
    assert_eq!((b["ended"].clone(), b["kind"].clone()), (json!(true), json!("live")));
    assert_eq!((b["topic"].clone(), b["references"].clone()), (Value::Null, Value::Null));
    assert_eq!(b["index_updated"], "2026-11-21 00:30");
    assert_eq!(b["people"], json!([{"name": "Jane Roe", "role": "participant"}, {"name": "John Doe", "role": "participant"}]));
    assert_eq!(b["folder"], f.folder(DUAL).to_str().unwrap());
    assert_eq!(
        b["files"],
        json!([
            {"file": "notes.txt", "source": "notes", "lang": null},
            {"file": "summary_en.txt", "source": "summary", "lang": "en"},
            {"file": "transcript.txt", "source": "transcript", "lang": null},
            {"file": "translated_nb.txt", "source": "translation", "lang": "nb"},
            {"file": "visual.txt", "source": "visual", "lang": null}
        ]),
        "only the files read_meeting reads, in name order"
    );
    assert_eq!((b["photos"].clone(), b["screenshots"].clone()), (json!(1), json!(1)));
    let summary = fs::read_to_string(f.folder(DUAL).join("summary_en.txt")).unwrap();
    assert_eq!(b["summaries"], json!([{"file": "summary_en.txt", "lang": "en", "text": summary}]));
    assert!(b.get("summaries_cut").is_none() && b.get("cut").is_none(), "{b}");
    let a = d.tool(2, "get_meeting", json!({"meeting_id": NORWEGIAN}));
    let n = a.ok();
    assert_eq!(n["date"], "2026-11-12 09:14");
    assert_eq!(n["length_min"], 48);
    assert_eq!((n["topic"].as_str(), n["references"].as_str()), (Some("Pris for neste år"), Some("Tilbud fra oktober")));
    assert_eq!(n["people"][2], json!({"name": "Line Jacobsen", "role": "organizer"}));
    assert_eq!(n["summaries"], json!([{"file": "summary_nb.txt", "lang": "nb", "text": "Møtet handlet om prisen.\n"}]));
    let a = d.tool(3, "get_meeting", json!({"meeting_id": BROKEN}));
    let broken = a.ok();
    assert_eq!((broken["ended"].clone(), broken["length_min"].clone()), (json!(false), Value::Null));
    assert_eq!((broken["people"].clone(), broken["summaries"].clone()), (json!([]), json!([])));
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn both_eras_read_the_same_meeting() {
    let f = tree();
    built(&f);
    let mut d = Door::start(&f.index);
    for (i, (tool, args)) in index_tools().into_iter().enumerate() {
        let legacy = d.tool(2 * i as i64 + 1, tool, args.clone());
        let modern = d.tool_modern(2 * i as i64 + 2, tool, args);
        assert_eq!(modern.result["resultType"], "complete", "{tool}");
        assert!(legacy.result.get("resultType").is_none(), "{tool}");
        assert_eq!(legacy.ok(), modern.ok(), "{tool}");
    }
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn read_meeting_numbers_its_lines_as_search_counts_them() {
    let f = tree();
    built(&f);
    let mut d = Door::start(&f.index);
    let found = d.tool(1, "search_meetings", json!({"query": "trial"}));
    assert_eq!(meeting(found.ok(), DUAL)["hits"][0]["lines"], "4-5");
    let a = d.tool(2, "read_meeting", json!({"meeting_id": DUAL, "file": "transcript.txt", "from_line": 4, "to_line": 5}));
    let b = a.ok();
    assert_fields("read_meeting", b);
    assert_eq!(
        b["lines"],
        json!([
            "4\t[14:00:41] THEM: The pricing sounds fair, but we need the trial to be longer.",
            "5\t[14:01:02] THEM: Can you send the numbers by Friday?"
        ])
    );
    assert_eq!((b["meeting_id"].as_str(), b["title"].as_str(), b["date"].as_str()), (Some(DUAL), Some("Weekly with Acme"), Some("2026-11-03 15:00")));
    assert_eq!((b["file"].as_str(), b["from_line"].as_u64(), b["to_line"].as_u64(), b["total_lines"].as_u64()), (Some("transcript.txt"), Some(4), Some(5), Some(6)));
    assert_eq!(b["next_from_line"], 6, "line 6 follows");
    let a = d.tool(3, "read_meeting", json!({"meeting_id": DUAL, "file": "transcript.txt"}));
    let all = a.ok();
    assert_eq!(all["total_lines"], 6, "the last line has no line break, so it is not a line yet");
    assert_eq!(all["lines"][5], "6\t[14:02:10] YOU: Yes, I will send them tonight.");
    assert!(all.get("next_from_line").is_none(), "{all}");
    let a = d.tool(4, "read_meeting", json!({"meeting_id": DUAL, "file": "notes.txt"}));
    assert_eq!(
        a.ok()["lines"],
        json!(["1\t[14:10:00] The price of the thing went up.", "2\t[14:11:00] Send the contract to Jane.", "3\t[14:12:00] The prime minister was mentioned."]),
        "no \\r is kept"
    );
    let a = d.tool(5, "read_meeting", json!({"meeting_id": NORWEGIAN, "file": "transcript.txt", "from_line": 5, "to_line": 8}));
    assert_eq!(a.ok()["lines"][2], "7\t[09:15:02] Kari ringer Sørensen i morgen.");
    let a = d.tool(6, "read_meeting", json!({"meeting_id": NORWEGIAN, "file": "transcript.txt", "to_line": 1}));
    assert_eq!(a.ok()["lines"], json!(["1\t# Meeting: Kundemøte Fjordlys"]));
    let a = d.tool(7, "read_meeting", json!({"meeting_id": DUAL, "file": "visual.txt"}));
    assert_eq!(a.ok()["lines"][0], "1\t[14:05:00] photo_01.png: Slide: Pricing tiers ¶ Basic 49 ¶ Pro 99");
    for (i, file) in ["summary_en.txt", "translated_nb.txt"].into_iter().enumerate() {
        assert!(!d.tool(10 + i as i64, "read_meeting", json!({"meeting_id": DUAL, "file": file})).is_error, "{file}");
    }
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn the_read_window_is_200_lines_and_at_most_400() {
    let f = lines_file(1000, 30);
    built(&f);
    let mut d = Door::start(&f.index);
    let window = |d: &mut Door, id: i64, args: Value| -> (u64, u64, Option<u64>, Vec<String>) {
        let mut a = json!({"meeting_id": LINES, "file": "notes.txt"});
        for (k, v) in args.as_object().unwrap() {
            a[k] = v.clone();
        }
        let answer = d.tool(id, "read_meeting", a);
        let b = answer.ok();
        assert_eq!(b["total_lines"], 1000);
        let lines: Vec<String> = b["lines"].as_array().unwrap().iter().map(|l| l.as_str().unwrap().to_string()).collect();
        (b["from_line"].as_u64().unwrap(), b["to_line"].as_u64().unwrap(), b["next_from_line"].as_u64(), lines)
    };
    let (from, to, next, lines) = window(&mut d, 1, json!({}));
    assert_eq!((from, to, next, lines.len()), (1, 200, Some(201), 200), "200 lines when to_line is left out");
    assert_eq!(lines[0], format!("1\t{}", line_text(1, 30)));
    assert_eq!(lines[199], format!("200\t{}", line_text(200, 30)));
    let (from, to, next, lines) = window(&mut d, 2, json!({"from_line": 201, "to_line": 600}));
    assert_eq!((from, to, next, lines.len()), (201, 600, Some(601), 400));
    assert_eq!(lines[399], format!("600\t{}", line_text(600, 30)));
    let (_, to, next, lines) = window(&mut d, 3, json!({"from_line": 1, "to_line": 1000}));
    assert_eq!((to, next, lines.len()), (400, Some(401), 400), "never more than 400 lines");
    let (_, to, next, lines) = window(&mut d, 4, json!({"from_line": 950}));
    assert_eq!((to, next, lines.len()), (1000, None, 51), "the file ends at line 1000");
    let (_, to, next, lines) = window(&mut d, 5, json!({"from_line": 990, "to_line": 5000}));
    assert_eq!((to, next, lines.len()), (1000, None, 11));
    let (_, to, next, lines) = window(&mut d, 6, json!({"from_line": 1000, "to_line": 1000}));
    assert_eq!((to, next, lines), (1000, None, vec![format!("1000\t{}", line_text(1000, 30))]));
    let (_, to, next, _) = window(&mut d, 7, json!({"from_line": 10, "to_line": 12}));
    assert_eq!((to, next), (12, Some(13)), "next_from_line whenever a line follows");
    for (i, (args, field)) in [
        (json!({"from_line": 1001}), "from_line"),
        (json!({"from_line": 0}), "from_line"),
        (json!({"from_line": "3"}), "from_line"),
        (json!({"from_line": 1.5}), "from_line"),
        (json!({"from_line": 10, "to_line": 9}), "to_line"),
        (json!({"to_line": 0}), "to_line"),
    ]
    .into_iter()
    .enumerate()
    {
        let mut a = json!({"meeting_id": LINES, "file": "notes.txt"});
        for (k, v) in args.as_object().unwrap() {
            a[k] = v.clone();
        }
        d.tool(20 + i as i64, "read_meeting", a).invalid(field);
    }
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn a_read_stops_under_20000_bytes_at_a_whole_line() {
    let f = lines_file(300, 150);
    built(&f);
    let mut d = Door::start(&f.index);
    let first = d.tool(1, "read_meeting", json!({"meeting_id": LINES, "file": "notes.txt"}));
    assert!(first.text_bytes <= MAX_TEXT_BYTES, "{} bytes", first.text_bytes);
    assert!(first.text_bytes > MAX_TEXT_BYTES - 200, "stopped {} bytes early: one more line of about 160 bytes would fit", MAX_TEXT_BYTES - first.text_bytes);
    let sent = first.ok()["lines"].as_array().unwrap().len() as u64;
    assert!(sent > 100 && sent < 200, "{sent} lines");
    assert_eq!(first.ok()["to_line"], sent);
    assert_eq!(first.ok()["next_from_line"], sent + 1);
    let mut all: Vec<String> = first.ok()["lines"].as_array().unwrap().iter().map(|l| l.as_str().unwrap().to_string()).collect();
    let mut next = sent + 1;
    for id in 2..10 {
        let page = d.tool(id, "read_meeting", json!({"meeting_id": LINES, "file": "notes.txt", "from_line": next}));
        assert!(page.text_bytes <= MAX_TEXT_BYTES, "{} bytes", page.text_bytes);
        all.extend(page.ok()["lines"].as_array().unwrap().iter().map(|l| l.as_str().unwrap().to_string()));
        match page.ok()["next_from_line"].as_u64() {
            Some(n) => next = n,
            None => break,
        }
    }
    let want: Vec<String> = (1..=300).map(|i| format!("{i}\t{}", line_text(i, 150))).collect();
    assert_eq!(all, want, "every line once, whole, in order");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn summaries_follow_the_language_then_english_and_stop_at_8000_characters() {
    let f = summaries();
    built(&f);
    let order = |env: &[(&str, &str)], id: &str| -> Value {
        let env: Vec<(&str, Option<&OsStr>)> = env.iter().map(|(k, v)| (*k, Some(OsStr::new(*v)))).collect();
        let mut d = Door::spawn(&[OsStr::new("mcp"), OsStr::new("--index"), f.index.as_os_str()], &env);
        let a = d.tool(1, "get_meeting", json!({"meeting_id": id}));
        let b = a.ok().clone();
        assert_eq!(d.finish(), Some(0));
        b
    };
    let files = |b: &Value| -> Vec<String> { b["summaries"].as_array().unwrap().iter().map(|s| s["file"].as_str().unwrap().to_string()).collect() };
    let (en, de, nb) = ("summary_en.txt", "summary_de.txt", "summary_nb.txt");
    let cases: [(&[(&str, &str)], [&str; 3]); 5] = [
        (&[], [en, de, nb]),
        (&[("LANG", "nb_NO.UTF-8")], [nb, en, de]),
        (&[("LANG", "nb_NO.UTF-8"), ("LC_MESSAGES", "de_DE.UTF-8")], [de, en, nb]),
        (&[("LANG", "nb_NO.UTF-8"), ("LC_MESSAGES", "de_DE.UTF-8"), ("LC_ALL", "en_GB.UTF-8")], [en, de, nb]),
        (&[("LANG", "C")], [en, de, nb]),
    ];
    for (env, want) in cases {
        let b = order(env, SUMMARIES);
        assert_eq!(files(&b), want, "{env:?}");
        assert!(b.get("summaries_cut").is_none(), "{env:?}");
    }
    let b = order(&[], SUMMARIES);
    assert_eq!(b["summaries"][0], json!({"file": "summary_en.txt", "lang": "en", "text": "Summary.\n"}));
    let thirty = |c: char| -> String { long_summary(c).lines().take(30).map(|l| format!("{l}\n")).collect() };
    let b = order(&[], LONG_SUMMARIES);
    assert_eq!(files(&b), ["summary_en.txt", "summary_nb.txt"]);
    assert_eq!(b["summaries"][0]["text"], long_summary('e'), "the first summary whole");
    assert_eq!(b["summaries"][1]["text"], thirty('n'), "the second cut at a whole line: 5,000 + 3,000 characters");
    assert_eq!(b["summaries_cut"], true);
    assert!(b["files"].as_array().unwrap().iter().any(|x| x["file"] == "summary_nb.txt"), "the cut summary can still be read whole");
    let b = order(&[("LANG", "nb_NO.UTF-8")], LONG_SUMMARIES);
    assert_eq!(files(&b), ["summary_nb.txt", "summary_en.txt"]);
    assert_eq!(b["summaries"][0]["text"], long_summary('n'));
    assert_eq!(b["summaries"][1]["text"], thirty('e'));
    assert_eq!(b["summaries_cut"], true);
}

#[test]
fn ids_and_file_names_are_looked_up_never_paths() {
    let f = tree();
    built(&f);
    let mut d = Door::start(&f.index);
    let mut id = 0;
    let dual_upper = DUAL.to_uppercase();
    let dual_up = format!("../{DUAL}");
    let dual_down = format!("{DUAL}/..");
    for bad in ["nope", dual_up.as_str(), dual_down.as_str(), dual_upper.as_str(), "/etc", ".", "..", ASK, HIDDEN] {
        id += 1;
        d.tool(id, "get_meeting", json!({"meeting_id": bad})).failed("not_found", &not_found_meeting(bad));
        id += 1;
        d.tool(id, "read_meeting", json!({"meeting_id": bad, "file": "transcript.txt"})).failed("not_found", &not_found_meeting(bad));
    }
    let absolute = f.folder(DUAL).join("transcript.txt");
    let other = format!("../{NORWEGIAN}/transcript.txt");
    for bad in [
        "meeting.json",
        "assist.txt",
        "sync.json",
        "storage-sync.json",
        "audio_them.mp3",
        "photo_02.jpg",
        "transcript.txt/../notes.txt",
        "./transcript.txt",
        "TRANSCRIPT.TXT",
        "summary_nb.txt",
        "/etc/hosts",
        other.as_str(),
        absolute.to_str().unwrap(),
    ] {
        id += 1;
        d.tool(id, "read_meeting", json!({"meeting_id": DUAL, "file": bad})).failed("not_found", &not_found_file(bad));
    }
    let long = "x".repeat(256);
    for (args, field) in [
        (json!({"meeting_id": ""}), "meeting_id"),
        (json!({}), "meeting_id"),
        (json!({"meeting_id": 7}), "meeting_id"),
        (json!({"meeting_id": long}), "meeting_id"),
        (json!({"meeting_id": DUAL, "file": "notes.txt"}), "file"),
    ] {
        id += 1;
        d.tool(id, "get_meeting", args).invalid(field);
    }
    for (args, field) in [
        (json!({"meeting_id": DUAL}), "file"),
        (json!({"meeting_id": DUAL, "file": ""}), "file"),
        (json!({"meeting_id": DUAL, "file": ["notes.txt"]}), "file"),
        (json!({"file": "notes.txt"}), "meeting_id"),
    ] {
        id += 1;
        d.tool(id, "read_meeting", args).invalid(field);
    }
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn a_missing_index_answers_no_index_and_makes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let index = dir.path().join("index").join("meetings.sqlite");
    let mut d = Door::start(&index);
    for (i, (tool, args)) in every_tool().into_iter().enumerate() {
        d.tool(i as i64 + 1, tool, args).failed("no_index", NO_INDEX);
    }
    assert!(!index.parent().unwrap().exists(), "the door made the index folder");
    fs::create_dir(index.parent().unwrap()).unwrap();
    for (i, (tool, args)) in every_tool().into_iter().enumerate() {
        d.tool(i as i64 + 10, tool, args).failed("no_index", NO_INDEX);
    }
    assert_eq!(d.finish(), Some(0));
    assert!(names(index.parent().unwrap()).is_empty(), "the door made a file in the index folder");
    assert_eq!(names(dir.path()), ["index"]);
}

#[test]
fn other_files_answer_their_own_sentence() {
    let f = tree();
    built(&f);
    type Change = fn(&Path);
    let cases: [(&str, Change, &str, &str); 7] = [
        ("version 0", |p| set_pragma(p, "user_version", 0), "index_older", INDEX_OLDER),
        ("version 3", |p| set_pragma(p, "user_version", 3), "index_older", INDEX_OLDER),
        ("version 5", |p| set_pragma(p, "user_version", 5), "index_newer", INDEX_NEWER),
        ("no application id", |p| set_pragma(p, "application_id", 0), "not_arvid_index", NOT_ARVID_INDEX),
        ("another application id", |p| set_pragma(p, "application_id", 0x4152_5650), "not_arvid_index", NOT_ARVID_INDEX),
        ("a text file", |p| replace_index(p, "only words, not a database\n".repeat(200).as_bytes()), "not_arvid_index", NOT_ARVID_INDEX),
        ("0 bytes", |p| replace_index(p, b""), "index_busy", INDEX_BUSY),
    ];
    for (what, change, code, sentence) in cases {
        let (_dir, index) = copy_of(&f.index);
        change(&index);
        let before = sha256(&index);
        let mut d = Door::start(&index);
        for (i, (tool, args)) in index_tools().into_iter().enumerate() {
            let a = d.tool(i as i64 + 1, tool, args);
            assert!(a.is_error, "{what}: {tool} answered {}", a.body);
            a.failed(code, sentence);
        }
        assert_eq!(d.result(9, "ping", json!({})), json!({}), "{what}: the door goes on");
        assert_eq!(d.finish(), Some(0), "{what}");
        assert_eq!(sha256(&index), before, "{what}: the door changed the file");
        assert_only_read(&index);
    }
}

#[test]
fn a_damaged_index_answers_index_damaged() {
    let f = tree();
    built(&f);
    let bytes = fs::read(&f.index).unwrap();
    let page = usize::from(u16::from_be_bytes([bytes[16], bytes[17]]));
    assert!(bytes.len() > 4 * page, "the fixture index has more than four pages");
    let mut overwritten = bytes.clone();
    for b in overwritten[page..].iter_mut() {
        *b = 0xA5;
    }
    for (what, damaged) in [("every page after the first overwritten", overwritten), ("cut to two pages", bytes[..2 * page].to_vec())] {
        let (_dir, index) = copy_of(&f.index);
        replace_index(&index, &damaged);
        let before = sha256(&index);
        let mut d = Door::start(&index);
        for (i, (tool, args)) in index_tools().into_iter().enumerate() {
            d.tool(i as i64 + 1, tool, args).failed("index_damaged", INDEX_DAMAGED);
        }
        assert_eq!(d.result(9, "ping", json!({})), json!({}), "{what}: the door goes on");
        assert_eq!(d.finish(), Some(0), "{what}");
        assert_eq!(sha256(&index), before, "{what}: the door changed the file");
    }
}

#[test]
fn a_locked_index_answers_index_busy() {
    let f = tree();
    built(&f);
    let mut d = Door::start(&f.index);
    assert_eq!(d.tool(1, "list_meetings", json!({})).ok()["total"], 7);
    let w = rusqlite::Connection::open(&f.index).unwrap();
    w.execute_batch("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; UPDATE meta SET value = value WHERE key = 'events';").unwrap();
    let t = Instant::now();
    d.tool(2, "list_meetings", json!({})).failed("index_busy", INDEX_BUSY);
    let waited = t.elapsed();
    assert!(waited >= Duration::from_millis(1500), "the door gave up after {waited:?}, before its 2,000 ms wait");
    w.execute_batch("ROLLBACK").unwrap();
    drop(w);
    assert_eq!(d.tool(3, "list_meetings", json!({})).ok()["total"], 7, "the door reads again once Arvid lets go");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn a_read_while_arvid_scans_is_answered() {
    let f = tree();
    built(&f);
    let mut d = Door::start(&f.index);
    let w = rusqlite::Connection::open(&f.index).unwrap();
    w.execute_batch("BEGIN IMMEDIATE; DELETE FROM people; UPDATE meetings SET title = 'Halvveis';").unwrap();
    let t = Instant::now();
    let a = d.tool(1, "list_meetings", json!({}));
    assert!(t.elapsed() < Duration::from_millis(1500), "the door waited for the writer: {:?}", t.elapsed());
    assert_eq!(meeting(a.ok(), DUAL)["title"], "Weekly with Acme", "the door reads what was committed");
    let a = d.tool(2, "get_meeting", json!({"meeting_id": DUAL}));
    assert_eq!(a.ok()["people"].as_array().unwrap().len(), 2);
    w.execute_batch("ROLLBACK").unwrap();
    drop(w);
    let new = f.folder("nytt-mote_2026-11-30_100000");
    write(&new, "meeting.json", r#"{"schemaVersion":2,"name":"Nytt møte","startedAt":"2026-11-30T09:00:00.000Z"}"#);
    write(&new, "transcript.txt", "[10:00:01] Nytt.\n");
    let mut h = Helper::start(&f.events, &f.index);
    h.result(1, "scan", json!({}));
    assert_eq!(h.finish(), Some(0), "Arvid's scan ended badly while the door ran: {}", h.stderr());
    let a = d.tool(3, "list_meetings", json!({}));
    assert_eq!(a.ok()["total"], 8, "the next call reads what the scan wrote");
    assert_eq!(meeting(a.ok(), "nytt-mote_2026-11-30_100000")["date"], "2026-11-30 10:00");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn each_call_opens_the_index_anew() {
    let f = tree();
    built(&f);
    let g = door::dated();
    built(&g);
    let mut d = Door::start(&f.index);
    assert_eq!(d.tool(1, "list_meetings", json!({})).ok()["total"], 7);
    let next = f.index.with_file_name("next.sqlite");
    fs::copy(&g.index, &next).unwrap();
    for suffix in ["-wal", "-shm"] {
        let p = side_file(&f.index, suffix);
        if p.exists() {
            fs::remove_file(&p).unwrap();
        }
    }
    fs::rename(&next, &f.index).unwrap();
    assert_eq!(d.tool(2, "list_meetings", json!({})).ok()["total"], 3, "a new file in the old one's place is read");
    assert_eq!(d.tool(3, "get_meeting", json!({"meeting_id": door::NEW})).ok()["date"], "2026-11-24 10:00");
    for suffix in ["", "-wal", "-shm"] {
        let p = side_file(&f.index, suffix);
        if p.exists() {
            fs::remove_file(&p).unwrap();
        }
    }
    d.tool(4, "list_meetings", json!({})).failed("no_index", NO_INDEX);
    fs::copy(&g.index, &f.index).unwrap();
    assert_eq!(d.tool(5, "list_meetings", json!({})).ok()["total"], 3, "and found again");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn the_door_changes_nothing_in_the_index_folder() {
    let f = tree();
    built(&f);
    let vectors = f.index.with_file_name("vectors.sqlite");
    let (index_before, vectors_before, events_before) = (sha256(&f.index), sha256(&vectors), tree_hash(&f.events));
    let mut d = Door::start(&f.index);
    for round in 0..2 {
        for (i, (tool, args)) in index_tools().into_iter().enumerate() {
            let id = round * 10 + i as i64 + 1;
            let a = if round == 0 { d.tool(id, tool, args) } else { d.tool_modern(id, tool, args) };
            assert!(!a.is_error, "{tool}: {}", a.body);
        }
    }
    d.tool(30, "get_meeting", json!({"meeting_id": "nope"})).failed("not_found", &not_found_meeting("nope"));
    assert_eq!(d.finish(), Some(0));
    assert_eq!(sha256(&f.index), index_before, "the index changed");
    assert_eq!(sha256(&vectors), vectors_before, "vectors.sqlite changed");
    assert_eq!(tree_hash(&f.events), events_before, "the meeting folders changed");
    assert_only_read(&f.index);
}

#[test]
fn no_home_answers_no_index() {
    let mcp = [OsStr::new("mcp")];
    let mut d = Door::spawn(&mcp, &[("HOME", None), ("LOCALAPPDATA", None)]);
    for (i, (tool, args)) in index_tools().into_iter().enumerate() {
        d.tool(i as i64 + 1, tool, args).failed("no_index", NO_INDEX);
    }
    assert_eq!(d.finish(), Some(0));
    let mut d = Door::spawn(&mcp, &[("HOME", Some(OsStr::new("relative/home"))), ("LOCALAPPDATA", Some(OsStr::new("relative")))]);
    d.tool(1, "list_meetings", json!({})).failed("no_index", NO_INDEX);
    assert_eq!(d.finish(), Some(0));
    let home = tempfile::tempdir().unwrap();
    let mut d = Door::spawn(&mcp, &[("HOME", Some(home.path().as_os_str())), ("LOCALAPPDATA", Some(home.path().as_os_str()))]);
    d.tool(1, "list_meetings", json!({})).failed("no_index", NO_INDEX);
    assert_eq!(d.finish(), Some(0));
    assert!(names(home.path()).is_empty(), "the door made something in the home folder");
    #[cfg(any(target_os = "macos", windows))]
    {
        let f = tree();
        #[cfg(target_os = "macos")]
        let (var, index) = ("HOME", home.path().join("Library").join("Application Support").join(arvid_index::mcp::APP_ID).join("index").join("meetings.sqlite"));
        #[cfg(windows)]
        let (var, index) = ("LOCALAPPDATA", home.path().join(arvid_index::mcp::APP_ID).join("index").join("meetings.sqlite"));
        build(&f.events, &index);
        let mut d = Door::spawn(&mcp, &[(var, Some(home.path().as_os_str()))]);
        assert_eq!(d.tool(1, "list_meetings", json!({})).ok()["total"], 7, "without --index the door reads the index Arvid writes");
        assert_eq!(d.finish(), Some(0));
    }
}

#[test]
fn the_log_carries_era_tool_counts_and_codes_only() {
    let f = tree();
    built(&f);
    let mut d = Door::start(&f.index);
    assert!(!d.tool(1, "list_meetings", json!({})).is_error);
    assert!(!d.tool(2, "search_meetings", json!({"query": "trial"})).is_error);
    assert!(!d.tool(3, "get_meeting", json!({"meeting_id": DUAL})).is_error);
    assert!(!d.tool(4, "read_meeting", json!({"meeting_id": DUAL, "file": "transcript.txt"})).is_error);
    d.tool(5, "get_meeting", json!({"meeting_id": "nope"})).failed("not_found", &not_found_meeting("nope"));
    d.tool(6, "read_meeting", json!({"meeting_id": DUAL, "file": "meeting.json"})).failed("not_found", &not_found_file("meeting.json"));
    d.tool(7, "search_meetings", json!({"query": "pris", "order": "Jane"})).invalid("order");
    assert!(!d.tool_modern(8, "get_meeting", json!({"meeting_id": NORWEGIAN})).is_error);
    d.send("{");
    assert_eq!(d.next_line()["error"]["code"], -32700);
    assert_eq!(d.finish(), Some(0));
    let log = d.stderr();
    let lines: Vec<&str> = log.lines().collect();
    for l in &lines {
        assert!(log_line_ok(l), "a log line of another form: {l:?}");
    }
    let tools: Vec<&str> = lines.iter().filter(|l| l.contains(" tool=")).map(|l| l.rsplit_once(" ms=").unwrap().0).collect();
    assert_eq!(
        tools,
        [
            "arvid-index: mcp tool=list_meetings result=ok items=7",
            "arvid-index: mcp tool=search_meetings result=ok items=1",
            "arvid-index: mcp tool=get_meeting result=ok items=1",
            "arvid-index: mcp tool=read_meeting result=ok items=6",
            "arvid-index: mcp tool=get_meeting result=not_found items=0",
            "arvid-index: mcp tool=read_meeting result=not_found items=0",
            "arvid-index: mcp tool=search_meetings result=invalid_arguments items=0",
            "arvid-index: mcp tool=get_meeting result=ok items=1",
        ]
    );
    assert!(lines.contains(&"arvid-index: mcp error=parse_error"), "{log}");
    let events = f.events.to_string_lossy().into_owned();
    let index = f.index.to_string_lossy().into_owned();
    for word in [DUAL, NORWEGIAN, "Weekly", "Acme", "Kundemøte", "Jane", "Sørensen", "trial", "pris", "nope", "meeting.json", "transcript.txt", "summary", "Slide", events.as_str(), index.as_str()] {
        assert!(!log.contains(word), "the log names {word:?}: {log}");
    }
}

#[test]
fn get_meeting_stays_within_20000_bytes_whatever_the_script_of_its_summaries() {
    let f = fixtures::empty();
    let id = "kinesisk-sammendrag_2026-01-09_100000";
    let folder = f.folder(id);
    write(&folder, "meeting.json", r#"{"schemaVersion":2,"name":"Kinesisk sammendrag","startedAt":"2026-01-09T09:00:00.000Z"}"#);
    // 74 lines of 107 characters, 7,918 together: within 8,000 characters, but 23,162 bytes in UTF-8.
    let summary: String = (0..74).map(|i| format!("{i:02} {}\n", "会".repeat(103))).collect();
    write(&folder, "summary_zh.txt", &summary);
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "get_meeting", json!({"meeting_id": id}));
    let b = a.ok();
    assert!(a.text_bytes <= MAX_TEXT_BYTES, "get_meeting sent {} bytes of text", a.text_bytes);
    assert_eq!(b["summaries_cut"], true, "{}", a.text_bytes);
    let text = b["summaries"][0]["text"].as_str().unwrap();
    assert!(!text.is_empty() && summary.starts_with(text) && text.ends_with('\n'), "the summary is cut at a whole line");
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn get_meeting_and_read_meeting_answers_hold_exactly_their_fields() {
    use std::collections::BTreeSet;
    let f = tree();
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "get_meeting", json!({"meeting_id": DUAL}));
    let b = a.ok();
    assert_eq!(
        door::key_set(b),
        BTreeSet::from([
            "index_updated", "unreadable_meetings", "meeting_id", "title", "date", "length_min", "ended", "kind", "topic",
            "references", "people", "folder", "files", "photos", "screenshots", "summaries", "pictures",
        ])
    );
    assert_eq!(door::key_set(&b["people"][0]), BTreeSet::from(["name", "role"]));
    assert_eq!(door::key_set(&b["files"][0]), BTreeSet::from(["file", "source", "lang"]));
    assert_eq!(door::key_set(&b["summaries"][0]), BTreeSet::from(["file", "lang", "text"]));
    assert_eq!(door::key_set(&b["pictures"][0]), BTreeSet::from(["file", "kind", "description", "bytes"]));
    let a = d.tool(2, "read_meeting", json!({"meeting_id": DUAL, "file": "transcript.txt", "to_line": 2}));
    assert_eq!(
        door::key_set(a.ok()),
        BTreeSet::from([
            "meeting_id", "title", "date", "file", "source", "from_line", "to_line", "total_lines", "lines", "next_from_line",
        ])
    );
    assert_eq!(d.finish(), Some(0));
}

#[test]
fn a_summary_without_a_final_line_break_is_read_found_and_counted_as_one_line() {
    let sentence = "Dette var en meget kort optagelse uden reelt indhold, hvor der blot blev talt til tre.";
    let id = "kort_2026-01-08_100000";
    let f = fixtures::empty();
    write(&f.folder(id), "meeting.json", r#"{"schemaVersion":2,"name":"Kort","startedAt":"2026-01-08T09:00:00.000Z"}"#);
    write(&f.folder(id), "summary_da.txt", sentence);
    built(&f);
    let mut d = Door::start(&f.index);
    let a = d.tool(1, "get_meeting", json!({"meeting_id": id}));
    assert_eq!(a.ok()["summaries"][0]["text"], format!("{sentence}\n"));
    let a = d.tool(2, "read_meeting", json!({"meeting_id": id, "file": "summary_da.txt"}));
    assert_eq!(a.ok()["total_lines"], 1);
    assert_eq!(a.ok()["lines"], json!([format!("1\t{sentence}")]));
    let a = d.tool(3, "search_meetings", json!({"query": "optagelse"}));
    assert_eq!(meeting(a.ok(), id)["hits"][0]["lines"], "1");
}
