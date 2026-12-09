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

function isBusinessDay(dayOfWeek: number): boolean {
  return dayOfWeek >= 1 && dayOfWeek <= 5;
}

/** Counts weekdays after from through to. An empty or reversed interval counts zero. */
export function businessDaysBetween(from: CivilDate, to: CivilDate): number {
  const length = daysBetween(from, to);
  if (length <= 0) return 0;

  const fullWeeks = Math.floor(length / 7);
  let count = fullWeeks * 5;
  const startWeekday = weekday(from);
  for (let offset = 1; offset <= length % 7; offset++) {
    if (isBusinessDay((startWeekday + offset) % 7)) count++;
  }
  return count;
}

/** Moves by weekdays, excluding the starting date and including weekday holidays. */
export function addBusinessDays(date: CivilDate, days: number): CivilDate {
  const direction = Math.sign(days);
  let day = date;
  for (let remaining = Math.abs(days); remaining > 0;) {
    day = addDays(day, direction);
    if (isBusinessDay(weekday(day))) remaining--;
  }
  return day;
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

/** A month on Recife's calendar, formatted as `YYYY-MM`. */
export type YearMonth = string;

export interface MonthBounds {
  start: CivilDate;
  end: CivilDate;
}

export function monthOf(date: CivilDate): YearMonth {
  return date.slice(0, 7);
}

export function addMonths(month: YearMonth, months: number): YearMonth {
  const [year = 0, monthNumber = 0] = month.split("-").map(Number);
  const index = year * 12 + (monthNumber - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = index - nextYear * 12 + 1;
  return `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}`;
}

export function monthBounds(month: YearMonth): MonthBounds {
  const start = `${month}-01`;
  return { start, end: addDays(`${addMonths(month, 1)}-01`, -1) };
}

export function isYearMonth(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}
