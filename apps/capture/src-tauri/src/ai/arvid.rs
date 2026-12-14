//! An Arvid account: the setup names the account's server (`ai.json`: `{ "vendor": "arvid", "arvid": { "server":
//! "https://<host>" } }`) and its key goes into the Keychain at import (`setup_import.rs`). A setup may also name the
//! account's website (`site`), where the person allows this computer; then the key comes by Connect instead. The
//! meeting then runs on that server, so Rust makes no AI call for it (`provider.rs`). The key is a bearer secret and
//! the address is where it goes, so the address is checked, not trusted. Nothing here reads the build flag; callers
//! pass it (`address_ok`'s `dev`) or ask `direct_mode::on()`.

use crate::login::setup::domain_ok;

/// The parsed `arvid` block of `ai.json`. The key is never part of it: the loader has no use for it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Config {
    /// Exactly `https://<host>` (a dev build also takes `http://localhost:<port>`).
    pub server: String,
    /// The account's website, in the same form; `None` for a setup that holds the key itself.
    pub site: Option<String>,
}

const SCHEME: &str = "https://";
const LOCAL_SCHEME: &str = "http://localhost:";
const KEY_PREFIX: &str = "arvid_ck_";

/// `https://<host>` and nothing else: the host passes `domain_ok`, so no path (not even a slash), query, fragment,
/// user part or port can follow it. With `dev`, also exactly `http://localhost:<port>` (the local stack): the port
/// is ASCII digits only, no leading zero, 1 to 65535. Parsed by hand. Returns the host (with the port for the local
/// form).
pub(crate) fn address_ok(url: &str, dev: bool) -> Option<String> {
    if let Some(host) = url.strip_prefix(SCHEME) {
        return domain_ok(host).then(|| host.to_string());
    }
    let port = url.strip_prefix(LOCAL_SCHEME).filter(|_| dev)?;
    let digits = !port.is_empty() && port.len() <= 5 && port.bytes().all(|b| b.is_ascii_digit()) && !port.starts_with('0');
    (digits && port.parse::<u32>().is_ok_and(|n| n <= 65535)).then(|| format!("localhost:{port}"))
}

/// An account key: the `arvid_ck_` prefix, at least one more character, and only visible ASCII (it becomes an HTTP
/// header value, so no whitespace, control or non-ASCII character).
pub(crate) fn key_ok(key: &str) -> bool {
    key.strip_prefix(KEY_PREFIX).is_some_and(|rest| !rest.is_empty()) && key.chars().all(|c| c.is_ascii_graphic())
}

fn without_scheme(url: &str) -> &str {
    url.strip_prefix(SCHEME).or_else(|| url.strip_prefix("http://")).unwrap_or(url)
}

impl Config {
    /// The host part of the server, for the line the person reads.
    pub(crate) fn host(&self) -> &str {
        without_scheme(&self.server)
    }

    /// The host part of the website, when the setup names one.
    pub(crate) fn site_host(&self) -> Option<&str> {
        self.site.as_deref().map(without_scheme)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_address_table() {
        for dev in [false, true] {
            assert_eq!(address_ok("https://gw.example.test", dev), Some("gw.example.test".into()), "dev {dev}");
            assert_eq!(address_ok("https://account.example.test", dev), Some("account.example.test".into()), "dev {dev}");
            for bad in [
                "http://gw.example.test",
                "https://gw.example.test/",
                "https://gw.example.test/x",
                "https://gw.example.test?a=1",
                "https://gw.example.test#f",
                "https://u@gw.example.test",
                "https://gw.example.test:8443",
                "https://",
                "https://localhost",
                "https://localhost:8443",
                "https://GW.example.test",
                "gw.example.test",
                "",
                // The local stack's form, wrong in one part each: another loopback host, no port, port 0, a port out of
                // range, a sign, a leading zero, a path, a query, a fragment, a user part, uppercase.
                "http://127.0.0.1:8080",
                "http://[::1]:8080",
                "http://localhost.example.test:8080",
                "http://localhost",
                "http://localhost:",
                "http://localhost:0",
                "http://localhost:65536",
                "http://localhost:+8080",
                "http://localhost:08080",
                "http://localhost:8080/",
                "http://localhost:8080/connect",
                "http://localhost:8080?a=1",
                "http://localhost:8080#f",
                "http://u@localhost:8080",
                "http://LOCALHOST:8080",
                "HTTP://localhost:8080",
            ] {
                assert_eq!(address_ok(bad, dev), None, "{bad} dev {dev}");
            }
        }
        // Only a dev build takes the local stack, so a release build never sends a key or a code over plain http.
        for (url, host) in [("http://localhost:8080", "localhost:8080"), ("http://localhost:1", "localhost:1"), ("http://localhost:65535", "localhost:65535")] {
            assert_eq!(address_ok(url, true), Some(host.into()), "{url}");
            assert_eq!(address_ok(url, false), None, "{url} in a release build");
        }
    }

    #[test]
    fn the_key_table() {
        assert!(key_ok("arvid_ck_test"));
        for bad in ["", "arvid_ck_", "ck_test", "arvid_ck_te st", "arvid_ck_te\nst", "arvid_ck_te\tst", "arvid_ck_te\u{7}st", " arvid_ck_test", "arvid_ck_tæst"] {
            assert!(!key_ok(bad), "{bad:?}");
        }
    }

    #[test]
    fn the_hosts_are_the_addresses_without_their_scheme() {
        let c = Config { server: "https://gw.example.test".into(), site: Some("https://account.example.test".into()) };
        assert_eq!((c.host(), c.site_host()), ("gw.example.test", Some("account.example.test")));
        let local = Config { server: "http://localhost:8080".into(), site: Some("http://localhost:5173".into()) };
        assert_eq!((local.host(), local.site_host()), ("localhost:8080", Some("localhost:5173")));
        assert_eq!(Config { server: "https://gw.example.test".into(), site: None }.site_host(), None);
    }
}
