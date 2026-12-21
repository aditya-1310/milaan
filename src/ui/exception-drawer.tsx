"use client";

import { useEffect, useRef, useState } from "react";
import { formatInr } from "@/domain/money";
import type { Exception } from "@/domain/reconcile";
import { RULES } from "@/domain/rules";
import type { OrderTrail, Transfer } from "@/domain/trace";
import { Trail } from "./trail";
import { TransferSummary } from "./transfer";

type Status = "open" | "working" | "resolved";
interface Entry { status: Status; note: string; reviewedAt: Date | string }
export interface Review extends Entry { history: Entry[] }
export const STATUS_LABEL: Record<Status, string> = { open: "To do", working: "Working on it", resolved: "Resolved" };

const when = (at: Date | string) => new Date(at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

interface Props {
  period: string;
  exception: Exception & { review: Review | null };
  onClose: () => void;
  onSaved: () => void;
}

export function ExceptionDrawer({ period, exception, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [trail, setTrail] = useState<OrderTrail | Transfer | "loading" | "failed">("loading");
  const [status, setStatus] = useState<Status>(exception.review?.status ?? "open");
  const [saving, setSaving] = useState<"idle" | "busy" | "saved" | "failed">("idle");
  // A payment with no order can only be looked up by its own ID.
  const reference = exception.type === "PAYMENT_WITHOUT_ORDER" ? exception.paymentId : exception.orderId || exception.paymentId;

  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/trace?${new URLSearchParams({ period, q: reference })}`, { signal: controller.signal })
      .then(async (response) => setTrail(response.ok ? await response.json() : "failed"))
      .catch(() => {
        if (!controller.signal.aborted) setTrail("failed");
      });
    return () => controller.abort();
  }, [period, reference]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setSaving("busy");
    const body = JSON.stringify({ key: exception.key, status, note: new FormData(form).get("note") });
    const response = await fetch("/api/reviews", { method: "POST", headers: { "content-type": "application/json" }, body }).catch(() => null);
    setSaving(response?.ok ? "saved" : "failed");
    if (!response?.ok) return;
    form.reset();
    onSaved();
  }

  return (
    <dialog ref={dialog} className="drawer" aria-labelledby="exception-title" onClose={onClose} onClick={(e) => e.target === dialog.current && dialog.current.close()}>
      <div className="drawer-body">
        <div>
          <div className="drawer-head">
            <h2 id="exception-title">{RULES[exception.type].title}</h2>
            <button type="button" className="icon-button" aria-label="Close" onClick={() => dialog.current?.close()}>
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
            </button>
          </div>
          <p className="amount num" style={{ margin: "8px 0" }}>{formatInr(exception.amount)}</p>
          <p>{exception.explanation}</p>
        </div>

        <div><h3>What to do</h3><p>{RULES[exception.type].nextStep}</p></div>

        <div>
          <h3>What happened to the money</h3>
          {trail === "loading" && <p className="muted" role="status">Looking it up</p>}
          {trail === "failed" && <p className="muted">We could not load the trail. Close this and open it again.</p>}
          {typeof trail === "object" && (trail.kind === "order" ? <Trail steps={trail.steps} /> : <TransferSummary transfer={trail} />)}
        </div>

        <form onSubmit={save}>
          <h3>Your progress</h3>
          <div className="choices">
            {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
              <label key={s}><input type="radio" name="status" value={s} checked={status === s} onChange={() => { setStatus(s); setSaving("idle"); }} />{STATUS_LABEL[s]}</label>
            ))}
          </div>
          <textarea className="field" name="note" rows={2} maxLength={1000} aria-label="Note" placeholder="Ticket number, who you spoke to, what they said" onChange={() => setSaving("idle")} />
          <p style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 8 }}>
            <button className="button primary" disabled={saving === "busy"}>Save progress</button>
            <span role="status" className={saving === "failed" ? "form-error" : "muted"}>{saving === "saved" ? "Saved" : saving === "failed" ? "Not saved, try again" : ""}</span>
          </p>
        </form>

        {exception.review && (
          <div>
            <h3>History</h3>
            <ul className="facts">
              {exception.review.history.toReversed().map((h, i) => (
                <li key={i}><span>{STATUS_LABEL[h.status]}{h.note && `: ${h.note}`}</span><span className="muted small">{when(h.reviewedAt)}</span></li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </dialog>
  );
}
