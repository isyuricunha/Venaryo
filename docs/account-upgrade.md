# Player accounts and the schema 67 upgrade

## Before upgrading

Take a consistent database backup with the SQLite online backup API (or a PostgreSQL snapshot) and retain the matching instance key, configuration and previous image digest. Verify that the backup restores into a separate volume. Run the candidate against that copy with its own cache and no outbound delivery. Never start two versions against the same database.

Migration 67 recognizes the earlier viewer branch by the recorded migration IDs and names. It keeps the legacy tables, marks disabled viewer configurations as blocked and revokes their direct media grants. It does not reissue accepted invitations or turn old viewer passwords into configuration passwords.

A single legacy SMTP relay can be imported when its authenticated owner is the sole password administrator. The instance key must match. Existing relay settings take precedence. The importer does not guess when ownership is ambiguous or decrypting the relay fails. A conversion error rolls back migration 67. Earlier migrations may already have committed. Restore the pre-upgrade database before starting the old image.

## Administration

- In **Mail**, verify the relay and set the source UUID of a saved configuration. Discord and invited accounts inherit that configuration live. Authenticated SMTP requires TLS. Enter the password again when changing the destination or login.
- Use **Invites** to create a shareable link without SMTP, or to email a profile invitation. Both methods use the configured source profile. Select the link expiry (1–168 hours), copy it while it is displayed, and share it privately. The server does not retain the raw token. Pending invitations can be revoked. Test email delivery with a local inbox before any external delivery.
- In **Discord**, copy the callback URL shown on the intended public origin into the Discord application. Set the client ID, secret, server ID and allowed role IDs. An empty role list permits all verified members who have completed server screening. Zero means no account limit. A blank secret keeps the previous value for the same application.
- Only enable sign-in after the source profile and callback are ready. Never point the Discord API override at an untrusted service. Test instances must use disposable OAuth credentials and a local provider.

## Acceptance checks

1. Compare original user, profile, session, watch and preference fields before the first test login. Check integrity and foreign keys. Check that a disabled viewer cannot reuse a password or session.
2. Confirm the dashboard masks secrets. Verify a changed SMTP destination cannot use the old authenticated login. Exercise invite acceptance, single use, password reset, and rejection of the previous password.
3. In a clean browser, sign in through Discord. Verify the URL fragment is removed. Reload the player, verify that the same account remains active, then sign out. Repeat with a disallowed role and verify that no account is created.
4. Check that the player advances with audio before and after seeking. Save a favorite and resume position, restart the isolated app and verify both values and isolation from a second account.
5. Before external rollout, verify the actual Discord consent flow with the registered origin and test delivery to an approved mailbox. A mock provider and a local inbox only validate the application side.

## Discord player routing

A Discord account has its own configuration UUID. Successful callbacks open
`/jellyfin/web/index.html` on the shared API because a gateway may redirect
`/jellyfin/web/` to an owner alias. Keep the explicit document and the shared
API reachable. The player clears the fragment before the router starts and
validates the session with `/Users/Me`. A saved session can also resume from
the originating public alias when that alias has no separate login.

If the player returns to sign-in, check the message before retrying. Membership,
screening, role and verified email checks run on every Discord sign-in. A
temporary provider failure should never be interpreted as missing roles.
Never log authorization codes, fragment contents or access tokens.

For regression testing, start on a public alias in a clean browser, verify the
role warning with a disallowed account, sign in with an allowed account,
reload and reopen the alias in a new tab. Confirm the same profile opens and
that a different alias does not inherit the session.

### Linked viewer accounts

Discord and email invite accounts with a parent use the Discord username or
the registered profile alias as their primary name. The server label stays
separate. The web player inherits **Auto-play the first version** and **Find
versions when a title opens** from the parent owner, falling back to Everyone
when unset. Reload the player after a parent change. Linked accounts cannot
override these switches. Quick filters, badges and next-episode settings
remain personal. The Donate action opens LivePix and Source code opens the
Venaryo fork.

### Viewer controls

Dashboard → Users lists accounts and the additional profiles of the source
selected in Mail. The source owner cannot be blocked. Blocking preserves
history and denies subsequent authenticated requests. Unblocking restores
access. Existing direct connections to an external host cannot be recalled.
Maintenance keeps administration and the source owner available. The web
player checks every 20 seconds and the configuration UI every 30 seconds.
The sign-in form remains available for administrative recovery.

The source owner's web profile alone receives the copy-link action. This is
a UI permission, not DRM. Direct playback can expose a URL in network tools.
Invited email accounts can request a reset link under Settings → Account.
Settings → About links to Venaryo Desktop and Android packages. Any webOS or Tizen package identified as upstream is maintained by AIOStreams, not Venaryo. The default of 50 additional profiles per configuration
does not override explicit limits or the independent Discord signup quota.

### Profile invitations and password reset

Open the latest invitation in a browser. The username accepts 2–64 ASCII
letters, digits, dots, underscores and dashes, with a letter or digit at
each end. It is stored in lowercase. A rejected username can be corrected
without leaving the page. A link that has already been used, revoked or
expired requires a new invitation.

A shareable invitation does not require or verify a mailbox. The recipient
creates a username and password and signs in through the usual player.
Email password recovery is not available for that account. Shareable links
carry the capability in a URL fragment; the browser sends it in the body of
the invite validation and acceptance requests, not in the request path.
Migration 76 adds an invitation delivery marker and keeps existing email
invites and reset tokens intact.

