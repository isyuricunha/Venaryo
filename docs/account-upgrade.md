# Player accounts and the schema 67 upgrade

## Before upgrading

Take a consistent database backup with the SQLite online backup API (or a PostgreSQL snapshot) and retain the matching instance key, configuration and previous image digest. Verify that the backup restores into a separate volume. Run the candidate against that copy with its own cache and no outbound delivery. Never start two versions against the same database.

Migration 67 recognizes the earlier viewer branch by the recorded migration IDs and names. It keeps the legacy tables, marks disabled viewer configurations as blocked and revokes their direct media grants. It does not reissue accepted invitations or turn old viewer passwords into configuration passwords.

A single legacy SMTP relay can be imported when its authenticated owner is the sole password administrator. The instance key must match. Existing relay settings take precedence. The importer does not guess when ownership is ambiguous or decrypting the relay fails. A conversion error rolls back migration 67. Earlier migrations may already have committed. Restore the pre-upgrade database before starting the old image.

## Administration

- In **Mail**, verify the relay and set the source UUID of a saved configuration. Discord and invited accounts inherit that configuration live. Authenticated SMTP requires TLS. Enter the password again when changing the destination or login.
- Use **Invites** to send and track profile invitations. Test with a local inbox before any external delivery.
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
Settings → About offers upstream stable packages for desktop, Android,
webOS and Tizen. The default of 50 additional profiles per configuration
does not override explicit limits or the independent Discord signup quota.

### Catalog notifications

In Dashboard → Users, enter a Discord incoming webhook and choose Save
and enable. Delivery is off by default. The encrypted webhook is never
returned by the controls API. Use a dedicated channel. Disable or remove
the hook here and revoke it in Discord if exposed.

The single-instance poller checks recent and release shelves of the source
account every 15 minutes. Each run inspects up to 12 first pages (30 items
each) and 12 series or anime metadata records, rotating candidates. Shelf
names must indicate recent additions or releases in English or Portuguese.
Episodes require an elapsed release date or explicit availability. The first
observation of each shelf or show is silent. Changes are relative to observed
catalog metadata, not guaranteed broadcast times or playable availability.
Gaps in upstream data, caching or items leaving the first page can delay or
omit updates. Digests list up to ten changes and count the rest. Delivery
failures retry on the next scan. Bounded hashes persist beside the database
in venaryo-catalog-alerts.json. No viewing history or stream links are sent.

### Managing users from Profiles

Administrators can open **Profiles → Users & access** without leaving the
configuration editor. The original Profiles tab keeps its form mounted.
The access tab uses the dashboard's protected endpoints for source profiles,
account details, access changes, reset emails and individual account removal.
It shows 50 accounts per page and filters visible names and account UUIDs.
Batch deletion stays in Dashboard → Users. A configuration password or a
player PIN alone does not grant administrative access.

## Discord catalog notifications

Delivery uses the configured Discord webhook with mentions disabled. Keep the webhook private. The player links open item details in the web client and require a signed-in account. No playback URL or session credential is included. Artwork is restricted to public HTTPS image paths on supported metadata hosts.

The optional operator recap (`checkCatalogs(true)` in the initialized server runtime) is a one-time delivery. It checks recent-release shelves and eligible episodes with a release timestamp in the preceding 24 hours. It skips undated, future and explicitly unavailable episodes, fails closed on incomplete scans, and leaves the incremental notification snapshot untouched. It does not verify playback availability. Do not repeat a delivery without checking the channel first. Normal five-minute checks continue independently.
