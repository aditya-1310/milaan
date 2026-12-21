import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

/** Applies db/migrations in order, once each. The advisory lock makes parallel deploys safe. */
export async function migrate(connectionString: string, directory = "db/migrations"): Promise<string[]> {
  const client = new Client({ connectionString });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(7301)");
    await client.query("create table if not exists migrations (name text primary key, applied_at timestamptz not null default now())");
    const done = new Set((await client.query<{ name: string }>("select name from migrations")).rows.map((r) => r.name));
    for (const name of readdirSync(directory).filter((f) => f.endsWith(".sql")).sort()) {
      if (done.has(name)) continue;
      await client.query(readFileSync(join(directory, name), "utf8"));
      await client.query("insert into migrations (name) values ($1)", [name]);
      applied.push(name);
    }
    await client.query("commit");
    return applied;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    await client.end();
  }
}
