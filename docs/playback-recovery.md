# Browser playback recovery

Automatic startup recovery and mediated preparation are independent. A fresh,
unnamed **Play** action on a film or episode in the same-origin HTTPS web player
can advance to five ordered alternates by default when the renderer chain reports a terminal
startup failure. This is not an HTTP health verdict: it does not mark an addon
globally unhealthy, reorder a shared stream list, or change saved preferences.
Play picks the first ranked version when no preference exists. An explicit
profile, administrator or legacy choice to open the picker still wins; manual
selection remains available even when automatic playback is enabled.

If an authenticated named lookup no longer offers the last version, a scoped
browser Continue action may automatically choose another freshly offered source
at the original bookmark. It requires the earlier successfully played version's
verified runtime and known audio/subtitle role facts. The selected audio role
must be unambiguous, either because the engine identified its actual selection
or because all the original audio tracks have the same semantic role. The
replacement must offer only that audio role; a matching secondary language
does not prove that the browser will select it rather than the default. Unknown
audio, subtitle-only metadata, ambiguous multilingual bookmarks, or duration
estimates cannot authorize a remembered source replacement.
Same-source retries and zero-position playback retain their ordinary behavior.
Remembered evidence is stored locally by viewer, server and title (finite duration and fixed-size
track-role hashes, no media URLs or credentials). Version 2 role hashes use
the renderer's canonical spelling for equivalent language tags and missing
titles; older hashes retain exact-spelling compatibility only. The replacement must match
those facts in both the new ranked list and its own fresh named response. Equal
catalog duration alone is not evidence. When evidence is absent, incompatible,
or expires with the action, **Other versions** preserves the bookmark and
nothing starts until the viewer chooses. Previously remembered entries without
measured evidence continue to use the choices flow. The stale marker belongs to
that viewer, server, title and saved version; opening a copied URL or choosing a
version manually cannot set it. Successfully playing a version replaces the
remembered entry. If the old version returns in the picker, choosing it
explicitly opens a fresh named lookup even at the same bookmark and address.
For live TV, a channel change with a known unavailable version opens choices
while leaving the current channel playing until the viewer picks a replacement.

For same-origin browser **Next episode** and **Previous episode** actions without
a playlist, the existing carried binge-group version remains the first choice.
If it fails or vanishes, the new episode owns its own bounded automatic action.
The viewer's first-version fallback policy determines which versions are
eligible before considering remembered history or matching timeline evidence.
Binge-only mode retains the single-version exception; it never allows a saved
outside-group ID to override the policy when several versions exist. Captured
ordered IDs are
reconciled against each authenticated version list; duplicate IDs and
already attempted versions never start again in that action. An eligible cached
list is reused without new discovery. Only when it has no compatible candidate
does automatic recovery request fresh discovery, within the same attempt and
time budgets. All unopened automatic handoffs share one refresh budget; a
later incident after genuine playback gets a new one. A server advertising
refreshVersions receives an explicit addon refresh; older servers receive only
a fresh client query. A canceled or expired lookup cannot initiate it. A disappearing
failed source does not discard every remaining eligible source. A replacement
that goes missing before its renderer opens consumes an attempt and keeps the
same recovery deadlines and timeline restrictions rather than beginning a new
action. When its remaining candidates cannot be proven compatible, the viewer
can open the versions at the preserved bookmark. Explicit
versions, copied links, live TV, external/native clients, party queues and local
downloads retain their existing routes. Short-lived client failure observations
are scoped to the viewer/server session rather than a process-wide title ID.

Automatic remux preparation is negotiated separately. The authenticated web
client may request it for movies, and for episodes only when the server also
advertises `VenaryoAutomaticMediatedEpisodes`. For an episode the resolver
requires a matching video ID in its non-live parent metadata. A channel, guide,
missing metadata, or active subtitle provider leaves the ordinary route in
place. No unseen source is promoted and no software encoder starts during
discovery. Discovery, media inspection, and authorization share one ten-second
preparation budget. A shared lookup can finish later but cannot start a probe
or hand off a lease after that deadline. Accepted leases retain their ordinary
playback lifetime. If preparation is declined, native playback remains available.

