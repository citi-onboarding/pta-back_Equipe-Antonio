const millisecondsPerDay = 86_400_000;

const recifeDayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Recife",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function todayInRecife(now: Date): string {
  return recifeDayFormat.format(now);
}

// Pinned to UTC midnight so a day count never depends on the server's zone.
function isoDayToUtcMilliseconds(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

export function daysBetween(from: string, to: string): number {
  return (
    (isoDayToUtcMilliseconds(to) - isoDayToUtcMilliseconds(from)) /
    millisecondsPerDay
  );
}

// A `@db.Date` value arrives as UTC midnight: read its UTC parts, never local time.
export function databaseDateToIsoDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}
