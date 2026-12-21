import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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

describe("the real emitter", () => {
  it("leaves the right state after a full November replay, twice, with different seeds", async () => {
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const request = new Request("http://test", { method: "POST", body: Buffer.concat(chunks), headers: req.headers as Record<string, string> });
      const { status, body } = await receiveWebhook(request, SECRET);
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

    const replay = (seed: number) =>
      new Promise<string>((resolve, reject) => {
        const emitter = spawn("python", ["data/2026-11/webhook_emitter.py", "--url", url, "--secret", SECRET, "--seed", String(seed)]);
        let output = "";
        emitter.stdout.on("data", (d) => (output += d));
        emitter.stderr.on("data", (d) => (output += d));
        emitter.on("error", reject);
        emitter.on("close", () => resolve(output));
      });
    const state = async () => ({
      payments: await query(`select gateway, status, count(*) as n, sum(amount) as total from payments group by 1, 2 order by 1, 2`),
      refunds: await query(`select status, count(*) as n, sum(amount) as total from refunds group by 1 order by 1`),
      forged: await query(`select 1 from payments where payment_id like 'pay_FORGED%'`),
    });

    // Two emitters at once also exercises concurrent delivery.
    const outputs = await Promise.all([replay(7), replay(8)]);
    server.close();
    for (const output of outputs) expect(output).toMatch(/Non-2xx: 1\. Still failing after retries: 0\./);

    const after = await state();
    expect(after.forged).toEqual([]);
    expect(after.payments).toMatchObject([
      { gateway: "cashfree", status: "captured", n: 984 },
      { gateway: "cashfree", status: "failed", n: 57 },
      { gateway: "razorpay", status: "captured", n: 2388 },
      { gateway: "razorpay", status: "failed", n: 142 },
    ]);
    expect(after.refunds).toMatchObject([{ status: "failed", n: 4 }, { status: "processed", n: 44 }]);
    expect(await webhookStats()).toMatchObject({ unique: 3619, rejected: 2 });
  }, 120_000);
});
