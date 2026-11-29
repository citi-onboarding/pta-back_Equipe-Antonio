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

function isoDayToUtcMilliseconds(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

export function daysBetween(from: string, to: string): number {
  return (
    (isoDayToUtcMilliseconds(to) - isoDayToUtcMilliseconds(from)) /
    millisecondsPerDay
  );
}

export function databaseDateToIsoDay(value: Date): string {
  const year = String(value.getUTCFullYear()).padStart(4, "0");
  const month = String(value.getUTCMonth() + 1).padStart(2, "0");
  const day = String(value.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
