import type { WarmTitle } from './cache-warm-plan.js';

const MAX_SCOPES = 64;
const MAX_TITLES = 128;
const titleKey = ({ type, id }: WarmTitle) => `${type}|${id}`;

/**
 * Bounded continuation work from directly verified public pages. Only
 * canonical IDs, type and already-proven expiry survive the pass: not titles,
 * user identities, credentials, private pages or personal watch history.
 */
export class VerifiedPublicWarmQueue {
  private readonly groups = new Map<
    string,
    Map<string, { title: WarmTitle; expires: number }>
  >();
  private policy?: WeakRef<object>;

  usePolicy(snapshot: object, now = Date.now()): void {
    if (this.policy?.deref() === snapshot) {
      for (const scope of this.groups.keys()) this.active(scope, now);
      return;
    }
    this.clear();
    this.policy = new WeakRef(snapshot);
  }

  clear(): void {
    this.groups.clear();
    this.policy = undefined;
  }

  private active(scope: string, now: number) {
    const entries = this.groups.get(scope);
    if (!entries) return undefined;
    for (const [key, { expires }] of entries)
      if (expires <= now) entries.delete(key);
    if (!entries.size) this.groups.delete(scope);
    return entries;
  }

  add(
    scope: string,
    titles: readonly WarmTitle[],
    expires: number,
    now = Date.now()
  ): void {
    if (!Number.isFinite(expires) || expires <= now) return;
    const entries =
      this.active(scope, now) ??
      new Map<string, { title: WarmTitle; expires: number }>();
    for (const { type, id } of titles) {
      if (
        !/^(movie|series|anime)$/.test(type) ||
        !/^(tt[0-9]{7,12}|kitsu:[1-9][0-9]{0,9})$/.test(id)
      )
        continue;
      const title = { type, id };
      const key = titleKey(title);
      if (entries.has(key) || entries.size < MAX_TITLES)
        entries.set(key, { title, expires });
    }
    if (!entries.size) return;
    // Recently used groups retain continuation work; evict an older group
    // only when reaching the hard memory cap.
    this.groups.delete(scope);
    this.groups.set(scope, entries);
    if (this.groups.size > MAX_SCOPES)
      this.groups.delete(this.groups.keys().next().value!);
  }

  peek(scope: string, limit: number, now = Date.now()): WarmTitle[] {
    const entries = this.active(scope, now);
    return entries
      ? [...entries.values()].slice(0, limit).map(({ title }) => title)
      : [];
  }

  /** Check expiry again when claiming work, not only during the earlier peek. */
  take(scope: string, title: WarmTitle, now = Date.now()): boolean {
    const entries = this.active(scope, now);
    if (!entries?.delete(titleKey(title))) return false;
    if (!entries.size) this.groups.delete(scope);
    return true;
  }
}
