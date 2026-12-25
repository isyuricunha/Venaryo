import { describe, expect, it, vi, afterEach } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import {
  consumeAppCode,
  isAppClient,
  isPkceChallenge,
  issueAppCode,
  pendingAppCodes,
} from './app-auth.js';

function verifier(): string {
  return randomBytes(32).toString('base64url');
}

function challengeOf(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

function issue(challenge: string, alias?: string): string {
  return issueAppCode({
    uuid: 'uuid-1',
    encryptedPassword: 'secret-1',
    alias,
    challenge,
    client: 'android',
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('app sign-in codes', () => {
  it('redeems once for the verifier that made the challenge', () => {
    const secret = verifier();
    const code = issue(challengeOf(secret), 'yuri');

    const entry = consumeAppCode(code, secret);
    expect(entry).toMatchObject({
      uuid: 'uuid-1',
      encryptedPassword: 'secret-1',
      alias: 'yuri',
      client: 'android',
    });
    // Single use: the same code and verifier redeem nothing more.
    expect(consumeAppCode(code, secret)).toBeNull();
  });

  it('refuses a verifier that does not match, without consuming the code', () => {
    const secret = verifier();
    const code = issue(challengeOf(secret));

    expect(consumeAppCode(code, verifier())).toBeNull();
    expect(consumeAppCode(code, 'not-a-verifier')).toBeNull();
    // The rightful app can still redeem it.
    expect(consumeAppCode(code, secret)).not.toBeNull();
  });

  it('refuses a code that was never issued', () => {
    expect(
      consumeAppCode(randomBytes(32).toString('hex'), verifier())
    ).toBeNull();
  });

  it('expires after two minutes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const secret = verifier();
    const early = issue(challengeOf(secret));
    const late = issue(challengeOf(secret));

    vi.setSystemTime(new Date('2026-01-01T00:01:59Z'));
    expect(consumeAppCode(early, secret)).not.toBeNull();

    vi.setSystemTime(new Date('2026-01-01T00:02:01Z'));
    expect(consumeAppCode(late, secret)).toBeNull();
  });

  it('keeps pending codes countable and forgets expired ones', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const secret = verifier();
    const before = pendingAppCodes();
    issue(challengeOf(secret));
    expect(pendingAppCodes()).toBe(before + 1);
    vi.setSystemTime(new Date('2026-01-01T00:05:00Z'));
    expect(pendingAppCodes()).toBe(0);
  });
});

describe('what the server accepts from an app', () => {
  it('knows its two clients and nothing else', () => {
    expect(isAppClient('android')).toBe(true);
    expect(isAppClient('desktop')).toBe(true);
    expect(isAppClient('web')).toBe(false);
    expect(isAppClient(undefined)).toBe(false);
  });

  it('accepts only a base64url SHA-256 challenge', () => {
    expect(isPkceChallenge(challengeOf(verifier()))).toBe(true);
    expect(isPkceChallenge('short')).toBe(false);
    expect(isPkceChallenge('a'.repeat(43))).toBe(true);
    expect(isPkceChallenge('+'.repeat(43))).toBe(false);
    expect(isPkceChallenge(undefined)).toBe(false);
  });
});
