# Proactive catalog and metadata cache warming

Venaryo can keep first-page catalog and title metadata entries warm before a user opens them. This is independent of stream preload and next-episode precache. It never requests streams, media files or subtitle downloads, and uses the existing native manifest, catalog and metadata cache keys, validators, TTLs and locks. Redis is recommended for persistence across application restarts; the same mechanism also works with the native memory backend.

## Enable

In the administrator dashboard, open **Settings → Addon Resources → Warm**,
enable **Proactive catalog cache warming** and set **Cache warming scope** to
`global`. Alternatively, set these variables in the same Compose service or
its environment file:

```dotenv
VENARYO_CACHE_WARM_ENABLED=true
VENARYO_CACHE_WARM_SCOPE=global
```

Global mode discovers eligible catalog configurations automatically, including
newly saved ones. It warms supported public catalog and metadata resources
once per equivalent effective configuration. Viewers inheriting the same
settings can benefit without selecting each account. Automatic discovery is
limited to the shipped Cinemeta and Anime Kitsu metadata endpoints with
compatible settings. Custom URLs, proxies and request-dependent variants are
not eligible for automatic warming. Keep any administrator-approved aliases in `VENARYO_CACHE_WARM_ALIASES` if custom
configurations should also be considered for native cache warming. Those
additions do not enter the shared search index. Global warming does not read
personal watch state or relax normal access controls.

To warm only specific saved configurations, choose `aliases` and set
`VENARYO_CACHE_WARM_ALIASES=your-existing-alias`. This remains the default scope
for compatibility. An empty alias list in that mode warms nothing. Alias names
must already resolve through the existing configuration alias mechanism. No new
credentials or access tokens are needed.

The feature is disabled by default. Environment overrides take precedence
over saved dashboard values. Restart the application after changing the enable
flag, scope, profile or interval. Other limits can be adjusted in the dashboard.
The task appears as **Warm catalog and metadata caches** in the native task
manager; a pass is requested after the HTTP listener starts.

## Defaults and operation

| Setting | Default |
|---|---:|
| Interval | 120 seconds |
| Outbound request budget | 60 seconds per pass |
| Maximum upstream requests (manifest, catalog, meta combined) | 64 |
| Maximum individual request time | 5 seconds, additionally capped by native timeouts |
| Refresh lead | 300 seconds, capped at one quarter of each resource TTL |
| Catalog first pages per pass | 24 |
| Candidate titles per first page | 4 |
| Distinct metadata titles per pass | 40 |
| Watch-state prioritization | Alias scope only, enabled by default |

Target configurations and non-priority catalogs rotate across passes. The first
home shelves receive priority. Merged shelves expand into native source catalog
requests without changing merged pagination state. Catalogs requiring search
terms and live TV/guide catalogs are excluded. Recent releases are prioritized
when an explicit release date is available; unknown dates retain the native
order.

In alias scope, visible unlocked profiles can contribute a small number of
favorites and ongoing titles. Hidden or PIN-protected profiles are excluded,
as are shared-history profiles whose owner is hidden or locked. This
prioritization can be disabled separately and is never used in global scope.

Only missing or nearly expired entries are refreshed. Manifests retain the upstream stale window. If automatic public warming has no current proof of a cached manifest, it may refresh that key up to one quarter of its normal TTL (at most five minutes) earlier than a foreground refresh. The same native lock and request budget apply, and manifests outside that window are not forced or cleared. Verified public metadata candidates that cannot fit in the current request budget may continue in a later eligible pass, with their original native expiry and effective configuration unchanged; no private titles are queued. Disabled resource caches are respected, including self-caching addons where configured. A failed refresh or a suspiciously empty first page preserves an existing nonempty entry until its original expiry. Request failures trigger bounded per-origin backoff. Background catalog and metadata requests use the existing low-priority lane and run serially; foreground traffic retains its own lane. The task is coordinated as a single replica when Redis is enabled. With a local memory backend, each replica maintains its own cache.

## Limits and monitoring

The request budget is intentionally bounded, not a promise to refresh every enabled catalog before expiry: coverage depends on the number of eligible configurations, TTLs, source response times and configured limits. Do not lower the interval or raise the request limit indiscriminately. The task skips configurations requiring proxy or variant-specific request context; stateful addon presets that can create remote configurations are excluded. Request-dependent addon results are not guaranteed to match a specific client context. Keep explicit aliases limited to configurations appropriate for server-side metadata requests.

Review the native task status and aggregate pass counters in application logs (checked pages/titles, upstream requests, refreshed/reused/failed/skipped). These counters do not contain title names, account names or credentials. Check Redis memory, expiration and cache hit/miss metrics separately; Redis global hit ratio also includes other internal keys. Compare cold and warm navigation latency before increasing the budget. No extra cache database, downloaded media, or new service is required.

Switch the scope back to `aliases` and restore the previous alias list to
roll back to selected configurations. Or disable warming to stop the task.
Restart after either change. Existing native cache entries continue to expire
normally.

## Profiles and search

Set `VENARYO_CACHE_WARM_PROFILE` in the environment or choose a profile in
Resources, then enable warming with the scope you want and restart. Explicit
environment and dashboard settings override the profile defaults.

| Default | normal | aggressive | maximum |
|---|---:|---:|---:|
| Interval in seconds | 120 | 90 | 60 |
| Upstream requests per pass | 64 | 128 | 128 |
| First pages | 24 | 50 | 100 |
| Candidates per page | 4 | 10 | 20 |
| Metadata titles | 40 | 80 | 100 |
| Catalog TTL in seconds | 300 | 3600 | 10800 |
| Metadata TTL in seconds | 300 | 86400 | 172800 |

