//! The one request loop every pass shares: put, list and delete. This is the only place a storage answer is retried,
//! a token is forced fresh or a refusal is recorded. A caller hands in one request (with the token it is given) and the
//! table that says what each status means; it gets back what happened, as words, never a status text or an address.
//! It traces nothing: its callers trace their own fixed lines.

use std::future::Future;
use std::time::Duration;

use super::put::Answer;
use crate::login::access::{Issued, StorageDenied};
use crate::team::refusal::Answer as Refusal;

/// How long to wait before the second and the third try of one request.
pub(crate) const RETRY_WAITS: [Duration; 2] = [Duration::from_secs(1), Duration::from_secs(5)];

/// What every request of a pass needs, and nothing else.
pub(crate) trait Requests {
    /// The team state holds a refusal: the next pass starts with a fresh token.
    fn refused_before(&self) -> bool;
    /// What the storage or the token service answered, for the team state.
    fn record(&self, answer: Refusal);
    async fn token(&self, force: bool) -> Result<Issued, StorageDenied>;
    async fn sleep(&self, d: Duration);
    /// A line for the session trace: fixed words, counts and a code, never a URL, a name or a token.
    fn trace(&self, line: &str);
}

/// How one request ended.
pub(crate) enum Tried<T> {
    /// Stored or answered, with what the sender returned beside the status (the body for a list).
    Done(T),
    /// The storage refused the pass (the code).
    Refused(String),
    /// This one request failed and the next may not (the code).
    Failed(String),
    /// The storage stayed busy for three tries (the code, if any).
    Gave(Option<String>),
    /// A fresh token, asked for after a first 401, was refused.
    Denied(StorageDenied),
}

/// A pass's first token: forced fresh after a recorded refusal, with whether it was. A refusal of the token is
/// recorded here.
pub(crate) async fn first_token(io: &impl Requests) -> Result<(Issued, bool), StorageDenied> {
    let fresh = io.refused_before();
    match io.token(fresh).await {
        Ok(issued) => Ok((issued, fresh)),
        Err(d) => {
            if let Some(a) = Refusal::of_token(&d) {
                io.record(a);
            }
            Err(d)
        }
    }
}

/// One request: up to three tries, after `RETRY_WAITS`, for a busy storage; one fresh token after a first 401 (then
/// `*fresh` is true and `*issued` the new token); a refusal is recorded. Nothing is recorded on success: each caller
/// records `Worked` once, at its own first success.
pub(crate) async fn attempt<T, F, Fut>(
    io: &impl Requests,
    issued: &mut Issued,
    fresh: &mut bool,
    mut send: F,
    classify: fn(Option<u16>, Option<&str>, bool) -> Answer,
) -> Tried<T>
where
    F: FnMut(String) -> Fut,
    Fut: Future<Output = (Option<u16>, Option<String>, T)>,
{
    let mut tries = 0usize;
    loop {
        let (status, code, value) = send(issued.token.clone()).await;
        match classify(status, code.as_deref(), *fresh) {
            Answer::Done => return Tried::Done(value),
            Answer::Refused(c) => {
                io.record(Refusal::of_storage(&c, *fresh));
                return Tried::Refused(c);
            }
            Answer::FailFile(c) => return Tried::Failed(c),
            Answer::RetryLater => {
                tries += 1;
                if tries >= 3 {
                    return Tried::Gave(code.filter(|c| !c.is_empty()).or(status.map(|s| format!("HTTP {s}"))));
                }
                io.sleep(RETRY_WAITS[tries - 1]).await;
            }
            Answer::FreshTokenOnce => match io.token(true).await {
                Ok(i) => {
                    *issued = i;
                    *fresh = true;
                }
                Err(d) => {
                    if let Some(a) = Refusal::of_token(&d) {
                        io.record(a);
                    }
                    return Tried::Denied(d);
                }
            },
        }
    }
}
