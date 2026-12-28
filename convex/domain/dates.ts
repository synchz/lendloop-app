/*
 * Date rules. Pure functions: no framework imports.
 *
 * A date is a UTC calendar date written YYYY-MM-DD. Ranges are inclusive at
 * both ends, so a same-day range is one day. Day arithmetic uses a proleptic
 * Gregorian day count, so it does not depend on the host time zone or on the
 * `Date` parser.
 */

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export type DateRange = { startDate: string; endDate: string };

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

// Days since 1970-01-01 for a civil date (months 1..12).
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const dayOfYear = Math.floor((153 * (month > 2 ? month - 3 : month + 9) + 2) / 5) + day - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146097 + dayOfEra - 719468;
}

function civilFromDays(days: number): { year: number; month: number; day: number } {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const dayOfEra = z - era * 146097;
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) / 365,
  );
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthPart = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * monthPart + 2) / 5) + 1;
  const month = monthPart < 10 ? monthPart + 3 : monthPart - 9;
  const year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0);
  return { year, month, day };
}

function format(year: number, month: number, day: number): string {
  if (!Number.isInteger(year) || year < 1 || year > 9999) throw new RangeError("date out of range");
  const two = (n: number) => String(n).padStart(2, "0");
  return `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}`;
}

/** Day count for a valid date, or null for anything that is not a real calendar date. */
function parseDayNumber(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = DATE_PATTERN.exec(value);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return daysFromCivil(year, month, day);
}

function mustDayNumber(value: string): number {
  const days = parseDayNumber(value);
  if (days === null) throw new RangeError("invalid date");
  return days;
}

/** True only for a real Gregorian date in strict YYYY-MM-DD form. */
export function isValidDateString(value: unknown): value is string {
  return parseDayNumber(value) !== null;
}

/** Add whole days (negative allowed) to a valid date. */
export function addDays(date: string, days: number): string {
  const { year, month, day } = civilFromDays(mustDayNumber(date) + days);
  return format(year, month, day);
}

/** The UTC calendar date of an instant given in epoch milliseconds. */
export function todayUtc(nowMs: number): string {
  if (!Number.isFinite(nowMs)) throw new RangeError("invalid clock value");
  const instant = new Date(nowMs);
  if (Number.isNaN(instant.getTime())) throw new RangeError("invalid clock value");
  return format(instant.getUTCFullYear(), instant.getUTCMonth() + 1, instant.getUTCDate());
}

/** Number of calendar days in an inclusive range; a same-day range is 1. */
export function inclusiveDays(startDate: string, endDate: string): number {
  return mustDayNumber(endDate) - mustDayNumber(startDate) + 1;
}

/** Inclusive overlap: each range starts on or before the other ends. */
export function rangesOverlap(a: DateRange, b: DateRange): boolean {
  return (
    mustDayNumber(a.startDate) <= mustDayNumber(b.endDate) &&
    mustDayNumber(b.startDate) <= mustDayNumber(a.endDate)
  );
}

/** True when `a` is a strictly earlier calendar day than `b`. */
export function isBefore(a: string, b: string): boolean {
  return mustDayNumber(a) < mustDayNumber(b);
}

/*
 * An unreturned loan becomes overdue at 00:00:00.000Z on the day after its end
 * date, which is the first instant at which the UTC date is later than endDate.
 */
export function isOverdueOn(endDate: string, today: string): boolean {
  return isBefore(endDate, today);
}
