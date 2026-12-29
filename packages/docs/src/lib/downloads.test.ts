import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALL_RELEASES, buildDownloads, type Platform } from './downloads';

const publishedAt = '2026-12-29T07:43:10Z';
function fixture() {
  const tag = 'venaryo-tv-v1.0.0';
  const desktopTag = 'venaryo-v1.28.0.20261229071001-desktop-v0.1.22';
  const makeUrl = (tag: string, file: string) =>
    `${ALL_RELEASES}/download/${tag}/${file}`;
  const assetMap = (tag: string, files: string[]) =>
    Object.fromEntries(files.map((name) => [name, makeUrl(tag, name)]));
  return {
    schemaVersion: 1,
    latest: {
      tv: {
        tag,
        version: '1.0.0',
        publishedAt,
        url: `${ALL_RELEASES}/tag/${tag}`,
        assets: assetMap(tag, [
          'venaryo-webos-1.0.0.ipk',
          'venaryo-tizen-1.0.0-unsigned.wgt',
          'venaryo-roku-1.0.0.zip',
          'SHA256SUMS',
        ]),
      },
      desktop: {
        tag: desktopTag,
        version: '0.1.22',
        publishedAt,
        url: `${ALL_RELEASES}/tag/${desktopTag}`,
        assets: assetMap(desktopTag, [
          'venaryo-desktop-win-x64.exe',
          'venaryo-desktop-win-x64.zip',
        ]),
      },
    },
    history: { tv: [{ notes: 'not a client-side download input' }] },
  };
}
function platform(snapshot: unknown, name: Platform) {
  const option = buildDownloads(snapshot).find(
    (candidate) => candidate.platform === name
  );
  assert.ok(option, name);
  return option;
}

test('current package URL is exact, and native Roku ZIP is not portable', () => {
  const data = fixture();
  const roku = platform(data, 'roku');
  const windows = platform(data, 'windows');
  assert.equal(roku.release?.version, '1.0.0');
  assert.equal(
    roku.files[0].href,
    data.latest.tv.assets['venaryo-roku-1.0.0.zip']
  );
  assert.equal(roku.files[0].kind, 'native');
  assert.equal(roku.checksumHref, data.latest.tv.assets.SHA256SUMS);
  assert.equal(windows.files[0].kind, 'installer');
  assert.equal(windows.files[2].kind, 'portable');
  assert.ok(windows.files[2].href);
  assert.equal(
    windows.files[1].href,
    undefined,
    'Do not guess unknown ARM asset'
  );
  assert.ok(
    buildDownloads(data).every(
      (option) => !option.release || !('assets' in option.release)
    )
  );
});

test('missing or corrupted release metadata never creates download URLs', () => {
  for (const snapshot of [
    undefined,
    null,
    {},
    { schemaVersion: 2, latest: fixture().latest },
  ]) {
    const options = buildDownloads(snapshot);
    assert.equal(options.length, 10);
    assert.ok(
      options.every(
        (option) => !option.release && option.files.every((f) => !f.href)
      )
    );
  }
  const data = fixture();
  data.latest.tv.assets['venaryo-roku-1.0.0.zip'] =
    'https://example.invalid/venaryo-roku-1.0.0.zip';
  assert.equal(platform(data, 'roku').files[0].href, undefined);
  assert.ok(platform(data, 'lg').files[0].href);
  data.latest.tv.tag = 'venaryo-tv-v1.0.0-nightly';
  data.latest.tv.url = `${ALL_RELEASES}/tag/${data.latest.tv.tag}`;
  assert.equal(platform(data, 'lg').release, undefined);
  assert.equal(platform(data, 'lg').files[0].href, undefined);
});

test('Android TV and Android expose the same architecture order, including x86', () => {
  const data = fixture();
  const phone = platform(data, 'android');
  const tv = platform(data, 'android-tv');
  assert.deepEqual(
    phone.files.map((file) => file.label),
    ['arm64-v8a', 'armeabi-v7a', 'x86_64']
  );
  assert.deepEqual(
    phone.files.map((file) => file.label),
    tv.files.map((file) => file.label)
  );
});
