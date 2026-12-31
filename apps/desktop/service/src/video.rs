//! YouTube downloads as ordinary queue entries. yt-dlp fetches the separate
//! video and audio streams into a private folder and ffmpeg joins them; the
//! finished file is then moved into place. Partial streams survive a pause or
//! restart, and yt-dlp continues them. No browser cookies are used.
use crate::tools::{Programs, Tools};
use chrono::Utc;
use okytes_core::{
    engine::sanitize,
    error::{EngineError, EngineResult},
    service::EngineEvent,
    state::JobState,
    store::JobStore,
    types::{ConflictStrategy, JobId, JobRecord, RemoteIdentity},
};
use okytes_persistence::SqliteStore;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, BufReader},
    sync::broadcast,
};
use url::Url;

pub const PROTOCOL: &str = "video";
/// The desktop offers to fetch the tools when a job stops with this message.
const TOOLS_NEEDED: &str = "Video tools are needed for this download.";
const DEFAULT_HEIGHT: u32 = 1080;

use crate::invalid;

/// One video and the wanted quality; height zero means audio only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Video {
    pub id: String,
    pub height: u32,
}
impl Video {
    /// Recognize a link to a single YouTube video. A `#720p` or `#audio`
    /// fragment selects the quality.
    pub fn parse(url: &Url) -> Option<Self> {
        if !matches!(url.scheme(), "http" | "https") {
            return None;
        }
        let host = url.host_str()?;
        let mut path = url.path_segments()?;
        let id = if host == "youtu.be" {
            path.next()?.to_owned()
        } else if [
            "youtube.com",
            "www.youtube.com",
            "m.youtube.com",
            "music.youtube.com",
        ]
        .contains(&host)
        {
            match path.next()? {
                "watch" => url
                    .query_pairs()
                    .find(|(key, _)| key == "v")
                    .map(|(_, value)| value.into_owned())?,
                "shorts" | "live" | "embed" => path.next()?.to_owned(),
                _ => return None,
            }
        } else {
            return None;
        };
        if id.len() != 11
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return None;
        }
        let height = match url.fragment() {
            Some("audio") => 0,
            Some(quality) => quality
                .strip_suffix('p')
                .and_then(|height| height.parse().ok())
                .filter(|height| (100..=4320).contains(height))
                .unwrap_or(DEFAULT_HEIGHT),
            None => DEFAULT_HEIGHT,
        };
        Some(Self { id, height })
    }
    pub fn with_height(mut self, height: u32) -> Self {
        self.height = height;
        self
    }
    /// One canonical link per video and quality, so duplicates are found.
    pub fn url(&self) -> EngineResult<Url> {
        let quality = if self.height == 0 {
            "audio".into()
        } else {
            format!("{}p", self.height)
        };
        Url::parse(&format!(
            "https://www.youtube.com/watch?v={}#{quality}",
            self.id
        ))
        .map_err(|_| invalid("invalid video link"))
    }
    fn extension(&self) -> &'static str {
        if self.height == 0 {
            "m4a"
        } else {
            "mp4"
        }
    }
    pub fn folder(&self) -> &'static str {
        if self.height == 0 {
            "Music"
        } else {
            "Video"
        }
    }
}

/// A helper process without a console window, stopped with its owner.
pub fn quiet(program: &Path) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(program);
    command.stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    command
}

/// Programs often reject the `\\?\` form that canonical Windows paths have.
fn plain(path: &Path) -> PathBuf {
    match path.to_string_lossy().strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC") => PathBuf::from(rest),
        _ => path.to_owned(),
    }
}

fn free(path: PathBuf) -> EngineResult<PathBuf> {
    if !path.exists() {
        return Ok(path);
    }
    let part =
        |value: Option<&std::ffi::OsStr>| value.unwrap_or_default().to_string_lossy().into_owned();
    let (stem, extension) = (part(path.file_stem()), part(path.extension()));
    (1..=9999)
        .map(|n| path.with_file_name(format!("{stem} ({n}).{extension}")))
        .find(|candidate| !candidate.exists())
        .ok_or_else(|| invalid("too many conflicting filenames"))
}

