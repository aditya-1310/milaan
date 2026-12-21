import { describe, expect, it } from "vitest";
import { reconcile } from "@/domain/reconcile";
import { matchBankRefs } from "@/domain/bank";
import type { Facts } from "@/domain/facts";
import { Month, noon } from "./support/month";

const PERIOD = "2026-11";

function run(facts: Facts, asOf?: string) {
  const result = reconcile(facts, { period: PERIOD, asOf });
  expect(result.walk.difference, "the walk must always tie out").toBe(0);
  return result;
}

const flags = (facts: Facts) => run(facts).exceptions.map((e) => [e.type, e.orderId, e.paymentId, e.amount]);

/** A healthy background so coverage (how far each file reaches) is never what is being tested. */
function month() {
  const m = new Month();
  for (const gateway of ["razorpay", "cashfree"]) {
    m.prepaid("2026-11-02", 999_00, { gateway });
    m.prepaid("2026-11-30", 499_00, { gateway });
  }
  m.remit(m.cod("2026-11-02", 700_00));
  m.remit(m.cod("2026-11-28", 700_00));
  return m;
}

describe("a clean month", () => {
  it("raises nothing", () => expect(flags(month().close())).toEqual([]));

  it("adds up", () => {
    const { walk } = run(month().close());
    expect(walk.expected).toBe(2 * (999_00 + 499_00) + 2 * 700_00);
    expect(walk.missing).toBe(0);
    expect(walk.received).toBe(walk.expected - walk.fees);
  });
});

describe("customer payments", () => {
  it("ignores a failed attempt that was retried successfully", () => {
    const m = month();
    const order = m.order("2026-11-10", 500_00);
    m.pay(order, { status: "failed" });
    m.settle(m.pay(order, { at: order.placedAt + 120_000 }));
    expect(flags(m.close())).toEqual([]);
  });

  it("flags an order marked paid whose only attempts failed", () => {
    const m = month();
    const order = m.order("2026-11-10", 500_00);
    m.pay(order, { status: "failed" });
    const last = m.pay(order, { status: "failed", at: order.placedAt + 120_000 });
    expect(flags(m.close())).toEqual([["PAID_ORDER_PAYMENT_FAILED", order.orderId, last.paymentId, 500_00]]);
  });

  it("flags an order marked paid with no payment attempt at all", () => {
    const m = month();
    const order = m.order("2026-11-10", 500_00);
    expect(flags(m.close())).toEqual([["PAID_ORDER_NO_PAYMENT", order.orderId, "", 500_00]]);
  });

  it("does not expect money for an abandoned checkout", () => {
    const m = month();
    const order = m.order("2026-11-10", 500_00, { financialStatus: "pending", fulfillmentStatus: "unfulfilled", deliveryStatus: "", deliveredOn: null });
    m.pay(order, { status: "failed" });
    expect(flags(m.close())).toEqual([]);
  });

  it("flags the second capture of a double charge", () => {
    const m = month();
    const { order } = m.prepaid("2026-11-10", 500_00);
    const second = m.pay(order, { at: order.placedAt + 300_000 });
    m.settle(second);
    expect(flags(m.close())).toEqual([["DUPLICATE_PAYMENT", order.orderId, second.paymentId, 500_00]]);
  });

  it.each(["first", "second"])("stays quiet when the %s charge of a pair was already refunded", (which) => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 500_00);
    const second = m.pay(order, { at: order.placedAt + 300_000 });
    m.settle(second);
    m.refund(which === "first" ? payment : second, "2026-11-12");
    expect(flags(m.close())).toEqual([]);
  });

  it("reports only the unrefunded part of a double charge", () => {
    const m = month();
    const { order } = m.prepaid("2026-11-10", 500_00);
    const second = m.pay(order, { at: order.placedAt + 300_000 });
    m.settle(second);
    m.refund(second, "2026-11-12", { amount: 200_00 });
    expect(flags(m.close())).toEqual([["DUPLICATE_PAYMENT", order.orderId, second.paymentId, 300_00]]);
  });

  it("raises one exception, not two, when the refund of a double charge fails", () => {
    const m = month();
    const { order } = m.prepaid("2026-11-10", 500_00);
    const second = m.pay(order, { at: order.placedAt + 300_000 });
    m.settle(second);
    m.refund(second, "2026-11-12", { status: "failed" });
    expect(flags(m.close())).toEqual([["REFUND_FAILED", order.orderId, second.paymentId, 500_00]]);
  });

  it("accepts an order paid in two parts", () => {
    const m = month();
    const order = m.order("2026-11-10", 500_00);
    m.settle(m.pay(order, { amount: 200_00 }));
    m.settle(m.pay(order, { amount: 300_00, at: order.placedAt + 90_000 }));
    expect(flags(m.close())).toEqual([]);
  });

  it.each([[450_00, 50_00], [560_00, 60_00]])("flags a capture of %i against an order of 50000", (amount, gap) => {
    const m = month();
    const order = m.order("2026-11-10", 500_00);
    const payment = m.pay(order, { amount });
    m.settle(payment);
    expect(flags(m.close())).toEqual([["PAYMENT_AMOUNT_MISMATCH", order.orderId, payment.paymentId, gap]]);
  });

  it("flags a captured payment whose order does not exist", () => {
    const m = month();
    const payment = m.pay({ orderId: "PG999999", placedAt: noon("2026-11-10"), total: 500_00, gateway: "razorpay" });
    m.settle(payment);
    expect(flags(m.close())).toEqual([["PAYMENT_WITHOUT_ORDER", "PG999999", payment.paymentId, 500_00]]);
  });

  it("leaves a payment taken after midnight IST on the 1st to next month", () => {
    const m = month();
    m.pay({ orderId: "PG120001", placedAt: Date.parse("2026-11-30T20:00:00Z"), total: 500_00, gateway: "razorpay" });
    const result = run(m.close());
    expect(result.exceptions).toEqual([]);
    expect(result.cleared.find((c) => c.code === "OTHER_MONTH")).toMatchObject({ count: 1, amount: 500_00 });
  });

  it("ignores free replacement orders", () => {
    const m = month();
    m.order("2026-11-10", 0, { method: "none", gateway: "", tags: "replacement" });
    expect(flags(m.close())).toEqual([]);
  });
});

