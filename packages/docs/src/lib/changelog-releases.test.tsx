import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReleaseHistory } from '../components/release-history';
import {
  getChangelogRows,
  getReleaseGroups,
  releaseSectionUrl,
} from './changelog-releases';
import releaseSnapshot from './releases.generated.json';

const origin = 'https://github.com/isyuricunha/Venaryo/releases/tag/';
const time = '2026-12-29T07:43:10Z';
const record = (tag: string, version: string, extra: object = {}) => ({
  tag,
  version,
  publishedAt: time,
  url: origin + tag,
  notes: '',
  ...extra,
});

const server = record('venaryo-v1.28.0', '1.28.0', {
  notes: '<script>alert("unsafe")</script>\nPlayback notes',
});
const desktop = record(
  'venaryo-v1.28.0.20261229071001-desktop-v0.1.22',
  '0.1.22'
);
const android = record(
  'venaryo-v1.27.0.20261229065237-android-v0.1.38',
  '0.1.38'
);
const tv = record('venaryo-tv-v1.0.0', '1.0.0');
const olderServer = record('venaryo-v1.18.3', '1.18.3');
const fixture = {
  schemaVersion: 1,
  latest: { server, desktop, android, tv },
  history: {
    server: [
      olderServer,
      server,
      record('venaryo-v4.0.0', '4.0.0', { draft: true }),
      record('venaryo-v3.0.0', '3.0.0', { prerelease: true }),
      record('venaryo-v2.0.0', '2.0.0', { url: 'https://example.test/' }),
      record('venaryo-v99.0.0', '99.0.0', { publishedAt: 'invalid' }),
    ],
    desktop: [
      record('desktop-v0.1.9', '0.1.9'),
      record('desktop-v0.1.10', '0.1.10'),
      record('venaryo-desktop', '99.0.0'),
      // Duplicate stable version: retain the newer dated immutable record.
      record('desktop-v0.1.22', '0.1.22', {
        publishedAt: '2026-12-28T10:00:00Z',
      }),
    ],
    android: [record('venaryo-android-v0.1.25', '0.1.25')],
    tv: [record('venaryo-tv-v0.1.0', '0.1.0')],
  },
};

test('the actual generated index retains all latest products and versioned histories', () => {
  const groups = getReleaseGroups(releaseSnapshot);
  assert.equal(groups.length, 4);
  for (const { product, releases } of groups) {
    assert.ok(releases.length > 0, product.id);
    assert.equal(
      releases[0].version,
      releaseSnapshot.latest[product.id].version
    );
    assert.equal(releases[0].url, releaseSnapshot.latest[product.id].url);
    const history = releaseSnapshot.history[product.id];
    assert.equal(
      releases.length,
      new Set([
        releaseSnapshot.latest[product.id].version,
        ...history.map((entry) => entry.version),
      ]).size,
      product.id
    );
  }
});

test('sorts stable releases by semantic version, not date or lexical order', () => {
  const groups = getReleaseGroups(fixture);
  assert.deepEqual(
    groups.map((g) => g.releases[0].version),
    ['1.28.0', '0.1.22', '0.1.38', '1.0.0']
  );
  assert.deepEqual(
    groups[0].releases.map((r) => r.version),
    ['1.28.0', '1.18.3']
  );
  assert.deepEqual(
    groups[1].releases.map((r) => r.version),
    ['0.1.22', '0.1.10', '0.1.9']
  );
  assert.equal(groups[1].releases[0].tag, desktop.tag);
  assert.equal(groups[3].releases[1].version, '0.1.0');
});

test('keeps the old API array shape and local article link without duplicate server releases', () => {
  const local = {
    version: '1.18.3',
    title: 'Venaryo server 1.18.3',
    description: 'Server upgrade guide.',
    date: '2026-12-26',
    url: '/Venaryo/docs/changelog/venaryo-server-1.18.3',
  };
  const rows = getChangelogRows(getReleaseGroups(fixture), [
    { row: local, serverVersion: '1.18.3' },
  ]);
  assert.ok(rows.includes(local));
  assert.equal(rows.filter((r) => r.version === '1.18.3').length, 1);
  for (const current of [server, desktop, android, tv]) {
    assert.ok(
      rows.some((r) => r.url === current.url && r.version === current.version)
    );
  }
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), [
      'date',
      'description',
      'title',
      'url',
      'version',
    ]);
  }
  assert.equal(rows.at(-1), local);
});

test('release cards render exact immutable links, safe notes and working navigation anchors', () => {
  const groups = getReleaseGroups(fixture);
  const html = renderToStaticMarkup(
    <ReleaseHistory
      groups={groups}
      serverArticles={{ '1.18.3': '/docs/changelog/venaryo-server-1.18.3' }}
    />
  );
  for (const group of groups) {
    assert.ok(html.includes(`id="${group.product.anchor}"`));
    assert.equal(
      releaseSectionUrl(group.product.anchor),
      `/changelog#${group.product.anchor}`
    );
    for (const release of group.releases) {
      assert.ok(html.includes(`href="${release.url}"`));
    }
  }
  assert.ok(html.includes('29 December 2026'));
  assert.ok(html.includes('/docs/changelog/venaryo-server-1.18.3'));
  assert.ok(html.includes('&lt;script&gt;alert'));
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('href="https://example.test/"'));
  assert.ok(!html.includes('99.0.0'));
});

test('release notes render Markdown without unsafe links or remote images', () => {
  const notes = [
    '## Features',
    '* **web:** better TV ([abc](https://github.com/isyuricunha/Venaryo))',
    '[bad](javascript:alert(1)) ![pixel](https://example.test/p.png)',
  ].join('\n\n');
  const html = renderToStaticMarkup(
    <ReleaseHistory
      groups={getReleaseGroups({
        schemaVersion: 1,
        latest: { server: { ...server, notes } },
      })}
    />
  );
  assert.ok(html.includes('<strong>web:</strong>'));
  assert.ok(html.includes('href="https://github.com/isyuricunha/Venaryo"'));
  assert.ok(!html.includes('## Features'));
  assert.ok(!html.includes('javascript:'));
  assert.ok(!html.includes('<img'));
});

test('a missing or malformed snapshot has no invented stable version or release URL', () => {
  const groups = getReleaseGroups({ schemaVersion: 2, latest: { server } });
  assert.ok(groups.every((group) => group.releases.length === 0));
  const html = renderToStaticMarkup(<ReleaseHistory groups={groups} />);
  assert.ok(html.includes('Version not available in this index.'));
  assert.ok(html.includes('No verified releases in this index.'));
  assert.ok(!html.includes(server.url));
  assert.deepEqual(getChangelogRows(groups, []), []);
});
