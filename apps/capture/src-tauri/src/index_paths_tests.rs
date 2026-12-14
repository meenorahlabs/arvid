//! Where Arvid finds the meetings index helper and where its index lives (Rulings 5 and 18). The helper
//! `arvid-index` is bundled as an `externalBin` in both conf files and built by `index-helper/build.sh` at the end of
//! the three `pretauri` scripts. A debug build finds it under `src-tauri/binaries/` with the triple of the build itself
//! (never a hardcoded Mac one), a release build beside the main executable. The index is
//! `<app local data>/index/meetings.sqlite` (`index-dev/` in a debug build), its folder 0700. The events folder is
//! only named here, never touched. Wired from `lib.rs` as `#[cfg(test)] mod index_paths_tests;`.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::identity::Build;
use crate::index::{events_dir, helper_file, index_file, logs_dir, prepare_index_dir, HELPER_NAME, TRIPLE};

const MANIFEST: &str = "/repo/apps/capture/src-tauri";

#[test]
fn a_debug_build_finds_the_helper_under_binaries_with_the_build_s_own_triple() {
    let exe = Path::new("/repo/target/debug/arvid-capture");
    assert_eq!(
        helper_file(true, Path::new(MANIFEST), exe, "aarch64-apple-darwin"),
        Path::new(MANIFEST).join("binaries").join("arvid-index-aarch64-apple-darwin")
    );
    assert_eq!(
        helper_file(true, Path::new(MANIFEST), exe, "x86_64-pc-windows-msvc"),
        Path::new(MANIFEST).join("binaries").join("arvid-index-x86_64-pc-windows-msvc.exe")
    );
    assert_eq!(
        helper_file(true, Path::new(MANIFEST), exe, "x86_64-unknown-linux-gnu"),
        Path::new(MANIFEST).join("binaries").join("arvid-index-x86_64-unknown-linux-gnu")
    );
}

#[test]
fn a_release_build_finds_the_helper_beside_the_main_executable_never_under_binaries() {
    let mac = Path::new("/Applications/Arvid.app/Contents/MacOS/arvid-capture");
    assert_eq!(
        helper_file(false, Path::new(MANIFEST), mac, "aarch64-apple-darwin"),
        PathBuf::from("/Applications/Arvid.app/Contents/MacOS/arvid-index")
    );
    let win = Path::new("C:/Users/example/AppData/Local/Arvid/arvid-capture.exe");
    assert_eq!(
        helper_file(false, Path::new(MANIFEST), win, "x86_64-pc-windows-msvc"),
        PathBuf::from("C:/Users/example/AppData/Local/Arvid/arvid-index.exe")
    );
    for (debug, triple) in [(false, "aarch64-apple-darwin"), (false, "x86_64-pc-windows-msvc")] {
        let p = helper_file(debug, Path::new(MANIFEST), mac, triple);
        assert!(!p.starts_with(Path::new(MANIFEST)), "a release build looked under the source tree: {p:?}");
    }
}

#[test]
fn the_triple_is_the_one_tauri_build_checked_and_the_debug_path_names_a_file_that_exists() {
    // tauri-build sets TAURI_ENV_TARGET_TRIPLE for this crate and refuses to build unless every externalBin exists as
    // `<entry>-<that triple>`, so the debug path must name exactly that file.
    assert_eq!(TRIPLE, env!("TAURI_ENV_TARGET_TRIPLE"));
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    assert_eq!(TRIPLE, "aarch64-apple-darwin");
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    assert_eq!(TRIPLE, "x86_64-pc-windows-msvc");
    let exe = Path::new("/repo/target/debug/arvid-capture");
    let p = helper_file(true, Path::new(env!("CARGO_MANIFEST_DIR")), exe, TRIPLE);
    assert!(p.is_file(), "the debug path names {p:?}, which is not the helper build.sh wrote");
}

#[test]
fn the_helper_path_of_this_build_takes_its_triple_from_the_build_never_a_written_one() {
    let src = include_str!("index/paths.rs");
    assert_eq!(src.matches("pub(crate) const TRIPLE: &str = env!(\"TAURI_ENV_TARGET_TRIPLE\");").count(), 1);
    assert_eq!(
        src.matches("helper_file(identity::DEBUG, Path::new(env!(\"CARGO_MANIFEST_DIR\")), &exe, TRIPLE)").count(),
        1,
        "helper_path must call helper_file with the build's own flag, manifest folder and triple"
    );
    for written in ["\"aarch64-apple-darwin\"", "\"x86_64-pc-windows-msvc\""] {
        assert_eq!(src.matches(written).count(), 0, "paths.rs writes the triple {written} itself");
    }
    assert_eq!(HELPER_NAME, "arvid-index");
}

#[test]
fn the_index_lives_in_the_local_data_folder_and_a_debug_build_uses_index_dev() {
    let d = Path::new("/home/example/.local/share/com.example.arvid");
    assert_eq!(index_file(d, false), d.join("index").join("meetings.sqlite"));
    assert_eq!(index_file(d, true), d.join("index-dev").join("meetings.sqlite"));
}

