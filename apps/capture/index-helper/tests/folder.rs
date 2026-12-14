//! The folder reader:which folders are meetings, their list fields, and the passages with the
//! file's own line numbers. Everything here reads the fixture tree only (`support/fixtures.rs`).

#[path = "support/fixtures.rs"]
mod fixtures;

use std::fs;
use std::path::Path;

use arvid_index::folder::{self, Kind, MeetingDate, MeetingRead, Role};
use arvid_index::passages::{self, Passage, Source, PASSAGE_WORDS, SUMMARY_WORDS};
use fixtures::*;
use sha2::{Digest, Sha256};

/// The text cap these tests read with: far above any fixture file (the scan's tests try a small one).
const CAP: usize = 1 << 24;

fn read(f: &Fixture, id: &str) -> MeetingRead {
    folder::read_meeting(&f.folder(id), id, None, CAP).unwrap().unwrap_or_else(|| panic!("{id} is a meeting"))
}

fn of(r: &MeetingRead, file: &str) -> Vec<Passage> {
    r.passages.iter().filter(|p| p.file == file).cloned().collect()
}

fn spans(ps: &[Passage]) -> Vec<(u32, u32)> {
    ps.iter().map(|p| (p.line_start, p.line_end)).collect()
}

fn people(r: &MeetingRead) -> Vec<(String, Role)> {
    r.meta.people.iter().map(|p| (p.name.clone(), p.role)).collect()
}

#[test]
fn only_plain_folders_directly_under_events_are_examined() {
    let f = tree();
    #[cfg(unix)]
    link_outside(&f);
    let mut want = vec![NORWEGIAN, DUAL, UPLOAD, LINK, ACCOUNT, ASK, BROKEN, NO_META, AUDIO_ONLY];
    want.sort();
    assert_eq!(folder::list_folders(&f.events).unwrap(), want);
    assert_eq!(want.len(), FOLDERS);
}

#[test]
fn the_plain_name_rule() {
    for ok in [NORWEGIAN, "a", "møte_2026-01-01_000000", "x.y"] {
        assert!(folder::plain_name(ok), "{ok}");
    }
    for bad in ["", ".", "..", ".skjult", "a..b", "a/b", "a\\b", "c:d", "a\0b", "../x"] {
        assert!(!folder::plain_name(bad), "{bad:?}");
    }
}

#[test]
fn resolve_answers_only_a_real_folder_directly_under_events() {
    let f = tree();
    #[cfg(unix)]
    link_outside(&f);
    let got = folder::resolve(&f.events, NORWEGIAN).unwrap();
    assert_eq!(got, f.events.canonicalize().unwrap().join(NORWEGIAN));
    for bad in ["nope_2026-01-01_000000", "..", HIDDEN, DOTS, "stray.txt", "../events"] {
        assert!(folder::resolve(&f.events, bad).is_none(), "{bad}");
    }
    #[cfg(unix)]
    assert!(folder::resolve(&f.events, LINKED).is_none(), "a link to a folder outside events was taken");
}

#[test]
fn an_unreadable_events_folder_is_an_error_not_an_empty_list() {
    let f = empty();
    let missing = f.events.join("not-there");
    assert!(folder::list_folders(&missing).is_err());
}

#[test]
fn the_norwegian_meeting_s_list_fields() {
    let f = tree();
    let m = read(&f, NORWEGIAN).meta;
    assert_eq!(m.id, NORWEGIAN);
    assert_eq!(m.title, "Kundemøte Fjordlys");
    assert_eq!(m.date, MeetingDate::Utc(NORWEGIAN_STARTED_MS));
    assert_eq!(m.length_s, Some(2880));
    assert!(m.ended);
    assert_eq!(m.kind, Kind::Live);
    assert!(!m.account);
    assert_eq!((m.photos, m.screenshots), (1, 0));
    assert!(m.meta_ok);
    assert!(!m.dual);
    assert_eq!(m.topic.as_deref(), Some("Pris for neste år"));
    assert_eq!(m.references.as_deref(), Some("Tilbud fra oktober"));
}

