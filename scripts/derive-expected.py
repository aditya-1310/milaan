"""Derives November's exceptions straight from the raw files, sharing no code with the app.

    python scripts/derive-expected.py data/2026-11 > tests/fixtures/november-expected.csv

The engine's tests compare against this file, so a bug would have to be made twice,
in two languages, to go unnoticed.
"""
import csv
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

DATA = Path(sys.argv[1])
IST = timezone(timedelta(hours=5, minutes=30))


def rows(name):
    with open(DATA / f"{name}.csv", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def paise(rupees):
    return int(Decimal(rupees or "0") * 100)


orders = {r["order_id"]: r for r in rows("store_orders")}
captured, failed = defaultdict(list), defaultdict(list)
for r in rows("razorpay_payments"):
    at = datetime.fromtimestamp(int(r["created_at"]), IST)
    side = captured if r["status"] == "captured" else failed
    side[r["order_receipt"]].append((at, r["id"], int(r["amount"])))
for r in rows("cashfree_payments"):
    at = datetime.strptime(r["payment_time"], "%d-%m-%Y %H:%M:%S").replace(tzinfo=IST)
    side = captured if r["payment_status"] == "SUCCESS" else failed
    side[r["order_id"]].append((at, r["cf_payment_id"], paise(r["payment_amount"])))

settled, batches = set(), {}
for r in rows("razorpay_settlements"):
    settled.add(r["entity_id"])
    b = batches.setdefault(r["settlement_id"], [r["utr"], 0])
    b[1] += int(r["amount"]) - int(r["fee"]) - int(r["tax"])
for r in rows("cashfree_settlements"):
    settled.add(r["reference_id"])
    b = batches.setdefault(r["settlement_id"], [r["utr_no"], 0])
    b[1] += paise(r["amount"]) - paise(r["service_charge"]) - paise(r["service_tax"])

bank = {r["narration"].split("/")[1]: paise(r["credit"]) for r in rows("bank_statement") if r["credit"]}
refunds = rows("refunds")
refunded = {r["payment_id"] for r in refunds if r["status"] == "processed"}
order_of = {pid: oid for side in (captured, failed) for oid, ps in side.items() for _, pid, _ in ps}
found = []


def flag(kind, order_id, payment_id, amount):
    found.append((kind, order_id, payment_id, amount))


for oid, payments in captured.items():
    payments.sort()
    order = orders.get(oid)
    if order is None:
        for at, pid, amount in payments:
            if at.month == 11:  # 1 December IST payments belong to orders we were not given
                flag("PAYMENT_WITHOUT_ORDER", oid, pid, amount)
        continue
    for _, pid, amount in payments[1:]:
        if pid not in refunded:
            flag("DUPLICATE_PAYMENT", oid, pid, amount)
    short = paise(order["total"]) - payments[0][2]
    if short:
        flag("PAYMENT_AMOUNT_MISMATCH", oid, payments[0][1], abs(short))
    for _, pid, amount in payments:
        if pid not in settled:
            flag("PAYMENT_NOT_SETTLED", oid, pid, amount)

for oid, attempts in failed.items():
    if oid not in captured and oid in orders:
        flag("PAID_ORDER_PAYMENT_FAILED", oid, attempts[-1][1], paise(orders[oid]["total"]))

for sid, (utr, net) in batches.items():
    if utr not in bank:
        flag("SETTLEMENT_NOT_IN_BANK", "", sid, net)
    elif bank[utr] != net:
        flag("BANK_CREDIT_SHORT", "", sid, net - bank[utr])

remitted = {}
for r in rows("cod_remittances"):
    remitted[r["order_id"]] = r
    gap = paise(r["cod_collected"]) - paise(r["remitted_amount"])
    if gap:
        flag("COD_SHORT_REMITTANCE", r["order_id"], r["awb"], gap)
for oid, o in orders.items():
    if o["payment_method"] == "cod" and oid not in remitted:
        delivered = date.fromisoformat(o["delivered_at"][:10])
        if delivered + timedelta(days=10) < date(2026, 12, 9):
            flag("COD_NOT_REMITTED", oid, "", paise(o["total"]))

for r in refunds:
    if r["status"] == "failed":
        flag("REFUND_FAILED", r["order_id"], r["payment_id"], paise(r["amount"]))
for r in rows("chargebacks"):
    if r["status"] != "won":
        flag("CHARGEBACK", order_of[r["payment_id"]], r["payment_id"], paise(r["amount"]))

out = csv.writer(sys.stdout, lineterminator="\n")
out.writerow(["issue_type", "order_id", "payment_id", "amount"])
for kind, oid, pid, amount in sorted(found):
    out.writerow([kind, oid, pid, f"{Decimal(amount) / 100:.2f}"])
