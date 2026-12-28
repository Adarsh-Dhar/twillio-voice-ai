import type { InsurerAdapter, AdapterCapabilities, DocumentSubmissionRequest } from "../insurerAdapter";
import { ALL_CAPABILITIES_OFF, unsupported } from "../insurerAdapter";
import { resolveCredential } from "../security/integrationCredentials";
import {
  MAX_API_RESPONSE_BYTES,
  resolveAllowedApiUrl,
} from "../security/apiDestination";

/**
 * Generic authorized-API adapter. Capabilities and endpoints come from the
 * integration's non-secret `configuration`; secrets are resolved through the
 * credential store by reference only.
 */
export class ApiAdapter implements InsurerAdapter {
  readonly adapterKey = "api";
  readonly integrationType = "api" as const;
  readonly capabilities: AdapterCapabilities;

  constructor(
    readonly insurerId: string,
    private readonly configuration: Record<string, unknown> | null,
    private readonly credentialReference: string | null,
  ) {
    const caps = (configuration?.capabilities ?? {}) as Partial<AdapterCapabilities>;
    this.capabilities = { ...ALL_CAPABILITIES_OFF, ...caps };
  }

  private get baseUrl(): string | null {
    const url = this.configuration?.baseUrl;
    return typeof url === "string" && url.startsWith("https://") ? url : null;
  }

  private async authHeaders(): Promise<Record<string, string>> {
    if (!this.credentialReference) return {};
    const secret = await resolveCredential(this.credentialReference);
    if (!secret) throw new Error("Integration credential is not available in the secret store");
    return { Authorization: `Bearer ${secret}` };
  }

  private async call(endpoint: string, body?: unknown): Promise<Record<string, unknown>> {
    const baseUrl = this.baseUrl;
    if (!baseUrl) throw new Error("API adapter has no configured baseUrl");
    // SSRF guard: allowlisted host, https only, public DNS, relative path.
    const url = await resolveAllowedApiUrl(baseUrl, endpoint);
    const headers = await this.authHeaders();
    const res = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
      redirect: "manual", // never follow redirects to another host
    });
    return this.parseResponse(res);
  }

  private async parseResponse(res: Response): Promise<Record<string, unknown>> {
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`Insurer API attempted a redirect (status ${res.status}) — refused`);
    }
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > MAX_API_RESPONSE_BYTES) {
      throw new Error("Insurer API response exceeds the size limit");
    }
    const text = await res.text();
    if (text.length > MAX_API_RESPONSE_BYTES) {
      throw new Error("Insurer API response exceeds the size limit");
    }
    if (!res.ok) throw new Error(`Insurer API error ${res.status}: ${text.slice(0, 300)}`);
    try {
      const parsed: unknown = JSON.parse(text);
      return typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : { result: parsed };
    } catch {
      return { result: text };
    }
  }

  /**
   * Multipart document transfer — the only generic transfer format this
   * adapter performs. It sends the actual document bytes fetched and
   * verified by the backend (documentSync), never a bare filename.
   *
   * Requires configuration.documentUploadMode === "multipart" and a
   * configuration.documentEndpoint the partner API actually accepts.
   */
  private async callMultipart(endpoint: string, form: FormData): Promise<Record<string, unknown>> {
    const baseUrl = this.baseUrl;
    if (!baseUrl) throw new Error("API adapter has no configured baseUrl");
    const url = await resolveAllowedApiUrl(baseUrl, endpoint);
    const headers = await this.authHeaders();
    const res = await fetch(url, {
      method: "POST",
      headers, // fetch sets the multipart boundary itself
      body: form,
      signal: AbortSignal.timeout(60_000),
      redirect: "manual",
    });
    return this.parseResponse(res);
  }

  async checkEligibility(input: { claimId: string; policyNumber?: string | null }) {
    if (!this.capabilities.eligibility) return unsupported("eligibility not supported by this integration");
    const path = typeof this.configuration?.eligibilityEndpoint === "string" ? this.configuration.eligibilityEndpoint : "/eligibility";
    return { supported: true, ...(await this.call(path, { policyNumber: input.policyNumber })) };
  }

  async submitClaim(input: { claimId: string }) {
    if (!this.capabilities.claimSubmission) return unsupported("claim submission not supported by this integration");
    const path = typeof this.configuration?.submissionEndpoint === "string" ? this.configuration.submissionEndpoint : "/claims";
    return { supported: true, ...(await this.call(path, { claimId: input.claimId })) };
  }

  async getClaimStatus(externalClaimId: string) {
    if (!this.capabilities.claimStatus) return unsupported("claim status not supported by this integration");
    const tpl = typeof this.configuration?.statusEndpoint === "string" ? this.configuration.statusEndpoint : "/claims/{id}/status";
    const path = tpl.replace("{id}", encodeURIComponent(externalClaimId));
    return { supported: true, ...(await this.call(path)) };
  }

  async uploadDocument(input: DocumentSubmissionRequest) {
    if (!this.capabilities.documentUpload) return unsupported("document upload not supported by this integration");
    const path = typeof this.configuration?.documentEndpoint === "string" ? this.configuration.documentEndpoint : "/documents";
    const mode = this.configuration?.documentUploadMode;

    if (mode === "multipart") {
      const doc = input.document;
      if (!doc.content || doc.content.length === 0) {
        return { supported: false as const, reason: "document content unavailable — cannot transfer bytes" };
      }
      const form = new FormData();
      form.append("claimId", input.claimId);
      if (input.externalClaimId) form.append("externalClaimId", input.externalClaimId);
      const docType = input.documentType ?? doc.documentType;
      if (docType) form.append("documentType", docType);
      if (doc.sha256) form.append("sha256", doc.sha256);
      if (input.idempotencyKey) form.append("idempotencyKey", input.idempotencyKey);
      form.append(
        "file",
        new Blob([new Uint8Array(doc.content)], { type: doc.mimeType || "application/octet-stream" }),
        doc.filename,
      );
      return { supported: true as const, ...(await this.callMultipart(path, form)) };
    }

    // No documented transfer format configured — do NOT pretend a filename
    // reference is a document submission.
    return unsupported(
      "document transfer requires configuration.documentUploadMode='multipart' with a partner-documented documentEndpoint",
    );
  }

  async getSettlement(externalClaimId: string) {
    if (!this.capabilities.settlementDetails) return unsupported("settlement details not supported by this integration");
    const tpl = typeof this.configuration?.settlementEndpoint === "string" ? this.configuration.settlementEndpoint : "/claims/{id}/settlement";
    const path = tpl.replace("{id}", encodeURIComponent(externalClaimId));
    return { supported: true, ...(await this.call(path)) };
  }

  createPreAuthorization() { return Promise.resolve(unsupported("pre-authorization not supported by this integration")); }
}
