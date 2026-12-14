//! Connect this computer to an Arvid account, and disconnect it (Direct mode, main window). Connect opens the setup's
//! website in the browser, waits on a loopback port bound before the browser opens, swaps the one-time code for a
//! device key and keeps it in the account's Keychain item for the setup's server, behind the login's secrets gate.
//! Disconnect deletes that item and leaves `ai.json` alone. Pure cores with injected effects over the shared OAuth
//! code. No log line, and no code, key, address or computer name in an error or a `Debug`. A refused delete answers the
//! Keychain's code and the service name, never its message.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{Manager, Window};
use tauri_plugin_http::reqwest;

use crate::ai::arvid::{key_ok, Config};
use crate::ai::config::ConfigError;
use crate::ai::provider::Vendor;
use crate::ai::AiState;
use crate::direct_mode;
use crate::identity;
use crate::login::{read_account, LoginState, StoredAccount};
use crate::oauth::loopback::{Loopback, Pages, CANCELLED};
use crate::oauth::{self, AuthError, LoginConfig, OAuthClient};
use crate::panel::{self, MAIN_LABEL};
use crate::setup_import::{AccountStore, KeychainAccount};
use crate::shell::ShellState;

pub(crate) const CLIENT_ID: &str = "arvid";
pub(crate) const CONNECT_PATH: &str = "/connect";
pub(crate) const TOKEN_PATH: &str = "/api/connect/token";
pub(crate) const DEVICE_NAME_PARAM: &str = "device_name";
pub(crate) const DEVICE_NAME_MAX: usize = 200;
pub(crate) const CONNECT_DEADLINE: Duration = Duration::from_secs(300);

pub(crate) const CONNECT_PAGES: Pages = Pages {
    done: "<!doctype html><meta charset=utf-8><title>Arvid</title><body style=\"font:15px -apple-system,sans-serif;padding:40px\">This computer is connected to your Arvid account. You can close this tab and go back to Arvid.</body>",
    denied: "<!doctype html><meta charset=utf-8><title>Arvid</title><body style=\"font:15px -apple-system,sans-serif;padding:40px\">This computer was not connected. You can close this tab.</body>",
};

const DIRECT_OFF: &str = "Direct mode is off";
const ONLY_MAIN: &str = "Only the main window can connect to the Arvid account";
const ALREADY: &str = "Arvid is already connecting";
const START_FAILED: &str = "Arvid could not start the connect on this computer";
const MEETING_CONNECT: &str = "Stop the meeting first, then connect";

/// Keychain codes that mean the item cannot be changed by this build (errSecAuthFailed, errSecInteractionNotAllowed,
/// errSecUserCanceled, errSecInvalidOwnerEdit): what an item saved by an earlier, differently signed build answers.
pub(crate) const KEYCHAIN_REFUSED: [i32; 4] = [-25293, -25308, -128, -25244];

/// The answer of a Disconnect that could not remove the key: a fixed form with the class, the Keychain's code and
/// the build's service name, read by the card (`removeKeyError.ts`).
pub(crate) fn remove_answer(code: Option<i32>, service: &str) -> String {
    match code {
        Some(n) if KEYCHAIN_REFUSED.contains(&n) => format!("keychain-remove:refused:{n}:{service}"),
        Some(n) => format!("keychain-remove:other:{n}:{service}"),
        None => "keychain-remove:none".to_string(),
    }
}

/// The account's OAuth particulars over the shared owned config. Its `Debug` shows the site, never the computer's name.
pub(crate) struct AccountEndpoints {
    site: String,
    config: LoginConfig,
}

impl AccountEndpoints {
    pub(crate) fn new(site: &str, device_name: &str) -> Self {
        let config = LoginConfig {
            auth_endpoint: format!("{site}{CONNECT_PATH}"),
            token_endpoint: format!("{site}{TOKEN_PATH}"),
            scope: String::new(),
            extra_auth_params: vec![(DEVICE_NAME_PARAM.to_string(), device_name.to_string())],
            refresh_scope: None,
        };
        Self { site: site.to_string(), config }
    }
}

