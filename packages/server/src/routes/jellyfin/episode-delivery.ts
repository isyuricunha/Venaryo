import { config, decryptString, getDb, sql } from '@aiostreams/core';
import {
  DiscordHttpError,
  hash,
  sendDigest,
  validWebhook,
} from '../../utils/catalog-digest.js';
import type { JellyfinRequestContext } from './context.js';
import type { EpisodeCycle } from './discovery.js';

const maxAttempts = 6;
const minute = 60000;
type Delivery = {
  id: string;
  title: string;
  body: string;
  episode: string;
  item: string;
  discord_target: string;
  discord_due: number;
  discord_attempts: number;
};

// The queue lives on the alert itself. An unfollow deletes it, and an
// interrupted worker releases its claim automatically after one minute.
export async function deliverEpisodes(
  ctx: JellyfinRequestContext,
  cycle: EpisodeCycle
) {
  const db = getDb();
  const now = Date.now();
  const viewer = sql`uuid=${ctx.uuid} AND profile=${ctx.profile.id}`;
  const rows =
    await db.query<Delivery>(sql`SELECT id,title,body,item,episode,discord_target,discord_due,discord_attempts
 FROM episode_alerts WHERE ${viewer} AND discord_due<=${now}
 ORDER BY discord_due,id LIMIT 20`);
  for (const row of rows) {
    if (cycle.stopped()) return;
    const lease = Date.now() + minute;
    const claimed =
      await db.exec(sql`UPDATE episode_alerts SET discord_due=${lease}
    WHERE id=${row.id} AND discord_due=${row.discord_due} AND discord_attempts=${row.discord_attempts}`);
    if (!claimed.rowCount) continue;
    const owned = sql`id=${row.id} AND discord_due=${lease} AND discord_attempts=${row.discord_attempts}`;
    const prefs = await db.maybeOne<{ webhook: string | null }>(
      sql`SELECT webhook FROM episode_preferences WHERE ${viewer}`
    );
    if (!prefs?.webhook || hash(prefs.webhook) !== row.discord_target) {
      await db.exec(
        sql`UPDATE episode_alerts SET discord_due=NULL WHERE ${owned}`
      );
      continue;
    }
    const attempt = Number(row.discord_attempts) + 1;
    let due: number | null = null;
    let rateLimited = false;
    const url = decryptString(prefs.webhook);
    if (!url.success || !url.data || !validWebhook(url.data)) {
      cycle.fail('Discord webhook unavailable');
      cycle.abandoned++;
    } else {
      try {
        const link = config.bootstrap.baseUrl?.startsWith('https://')
          ? new URL(config.bootstrap.baseUrl).origin +
            '/jellyfin/web/#/item/' +
            row.item +
            '?episode=' +
            row.episode
          : undefined;
        const receipt = await sendDigest(url.data, [
          {
            id: row.id,
            line: row.title,
            card: () => ({
              category: 'Episódios',
              title: row.title,
              subtitle: row.body,
              link,
            }),
          },
        ]);
        if (!receipt?.confirmed) throw Error('Unconfirmed');
        cycle.delivered++;
      } catch (error) {
        const http = error instanceof DiscordHttpError ? error : null;
        cycle.fail(
          http ? 'Discord HTTP ' + http.status : 'Discord connection or receipt'
        );
        const temporary =
          !http ||
          http.status === 408 ||
          http.status === 429 ||
          http.status >= 500;
        if (temporary && attempt < maxAttempts) {
          due =
            Date.now() +
            Math.max(minute * 2 ** (attempt - 1), http?.retryAfterMs ?? 0);
          cycle.retries++;
        } else cycle.abandoned++;
        rateLimited = http?.status === 429;
      }
    }
    await db.exec(
      sql`UPDATE episode_alerts SET discord_due=${due},discord_attempts=${attempt} WHERE ${owned}`
    );
    if (rateLimited) {
      const until = due ?? Date.now() + minute;
      await db.exec(
        sql`UPDATE episode_alerts SET discord_due=${until} WHERE ${viewer} AND discord_target=${row.discord_target} AND discord_due<${until}`
      );
      return;
    }
  }
}
