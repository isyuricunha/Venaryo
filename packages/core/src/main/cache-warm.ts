/** A bounded, opt-in refresh of existing native cache entries. No cached data
 * or credentials are held here, only per-origin failure counters. */
export class CacheWarmSkipped extends Error {
  constructor() {
    super('cache warming skipped');
    this.name = 'CacheWarmSkipped';
  }
}

export class CacheWarmBackoff {
  private failures = new Map<string, { count: number; until: number }>();

  available(origin: string, now = Date.now()): boolean {
    return (this.failures.get(origin)?.until ?? 0) <= now;
  }

  failed(origin: string, now = Date.now()): void {
    const count = Math.min((this.failures.get(origin)?.count ?? 0) + 1, 4);
    this.failures.delete(origin);
    this.failures.set(origin, {
      count,
      until: now + Math.min(30 * 60_000, 60_000 * 2 ** count),
    });
    if (this.failures.size > 256) {
      const first = this.failures.keys().next().value;
      if (first !== undefined) this.failures.delete(first);
    }
  }

  succeeded(origin: string): void {
    this.failures.delete(origin);
  }
}

export class CacheWarmRun {
  readonly signal: AbortSignal;
  readonly stats = {
    requested: 0,
    refreshed: 0,
    reused: 0,
    failed: 0,
    skipped: 0,
  };
  readonly deadline: number;
  /** Confirmed expiry lower bound of the most recent native refresh only. */
  lastVerifiedWriteExpiresAt?: number;

  constructor(
    readonly maxRequests: number,
    budgetMs: number,
    readonly refreshBeforeSeconds: number,
    readonly requestTimeoutMs: number,
    readonly backoff: CacheWarmBackoff,
    signal?: AbortSignal,
    readonly authorize?: () => Promise<boolean>,
    readonly lane: 'aliases' | 'approved' | 'public' = 'aliases',
    readonly policyCurrent: () => boolean = () => true
  ) {
    this.deadline = Date.now() + budgetMs;
    const deadlineSignal = AbortSignal.timeout(budgetMs);
    this.signal = signal
      ? AbortSignal.any([signal, deadlineSignal])
      : deadlineSignal;
  }

  get global(): boolean {
    return this.lane !== 'aliases';
  }

  get done(): boolean {
    return (
      this.signal.aborted ||
      !this.policyCurrent() ||
      Date.now() >= this.deadline ||
      this.stats.requested >= this.maxRequests
    );
  }

  timeout(): number {
    return Math.max(
      1,
      Math.min(this.requestTimeoutMs, this.deadline - Date.now())
    );
  }

  async authorized(): Promise<boolean> {
    return (
      !this.signal.aborted &&
      this.policyCurrent() &&
      (!this.authorize || (await this.authorize())) &&
      this.policyCurrent() &&
      !this.signal.aborted
    );
  }

  /** Applied at the HTTP dispatcher, not only when planning a target. */
  allowedTransport(transport?: {
    rewritten: boolean;
    proxied: boolean;
    overridden: boolean;
    local: boolean;
  }): boolean {
    return (
      !this.signal.aborted &&
      this.policyCurrent() &&
      (!this.global ||
        !transport ||
        (!transport.local &&
          (this.lane !== 'public' ||
            (!transport.rewritten &&
              !transport.proxied &&
              !transport.overridden))))
    );
  }

  canRequest(origin: string): boolean {
    return !this.done && this.backoff.available(origin);
  }

  take(origin: string): boolean {
    if (!this.canRequest(origin)) return false;
    this.stats.requested++;
    return true;
  }

  refreshed(origin: string): void {
    this.stats.refreshed++;
    this.backoff.succeeded(origin);
  }

  failed(origin: string): void {
    this.stats.failed++;
    if (!this.signal.aborted) this.backoff.failed(origin);
  }
}

/** Never refresh a disabled cache, or a fresh entry on every scheduled pass. */
export function cacheWarmLead(ttl: number, requestedLead: number): number {
  return Math.max(1, Math.min(requestedLead, Math.floor(ttl / 4)));
}

/** A short public proof-refresh window ahead of ordinary manifest staleness.
 * Keep it strictly below the full native double-TTL lifetime. */
export function cacheWarmManifestProofLead(ttl: number): number {
  return ttl + Math.min(300, Math.max(0, Math.floor(ttl / 4)));
}
