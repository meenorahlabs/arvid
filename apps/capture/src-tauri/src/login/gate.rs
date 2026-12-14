//! Every write to and delete of the login's keychain item goes through `LoginState::secrets_gate`, one at a time.
//! Entra replaces the refresh token on every use, so a refresh now WRITES the item (`keep_rotated`) while a sign-out
//! (`delete`) or a new sign-in (`persist_sign_in`) may write or delete it at the same moment. Without the gate a late
//! rotation could bring back an item a sign-out had deleted, or overwrite a newer sign-in's item with the old one.
//!
//! The rules: the gate is a std lock, taken only inside code that is already on a thread or the blocking pool (the
//! keychain call may wait on a prompt), and never held across an `.await`. The order is always gate first, then the
//! `inner` lock for a moment, never the other way round. A rotation decides AFTER it holds the gate, from the row as it
//! is then: still SignedIn under the same email, in the same sign-in (`session`). The store is a trait so these
//! orderings are tested with real threads and no keychain.

use std::sync::Mutex;

use super::owner::{owner_now, owner_of_token};
use super::refresh::is_current;
use super::secrets::{self, StoredLogin};
use super::setup::LoginProvider;
use super::sign_in::{apply_sign_in, Signed};
use super::status::Status;
use super::{LoginInner, NO_SETUP};
use crate::calendar::lock;


/// The keychain item, as the gate sees it.
pub(crate) trait Store {
    fn write(&self, provider: LoginProvider, s: &StoredLogin) -> Result<(), String>;
    fn delete(&self, provider: LoginProvider) -> Result<(), String>;
}

/// The real keychain (`secrets.rs`).
pub(crate) struct Keychain;

impl Store for Keychain {
    fn write(&self, provider: LoginProvider, s: &StoredLogin) -> Result<(), String> {
        secrets::write(provider, s)
    }
    fn delete(&self, provider: LoginProvider) -> Result<(), String> {
        secrets::delete(provider)
    }
}

/// A delete decided under the `inner` lock, by a sign-out or a dead session: the provider of the setup in force then, and
/// that provider's `LoginInner::persisted` count then. Taken in the same lock as the status change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Doomed {
    pub provider: Option<LoginProvider>,
    pub persisted: u64,
}

impl LoginInner {
    /// Taken under the lock, with the status change that decided the delete; counts it as pending until `delete` ends.
    pub(crate) fn doomed(&mut self) -> Doomed {
        self.pending_deletes += 1;
        Doomed { provider: self.provider(), persisted: self.provider().map_or(0, |p| self.persisted_of(p)) }
    }
}

/// The delete of a sign-out or a dead session, behind the gate. If a sign-in was saved since the delete was decided,
/// the item is that newer sign-in's and stays (`Ok`, nothing deleted): the gate orders the two, it does not say which
/// came first.
pub(crate) fn delete(gate: &Mutex<()>, inner: &Mutex<LoginInner>, store: &impl Store, doomed: Doomed) -> Result<(), String> {
    let _pending = PendingDelete(inner);   // lowers the count on every way out, after the keychain call
    let _held = lock(gate);
    let provider = doomed.provider.ok_or_else(|| NO_SETUP.to_string())?;
    if lock(inner).persisted_of(provider) != doomed.persisted {
        return Ok(());
    }
    store.delete(provider)
}

/// Ends one pending delete when dropped (`LoginInner::pending_deletes`).
struct PendingDelete<'a>(&'a Mutex<LoginInner>);

impl Drop for PendingDelete<'_> {
    fn drop(&mut self) {
        release(self.0);
    }
}

/// One decided delete that will not run (its thread could not start) or has run.
pub(crate) fn release(inner: &Mutex<LoginInner>) {
    let mut i = lock(inner);
    i.pending_deletes = i.pending_deletes.saturating_sub(1);
}

/// The provider and the name a rotation writes under — only while the row is still SignedIn under `email`, in sign-in
/// `session`. `None`: the row moved on, write nothing. The inner `None`: signed in with no setup in force.
pub(crate) fn rotation_target(i: &LoginInner, email: &str, session: u64) -> Option<(Option<LoginProvider>, String)> {
    if !is_current(&i.status, email) || i.session != session {
        return None;
    }
    let Status::SignedIn { name, .. } = &i.status else { return None };
    Some((i.provider(), name.clone()))
}

