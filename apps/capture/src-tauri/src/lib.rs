use tauri::menu::{
    AboutMetadataBuilder, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder,
};
use tauri::{Emitter, Listener, Manager};

// Audio capture (system-audio tap sidecar + meeting commands) lives in the
// shared `capture-core` crate so the broadcaster and meeting apps share it.
use capture_core::system_audio;

// The floating meeting panel window (MEE-212): creation, NSPanel conversion,
// geometry, show/hide commands, and the close rules for both windows.
#[cfg(target_os = "macos")]
mod panel;
// Windows: `panel_win.rs`, a plain always-on-top, non-activating
// WebviewWindow with the same surface (MEE-266).
#[cfg(target_os = "windows")]
#[path = "panel_win.rs"]
mod panel;
// Every other platform: the same surface as no-ops — no floating panel
// window; a meeting runs in the main window alone (MEE-177).
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[path = "panel_stub.rs"]
mod panel;
// The floating panel's geometry and settle rule as plain numbers, for the two panel systems and the tests.
#[cfg(any(target_os = "macos", target_os = "windows", test))]
mod panel_geometry;
// The meeting-detected card window (MEE-276): a non-key NSPanel, macOS only.
#[cfg(target_os = "macos")]
mod detect_card;
// Meeting detection (MEE-276): the glue on every platform, the card window on macOS.
mod detect;
// Where the mic signal and the calendar meet (MEE-275).
mod detect_calendar;
// The calendar connections (MEE-275): one per provider; status, keychain, polling, commands. macOS does the work.
mod calendar;
// The installed-app OAuth flow the calendar providers and the sign-in share.
mod oauth;
// The keychain's generic-password primitives, shared by the calendar and the login.
mod keychain;
// The Windows saved-sign-in store's file logic (compiled everywhere; DPAPI itself is Windows-only).
mod keychain_file;
// The AI seam (Direct mode): summary and photo description from a vendor Arvid calls itself.
mod ai;
// Operating-system calls declared by hand (screen permission, hot key, clipboard, the Windows launcher, the window's AppKit messages, the check for an installed app), no extra crate.
mod ffi;
// "Open in…": whether an app opens claude: and codex: links.
mod assistant_link;
mod permissions;
mod meeting_storage;
// Team meetings: the rule that turns them on.
mod team;
// The team's meetings on this computer: the team area and the fetch that keeps it in step with the storage.
mod team_area;
// A colleague's photo: which one may be fetched, what its first bytes must say, its cache, the fetch and the door's connection.
mod team_pictures;
#[cfg(test)]
mod meeting_stamp_tests;
// Whether Arvid calls Google itself (Direct mode) instead of Arvid's server.
mod direct_mode;
mod identity;
// The app's settings files, one per edition, read by the build's own edition.
mod edition_settings;
// Importing the two setup files that choose the sign-in and the AI vendor (Direct mode).
mod setup_import;
// The Arvid account's server and key, handed to the main window at each Start (Direct mode).
mod arvid_account;
// This computer's random id, made once and kept in the app-data folder.
mod device_id;
// What the main window is told at each Start: the device id, the owner and what makes the meeting.
mod meeting_stamp;
// Sending the sound of an added file from its meeting folder, and removing Arvid's own copy once its transcript is written.
mod added_sound;
mod added_sound_clear;
// Removing a finished meeting's own voice files once its transcript is saved.
mod voice_files;
// Renaming a meeting afterwards: the name in meeting.json, edited in place on its bytes.
mod meeting_name;
mod meeting_name_edit;
// Who sees a meeting: team or private, written into meeting.json with the rename's byte edit and write.
mod meeting_visibility;
mod meeting_visibility_edit;
// Copy my meetings from Arvid (Arvid Staging only): production Arvid's meeting folders copied into this build's own, read only on Arvid's side.
mod arvid_copy;
#[cfg(test)]
mod meeting_name_edit_tests;
#[cfg(test)]
mod meeting_name_tests;
#[cfg(test)]
mod added_sound_tests;
#[cfg(test)]
mod added_sound_clear_tests;
// Connect this computer to an Arvid account from Settings, and disconnect it (Direct mode).
mod arvid_connect;
#[cfg(test)]
mod arvid_connect_tests;
// The hand-declared operating-system calls: the windows-sys line, the crates, the Mac links.
#[cfg(test)]
mod ffi_tests;
// Taking a screenshot of an area of the screen: the command, one at a time, Arvid's windows stepping aside.
mod screenshot;
// The screenshot shortcut: one key held with the system while a meeting runs.
mod hotkey;
// Where the meetings index helper and its index live.
mod index;
mod screenshot_aside;
// The screenshot command's shape, one at a time, and Arvid's windows around it.
#[cfg(test)]
mod screenshot_flow_tests;
// The Mac screenshot: the permission, the tool, its file, the limit.
#[cfg(test)]
mod screenshot_mac_tests;
// The Windows screenshot: the snipping protocol's codes and the clipboard's rules.
#[cfg(test)]
mod screenshot_win_tests;
// Arvid's windows around a screenshot: every window on screen steps aside for any press and comes back as it was.
#[cfg(test)]
mod screenshot_aside_tests;
// The Windows screenshot's steps report: its exact keys, words and caps, the code's number forms, the launch's steps.
#[cfg(test)]
mod screenshot_steps_tests;
// The Windows screenshot's safety net and its report, over fakes on the paused clock.
#[cfg(test)]
mod screenshot_win_net_tests;
// The screenshot shortcut: one key, held once while a meeting runs; the Mac's Carbon hotkey.
#[cfg(test)]
mod hotkey_tests;
// The screenshot shortcut on Windows: the message thread, over a fake of its Win32 calls.
#[cfg(test)]
mod hotkey_win_tests;
// Where the meetings index helper and its index are: the debug and release paths, the folder, the conf files.
#[cfg(test)]
mod index_paths_tests;
// Test support for the index supervisor: a fake helper over real pipes, a spawner that records, a fake clock.
#[cfg(test)]
mod index_fake;
// The index helper's supervisor: the start without a scan, the answers by id, the restart rule, the stops.
#[cfg(test)]
mod index_supervisor_tests;
// The seven index commands: the methods, the main window only, the answers unchanged, `index:progress`.
#[cfg(test)]
mod index_commands_tests;
// The index's part of Settings: the switch (stored, default on), off deletes, on again rebuilds, folder and size.
#[cfg(test)]
mod index_settings_tests;
// The Copy lines for Claude Code and Codex: this Arvid's helper as `arvid-meetings`, quoted per shell, and the last read.
#[cfg(test)]
mod index_assistants_tests;
// Keeping the index fresh: one scan at launch and at each meeting end, never on a timer, never two at once; an ask
// during a scan is made once when it ends.
#[cfg(test)]
mod index_fresh_tests;
// The team's folder for the index helper: the switch rule per team state, the start with it, the restart and one
// scan when the answer changes, the one place each way between the team state and the index. Its name starts with
// `index_`, the Windows job's filter.
#[cfg(test)]
mod index_team_tests;
// The floating panel's geometry and its wait after a move, as plain numbers, both systems' (`panel_geometry.rs`).
#[cfg(test)]
mod panel_geometry_tests;
// The Windows panel's move: its window events, the one wait, `pin` and the rescue, read from `panel_win.rs`.
#[cfg(test)]
mod panel_moves_win_tests;
// The Mac panel's move: its window events, the one wait, `pin` and the rescue, read from `panel.rs`.
#[cfg(test)]
mod panel_moves_mac_tests;
// The app's settings files as Arvid's Rust reads them: both taken in, the build's own picked by the build, the
// helper's rule, and the two readers agreeing per edition.
#[cfg(test)]
mod edition_settings_tests;
// The menu bar icon (Mac) and the tray icon (Windows): the ids and the one table, the rows per state, the words, the
// icon per system and edition, the recording dot, the one decision, and the source rules that hold each item to the
// path the window's own button runs. Its name holds neither `index_` nor `assistant_link`: the Windows job compiles
// it, and runs neither.
#[cfg(test)]
mod tray_tests;
// The running meeting's file beside the index: written whole on the main window's call only, removed for none, at
// launch and at exit, never with the switch off, never on a timer.
#[cfg(test)]
mod index_running_tests;
// The minute look: at the window's call, the running meeting's assistant notes file is looked at (size and time, never
// read) and one fresh scan is asked when it changed.
#[cfg(test)]
mod index_running_look_tests;
// The running meeting's assistant notes, read for the main window's tab: the window, the switch and the name first, the
// door's folder rule, never a link, at most 512 KiB and one byte, cut at the last line break, no log line. Its name
// starts with `index_`, the Windows job's filter.
#[cfg(test)]
mod index_live_notes_tests;
// The rule that turns team meetings on: the build's line and, on a company's own cloud, its ai.json.
#[cfg(test)]
mod team_switch_tests;
#[cfg(test)]
mod team_file_tests;
#[cfg(test)]
mod team_sign_in_tests;
#[cfg(test)]
mod team_status_tests;
// The team link: the reader, the link Copy link builds, and the check a pasted link goes through.
#[cfg(test)]
mod team_link_tests;
#[cfg(test)]
mod team_link_open_tests;
// The storage's list answer, read by hand, and the rule for names that meet the storage.
#[cfg(test)]
mod meeting_storage_list_tests;
#[cfg(test)]
mod meeting_storage_names_tests;
// Who sees a meeting, written into its meeting.json.
#[cfg(test)]
mod meeting_visibility_edit_tests;
#[cfg(test)]
mod meeting_visibility_tests;
// Copy my meetings from Arvid (Arvid Staging only): the copy over two folders, its name rules and the choice, then the
// two commands' rule. Its name holds neither `index_` nor `assistant_link`: the Windows job compiles it, and runs neither.
#[cfg(test)]
mod arvid_copy_tests;
// Take back, and the pass that deletes again.
#[cfg(test)]
mod meeting_storage_take_back_tests;
// The meeting page's line, and take back in the passes, the status and Disconnect.
#[cfg(test)]
mod meeting_storage_sharing_tests;
// The team area: the fetch's rules, the disk, one pass over the storage, and the calls and removals around it.
#[cfg(test)]
mod team_area_rules_tests;
#[cfg(test)]
mod team_area_disk_tests;
#[cfg(test)]
mod team_area_fetch_tests;
#[cfg(test)]
mod team_area_wiring_tests;
// The tests of a colleague's photo: its rules, cache, fetch and the door's connection.
#[cfg(test)]
mod team_pictures_tests;
#[cfg(test)]
mod team_pictures_cache_tests;
#[cfg(test)]
mod team_pictures_fetch_tests;
#[cfg(test)]
mod team_pictures_wiring_tests;
// Arvid's side of the door's local connection for a colleague's photo. Its name holds `index_`, the Windows job's filter.
#[cfg(test)]
mod index_door_tests;
// "Open in…": the check for an installed Claude or Codex app (the one test that asks the system), the link table, the
// encoder, the two commands' checks and their log lines. Its name holds `assistant_link`, the Windows job's filter.
#[cfg(test)]
mod assistant_link_tests;
// The sign-in: the person's Google or Microsoft work account (in the full build, the Google sign-in also reaches the design-spec service); status, keychain item, refresh, spec_fetch.
mod login;
// The Microsoft sign-in: Entra's particulars (Direct mode), chosen by the sign-in setup.
mod microsoft;
// The Google Calendar provider (MEE-275).
mod google;
// Shell-owned state (spec §4.4): the busy registry the ⌘Q router below and the
// main window's close rule read, plus `quit_app`.
mod shell;
// The menu bar icon (Mac) and the tray icon (Windows): its menu, its picture and the sync command.
mod tray;

