//! Keeping the index equal to the meeting folders: a fingerprint per folder (names, sizes and times, no file opened),
//! a scan that reads only the folders whose fingerprint changed, and a rebuild that reads them all. The full-text
//! tables have no triggers: every row of `passages` is entered into and removed from them here, by hand.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, Transaction};

use crate::folder::{self, Kind, MeetingDate, MeetingMeta, MeetingRead, Person, Role};
use crate::outcomes::{read_code, Change, Code};
use crate::passages::{self, Source};
use crate::store::{Store, StoreError};
use crate::team_root;

/// The most bytes of one file's text that are stored and cut into passages.
pub const MAX_TEXT_BYTES: usize = 16 * 1024 * 1024;

pub trait ScanObserver {
    /// Once after each folder that needed a read: how many are read of how many there are to read.
    fn progress(&mut self, _done: usize, _total: usize) {}
    /// Asked before each read; `true` ends the scan, and the meetings done so far stay.
    fn should_stop(&self) -> bool {
        false
    }
    /// After a changed folder's files were read, before its fingerprint is taken again.
    fn after_read(&mut self, _meeting: &str) {}
    /// Asked once before each folder's read; an `Err` is taken as that read's own error (the tests' way to fail a
    /// read where permissions cannot be set).
    fn before_read(&mut self, _meeting: &str) -> io::Result<()> {
        Ok(())
    }
    /// Once for each change of a folder's outcome that this scan makes, after the row that holds it is written.
    fn outcome_changed(&mut self, _change: &crate::outcomes::Change) {}
}

impl ScanObserver for () {}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScanReport {
    pub seen: usize,
    pub added: usize,
    pub changed: usize,
    pub removed: usize,
    pub unchanged: usize,
    pub failed: usize,
    pub changed_during_read: usize,
    pub ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnreadableReason {
    Missing,
    Denied,
    Other,
}

#[derive(Debug)]
pub enum ScanError {
    EventsUnreadable(UnreadableReason),
    Stopped,
    Store(StoreError),
}

impl From<rusqlite::Error> for ScanError {
    fn from(e: rusqlite::Error) -> Self {
        ScanError::Store(StoreError::Sqlite(e))
    }
}

fn unreadable(e: io::Error) -> ScanError {
    ScanError::EventsUnreadable(match e.kind() {
        ErrorKind::NotFound => UnreadableReason::Missing,
        ErrorKind::PermissionDenied => UnreadableReason::Denied,
        _ => UnreadableReason::Other,
    })
}

fn is_photo(name: &str) -> bool {
    let Some((stem, ext)) = name.strip_prefix("photo_").and_then(|r| r.split_once('.')) else { return false };
    !stem.is_empty() && stem.bytes().all(|b| b.is_ascii_digit()) && !ext.is_empty() && ext.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// SHA-256 hex of the sorted lines `name\tsize\tmtime_ns` of the regular files that decide what the index holds.
pub fn fingerprint(dir: &Path) -> io::Result<String> {
    let mut lines = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
        let counts = matches!(name.as_str(), "meeting.json" | "import.json" | "arvid-account.json" | team_root::KEPT_FILE)
            || passages::file_kind(&name).is_some()
            || is_photo(&name);
        let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
        if counts && meta.file_type().is_file() {
            let ns = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as i64);
            lines.push(format!("{name}\t{}\t{ns}", meta.len()));
        }
    }
    lines.sort();
    Ok(passages::sha(&lines.join("\n")))
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

fn kind_str(k: Kind) -> &'static str {
    match k {
        Kind::Live => "live",
        Kind::Upload => "upload",
        Kind::Link => "link",
    }
}

fn role_str(r: Role) -> &'static str {
    match r {
        Role::Participant => "participant",
        Role::Organizer => "organizer",
        Role::Attendee => "attendee",
    }
}

fn source_str(s: Source) -> &'static str {
    match s {
        Source::Title => "title",
        Source::Transcript => "transcript",
        Source::Notes => "notes",
        Source::Visual => "visual",
        Source::Summary => "summary",
        Source::Translation => "translation",
        Source::Assistant => "assistant",
    }
}

fn prints(conn: &Connection, sql: &str) -> rusqlite::Result<HashMap<String, String>> {
    conn.prepare(sql)?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
}

