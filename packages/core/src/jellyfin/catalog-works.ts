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
const parentClaims = ['imdbId', 'themoviedbId', 'thetvdbId'];
const keyRank = (key: string) => {
  const provider = key.split(':', 3)[1];
  if (provider.startsWith('tt')) return 0;
  if (provider === 'tmdb') return 1;
  if (provider === 'tvdb') return 2;
  return 3;
};

// Only the same descriptor can retain compatible evidence from earlier pages.
// A higher-priority parent can replace a lower one if both snapshots prove
// the same identity or share a provider ID without contradictory claims.
function mergeEvidence(a: Stored, b: Stored): Stored | null {
  if (
    a.jid !== b.jid ||
    a.numbering !== b.numbering ||
    a.season !== b.season ||
    a.firstEpisode !== b.firstEpisode
  )
    return null;
  const claims = { ...a.claims };
  let overlap = false;
  for (const [provider, id] of Object.entries(b.claims ?? {})) {
    if (claims[provider] != null) {
      if (claims[provider] !== id) return null;
      overlap = true;
    }
    claims[provider] = id;
  }
  const aRank = keyRank(a.key),
    bRank = keyRank(b.key);
  if (
    a.key !== b.key &&
    (!overlap ||
      aRank === bRank ||
      a.key.split(':', 1)[0] !== b.key.split(':', 1)[0])
  )
    return null;
  return {
    ...a,
    key: aRank <= bRank ? a.key : b.key,
    rank: Math.min(a.rank, b.rank),
    claims,
  };
}

class CatalogEvidenceChanged extends Error {}

async function writeEvidence(
  db: DbDriver,
  entries: Map<string, string>,
  prior: Map<string, CacheRow>,
  paired: Map<string, string>,
  now: number
) {
  const changed = new Set<string>();
  for (const [key, value] of entries) {
    const row = prior.get(key);
    if (
      !row ||
      row.value !== value ||
      (value !== CONFLICT && Number(row.expires_at) <= now + TTL - REFRESH)
    ) {
      changed.add(key);
      const other = paired.get(key);
      if (other) changed.add(other);
    }
  }
  if (!changed.size) return;
  await db.tx(
    async (tx) => {
      for (const part of chunks([...changed].sort(), 96)) {
        const values = join(
          part.map(
            (k) => sql`(
        CAST(${k} AS TEXT), CAST(${entries.get(k)} AS TEXT), CAST(${prior.get(k)?.value ?? null} AS TEXT)
      )`
          )
        );
        const result = await tx.exec(sql`
        WITH candidates(key, value, previous) AS (VALUES ${values})
        INSERT INTO cache (key,value,expires_at)
        SELECT key, value, ${now + TTL} FROM candidates WHERE TRUE ORDER BY key
        ON CONFLICT (key) DO UPDATE SET value=excluded.value,
          expires_at=excluded.expires_at, last_accessed=CURRENT_TIMESTAMP
        WHERE cache.expires_at<=${now}
          OR cache.value=(SELECT previous FROM candidates WHERE key=excluded.key)
          OR (cache.value=excluded.value AND cache.value<>${CONFLICT})`);
        if (result.rowCount !== part.length) throw new CatalogEvidenceChanged();
      }
    },
    { sqliteBusyTimeout: 'fail-fast' }
  );
}

async function storeEvidence(
  db: DbDriver,
  scope: string,
  candidates: Map<string, Stored | null>,
  proofValues: Map<string, string>,
  now: number
) {
  const prior = await getCached(
    db,
    [
      ...[...candidates.keys()].map((jid) => addr(scope, jid)),
      ...proofValues.keys(),
    ],
    now
  );
  const writes = new Map<string, string>();
  for (const [key, proof] of proofValues) {
    const old = prior.get(key)?.value;
    if (old !== CONFLICT)
      writes.set(key, old && old !== proof ? CONFLICT : proof);
  }
  const accepted = new Map<string, Stored>();
  const forward = new Map<string, string>();
  const paired = new Map<string, string>();
  for (const [jid, candidate] of candidates) {
    const address = addr(scope, jid);
    const old = prior.get(address);
    // A live quarantine has its original deadline, including old v1 rows.
    if (old?.value === CONFLICT) continue;
    const previous = old && parse(old.value);
    const current =
      previous && candidate ? mergeEvidence(previous, candidate) : candidate;
    const value = current ? JSON.stringify(current) : CONFLICT;
    writes.set(address, value);
    if (!current) continue;
    accepted.set(jid, current);
    const backlink = workBase(scope, current.key) + jid;
    forward.set(backlink, value);
    paired.set(address, backlink);
    paired.set(backlink, address);
  }
  const lastForward = await getCached(db, [...forward.keys()], now);
  for (const [key, value] of forward) {
    writes.set(key, value);
    const old = lastForward.get(key);
    if (old) prior.set(key, old);
  }
  // If either side needs updating, compare and write the pair together.
  await writeEvidence(db, writes, prior, paired, now);
  return accepted;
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
  const seen = new Map<string, string>();
  for (const row of group) {
    for (const [provider, id] of Object.entries(row.claims ?? {})) {
      const key = parentClaims.includes(provider)
        ? provider
        : `${provider}|${row.numbering}|${row.season}|${row.firstEpisode}`;
      const prior = seen.get(key);
      if (prior != null && prior !== id) return false;
      seen.set(key, id);
    }
  }
  return true;
}

