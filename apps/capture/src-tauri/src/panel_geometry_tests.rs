//! The floating panel's geometry and its settle rule, as plain numbers (`panel_geometry.rs`): where `pin` puts the
//! panel, when a panel counts as docked, what the screen button does, the smallest height, whether a title bar can be
//! reached, when the check after a move runs, and what that check does: leave the panel, pin again a pin our own code
//! started that did not land, or rescue a panel out of reach. Both systems' arms call these same functions with their
//! own numbers: the Mac with a side border of 0 and AppKit's frames for the reachable test (points, y up), Windows with
//! its border and its physical pixels (y down). No window, no clock: every instant is given.

use std::time::{Duration, Instant};

use crate::panel_geometry::{
    at_scale, button_target, docked_frame, is_docked, min_inner_height, reachable, Act, Area, Due, Placed, Rect, Settle,
    Wanted, DEFAULT_WIDTH, GRIP, MAX_WIDTH, MIN_HEIGHT, MIN_WIDTH, PIN_PASSES, SETTLE,
};

/// A 13-inch MacBook at 2x: 2940 × 1912 physical pixels, the menu bar (74) above the work area.
const RETINA: Area = Area { x: 0, y: 74, w: 2940, h: 1838 };
/// An ordinary external display at 1x, right of it.
const EXTERNAL: Area = Area { x: 2940, y: 0, w: 1920, h: 1050 };
/// A Windows display at 150 %, the taskbar (72) below the work area.
const WIN: Area = Area { x: 0, y: 0, w: 2560, h: 1368 };

fn at(base: Instant, ms: u64) -> Instant {
    base + Duration::from_millis(ms)
}

fn rect(a: Area) -> Rect {
    Rect { x: a.x as f64, y: a.y as f64, w: a.w as f64, h: a.h as f64 }
}

/// A 320 × 600 panel whose frame starts at (x, y), for the reachable test.
fn panel(x: f64, y: f64) -> Rect {
    Rect { x, y, w: 320.0, h: 600.0 }
}

#[test]
fn the_widths_the_smallest_height_the_grip_and_the_wait_are_the_planned_numbers() {
    assert_eq!((MIN_WIDTH, DEFAULT_WIDTH, MAX_WIDTH), (240.0, 320.0, 640.0));
    // Measured on the panel's page at 240 px wide with its tallest header, the quick note, the tab bar and four
    // transcript rows (451 in English, 434 in Norwegian), rounded up to the next 20.
    assert_eq!(MIN_HEIGHT, 460.0);
    assert_eq!(GRIP, 48.0);
    assert_eq!(SETTLE, Duration::from_millis(400));
    assert_eq!(PIN_PASSES, 2);
}

#[test]
fn the_docked_frame_is_at_the_work_area_s_right_edge_and_top_at_full_height_and_the_given_width() {
    // Mac, 2x: 320 logical is 640 physical; the inner height is the work area less the title bar.
    assert_eq!(docked_frame(RETINA, 2.0, 320.0, 56, 0), Placed { x: 2300, y: 74, inner_w: 640, inner_h: 1782 });
    // Mac, 1x, a width that is not whole: rounded as `pin` rounds.
    assert_eq!(docked_frame(EXTERNAL, 1.0, 333.4, 28, 0), Placed { x: 4527, y: 0, inner_w: 333, inner_h: 1022 });
    // Windows, 150 %: the outer frame (inner width plus the side border) ends at the right edge.
    assert_eq!(docked_frame(WIN, 1.5, 320.0, 45, 14), Placed { x: 2066, y: 0, inner_w: 480, inner_h: 1323 });
}

#[test]
fn the_width_is_held_between_240_and_640_logical() {
    let width = |w: f64, scale: f64| docked_frame(EXTERNAL, scale, w, 28, 0).inner_w;
    assert_eq!(width(100.0, 1.0), 240);
    assert_eq!(width(239.0, 1.0), 240);
    assert_eq!(width(240.0, 1.0), 240);
    assert_eq!(width(640.0, 1.0), 640);
    assert_eq!(width(641.0, 1.0), 640);
    assert_eq!(width(641.0, 2.0), 1280);
    assert_eq!(width(5000.0, 1.0), 640);
}