Continue keeps its saved position and remembered source without requesting
fresh unnamed preparation. A later source change must meet the timeline checks
above and below. Explicitly selected sources, playlists, external players, and manually
chosen quality do not enter automatic stall switching. Live channels use their
own reconnect policy. A replacement is named, and only an exact, single-use
in-memory handoff may carry the remaining automatic startup budget to that
route. The action defaults to six distinct sources (the initial selection plus five alternates).
Set `VENARYO_STARTUP_SOURCES` to a total from 1 to 12 in the environment or
choose Automatic web playback sources in the Jellyfin settings. The client
captures the limit at Play. New alternate transitions have a 90-second deadline.
Once frames have started, that deadline does not end the playback or constrain
later recovery. Before the first frame, both the current automatic opening and
further automatic transitions honor the remaining time.
The action cannot revisit a failed ID, restart automatic mediated preparation,
or persist its authorization in a URL. Recovery is subject to the user's
failover setting and is abandoned if the action changes or its deadline expires.

Opening gets 20 seconds of foreground idle time. Verified activity from the
current renderer (a trusted native resource-loading event, an increase in
actual bytes on the current HLS fragment or part, or advancing readiness/buffering) can defer an idle decision without
claiming playback started. A source with data still arriving has a hard
38-second limit from its first automatic renderer open, not a new 38 seconds
per signal or renderer. Visibility changes, seeks and native rescheduling
cannot extend that deadline. A hard timeout retires the opening renderer
before looking for an alternate; a late frame from that renderer or a named
response or authorization received after the global cutoff cannot start
playback. Paused or hidden players do not switch on this timer. Explicit
retries remain available. A retry of a prepared opening resolves that exact
version afresh without recycling its discarded grant or inheriting an
expired automatic budget. Definitive errors still take the immediate path.
Native HLS stacks can hide segment progress until the first frame, or download
the first fragment twice. The same-origin, automatic VOD path can prefer MSE
so it observes bytes from its actual fragment loader. A startup rejection can
fall back once to an available native renderer without renewing the deadline,
but only when renderer capability, parsing or an opaque transport can differ.
A known HTTP error, a transport timeout or a decryption/key error does not
repeat the same URL through native HLS. An authenticated automatic opening
with one rendition does not re-request an explicitly refused/missing
segment; multi-rendition failover and normal bounded retries for transient
delivery errors remain in the HLS library.
Manual, cross-origin and live playback do not enter that preference. A
remaining native HLS path gets up to 30 seconds if it reports neither progress
nor a trusted stall. Once activity is observable, or the native renderer
reports a stall, the normal 20-second idle window applies. On the HLS.js XHR
path, successful media-request byte counts can also cover later low-latency
parts that do not emit a new fragment-loading event. Manifest requests,
non-media data and HTTP error response bodies do not extend the window. The
browser never infers byte
progress from an opaque response or makes a duplicate probe.
Only actual frames/time advancement counts as recovered playback. An automatic
refresh before the first frame revalidates the same source, not a new attempt:
the reopened renderer retains the original hard cutoff and ranked failover.
The idle timer observes the newly opened response rather than treating refresh
itself as media progress. A failed preparation reopening the same source
natively before the first frame also keeps that cutoff. A different ranked
source can start its own local window within the original global limit.
A verified same-source renewal after playback or an
already-played preparation reopening natively does not inherit that startup
cutoff. It preserves position and pause intent, waits for the new renderer's
own playback evidence, and does not authorize a different named version. An exact refresh before the
replacement’s own first frame retains that earlier playback proof and the
replacement’s existing hard cutoff. An explicit retry remains separate. A
quality change is a fresh, bounded manual request for that same source at
the chosen bitrate; it does not go back through automatic rankings and
preserves the current bookmark, pause, rate and compatible track choices.
A decoded frame at the requested paused position completes opening and remains
visible without recording a playback start. A paused opening with no ready
frame still obeys its cutoff.

If a previously playing browser VOD stalls, its same-version reopen gets up to
38 seconds of unpaused foreground time. A `playing` event during the internal
seek is not enough: the replacement must present playable data and an advancing
timeline after the seek. Pause and seek remain available during recovery.
A manually selected quality stays selected; if that version cannot resume, the
viewer can retry it or choose another version. A slow but successful reopen
retains playback speed and the bookmark. A Jellyfin conversion of the same
version inherits the existing deadline. If the viewer seeks during recovery,
a timeout offers a retry rather than switching versions. Changes to the position,
pause state or speed while the server prepares that conversion take effect
when the replacement opens. Initial automatic playback has a separate deadline.

## MP4 relay after a direct playback failure

