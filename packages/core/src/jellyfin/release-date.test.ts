import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseIso, releaseTime } from './release-date.js';

test('calendar dates retain the Jellyfin day marker across providers and seasons', () => {
  const day = '2027-01-09';
  const marker = day + 'T00:00:00.0000000Z';
  for (const id of ['tmdb:63926', 'tmdb:20', 'tt123', 'kitsu:1', undefined]) {
    assert.equal(releaseIso(day, id), marker);
    assert.equal(releaseIso(marker, id), marker);
  }
  for (const n of [0, 1, 3, 12, 104]) {
    assert.equal(
      releaseIso(
        day + 'T00:00:00.' + String(n).padStart(3, '0') + 'Z',
        'tmdb:20',
        n
      ),
      marker
    );
  }
  assert.equal(releaseIso(day + 'T00:00:00.000Z', 'tmdb:123'), marker);
  assert.equal(releaseIso('invalid'), undefined);
  assert.equal(releaseIso('2025-02-29'), undefined);
});
test('timed releases retain their instants, including midnight and offsets', () => {
  for (const iso of [
    '2027-01-09T00:00:00.000Z',
    '2027-01-09T00:00:00.003Z',
    '2027-01-09T23:00:00+09:00',
  ]) {
    assert.equal(releaseTime(releaseIso(iso, 'tt123', 3)), Date.parse(iso));
  }
  const real = '2027-01-09T00:00:00.013Z';
  assert.equal(releaseIso(real, 'tmdb:1', 3), real);
  assert.equal(
    releaseIso('2027-01-09T23:00:00+09:00', 'tmdb:1', 3),
    '2027-01-09T14:00:00.000Z'
  );
});
test('day-only release gates respect the configured zone without changing the wire date', () => {
  const iso = releaseIso('2027-01-01');
  const zone = process.env.VENARYO_RELEASE_TIME_ZONE || 'UTC';
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: zone });
  assert.equal(day.format(releaseTime(iso)), '2027-01-01');
  assert.equal(day.format(releaseTime(iso) - 1), '2026-12-31');
});

test('an exact tracker midnight after a provider date remains an instant', async () => {
  const { groupSeasons, withTrackerAirTime, buildEpisode, buildContentItem } =
    await import('../index.js');
  const meta = {
    type: 'series',
    id: 'tmdb:63926',
    name: 'Fixture',
    videos: [
      {
        id: 'tmdb:63926:3:13',
        season: 3,
        episode: 13,
        released: '2027-01-09T00:00:00.003Z',
      },
    ],
  } as Parameters<typeof groupSeasons>[0];
  const group = groupSeasons(meta)[0];
  const video = group.videos[0];
  const ctx = {
    serverId: 'server',
    userId: 'user',
    uuid: 'fixture',
  } as Parameters<typeof buildContentItem>[0];
  const series = buildContentItem(ctx, meta);
  const dto = (v: typeof video) => buildEpisode(ctx, meta, series, group, v);
  assert.equal(dto(video).PremiereDate, '2027-01-09T00:00:00.0000000Z');
  const at = Date.parse('2027-01-10T00:00:00.000Z');
  assert.equal(
    dto(withTrackerAirTime(video, at)).PremiereDate,
    new Date(at).toISOString()
  );
});
