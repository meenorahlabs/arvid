//! Importing the setup (Direct mode): either the two cloud files, or one Arvid account file. `setup_check` says where
//! meetings would go, `setup_save` writes the files and puts them in force. Stateless: `save` validates again from
//! the texts. Every command refuses, in this order and before anything is read: Direct mode off, a caller that is not
//! `main`, a meeting that runs, a login that is Loading, SigningIn or SignedIn, a Keychain delete still pending. The
//! last refusal and the reload happen under ONE hold of the login lock (`admitted`, `login::reload_under`), so no
//! sign-in, launch read or refresh can begin between them.
//!
//! An Arvid account file that names the account's website instead of a key (`arvid.site`) is also one file, its own
//! pick (`Picked::Site`): it holds no key, so its import makes no Keychain call and takes no gate. `ai.json` is
//! written from the two parsed addresses (`save_site`), and the key comes later by Connect.
//!
//! An Arvid account file (`vendor: "arvid"`, an address and a key) is one file. Its key goes into the Keychain
//! (`save_account`, the only path here that reaches it) before `ai.json` is written, and `ai.json` is written from the
//! parsed address, never from the imported text, so it holds no key. Whenever `ai.json` is not written the previous
//! item comes back, so the old `ai.json` and the old key stay a working pair. If Arvid stops between the two writes,
//! the new item stays beside the old `ai.json`; Start then refuses unless the two name the same server, and
//! importing the file again repairs it. The Keychain runs on the blocking pool
//! (`setup_save` is async), never on the main thread and never under the login lock.

use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Window};

use crate::ai::config::{self as ai_config, parse};
use crate::ai::provider::Vendor;
use crate::ai::AiState;
use crate::calendar::client_config::{self, OVERRIDE_FILE};
use crate::calendar::lock;
use crate::direct_mode;
use crate::login::setup::{setup_from, Destination, SetupOutcome};
use crate::login::{delete_account, read_account, write_account, LoginInner, LoginState, Status, StoredAccount};
use crate::panel::MAIN_LABEL;
use crate::shell::ShellState;

const MAX_BYTES: usize = 64 * 1024;
const PICK_BOTH: &str = "Pick both setup files: ai.json and oauth-clients.json";
const PICK_ONE_ACCOUNT: &str = "An Arvid account setup is one file: pick only that file";
const MEETING_RUNS: &str = "Stop the meeting first, then import new setup files";

#[derive(Clone, Deserialize)]
pub struct SetupFile {
    pub name: String,
    pub text: String,
}

/// The text can hold Google's `clientSecret`: Debug shows the name and the length only.
impl std::fmt::Debug for SetupFile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SetupFile").field("name", &self.name).field("text_len", &self.text.len()).finish()
    }
}

/// What the person confirms before anything is saved: where meetings go and which directory signs them in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Preview {
    pub destination: Destination,
    /// The account website's host, for a setup file that names one; `None` for every other file.
    pub site: Option<String>,
}

/// A file name safe to show in a one-line error: letters, digits and `._- `, at most 40 characters.
fn shown(name: &str) -> String {
    let s: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ' ')).take(40).collect();
    if s.is_empty() { "file".into() } else { s }
}

/// What was picked: the two cloud files, or one Arvid account file. The account text holds the key, so `Debug` shows
/// only which kind and how long.
#[derive(Clone, PartialEq, Eq)]
pub(crate) enum Picked {
    Cloud { ai: String, clients: String },
    Account { ai: String },
    /// An account file that names the account's website and holds no key.
    Site { ai: String },
}

impl std::fmt::Debug for Picked {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Picked::Cloud { ai, clients } => f.debug_struct("Cloud").field("ai_len", &ai.len()).field("clients_len", &clients.len()).finish(),
            Picked::Account { ai } => f.debug_struct("Account").field("ai_len", &ai.len()).finish(),
            Picked::Site { ai } => f.debug_struct("Site").field("ai_len", &ai.len()).finish(),
        }
    }
}

/// Finds the files by content, not by name: a `vendor` key is `ai.json`, a `google` or `microsoft` key is
/// `oauth-clients.json`. Exactly one of each (`Cloud`), or one file whose vendor is `arvid` and nothing else
/// (`Account`). Errors name the file and never echo it.
pub(crate) fn classify(files: &[SetupFile]) -> Result<Picked, String> {
    let (mut ai, mut clients) = (Vec::new(), Vec::new());
    let (mut account, mut site) = (false, false);
    for file in files {
        let name = shown(&file.name);
        if file.text.len() > MAX_BYTES {
            return Err(format!("{name}: larger than 64 KiB"));
        }
        let v: serde_json::Value = serde_json::from_str(&file.text).map_err(|_| format!("{name}: not valid JSON"))?;
        let Some(obj) = v.as_object() else { return Err(format!("{name}: not valid JSON")) };
        if obj.contains_key("vendor") {
            account |= obj["vendor"].as_str() == Some("arvid");
            site |= obj["vendor"].as_str() == Some("arvid") && obj.get("arvid").and_then(|b| b.as_object()).is_some_and(|b| b.contains_key("site"));
            ai.push(&file.text);
        } else if obj.contains_key("google") || obj.contains_key("microsoft") {
            clients.push(&file.text);
        } else {
            return Err(format!("{name}: not a setup file"));
        }
    }
    if account {
        return match files.len() {
            1 if site => Ok(Picked::Site { ai: files[0].text.clone() }),
            1 => Ok(Picked::Account { ai: files[0].text.clone() }),
            _ => Err(PICK_ONE_ACCOUNT.into()),
        };
    }
    match (ai.as_slice(), clients.as_slice()) {
        ([a], [c]) => Ok(Picked::Cloud { ai: (*a).clone(), clients: (*c).clone() }),
        _ => Err(PICK_BOTH.into()),
    }
}

/// The new `oauth-clients.json`: the existing file's keys stay (a calendar's `google`), each imported key replaces
/// the same key. An existing file nothing can read is replaced by the import.
pub(crate) fn merge_clients(existing: Option<&str>, imported: &str) -> Result<String, String> {
    let new: serde_json::Value = serde_json::from_str(imported).map_err(|_| "oauth-clients.json: not valid JSON".to_string())?;
    let Some(new) = new.as_object() else { return Err("oauth-clients.json: not valid JSON".into()) };
    let mut merged = existing
        .and_then(|t| serde_json::from_str::<serde_json::Value>(t).ok())
        .and_then(|v| if let serde_json::Value::Object(m) = v { Some(m) } else { None })
        .unwrap_or_default();
    for (k, v) in new {
        merged.insert(k.clone(), v.clone());
    }
    let mut out = serde_json::to_string_pretty(&merged).map_err(|_| "oauth-clients.json: cannot be written".to_string())?;
    out.push('\n');
    Ok(out)
}

