# In-app notices

Notices are authored in the Venaryo dashboard and read by a signed-in Venaryo viewer. They do not send email, Discord messages, or operating-system push notifications. They do not change a playback source or block the Play button. The standard Jellyfin and Stremio APIs are unchanged.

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
- `POST /Venaryo/Notices/read-all`: marks active global notices read for the current viewer. Future notices and notices inside title pages are unaffected.

Pagination defaults to 20, with a maximum of 50 items per page. Read receipts belong to the authenticated account and profile, even if that profile shares watch history. Reading on one device syncs through the server. New profiles see existing active notices. Material edits and re-publication create new revisions; identical saves do not. Withdrawing, expiry or deletion removes the notice from viewer results.

## Storage and rollback

Migration 68 adds `venaryo_notices` and `venaryo_notice_reads` in SQLite and PostgreSQL. Publishing does not enumerate users or materialize an inbox per account. Acknowledgments store the profile identity and notice revision. Viewer responses omit operator identities. Before rollout, take and verify a consistent backup. To revert to a build that only understands migration 67, restore the matching pre-migration database and old image together during a controlled cutover; the old schema guard rejects a newer database. Do not delete migration markers to force a downgrade.
