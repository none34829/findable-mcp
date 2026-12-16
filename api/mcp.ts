import { waitUntil } from "@vercel/functions";
import { HOSTED_POLICY } from "../src/core/net/policy.js";
import { createHttpHandler } from "../src/mcp/http.js";
import { VercelCounters, VercelJobStore } from "../src/mcp/vercel-store.js";

const handle = createHttpHandler({
  jobs: new VercelJobStore(),
  counters: new VercelCounters(),
  policy: HOSTED_POLICY,
  keepAlive: waitUntil,
  // Vercel overwrites this header on every request, so a caller can't fake it.
  clientAddress: (request) => request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() ?? "",
});

export default { fetch: handle };
