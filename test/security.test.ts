import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { isPublicAddress } from "../src/core/net/address.js";
import { SafeFetcher, type Resolver } from "../src/core/net/fetcher.js";
import { HOSTED_POLICY, parseTarget } from "../src/core/net/policy.js";
import { USER_AGENT } from "../src/core/version.js";
import { LOCAL, serve } from "./helpers.js";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function fetcher(policy = HOSTED_POLICY, resolver?: Resolver) {
  const instance = new SafeFetcher(policy, resolver);
  cleanups.push(() => instance.close());
  return instance;
}

async function server(...args: Parameters<typeof serve>) {
  const instance = await serve(...args);
  cleanups.push(instance.close);
  return instance;
}

describe("addresses", () => {
  it.each([
    ["loopback", "127.0.0.1"],
    ["loopback range", "127.8.9.1"],
    ["this network", "0.0.0.0"],
    ["private 10/8", "10.0.0.5"],
    ["private 172.16/12", "172.31.255.1"],
    ["private 192.168/16", "192.168.1.1"],
    ["cloud metadata", "169.254.169.254"],
    ["carrier NAT", "100.64.0.1"],
    ["Alibaba metadata", "100.100.100.200"],
    ["IETF protocol block", "192.0.0.192"],
    ["documentation", "203.0.113.9"],
    ["benchmarking", "198.18.0.1"],
    ["multicast", "224.0.0.1"],
    ["reserved", "240.0.0.1"],
    ["broadcast", "255.255.255.255"],
    ["IPv6 loopback", "::1"],
    ["IPv6 unspecified", "::"],
    ["IPv6 unique local", "fd00:ec2::254"],
    ["IPv6 link local", "fe80::1"],
    ["IPv6 link local with zone", "fe80::1%eth0"],
    ["IPv6 multicast", "ff02::1"],
    ["IPv4 mapped private", "::ffff:10.0.0.1"],
    ["IPv4 mapped metadata, hex", "::ffff:a9fe:a9fe"],
    ["NAT64 wrapped metadata", "64:ff9b::a9fe:a9fe"],
    ["6to4 wrapped private", "2002:0a00:0001::1"],
    ["Teredo", "2001:0:4136:e378:8000:63bf:3fff:fdd2"],
    ["IPv6 documentation", "2001:db8::1"],
    ["not an address", "example.com"],
  ])("refuses %s (%s)", (_label, address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(["1.1.1.1", "93.184.215.14", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("allows public %s", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe("URLs", () => {
  it.each([
    "http://localhost/",
    "http://LOCALHOST./",
    "http://foo.localhost/",
    "http://127.0.0.1/",
    "http://2130706433/",
    "http://0x7f.1/",
    "http://0177.0.0.1/",
    "http://[::1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://169.254.169.254/latest/meta-data/",
    "http://metadata.google.internal/",
    "http://printer.local/",
    "http://intranet/",
    "https://example.com:22/",
    "https://example.com:8443/",
  ])("refuses %s before any lookup", (url) => {
    expect(() => parseTarget(url, HOSTED_POLICY)).toThrow(expect.objectContaining({ code: "blocked_address" }));
  });

  it.each(["ftp://example.com/", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "gopher://example.com/", "https://user:pass@example.com/", "", "   ", "https://"])(
    "refuses %j as invalid",
    (url) => {
      expect(() => parseTarget(url, HOSTED_POLICY)).toThrow(expect.objectContaining({ code: "invalid_url" }));
    },
  );

  it("adds https to a bare domain and drops the fragment", () => {
    expect(parseTarget("example.com/a?b=1#c", HOSTED_POLICY).href).toBe("https://example.com/a?b=1");
  });

  it("accepts loopback with a port only in local mode", () => {
    expect(parseTarget("localhost:3000", LOCAL).href).toBe("http://localhost:3000/");
    expect(() => parseTarget("http://192.168.1.1/", LOCAL)).toThrow(expect.objectContaining({ code: "blocked_address" }));
    expect(() => parseTarget("http://169.254.169.254/", LOCAL)).toThrow(expect.objectContaining({ code: "blocked_address" }));
  });
});

describe("connections", () => {
  it("refuses a public name that resolves to a private address", async () => {
    const target = await server((_, response) => response.end("secret"));
    const resolver: Resolver = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
    await expect(fetcher(HOSTED_POLICY, resolver).fetch(`http://rebind.example.com/`)).rejects.toMatchObject({ code: "blocked_address" });
    expect(target.hits).toEqual([]);
  });

  it("refuses a name when only one of its addresses is private", async () => {
    const resolver: Resolver = () =>
      Promise.resolve([
        { address: "93.184.215.14", family: 4 },
        { address: "10.0.0.1", family: 4 },
      ]);
    await expect(fetcher(HOSTED_POLICY, resolver).fetch("http://mixed.example.com/")).rejects.toMatchObject({ code: "blocked_address" });
  });

  it("looks a name up once, so the checked address is the one it connects to (DNS rebinding)", async () => {
    let calls = 0;
    const resolver: Resolver = () => {
      calls += 1;
      return Promise.resolve([{ address: calls === 1 ? "93.184.215.14" : "127.0.0.1", family: 4 }]);
    };
    // A checker that looks up, approves, and then lets the socket look up again
    // would land on 127.0.0.1 here. Port 80 at the public address may or may not
    // answer, which doesn't matter: a second lookup is the hole.
    await fetcher(HOSTED_POLICY, resolver).fetch("http://flip.example.com/", { timeoutMs: 400 }).catch(() => undefined);
    expect(calls).toBe(1);
  });

  it("looks at who answered before sending anything, even if every earlier check was wrong", async () => {
    const target = await server((_, response) => response.end("secret"));
    const inner = fetcher(HOSTED_POLICY) as unknown as { request: (url: URL, options: object, signal: AbortSignal, policy: typeof HOSTED_POLICY) => Promise<unknown> };
    await expect(inner.request(new URL(target.origin), {}, AbortSignal.timeout(2_000), HOSTED_POLICY)).rejects.toMatchObject({ code: "blocked_address" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(target.hits).toEqual([]);
  });

  it.each(["http://169.254.169.254/latest/meta-data/", "http://10.0.0.1/", "http://[fd00:ec2::254]/", "file:///etc/passwd", "http://metadata.google.internal/"])(
    "re-checks every redirect: %s",
    async (location) => {
      const target = await server((_, response) => response.writeHead(302, { location }).end());
      await expect(fetcher(LOCAL).fetch(target.origin)).rejects.toMatchObject({ code: location.startsWith("file") ? "invalid_url" : "blocked_address" });
    },
  );

  it("won't follow a public page to this machine, even in local mode", async () => {
    const instance = fetcher(LOCAL, () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]));
    await expect(instance.fetch("http://public.example.com/")).rejects.toMatchObject({ code: "blocked_address" });
  });

  it("stops redirect loops", async () => {
    const target = await server((_, response) => response.writeHead(302, { location: "/again" }).end());
    await expect(fetcher(LOCAL).fetch(target.origin)).rejects.toMatchObject({ code: "too_many_redirects" });
    expect(target.hits.length).toBe(6);
  });
});

describe("limits", () => {
  it("cuts off a large body", async () => {
    const target = await server((_, response) => response.end(Buffer.alloc(500_000, "a")));
    const result = await fetcher(LOCAL).fetch(target.origin, { maxBytes: 10_000 });
    expect(result).toMatchObject({ truncated: true });
    expect(result.body.length).toBe(10_000);
  });

  it("cuts off a zip bomb by its unpacked size", async () => {
    const bomb = zlib.gzipSync(Buffer.alloc(50_000_000));
    expect(bomb.length).toBeLessThan(60_000);
    const target = await server((_, response) => response.writeHead(200, { "content-encoding": "gzip" }).end(bomb));
    const result = await fetcher(LOCAL).fetch(target.origin, { maxBytes: 100_000 });
    expect(result.truncated).toBe(true);
    expect(result.body.length).toBe(100_000);
  });

  it("times out on a server that drips forever", async () => {
    const target = await server((_, response) => {
      response.writeHead(200);
      const timer = setInterval(() => response.write("x"), 20);
      response.on("close", () => clearInterval(timer));
    });
    await expect(fetcher(LOCAL).fetch(target.origin, { timeoutMs: 200 })).rejects.toMatchObject({ code: "timeout" });
  });

  it("stops when the caller cancels", async () => {
    const target = await server(() => undefined);
    const controller = new AbortController();
    const pending = fetcher(LOCAL).fetch(target.origin, { signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  });

  it("says who it is, with no personal details", async () => {
    let agent: string | undefined;
    const target = await server((request, response) => {
      agent = request.headers["user-agent"];
      response.end("ok");
    });
    await fetcher(LOCAL).fetch(target.origin);
    expect(agent).toBe(USER_AGENT);
    expect(agent).toContain("FindableSiteCheck");
    expect(agent).not.toContain("@");
  });

  it("explains a refused connection", async () => {
    const target = await serve((_, response) => response.end());
    await target.close();
    await expect(fetcher(LOCAL).fetch(target.origin)).rejects.toMatchObject({ code: "connection_failed", nextStep: expect.stringContaining("browser") as string });
  });
});
