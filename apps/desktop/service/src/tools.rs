//! Helper programs for site videos: yt-dlp, the Deno runtime it needs, and
//! ffmpeg. The Windows x64 app ships them in `video-tools` beside its executable
//! (packaging/video-tools.mjs). A newer yt-dlp, or a program that is missing
//! after all, is fetched from its publisher over HTTPS into the profile and must
//! match the publisher's SHA-256 before it is unpacked. Other platforms use the
//! programs installed on PATH.
use futures::StreamExt;
use okytes_core::{desktop::VideoTools, error::EngineResult};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::io::AsyncWriteExt;

const MAX_ARCHIVE: u64 = 400 * 1024 * 1024;
const DAY: u64 = 24 * 3600;

struct Source {
    name: &'static str,
    program: &'static str,
    archive: &'static str,
    checksums: &'static str,
    /// Name of the archive in a multi-file checksum list.
    listed: Option<&'static str>,
    /// Extra `tar` arguments that select files inside the archive.
    select: &'static [&'static str],
    /// Rounded download size, shown before the user agrees.
    size: u64,
}
const YT_DLP: Source = Source {
    name: "yt-dlp",
    program: "yt-dlp",
    archive: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_win.zip",
    checksums: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS",
    listed: Some("yt-dlp_win.zip"),
    select: &[],
    size: 24_000_000,
};
const DENO: Source = Source {
    name: "Deno",
    program: "deno",
    archive: "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip",
    checksums: "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip.sha256sum",
    listed: None,
    select: &[],
    size: 44_000_000,
};
const FFMPEG: Source = Source {
    name: "FFmpeg",
    program: "ffmpeg",
    archive: "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
    checksums: "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256",
    listed: None,
    select: &[
        "--strip-components",
        "2",
        "*/bin/ffmpeg.exe",
        "*/bin/ffprobe.exe",
    ],
    size: 119_000_000,
};
const SOURCES: [&Source; 3] = [&YT_DLP, &DENO, &FFMPEG];

/// Programs ready to run together.
pub struct Programs {
    pub yt_dlp: PathBuf,
    pub deno: PathBuf,
    pub ffmpeg: PathBuf,
}

/// Which verified archive of each program is in use.
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
struct Installed {
    yt_dlp: Option<String>,
    deno: Option<String>,
    ffmpeg: Option<String>,
    checked_at: u64,
}
impl Installed {
    fn slot(&mut self, source: &Source) -> &mut Option<String> {
        match source.program {
            "yt-dlp" => &mut self.yt_dlp,
            "deno" => &mut self.deno,
            _ => &mut self.ffmpeg,
        }
    }
}

pub struct Tools {
    directory: PathBuf,
    client: reqwest::Client,
    busy: AtomicBool,
    received: AtomicU64,
    expected: AtomicU64,
    failure: Mutex<Option<String>>,
    /// Held for reading while a download runs, so an update never replaces
    /// files under it.
    pub in_use: tokio::sync::RwLock<()>,
}

