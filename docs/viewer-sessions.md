# Devices and viewer sessions

Open the player’s **Settings → Account → Devices and sessions** to see the
sign-ins recorded for your account. The current device is marked and cannot be
removed by the device manager. Sign out a different device, or all other
recorded sessions, without changing your watched history, profiles or PINs.
The owner of a configuration can manage that account’s devices; a profile
viewer can manage its own recorded sign-ins. A linked account has its own
separate scope. Switching profiles keeps the same device sign-in.

The list shows the client name, human-readable device name and approximate last
use (recorded at most once per 15 minutes for an identified device). The device
list does not store or expose IP addresses, raw device identifiers, access
tokens or stream URLs. Existing Jellyfin sign-ins with a live tracked session
are retained and fill in previously unknown metadata after use. Older tokens
issued before session tracking existed remain compatible but cannot be managed
individually: sign out and sign in again to register that device. A revoked or
expired tracked session must sign in again and cannot be silently recreated.

Revocation prevents subsequent authenticated player and private media requests,
including cookie-based HLS assets on other server replicas. A request already in
progress or a direct connection to an external media server cannot always be
recalled. Stremio installation credentials and administrator-issued Jellyfin
API keys are separate capabilities and keep their existing management paths.

## Upgrade and compatibility

Migration 75 adds nullable display fields and a viewer-scoped index to the
existing direct-media session table. It neither replaces accounts nor changes
watch history or credentials. Test database migrations using an isolated backup,
verify the session and profile flows, and keep the matching pre-upgrade image
and backup available. Do not start two versions against the same production
database during the migration.
