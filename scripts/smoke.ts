import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { ToolResult } from "../src/mcp/results.js";

/**
 * Checks a running server from the outside, the way a real client would.
 *   npx tsx scripts/smoke.ts https://findable-mcp.vercel.app/mcp
 */
const endpoint = process.argv[2] ?? "https://findable-mcp.vercel.app/mcp";
const target = process.argv[3] ?? "https://forgeandfeed.com";
let failures = 0;

const data = (result: unknown) => (result as { structuredContent?: ToolResult }).structuredContent;
const words = (result: unknown) => (result as { content: { text?: string }[] }).content[0]?.text ?? "";

async function step(name: string, run: () => Promise<string>) {
  const started = performance.now();
  try {
    console.log(`ok    ${name}: ${await run()} (${((performance.now() - started) / 1000).toFixed(1)} s)`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL  ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

for (const mode of ["auto", "legacy"] as const) {
  console.log(`\n${endpoint} as a ${mode === "auto" ? "2026-07-28" : "2025"} client`);
  const client = new Client({ name: "findable-smoke", version: "1.0.0" }, { versionNegotiation: { mode } });
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint)));

  await step("lists tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.length === 5, `expected 5 tools, got ${tools.length}`);
    return tools.map(({ name }) => name).join(", ");
  });

  let reportId = "";
  await step("check_site with progress", async () => {
    let updates = 0;
    const result = await client.callTool({ name: "check_site", arguments: { url: target, max_pages: 5 } }, { onprogress: () => (updates += 1) });
    const answer = data(result);
    expect(answer?.status === "done", words(result));
    expect(updates > 0, "no progress arrived");
    reportId = answer.report_id;
    return `score ${answer.report?.score}, ${answer.report?.findings.length} findings, ${updates} progress updates`;
  });

  await step("get_report from another request", async () => {
    const result = await client.callTool({ name: "get_report", arguments: { report_id: reportId, detail: "full" } });
    expect(data(result)?.status === "done", words(result));
    return `${words(result).length} characters of detail`;
  });

  await step("refuses a metadata address", async () => {
    const result = await client.callTool({ name: "check_page", arguments: { url: "http://169.254.169.254/latest/meta-data/" } });
    expect(result.isError && words(result).includes("blocked_address"), words(result));
    return words(result).split("\n")[0] ?? "";
  });

  await step("cancel stops the call", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 700);
    const outcome = await client.callTool({ name: "check_site", arguments: { url: target, max_pages: 25 } }, { signal: controller.signal }).then(
      () => "finished anyway",
      () => "stopped",
    );
    expect(outcome === "stopped", outcome);
    return outcome;
  });

  await step("report card resource", async () => {
    const { contents } = await client.readResource({ uri: "ui://findable/report-card.html" });
    const [content] = contents as { mimeType?: string; text?: string }[];
    expect(content?.mimeType === "text/html;profile=mcp-app" && content.text?.includes('id="root"'), "unexpected content");
    return `${Math.round((content.text?.length ?? 0) / 1024)} kB`;
  });

  await client.close();
}

console.log(failures === 0 ? "\nAll good" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
