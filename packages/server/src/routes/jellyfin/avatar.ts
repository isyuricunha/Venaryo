import { getDb, sql, type Profile } from '@aiostreams/core';

export async function withAvatar(
  uuid: string,
  profile: Profile
): Promise<Profile> {
  const row = await getDb().maybeOne<{ image: string | null }>(
    sql`SELECT COALESCE(
      (SELECT image FROM viewer_avatars WHERE uuid = ${uuid} AND profile = ${profile.id}),
      (SELECT avatar FROM discord_memberships WHERE uuid = ${uuid} AND ${profile.id} = '')
    ) AS image`
  );
  return row?.image ? { ...profile, avatar: row.image } : profile;
}

// Only accept a small square JPEG produced by the account editor. Never
// proxy an upload URL or interpret a caller-supplied MIME type.
export function validAvatar(value: unknown): value is string {
  const prefix = 'data:image/jpeg;base64,';
  if (
    typeof value !== 'string' ||
    value.length > 65536 ||
    !value.startsWith(prefix)
  )
    return false;
  const data = Buffer.from(value.slice(prefix.length), 'base64');
  if (
    prefix + data.toString('base64') !== value ||
    data.length < 16 ||
    data.readUInt16BE(0) !== 0xffd8 ||
    data.readUInt16BE(data.length - 2) !== 0xffd9
  )
    return false;
  let frame = false;
  for (let i = 2; i + 4 < data.length;) {
    if (data[i] !== 255) return false;
    const marker = data[i + 1];
    const length = data.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > data.length - 2) return false;
    if (marker === 0xda) return frame;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4) {
      if (
        frame ||
        marker !== 0xc0 ||
        length < 11 ||
        data.readUInt16BE(i + 5) !== 192 ||
        data.readUInt16BE(i + 7) !== 192
      )
        return false;
      frame = true;
    }
    i += length + 2;
  }
  return false;
}

export async function setAvatar(
  uuid: string,
  profile: string,
  image: string | null
) {
  if (image === null) {
    await getDb().exec(
      sql`DELETE FROM viewer_avatars WHERE uuid = ${uuid} AND profile = ${profile}`
    );
  } else {
    await getDb().exec(sql`INSERT INTO viewer_avatars (uuid, profile, image)
      VALUES (${uuid}, ${profile}, ${image})
      ON CONFLICT(uuid, profile) DO UPDATE SET image = excluded.image`);
  }
}
