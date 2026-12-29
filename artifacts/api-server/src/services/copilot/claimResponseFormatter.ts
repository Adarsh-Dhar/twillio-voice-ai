import type { Citation } from "./claimToolExecutor";

export interface PendingActionSummary {
  id: string;
  toolName: string;
  title: string;
  description: string;
  status: string;
  expiresAt: Date;
}

export interface CopilotResponse {
  answer: string;
  citations: Citation[];
  toolCalls: { tool: string; ok: boolean }[];
  pendingActions?: PendingActionSummary[];
}

export function formatCopilotResponse(
  answer: string,
  citations: Citation[],
  toolCalls: { tool: string; ok: boolean }[],
  pendingActions?: PendingActionSummary[],
): CopilotResponse {
  return {
    answer: answer.trim() || "I couldn't find an answer in this claim's records.",
    citations,
    toolCalls,
    ...(pendingActions?.length ? { pendingActions } : {}),
  };
}
