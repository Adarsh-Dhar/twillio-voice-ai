import type { Citation } from "./claimToolExecutor";

export interface CopilotResponse {
  answer: string;
  citations: Citation[];
  toolCalls: { tool: string; ok: boolean }[];
}

export function formatCopilotResponse(answer: string, citations: Citation[], toolCalls: { tool: string; ok: boolean }[]): CopilotResponse {
  return {
    answer: answer.trim() || "I couldn't find an answer in this claim's records.",
    citations,
    toolCalls,
  };
}
