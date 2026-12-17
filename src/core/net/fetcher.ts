import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import type { LookupFunction, Socket } from "node:net";
import type { Readable } from "node:stream";
import zlib from "node:zlib";
import { CheckError, cancelled } from "../errors.js";
import { USER_AGENT } from "../version.js";
import { addressAllowed, assertUrlAllowed, blockedAddress, isLoopbackHost, type NetworkPolicy } from "./policy.js";

export type Resolver = (hostname: string) => Promise<{ address: string; family: number }[]>;

export interface FetchOptions {
  method?: "GET" | "HEAD";
  accept?: string;
  /** Limit on the decoded body. Reading stops there and the result is marked truncated. */
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  signal?: AbortSignal | undefined;
  /** Called before each redirect is followed. Throw to stop. Used to apply the next host's robots.txt. */
  beforeRedirect?: (next: URL) => Promise<void> | void;
}

export interface Redirect {
  from: string;
  to: string;
  status: number;
}

export interface FetchedResource {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  headers: Readonly<Record<string, string>>;
  body: Buffer;
  truncated: boolean;
  redirects: Redirect[];
  ms: number;
}

const DEFAULTS = { maxBytes: 2_000_000, timeoutMs: 10_000, maxRedirects: 5 };
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const systemResolver: Resolver = (hostname) => dns.promises.lookup(hostname, { all: true, order: "verbatim" });

/**
 * The only way this project opens a network connection.
 *
 * The important property: the address that was checked is the address that is
 * connected to. The check runs inside the socket's own DNS lookup, so there is
 * no gap between "we looked it up" and "we connected" for a hostile DNS server
 * to use. Redirects are followed by hand so every hop gets the same checks.
 */
export class SafeFetcher {
  readonly policy: NetworkPolicy;
  private readonly resolver: Resolver;
  private readonly agents: { http: http.Agent; https: https.Agent };

  constructor(policy: NetworkPolicy, resolver: Resolver = systemResolver) {
    this.policy = policy;
    this.resolver = resolver;
    const options = { keepAlive: true, maxSockets: 6, maxFreeSockets: 6 };
    this.agents = { http: new http.Agent(options), https: new https.Agent(options) };
  }

  close(): void {
    this.agents.http.destroy();
    this.agents.https.destroy();
  }

  async fetch(target: string | URL, options: FetchOptions = {}): Promise<FetchedResource> {
    const started = performance.now();
    const maxRedirects = options.maxRedirects ?? DEFAULTS.maxRedirects;
    const timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const requestedUrl = new URL(target).href;
    const redirects: Redirect[] = [];
    let url = new URL(target);

    try {
      for (;;) {
        // A public page must never be able to bounce us to this machine, even
        // in local mode, so loopback is only allowed when we started there.
        const policy = this.policyFor(new URL(requestedUrl));
        assertUrlAllowed(url, policy);
        const hop = await this.request(url, options, signal, policy);
        const location = REDIRECT_STATUSES.has(hop.status) ? hop.headers["location"] : undefined;
        if (!location || maxRedirects === 0) {
          return { requestedUrl, finalUrl: url.href, redirects, ms: Math.round(performance.now() - started), ...hop };
        }
        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          throw new CheckError("unreadable_response", `${url.host} sent a redirect to an address that doesn't parse.`, "Fix the Location header on that redirect, then check again.");
        }
        next.hash = "";
        redirects.push({ from: url.href, to: next.href, status: hop.status });
        if (redirects.length > maxRedirects) {
          throw new CheckError("too_many_redirects", `${new URL(requestedUrl).host} redirected more than ${maxRedirects} times.`, "Open the address in a browser and check for a redirect loop, then try the final address.");
        }
        assertUrlAllowed(next, policy);
        await options.beforeRedirect?.(next);
        url = next;
      }
    } catch (error) {
      throw explain(error, url, timeoutMs, options.signal, timeout);
    }
  }

  private policyFor(start: URL): NetworkPolicy {
    return { allowLoopback: this.policy.allowLoopback && isLoopbackHost(start.hostname) };
  }

  private request(url: URL, options: FetchOptions, signal: AbortSignal, policy: NetworkPolicy) {
    const maxBytes = options.maxBytes ?? DEFAULTS.maxBytes;
    const secure = url.protocol === "https:";
    return new Promise<Pick<FetchedResource, "status" | "headers" | "body" | "truncated">>((resolve, reject) => {
      const request = (secure ? https : http).request(
        url,
        {
          method: options.method ?? "GET",
          agent: secure ? this.agents.https : this.agents.http,
          lookup: this.guardedLookup(policy),
          signal,
          maxHeaderSize: 32_768,
          headers: {
            "user-agent": USER_AGENT,
            accept: options.accept ?? "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
            "accept-language": "en,*;q=0.5",
            "accept-encoding": "gzip, deflate, br",
          },
        },
        (response) => {
          const headers = flattenHeaders(response.headers);
          const status = response.statusCode ?? 0;
          if (options.method === "HEAD" || REDIRECT_STATUSES.has(status)) {
            response.resume();
            resolve({ status, headers, body: Buffer.alloc(0), truncated: false });
            return;
          }
          readBody(response, headers["content-encoding"], maxBytes).then(
            ({ body, truncated }) => {
              if (truncated) request.destroy();
              resolve({ status, headers, body, truncated });
            },
            reject,
          );
        },
      );
      // Second lock on the same door: whatever the lookup said, look at who
      // actually answered before sending the request.
      request.on("socket", (socket: Socket) => {
        const verify = () => {
          if (socket.remoteAddress && !addressAllowed(socket.remoteAddress, policy)) request.destroy(blockedAddress(url.hostname));
        };
        if (socket.connecting) socket.once("connect", verify);
        else verify();
      });
      request.on("error", reject);
      request.end();
    });
  }

  private guardedLookup(policy: NetworkPolicy): LookupFunction {
    return (hostname, options, callback) => {
      this.resolver(hostname).then(
        (addresses) => {
          const first = addresses[0];
          if (!first) {
            callback(Object.assign(new Error("no addresses"), { code: "ENOTFOUND" }), "", 0);
            return;
          }
          // One bad address in the answer is enough to refuse the whole host.
          if (addresses.some(({ address }) => !addressAllowed(address, policy))) {
            callback(blockedAddress(hostname), "", 0);
            return;
          }
          if (options.all) callback(null, addresses);
          else callback(null, first.address, first.family);
        },
        (error: unknown) => callback(error as NodeJS.ErrnoException, "", 0),
      );
    };
  }
}

