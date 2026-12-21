import type { Facts, Gateway, Order, Payment } from "@/domain/facts";
import { addDays, istDate, istMidnight } from "@/domain/time";

const RATE = { razorpay: 0.02, cashfree: 0.019 } as const;
const LAG = { razorpay: 2, cashfree: 1 } as const;

export function charges(gateway: Gateway, amount: number) {
  const fee = Math.round(amount * RATE[gateway]);
  return { fee, tax: Math.round(fee * 0.18) };
}

export const noon = (date: string) => istMidnight(date) + 12 * 3_600_000;

export function emptyFacts(): Facts {
  return { orders: [], payments: [], refunds: [], chargebacks: [], settlements: [], remittances: [], bank: [] };
}

/**
 * Builds a month the way the real world does: things happen to orders, then `close()` works out
 * which payouts and bank credits follow. Tests break one link and check what the engine says.
 */
export class Month {
  readonly facts = emptyFacts();
  private seq = 0;

  constructor(readonly prefix = "T", readonly lastDay = "2026-12-09") {}

  private id(kind: string) {
    return `${kind}_${this.prefix}${String(++this.seq).padStart(5, "0")}`;
  }

  order(on: string, total: number, over: Partial<Order> = {}): Order {
    const order: Order = {
      orderId: this.id("PG"),
      placedAt: noon(on),
      total,
      method: "prepaid",
      gateway: "razorpay",
      financialStatus: "paid",
      fulfillmentStatus: "fulfilled",
      deliveryStatus: "delivered",
      deliveredOn: addDays(on, 4),
      tags: "",
      ...over,
    };
    this.facts.orders.push(order);
    return order;
  }

  pay(order: Pick<Order, "orderId" | "placedAt" | "total" | "gateway">, over: Partial<Payment> = {}): Payment {
    const gateway = (over.gateway ?? order.gateway) as Gateway;
    const amount = over.amount ?? order.total;
    const payment: Payment = {
      gateway,
      paymentId: this.id("pay"),
      orderId: order.orderId,
      amount,
      status: "captured",
      method: "upi",
      ...charges(gateway, amount),
      at: order.placedAt + 60_000,
      ...over,
    };
    if (payment.status === "failed") payment.fee = payment.tax = 0;
    this.facts.payments.push(payment);
    return payment;
  }

  settle(payment: Payment, on = addDays(istDate(payment.at), LAG[payment.gateway])) {
    const { fee, tax } = charges(payment.gateway, payment.amount);
    this.line(payment.gateway, "payment", payment.paymentId, payment.amount, on, fee, tax);
  }

  line(gateway: Gateway, type: "payment" | "refund" | "adjustment", entityId: string, amount: number, on: string, fee = 0, tax = 0) {
    const settlementId = `setl_${this.prefix}_${gateway}_${on}`;
    this.facts.settlements.push({
      gateway, settlementId, type, entityId, amount, fee, tax, settledOn: on, utr: `UTR-${settlementId}`,
    });
  }

  refund(payment: Payment, on: string, over: { amount?: number; status?: "processed" | "failed"; settled?: boolean } = {}) {
    const refund = {
      refundId: this.id("rfnd"),
      gateway: payment.gateway,
      orderId: payment.orderId,
      paymentId: payment.paymentId,
      amount: over.amount ?? payment.amount,
      status: over.status ?? ("processed" as const),
      at: noon(on),
    };
    this.facts.refunds.push(refund);
    if (refund.status === "processed" && over.settled !== false)
      this.line(payment.gateway, "refund", refund.refundId, -refund.amount, addDays(on, 1));
    return refund;
  }

  dispute(payment: Payment, on: string, status: "open" | "won" | "lost", deducted = status !== "won") {
    const chargeback = {
      disputeId: this.id("disp"), gateway: payment.gateway, paymentId: payment.paymentId,
      amount: payment.amount, reason: "fraudulent", status, openedOn: on,
    };
    this.facts.chargebacks.push(chargeback);
    if (deducted) this.line(payment.gateway, "adjustment", chargeback.disputeId, -payment.amount, addDays(on, 1));
    return chargeback;
  }

  remit(order: Order, over: { remitted?: number; collected?: number; on?: string } = {}) {
    const on = over.on ?? addDays(order.deliveredOn!, 7);
    const collected = over.collected ?? order.total;
    const row = {
      courier: "Delhivery", awb: this.id("awb"), orderId: order.orderId, collected,
      remitted: over.remitted ?? collected, ref: `DEL-REM-${this.prefix}-${on}`, remittedOn: on,
    };
    this.facts.remittances.push(row);
    return row;
  }

  prepaid(on: string, total: number, over: Partial<Order> = {}) {
    const order = this.order(on, total, over);
    const payment = this.pay(order);
    this.settle(payment);
    return { order, payment };
  }

  cod(on: string, total: number, over: Partial<Order> = {}) {
    return this.order(on, total, { method: "cod", gateway: "", financialStatus: "pending", ...over });
  }

  /** Banks every payout and remittance in full, then lets the caller tamper with the result. */
  close(): Facts {
    const batches = new Map<string, { on: string; amount: number }>();
    const add = (ref: string, on: string, amount: number) => {
      const batch = batches.get(ref) ?? { on, amount: 0 };
      batch.amount += amount;
      batches.set(ref, batch);
    };
    for (const s of this.facts.settlements) add(s.utr, s.settledOn, s.amount - s.fee - s.tax);
    for (const r of this.facts.remittances) add(r.ref, r.remittedOn, r.remitted);

    let balance = 1_00_00_000;
    this.facts.bank = [...batches]
      .sort((a, b) => a[1].on.localeCompare(b[1].on))
      .map(([ref, { on, amount }]) => ({
        date: on, narration: `NEFT/${ref}/TEST`, ref, amount, balance: (balance += amount),
      }));
    this.facts.bank.push({
      date: this.lastDay, narration: "ACH/GST PAYMENT", ref: "", amount: -5_00_000, balance: balance - 5_00_000,
    });
    return this.facts;
  }
}
