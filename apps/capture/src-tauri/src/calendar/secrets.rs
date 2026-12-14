//! The refresh token, one keychain item per provider: service
//! `com.meenorah.arvid.capture.calendar` (`.dev` in a debug build, so a dev
//! build never reads the installed app's token — or triggers its ACL prompt),
//! account = the provider's id, value = JSON `{ account, refreshToken }`.
//! Built on `crate::keychain` (bytes); the JSON step is here.
//! Every call here may block on a keychain prompt: callers are threads, never
//! the main thread, and never under the connections' lock.

use crate::identity;
use crate::keychain;
use capture_core::calendar::Provider;
use serde::{Deserialize, Serialize};

/// The keychain service, chosen by the build in `identity`.
fn service() -> &'static str {
    identity::calendar_service(identity::BUILD, identity::DEBUG)
}

/// The keychain item's value. `Debug` is hand-written: the token never prints.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredConnection {
    pub account: String,
    pub refresh_token: String,
}

impl std::fmt::Debug for StoredConnection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StoredConnection").field("account", &self.account).field("refresh_token", &"<redacted>").finish()
    }
}

/// `Ok(None)` only when there is no item; a locked keychain, a denied prompt or an
/// unreadable item is an `Err` (no token text in it), never "nothing saved".
pub(crate) fn read(p: Provider) -> Result<Option<StoredConnection>, String> {
    read_at(service(), p.id())
}

/// Creates or updates.
pub(crate) fn write(p: Provider, c: &StoredConnection) -> Result<(), String> {
    write_at(service(), p.id(), c)
}

/// Ok when there was nothing to delete.
pub(crate) fn delete(p: Provider) -> Result<(), String> {
    keychain::delete_item(service(), p.id())
}

fn decode(bytes: &[u8]) -> Result<StoredConnection, String> {
    serde_json::from_slice(bytes).map_err(|_| "keychain: the saved connection is unreadable".to_string())
}

fn read_at(service: &str, account: &str) -> Result<Option<StoredConnection>, String> {
    keychain::read_item(service, account)?.map(|b| decode(&b)).transpose()
}

fn write_at(service: &str, account: &str, c: &StoredConnection) -> Result<(), String> {
    keychain::write_item(service, account, &serde_json::to_vec(c).map_err(|e| e.to_string())?)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The keychain, for real. `cargo test -p arvid-capture keychain_round_trip -- --ignored`
    /// on a Mac; a signed CI runner may prompt or refuse — hence ignored. Uses a
    /// test service so it never touches the app's items.
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn keychain_round_trip() {
        let service = "com.meenorah.arvid.capture.calendar.test";
        let account = Provider::Google.id();
        let c = StoredConnection { account: "t@x".into(), refresh_token: "rt".into() };
        write_at(service, account, &c).unwrap();
        assert_eq!(read_at(service, account), Ok(Some(c.clone())));
        write_at(service, account, &StoredConnection { refresh_token: "rt2".into(), ..c }).unwrap();
        assert_eq!(read_at(service, account).unwrap().unwrap().refresh_token, "rt2", "write updates");
        keychain::delete_item(service, account).unwrap();
        assert_eq!(read_at(service, account), Ok(None));
        keychain::delete_item(service, account).unwrap_or_else(|e| panic!("deleting a missing item is Ok, got {e}"));
    }

    #[test]
    fn an_unreadable_item_is_an_error_never_nothing_saved() {
        assert_eq!(decode(br#"{"account":"t@x","refreshToken":"rt"}"#), Ok(StoredConnection { account: "t@x".into(), refresh_token: "rt".into() }));
        assert_eq!(decode(b"garbage"), Err("keychain: the saved connection is unreadable".to_string()));
    }

    #[test]
    fn the_service_name_is_neutral_and_dev_builds_get_their_own() {
        assert_eq!(service(), identity::calendar_service(identity::BUILD, identity::DEBUG));
        assert!(!service().contains("google"), "the provider is the ACCOUNT, never the service");
        assert_eq!(service().ends_with(".dev"), cfg!(debug_assertions));
    }

    #[test]
    fn debug_never_prints_the_token() {
        let c = StoredConnection { account: "t@x".into(), refresh_token: "s3cret".into() };
        assert!(!format!("{c:?}").contains("s3cret"));
    }
}
