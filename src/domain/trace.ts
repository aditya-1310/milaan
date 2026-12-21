import type { Facts, Gateway, Order, Payment, SettlementLine } from "./facts";
import { formatInr } from "./money";
import { TERMS } from "./rules";
import { addDays, formatDate, istDate, periodOf } from "./time";

export interface Step {
  on: string | null;
  title: string;
  detail: string;
  amount: number | null;
  state: "done" | "waiting" | "problem";
}

export interface OrderTrail {
  kind: "order";
  orderId: string;
  total: number | null;
  method: string;
  storeStatus: string;
  steps: Step[];
}

export interface Transfer {
  kind: "transfer";
  id: string;
  ref: string;
  sender: string;
  sentOn: string;
  sent: number;
  received: number | null;
  receivedOn: string | null;
  lines: { reference: string; kind: string; amount: number; charges: number }[];
}

const GATEWAY_NAME: Record<Gateway, string> = { razorpay: "Razorpay", cashfree: "Cashfree" };
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Accepts any reference finance might have in hand: order, payment, refund, dispute, AWB, payout or UTR. */
export function trace(facts: Facts, inferred: Payment[], period: string, search: string): OrderTrail | Transfer | null {
  const q = search.trim();
  if (!q) return null;
  const payments = [...facts.payments, ...inferred];
  const inPeriod = (o: Order) => periodOf(istDate(o.placedAt)) === period;

  const payment =
    payments.find((p) => same(p.paymentId, q)) ??
    byPaymentId(facts.refunds.find((r) => same(r.refundId, q))?.paymentId) ??
    byPaymentId(facts.chargebacks.find((c) => same(c.disputeId, q))?.paymentId);
  function byPaymentId(id: string | undefined) {
    return id === undefined ? undefined : payments.find((p) => p.paymentId === id);
  }
  const orderId = payment?.orderId ?? facts.remittances.find((r) => same(r.awb, q))?.orderId ?? q;
  const order = facts.orders.filter((o) => same(o.orderId, orderId)).sort((a, b) => Number(inPeriod(b)) - Number(inPeriod(a)))[0];
  if (order || payment) return followOrder(facts, payments, order, payment);
  return findTransfer(facts, q);
}