/// Keep the refresh token the provider just rotated: behind the gate, and only if the row is still the sign-in the
/// refresh began under. `Ok` also when nothing was written because the row moved on. An `Err` is the keychain's
/// words; the old token still works, so it is only shown.
pub(crate) fn keep_rotated(gate: &Mutex<()>, inner: &Mutex<LoginInner>, store: &impl Store, email: &str, session: u64, refresh_token: String) -> Result<(), String> {
    let _held = lock(gate);
    let (target, owner) = {
        let i = lock(inner);
        (rotation_target(&i, email, session), owner_now(&i))
    };
    let Some((provider, name)) = target else { return Ok(()) };
    let provider = provider.ok_or_else(|| NO_SETUP.to_string())?;
    store.write(provider, &StoredLogin { email: email.into(), name, refresh_token, id: owner.as_ref().and_then(|o| o.id.clone()), company: owner.and_then(|o| o.company) })
}

/// A finished sign-in: the keychain write, then the row, both behind the gate (the write first, with no `inner` lock:
/// a prompt must not hold up `login_status_get`). Returns whether the person is signed in.
pub(crate) fn persist_sign_in(gate: &Mutex<()>, inner: &Mutex<LoginInner>, store: &impl Store, provider: LoginProvider, outcome: Result<Signed, String>) -> bool {
    let _held = lock(gate);
    let stored = outcome.and_then(|s| {
        let owner = owner_of_token(provider, &s.id_token.0, &s.email);
        store.write(provider, &StoredLogin { email: s.email.clone(), name: s.name.clone(), refresh_token: s.refresh_token.clone(), id: owner.id, company: owner.company })?;
        Ok(s)
    });
    let signed_in = stored.is_ok();
    let mut i = lock(inner);
    apply_sign_in(&mut i, stored);
    if signed_in {
        i.bump_persisted(provider);
    }
    signed_in
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    use super::*;
    use crate::login::refresh::fixtures::ME;
    use crate::login::setup::test_setup;

    /// A keychain that records every call and stays a moment inside a write, so a second caller has time to arrive.
    struct Slow {
        log: Mutex<Vec<String>>,
        inside_write: AtomicBool,
    }

    impl Slow {
        fn new() -> Self {
            Self { log: Mutex::new(Vec::new()), inside_write: AtomicBool::new(false) }
        }
        fn note(&self, s: String) {
            lock(&self.log).push(s);
        }
        fn log(&self) -> Vec<String> {
            lock(&self.log).clone()
        }
        /// Blocks until a write has begun (bounded: a hung test is a failed one).
        fn wait_inside_write(&self) {
            let until = Instant::now() + Duration::from_secs(10);
            while !self.inside_write.load(Ordering::SeqCst) {
                assert!(Instant::now() < until, "the write never began");
                std::thread::yield_now();
            }
        }
    }

    impl Store for Slow {
        fn write(&self, _: LoginProvider, s: &StoredLogin) -> Result<(), String> {
            self.note(format!("start:{}", s.refresh_token));
            self.inside_write.store(true, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(200));
            self.note(format!("end:{}", s.refresh_token));
            Ok(())
        }
        fn delete(&self, _: LoginProvider) -> Result<(), String> {
            self.note("delete".into());
            Ok(())
        }
    }

    fn row() -> Mutex<LoginInner> {
        Mutex::new(LoginInner { status: Status::SignedIn { name: "Name".into(), email: ME.into() }, setup: Some(test_setup()), ..LoginInner::default() })
    }

    fn signed(rt: &str) -> Signed {
        Signed { name: "Name".into(), email: ME.into(), refresh_token: rt.into(), id_token: ("idt".into(), 99) }
    }

    /// The sign-out's delete arrives while a rotation write is in flight: it waits, so the item ends deleted.
    #[test]
    fn a_delete_waits_for_a_rotation_write_in_flight() {
        let (gate, inner, store) = (Mutex::new(()), row(), Slow::new());
        std::thread::scope(|s| {
            let rotation = s.spawn(|| keep_rotated(&gate, &inner, &store, ME, 0, "rt2".into()));
            store.wait_inside_write();
            assert!(inner.try_lock().is_ok(), "the row is not held across the keychain call");
            let doomed = lock(&inner).doomed();
            delete(&gate, &inner, &store, doomed).unwrap();
            rotation.join().unwrap().unwrap();
        });
        assert_eq!(store.log(), ["start:rt2", "end:rt2", "delete"], "the late write never lands after the delete");
    }

    /// A delete decided before a new sign-in was saved, and run after it: the item is the new sign-in's and stays.
    #[test]
    fn a_late_delete_leaves_a_newer_sign_ins_item() {
        let (gate, inner, store) = (Mutex::new(()), row(), Slow::new());
        let doomed = lock(&inner).doomed();   // a sign-out or a dead session decided this
        assert!(persist_sign_in(&gate, &inner, &store, LoginProvider::Google, Ok(signed("new"))));
        delete(&gate, &inner, &store, doomed).unwrap();
        assert_eq!(store.log(), ["start:new", "end:new"], "no delete after the new item");
    }

    /// A sign-in saved for ANOTHER provider (the setup was swapped, the person signed in with the other one) does not
    /// cancel the delete of this provider's item: it is a different keychain item.
    #[test]
    fn another_providers_sign_in_does_not_cancel_a_delete() {
        let (gate, store) = (Mutex::new(()), Slow::new());
        let mut ms = test_setup();
        ms.provider = LoginProvider::Microsoft;
        let inner = Mutex::new(LoginInner { status: Status::SignedIn { name: "Name".into(), email: ME.into() }, setup: Some(ms), ..LoginInner::default() });
        let doomed = lock(&inner).doomed();
        assert_eq!(doomed.provider, Some(LoginProvider::Microsoft));
        crate::login::load::settle_setup(&mut lock(&inner), crate::login::setup::SetupOutcome::Ready(test_setup(), crate::login::setup::Destination { vendor: "v", host: None, region: None, project: None, provider: "google", domain: None, tenant_id: None, storage: None }), true);
        assert!(persist_sign_in(&gate, &inner, &store, LoginProvider::Google, Ok(signed("g"))));
        delete(&gate, &inner, &store, doomed).unwrap();
        assert_eq!(store.log(), ["start:g", "end:g", "delete"], "the Microsoft delete still happens");
    }

    /// Nothing was saved since: the delete happens. A re-import of the setup files (`settle_setup`) moves `session` and
    /// not the saved-sign-in count, and a failed sign-in saves nothing: both leave the delete in force.
    #[test]
    fn a_delete_still_happens_when_no_sign_in_was_saved_since() {
        let (gate, store) = (Mutex::new(()), Slow::new());
        let inner = row();
        let doomed = lock(&inner).doomed();
        delete(&gate, &inner, &store, doomed).unwrap();
        assert_eq!(store.log(), ["delete"]);
        let (inner, store) = (row(), Slow::new());
        let doomed = lock(&inner).doomed();
        crate::login::load::settle_setup(&mut lock(&inner), crate::login::setup::SetupOutcome::None, true);
        assert_eq!(lock(&inner).session, 1, "the swap moved the session");
        delete(&gate, &inner, &store, doomed).unwrap();
        assert_eq!(store.log(), ["delete"], "a re-import does not cancel the delete of the old sign-in's item");
        let (inner, store) = (row(), Slow::new());
        let doomed = lock(&inner).doomed();
        assert!(!persist_sign_in(&gate, &inner, &store, LoginProvider::Google, Err("Use your work account".into())));
        delete(&gate, &inner, &store, doomed).unwrap();
        assert_eq!(store.log(), ["delete"], "a sign-in that failed saved nothing");
        let none = Mutex::new(LoginInner::default());
        let doomed = lock(&none).doomed();
        assert_eq!(delete(&gate, &none, &store, doomed), Err(NO_SETUP.to_string()), "no setup: said, never skipped silently");
    }

    /// A new sign-in's write arrives while a rotation write is in flight: it waits, so the newer item is the last write.
    #[test]
    fn a_sign_in_write_waits_for_a_rotation_write_in_flight() {
        let (gate, inner, store) = (Mutex::new(()), row(), Slow::new());
        std::thread::scope(|s| {
            let rotation = s.spawn(|| keep_rotated(&gate, &inner, &store, ME, 0, "old".into()));
            store.wait_inside_write();
            assert!(persist_sign_in(&gate, &inner, &store, LoginProvider::Google, Ok(signed("new"))));
            rotation.join().unwrap().unwrap();
        });
        assert_eq!(store.log(), ["start:old", "end:old", "start:new", "end:new"]);
    }

    /// A rotation that queued behind a sign-in decides after it, from the row as it is then: the old sign-in's token
    /// is not written over the new one's, even for the same person.
    #[test]
    fn a_rotation_that_waited_for_a_sign_in_sees_the_new_session_and_writes_nothing() {
        let (gate, inner, store) = (Mutex::new(()), row(), Slow::new());
        std::thread::scope(|s| {
            let sign_in = s.spawn(|| persist_sign_in(&gate, &inner, &store, LoginProvider::Google, Ok(signed("new"))));
            store.wait_inside_write();
            assert!(inner.try_lock().is_ok(), "the row is not held across the keychain call");
            keep_rotated(&gate, &inner, &store, ME, 0, "old".into()).unwrap();
            assert!(sign_in.join().unwrap());
        });
        assert_eq!(store.log(), ["start:new", "end:new"], "the old session's token is refused");
        assert_eq!(lock(&inner).session, 1);
    }

    #[test]
    fn a_rotation_is_written_only_for_the_row_it_began_under() {
        let store = Slow::new();
        let gate = Mutex::new(());
        for (status, session, email) in [
            (Status::SignedOut, 0, ME),
            (Status::NeedsSignIn { email: ME.into(), reason: "r".into() }, 0, ME),
            (Status::SignedIn { name: "N".into(), email: "other@x.com".into() }, 0, ME),
            (Status::SignedIn { name: "N".into(), email: ME.into() }, 1, ME),
        ] {
            let inner = Mutex::new(LoginInner { status, setup: Some(test_setup()), ..LoginInner::default() });
            keep_rotated(&gate, &inner, &store, email, session, "rt2".into()).unwrap();
        }
        assert_eq!(store.log(), Vec::<String>::new());
        keep_rotated(&gate, &row(), &store, ME, 0, "rt2".into()).unwrap();
        assert_eq!(store.log(), ["start:rt2", "end:rt2"], "the current row writes");
        let no_setup = Mutex::new(LoginInner { status: Status::SignedIn { name: "N".into(), email: ME.into() }, ..LoginInner::default() });
        assert_eq!(keep_rotated(&gate, &no_setup, &store, ME, 0, "rt3".into()), Err(NO_SETUP.to_string()), "no setup: said, never skipped silently");
    }

    /// The call sites go through the gate; a direct keychain call would bypass it, and no behaviour test sees that.
    #[test]
    fn nothing_but_the_gate_writes_or_deletes_the_item() {
        #[cfg_attr(not(feature = "full"), allow(unused_mut))]   // extended only in the full build
        let mut files = vec![
            ("access.rs", include_str!("access.rs")),
            ("commands.rs", include_str!("commands.rs")),
            ("sign_in.rs", include_str!("sign_in.rs")),
            ("refresh.rs", include_str!("refresh.rs")),
            ("load.rs", include_str!("load.rs")),
            ("setup.rs", include_str!("setup.rs")),
            ("status.rs", include_str!("status.rs")),
            ("setup_import.rs", include_str!("../setup_import.rs")),
        ];
        #[cfg(feature = "full")]   // closed files: absent from the open copy
        files.extend([("fetch.rs", include_str!("fetch.rs")), ("spec_commands.rs", include_str!("spec_commands.rs"))]);
        for (name, src) in files {
            let prod = src.split("#[cfg(test)]\nmod tests").next().unwrap();
            assert_eq!(prod.matches(concat!("secrets::", "write(")).count(), 0, "{name} writes the item without the gate");
            assert_eq!(prod.matches(concat!("secrets::", "delete")).count(), 0, "{name} deletes the item without the gate");
        }
        let src = |s: &str| s.split("#[cfg(test)]\nmod tests").next().unwrap().to_string();
        assert_eq!(src(include_str!("commands.rs")).matches(concat!("gate::", "delete(")).count(), 1, "sign-out");
        assert_eq!(src(include_str!("access.rs")).matches(concat!("gate::", "delete(")).count(), 1, "a dead session");
        assert_eq!(src(include_str!("refresh.rs")).matches(concat!("gate::", "delete(")).count(), 1, "a dead ID-token session");
        assert_eq!(src(include_str!("access.rs")).matches(concat!("gate::", "keep_rotated(")).count(), 1, "the rotation");
        assert_eq!(src(include_str!("sign_in.rs")).matches(concat!("gate::", "persist_sign_in(")).count(), 1, "a finished sign-in");
    }

    /// A decided delete is pending until `delete` ends, whatever it ends with (the import waits on the count).
    #[test]
    fn a_decided_delete_is_pending_until_it_finishes_done_skipped_or_failed() {
        let (gate, store) = (Mutex::new(()), Slow::new());
        let inner = Mutex::new(LoginInner { setup: Some(test_setup()), ..LoginInner::default() });
        let doomed = lock(&inner).doomed();
        assert_eq!(lock(&inner).pending_deletes, 1);
        delete(&gate, &inner, &store, doomed).unwrap();
        assert_eq!(lock(&inner).pending_deletes, 0, "done");
        let doomed = lock(&inner).doomed();
        lock(&inner).bump_persisted(LoginProvider::Google);   // a newer sign-in was saved: the delete is skipped
        delete(&gate, &inner, &store, doomed).unwrap();
        assert_eq!(lock(&inner).pending_deletes, 0, "skipped");
        let none = Mutex::new(LoginInner::default());
        let doomed = lock(&none).doomed();
        assert!(delete(&gate, &none, &store, doomed).is_err());
        assert_eq!(lock(&none).pending_deletes, 0, "failed");
    }
}
