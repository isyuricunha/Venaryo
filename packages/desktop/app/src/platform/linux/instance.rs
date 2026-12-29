//! The kernel queues URL activations from the moment the profile is claimed.
//! GTK/mpv/WebKit may still be starting when the browser invokes a second copy.

use std::fs::{self, File, OpenOptions, Permissions, TryLockError};
use std::io::{self, ErrorKind, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{FileTypeExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::{SocketAddr, UnixListener, UnixStream};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

const SETUP_GRACE: Duration = Duration::from_secs(2);
const IO_TIMEOUT: Duration = Duration::from_secs(2);
const FOCUS_PREFIX: &str = "Venaryo-Window-Activation\n";
const MAX_STARTUP_ID: usize = 1024;

pub enum Activation {
    Link(String),
    Focus(String),
}

fn valid_startup_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_STARTUP_ID && !id.chars().any(char::is_control)
}

pub struct Instance {
    // Never share one web storage directory between independent GUI processes.
    _lock: File,
    pub listener: io::Result<UnixListener>,
}

pub fn claim(
    data_dir: &Path,
    link: Option<&str>,
    startup_id: Option<&str>,
) -> io::Result<Option<Instance>> {
    fs::create_dir_all(data_dir)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .mode(0o600)
        .open(data_dir.join("instance.lock"))?;
    // The on-disk endpoint remains <profile>/links.sock (also reachable by an
    // older process). Linux sun_path is short; Flatpak/long home paths are not.
    let direct = data_dir.join("links.sock");
    let directory = SocketAddr::from_pathname(&direct)
        .is_err()
        .then(|| File::open(data_dir).ok())
        .flatten();
    let path = directory.as_ref().map_or(direct, |dir| {
        std::path::PathBuf::from(format!("/proc/self/fd/{}/links.sock", dir.as_raw_fd()))
    });
    match lock.try_lock() {
        Ok(()) => Ok(Some(Instance {
            _lock: lock,
            // A filesystem without working Unix sockets must not prevent the
            // rest of the app (including Quick Connect) from opening.
            listener: bind(&path),
        })),
        Err(TryLockError::WouldBlock) => {
            let path = path.as_path();
            if let Some(link) = link {
                forward(path, link)?;
            }
            // Keep the URL byte-for-byte compatible with a running older copy.
            // Send the launcher's optional one-shot focus hint separately; old
            // copies ignore this non-URL and new ones keep it out of WebKit.
            if let Some(id) = startup_id.filter(|id| valid_startup_id(id)) {
                let _ = forward(path, &format!("{FOCUS_PREFIX}{id}"));
            }
            Ok(None)
        }
        Err(TryLockError::Error(e)) => Err(e),
    }
}

fn bind(path: &Path) -> io::Result<UnixListener> {
    // Only the lock owner may replace a socket left over after an exit.
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_socket() => fs::remove_file(path)?,
        Ok(_) => return Err(io::Error::other("the link endpoint is not a socket")),
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    let listener = UnixListener::bind(path)?;
    fs::set_permissions(path, Permissions::from_mode(0o600))?;
    Ok(listener)
}

fn forward(path: &Path, link: &str) -> io::Result<()> {
    // Two processes can enter claim simultaneously. Retry only connection
    // setup; never replay a URL after writing any bytes (codes are one-use).
    let deadline = Instant::now() + SETUP_GRACE;
    let mut stream = loop {
        match UnixStream::connect(path) {
            Ok(stream) => break stream,
            Err(e)
                if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused)
                    && Instant::now() < deadline =>
            {
                thread::sleep(Duration::from_millis(25));
            }
            Err(e) => return Err(e),
        }
    };
    stream.set_write_timeout(Some(IO_TIMEOUT))?;
    stream.write_all(link.as_bytes())
}

fn read_activation(mut stream: UnixStream) -> io::Result<Option<Activation>> {
    stream.set_read_timeout(Some(IO_TIMEOUT))?;
    let mut text = String::new();
    Read::by_ref(&mut stream)
        .take((crate::links::MAX_LEN + 1) as u64)
        .read_to_string(&mut text)?;
    if text.len() > crate::links::MAX_LEN {
        return Ok(None);
    }
    if let Some(id) = text.strip_prefix(FOCUS_PREFIX) {
        return Ok(valid_startup_id(id).then(|| Activation::Focus(id.to_owned())));
    }
    Ok(crate::links::accept(&text).map(Activation::Link))
}

