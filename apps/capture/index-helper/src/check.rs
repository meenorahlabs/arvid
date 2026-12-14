//! `arvid-index check <folder>`: reads a folder of meeting folders with the index's own reader into a temporary index
//! that is removed afterwards, and prints which folders were read fine, which couldn't be read, which are not
//! meetings, which were read only in part and which were passed over without looking, each with its plain reason. It
//! writes nothing in the folder, keeps no log and prints nothing on stderr. It runs the scan only, never the picture
//! pass. Exit 0 when no folder couldn't be read, 1 when some couldn't, 2 for a wrong call (in `main`), 3 when the
//! folder itself can't be opened or the temporary index can't be made.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::folder::plain_name;
use crate::outcomes::{Change, Code};
use crate::scan::{self, ScanError, ScanObserver};
use crate::store::{Store, StoreError};

const MAC_NOTE: &str = "On a Mac, \"isn't allowed\" here can be about Terminal: allow Terminal to open this folder under System Settings > Privacy & Security > Files & Folders (or Full Disk Access), then check again.\n";

#[derive(Debug)]
pub struct Report {
    pub text: String,
    pub code: i32,
}

/// Folders the index passes over without looking.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Passed {
    Link,
    Hidden,
    NameNotUsable,
}

impl Passed {
    fn word(self) -> &'static str {
        match self {
            Passed::Link => "link",
            Passed::Hidden => "hidden",
            Passed::NameNotUsable => "name_not_usable",
        }
    }

    fn sentence(self) -> &'static str {
        match self {
            Passed::Link => "This is a link to a folder elsewhere; Arvid reads only real folders, so copy the folder itself.",
            Passed::Hidden => "Its name starts with a dot, so Arvid treats it as hidden.",
            Passed::NameNotUsable => "Arvid can't use this folder name (it has a colon, two dots in a row, or characters it can't read).",
        }
    }
}

/// Removes the temporary folder, with everything in it, when dropped.
struct Remove(PathBuf);

impl Drop for Remove {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Collects the outcome changes and passes everything else on to the caller's observer.
struct Collect<'a> {
    obs: &'a mut dyn ScanObserver,
    changes: Vec<Change>,
}

impl ScanObserver for Collect<'_> {
    fn progress(&mut self, done: usize, total: usize) {
        self.obs.progress(done, total);
    }
    fn should_stop(&self) -> bool {
        self.obs.should_stop()
    }
    fn after_read(&mut self, meeting: &str) {
        self.obs.after_read(meeting);
    }
    fn before_read(&mut self, meeting: &str) -> io::Result<()> {
        self.obs.before_read(meeting)
    }
    fn outcome_changed(&mut self, change: &Change) {
        self.changes.push(change.clone());
    }
}

fn stopped(text: String) -> Report {
    Report { text, code: 3 }
}

fn open_failed(folder: &Path, word: &str, mac_note: bool) -> Report {
    let mut text = format!("Arvid couldn't open the folder {} ({word}).\n", folder.display());
    if mac_note && word == "denied" {
        text.push_str(MAC_NOTE);
    }
    stopped(text)
}

fn temp_failed(kind: ErrorKind) -> Report {
    stopped(format!("Arvid couldn't make its temporary index ({kind:?}).\n"))
}

