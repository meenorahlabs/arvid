//! The door's local listener: a socket in a folder only its owner opens on a Mac, a first-instance pipe that refuses
//! remote clients on Windows. One connection at a time; each is its own task, so a fetch that panics ends only its
//! own connection.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::door::serve_one;
#[cfg(unix)]
use super::door::SOCKET;

/// Makes the folder (closed to its owner, again when it exists), removes what a crash left as `sock` (a file, a
/// socket or a link, never followed) and binds.
#[cfg(unix)]
pub(crate) fn bind(dir: &Path) -> std::io::Result<tokio::net::UnixListener> {
    use std::os::unix::fs::PermissionsExt;

    std::fs::create_dir_all(dir)?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    let path = dir.join(SOCKET);
    if std::fs::symlink_metadata(&path).is_ok() {
        std::fs::remove_file(&path)?;
    }
    tokio::net::UnixListener::bind(path)
}

/// Accepts one connection at a time and answers it; never returns while accepting.
#[cfg(unix)]
pub(crate) async fn serve<F, Fut>(listener: tokio::net::UnixListener, answer: F)
where
    F: Fn(String, String) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<super::Picture, super::Code>> + Send + 'static,
{
    let answer = Arc::new(answer);
    loop {
        let stream = match listener.accept().await {
            Ok((stream, _)) => stream,
            Err(_) => {
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                continue;
            }
        };
        let answer = answer.clone();
        let _ = tokio::spawn(serve_one(stream, move |id, name| answer(id, name))).await;
    }
}

/// The pipe's first instance under a new random name; the name is written to the folder only once the pipe exists.
#[cfg(windows)]
pub(crate) fn open_pipe(dir: &Path) -> std::io::Result<(tokio::net::windows::named_pipe::NamedPipeServer, String)> {
    use tokio::net::windows::named_pipe::ServerOptions;

    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;
    let name = format!("arvid-door-{}", random.iter().map(|b| format!("{b:02x}")).collect::<String>());
    let server = ServerOptions::new().first_pipe_instance(true).reject_remote_clients(true).create(format!(r"\\.\pipe\{name}"))?;
    std::fs::create_dir_all(dir)?;
    let file = dir.join(super::door::PIPE_FILE);
    let temporary = dir.join(format!("{}.tmp", super::door::PIPE_FILE));
    std::fs::write(&temporary, &name)?;
    std::fs::rename(&temporary, &file)?;
    Ok((server, name))
}

/// Connects the waiting instance, makes the next one, serves the connected one as `serve` does.
#[cfg(windows)]
pub(crate) async fn serve_pipe<F, Fut>(first: tokio::net::windows::named_pipe::NamedPipeServer, name: String, answer: F)
where
    F: Fn(String, String) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<super::Picture, super::Code>> + Send + 'static,
{
    use tokio::net::windows::named_pipe::ServerOptions;

    let answer = Arc::new(answer);
    let mut server = first;
    loop {
        if server.connect().await.is_err() {
            return;
        }
        let Ok(next) = ServerOptions::new().first_pipe_instance(false).reject_remote_clients(true).create(format!(r"\\.\pipe\{name}")) else {
            return;
        };
        let connected = std::mem::replace(&mut server, next);
        let answer = answer.clone();
        let _ = tokio::spawn(serve_one(connected, move |id, name| answer(id, name))).await;
    }
}

/// Listens in the door's folder until the app ends; a failure to listen is one line.
pub(crate) async fn run<F, Fut>(dir: PathBuf, answer: F)
where
    F: Fn(String, String) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<super::Picture, super::Code>> + Send + 'static,
{
    #[cfg(unix)]
    match bind(&dir) {
        Ok(listener) => serve(listener, answer).await,
        Err(_) => eprintln!("team: door error=bind"),
    }
    #[cfg(windows)]
    match open_pipe(&dir) {
        Ok((server, name)) => serve_pipe(server, name, answer).await,
        Err(_) => eprintln!("team: door error=bind"),
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (dir, answer);
    }
}
