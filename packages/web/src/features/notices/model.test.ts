/* eslint-disable lingui/no-unlocalized-strings -- synthetic tests, not UI copy */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeBanner,
  globalUnreadCount,
  type GlobalNoticePage,
  isNoticeActive,
  nextNoticeBoundary,
  nextNoticeOffset,
  visibleEpisodes,
  type ViewerNotice,
} from './model';

const notice: ViewerNotice = {
  id: 'a',
  revision: 2,
  title: 'Server notice',
  body: 'New message',
  severity: 'info',
  target: null,
  banner: false,
  startsAt: null,
  expiresAt: null,
  publishedAt: 10,
  read: false,
};

test('the banner is opt-in, active, unread and global', () => {
  const featured = { ...notice, banner: true };
  assert.equal(activeBanner(featured, 50), featured);
  for (const other of [
    null,
    notice,
    { ...featured, read: true },
    { ...featured, startsAt: 51 },
    { ...featured, expiresAt: 50 },
    {
      ...featured,
      target: {
        kind: 'movie' as const,
        provider: 'tmdb' as const,
        id: '7',
        label: 'Title',
      },
    },
  ])
    assert.equal(activeBanner(other, 50), null);
});

test('windows include their start and exclude their end, even with no connection', () => {
  const scheduled = { ...notice, startsAt: 10, expiresAt: 30 };
  assert.equal(isNoticeActive(scheduled, 9), false);
  assert.equal(isNoticeActive(scheduled, 10), true);
  assert.equal(isNoticeActive(scheduled, 29), true);
  assert.equal(isNoticeActive(scheduled, 30), false);
  assert.equal(isNoticeActive(notice, 0), true);
  assert.equal(
    nextNoticeBoundary([scheduled, { ...notice, expiresAt: 20 }], 10),
    20
  );
  assert.equal(nextNoticeBoundary([scheduled], 30), Infinity);
});

test('paging uses the server result, including shortened and empty pages', () => {
  assert.equal(nextNoticeOffset({ items: [notice], total: 3 }, 0), 1);
  assert.equal(nextNoticeOffset({ items: [notice], total: 3 }, 2), undefined);
  assert.equal(nextNoticeOffset({ items: [], total: 3 }, 1), undefined);
});

test('global totals expire exactly at a server boundary, even when the changing notice is on another page', () => {
  const first: GlobalNoticePage = {
    items: [{ ...notice, read: true }],
    total: 21,
    unreadCount: 2,
    countValidUntil: 50,
    banner: null,
  };
  const second = {
    ...first,
    items: [{ ...notice, expiresAt: 50 }],
  };
  assert.equal(globalUnreadCount(first, 49), 2);
  assert.equal(globalUnreadCount(second, 49), 2);
  assert.equal(globalUnreadCount(first, 50), null);
  assert.equal(globalUnreadCount(second, 51), null);
  assert.equal(
    globalUnreadCount({ ...first, unreadCount: 1, countValidUntil: 90 }, 50),
    1
  );
  assert.equal(globalUnreadCount({ ...first, countValidUntil: null }, 500), 2);
  assert.equal(globalUnreadCount(undefined, 50), null);
});

test('cached episodes expire independently of global notice counts and older servers', () => {
  const alert = {
    id: 'a',
    title: 'Episode',
    item: 'show',
    episode: 'ep',
    body: '',
    expiresAt: 42,
  };
  const page: GlobalNoticePage = {
    items: [],
    total: 0,
    unreadCount: 2,
    countValidUntil: 60,
    banner: null,
    episodes: [alert, { ...alert, id: 'later', expiresAt: 55 }],
  };
  assert.equal(nextNoticeBoundary(page.episodes!, 40), 42);
  assert.deepEqual(
    visibleEpisodes(page, 42).map((e) => e.id),
    ['later']
  );
  assert.equal(globalUnreadCount(page, 41), 4);
  assert.equal(globalUnreadCount(page, 42), 3);
  assert.equal(globalUnreadCount(page, 55), 2);
  assert.equal(globalUnreadCount(page, 60), null);
  assert.deepEqual(visibleEpisodes({ ...page, episodes: undefined }, 50), []);
});
