import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { Facts } from "@/domain/facts";
import { loadDirectory } from "@/domain/load";
import { reconcile, type Reconciliation } from "@/domain/reconcile";
import { toCsv } from "@/domain/export";
import { formatPaise } from "@/domain/money";

let facts: Facts;
let result: Reconciliation;

beforeAll(() => {
  facts = loadDirectory("data/2026-11").facts;
  result = reconcile(facts, { period: "2026-11" });
});

describe("November 2026", () => {
  it("finds exactly the exceptions the independent script finds", () => {
    const expected = readFileSync("tests/fixtures/november-expected.csv", "utf8").trim().split(/\r?\n/).slice(1).sort();
    const actual = result.exceptions
      .map((e) => [e.type, e.orderId, e.paymentId, formatPaise(e.amount)].join(","))
      .sort();
    expect(actual).toEqual(expected);
  });

  it("ties out to the paisa", () => {
    const w = result.walk;
    expect(w.difference).toBe(0);
    expect(w.awaitingData).toBe(0);
    expect(w.expected).toBe(facts.orders.reduce((sum, o) => sum + o.total, 0));
    expect(w.shouldReachBank).toBe(w.received + w.inTransitGateway + w.inTransitCod + w.missing);
  });

  it("claims as received exactly what the bank statement shows, no more and no less", () => {
    // Four payouts were refunds only, and the bank lists them as negative credits.
    const credits = facts.bank.filter((b) => /RAZORPAY|CASHFREE|COD REMIT/.test(b.narration)).reduce((sum, b) => sum + b.amount, 0);
    expect(result.walk.received).toBe(credits);
  });

  it("explains the missing total with the listed exceptions", () => {
    const missing = result.exceptions.filter((e) => e.group === "missing").reduce((sum, e) => sum + e.amount, 0);
    expect(missing).toBe(result.walk.missing);
  });

  it("says what looked wrong but is not", () => {
    const cleared = Object.fromEntries(result.cleared.map((c) => [c.code, c.count]));
    expect(cleared).toMatchObject({
      INFERRED_PAYMENT: 22,
      REFUNDED_DUPLICATE: 4,
      REPLACEMENT_ORDER: 60,
      DISPUTE_WON: 1,
      OTHER_MONTH: 9,
      COD_WITHIN_TERMS: 163,
    });
  });

  it("exports the required columns with one explained row per exception", () => {
    const [header, ...rows] = toCsv(result.exceptions).trim().split("\n");
    expect(header).toBe("issue_type,order_id,payment_id,amount,explanation");
    expect(rows).toHaveLength(53);
    for (const e of result.exceptions) {
      expect(e.type).toMatch(/^[A-Z]+(_[A-Z]+)*$/);
      expect(e.amount).toBeGreaterThan(0);
      expect(e.explanation).toMatch(/^[^\n]+\.$/);
    }
  });

  it("does not depend on the order rows arrive in", () => {
    const shuffled = Object.fromEntries(
      Object.entries(facts).map(([k, rows]) => [k, [...rows].reverse()]),
    ) as unknown as Facts;
    expect(reconcile(shuffled, { period: "2026-11" })).toEqual(result);
  });
});