/// The launch's own `setup_from` over the imported texts alone (no baked client: a stricter check than the launch),
/// so an import that passes is a setup that starts. Errors are the launch's reasons, already prefixed.
pub(crate) fn preview(ai: &str, clients: &str) -> Result<Preview, String> {
    match setup_from(true, || Some(parse(ai)), || None, Some(clients), (None, None)) {
        SetupOutcome::Ready(_, destination) => Ok(Preview { destination, site: None }),
        SetupOutcome::Invalid(why) => Err(why),
        SetupOutcome::None => Err(PICK_BOTH.into()),
        // `classify` sends an account file to `preview_account`; two cloud files never make one.
        SetupOutcome::Account(_) => Err(PICK_BOTH.into()),
    }
}

/// An account file: the launch's `setup_from` over its text alone, and the key checked too, so a file without a valid
/// key is refused at the check and not only at the save. The key itself never leaves this function. Errors are
/// already prefixed and name no value.
pub(crate) fn preview_account(ai: &str) -> Result<Preview, String> {
    checked_account(ai).map(|(destination, _, _)| Preview { destination, site: None })
}

/// An account file that names the website: the launch's `setup_from` over its text alone must give `Account`, the
/// file holds no key (the key comes by Connect), and the website must be there. Returns the preview and the two
/// parsed addresses. Errors are already prefixed and name no value.
fn checked_site(ai: &str) -> Result<(Preview, String, String), String> {
    let v: serde_json::Value = serde_json::from_str(ai).map_err(|_| "ai.json: not valid JSON".to_string())?;
    if v["arvid"].as_object().is_some_and(|b| b.contains_key("key")) {
        return Err("ai.json: an Arvid account file with a website holds no key".into());
    }
    let destination = match setup_from(true, || Some(parse(ai)), || None, None, (None, None)) {
        SetupOutcome::Account(destination) => destination,
        SetupOutcome::Invalid(why) => return Err(why),
        SetupOutcome::Ready(..) | SetupOutcome::None => return Err("ai.json: not an Arvid account setup".into()),
    };
    match parse(ai).map(|f| f.vendor) {
        Ok(Vendor::Arvid(c)) => match (c.site_host().map(str::to_string), c.site) {
            (Some(host), Some(site)) => Ok((Preview { destination, site: Some(host) }, site, c.server)),
            _ => Err("ai.json: an Arvid account file with a website needs the website".into()),
        },
        Ok(_) => Err("ai.json: not an Arvid account setup".into()),
        Err(e) => Err(format!("ai.json: {}", config_why(e))),
    }
}

/// `preview` for an account file that names the website.
pub(crate) fn preview_site(ai: &str) -> Result<Preview, String> {
    checked_site(ai).map(|(preview, _, _)| preview)
}

/// The one check of an account text, shared by the preview and the save so the two cannot drift: the destination,
/// the address and the key. The key stays inside the returned tuple.
fn checked_account(ai: &str) -> Result<(Destination, String, String), String> {
    let destination = match setup_from(true, || Some(parse(ai)), || None, None, (None, None)) {
        SetupOutcome::Account(destination) => destination,
        SetupOutcome::Invalid(why) => return Err(why),
        SetupOutcome::Ready(..) | SetupOutcome::None => return Err("ai.json: not an Arvid account setup".into()),
    };
    let server = match parse(ai).map(|f| f.vendor) {
        Ok(Vendor::Arvid(c)) => c.server,
        Ok(_) => return Err("ai.json: not an Arvid account setup".into()),
        Err(e) => return Err(format!("ai.json: {}", config_why(e))),
    };
    let key = ai_config::import_key(ai).map_err(|e| format!("ai.json: {}", config_why(e)))?;
    Ok((destination, server, key))
}

fn config_why(e: ai_config::ConfigError) -> String {
    match e {
        ai_config::ConfigError::Invalid(why) => why,
        ai_config::ConfigError::Missing => "no setup".into(),
    }
}

/// `preview` for whatever was picked.
pub(crate) fn preview_picked(picked: &Picked) -> Result<Preview, String> {
    match picked {
        Picked::Cloud { ai, clients } => preview(ai, clients),
        Picked::Account { ai } => preview_account(ai),
        Picked::Site { ai } => preview_site(ai),
    }
}

/// The refusals, in order, before `then` runs (and so before anything is read or written). `then` gets the
/// login lock's guard, taken for the status check and not let go until `then` returns: the status cannot change
/// between the check and what `then` does with it.
pub(crate) fn admitted<'a, T>(
    direct: bool,
    label: &str,
    busy: bool,
    inner: &'a Mutex<LoginInner>,
    then: impl FnOnce(MutexGuard<'a, LoginInner>) -> Result<T, String>,
) -> Result<T, String> {
    if !direct {
        return Err("Direct mode is off".into());
    }
    if label != MAIN_LABEL {
        return Err("Only the main window can import setup files".into());
    }
    if busy {
        return Err(MEETING_RUNS.into());
    }
    let guard = lock(inner);
    if matches!(guard.status, Status::Loading | Status::SigningIn | Status::SignedIn { .. }) {
        return Err("Sign out first, then import new setup files".into());
    }
    if guard.pending_deletes > 0 {
        return Err("Arvid is still removing the old sign-in. Try again in a moment".into());
    }
    then(guard)
}

/// One file: a temporary file in the same folder (mode 0600), then a rename over the target.
pub(crate) fn write_one(dir: &Path, name: &str, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = dir.join(format!(".{name}.tmp"));
    let _ = std::fs::remove_file(&tmp);   // a leftover keeps its old mode if reused: start from a new file
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let result = (|| {
        let mut f = opts.open(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        std::fs::rename(&tmp, dir.join(name))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// Writes both files into `dir` (created if missing): `ai.json` replaced, `oauth-clients.json` as already merged.
pub(crate) fn write_files(dir: &Path, ai: &str, merged_clients: &str) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|_| "The app-data folder cannot be created".to_string())?;
    let ai_name = ai_config::FILE;
    write_one(dir, ai_name, ai).map_err(|_| format!("{ai_name}: cannot be saved"))?;
    write_one(dir, OVERRIDE_FILE, merged_clients).map_err(|_| format!("{OVERRIDE_FILE}: cannot be saved"))
}

/// The Keychain's three calls for the account item, so `save_account` can be tested without a Keychain.
pub(crate) trait AccountStore {
    fn read(&self) -> Result<Option<StoredAccount>, String>;
    fn write(&self, account: &StoredAccount) -> Result<(), String>;
    /// `Some(n)`: the Keychain's code; `None`: no code.
    fn delete(&self) -> Result<(), Option<i32>>;
}

/// The real item (`login::secrets`).
pub(crate) struct KeychainAccount;

impl AccountStore for KeychainAccount {
    fn read(&self) -> Result<Option<StoredAccount>, String> {
        read_account()
    }
    fn write(&self, account: &StoredAccount) -> Result<(), String> {
        write_account(account)
    }
    fn delete(&self) -> Result<(), Option<i32>> {
        delete_account()
    }
}

/// `ai.json` alone, replaced (the account import writes no clients file).
fn write_ai_file(dir: &Path, text: &str) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|_| "The app-data folder cannot be created".to_string())?;
    let name = ai_config::FILE;
    write_one(dir, name, text).map_err(|_| format!("{name}: cannot be saved"))
}

