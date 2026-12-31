//! Version-one browser messages. Secrets have no Debug implementation and never
//! belong in application history, preferences, error strings or tracing fields.
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

/// Maximum JSON frame, including credentials; checked before allocating a body.
pub const MAX_FRAME: usize = 128 * 1024;
/// Native host registration name.
pub const HOST_NAME: &str = "org.okytes.bridge";

/// Explicit one-download session handoff; values remain memory-only.
#[derive(Clone, Serialize, Deserialize, TS, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "../../../extensions/shared/generated/")]
pub struct Capture {
    /// HTTP(S), or an explicitly selected hls+/dash+ source URL, without userinfo.
    pub url: String,
    /// Optional safe basename, never a path.
    pub filename: Option<String>,
    /// Optional publisher hash, useful for automated integrity checks.
    pub sha256: Option<String>,
    /// Origin-scoped headers supplied for this download only.
    pub headers: Vec<(String, String)>,
}

/// A torrent source explicitly selected in the browser. Metainfo bytes never
/// cross the native-message boundary: the desktop fetches a bounded `.torrent`
/// URL itself after this request has passed validation.
#[derive(Clone, Serialize, Deserialize, TS, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "../../../extensions/shared/generated/")]
pub struct Torrent {
    /// A bounded v1 BitTorrent magnet URI.
    pub magnet: Option<String>,
    /// HTTP(S) location of a `.torrent` metainfo document, without userinfo.
    pub metainfo_url: Option<String>,
    /// Origin-scoped headers supplied for this metainfo request only.
    pub headers: Vec<(String, String)>,
}

/// A site video chosen in the browser. The desktop accepts only sites it
/// supports and fetches the page itself, without browser cookies.
#[derive(Clone, Serialize, Deserialize, TS, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "../../../extensions/shared/generated/")]
pub struct Video {
    /// HTTP(S) address of the video's page, without userinfo.
    pub url: String,
    /// Wanted height in pixels; zero means audio only.
    pub height: u32,
    /// Page title, used as a provisional name.
    pub title: Option<String>,
}

/// Operations available to browser clients. No arbitrary queue/admin access.
#[derive(Clone, Serialize, Deserialize, TS, utoipa::ToSchema)]
#[serde(tag = "kind", content = "value", deny_unknown_fields)]
#[ts(export, export_to = "../../../extensions/shared/generated/")]
pub enum Operation {
    /// Check the running desktop connection.
    Ping,
    /// Enqueue one explicit transfer.
    Capture(Capture),
    /// Add one browser-selected magnet to the torrent queue.
    Torrent(Torrent),
    /// Add one site video in a chosen quality.
    Video(Video),
}

/// Idempotency ID survives reconnects; protocol version is checked by Rust.
#[derive(Clone, Serialize, Deserialize, TS, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "../../../extensions/shared/generated/")]
pub struct Request {
    /// Must be one.
    pub version: u32,
    /// Canonical UUID generated for one operation.
    pub id: String,
    /// Scoped operation.
    pub operation: Operation,
}

/// Sanitized acknowledgement; contains neither URL nor credentials.
#[derive(Debug, Clone, Serialize, Deserialize, TS, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "../../../extensions/shared/generated/")]
pub struct Response {
    /// Protocol version.
    pub version: u32,
    /// Echoed request ID.
    pub id: String,
    /// Accepted by the desktop, not merely delivered to the host.
    pub ok: bool,
    /// Persisted job UUID for successful capture.
    pub job_id: Option<String>,
    /// Stable, sanitized error code.
    pub error: Option<String>,
}

impl Response {
    /// Construct a response without leaking input or internal diagnostics.
    pub fn reply(id: String, result: Result<Option<String>, String>) -> Self {
        match result {
            Ok(job_id) => Self {
                version: 1,
                id,
                ok: true,
                job_id,
                error: None,
            },
            Err(error) => Self {
                version: 1,
                id,
                ok: false,
                job_id: None,
                error: Some(error),
            },
        }
    }
}

