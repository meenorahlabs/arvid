//! The refresh token: one keychain item, service
//! `com.meenorah.arvid.capture.login` (`.dev` in a debug build, so a dev build
//! never reads the installed app's item), account `google` (or `microsoft` for a full build configured for a Microsoft sign-in; `google-cloud` or `microsoft-cloud` in Direct mode, `account_for`), value JSON
//! `{ email, name, refreshToken }`. Its own item: a sign-out deletes it and
//! nothing else; the calendar's item is untouched. Built on `crate::keychain`
//! (bytes); the JSON step is here. Every call may block on a keychain prompt:
//! callers are threads or the runtime's blocking pool, never the main thread,
//! never under the lock.

use serde::{Deserialize, Serialize};

use super::setup::LoginProvider;
use crate::direct_mode;
use crate::identity;
use crate::keychain;

/// The keychain service, chosen by the build in `identity`.
pub(crate) fn service() -> &'static str {
    identity::login_service(identity::BUILD, identity::DEBUG)
}
pub(crate) const ACCOUNT: &str = "google";
/// Direct mode keeps its refresh token (which carries `cloud-platform`) under its own account, so the two modes never
/// overwrite or delete each other's sign-in.
pub(crate) const ACCOUNT_DIRECT: &str = "google-cloud";
/// Server mode with Microsoft (a build configured for it): Entra's refresh token, beside Google's `google`.
pub(crate) const ACCOUNT_SERVER_MICROSOFT: &str = "microsoft";
/// Direct mode with Microsoft: Entra's refresh token, beside Google's, so neither provider deletes the other's.
pub(crate) const ACCOUNT_MICROSOFT: &str = "microsoft-cloud";

/// An Arvid account (Direct mode, vendor `arvid`): its own account name under the same service, value JSON
/// `{ server, key }`. No sign-in item shares it, so switching never destroys another item.
pub(crate) const ACCOUNT_ARVID: &str = "arvid-account";

/// The team sign-in (Direct mode, team meetings): Entra's refresh token for the team's storage, in its own item so the
/// AI sign-in and the team sign-in never overwrite or delete each other.
pub(crate) const TEAM_ACCOUNT: &str = "microsoft-team";

/// Server mode keeps `google` for Google and `microsoft` for a Microsoft-configured build; Direct mode keeps one account per provider.
pub(crate) fn account_for(direct: bool, provider: LoginProvider) -> &'static str {
    match (direct, provider) {
        (false, LoginProvider::Google) => ACCOUNT,
        (false, LoginProvider::Microsoft) => ACCOUNT_SERVER_MICROSOFT,
        (true, LoginProvider::Google) => ACCOUNT_DIRECT,
        (true, LoginProvider::Microsoft) => ACCOUNT_MICROSOFT,
    }
}

/// The keychain item's value. `Debug` is hand-written: the token never prints.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredLogin {
    pub email: String,
    pub name: String,
    pub refresh_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub company: Option<String>,
}

impl std::fmt::Debug for StoredLogin {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StoredLogin").field("email", &self.email).field("name", &self.name).field("refresh_token", &"<redacted>").field("id", &self.id).field("company", &self.company).finish()
    }
}

/// The Arvid account's keychain value: where the meeting goes and the key it goes with. `Debug` is hand-written: the
/// key never prints.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct StoredAccount {
    pub server: String,
    pub key: String,
}

impl std::fmt::Debug for StoredAccount {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StoredAccount").field("server", &self.server).field("key", &"<redacted>").finish()
    }
}

fn decode(bytes: &[u8]) -> Result<StoredLogin, String> {
    serde_json::from_slice(bytes).map_err(|_| "keychain: the saved sign-in is unreadable".to_string())
}

fn read_at(service: &str, account: &str) -> Result<Option<StoredLogin>, String> {
    keychain::read_item(service, account)?.map(|b| decode(&b)).transpose()
}

fn write_at(service: &str, account: &str, s: &StoredLogin) -> Result<(), String> {
    keychain::write_item(service, account, &serde_json::to_vec(s).map_err(|e| e.to_string())?)
}

/// `Ok(None)` only when there is no item; a locked keychain, a denied prompt or an unreadable item is an `Err`.
pub(crate) fn read(provider: LoginProvider) -> Result<Option<StoredLogin>, String> {
    read_at(service(), account_for(direct_mode::on(), provider))
}

/// Creates or updates.
pub(crate) fn write(provider: LoginProvider, s: &StoredLogin) -> Result<(), String> {
    write_at(service(), account_for(direct_mode::on(), provider), s)
}

/// Ok when there was nothing to delete.
pub(crate) fn delete(provider: LoginProvider) -> Result<(), String> {
    keychain::delete_item(service(), account_for(direct_mode::on(), provider))
}

/// The team sign-in's item. `Ok(None)` only when there is no item; a locked keychain, a denied prompt or an unreadable
/// item is an `Err`.
pub(crate) fn read_team() -> Result<Option<StoredLogin>, String> {
    read_at(service(), TEAM_ACCOUNT)
}

/// Creates or updates.
pub(crate) fn write_team(s: &StoredLogin) -> Result<(), String> {
    write_at(service(), TEAM_ACCOUNT, s)
}

/// Ok when there was nothing to delete.
pub(crate) fn delete_team() -> Result<(), String> {
    keychain::delete_item_status(service(), TEAM_ACCOUNT).map_err(|_| "keychain: the team sign-in cannot be removed".to_string())
}

