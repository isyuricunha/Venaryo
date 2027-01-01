# Venaryo

**A self-hosted streaming server with a web player, personal watch history and shared catalogs.** Connect the addons you use, choose a version of a movie or episode, and pick up where you left off in your profile.

[**Venaryo documentation**](https://isyuricunha.github.io/Venaryo/docs/) · [Quick start](#quick-start) · [Viewer access](#viewer-access) · [Playback](#playback) · [Operations](#operations) · [Downloads](https://isyuricunha.github.io/Venaryo/docs/download/) · [Release history](https://isyuricunha.github.io/Venaryo/docs/changelog/)

**Native apps:** [Windows](https://isyuricunha.github.io/Venaryo/docs/download/#windows) · [macOS](https://isyuricunha.github.io/Venaryo/docs/download/#mac) · [Linux](https://isyuricunha.github.io/Venaryo/docs/download/#linux) · [Android](https://isyuricunha.github.io/Venaryo/docs/download/#android) · [Android TV / compatible Fire OS](https://isyuricunha.github.io/Venaryo/docs/download/#android-tv) · [LG webOS](https://isyuricunha.github.io/Venaryo/docs/download/#lg) · [Samsung Tizen](https://isyuricunha.github.io/Venaryo/docs/download/#samsung) · [Roku](https://isyuricunha.github.io/Venaryo/docs/download/#roku). Choose the installer for your device. Desktop, Android, the grouped TV apps and the server are versioned independently.

![Venaryo screening room preview](branding/venaryo-preview.webp)

<p align="center">
  <a href="https://github.com/isyuricunha/Venaryo/actions/workflows/venaryo-ci.yml?query=branch%3AVenaryo"><img src="https://github.com/isyuricunha/Venaryo/actions/workflows/venaryo-ci.yml/badge.svg?branch=Venaryo" alt="Venaryo CI"></a>
  <a href="https://github.com/isyuricunha/Venaryo/actions/workflows/venaryo-container-check.yml?query=branch%3AVenaryo"><img src="https://github.com/isyuricunha/Venaryo/actions/workflows/venaryo-container-check.yml/badge.svg?branch=Venaryo" alt="Native container checks"></a>
  <a href="LICENSE">AGPL-3.0-only</a>
</p>

## Start here

- **Watching on someone else's server?** [Connect and sign in](https://isyuricunha.github.io/Venaryo/docs/getting-started/).
- **Installing an app?** [Choose a stable installer for your device](https://isyuricunha.github.io/Venaryo/docs/download/).
- **Installing on a native TV?** [Get Venaryo for Android TV / TV Box, LG webOS, Samsung Tizen or Roku OS](https://isyuricunha.github.io/Venaryo/docs/apps/smart-tv/). The [download page](https://isyuricunha.github.io/Venaryo/docs/download/) links to the published packages for each device. New grouped TV releases include dedicated Android TV APKs for ARMv7, ARM64 and universal ARM, plus native LG, Samsung and Roku packages. TV releases are separate from mobile Android, Desktop and server releases; they are not store listings. Older grouped TV releases contain only LG, Samsung and Roku.
- **Running your own instance?** [Install the server](https://isyuricunha.github.io/Venaryo/docs/getting-started/deployment/) and [configure catalogs and sources](https://isyuricunha.github.io/Venaryo/docs/configuration/setup/).

The public site is documentation. The original [screening room demo](demo/README.md) remains in the repository for local use.

## Quick start

Use Docker with Compose v2, curl and OpenSSL on a Linux amd64 or arm64 host. Run this in a new directory. The [starter Compose file](compose.quickstart.yaml) binds to loopback and persists SQLite data under `./data`.

```sh
(
  set -eu
  umask 077
  mkdir venaryo
  cd venaryo
  curl -fsSL https://raw.githubusercontent.com/isyuricunha/Venaryo/Venaryo/compose.quickstart.yaml -o compose.yaml
  key=$(openssl rand -hex 32)
  printf 'SECRET_KEY=%s\n' "$key" > .env
  docker compose up -d --wait
)
```

Open [the configuration page](http://localhost:3000/stremio/configure) on the host. For later Compose commands, first run `cd venaryo`.

| Step | What to configure | What to check |
| --- | --- | --- |
| 1. Browse | Add a catalog and a metadata source that recognizes its IDs. | Open a title and check its details and episodes. |
| 2. Find streams | Add your stream sources and set language, quality and ordering preferences. | Check that the title has playable versions. |
| 3. Connect | Save with a password and use **Save & Install**. | Open the web player or use the connection details for a compatible Jellyfin or Stremio client. |
| 4. Verify | Play a title you have permission to access. | Check motion, audio, seeking and resume on the intended device. |

You supply the catalogs and sources. Keep configuration links, installation URLs, database backups and the original `SECRET_KEY` private. Losing the key can make encrypted settings unrecoverable.

### Before sharing your server

Set `BASE_URL` in `.env` to the exact external HTTPS origin and configure a trusted reverse proxy. Keep port 3000 private. Uncomment both operator authentication entries in `compose.yaml` and set `AIOSTREAMS_AUTH` and `AIOSTREAMS_AUTH_PERMISSIONS` in `.env`. Assign permissions to **each** operator. An omitted operator defaults to admin. Recreate the service with `docker compose up -d --wait` and verify access from a signed-out browser.

Compose passes only the settings referenced in the service configuration. See the [sample environment](.env.sample), [variable reference](https://isyuricunha.github.io/Venaryo/docs/configuration/environment-variables/) and [deployment guide](https://isyuricunha.github.io/Venaryo/docs/getting-started/deployment/).

## Viewer access

Operators manage the instance. Viewers use a player account or a profile with its own progress, favorites and history. To share a common setup, select the saved source configuration in **Mail** before enabling invitations or Discord sign-in.

| Task | Where to start |
| --- | --- |
| Manage profiles | Open **Profiles** in configuration to edit names, PINs and profile settings. The shared configuration supports up to 50 additional profiles. |
| Review access | Open **Profiles → Users & access** as an administrator to find accounts and profiles, block access or restore it. |
| Invite a viewer | Open **Invites** and create a time-limited private link without SMTP, or configure and test the SMTP relay in **Mail** to send an invitation or support password recovery by email. |
| Sign in with Discord | Register the displayed callback, set the server and allowed role IDs, and choose the account limit. Zero removes the Discord account cap. An empty role list allows all eligible server members. |
| Pause access | Use maintenance mode during service work. Keep the administrator session and source owner profile available to verify recovery. |
| Monitor followed series | In **Users & access → Personal episode alerts**, set the interval in minutes (default 5, 0 pauses checks). The server checks subscriptions while players are closed. Each viewer can use **Follow series** on a title and choose audio, resolution and an optional Discord webhook in **Notices → Episode alerts**. |
| Announce releases | Configure an optional Discord webhook for catalog digests. The server checks recent-release shelves every five minutes. The first scan records existing titles silently. Subsequent additions include movies, series and anime. Episode discovery rotates through shows and depends on addon metadata. Discord embeds use public artwork and link to authenticated Venaryo title or episode pages. Check the last scan and delivery status in the dashboard. |

Linked viewers inherit version selection preferences from the source configuration. The owner can configure automatic first-version playback and version discovery when a title opens. Restricting the copy-link control helps avoid accidental sharing. A client receiving a direct stream can still inspect its URL.

See [account migration and acceptance checks](docs/account-upgrade.md) before upgrading an existing viewer installation.

## Playback

Venaryo evaluates the source and client capabilities before choosing how to deliver a stream. You can also pick a version manually. The web player can use the following paths when eligible.

| Mode | What the server does |
| --- | --- |
| Direct play | Lets the client play the original source. |
| Authenticated relay | Forwards the original bytes through the server when the client needs a compatible delivery path. |
| Remux | Repackages compatible tracks without encoding them again. |
| Transcode | Converts incompatible audio, video or both within the server's resource limits. |

The published image includes FFmpeg and FFprobe. Managed fallback requires an authenticated viewer on the configured HTTPS web origin. Browser support, source restrictions, expiring links and available CPU affect the result. Find native client installers on the [stable download page](https://isyuricunha.github.io/Venaryo/docs/download/).

[Playback architecture](packages/docs/architecture/venaryo-playback.md) · [Browser compatibility](docs/browser-compatibility.md) · [Recovery](docs/playback-recovery.md) · [Diagnostics](docs/playback-diagnostics.md)

## Operations

### Keep browsing responsive

Set separate lifetimes for catalog pages and title metadata. Give frequently updated shelves shorter lifetimes. The starter file includes commented examples for authenticated Redis, PostgreSQL and cache sizing. A single instance can use SQLite without Redis.

To refresh busy catalogs before users open them, enable cache warming and choose the global scope in Compose or in the dashboard. Equivalent catalog configurations share the work, and global warming does not read personal watch history. To keep warming limited to specific configurations, choose alias scope instead. [Cache warming](docs/cache-warming.md) uses bounded requests for catalog pages and title metadata; it never requests streams. Environment overrides take precedence over dashboard settings.

### Upgrade and roll back

1. Check [Venaryo release notes](https://isyuricunha.github.io/Venaryo/docs/changelog/) and [published images](https://github.com/users/isyuricunha/packages/container/package/venaryo). Git tags use `venaryo-vX.Y.Z`. Images use `ghcr.io/isyuricunha/venaryo:vX.Y.Z` and `latest` tracks stable promotions.
2. Record the current image digest. Stop writes, back up the database, `.env` and Compose file together, then verify a restore in isolation. Stop the container before copying SQLite files.
3. Pin the desired version or multi-platform digest in Compose. Run `docker compose pull && docker compose up -d --wait`. Verify login, profiles and playback.
4. If a migration needs to be reversed, restore the previous database, matching key and image together. Never run two versions against one database.

### Troubleshoot

| Symptom | First check |
| --- | --- |
| Empty shelf or missing episodes | Confirm that the catalog IDs resolve through the configured metadata addon. |
| Works in a browser tab but fails in the player | Check redirects, range requests, content type, codecs and the selected playback mode on that device. |
| Discord returns to login | Match the external origin and callback exactly, then verify membership, screening, roles and the account limit. |
| A setting is locked | Check for a Compose override or an inherited owner setting. |

When [reporting an issue](https://github.com/isyuricunha/Venaryo/issues), include the image digest or commit, client version, steps and sanitized diagnostics. Remove signed URLs, credentials and viewer identifiers.

## Development

Use Node.js 24 and the pnpm version pinned in [package.json](package.json). Start from the `Venaryo` branch.

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm run build
pnpm -F core test
pnpm -F server test
pnpm -F frontend test
pnpm -F web test:venaryo
```

The [developer guide](packages/docs/content/docs/guides/development.mdx) covers local setup. Start with [core](packages/core/src/playback) for planning, [server routes](packages/server/src/routes/jellyfin) for delivery and [the web player](packages/web/src/lib/playback) for client behavior. The [demo](demo/README.md) has a separate browser test suite.

<details>
<summary>Build from source instead</summary>

The repository's existing `compose.yaml` remains the source-build workflow. Install Git, OpenSSL, Node.js 24 and Docker Compose, then:

```sh
git clone --branch Venaryo --single-branch https://github.com/isyuricunha/Venaryo.git venaryo
cd venaryo
(umask 077; cp -n .env.sample .env)
openssl rand -hex 32
```

Set `BASE_URL=http://localhost:3000` and `SECRET_KEY` in `.env`, preserving any existing encryption key. Leave `DATABASE_URI=sqlite://./data/db.sqlite` for a single-container install.

```sh
node scripts/generateMetadata.cjs &&
docker build --target venaryo-local -t venaryo:local . &&
docker compose up -d --no-build --pull never --wait
```

Generate metadata again when building a different revision. An untagged checkout reports `unreleased` and records its commit.

</details>

Native Linux amd64 and arm64 checks run before release. GitHub Pages, Semantic Release and GHCR publication have separate workflows. See [runtime packaging](packages/docs/architecture/venaryo-runtime-packaging.md), the [release runbook](docs/releasing.md) and the [release history](https://isyuricunha.github.io/Venaryo/docs/changelog/).

## Credits and license

Venaryo is an independent fork of [AIOStreams](https://github.com/Viren070/AIOStreams) by Viren070 and contributors. Visit the [original AIOStreams site](https://aiostreams.org/) for its documentation and release history. Venaryo maintains its own web player, server changes and release process. The pinned [AIOStreams engine](https://github.com/AIOStreams/engine) handles torrent and Usenet operations. FFmpeg handles media conversion. Some technical names remain for [compatibility](docs/project-identity.md).

Venaryo is licensed under the [GNU Affero General Public License v3.0 only](LICENSE). Third-party components retain their respective licenses and notices.

<details>
<summary>Additional upstream credits</summary>

- [mpv](https://mpv.io), [FFmpeg](https://ffmpeg.org), [libass](https://github.com/libass/libass), [Media3 ExoPlayer](https://github.com/androidx/media), [WebGPU-Player](https://github.com/alchemyyy/WebGPU-Player), and [JASSUB](https://github.com/ThaUnknown/jassub) provide playback and subtitle components.
- [Jellyfin](https://jellyfin.org) provides the API model used by compatible clients.
- [mediaflow-proxy](https://github.com/mhdzumair/mediaflow-proxy) and [stremthru](https://github.com/MunifTanjim/stremthru) inform upstream integrations.
- UI components and issue templates were adapted with permission from [Seanime](https://github.com/5rahim/seanime).
- [NzbDAV](https://github.com/nzbdav-dev/nzbdav) and [AltMount](https://github.com/javi11/altmount) support was inspired by [UsenetStreamer](https://github.com/Sanket9225/UsenetStreamer).
- The original structure was based on [stremio-easynews-addon](https://github.com/sleeyax/stremio-easynews-addon); the formatter was adapted from [Zipline](https://github.com/diced/zipline).
- The Stream Expression Language uses [expr-eval](https://github.com/silentmatt/expr-eval) through the patched [expr-eval fork](https://github.com/jorenbroekema/expr-eval).

</details>