/// A stored meeting's list fields, for a folder whose `meeting.json` no longer parses.
fn stored_meta(conn: &Connection, id: &str) -> rusqlite::Result<Option<MeetingMeta>> {
    let sql = "SELECT title, date_ms, date_source, length_s, ended, kind, account, photos, screenshots, meta_ok, topic, refs, dual, \
               strftime('%Y-%m-%d %H:%M:%S', date_ms / 1000, 'unixepoch', 'localtime') FROM meetings WHERE id = ?1";
    let found = conn
        .query_row(sql, [id], |r| {
            let (ms, source, local): (i64, String, String) = (r.get(1)?, r.get(2)?, r.get(13)?);
            let kind: String = r.get(5)?;
            Ok(MeetingMeta {
                id: id.to_string(),
                title: r.get(0)?,
                date: match source.as_str() {
                    "meta" => MeetingDate::Utc(ms),
                    "folder" => MeetingDate::Local(local),
                    _ => MeetingDate::Modified(ms),
                },
                length_s: r.get(3)?,
                ended: r.get(4)?,
                kind: match kind.as_str() {
                    "upload" => Kind::Upload,
                    "link" => Kind::Link,
                    _ => Kind::Live,
                },
                account: r.get(6)?,
                people: Vec::new(),
                photos: r.get(7)?,
                screenshots: r.get(8)?,
                meta_ok: r.get(9)?,
                topic: r.get(10)?,
                references: r.get(11)?,
                dual: r.get(12)?,
            })
        })
        .optional()?;
    let Some(mut meta) = found else { return Ok(None) };
    let mut stmt = conn.prepare("SELECT name, key, role FROM people WHERE meeting_id = ?1 ORDER BY pos")?;
    meta.people = stmt
        .query_map([id], |r| {
            let role: String = r.get(2)?;
            let role = match role.as_str() {
                "organizer" => Role::Organizer,
                "attendee" => Role::Attendee,
                _ => Role::Participant,
            };
            Ok(Person { name: r.get(0)?, key: r.get(1)?, role })
        })?
        .collect::<Result<_, _>>()?;
    Ok(Some(meta))
}

/// Removes a meeting's rows, entering each old passage's `delete` into both full-text tables first.
fn clear_meeting(tx: &Transaction, id: &str) -> rusqlite::Result<()> {
    let old: Vec<(i64, Option<String>, Option<String>)> = tx
        .prepare("SELECT id, title, body FROM passages WHERE meeting_id = ?1")?
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<Result<_, _>>()?;
    for (rowid, title, body) in old {
        for table in ["passages_word", "passages_fuzzy"] {
            let sql = format!("INSERT INTO {table}({table}, rowid, title, body) VALUES ('delete', ?1, ?2, ?3)");
            tx.execute(&sql, params![rowid, title, body])?;
        }
    }
    for table in ["passages", "people", "files"] {
        tx.execute(&format!("DELETE FROM {table} WHERE meeting_id = ?1"), [id])?;
    }
    tx.execute("DELETE FROM meetings WHERE id = ?1", [id])?;
    Ok(())
}

/// Writes one meeting read from its folder: the row, its people, each file with the text its passages were cut from,
/// and the passages with their full-text rows.
fn store_meeting(tx: &Transaction, read: &MeetingRead, dir: &Path, fingerprint: &str, cut: &[String]) -> rusqlite::Result<()> {
    let m = &read.meta;
    let by = m.id.split_once('/').map(|(email, _)| email);
    let by_name = by.and_then(|_| team_root::recorded_by_name(dir));
    let (date_ms, date_source) = match &m.date {
        MeetingDate::Utc(ms) => (*ms, "meta"),
        MeetingDate::Modified(ms) => (*ms, "modified"),
        MeetingDate::Local(s) => {
            let ms: Option<i64> = tx.query_row("SELECT unixepoch(?1, 'utc') * 1000", [s], |r| r.get(0))?;
            (ms.unwrap_or(0), "folder")
        }
    };
    tx.execute(
        "INSERT INTO meetings (id, title, date_ms, date_source, length_s, ended, kind, account, photos, screenshots, meta_ok, topic, \
         refs, dual, fingerprint, indexed_at, cut, mine, recorded_by, recorded_by_name) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)",
        params![
            m.id, m.title, date_ms, date_source, m.length_s, m.ended, kind_str(m.kind), m.account, m.photos, m.screenshots,
            m.meta_ok, m.topic, m.references, m.dual, fingerprint, now_ms(), cut.join("\n"), by.is_none(), by, by_name
        ],
    )?;
    for (pos, p) in m.people.iter().enumerate() {
        tx.execute(
            "INSERT INTO people (meeting_id, name, key, role, pos) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![m.id, p.name, p.key, role_str(p.role), pos as i64],
        )?;
    }
    for f in &read.files {
        tx.execute(
            "INSERT INTO files (meeting_id, name, size, mtime_ns, text) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![m.id, f.name, f.size as i64, f.mtime_ns, f.text],
        )?;
    }
    for p in &read.passages {
        tx.execute(
            "INSERT INTO passages (meeting_id, file, source, lang, line_start, line_end, at, speaker, photo, visual_kind, title, body, \
             text_sha) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                m.id, p.file, source_str(p.source), p.lang, p.line_start, p.line_end, p.at, p.speaker, p.photo, p.visual_kind, p.title,
                p.body, p.text_sha
            ],
        )?;
        let rowid = tx.last_insert_rowid();
        for table in ["passages_word", "passages_fuzzy"] {
            tx.execute(&format!("INSERT INTO {table}(rowid, title, body) VALUES (?1, ?2, ?3)"), params![rowid, p.title, p.body])?;
        }
    }
    Ok(())
}