#[test]
fn docked_looks_at_the_place_only_and_never_at_the_width() {
    let docked = docked_frame(RETINA, 2.0, 320.0, 56, 0);
    assert!(is_docked(docked, RETINA, 56, 0));
    // Widened or narrowed at the edge: still docked.
    assert!(is_docked(docked_frame(RETINA, 2.0, 500.0, 56, 0), RETINA, 56, 0));
    assert!(is_docked(docked_frame(RETINA, 2.0, 240.0, 56, 0), RETINA, 56, 0));
    // One pixel off the right edge either way, or off the top, or one pixel short of full height: not docked.
    assert!(!is_docked(Placed { x: docked.x - 1, ..docked }, RETINA, 56, 0));
    assert!(!is_docked(Placed { x: docked.x + 1, ..docked }, RETINA, 56, 0));
    assert!(!is_docked(Placed { y: docked.y + 1, ..docked }, RETINA, 56, 0));
    assert!(!is_docked(Placed { inner_h: docked.inner_h - 1, ..docked }, RETINA, 56, 0));
    // Windows: the side border is part of the frame that ends at the edge.
    let win = docked_frame(WIN, 1.5, 320.0, 45, 14);
    assert!(is_docked(win, WIN, 45, 14));
    assert!(!is_docked(win, WIN, 45, 0));
}

#[test]
fn the_screen_button_brings_a_moved_panel_to_this_edge_and_a_docked_one_to_the_next_screen() {
    let both = [RETINA, EXTERNAL];
    let moved = Placed { x: 400, y: 300, inner_w: 640, inner_h: 900 };
    // Moved: back to the edge of the display it is on.
    assert_eq!(button_target(moved, &both, 0, 56, 0), Some(0));
    assert_eq!(button_target(moved, &both, 1, 56, 0), Some(1));
    // Docked: the next display, wrapping.
    assert_eq!(button_target(docked_frame(RETINA, 2.0, 320.0, 56, 0), &both, 0, 56, 0), Some(1));
    assert_eq!(button_target(docked_frame(EXTERNAL, 1.0, 320.0, 28, 0), &both, 1, 28, 0), Some(0));
    // Docked and widened: still the next display in one press, where the arm pins it at the width it has now.
    let widened = docked_frame(RETINA, 2.0, 600.0, 56, 0);
    assert_eq!(button_target(widened, &both, 0, 56, 0), Some(1));
    assert_eq!(docked_frame(EXTERNAL, 1.0, 600.0, 28, 0).inner_w, 600);
    // One display: a moved panel goes back to the edge; a docked one stays.
    assert_eq!(button_target(moved, &[RETINA], 0, 56, 0), Some(0));
    assert_eq!(button_target(docked_frame(RETINA, 2.0, 320.0, 56, 0), &[RETINA], 0, 56, 0), None);
}

#[test]
fn the_smallest_height_gives_way_to_a_shorter_usable_height_and_is_logical() {
    // The answer is in logical px: the arms set it as a logical limit.
    assert_eq!(min_inner_height(459, 1.0), 459.0);
    assert_eq!(min_inner_height(460, 1.0), 460.0);
    assert_eq!(min_inner_height(461, 1.0), 460.0);
    assert_eq!(min_inner_height(919, 2.0), 459.5);
    assert_eq!(min_inner_height(920, 2.0), 460.0);
    assert_eq!(min_inner_height(1782, 2.0), 460.0);
    assert_eq!(min_inner_height(1323, 1.5), 460.0);
}

#[test]
fn a_title_bar_is_reachable_with_48_of_its_width_on_a_usable_area_and_not_with_47() {
    let screen = [Rect { x: 0.0, y: 0.0, w: 1920.0, h: 1040.0 }];
    let r = |p: Rect| reachable(p, 30.0, &screen, GRIP, false);
    assert!(r(panel(800.0, 200.0)));
    // Partly off the screen but the title bar in reach: left alone.
    assert!(r(panel(1700.0, 900.0)));
    // Fully off: right, below (over the taskbar's band, which the usable area leaves out), above.
    assert!(!r(panel(1920.0, 200.0)));
    assert!(!r(panel(800.0, 1040.0)));
    assert!(!r(panel(800.0, -30.0)));
    // At the right and the left edge: 48 px of the bar inside is enough, 47 is not.
    assert!(r(panel(1920.0 - 48.0, 200.0)));
    assert!(!r(panel(1920.0 - 47.0, 200.0)));
    assert!(r(panel(48.0 - 320.0, 200.0)));
    assert!(!r(panel(47.0 - 320.0, 200.0)));
    // With y up (AppKit), the same at the screen's right edge.
    let mac = [Rect { x: 0.0, y: 0.0, w: 1470.0, h: 919.0 }];
    assert!(reachable(Rect { x: 1470.0 - 48.0, y: 300.0, w: 320.0, h: 600.0 }, 28.0, &mac, GRIP, true));
    assert!(!reachable(Rect { x: 1470.0 - 47.0, y: 300.0, w: 320.0, h: 600.0 }, 28.0, &mac, GRIP, true));
}

