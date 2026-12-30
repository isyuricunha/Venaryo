# Venaryo development backlog

Planned work, not a release commitment. Keep playback reliability, hardware decoding and the low-resource TV profile intact while improving browsing and input usability. Priorities below are proposed for future implementation.

## P1 — TV catalog browsing and content density

**Status:** Open · **Scope:** Android TV, Android TV boxes and compatible Fire OS; review shared TV/web UI impact.

**Observed:** The current optimized TV catalog exposes too few titles in each horizontal shelf on an entry-level TV box. The player is performing well, but browsing feels unnecessarily restricted.

- [ ] Inspect the existing TV device policy, catalog limits, addon pagination, shelf rendering and image-loading behavior. Distinguish too few fetched titles from too few visible cards or a layout/focus issue.
- [ ] Improve usable shelf density and allow users to continue browsing beyond the initial batch. Fetch more pages before the focused item reaches the end when the source supports pagination; avoid duplicate requests and titles, and handle exhausted or failed pages.
- [ ] Virtualize or recycle horizontal and vertical lists where appropriate. Retain a small, measured overscan window rather than keeping the entire catalog mounted. Do not impose an arbitrary total shelf cap simply to limit rendered cards.
- [ ] Request appropriately sized posters, prefetch a bounded number in the direction of navigation, cancel obsolete requests and evict unused decoded assets from memory.
- [ ] Tune pagination, overscan, image/cache budgets and request concurrency for low-memory devices; retain sensible defaults for stronger devices. Measure before choosing limits.
- [ ] Preserve the focused item, shelf/scroll position and loaded catalog state when returning from title details or playback. Avoid rebuilding or refetching the entire catalog unnecessarily.
- [ ] Evaluate public Netflix TV engineering material and Prime Video/Fire TV browsing behavior as performance and usability references, not as designs to copy. Keep Venaryo's own visual identity and shared client architecture.

**Acceptance criteria**

- [ ] Users can reach additional titles in a long shelf using the D-pad and mouse, with no premature cutoff when more content is available.
- [ ] Initial rendering remains responsive; repeated navigation has no focus traps, duplicate cards, unexpected scroll jumps or unbounded memory/cache growth.
- [ ] Compare before/after input-to-render latency, initial catalog load time, frame times, memory (including process PSS and image memory where measurable), and network request counts on a physical entry-level Android 11/Amlogic TV box.
- [ ] Validate long shelves, rapid navigation, missing poster/error cases, catalog pagination, and returning from the player. No meaningful regression in playback or mobile/desktop browsing.

## P1 — Mouse and scroll-wheel support on Android TV / TV boxes

**Status:** Open · **Scope:** Android TV and Android TV boxes (USB/Bluetooth mouse); compatible Fire OS where pointer input is available. D-pad remains a fully supported primary input.

**Observed:** Mouse navigation is usable as an alternative to the remote, but the existing player volume-by-wheel behavior does not work on the tested TV box.

- [ ] Reproduce with a physical mouse and trace native Android input through the activity, player surface, WebView and shared web-shell handlers. Check `MotionEvent.ACTION_SCROLL`, `AXIS_VSCROLL`, `AXIS_HSCROLL`, generic motion dispatch and DOM `wheel` delivery. A missing/consumed native event is a hypothesis, not a confirmed cause.
- [ ] Restore scroll-up to increase volume and scroll-down to decrease volume over the active video/player area using the existing volume semantics and indicator. Clamp values, respect mute and system/application volume behavior, and prevent double-handling by native and web layers.
- [ ] Add a visible player volume button with a 0–100% slider and mute/unmute that restores the previous nonzero level. Persist the preferred volume per device where supported; keep the on-screen control and wheel synchronized. Use native playback volume capabilities, including system volume where required, without transcoding or changing the selected audio track. Support mouse, D-pad, touch and keyboard across web, desktop, mobile and TV where supported.
- [ ] Support conventional vertical scrolling through catalog pages and horizontal scrolling within shelves using the appropriate wheel axis or a deliberate context-aware mapping. Do not accidentally change volume while browsing or block a scrollable settings/track-selection overlay.
- [ ] Make all actionable cards, buttons, menus, dialogs, seek bar and player controls accessible through pointer hover and click; ensure visual focus and selection remain clear.
- [ ] Reveal playback controls on pointer movement, then hide the pointer and controls after inactivity where supported, without trapping input or hiding an active menu.
- [ ] Switch seamlessly between mouse, D-pad and existing touch/keyboard input where supported; preserve focus and avoid requiring restart, remote-only actions, or device-specific hacks.
- [ ] Keep the native/web bridge compatible and avoid changing the playback engine or disabling hardware decoding to fix input behavior.