impl std::fmt::Debug for AccountEndpoints {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AccountEndpoints").field("site", &self.site).finish_non_exhaustive()
    }
}

/// What the browser round trip hands the exchange. Its `Debug` hides the code and the verifier.
pub(crate) struct Grant {
    pub(crate) code: String,
    pub(crate) verifier: String,
    pub(crate) redirect_uri: String,
}

impl std::fmt::Debug for Grant {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Grant").field("code", &"<redacted>").field("verifier", &"<redacted>").finish_non_exhaustive()
    }
}

/// Bind, build the address, open the browser, wait, exchange. The listener is dropped when this returns, whatever the
/// outcome. `Ok(None)` is the person's choice (Cancel here or on the Allow page): nothing is exchanged.
pub(crate) fn connect_flow(
    endpoints: &AccountEndpoints,
    cancel: &AtomicBool,
    deadline: Instant,
    open: impl FnOnce(&str) -> Result<(), String>,
    exchange: impl FnOnce(&Grant) -> Result<String, String>,
) -> Result<Option<String>, String> {
    let listener = Loopback::bind(CONNECT_PAGES).map_err(|_| START_FAILED.to_string())?;
    let redirect_uri = listener.redirect_uri();
    let mut random = [0u8; 64];
    oauth::fill_random(&mut random).map_err(|_| START_FAILED.to_string())?;
    let verifier = oauth::verifier_from(random[..32].try_into().expect("32 bytes"));
    let state = oauth::verifier_from(random[32..].try_into().expect("32 bytes"));
    let address = oauth::auth_url(&endpoints.config, CLIENT_ID, &redirect_uri, &oauth::challenge_for(&verifier), &state);
    open(&address).map_err(|_| "The browser could not be opened".to_string())?;
    match listener.wait_for_code(&state, cancel, deadline) {
        Ok(code) => exchange(&Grant { code, verifier, redirect_uri }).map(Some),
        Err(e) if e == CANCELLED || e.starts_with("the provider refused") => Ok(None),
        Err(_) => Err("No answer from the browser. Press Connect again".to_string()),
    }
}

/// The token call's client: the portal's two headers on every request, no proxy, follows no redirect, so the code, the
/// verifier and the key go only to the site read from `ai.json`.
pub(crate) fn connect_client(site: &str) -> reqwest::Client {
    use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ORIGIN};
    let mut headers = HeaderMap::new();
    if let Ok(origin) = HeaderValue::from_str(site) {
        headers.insert(ORIGIN, origin);
    }
    headers.insert(HeaderName::from_static("x-portal-request"), HeaderValue::from_static("1"));
    reqwest::Client::builder().default_headers(headers).timeout(Duration::from_secs(20)).no_proxy().redirect(reqwest::redirect::Policy::none()).build().expect("reqwest client")
}

pub(crate) async fn exchange_for_key(client: &reqwest::Client, endpoints: &AccountEndpoints, grant: &Grant) -> Result<String, String> {
    let app = OAuthClient { client_id: CLIENT_ID.into(), client_secret: None };
    match oauth::exchange_code(client, &endpoints.config, &app, &grant.code, &grant.verifier, &grant.redirect_uri).await {
        Ok(tokens) if key_ok(&tokens.access_token) => Ok(tokens.access_token),
        Ok(_) => Err("The Arvid account sent no key. Press Connect again".to_string()),
        Err(AuthError::InvalidGrant(_)) => Err("The Arvid account did not accept this computer. Press Connect again".to_string()),
        Err(_) => Err("The Arvid account website could not be reached. Press Connect again".to_string()),
    }
}

/// The computer's name as Allow shows it: control characters and runs of whitespace become one space, cut to
/// `DEVICE_NAME_MAX` characters.
pub(crate) fn device_name_from(raw: Option<&str>) -> String {
    let spaced: String = raw.unwrap_or("").chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let one = spaced.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = one.chars().take(DEVICE_NAME_MAX).collect();
    match cut.trim() {
        "" => "A computer with Arvid".to_string(),
        name => name.to_string(),
    }
}

