import "server-only";
import { matchBankRefs } from "@/domain/bank";
import type { Facts } from "@/domain/facts";
import { reconcile, type Exception, type Reconciliation } from "@/domain/reconcile";
import { addDays, previousPeriod } from "@/domain/time";
import { query } from "./db";
import { reviewsFor, type Review } from "./reviews";
import { selectSql, TABLES } from "./tables";

/** Cash and disputes for a month keep arriving after it ends, so its evidence is read well past its last day. */
const DAYS_AFTER_MONTH_START = 210;
const CACHE_MS = 30_000;

export async function listPeriods(): Promise<string[]> {
  const rows = await query<{ period: string }>(
    `select period from orders union
     select to_char(paid_at at time zone 'Asia/Kolkata', 'YYYY-MM') from payments
     where in_webhook and not exists (select 1 from orders) group by 1
     order by 1 desc`,
  );
  return rows.map((r) => r.period);
}

export async function loadFacts(period: string): Promise<Facts> {
  const range = [`${previousPeriod(period)}-01`, addDays(`${period}-01`, DAYS_AFTER_MONTH_START)];
  const entries = await Promise.all(
    Object.entries(TABLES).map(async ([name, table]) => [name, await query(selectSql(table), range)] as const),
  );
  const facts = Object.fromEntries(entries) as unknown as Facts;
  return { ...facts, bank: matchBankRefs(facts) };
}

const cache = new Map<string, { version: number; at: number; facts: Facts; results: Map<string, Reconciliation> }>();

async function reconcileCached(period: string, asOf?: string): Promise<{ facts: Facts; result: Reconciliation }> {
  const [row] = await query<{ version: number }>(`select last_value + is_called::int as version from ledger_version`);
  const version = row!.version;
  let entry = cache.get(period);
  // The time limit covers a change that bumped the version a moment before it committed.
  if (!entry || entry.version !== version || Date.now() - entry.at > CACHE_MS) {
    entry = { version, at: Date.now(), facts: await loadFacts(period), results: new Map() };
    cache.set(period, entry);
  }
  let result = entry.results.get(asOf ?? "");
  if (!result) {
    result = reconcile(entry.facts, { period, asOf });
    entry.results.set(asOf ?? "", result);
  }
  return { facts: entry.facts, result };
}

export type ReviewedException = Exception & { review: Review | null };
export type ReviewedReconciliation = Omit<Reconciliation, "exceptions"> & { exceptions: ReviewedException[] };

export async function getReconciliation(period: string, asOf?: string): Promise<ReviewedReconciliation> {
  const [{ result }, reviews] = await Promise.all([reconcileCached(period, asOf), reviewsFor(period)]);
  return { ...result, exceptions: result.exceptions.map((e) => ({ ...e, review: reviews.get(e.key) ?? null })) };
}

export async function getFacts(period: string, asOf?: string) {
  return reconcileCached(period, asOf);
}
