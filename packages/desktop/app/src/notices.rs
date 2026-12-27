//! Opt-in, per-user worker. It never opens a web view, loads mpv or receives
//! the user's login token. The lock is held for the lifetime of one poller.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const WORKER: &str = "--notice-worker";
const CONFIG: &str = "notice-device.json";
const SEEN: &str = "notice-revisions.json";

#[derive(Serialize, Deserialize, PartialEq, Eq)]
struct Device {
    owner: String,
    url: String,
    grant: String,
}
#[derive(Deserialize)]
struct Feed {
    items: Vec<Notice>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Notice {
    id: String,
    revision: u64,
    title: String,
    body: String,
    expires_at: Option<u64>,
}
#[derive(Default, Serialize, Deserialize)]
struct History {
    owner: String,
    seen: BTreeMap<String, u64>,
}

fn launcher() -> io::Result<PathBuf> {
    #[cfg(target_os = "linux")]
    if let Some(app) = std::env::var_os("APPIMAGE") {
        return Ok(PathBuf::from(app));
    }
    std::env::current_exe()
}

fn save(path: &Path, data: &impl Serialize) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    let mut opts = OpenOptions::new();
    opts.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp)?;
    file.write_all(&serde_json::to_vec(data)?)?;
    file.sync_all()?;
    drop(file);
    fs::rename(tmp, path)
}

fn read(dir: &Path) -> Option<Device> {
    serde_json::from_slice(&fs::read(dir.join(CONFIG)).ok()?).ok()
}

fn valid(url: &str, grant: &str) -> bool {
    !grant.is_empty()
        && grant.len() <= 8192
        && grant
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_=-".contains(&c))
        && url::Url::parse(url).is_ok_and(|u| {
            u.scheme() == "https"
                && u.username().is_empty()
                && u.password().is_none()
                && u.path().ends_with("/Venaryo/Notices/Device")
                && u.query().is_none()
                && u.fragment().is_none()
        })
}

#[cfg(target_os = "linux")]
fn startup(enable: bool) -> io::Result<()> {
    let dir = dirs::config_dir()
        .ok_or(io::ErrorKind::NotFound)?
        .join("autostart");
    let path = dir.join("venaryo-notices.desktop");
    if !enable {
        return remove(&path);
    }
    fs::create_dir_all(dir)?;
    let exe = launcher()?;
    let exe = exe.to_str().ok_or(io::ErrorKind::InvalidData)?;
    if exe.contains(['\n', '\r', '"', '\\', '`', '$']) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    fs::write(
        path,
        format!(
            "[Desktop Entry]\nType=Application\nName=Venaryo notifications\nExec=\"{}\" {WORKER}\nTerminal=false\n",
            exe.replace('%', "%%")
        ),
    )
}

#[cfg(target_os = "macos")]
fn startup(enable: bool) -> io::Result<()> {
    let dir = dirs::home_dir()
        .ok_or(io::ErrorKind::NotFound)?
        .join("Library/LaunchAgents");
    let path = dir.join("io.github.isyuricunha.venaryo.notices.plist");
    if !enable {
        return remove(&path);
    }
    fs::create_dir_all(dir)?;
    let exe = launcher()?
        .to_string_lossy()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    fs::write(
        path,
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>io.github.isyuricunha.venaryo.notices</string>
<key>ProgramArguments</key><array><string>{exe}</string><string>{WORKER}</string></array>
<key>RunAtLoad</key><true/><key>ProcessType</key><string>Background</string>
</dict></plist>"#
        ),
    )
}

#[cfg(windows)]
fn startup(enable: bool) -> io::Result<()> {
    use std::os::windows::process::CommandExt;
    let mut reg = Command::new(
        PathBuf::from(std::env::var_os("SystemRoot").ok_or(io::ErrorKind::NotFound)?)
            .join("System32/reg.exe"),
    );
    reg.creation_flags(0x08000000).args([
        if enable { "add" } else { "delete" },
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
        "/v",
        "VenaryoNotices",
        "/f",
    ]);
    if enable {
        reg.args(["/t", "REG_SZ", "/d"])
            .arg(format!("\"{}\" {WORKER}", launcher()?.display()));
    }
    if reg.output()?.status.success() || !enable {
        Ok(())
    } else {
        Err(io::Error::other("Startup registration failed"))
    }
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

// The UI and the worker are separate processes. Serialize changes to the
// grant and startup entry so a response for an old profile cannot clear a
// newer opt-in between checking the grant and deleting it.
fn device_lock(dir: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("notice-config.lock"))?;
    file.lock()?;
    Ok(file)
}

fn invalidate(
    dir: &Path,
    expected: &Device,
    unregister: impl FnOnce() -> io::Result<()>,
) -> io::Result<()> {
    let _guard = device_lock(dir)?;
    if read(dir).as_ref() == Some(expected) {
        remove(&dir.join(CONFIG))?;
        unregister()?;
    }
    Ok(())
}

