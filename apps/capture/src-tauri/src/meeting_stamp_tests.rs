//! The meeting stamp: what Arvid's Rust side tells the main window at each Start, read once: this computer's device
//! id (a random id made once and kept in the app-data folder), the owner of the sign-in, and which service makes the
//! transcript, the summary and the pictures. An Arvid account names the platform only; a company's own cloud names its
//! service and model; the full build names no service at all. Only the main window may ask.

use std::cell::Cell;
use std::collections::BTreeSet;
use std::fs;

use serde_json::{json, Value};

use crate::ai::config::ConfigError;
use crate::ai::provider::Vendor;
use crate::ai::{arvid, azure, google};
use crate::device_id::{device_id_in, is_device_id, DEVICE_ID_FILE};
use crate::login::Owner;
use crate::meeting_stamp::{stamp_for, MeetingStamp};

const DEVICE: &str = "5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a";

fn ola() -> Owner {
    Owner { kind: "google", id: Some("google:1047".into()), email: Some("ola@fjordlys.example".into()), company: Some("fjordlys.example".into()) }
}

fn ola_json() -> Value {
    json!({ "kind": "google", "id": "google:1047", "email": "ola@fjordlys.example", "company": "fjordlys.example" })
}

fn google_setup() -> Result<Vendor, ConfigError> {
    Ok(Vendor::Google(google::Config { project: "fjordlys-ai-1".into() }))
}

fn azure_setup(chat: Option<&str>) -> Result<Vendor, ConfigError> {
    Ok(Vendor::Azure(azure::Config {
        host: "fjordlys.services.ai.azure.com".into(),
        region: "swedencentral".into(),
        chat_deployment: chat.map(String::from),
        voice_live_url: None,
        phrase_list: vec![],
    }))
}

fn account_setup() -> Result<Vendor, ConfigError> {
    Ok(Vendor::Arvid(arvid::Config { server: "https://gw.fjordlys.example".into(), site: None }))
}

/// The stamp as the window gets it, and whether each source was asked: (sign-in, setup, device id).
fn stamp(direct: bool, owner: Option<Owner>, setup: Result<Vendor, ConfigError>) -> (Value, [bool; 3]) {
    let asked = [Cell::new(false), Cell::new(false), Cell::new(false)];
    let s = stamp_for(
        direct,
        "main",
        || {
            asked[0].set(true);
            owner
        },
        || {
            asked[1].set(true);
            setup
        },
        || {
            asked[2].set(true);
            Ok(DEVICE.to_string())
        },
    )
    .unwrap();
    (serde_json::to_value(&s).unwrap(), [asked[0].get(), asked[1].get(), asked[2].get()])
}

#[test]
fn the_device_id_is_made_once_and_kept_whole() {
    let dir = tempfile::tempdir().unwrap();
    let first = device_id_in(dir.path()).unwrap();
    assert!(is_device_id(&first), "{first}");
    assert_eq!(device_id_in(dir.path()).unwrap(), first);
    assert_eq!(DEVICE_ID_FILE, "device-id.json");
    let kept: Value = serde_json::from_str(&fs::read_to_string(dir.path().join(DEVICE_ID_FILE)).unwrap()).unwrap();
    assert_eq!(kept, json!({ "deviceId": first }));
    let names: Vec<String> = fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names, vec!["device-id.json".to_string()], "no temporary file is left behind");
}

#[test]
fn a_new_folder_is_made_and_every_device_id_is_a_random_version_4_id() {
    let mut seen = BTreeSet::new();
    for _ in 0..64 {
        let dir = tempfile::tempdir().unwrap();
        let id = device_id_in(&dir.path().join("app data")).unwrap();
        assert!(is_device_id(&id), "{id}");
        assert!(seen.insert(id), "two computers got the same id");
    }
    for good in [DEVICE, "00000000-0000-4000-8000-000000000000", "ffffffff-ffff-4fff-bfff-ffffffffffff"] {
        assert!(is_device_id(good), "{good}");
    }
    for bad in [
        "",
        "5F0C3A52-8D1E-4B7A-9C2E-0F1D2E3C4B5A",
        "5f0c3a528d1e4b7a9c2e0f1d2e3c4b5a",
        "5f0c3a52-8d1e-1b7a-9c2e-0f1d2e3c4b5a",
        "5f0c3a52-8d1e-4b7a-cc2e-0f1d2e3c4b5a",
        "{5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a}",
        "5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5",
        "5f0c3a52-8d1e-4b7a-9c2e-0f1d2e3c4b5a ",
        "Karis-MacBook-Pro",
    ] {
        assert!(!is_device_id(bad), "{bad}");
    }
}

