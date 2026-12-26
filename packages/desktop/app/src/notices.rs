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

#[derive(Serialize, Deserialize)]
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

pub fn configure(
    dir: &Path,
    action: &str,
    owner: String,
    url: String,
    grant: String,
) -> io::Result<bool> {
    let current = read(dir);
    let same = current.as_ref().is_some_and(|d| d.owner == owner);
    if action == "status" {
        return Ok(same);
    }
    if action == "off" || (action == "sync" && !same) {
        if current.is_some() {
            remove(&dir.join(CONFIG))?;
            startup(false)?;
        }
        return Ok(false);
    }
    if action == "on" {
        if !valid(&url, &grant) || owner.is_empty() {
            return Ok(false);
        }
        fs::create_dir_all(dir)?;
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

fn fetch(device: &Device) -> Option<Feed> {
    if !valid(&device.url, &device.grant) {
        return None;
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(25)))
        .build()
        .into();
    let mut response = agent
        .get(&device.url)
        .header("Authorization", format!("Bearer {}", device.grant))
        .call()
        .ok()?;
    if response.status() != 200 {
        return None;
    }
    serde_json::from_slice(
        &response
            .body_mut()
            .with_config()
            .limit(1_048_576)
            .read_to_vec()
            .ok()?,
    )
    .ok()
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
    let Some(feed) = fetch(device) else {
        return;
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
