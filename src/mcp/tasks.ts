import { CLIENT_CAPABILITIES_META_KEY, ProtocolError, ProtocolErrorCode, type CallToolResult, type ServerExtension } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { CheckError } from "../core/errors.js";
import { KEEP_SECONDS, type Job, type JobRunner } from "./jobs.js";
import { jobResult } from "./results.js";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

const STATUS = { running: "working", done: "completed", failed: "completed", cancelled: "cancelled" } as const;

/**
 * The official Tasks extension, on top of the same jobs the tools use.
 *
 * The tools already answer "still running, here is the id" when a check is
 * slow. For clients that speak Tasks, that answer is swapped for a task handle
 * with the same id, and the client polls by itself. Everyone else keeps the
 * plain version, so there's one job system and not two.
 */
export function tasksExtension(runner: JobRunner): ServerExtension {
  return {
    id: TASKS_EXTENSION,
    setup(ctx) {
      const params = z.looseObject({ taskId: z.string() });

      ctx.use("tools/call", async (request, requestCtx, next) => {
        const result = (await next(request, requestCtx)) as CallToolResult;
        const envelope = requestCtx.mcpReq.envelope as Record<string, { extensions?: object } | undefined> | undefined;
        const declared = envelope?.[CLIENT_CAPABILITIES_META_KEY]?.extensions ?? {};
        const name = (request.params as { name?: string } | undefined)?.name ?? "";
        const running = (result.structuredContent as { status?: string; report_id?: string } | undefined)?.status === "running";
        // Reading a report must stay a plain answer, or asking "is it done?" would start a new wait.
        if (!(TASKS_EXTENSION in declared) || !running || name === "get_report" || name === "cancel_check") return result;
        const job = await runner.find((result.structuredContent as { report_id: string }).report_id);
        return { resultType: "task", ...taskFields(job) };
      });

      ctx.setRequestHandler("tasks/get", { params }, async ({ taskId }) => {
        const job = await lookUp(runner, taskId);
        const finished = job.status === "done" || job.status === "failed";
        // A failed check is still a completed tool call whose result says what went wrong.
        return { ...taskFields(job), ...(finished && { result: { resultType: "complete", ...jobResult(job, { detail: "summary" }) } }) };
      });

      ctx.setRequestHandler("tasks/cancel", { params }, async ({ taskId }) => {
        await lookUp(runner, taskId);
        await runner.cancel(taskId);
        return {};
      });

      // These tasks never ask for input, so there's never anything to update.
      ctx.setRequestHandler("tasks/update", { params }, async ({ taskId }) => {
        await lookUp(runner, taskId);
        return {};
      });
    },
  };
}

const taskFields = (job: Job) => ({
  taskId: job.id,
  status: STATUS[job.status],
  statusMessage: job.progress.message,
  createdAt: job.created_at,
  lastUpdatedAt: job.updated_at,
  ttlMs: KEEP_SECONDS * 1000,
  pollIntervalMs: 2000,
});

async function lookUp(runner: JobRunner, id: string): Promise<Job> {
  try {
    return await runner.find(id);
  } catch (error) {
    if (error instanceof CheckError) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `${error.message} ${error.nextStep}`);
    throw error;
  }
}