pub fn check(folder: &Path, temp: &Path, obs: &mut dyn ScanObserver, text_cap: usize, mac_note: bool) -> Report {
    let entries = match fs::read_dir(folder) {
        Ok(e) => e,
        Err(e) => {
            let word = match e.kind() {
                ErrorKind::NotFound => "missing",
                ErrorKind::PermissionDenied => "denied",
                _ if !folder.is_dir() => "not_a_folder",
                _ => "read_error",
            };
            return open_failed(folder, word, mac_note);
        }
    };

    static COUNTER: AtomicUsize = AtomicUsize::new(0);
    let scratch = temp.join(format!("arvid-index-check-{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst)));
    if let Err(e) = fs::create_dir(&scratch) {
        return temp_failed(e.kind());
    }
    // Made before the store, so the store is closed before the folder is removed, also when a panic unwinds.
    let _remove = Remove(scratch.clone());
    let mut store = match Store::open(&scratch.join("meetings.sqlite")) {
        Ok((store, _)) => store,
        Err(StoreError::Io(e)) => return temp_failed(e.kind()),
        Err(_) => return temp_failed(ErrorKind::Other),
    };

    // Every top-level folder or link, with the reason it is passed over without looking, if it is.
    let mut found: BTreeMap<Vec<u8>, (String, Option<Passed>)> = BTreeMap::new();
    for entry in entries.flatten() {
        let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
        let kind = meta.file_type();
        if !kind.is_dir() && !kind.is_symlink() {
            continue;
        }
        let name = entry.file_name();
        let shown = name.to_string_lossy().into_owned();
        let passed = if kind.is_symlink() {
            Some(Passed::Link)
        } else {
            match name.to_str() {
                Some(n) if n.starts_with('.') => Some(Passed::Hidden),
                Some(n) if plain_name(n) => None,
                _ => Some(Passed::NameNotUsable),
            }
        };
        found.insert(shown.as_bytes().to_vec(), (shown, passed));
    }

    let mut collect = Collect { obs, changes: Vec::new() };
    match scan::scan(&mut store, folder, text_cap, &mut collect) {
        Ok(_) => {}
        Err(ScanError::EventsUnreadable(reason)) => {
            let word = match reason {
                scan::UnreadableReason::Missing => "missing",
                scan::UnreadableReason::Denied => "denied",
                scan::UnreadableReason::Other => "read_error",
            };
            return open_failed(folder, word, mac_note);
        }
        Err(ScanError::Stopped) => return temp_failed(ErrorKind::Interrupted),
        Err(ScanError::Store(StoreError::Io(e))) => return temp_failed(e.kind()),
        Err(ScanError::Store(_)) => return temp_failed(ErrorKind::Other),
    }

    // Items by folder name (bytes), then by code in `Code::ALL` order; each folder once.
    let mut items: BTreeMap<Vec<u8>, BTreeMap<Code, Vec<String>>> = BTreeMap::new();
    for change in &collect.changes {
        let (name, code, files) = match change {
            Change::Unreadable { folder, code, .. } | Change::NotAMeeting { folder, code } => (folder, *code, Vec::new()),
            Change::ReadInPart { folder, code, files } => (folder, *code, files.clone()),
            Change::Resolved { .. } => continue,
        };
        items.entry(name.as_bytes().to_vec()).or_default().insert(code, files);
    }

    let mut unreadable = Vec::new();
    let mut not_meetings = Vec::new();
    let mut in_part = Vec::new();
    let mut passed_over = Vec::new();
    let mut read_fine = 0usize;
    let mut denied = false;
    for (key, (name, passed)) in &found {
        if let Some(p) = passed {
            passed_over.push((name.clone(), p.sentence(), p.word().to_string()));
            continue;
        }
        let Some(codes) = items.get(key) else {
            read_fine += 1;
            continue;
        };
        for (code, files) in codes {
            let word = if *code == Code::TextCut && !files.is_empty() {
                format!("{}: {}", code.word(), files.join(", "))
            } else {
                code.word().to_string()
            };
            let item = (name.clone(), code.sentence(), word);
            let list = match code {
                Code::Denied | Code::Missing | Code::ReadError | Code::NewerFormat => {
                    denied |= *code == Code::Denied;
                    0
                }
                Code::NoMeetingFiles | Code::HelpQuestion => 1,
                Code::DetailsUnreadable | Code::TextCut => 2,
            };
            match list {
                0 => unreadable.push(item),
                1 => not_meetings.push(item),
                _ => in_part.push(item),
            }
        }
    }

    let count = |items: &[(String, &str, String)]| items.iter().map(|i| &i.0).collect::<BTreeSet<_>>().len();
    let lines = |items: &[(String, &str, String)]| -> String {
        items.iter().map(|(name, sentence, word)| format!("  {name}: {sentence} ({word})\n")).collect()
    };
    let plural = |n: usize, one: &str, many: &str| if n == 1 { format!("1 {one}") } else { format!("{n} {many}") };

    let total = found.len();
    let mut text = format!("Checked with Arvid's own reader: {}\nFound {}\n\n", folder.display(), plural(total, "folder.", "folders."));
    text.push_str(&format!("{read_fine} read fine.\n\n"));
    if !unreadable.is_empty() {
        text.push_str(&format!("{} couldn't be read:\n{}", count(&unreadable), lines(&unreadable)));
        if mac_note && denied {
            text.push_str(MAC_NOTE);
        }
        text.push('\n');
    }
    for (list, one, many) in [
        (&not_meetings, "is not a meeting:", "are not meetings:"),
        (&in_part, "was read only in part:", "were read only in part:"),
        (&passed_over, "was passed over without looking:", "were passed over without looking:"),
    ] {
        if !list.is_empty() {
            text.push_str(&format!("{}\n{}\n", plural(count(list), one, many), lines(list)));
        }
    }
    text.push_str("Nothing was written in this folder.\n");
    Report { text, code: i32::from(!unreadable.is_empty()) }
}

pub fn run(folder: &Path) -> i32 {
    let report = check(folder, &std::env::temp_dir(), &mut (), scan::MAX_TEXT_BYTES, cfg!(target_os = "macos"));
    print!("{}", report.text);
    report.code
}