/// The reasons a meeting read in part holds: its details file, and the files cut at the text cap.
fn part_codes(meta_ok: bool, cut: &[String]) -> Vec<Code> {
    let mut v = Vec::new();
    if !meta_ok {
        v.push(Code::DetailsUnreadable);
    }
    if !cut.is_empty() {
        v.push(Code::TextCut);
    }
    v
}

/// Keeps that a folder could not be read and tells the observer, only when it had no reason or another one.
fn record_failure(
    conn: &Connection,
    obs: &mut dyn ScanObserver,
    unread: &mut HashMap<String, Code>,
    name: &str,
    code: Code,
    error_kind: String,
    os_error: Option<i32>,
) -> rusqlite::Result<()> {
    if unread.get(name) == Some(&code) {
        return Ok(());
    }
    conn.execute("INSERT OR REPLACE INTO unreadable (id, code, since) VALUES (?1, ?2, ?3)", params![name, code.word(), now_ms()])?;
    unread.insert(name.to_string(), code);
    obs.outcome_changed(&Change::Unreadable { folder: name.to_string(), code, error_kind, os_error });
    Ok(())
}

/// Brings the index equal to the person's own folders under `events`.
pub fn scan(store: &mut Store, events: &Path, text_cap: usize, obs: &mut dyn ScanObserver) -> Result<ScanReport, ScanError> {
    scan_with(store, events, None, text_cap, obs)
}

/// Brings the index equal to the folders under `events` and, when given, the team area, reading only the folders whose
/// fingerprint changed. A team folder that is missing is an empty one.
pub fn scan_with(store: &mut Store, events: &Path, team: Option<&Path>, text_cap: usize, obs: &mut dyn ScanObserver) -> Result<ScanReport, ScanError> {
    scan_from(store, events, team, text_cap, false, obs)
}

