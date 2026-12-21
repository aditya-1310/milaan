import "server-only";
import { query } from "./db";

/** Minutes before an alert may be tried again. After the last one it is left unsent, with its error, for a person to see. */
const BACKOFF_MINUTES = [1, 5, 30, 120, 720];

/** Returns whether the alert is new. */
export async function queueAlert(dedupeKey: string, title: string, body: string): Promise<boolean> {
  const added = await query(`insert into alerts (dedupe_key, title, body) values ($1, $2, $3) on conflict (dedupe_key) do nothing returning id`, [dedupeKey, title, body]);
  return added.length > 0;
}

/** Publishes to ntfy.sh, which pushes to any phone or browser subscribed to the topic. */
async function publish(title: string, body: string): Promise<void> {
  const topic = process.env.NTFY_TOPIC;
  if (!topic) throw new Error("NTFY_TOPIC is not set");
  const response = await fetch(process.env.NTFY_URL ?? "https://ntfy.sh", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ topic, title, message: body, tags: ["rupee"], click: process.env.APP_URL }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`ntfy answered ${response.status}`);
}

/**
 * Claims alerts by pushing their next attempt into the future, then sends them with nothing locked.
 * Overlapping calls claim different rows. If we die while sending, the alert comes due again: a rare
 * repeat is better than a failed refund nobody hears about.
 */
export async function sendDueAlerts(limit = 10): Promise<{ sent: number; failed: number }> {
  const claimed = await query<{ id: number; title: string; body: string }>(
    `update alerts set attempts = attempts + 1, next_attempt_at = now() + make_interval(mins => ($1::int[])[attempts + 1])
     where id in (
       select id from alerts where sent_at is null and next_attempt_at <= now() and attempts < cardinality($1::int[])
       order by id limit $2 for update skip locked
     ) returning id, title, body`,
    [BACKOFF_MINUTES, limit],
  );
  const outcomes = await Promise.all(claimed.map(async ({ id, title, body }) => {
    const error = await publish(title, body).then(() => null, (reason: Error) => reason.message);
    await query(`update alerts set sent_at = case when $2::text is null then now() end, last_error = $2 where id = $1`, [id, error]);
    return error === null;
  }));
  const sent = outcomes.filter(Boolean).length;
  return { sent, failed: outcomes.length - sent };
}

export async function recentAlerts(limit = 20) {
  return query<{ title: string; body: string; created_at: Date; sent_at: Date | null; attempts: number; last_error: string | null; gave_up: boolean }>(
    `select title, body, created_at, sent_at, attempts, last_error, sent_at is null and attempts >= $2 as gave_up from alerts order by id desc limit $1`,
    [limit, BACKOFF_MINUTES.length],
  );
}

export async function wasSent(dedupeKey: string): Promise<boolean> {
  return (await query(`select 1 from alerts where dedupe_key = $1 and sent_at is not null`, [dedupeKey])).length > 0;
}
