//! `build.sh` builds the helper into the app's sidecar folder and skips cargo while the binary is newer than the
//! manifest, the lock, the sources and the app's settings files (`apps/capture/settings/`, which the helper takes in
//! when it is compiled). The door's app id is fixed when the helper is compiled, from `ARVID_EDITION`
//! (`src/mcp.rs`), so the script also writes the edition it built with beside the binary, `<binary>.edition` holding the
//! one line `edition=<value>` (unset written as empty), and builds again whenever the edition asked for differs from
//! the recorded one or no record is there: a Staging build after a production build never reuses production's helper,
//! nor the other way round. Run on a copy of the script in a temporary folder laid out as the repository is
//! (`index-helper/` beside `src-tauri/binaries/`), with stand-ins for `cargo` and `rustc` first on PATH; nothing is
//! compiled. Unix only: the script is bash and the stand-ins are shell scripts.
#![cfg(unix)]

#[path = "support/process.rs"]
mod process;

use std::fs::{self, File};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime};

const TRIPLE: &str = "aarch64-apple-darwin";

struct Layout {
    _root: tempfile::TempDir,
    script: PathBuf,
    fake: PathBuf,
    target: PathBuf,
    calls: PathBuf,
    out: PathBuf,
    bin: PathBuf,
    record: PathBuf,
    settings: PathBuf,
}

