//! The team connection's small state file (`file::STATE_FILE`): read and written only under `team/`.

use std::path::Path;
use std::sync::Mutex;

use crate::calendar::lock;
use crate::setup_import::write_one;

use super::file::STATE_FILE;
use super::refusal::Record;

/// One change at a time: a read-change-write never interleaves with another.
static WRITING: Mutex<()> = Mutex::new(());

/// Missing or damaged reads as empty.
pub(crate) fn load(dir: &Path) -> Record {
    std::fs::read_to_string(dir.join(STATE_FILE)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

pub(crate) fn save(dir: &Path, rec: &Record) -> Result<(), String> {
    let text = serde_json::to_string(rec).map_err(|_| "The team state cannot be saved".to_string())?;
    std::fs::create_dir_all(dir).map_err(|_| "The team state cannot be saved".to_string())?;
    write_one(dir, STATE_FILE, &text).map_err(|_| "The team state cannot be saved".to_string())
}

/// Changes the record and saves it when it changed; answers whether it did.
pub(crate) fn update(dir: &Path, f: impl FnOnce(&mut Record)) -> bool {
    let _one = lock(&WRITING);
    let old = load(dir);
    let mut new = old.clone();
    f(&mut new);
    new != old && save(dir, &new).is_ok()
}