#[test]
fn a_damaged_or_foreign_device_id_file_gets_a_new_id_which_is_then_kept() {
    for text in ["", "{", "[]", r#"{"deviceId":7}"#, r#"{"deviceId":"Karis-MacBook-Pro"}"#, r#"{"deviceId":"5F0C3A52-8D1E-4B7A-9C2E-0F1D2E3C4B5A"}"#] {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(DEVICE_ID_FILE), text).unwrap();
        let id = device_id_in(dir.path()).unwrap();
        assert!(is_device_id(&id), "{text}: {id}");
        assert_eq!(device_id_in(dir.path()).unwrap(), id, "{text}: kept from then on");
    }
}

#[test]
fn a_device_id_comes_from_randomness_alone_and_is_written_whole() {
    let prod = include_str!("device_id.rs").split("#[cfg(test)]").next().unwrap();
    for needed in ["fill_random(", ".tmp", "rename("] {
        assert!(prod.contains(needed), "{needed}");
    }
    for never in ["hostname", "COMPUTERNAME", "IOPlatform", "MachineGuid", "machine-id", "whoami", "mac_address", "device_name", "read_account", "USER"] {
        assert!(!prod.contains(never), "the device id must not come from {never}");
    }
}

#[test]
fn the_full_build_stamps_the_signed_in_person_and_names_no_service() {
    let (v, asked) = stamp(false, Some(ola()), google_setup());
    assert_eq!(v, json!({ "deviceId": DEVICE, "owner": ola_json() }));
    assert_eq!(asked, [true, false, true], "the full build never reads ai.json for the stamp");
    assert_eq!(stamp(false, None, google_setup()).0, json!({ "deviceId": DEVICE }));
}

#[test]
fn an_arvid_account_names_the_platform_for_all_three_and_nothing_else() {
    let (v, asked) = stamp(true, Some(ola()), account_setup());
    let platform = json!({ "service": "arvid-platform" });
    assert_eq!(v, json!({ "deviceId": DEVICE, "owner": { "kind": "arvid-account" }, "madeWith": { "transcript": platform, "summary": platform, "pictures": platform } }));
    assert_eq!(asked, [false, true, true], "an account has no sign-in; its account and person come from the Start answer");
    let text = v.to_string();
    for never in ["model", "vendor", "region", "gemini", "google", "azure", "mai-", "gw.fjordlys"] {
        assert!(!text.contains(never), "{never} in {text}");
    }
}

#[test]
fn a_company_s_own_google_names_vertex_and_its_models() {
    let (v, _) = stamp(true, Some(ola()), google_setup());
    assert_eq!(v["owner"], ola_json());
    assert_eq!(v["madeWith"], json!({
        "transcript": { "service": "google-vertex", "model": "gemini-3.5-transcribe-live" },
        "summary": { "service": "google-vertex", "model": "gemini-3.5-flash" },
        "pictures": { "service": "google-vertex", "model": "gemini-3.5-flash" },
    }));
    assert_eq!((google::LIVE_MODEL, google::MODEL), ("gemini-3.5-transcribe-live", "gemini-3.5-flash"), "the stamp names the models the calls use");
}

#[test]
fn a_company_s_own_azure_names_the_transcriber_and_the_chat_deployment_or_nothing_for_them() {
    let (v, _) = stamp(true, None, azure_setup(Some("fjordlys-chat")));
    assert_eq!(v, json!({ "deviceId": DEVICE, "madeWith": {
        "transcript": { "service": "azure", "model": "mai-transcribe-2" },
        "summary": { "service": "azure", "model": "fjordlys-chat" },
        "pictures": { "service": "azure", "model": "fjordlys-chat" },
    } }));
    let (v, _) = stamp(true, None, azure_setup(None));
    assert_eq!(v["madeWith"], json!({ "transcript": { "service": "azure", "model": "mai-transcribe-2" } }), "no chat deployment: no summary and no picture descriptions are made");
    assert_eq!(azure::TRANSCRIBE_MODEL, "mai-transcribe-2");
}

#[test]
fn an_unreadable_setup_names_no_service() {
    for setup in [Err(ConfigError::Missing), Err(ConfigError::Invalid("ai.json: the project is missing".into()))] {
        assert_eq!(stamp(true, Some(ola()), setup).0, json!({ "deviceId": DEVICE, "owner": ola_json() }));
    }
}

#[test]
fn a_device_id_that_cannot_be_kept_leaves_the_stamp_without_one() {
    let s = stamp_for(true, "main", || None, google_setup, || Err("app data: read-only".to_string())).unwrap();
    let v = serde_json::to_value(&s).unwrap();
    assert!(v.get("deviceId").is_none(), "{v}");
    assert_eq!(v["madeWith"]["transcript"]["service"], "google-vertex");
}