/// macOS: `scutil --get ComputerName`; Windows: `COMPUTERNAME`; elsewhere none. Any failure is `None`.
pub(crate) fn computer_name() -> Option<String> {
    #[cfg(target_os = "macos")]
    return std::process::Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]).output().ok().filter(|o| o.status.success()).and_then(|o| String::from_utf8(o.stdout).ok());
    #[cfg(target_os = "windows")]
    return std::env::var("COMPUTERNAME").ok();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    return None;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Verb {
    Connect,
    Disconnect,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Account {
    pub(crate) site: String,
    pub(crate) server: String,
}

/// The refusals, in order; `ai.json` is read only after the first four.
pub(crate) fn admitted(direct: bool, label: &str, busy: bool, running: bool, vendor: impl FnOnce() -> Result<Vendor, ConfigError>, verb: Verb) -> Result<Account, String> {
    if !direct {
        return Err(DIRECT_OFF.into());
    }
    if label != MAIN_LABEL {
        return Err(ONLY_MAIN.into());
    }
    if busy {
        return Err(if verb == Verb::Connect { MEETING_CONNECT } else { "Stop the meeting first, then disconnect" }.into());
    }
    if running {
        return Err(if verb == Verb::Connect { ALREADY } else { "Cancel the connect first, then disconnect" }.into());
    }
    match vendor() {
        Ok(Vendor::Arvid(Config { server, site: Some(site) })) => Ok(Account { site, server }),
        _ => Err("This setup has no Arvid account website. Import the setup file from your Arvid account".into()),
    }
}

/// One connect at a time.
#[derive(Default)]
pub(crate) struct ConnectState {
    pub(crate) cancel: AtomicBool,
    running: AtomicBool,
}

pub(crate) struct Running<'a>(&'a ConnectState);

impl ConnectState {
    pub(crate) fn begin(&self) -> Option<Running<'_>> {
        self.running.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).ok()?;
        self.cancel.store(false, Ordering::Relaxed);
        Some(Running(self))
    }

    pub(crate) fn running(&self) -> bool {
        self.running.load(Ordering::Acquire)
    }
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.0.running.store(false, Ordering::Release);
    }
}

/// What the Account row reads. Never the key or an address.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct ConnectView {
    pub(crate) site: Option<String>,
    pub(crate) connected: bool,
    pub(crate) connecting: bool,
}

pub(crate) fn connect_view(vendor: Result<Vendor, ConfigError>, read: impl FnOnce() -> Result<Option<StoredAccount>, String>, connecting: bool) -> ConnectView {
    let Ok(Vendor::Arvid(config)) = vendor else { return ConnectView { site: None, connected: false, connecting } };
    let Some(site) = config.site_host().map(String::from) else { return ConnectView { site: None, connected: false, connecting } };
    let connected = matches!(read(), Ok(Some(item)) if item.server == config.server);
    ConnectView { site: Some(site), connected, connecting }
}

/// The last check before the write: no meeting, and the setup still the one Connect started from. Answers its server.
pub(crate) fn still_the_same(busy: bool, vendor: Result<Vendor, ConfigError>, account: &Account) -> Result<String, String> {
    if busy {
        return Err(MEETING_CONNECT.into());
    }
    match vendor {
        Ok(Vendor::Arvid(config)) if config.server == account.server && config.site.as_deref() == Some(account.site.as_str()) => Ok(config.server),
        _ => Err("The setup changed while connecting. Press Connect again".into()),
    }
}

/// Under the gate: the last check, then the item for the server it answered (never one from the token answer).
pub(crate) fn store_key(gate: &Mutex<()>, store: &impl AccountStore, still: impl FnOnce() -> Result<String, String>, key: String) -> Result<(), String> {
    let _held = gate.lock().unwrap_or_else(|e| e.into_inner());
    let server = still()?;
    store.write(&StoredAccount { server, key }).map_err(|_| "The key could not be saved on this computer".to_string())
}