pub fn configure(
    dir: &Path,
    action: &str,
    owner: String,
    url: String,
    grant: String,
) -> io::Result<bool> {
    if action == "status" {
        return Ok(read(dir).is_some_and(|d| d.owner == owner));
    }
    if action == "on" {
        if !valid(&url, &grant) || owner.is_empty() {
            return Ok(false);
        }
        fs::create_dir_all(dir)?;
    } else if !dir.is_dir() {
        return Ok(false);
    }
    let _guard = device_lock(dir)?;
    let current = read(dir);
    let same = current.as_ref().is_some_and(|d| d.owner == owner);
    if action == "off" || (action == "sync" && !same) {
        if current.is_some() {
            remove(&dir.join(CONFIG))?;
            startup(false)?;
        }
        return Ok(false);
    }
    if action == "on" {
        save(&dir.join(CONFIG), &Device { owner, url, grant })?;
    } else if action != "sync" || !same {
        return Ok(false);
    }
    let _ = remove(&dir.join("notice-worker.pause"));
    let result = startup(true).and_then(|()| {
        let mut child = Command::new(launcher()?)
            .arg(WORKER)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(true)
    });
    if result.is_err() {
        let _ = remove(&dir.join(CONFIG));
        let _ = startup(false);
    }
    result
}

#[derive(Debug, PartialEq, Eq)]
enum FeedError {
    Reauthorize,
    Retry,
}

fn fetch(device: &Device) -> Result<Feed, FeedError> {
    if !valid(&device.url, &device.grant) {
        return Err(FeedError::Retry);
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(25)))
        .build()
        .into();
    read_feed(&agent, device)
}

fn read_feed(agent: &ureq::Agent, device: &Device) -> Result<Feed, FeedError> {
    let mut response = agent
        .get(&device.url)
        .header("Authorization", format!("Bearer {}", device.grant))
        .call()
        .map_err(|e| match e {
            ureq::Error::StatusCode(401) => FeedError::Reauthorize,
            _ => FeedError::Retry,
        })?;
    // A valid grant can be temporarily denied during maintenance or a role
    // suspension (403). Never consume a feed from a refused request.
    if response.status() != 200 {
        return Err(FeedError::Retry);
    }
    serde_json::from_slice(
        &response
            .body_mut()
            .with_config()
            .limit(1_048_576)
            .read_to_vec()
            .map_err(|_| FeedError::Retry)?,
    )
    .map_err(|_| FeedError::Retry)
}

fn display(item: &Notice) -> bool {
    let mut notification = notify_rust::Notification::new();
    notification.summary(&item.title).appname("Venaryo");
    #[cfg(target_os = "linux")]
    notification
        .icon("io.github.isyuricunha.venaryo")
        .body(
            &item
                .body
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;"),
        )
        .action("default", "Open");
    #[cfg(not(target_os = "linux"))]
    notification.body(&item.body);
    #[cfg(windows)]
    notification.app_id("velopack.venaryo-desktop");
    let Ok(handle) = notification.show() else {
        return false;
    };
    let link = format!("aiostreams://notices/{}", item.id);
    thread::spawn(move || {
        handle.wait_for_action(move |action| {
            if action == "default" {
                #[cfg(target_os = "macos")]
                let _ = Command::new("/usr/bin/open").arg(link).spawn();
                #[cfg(not(target_os = "macos"))]
                if let Ok(exe) = launcher() {
                    let _ = Command::new(exe).arg(link).spawn();
                }
            }
        })
    });
    true
}

fn pending(item: &Notice, history: &History, now: u64) -> bool {
    item.id.len() == 36
        && item.id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
        && item.expires_at.is_none_or(|end| end > now)
        && history.seen.get(&item.id).copied().unwrap_or_default() < item.revision
}

fn poll(dir: &Path, device: &Device) {
    apply_reply(dir, device, fetch(device), || startup(false));
}

fn apply_reply(
    dir: &Path,
    device: &Device,
    reply: Result<Feed, FeedError>,
    unregister: impl FnOnce() -> io::Result<()>,
) {
    let feed = match reply {
        Ok(feed) => feed,
        Err(FeedError::Reauthorize) => {
            let _ = invalidate(dir, device, unregister);
            return;
        }
        Err(FeedError::Retry) => return,
    };
    let path = dir.join(SEEN);
    let mut history: History = fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    if history.owner != device.owner {
        history = History {
            owner: device.owner.clone(),
            ..History::default()
        };
    }
    for item in feed.items.into_iter().take(50) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        if !pending(&item, &history, now) {
            continue;
        }
        if read(dir).is_none_or(|d| d.grant != device.grant) {
            return;
        }
        if display(&item) {
            history.seen.insert(item.id, item.revision);
            if save(&path, &history).is_err() {
                return;
            }
        }
    }
}

#[cfg(windows)]
pub fn uninstall(dir: &Path) {
    let _ = remove(&dir.join(CONFIG));
    let _ = remove(&dir.join(SEEN));
    let _ = startup(false);
}