**Acceptance criteria**

- [ ] Physical mouse wheel reliably adjusts volume in both directions, including at volume limits and after seeking, toggling fullscreen, opening/closing overlays and resuming playback.
- [ ] The on-screen volume control can adjust and mute/unmute playback independently of the mouse wheel, stays synchronized with actual playback volume, and remains usable after source recovery, fullscreen transitions and reopening the player. Verify persistence where supported and respect platform volume restrictions.
- [ ] Mouse-only users can browse, open a title, start playback, control playback, change audio/subtitles and return to the catalog; D-pad-only users can complete the same flows.
- [ ] Test regular wheel, horizontal wheel where available, clicks, hover, rapid input and switching back to a remote. Add automated event-routing/volume regressions and validate native behavior on hardware, not just synthetic browser events.
- [ ] Verify the standard Android app and dedicated Android TV build; check Fire OS where hardware is available and retain its controller-first navigation requirements.

## P2 — TV performance baseline and regression matrix

**Status:** Open · **Scope:** Physical low-end Android TV/TV boxes first; extend to other TV targets as hardware becomes available.

Reference observations from a real entry-level Amlogic TV box using ExoPlayer, H.264 High/SDR and hardware video decoding (`OMX.amlogic.avc.decoder.awesome2`):

| Measurement | 480p sample | 1080p sample |
| --- | ---: | ---: |
| Video bitrate | 1.6 Mbps | 1.5 Mbps |
| Application CPU (one core = 100%) | 40% | 44% |
| Java memory | 23.7 MB | 18.4 MB |
| Native memory | 51.4 MB | 151 MB |
| Displayed / dropped frames | 4,296 / 14 | 613 / 0 |

These are short, uncontrolled snapshots from different streams, not comparable sustained benchmarks. Java plus native heap readings are not total process RAM. The 1080p sample has a low bitrate. The observations are encouraging, but do not establish sustained performance.

- [ ] Record app/build variant, OS, RAM, codec, bitrate, frame rate, playback mode, buffering, CPU, process memory and dropped frames using authorized test media.
- [ ] Run sustained 480p and 1080p H.264 tests, including higher-bitrate 1080p (e.g. 8–15 Mbps), and HEVC/H.265 where supported. Confirm hardware decoding; exercise seeking, audio/subtitle tracks, source recovery and background/foreground resume.
- [ ] Verify that repeated catalog/player transitions release resources and retain the correct focus and playback state. Investigate any reproduced audio-without-video issue after returning from background separately.
- [ ] Compare builds using the same device, test media and conditions before adjusting resource limits. Preserve Direct Play and hardware acceleration unless a demonstrated compatibility issue requires a fallback.
- [ ] Treat regression-free playback, responsive navigation and bounded memory usage as release acceptance goals; do not claim physical device coverage for untested hardware.

## Research references

- [Netflix TechBlog: Bringing Rich Experiences to Memory-Constrained TV Devices](https://netflixtechblog.com/bringing-rich-experiences-to-memory-constrained-tv-devices-6de771eabb16) — memory budgeting and TV performance metrics.
- [Android TV: scrollable layouts and focus](https://developer.android.com/training/tv/playback/compose/lists) — platform guidance; apply the principles to the existing Venaryo WebView/shared web UI rather than migrating UI frameworks without evidence.
- [Android MotionEvent: ACTION_SCROLL](https://developer.android.com/reference/android/view/MotionEvent#ACTION_SCROLL) — native scrolling semantics.
- [Amazon Fire TV: design and user experience](https://developer.amazon.com/docs/fire-tv/design-and-user-experience-guidelines) and [mouse pointers](https://www.developer.amazon.com/docs/fire-tv/customize-mouse-pointer) — TV navigation and pointer compatibility guidance.
