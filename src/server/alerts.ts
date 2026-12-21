import "server-only";
import { query, transaction } from "./db";

/** Minutes before each retry. After the last one an alert is left unsent, with its error, for a person to see. */
const BACKOFF_MINUTES = [1, 5, 30, 120, 720];

export async function queueAlert(dedupeKey: string, title: string, body: string): Promise<void> {
  await query(`insert into alerts (dedupe_key, title, body) values ($1, $2, $3) on conflict (dedupe_key) do nothing`, [dedupeKey, title, body]);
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

/** Row locks with `skip locked` let overlapping calls share the queue without sending anything twice. */
export async function sendDueAlerts(limit = 5): Promise<{ sent: number; failed: number }> {
  return transaction(async (client) => {
    const { rows } = await client.query<{ id: number; title: string; body: string; attempts: number }>(
      `select id, title, body, attempts from alerts
       where sent_at is null and next_attempt_at <= now() and attempts <= $1
       order by id limit $2 for update skip locked`,
      [BACKOFF_MINUTES.length, limit],
    );
    let sent = 0;
    for (const alert of rows) {
      try {
        await publish(alert.title, alert.body);
        await client.query(`update alerts set sent_at = now(), attempts = attempts + 1, last_error = null where id = $1`, [alert.id]);
        sent++;
      } catch (error) {
        await client.query(
          `update alerts set attempts = attempts + 1, last_error = $2, next_attempt_at = now() + make_interval(mins => $3) where id = $1`,
          [alert.id, (error as Error).message, BACKOFF_MINUTES[alert.attempts] ?? 0],
        );
      }
    }
    return { sent, failed: rows.length - sent };
  });
}

export async function recentAlerts(limit = 20) {
  return query<{ title: string; body: string; created_at: Date; sent_at: Date | null; attempts: number; last_error: string | null }>(
    `select title, body, created_at, sent_at, attempts, last_error from alerts order by id desc limit $1`,
    [limit],
  );
}
