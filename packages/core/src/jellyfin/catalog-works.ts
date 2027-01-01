import { createHash } from 'node:crypto';
import { config } from '../config/index.js';
import { getDb } from '../db/db.js';
import type { DbDriver } from '../db/driver/types.js';
import { AnimeRepository } from '../db/repositories/anime.js';
import { JellyfinRepository } from '../db/repositories/jellyfin.js';
import { join, sql } from '../db/sql.js';
import type { MetaPreview } from '../db/schemas.js';
import type { AIOStreams } from '../main/index.js';
import type { AnimeRecord } from '../anime-database/types.js';
import { IdMappingDataset } from '../metadata/id-mappings.js';
import { IdParser } from '../utils/id-parser.js';
import { Cache } from '../utils/cache.js';
import { decodeItemId, lookupCatalogTitleId } from './ids.js';
import {
  catalogLookupIds,
  catalogLookupNames,
  needsCatalogNameLookup,
  identifyCatalogWork,
  catalogNikaProofs,
  possibleNikaAlias,
  nikaAliasCandidate,
  type CatalogMember,
  type CatalogWork,
} from './catalog-work-identity.js';
export * from './catalog-work-identity.js';

type Engine = Pick<AIOStreams, 'canGetMeta'>;
export type CatalogProjection = { item: MetaPreview; work?: CatalogWork };
const TTL = 14 * 86400_000,
  REFRESH = 86400_000,
  GROUP_LIMIT = 32,
  PAGE_LIMIT = 512,
  PREFIX = 'venaryo:catalog-work:v1:';
const sha = (x: string) => createHash('sha256').update(x).digest('hex');
export function catalogWorkScope(configScope: string, profile: string): string {
  // The owner uses the empty profile ID. Missing configuration still disables sharing.
  return configScope && typeof profile === 'string'
    ? sha(JSON.stringify([configScope, profile]))
    : '';
}
const scoped = (s: string) => /^[0-9a-f]{64}$/.test(s);
type Stored = {
  key: string;
  jid: string;
  numbering: 'show' | 'entry';
  season?: number;
  firstEpisode?: number;
  rank: number;
  claims?: Record<string, string>;
};
const addr = (scope: string, jid: string) => PREFIX + scope + ':a:' + jid;
const workBase = (scope: string, key: string) =>
  PREFIX + scope + ':w:' + sha(key) + ':';
const proofAddr = (scope: string, proof: string) =>
  PREFIX + scope + ':p:' + proof;
const kind = (type: string) => (type === 'movie' ? 'movie' : 'series');
function safeType(type: string) {
  return ['movie', 'series', 'anime'].includes(type);
}
const chunks = <T>(v: readonly T[], n: number) =>
  Array.from({ length: Math.ceil(v.length / n) }, (_, i) =>
    v.slice(n * i, n * (i + 1))
  );
const byId = (item: { type: string; id: string }) =>
  lookupCatalogTitleId({ k: kind(item.type), t: item.type, i: item.id });
