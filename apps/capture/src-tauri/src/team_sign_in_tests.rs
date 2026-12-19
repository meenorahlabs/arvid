//! The team sign-in: its own browser sign-in into the team file's directory, with the Storage scope only, its own
//! keychain item, and its own token gate. A team outcome never ends the AI sign-in, and an AI outcome never ends the
//! team sign-in. Every write and delete of the team item takes the one secrets gate. Wired from `lib.rs` as
//! `#[cfg(test)] mod team_sign_in_tests;`.

use std::sync::Mutex;

use crate::login::access::{Issued, StorageDenied, STORAGE_SCOPE};
use crate::login::{LoginState, Status, StoredLogin, ACCOUNT, ACCOUNT_ARVID, ACCOUNT_DIRECT, ACCOUNT_MICROSOFT, ACCOUNT_SERVER_MICROSOFT, TEAM_ACCOUNT};
use crate::oauth::IdClaims;
use crate::team::file::parse;
use crate::team::sign_in::{accept_team, config, end_session, failed, save_rotated, sign_out, TeamStore, TEAM_SCOPE};
use crate::team::token::{outcome, settle, Outcome};
use crate::team::TeamInner;

const ZERO: &str = "00000000-0000-0000-0000-000000000000";
const KARI: &str = "kari@example.com";

/// A keychain item in memory. Each write or delete notes whether the gate was held at that moment.
struct Store<'a> {
    gate: &'a Mutex<()>,
    item: Mutex<Option<StoredLogin>>,
    calls: Mutex<Vec<(&'static str, bool)>>,
}

impl<'a> Store<'a> {
    fn new(gate: &'a Mutex<()>) -> Self {
        Store { gate, item: Mutex::new(Some(login("rt-1"))), calls: Mutex::new(vec![]) }
    }
    fn calls(&self) -> Vec<(&'static str, bool)> {
        self.calls.lock().unwrap().clone()
    }
}

impl TeamStore for Store<'_> {
    fn read(&self) -> Result<Option<StoredLogin>, String> {
        Ok(self.item.lock().unwrap().clone())
    }
    fn write(&self, l: &StoredLogin) -> Result<(), String> {
        self.calls.lock().unwrap().push(("write", self.gate.try_lock().is_err()));
        *self.item.lock().unwrap() = Some(l.clone());
        Ok(())
    }
    fn delete(&self) -> Result<(), String> {
        self.calls.lock().unwrap().push(("delete", self.gate.try_lock().is_err()));
        *self.item.lock().unwrap() = None;
        Ok(())
    }
}

fn login(rt: &str) -> StoredLogin {
    StoredLogin { email: KARI.into(), name: "Kari Nordmann".into(), refresh_token: rt.into(), id: None, company: None }
}

fn claims(tid: &str, email: Option<&str>, preferred: Option<&str>) -> IdClaims {
    IdClaims {
        sub: "s".into(),
        iss: format!("https://login.microsoftonline.com/{tid}/v2.0"),
        aud: ZERO.into(),
        exp: 1,
        email: email.map(String::from),
        email_verified: false,
        hd: None,
        name: Some("Kari Nordmann".into()),
        tid: Some(tid.into()),
        oid: Some("o".into()),
        preferred_username: preferred.map(String::from),
    }
}

#[test]
fn the_team_item_has_its_own_account_name() {
    assert_eq!(TEAM_ACCOUNT, "microsoft-team");
    for other in [ACCOUNT, ACCOUNT_DIRECT, ACCOUNT_SERVER_MICROSOFT, ACCOUNT_MICROSOFT, ACCOUNT_ARVID] {
        assert_ne!(TEAM_ACCOUNT, other, "no mode or provider shares the team's item");
    }
}

