import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { query } from "./db";

export const SESSION_COOKIE = "milaan_session";
export const SESSION_HOURS = 12;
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

function sign(expiry: string): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  return createHmac("sha256", secret).update(expiry).digest();
}

export async function issueSession(now = Date.now()): Promise<string> {
  const expiry = String(now + SESSION_HOURS * 3_600_000);
  return `${expiry}.${sign(expiry).toString("hex")}`;
}

export async function isValidSession(token: string | undefined, now = Date.now()): Promise<boolean> {
  const [, expiry, signature] = /^(\d+)\.([0-9a-f]{64})$/.exec(token ?? "") ?? [];
  if (!expiry || !signature || Number(expiry) <= now) return false;
  return timingSafeEqual(sign(expiry), Buffer.from(signature, "hex"));
}
