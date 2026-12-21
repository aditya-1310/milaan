import { parse } from "csv-parse/sync";
import type { Facts, Gateway } from "./facts";
import { parsePaise, parseRupees } from "./money";
import { parseDate, parseInstant } from "./time";

type Row = Record<string, string>;

export interface Source<K extends keyof Facts = keyof Facts> {
  label: string;
  /** Which fact table the rows land in. Both gateways' files share the same tables. */
  table: K;
  columns: string[];
  read(row: Row): Facts[K][number];
}

function gateway(text: string): Gateway {
  const value = text.trim().toLowerCase();
  if (value !== "razorpay" && value !== "cashfree") throw new Error(`"${text}" is not a gateway we know`);
  return value;
}

function oneOf<T extends string>(text: string, mapping: Record<string, T>): T {
  const value = mapping[text.trim().toLowerCase()];
  if (!value) throw new Error(`"${text}" is not one of ${Object.keys(mapping).join(", ")}`);
  return value;
}

function required(text: string): string {
  const value = text.trim();
  if (!value) throw new Error("is empty");
  return value;
}

/** Names the offending column in the error, so finance can find the cell. */
function field<T>(row: Row, column: string, read: (text: string) => T): T {
  try {
    return read(row[column] ?? "");
  } catch (error) {
    throw new Error(`${column}: ${(error as Error).message}`);
  }
}

const source = <K extends keyof Facts>(definition: Source<K>) => definition as unknown as Source;

export const SOURCES = {
  orders: source({
    label: "Store orders",
    table: "orders",
    columns: ["order_id", "created_at", "total", "payment_method", "gateway", "financial_status", "fulfillment_status", "delivery_status", "delivered_at", "tags"],
    read: (r) => ({
      orderId: field(r, "order_id", required),
      placedAt: field(r, "created_at", parseInstant),
      total: field(r, "total", parseRupees),
      method: r.payment_method!.toLowerCase(),
      gateway: r.gateway!.toLowerCase(),
      financialStatus: r.financial_status!.toLowerCase(),
      fulfillmentStatus: r.fulfillment_status!.toLowerCase(),
      deliveryStatus: r.delivery_status!.toLowerCase(),
      deliveredOn: r.delivered_at ? field(r, "delivered_at", parseDate) : null,
      tags: r.tags!,
    }),
  }),
  razorpay_payments: source({
    label: "Razorpay payments",
    table: "payments",
    columns: ["id", "order_receipt", "amount", "status", "method", "fee", "tax", "created_at"],
    read: (r) => ({
      gateway: "razorpay",
      paymentId: field(r, "id", required),
      orderId: r.order_receipt!,
      amount: field(r, "amount", parsePaise),
      status: field(r, "status", (t) => oneOf(t, { captured: "captured", failed: "failed" })),
      method: r.method!,
      fee: field(r, "fee", parsePaise),
      tax: field(r, "tax", parsePaise),
      at: field(r, "created_at", parseInstant),
    }),
  }),
  cashfree_payments: source({
    label: "Cashfree payments",
    table: "payments",
    columns: ["cf_payment_id", "order_id", "payment_amount", "payment_status", "payment_group", "payment_time", "service_charge", "service_tax"],
    read: (r) => ({
      gateway: "cashfree",
      paymentId: field(r, "cf_payment_id", required),
      orderId: r.order_id!,
      amount: field(r, "payment_amount", parseRupees),
      status: field(r, "payment_status", (t) => oneOf(t, { success: "captured", failed: "failed" })),
      method: r.payment_group!,
      fee: field(r, "service_charge", parseRupees),
      tax: field(r, "service_tax", parseRupees),
      at: field(r, "payment_time", parseInstant),
    }),
  }),
  razorpay_settlements: source({
    label: "Razorpay settlements",
    table: "settlements",
    columns: ["settlement_id", "type", "entity_id", "amount", "fee", "tax", "settled_on", "utr"],
    read: (r) => ({
      gateway: "razorpay",
      settlementId: field(r, "settlement_id", required),
      type: field(r, "type", (t) => oneOf(t, { payment: "payment", refund: "refund", adjustment: "adjustment" })),
      entityId: field(r, "entity_id", required),
      amount: field(r, "amount", parsePaise),
      fee: field(r, "fee", parsePaise),
      tax: field(r, "tax", parsePaise),
      settledOn: field(r, "settled_on", parseDate),
      utr: field(r, "utr", required),
    }),
  }),
  cashfree_settlements: source({
    label: "Cashfree settlements",
    table: "settlements",
    columns: ["settlement_id", "transfer_type", "reference_id", "amount", "service_charge", "service_tax", "settlement_date", "utr_no"],
    read: (r) => ({
      gateway: "cashfree",
      settlementId: field(r, "settlement_id", required),
      type: field(r, "transfer_type", (t) => oneOf(t, { payment: "payment", refund: "refund", adjustment: "adjustment" })),
      entityId: field(r, "reference_id", required),
      amount: field(r, "amount", parseRupees),
      fee: field(r, "service_charge", parseRupees),
      tax: field(r, "service_tax", parseRupees),
      settledOn: field(r, "settlement_date", parseDate),
      utr: field(r, "utr_no", required),
    }),
  }),
  refunds: source({
    label: "Refunds",
    table: "refunds",
    columns: ["refund_id", "gateway", "order_id", "payment_id", "amount", "status", "created_at"],
    read: (r) => ({
      refundId: field(r, "refund_id", required),
      gateway: field(r, "gateway", gateway),
      orderId: r.order_id!,
      paymentId: field(r, "payment_id", required),
      amount: field(r, "amount", parseRupees),
      status: field(r, "status", (t) => oneOf(t, { processed: "processed", failed: "failed" })),
      at: field(r, "created_at", parseInstant),
    }),
  }),
  chargebacks: source({
    label: "Chargebacks",
    table: "chargebacks",
    columns: ["dispute_id", "gateway", "payment_id", "amount", "reason", "status", "opened_at"],
    read: (r) => ({
      disputeId: field(r, "dispute_id", required),
      gateway: field(r, "gateway", gateway),
      paymentId: field(r, "payment_id", required),
      amount: field(r, "amount", parseRupees),
      reason: r.reason!,
      status: field(r, "status", (t) => oneOf(t, { open: "open", won: "won", lost: "lost" })),
      openedOn: field(r, "opened_at", parseDate),
    }),
  }),
  cod_remittances: source({
    label: "COD remittances",
    table: "remittances",
    columns: ["courier", "awb", "order_id", "cod_collected", "remitted_amount", "remittance_ref", "remittance_date"],
    read: (r) => ({
      courier: r.courier!,
      awb: field(r, "awb", required),
      orderId: r.order_id!,
      collected: field(r, "cod_collected", parseRupees),
      remitted: field(r, "remitted_amount", parseRupees),
      ref: field(r, "remittance_ref", required),
      remittedOn: field(r, "remittance_date", parseDate),
    }),
  }),
  bank_statement: source({
    label: "Bank statement",
    table: "bank",
    columns: ["date", "narration", "credit", "debit", "balance"],
    read: (r) => ({
      date: field(r, "date", parseDate),
      narration: r.narration!,
      ref: r.narration!.split("/")[1]?.trim() ?? "",
      amount: field(r, "credit", (t) => parseRupees(t || "0")) - field(r, "debit", (t) => parseRupees(t || "0")),
      balance: field(r, "balance", parseRupees),
    }),
  }),
} satisfies Record<string, Source>;

