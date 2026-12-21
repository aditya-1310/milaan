/** Money is held as integer paise everywhere. Rupees exist only at the edges: file input and display. */

export function parseRupees(text: string): number {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text.replace(/[₹,\s]/g, ""));
  if (!match) throw new Error(`"${text}" is not an amount`);
  const paise = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return match[1] && paise ? -paise : paise;
}

export function parsePaise(text: string): number {
  const cleaned = text.replace(/[,\s]/g, "");
  // Spreadsheets like to turn 49900 into 49900.0.
  if (!/^-?\d+(\.0+)?$/.test(cleaned)) throw new Error(`"${text}" is not a whole number of paise`);
  return Number(cleaned);
}

/** `1234.50`, for files. */
export function formatPaise(paise: number): string {
  const abs = Math.abs(paise);
  return `${paise < 0 ? "-" : ""}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** `₹1,23,456.50`, for people. */
export function formatInr(paise: number): string {
  const [rupees = "", fraction] = formatPaise(Math.abs(paise)).split(".");
  const grouped = rupees.replace(/(\d)(?=(\d\d)+\d$)/g, "$1,");
  return `${paise < 0 ? "−" : ""}₹${grouped}.${fraction}`;
}
