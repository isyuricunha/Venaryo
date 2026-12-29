# Venaryo Android TV acceptance matrix

The dedicated Android TV package targets Android 7+ on ARM devices with a
compatible Chromium 109+ WebView and native Android media support. It shares
the grouped Venaryo TV version with webOS, Tizen and Roku, not the mobile app
version. The Android TV design targets low-end 1–2 GB devices, remote operation
and 720p/1080p/4K-capable displays. Target does not mean certification.

## Evidence levels

| Environment | What can be concluded |
| --- | --- |
| Build/tests, manifest/ABI/signature checks | Package identity, artifact completeness, signed update compatibility, static constraints. |
| Browser with TV host stubs, constrained viewport/CPU | DOM, focus, routing, render behavior and mocked lifecycle. This is **not** real TV RAM, hardware decode, thermal or frame-pacing evidence. |
| Physical authorized ARM Android TV, TV box or compatible Fire OS | Installation, WebView support, native decoder selection, startup, memory, remote, stability, actual playback. |

Use self-created finite H.264/AAC clips, a generated HLS stream, a subtitle
fixture and authorized synthetic API accounts. No third-party copyrighted
media or production accounts are necessary for this matrix.

## Focused device and playback matrix

Test one 32-bit ARM/1 GB target (720p or 1080p), one 64-bit
ARM/2 GB target (1080p), and a 4K-capable ARM target if available. Record OS
build, API level, WebView version, process ABI, available RAM and display mode.
Fire OS uses Android-based models only; Vega OS is explicitly unsupported.
Do not infer installed OS bitness from the CPU model. Test the SDK floor and
unsupported WebView screen explicitly. For exact builds, install the matching
APK and the universal ARM APK on each architecture, verifying its package ID
and ABI. Uncertified codecs and hardware remain limitations.

| Area | Minimum acceptance |
| --- | --- |
| Remote & layout | D-pad and OK move focus predictably, Back restores prior focus or leaves the player correctly, keyboard/pairing dialogs return focus. No clipped controls at 720/1080/2160 render targets or zoom; no mouse-only action. |
| Home & catalog | Cold-start login or restored session; navigate, page and return to long synthetic shelves. Lazy imagery and bounded cache; no list-wide mounting, unnecessary background fetch, infinite loading, or crash when memory is low. Verify actual request count and mounted DOM on the synthetic large catalog. |
| Login & session | Normal credentials, Quick Connect where available, profile selection/PIN and switch, token persistence, explicit logout and server revoked session. No leak between profiles/accounts. Preserve server watch position. |
| Playback | Finite H.264/AAC at 720p and 1080p, and 4K clips on a capable device. Prove first frame, picture/audio, pause/resume, seeking, native decoder selected (hardware where supported), subtitles display and selection. Test deliberate unsupported codec/container and source timeout/error using fixtures: eligible fallback or bounded error, no unending playback spinner. On devices lacking a supported 4K decoder, report the limit instead of claiming support. |
| Update chain | Signed same-app-ID exact-ABI stable TV update, plus universal update when compatible. Verify release/version, bytes, SHA-256 and Android certificate; wrong package, mobile APK, unsigned/different signature, downgraded version and bad digest rejected. Permission-denied/cancel returns safely. Old grouped releases without Android TV manifest are not offered. Mobile update feed and existing installed package stay unchanged. |
| Resource pressure | Repeat cold start, browse/scroll, open details, play 30–60 seconds, quit player, reopen and idle. Compare identical local fixture and same device before/after (previous mobile client and dedicated TV variant); do not extrapolate desktop simulations. |

For a bounded before/after comparison, use three repetitions per available
device. Record median and worst cold start/first frame, peak and settled PSS
from `adb shell dumpsys meminfo <package>`, player decoder selected from
sanitized local app diagnostics, repeated browse latency/request count,
cache size and relevant process kills, stale UI stalls or dropped frames.
Keep warm vs cold sessions separate and record resolution/codec/subtitle
selection for each run. Do not report an emulator memory setting as the
app's measured RAM. A successful browser test or build is not a physical
TV performance result, and no actual device certification is claimed.
