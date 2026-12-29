#!/usr/bin/env python3
"""Exercise GIO -> an actual Linux binary -> GTK/WebKit (cold, starting and warm).

    dbus-run-session -- xvfb-run -a python3 test-linux-callback.py /path/to/venaryo-desktop

Only the temporary profile receives the synthetic callback. The page is a
local native-bridge fixture: no Discord account, server or external request.
This verifies the installed transport, not the provider's OAuth exchange.
"""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

APP_ID = "io.github.isyuricunha.venaryo"
MIME_TYPE = "x-scheme-handler/aiostreams"
LOCAL_SERVER = "https%3A%2F%2Fvenaryo-callback.invalid"
PAGE = """<!doctype html><meta charset="utf-8"><title>Callback test</title><script>
const native = window.aiostreamsApp;
if (native?.platform === "linux") {
  const mark = s => native.send({type: "web-error", message: "CALLBACK_TEST " + s});
  native.subscribe(message => {
    if (message.type !== "link") return;
    const url = new URL(message.url);
    const code = url.searchParams.get("code") || "";
    if (url.protocol !== "aiostreams:" || url.hostname !== "auth" ||
        url.searchParams.get("server") !== "https://venaryo-callback.invalid") return;
    if (code === "a".repeat(64)) mark("cold");
    if (code === "b".repeat(64)) mark("warm");
    if (code === "c".repeat(64)) mark("starting");
  });
  // The real sign-in requires S256 on this origin; never downgrade it.
  (async () => {
    if (!window.isSecureContext || !window.crypto?.subtle) return mark("no-secure-context");
    await crypto.subtle.digest("SHA-256", new Uint8Array(32));
    mark("ready");
    native.send({type: "links-ready"});
  })();
}
</script>"""


def check_call(argv, env):
    subprocess.run(argv, check=True, env=env, timeout=10, stdout=subprocess.DEVNULL)


def observed(data, label, timeout=30):
    logs = data / "Venaryo Desktop" / "logs"
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        results = [line.split("CALLBACK_TEST ", 1)[-1] for f in sorted(logs.glob("*.log"))
                   for line in f.read_text(errors="replace").splitlines() if "CALLBACK_TEST " in line]
        if "no-secure-context" in results:
            raise RuntimeError("WebKit did not expose the required secure context / Web Crypto")
        if label in results:
            return results
        time.sleep(0.1)
    raise RuntimeError(f"did not observe native bridge milestone: {label}")


def smoke(executable):
    executable = Path(executable).resolve(strict=True)
    if not os.access(executable, os.X_OK):
        raise RuntimeError("expected an executable Venaryo Linux binary")
    if not os.environ.get("DISPLAY") or not os.environ.get("DBUS_SESSION_BUS_ADDRESS"):
        raise RuntimeError("run inside dbus-run-session -- xvfb-run -a")
    with tempfile.TemporaryDirectory(prefix="venaryo-auth-", dir="/tmp") as folder:
        root = Path(folder)
        data = root / "data"
        apps = data / "applications"
        page = root / "web"
        updates = {
            "HOME": str(root / "home"), "XDG_CONFIG_HOME": str(root / "config"),
            "XDG_DATA_HOME": str(data), "XDG_CACHE_HOME": str(root / "cache"),
            "XDG_STATE_HOME": str(root / "state"), "XDG_RUNTIME_DIR": str(root / "run"),
        }
        for directory in (apps, page):
            directory.mkdir(parents=True, exist_ok=True)
        for val in updates.values():
            Path(val).mkdir(mode=0o700, parents=True, exist_ok=True)
        env = os.environ.copy()
        env.update(updates)
        (page / "index.html").write_text(PAGE)
        pidfile = root / "handlers"
        launcher = root / "launch"
        launcher.write_text(
            "#!/usr/bin/python3\n"
            "import os,pathlib,signal,subprocess,sys,time\n"
            f"root=pathlib.Path({folder!r})\n"
            f"os.environ.update({updates!r})\n"
            "pid=str(os.getpid())\n"
            "with (root/'handlers').open('a') as f: f.write(pid+'\\n')\n"
            f"child=subprocess.Popen([{str(executable)!r}, '--web-dir', {str(page)!r}, *sys.argv[1:]], start_new_session=True)\n"
            "try:\n"
            "    until=time.monotonic()+120\n"
            "    while child.poll() is None and root.is_dir() and not (root/'stop').exists() and time.monotonic()<until:\n"
            "        time.sleep(0.05)\n"
            "finally:\n"
            "    if child.poll() is None:\n"
            "        os.killpg(child.pid,signal.SIGTERM)\n"
            "        try: child.wait(timeout=2)\n"
            "        except subprocess.TimeoutExpired:\n"
            "            os.killpg(child.pid,signal.SIGKILL)\n"
            "            child.wait(timeout=2)\n"
            "    if root.is_dir(): (root/('closed-'+pid)).touch()\n"
        )
        launcher.chmod(0o700)
        entry = Path(__file__).resolve().parents[1] / "linux" / (APP_ID + ".desktop")
        original = entry.read_text()
        exec_field = "Exec=venaryo-desktop %u"
        if original.count(exec_field) != 1 or f"MimeType={MIME_TYPE};" not in original:
            raise RuntimeError("Linux desktop entry no longer forwards a URL to the app")
        (apps / entry.name).write_text(original.replace(exec_field, f"Exec={launcher} %u"))
        if shutil.which("update-desktop-database"):
            check_call(["update-desktop-database", str(apps)], env)
        check_call(["gio", "mime", MIME_TYPE, entry.name], env)

        def dispatch(char):
            check_call(["gio", "open", f"aiostreams://auth?code={char * 64}&server={LOCAL_SERVER}"], env)

        try:
            dispatch("a")
            # Act as a second browser activation while GTK is initializing. The
            # profile lock exists before the first page can promise readiness.
            lock = data / "Venaryo Desktop" / "instance.lock"
            deadline = time.monotonic() + 30
            while not lock.exists():
                if time.monotonic() >= deadline:
                    raise RuntimeError("first handler did not claim the test profile")
                time.sleep(0.01)
            dispatch("c")
            observed(data, "cold")
            observed(data, "starting")
            dispatch("b")
            marks = observed(data, "warm")
            if any(marks.count(x) != 1 for x in ("cold", "starting", "warm", "ready")):
                raise RuntimeError(f"unexpected number of page loads or callbacks: {marks!r}")
            if len(pidfile.read_text().splitlines()) != 3:
                raise RuntimeError("an activation did not launch the registered handler")
        finally:
            # Each private launcher owns its child and terminates only that
            # process group. No procfs inspection or guessed PID is needed.
            (root / "stop").touch()
            deadline = time.monotonic() + 8
            while pidfile.exists():
                pending = [pid for pid in pidfile.read_text().splitlines()
                           if not (root / ("closed-" + pid)).exists()]
                if not pending:
                    break
                if time.monotonic() >= deadline:
                    raise RuntimeError("a test launcher did not finish cleaning up its child")
                time.sleep(0.05)
        print("PASS: GIO delivered cold, startup and warm callbacks to one WebKit page and one profile.")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: test-linux-callback.py /path/to/venaryo-desktop")
    smoke(sys.argv[1])
