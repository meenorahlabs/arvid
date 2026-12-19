//! The names a person's own meetings may sit under in the storage: today's sign-in name, and each earlier name a local
//! marker for this storage recorded. Take back and the team fetch share this one rule, so a person's own folders are
//! never taken for a colleague's and never deleted as a colleague's.

use std::collections::BTreeSet;
use std::path::Path;

use super::folder::{folder_names, read_marker_file, resolve_folder};
use super::names::segment_ok;
use super::plan::{Marker, Sent};

/// `today` first, then each earlier name a marker sent to exactly this account and container recorded, sorted; each
/// kept only when it passes the name rule.
pub(crate) fn names_of(markers: impl IntoIterator<Item = Marker>, account: &str, container: &str, today: &str) -> Vec<String> {
    let mut who: BTreeSet<String> = markers
        .into_iter()
        .filter_map(|m| match m.sent_to() {
            Sent::To(p) if p.account == account && p.container == container => Some(p.sent_under),
            _ => None,
        })
        .collect();
    who.remove(today);
    let mut out = vec![today.to_string()];
    out.extend(who);
    out.retain(|w| segment_ok(w));
    out
}

/// The same over the markers of the plain folders of the person's events folder.
pub(crate) fn own_names_here(events: &Path, account: &str, container: &str, today: &str) -> Vec<String> {
    let markers = folder_names(events).into_iter().filter_map(|n| resolve_folder(events, &n).ok()).map(|f| read_marker_file(&f));
    names_of(markers, account, container, today)
}
