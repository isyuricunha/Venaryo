import { recordNotification } from '../../utils/notification-history.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  createLogger,
  decodeItemId,
  encodeItemId,
  encryptString,
  flushPendingIds,
  FULL_SUPPORT,
  getDb,
  isPlayable,
  releaseTime,
  seriesIdOf,
  sql,
  type ParsedStream,
} from '@aiostreams/core';
import { deliverEpisodes } from './episode-delivery.js';
import { viewerDenial } from '../../viewer-policy.js';
import { validWebhook, hash } from '../../utils/catalog-digest.js';
import type { JellyfinRequestContext as Context } from './context.js';
import { episodesForSeries } from './items.js';
import { playTargetFor } from './resolve.js';

const logger = createLogger('discovery');
const day = 86400000;
const id = z.string().regex(/^[a-f0-9]{32}$/);
const change = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('react'),
    item: id,
    value: z.enum(['like', 'dislike', 'hide']).nullable(),
  }),
  z.object({ action: z.literal('follow'), item: id, value: z.boolean() }),
  z.object({ action: z.literal('read'), alert: z.uuid() }),
  z.object({
    action: z.literal('preferences'),
    language: z.string().max(64),
    resolution: z.enum(['', '720p', '1080p', '2160p']),
    webhook: z
      .string()
      .refine((s) => !s || validWebhook(s))
      .optional(),
  }),
]);
const scope = (ctx: Context) =>
  sql`uuid=${ctx.uuid} AND profile=${ctx.profile.id}`;
type Preferences = {
  language: string;
  resolution: string;
  webhook: string | null;
};
async function preferences(ctx: Context): Promise<Preferences> {
  return (
    (await getDb().maybeOne<Preferences>(
      sql`SELECT language,resolution,webhook FROM episode_preferences WHERE ${scope(ctx)}`
    )) ?? { language: '', resolution: '', webhook: null }
  );
}

export async function interests(ctx: Context) {
  const { language, resolution, webhook } = await preferences(ctx);
  const items = await getDb().query(
    sql`SELECT item,reaction,followed FROM viewer_interests WHERE ${scope(ctx)} ORDER BY changed DESC`
  );
  return { items, language, resolution, discord: !!webhook };
}

export async function updateInterest(ctx: Context, input: unknown) {
  const data = change.parse(input);
  const db = getDb();
  const profile = ctx.profile.id;
  const now = Date.now();
  if (data.action === 'read') {
    const changed = await db.exec(
      sql`UPDATE episode_alerts SET seen=1 WHERE ${scope(ctx)} AND id=${data.alert} AND seen=0`
    );
    if (changed.rowCount)
      await recordNotification({
        kind: 'episode',
        channel: 'inbox',
        state: 'read',
        count: changed.rowCount,
      });
  } else if (data.action === 'preferences') {
    const encrypted = data.webhook ? encryptString(data.webhook) : null;
    if (encrypted && (!encrypted.success || !encrypted.data))
      throw Error('Encryption failed');
    const hook = encrypted?.data ?? null;
    await db.exec(sql`INSERT INTO episode_preferences(uuid,profile,language,resolution,webhook)
   VALUES(${ctx.uuid},${profile},${data.language},${data.resolution},${hook})
   ON CONFLICT(uuid,profile) DO UPDATE SET language=excluded.language,resolution=excluded.resolution,
   webhook=${data.webhook === undefined ? sql`episode_preferences.webhook` : sql`excluded.webhook`}`);
  } else if (data.action === 'follow' && !data.value) {
    // Removing an existing subscription must work even when the old item ID
    // can no longer be decoded. Never create a row, and keep all writes inside
    // the authenticated viewer's scope. Repeated requests are harmless.
    await db.tx(async (tx) => {
      const removed = await tx.exec(
        sql`UPDATE viewer_interests SET followed=NULL,checked=0
        WHERE ${scope(ctx)} AND item=${data.item} AND followed IS NOT NULL`
      );
      if (!removed.rowCount) return;
      await tx.exec(
        sql`DELETE FROM episode_alerts WHERE ${scope(ctx)} AND item=${data.item}`
      );
      await tx.exec(
        sql`DELETE FROM viewer_interests WHERE ${scope(ctx)} AND item=${data.item}
        AND followed IS NULL AND reaction IS NULL`
      );
    });
  } else {
    const decoded = await decodeItemId(data.item);
    if (
      decoded?.kind !== 'descriptor' ||
      (decoded.descriptor.k !== 'series' &&
        !(data.action === 'react' && decoded.descriptor.k === 'movie'))
    )
      return false;
    await db.tx(async (tx) => {
      if (data.action === 'follow') {
        await tx.exec(sql`INSERT INTO viewer_interests(uuid,profile,item,followed,changed)
      VALUES(${ctx.uuid},${profile},${data.item},${now},${now})
      ON CONFLICT(uuid,profile,item) DO UPDATE SET followed=COALESCE(viewer_interests.followed,excluded.followed),changed=excluded.changed`);
      } else {
        await tx.exec(sql`INSERT INTO viewer_interests(uuid,profile,item,reaction,changed)
     VALUES(${ctx.uuid},${profile},${data.item},${data.value},${now})
     ON CONFLICT(uuid,profile,item) DO UPDATE SET reaction=excluded.reaction,changed=excluded.changed`);
      }
      await tx.exec(
        sql`DELETE FROM viewer_interests WHERE ${scope(ctx)} AND item=${data.item} AND followed IS NULL AND reaction IS NULL`
      );
    });
  }
  return true;
}

