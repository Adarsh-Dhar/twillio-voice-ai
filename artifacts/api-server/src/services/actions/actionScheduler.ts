/** Reminder scheduling for ClaimActions. Never schedules calls — notifications only. */

export const REMINDER_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const REMINDER_LEAD_MS = 24 * 60 * 60 * 1000;
export const MAX_REMINDERS = 14;

/** First reminder: 24h before the due date, or immediately if already due/overdue. */
export function computeFirstReminderAt(dueAt: Date | null, now = new Date()): Date | null {
  if (!dueAt) return null;
  const lead = new Date(dueAt.getTime() - REMINDER_LEAD_MS);
  return lead.getTime() > now.getTime() ? lead : now;
}

/** Next reminder after one fires: +24h, capped by MAX_REMINDERS (enforced by worker). */
export function computeNextReminderAt(now = new Date()): Date {
  return new Date(now.getTime() + REMINDER_INTERVAL_MS);
}
