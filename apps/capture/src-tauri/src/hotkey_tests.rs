//! The shortcuts (the screenshot's: Rulings 3 and 5; and the panel's hide/show key, ⇧⌘1 / Ctrl+Shift+1): one fixed key, ⇧⌘2 on the Mac and Ctrl+Shift+2 on Windows (never a
//! Windows-key combination), registered with the operating system by hand (Carbon on the Mac, `RegisterHotKey` on
//! Windows: no crate) only while a meeting runs. Main asks at the meeting's start (`hotkey_register`) and end
//! (`hotkey_unregister`); the key is registered once however often it is asked, released once, and a key the system
//! refuses holds nothing and is tried again at the next meeting. A press tells main only (`hotkey:screenshot`), and
//! main takes the screenshot through the buttons' own `screenshot_take` with origin "shortcut". The system is a fake
//! here: no test registers a real key. The Windows message thread has its own file (`hotkey_win_tests.rs`). Wired
//! from `lib.rs` as `#[cfg(test)] mod hotkey_tests;`.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::json;

use crate::hotkey::{
    Carbon, Held, HotkeyState, Key, MacRegistrar, OnPress, Refused, Registrar, Registration, EXCLUSIVE, HOTKEY_ID,
    MAC_KEY, MAC_PANEL_KEY, MAC_SIGNATURE, PANEL_HOTKEY_ID, PANEL_PRESS_EVENT, PRESS_EVENT, WINDOWS_KEY, WINDOWS_PANEL_KEY,
};

/// A press the app hands over, counting how often it is called.
fn counted(n: &Arc<AtomicUsize>) -> OnPress {
    let n = n.clone();
    Box::new(move || {
        n.fetch_add(1, Ordering::SeqCst);
    })
}

/// A system that registers nothing for real: it writes down each call, counts the keys it holds, keeps the press it
/// was handed (so a test can press the key) and refuses while `refuse` is set.
#[derive(Clone, Default)]
struct FakeSystem {
    refuse: Arc<AtomicBool>,
    log: Arc<Mutex<Vec<String>>>,
    held: Arc<AtomicUsize>,
    press: Arc<Mutex<Option<OnPress>>>,
}

impl FakeSystem {
    fn log(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }
    fn held(&self) -> usize {
        self.held.load(Ordering::SeqCst)
    }
    fn press(&self) {
        if let Some(p) = self.press.lock().unwrap().as_ref() {
            p();
        }
    }
}

struct FakeHeld(FakeSystem);

impl Held for FakeHeld {
    fn release(self: Box<Self>) {
        self.0.log.lock().unwrap().push("release".into());
        self.0.held.fetch_sub(1, Ordering::SeqCst);
        *self.0.press.lock().unwrap() = None;
    }
}

impl Registrar for FakeSystem {
    fn register(&self, key: Key, on_press: OnPress) -> Result<Box<dyn Held>, Refused> {
        self.log.lock().unwrap().push(format!("register {} {}", key.code, key.modifiers));
        if self.refuse.load(Ordering::SeqCst) {
            return Err(Refused);
        }
        self.held.fetch_add(1, Ordering::SeqCst);
        *self.press.lock().unwrap() = Some(on_press);
        Ok(Box::new(FakeHeld(self.clone())))
    }
}

#[test]
fn the_key_is_shift_command_2_on_the_mac_and_ctrl_shift_2_on_windows() {
    // Carbon (Events.h): kVK_ANSI_2 = 0x13, cmdKey = 1 << 8, shiftKey = 1 << 9.
    assert_eq!(MAC_KEY, Key { id: HOTKEY_ID, code: 0x13, modifiers: (1 << 8) | (1 << 9), label: "⇧⌘2" });
    // Win32 (windows-sys 0.61.2): VK_2 = 0x32, MOD_CONTROL = 0x2, MOD_SHIFT = 0x4, MOD_NOREPEAT = 0x4000.
    assert_eq!(WINDOWS_KEY, Key { id: HOTKEY_ID, code: 0x32, modifiers: 0x0002 | 0x0004 | 0x4000, label: "Ctrl+Shift+2" });
}

