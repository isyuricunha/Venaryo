/* eslint-disable lingui/no-unlocalized-strings -- synthetic test labels and identifiers */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canSendToDevice,
  deviceSessionScope,
  isCurrentDevice,
  ownedFollowing,
  scopedSessions,
  boundedRemoteSend,
  deviceListPolicy,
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

test('the old native feature only permits the connected list, not playback history', () => {
  assert.deepEqual(
    deviceListPolicy({ stock: false, scoped: false, native: true }, 'activity'),
    { connectedOnly: true, ownUserOnly: false, playbackDetails: false }
  );
  assert.deepEqual(
    deviceListPolicy(
      { stock: false, scoped: false, native: false },
      'activity'
    ),
    { connectedOnly: true, ownUserOnly: true, playbackDetails: false }
  );
  assert.deepEqual(
    deviceListPolicy({ stock: false, scoped: true, native: true }, 'activity'),
    { connectedOnly: false, ownUserOnly: false, playbackDetails: true }
  );
  assert.deepEqual(
    deviceListPolicy({ stock: true, scoped: false, native: false }, 'activity'),
    { connectedOnly: false, ownUserOnly: true, playbackDetails: true }
  );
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
