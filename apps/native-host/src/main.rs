//! Browser-spawned bridge. stdout is exclusively native-messaging frames.
use okytes_browser_bridge::{
    forward,
    protocol::{Operation, Request, Response},
    read_frame, write_frame,
};
mod install;
mod launch;

/// Forward one request, starting the desktop app first when it is closed. A
/// ping only reports the state: opening the popup must not open the app.
async fn deliver(directory: &std::path::Path, request: Request) -> std::io::Result<Response> {
    let ping = matches!(request.operation, Operation::Ping);
    match forward(directory, request.clone()).await {
        Err(error) if !ping && launch::closed(&error) => {
            launch::start(directory).map_err(|_| std::io::ErrorKind::NotConnected)?;
            launch::when_ready(|| forward(directory, request.clone())).await
        }
        result => result,
    }
}

#[tokio::main]
async fn main() {
    if std::env::args().nth(1).as_deref() == Some("install") {
        if let Err(error) = install::run() {
            eprintln!("Host installation failed: {error}");
            std::process::exit(1);
        }
        return;
    }
    let directory = match install::profile() {
        Ok(path) => path,
        Err(_) => return,
    };
    // Native host permits only the IDs recorded by its installer. Browser-provided
    // arguments are checked as defence in depth; manifest allowlists are primary.
    if !install::caller_allowed(&directory) {
        return;
    }
    let mut input = tokio::io::stdin();
    let mut output = tokio::io::stdout();
    let mut count = 0u32;
    let mut started = std::time::Instant::now();
    loop {
        let request: Request = match read_frame(&mut input).await {
            Ok(Some(value)) => value,
            _ => break,
        };
        if started.elapsed().as_secs() >= 60 {
            started = std::time::Instant::now();
            count = 0;
        }
        count += 1;
        let response = if count > 120 {
            Response::reply(request.id, Err("rate_limited".into()))
        } else if request.validate().is_err() {
            Response::reply(request.id, Err("invalid_request".into()))
        } else {
            let id = request.id.clone();
            let result = match okytes_daemon_api::Client::from_environment() {
                Ok(Some(client)) => client
                    .capture(request)
                    .await
                    .map_err(|_| std::io::Error::other("daemon unavailable")),
                Ok(None) => deliver(&directory, request).await,
                Err(_) => Err(std::io::Error::other("invalid daemon configuration")),
            };
            match result {
                Ok(response) => response,
                Err(error) if error.kind() == std::io::ErrorKind::NotConnected => {
                    Response::reply(id, Err("launch_failed".into()))
                }
                Err(_) => Response::reply(id, Err("app_unavailable".into())),
            }
        };
        if write_frame(&mut output, &response).await.is_err() {
            break;
        }
    }
}