export type SourceName = keyof typeof SOURCES;

export interface ParsedSource {
  source: SourceName;
  table: keyof Facts;
  rows: Facts[keyof Facts][number][];
  rejected: { line: number; reason: string }[];
}

/** Something wrong with the file as a whole, worded for the person who uploaded it. */
export class UnreadableFile extends Error {}

/** Files are recognised by their columns, because next month's may be named anything. */
function detect(header: string[]): SourceName {
  const present = new Set(header);
  const ranked = (Object.keys(SOURCES) as SourceName[])
    .map((name) => ({ name, missing: SOURCES[name].columns.filter((c) => !present.has(c)), size: SOURCES[name].columns.length }))
    .sort((a, b) => a.missing.length / a.size - b.missing.length / b.size);
  const best = ranked[0]!;
  if (best.missing.length === 0) return best.name;
  if (best.missing.length <= best.size * 0.6)
    throw new UnreadableFile(`This looks like ${SOURCES[best.name].label.toLowerCase()}, but it is missing: ${best.missing.join(", ")}.`);
  throw new UnreadableFile("This file is not recognised. Its columns do not match any report Milaan reads.");
}

type ParsedRecord = { record: Row; info: { lines: number } };

function readCsv(text: string): { header: string[]; records: ParsedRecord[] } {
  let header: string[] = [];
  try {
    const records = parse(text, {
      bom: true, trim: true, skip_empty_lines: true, relax_column_count: true, info: true,
      columns: (names: string[]) => (header = names.map((h) => h.toLowerCase())),
    }) as unknown as ParsedRecord[];
    return { header, records };
  } catch (error) {
    throw new UnreadableFile(`This is not a CSV we can read: ${(error as Error).message}`);
  }
}

export function parseSource(text: string): ParsedSource {
  const { header, records } = readCsv(text);
  if (!header.length) throw new UnreadableFile("This file is empty.");

  const source = detect(header);
  const { table, read, columns } = SOURCES[source] as Source;
  const parsed: ParsedSource = { source, table, rows: [], rejected: [] };
  for (const { record, info } of records) {
    try {
      const absent = columns.find((c) => record[c] === undefined);
      if (absent) throw new Error(`${absent}: the row ends early`);
      parsed.rows.push(read(record));
    } catch (error) {
      parsed.rejected.push({ line: info.lines, reason: (error as Error).message });
    }
  }
  return parsed;
}
