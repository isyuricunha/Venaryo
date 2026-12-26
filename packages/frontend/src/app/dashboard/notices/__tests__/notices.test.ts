import { describe, expect, it } from 'vitest';
import { DASHBOARD_GROUPS, DASHBOARD_PAGES, dashboardPageAt } from '../../nav';
import {
  initialForm,
  noticeInput,
  pickTarget,
  PROVIDERS,
  targetKey,
  targetValid,
  toLocalInput,
  visibility,
  type AdminNotice,
  type NoticeTarget,
} from '../model';
const target: NoticeTarget = {
  label: 'Harry Potter',
  kind: 'series',
  provider: 'tmdb',
  id: '219610',
};
const example = {
  ...initialForm(null),
  title: 'Source warning',
  body: 'Use version 2.',
};
const epoch = new Date(2026, 11, 26, 10, 17, 25, 123).getTime();
const notice: AdminNotice = {
  id: '1',
  title: example.title,
  body: example.body,
  severity: 'warning',
  banner: false,
  target: null,
  startsAt: null,
  expiresAt: null,
  createdAt: epoch,
  updatedAt: epoch,
  publishedAt: null,
  status: 'draft',
};
describe('announcement editor', () => {
  it('registers the guarded route in desktop and phone menus', () => {
    expect(dashboardPageAt('/dashboard/notices/')).toBe('notices');
    expect(DASHBOARD_PAGES.notices.href).toBe('/dashboard/notices');
    expect(DASHBOARD_GROUPS.flatMap((g) => g.pages)).toContain('notices');
  });
  it('defaults to inbox only and explicitly opts in to a banner', () => {
    expect(noticeInput(example, null)).toHaveProperty('value.banner', false);
    expect(noticeInput({ ...example, banner: true }, null)).toHaveProperty(
      'value.banner',
      true
    );
  });
  it('allows device notifications independently of the banner for everyone only', () => {
    for (const banner of [true, false])
      for (const notifyDevice of [true, false]) {
        expect(
          noticeInput({ ...example, banner, notifyDevice }, null)
        ).toMatchObject({ value: { banner, notifyDevice } });
        expect(
          noticeInput(
            { ...example, banner, notifyDevice, scope: 'title', target },
            null
          )
        ).toMatchObject({ value: { banner: false, notifyDevice: false } });
      }
  });
  it('never sends an unintended global notice when the title is missing or invalid', () => {
    expect(noticeInput({ ...example, scope: 'title' }, null)).toHaveProperty(
      'error'
    );
    for (const change of [{ id: 'Harry Potter' }, { label: '  ' }])
      expect(
        noticeInput(
          { ...example, scope: 'title', target: { ...target, ...change } },
          null
        )
      ).toHaveProperty('error');
  });
  it('separates namesakes, ignores search-only fields, and enforces the scope', () => {
    expect(targetKey({ ...target, kind: 'movie' })).not.toBe(targetKey(target));
    expect(targetKey({ ...target, provider: 'tvdb' })).not.toBe(
      targetKey(target)
    );
    expect(pickTarget({ ...target, year: 2027 })).toEqual(target);
    const result = noticeInput(
      { ...example, scope: 'title', target, banner: true },
      null
    );
    expect(result).toHaveProperty('value.target', target);
    expect(result).toHaveProperty('value.banner', false);
    expect(
      noticeInput({ ...example, scope: 'everyone', target }, null)
    ).toHaveProperty('value.target', null);
  });
  it('validates exact provider IDs without rounding numbers', () => {
    for (const provider of Object.keys(
      PROVIDERS
    ) as (keyof typeof PROVIDERS)[]) {
      expect(
        targetValid({
          ...target,
          provider,
          id: provider === 'imdb' ? 'tt1234567' : '123456789012345678',
        })
      ).toBe(true);
      expect(targetValid({ ...target, provider, id: '1e12' })).toBe(false);
    }
    for (const id of ['0', '1234567890123456789'])
      expect(targetValid({ ...target, id })).toBe(false);
    expect(targetValid({ ...target, provider: 'imdb', id: 'tt1234' })).toBe(
      false
    );
  });
  it('trims the copy and rejects whitespace or oversized strings', () => {
    expect(
      noticeInput(
        { ...example, title: '  title ', body: ' hello\nworld ' },
        null
      )
    ).toHaveProperty('value.body', 'hello\nworld');
    for (const x of [
      { title: ' ' },
      { body: '\t' },
      { title: 'x'.repeat(121) },
      { body: 'x'.repeat(2001) },
    ])
      expect(noticeInput({ ...example, ...x }, null)).toHaveProperty('error');
  });
  it('converts wall time into the correct local instant and preserves precision on no-op edges', () => {
    const n = { ...notice, startsAt: epoch, expiresAt: epoch + 60000 };
    expect(toLocalInput(epoch)).toBe('2026-12-26T10:17');
    expect(noticeInput(initialForm(n), n)).toHaveProperty(
      'value.startsAt',
      epoch
    );
    expect(
      noticeInput({ ...example, start: '2026-12-26T10:18' }, null)
    ).toHaveProperty(
      'value.startsAt',
      new Date(2026, 11, 26, 10, 18).getTime()
    );
  });
  it('disallows invalid and inverted date windows', () => {
    for (const pair of [
      { start: '2026-02-31T10:00', end: '' },
      { start: '2026-12-26T10:17', end: '2026-12-26T10:17' },
      { start: '2026-12-26T10:18', end: '2026-12-26T10:17' },
    ])
      expect(noticeInput({ ...example, ...pair }, null)).toHaveProperty(
        'error'
      );
  });
  it('recognizes visibility boundaries for scheduled and expired notices', () => {
    const n = {
      ...notice,
      status: 'published' as const,
      startsAt: epoch,
      expiresAt: epoch + 30000,
    };
    expect(visibility(notice, epoch)).toBe('Draft');
    expect(visibility(n, epoch - 1)).toBe('Scheduled');
    expect(visibility(n, epoch)).toBe('Live');
    expect(visibility(n, epoch + 30000)).toBe('Expired');
    expect(visibility({ ...n, status: 'withdrawn' }, epoch)).toBe('Withdrawn');
  });
});
