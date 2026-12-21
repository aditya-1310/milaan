import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { toCsv } from "@/domain/export";
import { loadDirectory } from "@/domain/load";
import { formatInr } from "@/domain/money";
import { reconcile } from "@/domain/reconcile";

/** Reconciles a folder of CSVs with no database: npm run reconcile -- --data data/2026-11 --period 2026-11 */
const { values } = parseArgs({
  options: { data: { type: "string" }, period: { type: "string" }, out: { type: "string", default: "output/exceptions.csv" } },
});
if (!values.data || !/^\d{4}-\d\d$/.test(values.period ?? "")) {
  console.error("Usage: npm run reconcile -- --data <folder> --period YYYY-MM [--out output/exceptions.csv]");
  process.exit(1);
}

const { facts, files } = loadDirectory(values.data);
for (const f of files) console.log(`${f.name}: ${f.rows.length} rows${f.rejected.length ? `, ${f.rejected.length} unreadable` : ""}`);

const { walk, exceptions } = reconcile(facts, { period: values.period! });
mkdirSync(dirname(values.out), { recursive: true });
writeFileSync(values.out, toCsv(exceptions));

console.log(`
Should reach the bank  ${formatInr(walk.shouldReachBank)}
Received               ${formatInr(walk.received)}
In transit             ${formatInr(walk.inTransitGateway + walk.inTransitCod)}
Awaiting files         ${formatInr(walk.awaitingData)}
Missing                ${formatInr(walk.missing)}
Unexplained            ${formatInr(walk.difference)}

${exceptions.length} exceptions written to ${values.out}`);
if (walk.difference !== 0) process.exit(1);
