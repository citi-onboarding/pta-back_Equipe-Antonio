/** A civil date on Recife's calendar, formatted as `YYYY-MM-DD`. */
export type CivilDate = string;

export interface BusinessWeek {
  start: CivilDate;
  end: CivilDate;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Recife keeps UTC−3 all year (client decision of 2026-11-26). */
const RECIFE_UTC_OFFSET_MS = 3 * 60 * 60 * 1000;

// Pinned to UTC midnight so a day count never depends on the server's zone.
function toUtcMidnight(date: CivilDate): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function formatUtcDate(instantMs: number): CivilDate {
  return new Date(instantMs).toISOString().slice(0, 10);
}

function weekday(date: CivilDate): number {
  return new Date(toUtcMidnight(date)).getUTCDay();
}

export function addDays(date: CivilDate, days: number): CivilDate {
  return formatUtcDate(toUtcMidnight(date) + days * DAY_MS);
}

/** Today's civil date in Recife for an instant, independent of the server's time zone. */
export function todayInRecife(now: Date): CivilDate {
  return formatUtcDate(now.getTime() - RECIFE_UTC_OFFSET_MS);
}

export function weekStartingOn(monday: CivilDate): BusinessWeek {
  return { start: monday, end: addDays(monday, 6) };
}

export function previousWeek(week: BusinessWeek): BusinessWeek {
  return weekStartingOn(addDays(week.start, -7));
}

export function lastClosedWeek(today: CivilDate): BusinessWeek {
  const daysSinceMonday = (weekday(today) + 6) % 7;
  return weekStartingOn(addDays(today, -daysSinceMonday - 7));
}

export function isMonday(date: CivilDate): boolean {
  return weekday(date) === 1;
}

export function daysBetween(from: CivilDate, to: CivilDate): number {
  return Math.round((toUtcMidnight(to) - toUtcMidnight(from)) / DAY_MS);
}

export function isCivilDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const instant = toUtcMidnight(value);
  return !Number.isNaN(instant) && formatUtcDate(instant) === value;
}

// A `@db.Date` value arrives as UTC midnight: read its UTC parts, never local time.
export function databaseDateToIsoDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}
