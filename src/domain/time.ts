/** The business runs on IST, which has no daylight saving, so a fixed offset is exact. */
const IST_OFFSET_MS = 5.5 * 3_600_000;
const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const istDate = (epochMs: number) => new Date(epochMs + IST_OFFSET_MS).toISOString().slice(0, 10);

export const istMidnight = (date: string) => Date.parse(`${date}T00:00:00Z`) - IST_OFFSET_MS;

export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** `2026-11-05` -> `2026-11` */
export const periodOf = (date: string) => date.slice(0, 7);

export const previousPeriod = (period: string) => periodOf(addDays(`${period}-01`, -1));

/** `5 Nov 2026` */
export function formatDate(date: string): string {
  const [year, month, day] = date.split("-");
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`;
}

/** Rejects impossible dates such as 31-11-2026 instead of rolling them over. */
function calendarDate(year: string, month: string, day: string, original: string): string {
  const date = `${year}-${month}-${day}`;
  if (Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || addDays(date, 0) !== date)
    throw new Error(`"${original}" is not a date`);
  return date;
}

/** Accepts `2026-11-05`, `05/11/2026`, `05-11-2026` (day first, as Indian files are) and `05-Nov-2026`. */
export function parseDate(text: string): string {
  const value = text.trim();
  let m = /^(\d{4})-(\d\d)-(\d\d)(?:$|[T ])/.exec(value);
  if (m) return calendarDate(m[1]!, m[2]!, m[3]!, text);
  m = /^(\d\d?)[-/](\d\d?)[-/](\d{4})$/.exec(value);
  if (m) return calendarDate(m[3]!, m[2]!.padStart(2, "0"), m[1]!.padStart(2, "0"), text);
  m = /^(\d\d?)[- ]([A-Za-z]{3})[A-Za-z]*[- ](\d{4})$/.exec(value);
  const month = m ? MONTHS.findIndex((name) => name.toLowerCase() === m![2]!.toLowerCase()) : -1;
  if (m && month >= 0) return calendarDate(m[3]!, String(month + 1).padStart(2, "0"), m[1]!.padStart(2, "0"), text);
  throw new Error(`"${text}" is not a date`);
}

/** Epoch milliseconds from a Unix timestamp, an ISO time, or a zoneless IST time. */
export function parseInstant(text: string): number {
  const value = text.trim();
  if (/^\d{10}$/.test(value)) return Number(value) * 1000;
  if (/^\d{13}$/.test(value)) return Number(value);
  if (/T.*(?:Z|[+-]\d\d:?\d\d)$/.test(value)) {
    const at = Date.parse(value);
    if (!Number.isNaN(at)) return at;
  }
  const m = /^(.+?)[T ](\d\d):(\d\d)(?::(\d\d(?:\.\d+)?))?$/.exec(value);
  if (m) return istMidnight(parseDate(m[1]!)) + Math.round(((Number(m[2]) * 60 + Number(m[3])) * 60 + Number(m[4] ?? 0)) * 1000);
  throw new Error(`"${text}" is not a time`);
}

/** `2026-11` -> `November 2026` */
export const formatMonth = (period: string) =>
  new Date(`${period}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
