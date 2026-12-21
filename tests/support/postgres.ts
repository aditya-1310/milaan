import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { migrate } from "../../src/server/migrate";

/** One real Postgres for the whole run. The webhook guarantees rest on its constraints, so no fakes. */
export default async function setup() {
  const databaseDir = mkdtempSync(join(tmpdir(), "milaan-pg-"));
  const port = 54_329;
  const server = new EmbeddedPostgres({
    databaseDir, port, user: "postgres", password: "postgres", persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {}, onError: () => {},
  });
  await server.initialise();
  await server.start();
  await server.createDatabase("milaan");
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/milaan`;
  await migrate(process.env.DATABASE_URL);
  return async () => {
    await server.stop();
    rmSync(databaseDir, { recursive: true, force: true });
  };
}
