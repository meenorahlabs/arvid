//! The meeting stamp: `meeting_stamp_get` hands the main window, once per Start, this computer's device id, the owner of
//! the sign-in and which service makes the transcript, the summary and the pictures. An Arvid account names the platform
//! only; a company's own cloud names its service and model; the full build names no service and does not read `ai.json`.
//! Only the main window may ask. The pure core `stamp_for` refuses any other window before any source is read.

use serde::Serialize;
use tauri::{Manager, Window};

use crate::ai::config::ConfigError;
use crate::ai::provider::Vendor;
use crate::ai::{azure, google, AiState};
use crate::calendar::lock;
use crate::device_id::device_id_in;
use crate::direct_mode;
use crate::login::{owner_now, LoginState, Owner};
use crate::panel::MAIN_LABEL;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MadeBy {
    pub service: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MadeWith {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcript: Option<MadeBy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<MadeBy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pictures: Option<MadeBy>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingStamp {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<Owner>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub made_with: Option<MadeWith>,
}

fn by(service: &'static str, model: &str) -> Option<MadeBy> {
    Some(MadeBy { service, model: Some(model.to_string()) })
}

/// Each source runs only after the label check passed, and `setup` only in the Direct build.
pub(crate) fn stamp_for(
    direct: bool,
    label: &str,
    signed_in: impl FnOnce() -> Option<Owner>,
    setup: impl FnOnce() -> Result<Vendor, ConfigError>,
    device: impl FnOnce() -> Result<String, String>,
) -> Result<MeetingStamp, String> {
    if label != MAIN_LABEL {
        return Err("Only the main window can read the meeting stamp".into());
    }
    let device_id = device().ok();
    if !direct {
        return Ok(MeetingStamp { device_id, owner: signed_in(), made_with: None });
    }
    Ok(match setup() {
        Ok(Vendor::Arvid(_)) => {
            let platform = Some(MadeBy { service: "arvid-platform", model: None });
            MeetingStamp {
                device_id,
                owner: Some(Owner { kind: "arvid-account", id: None, email: None, company: None }),
                made_with: Some(MadeWith { transcript: platform.clone(), summary: platform.clone(), pictures: platform }),
            }
        }
        Ok(Vendor::Google(_)) => MeetingStamp {
            device_id,
            owner: signed_in(),
            made_with: Some(MadeWith {
                transcript: by("google-vertex", google::LIVE_MODEL),
                summary: by("google-vertex", google::MODEL),
                pictures: by("google-vertex", google::MODEL),
            }),
        },
        Ok(Vendor::Azure(c)) => {
            let chat = c.chat_deployment.as_deref().and_then(|m| by("azure", m));
            MeetingStamp {
                device_id,
                owner: signed_in(),
                made_with: Some(MadeWith { transcript: by("azure", azure::TRANSCRIBE_MODEL), summary: chat.clone(), pictures: chat }),
            }
        }
        Err(_) => MeetingStamp { device_id, owner: signed_in(), made_with: None },
    })
}

#[tauri::command]
pub async fn meeting_stamp_get(window: Window) -> Result<MeetingStamp, String> {
    let app = window.app_handle().clone();
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || stamp_for(direct_mode::on(), &label, || owner_now(&lock(&app.state::<LoginState>().inner)), || app.state::<AiState>().vendor(&app), || {
        let dir = app.path().app_data_dir().map_err(|_| "The app-data folder is unknown".to_string())?;
        device_id_in(&dir)
    }))
    .await
    .map_err(|_| "The meeting stamp could not be read".to_string())?
}