struct Busy<'a>(&'a AtomicBool);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs())
}
fn executable(name: &str) -> String {
    format!("{name}{}", std::env::consts::EXE_SUFFIX)
}
fn on_path(name: &str) -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|directory| directory.join(executable(name)))
        .find(|path| path.is_file())
}
fn read(directory: &Path) -> Installed {
    std::fs::read(directory.join("tools.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}
/// Programs shipped with the app.
fn bundle() -> Option<PathBuf> {
    let directory = std::env::current_exe().ok()?.parent()?.join("video-tools");
    (Tools::managed() && directory.is_dir()).then_some(directory)
}
fn bundled(source: &Source) -> Option<PathBuf> {
    let path = bundle()?
        .join(source.program)
        .join(executable(source.program));
    path.is_file().then_some(path)
}
/// The FFmpeg to run: the user's choice, else the shipped one, else PATH.
pub fn ffmpeg() -> Option<PathBuf> {
    std::env::var_os("OKYTES_FFMPEG")
        .map(PathBuf::from)
        .or_else(|| bundled(&FFMPEG))
        .or_else(|| on_path("ffmpeg"))
}
/// The publisher's hash for `listed`, or the only hash in the document.
fn published_hash(text: &str, listed: Option<&str>) -> Option<String> {
    let hash = |word: &&str| word.len() == 64 && word.bytes().all(|b| b.is_ascii_hexdigit());
    text.lines()
        .filter(|line| {
            listed.is_none_or(|name| {
                line.split_whitespace()
                    .any(|word| word.trim_start_matches('*') == name)
            })
        })
        .find_map(|line| line.split_whitespace().find(hash))
        .map(str::to_ascii_lowercase)
}

impl Tools {
    pub fn new(directory: PathBuf) -> EngineResult<Self> {
        Ok(Self {
            directory,
            client: reqwest::Client::builder()
                .https_only(true)
                .connect_timeout(Duration::from_secs(15))
                .read_timeout(Duration::from_secs(60))
                .build()
                .map_err(|error| crate::invalid(error.to_string()))?,
            busy: AtomicBool::new(false),
            received: AtomicU64::new(0),
            expected: AtomicU64::new(0),
            failure: Mutex::new(None),
            in_use: tokio::sync::RwLock::new(()),
        })
    }
    /// Okytes can fetch the programs itself only where publishers offer the
    /// matching archives.
    fn managed() -> bool {
        cfg!(all(windows, target_arch = "x86_64"))
    }
    fn installed(&self) -> Installed {
        read(&self.directory)
    }
    fn save(&self, installed: &Installed) -> Result<(), String> {
        let text = serde_json::to_vec(installed).map_err(|e| e.to_string())?;
        let next = self.directory.join("tools.json.new");
        std::fs::create_dir_all(&self.directory)
            .and_then(|()| std::fs::write(&next, text))
            .and_then(|()| std::fs::rename(&next, self.directory.join("tools.json")))
            .map_err(|e| e.to_string())
    }
    fn home(&self, source: &Source, hash: &str) -> PathBuf {
        let short: String = hash.chars().take(16).collect();
        self.directory.join(source.program).join(short)
    }
    fn locate(&self, source: &Source) -> Option<PathBuf> {
        if source.program == "ffmpeg" {
            // Audio-only files need ffprobe from the same folder too.
            if let Some(path) = ffmpeg().filter(|path| {
                path.is_file() && path.with_file_name(executable("ffprobe")).is_file()
            }) {
                return Some(path);
            }
        }
        if !Self::managed() {
            return on_path(source.program);
        }
        self.fetched(source).or_else(|| bundled(source))
    }
    fn fetched(&self, source: &Source) -> Option<PathBuf> {
        let hash = self.installed().slot(source).clone()?;
        let path = self.home(source, &hash).join(executable(source.program));
        path.is_file().then_some(path)
    }
    pub fn programs(&self) -> Option<Programs> {
        Some(Programs {
            yt_dlp: self.locate(&YT_DLP)?,
            deno: self.locate(&DENO)?,
            ffmpeg: self.locate(&FFMPEG)?,
        })
    }
    pub fn status(&self) -> VideoTools {
        let missing: Vec<_> = SOURCES
            .into_iter()
            .filter(|source| self.locate(source).is_none())
            .collect();
        VideoTools {
            missing: missing.iter().map(|source| source.name.into()).collect(),
            can_install: Self::managed(),
            size: missing.iter().map(|source| source.size).sum::<u64>() as f64,
            installing: self.busy.load(Ordering::Acquire),
            received: self.received.load(Ordering::Relaxed) as f64,
            total: self.expected.load(Ordering::Relaxed) as f64,
            error: self.failure.lock().ok().and_then(|value| value.clone()),
        }
    }
    /// Fetch whatever is missing. Only called after the user agreed.
    pub async fn install(&self) -> Result<(), String> {
        if !Self::managed() {
            return Err(
                "Install yt-dlp, Deno and FFmpeg with your package manager, then try again.".into(),
            );
        }
        if self.busy.swap(true, Ordering::AcqRel) {
            return Err("The video tools are already being downloaded.".into());
        }
        let _busy = Busy(&self.busy);
        let missing: Vec<_> = SOURCES
            .into_iter()
            .filter(|source| self.locate(source).is_none())
            .collect();
        self.received.store(0, Ordering::Relaxed);
        self.expected.store(
            missing.iter().map(|source| source.size).sum(),
            Ordering::Relaxed,
        );
        if let Ok(mut failure) = self.failure.lock() {
            *failure = None;
        }
        let results =
            futures::future::join_all(missing.iter().map(|source| self.fetch(source))).await;
        let mut installed = self.installed();
        let mut outcome = Ok(());
        for (source, result) in missing.iter().zip(results) {
            match result {
                Ok(hash) => *installed.slot(source) = Some(hash),
                Err(error) => outcome = Err(format!("{}: {error}", source.name)),
            }
        }
        installed.checked_at = now();
        let outcome = self.save(&installed).and(outcome);
        if let (Err(error), Ok(mut failure)) = (&outcome, self.failure.lock()) {
            *failure = Some(error.clone());
        }
        outcome
    }
    /// Sites change often and yt-dlp follows them, so a newer release replaces
    /// the old one. True when the program changed.
    pub async fn update(&self, minimum_age: Duration) -> bool {
        let mut installed = self.installed();
        let current = if self.fetched(&YT_DLP).is_some() {
            installed.yt_dlp.clone()
        } else {
            bundled(&YT_DLP)
                .and_then(|_| bundle())
                .and_then(|directory| read(&directory).yt_dlp)
        };
        if !Self::managed()
            || current.is_none()
            || now().saturating_sub(installed.checked_at) < minimum_age.as_secs()
        {
            return false;
        }
        let Ok(_exclusive) = self.in_use.try_write() else {
            return false;
        };
        let changed = match self.hash(&YT_DLP).await {
            Ok(latest) if current.as_deref() != Some(latest.as_str()) => {
                match self.fetch(&YT_DLP).await {
                    Ok(hash) => {
                        let old = installed.yt_dlp.replace(hash);
                        if let Some(old) = old {
                            let _ = std::fs::remove_dir_all(self.home(&YT_DLP, &old));
                        }
                        true
                    }
                    Err(error) => {
                        tracing::warn!(%error, "yt-dlp could not be updated");
                        return false;
                    }
                }
            }
            Ok(_) => false,
            Err(error) => {
                tracing::debug!(%error, "yt-dlp release could not be checked");
                return false;
            }
        };
        installed.checked_at = now();
        self.save(&installed).is_ok() && changed
    }
    pub async fn update_daily(&self) {
        self.update(Duration::from_secs(DAY)).await;
    }
    async fn hash(&self, source: &Source) -> Result<String, String> {
        let response = self
            .client
            .get(source.checksums)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|e| e.to_string())?;
        if response.content_length().is_some_and(|n| n > 1024 * 1024) {
            return Err("the checksum list is too large".into());
        }
        let text = response.text().await.map_err(|e| e.to_string())?;
        published_hash(&text, source.listed)
            .ok_or_else(|| "the publisher's checksum was not found".into())
    }
    async fn fetch(&self, source: &Source) -> Result<String, String> {
        let expected = self.hash(source).await?;
        let home = self.home(source, &expected);
        let work = self
            .directory
            .join(format!("{}-{}", source.program, uuid::Uuid::new_v4()));
        let unpacked = work.join("files");
        tokio::fs::create_dir_all(&unpacked)
            .await
            .map_err(|e| e.to_string())?;
        let result = async {
            let archive = work.join("archive.zip");
            self.download(source, &archive, &expected).await?;
            unpack(&archive, &unpacked, source.select).await?;
            if !unpacked.join(executable(source.program)).is_file() {
                return Err("the archive has an unexpected layout".to_owned());
            }
            if let Some(parent) = home.parent() {
                tokio::fs::create_dir_all(parent)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            if home.exists() {
                tokio::fs::remove_dir_all(&home)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            tokio::fs::rename(&unpacked, &home)
                .await
                .map_err(|e| e.to_string())
        }
        .await;
        let _ = tokio::fs::remove_dir_all(&work).await;
        result.map(|()| expected)
    }
    async fn download(&self, source: &Source, path: &Path, expected: &str) -> Result<(), String> {
        let response = self
            .client
            .get(source.archive)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|e| e.to_string())?;
        let mut file = tokio::fs::File::create(path)
            .await
            .map_err(|e| e.to_string())?;
        let mut body = response.bytes_stream();
        let mut digest = Sha256::new();
        let mut size = 0u64;
        while let Some(chunk) = body.next().await {
            let chunk = chunk.map_err(|e| e.to_string())?;
            size += chunk.len() as u64;
            if size > MAX_ARCHIVE {
                return Err("the archive is larger than expected".into());
            }
            self.received
                .fetch_add(chunk.len() as u64, Ordering::Relaxed);
            digest.update(&chunk);
            file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        }
        file.sync_all().await.map_err(|e| e.to_string())?;
        if format!("{:x}", digest.finalize()) != expected {
            return Err(
                "the file does not match the publisher's checksum, so it was discarded".into(),
            );
        }
        Ok(())
    }
}

/// Windows includes a tar that reads ZIP files.
async fn unpack(archive: &Path, into: &Path, select: &[&str]) -> Result<(), String> {
    let system = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let output = crate::video::quiet(&PathBuf::from(system).join("System32").join("tar.exe"))
        .arg("-xf")
        .arg(archive)
        .arg("-C")
        .arg(into)
        .args(select)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        Err("the archive could not be unpacked".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checksums_are_read_from_every_publisher_format() {
        let (a, b) = ("a".repeat(64), "B".repeat(64));
        let list = format!("{a}  yt-dlp.exe\n{b}  yt-dlp_win.zip\n");
        assert_eq!(
            published_hash(&list, Some("yt-dlp_win.zip")),
            Some("b".repeat(64))
        );
        assert_eq!(published_hash(&list, Some("missing.zip")), None);
        let powershell = format!("\nAlgorithm : SHA256\nHash      : {b}\nPath : C:\\x.zip\n");
        assert_eq!(published_hash(&powershell, None), Some("b".repeat(64)));
        assert_eq!(published_hash(&a, None), Some(a.clone()));
        assert_eq!(published_hash("not a hash", None), None);
    }
}