describe("gateway exports cut in UTC", () => {
  it("recognises a payout for a payment the export left out, by amount and date", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-01", 799_20);
    m.facts.payments.splice(m.facts.payments.indexOf(payment), 1);
    const result = run(m.close());
    expect(result.exceptions).toEqual([]);
    expect(result.cleared.find((c) => c.code === "INFERRED_PAYMENT")).toMatchObject({ count: 1, amount: order.total });
  });

  it("does not guess when the export covers the moment the order was placed", () => {
    const m = month();
    const order = m.order("2026-11-10", 799_20);
    const failed = m.pay(order, { status: "failed" });
    m.line("razorpay", "payment", "pay_unknown", 799_20, "2026-11-12");
    expect(flags(m.close()).sort()).toEqual([
      ["PAID_ORDER_PAYMENT_FAILED", order.orderId, failed.paymentId, 799_20],
      ["SETTLEMENT_WITHOUT_PAYMENT", "", "pay_unknown", 799_20],
    ]);
  });

  it("does not use an unrelated amount to excuse a missing payment", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-01", 799_20);
    m.facts.payments.splice(m.facts.payments.indexOf(payment), 1);
    order.total = 800_00;
    const result = run(m.close());
    expect(result.exceptions).toMatchObject([{ type: "PAID_ORDER_NO_PAYMENT", orderId: order.orderId }]);
    // This early in the month, a payout nobody recognises is for an October payment.
    expect(result.cleared.find((c) => c.code === "CARRIED_IN")).toMatchObject({ count: 1, amount: 799_20 });
  });
});