#[test]
fn people_are_split_trimmed_and_kept_once_by_lower_case() {
    let f = tree();
    assert_eq!(
        people(&read(&f, NORWEGIAN)),
        vec![
            ("Kari Nordmann".to_string(), Role::Participant),
            ("Per Sørensen".to_string(), Role::Participant),
            ("Line Jacobsen".to_string(), Role::Organizer),
            ("Ola Nordmann".to_string(), Role::Attendee),
            ("anne@example.com".to_string(), Role::Attendee),
        ]
    );
    assert_eq!(read(&f, NORWEGIAN).meta.people[1].key, "per sørensen");
    assert_eq!(
        people(&read(&f, UPLOAD)),
        vec![("Anne Hansen".to_string(), Role::Participant), ("Bjørn Berg".to_string(), Role::Participant)]
    );
    assert!(read(&f, LINK).meta.people.is_empty());
}

#[test]
fn the_dual_meeting_s_length_comes_from_its_end_and_its_images_from_visuals() {
    let f = tree();
    let m = read(&f, DUAL).meta;
    assert_eq!(m.title, "Weekly with Acme");
    assert_eq!(m.date, MeetingDate::Utc(DUAL_STARTED_MS));
    assert_eq!(m.length_s, Some(1860));
    assert!(m.ended);
    assert!(m.dual);
    assert_eq!((m.photos, m.screenshots), (1, 1));
}

#[test]
fn an_upload_a_link_and_an_account_meeting() {
    let f = tree();
    let u = read(&f, UPLOAD).meta;
    assert_eq!((u.kind, u.account, u.length_s, u.ended), (Kind::Upload, false, None, true));
    assert_eq!((u.photos, u.screenshots), (2, 0), "without visuals the photo files are counted");
    let l = read(&f, LINK).meta;
    assert_eq!((l.kind, l.account, l.ended), (Kind::Link, false, true));
    assert_eq!(l.date, MeetingDate::Utc(LINK_STARTED_MS));
    let a = read(&f, ACCOUNT).meta;
    assert_eq!((a.kind, a.account, a.length_s, a.ended), (Kind::Live, true, Some(1200), true));
}

