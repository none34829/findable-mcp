import { getCache } from "@vercel/functions";
import { KEEP_SECONDS, type Job, type JobStore } from "./jobs.js";
import { MemoryCounters, type CounterStore } from "./limits.js";

/**
 * Vercel's Runtime Cache, shared by every instance in the region. It needs no
 * setup, costs next to nothing at this size, and may evict early. That's fine for a report kept for
 * an hour, and the reason saved reports would need a real database.
 */
const cache = () => getCache({ namespace: "findable" });

export class VercelJobStore implements JobStore {
  async get(id: string): Promise<Job | null> {
    return ((await cache().get(`job:${id}`)) as Job | undefined) ?? null;
  }

  async put(job: Job): Promise<void> {
    await cache().set(`job:${job.id}`, job, { ttl: KEEP_SECONDS, name: "findable job" });
  }

  async requestCancel(key: string): Promise<void> {
    await cache().set(`cancel:${key}`, true, { ttl: 600, name: "findable cancel" });
  }

  async cancelRequested(key: string): Promise<boolean> {
    return Boolean(await cache().get(`cancel:${key}`));
  }
}

/**
 * The cache has no atomic add, so two instances can undercount each other for a
 * moment. Each instance also keeps its own exact count and the higher one wins.
 * So these limits are close, not exact.
 */
export class VercelCounters implements CounterStore {
  private readonly own = new MemoryCounters();

  async increment(key: string, ttlSeconds: number): Promise<number> {
    const mine = await this.own.increment(key, ttlSeconds);
    try {
      const shared = Number((await cache().get(`count:${key}`)) ?? 0) + 1;
      await cache().set(`count:${key}`, Math.max(shared, mine), { ttl: ttlSeconds, name: "findable count" });
      return Math.max(shared, mine);
    } catch {
      return mine;
    }
  }
}