async function storedSource(jid: string, payload?: string) {
  try {
    if (payload) {
      const d = JSON.parse(payload);
      if (
        (d?.k === 'movie' || d?.k === 'series') &&
        safeType(d.t) &&
        typeof d.i === 'string'
      )
        return { type: d.t, id: d.i };
      return;
    }
    const decoded = await decodeItemId(jid);
    if (decoded?.kind !== 'descriptor') return;
    const d = decoded.descriptor;
    if ((d.k === 'movie' || d.k === 'series') && safeType(d.t))
      return { type: d.t, id: d.i };
  } catch {
    return;
  }
}
type ResolvedGroup = { work: CatalogWork; ids: Set<string> };
async function getGroups(
  scope: string,
  keys: readonly string[],
  now: number,
  known: Map<string, CatalogMember> = new Map()
): Promise<Map<string, ResolvedGroup>> {
  const db = getDb(),
    result = new Map<string, ResolvedGroup>();
  const reverse = addr(scope, '');
  for (const part of chunks([...new Set(keys)], 24)) {
    // Match both directions in one snapshot. Read the complete indexed group
    // so a contradiction outside the first page can still veto a merge.
    // Resolve opaque descriptors in the same query, without provider lookups.
    const ranges = join(
      part.map((k) => {
        const p = workBase(scope, k);
        const jid = sql`substr(f.key, ${p.length + 1})`;
        return sql`SELECT CAST(${k} AS TEXT) AS work_key, f.key, f.value, j.payload
          FROM cache AS f
          JOIN cache AS a ON a.key=${reverse} || ${jid} AND a.value=f.value
          LEFT JOIN jellyfin_id_map AS j ON j.id=${jid}
          WHERE f.key>=${p + '0'} AND f.key<=${p + 'f'.repeat(32)}
            AND f.expires_at>${now} AND a.expires_at>${now} AND f.value<>${CONFLICT}`;
      }),
      ' UNION ALL '
    );
    const rows = await db.query<{
      work_key: string;
      key: string;
      value: string;
      payload: string | null;
    }>(ranges);
    const groups = new Map<string, Stored[]>();
    const payloads = new Map<string, string>();
    for (const r of rows) {
      const v = parse(r.value);
      if (!v || v.key !== r.work_key || !r.key.endsWith(':' + v.jid)) continue;
      const group = groups.get(v.key);
      if (group) group.push(v);
      else groups.set(v.key, [v]);
      if (r.payload) payloads.set(v.jid, r.payload);
    }
    for (const [key, group] of groups) {
      if (!consistent(group)) continue;
      group.sort(
        (a, b) =>
          a.rank - b.rank ||
          Number(a.season ?? 0) - Number(b.season ?? 0) ||
          a.jid.localeCompare(b.jid)
      );
      const members: CatalogMember[] = [];
      for (const r of group) {
        const source =
          known.get(r.jid) ?? (await storedSource(r.jid, payloads.get(r.jid)));
        if (!source || byId(source) !== r.jid) break;
        members.push({
          type: source.type,
          id: source.id,
          numbering: r.numbering,
          ...(r.numbering === 'show' &&
            r.claims?.themoviedbId && { tmdbId: r.claims.themoviedbId }),
          ...(r.season != null && {
            season: r.season,
            firstEpisode: r.firstEpisode,
          }),
        });
      }
      if (members.length === group.length)
        result.set(key, {
          work: { key, primary: members[0], members },
          ids: new Set(group.map((row) => row.jid)),
        });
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
    return group?.work.members.some(
      (member) => member.type === type && member.id === id
    )
      ? group.work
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
    const candidates = new Map<string, Stored | null>();
    const known = new Map<string, CatalogMember>();
    const bySource = new Map<MetaPreview, string>();
    const descriptors: { id: string; payload: unknown }[] = [];
    for (const { item, identity } of evidence) {
      if (!identity || !engine.canGetMeta(item.type, item.id)) continue;
      const m = identity.member;
      const jid = byId(m);
      const current = {
        key: identity.key,
        jid,
        numbering: m.numbering,
        ...(m.season != null
          ? { season: m.season, firstEpisode: m.firstEpisode }
          : {}),
        rank: identity.rank,
        claims: identity.claims,
      };
      const samePage = candidates.get(jid);
      candidates.set(
        jid,
        samePage === undefined
          ? current
          : samePage && mergeEvidence(samePage, current)
      );
      bySource.set(item, jid);
      known.set(jid, m);
      if (jid.startsWith('b2'))
        descriptors.push({
          id: jid,
          payload: { k: kind(m.type), t: m.type, i: m.id },
        });
    }
    if (!candidates.size) return untouched();
    // Persist opaque routes before a projection can hide an original card.
    if (descriptors.length) await JellyfinRepository.rememberIds(descriptors);
    let accepted: Map<string, Stored>;
    try {
      accepted = await storeEvidence(db, scope, candidates, proofValues, now);
    } catch (error) {
      if (!(error instanceof CatalogEvidenceChanged)) throw error;
      accepted = await storeEvidence(db, scope, candidates, proofValues, now);
    }
    const groups = await getGroups(
      scope,
      [...accepted.values()].map((v) => v.key),
      now,
      known
    );
    const emitted = new Set<string>();
    const out: CatalogProjection[] = [];
    const previews = new Map<string, MetaPreview>();
    for (const item of bySource.keys()) {
      const key = JSON.stringify([item.type, item.id]);
      if (!previews.has(key)) previews.set(key, item);
    }
    for (const item of items) {
      const jid = bySource.get(item);
      const row = jid && accepted.get(jid);
      const group = row && groups.get(row.key);
      if (!jid || !group || !group.ids.has(jid)) {
        out.push({ item });
        continue;
      }
      const { work } = group;
      if (emitted.has(work.key)) continue;
      emitted.add(work.key);
      const { primary } = work;
      const exact = previews.get(JSON.stringify([primary.type, primary.id]));
      out.push({
        item: exact ?? { ...item, id: primary.id, type: primary.type },
        work,
      });
    }
    return out;
  } catch {
    return untouched();
  }
}
