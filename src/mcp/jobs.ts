import { randomBytes } from "node:crypto";
import type { Progress } from "../core/crawl.js";
import { CheckError, cancelled, toCheckError } from "../core/errors.js";
import type { Report } from "../core/report.js";

export type JobKind = "site" | "page" | "compare";
export type JobStatus = "running" | "done" | "failed" | "cancelled";
export type JobResult = { kind: "report"; report: Report } | { kind: "comparison"; a: Report; b: Report };

export interface Job {
  id: string;
  kind: JobKind;
  targets: string[];
  status: JobStatus;
  progress: Progress;
  created_at: string;
  updated_at: string;
  result?: JobResult;
  error?: { code: string; message: string; next_step: string };
}

/**
 * Where jobs live between requests. Kept this small so the local version can
 * use memory, the hosted one a shared cache, and a database could slot in later.
 */
export interface JobStore {
  get(id: string): Promise<Job | null>;
  put(job: Job): Promise<void>;
  /** A separate flag, so asking for a cancel never races with progress writes. The key is a job ID or a call key. */
  requestCancel(key: string): Promise<void>;
  cancelRequested(key: string): Promise<boolean>;
}

export const KEEP_SECONDS = 3600;
/** A running job reports in every couple of seconds. Silence this long means its process is gone. */
const LOST_AFTER_MS = 30_000;
const HEARTBEAT_MS = 1_500;

export interface RunningJob {
  id: string;
  /** Always resolves, with the job in its final state. */
  finished: Promise<Job>;
  /** Called when the caller stops waiting on purpose, so hanging up no longer cancels the work. */
  detach: () => void;
  latest: () => Job;
}

export interface JobRunnerOptions {
  store: JobStore;
  /** Asks the platform to keep the process alive until the job is written down. */
  keepAlive?: (work: Promise<unknown>) => void;
  maxConcurrent?: number;
}

export class JobRunner {
  private active = 0;

  constructor(private readonly options: JobRunnerOptions) {}

  start(
    kind: JobKind,
    targets: string[],
    work: (signal: AbortSignal, onProgress: (progress: Progress) => void) => Promise<JobResult>,
    caller: { signal?: AbortSignal | undefined; callKey?: string | undefined; onProgress?: ((job: Job) => void) | undefined },
  ): RunningJob {
    if (this.active >= (this.options.maxConcurrent ?? 6)) {
      throw new CheckError("busy", "Too many checks are running right now.", "Wait about 30 seconds and try again.");
    }
    this.active += 1;
    const { store } = this.options;
    const controller = new AbortController();
    const now = new Date().toISOString();
    // 128 random bits. Anyone holding the id can read the report, so it can't be guessable.
    let job: Job = { id: `r_${randomBytes(16).toString("base64url")}`, kind, targets, status: "running", progress: { done: 0, total: 1, message: "Starting" }, created_at: now, updated_at: now };

    const onHangUp = () => controller.abort();
    if (caller.signal?.aborted) controller.abort();
    caller.signal?.addEventListener("abort", onHangUp, { once: true });

    // Writes go one at a time, so an older state can never land on a newer one.
    let writes: Promise<void> = Promise.resolve();
    const save = () => {
      const snapshot = job;
      writes = writes.then(() => store.put(snapshot)).catch(() => undefined);
      return writes;
    };
    const update = (change: Partial<Job>) => {
      job = { ...job, ...change, updated_at: new Date().toISOString() };
    };

    const cancelKeys = caller.callKey ? [job.id, caller.callKey] : [job.id];
    const heartbeat = setInterval(() => {
      update({});
      void save();
      for (const key of cancelKeys) void store.cancelRequested(key).then((asked) => asked && controller.abort(), () => undefined);
    }, HEARTBEAT_MS);

    const run = async (): Promise<Job> => {
      try {
        await save();
        const result = await work(controller.signal, (progress) => {
          update({ progress });
          caller.onProgress?.(job);
        });
        if (controller.signal.aborted) throw cancelled();
        update({ status: "done", result, progress: { ...job.progress, done: job.progress.total, message: "Done" } });
      } catch (error) {
        const problem = controller.signal.aborted ? cancelled() : toCheckError(error);
        if (problem.code === "internal") console.error("findable: unexpected failure", error);
        update({ status: problem.code === "cancelled" ? "cancelled" : "failed", error: problem.toJSON() });
      } finally {
        clearInterval(heartbeat);
        caller.signal?.removeEventListener("abort", onHangUp);
        this.active -= 1;
      }
      await save();
      return job;
    };

    const finished = run();
    this.options.keepAlive?.(finished);
    return { id: job.id, finished, latest: () => job, detach: () => caller.signal?.removeEventListener("abort", onHangUp) };
  }

  async find(id: string): Promise<Job> {
    const [, jobId, side] = /^(r_[\w-]{22})(?:\.(a|b))?$/.exec(id.trim()) ?? [];
    const stored = jobId ? await this.options.store.get(jobId) : null;
    const job = stored && side ? oneSide(stored, side as "a" | "b") : stored;
    if (!job) {
      throw new CheckError("report_not_found", "There's no report with that ID.", "Reports are kept for about an hour. Copy the ID exactly as given, or run the check again.");
    }
    if (job.status === "running" && Date.now() - Date.parse(job.updated_at) > LOST_AFTER_MS) {
      throw new CheckError("run_lost", "That check stopped part way. The server running it was shut down.", "Run the check again.");
    }
    return job;
  }

  /** Resolves with the job as it was when asked. The run itself stops within a couple of seconds. */
  async cancel(id: string): Promise<Job> {
    const job = await this.find(id);
    if (job.status === "running") await this.options.store.requestCancel(job.id);
    return job;
  }
}

/** A comparison holds two full reports. Adding .a or .b to its ID opens one of them. */
function oneSide(job: Job, side: "a" | "b"): Job | null {
  if (job.status === "running") return job;
  if (job.result?.kind !== "comparison") return null;
  return { ...job, id: `${job.id}.${side}`, kind: "site", targets: job.targets.slice(side === "a" ? 0 : 1).slice(0, 1), result: { kind: "report", report: job.result[side] } };
}

export class MemoryJobStore implements JobStore {
  private readonly jobs = new Map<string, { job: Job; expires: number }>();
  private readonly cancels = new Set<string>();

  constructor(private readonly limit = 200) {}

  get(id: string): Promise<Job | null> {
    const entry = this.jobs.get(id);
    return Promise.resolve(entry && entry.expires > Date.now() ? entry.job : null);
  }

  put(job: Job): Promise<void> {
    this.jobs.delete(job.id);
    this.jobs.set(job.id, { job, expires: Date.now() + KEEP_SECONDS * 1000 });
    for (const id of this.jobs.keys()) {
      if (this.jobs.size <= this.limit) break;
      this.jobs.delete(id);
    }
    return Promise.resolve();
  }

  requestCancel(key: string): Promise<void> {
    if (this.cancels.size >= 1_000) this.cancels.clear();
    this.cancels.add(key);
    return Promise.resolve();
  }

  cancelRequested(key: string): Promise<boolean> {
    return Promise.resolve(this.cancels.has(key));
  }
}