/// What one line of yt-dlp output says.
#[derive(Debug, PartialEq)]
enum Line {
    Info {
        total: u64,
        title: String,
    },
    Progress {
        stream: String,
        bytes: u64,
        total: u64,
    },
    Finished(String),
}
fn number(text: &str) -> u64 {
    text.parse::<f64>().map_or(0, |value| value.max(0.0) as u64)
}
fn parse(line: &str) -> Option<Line> {
    let (kind, rest) = line.trim_end().split_once(' ')?;
    match kind {
        "OKI" => {
            let (total, title) = rest.split_once(' ')?;
            Some(Line::Info {
                total: number(total),
                title: title.to_owned(),
            })
        }
        "OKP" => {
            let mut words = rest.split(' ');
            Some(Line::Progress {
                stream: words.next()?.to_owned(),
                bytes: number(words.next()?),
                total: number(words.next()?),
            })
        }
        "OKF" => Some(Line::Finished(rest.to_owned())),
        _ => None,
    }
}

/// Bytes across the separately fetched streams.
#[derive(Default)]
struct Meter {
    announced: u64,
    stream: String,
    before: u64,
    current: u64,
    stream_total: u64,
}
impl Meter {
    fn update(&mut self, stream: String, bytes: u64, total: u64) -> (u64, u64) {
        if stream != self.stream {
            self.before += self.current;
            self.stream = stream;
        }
        self.current = bytes;
        self.stream_total = total;
        let done = self.before + bytes;
        (
            done,
            self.announced
                .max(self.before + self.stream_total)
                .max(done),
        )
    }
}

async fn lines(stream: impl AsyncRead + Unpin, sender: tokio::sync::mpsc::Sender<String>) {
    let mut reader = BufReader::new(stream);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let line = String::from_utf8_lossy(&buffer).trim_end().to_owned();
                if sender.send(line).await.is_err() {
                    break;
                }
            }
        }
    }
}

enum Outcome {
    /// Path of the assembled file.
    Finished(PathBuf),
    /// Paused or cancelled by the user.
    Stopped,
}

pub struct Videos {
    store: Arc<SqliteStore>,
    events: broadcast::Sender<EngineEvent>,
    pub tools: Tools,
}