type Title = {
  media_type: string;
  base_id: string;
  kind: string;
  video_id?: string;
};
function titleId(row: Title) {
  return encodeItemId(
    row.kind === 'movie'
      ? { k: 'movie', t: row.media_type, i: row.base_id }
      : {
          k: 'series',
          t: row.media_type,
          i: seriesIdOf(row.base_id, row.video_id, row.media_type),
        }
  );
}
export async function suggestions(ctx: Context) {
  const db = getDb();
  const recent = await db.query<
    Title & {
      last_played_at: number;
      played: number;
      favorite: number;
      dropped: number;
    }
  >(sql`
 SELECT media_type,base_id,video_id,kind,last_played_at,played,favorite,dropped FROM watch_state
 WHERE uuid=${ctx.watch.uuid} AND persona=${ctx.watch.profile}
 AND kind IN ('movie','episode','series') AND (played=1 OR favorite=1 OR dropped=1)
 ORDER BY sort_at DESC LIMIT 150`);
  const popular =
    await db.query<Title>(sql`SELECT media_type,base_id,CASE WHEN kind='movie' THEN 'movie' ELSE 'series' END AS kind
 FROM watch_state WHERE last_played_at>${Date.now() - 7 * day} AND played=1 AND kind IN ('movie','series','episode')
 GROUP BY media_type,base_id,CASE WHEN kind='movie' THEN 'movie' ELSE 'series' END
 HAVING COUNT(DISTINCT uuid)>=3 ORDER BY COUNT(DISTINCT uuid) DESC LIMIT 40`);
  const history = recent.map((r) => ({
    id: titleId(r),
    at: Number(r.last_played_at),
    played: !!Number(r.played),
    dropped: !!Number(r.dropped),
  }));
  const trending = popular.map(titleId);
  await flushPendingIds();
  return { history, trending };
}

export async function episodeAlerts(ctx: Context) {
  const items = await getDb().query<{
    id: string;
    title: string;
    body: string;
    episode: string;
    item: string;
    created: number;
  }>(sql`
 SELECT id,title,body,episode,item,created FROM episode_alerts WHERE ${scope(ctx)} AND seen=0 AND created>${Date.now() - 30 * day}
 ORDER BY created DESC LIMIT 50`);
  return items.map((a) => ({
    ...a,
    revision: 1,
    expiresAt: Number(a.created) + 30 * day,
  }));
}

