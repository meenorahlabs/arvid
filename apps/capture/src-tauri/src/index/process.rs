//! The real spawner: the helper as a child process with all three pipes piped.

use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};

use super::child::{Child, Spawner};

/// Windows: no console window for the helper.
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub(crate) struct ProcessSpawner;

impl Spawner for ProcessSpawner {
    fn spawn(&self, program: &Path, args: &[OsString]) -> std::io::Result<Box<dyn Child>> {
        let mut cmd = Command::new(program);
        cmd.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        Ok(Box::new(ProcessChild(cmd.spawn()?)))
    }
}

struct ProcessChild(std::process::Child);

impl Child for ProcessChild {
    fn take_stdin(&mut self) -> Option<Box<dyn Write + Send>> {
        self.0.stdin.take().map(|p| Box::new(p) as Box<dyn Write + Send>)
    }
    fn take_stdout(&mut self) -> Option<Box<dyn Read + Send>> {
        self.0.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>)
    }
    fn take_stderr(&mut self) -> Option<Box<dyn Read + Send>> {
        self.0.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>)
    }
    fn try_wait(&mut self) -> std::io::Result<Option<i32>> {
        Ok(self.0.try_wait()?.map(|s| s.code().unwrap_or(-1)))
    }
    fn kill(&mut self) -> std::io::Result<()> {
        self.0.kill()
    }
}
