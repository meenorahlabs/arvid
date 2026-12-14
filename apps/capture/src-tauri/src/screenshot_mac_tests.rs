//! The Mac screenshot (Rulings 4, 7 and 8): the Screen Recording check before every run of `screencapture -i`, the
//! temp file in Arvid's own folder and its removal on every outcome, the sweep at start, the 120 s limit and one
//! screenshot at a time, over a fake permission and a fake tool runner (no screen is touched, no dialog is shown, and
//! time is tokio's paused clock). The real runner is run once against `/bin/sh`, to show that a dropped wait leaves
//! no tool running. Wired from `lib.rs` as `#[cfg(test)] mod screenshot_mac_tests;`.

use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;

use tokio::sync::Notify;
use tokio::time::Instant;

use crate::screenshot::{sweep, take_mac, Image, Origin, Outcome, Permission, ScreenshotState, ToolExit, ToolRunner, LIMIT, SCREENCAPTURE, TEMP_FOLDER};
use crate::screenshot_flow_tests::{FakeAside, MAIN_FOCUSED};

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nthe rest of a picture";

/// The Screen Recording permission as macOS would answer: `granted` for each check in turn (the last one repeats),
/// and what the request answers. Counts both.
struct FakePermission {
    granted: RefCell<Vec<bool>>,
    request_answers: bool,
    checks: Cell<u32>,
    requests: Cell<u32>,
}

impl FakePermission {
    fn answering(granted: &[bool], request_answers: bool) -> Self {
        Self { granted: RefCell::new(granted.to_vec()), request_answers, checks: Cell::new(0), requests: Cell::new(0) }
    }
}

impl Permission for FakePermission {
    fn preflight(&self) -> bool {
        self.checks.set(self.checks.get() + 1);
        let mut g = self.granted.borrow_mut();
        if g.len() > 1 { g.remove(0) } else { g[0] }
    }
    fn request(&self) -> bool {
        self.requests.set(self.requests.get() + 1);
        self.request_answers
    }
}

