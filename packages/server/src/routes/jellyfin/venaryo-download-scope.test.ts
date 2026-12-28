import { expect, it } from 'vitest';
import {
  issueDownloadScope,
  verifyDownloadScope,
} from './venaryo-download-scope.js';

it('binds one revision, viewer, item, source, descriptor key and expiry', () => {
  const now = 1760000000000;
  const secret = 'fixture-secret';
  const identity = {
    uuid: 'fixture-viewer',
    userId: 'profile-one',
    itemId: 'fixture-item',
    configurationRevision: 'parent-v1',
  };
  const scope = 'a1'.repeat(32),
    key = 'b2'.repeat(32);
  const ticket = issueDownloadScope(
    secret,
    identity,
    scope,
    now,
    'source-one',
    key,
    now
  )!;
  expect(ticket).toBe(
    issueDownloadScope(
      secret,
      identity,
      scope,
      now,
      'source-one',
      key,
      now + 1000
    )
  );
  expect(
    verifyDownloadScope(secret, identity, ticket, 'source-one', key, now)
  ).toBe(scope);
  for (const changed of [
    { ...identity, uuid: 'other-viewer' },
    { ...identity, userId: 'other-profile' },
    { ...identity, itemId: 'other-item' },
    { ...identity, configurationRevision: 'parent-v2' },
    { ...identity, configurationRevision: undefined },
  ])
    expect(
      verifyDownloadScope(secret, changed, ticket, 'source-one', key, now)
    ).toBeUndefined();
  expect(
    verifyDownloadScope(secret, identity, ticket, 'other-source', key, now)
  ).toBeUndefined();
  expect(
    verifyDownloadScope(
      secret,
      identity,
      ticket,
      'source-one',
      'c3'.repeat(32),
      now
    )
  ).toBeUndefined();
  expect(
    verifyDownloadScope(
      secret,
      identity,
      ticket.replace(scope, 'd4'.repeat(32)),
      'source-one',
      key,
      now
    )
  ).toBeUndefined();
  expect(
    verifyDownloadScope(
      secret,
      identity,
      ticket,
      'source-one',
      key,
      now + 4 * 60 * 60 * 1000
    )
  ).toBeUndefined();
  expect(
    verifyDownloadScope(
      secret,
      identity,
      ticket + '.extra',
      'source-one',
      key,
      now
    )
  ).toBeUndefined();
});
