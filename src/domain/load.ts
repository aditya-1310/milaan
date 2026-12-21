import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Facts } from "./facts";
import { parseSource, type ParsedSource } from "./sources";

/** Reads a folder of CSVs without a database, for the command line and tests. */
export function loadDirectory(directory: string): { facts: Facts; files: (ParsedSource & { name: string })[] } {
  const facts: Facts = { orders: [], payments: [], refunds: [], chargebacks: [], settlements: [], remittances: [], bank: [] };
  const files = readdirSync(directory)
    .filter((name) => name.toLowerCase().endsWith(".csv"))
    .sort()
    .map((name) => ({ name, ...parseSource(readFileSync(join(directory, name), "utf8")) }));
  for (const { table, rows } of files) (facts[table] as unknown[]).push(...rows);
  return { facts, files };
}
