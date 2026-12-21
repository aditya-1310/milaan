import { describe, expect, it } from "vitest";
import { reconcile } from "@/domain/reconcile";
import { addDays } from "@/domain/time";
import { Month } from "./support/month";

/** mulberry32: small, seedable, good enough to shuffle faults around. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A month we have never seen: random orders, random faults, and a record of what was planted. */
function strangeMonth(seed: number) {
  const next = random(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const m = new Month(`S${seed}`, "2027-03-12");
  const planted: string[] = [];
  const plant = (type: string, orderId: string, id: string, amount: number) => planted.push([type, orderId, id, amount].join());

  // Anchors so every file reaches the end of the period.
  for (const gateway of ["razorpay", "cashfree"]) m.prepaid("2027-02-28", 1000_00, { gateway });
  m.remit(m.cod("2027-02-26", 1000_00), { on: "2027-03-12" });

  for (let i = 0; i < 400; i++) {
    const on = addDays("2027-02-01", int(0, 24));
    const total = int(300_00, 5000_00);
    const gateway = next() < 0.6 ? "razorpay" : "cashfree";

    if (next() < 0.3) {
      const order = m.cod(on, total);
      const roll = next();
      if (roll < 0.05) plant("COD_NOT_REMITTED", order.orderId, "", total);
      else if (roll < 0.1) plant("COD_SHORT_REMITTANCE", order.orderId, m.remit(order, { remitted: total - 100_00 }).awb, 100_00);
      else m.remit(order);
      continue;
    }

    const roll = next();
    if (roll < 0.03) {
      const order = m.order(on, total, { gateway });
      plant("PAID_ORDER_PAYMENT_FAILED", order.orderId, m.pay(order, { status: "failed" }).paymentId, total);
      continue;
    }
    if (roll < 0.06) {
      const order = m.order(on, total, { gateway });
      plant("PAYMENT_NOT_SETTLED", order.orderId, m.pay(order).paymentId, total);
      continue;
    }
    const { order, payment } = m.prepaid(on, total, { gateway });
    if (roll < 0.09) {
      const second = m.pay(order, { at: order.placedAt + 240_000 });
      m.settle(second);
      if (next() < 0.5) m.refund(second, addDays(on, 2));
      else plant("DUPLICATE_PAYMENT", order.orderId, second.paymentId, total);
    } else if (roll < 0.12) {
      order.total += 75_00;
      plant("PAYMENT_AMOUNT_MISMATCH", order.orderId, payment.paymentId, 75_00);
    } else if (roll < 0.15) {
      order.financialStatus = "refunded";
      const failed = next() < 0.5;
      m.refund(payment, addDays(on, 3), { status: failed ? "failed" : "processed" });
      if (failed) plant("REFUND_FAILED", order.orderId, payment.paymentId, total);
    } else if (roll < 0.17) {
      const status = (["open", "won", "lost"] as const)[int(0, 2)]!;
      m.dispute(payment, addDays(on, 6), status);
      if (status !== "won") plant("CHARGEBACK", order.orderId, payment.paymentId, total);
    } else if (roll < 0.19) {
      m.facts.orders.splice(m.facts.orders.indexOf(order), 1);
      plant("PAYMENT_WITHOUT_ORDER", order.orderId, payment.paymentId, total);
    }
  }

  const facts = m.close();
  const net = (id: string) =>
    facts.settlements.filter((s) => s.settlementId === id).reduce((sum, l) => sum + l.amount - l.fee - l.tax, 0);
  // A payout of refunds alone nets negative and is carried forward, so it cannot go missing.
  const payouts = [...new Set(facts.settlements.map((s) => s.settlementId))].filter((id) => net(id) > 0);
  const lost = payouts[int(0, payouts.length - 1)]!;
  facts.bank = facts.bank.filter((b) => b.ref !== `UTR-${lost}`);
  plant("SETTLEMENT_NOT_IN_BANK", "", lost, net(lost));
  return { facts, planted };
}

describe("months the engine has never seen", () => {
  it.each(Array.from({ length: 40 }, (_, i) => i + 1))("seed %i: finds every planted fault, nothing else, and ties out", (seed) => {
    const { facts, planted } = strangeMonth(seed);
    const { exceptions, walk } = reconcile(facts, { period: "2027-02" });
    expect(exceptions.map((e) => [e.type, e.orderId, e.paymentId, e.amount].join()).sort()).toEqual(planted.sort());
    expect(walk.difference).toBe(0);
  });
});