/// What the fake `screencapture` does with the file it is given (the last argument).
enum Act {
    Writes(&'static [u8]),
    WritesNothing,
    NotStarted,
    /// Writes `first` (if any), then never ends; notes when its wait is dropped (the real runner kills the tool then).
    Hangs { first: Option<&'static [u8]> },
    /// Waits for `go`, then writes the picture.
    WaitsFor(Rc<Notify>),
}

struct FakeTool {
    act: Act,
    runs: RefCell<Vec<(String, Vec<String>)>>,
    dropped: Rc<Cell<bool>>,
}

impl FakeTool {
    fn doing(act: Act) -> Self {
        Self { act, runs: RefCell::new(vec![]), dropped: Rc::new(Cell::new(false)) }
    }
    fn path(&self) -> PathBuf {
        PathBuf::from(self.runs.borrow()[0].1.last().unwrap())
    }
}

struct NoteDrop(Rc<Cell<bool>>);
impl Drop for NoteDrop {
    fn drop(&mut self) {
        self.0.set(true);
    }
}

impl ToolRunner for FakeTool {
    async fn run(&self, program: &str, args: &[String]) -> ToolExit {
        self.runs.borrow_mut().push((program.to_string(), args.to_vec()));
        let path = PathBuf::from(args.last().expect("the file is the last argument"));
        match &self.act {
            Act::Writes(bytes) => {
                std::fs::write(&path, bytes).unwrap();
                ToolExit::Ended
            }
            Act::WritesNothing => ToolExit::Ended,
            Act::NotStarted => ToolExit::NotStarted,
            Act::Hangs { first } => {
                if let Some(b) = first {
                    std::fs::write(&path, b).unwrap();
                }
                let _note = NoteDrop(self.dropped.clone());
                std::future::pending::<()>().await;
                unreachable!()
            }
            Act::WaitsFor(go) => {
                go.notified().await;
                std::fs::write(&path, PNG).unwrap();
                ToolExit::Ended
            }
        }
    }
}

fn files_in(dir: &Path) -> Vec<PathBuf> {
    match std::fs::read_dir(dir) {
        Ok(entries) => entries.map(|e| e.unwrap().path()).collect(),
        Err(_) => vec![],
    }
}

struct Setup {
    _tmp: tempfile::TempDir,
    dir: PathBuf,
    state: ScreenshotState,
    aside: FakeAside,
}

fn setup() -> Setup {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join(TEMP_FOLDER);
    Setup { _tmp: tmp, dir, state: ScreenshotState::default(), aside: FakeAside::with_panel(true) }
}

/// Every take is bounded on the paused clock: an implementation that waits forever fails here instead of hanging.
async fn take(s: &Setup, origin: Origin, permission: &FakePermission, tool: &FakeTool) -> Outcome {
    if origin == Origin::Main {
        // A press from main's own button: main is on screen and has the keyboard.
        s.aside.main_is(MAIN_FOCUSED);
    }
    tokio::time::timeout(LIMIT + Duration::from_secs(30), take_mac(&s.state, origin, permission, tool, &s.dir, &s.aside))
        .await
        .expect("the screenshot answered within its limit")
}

// ---- the permission (Ruling 7)

#[tokio::test(start_paused = true)]
async fn without_the_permission_arvid_asks_runs_nothing_moves_nothing_and_answers_denied() {
    for request_answers in [false, true] {
        let (s, tool) = (setup(), FakeTool::doing(Act::Writes(PNG)));
        let permission = FakePermission::answering(&[false], request_answers);
        assert_eq!(take(&s, Origin::Panel, &permission, &tool).await, Outcome::Denied, "the request answered {request_answers}");
        assert_eq!(permission.requests.get(), 1, "asked once");
        assert!(tool.runs.borrow().is_empty(), "the tool never ran");
        assert!(s.aside.ops().is_empty(), "no window moved");
        assert!(files_in(&s.dir).is_empty());
    }
}

#[tokio::test(start_paused = true)]
async fn every_press_without_the_permission_asks_again_and_answers_denied() {
    let (s, tool) = (setup(), FakeTool::doing(Act::Writes(PNG)));
    let permission = FakePermission::answering(&[false], false);
    for _ in 0..3 {
        assert_eq!(take(&s, Origin::Main, &permission, &tool).await, Outcome::Denied);
    }
    assert_eq!((permission.checks.get(), permission.requests.get()), (3, 3), "nothing is remembered between presses");
    assert!(tool.runs.borrow().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_permission_granted_during_the_meeting_counts_at_the_next_press() {
    let (s, tool) = (setup(), FakeTool::doing(Act::Writes(PNG)));
    let permission = FakePermission::answering(&[false, true], false);
    assert_eq!(take(&s, Origin::Panel, &permission, &tool).await, Outcome::Denied);
    assert_eq!(take(&s, Origin::Panel, &permission, &tool).await, Outcome::Taken { image: Image::Png { data: PNG.to_vec() } });
    assert_eq!(permission.requests.get(), 1, "a granted check asks nothing");
}

// ---- the tool and its file (Ruling 4)

#[tokio::test(start_paused = true)]
async fn a_drag_gives_the_picture_the_tool_wrote_and_the_file_is_gone_before_the_answer() {
    let (s, tool) = (setup(), FakeTool::doing(Act::Writes(PNG)));
    let permission = FakePermission::answering(&[true], false);
    let got = take(&s, Origin::Panel, &permission, &tool).await;
    assert_eq!(got, Outcome::Taken { image: Image::Png { data: PNG.to_vec() } });
    let runs = tool.runs.borrow();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].0, SCREENCAPTURE);
    assert_eq!(SCREENCAPTURE, "/usr/sbin/screencapture");
    let path = tool.path();
    assert_eq!(runs[0].1, ["-i".to_string(), "-t".into(), "png".into(), path.to_string_lossy().into_owned()]);
    assert_eq!(path.parent(), Some(s.dir.as_path()), "the file is in Arvid's own temp folder");
    assert_eq!(path.extension().and_then(|e| e.to_str()), Some("png"));
    assert!(files_in(&s.dir).is_empty(), "deleted on taken");
    assert_eq!(permission.requests.get(), 0);
}

#[tokio::test(start_paused = true)]
async fn esc_gives_cancelled_and_no_file_is_left() {
    let (s, tool) = (setup(), FakeTool::doing(Act::WritesNothing));
    assert_eq!(take(&s, Origin::Panel, &FakePermission::answering(&[true], false), &tool).await, Outcome::Cancelled);
    assert!(files_in(&s.dir).is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_file_that_is_not_a_png_is_unavailable_and_deleted() {
    for bytes in [&b""[..], &b"GIF89a"[..], &b"\x89PNG\r\n"[..]] {
        let (s, tool) = (setup(), FakeTool::doing(Act::Writes(bytes)));
        assert_eq!(take(&s, Origin::Panel, &FakePermission::answering(&[true], false), &tool).await, Outcome::Unavailable, "{bytes:?}");
        assert!(files_in(&s.dir).is_empty(), "{bytes:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_tool_that_cannot_start_is_unavailable_and_the_windows_come_back() {
    let (s, tool) = (setup(), FakeTool::doing(Act::NotStarted));
    assert_eq!(take(&s, Origin::Main, &FakePermission::answering(&[true], false), &tool).await, Outcome::Unavailable);
    assert_eq!(s.aside.ops(), ["hide_panel", "hide_main", "show_main", "show_panel"]);
    assert!(files_in(&s.dir).is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_tool_that_never_ends_is_stopped_at_the_limit_with_timeout_and_leaves_nothing_behind() {
    assert_eq!(LIMIT, Duration::from_secs(120));
    let (s, tool) = (setup(), FakeTool::doing(Act::Hangs { first: Some(PNG) }));
    let t0 = Instant::now();
    assert_eq!(take(&s, Origin::Main, &FakePermission::answering(&[true], false), &tool).await, Outcome::Timeout);
    let waited = Instant::now() - t0;
    assert!(waited >= LIMIT && waited <= LIMIT + Duration::from_secs(1), "{waited:?}");
    assert!(tool.dropped.get(), "the tool's wait was dropped, so the real runner kills it");
    assert!(files_in(&s.dir).is_empty(), "the half-written file is gone too");
    assert_eq!(s.aside.ops(), ["hide_panel", "hide_main", "show_main", "show_panel"]);
}

#[tokio::test(start_paused = true)]
async fn the_temp_folder_is_made_when_missing() {
    let (s, tool) = (setup(), FakeTool::doing(Act::Writes(PNG)));
    assert!(!s.dir.exists());
    assert!(matches!(take(&s, Origin::Panel, &FakePermission::answering(&[true], false), &tool).await, Outcome::Taken { .. }));
    assert!(s.dir.is_dir());
}

// ---- one at a time (Ruling 6 (5)): on the Mac a second press changes nothing

#[tokio::test(start_paused = true)]
async fn a_second_press_while_the_tool_is_open_is_refused_and_the_first_goes_on() {
    let s = setup();
    let go = Rc::new(Notify::new());
    let tool = FakeTool::doing(Act::WaitsFor(go.clone()));
    let permission = FakePermission::answering(&[true], false);
    let (first, second) = tokio::join!(take(&s, Origin::Panel, &permission, &tool), async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let second = take(&s, Origin::Shortcut, &permission, &tool).await;
        go.notify_one();
        second
    });
    assert_eq!(second, Outcome::Cancelled, "refused at once");
    assert_eq!(first, Outcome::Taken { image: Image::Png { data: PNG.to_vec() } }, "the first is not cancelled");
    assert_eq!(tool.runs.borrow().len(), 1, "one tool, never two");
    assert_eq!(s.aside.ops(), ["hide_panel", "show_panel"], "the second press moved no window");
    assert!(files_in(&s.dir).is_empty());
}

// ---- the sweep at start

#[test]
fn the_sweep_at_start_empties_the_temp_folder_and_touches_nothing_else() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join(TEMP_FOLDER);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("shot-1.png"), PNG).unwrap();
    std::fs::write(dir.join("shot-2.png"), b"half").unwrap();
    let beside = tmp.path().join("panel.json");
    std::fs::write(&beside, b"{}").unwrap();
    sweep(&dir);
    assert!(files_in(&dir).is_empty(), "a crash's leftovers are gone");
    assert!(beside.exists(), "nothing outside the temp folder is touched");
    sweep(&tmp.path().join("missing"));
    assert_eq!(TEMP_FOLDER, "screenshot-tmp");
}

#[test]
fn arvid_sweeps_the_temp_folder_when_it_starts() {
    assert!(include_str!("lib.rs").contains("screenshot::sweep_temp(app.handle());"), "lib.rs's setup sweeps the temp folder");
}

// ---- the real runner

#[cfg(unix)]
#[tokio::test]
async fn the_real_runner_kills_the_tool_when_its_wait_is_dropped() {
    use crate::screenshot::ProcessRunner;
    let tmp = tempfile::tempdir().unwrap();
    let pidfile = tmp.path().join("pid");
    let script = format!("echo $$ > '{}'; exec sleep 30", pidfile.display());
    let args = ["-c".to_string(), script];
    let pid = tokio::select! {
        _ = ProcessRunner.run("/bin/sh", &args) => panic!("the tool ended on its own"),
        pid = async {
            for _ in 0..200 {
                if let Ok(p) = std::fs::read_to_string(&pidfile) {
                    if !p.trim().is_empty() {
                        return p.trim().to_string();
                    }
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            panic!("the tool never started")
        } => pid,
    };
    // The run's future is dropped by now: the tool must be gone.
    let alive = std::process::Command::new("/bin/kill").args(["-0", &pid]).status().unwrap().success();
    assert!(!alive, "the tool {pid} still runs after its wait was dropped");
}

#[cfg(unix)]
#[tokio::test]
async fn the_real_runner_says_when_the_tool_cannot_start() {
    use crate::screenshot::ProcessRunner;
    assert_eq!(ProcessRunner.run("/nonexistent/screencapture", &[]).await, ToolExit::NotStarted);
    assert_eq!(ProcessRunner.run("/usr/bin/true", &[]).await, ToolExit::Ended);
}

/// A dropped wait stops the tool at once: the drop does not sit until the tool ends on its own (`screencapture -i`
/// never does while the crosshair is up), which would hold a runtime thread and the 120 s limit's answer.
#[cfg(unix)]
#[tokio::test]
async fn the_real_runner_stops_the_tool_at_once_when_its_wait_is_dropped() {
    use crate::screenshot::ProcessRunner;
    let args = ["-c".to_string(), "exec sleep 20".to_string()];
    let t0 = std::time::Instant::now();
    let ran = tokio::time::timeout(Duration::from_millis(300), ProcessRunner.run("/bin/sh", &args)).await;
    assert!(ran.is_err(), "the tool ended on its own");
    assert!(t0.elapsed() < Duration::from_secs(5), "the dropped wait took {:?}: the tool was not stopped", t0.elapsed());
}