#[test]
fn the_windows_key_is_never_part_of_it_and_holding_the_key_is_one_press() {
    const MOD_WIN: u32 = 0x0008;
    assert_eq!(WINDOWS_KEY.modifiers & MOD_WIN, 0, "Windows reserves every Win+key combination for itself");
    assert_ne!(WINDOWS_KEY.modifiers & 0x4000, 0, "MOD_NOREPEAT: a key held down does not press again and again");
    assert!((0..=0xBFFF).contains(&HOTKEY_ID), "an application's hotkey id is 0 to 0xBFFF");
    assert_eq!(MAC_SIGNATURE, u32::from_be_bytes(*b"ARVD"));
}

#[test]
fn the_meeting_s_start_registers_the_key_and_answers_registered() {
    let sys = FakeSystem::default();
    let state = HotkeyState::default();
    let n = Arc::new(AtomicUsize::new(0));
    assert_eq!(state.register(Some(&sys), MAC_KEY, counted(&n)), Registration::Registered { key: "⇧⌘2" });
    assert_eq!(sys.log(), ["register 19 768"]);
    assert_eq!(sys.held(), 1);
    assert!(state.is_registered(HOTKEY_ID));
    sys.press();
    assert_eq!(n.load(Ordering::SeqCst), 1, "the press reaches what the app handed over");
}

#[test]
fn asking_again_while_it_is_held_registers_nothing_more() {
    let sys = FakeSystem::default();
    let state = HotkeyState::default();
    let n = Arc::new(AtomicUsize::new(0));
    for _ in 0..3 {
        assert_eq!(state.register(Some(&sys), WINDOWS_KEY, counted(&n)), Registration::Registered { key: "Ctrl+Shift+2" });
    }
    assert_eq!(sys.log(), ["register 50 16390"], "one registration, however often main asks");
    assert_eq!(sys.held(), 1);
}

#[test]
fn a_key_the_system_refuses_answers_refused_holds_nothing_and_the_next_meeting_tries_again() {
    let sys = FakeSystem::default();
    let state = HotkeyState::default();
    let n = Arc::new(AtomicUsize::new(0));
    sys.refuse.store(true, Ordering::SeqCst);
    assert_eq!(state.register(Some(&sys), MAC_KEY, counted(&n)), Registration::Refused { key: "⇧⌘2" });
    assert!(!state.is_registered(HOTKEY_ID));
    assert_eq!(sys.held(), 0);
    assert!(!state.unregister(HOTKEY_ID), "nothing to release");
    sys.refuse.store(false, Ordering::SeqCst);
    assert_eq!(state.register(Some(&sys), MAC_KEY, counted(&n)), Registration::Registered { key: "⇧⌘2" });
    assert_eq!(sys.log(), ["register 19 768", "register 19 768"]);
}

#[test]
fn the_meeting_s_end_releases_the_key_once_and_a_second_end_does_nothing() {
    let sys = FakeSystem::default();
    let state = HotkeyState::default();
    let n = Arc::new(AtomicUsize::new(0));
    state.register(Some(&sys), MAC_KEY, counted(&n));
    assert!(state.unregister(HOTKEY_ID));
    assert!(!state.is_registered(HOTKEY_ID));
    assert_eq!(sys.held(), 0);
    assert!(!state.unregister(HOTKEY_ID));
    assert_eq!(sys.log(), ["register 19 768", "release"]);
    sys.press();
    assert_eq!(n.load(Ordering::SeqCst), 0, "a released key presses nothing");
    assert_eq!(state.register(Some(&sys), MAC_KEY, counted(&n)), Registration::Registered { key: "⇧⌘2" });
    assert_eq!(sys.log().len(), 3, "the next meeting registers anew");
}

#[test]
fn a_computer_without_a_shortcut_answers_unsupported_and_holds_nothing() {
    let state = HotkeyState::default();
    let n = Arc::new(AtomicUsize::new(0));
    assert_eq!(state.register(None, WINDOWS_KEY, counted(&n)), Registration::Unsupported);
    assert!(!state.is_registered(HOTKEY_ID));
    assert!(!state.unregister(HOTKEY_ID));
}