/// The scan; `rebuilt` is true when every table was just emptied, so no key of an earlier meeting may stay in the
/// statistics.
fn scan_from(store: &mut Store, events: &Path, team: Option<&Path>, text_cap: usize, rebuilt: bool, obs: &mut dyn ScanObserver) -> Result<ScanReport, ScanError> {
    let started = Instant::now();
    let mut names = folder::list_folders(events).map_err(unreadable)?;
    if let Some(t) = team {
        names.extend(team_root::list_team(t).unwrap_or_default());
    }
    let resolved = |name: &str| if name.contains('/') { team.and_then(|t| team_root::resolve_team(t, name)) } else { folder::resolve(events, name) };
    let conn = store.conn();
    let mut meetings = prints(conn, "SELECT id, fingerprint FROM meetings")?;
    let mut parts: HashMap<String, (bool, Vec<String>)> = HashMap::new();
    for row in conn.prepare("SELECT id, meta_ok, cut FROM meetings")?.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?, r.get::<_, String>(2)?))
    })? {
        let (id, ok, cut) = row?;
        parts.insert(id, (ok, cut.split('\n').filter(|s| !s.is_empty()).map(str::to_string).collect()));
    }
    let word_code = |w: String, fallback: Code| Code::from_word(&w).unwrap_or(fallback);
    let mut skipped: HashMap<String, (String, Code)> = HashMap::new();
    for row in conn.prepare("SELECT id, fingerprint, code FROM skipped")?.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
    })? {
        let (id, fp, code) = row?;
        skipped.insert(id, (fp, word_code(code, Code::NoMeetingFiles)));
    }
    let mut unread: HashMap<String, Code> = HashMap::new();
    for row in conn.prepare("SELECT id, code FROM unreadable")?.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (id, code) = row?;
        unread.insert(id, word_code(code, Code::ReadError));
    }
    let mut report = ScanReport::default();

    // The cheap pass: which folders need a read. A folder with a reason "couldn't be read" is read again whenever its
    // fingerprint can be taken, whatever it was when it was stored.
    let mut todo: Vec<(String, PathBuf, String)> = Vec::new();
    for name in &names {
        let print = match resolved(name) {
            None => Err((Code::Missing, "NotFound".to_string(), None)),
            Some(dir) => fingerprint(&dir).map(|fp| (dir, fp)).map_err(|e| (read_code(&e), format!("{:?}", e.kind()), e.raw_os_error())),
        };
        let (dir, fp) = match print {
            Ok(p) => p,
            Err((code, kind, os)) => {
                report.failed += 1;
                report.seen += usize::from(meetings.contains_key(name));
                record_failure(conn, obs, &mut unread, name, code, kind, os)?;
                continue;
            }
        };
        if unread.contains_key(name) {
            todo.push((name.clone(), dir, fp));
        } else if meetings.get(name) == Some(&fp) {
            report.seen += 1;
            report.unchanged += 1;
        } else if skipped.get(name).map(|s| &s.0) != Some(&fp) {
            todo.push((name.clone(), dir, fp));
        }
    }

    // Folders that are gone.
    let listed: HashSet<&String> = names.iter().collect();
    let gone: BTreeSet<String> = meetings.keys().chain(skipped.keys()).chain(unread.keys()).filter(|id| !listed.contains(id)).cloned().collect();
    // Set when a row holding a folder's id was deleted: the statistics keep whole index keys, so they are made again.
    let dropped_id = !gone.is_empty();
    for id in gone {
        let mut was: Vec<Code> = Vec::new();
        was.extend(unread.remove(&id));
        was.extend(skipped.remove(&id).map(|s| s.1));
        if let Some((ok, cut)) = parts.remove(&id) {
            was.extend(part_codes(ok, &cut));
        }
        let tx = conn.unchecked_transaction()?;
        if meetings.remove(&id).is_some() {
            clear_meeting(&tx, &id)?;
            report.removed += 1;
        }
        tx.execute("DELETE FROM skipped WHERE id = ?1", [&id])?;
        tx.execute("DELETE FROM unreadable WHERE id = ?1", [&id])?;
        tx.commit()?;
        for was in was {
            obs.outcome_changed(&Change::Resolved { folder: id.clone(), was, gone: true });
        }
    }

    let total = todo.len();
    for (i, (name, dir, fp)) in todo.into_iter().enumerate() {
        if obs.should_stop() {
            return Err(ScanError::Stopped);
        }
        let had = meetings.contains_key(&name);
        let previous = if had { stored_meta(conn, &name)? } else { None };
        let leaf = name.rsplit('/').next().unwrap_or(&name);
        let result = obs.before_read(&name).and_then(|()| {
            folder::read_meeting(&dir, leaf, previous.as_ref(), text_cap).map(|r| {
                r.map(|mut m| {
                    m.meta.id = name.clone();
                    m
                })
            })
        });
        match result {
            Err(e) => {
                report.failed += 1;
                report.seen += usize::from(had);
                record_failure(conn, obs, &mut unread, &name, read_code(&e), format!("{:?}", e.kind()), e.raw_os_error())?;
            }
            Ok(read) => {
                obs.after_read(&name);
                if fingerprint(&dir).map_or(true, |now| now != fp) {
                    report.changed_during_read += 1;
                }
                // Codes that leave this folder, and the ones that appear or change, told after the commit.
                let mut left: Vec<Code> = Vec::new();
                let mut news: Vec<Change> = Vec::new();
                let tx = conn.unchecked_transaction()?;
                if let Some(code) = unread.remove(&name) {
                    tx.execute("DELETE FROM unreadable WHERE id = ?1", [&name])?;
                    left.push(code);
                }
                let before = if had { parts.get(&name).cloned() } else { None };
                match read {
                    None => {
                        let regular = fs::symlink_metadata(dir.join("meeting.json")).is_ok_and(|m| m.file_type().is_file());
                        let code = if regular { Code::HelpQuestion } else { Code::NoMeetingFiles };
                        if had {
                            clear_meeting(&tx, &name)?;
                            meetings.remove(&name);
                            parts.remove(&name);
                            report.removed += 1;
                            if let Some((ok, cut)) = &before {
                                left.extend(part_codes(*ok, cut));
                            }
                        }
                        tx.execute(
                            "INSERT OR REPLACE INTO skipped (id, fingerprint, code) VALUES (?1, ?2, ?3)",
                            params![name, fp, code.word()],
                        )?;
                        let old = skipped.insert(name.clone(), (fp.clone(), code));
                        if old.map(|s| s.1) != Some(code) {
                            news.push(Change::NotAMeeting { folder: name.clone(), code });
                        }
                    }
                    Some(read) => {
                        let cut: Vec<String> = read.files.iter().filter(|f| f.size > text_cap as u64).map(|f| f.name.clone()).collect();
                        let ok = read.meta.meta_ok;
                        clear_meeting(&tx, &name)?;
                        store_meeting(&tx, &read, &dir, &fp, &cut)?;
                        tx.execute("DELETE FROM skipped WHERE id = ?1", [&name])?;
                        left.extend(skipped.remove(&name).map(|s| s.1));
                        let (old_ok, old_cut) = before.unwrap_or((true, Vec::new()));
                        if !ok && old_ok {
                            news.push(Change::ReadInPart { folder: name.clone(), code: Code::DetailsUnreadable, files: Vec::new() });
                        } else if ok && !old_ok {
                            left.push(Code::DetailsUnreadable);
                        }
                        if cut != old_cut {
                            if cut.is_empty() {
                                left.push(Code::TextCut);
                            } else {
                                news.push(Change::ReadInPart { folder: name.clone(), code: Code::TextCut, files: cut.clone() });
                            }
                        }
                        parts.insert(name.clone(), (ok, cut));
                        let old_fp = meetings.insert(name.clone(), fp.clone());
                        report.seen += 1;
                        if !had {
                            report.added += 1;
                        } else if old_fp.as_deref() == Some(fp.as_str()) {
                            report.unchanged += 1;
                        } else {
                            report.changed += 1;
                        }
                    }
                }
                tx.commit()?;
                for was in left {
                    obs.outcome_changed(&Change::Resolved { folder: name.clone(), was, gone: false });
                }
                for change in &news {
                    obs.outcome_changed(change);
                }
            }
        }
        obs.progress(i + 1, total);
    }

    conn.execute(
        "INSERT INTO meta (key, value) VALUES ('last_read_at', ?1), ('events', ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![now_ms().to_string(), events.to_string_lossy()],
    )?;
    match team {
        Some(t) => conn.execute(
            "INSERT INTO meta (key, value) VALUES ('team', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            [t.to_string_lossy()],
        )?,
        None => conn.execute("DELETE FROM meta WHERE key = 'team'", [])?,
    };
    if rebuilt || dropped_id || report.removed > 0 {
        // A bare ANALYZE replaces the sample keys, which a meeting that left would otherwise stay in.
        conn.execute_batch("ANALYZE")?;
    } else if report.added + report.changed > 0 {
        conn.execute_batch("PRAGMA optimize=0x10002")?;
    }
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
    report.ms = started.elapsed().as_millis() as u64;
    Ok(report)
}

/// Empties every table and scans, so every folder is read again. The file itself is kept.
pub fn rebuild(store: &mut Store, events: &Path, text_cap: usize, obs: &mut dyn ScanObserver) -> Result<ScanReport, ScanError> {
    rebuild_with(store, events, None, text_cap, obs)
}

/// `rebuild` that reads the team area too.
pub fn rebuild_with(store: &mut Store, events: &Path, team: Option<&Path>, text_cap: usize, obs: &mut dyn ScanObserver) -> Result<ScanReport, ScanError> {
    folder::list_folders(events).map_err(unreadable)?;
    {
        let tx = store.conn().unchecked_transaction()?;
        for table in ["passages_word", "passages_fuzzy"] {
            tx.execute(&format!("INSERT INTO {table}({table}) VALUES ('delete-all')"), [])?;
        }
        for table in ["passages", "people", "files", "meetings", "skipped", "unreadable"] {
            tx.execute(&format!("DELETE FROM {table}"), [])?;
        }
        tx.commit()?;
    }
    scan_from(store, events, team, text_cap, true, obs)
}