function parse(v: string): Stored | undefined {
  try {
    const x: Stored = JSON.parse(v);
    return x &&
      /^[0-9a-f]{32}$/.test(x.jid) &&
      /^(movie|series):(?:tt\d+|(?:tmdb|tvdb|mal|anilist|anidb|kitsu):\d+)$/.test(
        x.key
      ) &&
      (x.numbering === 'show' || x.numbering === 'entry') &&
      Number.isInteger(x.rank) &&
      x.rank >= 0 &&
      x.rank <= 5
      ? x
      : undefined;
  } catch {
    return;
  }
}
type CacheRow = { key: string; value: string; expires_at: number | string };
async function getCached(
  db: DbDriver,
  keys: readonly string[],
  now: number
): Promise<Map<string, CacheRow>> {
  const result = new Map<string, CacheRow>();
  for (const part of chunks([...new Set(keys)], 128)) {
    const rows =
      await db.query<CacheRow>(sql`SELECT key,value,expires_at FROM cache
      WHERE key IN (${join(part.map((k) => sql`${k}`))}) AND expires_at>${now}`);
    for (const r of rows) result.set(r.key, r);
  }
  return result;
}
const CONFLICT = 'null';
async function immutableCacheWrites(
  db: DbDriver,
  entries: Map<string, string>,
  now: number
) {
  for (const part of chunks(
    [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    96
  )) {
    const values = join(part.map(([k, v]) => sql`(${k},${v},${now + TTL})`));
    await db.exec(sql`INSERT INTO cache (key,value,expires_at) VALUES ${values}
      ON CONFLICT (key) DO UPDATE SET
      value=CASE WHEN cache.expires_at<=${now} OR cache.value=excluded.value THEN excluded.value ELSE ${CONFLICT} END,
      expires_at=excluded.expires_at, last_accessed=CURRENT_TIMESTAMP
      WHERE cache.expires_at<=${now + TTL - REFRESH} OR cache.value<>excluded.value`);
  }
}
const ttlName = 'venaryo:anime-catalog-exact-name-v2';
const localNames = () =>
  Cache.getInstance<string, AnimeRecord[]>(ttlName, 2048, 'memory');
async function namesFor(names: string[]) {
  const result = new Map<string, AnimeRecord[]>();
  if (!names.length || config.metadata.animeDb.levelOfDetail === 'none')
    return result;
  const build = await AnimeRepository.readBuild();
  if (!build?.fingerprint) return result;
  const cache = localNames(),
    keys = names.map((n) => sha(JSON.stringify([build.fingerprint, n])));
  const found = await cache.getMany(keys);
  const misses = names.filter((_, i) => found[i] === undefined);
  const fresh = new Map<string, AnimeRecord[]>();
  for (const part of chunks(misses, 128))
    for (const [k, v] of await AnimeRepository.findCatalogTitles(part))
      fresh.set(k, v);
  for (const [i, n] of names.entries()) {
    const r = found[i] ?? fresh.get(n);
    // An omitted label is inconclusive, not a negative lookup. Retry it in
    // a later batch without poisoning the fingerprint-scoped result cache.
    if (r === undefined) continue;
    result.set(n, r);
    if (found[i] === undefined) await cache.set(keys[i], r, 3600);
  }
  return result;
}
function imdbFor(item: MetaPreview) {
  const p = IdParser.parse(item.id, item.type);
  if (
    !config.metadata.idMappings.enabled ||
    !p ||
    !['themoviedbId', 'thetvdbId'].includes(p.type)
  )
    return;
  return (
    IdMappingDataset.getInstance().imdbIdFor(
      kind(item.type),
      p.type === 'themoviedbId' ? 'tmdb' : 'tvdb',
      Number(p.value)
    ) ?? undefined
  );
}
async function identify(items: readonly MetaPreview[]) {
  const ids = items.flatMap(catalogLookupIds);
  const names = [
    ...new Set(
      items.filter(needsCatalogNameLookup).flatMap(catalogLookupNames)
    ),
  ];
  const [named, dbRows] = await Promise.all([
    namesFor(names),
    (async () => {
      const records = new Map<string, readonly AnimeRecord[]>();
      if (config.metadata.animeDb.levelOfDetail !== 'none') {
        const wanted = [
          ...new Map(ids.map((v) => [v.type + ':' + v.value, v])).values(),
        ];
        for (const part of chunks(wanted, 512))
          for (const [k, v] of await AnimeRepository.findSearchCandidates(part))
            records.set(k, v);
      }
      return records;
    })(),
  ]);
  return items.map((item) => {
    const labels = needsCatalogNameLookup(item) ? catalogLookupNames(item) : [];
    // A second alias may hide a conflicting edition when its complete set
    // was omitted, so do not admit a partly verified name-based identity.
    if (labels.some((label) => !named.has(label)))
      return { item, records: [], identity: undefined };
    const records = [
      ...new Map(
        [
          ...catalogLookupIds(item).flatMap(
            (v) => dbRows.get(v.type + ':' + v.value) ?? []
          ),
          ...labels.flatMap((n) => named.get(n)!),
        ].map((r) => [r.rid, r])
      ).values(),
    ];
    return {
      item,
      records,
      identity: identifyCatalogWork(item, records, imdbFor(item)),
    };
  });
}
function consistent(group: Stored[]) {
  for (let i = 0; i < group.length; i++)
    for (let j = 0; j < i; j++) {
      const a = group[i],
        b = group[j];
      for (const [k, v] of Object.entries(a.claims ?? {})) {
        if (
          k !== 'imdbId' &&
          k !== 'themoviedbId' &&
          k !== 'thetvdbId' &&
          (a.numbering !== b.numbering ||
            a.season !== b.season ||
            a.firstEpisode !== b.firstEpisode)
        )
          continue;
        if (b.claims?.[k] && b.claims[k] !== v) return false;
      }
    }
  return true;
}
async function getGroups(
  scope: string,
  keys: readonly string[],
  now: number,
  known: Map<string, CatalogMember> = new Map()
): Promise<Map<string, CatalogWork>> {
  const db = getDb(),
    result = new Map<string, CatalogWork>();
  for (const part of chunks([...new Set(keys)], 24)) {
    // Cap each indexed range independently. One large show must not consume
    // the entire page budget or make a truncated set appear complete.
    const ranges = join(
      part.map((k) => {
        const p = workBase(scope, k);
        return sql`SELECT CAST(${k} AS TEXT) AS work_key, members.* FROM (SELECT key,value,expires_at FROM cache
          WHERE key >= ${p + '0'} AND key <= ${p + 'f'.repeat(32)}
            AND expires_at>${now} LIMIT ${GROUP_LIMIT + 1}) AS members`;
      }),
      ' UNION ALL '
    );
    const rows = await db.query<CacheRow & { work_key: string }>(ranges);
    const counts = new Map<string, number>();
    for (const r of rows) {
      counts.set(r.work_key, (counts.get(r.work_key) ?? 0) + 1);
    }
    const stored = rows.flatMap((r) => {
      if ((counts.get(r.work_key) ?? 0) > GROUP_LIMIT) return [];
      const v = parse(r.value);
      return v &&
        v.key === r.work_key &&
        workBase(scope, v.key) + v.jid === r.key
        ? [v]
        : [];
    });
    const alias = await getCached(
      db,
      stored.map((r) => addr(scope, r.jid)),
      now
    );
    for (const k of part) {
      const group = stored.filter(
        (r) =>
          r.key === k &&
          alias.get(addr(scope, r.jid))?.value === JSON.stringify(r)
      );
      if (!group.length || group.length > GROUP_LIMIT || !consistent(group))
        continue;
      group.sort(
        (a, b) =>
          a.rank - b.rank ||
          Number(a.season ?? 0) - Number(b.season ?? 0) ||
          a.jid.localeCompare(b.jid)
      );
      const members: CatalogMember[] = [];
      for (const r of group) {
        const parent =
          r.numbering === 'show' && r.claims?.themoviedbId
            ? { tmdbId: r.claims.themoviedbId }
            : {};
        const hit = known.get(r.jid);
        if (hit) {
          members.push({ ...hit, ...parent });
          continue;
        }
        const d = await decodeItemId(r.jid);
        if (
          d?.kind !== 'descriptor' ||
          (d.descriptor.k !== 'movie' && d.descriptor.k !== 'series') ||
          !safeType(d.descriptor.t)
        )
          break;
        members.push({
          ...parent,
          type: d.descriptor.t,
          id: d.descriptor.i,
          numbering: r.numbering,
          ...(r.season != null
            ? { season: r.season, firstEpisode: r.firstEpisode }
            : {}),
        });
      }
      if (members.length === group.length)
        result.set(k, { key: k, primary: members[0], members });
    }
  }
  return result;
}
export async function catalogWorkFor(
  scope: string,
  type: string,
  id: string
): Promise<CatalogWork | null> {
  if (!scoped(scope) || !safeType(type) || !id || id.length > 8192) return null;
  try {
    const now = Date.now(),
      jid = byId({ type, id }),
      k = addr(scope, jid);
    // The native persistent backend also owns expiration/maintenance.
    const raw = await Cache.getInstance<string, Stored | null>(
      PREFIX.slice(0, -1),
      50000,
      'sql'
    ).get(k.slice(PREFIX.length));
    const v = raw && parse(JSON.stringify(raw));
    if (!v || v.jid !== jid) return null;
    const group = (await getGroups(scope, [v.key], now)).get(v.key);
    return group?.members.some(
      (member) => member.type === type && member.id === id
    )
      ? group
      : null;
  } catch {
    return null;
  }
}
export async function projectCatalogWorks(
  scope: string,
  items: readonly MetaPreview[],
  engine: Engine
): Promise<CatalogProjection[]> {
  const untouched = () => items.map((item) => ({ item }));
  if (!items.length || !scoped(scope)) return untouched();
  try {
    const now = Date.now(),
      db = getDb();
    const evidence = await identify(items.slice(0, PAGE_LIMIT));
    const proofValues = new Map<string, string>();
    const put = (map: Map<string, string>, k: string, v: string) =>
      map.set(k, map.has(k) && map.get(k) !== v ? CONFLICT : v);
    for (const x of evidence) {
      if (!x.identity || !engine.canGetMeta(x.item.type, x.item.id)) continue;
      for (const proof of catalogNikaProofs(x.item, x.records, x.identity))
        put(
          proofValues,
          proofAddr(scope, proof),
          JSON.stringify({
            k: x.identity.key,
            s: x.identity.member.season,
            e: x.identity.member.firstEpisode,
          })
        );
    }
    const requested = evidence.map((x) =>
      x.identity ? [] : possibleNikaAlias(x.item, x.records)
    );
    const proofs = await getCached(
      db,
      requested.flat().map((k) => proofAddr(scope, k)),
      now
    );
    for (const [i, x] of evidence.entries()) {
      if (x.identity || !requested[i].length) continue;
      const found = new Set<string>();
      for (const p of requested[i]) {
        const a = proofAddr(scope, p),
          old = proofs.get(a)?.value,
          fresh = proofValues.get(a);
        if (old && fresh && old !== fresh) found.add(CONFLICT);
        if (old) found.add(old);
        if (fresh) found.add(fresh);
      }
      if (found.size !== 1 || found.has(CONFLICT)) continue;
      const target = JSON.parse([...found][0]);
      const c = nikaAliasCandidate(x.item, x.records);
      if (
        c &&
        c.key === target.k &&
        c.member.season === target.s &&
        c.member.firstEpisode === target.e
      )
        x.identity = c;
    }
    const aliases = new Map<string, string>(),
      forward = new Map<string, string>(),
      known = new Map<string, CatalogMember>(),
      bySource = new Map<MetaPreview, Stored>();
    const descriptors: { id: string; payload: unknown }[] = [];
    for (const { item, identity } of evidence) {
      if (!identity || !engine.canGetMeta(item.type, item.id)) continue;
      const m = identity.member,
        jid = byId(m),
        s: Stored = {
          key: identity.key,
          jid,
          numbering: m.numbering,
          ...(m.season != null
            ? { season: m.season, firstEpisode: m.firstEpisode }
            : {}),
          rank: identity.rank,
          claims: identity.claims,
        };
      const value = JSON.stringify(s);
      bySource.set(item, s);
      known.set(jid, m);
      put(aliases, addr(scope, jid), value);
      put(forward, workBase(scope, identity.key) + jid, value);
      if (jid.startsWith('b2'))
        descriptors.push({
          id: jid,
          payload: { k: kind(m.type), t: m.type, i: m.id },
        });
    }
    if (!aliases.size) return untouched();
    // publish original opaque descriptors before a projection can hide a card;
    // this uses the existing durable Jellyfin ID representation, not addon URLs.
    if (descriptors.length) await JellyfinRepository.rememberIds(descriptors);
    const all = new Map([...proofValues, ...aliases, ...forward]);
    const existing = await getCached(db, [...all.keys()], now);
    const changed = new Map(
      [...all].filter(([k, v]) => {
        const prior = existing.get(k);
        return (
          !prior ||
          prior.value !== v ||
          Number(prior.expires_at) < now + TTL - REFRESH
        );
      })
    );
    if (changed.size)
      await db.tx((tx) => immutableCacheWrites(tx, changed, now), {
        sqliteBusyTimeout: 'fail-fast',
      });
    const groups = await getGroups(
        scope,
        [...bySource.values()].map((v) => v.key),
        now,
        known
      ),
      emitted = new Set<string>();
    const out: CatalogProjection[] = [];
    for (const item of items) {
      const r = bySource.get(item),
        group = r && groups.get(r.key);
      if (
        !group ||
        !group.members.some((m) => m.id === item.id && m.type === item.type)
      ) {
        out.push({ item });
        continue;
      }
      if (emitted.has(group.key)) continue;
      emitted.add(group.key);
      const primary = group.primary;
      const exact = items.find(
        (p) => p.id === primary.id && p.type === primary.type
      );
      out.push({
        item: exact ?? { ...item, id: primary.id, type: primary.type },
        work: group,
      });
    }
    return out;
  } catch {
    return untouched();
  }
}
