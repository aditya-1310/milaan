/**
 * What finance sees for each kind of problem.
 *
 * missing: should be in our bank and is not.
 * taken:   was ours, and somebody took it back or overcharged us.
 * held:    is in our bank (or on its way) but is not ours to keep, or nobody knows whose it is.
 */
export type Group = "missing" | "taken" | "held";

export interface Rule {
  group: Group;
  title: string;
  nextStep: string;
  /** A customer is out of pocket until someone acts. */
  customerHarmed?: true;
}

const rules = <T extends Record<string, Rule>>(catalogue: T): Record<keyof T, Rule> => catalogue;

export const RULES = rules({
  PAID_ORDER_PAYMENT_FAILED: { group: "missing", title: "Marked paid, payment failed", nextStep: "Ask the customer to pay again, then find out why the store marked this order paid." },
  PAID_ORDER_NO_PAYMENT: { group: "missing", title: "Marked paid, no payment found", nextStep: "Look the order up in the gateway dashboard. If there is no payment, collect it from the customer." },
  PAYMENT_AMOUNT_MISMATCH: { group: "missing", title: "Paid a different amount", nextStep: "Check for a coupon or order edit after payment, then collect or refund the difference." },
  PAYMENT_NOT_SETTLED: { group: "missing", title: "Captured, never paid out", nextStep: "Raise a ticket with the gateway, quoting the payment ID." },
  SETTLEMENT_AMOUNT_MISMATCH: { group: "missing", title: "Paid out a different amount", nextStep: "Ask the gateway why the payout differs from the capture." },
  SETTLEMENT_NOT_IN_BANK: { group: "missing", title: "Payout never reached the bank", nextStep: "Ask the gateway to trace the UTR, and ask the bank whether the transfer was returned." },
  BANK_CREDIT_SHORT: { group: "missing", title: "Bank credited less than the payout", nextStep: "Send the gateway the settlement ID and the bank line, and claim the difference." },
  COD_NOT_REMITTED: { group: "missing", title: "Courier has not sent the cash", nextStep: "Chase the courier for this order. It is past the 10 days they agreed to." },
  COD_SHORT_REMITTANCE: { group: "missing", title: "Courier sent less cash", nextStep: "Claim the shortfall from the courier, quoting the AWB." },
  COD_REMITTANCE_NOT_IN_BANK: { group: "missing", title: "COD transfer never reached the bank", nextStep: "Ask the courier for proof of the transfer." },

  CHARGEBACK: { group: "taken", title: "Customer dispute", nextStep: "If it is still open, send delivery proof before the deadline. If it is lost, write it off." },
  DISPUTE_WRONGLY_DEDUCTED: { group: "taken", title: "Deducted for a dispute we won", nextStep: "Ask the gateway to reverse the deduction." },
  UNKNOWN_DEDUCTION: { group: "taken", title: "Deduction nobody can explain", nextStep: "Ask the gateway what this deduction was for." },
  REFUND_AMOUNT_MISMATCH: { group: "taken", title: "Refund deducted at a different amount", nextStep: "Ask the gateway to correct the deduction." },
  REFUND_EXCEEDS_PAYMENT: { group: "taken", title: "Refunded more than was paid", nextStep: "Check who issued the extra refund, and ask the customer to return it." },
  GATEWAY_FEE_OVERCHARGED: { group: "taken", title: "Fee above the usual rate", nextStep: "Claim the excess fee and GST from the gateway." },

  DUPLICATE_PAYMENT: { group: "held", title: "Customer charged twice", nextStep: "Refund the second charge.", customerHarmed: true },
  REFUND_FAILED: { group: "held", title: "Refund failed", nextStep: "Send the refund again, by bank transfer if the gateway keeps failing.", customerHarmed: true },
  REFUND_MISSING: { group: "held", title: "Marked refunded, no refund found", nextStep: "Issue the refund, or correct the order's status.", customerHarmed: true },
  REFUND_NOT_IN_SETTLEMENT: { group: "held", title: "Refund not deducted from any payout", nextStep: "Confirm with the gateway that the customer really received it.", customerHarmed: true },
  PAYMENT_WITHOUT_ORDER: { group: "held", title: "Payment with no order", nextStep: "Find the customer from the gateway dashboard, then create the order or refund it." },
  SETTLEMENT_WITHOUT_PAYMENT: { group: "held", title: "Paid out for an unknown payment", nextStep: "Look this payment ID up in the gateway dashboard." },
  PAYMENT_SETTLED_TWICE: { group: "held", title: "Same payment paid out twice", nextStep: "Expect the gateway to take one back. Do not count it as income." },
  BANK_CREDIT_EXCESS: { group: "held", title: "Bank credited more than the payout", nextStep: "Ask the gateway what the extra amount is for." },
  UNMATCHED_BANK_CREDIT: { group: "held", title: "Bank credit nobody can explain", nextStep: "Ask the sender for the report that goes with this transfer." },
  COD_WITHOUT_ORDER: { group: "held", title: "Cash for an unknown order", nextStep: "Ask the courier which shipment this AWB belongs to." },
  COD_EXCESS_REMITTANCE: { group: "held", title: "Courier sent too much cash", nextStep: "Check for a double remittance, and expect the courier to adjust it." },
});

export type ExceptionType = keyof typeof RULES;

/** How long money may take before it counts as late. From the brief and the courier agreement. */
export const TERMS = {
  settlementDays: 2,
  codDays: 10,
  /** With no delivery date to count from, cash is chased this long after the order. */
  undeliveredDays: 30,
};

/** At or above this, an exception goes to the top of the list whatever its kind. */
export const HIGH_VALUE = 2_000_00;
