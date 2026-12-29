export interface QuietHoursAccount {
  timezone: string | null;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
}

export function isQuietHours(account: QuietHoursAccount, at: Date): boolean {
  const start = account.quietHoursStart;
  const end = account.quietHoursEnd;
  if (start == null || end == null || start === end) return false;
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: account.timezone ?? undefined }).format(at),
  );
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

interface TzParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

function tzParts(date: Date, timeZone: string): TzParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute"), second: get("second") };
}

/** Offset (local - UTC) in ms for `timeZone` at instant `date`. */
function tzOffsetMs(timeZone: string, date: Date): number {
  const p = tzParts(date, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - date.getTime();
}

/** Converts a wall-clock time in `timeZone` to the corresponding UTC instant (DST-safe). */
function zonedTimeToUtc(timeZone: string, p: TzParts, hour: number): Date {
  const guess = Date.UTC(p.year, p.month - 1, p.day, hour, 0, 0);
  let utc = guess - tzOffsetMs(timeZone, new Date(guess));
  // Recompute once: the offset at the guessed instant may differ across a DST edge.
  utc = guess - tzOffsetMs(timeZone, new Date(utc));
  return new Date(utc);
}

/** Defer delivery to the next `quietHoursEnd` o'clock in the account's own timezone. */
export function quietHoursDeferral(account: QuietHoursAccount, at: Date): Date {
  const end = account.quietHoursEnd ?? 8;
  const tz = account.timezone ?? "UTC";
  const local = tzParts(at, tz);
  let d = zonedTimeToUtc(tz, local, end);
  if (d.getTime() <= at.getTime()) {
    const next = new Date(Date.UTC(local.year, local.month - 1, local.day + 1));
    d = zonedTimeToUtc(tz, { ...local, year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() }, end);
  }
  return d;
}
