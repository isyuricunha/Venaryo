//! Downloads the page hands over. Each runs on its own thread, resumes from
//! what is already on disk, and the queue outlives the app.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use ureq::ResponseExt;

use crate::bridge::{DownloadJob, DownloadStatus, FileKind, Outbound};
use crate::playback::{is_header_name, is_header_value};

const PROGRESS_EVERY: Duration = Duration::from_millis(500);
/// Do not expire a healthy large transfer. Bound only a silent read or opening.
const READ_LIMIT: Duration = Duration::from_secs(20);
const RETRY_SECONDS: &[u64] = &[2, 5];
const MAX_REDIRECTS: usize = 10;
const MAX_CONCURRENT: u32 = 4;
/// How long a torrent may take to find its details and verify its first piece, or a usenet
/// release to import.
const HOLD_WAIT: Duration = Duration::from_secs(120);
const EXTENSIONS: &[&str] = &[
    "mkv", "mp4", "m4v", "avi", "mov", "webm", "ts", "m2ts", "wmv", "flv", "mpg", "mpeg", "ogv",
    "3gp", "srt", "vtt", "ass", "ssa", "sub", "sup", "idx", "ttml", "jpg", "jpeg", "png", "webp",
    "avif", "json",
];
const RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum State {
    Queued,
    Downloading,
    Paused,
    Failed,
    Done,
}