#[test]
fn the_team_sign_in_asks_the_storage_scope_in_the_team_file_s_directory() {
    assert_eq!(TEAM_SCOPE, "openid profile email offline_access https://storage.azure.com/.default");
    let file = parse(&format!(r#"{{"team":{{"account":"acmearvidmeetings","clientId":"{ZERO}","container":"meetings","tenantId":"{ZERO}","vendor":"azure"}}}}"#)).unwrap();
    let (client, c) = config(&file).unwrap();
    assert_eq!((client.client_id.as_str(), client.client_secret.is_none()), (ZERO, true), "a public client: PKCE, no secret");
    assert_eq!(c.scope, TEAM_SCOPE);
    assert_eq!(c.refresh_scope.as_deref(), Some(STORAGE_SCOPE), "every refresh names the Storage resource");
    assert!(c.auth_endpoint.contains(ZERO) && c.token_endpoint.contains(ZERO), "the team file's directory");
    assert!(!c.scope.contains("cognitiveservices"), "one resource per request");
    assert!(c.extra_auth_params.contains(&("prompt".to_string(), "select_account".to_string())), "the account picker");
    let src = include_str!("team/sign_in.rs");
    assert!(!src.contains("devicecode") && !src.contains("device_code"), "loopback with PKCE, never a device code");
}

#[test]
fn the_team_name_is_the_email_claim_else_the_sign_in_name_in_lower_case() {
    assert_eq!(accept_team(&claims(ZERO, Some("Kari@Example.com"), Some("other@example.com")), ZERO), Ok(("Kari Nordmann".into(), KARI.into())));
    assert_eq!(accept_team(&claims(ZERO, None, Some("KARI@EXAMPLE.COM")), ZERO), Ok(("Kari Nordmann".into(), KARI.into())));
    assert_eq!(accept_team(&claims("ABCDEF01-2222-3333-4444-555555555555", Some(KARI), None), "abcdef01-2222-3333-4444-555555555555").map(|n| n.1), Ok(KARI.into()), "the directory compared without case");
    let other = accept_team(&claims("11111111-2222-3333-4444-555555555555", Some(KARI), None), ZERO).unwrap_err();
    assert!(!other.contains("11111111") && !other.contains(KARI), "the refusal names no id and no email: {other}");
    assert!(accept_team(&claims(ZERO, None, None), ZERO).is_err(), "no name to file the meetings under");
}

#[test]
fn a_team_token_comes_from_the_team_item_and_its_rotation_is_saved_under_the_secrets_gate() {
    let gate = Mutex::new(());
    let store = Store::new(&gate);
    let inner = Mutex::new(TeamInner::signed_in("Kari Nordmann", KARI, 3));
    assert_eq!(save_rotated(&gate, &inner, &store, 3, KARI, "rt-2"), Ok(true));
    assert_eq!(store.calls(), [("write", true)], "written while the gate is held");
    assert_eq!(store.read().unwrap().map(|l| l.refresh_token), Some("rt-2".into()));
    assert_eq!(save_rotated(&gate, &inner, &store, 2, KARI, "rt-old"), Ok(false), "a refresh from an older sign-in writes nothing");
    assert_eq!(save_rotated(&gate, &inner, &store, 3, "other@example.com", "rt-x"), Ok(false), "another name writes nothing");
    sign_out(&gate, &inner, &store);
    assert_eq!(save_rotated(&gate, &inner, &store, 3, KARI, "rt-3"), Ok(false), "a rotation that lands after the sign-out writes nothing");
    assert_eq!(store.read().unwrap(), None);
    assert_eq!(store.calls(), [("write", true), ("delete", true)]);
    let src = include_str!("team/token.rs");
    assert!(src.contains("storage_with(") && !src.contains("access_with("), "the team token goes through the Storage path only");
    assert!(src.contains("secrets_gate"), "the rotation takes the one secrets gate");
    for other in ["read_account", "ACCOUNT_MICROSOFT", "secrets::"] {
        assert!(!src.contains(other), "the team token reads only the team item: {other}");
    }
    assert!(src.contains("self.store.read()"), "it reads the item through the store it was given");
}

#[test]
fn a_session_ending_answer_ends_the_team_sign_in_and_nothing_else() {
    let gate = Mutex::new(());
    let store = Store::new(&gate);
    let inner = Mutex::new(TeamInner::signed_in("Kari Nordmann", KARI, 5));
    let login_state = LoginState::new();
    let ai_before = format!("{:?}", login_state.inner.lock().unwrap().status);
    end_session(&gate, &inner, &store, 4);
    assert!(matches!(inner.lock().unwrap().status(), Status::SignedIn { .. }), "an answer for an older sign-in ends nothing");
    end_session(&gate, &inner, &store, 5);
    assert!(matches!(inner.lock().unwrap().status(), Status::NeedsSignIn { ref email, .. } if email == KARI));
    assert_eq!(store.calls(), [("delete", true)], "the team item goes, under the gate");
    assert_eq!(format!("{:?}", login_state.inner.lock().unwrap().status), ai_before, "the AI sign-in is not touched");
    let src = include_str!("team/sign_in.rs");
    assert!(!src.contains("LoginInner") && !src.contains("ACCOUNT_MICROSOFT"), "the team sign-in never writes the AI sign-in's row or item");
}

#[test]
fn each_token_answer_has_one_meaning_for_the_team_part() {
    let rows = [
        (StorageDenied::Ended("AADSTS50173".into()), Outcome::SignInAgain),
        (StorageDenied::Ended("AADSTS70043".into()), Outcome::SignInAgain),
        (StorageDenied::Ended("invalid_grant".into()), Outcome::SignInAgain),
        (StorageDenied::Ended("AADSTS50057".into()), Outcome::SignInAgain),
        (StorageDenied::Ended("AADSTS50034".into()), Outcome::SignInAgain),
        (StorageDenied::Ended("AADSTS99999".into()), Outcome::SignInAgain),
        (StorageDenied::Refused("AADSTS65001".into()), Outcome::CannotReach),
        (StorageDenied::Refused("HTTP 400".into()), Outcome::CannotReach),
        (StorageDenied::Offline("token: error sending request".into()), Outcome::Blip),
        (StorageDenied::NotSignedIn, Outcome::NotSignedIn),
        (StorageDenied::NotMicrosoft, Outcome::NotSignedIn),
        (StorageDenied::DirectOff, Outcome::NotSignedIn),
    ];
    for (d, want) in rows {
        assert_eq!(outcome(&d), want, "{d:?}");
    }
    assert!(!include_str!("team/token.rs").contains("AADSTS"), "nothing branches on a code number: a new sign-in shows the account's own state");
}

/// When the team token's answer says "sign in again", the team token itself ends the team sign-in, so the part says
/// so instead of staying Connected with nothing sent. Any other answer ends nothing, and the AI sign-in is never touched.
#[test]
fn a_token_answer_that_says_sign_in_again_ends_the_team_sign_in_and_nothing_else() {
    let login_state = LoginState::new();
    let ai_before = format!("{:?}", login_state.inner.lock().unwrap().status);
    let kept: [Result<Issued, StorageDenied>; 4] = [
        Err(StorageDenied::Refused("invalid_client".into())),
        Err(StorageDenied::Offline("token: error sending request".into())),
        Err(StorageDenied::NotSignedIn),
        Ok(Issued { token: "tok".into(), email: KARI.into(), session: 7 }),
    ];
    for got in kept {
        let gate = Mutex::new(());
        let store = Store::new(&gate);
        let inner = Mutex::new(TeamInner::signed_in("Kari Nordmann", KARI, 7));
        assert_eq!(settle(got.clone(), 7, &gate, &inner, &store), got, "the answer is passed on as it came");
        assert!(matches!(inner.lock().unwrap().status(), Status::SignedIn { .. }), "{got:?} ends nothing");
        assert!(store.calls().is_empty(), "{got:?} deletes nothing");
    }
    for code in ["invalid_grant", "AADSTS70043", "AADSTS50057", "AADSTS50034"] {
        let gate = Mutex::new(());
        let store = Store::new(&gate);
        let inner = Mutex::new(TeamInner::signed_in("Kari Nordmann", KARI, 7));
        let got: Result<Issued, StorageDenied> = Err(StorageDenied::Ended(code.into()));
        assert_eq!(settle(got.clone(), 6, &gate, &inner, &store), got);
        assert!(matches!(inner.lock().unwrap().status(), Status::SignedIn { .. }), "{code}: an answer for an older sign-in ends nothing");
        assert_eq!(settle(got.clone(), 7, &gate, &inner, &store), got);
        assert!(matches!(inner.lock().unwrap().status(), Status::NeedsSignIn { ref email, .. } if email == KARI), "{code}");
        assert_eq!(store.calls(), [("delete", true)], "{code}: the team item goes, under the gate");
    }
    assert_eq!(format!("{:?}", login_state.inner.lock().unwrap().status), ai_before, "the AI sign-in is not touched");
    let src = include_str!("team/token.rs");
    assert!(src.contains("settle(") && src.contains("storage_with("), "the team token settles what the Storage path answers");
}

/// A team sign-in that ends without signing in leaves one line for the part, naming no account or id, until the next
/// sign-in starts; the end of an older sign-in, or of one that already signed in, changes nothing.
#[test]
fn a_refused_team_sign_in_leaves_its_one_line_for_the_part() {
    let other = accept_team(&claims("11111111-2222-3333-4444-555555555555", Some(KARI), None), ZERO).unwrap_err();
    assert_eq!(other, "This account does not belong to your company's storage");
    let inner = Mutex::new(TeamInner::signing_in(4));
    failed(&inner, 3, other.clone());
    {
        let i = inner.lock().unwrap();
        assert_eq!((i.status(), i.last_error()), (Status::SigningIn, None), "an older sign-in's end changes nothing");
    }
    failed(&inner, 4, other.clone());
    {
        let i = inner.lock().unwrap();
        assert_eq!((i.status(), i.last_error()), (Status::SignedOut, Some(other.clone())));
    }
    let signed = Mutex::new(TeamInner::signed_in("Kari Nordmann", KARI, 4));
    failed(&signed, 4, other);
    let i = signed.lock().unwrap();
    assert!(matches!(i.status(), Status::SignedIn { .. }), "only a sign-in that is still running can fail");
    assert_eq!(i.last_error(), None);
}

/// A finished team sign-in is kept only for the sign-in that still runs, and written while the secrets gate is held;
/// one that Disconnect ended or a newer one replaced writes nothing. One team sign-in runs at a time.
#[test]
fn a_finished_team_sign_in_is_saved_under_the_secrets_gate_only_while_it_still_runs() {
    use crate::team::sign_in::{begin, persist};
    let gate = Mutex::new(());
    let store = Store::new(&gate);
    let inner = Mutex::new(TeamInner::default());
    inner.lock().unwrap().status = Status::SignedOut;
    let first = begin(&inner).unwrap();
    assert_eq!(begin(&inner), Err("a sign-in is already running".into()), "one team sign-in at a time");
    sign_out(&gate, &inner, &store);
    assert_eq!(persist(&gate, &inner, &store, first, "Kari Nordmann", KARI, "rt-ended"), Ok(false), "a sign-in that Disconnect ended writes nothing");
    let second = begin(&inner).unwrap();
    assert_ne!(first, second);
    assert_eq!(persist(&gate, &inner, &store, first, "Kari Nordmann", KARI, "rt-old"), Ok(false), "an older sign-in writes nothing");
    assert_eq!(persist(&gate, &inner, &store, second, "Kari Nordmann", KARI, "rt-2"), Ok(true));
    assert_eq!(store.calls(), [("delete", true), ("write", true)], "written while the gate is held");
    assert_eq!(store.read().unwrap().map(|l| (l.email, l.refresh_token)), Some((KARI.to_string(), "rt-2".to_string())));
    assert!(matches!(inner.lock().unwrap().status(), Status::SignedIn { ref email, .. } if email == KARI));
    assert_eq!(begin(&inner), Err("already signed in".into()));
}

/// The cached Storage token never prints: the team state's `Debug` shows it as redacted.
#[test]
fn the_team_state_never_prints_its_token() {
    let mut inner = TeamInner::default();
    inner.access = Some(crate::login::access::AccessToken { token: "tok-SECRET".into(), expires_at: 1, email: KARI.into() });
    let shown = format!("{inner:?}");
    assert!(!shown.contains("tok-SECRET") && shown.contains("<redacted>"), "{shown}");
}

/// The team sign-in is the loopback flow with PKCE: a fresh verifier and state from the system's random source for
/// each attempt, the code taken only with that state, the verifier sent with the code, and the account checked
/// against the team file's directory.
#[test]
fn the_team_sign_in_is_loopback_with_pkce_and_a_fresh_state_each_time() {
    let src = include_str!("team/sign_in.rs");
    let run = src.split_once("fn run(").expect("the sign-in thread's work").1.split_once("\n}\n").expect("its body ends at its closing brace").0;
    for step in ["Loopback::bind(", "fill_random(&mut random)", "challenge_for(&verifier)", "wait_for_code(&state,", "&code, &verifier, &redirect_uri", "accept_team(&claims, &file.tenant_id)"] {
        assert!(run.contains(step), "the team sign-in lacks {step}");
    }
}