#[test]
fn the_title_bar_is_the_frame_s_top_strip_whichever_way_the_y_axis_points() {
    let usable = [Rect { x: 0.0, y: 0.0, w: 1470.0, h: 919.0 }];
    // Spans y -400..600. With y up its top strip (572..600) is on the screen; with y down its title bar would be the
    // strip at -400..-372, off the screen.
    let low = Rect { x: 500.0, y: -400.0, w: 320.0, h: 1000.0 };
    assert!(reachable(low, 28.0, &usable, GRIP, true));
    assert!(!reachable(low, 28.0, &usable, GRIP, false));
    // Spans y 800..1400. With y up its top strip (1372..1400) is above the usable area; with y down (800..828) it is in.
    let high = Rect { x: 500.0, y: 800.0, w: 320.0, h: 600.0 };
    assert!(!reachable(high, 28.0, &usable, GRIP, true));
    assert!(reachable(high, 28.0, &usable, GRIP, false));
}

#[test]
fn every_display_counts_side_by_side_stacked_at_a_negative_origin_and_on_the_seam() {
    // y down: the main display, one left of it at a negative x, one stacked above at a negative y.
    let displays = [
        Rect { x: 0.0, y: 0.0, w: 1920.0, h: 1040.0 },
        Rect { x: -1280.0, y: 0.0, w: 1280.0, h: 984.0 },
        Rect { x: 0.0, y: -1080.0, w: 1920.0, h: 1040.0 },
    ];
    let r = |p: Rect| reachable(p, 30.0, &displays, GRIP, false);
    assert!(r(panel(-1000.0, 100.0)));
    assert!(r(panel(400.0, -900.0)));
    // On the seam between the left display and the main one: 160 px on each.
    assert!(r(panel(-160.0, 100.0)));
    // 47 px onto the left display's outer edge: not enough; 48 is.
    assert!(!r(panel(-1280.0 - 320.0 + 47.0, 100.0)));
    assert!(r(panel(-1280.0 - 320.0 + 48.0, 100.0)));
    // In the band between the stacked display's usable bottom (-40) and the main one's top (0): out of reach.
    assert!(!r(panel(400.0, -35.0)));
    // y up (AppKit): the laptop's screen, one above it, one left of it reaching below its origin.
    let mac = [
        Rect { x: 0.0, y: 0.0, w: 1470.0, h: 919.0 },
        Rect { x: 0.0, y: 956.0, w: 1920.0, h: 1055.0 },
        Rect { x: -1920.0, y: -200.0, w: 1920.0, h: 1055.0 },
    ];
    let m = |p: Rect| reachable(p, 28.0, &mac, GRIP, true);
    assert!(m(Rect { x: 300.0, y: 1300.0, w: 320.0, h: 600.0 }));
    assert!(m(Rect { x: -1000.0, y: 100.0, w: 320.0, h: 600.0 }));
    assert!(m(Rect { x: -160.0, y: 100.0, w: 320.0, h: 600.0 }));
    assert!(!m(Rect { x: 300.0, y: 2100.0, w: 320.0, h: 600.0 }));
}

#[test]
fn where_pin_puts_the_panel_is_always_reachable_so_the_rescue_never_acts_on_its_own_result() {
    for (work, scale, chrome, border) in [(RETINA, 2.0, 56u32, 0u32), (EXTERNAL, 1.0, 28, 0), (WIN, 1.5, 45, 14)] {
        for width in [MIN_WIDTH, DEFAULT_WIDTH, MAX_WIDTH] {
            let p = docked_frame(work, scale, width, chrome, border);
            let frame = Rect {
                x: p.x as f64,
                y: p.y as f64,
                w: (p.inner_w + border) as f64,
                h: (p.inner_h + chrome) as f64,
            };
            assert!(reachable(frame, chrome as f64, &[rect(work)], GRIP * scale, false), "{work:?} at {width}");
        }
    }
}

