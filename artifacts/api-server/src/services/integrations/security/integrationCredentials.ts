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
    // External secret manager lookup would go here; until configured, treat
    // as unavailable rather than guessing.
    return null;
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
