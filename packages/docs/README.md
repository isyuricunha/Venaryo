# Venaryo documentation

[Read the guide](https://isyuricunha.github.io/Venaryo/docs/). This Fumadocs site is the documentation for the Venaryo fork. It does not connect to a player, an instance or a database.

## Edit and preview

Use the Node.js version in the Pages workflow and the pnpm version pinned in the root `package.json`. From the repository root:

```sh
corepack enable
pnpm --filter docs --filter aiostreams --filter @aiostreams/core... install --frozen-lockfile
pnpm --filter docs dev
```

Edit the MDX in `packages/docs/content/docs/`. Add a new guide to the collection filters in `packages/docs/source.config.ts` and to the appropriate `meta.json` for the sidebar. Changelog entries named `venaryo-*.mdx` belong to Venaryo; historical upstream files remain in Git and are not published as fork releases. The environment-variable reference is generated from the fork's settings schema at build time.

## Test the Pages export

```sh
export NEXT_PUBLIC_DOCS_BASE_PATH=/Venaryo/docs
export VENARYO_DOCS_ORIGIN=https://isyuricunha.github.io
pnpm --filter docs build
dest="$(mktemp -d)/site"
python3 -B packages/docs/scripts/test-pack-pages.py
python3 -B packages/docs/scripts/pack-pages.py "$dest"
python3 -B packages/docs/scripts/check-doc-links.py "$dest"
npm ci --prefix packages/docs/scripts/browser --ignore-scripts --no-audit --no-fund
DOCS_CHROME=/usr/bin/google-chrome npm --prefix packages/docs/scripts/browser test -- "$dest"
```

`DOCS_CHROME` accepts the path to a local Chromium-family browser. If the matching Playwright Chromium is already installed, omit the variable. The smoke test starts its own loopback-only server; it does not use the public site. For manual inspection, serve the artifact mounted at **/Venaryo/** rather than at the origin root.

## Publish

The existing [Pages workflow](../../.github/workflows/venaryo-demo-pages.yml) now publishes this documentation instead of the demonstration player. Pull requests only build and test. The canonical `Venaryo` branch can upload and deploy the tested artifact on a relevant push or explicit dispatch; Pages settings must use **GitHub Actions**. A deploy-only retry reuses the validated artifact. If it has expired or the documentation inputs changed, run all jobs on the current revision. This workflow does not create app releases, server releases, tags or container images.

New static illustrations belong in `packages/docs/public/venaryo/`. The publication step omits archived upstream media and accepts only designated public asset types. Do not add private instance settings, credentials, build caches or source maps. Keep every code and attribution notice applicable to material retained from [AIOStreams](https://github.com/Viren070/AIOStreams).
