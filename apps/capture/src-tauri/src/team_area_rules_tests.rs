//! The fetch's rules, as pure functions: which listed names may become files on this computer, how a listing becomes
//! the complete folders of colleagues, what a colleague's marker may say, and which folders fit. Any member can write
//! any name and any marker, so each rule is tried with hostile input. Made-up names only. Wired from `lib.rs` as
//! `#[cfg(test)] mod team_area_rules_tests;`.

use std::collections::BTreeSet;

use crate::meeting_storage::list::Listed;
use crate::team_area::caps::{keep, to_read, Candidate, Limits, LIMITS, MAX_AREA_BYTES, MAX_FOLDERS, MAX_FOLDER_BYTES, MAX_LIST_PAGES, MAX_READS};
use crate::team_area::listing::fold;
use crate::team_area::marker::{clean_name, pictures_of, read_theirs, Kept, Theirs, KEPT_FILE, MAX_MARKER_BYTES, MAX_NAME_CHARS, MAX_PICTURES};
use crate::team_area::names::{split, want, Want, MAX_TEXT_BYTES};

const KARI: &str = "kari@example.com";
const OLA: &str = "ola@example.com";
const ME: &str = "nina@example.com";
const F: &str = "hinge-review_2026-11-20_101500";
const G: &str = "standup_2026-11-21_090000";

fn blob(name: &str) -> Listed {
    Listed { name: name.to_string(), md5: Some("bWQ1".into()), len: Some(6) }
}

/// A folder as the uploader leaves it: its files, then its marker.
fn meeting(who: &str, folder: &str, files: &[&str]) -> Vec<Listed> {
    let mut v: Vec<Listed> = files.iter().map(|f| blob(&format!("{who}/{folder}/{f}"))).collect();
    v.push(blob(&format!("{who}/{folder}/storage-sync.json")));
    v
}

fn me() -> Vec<String> {
    vec![ME.to_string()]
}

fn keys(v: &[(&str, &str)]) -> BTreeSet<(String, String)> {
    v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
}

#[test]
fn only_the_record_s_text_names_are_taken_and_never_sound() {
    assert_eq!(MAX_TEXT_BYTES, 16 * 1024 * 1024);
    for name in ["meeting.json", "transcript.txt", "notes.txt", "visual.txt", "summary_en.txt", "summary_nb-NO.txt"] {
        assert_eq!(want(name), Want::Take { cap: MAX_TEXT_BYTES }, "{name}");
    }
    for name in ["photo_01.jpg", "photo_0001.png"] {
        assert_eq!(want(name), Want::PassOver, "{name}: a colleague's pictures stay in the storage");
    }
    for name in [
        "audio_you.mp3", "audio_01.m4a", "assist.txt", "assistant-notes.txt", "storage-sync.json", "team-copy.json", ".fetched.json",
        "summary_EN.txt", "summary_english.txt", "photo_1.jpg", "photo_01.gif", "meeting.json.tmp", ".thumbnails", "transcript.TXT",
        "Meeting.json", "",
    ] {
        assert_eq!(want(name), Want::Skip, "{name:?}");
    }
}

#[test]
fn a_name_is_three_segments_each_passing_the_name_rule() {
    assert_eq!(split(&format!("{KARI}/{F}/notes.txt")), Some([KARI, F, "notes.txt"]));
    let guest = "ola_example.org#EXT#@acme.onmicrosoft.com/Kari's kickoff (2)/notes.txt";
    assert_eq!(split(guest), Some(["ola_example.org#EXT#@acme.onmicrosoft.com", "Kari's kickoff (2)", "notes.txt"]));
    let long = "x".repeat(120);
    assert_eq!(split(&format!("{KARI}/{long}/notes.txt")).map(|s| s[1].len()), Some(120), "120 bytes is the most a segment holds");
    let bad = [
        format!("{KARI}/{F}"),
        format!("{KARI}/{F}/x/notes.txt"),
        format!("{KARI}/{F}/"),
        format!("{KARI}//notes.txt"),
        format!("/{F}/notes.txt"),
        format!("{KARI}/../notes.txt"),
        format!("../{F}/notes.txt"),
        format!("{KARI}/./notes.txt"),
        format!("{KARI}/CON/notes.txt"),
        format!("{KARI}/con.txt/notes.txt"),
        format!("{KARI}/LPT9/notes.txt"),
        format!("{KARI}/name./notes.txt"),
        format!("{KARI}/ name/notes.txt"),
        format!("{KARI}/a\u{7}b/notes.txt"),
        format!("{KARI}/a\\b/notes.txt"),
        format!("{KARI}/a:b/notes.txt"),
        format!("{KARI}/{}/notes.txt", "x".repeat(121)),
        format!("{KARI}/{}/notes.txt", "ø".repeat(61)),
    ];
    for name in &bad {
        assert_eq!(split(name), None, "{name:?}");
    }
}

