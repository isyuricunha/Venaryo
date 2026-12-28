//! Downloads the page hands over. Each runs on its own thread, resumes from
//! what is already on disk, and the queue outlives the app.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

use crate::bridge::{DownloadAddRow, DownloadJob, DownloadStatus, FileKind, Outbound};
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
const REJECTED_REQUEST: &str = "Download request rejected";
const ACCESS_FILE_ERROR: &str = "Could not access download file";
const DEVICE_ERROR: &str = "Download failed on device";
const DOWNLOAD_BUSY: &str = "Download service temporarily busy";
const VIDEO_EXTENSIONS: &[&str] = &[
    "mkv", "mp4", "m4v", "avi", "mov", "webm", "ts", "m2ts", "wmv", "flv", "mpg", "mpeg", "ogv",
    "3gp",
];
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
    Add(Vec<DownloadAddRow>),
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
            rejected: BTreeSet::new(),
            running: HashMap::new(),
            removing: HashMap::new(),
            speeds: HashMap::new(),
            events: events.clone(),
            emit: Box::new(emit),
            state_file,
            shared: shared.clone(),
            agent: agent(),
        };
        restore_jobs(&mut queue.jobs, &mut queue.rejected);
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
    // Rejected specs never become saved jobs or acquire filesystem targets.
    // The WebView persists the failed ACK; after restart an unacknowledged
    // add is validated again. A corrected, explicit Add may reuse the ID.
    rejected: BTreeSet<String>,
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
            Command::Add(rows) => {
                for row in rows {
                    let spec = match row {
                        DownloadAddRow::Job(spec) => spec,
                        DownloadAddRow::Rejected { id } => {
                            self.reject_add(id);
                            continue;
                        }
                        DownloadAddRow::Uncorrelated(_) => {
                            self.reject_add(String::new());
                            continue;
                        }
                    };
                    if !valid_job_id(&spec.id) {
                        self.reject_add(spec.id);
                        continue;
                    }
                    if self.jobs.iter().any(|j| j.spec.id == spec.id) {
                        continue;
                    }
                    if check(&spec).is_err() {
                        self.reject_add(spec.id);
                        continue;
                    }
                    self.rejected.remove(&spec.id);
                    log::info!("download added id={}", spec.id);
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
                    if self.rejected.remove(&id) {
                        self.changed();
                    }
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
                log::info!("download folder changed");
                self.folder = folder;
            }
            Command::SetConcurrent(n) => self.concurrent = n.clamp(1, MAX_CONCURRENT),
        }
        self.changed();
    }

    fn reject_add(&mut self, id: String) {
        if !valid_job_id(&id) {
            log::warn!("download request rejected: invalid or missing id");
            (self.emit)(Outbound::Error {
                message: REJECTED_REQUEST.into(),
            });
        } else if !self.jobs.iter().any(|j| j.spec.id == id) {
            // A malformed sibling must never overwrite a previously accepted job.
            log::warn!("download request rejected id={id}");
            self.rejected.insert(id);
        }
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
                    let error = safe_download_error(&e);
                    log::warn!("download failed id={id}: {error}");
                    job.state = State::Failed;
                    job.error = Some(error);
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
            if thread::Builder::new()
                .name("download".into())
                .spawn(move || work(spec, folder, agent, stop, events))
                .is_err()
            {
                self.running.remove(&job.spec.id);
                job.state = State::Failed;
                job.error = Some(DEVICE_ERROR.into());
            }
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
                .chain(self.rejected.iter().map(|id| DownloadStatus {
                    id: id.clone(),
                    state: State::Failed.name(),
                    bytes: 0,
                    total: None,
                    error: Some(REJECTED_REQUEST.into()),
                    video: None,
                    subtitles: Vec::new(),
                }))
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

/// Keep the first valid saved row per ID, ignoring malformed duplicates.
/// A rejected ID cannot shadow a valid retained job. Never delete files from
/// discarded descriptors: they may refer to an existing download.
fn restore_jobs(jobs: &mut Vec<Job>, rejected: &mut BTreeSet<String>) {
    let mut accepted = BTreeSet::new();
    jobs.retain_mut(|job| {
        let id = &job.spec.id;
        if accepted.contains(id) {
            return false;
        }
        if check(&job.spec).is_err() {
            if valid_job_id(id) {
                rejected.insert(id.clone());
            }
            return false;
        }
        accepted.insert(id.clone());
        rejected.remove(id);
        if job.state == State::Downloading {
            job.state = State::Queued;
        }
        job.error = job.error.as_deref().map(safe_download_error);
        true
    });
}

fn valid_job_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn check(spec: &DownloadJob) -> Result<(), String> {
    let rejected = || REJECTED_REQUEST.to_owned();
    if !valid_job_id(&spec.id)
        || spec
            .files
            .iter()
            .filter(|f| f.kind == FileKind::Video)
            .count()
            != 1
    {
        return Err(rejected());
    }
    let mut targets = BTreeSet::new();
    for file in &spec.files {
        if file.torrent.is_some() && file.usenet.is_some()
            || file.torrent.is_none()
                && file.usenet.is_none()
                && validated_url(Url::parse(&file.url).ok()).is_err()
        {
            return Err(rejected());
        }
        for (name, value) in file
            .headers
            .iter()
            .chain(file.upstream_headers.iter().flatten())
        {
            if !is_header_name(name) || !is_header_value(value) {
                return Err(rejected());
            }
        }
        let path = place(Path::new("."), &file.path)?;
        if file.kind == FileKind::Video
            && !path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| VIDEO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        {
            return Err(rejected());
        }
        // An ancillary text/image must never replace the video.
        if !targets.insert(path.to_string_lossy().to_lowercase()) {
            return Err(rejected());
        }
    }
    for text in &spec.texts {
        let path = place(Path::new("."), &text.path)?;
        if !targets.insert(path.to_string_lossy().to_lowercase()) {
            return Err(rejected());
        }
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
            return Err(REJECTED_REQUEST.into());
        };
        let part = part.to_str().ok_or(REJECTED_REQUEST)?;
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        let bad = part.is_empty()
            || part.len() > 200
            || part.ends_with(['.', ' '])
            || part
                .chars()
                .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
            || RESERVED.contains(&stem.as_str());
        if bad {
            return Err(REJECTED_REQUEST.into());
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
        return Err(REJECTED_REQUEST.into());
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

struct PartialIdentity {
    etag: String,
    length: u64,
    resource: String,
}

fn saved_identity(path: &Path) -> Option<PartialIdentity> {
    let file = identity_of(path);
    if fs::metadata(&file).ok()?.len() > 380 {
        return None;
    }
    let contents = fs::read_to_string(file).ok()?;
    let mut lines = contents.lines();
    let etag = lines.next()?;
    let length = lines.next()?.parse::<u64>().ok()?;
    let resource = lines.next()?;
    (lines.next().is_none()
        && strong_etag(etag)
        && length > 0
        && resource.len() == 64
        && resource
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()))
    .then(|| PartialIdentity {
        etag: etag.to_owned(),
        length,
        resource: resource.to_owned(),
    })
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
                            DownloadRequest::new(&url, &file.headers, None),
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
                    DownloadRequest::new(&file.url, &file.headers, file.upstream_headers.as_ref()),
                    &path,
                    &stop,
                    file.kind == FileKind::Video,
                    report,
                ),
            };
            match fetched {
                // Art or a subtitle missing never costs the video.
                Err(Failure::Error(e)) if file.kind != FileKind::Video => {
                    log::warn!(
                        "download {}: ancillary file failed: {}",
                        spec.id,
                        safe_download_error(&e)
                    )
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
        fs::create_dir_all(dir).map_err(|e| safe_io_error(&e))?;
    }
    fs::write(path, text).map_err(|e| safe_io_error(&e))
}

/// Only stable codes are safe to send, persist or log. Engine and OS errors
/// can contain URLs, credentials or paths; never include their raw messages.
fn safe_download_error(error: &str) -> String {
    if error.eq_ignore_ascii_case("timed out") || error.eq_ignore_ascii_case("timeout") {
        return "Source timed out".into();
    }
    if error.eq_ignore_ascii_case("the answer ended early")
        || error.eq_ignore_ascii_case("unexpected EOF")
    {
        return "Source response was incomplete".into();
    }
    match error {
        REJECTED_REQUEST
        | ACCESS_FILE_ERROR
        | DEVICE_ERROR
        | DOWNLOAD_BUSY
        | "No space left on device"
        | "Permission denied"
        | "Read-only file system"
        | "Source denied access (HTTP 403)"
        | "Source returned no downloadable media"
        | "Source response was incomplete"
        | "Source range was invalid"
        | "Source timed out"
        | "Source disconnected"
        | "Source returned an invalid media body"
        | "Invalid download redirect"
        | "Too many download redirects"
        | UNSCOPED_HEADERS => error.into(),
        _ => {
            if let Some(status) = error.strip_prefix("The server answered ")
                && status.len() == 3
                && status.bytes().all(|b| b.is_ascii_digit())
                && status
                    .parse::<u16>()
                    .is_ok_and(|n| (400..=599).contains(&n))
            {
                return error.into();
            }
            DEVICE_ERROR.into()
        }
    }
}

fn safe_io_error(error: &std::io::Error) -> String {
    use std::io::ErrorKind;
    match error.kind() {
        ErrorKind::StorageFull => "No space left on device",
        ErrorKind::PermissionDenied => "Permission denied",
        ErrorKind::ReadOnlyFilesystem => "Read-only file system",
        _ => ACCESS_FILE_ERROR,
    }
    .into()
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
        if let Some(length) = header("content-length")
            && length.parse::<u64>().ok()? != end - start + 1
        {
            return None;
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

const DOWNLOAD_AGENT: &str = concat!("Venaryo Desktop/", env!("CARGO_PKG_VERSION"));

fn validated_url(url: Option<Url>) -> Result<Url, Failure> {
    url.filter(|u| {
        matches!(u.scheme(), "http" | "https")
            && u.host_str().is_some()
            && u.username().is_empty()
            && u.password().is_none()
            && u.fragment().is_none()
    })
    .ok_or_else(|| Failure::Error("Invalid download redirect".into()))
}

fn download_endpoint(url: &Url) -> bool {
    let parts: Vec<_> = url.path().trim_end_matches('/').split('/').collect();
    let n = parts.len();
    n >= 3
        && parts[n - 3].eq_ignore_ascii_case("Items")
        && !parts[n - 2].is_empty()
        && (parts[n - 1].eq_ignore_ascii_case("Download")
            || parts[n - 1].eq_ignore_ascii_case("File"))
}

fn authenticated_download_control(url: &Url, headers: &BTreeMap<String, String>) -> bool {
    let parts: Vec<_> = url.path().trim_end_matches('/').split('/').collect();
    let n = parts.len();
    let prepared = n >= 4
        && parts[n - 4].eq_ignore_ascii_case("Venaryo")
        && parts[n - 3].eq_ignore_ascii_case("Downloads")
        && !parts[n - 2].is_empty()
        && parts[n - 1].eq_ignore_ascii_case("File");
    (download_endpoint(url) || prepared)
        && (url
            .query_pairs()
            .any(|(name, value)| name.eq_ignore_ascii_case("ApiKey") && !value.trim().is_empty())
            || headers.iter().any(|(name, value)| {
                ["Authorization", "X-Emby-Token", "X-MediaBrowser-Token"]
                    .iter()
                    .any(|header| name.eq_ignore_ascii_case(header))
                    && !value.trim().is_empty()
            }))
}

fn resource_fingerprint(url: &Url, headers: &BTreeMap<String, String>) -> String {
    let mut hash = Sha256::new();
    let mut add = |value: &str| {
        hash.update(value.len().to_string().as_bytes());
        hash.update([0]);
        hash.update(value.as_bytes());
    };
    add("venaryo-download-resource-v1");
    add(url.as_str());
    add(DOWNLOAD_AGENT);
    for (name, value) in headers {
        add(name);
        add(value);
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

const HEADER_SCOPE: &str = "X-Venaryo-Download-Header-Scope";
const UNSCOPED_HEADERS: &str = "Download provider headers could not be scoped";

fn header_scope(address: &Url, headers: &BTreeMap<String, String>) -> Option<String> {
    let mut normalized = BTreeMap::new();
    for (name, value) in headers {
        let key = name.to_ascii_lowercase();
        if !is_header_name(name)
            || !is_header_value(value)
            || [
                "host",
                "range",
                "if-range",
                "accept-encoding",
                "content-length",
                "transfer-encoding",
                "connection",
                "proxy-connection",
                "proxy-authorization",
                "upgrade",
                "te",
                "trailer",
                "expect",
                "x-venaryo-download-header-scope",
            ]
            .contains(&key.as_str())
            || normalized.insert(key, value).is_some()
        {
            return None;
        }
    }
    if normalized.is_empty() {
        return None;
    }
    let mut hash = Sha256::new();
    let mut add = |value: &str| {
        hash.update(value.len().to_string().as_bytes());
        hash.update([0]);
        hash.update(value.as_bytes());
    };
    add("venaryo-download-header-scope-v1");
    add(&address.origin().ascii_serialization());
    for (name, value) in normalized {
        add(&name);
        add(value);
    }
    Some(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

fn single_header<'a>(headers: &'a ureq::http::HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    if values.next().is_some() {
        None
    } else {
        Some(value)
    }
}

struct Reached {
    response: ureq::http::Response<ureq::Body>,
    resource: String,
    from: u64,
    upstream: bool,
    initial_control: bool,
}

impl Reached {
    fn service_busy(&self) -> bool {
        self.initial_control
            && self.response.status() == 503
            && single_header(self.response.headers(), "retry-after")
                .is_some_and(|value| value.trim().parse::<u64>().is_ok())
    }
}

/// All redirects are manual. First-party download requests use only their own
/// credentials. Provider headers acquire a distinct scope from the authenticated
/// named first redirect and are irreversibly discarded at any further origin
/// transition. Range validators remain bound to the exact effective resource.
fn get(
    agent: &ureq::Agent,
    url: &str,
    headers: &BTreeMap<String, String>,
    upstream_headers: Option<&BTreeMap<String, String>>,
    from: u64,
    identity: Option<&PartialIdentity>,
    stop: &AtomicBool,
) -> Result<Reached, Failure> {
    let initial = validated_url(Url::parse(url).ok())?;
    let mut address = initial.clone();
    let empty = BTreeMap::new();
    let entry = download_endpoint(&initial);
    // Older queued jobs called provider headers "headers". Never leak them
    // to the initial server. Non-download URLs keep the existing direct policy.
    let (mut active, provider) = if entry {
        match upstream_headers {
            Some(upstream) => (headers, upstream),
            None => (&empty, headers),
        }
    } else {
        if upstream_headers.is_some_and(|h| !h.is_empty()) {
            return Err(Failure::Error(UNSCOPED_HEADERS.into()));
        }
        (headers, &empty)
    };
    let mut marked = false;
    let mut seen = std::collections::HashSet::new();
    for hop in 0..=MAX_REDIRECTS {
        if stop.load(Ordering::Relaxed) {
            return Err(Failure::Stopped);
        }
        if !seen.insert(address.clone()) {
            return Err(Failure::Error("Invalid download redirect".into()));
        }
        let scoped: BTreeMap<String, String> = active
            .iter()
            .filter(|(name, _)| {
                !["range", "if-range", "accept-encoding", "host", HEADER_SCOPE]
                    .iter()
                    .any(|k| name.eq_ignore_ascii_case(k))
            })
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let resource = resource_fingerprint(&address, &scoped);
        let offset = if from > 0 && identity.is_some_and(|i| i.resource == resource) {
            from
        } else {
            0
        };
        let mut request = agent
            .get(address.as_str())
            .header("Accept-Encoding", "identity");
        for (name, value) in &scoped {
            request = request.header(name, value);
        }
        if hop == 0 && entry && !provider.is_empty() {
            request = request.header(HEADER_SCOPE, "1");
        }
        if offset > 0 {
            request = request
                .header("Range", format!("bytes={offset}-"))
                .header("If-Range", &identity.expect("checked identity").etag);
        }
        let response = request
            .config()
            .max_redirects(0)
            .http_status_as_error(false)
            .build()
            .call()
            .map_err(|_| Failure::Error("Source disconnected".into()))?;
        let status = response.status();
        if !status.is_redirection() {
            return Ok(Reached {
                response,
                resource,
                from: offset,
                upstream: marked
                    && address.origin() != initial.origin()
                    && !download_endpoint(&address),
                // A redirected provider cannot impersonate the authenticated
                // first-party control plane, even on a matching path.
                initial_control: hop == 0 && authenticated_download_control(&initial, &scoped),
            });
        }
        if ![301, 302, 303, 307, 308].contains(&status.as_u16()) {
            return Err(Failure::Error("Invalid download redirect".into()));
        }
        let next = validated_url(
            single_header(response.headers(), "location").and_then(|l| address.join(l).ok()),
        )?;
        if hop == 0 && entry {
            marked = status == 302
                && single_header(response.headers(), "x-venaryo-download-source") == Some("1");
            if !provider.is_empty() {
                let expected = header_scope(&next, provider);
                if !marked
                    || next.origin() == initial.origin()
                    || download_endpoint(&next)
                    || expected.is_none()
                    || single_header(response.headers(), HEADER_SCOPE) != expected.as_deref()
                {
                    return Err(Failure::Error(UNSCOPED_HEADERS.into()));
                }
                active = provider;
            } else if next.origin() != address.origin() {
                active = &empty;
            }
        } else if next.origin() != address.origin() {
            active = &empty;
        }
        address = next;
    }
    Err(Failure::Error("Too many download redirects".into()))
}

/// One request keeps its initial and separately attested provider headers
/// together. The transfer still owns its path, cancellation and progress.
struct DownloadRequest<'a> {
    url: &'a str,
    headers: &'a BTreeMap<String, String>,
    upstream_headers: Option<&'a BTreeMap<String, String>>,
}

impl<'a> DownloadRequest<'a> {
    fn new(
        url: &'a str,
        headers: &'a BTreeMap<String, String>,
        upstream_headers: Option<&'a BTreeMap<String, String>>,
    ) -> Self {
        Self {
            url,
            headers,
            upstream_headers,
        }
    }
}

fn fetch(
    agent: &ureq::Agent,
    request: DownloadRequest<'_>,
    path: &Path,
    stop: &AtomicBool,
    video: bool,
    report: impl Fn(u64, Option<u64>),
) -> Result<(), Failure> {
    let fail = |e: std::io::Error| Failure::Error(safe_io_error(&e));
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
    let mut failures = 0;
    let mut identity = saved_identity(path);
    let mut total = identity.as_ref().map(|i| i.length);
    let mut highest = 0;
    loop {
        if stop.load(Ordering::Relaxed) {
            return Err(Failure::Stopped);
        }
        let mut have = if identity.is_some() {
            fs::metadata(&part).map(|m| m.len()).unwrap_or(0)
        } else {
            0
        };
        if total.is_some_and(|t| have >= t) {
            // Never promote a previous partial before checking its current resource.
            have = 0;
            total = None;
            identity = None;
            forget_identity(path).map_err(fail)?;
        }
        let error = match get(
            agent,
            request.url,
            request.headers,
            request.upstream_headers,
            have,
            identity.as_ref(),
            stop,
        ) {
            Ok(reached) if reached.service_busy() => {
                return Err(Failure::Error(DOWNLOAD_BUSY.into()));
            }
            Ok(reached) if reached.response.status() == 416 => {
                return Err(Failure::Error("Source range was invalid".into()));
            }
            Ok(reached) if reached.response.status() == 403 && reached.upstream => {
                return Err(Failure::Error("Source denied access (HTTP 403)".into()));
            }
            Ok(reached) if reached.response.status().is_client_error() => {
                return Err(Failure::Error(format!(
                    "The server answered {}",
                    reached.response.status().as_u16()
                )));
            }
            Ok(reached) if reached.response.status().is_server_error() => {
                format!("The server answered {}", reached.response.status().as_u16())
            }
            Ok(reached) => {
                let response = reached.response;
                have = reached.from;
                if response.status() == 200 || have == 0 {
                    have = 0;
                    total = None;
                    identity = None;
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
                if response.status() == 206
                    && have > 0
                    && identity.as_ref().is_none_or(|saved| {
                        next_total != Some(saved.length)
                            || etag != Some(saved.etag.as_str())
                            || saved.resource != reached.resource
                    })
                {
                    return Err(Failure::Error("Source range was invalid".into()));
                }
                total = next_total.or(total);
                let next_identity =
                    etag.filter(|tag| strong_etag(tag))
                        .zip(total)
                        .map(|(tag, n)| PartialIdentity {
                            etag: tag.to_owned(),
                            length: n,
                            resource: reached.resource.clone(),
                        });
                if have == 0 {
                    identity = next_identity;
                    forget_identity(path).map_err(fail)?;
                }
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
                if have == 0
                    && let Some(saved) = &identity
                {
                    fs::write(
                        identity_of(path),
                        format!("{}\n{}\n{}", saved.etag, saved.length, saved.resource),
                    )
                    .map_err(fail)?;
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
                        Err(_) => break Some(()),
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
            Err(Failure::Stopped) => return Err(Failure::Stopped),
            Err(Failure::Error(error)) if error == UNSCOPED_HEADERS => {
                return Err(Failure::Error(error));
            }
            Err(Failure::Error(error)) => error,
        };
        let Some(wait) = RETRY_SECONDS.get(failures) else {
            return Err(Failure::Error(error));
        };
        failures += 1;
        log::info!("download retry in {wait}s: {}", safe_download_error(&error));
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

    fn seed_identity(path: &Path, url: &str) {
        let id = resource_fingerprint(&Url::parse(url).unwrap(), &BTreeMap::new());
        fs::write(identity_of(path), format!("\"fixture\"\n1024\n{id}")).unwrap();
    }

    fn capture_server(replies: Vec<(String, String, Vec<u8>)>) -> (String, mpsc::Receiver<String>) {
        capture_server_on(TcpListener::bind("127.0.0.1:0").unwrap(), replies)
    }
    fn capture_server_on(
        listener: TcpListener,
        replies: Vec<(String, String, Vec<u8>)>,
    ) -> (String, mpsc::Receiver<String>) {
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            for (status, headers, body) in replies {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut data = Vec::new();
                let mut byte = [0; 1];
                while stream.read_exact(&mut byte).is_ok() {
                    data.push(byte[0]);
                    if data.ends_with(b"\r\n\r\n") || data.len() > 8192 {
                        break;
                    }
                }
                let _ = tx.send(String::from_utf8_lossy(&data).to_ascii_lowercase());
                let mut response =
                    format!("HTTP/1.1 {status}\r\nConnection: close\r\n{headers}\r\n").into_bytes();
                response.extend(body);
                let _ = stream.write_all(&response);
            }
        });
        (format!("http://{addr}"), rx)
    }

    fn receive(rx: &mpsc::Receiver<String>) -> String {
        rx.recv_timeout(Duration::from_secs(5)).unwrap()
    }
    fn provider_headers() -> BTreeMap<String, String> {
        BTreeMap::from([
            ("Authorization".into(), "fixture auth".into()),
            ("Cookie".into(), "fixture=cookie".into()),
            ("X-Fixture-Key".into(), "secret-only-fixture".into()),
        ])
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

    fn admission_job(id: &str) -> DownloadJob {
        DownloadJob {
            id: id.into(),
            title: "synthetic title".into(),
            files: vec![crate::bridge::DownloadFile {
                url: "https://example.invalid/video.mp4?opaque=fixture".into(),
                path: "movie.mp4".into(),
                kind: FileKind::Video,
                headers: BTreeMap::new(),
                upstream_headers: None,
                torrent: None,
                usenet: None,
                choose: None,
            }],
            texts: Vec::new(),
        }
    }

    fn admission_queue(name: &str) -> (Queue, mpsc::Receiver<Outbound>) {
        let path = test_path(name);
        let folder = path.parent().unwrap().to_path_buf();
        let (events, _received) = mpsc::channel();
        let (output, messages) = mpsc::channel();
        let queue = Queue {
            folder,
            concurrent: 0, // Inspect admission without opening a network connection.
            jobs: Vec::new(),
            rejected: BTreeSet::new(),
            running: HashMap::new(),
            removing: HashMap::new(),
            speeds: HashMap::new(),
            events,
            emit: Box::new(move |event| output.send(event).unwrap()),
            state_file: path.with_extension("json"),
            shared: Arc::new(Mutex::new(Shared::default())),
            agent: agent(),
        };
        (queue, messages)
    }

    fn admission_state(messages: &mpsc::Receiver<Outbound>) -> Vec<DownloadStatus> {
        match messages.recv_timeout(Duration::from_secs(1)).unwrap() {
            Outbound::DownloadState { jobs, .. } => jobs,
            _ => panic!("Expected a correlated download state"),
        }
    }

    #[test]
    fn validates_one_real_video_and_rejects_path_aliases() {
        let mut item = admission_job("valid-id");
        assert!(check(&item).is_ok());
        for extension in VIDEO_EXTENSIONS {
            item.files[0].path = format!("movie.{extension}");
            assert!(check(&item).is_ok());
        }
        item.files[0].path = "movie.json".into();
        assert!(check(&item).is_err());
        item.files[0].path = "movie.mp4".into();
        item.files.push(item.files[0].clone());
        assert!(check(&item).is_err());
        item.files.pop();
        item.texts.push(crate::bridge::DownloadText {
            path: "MOVIE.mp4".into(),
            text: "never overwrite the video".into(),
        });
        assert!(check(&item).is_err());
        item.texts.clear();
        item.files[0].kind = FileKind::Image;
        assert!(check(&item).is_err());
        item.files[0].kind = FileKind::Video;
        item.files[0].url = "https://user:password@example.invalid/video.mp4".into();
        assert!(check(&item).is_err());
        item.files[0].url = "http://example.invalid/video.mp4?opaque=fixture".into();
        assert!(check(&item).is_ok());
    }

    #[test]
    fn rejected_id_gets_safe_terminal_ack_without_saved_spec_or_file_removal() {
        let (mut queue, messages) = admission_queue("admission-ack");
        let original = queue.folder.join("movie.mp4");
        fs::write(&original, b"unrelated fixture").unwrap();
        let mut invalid = admission_job("rejected-id");
        invalid.title = "secret-title-fixture".into();
        invalid.files[0].url = "secret-url-fixture".into();
        invalid.files[0].path = "secret-path-fixture/movie.mp4".into();
        queue.command(Command::Add(vec![DownloadAddRow::Job(invalid.clone())]));
        let states = admission_state(&messages);
        assert_eq!(states.len(), 1);
        let failed = &states[0];
        assert_eq!(failed.id, "rejected-id");
        assert_eq!(failed.state, "failed");
        assert_eq!(failed.error.as_deref(), Some(REJECTED_REQUEST));
        assert_eq!(failed.bytes, 0);
        assert!(failed.total.is_none() && failed.video.is_none() && failed.subtitles.is_empty());
        assert!(queue.jobs.is_empty() && queue.running.is_empty());
        assert!(
            !fs::read_to_string(&queue.state_file)
                .unwrap()
                .contains("secret-")
        );
        queue.command(Command::Retry("rejected-id".into()));
        assert_eq!(admission_state(&messages)[0].state, "failed");
        queue.command(Command::Resume("rejected-id".into()));
        assert_eq!(admission_state(&messages)[0].state, "failed");
        queue.command(Command::Remove {
            id: "rejected-id".into(),
            files: true,
        });
        assert!(admission_state(&messages).is_empty());
        assert_eq!(fs::read(&original).unwrap(), b"unrelated fixture");
        // Explicit corrected Add can reuse the ID; invalid Add never creates a job.
        queue.command(Command::Add(vec![DownloadAddRow::Job(invalid)]));
        assert_eq!(admission_state(&messages)[0].state, "failed");
        queue.command(Command::Add(vec![DownloadAddRow::Job(admission_job(
            "rejected-id",
        ))]));
        assert_eq!(admission_state(&messages)[0].state, "queued");
        assert!(queue.rejected.is_empty());
        fs::remove_dir_all(&queue.folder).unwrap();
    }

    #[test]
    fn invalid_ids_and_unknown_errors_never_escape_to_state() {
        let (mut queue, messages) = admission_queue("admission-errors");
        queue.command(Command::Add(vec![DownloadAddRow::Job(admission_job(
            "invalid://secret-id",
        ))]));
        match messages.recv_timeout(Duration::from_secs(1)).unwrap() {
            Outbound::Error { message } => assert_eq!(message, REJECTED_REQUEST),
            _ => panic!("Expected generic error for invalid ID"),
        }
        assert!(admission_state(&messages).is_empty());
        queue.command(Command::Add(vec![DownloadAddRow::Job(admission_job(
            "accepted",
        ))]));
        assert_eq!(admission_state(&messages)[0].state, "queued");
        queue.finished(
            "accepted",
            Err(Failure::Error(
                "https://secret.invalid/token?key=sensitive-fixture".into(),
            )),
        );
        assert_eq!(
            admission_state(&messages)[0].error.as_deref(),
            Some(DEVICE_ERROR)
        );
        assert!(
            !fs::read_to_string(&queue.state_file)
                .unwrap()
                .contains("sensitive-fixture")
        );
        for known in [
            "The server answered 401",
            "The server answered 403",
            "The server answered 429",
            "The server answered 503",
            "Source denied access (HTTP 403)",
            "Source timed out",
            "Source response was incomplete",
            "Source returned no downloadable media",
            UNSCOPED_HEADERS,
        ] {
            assert_eq!(safe_download_error(known), known);
        }
        assert_eq!(
            safe_download_error("unexpected EOF"),
            "Source response was incomplete"
        );
        assert_eq!(
            safe_download_error("The server answered 403 https://secret.invalid"),
            DEVICE_ERROR
        );
        assert_eq!(
            safe_io_error(&std::io::Error::other("secret path")),
            ACCESS_FILE_ERROR
        );
        assert_eq!(
            safe_io_error(&std::io::Error::from(std::io::ErrorKind::StorageFull)),
            "No space left on device"
        );
        assert_eq!(
            safe_io_error(&std::io::Error::from(std::io::ErrorKind::PermissionDenied)),
            "Permission denied"
        );
        fs::remove_dir_all(&queue.folder).unwrap();
    }

    #[test]
    fn malformed_bridge_rows_ack_valid_id_and_keep_good_siblings() {
        let (mut queue, messages) = admission_queue("bridge-ack");
        let good = serde_json::to_value(admission_job("good")).unwrap();
        let rescued = serde_json::to_value(admission_job("rescued")).unwrap();
        let invalid = |id| {
            serde_json::json!({
                "id":id, "title":"secret-title-fixture",
                "files":[{"path":"secret-path-fixture/movie.mp4",
                    "kind":"invalid-secret-kind", "url":"https://secret.invalid/fixture"}]
            })
        };
        let body = serde_json::json!({
            "type":"download-add",
            "jobs":[invalid("bad"),invalid("rescued"),rescued,good,invalid("good")]
        })
        .to_string();
        let Some(crate::bridge::Inbound::DownloadAdd { jobs }) = crate::bridge::parse(&body) else {
            panic!("Expected the mixed batch to decode");
        };
        queue.command(Command::Add(jobs));
        let states = admission_state(&messages);
        assert_eq!(states.len(), 3);
        assert_eq!(queue.jobs.len(), 2);
        assert_eq!(
            queue
                .rejected
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>(),
            vec!["bad"]
        );
        for id in ["good", "rescued"] {
            let status = states.iter().find(|s| s.id == id).unwrap();
            assert_eq!(status.state, "queued");
        }
        let bad = states.iter().find(|s| s.id == "bad").unwrap();
        assert_eq!(bad.state, "failed");
        assert_eq!(bad.error.as_deref(), Some(REJECTED_REQUEST));
        assert!(bad.video.is_none() && bad.subtitles.is_empty());
        assert!(
            !fs::read_to_string(&queue.state_file)
                .unwrap()
                .contains("secret-")
        );
        let unrelated = queue.folder.join("secret-path-fixture").join("movie.mp4");
        fs::create_dir_all(unrelated.parent().unwrap()).unwrap();
        fs::write(&unrelated, b"existing local file").unwrap();
        queue.command(Command::Remove {
            id: "bad".into(),
            files: true,
        });
        assert_eq!(admission_state(&messages).len(), 2);
        assert_eq!(fs::read(&unrelated).unwrap(), b"existing local file");
        fs::remove_dir_all(&queue.folder).unwrap();
    }

    #[test]
    fn ambiguous_and_unidentified_bridge_rows_never_get_an_id_ack() {
        let (mut queue, messages) = admission_queue("bridge-ambiguous");
        let good = serde_json::to_string(&admission_job("good")).unwrap();
        let body = format!(
            r#"{{"type":"download-add","jobs":[
                {{"id":"first","id":"second","title":"secret-fixture","files":[]}},
                null,
                {{"id":"invalid://secret","files":"not an array"}},
                {good}
            ]}}"#
        );
        let Some(crate::bridge::Inbound::DownloadAdd { jobs }) = crate::bridge::parse(&body) else {
            panic!("A bad row must not discard a valid sibling");
        };
        queue.command(Command::Add(jobs));
        for _ in 0..3 {
            match messages.recv_timeout(Duration::from_secs(1)).unwrap() {
                Outbound::Error { message } => assert_eq!(message, REJECTED_REQUEST),
                _ => panic!("Expected a safe uncorrelated rejection"),
            }
        }
        let states = admission_state(&messages);
        assert_eq!(states.len(), 1);
        assert_eq!(states[0].id, "good");
        assert_eq!(states[0].state, "queued");
        assert!(queue.rejected.is_empty());
        assert!(
            crate::bridge::parse(r#"{"type":"download-add","jobs":"secret-fixture"}"#).is_none()
        );
        assert!(
            crate::bridge::parse(r#"{"type":"download-add","jobs":["secret-fixture""#).is_none()
        );
        fs::remove_dir_all(&queue.folder).unwrap();
    }

    #[test]
    fn restored_duplicate_rows_keep_one_valid_job_and_no_shadow_rejection() {
        let (mut queue, messages) = admission_queue("restore-dedup");
        let folder = queue.folder.clone();
        let local = folder.join("movie.mp4");
        fs::write(&local, b"existing fixture").unwrap();
        let job = |id: &str, valid: bool, bytes: u64| {
            let mut spec = admission_job(id);
            if !valid {
                spec.files[0].path = "../unsafe/movie.mp4".into();
            }
            Job {
                spec,
                folder: folder.clone(),
                state: State::Paused,
                bytes,
                total: None,
                error: Some("https://secret.invalid/fixture".into()),
            }
        };
        let serialized = serde_json::to_vec(&Saved {
            folder: Some(folder.clone()),
            concurrent: Some(1),
            jobs: vec![
                job("late-valid", false, 1),
                job("early-valid", true, 2),
                job("late-valid", true, 3),
                job("early-valid", false, 4),
                job("early-valid", true, 5),
                job("orphanned", false, 6),
                job("invalid://id", false, 7),
            ],
        })
        .unwrap();
        queue.jobs = serde_json::from_slice::<Saved>(&serialized).unwrap().jobs;
        restore_jobs(&mut queue.jobs, &mut queue.rejected);
        assert_eq!(queue.jobs.len(), 2);
        assert_eq!(
            queue
                .jobs
                .iter()
                .map(|j| (j.spec.id.as_str(), j.bytes))
                .collect::<Vec<_>>(),
            vec![("early-valid", 2), ("late-valid", 3)]
        );
        assert!(
            queue
                .jobs
                .iter()
                .all(|j| j.error.as_deref() == Some(DEVICE_ERROR))
        );
        assert_eq!(
            queue
                .rejected
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>(),
            vec!["orphanned"]
        );
        queue.command(Command::List);
        let states = admission_state(&messages);
        assert_eq!(states.len(), 3);
        assert_eq!(
            states.iter().map(|j| &j.id).collect::<BTreeSet<_>>().len(),
            3
        );
        assert_eq!(states.iter().filter(|j| j.state == "failed").count(), 1);
        assert_eq!(fs::read(&local).unwrap(), b"existing fixture");
        fs::remove_dir_all(folder).unwrap();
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
                DownloadRequest::new(&url, &BTreeMap::new(), None),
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
        // partial identity is bound after the fixture URL is known.
        let url = fixture(
            b"",
            "416 Range Not Satisfiable",
            "Content-Range: bytes */1024\r\nContent-Length: 0\r\n",
        );
        seed_identity(&p, &url);
        assert!(matches!(
            fetch(
                &agent(),
                DownloadRequest::new(&url, &BTreeMap::new(), None),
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
        // partial identity is bound after the fixture URL is known.
        let url = fixture(
            &original[0..512],
            "206 Partial Content",
            "Content-Type: video/mp4\r\nContent-Range: bytes 0-511/1024\r\nContent-Length: 512\r\n",
        );
        seed_identity(&p, &url);
        assert!(matches!(
            fetch(
                &agent(),
                DownloadRequest::new(&url, &BTreeMap::new(), None),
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
            DownloadRequest::new(&url, &BTreeMap::new(), None),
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
        // partial identity is bound after the fixture URL is known.
        let url = fixture(
            &payload[512..],
            "206 Partial Content",
            "Content-Type: video/mp4\r\nContent-Range: bytes 512-1023/1024\r\nContent-Length: 512\r\nETag: \"fixture\"\r\n",
        );
        seed_identity(&p, &url);
        assert!(
            fetch(
                &agent(),
                DownloadRequest::new(&url, &BTreeMap::new(), None),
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
        // partial identity is bound after the fixture URL is known.
        let url = fixture(
            &payload[512..],
            "206 Partial Content",
            "Content-Type: video/mp4\r\nContent-Range: bytes 512-1023/1024\r\nContent-Length: 512\r\nETag: \"different\"\r\n",
        );
        seed_identity(&p, &url);
        assert!(
            fetch(
                &agent(),
                DownloadRequest::new(&url, &BTreeMap::new(), None),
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
    #[test]
    fn exact_origin_headers_are_preserved_but_cross_origin_headers_are_absent() {
        let (same, received) = capture_server(vec![
            (
                "302 Found".into(),
                "Location: /video\r\nContent-Length: 0\r\n".into(),
                vec![],
            ),
            ("200 OK".into(), "Content-Length: 0\r\n".into(), vec![]),
        ]);
        let _ = get(
            &agent(),
            &format!("{same}/file"),
            &provider_headers(),
            None,
            0,
            None,
            &AtomicBool::new(false),
        );
        assert!(receive(&received).contains("authorization: fixture auth"));
        assert!(receive(&received).contains("cookie: fixture=cookie"));
        let (dest, external) = capture_server(vec![(
            "200 OK".into(),
            "Content-Length: 0\r\n".into(),
            vec![],
        )]);
        let (entry, initial) = capture_server(vec![(
            "302 Found".into(),
            format!("Location: {dest}/file\r\nContent-Length: 0\r\n"),
            vec![],
        )]);
        assert!(
            get(
                &agent(),
                &format!("{entry}/file"),
                &provider_headers(),
                None,
                0,
                None,
                &AtomicBool::new(false)
            )
            .is_ok()
        );
        assert!(receive(&initial).contains("x-fixture-key: secret-only-fixture"));
        let forwarded = receive(&external);
        assert!(!forwarded.contains("authorization:"));
        assert!(!forwarded.contains("cookie:"));
        assert!(!forwarded.contains("x-fixture-key:"));
    }

    #[test]
    fn attested_provider_header_scope_is_separate_and_never_restored_after_bounce() {
        let p = test_path("attested-provider");
        let headers = provider_headers();
        assert_eq!(
            header_scope(&Url::parse("https://example.test/media").unwrap(), &headers).as_deref(),
            Some("db0abbcb15fe86f1f0360449a03450ce389e628f0dae3666b18d9736687fcf18")
        );
        let provider_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", provider_listener.local_addr().unwrap());
        let (third, third_requests) = capture_server(vec![(
            "302 Found".into(),
            format!(
                "Location: {origin}/final\r\nContent-Length: 0\r\nX-Venaryo-Download-Header-Scope: 1\r\n"
            ),
            vec![],
        )]);
        let payload = synthetic();
        let (provider, provider_requests) = capture_server_on(
            provider_listener,
            vec![
                (
                    "302 Found".into(),
                    "Location: /step\r\nContent-Length: 0\r\n".into(),
                    vec![],
                ),
                (
                    "302 Found".into(),
                    format!("Location: {third}/bounce\r\nContent-Length: 0\r\n"),
                    vec![],
                ),
                (
                    "200 OK".into(),
                    "Content-Type: video/mp4\r\nContent-Length: 1024\r\n".into(),
                    payload.clone(),
                ),
            ],
        );
        let scope = header_scope(&Url::parse(&provider).unwrap(), &headers).unwrap();
        let (entry, initial) = capture_server(vec![(
            "302 Found".into(),
            format!(
                "Location: {provider}/first\r\nX-Venaryo-Download-Source: 1\r\n{HEADER_SCOPE}: {scope}\r\nContent-Length: 0\r\n"
            ),
            vec![],
        )]);
        let first_party_auth =
            BTreeMap::from([("Authorization".into(), "server-only-fixture".into())]);
        assert!(
            fetch(
                &agent(),
                DownloadRequest::new(
                    &format!("{entry}/Items/test/Download?ApiKey=first-party-fixture"),
                    &first_party_auth,
                    Some(&headers)
                ),
                &p,
                &AtomicBool::new(false),
                true,
                |_, _| {}
            )
            .is_ok()
        );
        let first = receive(&initial);
        assert!(first.contains("authorization: server-only-fixture"));
        assert!(first.contains("apikey=first-party-fixture"));
        assert!(first.contains("x-venaryo-download-header-scope: 1"));
        assert!(
            !first.contains("fixture auth")
                && !first.contains("cookie:")
                && !first.contains("x-fixture-key:")
        );
        for _ in 0..2 {
            let request = receive(&provider_requests);
            assert!(request.contains("authorization: fixture auth"));
            assert!(request.contains("cookie: fixture=cookie"));
            assert!(request.contains("x-fixture-key: secret-only-fixture"));
            assert!(!request.contains("server-only-fixture") && !request.contains("apikey="));
        }
        for request in [receive(&third_requests), receive(&provider_requests)] {
            assert!(
                !request.contains("authorization:")
                    && !request.contains("cookie:")
                    && !request.contains("x-fixture-key:")
            );
        }
        assert_eq!(fs::read(&p).unwrap(), payload);
        fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }

    #[test]
    fn mismatched_or_unmarked_provider_scope_does_not_reach_destination_or_leak_legacy_headers() {
        for marker in [
            "",
            "X-Venaryo-Download-Source: 1\r\nX-Venaryo-Download-Header-Scope: invalid\r\n",
        ] {
            let (dest, external) = capture_server(vec![(
                "200 OK".into(),
                "Content-Length: 0\r\n".into(),
                vec![],
            )]);
            let (entry, initial) = capture_server(vec![(
                "302 Found".into(),
                format!("Location: {dest}/file\r\n{marker}Content-Length: 0\r\n"),
                vec![],
            )]);
            let result = get(
                &agent(),
                &format!("{entry}/Items/test/Download?ApiKey=fixture-only"),
                &provider_headers(),
                None,
                0,
                None,
                &AtomicBool::new(false),
            );
            assert!(matches!(result, Err(Failure::Error(error)) if error == UNSCOPED_HEADERS));
            let request = receive(&initial);
            assert!(
                !request.contains("authorization:")
                    && !request.contains("cookie:")
                    && !request.contains("x-fixture-key:")
            );
            assert!(external.recv_timeout(Duration::from_millis(150)).is_err());
        }
    }

    #[test]
    fn authenticated_initial_busy_is_not_a_provider_failure() {
        let response = (
            "503 Service Unavailable".to_owned(),
            "Retry-After: 1\r\nContent-Length: 0\r\n".to_owned(),
            vec![],
        );
        let empty = BTreeMap::new();
        for (path, label) in [
            ("/Items/test/Download?ApiKey=fixture-only", "item"),
            ("/Items/test/File?ApiKey=fixture-only", "item-file"),
            (
                "/Venaryo/Downloads/test/File?ApiKey=fixture-only",
                "artifact",
            ),
        ] {
            let (origin, requests) = capture_server(vec![response.clone()]);
            let p = test_path(label);
            let result = fetch(
                &agent(),
                DownloadRequest::new(&format!("{origin}{path}"), &empty, None),
                &p,
                &AtomicBool::new(false),
                true,
                |_, _| {},
            );
            assert!(matches!(result, Err(Failure::Error(error)) if error == DOWNLOAD_BUSY));
            assert!(receive(&requests).contains("apikey=fixture-only"));
            assert!(!p.exists() && !part_of(&p).exists());
            fs::remove_dir_all(p.parent().unwrap()).unwrap();
        }
        assert_eq!(safe_download_error(DOWNLOAD_BUSY), DOWNLOAD_BUSY);

        // A non-server URL or unauthenticated lookalike keeps the source 503.
        for path in ["/Items/test/Download", "/provider/file?ApiKey=fixture-only"] {
            let (origin, _) = capture_server(vec![response.clone()]);
            let reached = get(
                &agent(),
                &format!("{origin}{path}"),
                &empty,
                None,
                0,
                None,
                &AtomicBool::new(false),
            )
            .ok()
            .unwrap();
            assert_eq!(reached.response.status(), 503);
            assert!(!reached.service_busy());
        }
        // Even a deliberately matching path, query, and Retry-After after
        // a provider redirect must not be labelled first-party busy.
        let (provider, _) = capture_server(vec![response]);
        let (entry, _) = capture_server(vec![(
            "302 Found".into(),
            format!(
                "Location: {provider}/Items/test/Download?ApiKey=provider-fixture\r\nX-Venaryo-Download-Source: 1\r\nContent-Length: 0\r\n"
            ),
            vec![],
        )]);
        let reached = get(
            &agent(),
            &format!("{entry}/Items/test/Download?ApiKey=fixture-only"),
            &empty,
            Some(&empty),
            0,
            None,
            &AtomicBool::new(false),
        )
        .ok()
        .unwrap();
        assert_eq!(reached.response.status(), 503);
        assert!(!reached.service_busy());
    }

    #[test]
    fn first_party_and_unmarked_auth_denials_fail_closed() {
        for (status, expected) in [
            ("401 Unauthorized", "The server answered 401"),
            ("403 Forbidden", "The server answered 403"),
        ] {
            let (origin, _) = capture_server(vec![(
                status.into(),
                "Content-Length: 0\r\n".into(),
                vec![],
            )]);
            let p = test_path(if status.starts_with("401") {
                "auth401"
            } else {
                "auth403"
            });
            let result = fetch(
                &agent(),
                DownloadRequest::new(
                    &format!("{origin}/Items/test/Download"),
                    &BTreeMap::new(),
                    None,
                ),
                &p,
                &AtomicBool::new(false),
                true,
                |_, _| {},
            );
            assert!(matches!(result, Err(Failure::Error(e)) if e==expected));
            fs::remove_dir_all(p.parent().unwrap()).unwrap();
        }
        for (marker, expected) in [
            ("", "The server answered 403"),
            (
                "X-Venaryo-Download-Source: 1\r\n",
                "Source denied access (HTTP 403)",
            ),
        ] {
            let (dest, _) = capture_server(vec![(
                "403 Forbidden".into(),
                "X-Venaryo-Download-Source: 1\r\nContent-Length: 0\r\n".into(),
                vec![],
            )]);
            let (entry, _) = capture_server(vec![(
                "302 Found".into(),
                format!("Location: {dest}/file\r\n{marker}Content-Length: 0\r\n"),
                vec![],
            )]);
            let p = test_path(if marker.is_empty() {
                "unmarked"
            } else {
                "marked"
            });
            let result = fetch(
                &agent(),
                DownloadRequest::new(
                    &format!("{entry}/Items/test/Download"),
                    &BTreeMap::new(),
                    None,
                ),
                &p,
                &AtomicBool::new(false),
                true,
                |_, _| {},
            );
            assert!(matches!(result,Err(Failure::Error(e)) if e==expected));
            fs::remove_dir_all(p.parent().unwrap()).unwrap();
        }
    }

    #[test]
    fn resource_change_with_same_etag_and_length_restarts_without_range() {
        let p = test_path("resource-change");
        let a = synthetic();
        let mut b = synthetic();
        b[32] = 42;
        fs::write(part_of(&p), &a[..512]).unwrap();
        seed_identity(&p, "http://127.0.0.1:1/old-resource");
        let (dest, external) = capture_server(vec![(
            "200 OK".into(),
            "Content-Type: video/mp4\r\nETag: \"fixture\"\r\nContent-Length: 1024\r\n".into(),
            b.clone(),
        )]);
        let (entry, initial) = capture_server(vec![(
            "302 Found".into(),
            format!(
                "Location: {dest}/new\r\nX-Venaryo-Download-Source: 1\r\nContent-Length: 0\r\n"
            ),
            vec![],
        )]);
        assert!(
            fetch(
                &agent(),
                DownloadRequest::new(
                    &format!("{entry}/Items/test/Download"),
                    &BTreeMap::new(),
                    None
                ),
                &p,
                &AtomicBool::new(false),
                true,
                |_, _| {}
            )
            .is_ok()
        );
        assert!(!receive(&initial).contains("if-range:"));
        let final_request = receive(&external);
        assert!(!final_request.contains("range:"));
        assert_eq!(fs::read(&p).unwrap(), b);
        fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }
}
