//! PKCE (RFC 7636, S256) and the system randomness it and `state` draw on.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use sha2::{Digest, Sha256};

pub fn verifier_from(random: &[u8; 32]) -> String {
    URL_SAFE_NO_PAD.encode(random)
}

pub fn challenge_for(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// Bytes from the system CSPRNG, the same call on every platform: 32 for the PKCE verifier, 32 for `state`.
pub fn fill_random(buf: &mut [u8]) -> Result<(), String> {
    getrandom::fill(buf).map_err(|e| format!("random: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    // RFC 7636 appendix B: the verifier → the S256 challenge.
    #[test]
    fn pkce_s256_matches_the_rfc_vector() {
        assert_eq!(challenge_for("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        let v = verifier_from(&[7u8; 32]);
        assert_eq!(v.len(), 43);
        assert!(v.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'), "base64url, no padding");
        let (mut a, mut b) = ([0u8; 64], [0u8; 64]);
        fill_random(&mut a).unwrap();
        fill_random(&mut b).unwrap();
        assert!(a.iter().any(|x| *x != 0), "the system CSPRNG filled it");
        assert_ne!(a, b, "two fills differ");
    }
}
