"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { formatInr } from "@/domain/money";
import type { Exception } from "@/domain/reconcile";
import { RULES, type ExceptionType, type Group } from "@/domain/rules";
import { daysBetween } from "@/domain/time";
import { ExceptionDrawer, STATUS_LABEL, type Review } from "./exception-drawer";

type Item = Exception & { review: Review | null };

const TABS: [Group | "all", string][] = [["all", "All"], ["missing", "Missing"], ["held", "Not ours"], ["taken", "Taken back"]];

function StatusTag({ review, priority }: Pick<Item, "review" | "priority">) {
  if (review && review.status !== "open") return <span className={`tag ${review.status}`}>{STATUS_LABEL[review.status]}</span>;
  return priority === "high" ? <span className="tag urgent">Urgent</span> : <span className="tag">To do</span>;
}

export function Worklist({ period, exceptions, today }: { period: string; exceptions: Item[]; today: string }) {
  const router = useRouter();
  const wanted = useSearchParams().get("type");
  const [group, setGroup] = useState<Group | "all">("all");
  const [type, setType] = useState<ExceptionType | "all">(wanted && wanted in RULES ? (wanted as ExceptionType) : "all");
  const [showResolved, setShowResolved] = useState(false);
  const [search, setSearch] = useState("");
  const [openKey, setOpenKey] = useState<string | null>(null);

  const types = useMemo(() => [...new Set(exceptions.map((e) => e.type))].sort((a, b) => RULES[a].title.localeCompare(RULES[b].title)), [exceptions]);
  const q = search.trim().toLowerCase();
  const shown = exceptions.filter(
    (e) =>
      (group === "all" || e.group === group) &&
      (type === "all" || e.type === type) &&
      (showResolved || e.review?.status !== "resolved") &&
      (!q || [e.orderId, e.paymentId, e.explanation, RULES[e.type].title].some((text) => text.toLowerCase().includes(q))),
  );
  const resolved = exceptions.filter((e) => e.review?.status === "resolved").length;
  const open = exceptions.find((e) => e.key === openKey);

  return (
    <>
      <div className="toolbar">
        <div className="tabs" role="group" aria-label="Kind of problem">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={group === id && type === "all"} onClick={() => { setGroup(id); setType("all"); }}>
              {label} <span className="num">{id === "all" ? exceptions.length : exceptions.filter((e) => e.group === id).length}</span>
            </button>
          ))}
        </div>
        <select className="field" aria-label="Problem" value={type} onChange={(e) => { setType(e.target.value as ExceptionType | "all"); setGroup("all"); }}>
          <option value="all">Every problem</option>
          {types.map((t) => <option key={t} value={t}>{RULES[t].title}</option>)}
        </select>
        <input className="field search" type="search" aria-label="Search" placeholder="Order, payment ID, AWB or courier" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="key"><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Show resolved ({resolved})</label>
      </div>

      <section className="card" aria-label="Exceptions">
        <div className="card-head">
          <span className="muted">{shown.length === 1 ? "1 exception" : `${shown.length} exceptions`}</span>
          <strong className="num">{formatInr(shown.reduce((sum, e) => sum + e.amount, 0))}</strong>
        </div>
        {shown.length === 0 ? (
          <div className="empty"><strong>Nothing here</strong>{exceptions.length ? "No exception matches these filters." : "Every rupee we can check is where it should be."}</div>
        ) : (
          <div className="table-wrap">
            <table className="table clickable stack">
              <thead>
                <tr>
                  <th scope="col">Problem</th><th scope="col">Order</th><th scope="col">Payment, payout or AWB</th>
                  <th scope="col" className="right">Amount</th><th scope="col" className="right">Age</th><th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((e) => {
                  const age = daysBetween(e.since, today);
                  return (
                    <tr key={e.key} onClick={() => setOpenKey(e.key)}>
                      <td className="wide"><button type="button" className="open-row">{RULES[e.type].title}</button><div className="small muted">{e.explanation}</div></td>
                      <td className="ref num">{e.orderId || <span className="muted">Whole payout</span>}</td>
                      <td className="ref">{e.paymentId || <span className="muted">Not known</span>}</td>
                      <td className="right num"><strong>{formatInr(e.amount)}</strong></td>
                      <td className="right num muted">{age > 0 ? `${age} days` : "New"}</td>
                      <td><StatusTag review={e.review} priority={e.priority} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {open && <ExceptionDrawer key={open.key} period={period} exception={open} onClose={() => setOpenKey(null)} onSaved={() => router.refresh()} />}
    </>
  );
}
