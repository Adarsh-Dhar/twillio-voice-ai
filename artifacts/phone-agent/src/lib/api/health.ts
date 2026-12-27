import { API_BASE_URL, apiFetch } from './shared';

export type GeminiStats = {
  requests: number;
  successes: number;
  failures: number;
  retries: number;
  fallbackCount: number;
  truncated: number;
  promptTokens: number;
  completionTokens: number;
  totalLatencyMs: number;
  lastModelUsed: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  avgLatencyMs: number | null;
  requestedModel: string;
  fallbackModel: string;
};

export const fetchGeminiHealth = async (): Promise<GeminiStats> => {
  const response = await apiFetch(`${API_BASE_URL}/healthz/gemini`);
  if (!response.ok) throw new Error('Failed to fetch Gemini health');
  return response.json();
};
