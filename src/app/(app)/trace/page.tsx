import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { formatInr } from "@/domain/money";
import type { Exception } from "@/domain/reconcile";
import { formatMonth } from "@/domain/time";
import { trace, type Transfer } from "@/domain/trace";
import { getFacts } from "@/server/ledger";
import { resolveView, type SearchParams } from "@/server/params";
import { requireSession } from "@/server/session";
import { NoData } from "@/ui/no-data";
import { Trail } from "@/ui/trail";
import { TransferSummary } from "@/ui/transfer";

export const metadata: Metadata = { title: "Trace a payment" };

/** One real reference per kind of problem, so the first visit has something worth clicking. */
function examples(exceptions: Exception[]): string[] {
  const byType = new Map(exceptions.map((e) => [e.type, e.orderId || e.paymentId]));
  return [...byType.values()].slice(0, 4);
}

export default async function TracePage({ searchParams }: { searchParams: SearchParams }) {
  await requireSession();
  const { period, asOf } = await resolveView(searchParams);
  if (!period) return <NoData />;
  const { q } = await searchParams;
  const search = typeof q === "string" ? q.slice(0, 200) : "";
  const { facts, result } = await getFacts(period, asOf);
  const found = trace(facts, result.inferred, period, search);
  const problems = result.exceptions.filter((e) => (found?.kind === "order" ? e.orderId === found.orderId : e.paymentId === found?.id || e.paymentId === found?.ref));

  return (
    <>
      <header className="title-row">
        <div>
          <h1>Trace a payment from order to bank</h1>
          <p>Paste an order number, payment ID, refund ID, AWB, payout ID or UTR from {formatMonth(period)}.</p>
        </div>
      </header>
      <Form action="/trace" className="toolbar">
        <input type="hidden" name="month" value={period} />
        <input className="field search" type="search" name="q" key={search} defaultValue={search} aria-label="Reference" placeholder="PG103813" required />
        <button className="button primary">Trace</button>
      </Form>

      {!search && (
        <div className="card empty">
          <strong>Try one of these</strong>
          <p>{examples(result.exceptions).map((ref) => <Link key={ref} href={{ pathname: "/trace", query: { month: period, q: ref } }} style={{ margin: "0 8px" }}>{ref}</Link>)}</p>
        </div>
      )}
      {search && !found && <div className="card empty"><strong>Nothing matches &ldquo;{search}&rdquo;</strong>Check the reference, or switch to the month the order was placed in.</div>}

      {found?.kind === "order" && (
        <section className="card">
          <div className="card-head"><h2>{found.orderId || "Payment with no order"}</h2><strong className="num">{found.total !== null && formatInr(found.total)}</strong></div>
          <Verdict problems={problems} />
          <Trail steps={found.steps} />
        </section>
      )}
      {found?.kind === "transfer" && (
        <div className="grid loose">
          <section className="card span-5"><div className="card-head"><h2>{found.id}</h2></div><Verdict problems={problems} /><TransferSummary transfer={found} /></section>
          <section className="card span-7"><div className="card-head"><h2>What was inside</h2></div><Contents lines={found.lines} /></section>
        </div>
      )}
    </>
  );
}

function Verdict({ problems }: { problems: Exception[] }) {
  return (
    <div style={{ marginBottom: 20 }}>
      {problems.length ? problems.map((p) => <p key={p.key} className="tone-missing">{p.explanation}</p>) : <p>Nothing is wrong with this one.</p>}
    </div>
  );
}

function Contents({ lines }: { lines: Transfer["lines"] }) {
  return (
    <div className="table-wrap" style={{ maxHeight: 560, overflowY: "auto" }}>
      <table className="table">
        <thead><tr><th scope="col">Reference</th><th scope="col">Kind</th><th scope="col" className="right">Amount</th><th scope="col" className="right">Fees and GST</th></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}><td className="ref">{l.reference}</td><td className="kind">{l.kind}</td><td className="right num">{formatInr(l.amount)}</td><td className="right num muted">{l.charges ? formatInr(l.charges) : "None"}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
