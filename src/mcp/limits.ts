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
  perClientDaily: { count: 100, windowSeconds: 86_400 },
  /** For addresses many people share, such as the ones all of claude.ai calls from. */
  perSharedAddress: { count: 150, windowSeconds: 600 },
  /** Checks of one site, from everyone together, so this can't be pointed at somebody as a nuisance. */
  perSite: { count: 12, windowSeconds: 600 },
  /** Everyone together. Hosting is paid by usage, so this is what keeps the bill bounded. */
  everyone: { count: 400, windowSeconds: 86_400 },
} as const satisfies Record<string, Limit>;

export const SHARED = "shared:";

/** Fixed windows. Simple and cheap. A burst across a window edge can get twice the count, which is fine here. */
export class RateLimiter {
  constructor(private readonly counters: CounterStore) {}

  async take(client: string, hosts: string[]): Promise<void> {
    if (client.startsWith(SHARED)) {
      await this.count(`client:${client}`, LIMITS.perSharedAddress, "People using this app have started a lot of checks in a short time.");
    } else {
      await this.count(`client:${client}`, LIMITS.perClient, "You've started a lot of checks in a short time.");
      await this.count(`client-day:${client}`, LIMITS.perClientDaily, "You've reached the number of checks one person can run in a day.");
    }
    for (const host of new Set(hosts)) {
      await this.count(`site:${host}`, LIMITS.perSite, `${host} has been checked many times in the last few minutes.`);
    }
    // Last, so a check refused above doesn't use up anybody else's share.
    await this.count("everyone", LIMITS.everyone, "This free server has run all the checks it can today.", " To check now, run it on your own computer. The README shows how.");
  }

  private async count(key: string, limit: Limit, message: string, otherwise = " Earlier reports can still be read with get_report."): Promise<void> {
    const windowMs = limit.windowSeconds * 1000;
    const now = Date.now();
    const window = Math.floor(now / windowMs);
    const used = await this.counters.increment(`${key}:${window}`, limit.windowSeconds);
    if (used > limit.count) {
      throw new CheckError("rate_limited", message, `Try again in about ${howLong((window + 1) * windowMs - now)}.${otherwise}`);
    }
  }
}

function howLong(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  const [count, unit] = minutes > 90 ? [Math.round(minutes / 60), "hour"] : [minutes, "minute"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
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
