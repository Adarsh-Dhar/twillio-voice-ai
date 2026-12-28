/**
 * Credential handling. PostgreSQL stores ONLY a reference into the secret
 * manager — never raw keys, passwords, tokens or portal credentials.
 *
 * The reference format is `env:NAME` (environment variable / deployed secret)
 * or `sm://path` (external secret manager path). Resolution happens at call
 * time and is never persisted or logged.
 */

export function isValidCredentialReference(ref: string): boolean {
  return /^(env:[A-Z0-9_]+|sm:\/\/[A-Za-z0-9/_-]+)$/.test(ref);
}

/** Resolve a credential reference to its secret value. Returns null if unset. */
export async function resolveCredential(reference: string): Promise<string | null> {
  if (reference.startsWith("env:")) {
    const name = reference.slice(4);
    return process.env[name] ?? null;
  }
  if (reference.startsWith("sm://")) {
    // External secret manager lookup. Requires SECRET_MANAGER_BASE_URL and
    // SECRET_MANAGER_TOKEN in the deployment environment; the secret is
    // fetched at call time and never persisted or logged.
    const base = process.env.SECRET_MANAGER_BASE_URL;
    const token = process.env.SECRET_MANAGER_TOKEN;
    if (!base || !token) return null;
    const path = reference.slice("sm://".length);
    const res = await fetch(`${base.replace(/\/+$/, "")}/${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
      redirect: "error",
    }).catch(() => null);
    if (!res || !res.ok) return null;
    const secret = (await res.text()).trim();
    return secret || null;
  }
  return null;
}

/** Validate a reference before storing it. */
export function validateCredentialReference(reference: string): string | null {
  if (!isValidCredentialReference(reference)) {
    return "credentialReference must look like env:NAME or sm://path";
  }
  return null;
}
