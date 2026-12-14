//! The fixture meeting folders every test reads, written byte for byte into a temporary folder (never a real
//! Documents folder). They are made here rather than committed, so line endings, a missing last line break and links
//! are exactly what the tests say on every system (a Windows checkout may turn LF into CRLF, and git keeps no links
//! there). The people, companies and words are made up. Included by the test files with
//! `#[path = "support/fixtures.rs"] mod fixtures;`.
#![allow(dead_code)]

use std::fs;
use std::path::{Path, PathBuf};

use tempfile::TempDir;

/// A Norwegian live meeting: a header block, a calendar link, notes with the word pairs, a summary and one photo.
pub const NORWEGIAN: &str = "kundemote-fjordlys_2026-11-12_091405";
/// An English dual meeting from closed Arvid: speaker tags, CRLF notes, a screenshot, a summary, a translation,
/// Arvid Help's questions, sync markers, audio and a half-written last line.
pub const DUAL: &str = "weekly-with-acme_2026-11-03_140000";
/// An uploaded recording: no `visuals`, two photo files, people on several lines.
pub const UPLOAD: &str = "opplasting-styremote_2026-10-02_143000";
/// A meeting from a link (`import.json`).
pub const LINK: &str = "webinar-priser_2026-09-20_101500";
/// An Arvid account meeting (`arvid-account.json`), recorded by the open build.
pub const ACCOUNT: &str = "kontomote_2026-09-15_080000";
/// A standalone Arvid Help ask: never a meeting.
pub const ASK: &str = "ask_2026-11-01_120000";
/// A `meeting.json` cut off in the middle.
pub const BROKEN: &str = "budsjett_2026-08-01_090000";
/// An old folder: no `meeting.json`, the four-digit time in its name.
pub const NO_META: &str = "gammelt-opptak_2026-07-01_0930";
/// A folder with only audio in it: not a meeting.
pub const AUDIO_ONLY: &str = "lydfil_2026-06-01_100000";
/// Not plain names: never read.
pub const HIDDEN: &str = ".skjult_2026-01-01_000000";
pub const DOTS: &str = "to..punkt_2026-01-01_000000";
/// A link under `events` to a meeting folder outside it (made by `link_outside`, Unix only).
pub const LINKED: &str = "lenket_2026-01-01_000000";

/// The seven meetings, newest first (the list's default order).
pub const MEETINGS: [&str; 7] = [NORWEGIAN, DUAL, UPLOAD, LINK, ACCOUNT, BROKEN, NO_META];
/// The folders a scan examines (one plain name, a real folder): the meetings, the ask and the audio-only folder.
pub const FOLDERS: usize = 9;
/// Every passage the seven meetings make.
pub const PASSAGES: usize = 35;

pub const NORWEGIAN_STARTED_MS: i64 = 1_794_471_245_000; // 2026-11-12T08:14:05Z
pub const DUAL_STARTED_MS: i64 = 1_793_714_400_000; // 2026-11-03T14:00:00Z
pub const UPLOAD_STARTED_MS: i64 = 1_790_944_200_000; // 2026-10-02T12:30:00Z
pub const LINK_STARTED_MS: i64 = 1_789_892_100_000; // 2026-09-20T08:15:00Z
pub const ACCOUNT_STARTED_MS: i64 = 1_789_452_000_000; // 2026-09-15T06:00:00Z

pub struct Fixture {
    pub dir: TempDir,
    /// `<tmp>/Documents/Arvid/events`, the folder `--events` names.
    pub events: PathBuf,
    /// `<tmp>/index/meetings.sqlite`, the file `--index` names (its folder is not made here).
    pub index: PathBuf,
}

impl Fixture {
    pub fn folder(&self, id: &str) -> PathBuf {
        self.events.join(id)
    }
}

pub fn write(dir: &Path, name: &str, bytes: impl AsRef<[u8]>) {
    fs::create_dir_all(dir).unwrap();
    fs::write(dir.join(name), bytes).unwrap();
}

