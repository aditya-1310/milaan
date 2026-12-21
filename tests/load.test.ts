import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { loadDirectory } from "@/domain/load";
import { reconcile } from "@/domain/reconcile";

const DATA = "data/2026-11";
const files = readdirSync(DATA).filter((f) => f.endsWith(".csv"));
let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "milaan-load-"));
  for (const file of files) copyFileSync(join(DATA, file), join(folder, file));
});
afterEach(() => rmSync(folder, { recursive: true }));

it.each(files)("gives the same answer when %s is in the folder twice", (file) => {
  copyFileSync(join(DATA, file), join(folder, `copy of ${file}`));
  const once = reconcile(loadDirectory(DATA).facts, { period: "2026-11" });
  const twice = reconcile(loadDirectory(folder).facts, { period: "2026-11" });
  expect({ walk: twice.walk, exceptions: twice.exceptions }).toEqual({ walk: once.walk, exceptions: once.exceptions });
});

it("keeps a payment captured when a later file still calls it failed, as the database does", () => {
  const file = (status: string) => `id,order_receipt,amount,currency,status,method,fee,tax,created_at\npay_late,PG1,64900,INR,${status},upi,0,0,1793489711\n`;
  writeFileSync(join(folder, "y.csv"), file("captured"));
  writeFileSync(join(folder, "z.csv"), file("failed"));
  expect(loadDirectory(folder).facts.payments.find((p) => p.paymentId === "pay_late")).toMatchObject({ status: "captured" });
});