impl Videos {
    pub fn new(
        store: Arc<SqliteStore>,
        events: broadcast::Sender<EngineEvent>,
        tools: PathBuf,
    ) -> EngineResult<Self> {
        Ok(Self {
            store,
            events,
            tools: Tools::new(tools)?,
        })
    }
    /// Queue a video. The page title replaces a provisional name once known.
    pub async fn add(
        &self,
        video: &Video,
        directory: &Path,
        title: Option<&str>,
        capture_id: Option<JobId>,
        priority: i32,
    ) -> EngineResult<JobId> {
        if directory.to_string_lossy().len() > 4096 || !directory.is_absolute() {
            return Err(invalid("choose an absolute destination directory"));
        }
        tokio::fs::create_dir_all(directory)
            .await
            .map_err(|e| invalid(format!("cannot create destination: {e}")))?;
        let directory = tokio::fs::canonicalize(directory)
            .await
            .map_err(|e| invalid(format!("cannot open destination: {e}")))?;
        let id = capture_id.unwrap_or_else(JobId::new_v4);
        let title = title
            .filter(|title| !title.trim().is_empty())
            .map_or_else(|| format!("YouTube video {}", video.id), str::to_owned);
        let now = Utc::now();
        let job = JobRecord {
            protocol: PROTOCOL.into(),
            capture_id,
            requires_session: false,
            use_server_filename: true,
            verified_sha256: None,
            id,
            url: video.url()?,
            output_path: free(directory.join(named(&title, video.extension())))?,
            partial_path: directory.join(format!(".{id}.okytes.part")),
            total_size: None,
            remote_identity: RemoteIdentity::empty(),
            state: JobState::Queued,
            expected_hash: None,
            conflict_strategy: ConflictStrategy::Rename,
            headers: vec![],
            priority,
            bytes_downloaded: 0,
            created_at: now,
            updated_at: now,
            retry_count: 0,
            error_message: None,
        };
        self.store.save_job(&job).await?;
        Ok(id)
    }
    async fn record(&self, id: JobId) -> EngineResult<JobRecord> {
        self.store
            .load_job(id)
            .await?
            .ok_or(EngineError::JobNotFound(id))
    }
    async fn transition(&self, id: JobId, state: JobState) -> EngineResult<JobRecord> {
        let old = self.record(id).await?.state;
        let job = self.store.transition_job(id, state).await?;
        let _ = self.events.send(EngineEvent::JobStateChanged {
            job_id: id,
            old_state: old,
            new_state: state,
        });
        Ok(job)
    }
    /// Run a queued or interrupted job. `limit` is bytes per second.
    pub async fn execute(&self, id: JobId, limit: Option<u64>) -> EngineResult<()> {
        let job = self.record(id).await?;
        if job.state.is_terminal() || job.state == JobState::Paused {
            return Ok(());
        }
        if job.state.is_active() {
            // The app stopped after moving the file but before recording it.
            if job.state == JobState::Verifying
                && !job.partial_path.exists()
                && job.total_size.is_some()
                && std::fs::metadata(&job.output_path).map(|m| m.len()).ok() == job.total_size
            {
                return self.complete(id).await;
            }
            self.transition(id, JobState::Queued).await?;
        }
        self.transition(id, JobState::Probing).await?;
        let mut result = self.attempt(id, limit).await;
        if result.is_err()
            && self.tools.programs().is_some()
            && self.tools.update(Duration::from_secs(3600)).await
            && self.record(id).await?.state.is_active()
        {
            result = self.attempt(id, limit).await;
        }
        let result = match result {
            Ok(Outcome::Finished(file)) => self.publish(id, &file).await,
            Ok(Outcome::Stopped) => Ok(()),
            Err(error) => Err(error),
        };
        if let Err(error) = &result {
            if self.record(id).await?.state.is_active() {
                let error = match error {
                    EngineError::Config(message) => message.clone(),
                    other => other.to_string(),
                };
                self.store
                    .record_diagnostic(id, Some(error.clone()), false)
                    .await?;
                self.transition(id, JobState::Failed).await?;
                let _ = self
                    .events
                    .send(EngineEvent::JobFailed { job_id: id, error });
            }
        }
        result
    }
    async fn attempt(&self, id: JobId, limit: Option<u64>) -> EngineResult<Outcome> {
        self.tools.update_daily().await;
        let _in_use = self.tools.in_use.read().await;
        let programs = self.tools.programs().ok_or_else(|| invalid(TOOLS_NEEDED))?;
        let job = self.record(id).await?;
        let video = Video::parse(&job.url).ok_or_else(|| invalid("invalid video link"))?;
        tokio::fs::create_dir_all(&job.partial_path)
            .await
            .map_err(|e| invalid(format!("cannot create partial folder: {e}")))?;
        let mut child = command(&programs, &video, limit)?
            .current_dir(plain(&job.partial_path))
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| invalid(format!("yt-dlp could not start: {e}")))?;
        let (out, mut output) = tokio::sync::mpsc::channel(64);
        let (err, mut errors) = tokio::sync::mpsc::channel(64);
        if let Some(stream) = child.stdout.take() {
            tokio::spawn(lines(stream, out));
        }
        if let Some(stream) = child.stderr.take() {
            tokio::spawn(lines(stream, err));
        }
        let mut poll = tokio::time::interval(Duration::from_millis(200));
        let mut meter = Meter::default();
        let mut pending = None;
        let mut finished = None;
        let mut failure = None;
        let (mut reading, mut listening) = (true, true);
        while reading || listening {
            tokio::select! {
                line = output.recv(), if reading => match line.as_deref().map(parse) {
                    None => reading = false,
                    Some(Some(Line::Info { total, title })) => {
                        meter.announced = total;
                        self.describe(id, &video, &title, total).await?;
                    }
                    Some(Some(Line::Progress { stream, bytes, total })) => {
                        pending = Some(meter.update(stream, bytes, total));
                    }
                    Some(Some(Line::Finished(path))) => finished = Some(path),
                    Some(None) => {}
                },
                line = errors.recv(), if listening => match line {
                    None => listening = false,
                    Some(line) => if let Some(error) = line.strip_prefix("ERROR:") {
                        failure = Some(error.trim().chars().take(400).collect::<String>());
                    },
                },
                _ = poll.tick() => {
                    let state = self.record(id).await?.state;
                    if !state.is_active() {
                        let _ = child.start_kill();
                        let _ = child.wait().await;
                        return Ok(Outcome::Stopped);
                    }
                    if let Some((bytes, total)) = pending.take() {
                        if state == JobState::Probing {
                            self.transition(id, JobState::Downloading).await?;
                        }
                        self.progress(id, bytes, total).await;
                    }
                }
            }
        }
        let status = child
            .wait()
            .await
            .map_err(|e| invalid(format!("yt-dlp stopped: {e}")))?;
        if !self.record(id).await?.state.is_active() {
            return Ok(Outcome::Stopped);
        }
        match finished {
            Some(name) if status.success() => {
                let file = job.partial_path.join(
                    Path::new(&name)
                        .file_name()
                        .ok_or_else(|| invalid("yt-dlp reported no file"))?,
                );
                Ok(Outcome::Finished(file))
            }
            _ => Err(invalid(
                failure.unwrap_or_else(|| "yt-dlp stopped without a file".into()),
            )),
        }
    }
    /// Losing a race with a pause only skips one progress update.
    async fn progress(&self, id: JobId, bytes: u64, total: u64) {
        if let Ok(mut job) = self.record(id).await {
            job.bytes_downloaded = bytes;
            job.total_size = Some(total);
            job.updated_at = Utc::now();
            let _ = self.store.save_job(&job).await;
        }
    }
    async fn describe(
        &self,
        id: JobId,
        video: &Video,
        title: &str,
        total: u64,
    ) -> EngineResult<()> {
        let mut job = self.record(id).await?;
        if total > 0 {
            job.total_size = Some(total);
        }
        let name = named(title, video.extension());
        if job.use_server_filename && job.output_path.file_name() != Some(name.as_ref()) {
            job.output_path = free(job.output_path.with_file_name(name))?;
        }
        job.use_server_filename = false;
        let _ = self.store.save_job(&job).await;
        Ok(())
    }
    async fn publish(&self, id: JobId, file: &Path) -> EngineResult<()> {
        let size = tokio::fs::metadata(file)
            .await
            .map_err(|e| invalid(format!("the finished file is missing: {e}")))?
            .len();
        if self.record(id).await?.state == JobState::Probing {
            self.transition(id, JobState::Downloading).await?;
        }
        self.transition(id, JobState::Verifying).await?;
        let mut job = self.record(id).await?;
        job.output_path = free(job.output_path.clone())?;
        job.bytes_downloaded = size;
        job.total_size = Some(size);
        self.store.save_job(&job).await?;
        tokio::fs::rename(file, &job.output_path)
            .await
            .map_err(|e| invalid(format!("cannot move the finished file: {e}")))?;
        if let Err(error) = tokio::fs::remove_dir_all(&job.partial_path).await {
            tracing::warn!(%error, "partial video folder could not be removed");
        }
        self.complete(id).await
    }
    async fn complete(&self, id: JobId) -> EngineResult<()> {
        self.transition(id, JobState::Completed).await?;
        let _ = self.events.send(EngineEvent::JobCompleted { job_id: id });
        Ok(())
    }
}