#[cfg(unix)]
#[test]
fn the_index_folder_is_made_0700_and_an_older_folder_is_closed_to_0700() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let fresh = tmp.path().join("app-data").join("index");
    prepare_index_dir(&fresh).unwrap();
    assert!(fresh.is_dir());
    assert_eq!(std::fs::metadata(&fresh).unwrap().permissions().mode() & 0o777, 0o700);
    let old = tmp.path().join("index-dev");
    std::fs::create_dir(&old).unwrap();
    std::fs::set_permissions(&old, std::fs::Permissions::from_mode(0o755)).unwrap();
    prepare_index_dir(&old).unwrap();
    assert_eq!(std::fs::metadata(&old).unwrap().permissions().mode() & 0o777, 0o700);
    let file = tmp.path().join("not-a-folder");
    std::fs::write(&file, b"x").unwrap();
    assert!(prepare_index_dir(&file).is_err(), "a file where the folder should be is an error, never used");
}

#[test]
fn the_events_folder_is_named_for_each_build_and_nothing_is_made() {
    let tmp = tempfile::tempdir().unwrap();
    let docs = tmp.path().join("Documents");
    assert_eq!(events_dir(&docs, Build::Open), docs.join("Arvid").join("events"));
    assert_eq!(events_dir(&docs, Build::Staging), docs.join("Arvid Staging").join("events"));
    assert_eq!(events_dir(&docs, Build::Closed), docs.join("arvid-capture").join("events"));
    assert!(!docs.exists(), "naming the events folder touched the disk");
}

#[test]
fn the_logs_folder_is_the_meetings_root_s_logs_beside_events_for_each_build_and_nothing_is_made() {
    // The same folder the screen code writes its traces to (`LOGS_DIR`, src/modules/capture/storage.open.ts).
    let tmp = tempfile::tempdir().unwrap();
    let docs = tmp.path().join("Documents");
    assert_eq!(logs_dir(&docs, Build::Open), docs.join("Arvid").join("logs"));
    assert_eq!(logs_dir(&docs, Build::Staging), docs.join("Arvid Staging").join("logs"));
    assert_eq!(logs_dir(&docs, Build::Closed), docs.join("arvid-capture").join("logs"));
    for build in [Build::Open, Build::Staging, Build::Closed] {
        assert_eq!(logs_dir(&docs, build).parent(), events_dir(&docs, build).parent(), "not beside events");
        assert!(!logs_dir(&docs, build).starts_with(events_dir(&docs, build)), "inside events, which the helper refuses");
    }
    assert!(!docs.exists(), "naming the logs folder touched the disk");
}

#[test]
fn start_hands_the_helper_this_build_s_logs_folder_and_the_bundle_s_own_version() {
    // `index::start` needs a running app, so its two lines are pinned in its source, as `helper_path` is above.
    let src = include_str!("index/mod.rs");
    assert_eq!(
        src.matches("logs_dir(&docs, identity::BUILD)").count(),
        1,
        "index::start must hand the helper the logs folder of this build's own meetings root"
    );
    assert_eq!(
        src.matches("app.package_info().version.to_string()").count(),
        1,
        "index::start must hand the helper the bundle's version, the number About and the sidebar show"
    );
    // The helper refuses a version that is empty, longer than 32 bytes or holds anything but 0-9 A-Z a-z . + - (exit 2,
    // and the index would be unavailable), so the bundle's version must be one it takes.
    let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let v = conf["version"].as_str().unwrap();
    assert!(
        (1..=32).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_alphanumeric() || b".+-".contains(&b)),
        "tauri.conf.json's version {v:?} is not one the helper takes"
    );
    // No other conf file sets a version of its own, so every edition hands the helper this number.
    for (name, text) in [
        ("tauri.windows.conf.json", include_str!("../tauri.windows.conf.json")),
        ("tauri.open.conf.json", include_str!("../../tauri.open.conf.json")),
        ("tauri.staging.conf.json", include_str!("../../tauri.staging.conf.json")),
    ] {
        let other: Value = serde_json::from_str(text).unwrap();
        assert!(other.get("version").is_none(), "{name} sets a version of its own");
    }
}

#[test]
fn both_conf_files_bundle_the_helper_and_the_open_build_keeps_it() {
    let mac: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(
        mac["bundle"]["externalBin"],
        json!(["../../../crates/capture-core/binaries/arvid-capture-helper", format!("binaries/{HELPER_NAME}")])
    );
    let win: Value = serde_json::from_str(include_str!("../tauri.windows.conf.json")).unwrap();
    assert_eq!(win["bundle"]["externalBin"], json!([format!("binaries/{HELPER_NAME}")]));
    // The open conf is merged over the base one: without an externalBin of its own the open app bundles the helper.
    let open: Value = serde_json::from_str(include_str!("../../tauri.open.conf.json")).unwrap();
    assert!(open["bundle"].get("externalBin").is_none(), "tauri.open.conf.json must not replace the helper list");
}

#[test]
fn the_three_pretauri_scripts_end_by_building_the_helper() {
    let pkg: Value = serde_json::from_str(include_str!("../../package.json")).unwrap();
    for name in ["pretauri", "pretauri:open", "pretauri:open:dev"] {
        let script = pkg["scripts"][name].as_str().unwrap_or_else(|| panic!("no script {name}"));
        assert!(script.ends_with(" && bash index-helper/build.sh"), "{name} = {script}");
        assert_eq!(script.matches("index-helper/build.sh").count(), 1, "{name} builds the helper once");
        assert!(script.contains("meeting-capture/build.sh"), "{name} still builds the Swift helper");
    }
}