pub fn listen(listener: UnixListener, deliver: impl Fn(Activation) + Send + 'static) {
    thread::spawn(move || {
        for attempt in listener.incoming() {
            match attempt {
                Ok(stream) => {
                    if let Ok(Some(event)) = read_activation(stream) {
                        deliver(event);
                    }
                }
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Scratch(PathBuf);
    impl Scratch {
        fn new(name: &str) -> Self {
            static ID: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "venaryo-links-{}-{}-{name}",
                std::process::id(),
                ID.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn kernel_queues_links_until_the_gui_and_web_page_are_ready() {
        let dir = Scratch::new("startup");
        let owner = claim(&dir.0, None, None).unwrap().unwrap();
        let urls = [
            "aiostreams://auth?code=synthetic&server=https%3A%2F%2Fexample.test",
            "aiostreams://search?q=one%2Btwo",
        ];
        for url in urls {
            // No GUI event loop and not even an accepting thread yet.
            assert!(claim(&dir.0, Some(url), None).unwrap().is_none());
        }
        let mut inbox = crate::links::Inbox::default();
        for _ in urls {
            let s = owner.listener.as_ref().unwrap().accept().unwrap().0;
            let Some(Activation::Link(url)) = read_activation(s).unwrap() else {
                panic!()
            };
            assert!(inbox.receive(url).is_none());
        }
        assert_eq!(inbox.ready(), urls);
        inbox.page_loading();
        assert!(inbox.ready().is_empty());
    }

    #[test]
    fn sends_native_activation_separately_from_the_original_url() {
        let dir = Scratch::new("focus");
        let owner = claim(&dir.0, None, None).unwrap().unwrap();
        let url = "aiostreams://auth?code=synthetic#unchanged";
        assert!(
            claim(&dir.0, Some(url), Some("synthetic_Wayland-token"))
                .unwrap()
                .is_none()
        );
        let mut plain = String::new();
        owner
            .listener
            .as_ref()
            .unwrap()
            .accept()
            .unwrap()
            .0
            .read_to_string(&mut plain)
            .unwrap();
        assert_eq!(plain, url); // A pre-upgrade receiver still gets the unmodified URL.
        let e = read_activation(owner.listener.as_ref().unwrap().accept().unwrap().0).unwrap();
        assert!(matches!(e, Some(Activation::Focus(id)) if id == "synthetic_Wayland-token"));
        assert!(!valid_startup_id("bad\nvalue"));
        assert!(!valid_startup_id(&"a".repeat(MAX_STARTUP_ID + 1)));
    }

    #[test]
    fn supports_long_profile_paths_and_stale_sockets_without_clobbering_files() {
        let dir = Scratch::new("length");
        let long = dir.0.join("x".repeat(128));
        let first = claim(&long, None, None).unwrap().unwrap();
        let path = long.join("links.sock");
        assert!(fs::symlink_metadata(&path).unwrap().file_type().is_socket());
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        drop(first);
        let owner = claim(&long, None, None).unwrap().unwrap();
        assert!(
            claim(&long, Some("aiostreams://home"), None)
                .unwrap()
                .is_none()
        );
        assert!(
            matches!(read_activation(owner.listener.as_ref().unwrap().accept().unwrap().0).unwrap(),
            Some(Activation::Link(url)) if url == "aiostreams://home")
        );
        drop(owner);
        fs::remove_file(&path).unwrap();
        fs::write(&path, b"not a socket").unwrap();
        let degraded = claim(&long, None, None).unwrap().unwrap();
        assert!(degraded.listener.is_err());
        assert!(claim(&long, None, None).unwrap().is_none()); // still single-instance
        assert_eq!(fs::read(&path).unwrap(), b"not a socket");
    }

    #[test]
    fn can_forward_while_the_lock_owner_is_still_binding() {
        let dir = Scratch::new("binding");
        let lock = File::create(dir.0.join("instance.lock")).unwrap();
        lock.try_lock().unwrap();
        thread::scope(|scope| {
            let (tx, rx) = std::sync::mpsc::channel();
            let path = &dir.0;
            let second = scope.spawn(move || {
                tx.send(()).unwrap();
                claim(path, Some("aiostreams://notices"), None)
                    .unwrap()
                    .is_none()
            });
            rx.recv().unwrap();
            thread::sleep(Duration::from_millis(90));
            let listener = UnixListener::bind(dir.0.join("links.sock")).unwrap();
            assert!(second.join().unwrap());
            assert!(matches!(
                read_activation(listener.accept().unwrap().0).unwrap(),
                Some(Activation::Link(url)) if url == "aiostreams://notices"
            ));
        });
    }

    #[test]
    fn never_signals_success_if_a_locked_profile_cannot_receive_its_callback() {
        let dir = Scratch::new("unreachable");
        let lock = File::create(dir.0.join("instance.lock")).unwrap();
        lock.try_lock().unwrap();
        assert!(claim(&dir.0, Some("aiostreams://auth"), None).is_err());
    }

    #[test]
    fn rejects_invalid_or_oversized_frames_without_passing_partial_links() {
        for value in [
            String::from("https://example.test"),
            format!("aiostreams://{}", "x".repeat(crate::links::MAX_LEN)),
            format!("{FOCUS_PREFIX}bad\nvalue"),
        ] {
            let (rx, mut tx) = UnixStream::pair().unwrap();
            tx.write_all(value.as_bytes()).unwrap();
            drop(tx);
            assert!(read_activation(rx).unwrap().is_none());
        }
    }
}
