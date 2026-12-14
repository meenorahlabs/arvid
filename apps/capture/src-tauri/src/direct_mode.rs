//! Direct mode: Arvid calls Google (Vertex AI) itself instead of going through the Meenorah server. `on()` is the
//! one switch; every caller asks it, never the build flag, so a later setting only changes its answer. Today the
//! open build is always in Direct mode and the full build never is. The setting that replaces the body will be
//! read once at launch (a change needs a restart, like `ai.json`). The logic that depends on the mode takes it as
//! an argument, so the full build's `cargo test` covers both modes.

#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

pub(crate) fn on() -> bool {
    !cfg!(feature = "full")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(feature = "full")]
    fn the_full_build_is_never_in_direct_mode() {
        assert!(!on());
    }

    /// No CI job runs `cargo test --no-default-features`; run it by hand on a Mac:
    /// `cargo test -p arvid-capture --no-default-features direct_mode`.
    #[test]
    #[cfg(not(feature = "full"))]
    fn the_open_build_is_always_in_direct_mode() {
        assert!(on());
    }

    /// Only `on()` reads the build flag: the Direct-mode logic elsewhere asks it.
    #[test]
    fn no_other_direct_mode_file_reads_the_build_flag() {
        let flag = concat!("feature = ", "\"full\"");
        for (name, src) in [
            ("login/access.rs", include_str!("login/access.rs")),
            ("login/sign_in.rs", include_str!("login/sign_in.rs")),
            ("login/secrets.rs", include_str!("login/secrets.rs")),
            ("login/setup.rs", include_str!("login/setup.rs")),
            ("login/status.rs", include_str!("login/status.rs")),
            ("login/commands.rs", include_str!("login/commands.rs")),
            ("login/platform.rs", include_str!("login/platform.rs")),
            ("keychain_file.rs", include_str!("keychain_file.rs")),
            ("setup_import.rs", include_str!("setup_import.rs")),
            ("google.rs", include_str!("google.rs")),
            ("microsoft.rs", include_str!("microsoft.rs")),
            ("meeting_storage/mod.rs", include_str!("meeting_storage/mod.rs")),
            ("meeting_storage/plan.rs", include_str!("meeting_storage/plan.rs")),
            ("meeting_storage/put.rs", include_str!("meeting_storage/put.rs")),
            ("meeting_storage/run.rs", include_str!("meeting_storage/run.rs")),
            ("ai/storage_config.rs", include_str!("ai/storage_config.rs")),
            ("ai/arvid.rs", include_str!("ai/arvid.rs")),
            ("arvid_account.rs", include_str!("arvid_account.rs")),
            ("arvid_connect.rs", include_str!("arvid_connect.rs")),
        ] {
            assert_eq!(src.matches(flag).count(), 0, "{name} asks direct_mode::on(), never the build flag");
        }
    }
}
