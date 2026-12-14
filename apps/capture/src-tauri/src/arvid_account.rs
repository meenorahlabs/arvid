//! The Arvid account at Start: `arvid_account_get` hands the main window the account's server and key, once per
//! Start, to be held in memory only. It is the one place a token is given to a webview: the meeting talks to the
//! account's server from the webview, so the webview must hold the key for that meeting. The pure core
//! `account_for_start` refuses, in this order: Direct mode off, a caller that is not the main window, a setup that is
//! not an Arvid account, a missing or unreadable item, and an item whose server is not the one in `ai.json`, so the
//! key goes only to the address the person confirmed at import. The Keychain read runs on the blocking pool with no
//! lock held. Nothing here reads the build flag; `direct_mode::on()` is asked at the call.

use serde::Serialize;
use tauri::{Manager, Window};

use crate::ai::config::ConfigError;
use crate::ai::provider::Vendor;
use crate::ai::AiState;
use crate::direct_mode;
use crate::login::{read_account, StoredAccount};
use crate::panel::MAIN_LABEL;

const NO_KEY: &str = "The Arvid account key is missing. Import the setup file again";
const NOT_CONNECTED: &str = "This computer is not connected to the Arvid account. Press Connect in Settings";

/// What Start needs. `Debug` is hand-written: the key never prints.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct AccountForStart {
    pub server: String,
    pub key: String,
}

impl std::fmt::Debug for AccountForStart {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AccountForStart").field("server", &self.server).field("key", &"<redacted>").finish()
    }
}

/// `vendor` is `ai.json` and `read` is the Keychain item; each runs only if the refusals before it passed.
pub(crate) fn account_for_start(
    direct: bool,
    label: &str,
    vendor: impl FnOnce() -> Result<Vendor, ConfigError>,
    read: impl FnOnce() -> Result<Option<StoredAccount>, String>,
) -> Result<AccountForStart, String> {
    if !direct {
        return Err("Direct mode is off".into());
    }
    if label != MAIN_LABEL {
        return Err("Only the main window can start a meeting".into());
    }
    let Ok(Vendor::Arvid(config)) = vendor() else { return Err("No Arvid account is set up".into()) };
    match read() {
        Ok(Some(item)) if item.server == config.server => Ok(AccountForStart { server: item.server, key: item.key }),
        // A setup that names the website gets its key by Connect; a key file's words stay "import again".
        _ if config.site.is_some() => Err(NOT_CONNECTED.into()),
        _ => Err(NO_KEY.into()),
    }
}