/// `count` copies of `word` joined by spaces.
pub fn words(word: &str, count: usize) -> String {
    vec![word; count].join(" ")
}

/// An empty fixture: the events folder exists and holds nothing.
pub fn empty() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let events = dir.path().join("Documents").join("Arvid").join("events");
    fs::create_dir_all(&events).unwrap();
    let index = dir.path().join("index").join("meetings.sqlite");
    Fixture { dir, events, index }
}

/// One meeting whose `notes.txt` holds `lines` (each written as `[10:MM:00] <line>`), for the search tests that need
/// a tree of their own.
pub fn notes_tree(lines: &[&str]) -> Fixture {
    let f = empty();
    let dir = f.folder("notater_2026-01-02_100000");
    write(&dir, "meeting.json", r#"{"schemaVersion":2,"name":"Notater","startedAt":"2026-01-02T09:00:00.000Z"}"#);
    let mut text = String::new();
    for (i, line) in lines.iter().enumerate() {
        text.push_str(&format!("[10:{:02}:00] {line}\n", i % 60));
    }
    write(&dir, "notes.txt", text);
    f
}

/// `n` small meetings (`m0000_2026-01-01_000000` …), each a `meeting.json` and a one-line transcript: a scan of them
/// writes `n` progress notices, more than a pipe holds unread.
pub fn many(n: usize) -> Fixture {
    let f = empty();
    for i in 0..n {
        let d = f.folder(&format!("m{i:04}_2026-01-01_000000"));
        write(&d, "meeting.json", format!(r#"{{"schemaVersion":2,"name":"Møte {i}","startedAt":"2026-01-01T00:00:00.000Z"}}"#));
        write(&d, "transcript.txt", format!("[00:00:01] Linje {i} her.\n"));
    }
    f
}

/// A meeting whose `notes.txt` holds bytes that are not UTF-8: two stray bytes, and a Latin-1 `å`, `æ` and `ø` as an
/// old editor writes them, between plain lines.
pub const NOT_UTF8: &str = "latin1-notater_2026-01-03_100000";
pub const NOT_UTF8_NOTES: &[u8] =
    b"[10:00:00] Pris \xFF\xFE for kunde.\n[10:01:00] Bl\xE5b\xE6r og \xF8l.\n[10:02:00] Helt vanlig linje.\n";

pub fn not_utf8() -> Fixture {
    let f = empty();
    let dir = f.folder(NOT_UTF8);
    write(&dir, "meeting.json", r#"{"schemaVersion":2,"name":"Latin-1","startedAt":"2026-01-03T09:00:00.000Z"}"#);
    write(&dir, "notes.txt", NOT_UTF8_NOTES);
    f
}

/// The whole fixture tree.
pub fn tree() -> Fixture {
    let f = empty();
    let e = &f.events;

    let d = e.join(NORWEGIAN);
    write(
        &d,
        "meeting.json",
        r#"{"schemaVersion":2,"name":"Kundemøte Fjordlys","participants":"Kari Nordmann, Per Sørensen; kari nordmann","topic":"Pris for neste år","references":"Tilbud fra oktober","startedAt":"2026-11-12T08:14:05.000Z","endedAt":"2026-11-12T09:02:05.000Z","durationSeconds":2880,"dual":false,"yourLang":"nb","visuals":[{"file":"photo_01.jpg","takenAt":"2026-11-12T08:20:00.000Z","source":"camera","status":"described"}],"calendarEvent":{"provider":"google","id":"ev-1","title":"Fjordlys kvartal","start":"2026-11-12T08:00:00Z","end":"2026-11-12T09:00:00Z","conference":null,"link":null,"organizer":"Line Jacobsen","attendees":[{"email":"ola@example.com","name":"Ola Nordmann","response":"accepted"},{"email":"anne@example.com","name":null,"response":"accepted"},{"email":"kari@example.com","name":"Kari Nordmann","response":"accepted"}]},"someFutureField":{"x":1}}"#,
    );
    write(
        &d,
        "transcript.txt",
        "# Meeting: Kundemøte Fjordlys\n\
         # Participants: Kari Nordmann, Per Sørensen; kari nordmann\n\
         # Topic: Pris for neste år\n\
         ----------------------------------------\n\
         [09:14:05] Hei og velkommen til møtet.\n\
         [09:14:20] Prisen for andre år må vi se på.\n\
         [09:15:02] Kari ringer Sørensen i morgen.\n\
         [09:16:00] Line Jacobsen tar referatet.\n",
    );
    write(
        &d,
        "notes.txt",
        "[09:20:00] Så bra.\n\
         [09:21:00] Han sa nei.\n\
         [09:22:00] Vi får svar.\n\
         [09:23:00] Far kommer.\n\
         [09:24:00] Mote og klær.\n\
         [09:25:00] Kafé? Nei, café Lyst.\n",
    );
    write(&d, "summary_nb.txt", "Møtet handlet om prisen.\n");
    write(&d, "visual.txt", "[09:20:00] photo_01.jpg: En tavle med tall.\n");
    write(&d, "photo_01.jpg", [0xFFu8, 0xD8, 0xFF, 0xE0]);

    let d = e.join(DUAL);
    write(
        &d,
        "meeting.json",
        r#"{"schemaVersion":2,"name":"Weekly with Acme","participants":"Jane Roe; John Doe","startedAt":"2026-11-03T14:00:00.000Z","endedAt":"2026-11-03T14:31:00.000Z","dual":true,"yourLang":"en","theirLang":"en","visuals":[{"file":"photo_01.png","takenAt":"2026-11-03T14:05:00.000Z","source":"screen","status":"described","kind":"screenshot"},{"file":"photo_02.jpg","takenAt":"2026-11-03T14:06:00.000Z","source":"camera","status":"described"}]}"#,
    );
    write(
        &d,
        "transcript.txt",
        "[14:00:05] YOU: Thanks for joining, let us talk about pricing for the second year today.\n\
         [14:00:20] YOU: We can keep the price flat if the volume grows over the next two quarters and the team stays the same size as it is now.\n\
         [14:00:30] YOU: Our second point is the onboarding plan for new users, which needs a clear owner, a short checklist and a weekly call until the first month is over for everyone.\n\
         [14:00:41] THEM: The pricing sounds fair, but we need the trial to be longer.\n\
         [14:01:02] THEM: Can you send the numbers by Friday?\n\
         [14:02:10] YOU: Yes, I will send them tonight.\n\
         [14:03:00] YOU: zebracorn half writ",
    );
    write(
        &d,
        "notes.txt",
        "[14:10:00] The price of the thing went up.\r\n[14:11:00] Send the contract to Jane.\r\n[14:12:00] The prime minister was mentioned.\r\n",
    );
    write(
        &d,
        "visual.txt",
        "[14:05:00] photo_01.png: Slide: Pricing tiers ¶ Basic 49 ¶ Pro 99\n\
         [14:06:00] photo_02.jpg: A whiteboard with a timeline.\n",
    );
    write(
        &d,
        "summary_en.txt",
        format!(
            "Weekly with Acme.\n\nThe team agreed on pricing for the second year.\nJane will send the contract.\n\n{}\n{}\n{}\n",
            words("milestone", 50),
            words("milestone", 50),
            words("milestone", 30)
        ),
    );
    write(
        &d,
        "translated_nb.txt",
        "[14:00:06] [src 1] Takk for at dere ble med, la oss snakke om prisen for andre år.\n\
         [14:00:42] [src 4,5] Prisingen høres rimelig ut.\n",
    );
    write(&d, "assist.txt", "[14:20:00] kvasirord question\n");
    write(&d, "sync.json", r#"{"markorord":true}"#);
    write(&d, "storage-sync.json", r#"{"files":{}}"#);
    write(&d, "audio_them.mp3", [0x49u8, 0x44, 0x33]);
    write(&d, "photo_01.png", [0x89u8, 0x50, 0x4E, 0x47]);
    write(&d, "photo_02.jpg", [0xFFu8, 0xD8, 0xFF, 0xE0]);

    let d = e.join(UPLOAD);
    write(
        &d,
        "meeting.json",
        "{\"schemaVersion\":2,\"name\":\"Styremøte opptak\",\"source\":\"file-upload\",\"startedAt\":\"2026-10-02T12:30:00.000Z\",\"participants\":\"Anne Hansen\\nBjørn Berg ; ;  \"}",
    );
    write(&d, "transcript.txt", "[00:00:01] Velkommen til styremøtet.\n[00:00:09] Pris og kunde er tema.\n");
    write(&d, "photo_01.jpg", [0xFFu8, 0xD8]);
    write(&d, "photo_02.jpg", [0xFFu8, 0xD8]);

    let d = e.join(LINK);
    write(&d, "import.json", r#"{"url":"https://example.com/v/1","durationS":300}"#);
    write(&d, "meeting.json", r#"{"schemaVersion":2,"name":"Webinar om priser","startedAt":"2026-09-20T08:15:00.000Z"}"#);
    write(&d, "transcript.txt", "[00:00:03] Velkommen til webinaret.\n");

    let d = e.join(ACCOUNT);
    write(&d, "arvid-account.json", r#"{"arvidAccount":true,"eventId":"m-1"}"#);
    write(
        &d,
        "meeting.json",
        r#"{"schemaVersion":2,"name":"Kontomøte","startedAt":"2026-09-15T06:00:00.000Z","endedAt":"2026-09-15T06:20:00.000Z","recordedBy":"arvid-open"}"#,
    );
    write(&d, "transcript.txt", "[08:00:01] Status for prosjektet.\n");

    let d = e.join(ASK);
    write(&d, "meeting.json", r#"{"schemaVersion":2,"source":"ask","startedAt":"2026-11-01T11:00:00.000Z"}"#);
    write(&d, "assist.txt", "[12:00:00] kvasirord\n");

    let d = e.join(BROKEN);
    write(&d, "meeting.json", r#"{"schemaVersion":2,"name":"Halv"#);
    write(&d, "transcript.txt", "[09:00:01] Notat om budsjettet.\n");

    let d = e.join(NO_META);
    write(&d, "transcript.txt", "[09:30:00] Gammelt opptak.\n");

    write(&e.join(AUDIO_ONLY), "audio_source.mp3", [0x49u8, 0x44, 0x33]);
    write(&e.join(HIDDEN), "meeting.json", r#"{"schemaVersion":2,"name":"Skjult"}"#);
    write(&e.join(HIDDEN), "transcript.txt", "[10:00:00] skjultord\n");
    write(&e.join(DOTS), "meeting.json", r#"{"schemaVersion":2,"name":"Topunkt"}"#);
    write(&e.join(DOTS), "transcript.txt", "[10:00:00] punktord\n");
    write(e, "stray.txt", "[10:00:00] strayord\n");
    f
}

/// A meeting folder outside `events` and a link to it under `events` (`LINKED`); a link to a text file outside the
/// meeting as the Norwegian meeting's `summary_en.txt`. Unix only (a Windows link needs a privilege the test runner
/// may not have).
#[cfg(unix)]
pub fn link_outside(f: &Fixture) {
    let outside = f.dir.path().join("outside").join("utenfor_2026-01-01_000000");
    write(&outside, "meeting.json", r#"{"schemaVersion":2,"name":"Utenfor"}"#);
    write(&outside, "transcript.txt", "[10:00:00] utenforord\n");
    std::os::unix::fs::symlink(&outside, f.events.join(LINKED)).unwrap();
    let text = f.dir.path().join("outside").join("lenketekst.txt");
    write(text.parent().unwrap(), "lenketekst.txt", "lenkeord\n");
    std::os::unix::fs::symlink(&text, f.folder(NORWEGIAN).join("summary_en.txt")).unwrap();
}