#[test]
fn the_first_move_starts_the_one_wait_and_later_moves_only_push_its_deadline() {
    let t0 = Instant::now();
    let mut s = Settle::default();
    assert_eq!(s.due(t0, false), Due::Idle);
    // Only the first event asks for the waiting task; the rest of the burst only moves the deadline.
    assert!(s.event(t0, false));
    assert!(!s.event(at(t0, 100), false));
    assert!(!s.event(at(t0, 300), false));
    assert_eq!(s.due(at(t0, 400), false), Due::Wait(at(t0, 700)));
    assert_eq!(s.due(at(t0, 699), false), Due::Wait(at(t0, 700)));
    assert_eq!(s.due(at(t0, 700), false), Due::Check);
}

#[test]
fn the_check_comes_once_400_ms_after_the_last_move_with_the_button_up() {
    let t0 = Instant::now();
    let mut s = Settle::default();
    assert!(s.event(t0, false));
    // Never at the first event.
    assert_eq!(s.due(t0, false), Due::Wait(at(t0, 400)));
    assert_eq!(s.due(at(t0, 399), false), Due::Wait(at(t0, 400)));
    assert_eq!(s.due(at(t0, 400), false), Due::Check);
    // Once: after the check there is nothing to wait for.
    assert_eq!(s.due(at(t0, 400), false), Due::Idle);
    assert_eq!(s.due(at(t0, 5000), false), Due::Idle);
    // A move after the check starts a new wait.
    assert!(s.event(at(t0, 6000), false));
    assert_eq!(s.due(at(t0, 6400), false), Due::Check);
}

#[test]
fn a_held_button_only_pushes_the_deadline_and_the_check_waits_for_the_button_to_come_up() {
    let t0 = Instant::now();
    let mut s = Settle::default();
    assert!(s.event(t0, true));
    for k in 1..=50u64 {
        assert_eq!(s.due(at(t0, 400 * k), true), Due::Wait(at(t0, 400 * (k + 1))), "held at {k}");
    }
    assert_eq!(s.due(at(t0, 400 * 51), false), Due::Check);
}

#[test]
fn a_length_read_at_one_scale_is_converted_to_another() {
    // The Mac's title bar: 56 px at 2x is 28 at 1x, and back.
    assert_eq!(at_scale(56, 2.0, 1.0), 28);
    assert_eq!(at_scale(28, 1.0, 2.0), 56);
    // Windows' frame read at 150 %, for a display at 100 %: the title bar 45 → 30, the side border 14 → 9 (9.33).
    assert_eq!(at_scale(45, 1.5, 1.0), 30);
    assert_eq!(at_scale(14, 1.5, 1.0), 9);
    // Read at 100 %, for a display at 125 %: 31 → 39 (38.75, rounded as `pin` rounds).
    assert_eq!(at_scale(31, 1.0, 1.25), 39);
    // The same scale: unchanged.
    assert_eq!(at_scale(45, 1.5, 1.5), 45);
}

