# In-app notices

Dashboard notices appear in the signed-in viewer’s inbox, banner or title details. If device notices are enabled, the desktop and Android apps poll the server and can show a local operating-system notification; the server does not send remote push notifications, emails or Discord messages for dashboard notices. Personal episode alerts are separate: a viewer can opt in to Discord delivery for their followed series. Neither type of notice changes a playback source or blocks the Play button. The standard Jellyfin and Stremio APIs are unchanged.

## Dashboard API

All routes below require a dashboard session with the Admin permission and use the usual API response envelope.

| Method | Path (relative to `/api/v1/dashboard/notices`) | Result |
| --- | --- | --- |
| GET | `/` | Paginated notices, including drafts and withdrawn items |
| GET | `/targets?q=...` | Up to 25 canonical title candidates, including kind, provider, ID, name and year when known |
| POST | `/` | Create a draft; nothing appears for viewers yet |
| PUT | `/:id` | Replace title, text, scope, banner and schedule |
| POST | `/:id/publish` | Publish immediately or schedule at the start time |
| POST | `/:id/withdraw` | Stop showing the notice |
| DELETE | `/:id` | Permanently remove the notice and its read receipts |

Creation and replacement use `title` (1–120 characters), `body` (1–2,000 characters; plain text), `severity` (`info`, `warning`, `critical`), `banner` (boolean), `target`, `startsAt` and `expiresAt`. The dates are UTC epoch milliseconds or null. Start is inclusive, end exclusive. A PUT must include the `expectedUpdatedAt` timestamp shown to the operator; if another edit won, HTTP 409 prevents overwriting it. Publishing, withdrawing, and deleting **require** a JSON body with the timestamp the operator confirmed: `{"expectedUpdatedAt": 1800000000000}`. A missing timestamp returns 400; a stale one returns 409 and has no effect, even if the requested status already matches. Refresh and review the current scope and message before trying again.

A global notice has a null target. A title notice has `banner: false` and a target such as `{"kind":"series","provider":"tmdb","id":"12345","label":"Example series"}`. Scope matches the exact **kind + provider + canonical ID**. The label is only for people reading the dashboard. Another film with the same name (or the same numeric ID in a different provider or kind) is not a match. The supported providers are IMDb, TMDB, TVDB, Kitsu, AniList, MyAnimeList (`mal`), AniDB, Simkl and Trakt. Anime is scoped as a film or a series, not a third kind. The picker searches public metadata already cached on the server, not user activity. A cold cache or an ambiguous untyped anime can be selected by explicit, typed provider ID.

## Viewer API

Clients should first check `aiostreams.features.notices` in `/System/Info/Public`. Use the same Jellyfin base and signed-in viewer token as for the rest of the player. An administrative API key cannot act as a viewer here.

- `GET /Venaryo/Notices?limit=20&offset=0`: `items`, `total`, `unreadCount`, and `banner`. Only active global notices appear. If multiple banners qualify, the most recently effective unread one wins. The banner and badge are independent of the current page. `countValidUntil` is the earliest scheduled start or expiration that can affect this profile’s unread global count; it is an epoch-millisecond timestamp or null if none is pending.
- `GET /Venaryo/Notices/Title?kind=series&tmdb=12345`: lists active notices for that title, read or unread. Exactly one recognized provider ID is required; zero IDs, multiple IDs, duplicate keys, or unknown query parameters return HTTP 400. Use the additive `VenaryoNoticeTarget: {kind,provider,id}` on authenticated item details. It derives from the canonical descriptor, not addon-provided aliases, display names or possibly conflicting enriched `ProviderIds`. If the descriptor cannot identify a supported title, no field is returned. Against the title route, for a season or episode use the **parent series canonical ID**, never episode IDs. No anonymous share page, fuzzy name match or remote ID lookup is involved.
- `POST /Venaryo/Notices/:id/read` with `{"revision":2}`: acknowledges only the displayed revision. A 409 requires refreshing before acknowledgment. Repeated acknowledgments are harmless.
- `POST /Venaryo/Notices/read-all`: atomically marks active global notices and the current viewer’s unexpired episode alerts read through the request cutoff. Future notices, alerts arriving during the operation, and notices inside title pages are unaffected. A failed write does not partially mark the feeds read.

