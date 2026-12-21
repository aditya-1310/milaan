import { beforeAll, describe, expect, it } from "vitest";
import type { Facts } from "@/domain/facts";
import { loadDirectory } from "@/domain/load";
import { reconcile } from "@/domain/reconcile";
import { trace } from "@/domain/trace";

let facts: Facts;
let find: (q: string) => ReturnType<typeof trace>;

beforeAll(() => {
  facts = loadDirectory("data/2026-11").facts;
  const { inferred } = reconcile(facts, { period: "2026-11" });
  find = (q) => trace(facts, inferred, "2026-11", q);
});

const story = (q: string) => {
  const result = find(q);
  if (result?.kind !== "order") throw new Error(`${q} did not lead to an order`);
  return result.steps.map((s) => [s.title, s.state]);
};

describe("following a rupee", () => {
  it("follows a prepaid order to the bank", () =>
    expect(story("PG103253")).toEqual([
      ["Order placed", "done"], ["Payment captured", "done"], ["Paid out by Cashfree", "done"], ["Reached the bank", "done"],
    ]));

  it("shows where a missing payout stopped", () => {
    const { settlements, payments } = facts;
    const line = settlements.find((s) => s.settlementId === "setl_t7rhN3EfRde7" && s.type === "payment")!;
    const order = payments.find((p) => p.paymentId === line.entityId)!.orderId;
    expect(story(order).at(-1)).toEqual(["Not on the bank statement", "problem"]);
  });

  it("shows both charges and the refund of a settled double charge", () => {
    const titles = story("PG100140").map(([title]) => title);
    expect(titles).toEqual(expect.arrayContaining(["Payment captured", "Charged again", "Refund sent"]));
    expect(titles).toContain("Refund deducted from a payout");
  });

  it("marks a second charge as the problem only while the customer is out of pocket", () => {
    expect(story("PG103813")).toContainEqual(["Charged again", "problem"]);
    expect(story("PG100140")).toContainEqual(["Charged again", "done"]);
  });

  it("follows cash from the doorstep to the bank, and stops where the courier did", () => {
    expect(story("PG102056").map(([t]) => t)).toEqual(["Order placed", "Delivered, cash collected", "Sent by Xpressbees", "Reached the bank"]);
    expect(story("PG101225").at(-1)).toEqual(["Not sent by the courier", "problem"]);
  });

  it.each([["pay_GGr4yY3pfPseKX", "PG103813"], ["rfnd_sfGP2HF2pVsJ", "PG104189"], ["905349757445", "PG102056"], ["disp_6STEu3KH9q", "PG100911"], [" pg103253 ", "PG103253"], ["pay_B7qtMcKir5gZvh", "PG101533"]])(
    "finds the order behind %s", (q, orderId) => expect(find(q)).toMatchObject({ kind: "order", orderId }));

  it.each(["84124710", "UTR919520984634"])("opens a payout by %s and shows the gap", (q) =>
    expect(find(q)).toMatchObject({ kind: "transfer", id: "84124710", sent: 23633_04, received: 23383_04 }));

  it("opens a courier remittance", () => expect(find("BLU-REM-70433")).toMatchObject({ kind: "transfer", sender: "Bluedart" }));
  it("returns nothing for an unknown reference", () => expect(find("nope")).toBeNull());
});