describe("settlements", () => {
  it("flags a capture that never appears in a payout", () => {
    const m = month();
    const order = m.order("2026-11-10", 500_00);
    const payment = m.pay(order);
    expect(flags(m.close())).toEqual([["PAYMENT_NOT_SETTLED", order.orderId, payment.paymentId, 500_00]]);
  });

  it("treats a capture still inside the payout window as in transit", () => {
    const m = month();
    const order = m.order("2026-11-30", 500_00);
    m.pay(order);
    const { exceptions, walk } = run(m.close());
    expect(exceptions).toEqual([]);
    expect(walk.inTransitGateway).toBe(500_00);
  });

  it("flags a payout that never reached the bank, net of fees", () => {
    const m = month();
    const { payment } = m.prepaid("2026-11-10", 500_00);
    const facts = m.close();
    const line = facts.settlements.find((s) => s.entityId === payment.paymentId)!;
    facts.bank = facts.bank.filter((b) => b.ref !== line.utr);
    expect(flags(facts)).toEqual([["SETTLEMENT_NOT_IN_BANK", "", line.settlementId, line.amount - line.fee - line.tax]]);
  });

  it("flags a payout that reached the bank short", () => {
    const m = month();
    const { payment } = m.prepaid("2026-11-10", 500_00);
    const facts = m.close();
    const line = facts.settlements.find((s) => s.entityId === payment.paymentId)!;
    facts.bank.find((b) => b.ref === line.utr)!.amount -= 25_00;
    expect(flags(facts)).toEqual([["BANK_CREDIT_SHORT", "", line.settlementId, 25_00]]);
  });

  it("flags the same payment paid out twice", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 500_00);
    m.settle(payment, "2026-11-15");
    expect(flags(m.close())).toEqual([["PAYMENT_SETTLED_TWICE", order.orderId, payment.paymentId, 500_00]]);
  });

  it("flags a payout for less than the customer paid", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 500_00);
    m.facts.settlements.find((s) => s.entityId === payment.paymentId)!.amount = 480_00;
    expect(flags(m.close())).toEqual([["SETTLEMENT_AMOUNT_MISMATCH", order.orderId, payment.paymentId, 20_00]]);
  });

  it("flags a fee well above that gateway's usual rate", () => {
    const m = month();
    for (let i = 0; i < 25; i++) m.prepaid("2026-11-12", 1000_00);
    const { order, payment } = m.prepaid("2026-11-10", 1000_00);
    const line = m.facts.settlements.find((s) => s.entityId === payment.paymentId)!;
    line.fee = payment.fee = 50_00;
    line.tax = payment.tax = 9_00;
    expect(flags(m.close())).toEqual([["GATEWAY_FEE_OVERCHARGED", order.orderId, payment.paymentId, 59_00 - 23_60]]);
  });

  it("flags a bank credit no payout or remittance explains", () => {
    const facts = month().close();
    facts.bank.unshift({ date: "2026-11-15", narration: "NEFT/UTR999/RAZORPAY SOFTWARE PVT LTD", ref: "UTR999", amount: 900_00, balance: 0 });
    expect(flags(facts)).toEqual([["UNMATCHED_BANK_CREDIT", "", "UTR999", 900_00]]);
  });
});

describe("cash on delivery", () => {
  it("flags a short remittance by AWB", () => {
    const m = month();
    const order = m.cod("2026-11-10", 700_00);
    const row = m.remit(order, { remitted: 600_00 });
    expect(flags(m.close())).toEqual([["COD_SHORT_REMITTANCE", order.orderId, row.awb, 100_00]]);
  });

  it("flags cash the courier has held longer than ten days", () => {
    const m = month();
    const order = m.cod("2026-11-10", 700_00);
    expect(flags(m.close())).toEqual([["COD_NOT_REMITTED", order.orderId, "", 700_00]]);
  });

  it.each([["2026-11-22", 0], ["2026-11-21", 1]])("counts ten days from delivery on %s", (deliveredOn, count) => {
    const m = month();
    m.cod("2026-11-10", 700_00, { deliveredOn });
    // The remittance file in this month reaches 9 December... for this test, 2 December.
    m.facts.remittances.forEach((r) => (r.remittedOn = r.remittedOn > "2026-12-02" ? "2026-12-02" : r.remittedOn));
    m.remit(m.cod("2026-11-20", 100_00), { on: "2026-12-02" });
    expect(flags(m.close())).toHaveLength(count);
  });

  it("does not expect cash for a parcel returned to origin", () => {
    const m = month();
    m.cod("2026-11-10", 700_00, { deliveryStatus: "rto", deliveredOn: null });
    const { exceptions, walk } = run(m.close());
    expect(exceptions).toEqual([]);
    expect(walk.inTransitCod).toBe(0);
  });

  it("flags cash remitted for an order we do not have", () => {
    const m = month();
    const row = m.remit(m.cod("2026-11-14", 700_00));
    m.facts.orders.pop();
    expect(flags(m.close())).toEqual([["COD_WITHOUT_ORDER", row.orderId, row.awb, 700_00]]);
  });

  it("flags the same order remitted twice", () => {
    const m = month();
    const order = m.cod("2026-11-10", 700_00);
    m.remit(order);
    const again = m.remit(order, { on: "2026-11-25" });
    expect(flags(m.close())).toEqual([["COD_EXCESS_REMITTANCE", order.orderId, again.awb, 700_00]]);
  });
});

