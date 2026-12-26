# Venaryo screening room

A local, static preview of the Venaryo player. The [public Pages site](https://isyuricunha.github.io/Venaryo/docs/) now hosts the documentation instead. Visitors can choose among three original nine-second silent shorts, play, pause and seek, switch away and resume in the same tab, or explore how a self-hosted server delivers media. The clips play directly from this site. There is no connection to an instance, external catalog, addon, account, or transcoder. No analytics, cookies, or remote assets.

Search by title or theme. Use the heart to add a short to **My list**, then switch between Alex and Sam to see separate histories, resume positions and lists. **Versions** switches between two H.264 MP4 encodes (800 × 450 and 416 × 234) at the same playback position. **Back to details** pauses the player. Reset one profile in the switcher or reload to clear both.

## Preview and test

Serve `demo/public/` with any static HTTP server. For example, from the repository root run `python3 -m http.server --bind 127.0.0.1 --directory demo/public 8080`, then open <http://127.0.0.1:8080/>.

The browser smoke test mounts the artifact at **/Venaryo/** and checks playback, seeking and in-tab resume, source errors and recovery, keyboard controls, narrow and wide layouts, offline assets, and the no-JavaScript fallback. It uses Node.js 24 and an installed Chromium or Google Chrome. Set `DEMO_CHROME` to a browser executable if needed:

```sh
npm ci --prefix demo --ignore-scripts --no-audit --no-fund
npm --prefix demo test
```

The public directory contains only the checked page, styles, script, mark, posters and clips. The three animations are original procedural illustrations rendered by `demo/generate.py`. To rebuild the media, install Python with NumPy and Pillow plus FFmpeg with libx264, then run `python3 demo/generate.py`. Neither build tools nor media generation are required by visitors.

## Publication

The GitHub Pages workflow now publishes the [Venaryo documentation](../packages/docs/README.md). The screening room remains a standalone local demo; editing it does not publish a site or release an app.
