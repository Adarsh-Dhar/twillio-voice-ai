import type { Citation } from "./claimToolExecutor";

/** Dedupes and bounds citations attached to a copilot answer. */
export function buildCitations(citations: Citation[], limit = 12): Citation[] {
  const seen = new Set<string>();
  const out: Citation[] = [];
  for (const c of citations) {
    const key = `${c.type}:${c.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}
