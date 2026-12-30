/* eslint-disable lingui/no-unlocalized-strings -- synthetic test labels and identifiers */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryClient } from '@tanstack/react-query';
import {
  canSendToDevice,
  deviceSessionScope,
  isCurrentDevice,
  ownedFollowing,
  scopedSessions,
  boundedRemoteSend,
  loadDeviceSnapshot,
  beginDeviceProof,
  deviceSnapshotSharing,
  currentDeviceSnapshot,
  SAFE_EMPTY_DEVICE_SNAPSHOT,
  type DeviceSnapshot,
  RemoteSendUncertain,
} from './devices';
import type { SessionInfoDto } from '@/lib/jellyfin/types';

const here: SessionInfoDto = {
  Id: '1',
  UserId: 'A',
  DeviceId: 'this',
  SupportsRemoteControl: true,
  PlayableMediaTypes: ['Video'],
};
const tv: SessionInfoDto = { ...here, Id: '2', DeviceId: 'tv' };
const otherProfile: SessionInfoDto = { ...tv, Id: '3', UserId: 'B' };

test('only another video-capable connected device is a target', () => {
  assert.equal(canSendToDevice(here, 'THIS'), false);
  assert.equal(canSendToDevice(tv, 'THIS'), true);
  assert.equal(
    canSendToDevice({ ...tv, SupportsRemoteControl: false }, 'THIS'),
    false
  );
  assert.equal(
    canSendToDevice({ ...tv, PlayableMediaTypes: ['Audio'] }, 'THIS'),
    false
  );
  assert.equal(canSendToDevice({ ...tv, Id: null }, 'THIS'), false);
  assert.equal(canSendToDevice({ ...tv, DeviceId: null }, 'THIS'), false);
});

test('the current device requires both user and physical device to match', () => {
  assert.equal(isCurrentDevice(here, 'THIS', 'A'), true);
  assert.equal(isCurrentDevice(here, 'THIS', 'B'), false);
  assert.equal(isCurrentDevice(tv, 'THIS', 'A'), false);
});

test('stock server admin visibility is restricted to own user, while native scope is server-authorized', () => {
  const values = [
    here,
    tv,
    otherProfile,
    { ...tv, Id: null },
    { ...tv, UserId: undefined },
  ];
  assert.deepEqual(scopedSessions(values, true, 'A', true), [here, tv]);
  assert.deepEqual(scopedSessions(values, false, 'A', true), [
    here,
    tv,
    otherProfile,
  ]);
  assert.deepEqual(scopedSessions(values, true, null, true), []);
});

test('following a device remains isolated by server, user, and device', () => {
  const scope = deviceSessionScope('https://a.test', 'A', 'device1');
  const following = { id: 'tv', itemId: 'movie', at: 42, scope };
  assert.equal(ownedFollowing(following, scope), following);
  assert.equal(
    ownedFollowing(
      following,
      deviceSessionScope('https://b.test', 'A', 'device1')
    ),
    null
  );
  assert.equal(
    ownedFollowing(
      following,
      deviceSessionScope('https://a.test', 'B', 'device1')
    ),
    null
  );
  assert.equal(
    ownedFollowing(
      following,
      deviceSessionScope('https://a.test', 'A', 'device2')
    ),
    null
  );
  assert.equal(ownedFollowing({ ...following, scope: '' }, scope), null);
  assert.equal(ownedFollowing({ ...following, at: NaN }, scope), null);
});

test('a current response envelope, not a cached capability, attests playback details', async () => {
  const response = await loadDeviceSnapshot({
    preferProof: true,
    scoped: async () => ({ version: 1, sessions: [here, tv, otherProfile] }),
    legacy: async () => assert.fail('unexpected legacy request'),
    unavailable: () => false,
    clear: () => assert.fail('unexpected revocation'),
    userId: 'A',
  });
  assert.deepEqual(response, {
    playbackDetails: true,
    sessions: [here, tv, otherProfile],
  });
});

