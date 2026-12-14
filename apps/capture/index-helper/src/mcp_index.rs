//! The door's one way into the index: a read-only connection, opened for each call and dropped by the caller before
//! the answer is written. The door never makes the index, its folder or any file: a missing index is `no_index`, and
//! every other state of the file is a code of its own (`index_busy`, `not_arvid_index`, `index_older`,
//! `index_newer`, `index_damaged`).

use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, ErrorCode, OpenFlags};

use crate::{APPLICATION_ID, INDEX_VERSION};

/// The tool error's code for an SQLite error, by its primary code: busy or locked is `index_busy`, not a database is
/// `not_arvid_index`, cannot open is `no_index` when the file is gone by now, anything else `index_damaged`.
pub fn code(e: &rusqlite::Error, path: &Path) -> &'static str {
    match e {
        rusqlite::Error::SqliteFailure(f, _) => match f.code {
            ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked => "index_busy",
            ErrorCode::NotADatabase => "not_arvid_index",
            ErrorCode::CannotOpen if matches!(fs::symlink_metadata(path), Err(e) if e.kind() == ErrorKind::NotFound) => "no_index",
            _ => "index_damaged",
        },
        _ => "index_damaged",
    }
}

/// The index at `path`, read only (`SQLITE_OPEN_READ_ONLY`, never `CREATE`), with `query_only` on and a 2 s
/// `busy_timeout`, its application id and version checked. `Err` is the tool error's code.
pub fn open(path: &Path) -> Result<Connection, &'static str> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Err("no_index"),
        Err(_) => return Err("index_damaged"),
        Ok(m) if m.len() == 0 => return Err("index_busy"),
        Ok(_) => {}
    }
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|e| code(&e, path))?;
    conn.busy_timeout(Duration::from_millis(2000)).map_err(|e| code(&e, path))?;
    conn.execute_batch("PRAGMA query_only = 1").map_err(|e| code(&e, path))?;
    let pragma = |name: &str| conn.query_row(&format!("PRAGMA {name}"), [], |r| r.get::<_, i32>(0)).map_err(|e| code(&e, path));
    if pragma("application_id")? != APPLICATION_ID {
        return Err("not_arvid_index");
    }
    match pragma("user_version")? {
        v if v < INDEX_VERSION => Err("index_older"),
        v if v > INDEX_VERSION => Err("index_newer"),
        _ => Ok(conn),
    }
}