/// The saved Arvid account. `Ok(None)` only when there is no item; a locked keychain, a denied prompt or an
/// unreadable item is an `Err`. Never the sign-in's `read`, `write` and `delete`, which pick their account by provider.
pub(crate) fn read_account() -> Result<Option<StoredAccount>, String> {
    keychain::read_item(service(), ACCOUNT_ARVID)?
        .map(|b| serde_json::from_slice(&b).map_err(|_| "keychain: the saved account is unreadable".to_string()))
        .transpose()
}

/// Creates or updates.
pub(crate) fn write_account(a: &StoredAccount) -> Result<(), String> {
    keychain::write_item(service(), ACCOUNT_ARVID, &serde_json::to_vec(a).map_err(|_| "keychain: the account cannot be saved".to_string())?)
}

/// Ok when there was nothing to delete; a failure is the Keychain's code (`None`: no code).
pub(crate) fn delete_account() -> Result<(), Option<i32>> {
    keychain::delete_item_status(service(), ACCOUNT_ARVID)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_service_name_is_logins_own_and_dev_builds_get_their_own() {
        assert_eq!(service(), identity::login_service(identity::BUILD, identity::DEBUG));
        assert!(!service().contains("calendar"), "a sign-out must never touch the calendar's item");
        assert_eq!(service().ends_with(".dev"), cfg!(debug_assertions));
        assert_eq!(ACCOUNT, "google");
    }

    #[test]
    fn the_account_is_google_in_server_mode_and_one_per_provider_in_direct_mode() {
        for (direct, provider, want) in [
            (false, LoginProvider::Google, "google"),
            (false, LoginProvider::Microsoft, "microsoft"),
            (true, LoginProvider::Google, "google-cloud"),
            (true, LoginProvider::Microsoft, "microsoft-cloud"),
        ] {
            assert_eq!(account_for(direct, provider), want, "{direct} {provider:?}");
        }
        let all = [account_for(false, LoginProvider::Google), account_for(false, LoginProvider::Microsoft), account_for(true, LoginProvider::Google), account_for(true, LoginProvider::Microsoft)];
        for (i, a) in all.iter().enumerate() {
            for b in &all[i + 1..] {
                assert_ne!(a, b, "switching modes or providers never destroys another sign-in");
            }
        }
    }

    /// `read`, `write` and `delete` are thin wrappers no test runs against the keychain: a picker test alone would stay
    /// green if one of them named an account directly, so the source is pinned.
    #[test]
    fn read_write_and_delete_each_pick_the_account_through_the_mode_and_the_provider() {
        let src = include_str!("secrets.rs");
        let prod = src.split("#[cfg(test)]\nmod tests").next().unwrap();
        assert_eq!(prod.matches("account_for(direct_mode::on(), provider)").count(), 3);
        for sig in ["pub(crate) fn read(provider", "pub(crate) fn write(provider", "pub(crate) fn delete(provider"] {
            let from = prod.find(sig).unwrap_or_else(|| panic!("{sig}"));
            let body = &prod[from..from + prod[from..].find("\n}\n").unwrap()];
            assert!(body.contains("account_for(direct_mode::on(), provider)"), "{sig}");
            assert!(!body.contains("ACCOUNT"), "{sig} names an account directly");
        }
    }

    #[test]
    fn the_value_round_trips_as_camel_case_json_and_garbage_is_an_error() {
        let s = StoredLogin { email: "kari@example.com".into(), name: "Kari".into(), refresh_token: "rt".into(), id: None, company: None };
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("\"refreshToken\":\"rt\"") && json.contains("\"email\"") && json.contains("\"name\""));
        assert_eq!(decode(json.as_bytes()), Ok(s));
        assert_eq!(decode(b"garbage"), Err("keychain: the saved sign-in is unreadable".to_string()));
    }

    #[test]
    fn the_account_is_distinct_from_the_four_sign_in_accounts_and_its_debug_never_prints_the_key() {
        for (direct, provider) in [(false, LoginProvider::Google), (false, LoginProvider::Microsoft), (true, LoginProvider::Google), (true, LoginProvider::Microsoft)] {
            assert_ne!(account_for(direct, provider), ACCOUNT_ARVID, "an account import never overwrites a sign-in item");
        }
        assert_eq!(ACCOUNT_ARVID, "arvid-account");
        let a = StoredAccount { server: "https://gw.example.test".into(), key: "arvid_ck_test".into() };
        let shown = format!("{a:?}");
        assert!(!shown.contains("arvid_ck_test") && shown.contains("<redacted>") && shown.contains("gw.example.test"), "{shown}");
        assert_eq!(serde_json::to_string(&a).unwrap(), r#"{"server":"https://gw.example.test","key":"arvid_ck_test"}"#);
    }

    #[test]
    fn debug_never_prints_the_token() {
        let s = StoredLogin { email: "t@x".into(), name: "T".into(), refresh_token: "s3cret".into(), id: None, company: None };
        assert!(!format!("{s:?}").contains("s3cret"));
    }

    /// The keychain, for real: `cargo test -p arvid-capture login::secrets::tests::keychain_round_trip -- --ignored` on a Mac. A test service, never the app's.
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn keychain_round_trip() {
        let service = "com.meenorah.arvid.capture.login.test";
        let s = StoredLogin { email: "t@x".into(), name: "T".into(), refresh_token: "rt".into(), id: None, company: None };
        write_at(service, ACCOUNT, &s).unwrap();
        assert_eq!(read_at(service, ACCOUNT), Ok(Some(s.clone())));
        write_at(service, ACCOUNT, &StoredLogin { refresh_token: "rt2".into(), ..s }).unwrap();
        assert_eq!(read_at(service, ACCOUNT).unwrap().unwrap().refresh_token, "rt2", "write updates");
        keychain::delete_item(service, ACCOUNT).unwrap();
        assert_eq!(read_at(service, ACCOUNT), Ok(None));
    }
}
