import { createHash } from 'node:crypto';
import { Cache } from '@aiostreams/core';
import { projectTitle, type PublicTitle, type TitleKind } from './metadata.js';

type Snapshot = { title: PublicTitle; itemId: string };
const snapshots = () =>
  Cache.getInstance<string, Snapshot>('public-title-v1', 4096, 'sql');
const lifetime = 365 * 24 * 60 * 60;

function publicImage(input: unknown) {
  if (typeof input !== 'string' || input.length > 300) return;
  if (
    /^https:\/\/(?:image\.tmdb\.org\/t\/p\/(?:original|w\d+)|(?:www\.)?animesfhd\.net\/(?:assets|uploads)|[a-z0-9-]+\.anilist\.co\/file|cdn\.myanimelist\.net\/images)\/[a-zA-Z0-9_/-]+\.(?:jpg|jpeg|webp|png)$/.test(
      input
    )
  )
    return input;
}

// Never persist the original catalog response, stream URLs or viewer data.
export function catalogProjection(
  meta: Record<string, unknown>,
  kind: TitleKind
) {
  const key = { kind, id: 'catalog' };
  const title = projectTitle(
    { meta: { ...meta, id: key.id, type: kind } },
    key
  );
  if (!title) return;
  title.poster = publicImage(meta.poster);
  title.background = publicImage(meta.background);
  return title;
}

export async function publishCatalogTitle(title: PublicTitle, itemId: string) {
  const snapshot = { title, itemId };
  const token = createHash('sha256')
    .update(JSON.stringify(snapshot))
    .digest('hex');
  await snapshots().set(token, snapshot, lifetime, true);
  return token;
}

export async function readCatalogTitle(token: string) {
  if (!/^[0-9a-f]{64}$/.test(token)) return;
  return snapshots().get(token);
}
