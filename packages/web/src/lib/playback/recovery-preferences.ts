import type { EngineTrack, ServerSubtitle } from './engine.js';

type Identity = Readonly<{ id: string; facts: string; meaning?: string }>;

export interface RecoveryPreferences {
  rate: number;
  crossSource?: boolean;
  audio?: Identity;
  subtitle?: Identity | null;
}

/** Canonical language and accessibility role shared by renderer recovery and
 * source evidence. Keep title and flags; only normalize equivalent spelling. */
export function normalizedTrackRole(
  language?: string | null,
  title?: string | null,
  forced?: boolean | null,
  hearing?: boolean | null,
  visual?: boolean | null
): readonly [string, string, boolean, boolean, boolean] {
  return [
    language?.trim().toLowerCase().replaceAll('_', '-') || '',
    title?.trim().toLowerCase() || '',
    !!forced,
    !!hearing,
    !!visual,
  ];
}

// A track ordinal belongs to a single file. A different file needs a
// unique language and role match, including accessibility and commentary.
export function recoveryTrackMeaning(
  language?: string | null,
  title?: string | null,
  forced?: boolean | null,
  hearing?: boolean | null,
  visual?: boolean | null
) {
  const role = normalizedTrackRole(language, title, forced, hearing, visual);
  if (!role[0] || role[0] === 'und') return;
  return JSON.stringify(role);
}
function identity(track: EngineTrack): Identity {
  return {
    id: track.id,
    meaning: recoveryTrackMeaning(
      track.lang,
      track.title,
      track.forced,
      track.hearingImpaired,
      track.visualImpaired
    ),
    facts: JSON.stringify([
      track.type,
      track.lang,
      track.title,
      track.codec,
      track.label,
      track.forced,
      track.hearingImpaired,
      track.visualImpaired,
      track.default,
      track.external,
      track.server,
    ]),
  };
}

function serverIdentity(track: ServerSubtitle): Identity {
  const s = track.stream;
  return {
    meaning: recoveryTrackMeaning(
      s.Language,
      s.Title,
      s.IsForced,
      s.IsHearingImpaired
    ),
    id: track.id,
    facts: JSON.stringify([
      s.Type,
      s.Index,
      s.Language,
      s.Title,
      s.DisplayTitle,
      s.Codec,
      s.IsForced,
      s.IsDefault,
      s.IsHearingImpaired,
      s.IsExternal,
    ]),
  };
}

/** Capture exact layout facts and role. Never select an ordinal from a different layout. */
export function captureRecovery(
  rate: number,
  audio: string | null,
  subtitle: string | null | undefined,
  tracks: readonly EngineTrack[],
  servers: readonly ServerSubtitle[]
): RecoveryPreferences {
  const sound = tracks.find((t) => t.type === 'audio' && t.id === audio);
  const server = servers.find((t) => t.id === subtitle);
  const text = tracks.find((t) => t.type === 'subtitle' && t.id === subtitle);
  return {
    rate: Number.isFinite(rate) && rate > 0 ? rate : 1,
    audio: sound ? identity(sound) : undefined,
    // Locally added files/retimed copies are not assumed to exist in a new
    // renderer. Unknown tracks fall back to the normal language policy.
    subtitle:
      subtitle === null
        ? null
        : server
          ? serverIdentity(server)
          : text && !text.external
            ? identity(text)
            : undefined,
  };
}

export function recoveredTrack(
  previous: Identity | undefined,
  kind: 'audio' | 'subtitle',
  tracks: readonly EngineTrack[],
  servers: readonly ServerSubtitle[],
  crossSource = false
): string | undefined {
  if (!previous) return;
  const candidates = [
    ...tracks.filter((t) => t.type === kind && !t.unplayable).map(identity),
    ...(kind === 'subtitle' ? servers.map(serverIdentity) : []),
  ].filter((t) =>
    crossSource
      ? !!previous.meaning && t.meaning === previous.meaning
      : t.id === previous.id && t.facts === previous.facts
  );
  return candidates.length === 1 ? candidates[0].id : undefined;
}