Pagination defaults to 20, with a maximum of 50 items per page. Read receipts belong to the authenticated account and profile, even if that profile shares watch history. Reading on one device syncs through the server. New profiles see existing active notices. Material edits and re-publication create new revisions; identical saves do not. Withdrawing, expiry or deletion removes the notice from viewer results.

## Storage and rollback

Migration 68 adds `venaryo_notices` and `venaryo_notice_reads` in SQLite and PostgreSQL. Publishing does not enumerate users or materialize an inbox per account. Acknowledgments store the profile identity and notice revision. Viewer responses omit operator identities. Before rollout, take and verify a consistent backup. To revert to a build that only understands migration 67, restore the matching pre-migration database and old image together during a controlled cutover; the old schema guard rejects a newer database. Do not delete migration markers to force a downgrade.

## Personal discovery and episode alerts

Migration 71 adds interests, episode filters and alert receipts per account and profile. Clients check `aiostreams.features.discovery`. These additions use the same authenticated viewer routes as notices.

- `GET /Venaryo/Notices/Discovery` returns reactions, follows, language, resolution and a Boolean indicating whether a Discord webhook is connected. The encrypted webhook is never returned.
- `POST /Venaryo/Notices/Discovery` accepts `follow` with an item ID and Boolean value, `react` with an item ID and a value of `like`, `dislike`, `hide` or null, `preferences` with language and resolution, or `read` with an alert UUID. Empty filters accept any value. Omit the webhook to preserve it or send an empty string to disconnect.
- `GET /Venaryo/Notices/Suggestions` returns recent titles from the profile's configured history and weekly trends for titles completed by at least three distinct accounts. The player ranks catalog and similar-title results locally using available genres, cast, reactions and viewing hours. The player resolves up to 12 eligible trending titles through a single metadata-only request, even if they are outside its first library pages. Home suggestions are not limited by duration. In **Discover → Picked for you**, the runtime selector applies only to personal recommendations, not to the catalog. A maximum of 30, 60, 90 or 120 minutes includes its cutoff and excludes titles without known runtimes; **Any length** restores the full list.
- The inbox includes up to 50 unread episode alerts in a separate `episodes` array. The player adds them to the global badge. The device feed has a separate limit of 50: it orders eligible global notices and the viewer's episode alerts by availability before applying that limit. Marking all read also clears eligible episode alerts at the same cutoff. Unfollowing removes that show's alerts and preserves reactions.

The server checks due subscriptions on startup and waits five minutes after each cycle by default. No active player session is needed. In the dashboard, open Users & access and expand Personal episode alerts. Choose 1–1440 minutes or 0 to pause. The panel shows the previous and next checks, the number of subscriptions checked, alerts created, skipped profiles and errors. Times and counters refer to the current server process.

Up to three profiles run concurrently. Each cycle shares metadata and version lookups only across profiles with the same account and effective source configuration. Blocked profiles and accounts without usable saved credentials are skipped. The current viewer policy is checked again after asynchronous source and queue lookups, before recording an alert or sending a Discord request. A temporary denial or pause keeps pending alerts and does not spend a delivery attempt; an interrupted subscription can be checked again when access resumes. An already in-flight Discord request cannot be recalled. The server reads the current configuration without saving a player token. Inbox and device requests only read existing alerts. Each check considers up to three unwatched episodes released after following within the last 30 days. An alert’s creation timestamp is assigned after the source lookup completes, rather than backdated to the start of the check, so an inbox read-all cutoff does not include alerts that did not yet exist. It retries missing versions on later checks. Language and resolution must match the same playable source according to addon metadata. This does not test playback on the viewer's device.

Desktop and Android can receive alerts through enabled device notices. An optional Discord webhook can receive the alert as well. Anyone in its channel can see the title and episode. A failed delivery leaves the in-app alert available.

### Check history and Discord retries