describe("refunds and disputes", () => {
  it("accepts a normal refund", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 500_00, { financialStatus: "refunded" });
    m.refund(payment, "2026-11-14");
    expect(flags(m.close())).toEqual([]);
    expect(order.financialStatus).toBe("refunded");
  });

  it("flags a failed refund", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 500_00, { financialStatus: "refunded" });
    m.refund(payment, "2026-11-14", { status: "failed" });
    expect(flags(m.close())).toEqual([["REFUND_FAILED", order.orderId, payment.paymentId, 500_00]]);
  });

  it("forgets a failed refund once a retry goes through", () => {
    const m = month();
    const { payment } = m.prepaid("2026-11-10", 500_00, { financialStatus: "refunded" });
    m.refund(payment, "2026-11-14", { status: "failed" });
    m.refund(payment, "2026-11-16");
    expect(flags(m.close())).toEqual([]);
  });

  it("flags an order marked refunded with no refund behind it", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 500_00, { financialStatus: "refunded" });
    m.refund(m.prepaid("2026-11-10", 600_00).payment, "2026-11-12"); // so the refund register is known to be loaded
    expect(flags(m.close())).toEqual([["REFUND_MISSING", order.orderId, payment.paymentId, 500_00]]);
  });

  it.each([
    ["two halves", 500_00, [250_00, 250_00]],
    ["a larger one", 250_00, [500_00]],
  ])("drops a failed refund once it is made good by %s", (_, attempted, repaid) => {
    const m = month();
    const { payment } = m.prepaid("2026-11-10", 500_00, { financialStatus: "refunded" });
    m.refund(payment, "2026-11-12", { amount: attempted, status: "failed" });
    for (const amount of repaid) m.refund(payment, "2026-11-13", { amount });
    expect(flags(m.close())).toEqual([]);
  });

  it("counts only what is still owed after a smaller refund went through", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 1_000_00, { financialStatus: "partially_refunded" });
    m.refund(payment, "2026-11-12", { status: "failed" });
    m.refund(payment, "2026-11-13", { amount: 400_00 });
    expect(flags(m.close())).toEqual([["REFUND_FAILED", order.orderId, payment.paymentId, 600_00]]);
  });

  it("does not ask for a refund on a cancelled order the customer already won back by dispute", () => {
    const m = month();
    m.refund(m.prepaid("2026-11-10", 600_00, { financialStatus: "refunded" }).payment, "2026-11-12");
    const { order, payment } = m.prepaid("2026-11-10", 500_00, { financialStatus: "voided" });
    m.dispute(payment, "2026-11-14", "lost");
    expect(flags(m.close())).toEqual([["CHARGEBACK", order.orderId, payment.paymentId, 500_00]]);
  });

  it("ignores a failed repeat of a refund that already went through in full", () => {
    const m = month();
    const { payment } = m.prepaid("2026-11-10", 500_00, { financialStatus: "refunded" });
    m.refund(payment, "2026-11-12");
    m.refund(payment, "2026-11-13", { status: "failed" });
    expect(flags(m.close())).toEqual([]);
  });

  it("still flags a failed partial refund after a different partial one went through", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 500_00, { financialStatus: "partially_refunded" });
    m.refund(payment, "2026-11-12", { amount: 100_00 });
    m.refund(payment, "2026-11-13", { amount: 100_00, status: "failed" });
    expect(flags(m.close())).toEqual([["REFUND_FAILED", order.orderId, payment.paymentId, 100_00]]);
  });

  it("flags refunds that add up to more than the customer paid", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 500_00, { financialStatus: "refunded" });
    m.refund(payment, "2026-11-12");
    m.refund(payment, "2026-11-13");
    expect(flags(m.close())).toEqual([["REFUND_EXCEEDS_PAYMENT", order.orderId, payment.paymentId, 500_00]]);
  });

  it("flags a cancelled order whose payment was kept", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 500_00, { financialStatus: "voided" });
    m.refund(m.prepaid("2026-11-10", 600_00, { financialStatus: "refunded" }).payment, "2026-11-12");
    expect(flags(m.close())).toEqual([["REFUND_MISSING", order.orderId, payment.paymentId, 500_00]]);
  });

  it("accepts a deduction for a won dispute once it is given back", () => {
    const m = month();
    const { payment } = m.prepaid("2026-11-10", 500_00);
    const dispute = m.dispute(payment, "2026-11-14", "won", true);
    expect(flags(m.close())).toHaveLength(1);
    m.line("razorpay", "adjustment", dispute.disputeId, 500_00, "2026-11-20");
    expect(flags(m.close())).toEqual([]);
  });

  it("puts early deductions down to last month when last month is not loaded", () => {
    const m = month();
    m.refund(m.prepaid("2026-11-10", 600_00, { financialStatus: "refunded" }).payment, "2026-11-12");
    m.dispute(m.prepaid("2026-11-10", 600_00).payment, "2026-11-14", "won");
    m.line("razorpay", "refund", "rfnd_october", -300_00, "2026-11-04");
    m.line("cashfree", "adjustment", "disp_october", -300_00, "2026-11-10");
    m.line("razorpay", "adjustment", "disp_unknown", -300_00, "2026-11-25");
    expect(flags(m.close())).toEqual([["UNKNOWN_DEDUCTION", "", "disp_unknown", 300_00]]);
  });

  it("says so when there is no register to check deductions against", () => {
    const m = month();
    m.line("razorpay", "adjustment", "disp_unknown", -300_00, "2026-11-25");
    const result = run(m.close());
    expect(result.exceptions).toEqual([]);
    expect(result.cleared.find((c) => c.code === "UNCHECKED_DEDUCTION")).toMatchObject({ count: 1, amount: 300_00 });
  });

  it("does not call a refund missing when looking back to a day before it was made", () => {
    const m = month();
    m.refund(m.prepaid("2026-11-08", 600_00).payment, "2026-11-09");
    m.refund(m.prepaid("2026-11-10", 500_00, { financialStatus: "refunded" }).payment, "2026-11-20");
    expect(run(m.close(), "2026-11-15").exceptions.map((e) => e.type)).not.toContain("REFUND_MISSING");
  });

  it("flags a refund marked processed that no payout deducted", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 500_00, { financialStatus: "refunded" });
    m.refund(payment, "2026-11-14", { settled: false });
    expect(flags(m.close())).toEqual([["REFUND_NOT_IN_SETTLEMENT", order.orderId, payment.paymentId, 500_00]]);
  });

  it.each([["open", 1], ["lost", 1], ["won", 0]] as const)("handles a dispute that is %s", (status, count) => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 500_00);
    m.dispute(payment, "2026-11-20", status);
    expect(flags(m.close())).toEqual(count ? [["CHARGEBACK", order.orderId, payment.paymentId, 500_00]] : []);
  });

  it("flags money deducted for a dispute we won", () => {
    const m = month();
    const { order, payment } = m.prepaid("2026-11-10", 500_00);
    m.dispute(payment, "2026-11-20", "won", true);
    expect(flags(m.close())).toEqual([["DISPUTE_WRONGLY_DEDUCTED", order.orderId, payment.paymentId, 500_00]]);
  });
});

