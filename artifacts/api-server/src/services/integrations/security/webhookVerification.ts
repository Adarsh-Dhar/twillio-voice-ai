import { createHmac, timingSafeEqual } from "crypto";

/**
 * Webhook signature verification. Each integration stores its webhook secret
 * by reference; the raw secret is resolved at verification time and never
 * stored in PostgreSQL.
 */

export function computeSignature(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function verifySignature(payload: string, signature: string, secret: string): boolean {
  const expected = computeSignature(payload, secret);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}
