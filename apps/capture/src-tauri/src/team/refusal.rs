//! What the team's storage said, and which refusal that is for the team part. A storage that refuses a person who was
//! never let in says "not let in yet". Once access has worked, a refusal says "cannot reach right now"; only a second
//! refusal with a fresh token, at least an hour after the first, says access has ended, because a role given or taken
//! takes time to reach the storage. A success clears all of it. The rules here are the one place that decides which
//! answer is which refusal; the uploader and every later pass call them.

use serde::{Deserialize, Serialize};

use crate::login::access::StorageDenied;

/// How long after the first fresh refusal a second one means access has ended.
const AN_HOUR_MS: i64 = 3_600_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Case {
    NotLetIn,
    CannotReach,
    AccessEnded,
}

/// What the uploader or the token saw.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Answer {
    Worked,
    /// A 403 `AuthorizationPermissionMismatch`; `fresh` says the token was fetched fresh for this pass.
    Mismatch { fresh: bool },
    /// Any other refusal of the storage or the token service.
    Unreachable,
}

impl Answer {
    /// The storage refused with this `x-ms-error-code` (or `HTTP <status>`).
    pub(crate) fn of_storage(code: &str, fresh: bool) -> Answer {
        if code == "AuthorizationPermissionMismatch" {
            Answer::Mismatch { fresh }
        } else {
            Answer::Unreachable
        }
    }

    /// A refused token is a refusal of the token service; a blip, an ended session or no sign-in is no answer of the
    /// storage.
    pub(crate) fn of_token(d: &StorageDenied) -> Option<Answer> {
        match d {
            StorageDenied::Refused(_) => Some(Answer::Unreachable),
            StorageDenied::Ended(_) | StorageDenied::Offline(_) | StorageDenied::NotSignedIn | StorageDenied::NotMicrosoft | StorageDenied::DirectOff => None,
        }
    }
}

/// The team connection's small state file. It holds no name, address or storage name.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Record {
    /// A team sign-in has succeeded on this computer (so a missing item means it ran out).
    pub signed_in: bool,
    /// The storage has let this account in at least once.
    pub let_in: bool,
    pub first_refused_at: Option<i64>,
    pub case: Option<Case>,
}

fn unless_ended(case: Option<Case>) -> Option<Case> {
    if case == Some(Case::AccessEnded) { case } else { Some(Case::CannotReach) }
}

pub(crate) fn after(mut rec: Record, answer: Answer, now_ms: i64) -> Record {
    match answer {
        Answer::Worked => {
            rec.let_in = true;
            rec.first_refused_at = None;
            rec.case = None;
        }
        Answer::Mismatch { .. } if !rec.let_in => rec.case = Some(Case::NotLetIn),
        Answer::Mismatch { fresh: false } => rec.case = unless_ended(rec.case),
        Answer::Mismatch { fresh: true } => match rec.first_refused_at {
            None => {
                rec.first_refused_at = Some(now_ms);
                rec.case = unless_ended(rec.case);
            }
            Some(first) if now_ms - first >= AN_HOUR_MS => rec.case = Some(Case::AccessEnded),
            Some(_) => rec.case = unless_ended(rec.case),
        },
        Answer::Unreachable => rec.case = unless_ended(rec.case),
    }
    rec
}