#[test]
fn every_answer_has_one_serialized_shape() {
    let shape = |r: Registration| serde_json::to_value(r).unwrap();
    assert_eq!(shape(Registration::Registered { key: "⇧⌘2" }), json!({ "state": "registered", "key": "⇧⌘2" }));
    assert_eq!(shape(Registration::Refused { key: "Ctrl+Shift+2" }), json!({ "state": "refused", "key": "Ctrl+Shift+2" }));
    assert_eq!(shape(Registration::Unsupported), json!({ "state": "unsupported" }));
}

#[test]
fn a_press_tells_main_only_as_hotkey_screenshot() {
    assert_eq!(PRESS_EVENT, "hotkey:screenshot");
    let src = include_str!("hotkey/command.rs");
    assert!(src.contains("emit_to(crate::panel::MAIN_LABEL, event, ())"), "the press goes to main's webview");
    assert!(src.contains("press_to_main(&app, PRESS_EVENT)"));
    assert!(!src.contains(".emit("), "a global emit would reach the panel's webview too");
}

#[test]
fn the_commands_are_registered_the_state_managed_and_neither_command_is_async() {
    let lib = include_str!("lib.rs");
    assert!(lib.contains(".manage(hotkey::HotkeyState::default())"), "lib.rs manages the shortcut's state");
    assert!(lib.contains("            hotkey::hotkey_register,\n"), "lib.rs registers hotkey_register");
    assert!(lib.contains("            hotkey::hotkey_unregister,\n"), "lib.rs registers hotkey_unregister");
    let cmd = include_str!("hotkey/command.rs");
    assert!(cmd.contains("pub fn hotkey_register(app: AppHandle) -> Registration"));
    assert!(cmd.contains("pub fn hotkey_unregister(app: AppHandle)"));
    assert!(
        !cmd.contains("async fn") && !cmd.contains("command(async"),
        "Tauri runs a command that is not async on the main thread, where Carbon must be called"
    );
}

/// Carbon as the Mac registrar sees it: each call written down, tokens counted up from 1, the handlers kept with
/// their press so a test can press the key.
#[derive(Clone, Default)]
struct FakeCarbon {
    log: Arc<Mutex<Vec<String>>>,
    refuse_handler: Arc<AtomicBool>,
    refuse_key: Arc<AtomicBool>,
    next: Arc<AtomicUsize>,
    handlers: Arc<Mutex<Vec<(usize, OnPress)>>>,
    keys: Arc<AtomicUsize>,
}

impl FakeCarbon {
    fn log(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }
    fn note(&self, line: String) {
        self.log.lock().unwrap().push(line);
    }
    fn token(&self) -> usize {
        self.next.fetch_add(1, Ordering::SeqCst) + 1
    }
    fn live(&self) -> (usize, usize) {
        (self.handlers.lock().unwrap().len(), self.keys.load(Ordering::SeqCst))
    }
    fn press(&self) {
        for (_, p) in self.handlers.lock().unwrap().iter() {
            p();
        }
    }
}

impl Carbon for FakeCarbon {
    fn install_handler(&self, signature: u32, id: u32, on_press: OnPress) -> Result<usize, i32> {
        self.note(format!("install {signature:#x} {id}"));
        if self.refuse_handler.load(Ordering::SeqCst) {
            return Err(-50); // paramErr
        }
        let h = self.token();
        self.handlers.lock().unwrap().push((h, on_press));
        Ok(h)
    }
    fn register_hotkey(&self, code: u32, modifiers: u32, signature: u32, id: u32, options: u32) -> Result<usize, i32> {
        self.note(format!("register {code} {modifiers} {signature:#x} {id} options {options}"));
        if self.refuse_key.load(Ordering::SeqCst) {
            return Err(-9878); // eventHotKeyExistsErr: another app holds it
        }
        self.keys.fetch_add(1, Ordering::SeqCst);
        Ok(self.token())
    }
    fn unregister_hotkey(&self, hotkey: usize) -> i32 {
        self.note(format!("unregister {hotkey}"));
        self.keys.fetch_sub(1, Ordering::SeqCst);
        0
    }
    fn remove_handler(&self, handler: usize) -> i32 {
        self.note(format!("remove {handler}"));
        self.handlers.lock().unwrap().retain(|(h, _)| *h != handler);
        0
    }
}

