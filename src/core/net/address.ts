import ipaddr from "ipaddr.js";

/**
 * Allow-list, not block-list: an address is fetchable only when it is ordinary
 * public unicast. Anything new or odd is refused by default.
 */
export function isPublicAddress(address: string): boolean {
  const parsed = parse(address);
  if (!parsed) return false;
  if (parsed.kind() === "ipv4") return parsed.range() === "unicast";

  const v6 = parsed as ipaddr.IPv6;
  // Only 2000::/3 is assigned for the public internet.
  const firstGroup = v6.parts[0] ?? 0;
  if ((firstGroup & 0xe000) !== 0x2000) return false;
  // ipaddr.js labels Teredo, 6to4, documentation, benchmarking and the rest by
  // name. Tunnels can carry a private IPv4 address inside, so they stay refused.
  return v6.range() === "unicast";
}

export function isLoopbackAddress(address: string): boolean {
  return parse(address)?.range() === "loopback";
}

function parse(address: string): ipaddr.IPv4 | ipaddr.IPv6 | null {
  const bare = address.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!ipaddr.isValid(bare)) return null;
  // ::ffff:10.0.0.1 is 10.0.0.1 in a coat. process() unwraps it.
  return ipaddr.process(bare);
}

export function isIpLiteral(hostname: string): boolean {
  return ipaddr.isValid(hostname.replace(/^\[|\]$/g, ""));
}
