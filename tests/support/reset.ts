import { query } from "@/server/db";

export async function resetDatabase() {
  const tables = await query<{ name: string }>(
    `select quote_ident(tablename) as name from pg_tables where schemaname = 'public' and tablename <> 'migrations'`,
  );
  await query(`truncate ${tables.map((t) => t.name).join(", ")} restart identity cascade`);
}