describe("incomplete evidence", () => {
  it("does not call orders unpaid before any payment data has arrived", () => {
    const m = month();
    const facts = { ...m.close(), payments: [], settlements: [], bank: [], remittances: [] };
    const { exceptions, walk } = run(facts);
    expect(exceptions).toEqual([]);
    expect(walk.received).toBe(0);
    expect(walk.awaitingData).toBeGreaterThan(0);
  });

  it("does not call payments orphans before the order file has arrived", () => {
    const facts = { ...month().close(), orders: [] };
    expect(flags(facts).filter(([t]) => t === "PAYMENT_WITHOUT_ORDER")).toEqual([]);
  });

  it("counts nothing as received on the gateway's word alone", () => {
    const facts = { ...month().close(), bank: [] };
    const { walk, exceptions } = run(facts);
    expect(walk.received).toBe(0);
    expect(exceptions).toEqual([]);
  });

  it("can look back to an earlier day", () => {
    const facts = month().close();
    const { walk, exceptions } = run(facts, "2026-11-03");
    expect(exceptions).toEqual([]);
    expect(walk.expected).toBe(2 * 999_00 + 700_00);
    expect(walk.inTransitCod).toBe(700_00);
  });
});

describe("cash orders with no delivery date", () => {
  it("waits a month, then asks the courier", () => {
    const m = month();
    const lost = m.cod("2026-11-03", 700_00, { deliveryStatus: "in_transit", deliveredOn: null });
    m.cod("2026-11-20", 400_00, { deliveryStatus: "in_transit", deliveredOn: null });
    m.remit(m.cod("2026-11-25", 300_00), { on: "2026-12-09" });
    const result = run(m.close());
    expect(result.exceptions).toMatchObject([{ type: "COD_NOT_REMITTED", orderId: lost.orderId, amount: 700_00 }]);
    expect(result.walk.inTransitCod).toBe(400_00);
  });
});

