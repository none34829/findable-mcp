import { CheckError } from "../core/errors.js";

export interface CounterStore {
  /** Adds one and returns the new count. The count disappears after ttlSeconds. */
  increment(key: string, ttlSeconds: number): Promise<number>;
}

export interface Limit {
  count: number;
  windowSeconds: number;
}

export const LIMITS = {
  /** Checks one client can start. */
  perClient: { count: 30, windowSeconds: 600 },
  /** Checks of one site, from everyone together, so this can't be pointed at somebody as a nuisance. */
  perSite: { count: 12, windowSeconds: 600 },
} as const satisfies Record<string, Limit>;

/** Fixed windows. Simple, cheap, and good enough when the platform firewall sits in front. */
export class RateLimiter {
  constructor(private readonly counters: CounterStore) {}

  async take(client: string, hosts: string[]): Promise<void> {
    await this.count(`client:${client}`, LIMITS.perClient, "You've started a lot of checks in a short time.");
    for (const host of new Set(hosts)) {
      await this.count(`site:${host}`, LIMITS.perSite, `${host} has been checked many times in the last few minutes.`);
    }
  }

  private async count(key: string, limit: Limit, message: string): Promise<void> {
    const windowMs = limit.windowSeconds * 1000;
    const now = Date.now();
    const window = Math.floor(now / windowMs);
    const used = await this.counters.increment(`${key}:${window}`, limit.windowSeconds);
    if (used > limit.count) {
      const minutes = Math.max(1, Math.ceil(((window + 1) * windowMs - now) / 60_000));
      throw new CheckError("rate_limited", message, `Try again in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}. Earlier reports can still be read with get_report.`);
    }
  }
}

export class MemoryCounters implements CounterStore {
  private readonly counts = new Map<string, { count: number; expires: number }>();

  increment(key: string, ttlSeconds: number): Promise<number> {
    const now = Date.now();
    if (this.counts.size > 5_000) for (const [old, { expires }] of this.counts) if (expires < now) this.counts.delete(old);
    const entry = this.counts.get(key);
    const next = entry && entry.expires > now ? { ...entry, count: entry.count + 1 } : { count: 1, expires: now + ttlSeconds * 1000 };
    this.counts.set(key, next);
    return Promise.resolve(next.count);
  }
}