impl Request {
    /// Reject unknown versions, malformed IDs, unsafe URLs and reserved headers.
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.version != 1 || Uuid::parse_str(&self.id).is_err() || self.id.len() != 36 {
            return Err("invalid_request");
        }
        if let Operation::Capture(capture) = &self.operation {
            let url = url::Url::parse(&capture.url).map_err(|_| "invalid_url")?;
            if capture.url.len() > 8192
                || !matches!(
                    url.scheme(),
                    "http" | "https" | "hls+http" | "hls+https" | "dash+http" | "dash+https"
                )
                || !url.username().is_empty()
                || url.password().is_some()
                || url.host_str().is_none()
            {
                return Err("invalid_url");
            }
            if capture.filename.as_ref().is_some_and(|name| {
                name.is_empty()
                    || name.len() > 200
                    || name.contains(['/', '\\'])
                    || name.chars().any(char::is_control)
            }) {
                return Err("invalid_filename");
            }
            if capture.sha256.as_ref().is_some_and(|hash| {
                hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit())
            }) {
                return Err("invalid_hash");
            }
            validate_headers(&capture.headers)?;
        }
        if let Operation::Video(video) = &self.operation {
            let url = url::Url::parse(&video.url).map_err(|_| "invalid_url")?;
            if video.url.len() > 8192
                || !matches!(url.scheme(), "http" | "https")
                || !url.username().is_empty()
                || url.password().is_some()
                || url.host_str().is_none()
                || (video.height != 0 && !(100..=4320).contains(&video.height))
            {
                return Err("invalid_url");
            }
            if video
                .title
                .as_ref()
                .is_some_and(|title| title.len() > 1000 || title.chars().any(char::is_control))
            {
                return Err("invalid_filename");
            }
        }
        if let Operation::Torrent(torrent) = &self.operation {
            match (&torrent.magnet, &torrent.metainfo_url) {
                (Some(magnet), None) => {
                    let url = url::Url::parse(magnet).map_err(|_| "invalid_torrent")?;
                    if magnet.len() > 8192
                        || url.scheme() != "magnet"
                        || url.host_str().is_some()
                        || !url.username().is_empty()
                        || url.password().is_some()
                        || !url.query_pairs().any(|(key, value)| {
                            key == "xt" && value.to_ascii_lowercase().starts_with("urn:btih:")
                        })
                    {
                        return Err("invalid_torrent");
                    }
                }
                (None, Some(source)) => {
                    let url = url::Url::parse(source).map_err(|_| "invalid_torrent")?;
                    if source.len() > 8192
                        || !matches!(url.scheme(), "http" | "https")
                        || !url.username().is_empty()
                        || url.password().is_some()
                        || url.host_str().is_none()
                    {
                        return Err("invalid_torrent");
                    }
                    validate_headers(&torrent.headers)?;
                }
                _ => return Err("invalid_torrent"),
            }
        }
        Ok(())
    }
}

/// Only explicit origin-scoped browser session headers are supported. Restrict
/// this allowlist deliberately rather than forwarding arbitrary browser headers.
pub fn validate_headers(headers: &[(String, String)]) -> Result<(), &'static str> {
    if headers.len() > 16
        || headers
            .iter()
            .map(|(n, v)| n.len() + v.len())
            .sum::<usize>()
            > 32768
    {
        return Err("invalid_headers");
    }
    let mut names = std::collections::HashSet::new();
    for (name, value) in headers {
        let name = name.to_ascii_lowercase();
        if !matches!(
            name.as_str(),
            "cookie" | "authorization" | "referer" | "user-agent" | "accept"
        ) || !names.insert(name)
            || value.len() > 16384
            || !value.is_ascii()
            || value.bytes().any(|b| b < 32 || b == 127)
        {
            return Err("invalid_headers");
        }
    }
    Ok(())
}
