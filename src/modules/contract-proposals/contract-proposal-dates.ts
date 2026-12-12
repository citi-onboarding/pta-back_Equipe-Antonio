import {
  addDays,
  addMonths,
  isCivilDate,
} from "../../shared/time/business-date.js";

interface ExtractedDate {
  value: string | null;
  excerpt: string | null;
}

/**
 * A separately stated effective date takes precedence over the signature.
 * A start clause the model read but could not resolve (null value with an
 * excerpt) stays empty with its own excerpt; only an absent clause (null
 * value and excerpt) inherits the signature date and its excerpt.
 */
export function startsOnFromExtraction(
  signedOn: ExtractedDate,
  startsOn: ExtractedDate,
): ExtractedDate {
  if (startsOn.value !== null || startsOn.excerpt !== null) return startsOn;
  return signedOn;
}

/** The last day is the target month's anniversary, clamped, minus one day. */
export function endsOnForMonths(start: string, months: number): string {
  if (
    !isCivilDate(start) ||
    start < "0001-01-01" ||
    !Number.isSafeInteger(months) ||
    months < 1 ||
    months > 1200
  ) {
    throw new RangeError("The contract duration is invalid.");
  }
  const month = addMonths(start.slice(0, 7), months);
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  if (year < 1 || year > 9999 || month.length !== 7)
    throw new RangeError("The calculated contract date is out of range.");
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const lastDay = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][
    monthNumber - 1
  ];
  if (lastDay === undefined)
    throw new RangeError("The calculated contract month is invalid.");
  const anniversary = `${month}-${start.slice(8, 10)}`;
  const monthEnd = `${month}-${String(lastDay).padStart(2, "0")}`;
  return addDays(anniversary > monthEnd ? monthEnd : anniversary, -1);
}

/**
 * The stated end, or the one counted in months from the signature. Throws for a
 * duration the calendar cannot hold.
 */
export function endsOnFromExtraction({
  signedOn,
  endsOn,
  durationMonths,
}: {
  signedOn: ExtractedDate;
  endsOn: ExtractedDate;
  durationMonths: { value: number | null };
}): string | null {
  if (endsOn.value !== null) return endsOn.value;
  if (signedOn.value === null || durationMonths.value === null) return null;
  return endsOnForMonths(signedOn.value, durationMonths.value);
}