If the mailbox received a message but the browser reports a DOM error,
check the invitation page separately from SMTP delivery. The form keeps
its changing button text inside elements so translation tools can replace
text nodes during a pending request. To reproduce this case, run
`pnpm -F frontend build`, install the locked demo dependencies with
`npm ci --prefix demo --ignore-scripts`, install the test browser with
`node demo/node_modules/playwright-core/cli.js install chromium --only-shell`
and run `node packages/frontend/scripts/invite-regression.mjs` from the
repository root. The browser uses intercepted requests. The server mail
suite exercises SMTP separately with a local Mailpit instance.

### Upcoming and the calendar

For each profile, Upcoming uses the same recent shows and watchlist as
the calendar. It shows the earliest unplayed future episode per show
within the configured window, even if the viewer is midway through
an episode or has a backlog. This also covers anime listed as regular
series with translated genres. Next Up and Continue Watching retain
their playback rules.

Anime providers using only season zero retain their original IDs.
Mixed season lists still treat season zero as specials. No release date
is inferred from a weekly cadence. An episode needs a date from the
provider or a linked tracker.

### Following

In **Discover → Following**, each viewer can manage the series and anime they
follow, independently of favorites or viewing history. Select a show to open its
details, unfollow directly from its card, or open Episode alerts to manage the
profile's audio, resolution and optional Discord settings. Missing catalog
metadata does not delete follows; retry to refresh the card.

The calendar and Upcoming prioritize the 100 most recently followed series
alongside the existing recent-history and watchlist windows. Unfollowing
removes the explicit subscription and its alerts but does not erase watch
history or favorites. A series still present in either of those lists may
therefore remain in the calendar.

### Release dates and time zones

Calendar dates retain their day in the web app, including TMDB midnight
values with a season number encoded in milliseconds. The Jellyfin API
represents these as midnight UTC with seven fractional zeros. Other timed
releases use the actual instant. A calendar date does not promise a specific
stream availability time.

Set `VENARYO_RELEASE_TIME_ZONE` to an IANA zone such as
`America/Sao_Paulo` on the server to choose when a date-only release
becomes eligible for Upcoming removal, watched state and catalog alerts.
The default is UTC. Restart the app after changing the variable.
The web app displays date-only entries on the same day in every locale
and converts timed entries to the viewer's local zone.

### Catalog notifications

In Dashboard → Users, expand Discord catalog notifications. Paste one
Discord webhook and choose Add and enable. Repeat for up to ten distinct
destinations. A saved legacy URL remains valid. Only a short fingerprint
is displayed. Disable pauses all destinations. Remove deletes the selected
destination and removing the last one disables delivery. Revoke exposed
tokens in Discord as well.

Every five minutes, the single-instance poller checks up to 12 first pages
of 30 entries and rotates through 12 shows from the source account.
The first scan establishes a silent baseline. Movies follow additions to
the catalog. Series, anime and episode alerts require an elapsed release
timestamp within the last 24 hours. Episode shelves never announce a parent
title as a premiere. The digest prefers an episode over its parent. For
anime using only season zero, an episode shares a deduplication key with
the equivalent first-season entry but links to the original provider ID.
Undated entries, future episodes, explicit unavailable episodes and
specials mixed with normal seasons are excluded from episode alerts.
The metadata does not guarantee playback availability.

The controls accept an individual URL with `append: true` or a destination
fingerprint with `removeId`. Legacy URL replacement is supported. URLs
are encrypted together. The local snapshot keeps bounded hashes of seen
items and successful per-destination deliveries. On a partial Discord
failure, successful destinations skip acknowledged items on retry. A
failed item must still be discoverable within its release window. A
network timeout after Discord accepts a request can still cause duplicates.
No viewing history or stream links are sent.

### Managing users from Profiles

Administrators can open **Profiles → Users & access** without leaving the
configuration editor. The original Profiles tab keeps its form mounted.
The access tab uses the dashboard's protected endpoints for source profiles,
account details, access changes, reset emails and individual account removal.
It shows 50 accounts per page and filters visible names and account UUIDs.
Batch deletion stays in Dashboard → Users. A configuration password or a
player PIN alone does not grant administrative access.

## Discord catalog notifications

Delivery uses all configured Discord webhooks with mentions disabled. Keep the webhook private. The player links open item details in the web client and require a signed-in account. No playback URL or session credential is included. Artwork is restricted to public HTTPS image paths on supported metadata hosts.

Each update is one Discord message. Batches of up to ten items use compact individual cards with a poster when available, a catalog link, and episode details where present. Larger batches use category summaries within Discord’s embed limits and explicitly show the number of omitted items. A catalog update or recap reports metadata, not verified playable media. Personal alerts for followed series use a separate episode-alert heading and retain the matched audio language and resolution.

The optional operator recap (`checkCatalogs(true)` in the initialized server runtime) is a one-time delivery. It checks recent-release shelves and eligible episodes with a release timestamp in the preceding 24 hours. It skips undated, future and explicitly unavailable episodes, fails closed on incomplete scans, and leaves the incremental notification snapshot untouched. It does not verify playback availability. Do not repeat a delivery without checking the channel first. Normal five-minute checks continue independently.