/// Tauri event fired when the user picks App → Settings… (⌘,). Payload-free —
/// the webview owns the modal; this only says "open it".
const SETTINGS_MENU_EVENT: &str = "menu:settings";
/// Menu item id for App → Settings…. One source for both the item that's built
/// and the id `on_menu_event` matches against — renaming one side of a raw
/// string literal used to be able to silently stop the menu item from working,
/// with a clean `cargo check` and a green suite either way.
const SETTINGS_MENU_ID: &str = "settings";
/// App → Quit is a CUSTOM item, not the predefined one: muda maps the
/// predefined Quit straight to `terminate:` and tao implements no
/// `applicationShouldTerminate:`, so nothing on the Tauri side can veto it —
/// with a meeting live, ⌘Q would kill the meeting outright. The custom item
/// asks main first (`menu:quit`) whenever a module reports busy; the shell in
/// main's webview ends whatever is busy and calls `quit_app`. Idle, it exits
/// directly. The Dock's Quit and logout still hit `terminate:` — accepted,
/// unchanged from before.
const QUIT_MENU_ID: &str = "quit";
const QUIT_MENU_EVENT: &str = "menu:quit";
/// Window → Show Capture: brings the main window back after a live close hid it.
const SHOW_MAIN_MENU_ID: &str = "show-main";
/// Global events the PANEL webview emits (`emit`, not `emitTo`) for Rust to
/// act on directly — these must work even when main is hidden or wedged.
const PANEL_SHOW_MAIN_EVENT: &str = "panel:show-main";
const PANEL_MOVE_DISPLAY_EVENT: &str = "panel:move-display";

