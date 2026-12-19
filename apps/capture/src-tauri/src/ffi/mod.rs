//! Operating-system calls Arvid makes that no crate in the lock provides, declared here by hand so the lock does not
//! change. Each file holds the declarations of one system library and the thin safe functions the rest of the app
//! calls; nothing here keeps state, logs, or decides anything.

#[cfg(target_os = "macos")]
pub(crate) mod app_name;
#[cfg(target_os = "macos")]
pub(crate) mod appkit;
#[cfg(target_os = "macos")]
pub(crate) mod avfoundation;
#[cfg(target_os = "macos")]
pub(crate) mod carbon;
pub(crate) mod clipboard;
#[cfg(target_os = "macos")]
pub(crate) mod coregraphics;
pub(crate) mod launched;
#[cfg(target_os = "macos")]
pub(crate) mod link_app;
#[cfg(windows)]
pub(crate) mod shell_assoc;
#[cfg(windows)]
pub(crate) mod winrt;
