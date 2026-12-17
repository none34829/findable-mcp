import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { CheckError } from "./core/errors.js";

const answers = (url: string) =>
  fetch(url, { signal: AbortSignal.timeout(2_000), redirect: "manual" }).then(
    () => true,
    () => false,
  );

/**
 * Starts a site, waits until it answers, runs the check, then stops exactly
 * the process it started. The skill used to leave stopping to the model, which
 * reached for "kill everything called node". Not on someone else's computer.
 */
export async function withServer<T>(command: string, url: string, run: () => Promise<T>, patienceMs = 60_000): Promise<T> {
  if (await answers(url)) {
    throw new CheckError("busy", `Something already answers at ${url}, so this might check the wrong site.`, "If that's your site, leave out --start. Otherwise use a different port.");
  }
  // Its own process group on Unix, so a shell's children stop with it.
  const server = spawn(command, { shell: true, stdio: ["ignore", "ignore", "pipe"], detached: process.platform !== "win32" });
  let complaint = "";
  server.stderr.on("data", (chunk: Buffer) => (complaint = (complaint + chunk.toString()).slice(-600)));
  const stopOnExit = () => stop(server);
  process.once("exit", stopOnExit);
  try {
    const deadline = Date.now() + patienceMs;
    while (!(await answers(url))) {
      if (server.exitCode !== null || Date.now() > deadline) {
        const why = server.exitCode !== null ? `The command stopped with exit code ${server.exitCode}.` : `Nothing answered at ${url} within ${patienceMs / 1000} seconds.`;
        throw new CheckError("connection_failed", `The site didn't start. ${why}`, complaint.trim() ? `It said: ${complaint.trim()}` : "Run the command by itself to see what it prints.");
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return await run();
  } finally {
    process.removeListener("exit", stopOnExit);
    stop(server);
  }
}

function stop({ pid, exitCode }: ChildProcess): void {
  if (pid === undefined || exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
  else {
    try {
      process.kill(-pid);
    } catch {
      // Already gone.
    }
  }
}
