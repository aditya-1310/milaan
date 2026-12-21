import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { formatInr } from "@/domain/money";
import { query } from "./db";
import { queueAlert } from "./alerts";

const MAX_BODY_BYTES = 64 * 1024;
const TYPES = ["payment.captured", "payment.failed", "refund.processed", "refund.failed"] as const;

const envelope = z.object({ id: z.string().min(1).max(200), type: z.string().min(1).max(100) });
const event = envelope.extend({
  type: z.enum(TYPES),
  created_at: z.iso.datetime({ offset: true }),
  data: z.object({
    gateway: z.enum(["razorpay", "cashfree"]),
    payment_id: z.string().min(1).max(200),
    order_id: z.string().max(200),
    amount: z.number().nonnegative().max(1e10),
    refund_id: z.string().min(1).max(200).optional(),
  }),
}).refine((e) => !e.type.startsWith("refund.") || e.data.refund_id, { message: "refund_id is required on refund events" });

type Event = z.infer<typeof event>;
export interface WebhookResponse { status: number; body: { result?: string; error?: string } }

function isAuthentic(body: Buffer, signature: string | null, secret: string): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  return timingSafeEqual(createHmac("sha256", secret).update(body).digest(), Buffer.from(signature, "hex"));
}

async function reject(status: number, reason: string): Promise<WebhookResponse> {
  await query(
    `insert into webhook_rejections (reason) values ($1)
     on conflict (day, reason) do update set count = webhook_rejections.count + 1, last_seen = now()`,
    [reason],
  );
  return { status, body: { error: reason } };
}

/**
 * Checks the signature over the exact bytes received, before parsing them. The X-Event-Id header is
 * outside the signature, so it is ignored in favour of the ID in the body.
 */
export async function receiveWebhook(request: Request, secret: string | undefined): Promise<WebhookResponse> {
  if (!secret) return { status: 503, body: { error: "Webhooks are not configured" } };
  const body = Buffer.from(await request.arrayBuffer());
  if (body.length > MAX_BODY_BYTES) return reject(413, "Body too large");
  if (!isAuthentic(body, request.headers.get("x-signature"), secret)) return reject(401, "Signature did not match");

  let json: unknown;
  try {
    json = JSON.parse(body.toString("utf8"));
  } catch {
    return reject(400, "Signed, but not JSON");
  }
  const known = envelope.safeParse(json);
  // A 2xx for signed events we have no use for, or the gateway would retry them forever.
  if (known.success && !(TYPES as readonly string[]).includes(known.data.type)) return { status: 200, body: { result: "ignored" } };
  const parsed = event.safeParse(json);
  if (!parsed.success) return reject(400, "Signed, but missing or invalid fields");
  return { status: 200, body: { result: (await apply(parsed.data)) ? "applied" : "already known" } };
}

/**
 * Records the event and its effect in one statement, so both happen or neither does, and concurrent
 * copies are serialised by the unique fact_key. Rules for events that arrive out of order:
 * a captured payment never goes back to failed, and a refund keeps the state with the latest event time.
 */
async function apply(e: Event): Promise<boolean> {
  const { gateway, payment_id, refund_id, order_id } = e.data;
  const at = new Date(e.created_at).toISOString();
  const factKey = [e.type, gateway, payment_id, refund_id ?? "", at].join("|");
  const amount = Math.round(e.data.amount * 100);
  const [kind, status] = e.type.split(".") as ["payment" | "refund", string];

  const [row] = await query<{ is_new: boolean; charges: number }>(
    `with event as (
       insert into webhook_events (fact_key, event_id, type, gateway, payment_id, refund_id, order_id, amount, occurred_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (fact_key) do update set deliveries = webhook_events.deliveries + 1, last_received_at = now()
       returning deliveries = 1 as is_new
     ), payment as (
       insert into payments (gateway, payment_id, order_id, amount, status, paid_at, in_webhook)
       select $4, $5, $7, $8, $11, $9, true from event where is_new and $10 = 'payment'
       on conflict (gateway, payment_id) do update set
         in_webhook = true,
         status = case when payments.status = 'captured' then 'captured' else excluded.status end
     ), refund as (
       insert into refunds (gateway, refund_id, order_id, payment_id, amount, status, created_at, status_at, in_webhook)
       select $4, $6, $7, $5, $8, $11, $9, $9, true from event where is_new and $10 = 'refund'
       on conflict (gateway, refund_id) do update set
         in_webhook = true, status = excluded.status, status_at = excluded.status_at
       where (excluded.status_at, excluded.status) >= (refunds.status_at, refunds.status)
     ), version as (
       select nextval('ledger_version') from event where is_new
     )
     select is_new, (select count(*) from version) as bumped,
       (select count(*) from payments where order_id = $7 and status = 'captured' and payment_id <> $5
          and paid_at between $9::timestamptz - interval '10 days' and $9::timestamptz + interval '10 days') as charges
     from event`,
    [factKey, e.id, e.type, gateway, payment_id, refund_id ?? null, order_id, amount, at, kind, status],
  );

  if (row!.is_new && e.type === "refund.failed")
    await queueAlert(`refund-failed:${gateway}:${refund_id}`, `Refund failed: ${formatInr(amount)}`, `Order ${order_id}, payment ${payment_id}. The customer has not been paid back.`);
  if (row!.is_new && e.type === "payment.captured" && order_id && row!.charges > 0)
    await queueAlert(`double-charge:${gateway}:${payment_id}`, `Possible double charge: ${formatInr(amount)}`, `Order ${order_id} was charged again as ${payment_id}.`);
  return row!.is_new;
}

export async function webhookStats() {
  const [events] = await query<{ received: number; unique: number; late: number; last_received_at: Date | null }>(
    `select coalesce(sum(deliveries), 0)::bigint as received, count(*) as unique, max(last_received_at) as last_received_at,
       count(*) filter (where occurred_at < latest_before) as late
     from (select *, max(occurred_at) over (partition by order_id order by seq rows between unbounded preceding and 1 preceding) as latest_before from webhook_events) e`,
  );
  const rejections = await query<{ reason: string; count: number; last_seen: Date }>(
    `select reason, sum(count)::bigint as count, max(last_seen) as last_seen from webhook_rejections group by reason order by 2 desc`,
  );
  const byType = await query<{ type: string; gateway: string; count: number; amount: number }>(
    `select type, gateway, count(*) as count, sum(amount)::bigint as amount from webhook_events group by 1, 2 order by 1, 2`,
  );
  const { received, unique, late, last_received_at } = events!;
  return {
    received, unique, repeated: received - unique, late, lastReceivedAt: last_received_at,
    rejected: rejections.reduce((total, r) => total + r.count, 0), rejections, byType,
  };
}

export async function recentEvents(limit = 50) {
  return query<{ type: string; gateway: string; payment_id: string; refund_id: string | null; order_id: string; amount: number; occurred_at: Date; deliveries: number }>(
    `select type, gateway, payment_id, refund_id, order_id, amount, occurred_at, deliveries from webhook_events order by seq desc limit $1`,
    [limit],
  );
}