#[test]
fn a_listing_becomes_the_complete_folders_of_colleagues() {
    let mut blobs = meeting(KARI, F, &["meeting.json", "notes.txt", "transcript.txt"]);
    blobs.extend(meeting(OLA, G, &["meeting.json"]));
    // Still being sent: no marker yet.
    blobs.push(blob(&format!("{OLA}/half_2026-11-22_090000/meeting.json")));
    let seen = fold(&blobs, 0, &me());
    let names: Vec<(&str, &str)> = seen.folders.iter().map(|f| (f.email.as_str(), f.name.as_str())).collect();
    assert_eq!(names, [(KARI, F), (OLA, G)]);
    assert_eq!((seen.listed, seen.skipped), (7, 0), "a folder still being sent is not there yet, and is not counted");
    let kari = &seen.folders[0];
    assert_eq!(kari.files.keys().map(String::as_str).collect::<Vec<_>>(), ["meeting.json", "notes.txt", "transcript.txt"]);
    assert_eq!(kari.files["notes.txt"], blob(&format!("{KARI}/{F}/notes.txt")));
    assert_eq!((kari.marker_md5.as_deref(), kari.marker_len), (Some("bWQ1"), Some(6)));
    assert_eq!(kari.listed_email, KARI);
    assert!(fold(&[], 0, &me()).folders.is_empty());
}

#[test]
fn the_person_s_own_folder_is_never_taken_under_any_case_or_earlier_name() {
    let mut blobs = meeting(ME, F, &["meeting.json"]);
    blobs.extend(meeting("Nina@Example.com", G, &["meeting.json"]));
    blobs.extend(meeting("nina.old@example.com", "older_2026-10-01_090000", &["meeting.json"]));
    blobs.extend(meeting(KARI, F, &["meeting.json"]));
    let seen = fold(&blobs, 0, &[ME.to_string(), "Nina.Old@example.com".to_string()]);
    assert_eq!(seen.folders.iter().map(|f| f.email.as_str()).collect::<Vec<_>>(), [KARI]);
    assert_eq!(seen.skipped, 0, "the person's own meetings are in their own folder on this computer, not skipped");
}

#[test]
fn case_twins_in_either_segment_are_both_skipped_and_counted() {
    let mut blobs = meeting(KARI, F, &["meeting.json"]);
    // The same folder under the email spelled otherwise: a Mac or Windows disk cannot hold both.
    blobs.extend(meeting("Kari@Example.com", F, &["meeting.json"]));
    // Two folders that differ only by case.
    blobs.extend(meeting(OLA, "Weekly_2026-11-21_090000", &["meeting.json"]));
    blobs.extend(meeting(OLA, "weekly_2026-11-21_090000", &["meeting.json"]));
    // No twin: kept, under the email in lower case, and asked for as the storage spells it.
    blobs.extend(meeting("Kari@Example.com", "solo_2026-11-23_090000", &["meeting.json"]));
    let seen = fold(&blobs, 0, &me());
    let names: Vec<(&str, &str, &str)> = seen.folders.iter().map(|f| (f.email.as_str(), f.listed_email.as_str(), f.name.as_str())).collect();
    assert_eq!(names, [(KARI, "Kari@Example.com", "solo_2026-11-23_090000")]);
    assert_eq!(seen.skipped, 4, "each of the four twin folders counts once");
}

