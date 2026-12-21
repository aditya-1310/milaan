import { existsSync } from "node:fs";
import EmbeddedPostgres from "embedded-postgres";
import { migrate } from "@/server/migrate";

/** A local Postgres with no installation or Docker. Data stays in .pgdata between runs. */
const databaseDir = ".pgdata";
const port = 54_320;
const isNew = !existsSync(databaseDir);
const server = new EmbeddedPostgres({
  databaseDir, port, user: "postgres", password: "postgres", persistent: true, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {},
});
if (isNew) await server.initialise();
await server.start();
if (isNew) await server.createDatabase("milaan");
const url = `postgres://postgres:postgres@127.0.0.1:${port}/milaan`;
await migrate(url);
console.log(`Ready: DATABASE_URL=${url}`);
process.on("SIGINT", () => void server.stop().then(() => process.exit(0)));
