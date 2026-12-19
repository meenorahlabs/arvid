//! The Windows panel's move, read from `panel_win.rs`: its window events only push the settle wait, one task waits
//! and reads the primary mouse button (swapped buttons honoured) before the check, `pin` moves before it sizes at the
//! width it is given, only meeting start, the screen button and the rescue remember a pin of their own for the check
//! to finish, and the check runs before the panel is shown again, from the work areas in physical pixels. The rules
//! themselves are `panel_geometry_tests.rs`'s; this holds the wiring no unit test can run, on the Mac too, because
//! Windows CI only compiles. Compiled on every system (it only reads the file).

const WIN: &str = include_str!("panel_win.rs");

/// The text of the function that starts with `head`, up to its closing brace at the start of a line.
fn body(head: &str) -> &'static str {
    let start = WIN.find(head).unwrap_or_else(|| panic!("panel_win.rs: {head}"));
    let len = WIN[start..].find("\n}\n").unwrap_or_else(|| panic!("panel_win.rs: the end of {head}"));
    &WIN[start..start + len]
}

#[test]
fn the_windows_move_size_and_scale_events_only_push_the_settle_wait() {
    let start = WIN.find("(PANEL_LABEL, WindowEvent::Moved(_))").expect("panel_win.rs: the panel's Moved arm");
    let len = WIN[start..]
        .find("(MAIN_LABEL, WindowEvent::CloseRequested")
        .expect("panel_win.rs: main's close arm after the Moved arm");
    let arms = &WIN[start..start + len];
    for need in ["WindowEvent::Resized(_)", "WindowEvent::ScaleFactorChanged", "settle_after_move("] {
        assert!(arms.contains(need), "panel_win.rs: the move arms need {need}: {arms}");
    }
    for never in [
        "pin(", "set_position(", "set_size(", "set_size_constraints(", "current_monitor(", "spawn(", "rescue_if_lost(",
        "current_width(", "stored_width(", "place_panel(", ".want(",
    ] {
        assert!(!arms.contains(never), "panel_win.rs: a move arm calls {never}: {arms}");
    }
}

#[test]
fn the_windows_wait_is_one_task_that_reads_the_primary_button_and_checks_on_the_main_thread() {
    assert_eq!(WIN.matches("spawn(").count(), 1, "panel_win.rs: one waiting task, never one per event");
    let settle = body("fn settle_after_move(");
    for need in [
        "spawn(", ".event(Instant::now(), mouse_button_down())", ".due(Instant::now(), mouse_button_down())",
        "run_on_main_thread(", "rescue_if_lost(",
    ] {
        assert!(settle.contains(need), "panel_win.rs: settle_after_move needs {need}: {settle}");
    }
    let event = settle.find(".event(").unwrap();
    let spawn = settle.find("spawn(").unwrap();
    assert!(event < spawn, "panel_win.rs: the event decides whether the one task starts");
    let button = body("fn mouse_button_down(");
    for need in ["GetAsyncKeyState(i32::from(", "GetSystemMetrics(SM_SWAPBUTTON)", "VK_LBUTTON", "VK_RBUTTON"] {
        assert!(button.contains(need), "panel_win.rs: mouse_button_down needs {need}: {button}");
    }
}

#[test]
fn the_windows_pin_moves_before_it_sizes_sets_a_logical_smallest_height_and_the_button_keeps_the_width_it_has() {
    assert!(
        WIN.contains("fn pin(window: &WebviewWindow, monitor: &Monitor, logical_width: f64)"),
        "panel_win.rs: pin takes the width as an argument"
    );
    let pin = body("fn pin(");
    for need in [
        "at_scale(", "docked_frame(", "min_inner_height(", "min_height: Some(PixelUnit::Logical(", "max_height: None",
        "is_minimized()", "PhysicalPosition::new(", "PhysicalSize::new(",
    ] {
        assert!(pin.contains(need), "panel_win.rs: pin needs {need}: {pin}");
    }
    assert!(!pin.contains("stored_width("), "panel_win.rs: pin never reads the stored width");
    // The already-there return comes after the target is worked out and before any setter; the minimised return
    // before `docked_frame(` does not count.
    let target = pin.find("docked_frame(").unwrap();
    let limits = pin.find(".set_size_constraints(").expect("panel_win.rs: pin sets the size limits");
    assert!(
        pin[target..limits].contains("return Ok(())"),
        "panel_win.rs: pin returns early, before any setter, when the panel is already where the target is"
    );
    let moves = pin.find(".set_position(").expect("panel_win.rs: pin moves the panel");
    let sizes = pin.find(".set_size(").expect("panel_win.rs: pin sizes the panel");
    assert!(limits < moves && moves < sizes, "panel_win.rs: the limits, then the move, then the size");
    let show = body("pub fn panel_show(");
    assert!(
        show.contains("place_panel(") && show.contains("stored_width("),
        "panel_win.rs: a meeting starts at the stored width"
    );
    let button = body("pub fn move_to_next_display(");
    for need in ["button_target(", "current_width(", "remember_width(", "place_panel("] {
        assert!(button.contains(need), "panel_win.rs: the button needs {need}: {button}");
    }
    assert!(!button.contains("stored_width("), "panel_win.rs: the button never pins at the stored width");
}