When a browser cannot follow a redirect, the exact-source fallback can
deliver the original MP4 through the authenticated relay. A MOV/MP4 data
stream identified by FFprobe as `bin_data` with tag `text` is allowed for
this path only when both default and forced flags are explicitly false.
The relay preserves all bytes. This does not guarantee text rendering.
Codec, device and audio selection checks still apply. Remux and transcode
eligibility remain unchanged.

## Reproducing the regression

On a development host with FFmpeg, OpenSSL, Chromium, Playwright and aiohttp,
build the web workspace and run:

```sh
pnpm -F @aiostreams/web build
python -B .github/scripts/test-venaryo-browser-startup.py --ranked-startup
python -B .github/scripts/test-venaryo-browser-startup.py --opening-progress
```

The opening-progress case delivers real MP4 bytes over HTTPS in both runs.
When the tail metadata finally arrives, the original source must play.
When valid bytes keep arriving but the metadata never arrives before the
deadline, the alternate must play without an unbounded wait.

The scenario uses synthetic MP4 media on a temporary HTTPS origin and an actual
HTTP 503, 404 or 429 response or a real untrusted TLS handshake from the leading
version, followed by four versions returning HTTP 503. It verifies the playback
report, decoded video frames and AAC bytes from the sixth version for an episode and a movie, including
when automatic mediated preparation is unavailable, and verifies that a named
version does not silently switch. Each case gets an independent browser context.
The second HTTPS fixture presents a different certificate from the pinned main
test server; Chromium rejects it before sending a media request. Recovery plays
the healthy alternate, not the certificate-invalid source.
Run the script without the option for the existing broader playback regression.

A fixture pass does not establish the availability of any external addon,
authorize access to remote media, or replace acceptance on a deployed instance.

## Alternate HLS audio

The Media Source Extensions (MSE) renderer uses the installed full HLS.js
build, which includes alternate audio rendition controllers. The audio menu
lists the active rendition group and uses group-scoped track identifiers rather
than an ordinal shared across unrelated groups. The ordinary native HLS path
remains unchanged: native browsers may support HLS playback without exposing
the AudioTrackList API. The player does not force MSE for every native-capable
browser or remote origin.

This change does not enable protected-media playback, interstitial processing,
content steering, CMCD reporting or HLS subtitle controllers. Existing subtitle
and external-player policies continue to apply.

```sh
python -B .github/scripts/test-venaryo-browser-startup.py --alternate-audio
```

The fixture generates independent H.264 video and two AAC audio renditions
(440 Hz and 880 Hz). It overrides only the browser's native HLS capability
advertisement to exercise MSE on browsers that would otherwise select native
HLS. Real HTTPS manifests, segments, video frames, AAC decoding and the audio
menu are used. A Web Audio analyser verifies that the media element actually
outputs the second tone after selection. This is not a test of a physical
speaker or of every remote provider.

Do not infer that a silent remote MP4 contains no audio based only on a
Chromium decoded-byte counter. Codec and track facts require bounded,
authorized inspection of the actual representation. A positive decoded-byte
count alone does not establish audible content or the intended language.

## Browser playback evidence

Open **Statistics → Playback** in the browser player to inspect the actual
renderer, decoded resolution, dropped/total frames, audio decoding evidence,
decoded audio bytes (when exposed), renderer-visible audio track count and
volume/mute state. The browser does not inspect arbitrary provider URLs for
this view or transmit the data to another server. Direct and relayed
representations can both use the native renderer; the renderer label is not
a claim about server delivery mode.

Audio byte counts are optional browser-specific counters. Zero means no
decoded audio data was observed, not that the file has no audio track. A
positive count can include encoded silence. An unavailable counter is not
a failed decode. A generic track inferred from an addon filename is not an
observed media track. The view does not initiate recovery, change volume,
or penalize providers from these observations.

```sh
python -B .github/scripts/test-venaryo-browser-startup.py --audio-evidence
```

This local fixture uses identical advertised audio metadata with three actual
media representations: video-only, AAC carrying silence, and AAC carrying a
tone. It verifies the rendered statistics, mute preservation and counter reset
on an actual source switch.

For provider failures, keep certificate validation, mixed-content rules,
authentication and access checks intact. Browser navigation to an address is
not equivalent to embedded playback; security warnings and failed credentials
must remain distinct from missing media, unsupported codecs and absent audio.
Never retain provider credentials or signed playback URLs in diagnostic logs.

