import { formatInr } from "@/domain/money";
import { formatDate } from "@/domain/time";
import type { Transfer } from "@/domain/trace";

export function TransferSummary({ transfer: t }: { transfer: Transfer }) {
  const gap = t.received === null ? null : t.sent - t.received;
  return (
    <ul className="facts">
      <li><span>{t.sender} sent it on</span><span className="num">{formatDate(t.sentOn)}</span></li>
      <li><span>Transfer reference</span><span className="ref">{t.ref}</span></li>
      <li><span>Items inside</span><span className="num">{t.lines.length}</span></li>
      <li><span>Amount sent</span><span className="num">{formatInr(t.sent)}</span></li>
      <li><span>Amount credited</span><span className={`num ${gap === 0 ? "tone-received" : "tone-missing"}`}>{t.received === null ? "No credit on the statement" : formatInr(t.received)}</span></li>
      {gap !== null && gap !== 0 && <li><span>Difference</span><strong className="num tone-missing">{formatInr(gap)}</strong></li>}
    </ul>
  );
}
