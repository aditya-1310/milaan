"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { formatInr } from "@/domain/money";

interface Snapshot {
  stats: {
    received: number; unique: number; repeated: number; late: number; rejected: number; lastReceivedAt: string | null;
    rejections: { reason: string; count: number }[];
    byType: { type: string; gateway: string; count: number; amount: number }[];
  };
  events: { type: string; gateway: string; payment_id: string; refund_id: string | null; order_id: string; amount: number; occurred_at: string; deliveries: number }[];
  alerts: { title: string; body: string; created_at: string; sent_at: string | null; attempts: number; last_error: string | null; gave_up: boolean }[];
}

const POLL_MS = 4_000;
const NAME: Record<string, string> = { "payment.captured": "Payment captured", "payment.failed": "Payment failed", "refund.processed": "Refund sent", "refund.failed": "Refund failed" };
const GATEWAY: Record<string, string> = { razorpay: "Razorpay", cashfree: "Cashfree" };
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
const count = (n: number) => n.toLocaleString("en-IN");

export function LiveEvents({ initial, endpoint, alertsUrl }: { initial: Snapshot; endpoint: string; alertsUrl: string | null }) {
  const router = useRouter();
  const [{ stats, events, alerts }, setSnapshot] = useState(initial);
  const [clearing, setClearing] = useState(false);

  async function load() {
    const response = await fetch("/api/events").catch(() => null);
    if (response?.ok) setSnapshot(await response.json());
  }
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    // Waits for each answer before asking again, so a slow one can never overwrite a newer one.
    const poll = async () => {
      if (document.visibilityState === "visible") await load();
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  async function clear() {
    if (!window.confirm("Forget every webhook received so far? Uploaded files are not affected.")) return;
    setClearing(true);
    const response = await fetch("/api/events", { method: "DELETE" }).catch(() => null);
    if (!response?.ok) window.alert("The events could not be cleared. Try again.");
    await load();
    router.refresh();
    setClearing(false);
  }

  return (
    <>
      <header className="title-row">
        <div>
          <h1>{stats.unique ? `${count(stats.unique)} gateway events, each counted once` : "Waiting for the first gateway event"}</h1>
          <p>{stats.lastReceivedAt ? `Last heard from a gateway ${when(stats.lastReceivedAt)}. ` : ""}This page updates by itself. Failed refunds and double charges show up in Exceptions as they happen.</p>
        </div>
        <div className="actions"><button type="button" className="button" onClick={clear} disabled={clearing || (!stats.received && !stats.rejected)}>{clearing ? "Clearing" : "Clear events"}</button></div>
      </header>

      <div className="grid loose">
        <section className="card span-12" aria-label="Deliveries">
          <dl className="figures num">
            <div><dt>Accepted deliveries</dt><dd>{count(stats.received)}</dd><small>With a valid signature</small></div>
            <div><dt>Repeats ignored</dt><dd>{count(stats.repeated)}</dd><small>Same event sent again</small></div>
            <div><dt>Out of order</dt><dd>{count(stats.late)}</dd><small>A later event for the order came first</small></div>
            <div><dt>Rejected</dt><dd className={stats.rejected ? "tone-missing" : ""}>{count(stats.rejected)}</dd><small>{stats.rejections[0]?.reason ?? "No forged requests"}</small></div>
          </dl>
        </section>

        <section className="card span-7" aria-labelledby="recent">
          <div className="card-head"><h2 id="recent">Latest events</h2></div>
          {events.length === 0 ? <div className="empty"><strong>Nothing received yet</strong>Point the gateway, or the replay script, at the address on this page.</div> : (
            <div className="table-wrap" style={{ maxHeight: 520, overflowY: "auto" }}>
              <table className="table">
                <thead><tr><th scope="col">Event</th><th scope="col">Order</th><th scope="col" className="minor">Happened</th><th scope="col" className="right">Amount</th></tr></thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={`${e.type}${e.payment_id}${e.refund_id}${e.occurred_at}`}>
                      <td>{e.type.endsWith("failed") ? <span className="tone-missing">{NAME[e.type]}</span> : NAME[e.type]}<div className="small muted ref">{GATEWAY[e.gateway]} {e.refund_id ?? e.payment_id}{e.deliveries > 1 && `, sent ${e.deliveries} times`}</div></td>
                      <td className="ref num">{e.order_id}</td><td className="num small minor">{when(e.occurred_at)}</td><td className="right num">{formatInr(e.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="span-5" style={{ display: "grid", gap: "var(--gap)", alignContent: "start" }}>
          <section className="card" aria-labelledby="connect">
            <div className="card-head"><h2 id="connect">Where to send events</h2></div>
            <code className="command">{endpoint}</code>
            <p className="small muted" style={{ marginTop: 8 }}>Sign the raw body with HMAC-SHA256 and the shared secret, and put the hex digest in X-Signature.</p>
          </section>
          {stats.byType.length > 0 && (
            <section className="card" aria-labelledby="totals">
              <div className="card-head"><h2 id="totals">What they said</h2></div>
              <ul className="facts">{stats.byType.map((t) => <li key={t.type + t.gateway}><span>{NAME[t.type]}, {GATEWAY[t.gateway]}</span><span className="num"><strong>{count(t.count)}</strong><span className="muted">, {formatInr(t.amount)}</span></span></li>)}</ul>
            </section>
          )}
          <section className="card" aria-labelledby="alerts">
            <div className="card-head"><h2 id="alerts">Alerts sent to the team</h2>{alertsUrl && <a className="small" href={alertsUrl} target="_blank" rel="noreferrer">Open on ntfy</a>}</div>
            {alerts.length === 0 ? <p className="muted">None yet. A failed refund or a double charge sends one straight away.</p> : (
              <ul className="facts">{alerts.slice(0, 8).map((a, i) => <li key={i}><span>{a.title}<span className="small muted" style={{ display: "block" }}>{a.body}</span></span><span className={`tag ${a.sent_at ? "good" : a.gave_up ? "problem" : "waiting"}`}>{a.sent_at ? "Sent" : a.gave_up ? "Not sent" : a.attempts ? "Retrying" : "Queued"}</span></li>)}</ul>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