fn executable(path: &Path, text: &str) {
    fs::write(path, text).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

fn layout() -> Layout {
    let root = tempfile::tempdir().unwrap();
    let helper = root.path().join("index-helper");
    fs::create_dir_all(helper.join("src")).unwrap();
    fs::copy(concat!(env!("CARGO_MANIFEST_DIR"), "/build.sh"), helper.join("build.sh")).unwrap();
    // The sources are old, set explicitly, so a binary written by the run is newer than all of them.
    let past = SystemTime::UNIX_EPOCH + Duration::from_secs(1_600_000_000);
    fs::create_dir_all(root.path().join("settings")).unwrap();
    for name in [
        "index-helper/Cargo.toml",
        "index-helper/Cargo.lock",
        "index-helper/src/main.rs",
        "settings/staging.settings",
        "settings/production.settings",
    ] {
        fs::write(root.path().join(name), "x\n").unwrap();
        File::options().write(true).open(root.path().join(name)).unwrap().set_modified(past).unwrap();
    }
    let fake = root.path().join("fake-bin");
    fs::create_dir_all(&fake).unwrap();
    executable(&fake.join("rustc"), &format!("#!/bin/sh\necho {TRIPLE}\n"));
    executable(
        &fake.join("cargo"),
        "#!/bin/sh\n\
         printf 'edition=%s\\n' \"${ARVID_EDITION-<unset>}\" >> \"$CALLS\"\n\
         mkdir -p \"$CARGO_TARGET_DIR/release\"\n\
         printf 'built for %s\\n' \"${ARVID_EDITION-<unset>}\" > \"$CARGO_TARGET_DIR/release/arvid-index\"\n\
         chmod 755 \"$CARGO_TARGET_DIR/release/arvid-index\"\n",
    );
    let binaries = root.path().join("src-tauri").join("binaries");
    Layout {
        script: helper.join("build.sh"),
        target: root.path().join("target"),
        calls: root.path().join("cargo-calls"),
        out: root.path().join("build-output"),
        bin: binaries.join(format!("arvid-index-{TRIPLE}")),
        record: binaries.join(format!("arvid-index-{TRIPLE}.edition")),
        settings: root.path().join("settings"),
        fake,
        _root: root,
    }
}

/// Runs the copied `build.sh` with `edition` (None: unset) and `args`, at most `BOUND`; its exit code and its output.
fn run(l: &Layout, edition: Option<&str>, args: &[&str]) -> (i32, String) {
    let mut cmd = Command::new("bash");
    cmd.arg(&l.script)
        .args(args)
        .env("PATH", format!("{}:{}", l.fake.display(), std::env::var("PATH").unwrap_or_default()))
        .env("CARGO_TARGET_DIR", &l.target)
        .env("CALLS", &l.calls)
        .stdin(Stdio::null())
        .stdout(File::create(&l.out).unwrap())
        .stderr(Stdio::from(File::options().append(true).open(&l.out).unwrap()));
    match edition {
        None => cmd.env_remove("ARVID_EDITION"),
        Some(v) => cmd.env("ARVID_EDITION", v),
    };
    let mut child = cmd.spawn().unwrap();
    let status = process::wait_bounded(&mut child, process::BOUND).expect("build.sh did not end");
    (status.code().unwrap_or(-1), fs::read_to_string(&l.out).unwrap_or_default())
}

fn calls(l: &Layout) -> Vec<String> {
    fs::read_to_string(&l.calls).unwrap_or_default().lines().map(String::from).collect()
}

fn record(l: &Layout) -> Option<String> {
    fs::read_to_string(&l.record).ok()
}

#[test]
fn build_sh_builds_again_when_the_edition_differs_and_skips_when_it_is_the_same() {
    let l = layout();

    let (code, out) = run(&l, None, &[]);
    assert_eq!(code, 0, "{out}");
    assert_eq!(calls(&l), ["edition=<unset>"], "production (unset) is built");
    assert_eq!(fs::read_to_string(&l.bin).unwrap(), "built for <unset>\n");
    assert_eq!(record(&l).as_deref(), Some("edition=\n"), "and recorded as empty");

    let (code, out) = run(&l, None, &[]);
    assert_eq!((code, calls(&l).len()), (0, 1), "the same edition again is skipped: {out}");
    assert!(out.contains("up to date"), "{out}");

    let (code, out) = run(&l, Some("staging"), &[]);
    assert_eq!(code, 0, "{out}");
    assert_eq!(calls(&l), ["edition=<unset>", "edition=staging"], "Staging after production is built again");
    assert_eq!(fs::read_to_string(&l.bin).unwrap(), "built for staging\n");
    assert_eq!(record(&l).as_deref(), Some("edition=staging\n"));
    let (_, out) = run(&l, Some("staging"), &[]);
    assert_eq!(calls(&l).len(), 2, "Staging again is skipped: {out}");

    let (_, out) = run(&l, Some(""), &[]);
    assert_eq!(calls(&l).len(), 3, "production (empty) after Staging is built again: {out}");
    assert_eq!(record(&l).as_deref(), Some("edition=\n"));
    let (_, out) = run(&l, None, &[]);
    assert_eq!(calls(&l).len(), 3, "unset after empty is the same edition: {out}");

    fs::remove_file(&l.record).unwrap();
    let (_, out) = run(&l, None, &[]);
    assert_eq!(calls(&l).len(), 4, "a binary with no record is built again: {out}");
    assert_eq!(record(&l).as_deref(), Some("edition=\n"));

    let (_, out) = run(&l, None, &["-f"]);
    assert_eq!(calls(&l).len(), 5, "-f builds whatever the record says: {out}");
    assert_eq!(record(&l).as_deref(), Some("edition=\n"));
}

#[test]
fn a_changed_settings_file_builds_again() {
    let l = layout();
    let (code, out) = run(&l, Some("staging"), &[]);
    assert_eq!(code, 0, "{out}");
    let (_, out) = run(&l, Some("staging"), &[]);
    assert_eq!(calls(&l).len(), 1, "nothing changed, so it is skipped: {out}");
    let later = SystemTime::now() + Duration::from_secs(60);
    File::options().write(true).open(l.settings.join("production.settings")).unwrap().set_modified(later).unwrap();
    let (code, out) = run(&l, Some("staging"), &[]);
    assert_eq!(code, 0, "{out}");
    assert_eq!(calls(&l), ["edition=staging", "edition=staging"], "a settings file newer than the binary builds again: {out}");
}

#[test]
fn a_failed_build_keeps_the_record_of_the_binary_that_is_there() {
    let l = layout();
    let (code, out) = run(&l, None, &[]);
    assert_eq!(code, 0, "{out}");
    executable(&l.fake.join("cargo"), "#!/bin/sh\nprintf 'edition=%s\\n' \"${ARVID_EDITION-<unset>}\" >> \"$CALLS\"\nexit 1\n");
    let (code, out) = run(&l, Some("staging"), &[]);
    assert_ne!(code, 0, "a failed cargo fails the script: {out}");
    assert_eq!(fs::read_to_string(&l.bin).unwrap(), "built for <unset>\n", "production's binary is still there");
    assert_eq!(record(&l).as_deref(), Some("edition=\n"), "a failed build never records the edition it was asked for: {out}");
    let (_, out) = run(&l, Some("staging"), &[]);
    assert_eq!(calls(&l), ["edition=<unset>", "edition=staging", "edition=staging"], "Staging is built again, never skipped over production's binary: {out}");
}
