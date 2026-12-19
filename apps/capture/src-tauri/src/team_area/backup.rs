//! Leaving the team area out of the computer's own backup. On a Mac that is one `tmutil addexclusion` on the folder,
//! asked once when the folder is made; elsewhere there is nothing to ask.

use std::ffi::OsString;
use std::path::Path;
use std::time::{Duration, Instant};

/// The longest a program may take before it is stopped.
const WAIT: Duration = Duration::from_secs(10);
const STEP: Duration = Duration::from_millis(100);

/// Runs one program; tests stand in for it.
pub(crate) trait Runner {
    /// Whether the program ended with success.
    fn run(&self, program: &str, args: &[OsString]) -> bool;
}

/// The system's own programs.
pub(crate) struct System;

impl Runner for System {
    fn run(&self, program: &str, args: &[OsString]) -> bool {
        let Ok(mut child) = std::process::Command::new(program)
            .args(args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
        else {
            return false;
        };
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return status.success(),
                Ok(None) if start.elapsed() < WAIT => std::thread::sleep(STEP),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
            }
        }
    }
}

/// The program that leaves `area` out of the backup on `os`, if there is one. No `-p`: the exclusion follows the
/// folder, and one fixed to a path needs an administrator.
pub(crate) fn command_for(area: &Path, os: &str) -> Option<(&'static str, Vec<OsString>)> {
    (os == "macos").then(|| ("tmutil", vec![OsString::from("addexclusion"), area.as_os_str().to_owned()]))
}

/// Asks once; true when it worked or there is nothing to ask here.
pub(crate) fn exclude(runner: &impl Runner, area: &Path) -> bool {
    match command_for(area, std::env::consts::OS) {
        Some((program, args)) => runner.run(program, &args),
        None => true,
    }
}
