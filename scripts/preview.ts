import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { build } from "esbuild";
import { createHttpHandler } from "../src/mcp/http.js";
import { MemoryJobStore } from "../src/mcp/jobs.js";
import { MemoryCounters } from "../src/mcp/limits.js";

/**
 * Shows the report card outside Claude and ChatGPT.
 *   npm run preview
 *   http://localhost:3344/?url=https://example.com
 *   http://localhost:3344/?tool=compare_sites&url_a=example.com&url_b=example.org&theme=dark
 *
 * Set MCP_URL to show the card from a deployed server instead of this code.
 */
const port = Number(process.env.PORT ?? 3344);
const mcp = toNodeHandler({
  fetch: createHttpHandler({ jobs: new MemoryJobStore(), counters: new MemoryCounters(), policy: { allowLoopback: true }, clientAddress: () => "127.0.0.1", inlineMs: Number(process.env.INLINE_MS ?? 25_000) }),
});
const here = (file: string) => new URL(`preview/${file}`, import.meta.url);

async function forward(request: IncomingMessage, response: ServerResponse, to: string): Promise<void> {
  const { host: _host, origin: _origin, connection: _connection, ...headers } = request.headers;
  const answer = await fetch(to, { method: request.method ?? "GET", headers: headers as Record<string, string>, ...(request.method === "POST" && { body: Readable.toWeb(request) as ReadableStream, duplex: "half" }) });
  response.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/json" });
  if (answer.body) Readable.fromWeb(answer.body as never).pipe(response);
  else response.end();
}

createServer((request, response) => {
  void (async () => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    if (pathname === "/mcp") return process.env.MCP_URL ? forward(request, response, process.env.MCP_URL) : mcp(request, response);
    if (pathname === "/host.js") {
      const { outputFiles } = await build({ entryPoints: [new URL(here("host.ts")).pathname.replace(/^\/([A-Z]:)/i, "$1")], bundle: true, format: "esm", target: "es2022", write: false });
      return response.writeHead(200, { "content-type": "text/javascript" }).end(outputFiles[0]?.text);
    }
    return response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(await readFile(here("index.html")));
  })();
}).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}/?url=https://example.com`));
