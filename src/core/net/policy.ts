import { CheckError } from "../errors.js";
import { isIpLiteral, isLoopbackAddress, isPublicAddress } from "./address.js";

export interface NetworkPolicy {
  /**
   * Lets the local command line tool check a dev server on this machine.
   * Loopback only: LAN and cloud metadata addresses stay refused. The hosted
   * server never sets this, and nothing in a request can turn it on.
   */
  readonly allowLoopback: boolean;
}

export const HOSTED_POLICY: NetworkPolicy = Object.freeze({ allowLoopback: false });

const INTERNAL_SUFFIXES = [".localhost", ".local", ".internal", ".intranet", ".lan", ".home", ".corp", ".home.arpa"];

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "localhost" || host.endsWith(".localhost") || isLoopbackAddress(host);
}

export function addressAllowed(address: string, policy: NetworkPolicy): boolean {
  return isPublicAddress(address) || (policy.allowLoopback && isLoopbackAddress(address));
}

/** Turns what a person typed into a URL we are willing to look at. */
export function parseTarget(input: string, policy: NetworkPolicy): URL {
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) {
    throw new CheckError("invalid_url", "That isn't a usable web address.", "Give a full address such as https://example.com.");
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[^/:]+:\d+(\/|$)/.test(trimmed);
  const bareHost = trimmed.replace(/[/:?#].*$/, "");
  const scheme = policy.allowLoopback && isLoopbackHost(bareHost) ? "http" : "https";
  let url: URL;
  try {
    url = new URL(hasScheme ? trimmed : `${scheme}://${trimmed}`);
  } catch {
    throw new CheckError("invalid_url", "That isn't a usable web address.", "Give a full address such as https://example.com.");
  }
  assertUrlAllowed(url, policy);
  url.hash = "";
  return url;
}

/**
 * Checks everything that can be known from the URL alone. Runs on the first URL
 * and again on every redirect. The DNS answer is checked separately, at connect time.
 */
export function assertUrlAllowed(url: URL, policy: NetworkPolicy): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new CheckError("invalid_url", `Only http and https addresses can be checked, not ${url.protocol.slice(0, 20)}`, "Use the site's https:// address.");
  }
  if (url.username || url.password) {
    throw new CheckError("invalid_url", "Addresses with a username or password in them aren't accepted.", "Remove the part before the @ sign. Pages behind a login can't be checked.");
  }

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const loopback = isLoopbackHost(host);
  if (loopback && policy.allowLoopback) return;

  const internalName =
    loopback || (!isIpLiteral(host) && (!host.includes(".") || INTERNAL_SUFFIXES.some((suffix) => host.endsWith(suffix))));
  if (internalName || (isIpLiteral(host) && !isPublicAddress(host))) throw blockedAddress(host);

  if (url.port !== "") {
    throw new CheckError("blocked_address", "Only the standard web ports (80 and 443) can be checked.", "Use the site's public address without a port number.");
  }
}

export function blockedAddress(host: string): CheckError {
  return new CheckError(
    "blocked_address",
    `${host.slice(0, 120)} is a private or internal address, so it wasn't opened.`,
    "Use a public address. To check a site on your own machine, run the command line version with --allow-local (see the README).",
  );
}
