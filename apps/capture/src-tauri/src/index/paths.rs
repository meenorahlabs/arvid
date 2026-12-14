//! Paths of the meetings index: the helper binary, the index file and its folder, the events folder. Every function
//! takes its inputs as arguments so the debug and release answers of both platforms are testable on one machine.

use std::path::{Path, PathBuf};

use crate::identity;

pub(crate) const HELPER_NAME: &str = "arvid-index";
pub(crate) const TRIPLE: &str = env!("TAURI_ENV_TARGET_TRIPLE");

/// The helper binary. A debug build runs it from `src-tauri/binaries/` where `build.sh` writes it with the build's
/// triple; a release build finds it beside the main executable, where Tauri bundles it without the triple.
pub(crate) fn helper_file(debug: bool, manifest_dir: &Path, current_exe: &Path, triple: &str) -> PathBuf {
    let ext = if triple.contains("windows") { ".exe" } else { "" };
    if debug {
        manifest_dir.join("binaries").join(format!("{HELPER_NAME}-{triple}{ext}"))
    } else {
        current_exe.parent().unwrap_or_else(|| Path::new("")).join(format!("{HELPER_NAME}{ext}"))
    }
}

/// The helper binary of this build.
pub(crate) fn helper_path() -> PathBuf {
    let exe = std::env::current_exe().unwrap_or_default();
    helper_file(identity::DEBUG, Path::new(env!("CARGO_MANIFEST_DIR")), &exe, TRIPLE)
}

/// The index file: `index/meetings.sqlite` under the app's local data, `index-dev/` in a debug build.
pub(crate) fn index_file(app_local_data: &Path, debug: bool) -> PathBuf {
    app_local_data.join(if debug { "index-dev" } else { "index" }).join("meetings.sqlite")
}

/// Makes the index folder and, on Unix, closes it to its owner (0700) whether it was new or older. A file where the
/// folder should be is an error.
pub(crate) fn prepare_index_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// The events folder the uploader writes in the meetings root. Only named, never touched.
pub(crate) fn events_dir(documents: &Path, build: identity::Build) -> PathBuf {
    documents.join(identity::meetings_root(build)).join("events")
}

/// The meetings root's `logs` folder, where the helper keeps its log. Only named, never touched.
pub(crate) fn logs_dir(documents: &Path, build: identity::Build) -> PathBuf {
    documents.join(identity::meetings_root(build)).join("logs")
}