#[test]
fn the_mac_installs_its_handler_then_registers_the_key_exclusively() {
    let c = FakeCarbon::default();
    let held = MacRegistrar(c.clone()).register(MAC_KEY, Box::new(|| {})).ok().expect("registered");
    let sig = format!("{MAC_SIGNATURE:#x}");
    assert_eq!(c.log(), [format!("install {sig} 1"), format!("register 19 768 {sig} 1 options 1")]);
    assert_eq!(EXCLUSIVE, 1, "kEventHotKeyExclusive: a key another app holds exclusively is refused, never shared");
    held.release();
}

#[test]
fn a_key_the_mac_refuses_takes_away_the_handler_it_installed() {
    let c = FakeCarbon::default();
    c.refuse_key.store(true, Ordering::SeqCst);
    assert!(matches!(MacRegistrar(c.clone()).register(MAC_KEY, Box::new(|| {})), Err(Refused)));
    assert_eq!(c.log().last().map(String::as_str), Some("remove 1"));
    assert_eq!(c.live(), (0, 0), "no handler left behind");
}

#[test]
fn a_handler_the_mac_refuses_registers_no_key() {
    let c = FakeCarbon::default();
    c.refuse_handler.store(true, Ordering::SeqCst);
    assert!(matches!(MacRegistrar(c.clone()).register(MAC_KEY, Box::new(|| {})), Err(Refused)));
    assert_eq!(c.log(), [format!("install {MAC_SIGNATURE:#x} 1")]);
    assert_eq!(c.live(), (0, 0));
}

#[test]
fn releasing_on_the_mac_unregisters_the_key_then_removes_the_handler() {
    let c = FakeCarbon::default();
    let held = MacRegistrar(c.clone()).register(MAC_KEY, Box::new(|| {})).ok().expect("registered");
    held.release();
    assert_eq!(c.log()[2..], ["unregister 2", "remove 1"]);
    assert_eq!(c.live(), (0, 0), "nothing left behind");
}

#[test]
fn a_mac_press_reaches_the_app_until_the_key_is_released() {
    let c = FakeCarbon::default();
    let n = Arc::new(AtomicUsize::new(0));
    let held = MacRegistrar(c.clone()).register(MAC_KEY, counted(&n)).ok().expect("registered");
    c.press();
    assert_eq!(n.load(Ordering::SeqCst), 1);
    held.release();
    c.press();
    assert_eq!(n.load(Ordering::SeqCst), 1);
}

#[cfg(target_os = "macos")]
#[test]
fn the_mac_build_registers_shift_command_2() {
    assert_eq!(crate::hotkey::platform_key(), MAC_KEY);
}

#[test]
fn the_panel_key_is_shift_command_1_on_the_mac_and_ctrl_shift_1_on_windows_and_never_the_screenshot_s() {
    // Carbon: kVK_ANSI_1 = 0x12. Win32: VK_1 = 0x31.
    assert_eq!(MAC_PANEL_KEY, Key { id: PANEL_HOTKEY_ID, code: 0x12, modifiers: (1 << 8) | (1 << 9), label: "⇧⌘1" });
    assert_eq!(WINDOWS_PANEL_KEY, Key { id: PANEL_HOTKEY_ID, code: 0x31, modifiers: 0x0002 | 0x0004 | 0x4000, label: "Ctrl+Shift+1" });
    assert_ne!(PANEL_HOTKEY_ID, HOTKEY_ID, "the system tells the two presses apart by id");
    assert_eq!(WINDOWS_PANEL_KEY.modifiers & 0x0008, 0, "never a Windows-key combination");
    assert!((0..=0xBFFF).contains(&PANEL_HOTKEY_ID));
    assert_eq!(PANEL_PRESS_EVENT, "hotkey:panel");
    assert_ne!(PANEL_PRESS_EVENT, PRESS_EVENT);
}

