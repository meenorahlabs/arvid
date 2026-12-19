//! The Mac panel's move, read from `panel.rs`: its window events only push the settle wait, one task waits and reads
//! the mouse button before the check, `pin` places in points at the width it is given, only meeting start, the screen
//! button and the rescue remember a pin of their own for the check to finish, and the check runs before the panel is
//! shown again, from AppKit's own frames. The rules themselves are `panel_geometry_tests.rs`'s; this holds the wiring
//! no unit test can run. Compiled on every system (it only reads the file).

const PANEL: &str = include_str!("panel.rs");

/// The text of the function that starts with `head`, up to its closing brace at the start of a line.
fn body(head: &str) -> &'static str {
    let start = PANEL.find(head).unwrap_or_else(|| panic!("panel.rs: {head}"));
    let len = PANEL[start..].find("\n}\n").unwrap_or_else(|| panic!("panel.rs: the end of {head}"));
    &PANEL[start..start + len]
}

#[test]
fn the_mac_move_and_scale_events_only_push_the_settle_wait() {
    let start = PANEL.find("(PANEL_LABEL, WindowEvent::Moved(_))").expect("panel.rs: the panel's Moved arm");
    let len = PANEL[start..]
        .find("(MAIN_LABEL, WindowEvent::CloseRequested")
        .expect("panel.rs: main's close arm after the Moved arm");
    let arm = &PANEL[start..start + len];
    assert!(arm.contains("WindowEvent::ScaleFactorChanged"), "panel.rs: the scale change shares the arm: {arm}");
    assert!(arm.contains("settle_after_move("), "panel.rs: the arm pushes the settle wait: {arm}");
    for never in [
        "pin(", "set_position(", "set_size(", "set_size_constraints(", "current_monitor(", "spawn(", "rescue_if_lost(",
        "place_panel(", ".want(",
    ] {
        assert!(!arm.contains(never), "panel.rs: the move arm calls {never}: {arm}");
    }
}

#[test]
fn the_mac_wait_is_one_task_that_reads_the_mouse_button_and_checks_on_the_main_thread() {
    assert_eq!(PANEL.matches("spawn(").count(), 1, "panel.rs: one waiting task, never one per event");
    let settle = body("fn settle_after_move(");
    for need in [
        "spawn(", ".event(Instant::now(), mouse_button_down())", ".due(Instant::now(), mouse_button_down())",
        "run_on_main_thread(", "rescue_if_lost(",
    ] {
        assert!(settle.contains(need), "panel.rs: settle_after_move needs {need}: {settle}");
    }
    let event = settle.find(".event(").unwrap();
    let spawn = settle.find("spawn(").unwrap();
    assert!(event < spawn, "panel.rs: the event decides whether the one task starts");
    assert!(body("fn mouse_button_down(").contains("pressedMouseButtons"), "panel.rs: the button is AppKit's own");
}

#[test]
fn the_mac_pin_places_in_points_at_the_width_it_is_given_and_meeting_start_gives_the_stored_one() {
    assert!(
        PANEL.contains("fn pin(window: &WebviewWindow, monitor: &Monitor, logical_width: f64)"),
        "panel.rs: pin takes the width as an argument"
    );
    let pin = body("fn pin(");
    for need in [
        "at_scale(", "docked_frame(", "min_inner_height(", "min_height: Some(PixelUnit::Logical(", "max_height: None",
        "LogicalSize::new(", "LogicalPosition::new(",
    ] {
        assert!(pin.contains(need), "panel.rs: pin needs {need}: {pin}");
    }
    for never in ["stored_width(", "PhysicalSize::new(", "PhysicalPosition::new("] {
        assert!(!pin.contains(never), "panel.rs: pin uses {never}: it places in points at the width it is given");
    }
    let target = pin.find("docked_frame(").unwrap();
    let limits = pin.find(".set_size_constraints(").expect("panel.rs: pin sets the size limits");
    assert!(
        pin[target..limits].contains("return Ok(())"),
        "panel.rs: pin returns early, before any setter, when the panel is already where the target is"
    );
    let show = body("pub fn panel_show(");
    assert!(
        show.contains("place_panel(") && show.contains("stored_width("),
        "panel.rs: a meeting starts at the stored width"
    );
    let button = body("pub fn move_to_next_display(");
    for need in ["button_target(", "current_width(", "place_panel("] {
        assert!(button.contains(need), "panel.rs: the button needs {need}: {button}");
    }
    assert!(!button.contains("stored_width("), "panel.rs: the button never reads the stored width");
}

