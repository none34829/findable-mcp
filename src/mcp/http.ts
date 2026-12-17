import { randomUUID } from "node:crypto";
import { createMcpHandler } from "@modelcontextprotocol/server";
import ipaddr from "ipaddr.js";
import { type NetworkPolicy } from "../core/net/policy.js";
import { JobRunner, type JobStore } from "./jobs.js";
import { RateLimiter, SHARED, type CounterStore } from "./limits.js";
import { callKey, createServer } from "./server.js";

export interface HttpOptions {
  jobs: JobStore;
  counters: CounterStore;
  policy: NetworkPolicy;
  keepAlive?: (work: Promise<unknown>) => void;
  inlineMs?: number;
  /** Reads the caller's address from headers the platform sets itself. Never from ones a caller can send. */
  clientAddress: (request: Request) => string;
}

const CORS_HEADERS = {
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept, authorization, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-protocol-version, mcp-session-id",
  "access-control-max-age": "86400",
};

/** Pages that may call this server from inside a browser. Desktop and server clients send no Origin. */
const BROWSER_HOSTS = ["claude.ai", "claude.com", "chatgpt.com", "chat.openai.com", "platform.openai.com", "localhost", "127.0.0.1"];

export function createHttpHandler(options: HttpOptions): (request: Request) => Promise<Response> {
  const runner = new JobRunner({ store: options.jobs, ...(options.keepAlive && { keepAlive: options.keepAlive }) });
  const limiter = new RateLimiter(options.counters);
  const handler = createMcpHandler(
    ({ requestInfo }) =>
      createServer({
        runner,
        limiter,
        policy: options.policy,
        client: requestInfo ? clientKey(options.clientAddress(requestInfo)) : "unknown",
        inlineMs: options.inlineMs ?? 25_000,
        hangUp: requestInfo?.signal,
        session: requestInfo && sessionOf(requestInfo),
      }),
    { maxRequestBodySize: 64 * 1024, onerror: (error) => console.warn("findable: request refused:", error.message) },
  );

  return async (request) => {
    const origin = request.headers.get("origin");
    // The spec asks for this check. Here it also stops any web page from using
    // its visitors' browsers to run checks and get around the rate limit.
    if (origin && !originAllowed(origin, request)) {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "This origin isn't allowed to call the server from a browser." } }, { status: 403 });
    }
    const cors: Record<string, string> = origin ? { ...CORS_HEADERS, "access-control-allow-origin": origin, vary: "origin" } : {};
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method === "GET" && request.headers.get("accept")?.includes("text/html")) {
      return new Response(null, { status: 302, headers: { location: "/" } });
    }
    const message = await peek(request);
    if (message?.method === "notifications/cancelled") {
      const [session, id] = [sessionOf(request), message.params?.requestId];
      if (session && id !== undefined) await options.jobs.requestCancel(callKey(session, id));
    }
    const response = await handler.fetch(request);
    const headers = new Headers(response.headers);
    if (message?.method === "initialize" && response.ok) headers.set("mcp-session-id", randomUUID());
    for (const [name, value] of Object.entries(cors)) headers.set(name, value);
    headers.set("x-accel-buffering", "no");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
}

/**
 * Clients on the 2025 protocol cancel with a separate request, and a server
 * that keeps no state can't tell which call it's about. So they get a random
 * session ID, used for nothing except matching a cancel to its call. The 2026
 * protocol doesn't need it: there, hanging up is the cancel.
 */
const sessionOf = (request: Request) => /^[\w-]{36}$/.exec(request.headers.get("mcp-session-id") ?? "")?.[0];

interface Peeked {
  method?: unknown;
  params?: { requestId?: string | number };
}

async function peek(request: Request): Promise<Peeked | null> {
  // Only messages this small can be the two we care about. The SDK reads and limits the rest.
  if (request.method !== "POST" || !(Number(request.headers.get("content-length") ?? 0) <= 4_096)) return null;
  try {
    return (await request.clone().json()) as Peeked | null;
  } catch {
    return null;
  }
}

function originAllowed(origin: string, request: Request): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return false;
  }
  return host === new URL(request.url).hostname || BROWSER_HOSTS.includes(host);
}

/**
 * Where Anthropic's connectors call from, as published at
 * https://platform.claude.com/docs/en/api/ip-addresses. Every claude.ai user
 * shares these, so counting them as one person would lock people out because
 * of each other. ChatGPT calls from hundreds of addresses and doesn't need this.
 */
const ANTHROPIC = ["160.79.104.0/21", "153.61.208.0/20"].map((range) => ipaddr.IPv4.parseCIDR(range));

/** One home connection often owns a whole IPv6 /64, so count it as one client. */
export function clientKey(address: string): string {
  if (!ipaddr.isValid(address)) return "unknown";
  const parsed = ipaddr.process(address);
  if (parsed.kind() === "ipv4" && ANTHROPIC.some((range) => (parsed as ipaddr.IPv4).match(range))) return `${SHARED}anthropic`;
  return parsed.kind() === "ipv6" ? (parsed as ipaddr.IPv6).parts.slice(0, 4).map((part) => part.toString(16)).join(":") : parsed.toString();
}
