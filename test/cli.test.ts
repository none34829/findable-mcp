import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { serve } from "./helpers.js";

/** Runs the bundled file that ships with the skill, not the source. */
const BUNDLE = "plugin/skills/findable/scripts/findable.mjs";
const run = promisify(execFile);
const findable = (...args: string[]) => run(process.execPath, [BUNDLE, ...args]).catch((error: unknown) => error as { code: number; stdout: string; stderr: string });

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const answers = (url: string) => fetch(url).then(() => true, () => false);

describe("command line", () => {
  it("starts a site, checks it, writes the report and stops what it started", async () => {
    const folder = await mkdtemp(join(tmpdir(), "findable-cli-"));
    const port = await freePort();
    await writeFile(join(folder, "site.cjs"), `require("http").createServer((q, r) => r.setHeader("content-type", "text/html").end("<html><head><title>Hi there</title></head><body><h1>Hi</h1></body></html>")).listen(${port}, "127.0.0.1")`);
    const report = join(folder, "report.json");
    const result = await findable("check", `http://localhost:${port}`, "--start", `node "${join(folder, "site.cjs")}"`, "--json", report);
    expect(result.stdout).toContain("/100");
    expect((JSON.parse(await readFile(report, "utf8")) as { findings: unknown[] }).findings.length).toBeGreaterThan(0);
    expect(await answers(`http://localhost:${port}`)).toBe(false);
  });

  it("won't check whatever happens to be on that port already", async () => {
    const other = await serve((_, response) => response.end("someone else's site"));
    const result = await findable("check", other.origin, "--start", "node --version");
    expect(result.stderr).toContain("Something already answers");
    expect(await answers(other.origin)).toBe(true);
    await other.close();
  });

  it("says why a site didn't start", async () => {
    const result = await findable("check", `http://localhost:${await freePort()}`, "--start", `node -e "console.error('no such config'); process.exit(3)"`);
    expect(result).toMatchObject({ code: 1 });
    expect(result.stderr).toContain("exit code 3");
    expect(result.stderr).toContain("no such config");
  });

  it("refuses local addresses unless told otherwise", async () => {
    const result = await findable("check", "http://localhost:9");
    expect(result.stderr).toContain("What to try:");
  });
});
