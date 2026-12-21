/** All money is integer paise. All dates are IST calendar days, `YYYY-MM-DD`. */

export type Gateway = "razorpay" | "cashfree";

export interface Order {
  orderId: string;
  /** Epoch milliseconds. */
  placedAt: number;
  total: number;
  method: string;
  gateway: string;
  financialStatus: string;
  fulfillmentStatus: string;
  deliveryStatus: string;
  deliveredOn: string | null;
  tags: string;
}

export interface Payment {
  gateway: Gateway;
  paymentId: string;
  orderId: string;
  amount: number;
  status: "captured" | "failed";
  method: string;
  /** Null when we only know the payment from a webhook, which carries no fee. */
  fee: number | null;
  tax: number | null;
  at: number;
}

export interface Refund {
  refundId: string;
  gateway: Gateway;
  orderId: string;
  paymentId: string;
  amount: number;
  status: "processed" | "failed";
  at: number;
}

export interface Chargeback {
  disputeId: string;
  gateway: Gateway;
  paymentId: string;
  amount: number;
  reason: string;
  status: "open" | "won" | "lost";
  openedOn: string;
}

/** One item inside a gateway payout. Refunds and adjustments carry a negative amount. */
export interface SettlementLine {
  gateway: Gateway;
  settlementId: string;
  type: "payment" | "refund" | "adjustment";
  entityId: string;
  amount: number;
  fee: number;
  tax: number;
  settledOn: string;
  utr: string;
}

export interface CodRemittance {
  courier: string;
  awb: string;
  orderId: string;
  collected: number;
  remitted: number;
  ref: string;
  remittedOn: string;
}

export interface BankLine {
  date: string;
  narration: string;
  /** Transfer reference parsed out of the narration, empty when there is none. */
  ref: string;
  /** Credits positive, debits negative. */
  amount: number;
  balance: number;
}

export interface Facts {
  orders: Order[];
  payments: Payment[];
  refunds: Refund[];
  chargebacks: Chargeback[];
  settlements: SettlementLine[];
  remittances: CodRemittance[];
  bank: BankLine[];
}
