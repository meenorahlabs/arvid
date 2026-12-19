//! The index file `meetings.sqlite`, which is only ever a copy of the meeting folders, and the empty `vectors.sqlite`
//! beside it. A file with a wrong id or version, a damaged one or one that is not a database is deleted and made
//! again, and only the three names of the index (the file, its `-wal` and its `-shm`).

use std::ffi::OsStr;
use std::fs::{self, DirBuilder, OpenOptions};
use std::io;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, ErrorCode, OpenFlags};

use crate::{APPLICATION_ID, INDEX_FILE, INDEX_VERSION, VECTORS_FILE, VECTORS_VERSION};

const SCHEMA: &str = include_str!("schema.sql");
const VECTORS: &str = include_str!("vectors.sql");
const BUSY: Duration = Duration::from_millis(5000);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Opened {
    Created,
    Kept,
    Rebuilt(RebuildReason),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RebuildReason {
    WrongApplication,
    WrongVersion,
    Damaged,
    NotADatabase,
    TeamLeft,
}

#[derive(Debug)]
pub enum StoreError {
    BadName,
    ReadersOpen,
    Io(io::Error),
    Sqlite(rusqlite::Error),
}

impl From<io::Error> for StoreError {
    fn from(e: io::Error) -> Self {
        StoreError::Io(e)
    }
}

impl From<rusqlite::Error> for StoreError {
    fn from(e: rusqlite::Error) -> Self {
        StoreError::Sqlite(e)
    }
}

/// The write connection to the index.
pub struct Store {
    path: PathBuf,
    conn: Connection,
    readers: Arc<AtomicUsize>,
}

/// A read-only connection to the index; the store counts the ones that are alive.
pub struct Reader {
    conn: Option<Connection>,
    live: Arc<AtomicUsize>,
}

impl Deref for Reader {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        self.conn.as_ref().expect("a reader holds its connection until it is dropped")
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        self.conn.take();
        self.live.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Store {
    /// Opens the index, making it when it is missing and making it again when it cannot be kept.
    pub fn open(index: &Path) -> Result<(Store, Opened), StoreError> {
        if index.file_name() != Some(OsStr::new(INDEX_FILE)) {
            return Err(StoreError::BadName);
        }
        if let Some(dir) = index.parent().filter(|d| !d.as_os_str().is_empty()) {
            make_dir(dir)?;
        }
        let present = fs::metadata(index).is_ok_and(|m| m.len() > 0);
        let (conn, opened) = if present {
            match check(index)? {
                Ok(conn) => (conn, Opened::Kept),
                Err(reason) => (remade(index)?, Opened::Rebuilt(reason)),
            }
        } else {
            (remade(index)?, Opened::Created)
        };
        ensure_vectors(index)?;
        Ok((Store { path: index.to_path_buf(), conn, readers: Arc::new(AtomicUsize::new(0)) }, opened))
    }

    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn reader(&self) -> Result<Reader, StoreError> {
        let conn = Connection::open_with_flags(&self.path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
        conn.busy_timeout(BUSY)?;
        self.readers.fetch_add(1, Ordering::SeqCst);
        Ok(Reader { conn: Some(conn), live: self.readers.clone() })
    }

    /// Closes the write connection, deletes the index's three files and makes the file again, empty. Refused, with
    /// nothing touched, while a reader of this store is alive. The old file is never read.
    pub fn remake(&mut self) -> Result<(), StoreError> {
        if self.readers.load(Ordering::SeqCst) > 0 {
            return Err(StoreError::ReadersOpen);
        }
        self.conn = Connection::open_in_memory()?;
        self.conn = remade(&self.path)?;
        Ok(())
    }
}

/// The file `vectors.sqlite` in the index's folder.
pub fn vectors_path(index: &Path) -> PathBuf {
    index.with_file_name(VECTORS_FILE)
}

/// Asks both full-text tables to check themselves against the `passages` table.
pub fn integrity_check(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("INSERT INTO passages_word(passages_word) VALUES('integrity-check')", [])?;
    conn.execute("INSERT INTO passages_fuzzy(passages_fuzzy) VALUES('integrity-check')", [])?;
    Ok(())
}

fn code(e: &rusqlite::Error) -> Option<ErrorCode> {
    match e {
        rusqlite::Error::SqliteFailure(f, _) => Some(f.code),
        _ => None,
    }
}

/// True for `SQLITE_CORRUPT` and `SQLITE_NOTADB`.
pub fn is_corruption(e: &rusqlite::Error) -> bool {
    matches!(code(e), Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recovery {
    Rebuild,
    Unavailable,
}

/// What a run has seen of corruption: it rebuilds the index once, and after that the index is unavailable.
#[derive(Debug, Default)]
pub struct Health {
    rebuilt: bool,
}

impl Health {
    pub fn new() -> Health {
        Health::default()
    }

    pub fn on_corruption(&mut self) -> Recovery {
        if self.rebuilt {
            Recovery::Unavailable
        } else {
            self.rebuilt = true;
            Recovery::Rebuild
        }
    }
}

fn make_dir(dir: &Path) -> io::Result<()> {
    let mut b = DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        b.mode(0o700);
    }
    b.create(dir)
}

/// Makes the file readable by this user only, before SQLite opens it, so its `-wal` and `-shm` get the same mode.
fn create_file(path: &Path, exclusive: bool) -> io::Result<()> {
    let mut o = OpenOptions::new();
    o.write(true);
    if exclusive {
        o.create_new(true);
    } else {
        o.create(true).truncate(false);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    o.open(path).map(drop)
}

fn side(index: &Path, suffix: &str) -> PathBuf {
    let mut s = index.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

fn delete_index_files(index: &Path) -> io::Result<()> {
    for p in [index.to_path_buf(), side(index, "-wal"), side(index, "-shm")] {
        match fs::remove_file(&p) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
    }
    Ok(())
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

fn configure(conn: &Connection) -> rusqlite::Result<()> {
    conn.busy_timeout(BUSY)?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA optimize=0x10002;")
}

/// Why an existing file cannot be kept, or `None`.
fn probe(conn: &Connection) -> rusqlite::Result<Option<RebuildReason>> {
    let app: i32 = conn.query_row("PRAGMA application_id", [], |r| r.get(0))?;
    if app != APPLICATION_ID {
        return Ok(Some(RebuildReason::WrongApplication));
    }
    let version: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version != INDEX_VERSION {
        return Ok(Some(RebuildReason::WrongVersion));
    }
    let mut stmt = conn.prepare("PRAGMA quick_check")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
    Ok((rows != ["ok"]).then_some(RebuildReason::Damaged))
}

/// The open connection to a file that can be kept, or the reason it cannot (the connection is closed by then).
fn check(index: &Path) -> Result<Result<Connection, RebuildReason>, StoreError> {
    let conn = Connection::open_with_flags(index, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.busy_timeout(BUSY)?;
    match probe(&conn) {
        Ok(None) => {
            configure(&conn)?;
            Ok(Ok(conn))
        }
        Ok(Some(reason)) => Ok(Err(reason)),
        Err(e) if code(&e) == Some(ErrorCode::NotADatabase) => Ok(Err(RebuildReason::NotADatabase)),
        Err(e) if code(&e) == Some(ErrorCode::DatabaseCorrupt) => Ok(Err(RebuildReason::Damaged)),
        Err(e) => Err(e.into()),
    }
}

/// Deletes whatever is there and makes the index again: the schema, the id, the version and the `meta` rows.
fn remade(index: &Path) -> Result<Connection, StoreError> {
    delete_index_files(index)?;
    create_file(index, false)?;
    let conn = Connection::open_with_flags(index, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    configure(&conn)?;
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(SCHEMA)?;
    tx.execute_batch(&format!("PRAGMA application_id = {APPLICATION_ID}; PRAGMA user_version = {INDEX_VERSION};"))?;
    tx.execute("INSERT INTO meta(key, value) VALUES ('built_at', ?1)", [now_ms().to_string()])?;
    tx.execute("INSERT INTO meta(key, value) SELECT 'sqlite_version', sqlite_version()", [])?;
    tx.commit()?;
    Ok(conn)
}

/// Makes `vectors.sqlite` once, with its two empty tables. A file of that name that is already there is left alone.
fn ensure_vectors(index: &Path) -> Result<(), StoreError> {
    let path = vectors_path(index);
    match create_file(&path, true) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Ok(()),
        Err(e) => return Err(e.into()),
    }
    let made = || -> rusqlite::Result<()> {
        let conn = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
        conn.execute_batch(&format!(
            "BEGIN; {VECTORS} PRAGMA application_id = {APPLICATION_ID}; PRAGMA user_version = {VECTORS_VERSION}; COMMIT;"
        ))
    };
    if let Err(e) = made() {
        let _ = fs::remove_file(&path);
        return Err(e.into());
    }
    Ok(())
}
