# Web browser compatibility

The server-hosted Jellyfin-compatible web app and the standalone app use
the same Browserslist and Rsbuild configuration. The Chromium compilation
target is 68 (webOS TV 5.0); this is a JavaScript/CSS build target, not a
guarantee of device or media playback support.

Rsbuild 2 disables polyfills by default. Entry-mode core-js polyfills
are loaded before the application and its dependencies. This covers
missing ECMAScript APIs such as Object.hasOwn, Array.prototype.at, and
Array.prototype.toSorted. Usage-mode injection can break CSS extraction
when dependency compilation includes generated CSS modules; entry mode
avoids that issue. Browser and media APIs are not supplied by core-js;
capability checks and actual device testing are still required.

## Regression test

Build both variants with the repository's locked dependencies:

```sh
pnpm install --frozen-lockfile
pnpm -F web build
pnpm -F web build:standalone
pnpm -F web test:venaryo
```

For an actual Chromium startup test of the hosted bundle, use the
test-only Python dependency websocket-client 1.9.0 in a separate
environment:

```sh
python3 -m venv /tmp/venaryo-browser-test
/tmp/venaryo-browser-test/bin/pip install websocket-client==1.9.0
/tmp/venaryo-browser-test/bin/python packages/web/scripts/browser-compat-smoke.py \
  packages/web/dist /path/to/chromium --webos --language pt-BR
```

Repeat without --webos for the browser-only path. The test uses an
isolated loopback HTTP fixture, no real credentials or media, and
asserts the sign-in form, a public API request, effective locale,
polyfill behavior and absence of bootstrap exceptions. The optional
webOS bridge is simulated; the browser engine is real. For obsolete
browsers, run only in a disposable, unprivileged, network-isolated
container with read-only fixtures. The --isolated-container option is
for that environment only, not for normal browser usage or deployment.

## Validation scope

- Chromium 87 (webOS TV 22 engine): hosted sign-in startup passed in
  browser and simulated webOS bridge modes, with Portuguese locale.
- A current Chromium also passed hosted sign-in startup.
- Older Chromium 68 could not be exercised reliably in the test
  environment; webOS 5.x support is not certified.
- Real LG hardware, authenticated browsing and playback remain separate
  validation steps. Do not infer codec, DRM or native player support from
  the startup test.

References:
- [LG web engine versions](https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine)
- [Rsbuild browser compatibility](https://rsbuild.rs/guide/advanced/browser-compatibility)
- [Rsbuild polyfill configuration](https://rsbuild.rs/config/output/polyfill)
