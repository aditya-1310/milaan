import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { query } from "@/server/db";

// Each test file gets its own copy of the migrated database, so files can run side by side.
const template = new URL(process.env.DATABASE_URL!);
const name = `t_${randomBytes(6).toString("hex")}`;
const admin = new Client({ connectionString: new URL("/postgres", template).href });
await admin.connect();
// Copying fails while another copy of the same template is running, so copies queue on a lock.
await admin.query("select pg_advisory_lock(7302)");
await admin.query(`create database ${name} template ${template.pathname.slice(1)}`);
await admin.end();
process.env.DATABASE_URL = new URL(`/${name}`, template).href;

export async function resetDatabase() {
  const tables = await query<{ name: string }>(
    `select quote_ident(tablename) as name from pg_tables where schemaname = 'public' and tablename <> 'migrations'`,
  );
  await query(`truncate ${tables.map((t) => t.name).join(", ")} restart identity cascade`);
}