#[test]
fn hostile_names_are_skipped_and_counted_and_never_taken() {
    let mut blobs = meeting(KARI, F, &["meeting.json", "audio_you.mp3", "assist.txt", "photo_01.jpg"]);
    for bad in [
        format!("{KARI}/../x"),
        format!("{KARI}/CON/meeting.json"),
        format!("{KARI}/name./meeting.json"),
        format!("{KARI}/ name/meeting.json"),
        format!("{KARI}/a\u{1}b/meeting.json"),
        format!("{KARI}/{F}/.thumbnails/photo_01.jpg"),
        "loose.txt".to_string(),
    ] {
        blobs.push(blob(&bad));
    }
    let seen = fold(&blobs, 3, &me());
    assert_eq!(seen.folders.len(), 1);
    assert_eq!(seen.folders[0].files.keys().map(String::as_str).collect::<Vec<_>>(), ["meeting.json"], "no sound, nothing outside the record, no picture");
    // audio_you.mp3 and assist.txt, the seven bad names and the three names the storage sent encoded; the picture is
    // passed over by design and not counted.
    assert_eq!(seen.skipped, 2 + 7 + 3);
    assert_eq!(seen.listed, 5 + 7 + 3);
}

#[test]
fn a_colleague_s_marker_is_read_strictly() {
    let good = br#"{"files":{"meeting.json":{"md5B64":"TQ==","uploadedAt":"2026-11-20T10:30:00Z"},"notes.txt":{"md5B64":"Tg==","uploadedAt":"2026-11-20T10:31:00Z"}},"sent":"x","by":{"email":"kari@example.com","name":"Kari Nordmann"},"where":{"account":"acmearvidmeetings","container":"meetings","sentUnder":"kari@example.com"}}"#;
    let t = read_theirs(good).expect("a marker as the uploader writes it");
    assert_eq!(t.files.iter().map(|(n, m)| (n.as_str(), m.as_str())).collect::<Vec<_>>(), [("meeting.json", "TQ=="), ("notes.txt", "Tg==")]);
    assert_eq!(t.name.as_deref(), Some("Kari Nordmann"));
    assert_eq!(t.at, Some(1_795_170_660), "the newest upload time, in unix seconds");
    let bare = read_theirs(br#"{"files":{}}"#).expect("an empty marker is a marker");
    assert_eq!((bare.files.len(), bare.name, bare.at), (0, None, None));
    assert_eq!(MAX_MARKER_BYTES, 64 * 1024);
    let room = MAX_MARKER_BYTES - r#"{"files":{},"pad":""}"#.len();
    let at_cap = format!(r#"{{"files":{{}},"pad":"{}"}}"#, "x".repeat(room));
    assert_eq!(at_cap.len(), MAX_MARKER_BYTES);
    assert!(read_theirs(at_cap.as_bytes()).is_some(), "64 KiB is read");
    let over = format!(r#"{{"files":{{}},"pad":"{}"}}"#, "x".repeat(room + 1));
    for (why, bytes) in [
        ("over 64 KiB", over.into_bytes()),
        ("not JSON", b"not json".to_vec()),
        ("an array", b"[]".to_vec()),
        ("no files", br#"{"by":{"email":"kari@example.com"}}"#.to_vec()),
        ("files not an object", br#"{"files":[]}"#.to_vec()),
        ("an entry without its md5", br#"{"files":{"notes.txt":{"uploadedAt":"x"}}}"#.to_vec()),
        ("an md5 that is not text", br#"{"files":{"notes.txt":{"md5B64":5}}}"#.to_vec()),
        ("not UTF-8", vec![b'{', 0xff, b'}']),
    ] {
        assert_eq!(read_theirs(&bytes), None, "{why}");
    }
}

#[test]
fn the_recorded_by_name_is_cleaned_and_the_kept_record_never_says_where() {
    assert_eq!(MAX_NAME_CHARS, 80);
    assert_eq!(clean_name(&"å".repeat(81)).map(|n| n.chars().count()), Some(80), "cut by characters, never inside one");
    assert_eq!(clean_name("\u{1b}[31mKari\r\nNordmann\u{7f}").as_deref(), Some("[31mKariNordmann"));
    assert_eq!(clean_name("\u{202e}nnamdroN iraK\u{200f}").as_deref(), Some("nnamdroN iraK"), "no direction marks: the name reads as written");
    assert_eq!(clean_name("  \u{0}\u{2066}  "), None);
    let t = read_theirs(br#"{"files":{},"by":{"email":"kari@example.com","name":"Kari\u0007 Nordmann"}}"#).unwrap();
    assert_eq!(t.name.as_deref(), Some("Kari Nordmann"), "the marker's name is cleaned when it is read");
    assert_eq!(read_theirs(br#"{"files":{},"by":{"email":"kari@example.com","name":5}}"#).unwrap().name, None, "a name that is not text is no name");
    let kept = Kept {
        marker: "bWQ1".into(),
        listed_email: "Kari@Example.com".into(),
        name: Some("Kari Nordmann".into()),
        started: Some(1_795_169_700),
        files: [("meeting.json".to_string(), "TQ==".to_string())].into_iter().collect(),
        pictures: [("photo_01.jpg".to_string(), "MDEyMzQ1Njc4OWFiY2RlZg==".to_string())].into_iter().collect(),
    };
    let text = serde_json::to_string(&kept).unwrap();
    assert_eq!(
        text,
        r#"{"marker":"bWQ1","listedEmail":"Kari@Example.com","name":"Kari Nordmann","started":1795169700,"files":{"meeting.json":"TQ=="},"pictures":{"photo_01.jpg":"MDEyMzQ1Njc4OWFiY2RlZg=="}}"#
    );
    assert_eq!(serde_json::from_str::<Kept>(&text).unwrap(), kept);
    assert_eq!(
        serde_json::to_string(&Kept { name: None, started: None, pictures: Default::default(), ..kept.clone() }).unwrap(),
        r#"{"marker":"bWQ1","listedEmail":"Kari@Example.com","files":{"meeting.json":"TQ=="},"pictures":{}}"#
    );
    assert!(serde_json::from_str::<Kept>(r#"{"marker":"bWQ1","files":{}}"#).is_err(), "a record without the storage's spelling is read again");
    assert_eq!(KEPT_FILE, "team-copy.json");
    assert_ne!(KEPT_FILE, crate::meeting_storage::plan::MARKER, "a fetched folder never holds the uploader's marker, so nothing reads it as sent from here");
}

#[test]
fn the_newest_meetings_are_kept_up_to_the_folder_and_byte_caps() {
    assert_eq!((MAX_FOLDERS, MAX_AREA_BYTES, MAX_FOLDER_BYTES, MAX_LIST_PAGES), (5_000, 2 * 1024 * 1024 * 1024, 512 * 1024 * 1024, 200));
    assert_eq!(LIMITS, Limits { folders: MAX_FOLDERS, area_bytes: MAX_AREA_BYTES, folder_bytes: MAX_FOLDER_BYTES, pages: MAX_LIST_PAGES, reads: MAX_READS });
    let cand = |i: usize, start: i64, bytes: u64| Candidate { key: (KARI.to_string(), format!("m{i:05}")), start, bytes };
    // 5,000 folders fit; a 5,001st, the oldest, does not.
    let five: Vec<Candidate> = (0..5_000).map(|i| cand(i, 1_000 + i as i64, 10)).collect();
    let (kept, full) = keep(&five, &LIMITS);
    assert_eq!((kept.len(), full), (5_000, false));
    let mut more = five.clone();
    more.push(cand(9_999, 999, 10));
    let (kept, full) = keep(&more, &LIMITS);
    assert_eq!((kept.len(), full), (5_000, true));
    assert!(!kept.contains(&(KARI.to_string(), "m09999".to_string())), "the oldest is left out");
    // Bytes: exactly 2 GiB fits; one byte more leaves the oldest out.
    let two = [cand(1, 20, 1 << 30), cand(2, 10, 1 << 30)];
    assert_eq!(keep(&two, &LIMITS), (keys(&[(KARI, "m00001"), (KARI, "m00002")]), false));
    let over = [cand(1, 20, 1 << 30), cand(2, 10, (1 << 30) + 1)];
    assert_eq!(keep(&over, &LIMITS), (keys(&[(KARI, "m00001")]), true));
    // Newest first by start time, ties by name, whatever order they come in.
    let mixed = [cand(3, 5, 1), cand(2, 50, 1), cand(1, 50, 1)];
    assert_eq!(keep(&mixed, &Limits { folders: 2, ..LIMITS }), (keys(&[(KARI, "m00001"), (KARI, "m00002")]), true));
    // The first that does not fit ends the list: an older, smaller one is not squeezed in after it.
    let order = [cand(1, 30, 60), cand(2, 20, 50), cand(3, 10, 5)];
    assert_eq!(keep(&order, &Limits { area_bytes: 100, ..LIMITS }), (keys(&[(KARI, "m00001")]), true));
    assert_eq!(keep(&[], &LIMITS), (BTreeSet::new(), false));
}

#[test]
fn one_pass_reads_at_most_its_bound_newest_folder_names_first() {
    assert_eq!(MAX_READS, 500);
    let k = |e: &str, f: &str| (e.to_string(), f.to_string());
    let folders = [
        k(OLA, G),
        k(KARI, F),
        k(KARI, "no stamp"),
        k(OLA, "aaa_2026-11-22_080000"),
        k(KARI, "zzz_2026-11-22_080000"),
        k(OLA, "short_2026-11-2_080000"),
    ];
    // Newest stamp first, ties by key, a name without the stamp after every one with it.
    let order = [
        k(KARI, "zzz_2026-11-22_080000"),
        k(OLA, "aaa_2026-11-22_080000"),
        k(OLA, G),
        k(KARI, F),
        k(KARI, "no stamp"),
        k(OLA, "short_2026-11-2_080000"),
    ];
    assert_eq!(to_read(&folders, &Limits { reads: 6, ..LIMITS }), order, "at the bound every folder is read");
    assert_eq!(to_read(&folders, &Limits { reads: 5, ..LIMITS }), order[..5], "one over: the last waits for the next pass");
    // The bound itself: 500 folders are read in one pass, a 501st, the oldest, at the next.
    let many: Vec<(String, String)> = (0..=MAX_READS).map(|i| k(KARI, &format!("m_2026-11-20_{i:06}"))).collect();
    let read = to_read(&many, &LIMITS);
    assert_eq!(read.len(), MAX_READS);
    assert_eq!(read[0], k(KARI, &format!("m_2026-11-20_{MAX_READS:06}")));
    assert!(!read.contains(&k(KARI, "m_2026-11-20_000000")), "the oldest is left for the next pass");
    assert!(to_read(&[], &LIMITS).is_empty());
}

#[test]
fn a_colleague_s_picture_names_are_kept_up_to_their_bound_and_nothing_else() {
    assert_eq!(MAX_PICTURES, 1_000);
    const M: &str = "MDEyMzQ1Njc4OWFiY2RlZg==";
    let marker = format!(
        r#"{{"files":{{"meeting.json":{{"md5B64":"{M}"}},"photo_01.jpg":{{"md5B64":"{M}"}},"photo_0002.png":{{"md5B64":"{M}"}},"photo_1.jpg":{{"md5B64":"{M}"}},"photo_03.gif":{{"md5B64":"{M}"}},"audio_you.mp3":{{"md5B64":"{M}"}},"../photo_04.jpg":{{"md5B64":"{M}"}},"photo_05.jpg":{{"md5B64":"{}"}}}}}}"#,
        "x".repeat(4_000)
    );
    let t = read_theirs(marker.as_bytes()).expect("a marker naming pictures");
    let pictures = pictures_of(&t);
    assert_eq!(pictures.keys().map(String::as_str).collect::<Vec<_>>(), ["photo_0002.png", "photo_01.jpg"], "only the uploader's picture form, each with an md5's length");
    assert!(pictures.values().all(|m| m == M));
    let named = |n: usize| Theirs { files: (0..n).map(|i| (format!("photo_{i:04}.jpg"), M.to_string())).collect(), name: None, at: None };
    assert_eq!(pictures_of(&named(MAX_PICTURES)).len(), MAX_PICTURES);
    let over = pictures_of(&named(MAX_PICTURES + 1));
    assert_eq!(over.len(), MAX_PICTURES);
    assert!(!over.contains_key(&format!("photo_{MAX_PICTURES:04}.jpg")), "the first by name are kept");
    assert!(pictures_of(&read_theirs(br#"{"files":{}}"#).unwrap()).is_empty());
}

#[test]
fn every_picture_name_the_uploader_sends_is_passed_over() {
    for name in ["photo_01.jpg", "photo_10.jpg", "photo_99.png", "photo_123.png", "photo_0001.jpg", "photo_9999.png"] {
        assert_eq!(want(name), Want::PassOver, "{name}");
    }
}

#[test]
fn hostile_unicode_and_characters_in_a_name_are_refused_or_kept_apart() {
    // `%`, `?` and a trailing slash never make a segment; `#` does, encoded when it is asked for.
    for name in [format!("{KARI}/50%_2026-11-20_101500/notes.txt"), format!("{KARI}/why?_2026-11-20_101500/notes.txt"), format!("{KARI}/{F}/notes.txt/")] {
        assert_eq!(split(&name), None, "{name:?}");
    }
    // 120 bytes of three-byte letters is a segment; one byte more is not.
    let kana = "\u{3042}".repeat(40);
    assert_eq!(split(&format!("{KARI}/{kana}/notes.txt")).map(|s| s[1].len()), Some(120));
    assert_eq!(split(&format!("{KARI}/{kana}x/notes.txt")), None);
    // The Kelvin sign lower-cases to an ASCII k: a twin of the colleague's own spelling, and never the person's own.
    let kelvin = "\u{212A}ari@example.com";
    let mut blobs = meeting(KARI, F, &["meeting.json"]);
    blobs.extend(meeting(kelvin, F, &["meeting.json"]));
    let seen = fold(&blobs, 0, &me());
    assert!(seen.folders.is_empty(), "{:?}", seen.folders);
    assert_eq!(seen.skipped, 2);
    let seen = fold(&meeting(kelvin, G, &["meeting.json"]), 0, &[KARI.to_string()]);
    assert!(seen.folders.is_empty(), "the person's own name in another spelling is still their own");
}

#[test]
fn a_recorded_by_name_loses_every_direction_mark_and_a_long_one_is_cut() {
    for mark in ['\u{200E}', '\u{200F}', '\u{061C}', '\u{202A}', '\u{202B}', '\u{202C}', '\u{202D}', '\u{202E}', '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}'] {
        assert_eq!(clean_name(&format!("Kari{mark} Nordmann")).as_deref(), Some("Kari Nordmann"), "U+{:04X}", mark as u32);
    }
    // A joiner is part of how some names and scripts are written: kept.
    assert_eq!(clean_name("Kari\u{200D}Nordmann").as_deref(), Some("Kari\u{200D}Nordmann"));
    let long = format!("Kari {}", "Nordmann".repeat(1_250));
    assert_eq!(clean_name(&long).map(|n| n.chars().count()), Some(MAX_NAME_CHARS));
}

#[test]
fn a_marker_nested_deeply_within_its_bound_is_no_marker() {
    let depth = (MAX_MARKER_BYTES - 64) / 2;
    let deep = format!(r#"{{"files":{{}},"x":{}{}}}"#, "[".repeat(depth), "]".repeat(depth));
    assert!(deep.len() <= MAX_MARKER_BYTES);
    assert_eq!(read_theirs(deep.as_bytes()), None);
    let inside = format!(r#"{{"files":{{"notes.txt":{{"md5B64":"Tg==","x":{}1{}}}}}}}"#, "{\"a\":".repeat(5_000), "}".repeat(5_000));
    assert!(inside.len() <= MAX_MARKER_BYTES);
    assert_eq!(read_theirs(inside.as_bytes()), None);
}
