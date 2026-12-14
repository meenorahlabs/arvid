//! Where sign-in exists: one rule for both builds. The Mac keeps the sign-in in the keychain and Windows in a
//! DPAPI-sealed file (`../keychain.rs`); anywhere else there is no saved sign-in, so no sign-in.

/// `os` is `std::env::consts::OS`.
pub(crate) fn can_sign_in(os: &str) -> bool {
    matches!(os, "macos" | "windows")
}

/// Sign-in on this machine.
pub(crate) fn here() -> bool {
    can_sign_in(std::env::consts::OS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::login::status::view_of;
    use crate::login::LoginInner;

    #[test]
    fn the_rule_is_macos_and_windows_in_both_builds() {
        assert!(can_sign_in("macos") && can_sign_in("windows"));
        assert!(!can_sign_in("linux") && !can_sign_in(""));
        for direct in [false, true] {
            assert!(view_of(&LoginInner::default(), can_sign_in("windows"), direct).supported);
            assert!(!view_of(&LoginInner::default(), can_sign_in("linux"), direct).supported);
        }
    }
}
