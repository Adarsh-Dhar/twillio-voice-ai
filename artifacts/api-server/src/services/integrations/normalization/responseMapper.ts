/** Normalize adapter responses into safe, bounded shapes for storage. */

export function normalizeResponse(raw: unknown): Record<string, unknown> {
  if (raw == null) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    // Strip anything that looks like a credential before persisting.
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (/password|secret|token|api[_-]?key|authorization|credential/i.test(k)) continue;
      out[k] = typeof v === "string" && v.length > 2000 ? v.slice(0, 2000) : v;
    }
    return out;
  }
  return { value: typeof raw === "string" ? raw.slice(0, 2000) : raw };
}