## Transport failures

The resolved public HTTP lane accepts authorized native addon sources without
a per-provider origin grant, subject to the existing public-address, port,
header and redirect checks. HTTP-to-HTTPS upgrades retain the destination's
own locator and strip source headers across origin boundaries. An HTTPS page
cannot authorize a browser certificate exception for an embedded media element.

The backend distinguishes known certificate verification failures using
finite Node.js/OpenSSL error-code categories:

- `tls-untrusted`: untrusted issuer or incomplete trust chain.
- `tls-expired`: certificate validity interval failure (expired or not yet valid).
- `tls-identity`: certificate identity mismatch.
- `tls-invalid`: other recognized certificate validation failures.

These are inconclusive health observations, not a provider-wide availability
verdict, and are not negatively cached by the health engine. Named preparation
logs the corresponding `mediated-http-tls-*` reason without peer addresses,
certificate details, URLs or credentials. Unrecognized network errors remain
generic transport errors. By default the reader requires successful TLS validation; classification alone
is not permission to send credentials to an unauthenticated peer or retry over
plaintext.

The transport test suite includes a real self-signed HTTPS fixture, verifies
that no HTTP request reaches it, and exercises the existing no-grant public
HTTP-to-HTTPS redirect lane with an isolated wire adapter. An actual remote
provider may still require a corrected certificate or a trusted alternate
source. These tests do not establish remote provider availability.

### Global public-media compatibility

Set `VENARYO_MEDIA_TLS_COMPATIBILITY=true` as an operator environment
setting (restart required). No per-domain list is needed. Each HTTPS request
tries normal verification first; only recognized untrusted-chain, validity
interval or hostname errors permit one compatibility retry in an isolated
public-media pool. Revocation and other invalid-certificate errors do not
trigger this fallback. Explicit CA grants retain their strict policy.
Reusable Authorization, Cookie and X-API-Key headers require verified TLS.
HTTP remains supported under the public-source policy. TLS compatibility does
not itself cause an HTTPS-to-HTTP retry. A separate public-media redirect policy
permits an actual HTTP Location response as described below.

The fallback does **not** authenticate the remote peer. An active network
attacker can read signed URLs and other request metadata or alter media.
The operator must accept this risk; the setting is disabled by default.
The public address checks, redirect restrictions, source authorization,
timeouts, byte budgets and authenticated browser delivery remain unchanged.
No global Node TLS environment variable is changed. A rate-limited warning
reports the finite certificate error category without a URL or credential.
Synthetic HTTPS fixtures verify all three retry categories, but cannot
guarantee arbitrary providers or unsupported media formats.

### Public HTTP/HTTPS redirects

The authenticated, server-resolved public media lane accepts up to five actual
301, 302, 303, 307 or 308 redirects, including HTTPS-to-HTTP transitions. Each
new origin is independently validated on the socket's DNS path; private and
reserved addresses, nonstandard ports, the application host, URL userinfo and
non-HTTP schemes remain blocked. No arbitrary URL is accepted from a client.
All provider headers are discarded on an origin change, including scheme changes
and subsequent returns to an earlier origin. A signed Location URL is used as
issued, without copying the previous URL's query parameters. The HTTP hop is
plaintext: any token in that Location and the media are visible to network
observers and can be altered in transit. Conditional validators apply only to
the exact final URL; range and representation consistency remain mandatory.
The same timeout and byte budgets apply throughout the redirect chain.

Once the public progressive reader admits a representation, it binds the final
URL and the remaining origin-scoped headers to that individual reader. Subsequent
range requests go to that final URL directly, avoiding repeated issuer redirects
and preventing a rotating issuer from substituting a different representation.
Each request still uses the restricted socket DNS and TLS policy and validates
the original size, validator and range. A redirect from the bound destination
is treated as a changed representation; an expired destination is not silently
renewed. Normal authenticated source renewal must open a new reader. No final
URL is shared across readers or sent to the client.

The internal transport defaults to the stricter policy unless its public-media
caller opts in. Explicit and private media grants are unchanged; private
credentialed readers can reject all redirects. No browser TLS or mixed-content
settings are changed. HTTPS delivery from Venaryo remains authenticated.

### Origin-specific certificate trust

