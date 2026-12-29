# Venaryo for LG and Samsung TVs

These are **installed TV clients**, not a link to Venaryo in a browser. The package contains the Venaryo interface, its remote-control navigation, and the platform integration. LG uses the TV's media element and a small companion Luna service for auxiliary byte reads. Samsung uses AVPlay. Both use the same Venaryo server and account model as the other apps; they do not include accounts, credentials or media.

| TV | Developer package | Target |
| --- | --- | --- |
| LG webOS | `io.github.isyuricunha.venaryo_<version>_all.ipk` | webOS 23 or newer |
| Samsung Tizen | `Venaryo.wgt` | Tizen 7.0 or newer; sign for the target TV |

A package build is not store publication, device certification, or proof of codec support. Firmware, hardware generation and media format matter. The apps open the Venaryo login on their first run; a self-hosted installation can be selected from the server chooser. Do not put passwords, pairing codes or certificates into a build.

## Build

From the repository root, install the locked dependencies as usual, then choose a target. LG packaging also requires Python 3 (use the `py -3` launcher on Windows) to normalize the unsigned official SDK package for repeatable release builds.

```sh
pnpm -F @venaryo/smart-tv build:webos
pnpm -F @venaryo/smart-tv build:tizen
node --test packages/smart-tv/tests/*.test.mjs
```

The two commands compile the standalone web client with the TV build profile. The grouped TV release uses one stable version for the LG, Samsung and Roku artifacts. For CI or a manual versioned build, export `VENARYO_TV_VERSION=x.y.z` and compile the web client once with `VENARYO_TV_BUILD=1` and `APP_VERSION` set to that same version, then run `node packages/smart-tv/scripts/build.mjs webos` and `node packages/smart-tv/scripts/build.mjs tizen` with the version override still set. This updates both the native LG app and its bundled service, as well as the Samsung manifest. Without an override, local builds use the version in this directory's `package.json` (starting at 1.0.0 for TV store submission). Outputs are under `packages/smart-tv/out/`. This project does not depend on the upstream AIOStreams release feed.

## Install on a development TV

**LG.** Put the computer and TV on the same trusted network. Install **Developer Mode** from the LG Content Store, sign in, enable developer mode, restart if prompted, and enable **Key Server**. On the computer add the TV, request its key using the passphrase displayed by the app, then install and launch:

```sh
cd packages/smart-tv
pnpm exec ares-setup-device
pnpm exec ares-novacom --device YOUR_TV --getkey
pnpm exec ares-install --device YOUR_TV out/io.github.isyuricunha.venaryo_1.0.0_all.ipk
pnpm exec ares-launch --device YOUR_TV io.github.isyuricunha.venaryo
```

Replace the alias and filename with your own. Check and extend the session **before** it expires; LG may remove developer apps when developer mode expires. [LG's official device setup](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app)

**Samsung.** Enable Developer Mode on the TV, enter your computer's IP, restart and pair it in the Tizen Studio Device Manager. In Samsung Certificate Manager create a TV profile containing that device's DUID and enable **Permit to install applications** if required. The build output is unsigned by default; uploading that file alone will **not** install it. On Linux or macOS with Tizen Studio on the PATH:

```sh
TIZEN_PROFILE=YourSamsungProfile pnpm -F @venaryo/smart-tv build:tizen
cd packages/smart-tv/out
tizen install -n Venaryo.wgt -t YOUR_TV
```

On Windows, build unsigned, then run the official Tizen CLI in a local terminal: `tizen package -t wgt -s YourSamsungProfile -o SIGNED_OUTPUT -- packages/smart-tv/out/tizen`. Install the resulting signed widget by its actual filename. Keep both private signing keys off Git and CI. Retain your author certificate for future updates. [Samsung TV device testing](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/tv-device.html) · [Samsung certificates](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/creating-certificates.html)

## Smoke test

From a clean install, navigate with arrows, OK and Back. Pair a test account, select a profile and play a known compatible, authorized video. Check seeking, subtitles, stopping, resuming, leaving the app and reopening it, and sign out. Repeat on each target OS before claiming physical-TV compatibility. LG's developer session and Samsung's signing profile are local-device prerequisites, not app settings.

The packages follow Venaryo's own identity and independently versioned TV build. They do not replace or migrate the original AIOStreams app. The packaging and player integrations were adapted from [Viren070/AIOStreams](https://github.com/Viren070/AIOStreams); upstream licensing and notices are preserved. The launcher mark uses Venaryo's existing desktop artwork.
