/** Validation for the insurer contact email field (shared by POST and PUT /contacts). */

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** undefined = leave unchanged, null / "" = clear, string = must look like one email address. */
export function parseContactEmail(v: unknown): Parsed<string | null | undefined> {
  if (v === undefined) return { ok: true, value: undefined };
  if (v === null || (typeof v === "string" && v.trim() === "")) return { ok: true, value: null };
  if (typeof v !== "string") return { ok: false, error: "contactEmail must be a string" };
  const email = v.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) return { ok: false, error: "contactEmail is not a valid email address" };
  return { ok: true, value: email };
}