/// Settings…, from the app menu and from the menu bar icon. Settings is a dialog in main's webview, so main comes
/// forward first.
fn open_settings(app: &tauri::AppHandle) {
    panel::show_main(app);
    let _ = app.emit(SETTINGS_MENU_EVENT, ());
}

/// Quit, from the app menu and from the menu bar icon.
fn quit_from_menu(app: &tauri::AppHandle) {
    if app.state::<shell::ShellState>().asks_first() {
        // The confirmation renders in MAIN's webview, so main
        // must be on screen before it is asked for one. After a
        // live close main is hidden, and emitting straight at it
        // put the dialog inside an invisible window: nothing
        // appeared, nothing responded, and the app never quit —
        // a hang with no way out but force-quit.
        panel::show_main(app);
        let _ = app.emit(QUIT_MENU_EVENT, ());
    } else {
        app.exit(0);
    }
}

// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(system_audio::SystemAudioState::default())
        .manage(shell::ShellState::default())
        .manage(detect::DetectState::new())
        .manage(calendar::CalendarState::new())
        .manage(login::LoginState::new())
        .manage(ai::AiState::default())
        .manage(arvid_connect::ConnectState::default())
        .manage(meeting_storage::StorageState::default())
        .manage(team::TeamState::default())
        .manage(screenshot::ScreenshotState::default())
        .manage(hotkey::HotkeyState::default())
        .manage(team_area::AreaState::default())
        .manage(index::IndexState::default());
    let builder = team::link_open::plugins(builder);
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_nspanel::init());
    builder
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // Custom About dialog metadata. Visible via App menu → About Arvid.
            // The version is the bundle's (tauri.conf.json, the number that
            // names the DMG — AGENTS.md), read at runtime so this dialog can
            // never say one thing while the sidebar chip says another.
            let version = app.package_info().version.to_string();
            let about = AboutMetadataBuilder::new()
                .name(Some(identity::app_name(identity::BUILD)))
                .version(Some(version.clone()))
                .short_version(Some(format!("v{version}")))
                .authors(Some(vec!["Meenorah AS".into()]))
                .comments(Some(identity::about_comments(identity::BUILD)))
                .copyright(Some("© 2026 Meenorah AS"))
                .license(Some("Proprietary"))
                .build();

            let about_item = PredefinedMenuItem::about(app, Some(&format!("About {}", identity::app_name(identity::BUILD))), Some(about))?;

            // Settings… in the conventional macOS position: directly after
            // About, above Services, with its own separator. The item only
            // emits — the modal lives in the webview (App.tsx), so there is no
            // second window and no cross-webview state to keep in step.
            let settings_item = MenuItemBuilder::with_id(SETTINGS_MENU_ID, "Settings…")
                .accelerator("CmdOrCtrl+,")
                .build(app)?;
            let quit_item = MenuItemBuilder::with_id(QUIT_MENU_ID, format!("Quit {}", identity::app_name(identity::BUILD)))
                .accelerator("CmdOrCtrl+Q")
                .build(app)?;
            let show_main_item =
                MenuItemBuilder::with_id(SHOW_MAIN_MENU_ID, "Show Capture").build(app)?;

            // App submenu (the leftmost macOS menu — name "Arvid")
            let app_menu = SubmenuBuilder::new(app, identity::app_name(identity::BUILD))
                .item(&about_item)
                .separator()
                .item(&settings_item)
                .separator();
            // Services / Hide / Hide Others / Show All are the macOS App-menu
            // set. On Windows muda renders three of them as dead items, and
            // Hide really hides the only window with no way back (MEE-177):
            // there the menu goes straight to Quit.
            #[cfg(target_os = "macos")]
            let app_menu = app_menu
                .services()
                .separator()
                .hide()
                .hide_others()
                .show_all()
                .separator();
            let app_menu = app_menu.item(&quit_item).build()?;

            // Standard Edit submenu (cut/copy/paste — handy for the URL field)
            let edit_menu = SubmenuBuilder::new(app, "Edit")
                .undo()
                .redo()
                .separator()
                .cut()
                .copy()
                .paste()
                .select_all()
                .build()?;

            // Window submenu (minimize/close, and the way back after a live
            // close hid the main window)
            let window_menu = SubmenuBuilder::new(app, "Window")
                .minimize()
                .close_window()
                .separator()
                .item(&show_main_item)
                .build()?;

            let menu = MenuBuilder::new(app)
                .item(&app_menu)
                .item(&edit_menu)
                .item(&window_menu)
                .build()?;

            app.set_menu(menu)?;

            // Only these ids are routed; anything else falls through untouched,
            // so a future item cannot mis-fire one of them.
            app.on_menu_event(|app_handle, event| {
                let id = event.id();
                if id == SETTINGS_MENU_ID {
                    open_settings(app_handle);
                } else if id == QUIT_MENU_ID {
                    quit_from_menu(app_handle);
                } else if id == SHOW_MAIN_MENU_ID {
                    panel::show_main(app_handle);
                } else if let Some(action) = tray::action_for(id.as_ref()) {
                    tray::run(app_handle, action);
                }
            });

            // The meeting panel exists from launch, hidden; `panel_show` /
            // `panel_hide` (invoked by main on session transitions) toggle it.
            panel::create(app.handle())?;

            // Meeting detection: settings, the card (hidden), the poller.
            detect::start(app.handle())?;

            // The calendar connections: client config, switches; the keychain is read on its own thread → status; a sync thread per connected one.
            calendar::start(app.handle());

            // Windows keeps the saved sign-in in files under the app data folder; the folder is named before anything reads it.
            #[cfg(windows)]
            // If the folder cannot be resolved the app still starts; the sign-in then shows "sign-in store not ready".
            if let Ok(d) = app.path().app_data_dir() {
                keychain::set_store_dir(d.join("saved-sign-in"));
            }

            // The sign-in: the Google client; the keychain is read on its own thread → status.
            login::start(app.handle());

            // The team sign-in's saved item, read once where team meetings are on.
            team::start(app.handle());
            team::link_open::listen(app.handle());

            // A crash can leave a half-written screenshot in the temp folder.
            screenshot::sweep_temp(app.handle());

            // The meetings index helper: started once; with the switch on it is asked for one scan at launch.
            index::start(app.handle());

            // The door's local connection for a colleague's photo, only where team meetings are on at start.
            team_pictures::door::start(app.handle());

            // The panel's two Rust-bound buttons. `listen_any` receives a
            // webview's global `emit`; the handler runs on the event plugin's
            // async task, so hop to the main thread before touching windows.
            let handle = app.handle().clone();
            app.listen_any(PANEL_SHOW_MAIN_EVENT, move |_| {
                let h = handle.clone();
                let _ = handle.run_on_main_thread(move || panel::show_main(&h));
            });
            let handle = app.handle().clone();
            app.listen_any(PANEL_MOVE_DISPLAY_EVENT, move |_| {
                let h = handle.clone();
                let _ = handle.run_on_main_thread(move || panel::move_to_next_display(&h));
            });

            Ok(())
        })
        .on_window_event(panel::on_window_event)
        .on_window_event(detect::on_window_event)
        .invoke_handler(tauri::generate_handler![
            greet,
            system_audio::meeting_system_connect,
            system_audio::meeting_system_disconnect,
            #[cfg(feature = "full")]
            capture_core::url_fetch::fetch_url_audio,
            #[cfg(feature = "full")]
            capture_core::url_fetch::ensure_ytdlp_fresh,
            #[cfg(feature = "full")]
            capture_core::url_fetch::probe_url,
            #[cfg(feature = "full")]
            capture_core::url_fetch::fetch_url_captions,
            panel::panel_show,
            panel::panel_hide,
            panel::panel_conceal,
            panel::panel_reveal,
            panel::main_present,
            panel::main_restore,
            screenshot::screenshot_take,
            hotkey::hotkey_register,
            hotkey::hotkey_unregister,
            hotkey::hotkey_panel_register,
            hotkey::hotkey_panel_unregister,
            shell::set_busy,
            shell::set_unsaved,
            added_sound::added_sound_put,
            added_sound::added_sound_size,
            added_sound_clear::added_sounds_clear,
            voice_files::voice_files_remove,
            voice_files::voice_files_sweep,
            shell::quit_app,
            shell::check_update,
            shell::apply_update,
            detect::detect_settings_get,
            detect::detect_settings_set,
            detect::detect_unmute,
            calendar::calendar_status_get,
            calendar::calendar_connect,
            calendar::calendar_cancel_connect,
            calendar::calendar_disconnect,
            calendar::calendar_settings_set,
            calendar::calendar_linked_event,
            calendar::calendar_next_meeting,
            permissions::permissions_get,
            login::login_status_get,
            login::login_sign_in,
            login::login_cancel,
            login::login_sign_out,
            setup_import::setup_check,
            setup_import::setup_save,
            arvid_account::arvid_account_get,
            meeting_stamp::meeting_stamp_get,
            meeting_name::meeting_name_get,
            meeting_name::meeting_name_set,
            arvid_connect::arvid_connect_status_get,
            arvid_connect::arvid_connect,
            arvid_connect::arvid_connect_cancel,
            arvid_connect::arvid_disconnect,
            ai::ai_status_get,
            ai::ai_summarize,
            ai::ai_describe_image,
            ai::ai_live_start,
            ai::ai_live_audio,
            ai::ai_live_stop,
            meeting_storage::storage_sync_status,
            team::commands::team_link_check,
            team::commands::team_link_get,
            team::commands::team_link_take,
            team::commands::team_save,
            team::commands::team_sign_in,
            team::commands::team_cancel,
            team::commands::team_status_get,
            team::commands::team_disconnect,
            meeting_storage::storage_sync_folder,
            meeting_storage::storage_sync_sweep,
            meeting_storage::storage_sync_retry,
            team_area::team_fetch,
            team_area::team_area_get,
            team_pictures::team_picture_get,
            meeting_storage::sharing::meeting_visibility_set,
            meeting_storage::sharing::team_meeting_get,
            meeting_storage::sharing::team_meetings_shared_get,
            meeting_storage::sharing::team_take_back,
            index::index_status,
            index::index_scan,
            index::index_rebuild,
            index::index_list,
            index::index_search,
            index::index_meeting,
            index::index_lines,
            index::index_settings_get,
            index::index_settings_set,
            index::index_open_folder,
            index::index_fresh_scan,
            index::index_assistants_get,
            index::running_meeting_set,
            index::assistant_notes_read,
            assistant_link::assistant_links_get,
            assistant_link::assistant_open,
            arvid_copy::arvid_copy_offered,
            arvid_copy::arvid_copy_run,
            tray::tray_set,
            #[cfg(feature = "full")]
            login::spec_fetch,
            #[cfg(feature = "full")]
            login::spec_address_get
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // S11: a Dock click while main is hidden (live close) brings it
            // back. `has_visible_windows` is deliberately ignored — the panel
            // is a visible window, so it reads true precisely in that case.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                panel::show_main(app);
            }
            // Every way out of the app ends the index helper too.
            if let tauri::RunEvent::Exit = event {
                index::stop(app);
                index::running_exit(app);
            }
        });
}

#[cfg(test)]
mod full_is_default {
    /// The full Arvid is what a plain `cargo build` makes: `[features]` must keep
    /// `default = ["full"]`, and `full` must keep turning on capture-core's link
    /// import. Without the second line only the release build would notice: every
    /// PR job also builds Arvid Live, whose capture-core default turns it back on.
    #[test]
    fn the_full_build_is_the_default() {
        let manifest = include_str!("../Cargo.toml");
        let mut in_features = false;
        let (mut default_full, mut full_links) = (false, false);
        for line in manifest.lines() {
            if line.starts_with('[') {
                in_features = line.trim() == "[features]";
            } else if in_features && line.trim() == "default = [\"full\"]" {
                default_full = true;
            } else if in_features && line.trim() == "full = [\"capture-core/link-import\"]" {
                full_links = true;
            }
        }
        assert!(default_full, "apps/capture/src-tauri/Cargo.toml [features] must hold: default = [\"full\"]");
        assert!(full_links, "apps/capture/src-tauri/Cargo.toml [features] must hold: full = [\"capture-core/link-import\"]");
    }
}
