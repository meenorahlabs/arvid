//! The owner record: whose meeting it is. It is derived from the sign-in's ID token when the person signs in, kept on
//! the login row and (`id`, `company`) in the saved sign-in beside the refresh token, and given to a meeting only while
//! the row is signed in under the same address. Nothing is guessed: a Google company is the Workspace domain (`hd`), a
//! Microsoft company its tenant (`tid`).

use serde::Serialize;

use super::secrets::StoredLogin;
use super::setup::LoginProvider;
use super::{LoginInner, Status};
use crate::oauth::{claims_of, IdClaims};

/// The `tid` Microsoft documents for sign-ins to the personal-account tenant (the identity platform's ID-token claims
/// reference, the `tid` row). No source says it is the only tenant id that means "no company".
pub(crate) const MICROSOFT_PERSONAL_TENANT: &str = "9188040d-6c67-4c5b-b112-36a304b66dad";

/// Who a meeting belongs to. Holds no secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Owner {
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub company: Option<String>,
}

fn kind_of(provider: LoginProvider) -> &'static str {
    provider.id()
}

fn non_empty(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|s| !s.is_empty())
}

/// The record for a sign-in's claims and the address the sign-in accepted.
pub(crate) fn owner_of(provider: LoginProvider, c: &IdClaims, email: &str) -> Owner {
    let (id, company) = if provider.serves_id_token() {
        // Google: the subject, and the Workspace domain as the company.
        (Some(c.sub.as_str()).filter(|s| !s.is_empty()).map(|s| format!("google:{s}")), non_empty(&c.hd).map(String::from))
    } else {
        // Microsoft: the tenant and object id, and the tenant as the company unless it is the personal-account one.
        let id = match (non_empty(&c.tid), non_empty(&c.oid)) {
            (Some(t), Some(o)) => Some(format!("microsoft:{t}:{o}").to_lowercase()),
            _ => None,
        };
        let company = non_empty(&c.tid).filter(|t| !t.eq_ignore_ascii_case(MICROSOFT_PERSONAL_TENANT)).map(str::to_lowercase);
        (id, company)
    };
    Owner { kind: kind_of(provider), id, email: Some(email.into()), company }
}

/// `owner_of` for an ID token; one that does not parse gives the kind and the address only.
pub(crate) fn owner_of_token(provider: LoginProvider, id_token: &str, email: &str) -> Owner {
    match claims_of(id_token) {
        Ok(c) => owner_of(provider, &c, email),
        Err(_) => Owner { kind: kind_of(provider), id: None, email: Some(email.into()), company: None },
    }
}

/// The record a saved sign-in gives at launch (an item saved by an older version has no `id` or `company`).
pub(crate) fn owner_of_item(provider: LoginProvider, item: &StoredLogin) -> Owner {
    Owner { kind: kind_of(provider), id: item.id.clone(), email: Some(item.email.clone()), company: item.company.clone() }
}

/// The row's owner, only while it is signed in under the record's own address.
pub(crate) fn owner_now(i: &LoginInner) -> Option<Owner> {
    let Status::SignedIn { email, .. } = &i.status else { return None };
    i.owner.as_ref().filter(|o| o.email.as_deref() == Some(email.as_str())).cloned()
}

#[cfg(test)]
mod tests {
    // The owner record: whose meeting it is, taken from the sign-in's ID token when the person signs in, kept on the login
    // row and in the saved sign-in beside the refresh token, so a launch has it without a network call. It is given to a
    // meeting only while the row is signed in under the same address. A Google company is its Workspace domain (`hd`), a
    // Microsoft company its tenant (`tid`), except Microsoft's tenant for personal accounts; nothing is guessed.

    use std::cell::RefCell;
    use std::sync::Mutex;

    use super::super::gate::{keep_rotated, persist_sign_in, Store};
    use super::super::load::{apply_load, settle_setup};
    use super::super::refresh::fixtures::jwt;
    use super::super::secrets::StoredLogin;
    use super::super::setup::{test_setup, LoginProvider, LoginSetup, SetupOutcome};
    use super::super::sign_in::{apply_sign_in, Signed};
    use super::super::{LoginInner, Status};
    use super::{owner_now, owner_of, Owner, MICROSOFT_PERSONAL_TENANT};
    use crate::oauth::claims_of;

