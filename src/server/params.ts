import "server-only";
import { z } from "zod";
import { listPeriods } from "./ledger";

export const periodSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const daySchema = z.iso.date();

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Falls back to the latest month, so an old or mistyped link still opens something useful. */
export async function resolveView(params: SearchParams) {
  const { month, asOf } = await params;
  const periods = await listPeriods();
  const wanted = periodSchema.safeParse(month);
  const day = daySchema.safeParse(asOf);
  return {
    periods,
    period: wanted.success && periods.includes(wanted.data) ? wanted.data : periods[0],
    asOf: day.success ? day.data : undefined,
  };
}
