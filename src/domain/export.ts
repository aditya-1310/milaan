import type { Exception } from "./reconcile";
import { formatPaise } from "./money";

/** Quotes where CSV needs it, and defuses values a spreadsheet would run as a formula. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function toCsv(exceptions: Exception[]): string {
  const rows = exceptions.map((e) => [e.type, e.orderId, e.paymentId, formatPaise(e.amount), e.explanation]);
  return [["issue_type", "order_id", "payment_id", "amount", "explanation"], ...rows]
    .map((row) => row.map(cell).join(",") + "\n")
    .join("");
}