test('cached capability with a missing or malformed proof revokes details before waiting for legacy response', async () => {
  const privateRow = {
    ...tv,
    NowPlayingItem: { Id: 'private', Name: 'PRIVATE_TITLE_SENTINEL' },
    PlayState: { PositionTicks: 123456 },
    LastPlaybackCheckIn: '2026-12-30T01:00:00Z',
  };
  for (const scoped of [
    async () => {
      throw new Error('404');
    },
    async () => [privateRow],
    async () => ({ version: 2, sessions: [privateRow] }),
    async () => ({ version: 1, sessions: [null] }),
  ]) {
    let cached: DeviceSnapshot = { playbackDetails: true, sessions: [tv] };
    let cleared = false;
    const result = await loadDeviceSnapshot({
      preferProof: true,
      scoped,
      userId: 'A',
      unavailable: (error) => error instanceof Error && error.message === '404',
      clear: () => {
        cleared = true;
        cached = { sessions: [], playbackDetails: false };
      },
      legacy: async () => {
        assert(cleared);
        assert.deepEqual(cached, { sessions: [], playbackDetails: false });
        return [privateRow, otherProfile];
      },
    });
    assert.equal(result.playbackDetails, false);
    assert.equal(result.sessions.length, 1);
    assert.equal(result.sessions[0].Id, privateRow.Id);
    assert.equal(result.sessions[0].NowPlayingItem, undefined);
    assert.equal(result.sessions[0].PlayState, undefined);
    assert(!JSON.stringify(result).includes('PRIVATE'));
  }
});

test('authorization failures revoke trusted details and never fall through to legacy', async () => {
  let cleared = false;
  await assert.rejects(
    loadDeviceSnapshot({
      preferProof: true,
      scoped: async () => {
        throw new Error('401');
      },
      legacy: async () => assert.fail('must not bypass authorization failure'),
      unavailable: () => false,
      clear: () => {
        cleared = true;
      },
      userId: 'A',
    }),
    /401/
  );
  assert(cleared);
});
test('a missing acknowledgement has a finite deadline even if a transport never settles', async () => {
  let observed: AbortSignal | undefined;
  const command = boundedRemoteSend((signal) => {
    observed = signal;
    return new Promise<void>(() => {});
  }, 20);
  await assert.rejects(command.promise, RemoteSendUncertain);
  assert.equal(observed?.aborted, true);
});

test('cancelling an outstanding send rejects immediately without retrying or accepting late success', async () => {
  let calls = 0;
  let complete!: () => void;
  const command = boundedRemoteSend(() => {
    calls++;
    return new Promise<void>((resolve) => {
      complete = resolve;
    });
  }, 1000);
  await Promise.resolve();
  command.cancel();
  await assert.rejects(command.promise, RemoteSendUncertain);
  complete();
  assert.equal(calls, 1);
  await assert.rejects(command.promise, RemoteSendUncertain);
});

test('legacy connected devices retain identity and target capabilities only, never incorrectly attributed playback', () => {
  const leaked = {
    ...tv,
    SupportsMediaControl: true,
    NowPlayingItem: { Id: 'another-profile', Name: 'PRIVATE_TITLE_SENTINEL' },
    PlayState: { PositionTicks: 12500000 },
    LastPlaybackCheckIn: '2026-12-30T01:00:00Z',
    NowPlayingQueue: [{ Id: 'private-queue' }],
    AdditionalUsers: [{ UserId: 'other', UserName: 'PRIVATE_USER_SENTINEL' }],
  } satisfies SessionInfoDto;
  const result = scopedSessions(
    [leaked, { ...tv, Id: 'ended', SupportsRemoteControl: false }],
    false,
    'A',
    false
  );
  assert.equal(result.length, 1);
  assert.equal(canSendToDevice(result[0], 'this'), true);
  assert.equal(result[0].SupportsMediaControl, false);
  assert.deepEqual(result[0].SupportedCommands, []);
  for (const prop of [
    'NowPlayingItem',
    'PlayState',
    'LastPlaybackCheckIn',
    'NowPlayingQueue',
    'AdditionalUsers',
  ]) {
    assert.equal(Object.hasOwn(result[0], prop), false);
  }
  assert(!JSON.stringify(result).includes('PRIVATE'));
});

