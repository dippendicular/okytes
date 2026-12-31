//! Starts the installed desktop app when a capture arrives while it is closed.
use std::{
    future::Future,
    io::{self, ErrorKind},
    path::Path,
    time::{Duration, Instant, SystemTime},
};

/// Longest wait for a cold start. The extension waits a little longer.
const READY: Duration = Duration::from_secs(25);

/// Nobody is listening: no pipe or socket, or a socket left by a crash. A
/// missing token means the app has not run yet; its first launch creates it.
pub fn closed(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        ErrorKind::NotFound | ErrorKind::ConnectionRefused
    )
}

/// Launch the app that ships beside this host. Several downloads can arrive at
/// once, each with its own host process, so a short-lived marker lets one start
/// the app while the others only wait for it.
pub fn start(directory: &Path) -> io::Result<()> {
    let app = std::env::current_exe()?.with_file_name(if cfg!(windows) {
        "okytes-desktop.exe"
    } else {
        "okytes-desktop"
    });
    if !app.is_file() {
        return Err(ErrorKind::NotFound.into());
    }
    let marker = directory.join("browser-launch.lock");
    let recent = std::fs::metadata(&marker)
        .and_then(|meta| meta.modified())
        .is_ok_and(|at| {
            SystemTime::now()
                .duration_since(at)
                .is_ok_and(|age| age < READY)
        });
    if recent {
        return Ok(());
    }
    let _ = std::fs::remove_file(&marker);
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&marker)
    {
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::AlreadyExists => return Ok(()),
        Err(error) => return Err(error),
    }
    let started = okytes_browser_bridge::spawn_detached(&mut std::process::Command::new(app));
    if started.is_err() {
        let _ = std::fs::remove_file(&marker);
    }
    started
}

/// Repeat `attempt` until the app listens. Only "not listening yet" repeats, and
/// the request ID is idempotent, so no download is added twice.
pub async fn when_ready<T, F: Future<Output = io::Result<T>>>(
    mut attempt: impl FnMut() -> F,
) -> io::Result<T> {
    let deadline = Instant::now() + READY;
    loop {
        match attempt().await {
            Err(error) if closed(&error) && Instant::now() < deadline => {
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            Err(error) if closed(&error) => return Err(ErrorKind::NotConnected.into()),
            result => return result,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn waits_for_the_listener_and_reports_other_errors_at_once() {
        let mut calls = 0;
        let result = when_ready(|| {
            calls += 1;
            let ready = calls > 2;
            async move { ready.then_some(7).ok_or_else(|| ErrorKind::NotFound.into()) }
        })
        .await;
        assert_eq!(result.unwrap(), 7);
        let result: io::Result<()> = when_ready(|| async { Err(ErrorKind::TimedOut.into()) }).await;
        assert_eq!(result.unwrap_err().kind(), ErrorKind::TimedOut);
    }
}