    pub(super) const OLA: &str = "ola@fjordlys.example";
    pub(super) const KARI: &str = "kari@fjordlys.example";
    pub(super) const TENANT: &str = "2f1e0d9c-8b7a-4655-9443-322110fedcba";
    pub(super) const OBJECT: &str = "7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d";

    pub(super) fn google_token(email: &str, hd: Option<&str>) -> String {
        let hd = hd.map(|h| format!(r#","hd":"{h}""#)).unwrap_or_default();
        jwt(&format!(r#"{{"iss":"https://accounts.google.com","aud":"cid","sub":"1047","exp":4102444800,"email":"{email}","email_verified":true,"name":"Ola"{hd}}}"#))
    }

    pub(super) fn microsoft_token(email: &str, tid: Option<&str>, oid: Option<&str>) -> String {
        let mut extra = String::new();
        if let Some(t) = tid {
            extra.push_str(&format!(r#","tid":"{t}""#));
        }
        if let Some(o) = oid {
            extra.push_str(&format!(r#","oid":"{o}""#));
        }
        jwt(&format!(r#"{{"iss":"https://login.microsoftonline.com/{TENANT}/v2.0","aud":"cid","sub":"ms-sub-1","exp":4102444800,"preferred_username":"{email}","name":"Kari"{extra}}}"#))
    }

    pub(super) fn owner(kind: &'static str, id: Option<&str>, email: &str, company: Option<&str>) -> Owner {
        Owner { kind, id: id.map(String::from), email: Some(email.into()), company: company.map(String::from) }
    }

    pub(super) fn signed(email: &str, token: String) -> Signed {
        Signed { name: "Ola".into(), email: email.into(), refresh_token: "rt-1".into(), id_token: (token, 4102444800) }
    }

    pub(super) fn row(provider: LoginProvider) -> LoginInner {
        LoginInner { setup: Some(LoginSetup { provider, ..test_setup() }), ..LoginInner::default() }
    }

    /// A saved sign-in that records every write.
    #[derive(Default)]
    pub(super) struct Kept(pub RefCell<Vec<StoredLogin>>);

    impl Store for Kept {
        fn write(&self, _provider: LoginProvider, s: &StoredLogin) -> Result<(), String> {
            self.0.borrow_mut().push(s.clone());
            Ok(())
        }
        fn delete(&self, _provider: LoginProvider) -> Result<(), String> {
            Ok(())
        }
    }

    fn item(id: Option<&str>, company: Option<&str>) -> StoredLogin {
        StoredLogin { email: OLA.into(), name: "Ola".into(), refresh_token: "rt-1".into(), id: id.map(String::from), company: company.map(String::from) }
    }

    #[test]
    fn a_google_owner_is_the_subject_the_address_and_the_workspace_domain() {
        let c = claims_of(&google_token(OLA, Some("fjordlys.example"))).unwrap();
        assert_eq!(owner_of(LoginProvider::Google, &c, OLA), owner("google", Some("google:1047"), OLA, Some("fjordlys.example")));
        for hd in [None, Some("")] {
            let c = claims_of(&google_token(OLA, hd)).unwrap();
            assert_eq!(owner_of(LoginProvider::Google, &c, OLA), owner("google", Some("google:1047"), OLA, None), "{hd:?}: no company is guessed from the address");
        }
    }

    #[test]
    fn a_microsoft_owner_is_the_tenant_and_object_id_lowercased_and_the_tenant_is_its_company() {
        let (tid, oid) = (TENANT.to_uppercase(), OBJECT.to_uppercase());
        let c = claims_of(&microsoft_token(KARI, Some(&tid), Some(&oid))).unwrap();
        assert_eq!(owner_of(LoginProvider::Microsoft, &c, KARI), owner("microsoft", Some(&format!("microsoft:{TENANT}:{OBJECT}")), KARI, Some(TENANT)));
    }

    #[test]
    fn a_personal_microsoft_account_has_no_company() {
        assert_eq!(MICROSOFT_PERSONAL_TENANT, "9188040d-6c67-4c5b-b112-36a304b66dad");
        for tid in [MICROSOFT_PERSONAL_TENANT.to_string(), MICROSOFT_PERSONAL_TENANT.to_uppercase()] {
            let c = claims_of(&microsoft_token("kari@outlook.example", Some(&tid), Some(OBJECT))).unwrap();
            assert_eq!(
                owner_of(LoginProvider::Microsoft, &c, "kari@outlook.example"),
                owner("microsoft", Some(&format!("microsoft:{MICROSOFT_PERSONAL_TENANT}:{OBJECT}")), "kari@outlook.example", None),
                "{tid}"
            );
        }
    }

    #[test]
    fn a_sign_in_puts_the_owner_on_the_row_and_its_ids_in_the_saved_sign_in() {
        let (gate, inner, kept) = (Mutex::new(()), Mutex::new(row(LoginProvider::Google)), Kept::default());
        assert!(persist_sign_in(&gate, &inner, &kept, LoginProvider::Google, Ok(signed(OLA, google_token(OLA, Some("fjordlys.example"))))));
        assert_eq!(owner_now(&inner.lock().unwrap()), Some(owner("google", Some("google:1047"), OLA, Some("fjordlys.example"))));
        let writes = kept.0.borrow();
        assert_eq!(writes.len(), 1);
        assert_eq!((writes[0].id.as_deref(), writes[0].company.as_deref()), (Some("google:1047"), Some("fjordlys.example")));
        assert_eq!((writes[0].email.as_str(), writes[0].refresh_token.as_str()), (OLA, "rt-1"));
    }

    #[test]
    fn a_microsoft_sign_in_takes_the_provider_of_the_setup_in_force() {
        let (gate, inner, kept) = (Mutex::new(()), Mutex::new(row(LoginProvider::Microsoft)), Kept::default());
        let token = microsoft_token(KARI, Some(TENANT), Some(OBJECT));
        assert!(persist_sign_in(&gate, &inner, &kept, LoginProvider::Microsoft, Ok(signed(KARI, token))));
        let want = owner("microsoft", Some(&format!("microsoft:{TENANT}:{OBJECT}")), KARI, Some(TENANT));
        assert_eq!(owner_now(&inner.lock().unwrap()), Some(want));
        assert_eq!(kept.0.borrow()[0].company.as_deref(), Some(TENANT));
    }

    #[test]
    fn a_launch_reads_the_owner_from_the_saved_sign_in_and_an_older_item_gives_the_address_only() {
        let loading = || LoginInner { status: Status::Loading, ..row(LoginProvider::Google) };
        let mut i = loading();
        apply_load(&mut i, LoginProvider::Google, Ok(Some(item(Some("google:1047"), Some("fjordlys.example")))));
        assert_eq!(i.status, Status::SignedIn { name: "Ola".into(), email: OLA.into() });
        assert_eq!(owner_now(&i), Some(owner("google", Some("google:1047"), OLA, Some("fjordlys.example"))));
        let mut i = loading();
        apply_load(&mut i, LoginProvider::Google, Ok(Some(item(None, None))));
        assert_eq!(owner_now(&i), Some(owner("google", None, OLA, None)), "an item an older Arvid saved: the address until the next sign-in");
        for stored in [Ok(None), Err("keychain: locked".to_string())] {
            let mut i = loading();
            apply_load(&mut i, LoginProvider::Google, stored);
            assert_eq!((owner_now(&i), i.owner.clone()), (None, None));
        }
        let mut i = LoginInner { status: Status::SignedOut, ..row(LoginProvider::Google) };
        apply_load(&mut i, LoginProvider::Google, Ok(Some(item(Some("google:1047"), None))));
        assert_eq!((i.status.clone(), i.owner.clone()), (Status::SignedOut, None), "a row that left Loading is left alone");
    }

    #[test]
    fn the_saved_sign_in_reads_an_older_item_and_writes_the_ids_only_when_known() {
        let old: StoredLogin = serde_json::from_str(r#"{"email":"ola@fjordlys.example","name":"Ola","refreshToken":"rt-1"}"#).unwrap();
        assert_eq!(old, item(None, None));
        assert_eq!(serde_json::to_string(&old).unwrap(), r#"{"email":"ola@fjordlys.example","name":"Ola","refreshToken":"rt-1"}"#);
        let new = item(Some("google:1047"), Some("fjordlys.example"));
        let text = serde_json::to_string(&new).unwrap();
        assert_eq!(text, r#"{"email":"ola@fjordlys.example","name":"Ola","refreshToken":"rt-1","id":"google:1047","company":"fjordlys.example"}"#);
        assert_eq!(serde_json::from_str::<StoredLogin>(&text).unwrap(), new);
    }

    #[test]
    fn a_rotated_refresh_token_is_saved_with_the_ids() {
        let ms = owner("microsoft", Some(&format!("microsoft:{TENANT}:{OBJECT}")), KARI, Some(TENANT));
        let i = LoginInner {
            status: Status::SignedIn { name: "Kari".into(), email: KARI.into() },
            owner: Some(ms),
            session: 7,
            ..row(LoginProvider::Microsoft)
        };
        let (gate, inner, kept) = (Mutex::new(()), Mutex::new(i), Kept::default());
        keep_rotated(&gate, &inner, &kept, KARI, 7, "rt-2".into()).unwrap();
        let saved = kept.0.borrow()[0].clone();
        assert_eq!(saved.refresh_token, "rt-2");
        assert_eq!((saved.id, saved.company), (Some(format!("microsoft:{TENANT}:{OBJECT}")), Some(TENANT.to_string())));
    }

    #[test]
    fn the_owner_is_given_only_while_signed_in_under_the_same_address() {
        let o = owner("google", Some("google:1047"), OLA, Some("fjordlys.example"));
        let with = |status: Status| LoginInner { status, owner: Some(o.clone()), ..LoginInner::default() };
        for status in [
            Status::Unavailable,
            Status::SignedOut,
            Status::Loading,
            Status::SigningIn,
            Status::NeedsSignIn { email: OLA.into(), reason: "Needs signing in again".into() },
            Status::SignedIn { name: "Per".into(), email: "per@fjordlys.example".into() },
        ] {
            assert_eq!(owner_now(&with(status.clone())), None, "{status:?}");
        }
        assert_eq!(owner_now(&with(Status::SignedIn { name: "Ola".into(), email: OLA.into() })), Some(o));
    }

    #[test]
    fn a_failed_sign_in_and_a_new_setup_clear_the_owner() {
        let mut i = row(LoginProvider::Google);
        apply_sign_in(&mut i, Ok(signed(OLA, google_token(OLA, Some("fjordlys.example")))));
        assert!(i.owner.is_some());
        apply_sign_in(&mut i, Err("The sign-in was refused".into()));
        assert_eq!(i.owner, None);
        apply_sign_in(&mut i, Ok(signed(OLA, google_token(OLA, Some("fjordlys.example")))));
        settle_setup(&mut i, SetupOutcome::None, true);
        assert_eq!(i.owner, None);
    }

    mod security {
        // The owner record's security pins: what a missing or odd claim gives, that nothing but the record (never a token, a
        // name or a raw claim) reaches it or the saved sign-in's new keys, that it follows the person who is signed in, and
        // that the code around it writes no log line.

        use std::collections::BTreeSet;
        use std::sync::Mutex;

        use super::super::super::gate::persist_sign_in;
        use super::super::{owner_now, owner_of_token, Owner, MICROSOFT_PERSONAL_TENANT};
        use super::{google_token, microsoft_token, row, signed, Kept, KARI, OBJECT, OLA, TENANT};
        use super::super::super::refresh::fixtures::jwt;
        use super::super::super::refresh::{apply_needs_sign_in, apply_token};
        use super::super::super::setup::LoginProvider;
        use super::super::super::sign_in::{apply_sign_in, Signed};

        #[test]
        fn a_missing_or_odd_claim_never_makes_a_wrong_owner() {
            let g = |hd: Option<&str>| owner_of_token(LoginProvider::Google, &google_token(OLA, hd), OLA);
            assert_eq!((g(None).company, g(Some("")).company), (None, None));
            let m = |tid: Option<&str>, oid: Option<&str>| owner_of_token(LoginProvider::Microsoft, &microsoft_token(KARI, tid, oid), KARI);
            let both = |o: Owner| (o.id, o.company);
            assert_eq!(both(m(None, Some(OBJECT))), (None, None), "no tenant: no id, no company");
            assert_eq!(both(m(Some(TENANT), None)), (None, Some(TENANT.to_string())), "no object id: the company, no id");
            assert_eq!(both(m(Some(""), Some(OBJECT))), (None, None));
            assert_eq!(both(m(Some(TENANT), Some(""))), (None, Some(TENANT.to_string())));
            assert_eq!(m(Some(&MICROSOFT_PERSONAL_TENANT.to_uppercase()), Some(OBJECT)).company, None);
            for bad in ["", "not-a-token", "a.b", "a.!!!.c"] {
                for p in [LoginProvider::Google, LoginProvider::Microsoft] {
                    let o = owner_of_token(p, bad, OLA);
                    assert_eq!((o.kind, o.id, o.email.as_deref(), o.company), (p.id(), None, Some(OLA), None), "{bad:?}");
                }
            }
        }

        #[test]
        fn nothing_but_the_record_reaches_the_owner_or_the_saved_sign_in() {
            let token = jwt(r#"{"iss":"https://accounts.google.com","aud":"cid-XYZ-777","sub":"1047","exp":4102444800,"email":"ola@fjordlys.example","email_verified":true,"hd":"fjordlys.example","name":"Ola Hemmelig","given_name":"Olahem","nonce":"n-SECRET-1","picture":"https://pic.example/ola.png","at_hash":"AT-HASH-1"}"#);
            let (gate, inner, kept) = (Mutex::new(()), Mutex::new(row(LoginProvider::Google)), Kept::default());
            let mut s = signed(OLA, token);
            s.refresh_token = "rt-SECRET-2".into();
            assert!(persist_sign_in(&gate, &inner, &kept, LoginProvider::Google, Ok(s)));
            let text = serde_json::to_string(&owner_now(&inner.lock().unwrap()).unwrap()).unwrap();
            assert_eq!(text, r#"{"kind":"google","id":"google:1047","email":"ola@fjordlys.example","company":"fjordlys.example"}"#);
            assert_eq!(text.matches("1047").count(), 1, "the subject only inside the id");
            let saved = kept.0.borrow()[0].clone();
            let ids = format!("{:?} {:?}", saved.id, saved.company);
            assert_eq!(ids, r#"Some("google:1047") Some("fjordlys.example")"#);
            for never in ["Hemmelig", "Olahem", "n-SECRET-1", "pic.example", "AT-HASH-1", "cid-XYZ-777", "rt-SECRET-2", "eyJ"] {
                assert!(!text.contains(never) && !ids.contains(never), "{never}");
            }
        }

        #[test]
        fn a_refresh_keeps_the_owner_and_a_dead_session_gives_none() {
            let mut i = row(LoginProvider::Google);
            apply_sign_in(&mut i, Ok(signed(OLA, google_token(OLA, Some("fjordlys.example")))));
            let first = owner_now(&i).unwrap();
            assert!(apply_token(&mut i, OLA, (google_token(OLA, Some("fjordlys.example")), 4102444900)));
            assert_eq!(owner_now(&i), Some(first));
            assert!(apply_needs_sign_in(&mut i, OLA, "Needs signing in again".into()));
            assert_eq!(owner_now(&i), None);
        }

        #[test]
        fn another_person_s_sign_in_replaces_the_owner_whole() {
            let mut i = row(LoginProvider::Google);
            apply_sign_in(&mut i, Ok(signed(OLA, google_token(OLA, Some("fjordlys.example")))));
            let per = "per@other.example";
            let token = jwt(&format!(r#"{{"iss":"https://accounts.google.com","aud":"cid","sub":"2093","exp":4102444800,"email":"{per}","email_verified":true}}"#));
            apply_sign_in(&mut i, Ok(Signed { name: "Per".into(), email: per.into(), refresh_token: "rt-3".into(), id_token: (token, 4102444800) }));
            assert_eq!(owner_now(&i), Some(Owner { kind: "google", id: Some("google:2093".into()), email: Some(per.into()), company: None }), "no company is kept from Ola");
        }

        #[test]
        fn a_new_saved_sign_in_holds_its_three_keys_and_the_two_ids_only() {
            let keys = |provider: LoginProvider, token: String, email: &str| -> BTreeSet<String> {
                let (gate, inner, kept) = (Mutex::new(()), Mutex::new(row(provider)), Kept::default());
                assert!(persist_sign_in(&gate, &inner, &kept, provider, Ok(signed(email, token))));
                let v = serde_json::to_value(&kept.0.borrow()[0]).unwrap();
                v.as_object().unwrap().keys().cloned().collect()
            };
            let set = |k: &[&str]| -> BTreeSet<String> { k.iter().map(|s| s.to_string()).collect() };
            assert_eq!(keys(LoginProvider::Google, google_token(OLA, Some("fjordlys.example")), OLA), set(&["email", "name", "refreshToken", "id", "company"]));
            assert_eq!(keys(LoginProvider::Microsoft, microsoft_token(KARI, Some(MICROSOFT_PERSONAL_TENANT), Some(OBJECT)), KARI), set(&["email", "name", "refreshToken", "id"]));
        }

        #[test]
        fn the_owner_device_id_and_stamp_code_write_no_log_line() {
            for (name, src) in [("login/owner.rs", include_str!("owner.rs")), ("meeting_stamp.rs", include_str!("../meeting_stamp.rs")), ("device_id.rs", include_str!("../device_id.rs"))] {
                let prod = src.split("#[cfg(test)]").next().unwrap();
                for never in ["println!", "eprintln!", "print!(", "dbg!", "log::", "tracing::", ".emit(", "trace("] {
                    assert!(!prod.contains(never), "{name}: {never}");
                }
            }
        }

        #[test]
        fn an_empty_google_subject_gives_no_id() {
            let token = jwt(r#"{"iss":"https://accounts.google.com","aud":"cid","sub":"","exp":4102444800,"email":"ola@fjordlys.example","email_verified":true,"hd":"fjordlys.example"}"#);
            let o = owner_of_token(LoginProvider::Google, &token, OLA);
            assert_eq!((o.id, o.company.as_deref()), (None, Some("fjordlys.example")), "an empty subject is no person: no shared id `google:`");
        }

        /// A keychain that refuses every write.
        struct Refusing;

        impl super::super::super::gate::Store for Refusing {
            fn write(&self, _provider: LoginProvider, _s: &super::super::super::secrets::StoredLogin) -> Result<(), String> {
                Err("keychain: locked".into())
            }
            fn delete(&self, _provider: LoginProvider) -> Result<(), String> {
                Ok(())
            }
        }

        #[test]
        fn nothing_but_the_record_reaches_a_microsoft_owner_or_the_saved_sign_in() {
            let token = jwt(&format!(r#"{{"iss":"https://login.microsoftonline.com/{TENANT}/v2.0","aud":"cid-MS-555","sub":"ms-SUB-9","exp":4102444800,"preferred_username":"alias-UPN@fjordlys.example","email":"{KARI}","name":"Kari Hemmelig","nonce":"n-SECRET-3","tid":"{TENANT}","oid":"{OBJECT}","uti":"UTI-7","rh":"RH-8"}}"#));
            let (gate, inner, kept) = (Mutex::new(()), Mutex::new(row(LoginProvider::Microsoft)), Kept::default());
            let mut s = signed(KARI, token);
            s.refresh_token = "rt-SECRET-4".into();
            assert!(persist_sign_in(&gate, &inner, &kept, LoginProvider::Microsoft, Ok(s)));
            let text = serde_json::to_string(&owner_now(&inner.lock().unwrap()).unwrap()).unwrap();
            assert_eq!(text, format!(r#"{{"kind":"microsoft","id":"microsoft:{TENANT}:{OBJECT}","email":"{KARI}","company":"{TENANT}"}}"#));
            let saved = kept.0.borrow()[0].clone();
            let ids = format!("{:?} {:?}", saved.id, saved.company);
            for never in ["ms-SUB-9", "alias-UPN", "Hemmelig", "n-SECRET-3", "cid-MS-555", "UTI-7", "RH-8", "login.microsoftonline", "rt-SECRET-4", "eyJ"] {
                assert!(!text.contains(never) && !ids.contains(never), "{never}");
            }
        }

        #[test]
        fn a_sign_out_gives_no_owner_and_the_next_sign_in_makes_it_anew() {
            let mut i = row(LoginProvider::Google);
            apply_sign_in(&mut i, Ok(signed(OLA, google_token(OLA, Some("fjordlys.example")))));
            assert!(owner_now(&i).is_some());
            assert!(super::super::super::commands::begin_sign_out(&mut i).is_some());
            assert_eq!(owner_now(&i), None, "signed out: no owner for a meeting");
            let per = "per@other.example";
            let token = jwt(&format!(r#"{{"iss":"https://accounts.google.com","aud":"cid","sub":"2093","exp":4102444800,"email":"{per}","email_verified":true}}"#));
            apply_sign_in(&mut i, Ok(Signed { name: "Per".into(), email: per.into(), refresh_token: "rt-3".into(), id_token: (token, 4102444800) }));
            assert_eq!(owner_now(&i), Some(Owner { kind: "google", id: Some("google:2093".into()), email: Some(per.into()), company: None }));
        }

        #[test]
        fn a_sign_in_whose_save_fails_leaves_no_owner_not_even_the_last_one() {
            let (gate, inner) = (Mutex::new(()), Mutex::new(row(LoginProvider::Google)));
            apply_sign_in(&mut inner.lock().unwrap(), Ok(signed(OLA, google_token(OLA, Some("fjordlys.example")))));
            let per = "per@fjordlys.example";
            assert!(!persist_sign_in(&gate, &inner, &Refusing, LoginProvider::Google, Ok(signed(per, google_token(per, Some("fjordlys.example"))))));
            let i = inner.lock().unwrap();
            assert_eq!((owner_now(&i), i.owner.clone()), (None, None));
        }

        #[test]
        fn a_rotation_under_an_older_item_keeps_the_item_without_ids() {
            use super::super::super::load::apply_load;
            use super::super::super::gate::keep_rotated;
            use super::super::super::Status;
            let item = super::super::super::secrets::StoredLogin { email: KARI.into(), name: "Kari".into(), refresh_token: "rt-1".into(), id: None, company: None };
            let mut i = super::super::super::LoginInner { status: Status::Loading, ..row(LoginProvider::Microsoft) };
            apply_load(&mut i, LoginProvider::Microsoft, Ok(Some(item)));
            let session = i.session;
            let (gate, inner, kept) = (Mutex::new(()), Mutex::new(i), Kept::default());
            keep_rotated(&gate, &inner, &kept, KARI, session, "rt-2".into()).unwrap();
            let text = serde_json::to_string(&kept.0.borrow()[0]).unwrap();
            assert_eq!(text, format!(r#"{{"email":"{KARI}","name":"Kari","refreshToken":"rt-2"}}"#), "byte for byte the old shape");
        }

        #[test]
        fn the_login_code_that_moves_the_record_writes_no_log_line() {
            for (name, src) in [
                ("login/gate.rs", include_str!("gate.rs")),
                ("login/load.rs", include_str!("load.rs")),
                ("login/sign_in.rs", include_str!("sign_in.rs")),
                ("login/secrets.rs", include_str!("secrets.rs")),
            ] {
                let prod = src.split("#[cfg(test)]").next().unwrap();
                for never in ["println!", "eprintln!", "print!(", "dbg!", "log::", "tracing::", ".emit(", "trace("] {
                    assert!(!prod.contains(never), "{name}: {never}");
                }
            }
        }
    }
}
