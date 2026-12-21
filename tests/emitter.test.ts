import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { beforeEach, describe, expect, it } from "vitest";
import { query } from "@/server/db";
import { receiveWebhook, webhookStats } from "@/server/webhooks";
import { resetDatabase } from "./support/reset";

const SECRET = "test-secret";

beforeEach(resetDatabase);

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
