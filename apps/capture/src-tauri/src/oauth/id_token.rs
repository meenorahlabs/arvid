//! A pure reader of an ID token's claims: split on `.`, base64url-decode the
//! middle segment, parse JSON. NO signature check here, on purpose: the token
//! came straight from Google's token endpoint over TLS, and Rust uses the
//! claims only to show a name, to pin the domain at sign-in and to know when to
//! refresh. The spec service is the verifier (signature, iss, aud, exp, hd).

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IdClaims {
    pub sub: String,
    pub iss: String,
    pub aud: String,
    pub exp: i64,
    pub email: Option<String>,
    pub email_verified: bool,
    pub hd: Option<String>,
    pub name: Option<String>,
    /// Entra's: the tenant, the person's object id in it, and their sign-in name. Google's tokens carry none.
    pub tid: Option<String>,
    pub oid: Option<String>,
    pub preferred_username: Option<String>,
}

pub fn claims_of(id_token: &str) -> Result<IdClaims, String> {
    let mut parts = id_token.split('.');
    let (Some(_), Some(payload), Some(_), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return Err("id_token: not three segments".into());
    };
    let bytes = URL_SAFE_NO_PAD.decode(payload).map_err(|e| format!("id_token: {e}"))?;
    let v: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| format!("id_token: {e}"))?;
    let s = |k: &str| v[k].as_str().map(String::from);
    Ok(IdClaims {
        sub: s("sub").ok_or("id_token: no sub")?,
        iss: s("iss").ok_or("id_token: no iss")?,
        aud: s("aud").ok_or("id_token: no aud")?,
        exp: v["exp"].as_i64().ok_or("id_token: no exp")?,
        email: s("email"),
        email_verified: v["email_verified"].as_bool().unwrap_or(false),
        hd: s("hd"),
        name: s("name"),
        tid: s("tid"),
        oid: s("oid"),
        preferred_username: s("preferred_username"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A three-segment token with an unsigned header and signature: only the payload is read.
    fn jwt(payload: &str) -> String {
        format!("eyJhbGciOiJSUzI1NiJ9.{}.sig", URL_SAFE_NO_PAD.encode(payload))
    }

    #[test]
    fn claims_of_reads_every_claim_and_leaves_the_optional_ones_none() {
        let full = jwt(r#"{"iss":"https://accounts.google.com","aud":"cid","sub":"103","exp":1790841600,"email":"kari@example.com","email_verified":true,"hd":"example.com","name":"Kari"}"#);
        assert_eq!(
            claims_of(&full).unwrap(),
            IdClaims { sub: "103".into(), iss: "https://accounts.google.com".into(), aud: "cid".into(), exp: 1_790_841_600, email: Some("kari@example.com".into()), email_verified: true, hd: Some("example.com".into()), name: Some("Kari".into()), tid: None, oid: None, preferred_username: None }
        );
        let gmail = claims_of(&jwt(r#"{"iss":"accounts.google.com","aud":"cid","sub":"7","exp":1,"email":"x@gmail.com","email_verified":true}"#)).unwrap();
        assert_eq!((gmail.hd, gmail.name), (None, None), "a personal account has no hd");
        let unverified = claims_of(&jwt(r#"{"iss":"i","aud":"cid","sub":"7","exp":1}"#)).unwrap();
        assert!(!unverified.email_verified && unverified.email.is_none(), "absent email_verified reads false");
    }

    #[test]
    fn claims_of_reads_the_entra_claims_and_a_google_token_has_none() {
        let entra = claims_of(&jwt(r#"{"iss":"https://login.microsoftonline.com/t-1/v2.0","aud":"cid","sub":"s","exp":5,"tid":"t-1","oid":"o-1","preferred_username":"ann@acme.example","name":"Ann"}"#)).unwrap();
        assert_eq!((entra.tid.as_deref(), entra.oid.as_deref(), entra.preferred_username.as_deref()), (Some("t-1"), Some("o-1"), Some("ann@acme.example")));
        let google = claims_of(&jwt(r#"{"iss":"accounts.google.com","aud":"cid","sub":"7","exp":1,"email":"x@gmail.com"}"#)).unwrap();
        assert_eq!((google.tid, google.oid, google.preferred_username), (None, None, None));
    }

    #[test]
    fn claims_of_refuses_what_is_not_a_token() {
        assert_eq!(claims_of("a.b").unwrap_err(), "id_token: not three segments");
        assert_eq!(claims_of("a.b.c.d").unwrap_err(), "id_token: not three segments");
        assert!(claims_of("h.!!!.s").unwrap_err().starts_with("id_token: "), "bad base64");
        assert!(claims_of(&format!("h.{}.s", URL_SAFE_NO_PAD.encode("not json"))).unwrap_err().starts_with("id_token: "));
        assert_eq!(claims_of(&jwt(r#"{"iss":"i","aud":"a","exp":1}"#)).unwrap_err(), "id_token: no sub");
        assert_eq!(claims_of(&jwt(r#"{"iss":"i","aud":"a","sub":"s"}"#)).unwrap_err(), "id_token: no exp");
    }
}
