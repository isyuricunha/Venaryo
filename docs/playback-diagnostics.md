# Playback failure diagnostics

Venaryo records structured, sanitized `playback_attempt` events. A browser
`MediaError` is not evidence of a particular codec or upstream HTTP failure:
error 4 (`MEDIA_ERR_SRC_NOT_SUPPORTED`) is deliberately ambiguous.

## Exact preparation

For authenticated, named preparation, the existing `reason` and `result`
remain stable. Optional server-owned evidence identifies the failing boundary:

| Field                            | Meaning                                                                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `stage`                          | `resolve`, `open`, `probe`, or `plan`                                                                                                   |
| `elapsedMs`, `stageMs`           | Total preparation and current stage duration, using a monotonic clock                                                                   |
| `resolveMs`, `openMs`, `probeMs` | Completed stages, measured in milliseconds; absent until a stage completes                                                              |
| `policyDetail`                   | A fixed transport policy code, such as `dns-nonpublic`, `header-disallowed`, `redirect-limit`, `redirect-downgrade`, or `grant-missing` |
| `probeCode`                      | Fixed exact-source probe failure code, such as `input-read`, `input-limit`, or `backend-failed`                                         |
| `planDetail`                     | `audio-repair-tracks`, `relay-incompatible`, `software-plan-unavailable`, or `no-compatible-plan`                                       |
| `httpStatus`                     | Observed upstream 4xx/5xx status where available; on client HLS events this is instead a client-reported status                         |

A policy refusal is not proof that the media does not exist. DNS resolution
failure is distinct from rejection of a non-public DNS answer. Diagnostic evidence does not itself change
public address, header, TLS, authentication, size, or track-preservation policy.
The separate server-resolved public redirect lane supports HTTP scheme
transitions; strict callers may still report `redirect-downgrade`.

Only allowlisted evidence is projected. Logs never include raw provider URLs,
signed query strings, headers, error messages, FFmpeg stderr, or raw user and
source identifiers. Source/addon labels remain process-local HMACs. Correlate
events by the opaque source label and time within a server process; this is not
a durable cross-restart identity.

Example (illustrative, not a production record):

```json
{
  "event": "playback_attempt",
  "mode": "unknown",
  "reason": "mediated-http-not-authorized",
  "result": "failed",
  "stage": "open",
  "policyDetail": "redirect-downgrade"
}
```

## Browser recovery

A redacted mediated-only source that cannot be prepared reports
`mediated-prepare-unavailable`; it must not be opened as an original direct
URL. The named fallback preserves terminal renderer/lease diagnostics when
handing an already-running attempt back to native recovery. The existing
bounded same-source retry, fresh authorization, position preservation,
cancellation and grant retirement remain in effect. The new mediated-only
failure code does not authorize an additional named startup retry.

Browser startup receipts remain unverified reports tied to a signed selection.
They are not complete playback-session telemetry. A server preparation
diagnostic does not prove the first video frame was rendered. Worker and
browser evidence remain distinct. The existing HTTP status and body contract
is unchanged. Named preparation may include an additional
`X-Venaryo-Prepare-Failure` response header only after fresh authenticated proof
and a current authorization revision. Automatic preparation and unverified,
revoked, or cancelled requests do not receive it. The browser accepts only
the following fixed codes:

| Failure                      | Immediate same-source startup retry           |
| ---------------------------- | --------------------------------------------- |
| `mediated-source-gone`       | No (upstream 404 or 410)                      |
| `mediated-source-refused`    | No (policy, TLS or access refusal)            |
| `mediated-source-invalid`    | No (invalid representation or resource limit) |
| `mediated-probe-timeout`     | No                                            |
| `mediated-prepare-busy`      | No                                            |
| `mediated-no-plan`           | No                                            |
| `mediated-prepare-transient` | At most one existing bounded retry            |

These describe the attempt, not a durable blacklist or proof that the media
does not exist. The user may explicitly retry; automatic version recovery
continues under the existing policy. Unknown codes and older servers retain
legacy behavior. No upstream messages, hostnames or URLs are returned.

### Original-byte relay

For a mediated MP4 relay, `selected` means only that a transfer was offered.
A successful, non-empty GET or byte range emits `relay-response-written` after
the server finishes writing the exact requested body. HEAD, an invalid range,
a cancelled response, and a source offer never imply a completed transfer.
This is server-side evidence, not a client decode or proof of smooth playback.

`relay-busy` means a GET reached the per-session reader limit.
`relay-source-read-failed` means the upstream reader could not open/read the
requested bytes or returned an invalid length. A failure after response headers
may interrupt a 200/206 response rather than sending 503. Each outcome is logged
at most once per prepared relay, under the same private attempt label. No URL,
range, or upstream error message is recorded.

### Local HLS packaging

After FFmpeg exits, a missing final playlist is rejected after a short grace
period. If the complete HTTP upload has already arrived, the worker waits for
its queued disk write. It publishes the final playlist only after validating
its segments and duration and committing it atomically. The job deadline and
cancellation still apply. A successful packager exit alone is not proof of a
complete or playable artifact.

### Stall recovery receipts

The first-party web player reports a stall as `client-recovery-observation`.
Three fields describe it: `recoveryPhase` (`opening` or `playing`),
`recoveryAction`, and a per-receipt `recoveryIncident` ordinal from 1 to 3.
Delayed or duplicate events cannot close a later stall in the same phase. A `stalled` observation can
have one disposition:

