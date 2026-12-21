import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { query } from "./db";

const MAX_FAILURES = 10;
const LOCKOUT = "15 minutes";

const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * Failures are counted in the database because each request may land on a different server. A try is
 * recorded before it is judged, so guesses sent all at once cannot slip past the count together.
 */
export async function checkPassword(password: string, address: string): Promise<"ok" | "wrong" | "locked"> {
  const [attempt] = await query<{ id: number }>(`insert into login_failures (address) values ($1) returning id`, [address]);
  const [row] = await query<{ tries: number }>(
    `select count(*) as tries from login_failures where address = $1 and failed_at > now() - $2::interval`,
    [address, LOCKOUT],
  );
  const locked = row!.tries > MAX_FAILURES;
  const expected = process.env.APP_PASSWORD;
  if (!locked && !(expected && timingSafeEqual(digest(password), digest(expected)))) return "wrong";
  // Only a wrong guess counts. Counting tries made while locked would keep the real user out for as long as someone hammers.
  await query(`delete from login_failures where id = $1`, [attempt!.id]);
  return locked ? "locked" : "ok";
}

export async function forgetOldFailures(): Promise<void> {
  await query(`delete from login_failures where failed_at < now() - interval '1 day'`);
}