/// One delete under the gate. Nothing to delete (-25300) is a Disconnect that worked; the item stays when it fails.
pub(crate) fn remove_key(gate: &Mutex<()>, store: &impl AccountStore, service: &str) -> Result<(), String> {
    let _held = gate.lock().unwrap_or_else(|e| e.into_inner());
    match store.delete() {
        Ok(()) | Err(Some(-25300)) => Ok(()),
        Err(code) => Err(remove_answer(code, service)),
    }
}

/// The connect thread's work: take the slot, run the round trip, store the key, bring Arvid forward.
fn run_connect(app: &tauri::AppHandle, account: &Account) -> Result<ConnectView, String> {
    use tauri_plugin_opener::OpenerExt;
    let state = app.state::<ConnectState>();
    let Some(_running) = state.begin() else { return Err(ALREADY.into()) };
    let endpoints = AccountEndpoints::new(&account.site, &device_name_from(computer_name().as_deref()));
    let client = connect_client(&account.site);
    let key = connect_flow(
        &endpoints,
        &state.cancel,
        Instant::now() + CONNECT_DEADLINE,
        |address| app.opener().open_url(address, None::<&str>).map_err(|e| e.to_string()),
        |grant| tauri::async_runtime::block_on(exchange_for_key(&client, &endpoints, grant)),
    )?;
    if let Some(key) = key {
        let still = || still_the_same(app.state::<ShellState>().any_busy(), app.state::<AiState>().vendor(app), account);
        store_key(&app.state::<LoginState>().secrets_gate, &KeychainAccount, still, key)?;
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || panel::show_main(&handle));
    }
    Ok(connect_view(app.state::<AiState>().vendor(app), read_account, false))
}

#[tauri::command]
pub async fn arvid_connect_status_get(window: Window) -> Result<ConnectView, String> {
    if !direct_mode::on() {
        return Err(DIRECT_OFF.into());
    }
    if window.label() != MAIN_LABEL {
        return Err(ONLY_MAIN.into());
    }
    let app = window.app_handle().clone();
    let connecting = app.state::<ConnectState>().running();
    tauri::async_runtime::spawn_blocking(move || connect_view(app.state::<AiState>().vendor(&app), read_account, connecting))
        .await
        .map_err(|_| "The account could not be read".to_string())
}

#[tauri::command]
pub async fn arvid_connect(window: Window) -> Result<ConnectView, String> {
    let app = window.app_handle().clone();
    let running = app.state::<ConnectState>().running();
    let busy = app.state::<ShellState>().any_busy();
    let account = admitted(direct_mode::on(), window.label(), busy, running, || app.state::<AiState>().vendor(&app), Verb::Connect)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("arvid-connect".into())
        .spawn(move || {
            let _ = tx.send(run_connect(&app, &account));
        })
        .map_err(|_| START_FAILED.to_string())?;
    rx.await.map_err(|_| START_FAILED.to_string())?
}

/// Sets Cancel; the loopback sees it within 200 ms.
#[tauri::command]
pub fn arvid_connect_cancel(state: tauri::State<'_, ConnectState>) {
    state.cancel.store(true, Ordering::Relaxed);
}

#[tauri::command]
pub async fn arvid_disconnect(window: Window) -> Result<ConnectView, String> {
    let app = window.app_handle().clone();
    let running = app.state::<ConnectState>().running();
    let busy = app.state::<ShellState>().any_busy();
    let account = admitted(direct_mode::on(), window.label(), busy, running, || app.state::<AiState>().vendor(&app), Verb::Disconnect)?;
    tauri::async_runtime::spawn_blocking(move || {
        remove_key(&app.state::<LoginState>().secrets_gate, &KeychainAccount, identity::login_service(identity::BUILD, identity::DEBUG))?;
        let site = account.site.split_once("://").map(|(_, host)| host.to_string());
        Ok(ConnectView { site, connected: false, connecting: false })
    })
    .await
    .map_err(|_| remove_answer(None, ""))?
}