#[test]
fn the_windows_check_runs_before_the_panel_is_shown_again_from_the_work_areas_acts_on_its_answer_and_never_takes_focus() {
    let shown = body("pub fn show_after_screenshot(");
    let quiet = shown.find("set_focusable(false)").expect("panel_win.rs: the put-back stays non-activating");
    let rescue = shown.find("rescue_if_lost(").expect("panel_win.rs: show_after_screenshot runs the check");
    let show = shown.find(".show()").expect("panel_win.rs: show_after_screenshot shows the panel");
    assert!(quiet < rescue && rescue < show, "panel_win.rs: non-activating, then the check, then the show");
    let lost = body("fn rescue_if_lost(");
    for need in [
        "work_area()", "reachable(", "GRIP *", ", false)", ".act(reachable, ", "match answer", "Act::Finish",
        "Act::Rescue", "pin(", "place_panel(", "current_width(", "settle_after_move(",
    ] {
        assert!(lost.contains(need), "panel_win.rs: rescue_if_lost needs {need}: {lost}");
    }
    let reach = lost.find("reachable(").unwrap();
    let answer = lost.find(".act(").unwrap();
    assert!(reach < answer, "panel_win.rs: the reachable test feeds the answer");
    assert!(answer < lost.find("place_panel(").unwrap(), "panel_win.rs: the rescue acts on the answer");
    assert!(answer < lost.find("pin(").unwrap(), "panel_win.rs: the finishing pass acts on the answer");
    for never in ["!reachable(", "stored_width(", ".set_focus()", "set_focusable(true)", "show_main", ".show()"] {
        assert!(!lost.contains(never), "panel_win.rs: rescue_if_lost uses {never}");
    }
    for never in [".set_focus()", "set_focusable(true)", "show_main"] {
        assert!(!shown.contains(never), "panel_win.rs: show_after_screenshot uses {never}");
    }
}

#[test]
fn the_windows_panel_remembers_only_the_pins_its_own_code_starts() {
    assert_eq!(WIN.matches(".want(").count(), 1, "panel_win.rs: one place remembers a pin of our own");
    let place = body("fn place_panel(");
    let want = place.find(".want(").expect("panel_win.rs: place_panel remembers the pin");
    let pin = place.find("pin(").expect("panel_win.rs: place_panel pins");
    let wait = place.find("settle_after_move(").expect("panel_win.rs: place_panel pushes the wait");
    assert!(want < pin && pin < wait, "panel_win.rs: remember the pin, pin, then push the wait");
    let callers = ["pub fn panel_show(", "pub fn move_to_next_display(", "fn rescue_if_lost("];
    let mut calls = 0;
    for head in callers {
        let n = body(head).matches("place_panel(").count();
        assert!(n >= 1, "panel_win.rs: {head} places through place_panel");
        calls += n;
    }
    assert_eq!(
        WIN.matches("place_panel(").count(),
        place.matches("place_panel(").count() + calls,
        "panel_win.rs: only meeting start, the screen button and the rescue place the panel"
    );
}

#[test]
fn the_windows_panel_logs_nothing_stores_nothing_new_and_takes_its_numbers_from_the_geometry() {
    for never in ["eprintln!", "println!", "log::", "tracing", "dbg!"] {
        assert!(!WIN.contains(never), "panel_win.rs writes a log line ({never})");
    }
    for never in ["const DEFAULT_WIDTH", "const MIN_WIDTH", "const MAX_WIDTH", "const MIN_HEIGHT", "from_millis(400)"] {
        assert!(!WIN.contains(never), "panel_win.rs keeps its own {never}; the shared one is panel_geometry.rs's");
    }
    assert!(WIN.contains("panel_geometry"), "panel_win.rs uses the shared geometry");
    assert!(!WIN.contains("It is a copy, not a shared module"), "panel_win.rs: the header still calls the geometry a copy");
    assert!(
        !WIN.contains("arm re-pins at the STORED width"),
        "panel_win.rs: the button's comment still gives the scale arm's re-pin as its reason"
    );
    assert_eq!(
        WIN.matches("remember_width(").count(),
        3,
        "panel_win.rs: the width is stored where it was (its definition, panel_hide and the button), nowhere new"
    );
    for head in ["fn settle_after_move(", "fn rescue_if_lost(", "fn place_panel("] {
        assert!(!body(head).contains(".store("), "panel_win.rs: {head} stores something");
    }
}

#[test]
fn the_windows_button_read_takes_the_right_key_when_swapped_and_answers_down_only_on_the_high_bit() {
    let button = body("fn mouse_button_down(");
    let swap = button
        .find("GetSystemMetrics(SM_SWAPBUTTON) != 0")
        .unwrap_or_else(|| panic!("panel_win.rs: mouse_button_down asks whether the buttons are swapped: {button}"));
    let right = button.find("VK_RBUTTON").expect("panel_win.rs: the right button");
    let left = button.find("VK_LBUTTON").expect("panel_win.rs: the left button");
    assert!(swap < right && right < left, "panel_win.rs: swapped → VK_RBUTTON, else VK_LBUTTON: {button}");
    assert!(
        button.contains("GetAsyncKeyState(i32::from(key)) < 0"),
        "panel_win.rs: the button is down when the key state's high bit is set (a negative answer): {button}"
    );
}

#[test]
fn the_windows_settle_lock_is_only_ever_a_temporary_of_one_statement() {
    // As on the Mac: a bound guard held through `pin`, `settle_after_move` or the check's arms freezes the main thread.
    assert_eq!(
        WIN.matches("settle()").count(),
        WIN.matches("settle().").count() + 1,
        "panel_win.rs: the settle lock is bound to a name somewhere; write `settle().…` in one statement"
    );
}
