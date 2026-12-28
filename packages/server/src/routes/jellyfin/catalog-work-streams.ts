import {
  FULL_SUPPORT,
  isPlayable,
  type AIOStreams,
  type ParsedStream,
} from '@aiostreams/core';

export interface CatalogPlayTarget {
  type: string;
  videoId: string;
  streams?: ParsedStream[];
  targets?: readonly CatalogPlayTarget[];
}
type Engine = Pick<AIOStreams, 'getStreams' | 'getStreamContext'>;
type Options = NonNullable<Parameters<Engine['getStreams']>[3]>;

/**
 * Resolve one logical episode once. Alternate IDs go to the single authorized
 * discovery pipeline; they are never passed individually to a general addon.
 * Pre-resolved inline editions retain their original headers, stream IDs and
 * scope. This helper creates no memo, URL or playback/download ticket.
 */
export async function catalogWorkStreams(
  engine: Engine,
  primary: CatalogPlayTarget,
  alternates: readonly CatalogPlayTarget[] = [],
  options: Options = {}
) {
  const primaryInline = primary.streams ?? [];
  const hasPlayable = (streams: readonly ParsedStream[]) =>
    streams.some((s) => isPlayable(s, FULL_SUPPORT));
  const ownPlayable = hasPlayable(primaryInline);
  const key = (target: CatalogPlayTarget) =>
    JSON.stringify([target.type, target.videoId]);
  const seen = new Set([key(primary)]);
  const inline: ParsedStream[] = [];
  const included = new Set(primaryInline);
  const route: { type: string; videoId: string }[] = [];
  for (const t of alternates.slice(0, 12)) {
    if (!t.videoId || !t.type) continue;
    if (t.streams && hasPlayable(t.streams)) {
      for (const s of t.streams)
        if (!included.has(s)) {
          included.add(s);
          inline.push(s);
        }
    } else if (!seen.has(key(t))) {
      route.push({ type: t.type, videoId: t.videoId });
    }
    seen.add(key(t));
  }
  const grouped = primary.targets !== undefined || alternates.length > 0;
  const specific = grouped
    ? { ...options, catalogWork: { targets: route, skipPrimary: ownPlayable } }
    : options;
  const streamsRes =
    ownPlayable && route.length === 0
      ? undefined
      : Object.keys(specific).length
        ? await engine.getStreams(
            primary.videoId,
            primary.type,
            false,
            specific
          )
        : await engine.getStreams(primary.videoId, primary.type);
  const all = [
    ...(ownPlayable ? primaryInline : []),
    ...(streamsRes?.data.streams ?? []),
    ...inline,
  ];
  return { all, streamsRes, streamContext: engine.getStreamContext() };
}