function followOrder(facts: Facts, all: Payment[], order: Order | undefined, single: Payment | undefined): OrderTrail {
  const steps: Step[] = [];
  const bankByRef = new Map(facts.bank.filter((b) => b.ref).map((b) => [b.ref, b]));
  const bankThrough = facts.bank.reduce((max, b) => (b.date > max ? b.date : max), "");

  const reachBank = (ref: string, sentOn: string, whole: number) => {
    const credit = bankByRef.get(ref);
    if (credit) {
      const short = whole - credit.amount;
      steps.push({
        on: credit.date, title: short > 0 ? "Reached the bank, but short" : "Reached the bank",
        detail: short > 0 ? `${ref} was ${formatInr(short)} short on the whole transfer of ${formatInr(whole)}` : `Inside the transfer ${ref} of ${formatInr(whole)}`,
        amount: null, state: short > 0 ? "problem" : "done",
      });
    } else if (sentOn < bankThrough)
      steps.push({ on: null, title: "Not on the bank statement", detail: `${ref} was sent on ${formatDate(sentOn)} and never credited`, amount: null, state: "problem" });
    else steps.push({ on: null, title: "Waiting for the bank statement", detail: `${ref} was sent on ${formatDate(sentOn)}`, amount: null, state: "waiting" });
  };
  const payoutTotal = (line: SettlementLine) =>
    facts.settlements.filter((s) => s.utr === line.utr).reduce((total, s) => total + s.amount - s.fee - s.tax, 0);

  if (order)
    steps.push({
      on: istDate(order.placedAt), title: "Order placed", amount: order.total, state: "done",
      detail: order.method === "cod" ? "Cash on delivery" : order.method === "none" ? "Free replacement" : `Prepaid, store status "${order.financialStatus.replaceAll("_", " ")}"`,
    });
  else if (single) steps.push({ on: null, title: "No such order in the store", detail: `${single.orderId || "The payment"} does not match any order`, amount: null, state: "problem" });

  const near = (p: Payment) => !order || Math.abs(p.at - order.placedAt) < 20 * 86_400_000;
  const payments = order ? all.filter((p) => p.orderId === order.orderId && near(p)) : [single!];
  const paidBack = facts.refunds.some((r) => r.status === "processed" && payments.some((p) => p.paymentId === r.paymentId));
  let charged = false;
  for (const p of payments.sort((a, b) => a.at - b.at)) {
    const paidOn = istDate(p.at);
    const name = GATEWAY_NAME[p.gateway];
    const lines = facts.settlements.filter((s) => s.type === "payment" && s.gateway === p.gateway && s.entityId === p.paymentId);
    if (p.status === "failed" && !lines.length) {
      steps.push({ on: paidOn, title: "Payment failed", detail: `${name} ${p.paymentId}`, amount: p.amount, state: payments.some((other) => other.status === "captured") ? "done" : "problem" });
      continue;
    }
    steps.push({ on: paidOn, title: charged ? "Charged again" : "Payment captured", detail: `${name} ${p.paymentId}`, amount: p.amount, state: charged && !paidBack ? "problem" : "done" });
    charged = true;
    for (const line of lines) {
      steps.push({
        on: line.settledOn, title: `Paid out by ${name}`, amount: line.amount - line.fee - line.tax, state: "done",
        detail: `${line.settlementId}, after ${formatInr(line.fee + line.tax)} in fees and GST`,
      });
      reachBank(line.utr, line.settledOn, payoutTotal(line));
    }
    if (!lines.length) {
      const due = addDays(paidOn, TERMS.settlementDays);
      const through = facts.settlements.reduce((max, s) => (s.gateway === p.gateway && s.settledOn > max ? s.settledOn : max), "");
      const late = due < through;
      steps.push({ on: null, title: late ? `Never paid out by ${name}` : `Waiting for ${name} to pay out`, detail: `Due by ${formatDate(due)}`, amount: null, state: late ? "problem" : "waiting" });
    }

    for (const r of facts.refunds.filter((r) => r.gateway === p.gateway && r.paymentId === p.paymentId)) {
      const failed = r.status === "failed";
      steps.push({ on: istDate(r.at), title: failed ? "Refund failed" : "Refund sent", detail: `${r.refundId} for ${r.paymentId}`, amount: -r.amount, state: failed ? "problem" : "done" });
      for (const line of facts.settlements.filter((s) => s.type === "refund" && s.gateway === r.gateway && s.entityId === r.refundId))
        steps.push({ on: line.settledOn, title: "Refund deducted from a payout", detail: line.settlementId, amount: line.amount, state: "done" });
    }
    for (const c of facts.chargebacks.filter((c) => c.gateway === p.gateway && c.paymentId === p.paymentId)) {
      steps.push({ on: c.openedOn, title: `Disputed by the customer, ${c.status}`, detail: `${c.disputeId}, ${c.reason.replaceAll("_", " ")}`, amount: null, state: c.status === "won" ? "done" : "problem" });
      for (const line of facts.settlements.filter((s) => s.type === "adjustment" && s.gateway === c.gateway && s.entityId === c.disputeId))
        steps.push({ on: line.settledOn, title: "Dispute deducted from a payout", detail: line.settlementId, amount: line.amount, state: "problem" });
    }
  }

  if (order?.method === "cod") {
    const rows = facts.remittances.filter((r) => r.orderId === order.orderId && r.remittedOn >= istDate(order.placedAt));
    if (order.deliveredOn) steps.push({ on: order.deliveredOn, title: "Delivered, cash collected", detail: rows[0] ? `${rows[0].courier}, AWB ${rows[0].awb}` : "Courier not known until it remits", amount: rows[0]?.collected ?? order.total, state: "done" });
    for (const r of rows) {
      steps.push({ on: r.remittedOn, title: `Sent by ${r.courier}`, detail: r.remitted < r.collected ? `${r.ref}, ${formatInr(r.collected - r.remitted)} less than it collected` : r.ref, amount: r.remitted, state: r.remitted < r.collected ? "problem" : "done" });
      reachBank(r.ref, r.remittedOn, facts.remittances.filter((other) => other.ref === r.ref).reduce((total, other) => total + other.remitted, 0));
    }
    if (!rows.length && order.deliveredOn) {
      const due = addDays(order.deliveredOn, TERMS.codDays);
      const late = due < facts.remittances.reduce((max, r) => (r.remittedOn > max ? r.remittedOn : max), "");
      steps.push({ on: null, title: late ? "Not sent by the courier" : "Waiting for the courier to send the cash", detail: `Due by ${formatDate(due)}`, amount: null, state: late ? "problem" : "waiting" });
    }
  }

  return {
    kind: "order", orderId: order?.orderId ?? single!.orderId, total: order?.total ?? null, method: order?.method ?? "", storeStatus: order?.financialStatus ?? "",
    steps,
  };
}

function findTransfer(facts: Facts, q: string): Transfer | null {
  const lines = facts.settlements.filter((s) => same(s.settlementId, q) || same(s.utr, q));
  const rows = facts.remittances.filter((r) => same(r.ref, q));
  const first = lines[0];
  const row = rows[0];
  if (!first && !row) return null;
  const ref = first?.utr ?? row!.ref;
  const credits = facts.bank.filter((b) => b.ref === ref);
  return {
    kind: "transfer",
    id: first?.settlementId ?? ref,
    ref,
    sender: first ? GATEWAY_NAME[first.gateway] : row!.courier,
    sentOn: first?.settledOn ?? row!.remittedOn,
    sent: first ? lines.reduce((total, s) => total + s.amount - s.fee - s.tax, 0) : rows.reduce((total, r) => total + r.remitted, 0),
    received: credits.length ? credits.reduce((total, b) => total + b.amount, 0) : null,
    receivedOn: credits[0]?.date ?? null,
    lines: first
      ? lines.map((s) => ({ reference: s.entityId, kind: s.type, amount: s.amount, charges: s.fee + s.tax }))
      : rows.map((r) => ({ reference: r.orderId, kind: "cash", amount: r.remitted, charges: 0 })),
  };
}
