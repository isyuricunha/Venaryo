import { describe, expect, it, vi } from 'vitest';
import type { AIOStreams, ParsedStream } from '@aiostreams/core';
import { catalogWorkStreams } from './catalog-work-streams.js';
vi.mock('@aiostreams/core', () => ({
  FULL_SUPPORT: {},
  isPlayable: (stream: ParsedStream) => !!stream.url,
}));
type Engine = Pick<AIOStreams, 'getStreams' | 'getStreamContext'>;
const playable = (id: string) =>
  ({
    id,
    url: 'https://example.invalid/' + id,
    type: 'http',
    addon: { instanceId: 'qa' },
  }) as ParsedStream;
const tar = (videoId: string, streams?: ParsedStream[]) => ({
  videoId,
  type: 'series',
  streams,
});
const primary = tar('tt39181351:1:7');
const alias = tar('nikaanimev2:fixture');
describe('catalog work discovery', () => {
  it('passes the equivalent IDs to one canonical scoped pipeline without replaying an observer', async () => {
    const stream = playable('result'),
      getStreams = vi.fn(async () => ({
        success: true,
        errors: [],
        data: { streams: [stream], statistics: [] },
      }));
    const observeDiscovery = vi.fn(),
      context = { tag: 'base' },
      engine = {
        getStreams,
        getStreamContext: () => context,
      } as unknown as Engine;
    const result = await catalogWorkStreams(
      engine,
      primary,
      [alias, alias, primary],
      {
        observeDiscovery,
        bypassPipelineCache: true,
        discoveryRecoveryScope: 'fixture',
      }
    );
    expect(getStreams).toHaveBeenCalledTimes(1);
    expect(getStreams).toHaveBeenCalledWith(primary.videoId, 'series', false, {
      observeDiscovery,
      bypassPipelineCache: true,
      discoveryRecoveryScope: 'fixture',
      catalogWork: {
        targets: [{ type: 'series', videoId: alias.videoId }],
        skipPrimary: false,
      },
    });
    expect(result.all).toEqual([stream]);
    expect(result.streamContext).toBe(context);
  });
  it('preserves inline streams without looking up that ID again and without creating a new ticket', async () => {
    const inline = playable('direct'),
      other = playable('sub'),
      external = playable('external');
    const getStreams = vi.fn(async () => ({
      success: true,
      errors: [],
      data: { streams: [external], statistics: [] },
    }));
    const engine = {
      getStreams,
      getStreamContext: () => null,
    } as unknown as Engine;
    const row = await catalogWorkStreams(
      engine,
      tar(primary.videoId, [inline]),
      [alias, tar('nikaanimev2:sub', [other])]
    );
    expect(row.all).toEqual([inline, external, other]);
    expect(getStreams.mock.calls[0]).toEqual([
      primary.videoId,
      'series',
      false,
      {
        catalogWork: {
          targets: [{ type: 'series', videoId: alias.videoId }],
          skipPrimary: true,
        },
      },
    ]);
    getStreams.mockClear();
    const flat = await catalogWorkStreams(
      engine,
      tar(primary.videoId, [inline])
    );
    expect(flat.all).toEqual([inline]);
    expect(getStreams).not.toHaveBeenCalled();
  });
  it('uses the legacy call for a standalone public title and scopes even a lone grouped opaque target', async () => {
    const getStreams = vi.fn(async () => ({
        data: { streams: [], statistics: [] },
        errors: [],
        success: true,
      })),
      engine = {
        getStreams,
        getStreamContext: () => null,
      } as unknown as Engine;
    await catalogWorkStreams(engine, primary);
    expect(getStreams.mock.calls[0]).toEqual([primary.videoId, 'series']);
    await catalogWorkStreams(engine, { ...alias, targets: [] });
    expect(getStreams.mock.calls[1]).toEqual([
      alias.videoId,
      'series',
      false,
      { catalogWork: { targets: [], skipPrimary: false } },
    ]);
  });
});
