# Public title sharing

Public title pages are an optional, metadata-only presentation of films and
series. They are independent of Jellyfin and Stremio playback routes.

## Enable and share

Enable **Public title sharing** in the administrator's Branding settings, or
set `VENARYO_PUBLIC_TITLE_PAGES=true` using the normal runtime configuration
mechanism. It defaults to false. Jellyfin must be enabled and `BASE_URL` must
be an absolute HTTP(S) origin with no path, credentials, query or fragment.
Use the public HTTPS origin in production.

The compatible web client discovers the optional `publicTitlePages`
capability and `publicTitleOrigin` in System/Info/Public. The title's Share
action uses the native share sheet or copies the canonical link. Examples:

- `/title/movie/tt0133093`
- `/title/series/tt0944947`

No account, profile, session, playback source, watch position or configuration
identifier is included. For titles without IMDb IDs, the authenticated
Share action asks the server to save a projection of the catalog metadata.
The public URL is `/title/catalog/<digest>`. Its read-only handler uses the
SQL cache (365-day TTL, subject to cache eviction). Anyone with the URL can
read the metadata while sharing is enabled. The public endpoint never
contacts the catalog or accepts client-supplied metadata. Public artwork
is restricted to approved HTTPS hosts and paths without query strings.
Collections, live channels and individual episodes remain excluded.

## Public metadata and presentation

The IMDb route uses the same public Cinemeta metadata endpoint family used
by the existing IMDb metadata service, through a dedicated bounded loader.
Only a fixed metadata origin and strictly validated movie/series IMDb IDs are
accepted; no request cookies, authorization, custom addon URLs or user
configuration are consulted. Redirects are refused. Each response has a
five-second deadline and a 1 MiB decoded body limit. Concurrent lookups are
limited to four distinct titles per process, identical pending lookups
coalesce, and the cache keeps at most 256 projected entries (five minutes
for successful results and thirty seconds for missing titles).

The explicit projection retains only the title, synopsis, release/runtime,
available rating/certification, genres, cast, and up to 500 distinct episode
names/numbers. It drops streams, links, arbitrary thumbnails, and other
provider fields. For IMDb links, only canonical public Metahub HTTPS poster/background URLs
for the exact IMDb title are permitted; the server never fetches or relays
artwork. The Portuguese UI does not translate upstream metadata, which may
be supplied in English.

The server-rendered responsive HTML contains Open Graph title, description,
canonical URL and poster when available. Actual preview rendering and cache
retention are controlled by the recipient's messaging application. The page
is not a catalog, search API, or availability check. It requests no media.
The pages include Movie or TVSeries JSON-LD, Open Graph and Twitter Card
metadata. IMDb pages allow indexing only when the administrator enables
search indexing. Catalog snapshots and error pages always request noindex
and nofollow. All responses use no-store, restrictive CSP, no-referrer,
nosniff and frame denial. Noindex is advisory, not access control. Public
metadata and share previews may be copied or cached by other parties.

## Authentication and compatibility

The Enter to watch action opens the normal Jellyfin web sign-in using only
a packed item ID or the server-mapped catalog item ID as the return target.
The first-party web client validates that target, retains it through the
existing login and PIN/profile-selection flow, then consumes it once the
normal session is ready. It opens the title, not a player or source list.
No auth decisions or permissions are changed. Existing client preferences
and private metadata resolution still apply. The receiving account needs matching metadata support to resolve the title. Clients that do not advertise the feature are unchanged.

The Open in app action is shown alongside Enter to watch for recognized
Android phones/tablets and Windows, macOS and Linux desktops. The link names
only the same public item ID and configured server origin. It opens title
details through the normal app session, not playback. A compatible Android
Chromium browser targets the released Android Mobile package explicitly and
has a [browser fallback](https://developer.chrome.com/docs/android/intents) to
the same web sign-in. Other supported clients use the existing app protocol
handler and can still choose Enter to watch if the app does not open. No app
launch is attempted until the recipient selects the action.

Recognized TV, console and unsupported mobile browsers get the browser
action only. User agent signals are conservative and cannot prove either the
device model or installation; unknown or ambiguous clients can always use
Enter to watch. A reduced Android tablet user agent needs a local touch
signal before the action is shown, and desktop-mode iPads that identify as
Macintosh are excluded by their touchscreen signal. No installation or login
credentials are sent via the link.

The public route is disabled by the operator independently of playback and
does not grant anonymous access to playback or account data.
See the [Stremio metadata contract](https://stremio.github.io/stremio-addon-sdk/api/responses/meta.html),
[Open Graph protocol](https://ogp.me/), and
[Content Security Policy reference](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy).

## Validation

The route tests exercise opt-in behavior, exact metadata identity, bounded
reads/concurrency/cache, ignored forwarding headers and query input, escaping,
and absence of provider secrets/streams. Web tests validate share URLs and
return-target restrictions. After building core, server and web, run
`.github/scripts/test-venaryo-public-title.py` with Playwright, aiohttp and a
supported Chromium binary. The local fixture exercises desktop/mobile
layout, Open Graph, clipboard, sign-in, the PIN picker, the authenticated
title route, and the signed-in Share action. These tests do not use real
accounts or establish the appearance of previews in external apps.