#[tauri::command]
pub async fn arvid_account_get(window: Window) -> Result<AccountForStart, String> {
    let app = window.app_handle().clone();
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || account_for_start(direct_mode::on(), &label, || app.state::<AiState>().vendor(&app), read_account))
        .await
        .map_err(|_| "The account could not be read".to_string())?
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;
    use crate::ai::arvid::Config;
    use crate::ai::google;

    const SERVER: &str = "https://gw.example.test";

    fn arvid() -> Result<Vendor, ConfigError> {
        Ok(Vendor::Arvid(Config { server: SERVER.into(), site: None }))
    }

    fn item(server: &str) -> Result<Option<StoredAccount>, String> {
        Ok(Some(StoredAccount { server: server.into(), key: "arvid_ck_test".into() }))
    }

    /// Runs the core and says whether the file and the Keychain were asked.
    fn run(direct: bool, label: &str, vendor: Result<Vendor, ConfigError>, stored: Result<Option<StoredAccount>, String>) -> (Result<AccountForStart, String>, bool, bool) {
        let (file_read, key_read) = (Cell::new(false), Cell::new(false));
        let got = account_for_start(direct, label, || { file_read.set(true); vendor }, || { key_read.set(true); stored });
        (got, file_read.get(), key_read.get())
    }

    #[test]
    fn the_start_table() {
        // Direct mode off, then the wrong window: nothing is read.
        assert_eq!(run(false, MAIN_LABEL, arvid(), item(SERVER)), (Err("Direct mode is off".into()), false, false));
        assert_eq!(run(true, "panel", arvid(), item(SERVER)), (Err("Only the main window can start a meeting".into()), false, false));
        assert_eq!(run(false, "panel", arvid(), item(SERVER)).0, Err("Direct mode is off".into()), "Direct off comes first");
        // Not an account: the Keychain is not asked.
        let google = Ok(Vendor::Google(google::Config { project: "acme-ai-1".into() }));
        assert_eq!(run(true, MAIN_LABEL, google, item(SERVER)), (Err("No Arvid account is set up".into()), true, false));
        assert_eq!(run(true, MAIN_LABEL, Err(ConfigError::Missing), item(SERVER)), (Err("No Arvid account is set up".into()), true, false));
        // No item, an unreadable item, and an item for another server: the same sentence.
        let missing = Err("The Arvid account key is missing. Import the setup file again".to_string());
        assert_eq!(run(true, MAIN_LABEL, arvid(), Ok(None)), (missing.clone(), true, true));
        assert_eq!(run(true, MAIN_LABEL, arvid(), Err("keychain: locked".into())), (missing.clone(), true, true));
        assert_eq!(run(true, MAIN_LABEL, arvid(), item("https://other.example.test")), (missing, true, true), "the key goes only to its own server");
        // The answer.
        assert_eq!(run(true, MAIN_LABEL, arvid(), item(SERVER)).0, Ok(AccountForStart { server: SERVER.into(), key: "arvid_ck_test".into() }));
    }

    #[test]
    fn debug_never_prints_the_key() {
        let shown = format!("{:?}", AccountForStart { server: SERVER.into(), key: "arvid_ck_test".into() });
        assert!(!shown.contains("arvid_ck_test") && shown.contains("<redacted>") && shown.contains("gw.example.test"), "{shown}");
        // A refusal never carries the key either.
        for e in [run(true, MAIN_LABEL, arvid(), Err("arvid_ck_test".into())).0, run(true, MAIN_LABEL, arvid(), item("https://other.example.test")).0] {
            assert!(!format!("{e:?}").contains("arvid_ck_test"), "{e:?}");
        }
    }

    /// A setup that names the account's website gets its key by Connect, so a Start without one says so; a key file's
    /// words stay "import again".
    #[test]
    fn a_site_setup_without_its_key_says_press_connect() {
        let site = || Ok(Vendor::Arvid(Config { server: SERVER.into(), site: Some("https://account.example.test".into()) }));
        let connect = Err("This computer is not connected to the Arvid account. Press Connect in Settings".to_string());
        assert_eq!(run(true, MAIN_LABEL, site(), Ok(None)), (connect.clone(), true, true));
        assert_eq!(run(true, MAIN_LABEL, site(), Err("keychain: locked".into())), (connect.clone(), true, true));
        assert_eq!(run(true, MAIN_LABEL, site(), item("https://other.example.test")), (connect, true, true), "the key goes only to its own server");
        assert_eq!(run(true, MAIN_LABEL, site(), item(SERVER)).0, Ok(AccountForStart { server: SERVER.into(), key: "arvid_ck_test".into() }));
        assert_eq!(run(true, MAIN_LABEL, arvid(), Ok(None)).0, Err("The Arvid account key is missing. Import the setup file again".to_string()));
    }

    /// The command reads the Keychain on the blocking pool and passes the mode, not a literal.
    #[test]
    fn the_command_is_async_and_reads_off_the_main_thread() {
        let prod = include_str!("arvid_account.rs").split("#[cfg(test)]\nmod tests").next().unwrap();
        assert!(prod.contains("pub async fn arvid_account_get("));
        assert!(prod.contains("spawn_blocking(move || account_for_start(direct_mode::on(), &label,"));
        assert_eq!(prod.matches("account_for_start(").count(), 2, "the definition and the one call");
    }
}
