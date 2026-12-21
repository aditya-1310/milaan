import type { Facts } from "@/domain/facts";

/** `field`: name in the domain. `write` turns the JSON value into SQL, `read` turns the column back. */
interface Column {
  field: string;
  column: string;
  type: "text" | "bigint" | "date" | "instant";
}

export interface Table {
  name: string;
  columns: Column[];
  key: string[];
  /** The column that dates the row, and how to compare it with an IST day. */
  dated: string;
  /** Extra assignments when a row already exists. The default is to overwrite with the newer file. */
  merge?: Record<string, string>;
  /** Identical rows within a file are numbered so genuine double entries are kept. */
  numbered?: true;
}

const text = (field: string, column: string): Column => ({ field, column, type: "text" });
const paise = (field: string, column = field): Column => ({ field, column, type: "bigint" });
const day = (field: string, column: string): Column => ({ field, column, type: "date" });
const instant = (field: string, column: string): Column => ({ field, column, type: "instant" });

export const istDay = (column: string) => `(${column} at time zone 'Asia/Kolkata')::date`;

export const TABLES: Record<keyof Facts, Table> = {
  orders: {
    name: "orders",
    columns: [
      text("orderId", "order_id"), instant("placedAt", "placed_at"), paise("total"), text("method", "method"), text("gateway", "gateway"),
      text("financialStatus", "financial_status"), text("fulfillmentStatus", "fulfillment_status"), text("deliveryStatus", "delivery_status"),
      day("deliveredOn", "delivered_on"), text("tags", "tags"),
    ],
    key: ["period", "order_id"],
    dated: istDay("placed_at"),
  },
  payments: {
    name: "payments",
    columns: [
      text("gateway", "gateway"), text("paymentId", "payment_id"), text("orderId", "order_id"), paise("amount"), text("status", "status"),
      text("method", "method"), paise("fee"), paise("tax"), instant("at", "paid_at"),
    ],
    key: ["gateway", "payment_id"],
    dated: istDay("paid_at"),
    // An export pulled before a webhook arrived must not undo the capture the webhook told us about.
    merge: { status: "case when payments.status = 'captured' then 'captured' else excluded.status end" },
  },
  refunds: {
    name: "refunds",
    columns: [
      text("refundId", "refund_id"), text("gateway", "gateway"), text("orderId", "order_id"), text("paymentId", "payment_id"),
      paise("amount"), text("status", "status"), instant("at", "created_at"),
    ],
    key: ["gateway", "refund_id"],
    dated: istDay("created_at"),
    // A webhook more than a second newer than the file's own timestamp knows better.
    merge: {
      status: "case when refunds.in_webhook and refunds.status_at > excluded.status_at + interval '1 second' then refunds.status else excluded.status end",
      status_at: "greatest(refunds.status_at, excluded.status_at)",
    },
  },
  chargebacks: {
    name: "chargebacks",
    columns: [
      text("disputeId", "dispute_id"), text("gateway", "gateway"), text("paymentId", "payment_id"), paise("amount"),
      text("reason", "reason"), text("status", "status"), day("openedOn", "opened_on"),
    ],
    key: ["gateway", "dispute_id"],
    dated: "opened_on",
  },
  settlements: {
    name: "settlement_lines",
    columns: [
      text("gateway", "gateway"), text("settlementId", "settlement_id"), text("type", "type"), text("entityId", "entity_id"),
      paise("amount"), paise("fee"), paise("tax"), day("settledOn", "settled_on"), text("utr", "utr"),
    ],
    key: ["gateway", "settlement_id", "type", "entity_id", "copy"],
    dated: "settled_on",
    numbered: true,
  },
  remittances: {
    name: "cod_remittances",
    columns: [
      text("courier", "courier"), text("awb", "awb"), text("orderId", "order_id"), paise("collected"), paise("remitted"),
      text("ref", "ref"), day("remittedOn", "remitted_on"),
    ],
    key: ["courier", "awb", "ref", "copy"],
    dated: "remitted_on",
    numbered: true,
  },
  bank: {
    name: "bank_lines",
    columns: [day("date", "date"), text("narration", "narration"), text("ref", "ref"), paise("amount"), paise("balance")],
    key: ["date", "narration", "amount", "balance", "copy"],
    dated: "date",
    numbered: true,
  },
};

const incoming = ({ field, type }: Column) =>
  type === "instant" ? `to_timestamp(r."${field}" / 1000.0)` : `r."${field}"`;

/** One statement per file: the rows travel as a single JSON parameter, so 5,000 orders are one round trip. */
export function upsertSql(table: Table): string {
  const names = table.columns.map((c) => c.column);
  const values = table.columns.map(incoming);
  const add = (name: string, value: string) => {
    names.push(name);
    values.push(value);
  };
  add("import_id", "$2");
  if (table.name === "orders") add("period", `to_char(to_timestamp(r."placedAt" / 1000.0) at time zone 'Asia/Kolkata', 'YYYY-MM')`);
  if (table.name === "refunds") add("status_at", `to_timestamp(r."at" / 1000.0)`);
  if (table.numbered) {
    const identity = table.key.filter((k) => k !== "copy").map((k) => incoming(table.columns.find((c) => c.column === k)!));
    add("copy", `row_number() over (partition by ${identity.join(", ")} order by r.n)`);
  }

  const record = table.columns.map((c) => `"${c.field}" ${c.type === "instant" ? "bigint" : c.type}`).join(", ");
  const assignments = names.filter((n) => !table.key.includes(n)).map((n) => `${n} = ${table.merge?.[n] ?? `excluded.${n}`}`);
  // A file that repeats a key would otherwise make Postgres refuse the whole statement. The last row wins.
  const source = table.numbered
    ? `select ${values.join(", ")} from r`
    : `select distinct on (${table.key.map((k) => values[names.indexOf(k)]).join(", ")}) ${values.join(", ")} from r order by ${table.key.map((k) => values[names.indexOf(k)]).join(", ")}, r.n desc`;
  return `
    with r as (
      select * from rows from (jsonb_to_recordset($1::jsonb) as (${record})) with ordinality as t(${table.columns.map((c) => `"${c.field}"`).join(", ")}, n)
    )
    insert into ${table.name} (${names.join(", ")}) ${source}
    on conflict (${table.key.join(", ")}) do update set ${assignments.join(", ")}`;
}

export function selectSql(table: Table): string {
  const columns = table.columns.map(({ field, column, type }) =>
    type === "instant" ? `(extract(epoch from ${column}) * 1000)::bigint as "${field}"` : `${column} as "${field}"`,
  );
  return `select ${columns.join(", ")} from ${table.name} where ${table.dated} between $1 and $2`;
}
