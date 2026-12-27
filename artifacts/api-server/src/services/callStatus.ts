/** Phone-call state on the claim timeline. Safe for repeated, late or early Twilio callbacks. */
import { prisma } from "@workspace/db-prisma";

const RANK: Record<string, number> = { queued: 0, initiated: 1, ringing: 2, "in-progress": 3, completed: 4, busy: 4, "no-answer": 4, failed: 4, canceled: 4 };
export type CallState = { callStatus: string; consent?: "granted" | "refused" | "timeout"; history: { status: string; at: string }[] };

export function mergeStatus(prev: CallState | null, status: string, at = new Date().toISOString()): CallState {
  const state: CallState = prev ?? { callStatus: "queued", history: [] };
  if (state.history.some((h) => h.status === status)) return state;
  const history = [...state.history, { status, at }];
  if (status.startsWith("consent_")) return { ...state, history, consent: status.slice(8) as CallState["consent"] };
  return { ...state, history, callStatus: (RANK[status] ?? -1) >= (RANK[state.callStatus] ?? 0) ? status : state.callStatus };
}

export const describeCall = (s: CallState) =>
  `Phone call: ${s.callStatus}` + (s.consent ? `, consent ${s.consent}` : s.callStatus === "completed" ? ", no consent given" : "");

export async function recordCallStatus(claimId: string, providerSid: string, status: string): Promise<void> {
  // A callback can arrive before the dial request has stored its row, so either side may create it.
  await prisma.claimEvent.createMany({ data: [{ claimId, providerSid, type: "call", summary: "Phone call: queued" }], skipDuplicates: true });
  for (let attempt = 0; attempt < 4; attempt++) {
    const event = await prisma.claimEvent.findFirst({ where: { providerSid, claimId } });
    if (!event) return;
    const next = mergeStatus(event.data as CallState | null, status);
    const summary = describeCall(next);
    // Optimistic lock: only write if no other callback changed the row meanwhile.
    const { count } = await prisma.claimEvent.updateMany({ where: { id: event.id, version: event.version }, data: { data: next, summary, version: { increment: 1 } } });
    if (count) return;
  }
}