it("does not chase a courier for a cash order that was never sent out", () => {
  const m = month();
  m.cod("2026-11-03", 800_00, { fulfillmentStatus: "unfulfilled", deliveryStatus: "", deliveredOn: null });
  m.remit(m.cod("2026-11-25", 300_00), { on: "2026-12-09" });
  const result = run(m.close());
  expect(result.exceptions).toEqual([]);
  expect(result.cleared.find((c) => c.code === "NOT_COLLECTIBLE")).toMatchObject({ count: 1, amount: 800_00 });
});

describe("bank narrations", () => {
  it("does not mistake a longer reference, or a missing one, for a payout's", () => {
    const facts = month().close();
    const [payout] = facts.settlements;
    const longer = { date: "2026-11-15", narration: `NEFT/${payout!.utr}9/RAZORPAY`, ref: `${payout!.utr}9`, amount: 777_00, balance: 0 };
    const [matched] = matchBankRefs({ ...facts, bank: [longer] });
    expect(matched!.ref).toBe(longer.ref);
    const tax = facts.bank.find((b) => b.ref === "")!;
    expect(matchBankRefs({ ...facts, settlements: [{ ...payout!, utr: "-" }], bank: [tax] })[0]!.ref).toBe("");
  });


  const styles: [string, (ref: string) => string][] = [
    ["lower case", (ref) => `neft/${ref.toLowerCase()}/cashfree`],
    ["dashes", (ref) => `NEFT-${ref}-CASHFREE`],
    ["a bank reference first", (ref) => `NEFT/N309221/${ref}/CASHFREE`],
    ["a suffix", (ref) => `NEFT/${ref}-1/CASHFREE`],
    ["a cut separator", (ref) => `NEFT ${ref.replaceAll("-", "")} CASHFREE`],
  ];
  it.each(styles)("finds the reference written with %s", (_, write) => {
    const facts = month().close();
    for (const line of facts.bank) if (line.ref) Object.assign(line, { narration: write(line.ref), ref: write(line.ref).split("/")[1] ?? "" });
    expect(flags({ ...facts, bank: matchBankRefs(facts) })).toEqual([]);
  });

  it("notices money from a known courier that no report mentions", () => {
    const m = month();
    m.remit(m.cod("2026-11-20", 700_00), { on: "2026-12-09" });
    const facts = m.close();
    facts.bank.push({ date: "2026-11-15", narration: "NEFT/X991/DELHIVERY LTD", ref: "X991", amount: 900_00, balance: 0 });
    expect(flags(facts)).toEqual([["UNMATCHED_BANK_CREDIT", "", "X991", 900_00]]);
  });
});

describe("month after month", () => {
  it("clears November's in-transit cash when December's files arrive", () => {
    const m = month();
    const late = m.cod("2026-11-29", 700_00, { deliveredOn: "2026-12-05" });
    expect(run(m.close()).walk.inTransitCod).toBe(700_00);
    m.remit(late, { on: "2026-12-14" });
    const { walk, exceptions } = run(m.close());
    expect(walk.inTransitCod).toBe(0);
    expect(exceptions).toEqual([]);
  });

  it("keeps two months apart even when they reuse order numbers", () => {
    const november = month().close();
    const december = new Month("T");
    for (const gateway of ["razorpay", "cashfree"]) {
      december.prepaid("2026-12-02", 111_00, { gateway });
      december.prepaid("2026-12-20", 222_00, { gateway });
    }
    const other = december.close();
    // Order numbers collide by construction; gateway and payout IDs are globally unique in real life.
    const relabel = JSON.parse(JSON.stringify(other).replaceAll("pay_T", "pay_D").replaceAll("setl_T", "setl_D")) as Facts;
    const both = Object.fromEntries(
      Object.keys(november).map((k) => [k, [...november[k as keyof Facts], ...relabel[k as keyof Facts]]]),
    ) as unknown as Facts;
    expect(flags(both)).toEqual([]);
    const dec = reconcile(both, { period: "2026-12" });
    expect(dec.exceptions).toEqual([]);
    expect(dec.walk).toMatchObject({ expected: 666_00, difference: 0 });
  });
});