#[test]
fn only_the_main_window_reads_the_stamp() {
    for label in ["panel", "detect", "", "Main"] {
        let r = stamp_for(
            true,
            label,
            || -> Option<Owner> { panic!("the sign-in was read for {label}") },
            || -> Result<Vendor, ConfigError> { panic!("ai.json was read for {label}") },
            || -> Result<String, String> { panic!("the device id was read for {label}") },
        );
        assert!(r.is_err(), "{label}");
    }
    assert!(stamp_for(true, "main", || None, account_setup, || Ok(DEVICE.to_string())).is_ok());
}

#[test]
fn the_stamp_carries_exactly_its_keys() {
    let keys = |v: &Value| -> BTreeSet<String> { v.as_object().map(|m| m.keys().cloned().collect()).unwrap_or_default() };
    let set = |k: &[&str]| -> BTreeSet<String> { k.iter().map(|s| s.to_string()).collect() };
    for (direct, owner, setup) in [
        (true, Some(ola()), google_setup()),
        (true, Some(ola()), azure_setup(Some("fjordlys-chat"))),
        (true, None, account_setup()),
        (false, Some(ola()), google_setup()),
    ] {
        let (v, _) = stamp(direct, owner, setup);
        assert!(keys(&v).is_subset(&set(&["deviceId", "owner", "madeWith"])), "{v}");
        if let Some(o) = v.get("owner") {
            assert!(keys(o).is_subset(&set(&["kind", "id", "email", "company"])), "{v}");
        }
        if let Some(m) = v.get("madeWith") {
            assert!(keys(m).is_subset(&set(&["transcript", "summary", "pictures"])), "{v}");
            for by in m.as_object().unwrap().values() {
                assert!(keys(by).is_subset(&set(&["service", "model"])), "{v}");
            }
        }
    }
    let empty: MeetingStamp = stamp_for(true, "main", || None, || Err(ConfigError::Missing), || Err("no folder".to_string())).unwrap();
    assert_eq!(serde_json::to_string(&empty).unwrap(), "{}");
}

#[test]
fn the_command_reads_off_the_main_thread_with_the_mode_and_the_signed_in_owner_and_is_registered_once() {
    let prod = include_str!("meeting_stamp.rs").split("#[cfg(test)]").next().unwrap();
    assert!(prod.contains("pub async fn meeting_stamp_get("));
    assert!(prod.contains("spawn_blocking(move || stamp_for(direct_mode::on(), &label,"));
    assert!(prod.contains("owner_now("), "the owner comes from the login row, only while signed in under the same address");
    assert!(prod.contains("device_id_in("));
    assert!(prod.contains("app_data_dir("), "the device id lives in this edition's app-data folder, which follows the app id");
    assert!(!prod.contains("app_local_data_dir(") && !prod.contains("document_dir("), "never another folder");
    assert_eq!(include_str!("lib.rs").matches("meeting_stamp::meeting_stamp_get,").count(), 1);
}

#[test]
fn a_device_id_that_cannot_be_kept_says_so_without_a_path_and_leaves_no_temp_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_string_lossy().into_owned();
    let file = dir.path().join("not-a-folder");
    fs::write(&file, "x").unwrap();
    let e = device_id_in(&file).unwrap_err();
    assert_eq!(e, "The app-data folder could not be made");
    let blocked = dir.path().join("blocked");
    fs::create_dir_all(blocked.join(DEVICE_ID_FILE)).unwrap();
    let e = device_id_in(&blocked).unwrap_err();
    assert_eq!(e, "The device id could not be saved");
    assert!(!e.contains(&path) && !e.contains("device-id"), "{e}");
    let names: Vec<String> = fs::read_dir(&blocked).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names, vec![DEVICE_ID_FILE.to_string()], "the temporary file is removed when the rename fails");
}

#[test]
fn two_first_reads_at_once_agree_on_one_id() {
    for _ in 0..300 {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_path_buf();
        let b = std::sync::Arc::new(std::sync::Barrier::new(4));
        let hs: Vec<_> = (0..4)
            .map(|_| {
                let (p, b) = (p.clone(), b.clone());
                std::thread::spawn(move || {
                    b.wait();
                    device_id_in(&p)
                })
            })
            .collect();
        let got: Vec<Result<String, String>> = hs.into_iter().map(|h| h.join().unwrap()).collect();
        let kept = device_id_in(&p).unwrap();
        for g in got {
            assert_eq!(g, Ok(kept.clone()), "a Start that raced the first one stamped an id that is not kept");
        }
    }
}
