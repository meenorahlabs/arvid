//! The floating panel's geometry and its settle rule, as plain numbers. Both panel systems call these functions with
//! their own numbers: where the panel docks, when it counts as docked, what the screen button does, the smallest
//! height, whether its title bar can still be grabbed, when the check after a move runs, and what that check does.
//! Nothing here touches a window or a clock: every instant is given.

use std::time::{Duration, Instant};

/// The panel's width in logical px: the default, the narrowest and the widest a person can make it.
pub(crate) const DEFAULT_WIDTH: f64 = 320.0;
pub(crate) const MIN_WIDTH: f64 = 240.0;
pub(crate) const MAX_WIDTH: f64 = 640.0;

/// The smallest inner height in logical px: the panel's page measured at 240 px wide with its tallest header, the quick
/// note, the tab bar and four transcript rows, rounded up to the next 20. A floor; a person drags taller for more.
pub(crate) const MIN_HEIGHT: f64 = 460.0;

/// How much of the title bar's width, in logical px, must lie on a usable area for the panel to count as reachable.
pub(crate) const GRIP: f64 = 48.0;

/// The quiet time after the last move or scale event before the check.
pub(crate) const SETTLE: Duration = Duration::from_millis(400);

/// How many more times the settled check pins a pin our own code started that did not land, before it lets go.
pub(crate) const PIN_PASSES: u32 = 2;

/// A display's work area in physical pixels, y down.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Area {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

/// Where a panel is or goes: its outer position and its inner size.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Placed {
    pub x: i32,
    pub y: i32,
    pub inner_w: u32,
    pub inner_h: u32,
}

/// A frame or a usable area in the reachable test's unit (points with y up, or physical pixels with y down).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Where the panel docks on a work area: the right edge, the top, full height, at the given width.
pub(crate) fn docked_frame(work: Area, scale: f64, logical_width: f64, chrome_h: u32, border_w: u32) -> Placed {
    let inner_w = (logical_width.clamp(MIN_WIDTH, MAX_WIDTH) * scale).round() as u32;
    let inner_h = work.h.saturating_sub(chrome_h);
    let x = work.x + work.w as i32 - (inner_w + border_w) as i32;
    Placed { x, y: work.y, inner_w, inner_h }
}

/// Docked by place only: at the right edge, the top and full height, whatever the width.
pub(crate) fn is_docked(now: Placed, work: Area, chrome_h: u32, border_w: u32) -> bool {
    now.x as i64 + now.inner_w as i64 + border_w as i64 == work.x as i64 + work.w as i64
        && now.y == work.y
        && now.inner_h == work.h.saturating_sub(chrome_h)
}

/// The screen button's rule: a panel off its edge goes back to the edge of its own display, a docked one to the next
/// display (wrapping), a docked one on a single display stays.
pub(crate) fn button_target(now: Placed, works: &[Area], current: usize, chrome_h: u32, border_w: u32) -> Option<usize> {
    let work = works.get(current)?;
    if !is_docked(now, *work, chrome_h, border_w) {
        Some(current)
    } else if works.len() >= 2 {
        Some((current + 1) % works.len())
    } else {
        None
    }
}

/// The smallest inner height in logical px: `MIN_HEIGHT`, or the full inner height when that is smaller.
pub(crate) fn min_inner_height(full_inner_h: u32, scale: f64) -> f64 {
    MIN_HEIGHT.min(full_inner_h as f64 / scale)
}

/// A length in physical px read at scale `from`, at scale `to`.
pub(crate) fn at_scale(px: u32, from: f64, to: f64) -> u32 {
    (px as f64 / from * to).round() as u32
}

/// Whether the frame's title bar (its top strip, `title_h` high) has at least `grip` of width on some usable area.
pub(crate) fn reachable(frame: Rect, title_h: f64, usable: &[Rect], grip: f64, y_up: bool) -> bool {
    let (top, bottom) = if y_up {
        (frame.y + frame.h - title_h, frame.y + frame.h)
    } else {
        (frame.y, frame.y + title_h)
    };
    usable.iter().any(|u| {
        let w = (frame.x + frame.w).min(u.x + u.w) - frame.x.max(u.x);
        let h = bottom.min(u.y + u.h) - top.max(u.y);
        w >= grip && h > 0.0
    })
}

/// A pin our own code started: the target display's work area and the width it asked for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Wanted {
    pub work: Area,
    pub logical_width: f64,
}

/// The settled check's one answer.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Act {
    Leave,
    Finish(Wanted),
    Rescue,
}

/// What the wait after a move answers when asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Due {
    Idle,
    Wait(Instant),
    Check,
}

/// The settle rule: one deadline pushed by each move, and the pin our own code wants finished.
#[derive(Debug, Default)]
pub(crate) struct Settle {
    deadline: Option<Instant>,
    wanted: Option<Wanted>,
    passes: u32,
}

impl Settle {
    /// A move or scale event (or a pin of our own): the deadline moves to `now + SETTLE`. True only when no deadline
    /// was pending, so the caller starts the one waiting task. A held button forgets the wanted pin.
    pub(crate) fn event(&mut self, now: Instant, button_down: bool) -> bool {
        if button_down {
            self.wanted = None;
        }
        let first = self.deadline.is_none();
        self.deadline = Some(now + SETTLE);
        first
    }

    /// The wait's question: nothing to wait for, wait until this instant, or the check is due (once).
    pub(crate) fn due(&mut self, now: Instant, button_down: bool) -> Due {
        if button_down {
            self.wanted = None;
        }
        match self.deadline {
            None => Due::Idle,
            Some(d) if now < d => Due::Wait(d),
            Some(_) if button_down => {
                let next = now + SETTLE;
                self.deadline = Some(next);
                Due::Wait(next)
            }
            Some(_) => {
                self.deadline = None;
                Due::Check
            }
        }
    }

    /// Our own code pins the panel: remember where, with no pass made yet. The caller pushes the wait with `event`.
    pub(crate) fn want(&mut self, wanted: Wanted) {
        self.wanted = Some(wanted);
        self.passes = 0;
    }

    /// The check after the moves settled: leave the panel, pin a wanted pin again, or rescue a panel out of reach.
    pub(crate) fn act(&mut self, reachable: bool, now: Placed, chrome_h: u32, border_w: u32) -> Act {
        match self.wanted {
            Some(w) if is_docked(now, w.work, chrome_h, border_w) => {
                self.wanted = None;
                Act::Leave
            }
            Some(w) if self.passes < PIN_PASSES => {
                self.passes += 1;
                Act::Finish(w)
            }
            Some(_) => {
                self.wanted = None;
                Act::Leave
            }
            None if reachable => Act::Leave,
            None => Act::Rescue,
        }
    }
}