/// The saved `ai.json` of an account: written from the parsed address, never from the imported text, so no key.
fn account_ai_json(server: &str) -> String {
    let server = serde_json::to_string(server).unwrap_or_default();
    format!("{{\"vendor\":\"arvid\",\"arvid\":{{\"server\":{server}}}}}\n")
}

/// The saved `ai.json` of an account that names its website: written from the parsed addresses, and no key.
pub(crate) fn site_ai_json(site: &str, server: &str) -> String {
    let (site, server) = (serde_json::to_string(site).unwrap_or_default(), serde_json::to_string(server).unwrap_or_default());
    format!("{{\"vendor\":\"arvid\",\"arvid\":{{\"site\":{site},\"server\":{server}}}}}\n")
}

/// Puts a website setup in force: validates again from the text and writes `ai.json` from the parsed values. There
/// is no key to keep, so no Keychain call and no gate.
pub(crate) fn save_site(ai: &str, write_ai: impl FnOnce(&str) -> Result<(), String>) -> Result<(), String> {
    let (_, site, server) = checked_site(ai)?;
    write_ai(&site_ai_json(&site, &server))
}

/// Puts an account in force, after the first refusals (`admitted`, which let go of the login lock) have passed.
/// 1. Validates again from the text (`parse` and `import_key`). 2. Takes the secrets gate and reads the previous item;
/// a read that fails stops with nothing written. 3. Writes the item, and writes nothing else if that fails. 4. Runs
/// the refusals again (`refuse` takes the login lock); a refusal puts the previous item back and writes nothing.
/// 5. Writes `ai.json` (`write_ai`); a failure lets go of the lock, puts the previous item back and reloads (`reload`).
/// 6. On success, `commit` (forget and reload) gets the lock's guard. The item is written before `ai.json`, and
/// whenever `ai.json` is not written the old item comes back. The order is always the gate, then the lock.
pub(crate) fn save_account<G>(
    ai: &str,
    gate: &Mutex<()>,
    store: &impl AccountStore,
    refuse: impl Fn() -> Result<G, String>,
    write_ai: impl FnOnce(&str) -> Result<(), String>,
    reload: impl FnOnce(),
    commit: impl FnOnce(G),
) -> Result<(), String> {
    let (_, server, key) = checked_account(ai)?;
    let text = account_ai_json(&server);
    let _gate = lock(gate);
    let previous = store.read().map_err(|_| "The saved key could not be read on this computer".to_string())?;
    store.write(&StoredAccount { server, key }).map_err(|_| "The key could not be saved on this computer".to_string())?;
    let put_back = |why: String| -> String {
        let restored = match &previous {
            Some(old) => store.write(old).is_ok(),
            None => store.delete().is_ok(),
        };
        if restored {
            why
        } else {
            format!("{why}, and the previous key could not be put back. Import the setup file again")
        }
    };
    let guard = match refuse() {
        Ok(g) => g,
        Err(why) => return Err(put_back(why)),
    };
    if let Err(why) = write_ai(&text) {
        drop(guard);
        let why = put_back(why);
        reload();
        return Err(why);
    }
    commit(guard);
    Ok(())
}

#[tauri::command]
pub fn setup_check(window: Window, files: Vec<SetupFile>) -> Result<Preview, String> {
    let state = window.state::<LoginState>();
    let busy = window.state::<ShellState>().any_busy();
    admitted(direct_mode::on(), window.label(), busy, &state.inner, |_guard| preview_picked(&classify(&files)?))
}

/// The whole save, on the blocking pool: the Keychain must not run on the main thread, which is where a sync Tauri
/// command runs.
fn save_blocking(app: &AppHandle, label: &str, files: &[SetupFile]) -> Result<(), String> {
    let state = app.state::<LoginState>();
    let busy = || app.state::<ShellState>().any_busy();
    // A cloud import does what it always did, under the one hold of the login lock. An account import lets go of
    // the lock after the first refusals and does its Keychain work in `save_account`.
    let account = admitted(direct_mode::on(), label, busy(), &state.inner, |guard| {
        let picked = classify(files)?;
        preview_picked(&picked)?;
        match picked {
            Picked::Account { ai } => {
                drop(guard);
                Ok(Some(ai))
            }
            Picked::Site { ai } => {
                let dir = app.path().app_data_dir().map_err(|_| "The app-data folder is unknown".to_string())?;
                let written = save_site(&ai, |t| write_ai_file(&dir, t));
                app.state::<AiState>().forget();
                crate::login::reload_under(app, guard);
                written.map(|()| None)
            }
            Picked::Cloud { ai, clients } => {
                let dir = app.path().app_data_dir().map_err(|_| "The app-data folder is unknown".to_string())?;
                let existing = client_config::read_override_file(app);
                let merged = merge_clients(existing.as_deref(), &clients)?;
                let written = write_files(&dir, &ai, &merged);
                app.state::<AiState>().forget();
                crate::login::reload_under(app, guard);
                written.map(|()| None)
            }
        }
    })?;
    let Some(ai) = account else { return Ok(()) };
    let dir = app.path().app_data_dir().map_err(|_| "The app-data folder is unknown".to_string())?;
    save_account(
        &ai,
        &state.secrets_gate,
        &KeychainAccount,
        || admitted(direct_mode::on(), label, busy(), &state.inner, |guard| Ok(guard)),
        |text| write_ai_file(&dir, text),
        || {
            app.state::<AiState>().forget();
            crate::login::reload_under(app, lock(&state.inner));
        },
        |guard| {
            app.state::<AiState>().forget();
            crate::login::reload_under(app, guard);
        },
    )
}

