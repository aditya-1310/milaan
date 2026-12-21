import type { CodRemittance, Facts, Gateway, Order, Payment, Refund, SettlementLine } from "./facts";
import { formatInr } from "./money";
import { HIGH_VALUE, RULES, TERMS, type ExceptionType, type Group } from "./rules";
import { addDays, daysBetween, formatDate, istDate, periodOf, previousPeriod } from "./time";

export interface Exception {
  /** Stable across runs, so a reviewer's note stays attached when the month is reconciled again. */
  key: string;
  type: ExceptionType;
  group: Group;
  priority: "high" | "normal";
  orderId: string;
  paymentId: string;
  amount: number;
  /** The day the problem began, for ageing. */
  since: string;
  explanation: string;
}

/**
 * The statement finance signs off. Every term is posted by a different part of the walk, so
 * `difference` is a real check: `received` is read from the bank, not derived from the rest.
 */
export interface Walk {
  expected: number;
  extraCollected: number;
  carriedIn: number;
  fees: number;
  refunds: number;
  chargebacks: number;
  shouldReachBank: number;
  received: number;
  inTransitGateway: number;
  inTransitCod: number;
  awaitingData: number;
  missing: number;
  difference: number;
}

/** Things that look like problems and are not, with the reason they were let through. */
export interface Cleared {
  code: string;
  label: string;
  count: number;
  amount: number;
}

export interface Reconciliation {
  period: string;
  asOf: string | null;
  walk: Walk;
  exceptions: Exception[];
  cleared: Cleared[];
  orderCount: number;
  /** Payments the export left out, rebuilt from payouts. Tracing an order needs them too. */
  inferred: Payment[];
  /** The last day each kind of evidence reaches. Nothing is called late beyond it. */
  coverage: Record<"payments" | "razorpay" | "cashfree" | "cod" | "bank", string | null>;
}

const CLEARED_LABELS = {
  RETRIED_PAYMENT: "Failed attempts the customer retried successfully",
  REFUNDED_DUPLICATE: "Double charges already refunded",
  INFERRED_PAYMENT: "Payments missing from the gateway export, recognised in a payout by amount and date",
  OTHER_MONTH: "Payments the UTC export includes that belong to another month in India",
  CARRIED_IN: "Money for orders from a month that is not loaded",
  ORDERS_NOT_LOADED: "Payments waiting for this month's order file",
  REPLACEMENT_ORDER: "Free replacement orders, nothing to collect",
  NOT_COLLECTIBLE: "Unpaid checkouts, cancellations and returns, nothing to collect",
  UNCHECKED_DEDUCTION: "Refunds and disputes deducted with no register loaded to check them against",
  DISPUTE_WON: "Disputes we won, nothing deducted",
  REFUND_RETRIED: "Failed refunds that went through on retry",
  COD_WITHIN_TERMS: "Cash the courier still has time to send",
  GATEWAY_WITHIN_TERMS: "Payments still inside the gateway's payout window",
} as const;

const GATEWAY_NAME: Record<Gateway, string> = { razorpay: "Razorpay", cashfree: "Cashfree" };
const NOT_DELIVERING = /^(rto|return|cancel|lost)/;
const VOIDED = /^(cancel|void)/;
const SENT_OUT = /^(fulfilled|shipped|partial)/;
const GATEWAY_OR_COD = /razorpay|cashfree|cod remit/i;
/**
 * How long after the 1st a payout line can still be about last month. Payments get a weekend on top
 * of the usual terms; refunds and disputes are raised, and so deducted, long after the payment.
 */
const CARRY_OVER_DAYS = { payment: TERMS.settlementDays + 3, refund: 14, adjustment: 14 };

const sum = <T>(items: Iterable<T>, pick: (item: T) => number) => {
  let total = 0;
  for (const item of items) total += pick(item);
  return total;
};

const latest = (dates: string[]): string | null =>
  dates.reduce<string | null>((max, date) => (max === null || date > max ? date : max), null);

function append<K, V>(groups: Map<K, V[]>, key: K, value: V) {
  const group = groups.get(key);
  if (group) group.push(value);
  else groups.set(key, [value]);
}

function groupBy<T, K>(items: T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) append(groups, key(item), item);
  return groups;
}

const net = (line: SettlementLine) => line.amount - line.fee - line.tax;
const keyOf = (gateway: Gateway, id: string) => `${gateway}/${id}`;