test('a rollback observed by remote invalidates a delayed Activity proof, isolated by query client and device scope', async () => {
  const client = {};
  const scope = deviceSessionScope('https://same.test', 'A', 'this');
  const otherScope = deviceSessionScope('https://same.test', 'B', 'this');
  const activity = beginDeviceProof(client, scope);
  const remote = beginDeviceProof(client, scope);
  const unrelated = beginDeviceProof(client, otherScope);
  const separateClient = beginDeviceProof({}, scope);
  let release!: (snapshot: DeviceSnapshot) => void;
  const slow = new Promise<DeviceSnapshot>((resolve) => {
    release = resolve;
  });
  // While pre-rollback Activity is in flight, remote loses response proof.
  remote.revoke();
  remote.revoke(); // one request can call clear on both catch and fallback.
  assert.equal(activity.current(), false);
  assert.equal(unrelated.current(), true);
  assert.equal(separateClient.current(), true);
  const delayed = {
    sessions: [tv],
    playbackDetails: true,
    proofGeneration: activity.generation,
  };
  release(delayed);
  assert.equal(
    currentDeviceSnapshot(client, scope, await slow),
    SAFE_EMPTY_DEVICE_SNAPSHOT
  );
  const recovered = beginDeviceProof(client, scope);
  assert.equal(recovered.generation, activity.generation + 1);
  const fresh = { ...delayed, proofGeneration: recovered.generation };
  assert.equal(currentDeviceSnapshot(client, scope, fresh), fresh);
  assert.equal(
    currentDeviceSnapshot(client, otherScope, {
      ...delayed,
      proofGeneration: unrelated.generation,
    })?.playbackDetails,
    true
  );
});

test('TanStack raw cache cannot commit proof revoked in a microtask after the last query guard', async () => {
  for (const restore of [false, true]) {
    const client = new QueryClient();
    const key = ['devices', 'A'];
    const scope = deviceSessionScope('https://same.test', 'A', 'this');
    const flight = beginDeviceProof(client, scope);
    const stale: DeviceSnapshot = {
      sessions: [
        { ...tv, NowPlayingItem: { Id: 'stale', Name: 'STALE_TITLE' } },
      ],
      playbackDetails: true,
      proofGeneration: flight.generation,
    };
    let expected: DeviceSnapshot = SAFE_EMPTY_DEVICE_SNAPSHOT;
    let release!: () => void;
    const deferred = new Promise<void>((resolve) => {
      release = resolve;
    });
    let revokedBeforeCommit = false;
    let staleReachedCommitAfterRevocation = false;
    const share = deviceSnapshotSharing(client, scope);
    const pending = client.fetchQuery({
      queryKey: key,
      structuralSharing: (oldData, newData) => {
        if (newData === stale && revokedBeforeCommit)
          staleReachedCommitAfterRevocation = true;
        return share(oldData, newData);
      },
      queryFn: async () => {
        await deferred;
        assert(flight.current(), 'last query guard must pass before the race');
        queueMicrotask(() => {
          beginDeviceProof(client, scope).revoke();
          client.setQueryData(key, SAFE_EMPTY_DEVICE_SNAPSHOT);
          if (restore) {
            const recovered = beginDeviceProof(client, scope);
            expected = {
              sessions: [{ ...tv, NowPlayingItem: { Id: 'fresh' } }],
              playbackDetails: true,
              proofGeneration: recovered.generation,
            };
            client.setQueryData(key, expected);
          }
          revokedBeforeCommit = true;
        });
        return stale;
      },
    });
    release();
    await pending;
    assert(revokedBeforeCommit);
    assert(
      staleReachedCommitAfterRevocation,
      'test must exercise the actual cache-commit race'
    );
    assert.deepEqual(
      client.getQueryData(key),
      expected,
      'raw cache must contain no superseded detailed proof'
    );
    assert(!JSON.stringify(client.getQueryData(key)).includes('STALE_TITLE'));
    client.clear();
  }
});
