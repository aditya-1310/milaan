import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseSource } from "@/domain/sources";
import { formatInr, formatPaise, parsePaise, parseRupees } from "@/domain/money";
import { istDate, parseInstant, periodOf } from "@/domain/time";

const read = (name: string) => readFileSync(`data/2026-11/${name}`, "utf8");

describe("reading files", () => {
  it.each([
    ["store_orders", "orders", 5000],
    ["razorpay_payments", "razorpay_payments", 2506],
    ["cashfree_payments", "cashfree_payments", 1041],
    ["refunds", "refunds", 48],
    ["chargebacks", "chargebacks", 6],
    ["razorpay_settlements", "razorpay_settlements", 2409],
    ["cashfree_settlements", "cashfree_settlements", 994],
    ["cod_remittances", "cod_remittances", 1413],
    ["bank_statement", "bank_statement", 227],
  ])("recognises %s by its columns, not its name", (file, source, count) => {
    const parsed = parseSource(read(`${file}.csv`));
    expect(parsed.source).toBe(source);
    expect(parsed.rows).toHaveLength(count);
    expect(parsed.rejected).toEqual([]);
  });

  it("reads paise from one gateway and rupees from the other", () => {
    const a = parseSource("id,order_receipt,amount,currency,status,method,fee,tax,created_at\npay_1,PG1,64900,INR,captured,upi,1298,234,1793489711\n");
    const b = parseSource("cf_payment_id,order_id,payment_amount,payment_currency,payment_status,payment_group,payment_time,service_charge,service_tax\n1,PG1,649.00,INR,SUCCESS,upi,01-11-2026 05:05:11,12.98,2.34\n");
    expect(a.rows[0]).toMatchObject({ amount: 64900, fee: 1298, tax: 234, at: 1793489711000 });
    expect(b.rows[0]).toMatchObject({ amount: 64900, fee: 1298, tax: 234, at: 1793489711000 });
  });

  it("survives a BOM, reordered columns, CRLF, extra columns and spreadsheet number formatting", () => {
    const { rows, rejected } = parseSource('\uFEFFstatus,amount,refund_id,gateway,order_id,payment_id,created_at,remarks\r\nprocessed,"₹1,299.50",r1,Razorpay,PG1,pay_1,2026-11-05T10:43:27+05:30,ok\r\n');
    expect(rejected).toEqual([]);
    expect(rows[0]).toMatchObject({ refundId: "r1", gateway: "razorpay", amount: 129950 });
  });

  it("sets unreadable rows aside with their line number instead of guessing", () => {
    const { rows, rejected } = parseSource("refund_id,gateway,order_id,payment_id,amount,status,created_at\nr1,razorpay,PG1,pay_1,12x,processed,2026-11-05T10:43:27+05:30\nr2,razorpay,PG2,pay_2,10.00,processed,2026-11-05T10:43:27+05:30\n");
    expect(rows).toHaveLength(1);
    expect(rejected).toEqual([{ line: 2, reason: 'amount: "12x" is not an amount' }]);
  });

  it("accepts a report with no rows, because a month can have no disputes", () => {
    expect(parseSource("dispute_id,gateway,payment_id,amount,reason,status,opened_at\n")).toMatchObject({ source: "chargebacks", rows: [], rejected: [] });
    expect(() => parseSource("")).toThrow(/empty/);
  });

  it("reads numbers and times the way spreadsheets rewrite them", () => {
    expect(parsePaise("49900.0")).toBe(499_00);
    expect(() => parsePaise("49900.5")).toThrow();
    expect(parseInstant("1793489711000")).toBe(1793489711000);
    expect(parseInstant("2026-11-01T05:05:11.250")).toBe(Date.parse("2026-11-01T05:05:11.250+05:30"));
  });

  it("refuses a file it does not recognise and names the closest match", () => {
    expect(() => parseSource("refund_id,gateway,order_id\nr1,razorpay,PG1\n")).toThrow(/looks like refunds.*missing.*payment_id/i);
    expect(() => parseSource("a,b\n1,2\n")).toThrow(/not recognised/i);
  });
});

describe("money and time", () => {
  it("never touches floating point", () => {
    expect(parseRupees("1144.95")).toBe(114495);
    expect(parseRupees("0.1")).toBe(10);
    expect(parseRupees("-30.05")).toBe(-3005);
    expect(() => parseRupees("1.005")).toThrow();
  });

  it("formats the Indian way", () => {
    expect(formatInr(12_34_567_89)).toBe("₹12,34,567.89");
    expect(formatPaise(5)).toBe("0.05");
  });

  it("puts the small hours of 1 December IST in December, whatever UTC says", () => {
    const at = Date.parse("2026-11-30T18:31:00Z");
    expect(istDate(at)).toBe("2026-12-01");
    expect(periodOf(istDate(at))).toBe("2026-12");
  });
});