#[test]
fn a_pin_our_own_code_started_is_pinned_again_until_it_lands_at_most_twice() {
    let wanted = Wanted { work: EXTERNAL, logical_width: 320.0 };
    let landed = docked_frame(EXTERNAL, 1.0, 320.0, 28, 0);
    // Placed from a 2x display with the 2x scale: half the size, in the wrong place.
    let missed = Placed { x: 3100, y: 37, inner_w: 160, inner_h: 497 };
    let mut s = Settle::default();
    // Docked where it was wanted at once (one screen, or a pass that landed): nothing.
    s.want(wanted);
    assert_eq!(s.act(true, landed, 28, 0), Act::Leave);
    // Not docked: pinned again; landed after that: nothing, and nothing is left wanted.
    s.want(wanted);
    assert_eq!(s.act(true, missed, 28, 0), Act::Finish(wanted));
    assert_eq!(s.act(true, landed, 28, 0), Act::Leave);
    assert_eq!(s.act(true, missed, 28, 0), Act::Leave);
    // Never landing: two more passes, then it lets go.
    s.want(wanted);
    assert_eq!(s.act(true, missed, 28, 0), Act::Finish(wanted));
    assert_eq!(s.act(true, missed, 28, 0), Act::Finish(wanted));
    assert_eq!(s.act(true, missed, 28, 0), Act::Leave);
    assert_eq!(s.act(false, missed, 28, 0), Act::Rescue);
    // A wanted pin is finished before a rescue is asked for, even out of reach.
    s.want(wanted);
    assert_eq!(s.act(false, missed, 28, 0), Act::Finish(wanted));
    // Windows: a frame three pixels off the edge after the move (the border read at the old scale) is pinned again.
    let win = docked_frame(WIN, 1.5, 320.0, 45, 14);
    let on_win = Wanted { work: WIN, logical_width: 320.0 };
    s.want(on_win);
    assert_eq!(s.act(true, Placed { x: win.x - 3, ..win }, 45, 14), Act::Finish(on_win));
    assert_eq!(s.act(true, win, 45, 14), Act::Leave);
}

#[test]
fn a_moved_panel_with_nothing_wanted_is_left_alone_in_reach_and_rescued_out_of_reach() {
    let mut s = Settle::default();
    let moved = Placed { x: 400, y: 300, inner_w: 640, inner_h: 900 };
    // A hand move never gets a pin while its title bar can be grabbed.
    assert_eq!(s.act(true, moved, 56, 0), Act::Leave);
    assert_eq!(s.act(true, docked_frame(RETINA, 2.0, 320.0, 56, 0), 56, 0), Act::Leave);
    // Out of reach: the rescue.
    assert_eq!(s.act(false, moved, 56, 0), Act::Rescue);
    assert_eq!(s.act(false, moved, 56, 0), Act::Rescue);
}

#[test]
fn a_held_mouse_button_forgets_the_wanted_pin() {
    let t0 = Instant::now();
    let wanted = Wanted { work: EXTERNAL, logical_width: 320.0 };
    let missed = Placed { x: 3100, y: 37, inner_w: 160, inner_h: 497 };
    // The button up all along: the pin is finished.
    let mut s = Settle::default();
    s.want(wanted);
    assert!(s.event(t0, false));
    assert_eq!(s.due(at(t0, 400), false), Due::Check);
    assert_eq!(s.act(true, missed, 28, 0), Act::Finish(wanted));
    // A move made with the button down is the person's: the pin is forgotten.
    let mut s = Settle::default();
    s.want(wanted);
    assert!(s.event(t0, true));
    assert_eq!(s.due(at(t0, 400), false), Due::Check);
    assert_eq!(s.act(true, missed, 28, 0), Act::Leave);
    // The button found down when the wait wakes at its deadline: the same.
    let mut s = Settle::default();
    s.want(wanted);
    assert!(s.event(t0, false));
    assert_eq!(s.due(at(t0, 400), true), Due::Wait(at(t0, 800)));
    assert_eq!(s.due(at(t0, 800), false), Due::Check);
    assert_eq!(s.act(true, missed, 28, 0), Act::Leave);
    // The button found down before the deadline: the same.
    let mut s = Settle::default();
    s.want(wanted);
    assert!(s.event(t0, false));
    assert_eq!(s.due(at(t0, 50), true), Due::Wait(at(t0, 400)));
    assert_eq!(s.due(at(t0, 400), false), Due::Check);
    assert_eq!(s.act(true, missed, 28, 0), Act::Leave);
}

#[test]
fn the_geometry_is_plain_numbers_declared_for_the_two_panel_systems_and_tests_only() {
    let src = include_str!("panel_geometry.rs");
    for never in [
        "tauri::", "objc2", "windows_sys", "tokio", "println!", "eprintln!", "log::", "tracing", "dbg!",
        "allow(dead_code)", "#[test]", "thread::sleep", "Instant::now()",
    ] {
        assert!(!src.contains(never), "panel_geometry.rs holds {never}");
    }
    let lib = include_str!("lib.rs");
    assert!(
        lib.contains("#[cfg(any(target_os = \"macos\", target_os = \"windows\", test))]\nmod panel_geometry;\n"),
        "lib.rs declares the geometry for the Mac, Windows and the tests only"
    );
}
