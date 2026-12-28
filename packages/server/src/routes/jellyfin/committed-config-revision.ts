import { getSimpleTextHash, UserRepository } from '@aiostreams/core';

export type ConfigRevisionState = NonNullable<
  Awaited<ReturnType<typeof UserRepository.getConfigRevisionWithParent>>
>;

/** Same committed child/inherited revision witness used by request contexts. */
export function revisionKey(state: ConfigRevisionState): string {
  return state.parentUuid
    ? getSimpleTextHash(
        JSON.stringify([state.revision, state.parentUuid, state.parentRevision])
      )
    : state.revision;
}

/** A prior authenticated request proved the password, profile and PIN against
 * this exact revision. All configuration writers rotate it atomically.
 * Re-read the current child and parent rows without retaining its bearer. */
export async function isCommittedConfigurationRevisionCurrent(
  uuid: string,
  revision: string
): Promise<boolean> {
  const state = await UserRepository.getConfigRevisionWithParent(uuid);
  return !!(
    revision &&
    state?.revision &&
    (!state.parentUuid || state.parentRevision) &&
    revisionKey(state) === revision
  );
}