pub fn pause_for_update(dir: &Path) {
    if !dir.join(CONFIG).exists() {
        return;
    }
    if fs::write(dir.join("notice-worker.pause"), []).is_err() {
        return;
    }
    if let Ok(lock) = File::create(dir.join("notice-worker.lock")) {
        // Bound the wait even if the notification daemon is unresponsive.
        for _ in 0..300 {
            if lock.try_lock().is_ok() {
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
}

pub fn resume(dir: &Path) {
    if let Some(device) = read(dir) {
        let _ = configure(dir, "sync", device.owner, String::new(), String::new());
    }
}

pub fn run(dir: &Path) {
    let Ok(lock) = File::create(dir.join("notice-worker.lock")) else {
        return;
    };
    if lock.try_lock().is_err() {
        return;
    }
    #[cfg(target_os = "macos")]
    let _ = notify_rust::set_application("io.github.isyuricunha.venaryo");
    while let Some(device) = read(dir) {
        if dir.join("notice-worker.pause").exists() {
            return;
        }
        poll(dir, &device);
        let until = std::time::Instant::now() + Duration::from_secs(300);
        while std::time::Instant::now() < until {
            #[cfg(target_os = "macos")]
            {
                use objc2_core_foundation::{CFRunLoop, kCFRunLoopDefaultMode};
                // SAFETY: Apple's constant is valid for the duration of the process.
                CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, 2.0, false);
            }
            #[cfg(not(target_os = "macos"))]
            thread::sleep(Duration::from_secs(3));
            if dir.join("notice-worker.pause").exists()
                || read(dir).is_none_or(|d| d.grant != device.grant)
            {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn serve_once(status: u16) -> Result<Feed, FeedError> {
        use std::io::{BufRead, BufReader};
        use std::net::TcpListener;
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(4)))
                .unwrap();
            let mut request = BufReader::new(&stream);
            let mut line = String::new();
            loop {
                line.clear();
                if request.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                    break;
                }
            }
            let body = r#"{"items":[]}"#;
            write!(
                stream,
                "HTTP/1.1 {status} Fixture\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            ).unwrap();
        });
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .proxy(None)
            .max_redirects(0)
            .timeout_global(Some(Duration::from_secs(4)))
            .build()
            .into();
        let result = read_feed(
            &agent,
            &Device {
                owner: "profile".into(),
                url: format!("http://{addr}/Venaryo/Notices/Device"),
                grant: "fixture".into(),
            },
        );
        server.join().unwrap();
        result
    }

    #[test]
    fn only_unauthorized_feed_requires_new_consent() {
        assert!(serve_once(200).unwrap().items.is_empty());
        assert!(matches!(serve_once(401), Err(FeedError::Reauthorize)));
        for status in [403, 429, 503] {
            assert!(
                matches!(serve_once(status), Err(FeedError::Retry)),
                "{status}"
            );
        }
    }

    #[test]
    fn revoked_reply_clears_only_its_grant_and_status() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("venaryo-note-{}-{nonce}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let old = Device {
            owner: "profile".into(),
            url: "https://one.invalid/Venaryo/Notices/Device".into(),
            grant: "old".into(),
        };
        let new = Device {
            owner: old.owner.clone(),
            url: old.url.clone(),
            grant: "new".into(),
        };
        // The worker started with the old grant; the same user opted in again
        // while the old request was in flight. Its late 401 must do nothing.
        save(&dir.join(CONFIG), &new).unwrap();
        apply_reply(&dir, &old, serve_once(401), || panic!("new grant lost"));
        assert!(
            configure(
                &dir,
                "status",
                new.owner.clone(),
                String::new(),
                String::new()
            )
            .unwrap()
        );
        for status in [403, 429, 503] {
            apply_reply(&dir, &new, serve_once(status), || {
                panic!("conditional denial")
            });
            assert!(read(&dir).as_ref() == Some(&new));
        }
        let mut removed = 0;
        apply_reply(&dir, &new, serve_once(401), || {
            removed += 1;
            Ok(())
        });
        apply_reply(&dir, &new, serve_once(401), || {
            panic!("should unregister once")
        });
        assert_eq!(removed, 1);
        assert!(!configure(&dir, "status", new.owner, String::new(), String::new()).unwrap());
        fs::remove_file(dir.join("notice-config.lock")).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn only_secure_device_endpoints() {
        let path = "https://example.org/jellyfin/Venaryo/Notices/Device";
        assert!(valid(path, "opaque-token"));
        assert!(!valid(path, "bad\nheader"));
        assert!(!valid(&path.replace("https", "http"), "token"));
        assert!(!valid(&path.replace("Device", "Title"), "token"));
    }
    #[test]
    fn deduplicate_until_edited_or_expired() {
        let mut history = History::default();
        let mut item = Notice {
            id: "8fd71c15-55e9-4d37-96d8-847c344823a8".into(),
            revision: 1,
            title: String::new(),
            body: String::new(),
            expires_at: Some(120),
        };
        assert!(pending(&item, &history, 100));
        history.seen.insert(item.id.clone(), 1);
        assert!(!pending(&item, &history, 100));
        item.revision = 2;
        assert!(pending(&item, &history, 100));
        assert!(!pending(&item, &history, 120));
    }
}
