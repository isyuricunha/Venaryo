import type { MediaSourceRecord } from '@aiostreams/core';
import { describe, expect, it } from 'vitest';
import {
  distinctHttpVersions,
  distinctDownloadVersions,
} from './venaryo-distinct-versions.js';

const base: MediaSourceRecord = {
  msid: 'first',
  url: 'https://media.example.test/movie.mp4?sig=one',
  label: 'Fixture 1080p',
  container: 'mp4',
  subtitles: [],
  live: false,
  extension: {
    name: 'Fixture',
    description: 'Dubbed',
    addon: 'Fixture',
    type: 'http',
    visualTags: [],
    audioTags: [],
    audioChannels: [],
    languages: [],
  },
};
const version = (
  msid: string,
  change: Partial<MediaSourceRecord> = {}
): MediaSourceRecord => ({ ...base, msid, ...change });
describe('exact direct HTTP version listing', () => {
  it('retains the first ranked record without mutating source IDs or memo', () => {
    const first = version('one', {
      extension: { ...base.extension, index: 0, id: 'one' },
    });
    const duplicate = version('two', {
      extension: { ...base.extension, index: 4, id: 'two' },
    });
    const other = version('three', {
      url: 'https://mirror.example.test/movie.mp4?sig=one',
    });
    const input = [first, duplicate, other];
    expect(distinctHttpVersions(input)).toEqual([first, other]);
    expect(input.map((s) => s.msid)).toEqual(['one', 'two', 'three']);
  });
  it('preserves distinct signed URLs, headers, language, subtitles and response policies', () => {
    const versions = [
      base,
      version('signature', {
        url: 'https://media.example.test/movie.mp4?sig=two',
      }),
      version('headers', {
        requestHeaders: { Referer: 'https://ref.example.test/' },
      }),
      version('audio', {
        extension: { ...base.extension, languages: ['Portuguese (Brazil)'] },
      }),
      version('subtitles', {
        subtitles: [
          {
            id: 's',
            url: 'https://media.example.test/s.vtt',
            lang: 'por',
            source: 'stream',
            forced: true,
          },
        ],
      }),
      version('size', { size: 100 }),
      version('response', { requiresResponseHeaders: true }),
      version('different label', { label: 'Different' }),
    ];
    expect(distinctHttpVersions(versions)).toEqual(versions);
  });
  it('does not collapse live, proxied, mediated, notices or unsupported transports', () => {
    for (const change of [
      { live: true },
      { notice: true },
      { needs: 'headers' as const },
      { requiresResponseHeaders: true },
      { extension: { ...base.extension, proxied: true } },
      { extension: { ...base.extension, type: 'debrid' } },
      { url: 'magnet:?xt=fixture' },
    ]) {
      const a = version('one', change),
        b = version('two', change);
      expect(distinctHttpVersions([a, b])).toEqual([a, b]);
    }
  });
  it('uses exact structural equality rather than object insertion order', () => {
    const first = version('one', { requestHeaders: { A: '1', B: '2' } }),
      second = version('two', { requestHeaders: { B: '2', A: '1' } });
    expect(distinctHttpVersions([first, second])).toEqual([first]);
  });
});

describe('authenticated download projection', () => {
  it('twelve ranked identical descriptors consume one attempt, preserving the actual healthy mirror and memo IDs', () => {
    const records = Array.from({ length: 12 }, (_, i) =>
      version('duplicate-' + i, {
        extension: { ...base.extension, id: 'slot-' + i, index: i },
      })
    );
    const mirror = version('working', {
      url: 'https://mirror.example.test/movie.mp4?sig=working',
    });
    const input = [...records, mirror];
    const secret = 'fixture-secret';
    const scope = ['viewer-scope', 'profile-one', 'item-one'];
    const projected = distinctDownloadVersions(input, secret, scope);
    expect(projected.records.map((s) => s.msid)).toEqual([
      'duplicate-0',
      'working',
    ]);
    expect(projected.keys.size).toBe(2);
    expect(
      [...projected.keys.values()].every((v) => /^[a-f0-9]{64}$/.test(v))
    ).toBe(true);
    expect(projected.keys.get(records[0])).not.toBe(projected.keys.get(mirror));
    expect(input.map((s) => s.msid)).toHaveLength(13);
    const reversed = distinctDownloadVersions(
      [records[11], mirror, records[0]],
      secret,
      scope
    );
    expect(reversed.keys.get(records[11])).toBe(projected.keys.get(records[0]));
    expect(
      distinctDownloadVersions(input, secret, [
        'viewer-other',
        'profile-two',
        'item-one',
      ]).keys.get(records[0])
    ).not.toBe(projected.keys.get(records[0]));
    expect(
      distinctDownloadVersions(input, secret, [
        'viewer-scope',
        'profile-one',
        'item-two',
      ]).keys.get(records[0])
    ).not.toBe(projected.keys.get(records[0]));
  });
  it('different delivered headers and signed URLs remain different, even for header/proxy versions', () => {
    const first = version('first', {
      needs: 'headers',
      requestHeaders: { 'X-Fixture': 'a' },
    });
    const copy = version('copy', {
      needs: 'headers',
      requestHeaders: { 'X-Fixture': 'a' },
    });
    const other = version('other', {
      needs: 'headers',
      requestHeaders: { 'X-Fixture': 'b' },
    });
    const url = version('url', {
      url: 'https://media.example.test/movie.mp4?sig=two',
      needs: 'headers',
      requestHeaders: { 'X-Fixture': 'a' },
    });
    expect(
      distinctDownloadVersions([first, copy, other, url], 'secret', [
        'viewer',
        'item',
      ]).records
    ).toEqual([first, other, url]);
  });
  it('memo enrichment and changed display labels cannot turn the same transfer into another attempt', () => {
    const before = version('one');
    const after = version('two', {
      label: 'New label',
      durationMs: 5000,
      verifiedDurationMs: 5000,
      subtitlesEnriched: true,
    });
    expect(
      distinctDownloadVersions([before, after], 'secret', ['viewer', 'item'])
        .records
    ).toEqual([before]);
    const other = version('lang', {
      extension: { ...base.extension, languages: ['Portuguese (Brazil)'] },
    });
    expect(
      distinctDownloadVersions([before, other], 'secret', ['viewer', 'item'])
        .records
    ).toEqual([before, other]);
  });
});
