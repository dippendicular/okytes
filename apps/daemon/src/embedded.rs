//! Quick Download page for a process that already owns the queue. It uses the
//! daemon's router and policy on a loopback port chosen by the system.
use crate::server::{router, Api, Policy};
use okytes_desktop_service::Session;
use std::{io, net::Ipv4Addr, path::Path, sync::Arc, time::Duration};

/// Start the page for the rest of the process lifetime.
pub async fn quick(session: Arc<Session>, directory: &Path) -> io::Result<Arc<Api>> {
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    listener.set_nonblocking(true)?;
    let authority = listener.local_addr()?.to_string();
    let api = Api::attach(
        session,
        directory,
        Policy {
            hosts: vec![authority.clone()],
            origins: vec![],
        },
    )
    .await?;
    api.quick.enable(&authority)?;
    let mut server = axum_server::from_tcp(listener)?.acceptor(crate::transport::Gate::new(64));
    server
        .http_builder()
        .http1()
        .timer(hyper_util::rt::TokioTimer::new())
        .header_read_timeout(Duration::from_secs(5))
        .max_headers(32)
        .max_buf_size(32768);
    let service = router(api.clone()).into_make_service();
    tokio::spawn(async move {
        if let Err(error) = server.serve(service).await {
            tracing::warn!(%error, "Quick Download page stopped");
        }
    });
    Ok(api)
}
