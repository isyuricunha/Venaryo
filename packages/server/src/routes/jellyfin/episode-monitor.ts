import { randomUUID } from 'node:crypto';
import {
  config,
  createLogger,
  getDb,
  settingsStore,
  sql,
} from '@aiostreams/core';
import { viewerDenial } from '../../viewer-policy.js';
import { episodeContext } from './context.js';
import { EpisodeCycle, scan } from './discovery.js';

const logger = createLogger('episode-monitor');
const workers = 3;
let running: Promise<void> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let enabled = false;
let unsubscribe: (() => void) | undefined;
let next: number | null = null;
let last: number | null = null;
let report = { checked: 0, alerts: 0, errors: 0, skipped: 0 };

export function episodeStatus() {
  return {
    ...report,
    minutes: config.jellyfin.episodeCheckMinutes,
    last,
    next,
    running: !!running,
    workers,
  };
}

const retention = 30 * 86400000;
export async function episodeHistory(failuresOnly = false) {
  const db = getDb();
  const rows = await db.query<{
    id: string;
    finished: number;
    summary: string;
  }>(
    sql`SELECT id,finished,summary FROM episode_check_history WHERE finished>=${Date.now() - retention} ${failuresOnly ? sql`AND errors>0` : sql``} ORDER BY finished DESC LIMIT 50`
  );
  const pending = await db.count(
    sql`SELECT COUNT(*) FROM episode_alerts WHERE discord_due IS NOT NULL`
  );
  return {
    pending,
    history: rows.map((r) => ({
      ...JSON.parse(r.summary),
      id: r.id,
      finished: Number(r.finished),
    })),
  };
}

async function run() {
  const started = Date.now();
  const interval = config.jellyfin.episodeCheckMinutes * 60000;
  const cycle = new EpisodeCycle(
    interval,
    () => !enabled || !config.jellyfin.episodeCheckMinutes
  );
  let skipped = 0;
  try {
    const db = getDb();
    await db.exec(
      sql`DELETE FROM episode_discord_cooldowns WHERE not_before<=${started}`
    );
    const profiles = await db.query<{ uuid: string; profile: string }>(sql`
 SELECT uuid,profile FROM viewer_interests WHERE followed IS NOT NULL AND checked<=${started - interval}
 UNION SELECT uuid,profile FROM episode_alerts WHERE discord_due<=${started}
 ORDER BY uuid,profile`);
    let index = 0;
    async function worker() {
      while (index < profiles.length && !cycle.stopped()) {
        const { uuid, profile } = profiles[index++];
        try {
          if (viewerDenial(uuid, profile)) {
            skipped++;
            continue;
          }
          const row = await db.maybeOne<{
            encrypted_password: string | null;
          }>(sql`
 SELECT COALESCE(u.encrypted_password,(SELECT c.encrypted_password FROM config_profiles c WHERE c.uuid=u.uuid LIMIT 1)) AS encrypted_password
 FROM users u WHERE u.uuid=${uuid} AND u.legacy_disabled=0`);
          if (!row?.encrypted_password) {
            skipped++;
            continue;
          }
          const ctx = await episodeContext(
            uuid,
            profile,
            row.encrypted_password
          );
          if (!ctx) {
            skipped++;
            continue;
          }
          await scan(ctx, cycle);
        } catch {
          cycle.fail('Account check');
          logger.warn('Unable to check episode subscriptions for a profile');
        }
      }
    }
    await Promise.all(Array.from({ length: workers }, worker));
  } catch {
    cycle.fail('Monitor cycle');
    logger.warn('Episode monitor cycle failed');
  } finally {
    last = Date.now();
    report = {
      checked: cycle.checked,
      errors: cycle.errors,
      alerts: cycle.alerts,
      skipped,
    };
    try {
      const summary = JSON.stringify({
        ...report,
        started,
        delivered: cycle.delivered,
        retries: cycle.retries,
        abandoned: cycle.abandoned,
        failures: cycle.failures,
      });
      const db = getDb();
      await db.exec(
        sql`INSERT INTO episode_check_history(id,finished,errors,summary) VALUES(${randomUUID()},${last},${report.errors},${summary})`
      );
      await db.exec(
        sql`DELETE FROM episode_check_history WHERE finished<${last - retention}`
      );
    } catch {
      logger.warn('Unable to save episode check history');
    }
  }
}

function schedule(delay: number) {
  clearTimeout(timer);
  next = null;
  if (!enabled || !config.jellyfin.episodeCheckMinutes || running) return;
  next = Date.now() + delay;
  timer = setTimeout(() => {
    next = null;
    running = run().finally(() => {
      running = undefined;
      schedule(config.jellyfin.episodeCheckMinutes * 60000);
    });
  }, delay);
  timer.unref();
}

export function startEpisodeMonitor() {
  enabled = true;
  unsubscribe ??= settingsStore.subscribe(({ changed }) => {
    if (changed.has('jellyfin.episodeCheckMinutes')) schedule(0);
  });
  schedule(0);
}

export async function stopEpisodeMonitor() {
  enabled = false;
  unsubscribe?.();
  unsubscribe = undefined;
  clearTimeout(timer);
  next = null;
  await running;
}
