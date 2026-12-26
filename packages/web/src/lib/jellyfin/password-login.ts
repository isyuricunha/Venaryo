export async function passwordLogin<T>(
  base: string,
  linkedSignIn: boolean,
  username: string,
  authenticate: (target: string, name: string) => Promise<T>,
  invalidCredentials: (error: unknown) => boolean
) {
  try {
    return { target: base, auth: await authenticate(base, username) };
  } catch (error) {
    // Preserve PIN challenges, rate limits and the scope of private addresses.
    if (
      !linkedSignIn ||
      !invalidCredentials(error) ||
      !/^[a-z0-9][a-z0-9._-]{0,62}[a-z0-9]$/i.test(username)
    )
      throw error;
    // Keep credentials on the same origin. A linked account owns its
    // configuration, so its session must use the unscoped API.
    const url = new URL(base);
    if (!/^\/jellyfin\/u\/[^/]+\/?$/.test(url.pathname)) throw error;
    const target = url.origin + '/jellyfin';
    return { target, auth: await authenticate(target, username.toLowerCase()) };
  }
}
