import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { query } from "@/server/db";
import { receiveWebhook, webhookStats } from "@/server/webhooks";
import { resetDatabase } from "./support/reset";

const SECRET = "test-secret";
const sign = (body: string, secret = SECRET) => createHmac("sha256", secret).update(body).digest("hex");

const event = (over: Record<string, unknown> = {}, data: Record<string, unknown> = {}) => ({
  id: "evt_1", type: "payment.captured", created_at: "2026-11-05T10:00:00+05:30",
  data: { gateway: "razorpay", payment_id: "pay_1", order_id: "PG1", amount: 799.2, ...data }, ...over,
});

function deliver(payload: unknown, { signature, header }: { signature?: string | null; header?: string } = {}) {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  const headers: Record<string, string> = { "content-type": "application/json", "x-event-id": header ?? "evt_1" };
  if (signature !== null) headers["x-signature"] = signature ?? sign(body);
  return receiveWebhook(new Request("http://test/webhooks/payments", { method: "POST", body, headers }), SECRET);
}

const payments = () => query(`select payment_id, order_id, amount, status from payments order by payment_id`);

beforeEach(resetDatabase);

describe("trust", () => {
  it.each([
    ["a wrong signature", { signature: sign("something else") }],
    ["the right body signed with the wrong secret", { signature: sign(JSON.stringify(event()), "guess") }],
    ["no signature", { signature: null }],
    ["a malformed signature", { signature: "zz" }],
  ])("rejects %s and stores nothing from it", async (_, options) => {
    expect((await deliver(event(), options)).status).toBe(401);
    expect(await payments()).toEqual([]);
    expect((await webhookStats()).rejected).toBe(1);
  });

  it("rejects a body changed after signing", async () => {
    const signature = sign(JSON.stringify(event()));
    expect((await deliver(event({}, { amount: 1 }), { signature })).status).toBe(401);
  });

  it("refuses everything when no secret is configured", async () => {
    const body = JSON.stringify(event());
    const request = new Request("http://test", { method: "POST", body, headers: { "x-signature": sign(body, "") } });
    expect((await receiveWebhook(request, "")).status).toBe(503);
  });

  it("answers 400 to signed nonsense", async () => {
    expect((await deliver("{not json")).status).toBe(400);
    expect((await deliver(event({}, { amount: "lots" }))).status).toBe(400);
    expect((await deliver(event({}, { gateway: "paypal" }))).status).toBe(400);
  });

  it("acknowledges signed event types it does not use, so the gateway stops retrying", async () => {
    expect((await deliver(event({ type: "order.created" }))).status).toBe(200);
    expect(await payments()).toEqual([]);
  });
});

describe("messy delivery", () => {
  it("applies a repeated event once", async () => {
    for (let i = 0; i < 3; i++) expect((await deliver(event())).status).toBe(200);
    expect(await payments()).toEqual([{ payment_id: "pay_1", order_id: "PG1", amount: 79920, status: "captured" }]);
    expect(await webhookStats()).toMatchObject({ received: 3, unique: 1, repeated: 2 });
  });

  it("applies twenty simultaneous copies once", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => deliver(event())));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await webhookStats()).toMatchObject({ received: 20, unique: 1 });
  });

  it("recognises the same fact under a new event ID", async () => {
    await deliver(event());
    await deliver(event({ id: "evt_replayed" }));
    expect(await webhookStats()).toMatchObject({ unique: 1, repeated: 1 });
  });

  it("does not drop a new fact that reuses an old event ID", async () => {
    await deliver(event());
    await deliver(event({ created_at: "2026-12-05T10:00:00+05:30" }, { payment_id: "pay_2", order_id: "PG2" }));
    expect(await payments()).toHaveLength(2);
  });

  it("counts an event as out of order only against its own order", async () => {
    const at = (time: string, order_id: string) => deliver(event({ created_at: `2026-11-05T${time}:00+05:30` }, { order_id, payment_id: `pay_${order_id}_${time}` }));
    await at("12:00", "PG1");
    await at("11:00", "PG2");
    expect(await webhookStats()).toMatchObject({ late: 0 });
    await at("11:30", "PG1");
    expect(await webhookStats()).toMatchObject({ late: 1 });
  });

  it("dates a payment by its capture when a failed attempt was reported first", async () => {
    await deliver(event({ type: "payment.failed", created_at: "2026-10-31T23:58:00+05:30" }));
    await deliver(event({ created_at: "2026-11-01T00:02:00+05:30" }));
    expect(await query(`select status, paid_at from payments`)).toEqual([{ status: "captured", paid_at: new Date("2026-11-01T00:02:00+05:30") }]);
  });

  it("does not let a late failure undo a capture", async () => {
    await deliver(event());
    await deliver(event({ type: "payment.failed", created_at: "2026-11-05T09:59:00+05:30" }));
    expect(await payments()).toMatchObject([{ status: "captured" }]);
  });

  it.each([["in order", false], ["out of order", true]])("ends with a refund's latest state when events arrive %s", async (_, swap) => {
    const failed = event({ type: "refund.failed", created_at: "2026-11-06T10:00:00+05:30" }, { refund_id: "r1", amount: 100 });
    const processed = event({ type: "refund.processed", created_at: "2026-11-07T10:00:00+05:30" }, { refund_id: "r1", amount: 100 });
    for (const e of swap ? [processed, failed] : [failed, processed]) await deliver(e);
    expect(await query(`select refund_id, status from refunds`)).toEqual([{ refund_id: "r1", status: "processed" }]);
  });
});

describe("raising alerts", () => {
  const raised = () => query<{ dedupe_key: string }>(`select dedupe_key from alerts order by 1`).then((rows) => rows.map((r) => r.dedupe_key));
  const failedRefund = event({ type: "refund.failed" }, { refund_id: "r1" });

  it("raises a failed refund once, and again if the first delivery died before saving it", async () => {
    await deliver(failedRefund);
    await deliver(failedRefund);
    expect(await raised()).toEqual(["refund-failed:razorpay:r1"]);
    await query(`delete from alerts`);
    await deliver(failedRefund);
    expect(await raised()).toEqual(["refund-failed:razorpay:r1"]);
  });

  it("raises a double charge once, even when both captures arrive together and repeat", async () => {
    const first = event({}, { payment_id: "pay_1" });
    const second = event({ created_at: "2026-11-05T10:04:00+05:30" }, { payment_id: "pay_2" });
    await Promise.all([first, second, second, first].map((e) => deliver(e)));
    await deliver(first);
    expect(await raised()).toEqual(["double-charge:razorpay:pay_2"]);
  });

  it("stays quiet for ordinary payments", async () => {
    await deliver(event());
    await deliver(event({}, { payment_id: "pay_9", order_id: "PG9" }));
    expect(await raised()).toEqual([]);
  });
});