| Action      | What the browser observed                       |
| ----------- | ----------------------------------------------- |
| `reopen`    | It dispatched a fresh open for the same source. |
| `next`      | It dispatched a handoff to another source.      |
| `progress`  | The same stalled renderer advanced again.       |
| `exhausted` | Recovery ended without a usable alternative.    |
| `cancelled` | Recovery was interrupted.                       |

A handoff is **not** proof that a replacement rendered a frame. A replacement
gets its own receipt when offered and opened; look for a separate reported
start. An offer, server redirect, packaged segment, or client observation is
not proof of delivery to the screen. Native Jellyfin and Stremio clients do
not send this web-specific extension.

For each authenticated renderer open the server accepts at most three stalls
and one disposition per stall. After a timely start the diagnostics-only
window is bounded by the playback memo lifetime or four hours, whichever is
shorter; it never renews on activity. Closing the renderer retires its
recovery reporting. Invalid, expired, evicted, or wrong-scope receipts are
ignored. Diagnostics do not authorize playback or update watch history. An
absence of observations is not proof that playback was healthy.

## Probe budgets

Manual preparation uses a single shared prober with an adaptive 8–16 second
wall-clock budget based on admitted representation size and measured opening
latency. The base is 8 seconds; 512 MiB and 2 GiB admit 4 and 8 additional
seconds respectively; slow openings admit up to 8 additional seconds (1 second
per completed 500 ms of opening latency). The larger bonus applies, not their
sum. The existing 24 MiB input, 64-range and shared concurrency caps are
unchanged. No second probe is launched after a timeout. Automatic inspection
retains the 8-second prober default and its shorter existing client request
budget. Named browser preparation is bounded at 30 seconds; cancellation
and cleanup continue to propagate to the reader and FFprobe.

## Validation

Run the core playback suite, server native/runtime/policy/log and HLS route
suites, and the web Venaryo suite. The native fixtures generate their own media
and test protected ranges, FFprobe, FFmpeg decoding, remux, audio conversion,
multiple containers, cancellation and cleanup; the web tests exercise the
engine state machine with controlled renderer events.

For a real browser comparison, run
`node scripts/verify-browser-media-context.mjs /absolute/path/to/chromium`.
It creates short synthetic H.264/AAC media, two loopback HTTP origins and a
temporary sandboxed Chromium profile. It tests top-level redirect playback,
a deliberately refused cross-origin embedded request, an allowed cross-origin
redirect and same-origin playback, measuring decoded dimensions and playhead
advance. No production application, media provider or external URL is used.
If the host requires a supported Chromium sandbox profile, use its existing
approved launcher rather than disabling the sandbox. This fixture does not
establish compatibility with a specific real provider.

- https://ffmpeg.org/ffprobe.html

- https://developer.mozilla.org/en-US/docs/Web/API/MediaError/code
- https://www.rfc-editor.org/rfc/rfc9110.html

### Compatibility refusal evidence

Named preparation now logs a bounded projection of measured media facts at
the planning stage: container, codec families, profile, pixel format,
dimensions, level, color identifiers, audio channel counts and subtitle
dispositions. Unknown strings are replaced by fixed labels; raw FFprobe
metadata, provider URLs and credentials are never logged. A refusal still
requires further examination; these facts are not playback proof.

A native decoder failure before startup now offers conversion without
repeating the same original bytes through a relay. A classified terminal
preparation failure suppresses late failures from the old renderer. Existing
transport admission, track preservation and capability checks remain intact.

The controlled browser regression also verifies seek and resumed advancement
for the playable scenarios. It uses generated media and does not measure
availability of third-party streams.

Named public progressive-to-sequential fallback retains the final admitted
redirect destination and its scoped headers, rather than resolving a rotating
issuer twice. It validates a new complete response from that destination,
discards the old sample and refuses a new redirect. Existing bounded spool,
DNS, authentication and certificate policy are unchanged. This does not
guarantee single-use destination URLs or arbitrary streaming manifests.

## Browser source changes

For clients with startup reporting, correlate `client-opened`, the startup
outcome and `client-switch-decision` by `attemptId`. A cached selection can
serve several renderer attempts. Counting opens does not count unique sources.
Compare the opaque `source` labels within a single process.

- `selectionKind` distinguishes `manual` (version picker), `automatic-first`,
  `automatic-alternate`, `automatic-failover`, `automatic-stall`,
  `automatic-race`, `resume`, `retry`, `playlist`, `named` and `unscoped`.
  A named URL alone cannot establish that the user chose a version.
- `sourceOrdinal` and `sourceLimit` describe the ranked startup action.
  `availableSources` counts listed versions excluding notices when known.
  `failoverEnabled` captures the device preference at open.
- `switchReason` records an accepted handoff (`advance`), a delegation to
  ordinary recovery (`normal-failover`), or a stop such as `disabled`,
  `not-eligible`, `lookup-timeout`, `lookup-failed`, `source-limit`,
  `startup-expired`, `unowned`, `cancelled`, `handoff-rejected` or
  `no-next-source`. Check the next open and start to confirm playback.

These fields are optional, unverified client observations. A scoped receipt
accepts one switch decision even when the failure report arrived first.
Older clients and cancelled requests may omit it. No observation changes
selection order, permissions or provider health.