/** Fixes the row order so the result never depends on how files were loaded. */
function inOrder(facts: Facts, asOf?: string): Facts {
  const until = <T>(rows: T[], date: (row: T) => string) => (asOf ? rows.filter((r) => date(r) <= asOf) : [...rows]);
  const by = <T>(...keys: ((row: T) => string | number)[]) => (a: T, b: T) => {
    for (const key of keys) {
      const [x, y] = [key(a), key(b)];
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  };
  return {
    orders: until(facts.orders, (o) => istDate(o.placedAt)).sort(by((o) => o.placedAt, (o) => o.orderId)),
    payments: until(facts.payments, (p) => istDate(p.at)).sort(by((p) => p.at, (p) => p.paymentId)),
    refunds: until(facts.refunds, (r) => istDate(r.at)).sort(by((r) => r.at, (r) => r.refundId)),
    chargebacks: until(facts.chargebacks, (c) => c.openedOn).sort(by((c) => c.openedOn, (c) => c.disputeId)),
    settlements: until(facts.settlements, (s) => s.settledOn).sort(by((s) => s.settledOn, (s) => s.settlementId, (s) => s.entityId)),
    remittances: until(facts.remittances, (r) => r.remittedOn).sort(by((r) => r.remittedOn, (r) => r.awb)),
    bank: until(facts.bank, (b) => b.date).sort(by((b) => b.date, (b) => b.ref, (b) => b.amount)),
  };
}

/**
 * Follows each rupee from order to payment to payout to bank, for one month of orders.
 *
 * Facts may span many months. A payment, refund or payout line belongs to the month of the order
 * it is for, so November's cash that lands in December still settles November.
 */
export function reconcile(allFacts: Facts, options: { period: string; asOf?: string }): Reconciliation {
  const { period } = options;
  const facts = inOrder(allFacts, options.asOf);

  const walk: Walk = {
    expected: 0, extraCollected: 0, carriedIn: 0, fees: 0, refunds: 0, chargebacks: 0, shouldReachBank: 0,
    received: 0, inTransitGateway: 0, inTransitCod: 0, awaitingData: 0, missing: 0, difference: 0,
  };
  const exceptions: Exception[] = [];
  const cleared = new Map<string, Cleared>();

  interface Finding {
    orderId?: string;
    paymentId?: string;
    amount: number;
    since: string;
    explanation: string;
    group?: Group;
    urgent?: boolean;
  }
  const flag = (type: ExceptionType, { orderId = "", paymentId = "", amount, since, explanation, group, urgent }: Finding) => {
    const rule = RULES[type];
    exceptions.push({
      key: [period, type, orderId, paymentId].join(":"),
      type,
      group: group ?? rule.group,
      priority: rule.customerHarmed || urgent || amount >= HIGH_VALUE ? "high" : "normal",
      orderId, paymentId, amount, since, explanation,
    });
  };
  const clear = (code: keyof typeof CLEARED_LABELS, amount: number) => {
    const entry = cleared.get(code) ?? { code, label: CLEARED_LABELS[code], count: 0, amount: 0 };
    entry.count++;
    entry.amount += amount;
    cleared.set(code, entry);
  };
  /** Money short of what was due is missing; money beyond it is extra, and not ours yet. */
  const postGap = (gap: number): Group => {
    if (gap > 0) walk.missing += gap;
    else walk.extraCollected -= gap;
    return gap > 0 ? "missing" : "held";
  };

  const settledThrough = (gateway: Gateway) => latest(facts.settlements.filter((s) => s.gateway === gateway).map((s) => s.settledOn));
  const coverage: Reconciliation["coverage"] = {
    payments: latest(facts.payments.map((p) => istDate(p.at))),
    razorpay: settledThrough("razorpay"),
    cashfree: settledThrough("cashfree"),
    cod: latest(facts.remittances.map((r) => r.remittedOn)),
    bank: latest(facts.bank.map((b) => b.date)),
  };
  const isOverdue = (due: string, reaches: string | null) => reaches !== null && due < reaches;

  // Order numbers may be reused between months, so matching one also considers the date.
  const ordersById = groupBy(facts.orders, (o) => o.orderId);
  const orderNear = (orderId: string, at: number): Order | undefined =>
    ordersById.get(orderId)?.reduce((best, o) => (Math.abs(o.placedAt - at) < Math.abs(best.placedAt - at) ? o : best));
  const orderPeriod = (order: Order) => periodOf(istDate(order.placedAt));
  const loadedPeriods = new Set(facts.orders.map(orderPeriod));
  const isLoaded = loadedPeriods.has(period);
  const isFromUnloadedMonth = (earliestOrderDate: string) =>
    !isLoaded || (earliestOrderDate < `${period}-01` && !loadedPeriods.has(previousPeriod(period)));

  const paymentsByKey = new Map(facts.payments.map((p) => [keyOf(p.gateway, p.paymentId), p]));
  const linesByEntity = groupBy(facts.settlements, (s) => `${s.type}/${keyOf(s.gateway, s.entityId)}`);
  const linesFor = (type: SettlementLine["type"], gateway: Gateway, id: string) => linesByEntity.get(`${type}/${keyOf(gateway, id)}`) ?? [];
  // A payout is stronger evidence than a status: money that was settled was captured.
  const isCaptured = (p: Payment) => p.status === "captured" || linesFor("payment", p.gateway, p.paymentId).length > 0;

  const orderOf = new Map<Payment, Order>();
  const paymentsOf = new Map<Order, Payment[]>();
  const link = (payment: Payment, order: Order) => {
    orderOf.set(payment, order);
    append(paymentsOf, order, payment);
  };
  for (const payment of facts.payments) {
    const order = orderNear(payment.orderId, payment.at);
    if (order) link(payment, order);
  }

  const inferred = inferMissingPayments();
  /**
   * Gateways cut exports on UTC days, so payments made before 05:30 IST on the 1st are absent even
   * though they were paid out. Pair such payouts with unpaid orders of the same amount and gateway
   * placed up to three days earlier, but only orders from before the export begins: after that, a
   * missing payment is a finding, not a gap. A webhook for the payment makes the guess unnecessary.
   */
  function inferMissingPayments(): Set<Payment> {
    const found = new Set<Payment>();
    // Only exports carry fees, so a payment without one was heard of through a webhook.
    const exportBegins = new Map<string, number>();
    for (const p of orderOf.keys()) if (p.fee !== null && !exportBegins.has(p.gateway)) exportBegins.set(p.gateway, p.at);
    const unpaid = facts.orders.filter((o) => o.method !== "cod" && o.total > 0 && !paymentsOf.get(o)?.some(isCaptured) && o.placedAt < (exportBegins.get(o.gateway) ?? Infinity));
    const pools = groupBy(unpaid, (o) => `${o.gateway}/${o.total}`);
    for (const line of facts.settlements) {
      if (line.type !== "payment" || paymentsByKey.has(keyOf(line.gateway, line.entityId))) continue;
      const pool = pools.get(`${line.gateway}/${line.amount}`) ?? [];
      const candidates = pool.filter((o) => {
        const lag = daysBetween(istDate(o.placedAt), line.settledOn);
        return lag >= 0 && lag <= TERMS.settlementDays + 1;
      });
      const order = candidates.find((o) => !paymentsOf.has(o)) ?? candidates[0];
      if (!order) continue;
      pool.splice(pool.indexOf(order), 1);
      const payment: Payment = {
        gateway: line.gateway, paymentId: line.entityId, orderId: order.orderId, amount: line.amount,
        status: "captured", method: "", fee: line.fee, tax: line.tax, at: order.placedAt,
      };
      paymentsByKey.set(keyOf(line.gateway, line.entityId), payment);
      link(payment, order);
      found.add(payment);
    }
    return found;
  }

  const paymentPeriod = (p: Payment) => {
    const order = orderOf.get(p);
    return order ? orderPeriod(order) : periodOf(istDate(p.at));
  };

  const refundsByPayment = groupBy(facts.refunds, (r) => keyOf(r.gateway, r.paymentId));
  const refundsOf = (p: Payment) => refundsByPayment.get(keyOf(p.gateway, p.paymentId)) ?? [];
  const refundedAmount = (p: Payment) => sum(refundsOf(p).filter((r) => r.status === "processed"), (r) => r.amount);
  /**
   * What the customer is still owed after a failed refund: nothing once later refunds cover it or the
   * whole payment has gone back. When the same amount failed again, only the last failure is reported.
   */
  const outcomeOf = (failed: Refund): { state: "repaid" | "retried" | "owed"; owed: number } => {
    const attempts = refundsByPayment.get(keyOf(failed.gateway, failed.paymentId))!;
    const later = attempts.slice(attempts.indexOf(failed) + 1);
    const payment = paymentsByKey.get(keyOf(failed.gateway, failed.paymentId));
    const paidBackSince = sum(later.filter((r) => r.status === "processed"), (r) => r.amount);
    if (paidBackSince >= failed.amount || (payment && refundedAmount(payment) >= payment.amount)) return { state: "repaid", owed: 0 };
    return { state: later.some((r) => r.amount === failed.amount) ? "retried" : "owed", owed: failed.amount - paidBackSince };
  };
  const refundPeriod = (r: Refund) => {
    const payment = paymentsByKey.get(keyOf(r.gateway, r.paymentId));
    if (payment) return paymentPeriod(payment);
    const order = orderNear(r.orderId, r.at);
    return order ? orderPeriod(order) : periodOf(istDate(r.at));
  };

  /** Follows one captured payment into a payout. Whether that payout reached the bank is checked per batch. */
  function followToPayout(p: Payment, orderId: string) {
    const paidOn = istDate(p.at);
    const [first, ...repeats] = linesFor("payment", p.gateway, p.paymentId);
    if (!first) {
      const due = addDays(paidOn, TERMS.settlementDays);
      if (!isOverdue(due, coverage[p.gateway])) {
        walk.inTransitGateway += p.amount;
        clear("GATEWAY_WITHIN_TERMS", p.amount);
        return;
      }
      walk.missing += p.amount;
      flag("PAYMENT_NOT_SETTLED", {
        orderId, paymentId: p.paymentId, amount: p.amount, since: due,
        explanation: `${GATEWAY_NAME[p.gateway]} captured ${formatInr(p.amount)} on ${formatDate(paidOn)}, but it is not in any payout up to ${formatDate(coverage[p.gateway]!)}, and it was due by ${formatDate(due)}.`,
      });
      return;
    }

    const gap = p.amount - first.amount;
    if (gap !== 0)
      flag("SETTLEMENT_AMOUNT_MISMATCH", {
        orderId, paymentId: p.paymentId, amount: Math.abs(gap), since: first.settledOn, group: postGap(gap),
        explanation: `The customer paid ${formatInr(p.amount)}, but ${GATEWAY_NAME[p.gateway]} paid out ${formatInr(first.amount)} for it in ${first.settlementId}.`,
      });
    for (const repeat of repeats) {
      walk.extraCollected += repeat.amount;
      flag("PAYMENT_SETTLED_TWICE", {
        orderId, paymentId: p.paymentId, amount: repeat.amount, since: repeat.settledOn,
        explanation: `This payment was already paid out in ${first.settlementId} and appears again in ${repeat.settlementId}.`,
      });
    }
  }

  function reconcileExtraCharge(order: Order, extra: Payment, original?: Payment) {
    walk.extraCollected += extra.amount;
    followToPayout(extra, order.orderId);
    const owed = extra.amount - refundedAmount(extra);
    if (owed <= 0) {
      clear("REFUNDED_DUPLICATE", extra.amount);
      return;
    }
    // The failed refund is the thing to act on, so it is reported instead of the duplicate.
    if (refundsOf(extra).some((r) => r.status === "failed" && outcomeOf(r).state === "owed")) return;
    const refunded = owed < extra.amount ? `only ${formatInr(extra.amount - owed)} has been refunded` : "no refund has been made";
    flag("DUPLICATE_PAYMENT", {
      orderId: order.orderId, paymentId: extra.paymentId, amount: owed, since: istDate(extra.at),
      explanation: original
        ? `The customer was charged ${formatInr(extra.amount)} again ${interval(extra.at - original.at)} after paying for this order with ${original.paymentId}, and ${refunded}.`
        : `The customer paid ${formatInr(extra.amount)} online and also paid the courier in cash, and ${refunded}.`,
    });
  }

  function reconcilePrepaid(order: Order, captured: Payment[]) {
    // A charge that was fully refunded while the order stands was the duplicate, whichever came first.
    const kept = order.financialStatus === "paid" ? captured.filter((p) => refundedAmount(p) < p.amount) : [];
    const candidates = kept.length ? kept : captured;
    const isSplit = candidates.length > 1 && sum(candidates, (p) => p.amount) === order.total;
    const paying = isSplit ? candidates : [candidates.find((p) => p.amount === order.total) ?? candidates[0]!];

    for (const payment of paying) {
      followToPayout(payment, order.orderId);
      if (inferred.has(payment)) clear("INFERRED_PAYMENT", payment.amount);
    }
    for (const extra of captured) if (!paying.includes(extra)) reconcileExtraCharge(order, extra, paying[0]);

    const gap = order.total - sum(paying, (p) => p.amount);
    if (gap !== 0)
      flag("PAYMENT_AMOUNT_MISMATCH", {
        orderId: order.orderId, paymentId: paying[0]!.paymentId, amount: Math.abs(gap), since: istDate(paying[0]!.at), group: postGap(gap),
        explanation: `The order total is ${formatInr(order.total)}, but the customer paid ${formatInr(order.total - gap)}, which is ${formatInr(Math.abs(gap))} too ${gap > 0 ? "little" : "much"}.`,
      });
  }

  function reconcileUnpaid(order: Order, attempts: Payment[]) {
    const placedOn = istDate(order.placedAt);
    const last = attempts.at(-1);
    if (!last && (coverage.payments === null || coverage.payments < placedOn)) {
      walk.awaitingData += order.total;
      return;
    }
    walk.missing += order.total;
    const claim = order.financialStatus === "paid" ? "The store marked this order paid" : `This order was sent out while "${order.financialStatus}"`;
    const failure = attempts.length > 1 ? `all ${attempts.length} payment attempts failed` : "its only payment attempt failed";
    if (last)
      flag("PAID_ORDER_PAYMENT_FAILED", {
        orderId: order.orderId, paymentId: last.paymentId, amount: order.total, since: placedOn,
        explanation: `${claim}, but ${failure}, so ${formatInr(order.total)} was never collected.`,
      });
    else
      flag("PAID_ORDER_NO_PAYMENT", {
        orderId: order.orderId, amount: order.total, since: placedOn,
        explanation: `${claim}, but no gateway has any record of a payment for ${formatInr(order.total)}.`,
      });
  }

  function reconcileCod(order: Order, rows: CodRemittance[]) {
    const last = rows.at(-1);
    if (!last) {
      const placedOn = istDate(order.placedAt);
      const due = order.deliveredOn ? addDays(order.deliveredOn, TERMS.codDays) : addDays(placedOn, TERMS.undeliveredDays);
      if (!isOverdue(due, coverage.cod)) {
        walk.inTransitCod += order.total;
        clear("COD_WITHIN_TERMS", order.total);
        return;
      }
      walk.missing += order.total;
      flag("COD_NOT_REMITTED", {
        orderId: order.orderId, amount: order.total, since: due,
        explanation: order.deliveredOn
          ? `Delivered on ${formatDate(order.deliveredOn)}, so the courier owed us ${formatInr(order.total)} by ${formatDate(due)}, and no remittance up to ${formatDate(coverage.cod!)} includes it.`
          : `Sent out for an order of ${formatDate(placedOn)} and still not marked delivered, and no remittance up to ${formatDate(coverage.cod!)} includes its ${formatInr(order.total)}.`,
      });
      return;
    }

    const remitted = sum(rows, (r) => r.remitted);
    const collected = sum(rows, (r) => r.collected);
    const gap = order.total - remitted;
    if (gap === 0) return;
    postGap(gap);
    if (gap > 0)
      flag("COD_SHORT_REMITTANCE", {
        orderId: order.orderId, paymentId: last.awb, amount: gap, since: last.remittedOn,
        explanation: collected < order.total
          ? `${last.courier} collected ${formatInr(collected)} and sent ${formatInr(remitted)} on an order worth ${formatInr(order.total)}, leaving ${formatInr(gap)} unpaid.`
          : `${last.courier} collected ${formatInr(collected)} from the customer but sent us ${formatInr(remitted)} in ${last.ref}, which is ${formatInr(gap)} short.`,
      });
    else
      flag("COD_EXCESS_REMITTANCE", {
        orderId: order.orderId, paymentId: last.awb, amount: -gap, since: last.remittedOn,
        explanation: `${last.courier} sent ${formatInr(remitted)} in ${rows.length === 1 ? "one remittance" : `${rows.length} remittances`} for an order worth ${formatInr(order.total)}.`,
      });
  }

  const orderOfRow = new Map<CodRemittance, Order>();
  const rowsOf = new Map<Order, CodRemittance[]>();
  for (const row of facts.remittances) {
    const order = ordersById.get(row.orderId)?.findLast((o) => istDate(o.placedAt) <= row.remittedOn);
    if (!order) continue;
    orderOfRow.set(row, order);
    append(rowsOf, order, row);
  }

  // Orders: what should have come in, and how each was paid.
  const orders = facts.orders.filter((o) => orderPeriod(o) === period);
  for (const order of orders) {
    const payments = paymentsOf.get(order) ?? [];
    const captured = payments.filter(isCaptured);
    const rows = rowsOf.get(order) ?? [];
    const isCod = order.method === "cod";

    if (!captured.length && !rows.length) {
      if (order.total === 0) {
        clear("REPLACEMENT_ORDER", 0);
        continue;
      }
      const neverDelivered = isCod && NOT_DELIVERING.test(order.deliveryStatus);
      const abandoned = order.financialStatus !== "paid" && !order.deliveredOn && !SENT_OUT.test(order.fulfillmentStatus);
      if (VOIDED.test(order.financialStatus) || neverDelivered || abandoned) {
        clear("NOT_COLLECTIBLE", order.total);
        continue;
      }
    }

    walk.expected += order.total;
    if (captured.length) for (const p of payments) if (!captured.includes(p)) clear("RETRIED_PAYMENT", p.amount);
    if (rows.length) {
      reconcileCod(order, rows);
      for (const extra of captured) reconcileExtraCharge(order, extra);
    } else if (captured.length) reconcilePrepaid(order, captured);
    else if (isCod) reconcileCod(order, rows);
    else reconcileUnpaid(order, payments);
  }

  // Payments and cash that name an order we do not have.
  for (const payment of facts.payments) {
    if (orderOf.has(payment) || !isCaptured(payment)) continue;
    const paidOn = istDate(payment.at);
    if (periodOf(paidOn) !== period) {
      const exportedIn = periodOf(new Date(payment.at).toISOString());
      if (exportedIn === period && !loadedPeriods.has(periodOf(paidOn))) clear("OTHER_MONTH", payment.amount);
      continue;
    }
    walk.extraCollected += payment.amount;
    followToPayout(payment, payment.orderId);
    const owed = payment.amount - refundedAmount(payment);
    if (!isLoaded) clear("ORDERS_NOT_LOADED", payment.amount);
    else if (owed > 0)
      flag("PAYMENT_WITHOUT_ORDER", {
        orderId: payment.orderId, paymentId: payment.paymentId, amount: owed, since: paidOn,
        explanation: `${GATEWAY_NAME[payment.gateway]} captured ${formatInr(payment.amount)} on ${formatDate(paidOn)} for ${payment.orderId ? `order ${payment.orderId}, which does not exist in the store` : "a payment with no order number"}.`,
      });
  }
  for (const row of facts.remittances) {
    if (orderOfRow.has(row) || periodOf(row.remittedOn) !== period) continue;
    // Delivery takes about a week and remittance up to ten days, so early rows are last month's orders.
    if (isFromUnloadedMonth(addDays(row.remittedOn, -(TERMS.codDays + 7)))) {
      walk.carriedIn += row.remitted;
      clear("CARRIED_IN", row.remitted);
      continue;
    }
    walk.extraCollected += row.remitted;
    flag("COD_WITHOUT_ORDER", {
      orderId: row.orderId, paymentId: row.awb, amount: row.remitted, since: row.remittedOn,
      explanation: `${row.courier} sent ${formatInr(row.remitted)} in ${row.ref} for order ${row.orderId}, which does not exist in the store.`,
    });
  }

  // Payout lines: fees, refunds, disputes, and anything we cannot explain.
  const refundsById = new Map(facts.refunds.map((r) => [keyOf(r.gateway, r.refundId), r]));
  const disputesById = new Map(facts.chargebacks.map((c) => [keyOf(c.gateway, c.disputeId), c]));
  const linePeriod = (line: SettlementLine): string => {
    const key = keyOf(line.gateway, line.entityId);
    const refund = line.type === "refund" ? refundsById.get(key) : undefined;
    if (refund) return refundPeriod(refund);
    const dispute = line.type === "adjustment" ? disputesById.get(key) : undefined;
    const payment = paymentsByKey.get(dispute ? keyOf(dispute.gateway, dispute.paymentId) : key);
    return payment ? paymentPeriod(payment) : periodOf(line.settledOn);
  };
  const periodOfLine = new Map(facts.settlements.map((line) => [line, linePeriod(line)]));
  const usualCharge = learnUsualCharges(facts.payments);

  for (const line of facts.settlements) {
    if (periodOfLine.get(line) !== period) continue;
    walk.fees += line.fee + line.tax;
    if (line.type === "payment") checkPaymentLine(line);
    else checkDeduction(line);
  }

  function checkPaymentLine(line: SettlementLine) {
    const payment = paymentsByKey.get(keyOf(line.gateway, line.entityId));
    if (!payment) {
      if (isFromUnloadedMonth(addDays(line.settledOn, -CARRY_OVER_DAYS.payment))) {
        walk.carriedIn += line.amount;
        clear("CARRIED_IN", line.amount);
        return;
      }
      walk.extraCollected += line.amount;
      flag("SETTLEMENT_WITHOUT_PAYMENT", {
        paymentId: line.entityId, amount: line.amount, since: line.settledOn,
        explanation: `${GATEWAY_NAME[line.gateway]} paid out ${formatInr(line.amount)} in ${line.settlementId} for a payment that is in neither its export nor any webhook, and no unpaid order matches it.`,
      });
      return;
    }
    const usual = usualCharge(payment);
    const charged = line.fee + line.tax;
    if (usual !== null && charged - usual >= 1_00)
      flag("GATEWAY_FEE_OVERCHARGED", {
        orderId: payment.orderId, paymentId: payment.paymentId, amount: charged - usual, since: line.settledOn,
        explanation: `${GATEWAY_NAME[line.gateway]} charged ${formatInr(charged)} in fees and GST on ${formatInr(payment.amount)}, where its usual rate gives ${formatInr(usual)}.`,
      });
  }

  function checkDeduction(line: SettlementLine) {
    const key = keyOf(line.gateway, line.entityId);
    const deducted = -line.amount;
    const sender = GATEWAY_NAME[line.gateway];
    const refund = line.type === "refund" ? refundsById.get(key) : undefined;
    const dispute = line.type === "adjustment" ? disputesById.get(key) : undefined;
    walk[line.type === "refund" ? "refunds" : "chargebacks"] += deducted;

    if (refund && refund.amount !== deducted)
      flag("REFUND_AMOUNT_MISMATCH", {
        orderId: refund.orderId, paymentId: refund.paymentId, amount: Math.abs(deducted - refund.amount), since: line.settledOn,
        explanation: `The refund ${refund.refundId} was for ${formatInr(refund.amount)}, but ${sender} deducted ${formatInr(deducted)} in ${line.settlementId}.`,
      });
    if (dispute?.status === "won") {
      // Some gateways deduct first and give it back after we win. Only what they still hold matters.
      const [first, ...others] = linesFor("adjustment", dispute.gateway, dispute.disputeId);
      const held = -sum([first!, ...others], (l) => l.amount);
      if (line === first && held > 0)
        flag("DISPUTE_WRONGLY_DEDUCTED", {
          orderId: paymentsByKey.get(keyOf(dispute.gateway, dispute.paymentId))?.orderId, paymentId: dispute.paymentId, amount: held, since: line.settledOn,
          explanation: `We won dispute ${dispute.disputeId}, but ${sender} deducted ${formatInr(held)} for it in ${line.settlementId} and has not given it back.`,
        });
    }

    const register = line.type === "refund" ? facts.refunds : facts.chargebacks;
    if (refund || dispute) return;
    if (!register.length) return clear("UNCHECKED_DEDUCTION", deducted);
    if (isFromUnloadedMonth(addDays(line.settledOn, -CARRY_OVER_DAYS[line.type]))) return clear("CARRIED_IN", deducted);
    flag("UNKNOWN_DEDUCTION", {
      paymentId: line.entityId, amount: Math.abs(deducted), since: line.settledOn,
      explanation: `${sender} ${deducted > 0 ? "deducted" : "added"} ${formatInr(Math.abs(deducted))} in ${line.settlementId} for ${line.entityId}, which is not in our ${line.type === "refund" ? "refund" : "chargeback"} register.`,
    });
  }

  // Refunds: did each one reach the customer?
  for (const refund of facts.refunds) {
    if (refundPeriod(refund) !== period) continue;
    const { orderId, paymentId, amount, refundId } = refund;
    const madeOn = istDate(refund.at);
    if (refund.status === "failed") {
      const { state, owed } = outcomeOf(refund);
      if (state === "repaid") clear("REFUND_RETRIED", amount);
      if (state === "owed")
        flag("REFUND_FAILED", {
          orderId, paymentId, amount: owed, since: madeOn,
          explanation: owed === amount
            ? `The refund of ${formatInr(amount)} (${refundId}) failed on ${formatDate(madeOn)} and was not retried, so the customer has not been paid back.`
            : `The refund of ${formatInr(amount)} (${refundId}) failed on ${formatDate(madeOn)}. Only ${formatInr(amount - owed)} has been sent since, so the customer is still owed ${formatInr(owed)}.`,
        });
      continue;
    }
    const due = addDays(madeOn, TERMS.settlementDays);
    if (!linesFor("refund", refund.gateway, refundId).length && isOverdue(due, coverage[refund.gateway]))
      flag("REFUND_NOT_IN_SETTLEMENT", {
        orderId, paymentId, amount, since: due,
        explanation: `The refund of ${formatInr(amount)} (${refundId}) is marked processed, but no payout deducted it, so there is no proof the customer received it.`,
      });
  }
  for (const [key, refunds] of refundsByPayment) {
    const payment = paymentsByKey.get(key);
    if (!payment || paymentPeriod(payment) !== period) continue;
    const processed = refunds.filter((r) => r.status === "processed");
    const excess = refundedAmount(payment) - payment.amount;
    if (excess > 0)
      flag("REFUND_EXCEEDS_PAYMENT", {
        orderId: payment.orderId, paymentId: payment.paymentId, amount: excess, since: istDate(processed.at(-1)!.at),
        explanation: `The customer paid ${formatInr(payment.amount)} and got ${formatInr(payment.amount + excess)} back in ${processed.length === 1 ? "one refund" : `${processed.length} refunds`}, which is ${formatInr(excess)} too much.`,
      });
  }
  if (facts.refunds.length) {
    // The store's status is as of its export, so a refund made after the day we look back to still accounts for it.
    const refundedOrders = new Set(allFacts.refunds.map((r) => orderNear(r.orderId, r.at)));
    for (const order of orders) {
      if (refundedOrders.has(order)) continue;
      const captured = paymentsOf.get(order)?.find(isCaptured);
      const disputed = captured && facts.chargebacks.some((c) => c.gateway === captured.gateway && c.paymentId === captured.paymentId && c.status !== "won");
      if (captured && !disputed && VOIDED.test(order.financialStatus))
        flag("REFUND_MISSING", {
          orderId: order.orderId, paymentId: captured.paymentId, amount: captured.amount, since: istDate(captured.at),
          explanation: `The store cancelled this order, but the customer had paid ${formatInr(captured.amount)} and no refund was ever created.`,
        });
      if (!/refunded$/.test(order.financialStatus)) continue;
      const partly = order.financialStatus !== "refunded";
      flag("REFUND_MISSING", {
        orderId: order.orderId, paymentId: captured?.paymentId, amount: order.total, since: istDate(order.placedAt),
        explanation: `The store shows this order as ${partly ? "partly refunded" : "refunded"}, but no refund was ever created for it${partly ? `, and up to ${formatInr(order.total)} may be owed` : ""}.`,
      });
    }
  }

  for (const dispute of facts.chargebacks) {
    const payment = paymentsByKey.get(keyOf(dispute.gateway, dispute.paymentId));
    if ((payment ? paymentPeriod(payment) : periodOf(dispute.openedOn)) !== period) continue;
    const [deduction] = linesFor("adjustment", dispute.gateway, dispute.disputeId);
    if (dispute.status === "won") {
      if (!deduction) clear("DISPUTE_WON", dispute.amount);
      continue;
    }
    const reason = dispute.reason.replaceAll("_", " ") || "no reason given";
    const outcome = dispute.status === "lost" ? "and we lost" : "and the case is still open";
    const effect = deduction
      ? `${formatInr(-deduction.amount)} was deducted from the payout of ${formatDate(deduction.settledOn)}`
      : "no payout we have seen deducts it yet, so expect it to be taken";
    flag("CHARGEBACK", {
      orderId: payment?.orderId, paymentId: dispute.paymentId, amount: dispute.amount, since: dispute.openedOn, urgent: dispute.status === "open",
      explanation: `The customer disputed this payment on ${formatDate(dispute.openedOn)} (${reason}) ${outcome}; ${effect}.`,
    });
  }

  // The bank: did each payout and remittance arrive, in full?
  const creditsByRef = groupBy(facts.bank.filter((b) => b.ref !== ""), (b) => b.ref);

  interface Batch {
    kind: "gateway" | "cod";
    id: string;
    ref: string;
    sender: string;
    sentOn: string;
    items: { period: string; amount: number }[];
  }
  function reconcileBatch({ kind, id, ref, sender, sentOn, items }: Batch) {
    const ours = items.filter((i) => i.period === period);
    if (!ours.length) return;
    const total = sum(items, (i) => i.amount);
    const share = sum(ours, (i) => i.amount);
    const credits = creditsByRef.get(ref);
    const claim = `${sender} says it sent ${formatInr(total)} on ${formatDate(sentOn)} (${ref})`;

    if (credits) {
      walk.received += share;
      const gap = total - sum(credits, (c) => c.amount);
      if (gap === 0 || homePeriod(items) !== period) return;
      walk.received -= gap;
      postGap(gap);
      flag(gap > 0 ? "BANK_CREDIT_SHORT" : "BANK_CREDIT_EXCESS", {
        paymentId: id, amount: Math.abs(gap), since: sentOn,
        explanation: `${claim}, but the bank shows ${formatInr(total - gap)}, which is ${formatInr(Math.abs(gap))} ${gap > 0 ? "less" : "more"}.`,
      });
      return;
    }
    // A payout of refunds alone nets negative, and the gateway carries it into the next one.
    if (share <= 0 || !isOverdue(sentOn, coverage.bank)) {
      walk[kind === "cod" ? "inTransitCod" : "inTransitGateway"] += share;
      return;
    }
    walk.missing += share;
    const portion = share === total ? "" : `, ${formatInr(share)} of it for this month's orders`;
    flag(kind === "cod" ? "COD_REMITTANCE_NOT_IN_BANK" : "SETTLEMENT_NOT_IN_BANK", {
      paymentId: id, amount: share, since: sentOn,
      explanation: `${claim}${portion}, but no such credit appears on the bank statement up to ${formatDate(coverage.bank!)}.`,
    });
  }

  const payouts = groupBy(facts.settlements, (s) => s.utr);
  for (const [ref, lines] of payouts) {
    const [{ settlementId, gateway, settledOn }] = lines as [SettlementLine];
    reconcileBatch({
      kind: "gateway", id: settlementId, ref, sender: GATEWAY_NAME[gateway], sentOn: settledOn,
      items: lines.map((l) => ({ period: periodOfLine.get(l)!, amount: net(l) })),
    });
  }
  const transfers = groupBy(facts.remittances, (r) => r.ref);
  for (const [ref, rows] of transfers) {
    const [{ courier, remittedOn }] = rows as [CodRemittance];
    reconcileBatch({
      kind: "cod", id: ref, ref, sender: courier, sentOn: remittedOn,
      items: rows.map((r) => {
        const order = orderOfRow.get(r);
        return { period: order ? orderPeriod(order) : periodOf(r.remittedOn), amount: r.remitted };
      }),
    });
  }

  const couriers = [...new Set(facts.remittances.map((r) => r.courier.toLowerCase()))].filter(Boolean);
  const isFromGatewayOrCourier = (narration: string) => GATEWAY_OR_COD.test(narration) || couriers.some((name) => narration.toLowerCase().includes(name));
  for (const line of facts.bank) {
    if (line.amount <= 0 || periodOf(line.date) !== period || !isFromGatewayOrCourier(line.narration)) continue;
    if (payouts.has(line.ref) || transfers.has(line.ref)) continue;
    const reportReaches = /razorpay/i.test(line.narration) ? coverage.razorpay : /cashfree/i.test(line.narration) ? coverage.cashfree : coverage.cod;
    if (reportReaches === null || line.date > reportReaches) continue;
    walk.received += line.amount;
    walk.extraCollected += line.amount;
    flag("UNMATCHED_BANK_CREDIT", {
      paymentId: line.ref, amount: line.amount, since: line.date,
      explanation: `${formatInr(line.amount)} arrived on ${formatDate(line.date)} as "${line.narration}", but no payout or remittance report mentions it.`,
    });
  }

  walk.shouldReachBank = walk.expected + walk.extraCollected + walk.carriedIn - walk.fees - walk.refunds - walk.chargebacks;
  walk.difference =
    walk.shouldReachBank - (walk.received + walk.inTransitGateway + walk.inTransitCod + walk.awaitingData + walk.missing);

  const urgency = { high: 0, normal: 1 };
  exceptions.sort((a, b) => urgency[a.priority] - urgency[b.priority] || b.amount - a.amount || (a.key < b.key ? -1 : 1));
  return {
    period, asOf: options.asOf ?? null, walk, exceptions, coverage, orderCount: orders.length, inferred: [...inferred],
    cleared: [...cleared.values()].sort((a, b) => (a.code < b.code ? -1 : 1)),
  };
}

/** A shortfall on a payout that spans two months goes to the month with the most lines in it. */
function homePeriod(items: { period: string }[]): string {
  const counts = [...groupBy(items, (i) => i.period)].map(([period, group]) => ({ period, size: group.length }));
  return counts.sort((a, b) => b.size - a.size || (a.period < b.period ? -1 : 1))[0]!.period;
}

function interval(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "moments";
  if (minutes === 1) return "1 minute";
  return minutes < 120 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`;
}

/**
 * The contract rates are not in any file, so the usual rate is learned: the one most payments of that
 * gateway and method were charged. Too few payments, or no clear norm, and there is nothing to compare.
 */
function learnUsualCharges(payments: Payment[]): (payment: Payment) => number | null {
  const priced = payments.filter((p) => p.status === "captured" && p.fee !== null && p.amount > 0);
  const usual = new Map<string, number>();
  for (const [key, group] of groupBy(priced, (p) => `${p.gateway}/${p.method}`)) {
    const byRate = [...groupBy(group, (p) => Math.round((p.fee! / p.amount) * 10_000))];
    const [rate, matching] = byRate.sort((a, b) => b[1].length - a[1].length)[0]!;
    if (group.length >= 20 && matching.length >= group.length * 0.8) usual.set(key, rate);
  }
  return ({ gateway, method, amount }) => {
    const rate = usual.get(`${gateway}/${method}`);
    if (rate === undefined) return null;
    const fee = Math.round((amount * rate) / 10_000);
    return fee + Math.round(fee * 0.18);
  };
}