fn named(title: &str, extension: &str) -> String {
    // Leaves room for a numbered suffix within common 255-byte limits.
    let mut title: String = title.chars().take(150).collect();
    while title.len() > 200 {
        title.pop();
    }
    sanitize(&format!(
        "{}.{extension}",
        title.trim().trim_end_matches('.')
    ))
}

fn command(
    programs: &Programs,
    video: &Video,
    limit: Option<u64>,
) -> EngineResult<tokio::process::Command> {
    let mut command = quiet(&programs.yt_dlp);
    let mut runtime = std::ffi::OsString::from("deno:");
    runtime.push(&programs.deno);
    command
        // The user's own yt-dlp settings could move or rename the output.
        .args(["--ignore-config", "--no-playlist", "--no-mtime", "--newline"])
        .args(["--color", "never", "--encoding", "utf-8"])
        .args(["--concurrent-fragments", "4", "--no-simulate", "--progress"])
        .args(["--print", "before_dl:OKI %(filesize,filesize_approx|0)s %(title)s"])
        .args(["--print", "after_move:OKF %(filepath)s"])
        .args([
            "--progress-template",
            "download:OKP %(info.format_id)s %(progress.downloaded_bytes)s %(progress.total_bytes,progress.total_bytes_estimate|0)s",
        ])
        .args(["--output", "media.%(ext)s"])
        .arg("--js-runtimes")
        .arg(runtime)
        .arg("--ffmpeg-location")
        .arg(programs.ffmpeg.parent().unwrap_or(&programs.ffmpeg));
    if let Some(limit) = limit {
        command.args(["--limit-rate", &limit.max(1).to_string()]);
    }
    if video.height == 0 {
        command
            .args(["--format", "ba[ext=m4a]/ba", "--format-sort", "channels:2"])
            .args(["--extract-audio", "--audio-format", "m4a"]);
    } else {
        // The best quality up to the wanted height, in formats every player
        // opens where the site offers them.
        command
            .args(["--format", "bv*+ba/b", "--format-sort"])
            .arg(format!(
                "res:{},vcodec:h264,acodec:aac,channels:2",
                video.height
            ))
            .args(["--merge-output-format", "mp4", "--remux-video", "mp4"]);
    }
    let mut url = video.url()?;
    url.set_fragment(None);
    command.arg("--").arg(url.as_str());
    Ok(command)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn video(url: &str) -> Option<Video> {
        Video::parse(&Url::parse(url).unwrap())
    }
    #[test]
    fn single_video_links_share_one_form_and_other_pages_are_left_alone() {
        for link in [
            "https://www.youtube.com/watch?list=PL1&v=aqz-KE-bpKQ&t=3s",
            "https://youtu.be/aqz-KE-bpKQ?si=x",
            "https://m.youtube.com/shorts/aqz-KE-bpKQ",
        ] {
            assert_eq!(
                video(link).unwrap().url().unwrap().as_str(),
                "https://www.youtube.com/watch?v=aqz-KE-bpKQ#1080p"
            );
        }
        assert_eq!(
            video("https://youtu.be/aqz-KE-bpKQ#720p").unwrap().height,
            720
        );
        assert_eq!(
            video("https://youtu.be/aqz-KE-bpKQ#audio").unwrap().height,
            0
        );
        for link in [
            "https://www.youtube.com/",
            "https://www.youtube.com/playlist?list=PL1",
            "https://www.youtube.com/watch?v=--exec",
            "https://youtube.com.example.test/watch?v=aqz-KE-bpKQ",
            "ftp://youtu.be/aqz-KE-bpKQ",
        ] {
            assert_eq!(video(link), None, "{link}");
        }
    }
    #[test]
    fn progress_adds_the_video_and_audio_streams() {
        assert_eq!(
            parse("OKI 300 A title: with words"),
            Some(Line::Info {
                total: 300,
                title: "A title: with words".into()
            })
        );
        assert_eq!(parse("[Merger] Merging formats"), None);
        let mut meter = Meter {
            announced: 300,
            ..Default::default()
        };
        assert_eq!(meter.update("137".into(), 100, 200), (100, 300));
        assert_eq!(meter.update("137".into(), 200, 200), (200, 300));
        assert_eq!(meter.update("140".into(), 50, 100), (250, 300));
        assert_eq!(meter.update("140".into(), 120, 120), (320, 320));
    }
    #[test]
    fn titles_become_safe_names_that_keep_their_extension() {
        assert_eq!(named("What? A/B: test...", "mp4"), "What_ A_B_ test.mp4");
        assert!(named(&"ব".repeat(400), "m4a").ends_with(".m4a"));
    }
}
