/* eslint-disable lingui/no-unlocalized-strings -- synthetic tests, not UI copy */
import assert from 'node:assert/strict';
import test from 'node:test';
import { avPlaySessions, closeNativeSession } from './avplay-session.js';

test('old prepare, seek and subtitle callbacks never operate on a replacement', () => {
  const claim = avPlaySessions();
  const first = claim();
  const events: string[] = [];
  const onReady = first.only(() => events.push('play first'));
  const onSeek = first.only(() => events.push('drain first seek'));
  const onText = first.only((text: string) => events.push(text));
  const second = claim();
  assert.equal(first.release(), false);
  onReady();
  onSeek();
  onText('old track');
  second.only(() => events.push('play second'))();
  assert.deepEqual(events, ['play second']);
  assert.equal(second.release(), true);
  assert.equal(second.release(), false);
  second.only(() => events.push('late error'))();
  assert.deepEqual(events, ['play second']);
});

test('idle AVPlay closes when the preceding optional operations reject', () => {
  const calls: string[] = [];
  closeNativeSession({
    getState: () => 'IDLE',
    setSilentSubtitle() {
      throw new Error('not prepared');
    },
    setListener() {
      throw new Error('not prepared');
    },
    stop() {
      calls.push('stop');
    },
    close() {
      calls.push('close');
    },
  });
  assert.deepEqual(calls, ['close']);
});
