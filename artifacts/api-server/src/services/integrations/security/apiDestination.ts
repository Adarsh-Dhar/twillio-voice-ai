import { lookup } from "node:dns/promises";

/**
 * SSRF guard for the generic insurer API adapter.
 *
 * `baseUrl` comes from integration configuration, so it is untrusted input.
 * Before any outbound request we require:
 *   - an explicit https:// URL with no embedded credentials and no custom port
 *   - an exact hostname match against INSURER_API_ALLOWED_HOSTS
 *   - DNS resolution that does not point at loopback, private, link-local,
 *     multicast or otherwise non-public addresses
 *   - a relative endpoint path (no scheme, no protocol-relative URL)
 *
 * NOTE: hostname checks cannot fully prevent DNS rebinding — deployments
 * should additionally restrict egress at the network layer.
 */

export const MAX_API_RESPONSE_BYTES = 1024 * 1024; // 1 MiB

export class DestinationError extends Error {}

function allowedHosts(): Set<string> {
  return new Set(
    (process.env.INSURER_API_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
}

function isPrivateAddress(ip: string): boolean {
  if (ip === "::1" || ip === "::" || ip === "0.0.0.0") return true;
  const v6 = ip.toLowerCase();
  if (v6.startsWith("fe80:") || v6.startsWith("fc") || v6.startsWith("fd")) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast / reserved
  );
}

/** Validate a relative API endpoint path. */
export function assertRelativeEndpoint(endpoint: string): void {
  if (
    typeof endpoint !== "string" ||
    !endpoint.startsWith("/") ||
    endpoint.startsWith("//") ||
    endpoint.includes("://") ||
    endpoint.includes("\\") ||
    endpoint.split("?")[0].split("/").includes("..")
  ) {
    throw new DestinationError("endpoint must be a relative path on the configured host");
  }
}

/**
 * Resolve and authorize a configured base URL + endpoint. Returns the exact
 * URL to request. Throws DestinationError for anything unsafe.
 */
export async function resolveAllowedApiUrl(baseUrl: string, endpoint: string): Promise<string> {
  assertRelativeEndpoint(endpoint);

  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new DestinationError("baseUrl is not a valid URL");
  }
  if (url.protocol !== "https:") {
    throw new DestinationError("insurer API baseUrl must use https");
  }
  if (url.username || url.password) {
    throw new DestinationError("insurer API baseUrl must not contain credentials");
  }
  if (url.port && url.port !== "443") {
    throw new DestinationError("insurer API baseUrl must not specify a custom port");
  }

  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new DestinationError("insurer API host is not allowed");
  }

  const allowed = allowedHosts();
  if (allowed.size === 0) {
    throw new DestinationError("no insurer API hosts are allowlisted (INSURER_API_ALLOWED_HOSTS)");
  }
  if (!allowed.has(host)) {
    throw new DestinationError(`insurer API host is not allowlisted: ${host}`);
  }

  // Reject destinations that resolve to non-public addresses.
  const resolved = await lookup(host).catch(() => null);
  if (!resolved || isPrivateAddress(resolved.address)) {
    throw new DestinationError(`insurer API host resolves to a disallowed address: ${host}`);
  }

  // Preserve any base path (e.g. https://host/api/v1) like the previous
  // string-concatenation behaviour, but on the validated origin only.
  const prefix = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return `${url.origin}${prefix}${endpoint}`;
}
