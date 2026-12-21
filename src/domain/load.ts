import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { matchBankRefs } from "./bank";
import type { Facts } from "./facts";
import { parseSource, type ParsedSource } from "./sources";
import { istDate, periodOf } from "./time";

/** What makes two rows the same fact. These mirror the primary keys in db/migrations. */
const IDENTITY: { [K in keyof Facts]: (row: Facts[K][number]) => unknown[] } = {
  orders: (o) => [periodOf(istDate(o.placedAt)), o.orderId],
  payments: (p) => [p.gateway, p.paymentId],
  refunds: (r) => [r.gateway, r.refundId],
  chargebacks: (c) => [c.gateway, c.disputeId],
  settlements: (s) => [s.gateway, s.settlementId, s.type, s.entityId],
  remittances: (r) => [r.courier, r.awb, r.ref],
  bank: (b) => [b.date, b.narration, b.amount, b.balance],
};
/** One file can hold the same line twice and mean it. The same line in two files is one line. */
const REPEATABLE = new Set<keyof Facts>(["settlements", "remittances", "bank"]);

/** Reads a folder of CSVs without a database, for the command line and tests. */
export function loadDirectory(directory: string): { facts: Facts; files: (ParsedSource & { name: string })[] } {
  const files = readdirSync(directory)
    .filter((name) => name.toLowerCase().endsWith(".csv"))
    .sort()
    .map((name) => ({ name, ...parseSource(readFileSync(join(directory, name), "utf8")) }));

  const merged = Object.fromEntries(Object.keys(IDENTITY).map((table) => [table, new Map<string, unknown>()])) as Record<keyof Facts, Map<string, unknown>>;
  for (const { table, rows } of files) {
    const seen = new Map<string, number>();
    for (const row of rows) {
      const identity = JSON.stringify((IDENTITY[table] as (row: unknown) => unknown[])(row));
      const copy = REPEATABLE.has(table) ? (seen.get(identity) ?? 0) + 1 : 1;
      seen.set(identity, copy);
      const key = `${identity}#${copy}`;
      // As in the database: once any file says a payment was captured, it was.
      const before = merged[table].get(key) as { status?: string } | undefined;
      merged[table].set(key, table === "payments" && before?.status === "captured" ? { ...(row as object), status: "captured" } : row);
    }
  }
  const facts = Object.fromEntries(Object.entries(merged).map(([table, rows]) => [table, [...rows.values()]])) as unknown as Facts;
  return { facts: { ...facts, bank: matchBankRefs(facts) }, files };
}
