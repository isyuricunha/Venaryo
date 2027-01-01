import { createHmac, randomBytes } from 'node:crypto';
import {
  canonicalNoticeTarget,
  config,
  defaultVideoIdOf,
  exposedCatalogs,
  getConfigAccessKey,
  isBrowsable,
  isLiveCatalog,
  ownerOf,
  resolveConfigAliasFresh,
  UserRepository,
  type AIOStreams,
  type Catalog,
  type MetaPreview,
} from '@aiostreams/core';
import { viewerDenial } from '../../viewer-policy.js';
import { warmCatalogs } from './cache-warm-plan.js';

// The index is process-local. Keep no reusable credential or raw account
// identifier in it and do not export these digests in DTOs or task logs.
const noticeKey = randomBytes(32);
export function approvedNoticeScope(
  uuid: string,
  encryptedPassword: string,
  revision: string,
  parentUuid?: string | null,
  parentRevision?: string | null
): string {
  return createHmac('sha256', noticeKey)
    .update(
      JSON.stringify([
        uuid,
        encryptedPassword,
        revision,
        parentUuid ?? null,
        parentRevision ?? null,
        // Operator access/transport policy can change without a user write.
        getConfigAccessKey(),
        config.api?.authRequired,
        config.userLimits?.disabled,
        config.http,
        config.presets,
      ])
    )
    .digest('base64url');
}

/** Revalidate the operator's current opt-in, credential binding, child/source
 * revisions and policy using local committed reads. No addon invocation. */
export async function currentApprovedNoticeScope(alias: string) {
  const enabled = () =>
    config.resources.warm.enabled &&
    config.resources.warm.scope === 'global' &&
    config.resources.warm.profile !== 'normal' &&
    config.resources.warm.indexMiB > 0 &&
    config.resources.warm.aliases.includes(alias);
  if (!enabled()) return undefined;
  const binding = await resolveConfigAliasFresh(alias);
  if (!binding || viewerDenial(binding.uuid, '')) return undefined;
  const state = await UserRepository.getConfigRevisionWithParent(binding.uuid);
  if (
    !state ||
    (state.parentUuid &&
      (!state.parentRevision || viewerDenial(state.parentUuid, '')))
  )
    return undefined;
  const confirmed = await resolveConfigAliasFresh(alias);
  if (
    !enabled() ||
    !confirmed ||
    confirmed.uuid !== binding.uuid ||
    confirmed.encryptedPassword !== binding.encryptedPassword ||
    viewerDenial(binding.uuid, '') ||
    (state.parentUuid && viewerDenial(state.parentUuid, ''))
  )
    return undefined;
  return approvedNoticeScope(
    binding.uuid,
    binding.encryptedPassword,
    state.revision,
    state.parentUuid,
    state.parentRevision
  );
}

const PERSONAL_PRESETS = new Set([
  'library',
  'stremio-gdrive',
  'stremthruStore',
  'dmm-cast',
  'aiostreams',
]);
const personalShelf = (catalog: Catalog) => {
  const text = [catalog.id.slice(catalog.id.indexOf('.') + 1), catalog.name]
    .join(' ')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ');
  return (
    /\b(?:library|watchlist|history|historylist|favorites?|favourites?|personal|private|watching|continue|my list|my movies|my shows|my anime|recently watched|continuar|historico|favoritos?|minha|meus|biblioteca|last videos|lastvideos)\b/.test(
      text
    ) ||
    (catalog.extra ?? []).some(
      (extra) => !['search', 'genre', 'skip'].includes(extra.name)
    )
  );
};

/** This is an administrator-only, explicitly selected alias, not proof of
 * public cross-account metadata. Only nonpersonal browsable native shelves
 * qualify; provider-specific watch feeds and local libraries remain excluded. */
export function approvedNoticeCatalog(engine: AIOStreams, catalog: Catalog) {
  const data = engine.getUserData();
  const owner = ownerOf(data);
  if (
    owner.hidden ||
    owner.lock ||
    !isBrowsable(catalog) ||
    isLiveCatalog(catalog) ||
    personalShelf(catalog)
  )
    return false;
  const dot = catalog.id.indexOf('.');
  if (dot <= 0) return false;
  const addon = engine.getAddon(catalog.id.slice(0, dot));
  if (
    !addon?.enabled ||
    addon.library ||
    PERSONAL_PRESETS.has(addon.preset.type) ||
    addon.preset.options?.libraryAddon
  )
    return false;
  // Verify the actual native source is reachable under this configuration's
  // current exposed shelves, including members of enabled merged catalogs.
  if (
    !warmCatalogs(exposedCatalogs(engine), data, (type, id) =>
      engine.findAddonCatalog(type, id)
    ).some(
      (candidate) =>
        candidate.id === catalog.id && candidate.type === catalog.type
    )
  )
    return false;
  const modification = data.catalogModifications?.find(
    (m) =>
      m.id === catalog.id &&
      (m.type === catalog.type || m.overrideType === catalog.type)
  );
  const raw = engine.findAddonCatalog(
    modification?.overrideType ? modification.type : catalog.type,
    catalog.id
  );
  return !!raw && !personalShelf(raw) && !isLiveCatalog(raw);
}

export function approvedNoticePreview(
  item: MetaPreview
): MetaPreview | undefined {
  const target = canonicalNoticeTarget({
    k: item.type,
    t: item.type,
    i: item.id,
  });
  const name = item.name?.trim().slice(0, 180);
  if (
    !target ||
    !name ||
    /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(name) ||
    item.collection ||
    defaultVideoIdOf(item)
  )
    return undefined;
  return {
    type: item.type,
    id: item.id,
    name,
    releaseInfo: String(item.releaseInfo ?? '').match(
      /\b(?:18|19|20)[0-9]{2}\b/
    )?.[0],
  };
}