#[test]
fn the_mac_check_runs_before_the_panel_is_shown_again_from_appkit_s_frames_acts_on_its_answer_and_never_takes_focus() {
    let shown = body("pub fn show_after_screenshot(");
    let rescue = shown.find("rescue_if_lost(").expect("panel.rs: show_after_screenshot runs the check");
    let show = shown.find(".show()").expect("panel.rs: show_after_screenshot shows the panel");
    assert!(rescue < show, "panel.rs: the check comes before the show");
    let lost = body("fn rescue_if_lost(");
    for need in [
        "NSScreen::screens(", "visibleFrame()", "reachable(", "GRIP, true)", ".act(reachable, ", "match answer",
        "Act::Finish", "Act::Rescue", "pin(", "place_panel(", "current_width(", "settle_after_move(",
    ] {
        assert!(lost.contains(need), "panel.rs: rescue_if_lost needs {need}: {lost}");
    }
    let reach = lost.find("reachable(").unwrap();
    let answer = lost.find(".act(").unwrap();
    assert!(reach < answer, "panel.rs: the reachable test feeds the answer");
    assert!(answer < lost.find("place_panel(").unwrap(), "panel.rs: the rescue acts on the answer");
    assert!(answer < lost.find("pin(").unwrap(), "panel.rs: the finishing pass acts on the answer");
    for never in ["!reachable(", "stored_width(", "set_focus", "show_main", "makeKeyAndOrderFront", ".show()"] {
        assert!(!lost.contains(never), "panel.rs: rescue_if_lost uses {never}");
    }
    for never in ["set_focus", "show_main", "makeKeyAndOrderFront"] {
        assert!(!shown.contains(never), "panel.rs: show_after_screenshot uses {never}");
    }
}

#[test]
fn the_mac_panel_remembers_only_the_pins_its_own_code_starts() {
    assert_eq!(PANEL.matches(".want(").count(), 1, "panel.rs: one place remembers a pin of our own");
    let place = body("fn place_panel(");
    let want = place.find(".want(").expect("panel.rs: place_panel remembers the pin");
    let pin = place.find("pin(").expect("panel.rs: place_panel pins");
    let wait = place.find("settle_after_move(").expect("panel.rs: place_panel pushes the wait");
    assert!(want < pin && pin < wait, "panel.rs: remember the pin, pin, then push the wait");
    let callers = ["pub fn panel_show(", "pub fn move_to_next_display(", "fn rescue_if_lost("];
    let mut calls = 0;
    for head in callers {
        let n = body(head).matches("place_panel(").count();
        assert!(n >= 1, "panel.rs: {head} places through place_panel");
        calls += n;
    }
    assert_eq!(
        PANEL.matches("place_panel(").count(),
        place.matches("place_panel(").count() + calls,
        "panel.rs: only meeting start, the screen button and the rescue place the panel"
    );
}

#[test]
fn the_mac_panel_logs_nothing_stores_nothing_new_and_takes_its_numbers_from_the_geometry() {
    for never in ["eprintln!", "println!", "log::", "tracing", "dbg!"] {
        assert!(!PANEL.contains(never), "panel.rs writes a log line ({never})");
    }
    for never in ["const DEFAULT_WIDTH", "const MIN_WIDTH", "const MAX_WIDTH", "const MIN_HEIGHT", "from_millis(400)"] {
        assert!(!PANEL.contains(never), "panel.rs keeps its own {never}; the shared one is panel_geometry.rs's");
    }
    assert!(PANEL.contains("panel_geometry"), "panel.rs uses the shared geometry");
    assert_eq!(
        PANEL.matches("remember_width(").count(),
        2,
        "panel.rs: the width is stored where it was (its definition and panel_hide), nowhere new"
    );
    for head in ["fn settle_after_move(", "fn rescue_if_lost(", "fn place_panel("] {
        assert!(!body(head).contains(".store("), "panel.rs: {head} stores something");
    }
}

#[test]
fn the_mac_button_read_answers_down_only_when_the_primary_button_s_bit_is_set() {
    let button = body("fn mouse_button_down(");
    assert!(
        button.contains("pressedMouseButtons() & 1 != 0"),
        "panel.rs: mouse_button_down answers true only when bit 0 (the primary button) is set: {button}"
    );
}

#[test]
fn the_mac_settle_lock_is_only_ever_a_temporary_of_one_statement() {
    // A bound guard held through `pin`, `settle_after_move` or the check's arms takes the same lock again on the main
    // thread and freezes it. Every use is `settle().…`; the one other `settle()` is the function's own definition.
    assert_eq!(
        PANEL.matches("settle()").count(),
        PANEL.matches("settle().").count() + 1,
        "panel.rs: the settle lock is bound to a name somewhere; write `settle().…` in one statement"
    );
}
