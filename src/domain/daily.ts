import type { Facts } from "./facts";
import type { Exception } from "./reconcile";
import { addDays } from "./time";

export interface Day {
  date: string;
  gateway: number;
  cod: number;
  /** Transfers that were sent this day and never arrived. */
  missing: number;
}

/** Money into the bank per day, from the month's first day to the last day of the statement. */
export function dailyReceipts(facts: Facts, exceptions: Exception[], period: string): Day[] {
  const last = facts.bank.reduce((max, b) => (b.date > max ? b.date : max), "");
  const days = new Map<string, Day>();
  for (let date = `${period}-01`; date <= last && days.size < 62; date = addDays(date, 1)) days.set(date, { date, gateway: 0, cod: 0, missing: 0 });

  const payouts = new Set(facts.settlements.map((s) => s.utr));
  const remittances = new Set(facts.remittances.map((r) => r.ref));
  for (const line of facts.bank) {
    const day = days.get(line.date);
    if (day && payouts.has(line.ref)) day.gateway += line.amount;
    else if (day && remittances.has(line.ref)) day.cod += line.amount;
  }
  for (const e of exceptions) {
    const day = days.get(e.since);
    if (day && (e.type === "SETTLEMENT_NOT_IN_BANK" || e.type === "COD_REMITTANCE_NOT_IN_BANK")) day.missing += e.amount;
  }
  return [...days.values()];
}
