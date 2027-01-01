/** Keep discovery work bounded even if an instance has many saved configs. */
const PAGE_SIZE = 8;
const MAX_VISITED = 512;

/**
 * One keyset cursor and a bounded set of visited effective groups, not a list
 * of users or decrypted configurations. New rows join the next sweep, and a
 * slow or unavailable row cannot keep later rows from being considered.
 */
export class CacheWarmSweep<T extends { key: string }> {
  private after = '';
  private readonly visited = new Set<string>();

  reset(): void {
    this.after = '';
    this.visited.clear();
  }

  async next(
    list: (after: string, limit: number) => Promise<string[]>,
    read: (id: string) => Promise<T | null>,
    stopped: () => boolean
  ): Promise<T | null> {
    if (stopped()) return null;
    let ids = await list(this.after, PAGE_SIZE);
    if (!ids.length && this.after && !stopped()) {
      this.reset();
      ids = await list('', PAGE_SIZE);
    }
    let fallback: T | null = null;
    for (const id of ids) {
      if (stopped()) break;
      this.after = id;
      const target = await read(id);
      if (!target) continue;
      if (this.visited.has(target.key)) {
        // A long run of inheritors should not leave their common group cold
        // while discovery advances. This still runs only one group.
        fallback ??= target;
        continue;
      }
      if (this.visited.size >= MAX_VISITED)
        this.visited.delete(this.visited.values().next().value!);
      this.visited.add(target.key);
      return target;
    }
    return fallback;
  }
}