#[test]
fn the_panel_key_is_held_beside_the_screenshot_key_each_once_and_released_on_its_own() {
    let sys = FakeSystem::default();
    let state = HotkeyState::default();
    let shots = Arc::new(AtomicUsize::new(0));
    let panels = Arc::new(AtomicUsize::new(0));
    assert_eq!(state.register(Some(&sys), MAC_KEY, counted(&shots)), Registration::Registered { key: "⇧⌘2" });
    assert_eq!(state.register(Some(&sys), MAC_PANEL_KEY, counted(&panels)), Registration::Registered { key: "⇧⌘1" });
    assert_eq!(state.register(Some(&sys), MAC_PANEL_KEY, counted(&panels)), Registration::Registered { key: "⇧⌘1" });
    assert_eq!(sys.log(), ["register 19 768", "register 18 768"], "one registration per key");
    assert_eq!(sys.held(), 2);
    assert!(state.unregister(PANEL_HOTKEY_ID));
    assert!(!state.unregister(PANEL_HOTKEY_ID), "a second end does nothing");
    assert!(state.is_registered(HOTKEY_ID), "the screenshot key is still held");
    assert!(!state.is_registered(PANEL_HOTKEY_ID));
    assert_eq!(sys.held(), 1);
    assert!(state.unregister(HOTKEY_ID));
    assert_eq!(sys.held(), 0);
}

#[test]
fn a_panel_key_the_system_refuses_leaves_the_screenshot_key_alone_and_is_tried_again_next_meeting() {
    let sys = FakeSystem::default();
    let state = HotkeyState::default();
    let n = Arc::new(AtomicUsize::new(0));
    assert_eq!(state.register(Some(&sys), WINDOWS_KEY, counted(&n)), Registration::Registered { key: "Ctrl+Shift+2" });
    sys.refuse.store(true, Ordering::SeqCst);
    assert_eq!(state.register(Some(&sys), WINDOWS_PANEL_KEY, counted(&n)), Registration::Refused { key: "Ctrl+Shift+1" });
    assert!(state.is_registered(HOTKEY_ID));
    assert!(!state.is_registered(PANEL_HOTKEY_ID));
    assert!(!state.unregister(PANEL_HOTKEY_ID), "nothing to release");
    sys.refuse.store(false, Ordering::SeqCst);
    assert_eq!(state.register(Some(&sys), WINDOWS_PANEL_KEY, counted(&n)), Registration::Registered { key: "Ctrl+Shift+1" });
}

#[test]
fn the_mac_registers_the_panel_key_under_its_own_id() {
    let c = FakeCarbon::default();
    let held = MacRegistrar(c.clone()).register(MAC_PANEL_KEY, Box::new(|| {})).ok().expect("registered");
    let sig = format!("{MAC_SIGNATURE:#x}");
    assert_eq!(c.log(), [format!("install {sig} 2"), format!("register 18 768 {sig} 2 options 1")]);
    held.release();
}

#[test]
fn the_panel_commands_are_registered_and_a_panel_press_tells_main_only() {
    let lib = include_str!("lib.rs");
    for c in ["hotkey::hotkey_panel_register", "hotkey::hotkey_panel_unregister", "panel::panel_conceal", "panel::panel_reveal"] {
        assert!(lib.contains(&format!("            {c},\n")), "lib.rs registers {c}");
    }
    let cmd = include_str!("hotkey/command.rs");
    assert!(cmd.contains("pub fn hotkey_panel_register(app: AppHandle) -> Registration"));
    assert!(cmd.contains("pub fn hotkey_panel_unregister(app: AppHandle)"));
    assert!(cmd.contains("press_to_main(&app, PANEL_PRESS_EVENT)"));
    assert!(cmd.contains("emit_to(crate::panel::MAIN_LABEL, event, ())"), "the press goes to main's webview");
    assert!(!cmd.contains(".emit("), "a global emit would reach the panel's webview too");
    assert!(!cmd.contains("async fn"));
}

#[test]
fn hiding_and_showing_the_panel_never_brings_main_forward_on_any_platform() {
    for (name, src) in [
        ("panel.rs", include_str!("panel.rs")),
        ("panel_win.rs", include_str!("panel_win.rs")),
        ("panel_stub.rs", include_str!("panel_stub.rs")),
    ] {
        for f in ["pub fn panel_conceal(", "pub fn panel_reveal("] {
            let at = src.find(f).unwrap_or_else(|| panic!("{name} has {f}"));
            let body = &src[at..at + src[at..].find("\n}").unwrap_or(0).max(1)];
            assert!(!body.contains("show_main") && !body.contains("set_focus"), "{name} {f} leaves main and the focus alone");
        }
    }
}
