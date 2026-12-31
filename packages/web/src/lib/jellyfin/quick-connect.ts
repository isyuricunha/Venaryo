/** The source picker explicitly advertises independent linked-account sign-in.
 * Issue, poll and redeem one Quick Connect code on the same unscoped API.
 * Never broaden a personal, regular alias, legacy credential or stock address. */
export function linkedQuickConnectEnabled(feature: unknown, personal: boolean) {
  return (
    !personal &&
    typeof feature === 'number' &&
    Number.isFinite(feature) &&
    feature > 0
  );
}

/** Linked sign-in crosses from a scoped alias to the same origin's root.
 * Reject redirects for that new path rather than forwarding the code. */
export function quickConnectRequestOptions(base: string, target: string) {
  return target !== base ? { redirect: 'error' as const } : {};
}

export function quickConnectTarget(
  base: string,
  linkedSignIn: boolean
): string {
  if (!linkedSignIn) return base;
  try {
    const url = new URL(base);
    if (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/jellyfin\/u\/[a-z0-9_-]+\/?$/i.test(url.pathname)
    )
      return url.origin + '/jellyfin';
  } catch {
    /* Keep the original address; never infer another origin. */
  }
  return base;
}

export async function quickConnectLogin<T>(
  base: string,
  linkedSignIn: boolean,
  secret: string,
  redeem: (target: string, secret: string) => Promise<T>
) {
  const target = quickConnectTarget(base, linkedSignIn);
  return { target, auth: await redeem(target, secret) };
}

/** Finish an in-flight redemption only while its initiating screen/session is
 * still current. Do not abort the transport after submission: a late response
 * may contain a minted token that should be ended without touching storage. */
export async function finishQuickConnect<T>(
  target: string,
  secret: string,
  redeem: (target: string, secret: string) => Promise<T>,
  active: () => boolean,
  complete: (target: string, auth: T) => void,
  discard: (target: string, auth: T) => Promise<void>
): Promise<void> {
  if (!active()) return;
  const auth = await redeem(target, secret);
  if (!active()) {
    void discard(target, auth).catch(() => {});
    return;
  }
  // The active check and credential commit are synchronous, not split by await.
  complete(target, auth);
}