// Share only source results within one cycle and one effective configuration.
// Watch state, language filters and receipts always stay with the viewer.
export class EpisodeCycle {
  readonly metadata = new Map<string, Context['metas']>();
  readonly versions = new Map<string, Promise<ParsedStream[]>>();
  checked = 0;
  errors = 0;
  delivered = 0;
  retries = 0;
  abandoned = 0;
  failures: Record<string, number> = {};
  fail(reason: string) {
    this.errors++;
    this.failures[reason] = (this.failures[reason] ?? 0) + 1;
  }
  alerts = 0;
  constructor(
    readonly interval = 300000,
    readonly stopped = () => false
  ) {}
}

export async function scan(ctx: Context, cycle = new EpisodeCycle()) {
  // Re-read the effective viewer policy across asynchronous lookups, and
  // latch an interruption for this profile without stopping other workers.
  let interrupted = false;
  const stopped = () =>
    (interrupted ||=
      cycle.stopped() || !!viewerDenial(ctx.uuid, ctx.profile.id));
  if (stopped()) return;
  const db = getDb();
  const now = Date.now();
  const rows = await db.query<{
    item: string;
    followed: number;
    checked: number;
  }>(sql`SELECT item,followed,checked FROM viewer_interests
 WHERE ${scope(ctx)} AND followed IS NOT NULL AND checked<=${now - cycle.interval} ORDER BY checked,item`);
  if (stopped()) return;
  if (!rows.length) return deliverEpisodes(ctx, cycle);
  const prefs = await preferences(ctx);
  if (stopped()) return;
  const scopeKey = JSON.stringify([ctx.uuid, ctx.scope()]);
  const cached = cycle.metadata.get(scopeKey);
  if (cached) ctx.metas = cached;
  else {
    if (cycle.metadata.size >= 64)
      cycle.metadata.delete(cycle.metadata.keys().next().value!);
    cycle.metadata.set(scopeKey, ctx.metas);
  }
  await db.exec(
    sql`DELETE FROM episode_alerts WHERE ${scope(ctx)} AND created<${now - 30 * day}`
  );
  for (const row of rows) {
    if (stopped()) break;
    const claimed = await db.exec(
      sql`UPDATE viewer_interests SET checked=${now} WHERE ${scope(ctx)} AND item=${row.item} AND checked=${row.checked} AND followed=${row.followed}`
    );
    if (!claimed.rowCount) continue;
    cycle.checked++;
    try {
      await checkSeries(
        ctx,
        row.item,
        Number(row.followed),
        prefs,
        now,
        cycle,
        scopeKey,
        stopped
      );
    } catch (error) {
      cycle.fail(
        error instanceof SeriesFailure ? error.message : 'Series check'
      );
      logger.warn('Could not check a followed series');
    }
    if (stopped()) {
      // A temporary suspension must not delay the interrupted series until
      // the next full scan interval. Do not overwrite unfollows or claims
      // that changed while this worker was waiting.
      await db.exec(
        sql`UPDATE viewer_interests SET checked=${row.checked} WHERE ${scope(ctx)} AND item=${row.item} AND checked=${now} AND followed=${row.followed}`
      );
      break;
    }
  }
  if (!stopped()) await deliverEpisodes(ctx, cycle);
}

class SeriesFailure extends Error {}