An operator may add a single independently verified PEM certificate to an
existing exact HTTPS origin grant using the optional `tlsCa` property.
This is available only for `public-direct` grants on the standard HTTPS
port, scoped to the matching principal and origin. The normal system CA
store remains available. Certificate-chain, validity and hostname checks
remain enabled; private addresses, other profiles, other origins and
plaintext fallback are not authorized by this option. Redirects independently
resolve their destination trust policy. An expired or wrong-host certificate is not repaired by adding a CA. The
separate compatibility option above intentionally trades peer authentication
for playback availability on eligible public media.

## Running video without decoded audio

The built-in browser may request an exact-source audio-only repair after six
seconds of sustained video progress with a supported decoded-audio counter
remaining at zero. This counter does not measure audibility. Missing counters,
muted output, paused/seeking playback, background playback, changed track
selection and uncertain timelines are not evidence of an audio incompatibility.
The authenticated server must independently confirm exactly one audio track
and a supported audio-only conversion plan. Additional embedded tracks are
not discarded. The original continues during preparation; declined or
cancelled preparation leaves it intact. The handoff retains the latest
reported position and copies the video without re-encoding it. Failed
startup of the repair restores the original once. The optional capability
is negotiated before requesting the repair.

Named preparation also distinguishes source-size limits, probe-input limits
and probe timeouts from generic failures. The default operator input and cumulative output
budgets are now 8 GiB and 6 GiB, respectively, with the existing one-worker
default and 24 MiB metadata-probe ceiling. Range-capable sources are read on
demand. Sequential origins still require a bounded anonymous spool and must
fit on the temporary filesystem. Output admission and ongoing writes check
filesystem headroom and preserve a 1 GiB reserve. These checks cannot
guarantee free space against simultaneous unrelated disk writers. EVENT
packages retain their segments for seek; they are not unbounded sliding
windows. Large-file admission is not a promise of full playback within the
output, duration and processing deadlines.

The `--audio-repair` browser fixture models decoder loss using video-only
MP4, and exercises real AAC/H.264 HLS generated from the same synthetic
picture and an E-AC3 input. Its control API is simulated. It separately
checks healthy AAC and a declined repair on genuinely video-only media.
It is not a live provider or browser E-AC3 codec acceptance test.

## Resuming a previously playable episode

A stored version identity is not proof that its current locator remains valid.
In an automatic Play action, a throttled version lookup is not a failed
media source: the server has not opened its media yet. If Venaryo's
PlaybackInfo endpoint returns HTTP 429 with a numeric Retry-After, the web
player waits the indicated interval and retries the same lookup (at most
twice). It does not try other sources during the cooldown or extend the
opening deadline. Leaving the action cancels the retry. After playback has
started, the existing ten-second stall-recovery lookup window covers both
the full version list and the exact named alternative. Reopening the
media does not extend this lookup window; playback resumes from the
stalled position only after the alternative passes the usual timeline
checks. Pausing, seeking, or changing the choice cancels stale recovery
work. A 429 from a media provider is separate, and manual source
selection is unchanged.

Run the browser regression for consecutive lookup throttles, recovery
position, pause, and deliberate version selection:

```sh
python -B .github/scripts/test-venaryo-browser-startup.py --persistent-stall
```

The named startup retry performs one fresh, scoped PlaybackInfo request and,
when the provider can confirm the same representation, accepts a renewed
descriptor without changing the selected source or requested seek position.
It does not refresh every addon or bypass provider authorization.

Run the named retry regression:

```sh
python -B .github/scripts/test-venaryo-browser-startup.py --named-retry
```

The regression includes a previously playable episode whose local synthetic
locator returns HTTP 403 on the next playback session. It verifies a new
descriptor, unchanged source ID, and a playing report at the original resume
position. Expiry is simulated between actual browser sessions, not by waiting
hours. Persistent failures remain bounded. Real provider renewal still depends
on the provider supplying enough evidence to identify the same representation.

## Stalled browser playback

With failover and automatic quality enabled, an automatically selected remote
film or episode can switch versions after a stalled browser opening. The HTML
video renderer counts 20 seconds of contiguous foreground observation. Pausing,
seeking and hiding the page interrupt observation. A browser autoplay refusal
leaves playback paused. The startup clock covers the initial seek when a
replacement opens at a saved position.

