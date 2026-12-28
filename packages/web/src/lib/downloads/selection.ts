import type { SourceInfo } from '@/lib/jellyfin/types';

/** Carry the server-issued descriptor and its listing scope together. The
 * authenticated route still resolves this exact source; a scope is not auth. */
export function downloadSelection(source: SourceInfo) {
  return {
    MediaSourceId: source.Id,
    ...(source.VenaryoDownloadKey && {
      VenaryoDownloadKey: source.VenaryoDownloadKey,
      ...(source.VenaryoDownloadScope && {
        VenaryoDownloadScope: source.VenaryoDownloadScope,
      }),
    }),
  };
}
