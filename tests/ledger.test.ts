import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { loadDirectory } from "@/domain/load";
import { reconcile } from "@/domain/reconcile";
import { importFile, listImports, removeImport } from "@/server/imports";
import { getReconciliation, listPeriods } from "@/server/ledger";
import { reviewException } from "@/server/reviews";
import { query } from "@/server/db";
import { receiveWebhook } from "@/server/webhooks";
import { createHmac } from "node:crypto";
import { resetDatabase } from "./support/reset";

const DATA = "data/2026-11";
const files = readdirSync(DATA).filter((f) => f.endsWith(".csv"));
const upload = (name: string) => importFile(name, readFileSync(`${DATA}/${name}`, "utf8"));
const uploadAll = async (names = files) => {
  for (const name of names) await upload(name);
};
const essence = (r: { walk: unknown; exceptions: { key: string; amount: number; explanation: string }[] }) => ({
  walk: r.walk, exceptions: r.exceptions.map(({ key, amount, explanation }) => ({ key, amount, explanation })),
});

beforeEach(resetDatabase);

describe("importing", () => {
  it("gives the same answer through the database as straight from the files, in any upload order", async () => {
    await uploadAll([...files].reverse());
    const direct = reconcile(loadDirectory(DATA).facts, { period: "2026-11" });
    expect(essence(await getReconciliation("2026-11"))).toEqual(essence(direct));
    expect(await listPeriods()).toEqual(["2026-11"]);
  });

  it("changes nothing when the same files are uploaded again", async () => {
    await uploadAll();
    const before = await getReconciliation("2026-11");
    await uploadAll();
    expect(essence(await getReconciliation("2026-11"))).toEqual(essence(before));
  });

  it("removes exactly what an upload added", async () => {
    await uploadAll();
    const refunds = (await listImports()).find((i) => i.source === "refunds")!;
    await removeImport(refunds.id);
    expect(await query(`select count(*) as n from refunds`)).toEqual([{ n: 0 }]);
    await upload("refunds.csv");
    expect((await getReconciliation("2026-11")).exceptions).toHaveLength(53);
  });

  it("keeps what earlier uploads said when a later, overlapping one is removed", async () => {
    const header = "refund_id,gateway,order_id,payment_id,amount,status,created_at";
    const line = (id: string, status: string) => `${id},razorpay,PG1,p1,10.00,${status},2026-11-05T10:00:00+05:30`;
    await importFile("first.csv", [header, line("r1", "failed"), line("r2", "processed"), ""].join("\n"));
    const second = await importFile("second.csv", [header, line("r1", "processed"), line("r3", "processed"), ""].join("\n"));
    await removeImport(second.id);
    expect(await query(`select refund_id, status from refunds order by 1`)).toEqual([{ refund_id: "r1", status: "failed" }, { refund_id: "r2", status: "processed" }]);
  });

  it("lists a file once however often it is uploaded", async () => {
    await upload("refunds.csv");
    await upload("refunds.csv");
    const imports = await listImports();
    expect(imports).toHaveLength(1);
    await removeImport(imports[0]!.id);
    expect(await query(`select count(*) as n from refunds`)).toEqual([{ n: 0 }]);
  });

  it("notices the very first change", async () => {
    await query(`alter sequence ledger_version restart`);
    expect((await getReconciliation("2026-11")).orderCount).toBe(0);
    await upload("store_orders.csv");
    expect((await getReconciliation("2026-11")).orderCount).toBe(5000);
  });

  it("stores nothing from a file it cannot recognise", async () => {
    await expect(importFile("x.csv", "a,b\n1,2\n")).rejects.toThrow(/not recognised/);
    expect(await listImports()).toEqual([]);
  });

  it("keeps good rows, and remembers which lines it set aside", async () => {
    const header = "refund_id,gateway,order_id,payment_id,amount,status,created_at";
    const result = await importFile("r.csv", `${header}\nr1,razorpay,PG1,p1,10.00,processed,2026-11-05T10:00:00+05:30\nr2,razorpay,PG1,p1,ten,processed,2026-11-05T10:00:00+05:30\n`);
    expect(result).toMatchObject({ rows: 1, rejected: [{ line: 3 }] });
  });
});

describe("webhooks and files together", () => {
  const events = readFileSync(`${DATA}/webhook_events.jsonl`, "utf8").trim().split("\n").map((line) => {
    const { event, at, ...data } = JSON.parse(line);
    return { id: "evt", type: event, created_at: at, data };
  });
  const send = async (list: typeof events) => {
    for (let i = 0; i < list.length; i += 100)
      await Promise.all(list.slice(i, i + 100).map((e) => {
        const body = JSON.stringify(e);
        const signature = createHmac("sha256", "s").update(body).digest("hex");
        return receiveWebhook(new Request("http://t", { method: "POST", body, headers: { "x-signature": signature } }), "s");
      }));
  };

  it.each([["before", true], ["after", false]])("agrees with the files when webhooks arrive %s them", async (_, first) => {
    if (first) await send(events);
    await uploadAll();
    if (!first) await send(events);
    const result = await getReconciliation("2026-11");
    const direct = reconcile(loadDirectory(DATA).facts, { period: "2026-11" });
    expect(essence(result)).toEqual(essence(direct));
    // The payments the UTC export left out are now known for certain instead of inferred.
    expect(result.cleared.find((c) => c.code === "INFERRED_PAYMENT")).toBeUndefined();
  });

  it("spots failed refunds and double charges from webhooks, before any gateway file", async () => {
    await upload("store_orders.csv");
    await send(events);
    const { exceptions, walk } = await getReconciliation("2026-11");
    const count = (type: string) => exceptions.filter((e) => e.type === type).length;
    expect(count("REFUND_FAILED")).toBe(4);
    expect(count("DUPLICATE_PAYMENT")).toBe(4);
    expect(count("PAID_ORDER_PAYMENT_FAILED")).toBe(5);
    expect(count("PAYMENT_WITHOUT_ORDER")).toBe(6);
    expect(count("PAYMENT_NOT_SETTLED")).toBe(0);
    expect(walk.received).toBe(0);
    expect(walk.difference).toBe(0);
  });
});

describe("reviewing", () => {
  it("keeps a decision attached to its exception when the month is reconciled again", async () => {
    await uploadAll();
    const [first] = (await getReconciliation("2026-11")).exceptions;
    await reviewException(first!.key, { status: "working", note: "Asked Razorpay, ticket 4411" });
    await reviewException(first!.key, { status: "resolved", note: "Credited on 14 Dec" });
    await upload("bank_statement.csv");
    const again = (await getReconciliation("2026-11")).exceptions.find((e) => e.key === first!.key)!;
    expect(again.review).toMatchObject({ status: "resolved", note: "Credited on 14 Dec" });
    expect(again.review!.history).toHaveLength(2);
  });
});