During playback the first observed clock stall reopens the same version at the
playhead. A stalled reopen or another independently observed stall can request
full playback descriptors. The normal picker still requests the compact list.
An alternate must be a distinct later ranked source from the same authenticated
item. At the first frame, no timeline equivalence is needed. After a nonzero
position, both sources need source-specific runtime evidence within two seconds
of the running duration. For the active source this may already come from its
own authenticated probe; the alternate still needs evidence before selection. A catalog's estimated episode
length is not evidence about a particular edit. Known language and accessibility
roles for the selected audio and prior subtitles must remain available. A
multilingual playing source can preserve an observed selection using another
version with that same unambiguous audio role. Extra audio tracks with the
same role, additional subtitle tracks, and codec/container differences do not
disqualify it; a different possible audio selection does.

Eligible plans include remote browser media, server-directed conversion and
opaque, server-authorized mediated sources. The client hands off only the named
source ID; the server still decides whether relay, remux or transcoding is
available. Raw private headers, external-only links, local files and parties do
not enter this path. If no compatible source is available, the player stops
rather than moving a bookmark to an unverified timeline. Live reconnects never
carry VOD positions; an automatic channel alternate starts at the live edge,
and a manually pinned version remains pinned. The browser detects a frozen live clock even when no network error or waiting event fires, but never seeks a channel to a VOD bookmark. If a ranked startup target disappears before it renders, the original Play action may advance to its previously ranked next ID, verifying that exact ID afresh under the same six-source/90-second budget. A pinned target or a midplay handoff that disappears stops explicitly. Neither path substitutes an unrelated version from the named response or opens the picker on its own. An unresponsive candidate lookup is bounded to 12 seconds.

The player checks session ownership and playback intent again after lookup.
A one-use in-memory handoff carries attempted identifiers, the source budget,
playback speed and track preferences. The original automatic startup deadline
applies until playback starts. A renderer that fails before starting cannot
replace the requested resume position with its initial clock. A new source
must uniquely match the selected language, title and accessibility flags.
Ambiguous or unavailable roles cannot authorize an automatic nonzero
cross-source handoff. Ordinary manual play retains its normal track selection
policy. Disabled
subtitles stay disabled. Locally supplied subtitle files and timing adjustments
are not transferred across versions.

### Runtime evidence from the server

The normal Jellyfin `RunTimeTicks` field is still populated as before, including
title estimates for versions without their own duration. First-party
`PlaybackInfo` can return `VenaryoSourceRuntimeVerified: true` only when those
ticks agree with a local measurement for that file. Concurrent HTTP probes
share work only for the same request; native probes distinguish the selected
file index or archive member. A shared pack name is not proof of duration.
A title estimate, a duration from an addon description, or metadata shared
across a pack does not provide this evidence. The server uses existing scoped
probes and matching local file records, not new probes of every version in a list.
The opaque version projection preserves this flag without exposing request headers
or the source URL.
Automatic remux reports the duration of its already opened input.

### Reproduce the browser checks

Run from the repository root with workspace dependencies, the core build,
generated metadata, FFmpeg with libvpx and libopus, and Chromium dependencies.
The test serves the built web client on loopback with synthetic Jellyfin
responses. Only media requests from the video element are stalled. Metadata
reads can finish. No account or external media provider is needed.

```sh
set -eu
pnpm -F web test:venaryo
pnpm -F web build
npm ci --prefix demo --ignore-scripts
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export PLAYWRIGHT_BROWSERS_PATH="$tmp/browser"
node demo/node_modules/playwright-core/cli.js install chromium --only-shell
export MEDIA="$tmp/video.webm"
ffmpeg -loglevel error -f lavfi -i testsrc2=size=320x180:rate=24 \
  -f lavfi -i sine=frequency=440 -t 65 -c:v libvpx-vp9 -deadline realtime \
  -cpu-used 8 -b:v 500k -g 24 -c:a libopus "$MEDIA"
for mode in recover opening pause manual disabled late; do
  node packages/web/scripts/playback-recovery.mjs "$mode"
done
```

The recovery case selects Portuguese subtitles, changes speed to 1.25x,
stalls the clock, blocks the reopen and the second version, and lets the
third play. The opening case starts at seven seconds with two unavailable
versions. Both check the first playing position, advancing frames, increasing
decoded audio bytes and a seek to 18 seconds. The other cases check user
intent, including a pause while the full descriptor response is pending.

## Native downloads

