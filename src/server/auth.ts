import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { query } from "./db";

const MAX_FAILURES = 10;
const LOCKOUT = "15 minutes";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Failures are counted in the database because each request may land on a different server. */
export async function checkPassword(password: string, address: string): Promise<"ok" | "wrong" | "locked"> {
  const [row] = await query<{ failures: number }>(
    `select count(*) as failures from login_failures where address = $1 and failed_at > now() - $2::interval`,
    [address, LOCKOUT],
  );
  if (row!.failures >= MAX_FAILURES) return "locked";
  const expected = process.env.APP_PASSWORD;
  if (expected && timingSafeEqual(digest(password), digest(expected))) return "ok";
  await query(`insert into login_failures (address) values ($1)`, [address]);
  return "wrong";
}
