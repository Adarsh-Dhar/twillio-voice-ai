import type { InsurerAdapter } from "./insurerAdapter";
import { ManualAdapter } from "./adapters/manualAdapter";
import { VoiceAdapter } from "./adapters/voiceAdapter";
import { ApiAdapter } from "./adapters/apiAdapter";
import { EdiAdapter } from "./adapters/ediAdapter";
import { SftpAdapter } from "./adapters/sftpAdapter";

/**
 * Adapter registry. Every insurer integration resolves through here so the
 * rest of the system sees one InsurerAdapter contract regardless of channel.
 */

export type AdapterFactory = (insurerId: string, ctx: {
  configuration: Record<string, unknown> | null;
  credentialReference: string | null;
}) => InsurerAdapter;

const FACTORIES: Record<string, AdapterFactory> = {
  manual: (id) => new ManualAdapter(id),
  voice: (id) => new VoiceAdapter(id),
  api: (id, ctx) => new ApiAdapter(id, ctx.configuration, ctx.credentialReference),
  edi: (id) => new EdiAdapter(id),
  sftp: (id) => new SftpAdapter(id),
};

export function adapterKeys(): string[] {
  return Object.keys(FACTORIES);
}

export function createAdapter(
  adapterKey: string,
  insurerId: string,
  ctx: { configuration?: Record<string, unknown> | null; credentialReference?: string | null } = {},
): InsurerAdapter | null {
  const factory = FACTORIES[adapterKey];
  if (!factory) return null;
  return factory(insurerId, {
    configuration: ctx.configuration ?? null,
    credentialReference: ctx.credentialReference ?? null,
  });
}
