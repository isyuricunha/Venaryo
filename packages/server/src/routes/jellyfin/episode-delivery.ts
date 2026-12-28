import {
  sendObservedDigest,
  nextNotification,
  recordNotification,
} from '../../utils/notification-history.js';
import { config, decryptString, getDb, sql } from '@aiostreams/core';
import {
  DiscordHttpError,
  hash,
  validWebhook,
} from '../../utils/catalog-digest.js';
import type { JellyfinRequestContext } from './context.js';
import type { EpisodeCycle } from './discovery.js';
import { viewerDenial } from '../../viewer-policy.js';

const maxAttempts = 6;
const minute = 60000;
type Delivery = {
  id: string;
  title: string;
  body: string;
  episode: string;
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
  const stopped = () =>
    cycle.stopped() || !!viewerDenial(ctx.uuid, ctx.profile.id);
  if (stopped()) return;
  const db = getDb();
  const now = Date.now();
  const viewer = sql`uuid=${ctx.uuid} AND profile=${ctx.profile.id}`;
  const rows =
    await db.query<Delivery>(sql`SELECT id,title,body,episode,discord_target,discord_due,discord_attempts
 FROM episode_alerts WHERE ${viewer} AND discord_due<=${now}
 ORDER BY discord_due,id LIMIT 20`);
  for (const row of rows) {
    if (stopped()) return;
    const lease = Date.now() + minute;
    const claimed =
      await db.exec(sql`UPDATE episode_alerts SET discord_due=${lease}
    WHERE id=${row.id} AND discord_due=${row.discord_due} AND discord_attempts=${row.discord_attempts}`);
    if (!claimed.rowCount) continue;
    const owned = sql`id=${row.id} AND discord_due=${lease} AND discord_attempts=${row.discord_attempts}`;
    const release = () =>
      db.exec(
        sql`UPDATE episode_alerts SET discord_due=${row.discord_due} WHERE ${owned}`
      );
    const prefs = await db.maybeOne<{ webhook: string | null }>(
      sql`SELECT webhook FROM episode_preferences WHERE ${viewer}`
    );
    if (stopped()) {
      await release();
      return;
    }
    if (!prefs?.webhook || hash(prefs.webhook) !== row.discord_target) {
      await db.exec(
        sql`UPDATE episode_alerts SET discord_due=NULL WHERE ${owned}`
      );
      continue;
    }
    const attempt = Number(row.discord_attempts) + 1;
    let due: number | null = null;
    const observation: { id?: string } = {};
    let abandoned = false;
    let throttle: { scope: string; until: number } | undefined;
    const url = decryptString(prefs.webhook);
    if (!url.success || !url.data || !validWebhook(url.data)) {
      cycle.fail('Discord webhook unavailable');
      cycle.abandoned++;
      abandoned = true;
      observation.id = await recordNotification({
        kind: 'episode',
        channel: 'webhook',
        state: 'error',
        count: 1,
        attempt,
      });
    } else {
      // Discord can share a route bucket among profiles using one webhook.
      // Use the resource ID only, never a token, even as input to the digest.
      const route = hash(url.data.slice(0, url.data.lastIndexOf('/')));
      // Check the claim and current opt-in in the same query as the cooldown:
      // an unfollow or webhook change may have happened during preparation.
      const cooldown = await db.one<{
        deadline: number | string | null;
        webhook: string | null;
        claimed: boolean | number;
      }>(
        sql`SELECT (SELECT MAX(not_before) FROM episode_discord_cooldowns
              WHERE scope IN (${route},'global') AND not_before>${Date.now()}) AS deadline,
            (SELECT webhook FROM episode_preferences WHERE ${viewer}) AS webhook,
            EXISTS(SELECT 1 FROM episode_alerts WHERE ${owned}) AS claimed`
      );
      // The policy may have changed while the database request was queued.
      // Release the claim without spending an attempt or changing the
      // opt-in. An HTTP request already in flight cannot be unsent.
      if (stopped()) {
        await release();
        return;
      }
      if (!cooldown.claimed) continue;
      if (cooldown.webhook !== prefs.webhook) {
        await db.exec(
          sql`UPDATE episode_alerts SET discord_due=NULL WHERE ${owned}`
        );
        continue;
      }
      if (cooldown.deadline !== null) {
        await db.exec(
          sql`UPDATE episode_alerts SET discord_due=${Number(cooldown.deadline)} WHERE ${owned}`
        );
        continue;
      }
      try {
        const link = config.bootstrap.baseUrl?.startsWith('https://')
          ? new URL(config.bootstrap.baseUrl).origin +
            '/jellyfin/web/#/item/' +
            row.episode
          : undefined;
        const receipt = await sendObservedDigest(
          url.data,
          [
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
          ],
          { kind: 'episode', attempt, observation }
        );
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
        } else {
          cycle.abandoned++;
          abandoned = true;
        }
        if (http?.status === 429) {
          throttle = {
            scope: http.global ? 'global' : route,
            // A hold survives the alert's final attempt and affects future
            // arrivals. Per-alert exponential backoff remains independent.
            until: Date.now() + Math.max(minute, http.retryAfterMs),
          };
        }
      }
    }
    const finish = sql`UPDATE episode_alerts SET discord_due=${due},discord_attempts=${attempt} WHERE ${owned}`;
    if (throttle) {
      const { scope, until } = throttle;
      const changed = await db.tx(async (tx) => {
        await tx.exec(sql`INSERT INTO episode_discord_cooldowns(scope,not_before) VALUES(${scope},${until})
          ON CONFLICT(scope) DO UPDATE SET not_before=excluded.not_before
          WHERE episode_discord_cooldowns.not_before<excluded.not_before`);
        return tx.exec(finish);
      });
      if (changed.rowCount) {
        if (due !== null)
          await nextNotification(observation.id, 'retry_scheduled', due);
        else if (abandoned) await nextNotification(observation.id, 'abandoned');
      }
      return;
    }
    const changed = await db.exec(finish);
    if (changed.rowCount) {
      if (due !== null)
        await nextNotification(observation.id, 'retry_scheduled', due);
      else if (abandoned) await nextNotification(observation.id, 'abandoned');
    }
  }
}