Desktop and Android downloads select versions with the same download-capability
query used for manual picks. A confirmed source failure can trigger another
authorized, downloadable version of the same item in server order, with at
most 12 distinct source attempts per job. The first manual selection and the
initial batch group remain preferences. An alternative starts a new file, so
missing or different languages, subtitles, release editions and runtimes do
not block it. This applies equally to films and individual episodes of series
and anime; an episode can never substitute another episode or title.
HTTP authentication failures (401/ambiguous 403), rate limits (429), storage errors
and a manual pause do not count as reasons to move to another source. A 403 is
source-specific only after the initial authenticated download endpoint marks a
validated redirect to the upstream media origin. Exact duplicate deliveries are
collapsed in opted-in download listings, before the attempt count. That listing
returns the actual source IDs, even at the first rank; the native job includes
its viewer/item-scoped descriptor key. The authenticated download or release
file selection resolves only that still-matching source in the current memo,
including retained versions beyond the normal listing cap. An expired or changed
descriptor is unavailable rather than silently replaced with another version.

Each new native attempt has its own storage path and queue ID. A failed attempt
is retired, not appended to a different source's partial video. Resume of that
attempt validates partial-response framing, strong ETag, length and an opaque
fingerprint of the effective resource and request variant. A changed resource
restarts rather than appending. First-party download requests carry only their
own authentication. The server attests the named provider's exact origin and
header set on its authenticated initial redirect; the native app never sends
those headers to the first-party server or to any subsequent different origin
(including a scheme or port change or bounce). A missing or mismatching scope
stops safely. The current transfer may keep
running while the native app is closed; discovery of alternate sources requires
the current authenticated web session. Reopening the app continues that
discovery from the persisted attempt history, without storing future source URLs.
A failed lookup or exhausted source list can be retried explicitly with a fresh
12-attempt budget, or by selecting a version. Terminal errors retain the last
recognized source failure when available.

Finite HLS is eligible only when the server advertises its opt-in
`hls-mkv` preparation capability for the exact version and viewer-scoped
download key. The app persists that selection and displays preparation
separately from the native transfer, polling the authenticated job with a
bounded deadline. A paused, cancelled or expired preparation does not
become a completed download. A ready job exposes an opaque, authenticated
Matroska file path; the native queue receives that file, never a playlist
or provider headers. The temporary server artifact is released after a
completed or abandoned transfer and also has a server lease. Live,
unbounded, unsupported or protected playlists are not silently treated
as offline files. Closing the app may let an unfinished preparation
expire; reopening or resuming an expired native artifact performs one fresh,
authenticated lookup of the same item and reselects the exact offer (or an
unambiguous stable alias). The replacement uses a fresh descriptor and a new
native job, without spending another source attempt or reusing old partial
bytes. A missing or ambiguous offer falls back normally; authentication and
server-capacity failures do not consume alternative source attempts.

This applies to the app-owned native download queue and does not turn browsers,
external download apps or TVs into offline download clients. No permanent server-side
copy of the movie or episode is saved.

### Optional finite HLS downloads

An operator may set `VENARYO_FINITE_HLS_DOWNLOAD_ENABLED=true` after FFmpeg
and FFprobe are available. This is an explicit, separate download capability,
off by default. Only an authenticated, tracked viewer's exact signed movie or
episode source can prepare a finite clear HLS VOD. The current bounded transport
supports the admitted source's exact public origin, without redirects, private
addresses or certificate exceptions. Live, encrypted/DRM, separate audio groups,
DASH manifests, disallowed origins and unsupported playlist structures are not
advertised as complete downloaded files.

Preparation is asynchronous. The server downloads and validates a bounded
representation using its authorized transport, remuxes local-only files into
an independently verified MKV, and exposes that completed file through an
authenticated, range-capable endpoint. The native client saves and plays the
normal file, rather than a manifest that still needs a network connection.
There is one server preparation/artifact slot per process, with at most
2 GiB source bytes and 2 GiB output, a 4 GiB free-space reserve and a 15-minute
preparation deadline. Losing the preparation heartbeat, canceling, revoking
the login or its committed viewer/inherited configuration, or expiring the
artifact releases the temporary data. A ready idle
artifact expires after 20 minutes; no job is retained longer than two hours.
If cleanup fails, the slot remains reserved until safe disposal/restart cleanup,
instead of admitting more temporary media. The dedicated startup cleanup only
removes owned package directories older than three hours. A newer directory
left by a crash is not swept during that running process; it becomes eligible
on a later restart. The free-space reserve still applies before and during all
preparations. Direct-file downloads are unchanged.
