//! What Settings' "Use your meetings in Claude and Codex" part reads: the two lines to copy, which add this Arvid's
//! own helper as this build's server (`server_name`) with `mcp --index <this Arvid's index>`, every argument quoted for the
//! shell of this computer, and whether a copy is needed at all: it is not when this Arvid's helper is exactly the
//! program of its build's plugin (`plugin_program`). This file builds text only: Arvid runs neither tool and asks the
//! helper nothing. Only the main window may ask.

use std::path::Path;
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::commands::WRONG_WINDOW;
use super::plugin_start::plugin_old;
use super::{IndexError, IndexState, Supervisor, INTERNAL, RESTARTING, UNAVAILABLE};

/// The server's name in both tools, the plugin's `.mcp.json` key of this build's plugin: Arvid Staging has its own, so
/// both can be added on one computer.
pub(crate) const fn server_name(build: crate::identity::Build) -> &'static str {
    match build {
        crate::identity::Build::Staging => "arvid-staging-meetings",
        crate::identity::Build::Closed | crate::identity::Build::Open => "arvid-meetings",
    }
}

pub(crate) const SERVER_NAME: &str = server_name(crate::identity::BUILD);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CopyShell {
    Posix,
    PowerShell,
}

/// The shell of the computer Arvid runs on.
pub(crate) fn this_shell() -> CopyShell {
    if cfg!(windows) {
        CopyShell::PowerShell
    } else {
        CopyShell::Posix
    }
}

/// One argument as the shell reads it back as one word.
pub(crate) fn quote(arg: &str, shell: CopyShell) -> String {
    match shell {
        CopyShell::Posix => {
            let plain = !arg.is_empty()
                && arg.chars().all(|c| c.is_ascii_alphanumeric() || "_./:@%+=,-".contains(c));
            if plain {
                arg.to_string()
            } else {
                format!("'{}'", arg.replace('\'', r"'\''"))
            }
        }
        CopyShell::PowerShell => {
            if arg == "--" {
                return "'--'".to_string();
            }
            let plain = !arg.is_empty()
                && arg.chars().all(|c| c.is_ascii_alphanumeric() || r"_.\:-".contains(c) || c == '/');
            if plain {
                return arg.to_string();
            }
            let mut out = String::from("'");
            for c in arg.chars() {
                out.push(c);
                if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
                    out.push(c);
                }
            }
            out.push('\'');
            out
        }
    }
}

fn join(words: &[&str], shell: CopyShell) -> String {
    words.iter().map(|w| quote(w, shell)).collect::<Vec<_>>().join(" ")
}

pub(crate) fn claude_line(helper: &str, index: &str, shell: CopyShell) -> String {
    join(&["claude", "mcp", "add", "--scope", "user", SERVER_NAME, "--", helper, "mcp", "--index", index], shell)
}

pub(crate) fn codex_line(helper: &str, index: &str, shell: CopyShell) -> String {
    join(&["codex", "mcp", "add", SERVER_NAME, "--", helper, "mcp", "--index", index], shell)
}

/// The program the build's own plugin starts (its `.mcp.json` command): the open Arvid's, or Arvid Staging's. The team
/// build has no plugin of its own.
pub(crate) const fn plugin_program(build: crate::identity::Build) -> Option<&'static str> {
    match build {
        crate::identity::Build::Closed => None,
        crate::identity::Build::Open => Some("/Applications/Arvid.app/Contents/MacOS/arvid-index"),
        crate::identity::Build::Staging => Some("/Applications/Arvid Staging.app/Contents/MacOS/arvid-index"),
    }
}

/// A copy is needed unless this Arvid's helper is exactly the program of the build's plugin.
pub(crate) fn copy_needed(build: crate::identity::Build, program: &str) -> bool {
    plugin_program(build) != Some(program)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AssistantsView {
    pub claude: String,
    pub codex: String,
    pub copy_needed: bool,
    pub plugin_old: bool,
}

fn path_text(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

pub(crate) fn assistants_get(
    sup: Option<&Arc<Supervisor>>,
    label: &str,
    shell: CopyShell,
) -> Result<AssistantsView, IndexError> {
    if label != crate::panel::MAIN_LABEL {
        return Err(IndexError::new(WRONG_WINDOW, "wrong_window"));
    }
    let Some(sup) = sup else { return Err(IndexError::new(RESTARTING, "restarting")) };
    let (program, index) = sup.launch_files();
    if program.as_os_str().is_empty() || index.as_os_str().is_empty() {
        return Err(IndexError::new(UNAVAILABLE, "unavailable"));
    }
    let old = plugin_old(crate::identity::BUILD, crate::edition_settings::plugin_update_notice(crate::identity::BUILD), &index);
    let (program, index) = (path_text(&program), path_text(&index));
    Ok(AssistantsView {
        claude: claude_line(&program, &index, shell),
        codex: codex_line(&program, &index, shell),
        copy_needed: copy_needed(crate::identity::BUILD, &program),
        plugin_old: old,
    })
}

#[tauri::command]
pub async fn index_assistants_get(app: AppHandle, window: tauri::Window) -> Result<AssistantsView, IndexError> {
    let label = window.label().to_string();
    let sup = app.try_state::<IndexState>().and_then(|s| s.get().cloned());
    tauri::async_runtime::spawn_blocking(move || assistants_get(sup.as_ref(), &label, this_shell()))
        .await
        .unwrap_or_else(|_| Err(IndexError::new(INTERNAL, "internal")))
}
