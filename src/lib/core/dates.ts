/** Calendar-day math in UTC milliseconds, anchored to the tenant's time zone. */

export const DAY_MS = 86_400_000;

/** Midnight UTC of today's calendar date in `timeZone`. */
export function todayInZone(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const pick = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return Date.UTC(pick("year"), pick("month") - 1, pick("day"));
}

export const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function parseIsoDay(s: unknown): number | null {
  const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})/.exec(String(s ?? "").trim());
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

export const dayDiff = (a: number, b: number): number => Math.round((a - b) / DAY_MS);