Migration 72 adds a persistent delivery queue for personal episode alerts and a 30-day history of completed checks. Existing alerts are not replayed. In **Users & access → Personal episode alerts → Check history**, administrators can see the latest 50 checks or filter to the latest 50 checks with failures. Each entry includes its completion time, duration, counts and failure categories. History omits account identifiers, titles, webhook addresses and raw error messages.

A network failure, missing confirmation, HTTP 408, HTTP 429 or a server error schedules another attempt. There are at most six attempts, including the initial send. Minimum delays are 1, 2, 4, 8 and 16 minutes. A longer Retry-After takes precedence. Due deliveries run during the next enabled monitoring cycle, including after a restart. Pausing monitoring pauses retries. A permanent client error ends delivery. Unfollowing deletes the pending alert, and a changed or disconnected webhook cancels delivery to the former destination. Queue ownership and the current webhook are rechecked during the final database read before dispatch. Saving removal of a viewer profile cancels its pending Discord deliveries and revokes the webhook. Recreating the same profile ID restores its local viewing history and interests but requires a new explicit Discord opt-in; previous alerts are not replayed. Renames, temporary suspensions, and other profiles are unaffected.

Migration 73 preserves Discord’s per-webhook and global rate-limit deadlines for personal episode alerts across restarts. New alerts respect those deadlines even if the alert that received the 429 already exhausted its attempts. Waiting does not spend an attempt. The table stores only the rate-limit scope (a resource fingerprint or a global marker) and its expiry; the monitor clears expired entries. On HTTPS instances, the notification links to the specific episode in the player. To roll back to a build that supports only migration 72, restore the matching pre-migration database along with the previous build.

The server checks the Discord receipt before marking a delivery complete. A lost acknowledgement or a crash immediately after Discord accepts a message can result in a duplicate Discord post. Retries reuse the same in-app alert.

## Administrative notification history

The administrator's **Notices → History** view reads
`GET /api/v1/dashboard/notification-history`, with optional `days=1|7|30`,
`limit=1..100`, `kind=catalog|episode|notice`,
`channel=webhook|inbox|device`, and a fixed `state` filter. Pass both
`beforeAt` and `beforeId` from the returned `next` cursor to load the
next page. Aggregate counts use the selected filters, not only the current
page. Pending episode webhook counts describe the live queue, not historic
attempts; receipt counts describe retained native read records.

The additive history migration records new observations, never schedules,
replays or edits an old notification. An HTTP acceptance without a valid
Discord receipt is not delivery confirmation. A receipt confirms a Discord
message, not a viewer reading it. A device-feed response records items in a
completed HTTP response, not recipient counts, OS notifications, display,
or push delivery. Network errors or missing/invalid outcome evidence remain
ambiguous. Existing retries and per-destination acknowledgement are unchanged.
Inbox reads are counted only on an actual receipt transition. Past receipts
still appear in the retained-read summary; no historical send evidence is
invented.

The ledger stores fixed event codes, UTC timestamps, item counts, HTTP status,
attempt number, retry hint, and known scheduling, expiration and next-attempt times. It does
not store webhook destinations or tokens, viewer or notice IDs, notification
titles, provider bodies, or message receipt identifiers. The history retains
at most 30 days with a 50,000-row periodic cap (brief bursts between prunes
can exceed it). A scheduled task cleans up idle instances; additional
housekeeping runs after batches of inserts. Failure to record evidence is
reported separately without changing the notification flow.

History writes use one background FIFO with a maximum of 256 outstanding
operations per process. Notification delivery, retry scheduling, publication
and read acknowledgment do not wait for that FIFO. A saturated queue may
drop observations, including an outcome; a recorded attempt without an outcome
is not proof of delivery. The admin panel exposes waiting and dropped/failed
writes since server start. PostgreSQL history write transactions set local
250ms lock and 1s statement timeouts; these do not change other DB queries.

SQLite history transactions temporarily disable synchronous lock waits while
exclusively owning the driver's connection mutex. They restore the prior
busy timeout on commit or rollback (including errors). A locked ledger
write is dropped instead of blocking the Node event loop; other SQLite
queries retain their existing busy timeout.