function flattenHeaders(headers: http.IncomingHttpHeaders): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) flat[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  return flat;
}

/** Counts bytes after decompression, so a tiny zip bomb can't fill memory. */
async function readBody(response: http.IncomingMessage, encoding: string | undefined, maxBytes: number) {
  let stream: Readable = response;
  const decoder = decoderFor(encoding);
  if (decoder) {
    response.on("error", (error) => decoder.destroy(error));
    stream = response.pipe(decoder);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    const room = maxBytes - size;
    if (chunk.length > room) {
      chunks.push(chunk.subarray(0, room));
      truncated = true;
      break;
    }
    chunks.push(chunk);
    size += chunk.length;
  }
  return { body: Buffer.concat(chunks), truncated };
}

function decoderFor(encoding: string | undefined) {
  switch (encoding?.trim().toLowerCase()) {
    case "gzip":
    case "x-gzip":
      return zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH });
    case "deflate":
      return zlib.createInflate({ finishFlush: zlib.constants.Z_SYNC_FLUSH });
    case "br":
      return zlib.createBrotliDecompress();
    default:
      return null;
  }
}

function explain(error: unknown, url: URL, timeoutMs: number, caller: AbortSignal | undefined, timeout: AbortSignal): CheckError {
  if (error instanceof CheckError) return error;
  if (caller?.aborted) return cancelled();
  const host = url.host;
  if (timeout.aborted) {
    return new CheckError("timeout", `${host} didn't finish answering within ${Math.round(timeoutMs / 1000)} seconds.`, "Check the site is up, then try again. If it's always this slow, that is worth fixing first.");
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? "";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ENODATA") {
    return new CheckError("dns_failed", `${host} has no working DNS record.`, "Check the spelling. If the domain is new, DNS may not have spread yet.");
  }
  if (/^(CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_(VERIFY|GET)|ERR_TLS|ERR_SSL|EPROTO)/.test(code)) {
    return new CheckError("tls_failed", `${host} has an HTTPS certificate problem (${code}).`, "Fix the certificate first. Browsers and crawlers will refuse the site too.");
  }
  if (code.startsWith("Z_") || code.startsWith("ERR_BROTLI") || code.startsWith("ERR_ZLIB") || code.startsWith("HPE_")) {
    return new CheckError("unreadable_response", `${host} sent a response that couldn't be decoded (${code}).`, "Check the server's compression and headers, then try again.");
  }
  return new CheckError("connection_failed", `Couldn't connect to ${host}${code ? ` (${code})` : ""}.`, "Open the address in a browser. If it loads there, the site may be blocking automated tools.");
}

/** Decodes a body using the charset the server or the page declares. */
export function decodeText(resource: Pick<FetchedResource, "body" | "headers">): string {
  const fromHeader = /charset\s*=\s*"?([\w-]+)/i.exec(resource.headers["content-type"] ?? "")?.[1];
  const head = resource.body.subarray(0, 1024).toString("latin1");
  const fromPage = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  try {
    // A tag we could read as single bytes can't be in a UTF-16 file, whatever
    // it claims. Browsers treat that as UTF-8, and so does this. Old pages made
    // with "charset=unicode" depend on it.
    const declared = fromHeader ?? (fromPage && new TextDecoder(fromPage).encoding.startsWith("utf-16") ? "utf-8" : fromPage);
    return new TextDecoder(declared ?? "utf-8").decode(resource.body);
  } catch {
    return new TextDecoder("utf-8").decode(resource.body);
  }
}