/// Validates again from the texts, writes, and reloads the login under the guard that admitted it. A write that
/// fails halfway still reloads (the row follows what is on disk) and reports the error.
#[tauri::command]
pub async fn setup_save(window: Window, files: Vec<SetupFile>) -> Result<(), String> {
    let app = window.app_handle().clone();
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || save_blocking(&app, &label, &files)).await.map_err(|_| "The import was interrupted".to_string())?
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;
    use crate::login::setup::test_setup;

    const TENANT: &str = "11111111-2222-3333-4444-555555555555";
    const APP: &str = "66666666-7777-8888-9999-000000000000";
    const AZURE_AI: &str = r#"{"vendor":"azure","azure":{"endpoint":"https://acme-ai.services.ai.azure.com","region":"swedencentral","scope":"https://cognitiveservices.azure.com/.default"},"signIn":{"provider":"microsoft","domain":"acme.com"}}"#;
    const GOOGLE_AI: &str = r#"{"vendor":"google","google":{"project":"acme-ai-1","location":"eu"},"signIn":{"provider":"google","domain":"acme.com"}}"#;
    const GOOGLE_CLIENTS: &str = r#"{"google":{"clientId":"gid","clientSecret":"GSECRET"}}"#;

    fn ms_clients() -> String {
        format!(r#"{{"microsoft":{{"tenantId":"{TENANT}","clientId":"{APP}"}}}}"#)
    }

    fn f(name: &str, text: &str) -> SetupFile {
        SetupFile { name: name.into(), text: text.into() }
    }

    fn with(status: Status) -> Mutex<LoginInner> {
        Mutex::new(LoginInner { setup: Some(test_setup()), status, ..LoginInner::default() })
    }

    fn temp(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("arvid-setup-import-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn debug_shows_the_name_and_length_never_the_text() {
        let shown = format!("{:?}", f("oauth-clients.json", GOOGLE_CLIENTS));
        assert!(!shown.contains("GSECRET") && !shown.contains("clientSecret"), "{shown}");
        assert!(shown.contains("oauth-clients.json") && shown.contains(&GOOGLE_CLIENTS.len().to_string()), "{shown}");
    }

    #[test]
    fn the_two_files_are_found_by_content_in_either_order() {
        let ms = ms_clients();
        let want = Picked::Cloud { ai: AZURE_AI.to_string(), clients: ms.clone() };
        assert_eq!(classify(&[f("a.json", AZURE_AI), f("b.json", &ms)]), Ok(want.clone()));
        assert_eq!(classify(&[f("whatever", &ms), f("ai.json", AZURE_AI)]), Ok(want), "names do not matter");
        assert_eq!(classify(&[f("x", GOOGLE_AI), f("y", GOOGLE_CLIENTS)]), Ok(Picked::Cloud { ai: GOOGLE_AI.to_string(), clients: GOOGLE_CLIENTS.to_string() }), "a Google ai.json has a google key but a vendor: still ai.json");
    }

    #[test]
    fn exactly_one_of_each_else_pick_both() {
        let ms = ms_clients();
        for files in [vec![f("a", AZURE_AI)], vec![f("a", &ms)], vec![], vec![f("a", AZURE_AI), f("b", GOOGLE_AI)], vec![f("a", &ms), f("b", GOOGLE_CLIENTS)], vec![f("a", AZURE_AI), f("b", &ms), f("c", &ms)]] {
            assert_eq!(classify(&files), Err(PICK_BOTH.to_string()), "{} files", files.len());
        }
    }

    #[test]
    fn a_bad_file_is_named_and_never_echoed() {
        assert_eq!(classify(&[f("ai.json", "{ secret-ish"), f("o.json", &ms_clients())]), Err("ai.json: not valid JSON".to_string()));
        assert_eq!(classify(&[f("list.json", "[1]"), f("o.json", &ms_clients())]), Err("list.json: not valid JSON".to_string()));
        assert_eq!(classify(&[f("notes.txt", r#"{"hello":"SECRETVALUE"}"#), f("o.json", &ms_clients())]), Err("notes.txt: not a setup file".to_string()));
        let weird = classify(&[f("a/../b\n\u{1b}[31m.json", "x"), f("o", "{}")]).unwrap_err();
        assert!(!weird.contains('\n') && !weird.contains('\u{1b}') && !weird.contains('/'), "{weird:?}");
    }

    #[test]
    fn a_file_over_64_kib_is_refused_by_size() {
        let big = format!(r#"{{"vendor":"google","pad":"{}"}}"#, "x".repeat(MAX_BYTES));
        assert_eq!(classify(&[f("ai.json", &big), f("o.json", &ms_clients())]), Err("ai.json: larger than 64 KiB".to_string()));
        let bare = r#"{"google":{"pad":""}}"#.len();
        let exact = format!(r#"{{"google":{{"pad":"{}"}}}}"#, "x".repeat(MAX_BYTES - bare));
        assert_eq!(exact.len(), MAX_BYTES);
        assert!(classify(&[f("ai.json", AZURE_AI), f("o.json", &exact)]).is_ok(), "at the limit is fine");
    }

    #[test]
    fn the_merge_keeps_other_keys_and_replaces_the_imported_ones() {
        let existing = r#"{"google":{"clientId":"cal","clientSecret":"CAL"},"other":{"a":1}}"#;
        let merged: serde_json::Value = serde_json::from_str(&merge_clients(Some(existing), &ms_clients()).unwrap()).unwrap();
        assert_eq!(merged["google"]["clientId"], "cal", "the calendar's google stays");
        assert_eq!(merged["other"]["a"], 1);
        assert_eq!(merged["microsoft"]["tenantId"], TENANT);
        let merged: serde_json::Value = serde_json::from_str(&merge_clients(Some(existing), GOOGLE_CLIENTS).unwrap()).unwrap();
        assert_eq!(merged["google"]["clientId"], "gid", "an imported key replaces the same key");
        assert_eq!(merged["other"]["a"], 1);
        let fresh: serde_json::Value = serde_json::from_str(&merge_clients(None, &ms_clients()).unwrap()).unwrap();
        assert_eq!(fresh["microsoft"]["clientId"], APP);
        let unreadable: serde_json::Value = serde_json::from_str(&merge_clients(Some("{not json"), &ms_clients()).unwrap()).unwrap();
        assert_eq!(unreadable.as_object().unwrap().len(), 1, "an existing file nothing can read is replaced");
    }

    #[test]
    fn the_preview_holds_host_region_domain_and_tenant() {
        let p = preview(AZURE_AI, &ms_clients()).unwrap().destination;
        assert_eq!((p.vendor, p.host.as_deref(), p.region.as_deref(), p.domain.as_deref(), p.tenant_id.as_deref(), p.provider), ("azure", Some("acme-ai.services.ai.azure.com"), Some("swedencentral"), Some("acme.com"), Some(TENANT), "microsoft"));
        let g = preview(GOOGLE_AI, GOOGLE_CLIENTS).unwrap().destination;
        assert_eq!((g.vendor, g.project.as_deref(), g.region.as_deref(), g.domain.as_deref(), g.tenant_id, g.provider), ("google", Some("acme-ai-1"), Some("eu"), Some("acme.com"), None, "google"));
        let json = serde_json::to_string(&preview(GOOGLE_AI, GOOGLE_CLIENTS).unwrap()).unwrap();
        assert!(!json.contains("GSECRET") && !json.contains("gid"), "{json}");
    }

    #[test]
    fn mismatched_or_invalid_files_are_refused_with_the_launch_reason() {
        assert_eq!(preview(AZURE_AI, GOOGLE_CLIENTS).unwrap_err(), "oauth-clients.json: no Microsoft sign-in in it");
        assert_eq!(preview(GOOGLE_AI, &ms_clients()).unwrap_err(), "oauth-clients.json: no Google sign-in in it");
        let no_domain = r#"{"vendor":"google","google":{"project":"acme-ai-1","location":"eu"}}"#;
        assert_eq!(preview(no_domain, GOOGLE_CLIENTS).unwrap_err(), "ai.json: no sign-in domain. Import the setup files from your IT person again");
        assert_eq!(preview(r#"{"vendor":"nope"}"#, GOOGLE_CLIENTS).unwrap_err(), "ai.json: unknown vendor");
    }

    /// The same texts through `setup_from` as the launch does, so an import that passes is a setup that starts.
    #[test]
    fn what_passes_the_check_is_what_the_launch_makes_ready() {
        let o = setup_from(true, || Some(parse(AZURE_AI)), || panic!("direct mode never reads the sign-in choice"), Some(&ms_clients()), (None, None));
        assert!(matches!(o, SetupOutcome::Ready(..)));
        assert!(preview(AZURE_AI, &ms_clients()).is_ok());
    }

    #[test]
    fn direct_off_and_a_wrong_window_answer_before_anything_is_read() {
        let st = with(Status::SignedOut);
        let ran = Cell::new(false);
        let go = |direct, label: &str| admitted(direct, label, false, &st, |_g| { ran.set(true); Ok(()) });
        assert_eq!(go(false, MAIN_LABEL), Err("Direct mode is off".to_string()));
        assert_eq!(go(true, "panel"), Err("Only the main window can import setup files".to_string()));
        assert!(!ran.get(), "nothing ran");
        assert_eq!(go(false, "panel"), Err("Direct mode is off".to_string()), "Direct off comes first");
        assert_eq!(go(true, MAIN_LABEL), Ok(()));
        assert!(ran.get());
    }

    fn refuses_while(s: Status) {
        let st = with(s.clone());
        let ran = Cell::new(false);
        assert_eq!(admitted(true, MAIN_LABEL, false, &st, |_g| { ran.set(true); Ok(()) }), Err("Sign out first, then import new setup files".to_string()), "{s:?}");
        assert!(!ran.get(), "{s:?}: nothing ran");
    }

    #[test]
    fn an_import_is_refused_while_loading() {
        refuses_while(Status::Loading);
    }

    #[test]
    fn an_import_is_refused_while_signing_in() {
        refuses_while(Status::SigningIn);
    }

    #[test]
    fn an_import_is_refused_while_signed_in() {
        refuses_while(Status::SignedIn { name: "n".into(), email: "e".into() });
    }

    #[test]
    fn signed_out_needs_sign_in_and_unavailable_may_import_and_the_status_is_held() {
        for s in [Status::SignedOut, Status::NeedsSignIn { email: "e".into(), reason: "r".into() }, Status::Unavailable] {
            let st = with(s.clone());
            let got = admitted(true, MAIN_LABEL, false, &st, |g| Ok(g.status.clone()));
            assert_eq!(got, Ok(s));
        }
        // while `then` holds the guard the lock is taken: nothing else can move the status.
        let st = with(Status::SignedOut);
        admitted(true, MAIN_LABEL, false, &st, |_g| { assert!(st.try_lock().is_err(), "the guard is held"); Ok(()) }).unwrap();
    }

    #[test]
    fn the_write_round_trip_uses_the_dev_name_replaces_ai_and_merges_clients() {
        let dir = temp("write").join("not-yet");
        write_files(&dir, AZURE_AI, &ms_clients()).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join(ai_config::FILE)).unwrap(), AZURE_AI);
        assert!(ai_config::load(Some(dir.clone())).is_ok(), "the loader reads what the import wrote");
        let m = merge_clients(std::fs::read_to_string(dir.join(OVERRIDE_FILE)).ok().as_deref(), GOOGLE_CLIENTS).unwrap();
        write_files(&dir, GOOGLE_AI, &m).unwrap();
        assert!(std::fs::read_to_string(dir.join(ai_config::FILE)).unwrap().contains("acme-ai-1"), "ai.json is replaced");
        let c: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join(OVERRIDE_FILE)).unwrap()).unwrap();
        assert!(c["google"].is_object() && c["microsoft"].is_object());
        let names: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        assert_eq!(names.len(), 2, "no temp file is left: {names:?}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for n in [ai_config::FILE, OVERRIDE_FILE] {
                assert_eq!(std::fs::metadata(dir.join(n)).unwrap().permissions().mode() & 0o777, 0o600, "{n}");
            }
        }
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    /// A stale temp file keeps its mode through a reuse; the import starts from a new file.
    #[test]
    #[cfg(unix)]
    fn a_leftover_temp_file_never_decides_the_mode() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp("tmpmode");
        std::fs::create_dir_all(&dir).unwrap();
        let stale = dir.join(format!(".{}.tmp", ai_config::FILE));
        std::fs::write(&stale, "old").unwrap();
        std::fs::set_permissions(&stale, std::fs::Permissions::from_mode(0o644)).unwrap();
        write_files(&dir, AZURE_AI, &ms_clients()).unwrap();
        assert_eq!(std::fs::metadata(dir.join(ai_config::FILE)).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(!stale.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_import_waits_for_a_pending_keychain_delete() {
        let st = with(Status::SignedOut);
        lock(&st).pending_deletes = 1;   // a sign-out decided the delete; its thread has not finished (`gate::delete` lowers it)
        assert_eq!(admitted(true, MAIN_LABEL, false, &st, |_g| Ok(())), Err("Arvid is still removing the old sign-in. Try again in a moment".to_string()));
        lock(&st).pending_deletes = 0;
        assert_eq!(admitted(true, MAIN_LABEL, false, &st, |_g| Ok(())), Ok(()));
    }

    /// No test can see the window label or the second validation, so the source pins them.
    #[test]
    fn both_commands_pass_the_callers_label_and_save_validates_before_it_writes() {
        let prod = include_str!("setup_import.rs").split("#[cfg(test)]\nmod tests").next().unwrap();
        assert_eq!(prod.matches("admitted(direct_mode::on(), window.label(), busy, &state.inner").count(), 1, "the check");
        assert_eq!(prod.matches("admitted(direct_mode::on(), label, busy(), &state.inner").count(), 2, "the save's first and late refusals");
        let save = &prod[prod.find("fn save_blocking").unwrap()..prod.find("pub async fn setup_save").unwrap()];
        let (check, write) = (save.find("preview_picked(&picked)?;").unwrap(), save.find("write_files(").unwrap());
        assert!(check < write, "save validates again before it writes");
        let account = &prod[prod.find("pub(crate) fn save_account").unwrap()..prod.find("pub fn setup_check").unwrap()];
        let (parsed, keyed, gate, item, late, ai_json) = (
            account.find("checked_account(ai)").unwrap(),
            account.find("checked_account(ai)").unwrap(),
            account.find("lock(gate)").unwrap(),
            account.find("store.write(&StoredAccount").unwrap(),
            account.find("refuse()").unwrap(),
            account.find("write_ai(&text)").unwrap(),
        );
        assert_eq!(prod.matches("&state.secrets_gate,").count(), 1, "the real gate, not a fresh mutex, is passed to save_account");
        assert!(prod.contains("let (_, server, key) = checked_account(ai)?;"), "save validates through the preview's own check");
        assert!(parsed < gate && keyed < gate && gate < item && item < late && late < ai_json, "validate, gate, item, late refusals, ai.json");
    }

    #[test]
    fn the_file_names_are_the_ones_the_loaders_read() {
        assert_eq!(OVERRIDE_FILE, "oauth-clients.json");
        assert_eq!(ai_config::FILE, if cfg!(debug_assertions) { "ai.dev.json" } else { "ai.json" });
    }

    /// Only `save_account`, through `AccountStore`, reaches the Keychain, and `setup_save` is async with its whole body on
    /// the blocking pool: a sync command runs on the main thread, where the Keychain must not.
    #[test]
    fn only_save_account_reaches_the_keychain() {
        let prod = include_str!("setup_import.rs").split("#[cfg(test)]\nmod tests").next().unwrap();
        assert_eq!(prod.matches(concat!("keychain", "::")).count() + prod.matches(concat!("secrets", "::")).count(), 0, "no direct Keychain path");
        let store_calls = ["read_account()", "write_account(", "delete_account()"];
        let impl_block = &prod[prod.find("impl AccountStore for KeychainAccount").unwrap()..prod.find("/// `ai.json` alone").unwrap()];
        for call in store_calls {
            assert_eq!(prod.matches(call).count(), 1, "{call} is called once, in the AccountStore impl");
            assert!(impl_block.contains(call), "{call}");
        }
        assert_eq!(prod.matches("&KeychainAccount").count(), 1, "only the save passes the real store");
    }

    #[test]
    fn save_runs_off_the_main_thread() {
        let prod = include_str!("setup_import.rs").split("#[cfg(test)]\nmod tests").next().unwrap();
        assert!(prod.contains("pub async fn setup_save("), "a sync Tauri command runs on the main thread");
        let body = &prod[prod.find("pub async fn setup_save(").unwrap()..];
        let (spawn, work) = (body.find("spawn_blocking(").unwrap(), body.find("save_blocking(").unwrap());
        assert!(spawn < work, "the work is inside spawn_blocking");
        assert_eq!(prod.matches("save_blocking(").count(), 2, "the definition and the one call");
    }

    // ---- An Arvid account file ----

    const ACCOUNT: &str = r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test","key":"arvid_ck_test"}}"#;
    const KEY: &str = "arvid_ck_";

    fn account_item(key: &str) -> StoredAccount {
        StoredAccount { server: "https://gw.example.test".into(), key: key.into() }
    }

    #[test]
    fn one_arvid_file_is_an_account_setup() {
        assert_eq!(classify(&[f("account.json", ACCOUNT)]), Ok(Picked::Account { ai: ACCOUNT.to_string() }));
        let p = preview_picked(&classify(&[f("any name", ACCOUNT)]).unwrap()).unwrap().destination;
        assert_eq!((p.vendor, p.host.as_deref(), p.provider, p.domain, p.tenant_id, p.project, p.region), ("arvid", Some("gw.example.test"), "none", None, None, None, None));
        assert!(format!("{:?}", classify(&[f("a", ACCOUNT)]).unwrap()).find("arvid_ck_test").is_none(), "Debug shows no text");
    }

    #[test]
    fn an_arvid_file_with_another_file_is_refused() {
        let want = Err("An Arvid account setup is one file: pick only that file".to_string());
        for files in [vec![f("a", ACCOUNT), f("b", &ms_clients())], vec![f("a", ACCOUNT), f("b", AZURE_AI)], vec![f("a", ACCOUNT), f("b", ACCOUNT)], vec![f("a", &ms_clients()), f("b", ACCOUNT)]] {
            assert_eq!(classify(&files), want);
        }
        // The cloud rule and its text are as before.
        assert_eq!(classify(&[f("a", AZURE_AI)]), Err(PICK_BOTH.to_string()));
    }

    #[test]
    fn the_account_preview_holds_no_key() {
        let json = serde_json::to_string(&preview_account(ACCOUNT).unwrap()).unwrap();
        assert!(!json.contains(KEY) && !json.contains("\"key\""), "{json}");
        assert!(json.contains("gw.example.test") && json.contains(r#""vendor":"arvid""#), "{json}");
    }

    /// The pattern of `a_bad_file_is_named_and_never_echoed`: no refusal carries the key or text of the file.
    #[test]
    fn an_account_file_is_never_echoed() {
        let bad = |server: &str, key: &str| format!(r#"{{"vendor":"arvid","arvid":{{"server":"{server}","key":"{key}"}}}}"#);
        let cases = [
            bad("http://gw.example.test", "arvid_ck_SECRETVALUE"),
            bad("arvid_ck_SECRETVALUE", "arvid_ck_SECRETVALUE"),
            bad("https://gw.example.test", "SECRETVALUE"),
            bad("https://gw.example.test", "arvid_ck_SECRET VALUE"),
            r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test","key":"arvid_ck_SECRETVALUE"},"signIn":{"provider":"google"}}"#.to_string(),
            r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test","key":"arvid_ck_SECRETVALUE"},"meetingStorage":{}}"#.to_string(),
            r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test","key":"arvid_ck_SECRETVALUE"},"extra":"SECRETVALUE"}"#.to_string(),
            r#"{"vendor":"arvid","arvid":{"server":"https://gw.example.test"}}"#.to_string(),
        ];
        for text in &cases {
            let why = preview_picked(&classify(&[f("account.json", text)]).unwrap()).unwrap_err();
            assert!(!why.contains("SECRETVALUE") && !why.contains(KEY) && !why.contains("gw.example.test"), "{why}");
            let saved = { let st = FakeStore::empty(); save_account(text, &st.gate, &st, || Ok(()), |_| Ok(()), || {}, |_| {}).unwrap_err() };
            assert!(!saved.contains("SECRETVALUE") && !saved.contains(KEY), "{saved}");
        }
        let second = classify(&[f("a", &cases[0]), f("b", &ms_clients())]).unwrap_err();
        assert!(!second.contains("SECRETVALUE"), "{second}");
        let not_json = classify(&[f("a", "arvid_ck_SECRETVALUE")]).unwrap_err();
        assert!(!not_json.contains("SECRETVALUE"), "{not_json}");
    }

    #[test]
    fn the_import_is_refused_while_a_meeting_runs() {
        let st = with(Status::SignedOut);
        let ran = Cell::new(false);
        assert_eq!(admitted(true, MAIN_LABEL, true, &st, |_g| { ran.set(true); Ok(()) }), Err("Stop the meeting first, then import new setup files".to_string()));
        assert!(!ran.get(), "nothing ran");
        assert_eq!(admitted(true, MAIN_LABEL, false, &st, |_g| Ok(())), Ok(()));
    }

    /// Direct off, then the window, then a meeting, then the login, then a pending delete.
    #[test]
    fn the_refusal_order_holds() {
        let st = with(Status::SignedIn { name: "n".into(), email: "e".into() });
        lock(&st).pending_deletes = 1;
        let go = |direct, label: &str, busy| admitted(direct, label, busy, &st, |_g| Ok(())).unwrap_err();
        assert_eq!(go(false, "panel", true), "Direct mode is off");
        assert_eq!(go(true, "panel", true), "Only the main window can import setup files");
        assert_eq!(go(true, MAIN_LABEL, true), "Stop the meeting first, then import new setup files");
        assert_eq!(go(true, MAIN_LABEL, false), "Sign out first, then import new setup files");
        lock(&st).status = Status::SignedOut;
        assert_eq!(go(true, MAIN_LABEL, false), "Arvid is still removing the old sign-in. Try again in a moment");
    }

    /// A store that records its calls in the shared log, and can fail a call.
    struct FakeStore {
        /// The gate `save_account` must hold across every call; each call asserts it is locked.
        gate: Mutex<()>,
        fail_delete: bool,
        item: std::cell::RefCell<Option<StoredAccount>>,
        log: std::rc::Rc<std::cell::RefCell<Vec<String>>>,
        fail_read: bool,
        /// Fails the n-th write (1-based), 0 never.
        fail_write: usize,
        writes: Cell<usize>,
    }

    impl FakeStore {
        fn new(item: Option<StoredAccount>, log: &std::rc::Rc<std::cell::RefCell<Vec<String>>>) -> Self {
            Self { gate: Mutex::new(()), fail_delete: false, item: std::cell::RefCell::new(item), log: log.clone(), fail_read: false, fail_write: 0, writes: Cell::new(0) }
        }
        fn empty() -> Self {
            Self::new(None, &Default::default())
        }
        fn held(&self) -> Option<StoredAccount> {
            self.item.borrow().clone()
        }
    }

    impl AccountStore for FakeStore {
        fn read(&self) -> Result<Option<StoredAccount>, String> {
            assert!(self.gate.try_lock().is_err(), "the secrets gate is held during read");
            self.log.borrow_mut().push("read".into());
            if self.fail_read { Err("keychain: locked".into()) } else { Ok(self.held()) }
        }
        fn write(&self, a: &StoredAccount) -> Result<(), String> {
            assert!(self.gate.try_lock().is_err(), "the secrets gate is held during write");
            self.writes.set(self.writes.get() + 1);
            self.log.borrow_mut().push(format!("write {}", a.key));
            if self.writes.get() == self.fail_write {
                return Err("keychain: denied".into());
            }
            *self.item.borrow_mut() = Some(a.clone());
            Ok(())
        }
        fn delete(&self) -> Result<(), Option<i32>> {
            assert!(self.gate.try_lock().is_err(), "the secrets gate is held during delete");
            self.log.borrow_mut().push("delete".into());
            if self.fail_delete {
                return Err(Some(-25293));
            }
            *self.item.borrow_mut() = None;
            Ok(())
        }
    }

    type Log = std::rc::Rc<std::cell::RefCell<Vec<String>>>;

    /// Runs `save_account`; `refuse_late` makes the second refusal answer, `ai_fails` makes the `ai.json` write fail.
    fn save(store: &FakeStore, log: &Log, refuse_late: bool, ai_fails: bool) -> Result<(), String> {
        let l = |s: &str| log.borrow_mut().push(s.to_string());
        save_account(
            ACCOUNT,
            &store.gate,
            store,
            || if refuse_late { Err("Sign out first, then import new setup files".to_string()) } else { Ok(()) },
            |text| {
                l("ai.json");
                assert!(!text.contains(KEY));
                if ai_fails { Err("ai.json: cannot be saved".into()) } else { Ok(()) }
            },
            || l("reload"),
            |()| l("commit"),
        )
    }

    fn log() -> Log {
        Default::default()
    }

    #[test]
    fn save_account_writes_the_item_before_ai_json() {
        let log = log();
        let store = FakeStore::new(None, &log);
        assert_eq!(save(&store, &log, false, false), Ok(()));
        assert_eq!(*log.borrow(), ["read", "write arvid_ck_test", "ai.json", "commit"]);
        assert_eq!(store.held(), Some(account_item("arvid_ck_test")));
    }

    #[test]
    fn a_failed_ai_json_write_restores_the_previous_item() {
        let log = log();
        let store = FakeStore::new(Some(account_item("arvid_ck_old")), &log);
        assert_eq!(save(&store, &log, false, true), Err("ai.json: cannot be saved".to_string()));
        assert_eq!(store.held(), Some(account_item("arvid_ck_old")), "the old ai.json and the old key stay a working pair");
        assert_eq!(*log.borrow(), ["read", "write arvid_ck_test", "ai.json", "write arvid_ck_old", "reload"], "no commit");
    }

    #[test]
    fn a_late_refusal_restores_the_previous_item_and_writes_nothing() {
        let log = log();
        let store = FakeStore::new(Some(account_item("arvid_ck_old")), &log);
        assert_eq!(save(&store, &log, true, false), Err("Sign out first, then import new setup files".to_string()));
        assert_eq!(store.held(), Some(account_item("arvid_ck_old")));
        assert!(!log.borrow().iter().any(|l| l == "ai.json" || l == "commit"), "{:?}", log.borrow());
    }

    #[test]
    fn a_failed_first_import_leaves_no_item() {
        for (late, ai_fails) in [(false, true), (true, false)] {
            let log = log();
            let store = FakeStore::new(None, &log);
            assert!(save(&store, &log, late, ai_fails).is_err());
            assert_eq!(store.held(), None, "late refusal {late}, ai.json fails {ai_fails}");
            assert!(log.borrow().iter().any(|l| l == "delete"), "the item written for this import is removed");
        }
    }

    #[test]
    fn a_failed_put_back_names_both_failures() {
        let log = log();
        let mut store = FakeStore::new(Some(account_item("arvid_ck_old")), &log);
        store.fail_write = 2;   // the item is written, then the put-back is denied
        let both = Err("ai.json: cannot be saved, and the previous key could not be put back. Import the setup file again".to_string());
        assert_eq!(save(&store, &log, false, true), both);
        // A first import: the cleanup delete is the put-back, and its failure is named too.
        let log: Log = Default::default();
        let mut empty = FakeStore::new(None, &log);
        empty.fail_delete = true;
        assert_eq!(save(&empty, &log, false, true), both);
    }

    #[test]
    fn a_failed_keychain_write_writes_no_ai_json() {
        let log = log();
        let mut store = FakeStore::new(Some(account_item("arvid_ck_old")), &log);
        store.fail_write = 1;
        assert_eq!(save(&store, &log, false, false), Err("The key could not be saved on this computer".to_string()));
        assert_eq!(*log.borrow(), ["read", "write arvid_ck_test"], "no ai.json, no commit, no second write");
        assert_eq!(store.held(), Some(account_item("arvid_ck_old")));
    }

    #[test]
    fn a_failed_keychain_read_stops_before_anything_is_written() {
        let log = log();
        let mut store = FakeStore::new(Some(account_item("arvid_ck_old")), &log);
        store.fail_read = true;
        assert_eq!(save(&store, &log, false, false), Err("The saved key could not be read on this computer".to_string()));
        assert_eq!(*log.borrow(), ["read"]);
    }

    #[test]
    fn the_saved_ai_json_has_no_key() {
        let text = account_ai_json("https://gw.example.test");
        assert_eq!(text, "{\"vendor\":\"arvid\",\"arvid\":{\"server\":\"https://gw.example.test\"}}\n");
        assert!(!text.contains(KEY) && !text.contains("\"key\""), "{text}");
        let dir = temp("account-ai").join("not-yet");
        write_ai_file(&dir, &text).unwrap();
        let written = std::fs::read_to_string(dir.join(ai_config::FILE)).unwrap();
        assert_eq!(written, text);
        assert!(!written.contains(KEY) && !written.contains("\"key\""));
        assert!(matches!(ai_config::load(Some(dir.clone())).map(|f| f.vendor), Ok(Vendor::Arvid(_))), "the loader reads what the import wrote");
        let names: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        assert_eq!(names, [ai_config::FILE.to_string()], "no temp file, no clients file: {names:?}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dir.join(ai_config::FILE)).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    /// Whatever the imported text looks like, what is written comes from the parsed address: a key-shaped extra in the
    /// file never reaches `ai.json`.
    #[test]
    fn what_is_written_is_built_from_the_address_not_the_imported_text() {
        let log = log();
        let written = std::cell::RefCell::new(String::new());
        let store = FakeStore::new(None, &log);
        save_account(ACCOUNT, &store.gate, &store, || Ok(()), |t| { *written.borrow_mut() = t.to_string(); Ok(()) }, || {}, |()| {}).unwrap();
        assert_eq!(*written.borrow(), account_ai_json("https://gw.example.test"));
        assert_ne!(*written.borrow(), ACCOUNT);
    }

    // ---- An Arvid account file that names the account's website (no key) ----

    const SITE: &str = r#"{"vendor":"arvid","arvid":{"site":"https://account.example.test","server":"https://gw.example.test"}}"#;

    #[test]
    fn a_site_file_is_its_own_pick_and_its_preview_names_the_website() {
        assert_eq!(classify(&[f("account.json", SITE)]), Ok(Picked::Site { ai: SITE.to_string() }));
        let p = preview_picked(&classify(&[f("any name", SITE)]).unwrap()).unwrap();
        assert_eq!((p.destination.vendor, p.destination.host.as_deref(), p.destination.provider), ("arvid", Some("gw.example.test"), "none"));
        assert_eq!(p.site.as_deref(), Some("account.example.test"));
        let json = serde_json::to_string(&p).unwrap();
        assert!(json.contains(r#""site":"account.example.test""#) && !json.contains(KEY), "{json}");
        // A key file and a cloud setup name no website.
        assert_eq!(preview_account(ACCOUNT).unwrap().site, None);
        assert_eq!(preview(AZURE_AI, &ms_clients()).unwrap().site, None);
        // A site file picked with another file is refused like a key file, and its Debug shows no text.
        assert_eq!(classify(&[f("a", SITE), f("b", &ms_clients())]), Err(PICK_ONE_ACCOUNT.to_string()));
        assert!(!format!("{:?}", classify(&[f("a", SITE)]).unwrap()).contains("account.example.test"));
    }

    #[test]
    fn a_site_file_with_a_key_or_a_bad_website_is_refused_and_never_echoed() {
        let with = |site: &str, extra: &str| format!(r#"{{"vendor":"arvid","arvid":{{"site":"{site}","server":"https://gw.example.test"{extra}}}}}"#);
        let website = "ai.json: the Arvid account website must be https://<host> with no path";
        let cases = [
            (with("https://account.example.test", r#","key":"arvid_ck_SECRETVALUE""#), "ai.json: an Arvid account file with a website holds no key"),
            (with("http://account.example.test", ""), website),
            (with("https://account.example.test/connect", ""), website),
            (with("arvid_ck_SECRETVALUE", ""), website),
            (r#"{"vendor":"arvid","arvid":{"site":5,"server":"https://gw.example.test"}}"#.to_string(), website),
        ];
        for (text, why) in &cases {
            let got = preview_picked(&classify(&[f("account.json", text)]).unwrap()).unwrap_err();
            assert_eq!(&got, why, "{text}");
            assert!(!got.contains("SECRETVALUE") && !got.contains(KEY) && !got.contains("account.example.test"), "{got}");
        }
    }

    #[test]
    fn the_saved_site_file_holds_both_addresses_and_no_key() {
        let text = site_ai_json("https://account.example.test", "https://gw.example.test");
        assert_eq!(text, "{\"vendor\":\"arvid\",\"arvid\":{\"site\":\"https://account.example.test\",\"server\":\"https://gw.example.test\"}}\n");
        assert!(!text.contains(KEY) && !text.contains("\"key\""), "{text}");
        let f = parse(&text).unwrap();
        assert_eq!(f.vendor, Vendor::Arvid(crate::ai::arvid::Config { server: "https://gw.example.test".into(), site: Some("https://account.example.test".into()) }));
        // The loader reads what the import writes.
        let dir = temp("site-ai").join("not-yet");
        write_ai_file(&dir, &text).unwrap();
        assert!(matches!(ai_config::load(Some(dir.clone())).map(|f| f.vendor), Ok(Vendor::Arvid(crate::ai::arvid::Config { site: Some(_), .. }))));
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    /// A site import validates again, writes `ai.json` from the parsed values, and never reaches the Keychain (only
    /// `save_account` does, `only_save_account_reaches_the_keychain`).
    #[test]
    fn a_site_import_writes_ai_json_from_the_parsed_values_and_makes_no_keychain_call() {
        let written = std::cell::RefCell::new(String::new());
        assert_eq!(save_site(SITE, |t| { *written.borrow_mut() = t.to_string(); Ok(()) }), Ok(()));
        assert_eq!(*written.borrow(), site_ai_json("https://account.example.test", "https://gw.example.test"));
        // A text the check refuses writes nothing.
        let wrote = Cell::new(false);
        let keyed = SITE.replace(r#""server""#, r#""key":"arvid_ck_test","server""#);
        assert_eq!(save_site(&keyed, |_| { wrote.set(true); Ok(()) }), Err("ai.json: an Arvid account file with a website holds no key".to_string()));
        assert!(!wrote.get());
        // A write that fails is the answer.
        assert_eq!(save_site(SITE, |_| Err("ai.json: cannot be saved".into())), Err("ai.json: cannot be saved".to_string()));
        // The source: the save's site branch goes through save_site, which takes no gate and calls no store.
        let prod = include_str!("setup_import.rs").split("#[cfg(test)]\nmod tests").next().unwrap();
        let site_fn = &prod[prod.find("pub(crate) fn save_site").unwrap()..prod.find("pub(crate) fn save_account").unwrap()];
        assert!(!site_fn.contains("store.") && !site_fn.contains("lock(gate)") && !site_fn.contains("_account("), "{site_fn}");
        let save = &prod[prod.find("fn save_blocking").unwrap()..prod.find("pub async fn setup_save").unwrap()];
        assert_eq!(save.matches("save_site(&ai,").count(), 1, "the save's site branch");
    }
}
