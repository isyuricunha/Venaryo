# Venaryo for Roku

A native BrightScript/SceneGraph channel for Venaryo's Jellyfin-compatible API. The app uses Roku's remote, on-screen keyboard and native video player. There is no embedded browser, provider scraper or beta SDK.

## Build

From the repository root, with Python 3.9+ (Node.js 22+ and npm for development checks):

```sh
npm ci --prefix packages/roku/tools/validation --ignore-scripts
npm test --prefix packages/roku/tools/validation
python3 -B -m unittest discover -s packages/roku/tests -p 'test_*.py'
python3 -B packages/roku/tools/package.py
```

Set `VENARYO_TV_VERSION=1.2.3` to build with an exact shared stable TV version. The checked-in manifest defaults to the shared TV release floor of 1.0.0. The override changes only the version fields inside the packaged manifest; it does not modify the source tree. Major and minor components are limited to 255 and the patch to 65535 for compatibility with the shared TV release.

The **sideloadable** ZIP is `packages/roku/out/venaryo-roku.zip`; upload it directly to the developer installer on your Roku. Do not unzip it first. The ZIP contains only the manifest, BrightScript, component XML, and project-owned artwork, not Node.js, tests or development dependencies. Deterministic packages are built independently from the server, Android and desktop. A sideload ZIP is not a signed or certified Roku Store release. Roku allows only one development app on the device at a time. See [Roku: developer environment setup](https://developer.roku.com/docs/developer-program/getting-started/developer-setup.md).

## Using the app

- The installation opens on the Venaryo server. **Alterar servidor** accepts another trusted HTTPS Jellyfin API base, including its mount (for example `https://tv.example.org/jellyfin`). Your sign-in credentials go to the selected service; changing it forgets the previous session.
- Choose **Entrar com código** to authorize the displayed code from a phone already signed in to this server. Only the short code is displayed; its separate polling secret stays on the TV. Alternatively use a username and password. Accounts relying on Discord can approve Quick Connect from an authenticated device; there is no embedded Discord login.
- **Continuar assistindo**, **Catálogos**, and **Buscar** use the selected viewer. The app can browse seasons and episodes, request a profile switch (including the server's password/PIN challenge), and show the first page of the device-session list with the last-used time in the TV timezone. Servers without Venaryo-specific endpoints need not support the latter two features.
- The native video player handles pause, seeking and built-in audio/subtitle tracks supported by the Roku model. Press Back to return to the title. Sessions and VOD progress are sent to the same authenticated API in bounded, serialized requests.
- The client considers up to six distinct playable sources **for the same item**, retaining server order. Startup failure at the beginning can advance automatically; a paused video does not time out. If playback has a saved position and another version may have a different cut or audio, the TV asks whether to use that position or start the next version from the beginning. No progress or credentials are sent to the source provider by this app.

## Compatibility boundaries

Roku needs an actual supported video stream. Placeholder entries, provider-specific headers, browser-only grants (including Venaryo's private `/af/` routes), torrent/YouTube transports and browser-mediated entries are not advertised as playable. When no compatible alternative remains, the app displays an error rather than passing viewer credentials to a provider or waking an external player. Embedded tracks, network behavior, codec support, startup performance and store acceptance must be checked on real devices. No minimum Roku OS version or physical model has been certified by this project.

The player renders one artwork request for the selected row, paginates supported catalog responses, requests media only after explicit Play, and runs networking off the render thread. Registry access stays on the main thread. Session tokens are saved only for the chosen server in Roku's app registry; passwords, PINs and Quick Connect secrets are not persisted. Removing the app or **Sair desta TV** forgets local credentials. On-device tests should check cold start, expired/scoped credentials, Back during sign-in/playback, remote focus and an authorized fixture video on each target model.

## Validation
The BrighterScript checker validates the combined component code, and the off-device BrightScript interpreter runs real selection and scene handlers with controlled fixtures for pairing, session binding, revocation, catalog pagination, title selection, source eligibility, pause, and recovery. Python tests verify the native archive layout, resources, art dimensions, size and byte-for-byte repeatability. None of these checks is a TV, a certification submission, or proof of particular provider playback.

References: [Roku's Video node](https://developer.roku.com/dev/docs/video), [Quick Connect](https://jellyfin.org/docs/general/clients/quick-connect/), [Roku developer setup](https://developer.roku.com/dev/docs/developer-setup).