async function checkSeries(
  ctx: Context,
  item: string,
  followed: number,
  prefs: Preferences,
  now: number,
  cycle: EpisodeCycle,
  scopeKey: string,
  stopped: () => boolean
) {
  if (stopped()) return;
  const desc = await decodeItemId(item);
  if (stopped()) return;
  if (desc?.kind !== 'descriptor' || desc.descriptor.k !== 'series') return;
  const show = await episodesForSeries(ctx, desc.descriptor);
  if (stopped()) return;
  if (!show) throw new SeriesFailure('Series metadata unavailable');
  const db = getDb();
  const sent = new Set(
    (
      await db.query<{ episode: string }>(
        sql`SELECT episode FROM episode_alerts WHERE ${scope(ctx)} AND item=${item}`
      )
    ).map((r) => r.episode)
  );
  const candidates = show.episodes.filter((e) => {
    const at = releaseTime(String(e.PremiereDate ?? ''));
    return (
      at > Math.max(followed, now - 30 * day) &&
      at <= now &&
      !sent.has(e.Id) &&
      !(e.UserData as { Played?: boolean })?.Played
    );
  });
  await flushPendingIds();
  // Rotate retries so a missing early episode cannot block a season drop.
  for (let i = 0; i < Math.min(3, candidates.length); i++) {
    if (stopped()) return;
    const e =
      candidates[(Math.floor(now / cycle.interval) + i) % candidates.length];
    const d = await decodeItemId(e.Id);
    if (stopped()) return;
    if (d?.kind !== 'descriptor' || d.descriptor.k !== 'episode') continue;
    const target = await playTargetFor(ctx, d.descriptor);
    if (stopped()) return;
    if (!target) continue;
    const matches = (s: ParsedStream) =>
      isPlayable(s, FULL_SUPPORT) &&
      (!prefs.language || s.parsedFile?.languages.includes(prefs.language)) &&
      (!prefs.resolution || s.parsedFile?.resolution === prefs.resolution);
    const inline = (target.streams as ParsedStream[] | undefined)?.find(
      matches
    );
    let stream = inline;
    if (!stream) {
      const key = JSON.stringify([scopeKey, target.type, target.videoId]);
      let pending = cycle.versions.get(key);
      if (!pending) {
        pending = ctx
          .engine()
          .then((engine) => engine.getStreams(target.videoId, target.type))
          .then((result) => result.data?.streams ?? []);
        if (cycle.versions.size >= 256)
          cycle.versions.delete(cycle.versions.keys().next().value!);
        cycle.versions.set(key, pending);
      }
      try {
        stream = (await pending).find(matches);
      } catch {
        throw new SeriesFailure('Version lookup failed');
      }
    }
    if (stopped()) return;
    if (!stream) continue;
    const current = await preferences(ctx);
    if (stopped()) return;
    if (
      current.language !== prefs.language ||
      current.resolution !== prefs.resolution
    )
      continue;
    const title = show.seriesItem.Name.slice(0, 160);
    const body = [
      `S${e.ParentIndexNumber ?? 1}E${e.IndexNumber ?? '?'}`,
      stream.parsedFile?.resolution,
      prefs.language || stream.parsedFile?.languages[0],
    ]
      .filter(Boolean)
      .join(' · ');
    const alert = randomUUID();
    const targetHash =
      prefs.webhook && current.webhook === prefs.webhook
        ? hash(prefs.webhook)
        : null;
    // Inbox cutoffs and delivery deadlines describe the new alert, not the
    // potentially much earlier start of this subscription scan.
    const alertCreated = Date.now();
    const result =
      await db.exec(sql`INSERT INTO episode_alerts(uuid,profile,item,episode,id,title,body,created,discord_target,discord_due)
   SELECT uuid,profile,item,${e.Id},${alert},${title},${body},${alertCreated},${targetHash},${targetHash ? alertCreated : null} FROM viewer_interests
   WHERE ${scope(ctx)} AND item=${item} AND followed=${followed}
   ON CONFLICT(uuid,profile,item,episode) DO NOTHING`);
    if (result.rowCount) {
      cycle.alerts++;
      const expiresAt = alertCreated + 30 * 86400000;
      await recordNotification({
        kind: 'episode',
        channel: 'inbox',
        state: 'published',
        count: 1,
        expiresAt,
      });
      if (targetHash)
        await recordNotification({
          kind: 'episode',
          channel: 'webhook',
          state: 'queued',
          count: 1,
          expiresAt,
        });
    }
  }
}