#[test]
fn a_meeting_without_an_end_is_not_ended() {
    let f = empty();
    let id = "pagar_2026-11-20_100000";
    write(&f.folder(id), "meeting.json", r#"{"schemaVersion":2,"name":"Pågår","startedAt":"2026-11-20T09:00:00.000Z"}"#);
    write(&f.folder(id), "transcript.txt", "[10:00:01] Vi er i gang.\n");
    let m = read(&f, id).meta;
    assert!(!m.ended);
    assert_eq!(m.length_s, None, "no length is made up without durationSeconds or endedAt");
}

#[test]
fn an_ask_and_a_folder_without_a_meeting_are_left_out() {
    let f = tree();
    assert!(folder::read_meeting(&f.folder(ASK), ASK, None, CAP).unwrap().is_none());
    assert!(folder::read_meeting(&f.folder(AUDIO_ONLY), AUDIO_ONLY, None, CAP).unwrap().is_none());
}

#[test]
fn a_broken_meeting_json_falls_back_to_the_folder_name_or_keeps_the_previous_fields() {
    let f = tree();
    let m = read(&f, BROKEN).meta;
    assert_eq!(m.title, "budsjett");
    assert_eq!(m.date, MeetingDate::Local("2026-08-01 09:00:00".into()));
    assert!(!m.meta_ok);
    let good = read(&f, NORWEGIAN).meta;
    write(&f.folder(NORWEGIAN), "meeting.json", r#"{"schemaVersion":2,"name":"Kundem"#);
    let kept = folder::read_meeting(&f.folder(NORWEGIAN), NORWEGIAN, Some(&good), CAP).unwrap().unwrap().meta;
    assert!(!kept.meta_ok);
    assert_eq!(kept.title, good.title);
    assert_eq!(kept.date, good.date);
    assert_eq!(kept.length_s, good.length_s);
    assert_eq!(kept.people, good.people);
    assert_eq!((kept.photos, kept.screenshots, kept.kind), (good.photos, good.screenshots, good.kind));
}

#[test]
fn the_title_falls_back_to_the_calendar_then_the_slug() {
    let f = tree();
    let m = read(&f, NO_META).meta;
    assert_eq!(m.title, "gammelt opptak");
    assert_eq!(m.date, MeetingDate::Local("2026-07-01 09:30:00".into()));
    assert!(m.meta_ok, "no meeting.json is not a broken one");
    let id = "kalender_2026-11-21_100000";
    write(&f.folder(id), "meeting.json", r#"{"schemaVersion":2,"calendarEvent":{"title":"Fra kalenderen","organizer":null}}"#);
    write(&f.folder(id), "transcript.txt", "[10:00:01] Hei.\n");
    assert_eq!(read(&f, id).meta.title, "Fra kalenderen");
    assert_eq!(read(&f, id).meta.date, MeetingDate::Local("2026-11-21 10:00:00".into()));
}

#[test]
fn a_folder_name_without_a_date_takes_the_folder_s_modified_time() {
    let f = empty();
    write(&f.folder("uten-dato"), "transcript.txt", "[10:00:01] Hei.\n");
    assert!(matches!(read(&f, "uten-dato").meta.date, MeetingDate::Modified(ms) if ms > 1_600_000_000_000));
}

#[test]
fn iso_times_with_a_zone_or_an_offset() {
    assert_eq!(folder::parse_iso_ms("2026-11-12T08:14:05.000Z"), Some(NORWEGIAN_STARTED_MS));
    assert_eq!(folder::parse_iso_ms("2026-11-12T08:14:05Z"), Some(NORWEGIAN_STARTED_MS));
    assert_eq!(folder::parse_iso_ms("2026-11-12T09:14:05.000+01:00"), Some(NORWEGIAN_STARTED_MS));
    assert_eq!(folder::parse_iso_ms("2026-11-12T08:14:05.250Z"), Some(NORWEGIAN_STARTED_MS + 250));
    for bad in ["", "yesterday", "2026-13-01T00:00:00Z", "2026-11-12", "2026-11-12T08:14:05"] {
        assert_eq!(folder::parse_iso_ms(bad), None, "{bad}");
    }
}

#[test]
fn every_line_counts_with_the_carriage_return_and_byte_order_mark_cut() {
    let none: Vec<&str> = Vec::new();
    assert_eq!(passages::lines(""), none);
    assert_eq!(passages::lines("\u{feff}"), none);
    assert_eq!(passages::lines("\n"), vec![""]);
    assert_eq!(passages::lines("one line"), vec!["one line"]);
    assert_eq!(passages::lines("a\r\nb\nc"), vec!["a", "b", "c"]);
    assert_eq!(passages::lines("a\r"), vec!["a"]);
    assert_eq!(passages::lines("\u{feff}x\n"), vec!["x"]);
    assert_eq!(passages::lines("\n\nz\n"), vec!["", "", "z"]);
    assert_eq!(passages::lines("a\n\n"), vec!["a", ""]);
    assert_eq!((PASSAGE_WORDS, SUMMARY_WORDS), (60, 120));
}

#[test]
fn a_text_that_ends_with_a_line_break_has_the_lines_it_always_had() {
    let old = |t: &str| -> Vec<String> {
        t.rfind('\n').map_or(Vec::new(), |e| {
            let b = &t[..e];
            let b = b.strip_prefix('\u{feff}').unwrap_or(b);
            b.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l).to_string()).collect()
        })
    };
    let mut texts: Vec<String> = ["\n", "\n\n", "a\n", "a\r\nb\r\n", "\u{feff}x\n", "\u{feff}\n", "a\n\n", "\n\nz\n", "a\r\n\r\nb\n\n"]
        .iter()
        .map(|t| t.to_string())
        .collect();
    let f = tree();
    for id in MEETINGS {
        for e in fs::read_dir(f.folder(id)).unwrap() {
            let path = e.unwrap().path();
            if path.extension().is_some_and(|x| x == "txt") {
                let t = String::from_utf8_lossy(&fs::read(&path).unwrap()).into_owned();
                if t.ends_with('\n') {
                    texts.push(t);
                }
            }
        }
    }
    assert!(texts.len() > 20);
    for t in &texts {
        assert_eq!(passages::lines(t), old(t), "{t:?}");
    }
}

const SHORT_SUMMARY: &str = "Dette var en meget kort optagelse uden reelt indhold, hvor der blot blev talt til tre.";

/// A meeting folder with `meeting.json` and the given files, each written exactly as given.
fn folder_with(files: &[(&str, &str)]) -> (Fixture, String) {
    let f = empty();
    let id = "kort_2026-01-08_100000".to_string();
    let d = f.folder(&id);
    write(&d, "meeting.json", r#"{"schemaVersion":2,"name":"Kort","startedAt":"2026-01-08T09:00:00.000Z"}"#);
    for (n, t) in files {
        write(&d, n, t);
    }
    (f, id)
}

#[test]
fn a_file_that_nothing_is_added_to_is_read_whole_its_last_line_too() {
    let (f, id) = folder_with(&[
        ("summary_da.txt", SHORT_SUMMARY),
        ("notes.txt", "[10:00:00] Første.\n[10:01:00] Sidste uden linjeskift"),
        ("visual.txt", "[10:02:00] photo_01.png: Slide uden linjeskift"),
    ]);
    let r = read(&f, &id);
    let text = |n: &str| r.files.iter().find(|s| s.name == n).unwrap().text.clone();
    assert_eq!(text("summary_da.txt"), SHORT_SUMMARY, "the whole file is stored");
    let ps = of(&r, "summary_da.txt");
    assert_eq!(spans(&ps), vec![(1, 1)]);
    assert_eq!(ps[0].body.as_deref(), Some(SHORT_SUMMARY));
    let notes = of(&r, "notes.txt");
    assert_eq!(spans(&notes), vec![(1, 1), (2, 2)]);
    assert_eq!(notes[1].body.as_deref(), Some("Sidste uden linjeskift"));
    assert_eq!(spans(&of(&r, "visual.txt")), vec![(1, 1)]);
}

#[test]
fn a_transcript_and_a_translation_stop_at_their_last_line_break() {
    let (f, id) = folder_with(&[
        ("transcript.txt", "[10:00:00] Hel linje.\n[10:01:00] halvt skre"),
        ("translated_en.txt", "[10:00:00] Whole line.\n[10:01:00] half writ"),
    ]);
    let r = read(&f, &id);
    for (n, half) in [("transcript.txt", "halvt skre"), ("translated_en.txt", "half writ")] {
        let t = &r.files.iter().find(|s| s.name == n).unwrap().text;
        assert!(t.ends_with(".\n") && !t.contains(half), "{n}: {t:?}");
        let ps = of(&r, n);
        assert_eq!(spans(&ps), vec![(1, 1)], "{n}");
        assert!(!ps[0].body.as_deref().unwrap().contains(half), "{n}");
    }
}

#[test]
fn the_title_passage_holds_the_names_once_and_no_line() {
    let f = tree();
    let r = read(&f, NORWEGIAN);
    let t: Vec<&Passage> = r.passages.iter().filter(|p| p.source == Source::Title).collect();
    assert_eq!(t.len(), 1);
    let t = t[0];
    assert_eq!((t.file.as_str(), t.line_start, t.line_end), ("", 0, 0));
    assert!(t.body.is_none());
    assert_eq!(
        t.title.as_deref().unwrap().split('\n').collect::<Vec<_>>(),
        vec![
            "Kundemøte Fjordlys",
            "Pris for neste år",
            "Kari Nordmann, Per Sørensen; kari nordmann",
            "Tilbud fra oktober",
            "Fjordlys kvartal",
            "kundemote-fjordlys",
        ]
    );
    let no_meta = read(&f, NO_META);
    let t = no_meta.passages.iter().find(|p| p.source == Source::Title).unwrap();
    assert_eq!(t.title.as_deref(), Some("gammelt-opptak"));
}

#[test]
fn the_header_block_is_counted_but_not_cut_into_the_transcript() {
    let f = tree();
    let ps = of(&read(&f, NORWEGIAN), "transcript.txt");
    assert_eq!(spans(&ps), vec![(5, 8)]);
    let p = &ps[0];
    assert_eq!(p.source, Source::Transcript);
    assert_eq!(p.at.as_deref(), Some("09:14:05"));
    assert_eq!(p.speaker, None);
    assert_eq!(
        p.body.as_deref(),
        Some("Hei og velkommen til møtet.\nPrisen for andre år må vi se på.\nKari ringer Sørensen i morgen.\nLine Jacobsen tar referatet.")
    );
    assert!(p.title.is_none());
}

#[test]
fn transcript_passages_stop_at_60_words_and_at_each_speaker_change() {
    let f = tree();
    let ps = of(&read(&f, DUAL), "transcript.txt");
    assert_eq!(spans(&ps), vec![(1, 2), (3, 3), (4, 5), (6, 6)]);
    let speakers: Vec<Option<&str>> = ps.iter().map(|p| p.speaker.as_deref()).collect();
    assert_eq!(speakers, vec![Some("you"), Some("you"), Some("them"), Some("you")]);
    let at: Vec<Option<&str>> = ps.iter().map(|p| p.at.as_deref()).collect();
    assert_eq!(at, vec![Some("14:00:05"), Some("14:00:30"), Some("14:00:41"), Some("14:02:10")]);
    assert_eq!(
        ps[2].body.as_deref(),
        Some("The pricing sounds fair, but we need the trial to be longer.\nCan you send the numbers by Friday?")
    );
    for p in &ps {
        let body = p.body.as_deref().unwrap();
        assert!(!body.contains("YOU:") && !body.contains("THEM:") && !body.contains("[14:"), "{body}");
    }
}

#[test]
fn text_after_the_last_line_break_is_not_read() {
    let f = tree();
    let r = read(&f, DUAL);
    assert!(r.passages.iter().all(|p| !p.text().contains("zebracorn")));
    assert_eq!(of(&r, "transcript.txt").last().unwrap().line_end, 6);
}

#[test]
fn crlf_notes_are_one_passage_per_line_without_the_carriage_return() {
    let f = tree();
    let ps = of(&read(&f, DUAL), "notes.txt");
    assert_eq!(spans(&ps), vec![(1, 1), (2, 2), (3, 3)]);
    assert_eq!(ps[0].body.as_deref(), Some("The price of the thing went up."));
    assert_eq!(ps[0].at.as_deref(), Some("14:10:00"));
    assert_eq!(ps[0].source, Source::Notes);
    assert!(ps.iter().all(|p| !p.body.as_deref().unwrap().contains('\r')));
}

#[test]
fn a_visual_line_keeps_its_photo_and_kind_and_shows_the_reading_s_line_breaks() {
    let f = tree();
    let ps = of(&read(&f, DUAL), "visual.txt");
    assert_eq!(spans(&ps), vec![(1, 1), (2, 2)]);
    assert_eq!(ps[0].photo.as_deref(), Some("photo_01.png"));
    assert_eq!(ps[0].visual_kind.as_deref(), Some("screenshot"));
    assert_eq!(ps[0].body.as_deref(), Some("Slide: Pricing tiers\nBasic 49\nPro 99"));
    assert_eq!(ps[1].photo.as_deref(), Some("photo_02.jpg"));
    assert_eq!(ps[1].visual_kind.as_deref(), Some("photo"));
    assert_eq!(ps[1].body.as_deref(), Some("A whiteboard with a timeline."));
    assert_eq!(ps[0].source, Source::Visual);
}

#[test]
fn a_summary_is_cut_into_paragraphs_and_a_long_one_at_line_ends_after_120_words() {
    let f = tree();
    let ps = of(&read(&f, DUAL), "summary_en.txt");
    assert_eq!(spans(&ps), vec![(1, 1), (3, 4), (6, 7), (8, 8)]);
    assert!(ps.iter().all(|p| p.source == Source::Summary && p.lang.as_deref() == Some("en") && p.at.is_none()));
    assert_eq!(ps[1].body.as_deref(), Some("The team agreed on pricing for the second year.\nJane will send the contract."));
    assert_eq!(ps[2].body.as_deref().unwrap().split_whitespace().count(), 100);
}

#[test]
fn a_translation_has_its_language_and_no_src_markers() {
    let f = tree();
    let ps = of(&read(&f, DUAL), "translated_nb.txt");
    assert_eq!(spans(&ps), vec![(1, 2)]);
    assert_eq!(ps[0].source, Source::Translation);
    assert_eq!(ps[0].lang.as_deref(), Some("nb"));
    assert_eq!(
        ps[0].body.as_deref(),
        Some("Takk for at dere ble med, la oss snakke om prisen for andre år.\nPrisingen høres rimelig ut.")
    );
}

#[test]
fn arvid_help_audio_photos_and_sync_markers_are_never_read() {
    let f = tree();
    let r = read(&f, DUAL);
    for word in ["kvasirord", "markorord", "files"] {
        assert!(r.passages.iter().all(|p| !p.text().contains(word)), "{word} was read");
    }
    let names: Vec<&str> = r.files.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, vec!["notes.txt", "summary_en.txt", "transcript.txt", "translated_nb.txt", "visual.txt"]);
    for s in &r.files {
        assert_eq!(s.size, std::fs::metadata(f.folder(DUAL).join(&s.name)).unwrap().len(), "{}", s.name);
    }
    let sources: std::collections::BTreeSet<_> = r.passages.iter().map(|p| p.file.as_str()).collect();
    assert!(!sources.contains("assist.txt") && !sources.contains("meeting.json"));
}

#[cfg(unix)]
#[test]
fn a_linked_text_file_inside_a_meeting_is_not_read() {
    let f = tree();
    link_outside(&f);
    let r = read(&f, NORWEGIAN);
    assert!(r.passages.iter().all(|p| !p.text().contains("lenkeord")));
    assert!(r.files.iter().all(|s| s.name != "summary_en.txt"));
}

#[test]
fn every_passage_carries_the_sha256_of_its_text() {
    let f = tree();
    let mut total = 0;
    for id in MEETINGS {
        let r = read(&f, id);
        total += r.passages.len();
        for p in &r.passages {
            let want: String = Sha256::digest(p.text().as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
            assert_eq!(p.text_sha, want, "{id} {} {}", p.file, p.line_start);
            assert_eq!(passages::sha(p.text()), want);
            assert_eq!(p.title.is_some(), p.source == Source::Title);
            assert_eq!(p.body.is_some(), p.source != Source::Title);
        }
    }
    assert_eq!(total, PASSAGES);
}

#[test]
fn bytes_that_are_not_utf8_are_replaced_and_the_rest_is_read() {
    let f = not_utf8();
    let r = read(&f, NOT_UTF8);
    let ps = of(&r, "notes.txt");
    assert_eq!(spans(&ps), vec![(1, 1), (2, 2), (3, 3)], "a bad byte never ends the file or leaves the meeting out");
    let bodies: Vec<&str> = ps.iter().map(|p| p.body.as_deref().unwrap()).collect();
    assert_eq!(bodies, vec!["Pris \u{FFFD}\u{FFFD} for kunde.", "Bl\u{FFFD}b\u{FFFD}r og \u{FFFD}l.", "Helt vanlig linje."]);
    let notes = r.files.iter().find(|s| s.name == "notes.txt").unwrap();
    assert_eq!(notes.text, String::from_utf8_lossy(NOT_UTF8_NOTES).into_owned(), "the kept text is the string the passages were cut from");
    assert_eq!(notes.size, NOT_UTF8_NOTES.len() as u64);
    let dual = read(&tree(), DUAL);
    let t = &dual.files.iter().find(|s| s.name == "transcript.txt").unwrap().text;
    assert!(t.ends_with("tonight.\n") && !t.contains("zebracorn"), "the half-written last line is not part of the text: {t:?}");
}

#[test]
fn the_files_on_disk_are_only_read() {
    let f = tree();
    let before = snapshot(&f.events);
    for id in MEETINGS {
        read(&f, id);
    }
    folder::list_folders(&f.events).unwrap();
    assert_eq!(snapshot(&f.events), before);
}

fn snapshot(root: &Path) -> Vec<(String, u64, std::time::SystemTime)> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let e = e.unwrap();
            let m = std::fs::symlink_metadata(e.path()).unwrap();
            out.push((e.path().display().to_string(), m.len(), m.modified().unwrap()));
            if m.is_dir() {
                stack.push(e.path());
            }
        }
    }
    out.sort();
    out
}