The longer TTLs apply to native catalog and metadata caches across the instance,
including searches. Existing keys expire on their original schedule. Watch Redis
memory and eviction rates as entries accumulate. The request and time budgets
still apply across the entire pass.

The two higher profiles load the Cinemeta suggestions feed in the background
when selected. A small process-local index stores titles, original names,
years and poster references from warmed shelves. Set `VENARYO_SEARCH_INDEX_MIB`
to control its estimated size (32 MiB by default, 0 to disable). This limit
covers only the index. It excludes Redis, the suggestion feed and other heap
allocations. Logs include `indexedTitles` and `indexBytes`. Restarting clears
the index. With Redis, only the process performing a pass indexes those pages.
Global mode shares provisional title results only between configurations
whose compatible public catalog context can be verified. An existing native
cache entry can still serve ordinary requests, but it does not seed the
shared index until a scheduled refresh verifies the public catalog fetch.
Global warming does not purge the cache or force an extra refresh for the
index. Regular search is available before the shared index is ready. The
notice editor does not read the global index across configurations. In alias scope,
inherited configurations use both the child and parent revisions for scoped
lookups. If an alias is unavailable, the higher profiles try the next alias
within the same deadline, still warming at most one configuration per pass.

The web app requests progressive results for first-page movie and series
searches. It can display local matches and early catalog responses while other
catalogs finish. Only the complete response enters the client query cache.
Other clients continue to receive ordinary JSON. Disable response buffering
for these requests if a reverse proxy delays streamed responses.

`JELLYFIN_SEARCH_CONCURRENCY` limits each search to 8 concurrent catalog reads
by default. The existing per-configuration limit also applies. Faster catalogs
are scheduled first after sampling. The server interleaves final results in
configured order. Changing terms cancels the browser request and skips queued
reads. Already running shared addon requests may complete and populate Redis.

On a progressive search the index lookup runs alongside catalog requests.
Merged catalogs can preview individual source results. The first nonempty
snapshot can be sent immediately. Later arrivals are batched at 150 ms
intervals, up to eight live previews. The server limits all previews
to 4 MiB combined. The final response still uses the full
merge, configured ranking, filters and page limit. No search deadline cuts off
late sources. Existing addon timeouts still apply.

At debug level, the `jellyfin-search` logger reports elapsed milliseconds from
the item handler to engine readiness, first preview (if any), and final page
preparation. These timings exclude proxy buffering and browser rendering.

### Search consistency and alternate listings

The web app separates results by server, profile, item types and exact term.
Editing the field hides the previous term and its suggestions immediately.
The browser cancels obsolete requests. Each progress frame replaces the
previous snapshot, keeping the relative positions of surviving IDs. The
search indicator stays visible until the title requests settle. A provisional
match can disappear if the providers do not confirm it. Reading the same
warm index no longer rotates its 96-entry window.

A fresh in-memory result can still be reused. When entering a stale search
the browser waits for the server. Once a reply has arrived on this visit,
the results stay visible while a change such as adding a favourite refreshes
them. A failed refresh still clears the affected results. The browser saves
only complete search replies to IndexedDB,
without the pagination delay. It reads a saved search only after a connection
failure, subject to the device retention setting. Application errors do not
trigger that fallback. The search key version isolates older entries without
clearing any other cache. Existing server-side catalog TTLs still apply.

For Jellyfin title search, a browsable catalog can advertise a search filter
and still return its regular shelf. Before applying the result limit, the
server checks pages with at least ten eligible titles and a normalized search
of at least two characters (raw input at most 128 characters). When fewer
than half match, only matches from that page enter previews and results.
The check uses word prefixes in names, aliases, original titles, identifiers
and release information. It ignores a leading article. Dedicated search
providers and small pages keep their original results. This heuristic can
miss a translation if a browse provider omits all matching names. It does
not validate the relevance of each result from a dedicated search provider.

Within each home catalog row, Discover grid or search result set, the web
app groups compatible movie or series listings by type, year and normalized
title. Exact IMDb or TMDB movie IDs also connect translations from the same
year. Series with different localized names can share a card when the TMDB
show ID and premiere year match. Explicit season, part and special labels
block this translation shortcut. Conflicting provider IDs and missing years
stay separate. The provisional index retains validated public provider IDs
so it can apply the same rule before the live response arrives.
The card favors a listing with playback progress, then a favorite, a watched
listing or one with known provider IDs. More IDs break ties. Use the count on a card or its
context menu to open an alternate listing. Each keeps its original details,
sources and watch state. Catalog pagination, favorites, history, stock
Jellyfin libraries and the native API response format are unchanged.

Movie and show searches share a grid by default. Turning off **Combine movie
and show results** keeps the separate requests and rows. The counts reflect
the cards in the current reply after grouping. Filtering, sorting and paging
operate on that reply locally. Selecting a poster opens the list with a preview.
**Details** opens the title page. Closing the preview returns to the selected card.

Run `pnpm -F core test`, `pnpm -F web test:venaryo` and, after building core,
`pnpm -F server exec vitest run src/routes/jellyfin/cache-warm-plan.test.ts`.
After building the web app, run
`python3 .github/scripts/test-venaryo-browser-search.py` with aiohttp,
Playwright and Chromium installed. Set `CHROME` to use an existing Chromium
binary. The browser test uses a loopback server, synthetic catalog data and
isolated browser contexts.