impl State {
    fn name(self) -> &'static str {
        match self {
            State::Queued => "queued",
            State::Downloading => "downloading",
            State::Paused => "paused",
            State::Failed => "failed",
            State::Done => "done",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Job {
    #[serde(flatten)]
    spec: DownloadJob,
    /// Where it was saved, as the folder for new downloads can change.
    folder: PathBuf,
    state: State,
    bytes: u64,
    total: Option<u64>,
    error: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
struct Saved {
    folder: Option<PathBuf>,
    concurrent: Option<u32>,
    jobs: Vec<Job>,
}

pub enum Command {
    Add(Vec<DownloadJob>),
    Pause(String),
    Resume(String),
    Retry(String),
    Remove { id: String, files: bool },
    List,
    SetFolder(PathBuf),
    SetConcurrent(u32),
}

enum Failure {
    Stopped,
    Error(String),
}

enum Event {
    Command(Command),
    Progress {
        id: String,
        bytes: u64,
        total: Option<u64>,
    },
    Finished {
        id: String,
        result: Result<(), Failure>,
    },
}

/// What playback and the file manager need, readable without the queue's thread.
#[derive(Default)]
struct Shared {
    folder: PathBuf,
    jobs: HashMap<String, Placed>,
}

#[derive(Default)]
struct Placed {
    done: bool,
    video: Option<PathBuf>,
    subtitles: Vec<PathBuf>,
}

pub struct Downloads {
    events: Sender<Event>,
    shared: Arc<Mutex<Shared>>,
}

impl Downloads {
    /// `emit` is called on the queue's own thread.
    pub fn start(
        state_file: PathBuf,
        default_folder: PathBuf,
        emit: impl Fn(Outbound) + Send + 'static,
    ) -> Downloads {
        let saved: Saved = fs::read(&state_file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let (events, received) = mpsc::channel();
        let shared = Arc::new(Mutex::new(Shared::default()));
        let mut queue = Queue {
            folder: saved.folder.unwrap_or(default_folder),
            concurrent: saved.concurrent.unwrap_or(2).clamp(1, MAX_CONCURRENT),
            jobs: saved.jobs,
            running: HashMap::new(),
            removing: HashMap::new(),
            speeds: HashMap::new(),
            events: events.clone(),
            emit: Box::new(emit),
            state_file,
            shared: shared.clone(),
            agent: agent(),
        };
        for job in &mut queue.jobs {
            if job.state == State::Downloading {
                job.state = State::Queued;
            }
        }
        thread::Builder::new()
            .name("downloads".into())
            .spawn(move || queue.run(received))
            .expect("could not start the downloads thread");
        let downloads = Downloads { events, shared };
        downloads.send(Command::List);
        downloads
    }

    pub fn send(&self, command: Command) {
        let _ = self.events.send(Event::Command(command));
    }

    pub fn folder(&self) -> PathBuf {
        self.shared
            .lock()
            .map(|s| s.folder.clone())
            .unwrap_or_default()
    }

    pub fn is_local(&self, path: &str) -> bool {
        let Ok(shared) = self.shared.lock() else {
            return false;
        };
        let path = Path::new(path);
        shared
            .jobs
            .values()
            .filter(|p| p.done)
            .any(|p| p.video.as_deref() == Some(path) || p.subtitles.iter().any(|s| s == path))
    }

    pub fn job_folder(&self, id: &str) -> Option<PathBuf> {
        let shared = self.shared.lock().ok()?;
        shared
            .jobs
            .get(id)?
            .video
            .as_ref()?
            .parent()
            .map(Path::to_path_buf)
    }
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(25)))
        .timeout_per_read(Some(READ_LIMIT))
        .timeout_per_write(Some(READ_LIMIT))
        .user_agent(concat!("Venaryo Desktop/", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

struct Speed {
    since: Instant,
    from: u64,
    value: u64,
}

struct Queue {
    folder: PathBuf,
    concurrent: u32,
    jobs: Vec<Job>,
    running: HashMap<String, Arc<AtomicBool>>,
    /// Removed while running: its files go once its thread lets go of them.
    removing: HashMap<String, Job>,
    speeds: HashMap<String, Speed>,
    events: Sender<Event>,
    emit: Box<dyn Fn(Outbound) + Send>,
    state_file: PathBuf,
    shared: Arc<Mutex<Shared>>,
    agent: ureq::Agent,
}

impl Queue {
    fn run(mut self, received: Receiver<Event>) {
        let mut last_progress = Instant::now();
        loop {
            match received.recv_timeout(PROGRESS_EVERY) {
                Ok(Event::Command(command)) => self.command(command),
                Ok(Event::Progress { id, bytes, total }) => {
                    if let Some(job) = self.jobs.iter_mut().find(|j| j.spec.id == id) {
                        job.bytes = bytes;
                        job.total = total.or(job.total);
                    }
                }
                Ok(Event::Finished { id, result }) => self.finished(&id, result),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if last_progress.elapsed() >= PROGRESS_EVERY {
                last_progress = Instant::now();
                self.report_progress();
            }
        }
    }

    fn command(&mut self, command: Command) {
        match command {
            Command::Add(jobs) => {
                for spec in jobs {
                    if self.jobs.iter().any(|j| j.spec.id == spec.id) {
                        continue;
                    }
                    if let Err(e) = check(&spec) {
                        log::warn!("download {}: {e}", spec.id);
                        (self.emit)(Outbound::Error {
                            message: format!("Can't download {}: {e}", spec.title),
                        });
                        continue;
                    }
                    log::info!("download added id={} title={}", spec.id, spec.title);
                    self.jobs.push(Job {
                        spec,
                        folder: self.folder.clone(),
                        state: State::Queued,
                        bytes: 0,
                        total: None,
                        error: None,
                    });
                }
            }
            Command::Pause(id) => {
                if let Some(stop) = self.running.get(&id) {
                    stop.store(true, Ordering::Relaxed);
                }
                self.set_state(&id, |s| s != State::Done, State::Paused);
            }
            Command::Resume(id) => self.set_state(&id, |s| s == State::Paused, State::Queued),
            Command::Retry(id) => self.set_state(&id, |s| s == State::Failed, State::Queued),
            Command::Remove { id, files } => {
                let Some(at) = self.jobs.iter().position(|j| j.spec.id == id) else {
                    return;
                };
                let job = self.jobs.remove(at);
                if let Some(stop) = self.running.get(&id) {
                    stop.store(true, Ordering::Relaxed);
                    if files {
                        self.removing.insert(id, job);
                    }
                } else if files {
                    self.delete_files(&job);
                }
            }
            Command::List => {}
            Command::SetFolder(folder) => {
                log::info!("download folder={}", folder.display());
                self.folder = folder;
            }
            Command::SetConcurrent(n) => self.concurrent = n.clamp(1, MAX_CONCURRENT),
        }
        self.changed();
    }

    fn set_state(&mut self, id: &str, when: impl Fn(State) -> bool, state: State) {
        if let Some(job) = self
            .jobs
            .iter_mut()
            .find(|j| j.spec.id == id && when(j.state))
        {
            job.state = state;
            job.error = None;
        }
    }

    fn finished(&mut self, id: &str, result: Result<(), Failure>) {
        self.running.remove(id);
        self.speeds.remove(id);
        if let Some(job) = self.removing.remove(id) {
            self.delete_files(&job);
        }
        if let Some(job) = self.jobs.iter_mut().find(|j| j.spec.id == id) {
            match result {
                Ok(()) => {
                    log::info!("download done id={id}");
                    job.state = State::Done;
                    job.total = job.total.or(Some(job.bytes));
                    job.bytes = job.total.unwrap_or(job.bytes);
                }
                // Paused or removed, which the command already recorded.
                Err(Failure::Stopped) => {}
                Err(Failure::Error(e)) => {
                    log::warn!("download failed id={id}: {e}");
                    job.state = State::Failed;
                    job.error = Some(e);
                }
            }
        }
        self.changed();
    }

    /// Starts what fits, saves the queue and tells the page.
    fn changed(&mut self) {
        let free = (self.concurrent as usize).saturating_sub(self.running.len());
        let next: Vec<usize> = self
            .jobs
            .iter()
            .enumerate()
            .filter(|(_, j)| j.state == State::Queued && !self.running.contains_key(&j.spec.id))
            .map(|(i, _)| i)
            .take(free)
            .collect();
        for i in next {
            let job = &mut self.jobs[i];
            job.state = State::Downloading;
            let stop = Arc::new(AtomicBool::new(false));
            self.running.insert(job.spec.id.clone(), stop.clone());
            let (spec, folder, events, agent) = (
                job.spec.clone(),
                job.folder.clone(),
                self.events.clone(),
                self.agent.clone(),
            );
            let _ = thread::Builder::new()
                .name("download".into())
                .spawn(move || work(spec, folder, agent, stop, events));
        }
        self.save();
        self.share();
        (self.emit)(Outbound::DownloadState {
            folder: self.folder.to_string_lossy().into_owned(),
            jobs: self
                .jobs
                .iter()
                .map(|j| {
                    let placed = if j.state == State::Done {
                        self.placed(j)
                    } else {
                        Placed::default()
                    };
                    DownloadStatus {
                        id: j.spec.id.clone(),
                        state: j.state.name(),
                        bytes: j.bytes,
                        total: j.total,
                        error: j.error.clone(),
                        video: placed.video.map(|p| p.to_string_lossy().into_owned()),
                        subtitles: placed
                            .subtitles
                            .iter()
                            .map(|p| p.to_string_lossy().into_owned())
                            .collect(),
                    }
                })
                .collect(),
        });
    }

    fn report_progress(&mut self) {
        let now = Instant::now();
        for job in self.jobs.iter().filter(|j| j.state == State::Downloading) {
            let speed = self.speeds.entry(job.spec.id.clone()).or_insert(Speed {
                since: now,
                from: job.bytes,
                value: 0,
            });
            // Measured over a few seconds, so the number holds still enough to read.
            let elapsed = now.duration_since(speed.since).as_secs_f64();
            if elapsed >= 2.0 {
                speed.value = (job.bytes.saturating_sub(speed.from) as f64 / elapsed) as u64;
                speed.since = now;
                speed.from = job.bytes;
            }
            (self.emit)(Outbound::DownloadProgress {
                id: job.spec.id.clone(),
                bytes: job.bytes,
                total: job.total,
                speed: speed.value,
            });
        }
    }

    fn save(&self) {
        let saved = Saved {
            folder: Some(self.folder.clone()),
            concurrent: Some(self.concurrent),
            jobs: self.jobs.clone(),
        };
        let Ok(bytes) = serde_json::to_vec(&saved) else {
            return;
        };
        let temporary = self.state_file.with_extension("json.tmp");
        if fs::write(&temporary, bytes).is_ok() {
            let _ = fs::rename(&temporary, &self.state_file);
        }
    }

    fn placed(&self, job: &Job) -> Placed {
        let of = |kind| {
            job.spec
                .files
                .iter()
                .filter(move |f| f.kind == kind)
                .filter_map(|f| place(&job.folder, &f.path).ok())
        };
        Placed {
            done: job.state == State::Done,
            video: of(FileKind::Video).next(),
            subtitles: of(FileKind::Subtitle).collect(),
        }
    }

    fn share(&self) {
        let jobs = self
            .jobs
            .iter()
            .map(|job| (job.spec.id.clone(), self.placed(job)))
            .collect();
        if let Ok(mut shared) = self.shared.lock() {
            shared.folder = self.folder.clone();
            shared.jobs = jobs;
        }
    }

    /// Leaves files another download still uses, such as a show's poster.
    fn delete_files(&self, job: &Job) {
        let others: Vec<PathBuf> = self
            .jobs
            .iter()
            .flat_map(|j| {
                let folder = j.folder.clone();
                j.spec
                    .files
                    .iter()
                    .map(|f| f.path.clone())
                    .chain(j.spec.texts.iter().map(|t| t.path.clone()))
                    .filter_map(move |p| place(&folder, &p).ok())
                    .collect::<Vec<_>>()
            })
            .collect();
        let paths = job
            .spec
            .files
            .iter()
            .map(|f| &f.path)
            .chain(job.spec.texts.iter().map(|t| &t.path))
            .filter_map(|p| place(&job.folder, p).ok());
        for path in paths {
            if others.contains(&path) {
                continue;
            }
            let _ = fs::remove_file(&path);
            let _ = fs::remove_file(part_of(&path));
            let _ = fs::remove_file(identity_of(&path));
            // Empty folders up to the downloads folder go too.
            let mut dir = path.parent();
            while let Some(d) = dir {
                if d == job.folder || fs::remove_dir(d).is_err() {
                    break;
                }
                dir = d.parent();
            }
        }
        log::info!("download files deleted id={}", job.spec.id);
    }
}

fn check(spec: &DownloadJob) -> Result<(), String> {
    let id_ok = !spec.id.is_empty()
        && spec.id.len() <= 64
        && spec
            .id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !id_ok {
        return Err("bad id".into());
    }
    for file in &spec.files {
        let http = file.url.starts_with("http://") || file.url.starts_with("https://");
        if file.torrent.is_none() && file.usenet.is_none() && !http {
            return Err("only http(s) addresses".into());
        }
        for (name, value) in &file.headers {
            if !is_header_name(name) || !is_header_value(value) {
                return Err(format!("header {name} is not allowed"));
            }
        }
        place(Path::new("."), &file.path)?;
    }
    for text in &spec.texts {
        place(Path::new("."), &text.path)?;
    }
    Ok(())
}

/// Inside `folder`, a known media, subtitle, image or details file, or nothing.
fn place(folder: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = Path::new(relative);
    let mut out = folder.to_path_buf();
    let mut parts = 0;
    for component in path.components() {
        let Component::Normal(part) = component else {
            return Err(format!("{relative} is not a relative path"));
        };
        let part = part.to_str().ok_or("not unicode")?;
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        let bad = part.is_empty()
            || part.len() > 200
            || part.ends_with(['.', ' '])
            || part
                .chars()
                .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
            || RESERVED.contains(&stem.as_str());
        if bad {
            return Err(format!("{part} is not a usable name"));
        }
        out.push(part);
        parts += 1;
    }
    let extension = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if parts == 0 || !EXTENSIONS.contains(&extension.as_str()) {
        return Err(format!("{relative} is not a media file"));
    }
    Ok(out)
}

fn part_of(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".part");
    path.with_file_name(name)
}

/// Persist only a strong byte validator and complete length, never a source URL.
fn identity_of(path: &Path) -> PathBuf {
    let mut name = part_of(path).file_name().unwrap_or_default().to_os_string();
    name.push(".etag");
    path.with_file_name(name)
}

fn strong_etag(value: &str) -> bool {
    value.len() >= 2
        && value.len() <= 256
        && value.starts_with('"')
        && value.ends_with('"')
        && value[1..value.len() - 1]
            .bytes()
            .all(|b| b == 0x21 || (0x23..=0x7e).contains(&b))
}

fn saved_identity(path: &Path) -> Option<(String, u64)> {
    let file = identity_of(path);
    if fs::metadata(&file).ok()?.len() > 300 {
        return None;
    }
    let contents = fs::read_to_string(file).ok()?;
    let (etag, total) = contents.split_once('\n')?;
    let total = total.parse::<u64>().ok()?;
    (strong_etag(etag) && total > 0).then(|| (etag.to_string(), total))
}

fn forget_identity(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(identity_of(path)) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

fn commit_download(part: &Path, path: &Path) -> std::io::Result<()> {
    // The file becomes visible only after the checked complete transfer.
    fs::rename(part, path)?;
    let _ = forget_identity(path);
    Ok(())
}

fn work(
    spec: DownloadJob,
    folder: PathBuf,
    agent: ureq::Agent,
    stop: Arc<AtomicBool>,
    events: Sender<Event>,
) {
    let result = (|| {
        for text in &spec.texts {
            let path = place(&folder, &text.path).map_err(Failure::Error)?;
            if !path.exists() {
                write_text(&path, &text.text).map_err(Failure::Error)?;
            }
        }
        // Subtitles and art first, so they are there while the video comes.
        let mut files: Vec<_> = spec.files.iter().collect();
        files.sort_by_key(|f| f.kind == FileKind::Video);
        for file in files {
            let path = place(&folder, &file.path).map_err(Failure::Error)?;
            let report = |bytes, total| {
                if file.kind == FileKind::Video {
                    let _ = events.send(Event::Progress {
                        id: spec.id.clone(),
                        bytes,
                        total,
                    });
                }
            };
            let engine = (file.torrent.is_some() || file.usenet.is_some()).then(|| host::Held {
                torrent: file.torrent.clone(),
                usenet: file.usenet.clone(),
                choose: file.choose.clone(),
            });
            let fetched = match engine {
                Some(source) if !path.exists() => {
                    let key = format!("{}/{}", spec.id, file.path);
                    let held = crate::engine::hold(&key, source, HOLD_WAIT);
                    let fetched = held.map_err(Failure::Error).and_then(|url| {
                        fetch(
                            &agent,
                            &url,
                            &file.headers,
                            &path,
                            &stop,
                            file.kind == FileKind::Video,
                            report,
                        )
                    });
                    crate::engine::release(&key);
                    fetched
                }
                _ => fetch(
                    &agent,
                    &file.url,
                    &file.headers,
                    &path,
                    &stop,
                    file.kind == FileKind::Video,
                    report,
                ),
            };
            match fetched {
                // Art or a subtitle missing never costs the video.
                Err(Failure::Error(e)) if file.kind != FileKind::Video => {
                    log::warn!("download {}: skipped {}: {e}", spec.id, file.path)
                }
                result => result?,
            }
        }
        Ok(())
    })();
    let _ = events.send(Event::Finished {
        id: spec.id,
        result,
    });
}

fn write_text(path: &Path, text: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    fs::write(path, text).map_err(|e| e.to_string())
}

/// Accept partial responses only if their framing names the exact requested offset.
fn total_of(response: &ureq::http::Response<ureq::Body>, offset: u64) -> Option<u64> {
    let header = |name| response.headers().get(name)?.to_str().ok();
    if response.status() == 206 {
        let (range, total) = header("content-range")?
            .strip_prefix("bytes ")?
            .split_once('/')?;
        let (start, end) = range.split_once('-')?;
        let start = start.parse::<u64>().ok()?;
        let end = end.parse::<u64>().ok()?;
        let total = total.parse::<u64>().ok()?;
        if start != offset || end < start || end >= total {
            return None;
        }
        if let Some(length) = header("content-length") {
            if length.parse::<u64>().ok()? != end - start + 1 {
                return None;
            }
        }
        return Some(total);
    }
    header("content-length")?.parse::<u64>().ok()
}

fn rejected_type(value: Option<&str>) -> bool {
    let kind = value
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    kind.starts_with("text/")
        || ["json", "mpegurl", "dash+xml", "html", "xml"]
            .iter()
            .any(|k| kind.contains(k))
}

fn media_prefix(bytes: &[u8]) -> bool {
    bytes.len() >= 12
        && ([b"ftyp", b"moov", b"mdat", b"wide", b"free", b"skip"]
            .iter()
            .any(|k| &bytes[4..8] == *k)
            || bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
            || bytes.starts_with(b"RIFF") && &bytes[8..12] == b"AVI "
            || bytes.starts_with(b"OggS")
            || bytes.starts_with(b"FLV")
            || bytes.starts_with(&[0, 0, 1, 0xba])
            || bytes.starts_with(&[0x30, 0x26, 0xb2, 0x75])
            || [0, 188, 376].iter().all(|&i| bytes.get(i) == Some(&0x47))
            || [4, 196, 388].iter().all(|&i| bytes.get(i) == Some(&0x47)))
}

fn has_media_prefix(path: &Path) -> std::io::Result<bool> {
    let mut prefix = Vec::new();
    fs::File::open(path)?.take(512).read_to_end(&mut prefix)?;
    Ok(media_prefix(&prefix))
}

/// With headers, follows redirects itself, as ureq drops `Authorization` and `Cookie` on the way.
fn get(
    agent: &ureq::Agent,
    url: &str,
    headers: &BTreeMap<String, String>,
    from: u64,
    validator: Option<&str>,
) -> Result<ureq::http::Response<ureq::Body>, ureq::Error> {
    let mut address = url.to_string();
    for _ in 0..=MAX_REDIRECTS {
        let mut request = agent.get(&address);
        if from > 0 {
            request = request.header("Range", format!("bytes={from}-"));
            if let Some(tag) = validator {
                request = request.header("If-Range", tag);
            }
        }
        request = request.header("Accept-Encoding", "identity");
        if headers.is_empty() {
            return request.call();
        }
        for (name, value) in headers {
            if !["range", "if-range", "accept-encoding"]
                .iter()
                .any(|k| name.eq_ignore_ascii_case(k))
            {
                request = request.header(name, value);
            }
        }
        let response = request.config().max_redirects(0).build().call()?;
        let location = response.headers().get("location");
        let Some(location) = location.filter(|_| response.status().is_redirection()) else {
            return Ok(response);
        };
        let next = location
            .to_str()
            .ok()
            .and_then(|l| url::Url::parse(&address).ok()?.join(l).ok())
            .ok_or_else(|| ureq::Error::BadUri(format!("{location:?}")))?;
        address = next.into();
    }
    Err(ureq::Error::TooManyRedirects)
}

fn fetch(
    agent: &ureq::Agent,
    url: &str,
    headers: &BTreeMap<String, String>,
    path: &Path,
    stop: &AtomicBool,
    video: bool,
    report: impl Fn(u64, Option<u64>),
) -> Result<(), Failure> {
    let fail = |e: std::io::Error| Failure::Error(e.to_string());
    if let Ok(meta) = fs::metadata(path) {
        if video && !has_media_prefix(path).map_err(fail)? {
            return Err(Failure::Error(
                "Source returned an invalid media body".into(),
            ));
        }
        report(meta.len(), Some(meta.len()));
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(fail)?;
    }
    let part = part_of(path);
    // Later ranges go to where the first request was sent on to; an address
    // that has since expired is asked for again through `url`.
    let mut address = url.to_string();
    let mut failures = 0;
    let mut identity = saved_identity(path);
    let mut total = identity.as_ref().map(|(_, n)| *n);
    let mut highest = 0;
    let mut renewed = false;
    loop {
        if stop.load(Ordering::Relaxed) {
            return Err(Failure::Stopped);
        }
        let mut have = if identity.is_some() {
            fs::metadata(&part).map(|m| m.len()).unwrap_or(0)
        } else {
            0
        };
        if total.is_some_and(|t| have == t && have > 0) {
            if video && !has_media_prefix(&part).map_err(fail)? {
                return Err(Failure::Error(
                    "Source returned an invalid media body".into(),
                ));
            }
            return commit_download(&part, path).map_err(fail);
        }
        if total.is_some_and(|t| have > t) {
            return Err(Failure::Error("Source range was invalid".into()));
        }
        let error = match get(
            agent,
            &address,
            headers,
            have,
            identity.as_ref().map(|(v, _)| v.as_str()),
        ) {
            Ok(response) => {
                if response.status() == 200 {
                    have = 0;
                    total = None;
                    identity = None;
                    // A 200 disregarded the Range: the old partial must not be resumed.
                    forget_identity(path).map_err(fail)?;
                }
                if video && ![200, 206].contains(&response.status().as_u16()) {
                    return Err(Failure::Error("Source range was invalid".into()));
                }
                if video
                    && rejected_type(
                        response
                            .headers()
                            .get("content-type")
                            .and_then(|v| v.to_str().ok()),
                    )
                {
                    return Err(Failure::Error(
                        "Source returned no downloadable media".into(),
                    ));
                }
                let chunk = if response.status() == 206 {
                    response
                        .headers()
                        .get("content-range")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.strip_prefix("bytes "))
                        .and_then(|v| v.split_once('/'))
                        .and_then(|(v, _)| v.split_once('-'))
                        .and_then(|(start, end)| {
                            end.parse::<u64>()
                                .ok()?
                                .checked_sub(start.parse::<u64>().ok()?)?
                                .checked_add(1)
                        })
                } else {
                    None
                };
                let next_total = total_of(&response, have);
                if video
                    && response.status() == 206
                    && (next_total.is_none() || total.is_some() && total != next_total)
                {
                    return Err(Failure::Error("Source range was invalid".into()));
                }
                let etag = response.headers().get("etag").and_then(|v| v.to_str().ok());
                if response.status() == 206 && have > 0 {
                    if identity.as_ref().is_none_or(|(saved, n)| {
                        next_total != Some(*n) || etag != Some(saved.as_str())
                    }) {
                        return Err(Failure::Error("Source range was invalid".into()));
                    }
                }
                total = next_total.or(total);
                let next_identity = etag
                    .filter(|tag| strong_etag(tag))
                    .zip(total)
                    .map(|(tag, n)| (tag.to_string(), n));
                if have == 0 {
                    identity = next_identity;
                    forget_identity(path).map_err(fail)?;
                }
                address = response.get_uri().to_string();
                let mut reader = response.into_body().into_reader();
                let mut prefix = Vec::new();
                if video && have == 0 {
                    let until = Instant::now() + Duration::from_secs(35);
                    while prefix.len() < 512 {
                        if stop.load(Ordering::Relaxed) {
                            return Err(Failure::Stopped);
                        }
                        if Instant::now() >= until {
                            return Err(Failure::Error("Source timed out".into()));
                        }
                        let mut buf = [0u8; 512];
                        let remaining = 512 - prefix.len();
                        let n = reader
                            .read(&mut buf[..remaining])
                            .map_err(|_| Failure::Error("Source disconnected".into()))?;
                        if n == 0 {
                            break;
                        }
                        prefix.extend_from_slice(&buf[..n]);
                    }
                    if !media_prefix(&prefix) {
                        return Err(Failure::Error(
                            "Source returned an invalid media body".into(),
                        ));
                    }
                } else if video && !has_media_prefix(&part).map_err(fail)? {
                    return Err(Failure::Error(
                        "Source returned an invalid media body".into(),
                    ));
                }
                let mut file = OpenOptions::new()
                    .create(true)
                    .write(true)
                    .append(have > 0)
                    .truncate(have == 0)
                    .open(&part)
                    .map_err(fail)?;
                if have == 0 {
                    if let Some((tag, n)) = &identity {
                        fs::write(identity_of(path), format!("{tag}\n{n}")).map_err(fail)?;
                    }
                }
                file.write_all(&prefix).map_err(fail)?;
                let mut buffer = vec![0u8; 256 * 1024];
                let mut written = prefix.len() as u64;
                let mut sample = (Instant::now(), written);
                let ended = loop {
                    if stop.load(Ordering::Relaxed) {
                        return Err(Failure::Stopped);
                    }
                    if sample.0.elapsed() >= Duration::from_secs(60) {
                        if written.saturating_sub(sample.1) < 16 * 1024 {
                            return Err(Failure::Error("Source timed out".into()));
                        }
                        sample = (Instant::now(), written);
                    }
                    match reader.read(&mut buffer) {
                        Ok(0) => break None,
                        Ok(n) => {
                            file.write_all(&buffer[..n]).map_err(fail)?;
                            written += n as u64;
                            report(have + written, total);
                        }
                        Err(e) => break Some(e.to_string()),
                    }
                };
                file.flush().map_err(fail)?;
                let size = have + written;
                if chunk.is_some_and(|n| written > n || (ended.is_none() && written != n)) {
                    forget_identity(path).map_err(fail)?;
                    return Err(Failure::Error("Source range was invalid".into()));
                }
                if total.is_some_and(|t| size > t) {
                    forget_identity(path).map_err(fail)?;
                    return Err(Failure::Error("Source range was invalid".into()));
                }
                let complete = size > 0
                    && match total {
                        Some(t) => size == t,
                        None => ended.is_none(),
                    };
                if complete {
                    return commit_download(&part, path).map_err(fail);
                }
                if size > highest {
                    highest = size;
                    failures = 0;
                    continue;
                }
                "Source response was incomplete".to_owned()
            }
            Err(ureq::Error::StatusCode(416)) => {
                return Err(Failure::Error("Source range was invalid".into()));
            }
            Err(ureq::Error::StatusCode(code @ (401 | 403 | 404 | 410)))
                if address != url && !renewed =>
            {
                renewed = true;
                log::info!("download address expired ({code}), asking again");
                address = url.to_string();
                continue;
            }
            Err(ureq::Error::StatusCode(code)) if code < 500 => {
                return Err(Failure::Error(format!("The server answered {code}")));
            }
            Err(ureq::Error::StatusCode(code)) => format!("The server answered {code}"),
            Err(_) => "Source disconnected".to_owned(),
        };
        let Some(wait) = RETRY_SECONDS.get(failures) else {
            return Err(Failure::Error(error));
        };
        failures += 1;
        log::info!("download retry in {wait}s: {error}");
        let until = Instant::now() + Duration::from_secs(*wait);
        while Instant::now() < until {
            if stop.load(Ordering::Relaxed) {
                return Err(Failure::Stopped);
            }
            thread::sleep(Duration::from_millis(200));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn fixture(body: &[u8], status: &str, headers: &str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let mut bytes =
            format!("HTTP/1.1 {status}\r\nConnection: close\r\n{headers}\r\n").into_bytes();
        bytes.extend_from_slice(body);
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut request = [0; 4096];
            let _ = stream.read(&mut request);
            let _ = stream.write_all(&bytes);
        });
        format!("http://{address}/file")
    }

    fn test_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "venaryo-download-test-{}-{name}",
            std::process::id()
        ));
        fs::create_dir(&dir).unwrap();
        dir.join("synthetic.mp4")
    }

    fn synthetic() -> Vec<u8> {
        let mut bytes = vec![0; 1024];
        bytes[3] = 24;
        bytes[4..8].copy_from_slice(b"ftyp");
        bytes
    }

    #[test]
    fn rejects_documents_and_invalid_media() {
        assert!(!media_prefix(b"{\"error\":\"source unavailable\"}"));
        assert!(!media_prefix(b"#EXTM3U\n#EXT-X-VERSION:7"));
        assert!(rejected_type(Some("application/vnd.apple.mpegurl")));
        assert!(rejected_type(Some("application/json; charset=utf-8")));
        assert!(media_prefix(&synthetic()));
        assert!(!rejected_type(Some("video/mp4")));
    }

    #[test]
    fn http_200_error_never_becomes_a_video_file() {
        let p = test_path("error");
        let url = fixture(
            b"<html><p>Not found</p></html>",
            "200 OK",
            "Content-Type: text/html\r\nContent-Length: 29\r\n",
        );
        assert!(matches!(
            fetch(
                &agent(),
                &url,
                &BTreeMap::new(),
                &p,
                &AtomicBool::new(false),
                true,
                |_, _| {}
            ),
            Err(Failure::Error(_))
        ));
        assert!(!p.exists());
        assert!(!part_of(&p).exists());
        fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }

    #[test]
    fn range_unsatisfied_never_promotes_partial_file() {
        let p = test_path("range416");
        fs::write(part_of(&p), &synthetic()[..512]).unwrap();
        fs::write(identity_of(&p), "\"fixture\"\n1024").unwrap();
        let url = fixture(
            b"",
            "416 Range Not Satisfiable",
            "Content-Range: bytes */1024\r\nContent-Length: 0\r\n",
        );
        assert!(matches!(
            fetch(
                &agent(),
                &url,
                &BTreeMap::new(),
                &p,
                &AtomicBool::new(false),
                true,
                |_, _| {}
            ),
            Err(Failure::Error(_))
        ));
        assert!(!p.exists());
        assert_eq!(fs::metadata(part_of(&p)).unwrap().len(), 512);
        fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }

    #[test]
    fn wrong_offset_never_appends_partial_file() {
        let p = test_path("range-wrong-offset");
        let original = synthetic();
        fs::write(part_of(&p), &original[..512]).unwrap();
        fs::write(identity_of(&p), "\"fixture\"\n1024").unwrap();
        let url = fixture(
            &original[0..512],
            "206 Partial Content",
            "Content-Type: video/mp4\r\nContent-Range: bytes 0-511/1024\r\nContent-Length: 512\r\n",
        );
        assert!(matches!(
            fetch(
                &agent(),
                &url,
                &BTreeMap::new(),
                &p,
                &AtomicBool::new(false),
                true,
                |_, _| {}
            ),
            Err(Failure::Error(_))
        ));
        assert!(!p.exists());
        assert_eq!(fs::read(part_of(&p)).unwrap(), original[..512]);
        fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }

    #[test]
    fn valid_body_is_committed_once_and_ignored_range_restarts_safely() {
        let p = test_path("restart");
        fs::write(part_of(&p), vec![0xaa; 512]).unwrap();
        let payload = synthetic();
        let url = fixture(
            &payload,
            "200 OK",
            "Content-Type: video/mp4\r\nContent-Length: 1024\r\n",
        );
        let result = fetch(
            &agent(),
            &url,
            &BTreeMap::new(),
            &p,
            &AtomicBool::new(false),
            true,
            |_, _| {},
        );
        assert!(result.is_ok());
        assert_eq!(fs::read(&p).unwrap(), payload);
        assert!(!part_of(&p).exists());
        fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }

    #[test]
    fn exact_range_resumes_only_the_same_attempt() {
        let p = test_path("range-ok");
        let payload = synthetic();
        fs::write(part_of(&p), &payload[..512]).unwrap();
        fs::write(identity_of(&p), "\"fixture\"\n1024").unwrap();
        let url = fixture(
            &payload[512..],
            "206 Partial Content",
            "Content-Type: video/mp4\r\nContent-Range: bytes 512-1023/1024\r\nContent-Length: 512\r\nETag: \"fixture\"\r\n",
        );
        assert!(
            fetch(
                &agent(),
                &url,
                &BTreeMap::new(),
                &p,
                &AtomicBool::new(false),
                true,
                |_, _| {}
            )
            .is_ok()
        );
        assert_eq!(fs::read(&p).unwrap(), payload);
        assert!(!part_of(&p).exists());
        fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }
    #[test]
    fn a_changed_etag_never_appends_even_with_matching_offsets() {
        let p = test_path("different-etag");
        let payload = synthetic();
        fs::write(part_of(&p), &payload[..512]).unwrap();
        fs::write(identity_of(&p), "\"fixture\"\n1024").unwrap();
        let url = fixture(
            &payload[512..],
            "206 Partial Content",
            "Content-Type: video/mp4\r\nContent-Range: bytes 512-1023/1024\r\nContent-Length: 512\r\nETag: \"different\"\r\n",
        );
        assert!(
            fetch(
                &agent(),
                &url,
                &BTreeMap::new(),
                &p,
                &AtomicBool::new(false),
                true,
                |_, _| {}
            )
            .is_err()
        );
        assert!(!p.exists());
        assert_eq!(fs::read(part_of(&p)).unwrap(), payload[..512]);
        fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }
}
